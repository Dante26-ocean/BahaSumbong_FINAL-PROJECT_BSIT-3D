
const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;

const {
  randomUUID,
  createHash
} = require('node:crypto');

const {
  getFirestore,
  FieldValue
} = require('firebase-admin/firestore');

// =========================================
// CLOUDINARY CONFIGURATION
// =========================================

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

// =========================================
// PROFILE PHOTO CONFIGURATION
// =========================================

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

const PROFILE_PHOTO_FOLDER =
  'bahasumbong/profile-photos/';

const ALLOWED_FORMATS = [
  'jpg',
  'jpeg',
  'png'
];

// =========================================
// FILE UPLOAD CONFIGURATION
// =========================================

const upload = multer({

  storage: multer.memoryStorage(),

  limits: {
    fileSize: MAX_PHOTO_BYTES,
    files: 1,
    fields: 0,
    parts: 2
  },

  fileFilter(req, file, callback) {

    if (![
      'image/jpeg',
      'image/png'
    ].includes(file.mimetype)) {

      return callback(
        new Error(
          'Only JPG and PNG photos are allowed.'
        )
      );

    }

    callback(null, true);

  }

});

// =========================================
// VALIDATE IMAGE SIGNATURE
// =========================================

function isValidImage(file) {

  if (!file?.buffer?.length) {
    return false;
  }

  if (file.buffer.length > MAX_PHOTO_BYTES) {
    return false;
  }

  const bytes = file.buffer;

  const isJpeg =
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;

  const pngSignature = Buffer.from([
    137, 80, 78, 71, 13, 10, 26, 10
  ]);

  const isPng =
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(
      pngSignature
    );

  return (

    (
      file.mimetype === 'image/jpeg' &&
      isJpeg
    ) ||

    (
      file.mimetype === 'image/png' &&
      isPng
    )

  );

}

// =========================================
// VERIFY CLOUDINARY CONFIGURATION
// =========================================

function isCloudinaryConfigured() {

  const requiredSettings = [
    'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET'
  ];

  return requiredSettings.every(
    name => Boolean(process.env[name])
  );

}

// =========================================
// AUTHORIZE OWN PROFILE PHOTO MANAGEMENT
// ADMINISTRATORS AND APPROVED RESIDENTS
// =========================================

function canManageOwnProfilePhoto(
  userSnap,
  verificationSnap,
  uid
) {

  if (!userSnap.exists) {
    return false;
  }

  const user = userSnap.data();

  // The document must belong to the
  // authenticated Firebase user.

  if (user.uid !== uid) {
    return false;
  }

  // Administrators do not need a resident
  // verification request.

  if (user.role === 'admin') {
    return true;
  }

  // Preserve all existing resident
  // verification requirements.

  if (
    user.role !== 'resident' ||
    !verificationSnap.exists
  ) {
    return false;
  }

  const verification =
    verificationSnap.data();

  return (

    user.verificationStatus === 'approved' &&

    verification.uid === uid &&

    verification.status === 'approved'

  );

}

// =========================================
// GENERATE OWNER-SPECIFIC PHOTO LOCATION
// =========================================

function getOwnerPhotoPrefix(uid) {

  const ownerHash = createHash('sha256')
    .update(uid)
    .digest('hex');

  return (
    PROFILE_PHOTO_FOLDER +
    ownerHash +
    '/'
  );

}

function createPhotoPublicId(uid) {

  return (
    getOwnerPhotoPrefix(uid) +
    randomUUID()
  );

}

// =========================================
// VALIDATE EXISTING PROFILE PHOTO
// =========================================

function isOwnedProfilePhoto(photo, uid) {

  if (
    !photo ||
    typeof photo !== 'object' ||
    Array.isArray(photo)
  ) {
    return false;
  }

  if (
    typeof photo.publicId !== 'string' ||
    typeof photo.format !== 'string' ||
    photo.deliveryType !== 'authenticated' ||
    !ALLOWED_FORMATS.includes(photo.format)
  ) {
    return false;
  }

  const ownerPrefix =
    getOwnerPhotoPrefix(uid);

  if (!photo.publicId.startsWith(ownerPrefix)) {
    return false;
  }

  const photoId =
    photo.publicId.slice(ownerPrefix.length);

  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
    .test(photoId);

}

