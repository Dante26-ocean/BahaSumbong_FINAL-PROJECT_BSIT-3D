
const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { createWorker } = require('tesseract.js');

const {
  getFirestore,
  FieldValue
} = require('firebase-admin/firestore');

// CLOUDINARY CONFIGURATION
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

// CERTIFICATE UPLOAD SETTINGS
const upload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 3 * 1024 * 1024,
    files: 1,
    parts: 1
  },

  fileFilter(req, file, callback) {
    const allowedTypes = [
      'image/jpeg',
      'image/png'
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      return callback(
        new Error('Only JPG and PNG images are allowed.')
      );
    }

    callback(null, true);
  }
});

// VALIDATE IMAGE FILE SIGNATURES
function isValidImage(file) {
  if (!file || !file.buffer || !file.buffer.length) {
    return false;
  }

  const data = file.buffer;

  const jpeg =
    data.length >= 3 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff;

  const pngSignature = Buffer.from([
    137, 80, 78, 71, 13, 10, 26, 10
  ]);

  const png =
    data.length >= 8 &&
    data.subarray(0, 8).equals(pngSignature);

  return (
    (file.mimetype === 'image/jpeg' && jpeg) ||
    (file.mimetype === 'image/png' && png)
  );
}

// AUTOMATIC CERTIFICATE OCR SCREENING
async function screenCertificate(file) {
  let worker = null;

  try {
    worker = await createWorker('eng');

    const result = await worker.recognize(file.buffer);

    // Extract and normalize text for matching.
    // Do not save or log certificate contents.
    const extractedText = String(result.data?.text || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim();

    // The document must contain certificate wording.
    const hasCertificate =
      /\bCERTIFICATE\b|\bCERTIFICATION\b/
        .test(extractedText);

    // Accept common residency wording.
    const hasResidency =
      /\bRESIDEN(?:CE|CY|T|TS)\b|\bRESIDES?\b|\bRESIDING\b/
        .test(extractedText);

    // Verify barangay identification.
    const hasBarangay =
      /\bBARANGAY\b|\bBRGY\b/
        .test(extractedText);

    // Require the intended municipality.
    const hasTagoloan =
      /\bTAGOLOAN\b/
        .test(extractedText);

    // Reject obvious alternative document types.
    const isDifferentDocument =
      /\bCERTIFICATE OF INDIGENCY\b|\bBARANGAY CLEARANCE\b|\bBUSINESS PERMIT\b|\bCERTIFICATE OF EMPLOYMENT\b/
        .test(extractedText);

    return (
      hasCertificate &&
      hasResidency &&
      hasBarangay &&
      hasTagoloan &&
      !isDifferentDocument
    );

  } catch (error) {
    console.error(
      'Certificate OCR screening error:',
      error.message
    );

    const screeningError = new Error(
      'Certificate screening is temporarily unavailable.'
    );

    screeningError.code = 'OCR_UNAVAILABLE';

    throw screeningError;

  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch (error) {
        console.error(
          'OCR worker cleanup error:',
          error.message
        );
      }
    }
  }
}

// UPLOAD IMAGE TO PROTECTED CLOUDINARY STORAGE
function uploadImage(file) {
  return new Promise((resolve, reject) => {

    const stream = cloudinary.uploader.upload_stream(
      {
        upload_preset: process.env.CLOUDINARY_UPLOAD_PRESET,
        resource_type: 'image',
        type: 'authenticated',
        overwrite: false
      },

      (error, result) => {
        if (error) {
          return reject(error);
        }

        if (!result) {
          return reject(
            new Error('Cloudinary returned no upload result.')
          );
        }

        resolve(result);
      }
    );

    stream.on('error', reject);
    stream.end(file.buffer);
  });
}

// CLEAN UP NEW IMAGES IF SUBMISSION FAILS
async function cleanupImages(images) {
  await Promise.allSettled(
    images.map(image =>
      cloudinary.uploader.destroy(image.public_id, {
        resource_type: 'image',
        type: image.type,
        invalidate: true
      })
    )
  );
}

// CHECK WHETHER RESIDENT CAN SUBMIT
function canSubmit(user, request) {

  if (!user || user.role !== 'resident') {
    return false;
  }

  const allowedStatus = [
    'not_submitted',
    'rejected'
  ];

  if (!allowedStatus.includes(user.verificationStatus)) {
    return false;
  }

  // First submission
  if (!request) {
    return true;
  }

  // Resubmission after administrator rejection
  return request.status === 'rejected';
}

