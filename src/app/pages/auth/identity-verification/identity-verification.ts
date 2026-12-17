
import {
  Component,
  inject,
  OnInit,
  OnDestroy
} from '@angular/core';

import { Router } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import { FirebaseError } from 'firebase/app';
import { getIdToken } from 'firebase/auth';

import {
  doc,
  getDoc,
  getFirestore
} from 'firebase/firestore';

import { auth } from '../../../firebase';

// =========================================
// STEP 106.2.5 - CENTRALIZED BACKEND API
// =========================================

import {
  buildBackendApiUrl
} from '../../../config/backend-api.config';

interface VerificationUploadResponse {
  status?: string;
  message?: string;
}

@Component({
  selector: 'app-identity-verification',
  imports: [MatIconModule],
  templateUrl: './identity-verification.html',
  styleUrl: './identity-verification.css',
})
export class IdentityVerification implements OnInit, OnDestroy {

  private router = inject(Router);

  // =========================================
  // PROTECTED NODE.JS BACKEND ENDPOINT
  // =========================================

  private readonly uploadEndpoint =
    buildBackendApiUrl('/api/verification/submit');

  isLoading = true;
  isAllowed = false;
  isSubmitting = false;

  errorMessage = '';

  // =========================================
  // SINGLE BARANGAY CERTIFICATE IMAGE
  // =========================================

  certificateFile: File | null = null;

  certificatePreviewUrl: string | null = null;

  // Track which tile selected the image.
  // This controls where the preview appears.
  selectedSource: 'camera' | 'upload' | null = null;

  ngOnInit(): void {
    void this.checkResident();
  }

  ngOnDestroy(): void {
    this.releaseCertificatePreview();
  }

  // =========================================
  // RELEASE TEMPORARY IMAGE PREVIEW
  // =========================================

  private releaseCertificatePreview(): void {

    if (this.certificatePreviewUrl) {

      URL.revokeObjectURL(
        this.certificatePreviewUrl
      );

      this.certificatePreviewUrl = null;
    }

    this.selectedSource = null;
  }

  // =========================================
  // CHECK RESIDENT ACCOUNT
  // =========================================

  async checkResident(): Promise<void> {

    this.isLoading = true;
    this.isAllowed = false;
    this.errorMessage = '';

    try {

      await auth.authStateReady();

      const user = auth.currentUser;

      if (!user) {
        await this.router.navigate(['/login']);
        return;
      }

      const db = getFirestore(auth.app);

      const userRef = doc(
        db,
        'users',
        user.uid
      );

      const userSnap = await getDoc(userRef);

      if (!userSnap.exists()) {
        this.errorMessage =
          'Resident profile not found.';
        return;
      }

      const userData = userSnap.data();

      // Only residents may submit verification.
      if (userData['role'] !== 'resident') {

        this.errorMessage =
          'This account does not have resident access.';

        return;
      }

      const status =
        userData['verificationStatus'];

      // Approved residents enter the dashboard.
      if (status === 'approved') {

        await this.router.navigate([
          '/community/dashboard'
        ]);

        return;
      }

      // Pending residents wait for administrator review.
      if (status === 'pending') {

        await this.router.navigate([
          '/registration-submitted'
        ]);

        return;
      }

      // Allow new and previously rejected residents.
      if (
        status !== 'not_submitted' &&
        status !== 'rejected'
      ) {

        this.errorMessage =
          'This account cannot continue verification.';

        return;
      }

      // =========================================
      // CHECK EXISTING VERIFICATION REQUEST
      // =========================================

      const requestRef = doc(
        db,
        'verificationRequests',
        user.uid
      );

      const requestSnap =
        await getDoc(requestRef);

      if (requestSnap.exists()) {

        const requestStatus =
          requestSnap.data()['status'];

        // Prevent duplicate pending requests.
        if (requestStatus === 'pending') {

          await this.router.navigate([
            '/registration-submitted'
          ]);

          return;
        }

        // Do not resubmit an approved request.
        if (requestStatus === 'approved') {

          this.errorMessage =
            'Your request is already approved. Please contact the administrator if your account is still restricted.';

          return;
        }

        // Only rejected requests may be resubmitted.
        if (requestStatus !== 'rejected') {

          this.errorMessage =
            'Unable to determine your verification request status.';

          return;
        }
      }

      // The resident may submit or resubmit.
      this.isAllowed = true;

    } catch (error: unknown) {

      console.error(
        'Verification error:',
        error
      );

      if (
        error instanceof FirebaseError &&
        error.code === 'permission-denied'
      ) {

        this.errorMessage =
          'Unable to access your verification information.';

      } else {

        this.errorMessage =
          'Unable to verify your account. Please try again.';
      }

    } finally {

      this.isLoading = false;
    }
  }

  // =========================================
  // SELECT BARANGAY CERTIFICATE IMAGE
  // =========================================

