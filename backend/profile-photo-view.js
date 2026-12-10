
const express = require('express');
const cloudinary = require('cloudinary').v2;
const { createHash } = require('node:crypto');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

// =========================================
// CLOUDINARY CONFIGURATION
// =========================================

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const CDN_TIMEOUT_MS = 15000;
const API_TIMEOUT_MS = 20000;

const PROFILE_PHOTO_FOLDER =
  'bahasumbong/profile-photos/';

const ALLOWED_FORMATS = [
  'jpg',
  'jpeg',
  'png'
];

// =========================================
// VERIFY CLOUDINARY CONFIGURATION
// =========================================

function isCloudinaryConfigured() {
  return [
    'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET'
  ].every(name => Boolean(process.env[name]));
}

// =========================================
// OWN PROFILE PHOTO AUTHORIZATION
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

  if (user.uid !== uid) {
    return false;
  }

  if (user.role === 'admin') {
    return true;
  }

  if (
    user.role !== 'resident' ||
    !verificationSnap.exists
  ) {
    return false;
  }

  const verification = verificationSnap.data();

  return (
    user.verificationStatus === 'approved' &&
    verification.uid === uid &&
    verification.status === 'approved'
  );
}

// =========================================
// OWNER-SPECIFIC PHOTO PREFIX
// =========================================

function getOwnerPhotoPrefix(uid) {
  const ownerHash = createHash('sha256')
    .update(uid)
    .digest('hex');

  return PROFILE_PHOTO_FOLDER + ownerHash + '/';
}

// =========================================
// VALIDATE SAVED PHOTO OWNERSHIP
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

  const ownerPrefix = getOwnerPhotoPrefix(uid);

  if (!photo.publicId.startsWith(ownerPrefix)) {
    return false;
  }

  const photoId = photo.publicId.slice(
    ownerPrefix.length
  );

  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
    .test(photoId);
}

// =========================================
// VALIDATE IMAGE BINARY SIGNATURE
// =========================================

function isExpectedImage(buffer, format) {
  if (format === 'jpg' || format === 'jpeg') {
    return (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    );
  }

  if (format === 'png') {
    const signature = Buffer.from([
      137, 80, 78, 71, 13, 10, 26, 10
    ]);

    return (
      buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(signature)
    );
  }

  return false;
}

// =========================================
// SIGNED CLOUDINARY CDN URL
// =========================================

function createSignedCdnUrl(publicId, format) {
  return cloudinary.url(publicId, {
    resource_type: 'image',
    type: 'authenticated',
    format,
    secure: true,
    sign_url: true
  });
}

// =========================================
// TEMPORARY PRIVATE DOWNLOAD URL
// =========================================

function createPrivateDownloadUrl(publicId, format) {
  return cloudinary.utils.private_download_url(
    publicId,
    format,
    {
      resource_type: 'image',
      type: 'authenticated',
      expires_at: Math.floor(Date.now() / 1000) + 120
    }
  );
}

// =========================================
// DOWNLOAD IMAGE WITH SIZE LIMIT
// =========================================

async function downloadImageBytes(
  url,
  format,
  timeoutMs
) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    await response.body?.cancel();

    throw new Error(
      `Cloudinary returned HTTP ${response.status}`
    );
  }

  const reportedLength =
    response.headers.get('content-length');

  if (reportedLength !== null) {
    const length = Number(reportedLength);

    if (
      Number.isFinite(length) &&
      length > MAX_IMAGE_BYTES
    ) {
      await response.body?.cancel();

      throw new Error(
        'Profile photo exceeds download limit.'
      );
    }
  }

  if (!response.body) {
    throw new Error(
      'Cloudinary returned an empty response.'
    );
  }

  const reader = response.body.getReader();
  const chunks = [];

  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      totalBytes += value.byteLength;

      if (totalBytes > MAX_IMAGE_BYTES) {
        await reader.cancel();

        throw new Error(
          'Profile photo exceeds download limit.'
        );
      }

      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  const imageBuffer = Buffer.concat(
    chunks,
    totalBytes
  );

  if (!isExpectedImage(imageBuffer, format)) {
    throw new Error(
      'Invalid profile photo data received.'
    );
  }

  return imageBuffer;
}

// =========================================
// FETCH PROTECTED CLOUDINARY PHOTO
// =========================================

async function fetchProtectedPhoto(
  publicId,
  format
) {
  const methods = [
    {
      name: 'Signed CDN',
      timeout: CDN_TIMEOUT_MS,
      createUrl: createSignedCdnUrl
    },
    {
      name: 'Private Download API',
      timeout: API_TIMEOUT_MS,
      createUrl: createPrivateDownloadUrl
    }
  ];

  let lastError = null;

  for (const method of methods) {
    try {
      const url = method.createUrl(
        publicId,
        format
      );

      return await downloadImageBytes(
        url,
        format,
        method.timeout
      );

    } catch (error) {
      lastError = error;

      // Never log credentials or signed URLs.

      console.warn(
        `${method.name} profile photo retrieval failed.`
      );
    }
  }

  const error = new Error(
    'Unable to retrieve protected profile photo.'
  );

  const timedOut =
    lastError?.name === 'TimeoutError' ||
    lastError?.name === 'AbortError';

  error.httpStatus = timedOut ? 504 : 502;

  throw error;
}

// =========================================
// PRIVATE RESPONSE HEADERS
// =========================================