// EXPORT VERIFICATION ROUTES
module.exports = function createVerificationRoutes(
  verifyFirebaseToken
) {

  const router = express.Router();

  // Receive only one certificate image.
  const receiveCertificate =
    upload.single('certificateImage');

  // POST /api/verification/submit
  router.post(
    '/submit',

    // Verify Firebase authentication token
    verifyFirebaseToken,

    // Receive uploaded certificate
    (req, res, next) => {

      receiveCertificate(req, res, error => {

        if (error) {
          return res.status(400).json({
            status: 'error',
            message:
              error.code === 'LIMIT_FILE_SIZE'
                ? 'The certificate image must be 3 MB or smaller.'
                : 'Invalid upload. Use one JPG or PNG certificate image.'
          });
        }

        next();
      });
    },

    async (req, res) => {

      const certificateFile = req.file;

      // Require the certificate.
      if (!certificateFile) {
        return res.status(400).json({
          status: 'error',
          message:
            'A Barangay Certificate of Residency image is required.'
        });
      }

      // Validate actual image signature.
      if (!isValidImage(certificateFile)) {
        return res.status(400).json({
          status: 'error',
          message:
            'Please select a valid JPG or PNG certificate image.'
        });
      }

      const uid = req.firebaseUser.uid;
      const db = getFirestore();

      const userRef = db.collection('users').doc(uid);

      const requestRef = db
        .collection('verificationRequests')
        .doc(uid);

      const uploadedImages = [];

      try {

        // Check Cloudinary configuration.
        const requiredSettings = [
          'CLOUDINARY_CLOUD_NAME',
          'CLOUDINARY_API_KEY',
          'CLOUDINARY_API_SECRET',
          'CLOUDINARY_UPLOAD_PRESET'
        ];

        if (
          requiredSettings.some(name => !process.env[name])
        ) {
          throw new Error(
            'Cloudinary configuration is incomplete.'
          );
        }

        // CHECK RESIDENT BEFORE SCREENING
        const [userSnap, requestSnap] = await Promise.all([
          userRef.get(),
          requestRef.get()
        ]);

        if (
          !userSnap.exists ||
          userSnap.data().role !== 'resident' ||
          userSnap.data().uid !== uid
        ) {
          return res.status(403).json({
            status: 'error',
            message: 'Only registered residents can submit.'
          });
        }

        if (!canSubmit(
          userSnap.data(),
          requestSnap.exists ? requestSnap.data() : null
        )) {
          return res.status(409).json({
            status: 'error',
            message:
              'Your account cannot submit a new request yet.'
          });
        }

        // AUTOMATIC DOCUMENT SCREENING
        //
        // Perform OCR before Cloudinary upload.
        // Only documents passing screening continue.
        const screeningPassed =
          await screenCertificate(certificateFile);

        if (!screeningPassed) {
          return res.status(422).json({
            status: 'error',
            message:
              'The document could not be confirmed as a Barangay Certificate of Residency for Tagoloan. Please upload a clear, complete certificate image.'
          });
        }

        // UPLOAD SCREENED CERTIFICATE
        const certificate =
          await uploadImage(certificateFile);

        uploadedImages.push(certificate);

        if (certificate.type !== 'authenticated') {
          throw new Error(
            'Certificate image is not protected.'
          );
        }

        // SAVE VERIFICATION DATA ATOMICALLY
        await db.runTransaction(async transaction => {

          const currentUser =
            await transaction.get(userRef);

          const currentRequest =
            await transaction.get(requestRef);

          // Repeat resident authorization and
          // duplicate-submission checks in transaction.
          if (
            !currentUser.exists ||
            currentUser.data().uid !== uid ||
            !canSubmit(
              currentUser.data(),
              currentRequest.exists
                ? currentRequest.data()
                : null
            )
          ) {
            const error = new Error(
              'Submission status changed.'
            );

            error.code = 'NOT_ELIGIBLE';
            throw error;
          }

          // Preserve resident status workflow.
          transaction.update(userRef, {
            verificationStatus: 'pending'
          });

          // Replace old rejected request data
          // and reset administrator review status.
          transaction.set(requestRef, {
            uid: uid,
            status: 'pending',
            submittedAt: FieldValue.serverTimestamp(),

            // Preserve academic demonstration workflow.
            demoOnly: true,

            // New certificate metadata.
            documentType:
              'barangay_certificate_of_residency',

            certificateScreeningPassed: true,
            certificateScreeningMethod:
              'tesseract_ocr_text_rules_v1',

            certificateScreenedAt:
              FieldValue.serverTimestamp(),

            certificateImagePublicId:
              certificate.public_id,

            certificateImageFormat:
              certificate.format,

            imageDeliveryType: 'authenticated',

            
            frontSampleSelected: true,
            backSampleSelected: true,

            frontImagePublicId:
              certificate.public_id,

            backImagePublicId:
              certificate.public_id,

            frontImageFormat:
              certificate.format,

            backImageFormat:
              certificate.format
          });
        });

        // SUCCESS
        return res.status(201).json({
          status: 'success',
          message:
            'Certificate screened and submitted for administrator review.'
        });

      } catch (error) {

        console.error(
          'Verification submission failed:',
          error.message
        );

        // Remove newly uploaded images on failure.
        if (uploadedImages.length > 0) {
          await cleanupImages(uploadedImages);
        }

        const status =
          error.code === 'NOT_ELIGIBLE'
            ? 409
            : error.code === 'OCR_UNAVAILABLE'
              ? 503
              : 500;

        return res.status(status).json({
          status: 'error',
          message:
            status === 409
              ? 'This verification request can no longer be submitted.'
              : status === 503
                ? 'Certificate screening is temporarily unavailable. Please try again.'
                : 'Unable to upload the certificate.'
        });
      }
    }
  );

  return router;
};