// =========================================
// UPLOAD PROTECTED PROFILE PHOTO
// =========================================

function uploadProfilePhoto(file, publicId) {

  return new Promise((resolve, reject) => {

    const stream =
      cloudinary.uploader.upload_stream(

        {
          public_id: publicId,

          resource_type: 'image',

          type: 'authenticated',

          overwrite: false,

          allowed_formats: ALLOWED_FORMATS
        },

        (error, result) => {

          if (error) {
            return reject(error);
          }

          if (!result?.public_id) {

            return reject(
              new Error(
                'Cloudinary returned no photo reference.'
              )
            );

          }

          resolve(result);

        }

      );

    stream.on('error', reject);

    stream.end(file.buffer);

  });

}

// =========================================
// CLEAN UP CLOUDINARY PROFILE PHOTO
// =========================================

async function cleanupProfilePhoto(publicId) {

  try {

    const result =
      await cloudinary.uploader.destroy(

        publicId,

        {
          resource_type: 'image',

          type: 'authenticated',

          invalidate: true
        }

      );

    if (
      result?.result !== 'ok' &&
      result?.result !== 'not found'
    ) {

      console.warn(
        'Profile photo cleanup was unsuccessful.'
      );

    }

  } catch {

    console.warn(
      'Unable to clean up a profile photo.'
    );

  }

}

// =========================================
// PREVENT SIMULTANEOUS PHOTO UPLOADS
// =========================================

// This lock protects a single Node.js process.
// It is not a distributed server lock.

const activeProfilePhotoUploads = new Set();

// =========================================
// EXPORT PROFILE PHOTO UPLOAD ROUTES
// =========================================