function setPrivateHeaders(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');

  next();
}

// =========================================
// SHARED CUSTOM PHOTO RESPONSE
// =========================================

async function sendCustomPhoto(res, photo, uid) {
  if (!isOwnedProfilePhoto(photo, uid)) {
    return res.status(422).json({
      status: 'error',
      message: 'Invalid profile photo reference.'
    });
  }

  if (!isCloudinaryConfigured()) {
    return res.status(503).json({
      status: 'error',
      message: 'Profile photo storage is not configured.'
    });
  }

  const imageBuffer = await fetchProtectedPhoto(
    photo.publicId,
    photo.format
  );

  const contentType =
    photo.format === 'png'
      ? 'image/png'
      : 'image/jpeg';

  res.set('Content-Type', contentType);
  res.set('Content-Disposition', 'inline');

  return res.status(200).send(imageBuffer);
}

// =========================================
// VALIDATE GOOGLE PROFILE PHOTO URL
// =========================================

function getSafeGooglePhotoURL(value) {
  if (typeof value !== 'string' || !value) {
    return null;
  }

  try {
    const url = new URL(value);

    const allowedHost =
      /^lh[0-9]+\.googleusercontent\.com$/
        .test(url.hostname);

    if (
      url.protocol !== 'https:' ||
      !allowedHost ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }

    return url.href;

  } catch {
    return null;
  }
}

// =========================================
// RETRIEVE GOOGLE ACCOUNT PHOTO
// =========================================

async function getGoogleProfilePhoto(uid) {
  try {
    const account = await getAuth().getUser(uid);

    const googleProvider = account.providerData.find(
      provider => provider.providerId === 'google.com'
    );

    if (!googleProvider) {
      return null;
    }

    return getSafeGooglePhotoURL(
      googleProvider.photoURL
    );

  } catch (error) {
    if (error.code === 'auth/user-not-found') {
      return null;
    }

    throw error;
  }
}

// =========================================
// PROFILE PHOTO VIEW ROUTES
// =========================================

module.exports = function createProfilePhotoViewRoutes(
  verifyFirebaseToken
) {
  const router = express.Router();

  // =======================================
  // EXISTING: GET /api/profile/photo
  // Retrieve authenticated user's own photo.
  // =======================================

  router.get(
    '/photo',

    setPrivateHeaders,

    verifyFirebaseToken,

    async (req, res) => {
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

        const photo = userSnap.data().profilePhoto;

        if (photo === undefined || photo === null) {
          return res.status(404).json({
            status: 'error',
            message: 'No custom profile photo found.'
          });
        }

        return await sendCustomPhoto(
          res,
          photo,
          uid
        );

      } catch (error) {
        console.error(
          'Protected profile photo retrieval failed.'
        );

        return res.status(
          error.httpStatus || 500
        ).json({
          status: 'error',
          message: 'Unable to load profile photo.'
        });
      }
    }
  );

  // =======================================
  // NEW: GET /api/profile/resident-photo/:uid
  // Administrator-only read access.
  // =======================================

  router.get(
    '/resident-photo/:uid',

    setPrivateHeaders,

    verifyFirebaseToken,

    async (req, res) => {
      const adminUid = req.firebaseUser.uid;
      const residentUid = req.params.uid;

      try {
        const db = getFirestore();

        // Verify administrator before reading
        // another account's profile information.

        const adminSnap = await db
          .collection('users')
          .doc(adminUid)
          .get();

        if (
          !adminSnap.exists ||
          adminSnap.data().uid !== adminUid ||
          adminSnap.data().role !== 'admin'
        ) {
          return res.status(403).json({
            status: 'error',
            message: 'Administrator access required.'
          });
        }

        // Validate the requested resident UID.

        if (
          typeof residentUid !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(residentUid)
        ) {
          return res.status(400).json({
            status: 'error',
            message: 'Invalid resident ID.'
          });
        }

        const residentSnap = await db
          .collection('users')
          .doc(residentUid)
          .get();

        if (!residentSnap.exists) {
          return res.status(404).json({
            status: 'error',
            message: 'Resident profile not found.'
          });
        }

        const resident = residentSnap.data();

        if (
          resident.uid !== residentUid ||
          resident.role !== 'resident'
        ) {
          return res.status(404).json({
            status: 'error',
            message: 'Resident profile not found.'
          });
        }

        // PRIORITY 1:
        // Retrieve the resident's protected custom photo.

        const photo = resident.profilePhoto;

        if (photo !== undefined && photo !== null) {
          return await sendCustomPhoto(
            res,
            photo,
            residentUid
          );
        }

        // PRIORITY 2:
        // Use the Google provider's profile photo.
        // Do not download arbitrary external URLs
        // through the backend.

        const googlePhotoURL =
          await getGoogleProfilePhoto(residentUid);

        if (googlePhotoURL) {
          return res.status(200).json({
            source: 'google',
            photoURL: googlePhotoURL
          });
        }

        // PRIORITY 3:
        // Frontend displays its default account icon.

        return res.status(404).json({
          status: 'error',
          message: 'No resident profile photo available.'
        });

      } catch (error) {
        console.error(
          'Administrator resident photo retrieval failed.'
        );

        return res.status(
          error.httpStatus || 500
        ).json({
          status: 'error',
          message: 'Unable to load resident profile photo.'
        });
      }
    }
  );

  return router;
};