  selectFile(
    event: Event,
    source: 'camera' | 'upload'
  ): void {

    if (
      !this.isAllowed ||
      this.isLoading ||
      this.isSubmitting
    ) {
      return;
    }

    const input =
      event.target as HTMLInputElement;

    const file =
      input.files?.[0] ?? null;

    // Keep the current selection if canceled.
    if (!file) {
      return;
    }

    this.errorMessage = '';

    // Remove previous preview and selection.
    this.releaseCertificatePreview();

    this.certificateFile = null;

    // =========================================
    // VALIDATE FILE TYPE AND SIZE
    // =========================================

    const validTypes = [
      'image/jpeg',
      'image/png'
    ];

    const maxSize =
      3 * 1024 * 1024;

    if (
      !validTypes.includes(file.type) ||
      file.size === 0 ||
      file.size > maxSize
    ) {

      this.errorMessage =
        'Please select a valid JPG or PNG Barangay Certificate of Residency image with a maximum size of 3 MB.';

      input.value = '';

      return;
    }

    // =========================================
    // SAVE SELECTED CERTIFICATE
    // =========================================

    this.certificateFile = file;

    // Remember which upload option was used.
    this.selectedSource = source;

    // Create temporary browser preview.
    this.certificatePreviewUrl =
      URL.createObjectURL(file);

    // Allow selecting the same file again.
    input.value = '';
  }

  // =========================================
  // CHECK IF CERTIFICATE IS READY
  // =========================================

  get readyToSubmit(): boolean {

    return (
      this.isAllowed &&
      !this.isLoading &&
      !this.isSubmitting &&
      this.certificateFile !== null
    );
  }

  // =========================================
  // SUBMIT CERTIFICATE THROUGH PROTECTED
  // NODE.JS BACKEND WITH OCR SCREENING
  // =========================================

  async submitVerification(): Promise<void> {

    if (
      !this.readyToSubmit ||
      !this.certificateFile
    ) {
      return;
    }

    // Preserve the selected certificate.
    const selectedCertificate =
      this.certificateFile;

    this.isSubmitting = true;
    this.errorMessage = '';

    try {

      // =========================================
      // STEP 1: VERIFY FIREBASE SESSION
      // =========================================

      await auth.authStateReady();

      const user = auth.currentUser;

      if (!user) {

        await this.router.navigate(['/login']);

        return;
      }

      // =========================================
      // STEP 2: OBTAIN FIREBASE ID TOKEN
      // =========================================

      const firebaseToken =
        await getIdToken(user);

      // =========================================
      // STEP 3: PREPARE CERTIFICATE IMAGE
      // =========================================

      const formData = new FormData();

      formData.append(
        'certificateImage',
        selectedCertificate,
        selectedCertificate.name
      );

      // =========================================
      // STEP 4: SUBMIT TO PROTECTED BACKEND
      // =========================================

      const response = await fetch(
        this.uploadEndpoint,
        {
          method: 'POST',

          headers: {
            Authorization:
              `Bearer ${firebaseToken}`
          },

          body: formData
        }
      );

      // Browser sets the multipart/form-data
      // Content-Type and boundary automatically.

      // =========================================
      // STEP 5: READ BACKEND RESPONSE
      // =========================================

      let result:
        VerificationUploadResponse | null = null;

      try {

        result = (
          await response.json()
        ) as VerificationUploadResponse;

      } catch {

        result = null;
      }

      // =========================================
      // STEP 6: HANDLE FAILED SUBMISSIONS
      // =========================================

      if (!response.ok) {

        // Invalid or expired Firebase session.
        if (response.status === 401) {

          throw new Error(
            'Your login session is invalid or expired. Please sign in again.'
          );
        }

        // Unauthorized resident account.
        if (response.status === 403) {

          throw new Error(
            'Your resident account is not authorized to submit verification.'
          );
        }

        // Duplicate or conflicting verification.
        if (response.status === 409) {

          throw new Error(
            'Your verification status may have changed or a request may already be pending. Please refresh and check your account status.'
          );
        }

        // Invalid file format or size.
        if (response.status === 400) {

          throw new Error(
            result?.message ||
            'Invalid certificate image. Please select one JPG or PNG image with a maximum size of 3 MB.'
          );
        }

        // =========================================
        // AUTOMATIC OCR SCREENING FAILED
        // =========================================

        if (response.status === 422) {

          throw new Error(
            result?.message ||
            'Certificate screening failed. Please upload a clear Barangay Certificate of Residency for Tagoloan.'
          );
        }

        // OCR service is unavailable.
        if (response.status === 503) {

          throw new Error(
            result?.message ||
            'Certificate screening is temporarily unavailable. Please try again.'
          );
        }

        throw new Error(
          result?.message ||
          'Unable to submit the certificate. Please try again.'
        );
      }

      // =========================================
      // STEP 7: CONFIRM BACKEND SUCCESS
      // =========================================

      if (result?.status !== 'success') {

        throw new Error(
          'The server returned an unexpected response. Please check your verification status before trying again.'
        );
      }

      console.log(
        'Barangay certificate submitted for administrator review.'
      );

      // =========================================
      // STEP 8: PREVENT ANOTHER SUBMISSION
      // =========================================

      this.isAllowed = false;

      // Release temporary image preview.
      this.releaseCertificatePreview();

      this.certificateFile = null;

      // =========================================
      // STEP 9: REDIRECT AFTER SUCCESS
      // =========================================

      await this.router.navigate([
        '/registration-submitted'
      ]);

    } catch (error: unknown) {

      console.error(
        'Certificate submission error:',
        error
      );

      if (error instanceof TypeError) {

        this.errorMessage =
          'Unable to connect to the BahaSumbong backend. Please check your connection and try again.';

      } else if (error instanceof Error) {

        this.errorMessage = error.message;

      } else {

        this.errorMessage =
          'Something went wrong while submitting your certificate.';
      }

    } finally {

      this.isSubmitting = false;
    }
  }

  // =========================================
  // BACK TO ACCOUNT CONFIRMATION
  // =========================================

  async back(): Promise<void> {

    await this.router.navigate([
      '/account-confirmation'
    ]);
  }
}