module.exports = function createProfilePhotoUploadRoutes(
  verifyFirebaseToken
) {

  const router = express.Router();

  const receivePhoto =
    upload.single('photo');

  // =======================================
  // POST /api/profile/photo
  // =======================================

  router.post(

    '/photo',

    // Prevent caching of upload responses.

    (req, res, next) => {

      res.set(
        'Cache-Control',
        'private, no-store'
      );

      next();

    },

    // Verify Firebase authentication.

    verifyFirebaseToken,

    // =====================================
    // AUTHORIZE BEFORE RECEIVING PHOTO
    // =====================================

    async (req, res, next) => {

      const uid = req.firebaseUser.uid;

      try {

        const db = getFirestore();

        const userRef = db
          .collection('users')
          .doc(uid);

        const verificationRef = db
          .collection('verificationRequests')
          .doc(uid);

        const [
          userSnap,
          verificationSnap
        ] = await Promise.all([

          userRef.get(),

          verificationRef.get()

        ]);

        // Support administrators and fully
        // approved resident accounts.

        if (!canManageOwnProfilePhoto(
          userSnap,
          verificationSnap,
          uid
        )) {

          return res.status(403).json({

            status: 'error',

            message:
              'Administrator or approved resident access required.'

          });

        }

        if (!isCloudinaryConfigured()) {

          return res.status(503).json({

            status: 'error',

            message:
              'Profile photo storage is not configured.'

          });

        }

        req.profileUserRef = userRef;

        req.profileVerificationRef =
          verificationRef;

        next();

      } catch {

        console.error(
          'Profile photo authorization failed.'
        );

        return res.status(500).json({

          status: 'error',

          message:
            'Unable to verify profile permissions.'

        });

      }

    },

    // =====================================
    // RECEIVE ONE PROFILE PHOTO
    // =====================================

    (req, res, next) => {

      receivePhoto(req, res, error => {

        if (error) {

          return res.status(400).json({

            status: 'error',

            message:
              error.code === 'LIMIT_FILE_SIZE'

                ? 'Profile photo must be 3 MB or smaller.'

                : 'Upload one valid JPG or PNG photo.'

          });

        }

        next();

      });

    },

    // =====================================
    // UPLOAD AND SAVE PROFILE PHOTO
    // =====================================

    async (req, res) => {

      const uid = req.firebaseUser.uid;

      const file = req.file;

      // VALIDATE RECEIVED FILE

      if (!file) {

        return res.status(400).json({

          status: 'error',

          message:
            'Please select a profile photo.'

        });

      }

      if (!isValidImage(file)) {

        return res.status(400).json({

          status: 'error',

          message:
            'Please upload a valid JPG or PNG photo.'

        });

      }

      // PREVENT SIMULTANEOUS UPLOADS

      if (activeProfilePhotoUploads.has(uid)) {

        return res.status(409).json({

          status: 'error',

          message:
            'A profile photo upload is already in progress.'

        });

      }

      activeProfilePhotoUploads.add(uid);

      const publicId =
        createPhotoPublicId(uid);

      let transactionStarted = false;

      try {

        // =================================
        // UPLOAD TO PROTECTED CLOUDINARY
        // =================================

        const uploadedPhoto =
          await uploadProfilePhoto(
            file,
            publicId
          );

        const expectedFormat =

          file.mimetype === 'image/png'

            ? uploadedPhoto.format === 'png'

            : ['jpg', 'jpeg'].includes(
                uploadedPhoto.format
              );

        // Verify Cloudinary's returned asset.

        if (
          uploadedPhoto.public_id !== publicId ||

          uploadedPhoto.type !== 'authenticated' ||

          uploadedPhoto.resource_type !== 'image' ||

          !ALLOWED_FORMATS.includes(
            uploadedPhoto.format
          ) ||

          !expectedFormat
        ) {

          throw new Error(
            'Cloudinary returned an unsupported profile photo.'
          );

        }

        // =================================
        // PREPARE PROTECTED PHOTO REFERENCE
        // =================================

        const profilePhoto = {

          publicId:
            uploadedPhoto.public_id,

          format:
            uploadedPhoto.format,

          deliveryType:
            'authenticated'

        };

        const db = getFirestore();

        transactionStarted = true;

        // =================================
        // RECHECK AUTHORIZATION AND SAVE
        // =================================

        const previousPhoto =
          await db.runTransaction(

            async transaction => {

              const [
                userSnap,
                verificationSnap
              ] = await Promise.all([

                transaction.get(
                  req.profileUserRef
                ),

                transaction.get(
                  req.profileVerificationRef
                )

              ]);

              // Check the account again before
              // committing its photo reference.

              if (!canManageOwnProfilePhoto(
                userSnap,
                verificationSnap,
                uid
              )) {

                const error = new Error(
                  'Profile photo update is no longer allowed.'
                );

                error.code = 'NOT_ELIGIBLE';

                throw error;

              }

              const oldPhoto =
                userSnap.data().profilePhoto || null;

              // Only the trusted backend may
              // update these protected fields.

              transaction.update(

                req.profileUserRef,

                {

                  profilePhoto: profilePhoto,

                  profilePhotoUpdatedAt:
                    FieldValue.serverTimestamp()

                }

              );

              return oldPhoto;

            }

          );

        // =================================
        // REMOVE PREVIOUS PROFILE PHOTO
        // =================================

        // Delete only a previous custom photo
        // belonging to this authenticated user.

        if (

          isOwnedProfilePhoto(
            previousPhoto,
            uid
          ) &&

          previousPhoto.publicId !== publicId

        ) {

          await cleanupProfilePhoto(
            previousPhoto.publicId
          );

        }

        // =================================
        // SUCCESS RESPONSE
        // =================================

        return res.status(201).json({

          status: 'success',

          message:
            'Profile photo updated successfully.',

          hasProfilePhoto: true

        });

      } catch (error) {

        console.error(
          'Profile photo upload or database update failed.'
        );

        // Do not delete an asset that may
        // already be referenced by Firestore.

        if (!transactionStarted) {

          await cleanupProfilePhoto(
            publicId
          );

        }

        return res.status(

          error.code === 'NOT_ELIGIBLE'
            ? 403
            : 500

        ).json({

          status: 'error',

          message:

            error.code === 'NOT_ELIGIBLE'

              ? 'Profile photo update is no longer allowed.'

              : 'Unable to update your profile photo.'

        });

      } finally {

        activeProfilePhotoUploads.delete(uid);

      }

    }

  );

  return router;

};
