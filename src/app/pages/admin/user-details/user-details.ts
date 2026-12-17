
import {
  Component,
  inject,
  OnInit,
  OnDestroy,
  ChangeDetectorRef
} from '@angular/core';

import { DatePipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { FirebaseError } from 'firebase/app';
import { getIdToken, onAuthStateChanged } from 'firebase/auth';
import { Subscription } from 'rxjs';

import {
  doc,
  getDocFromServer,
  getFirestore,
  Timestamp,
  runTransaction,
  serverTimestamp
} from 'firebase/firestore';

import { auth } from '../../../firebase';
import { buildBackendApiUrl } from '../../../config/backend-api.config';

interface ResidentDetails {
  uid: string;
  displayName: string;
  email: string;
  phoneNumber: string;
  role: string;
  verificationStatus: string;
}

type ImageSide = 'front' | 'back';

@Component({
  selector: 'app-user-details',
  imports: [
    DatePipe,
    RouterLink,
    MatIconModule
  ],
  templateUrl: './user-details.html',
  styleUrl: './user-details.css',
})
export class UserDetails implements OnInit, OnDestroy {

  private readonly route = inject(ActivatedRoute);

  private readonly changeDetector =
    inject(ChangeDetectorRef);

  private readonly imageEndpoint =
    buildBackendApiUrl('/api/verification/images');

  private destroyed = false;
  private loadVersion = 0;

  private activeAdminUid: string | null = null;

  private routeSubscription: Subscription | null = null;

  private unsubscribeAuth: (() => void) | null = null;

  private imageController: AbortController | null = null;

  private submittedTimestamp: Timestamp | null = null;

  // =========================================
  // RESIDENT INFORMATION
  // =========================================

  resident: ResidentDetails | null = null;

  hasVerificationRequest = false;
  requestStatus = '';
  submittedAt: Date | null = null;
  demoOnly = false;

  // =========================================
  // NEW: RESIDENT PROFILE PHOTO
  // =========================================

  residentPhotoUrl: string | null = null;

  isLoadingResidentPhoto = false;

  private residentPhotoController:
    AbortController | null = null;

  private residentPhotoObjectUrl: string | null = null;

  // =========================================
  // ARCHIVED VERIFICATION REQUEST
  // =========================================

  isArchived = false;
  archivedAt: Date | null = null;

  // =========================================
  // BARANGAY CERTIFICATE VERIFICATION
  // =========================================

  isCertificateRequest = false;
  certificateScreeningPassed = false;
  expandedCertificate = false;

  // =========================================
  // LEGACY VERIFICATION IMAGE FIELDS
  // =========================================

  frontSampleSelected = false;
  backSampleSelected = false;

  // =========================================
  // PROTECTED VERIFICATION IMAGES
  // =========================================

  hasFrontImage = false;
  hasBackImage = false;

  frontImageUrl: string | null = null;
  backImageUrl: string | null = null;

  isLoadingImages = false;
  imageErrorMessage = '';

  // =========================================
  // ADMINISTRATOR STATES
  // =========================================

  isLoading = true;
  isProcessing = false;

  errorMessage = '';
  successMessage = '';

  // =========================================
  // COMPONENT INITIALIZATION
  // =========================================

  ngOnInit(): void {

    this.routeSubscription =
      this.route.paramMap.subscribe(() => {
        void this.loadResident();
      });

    this.unsubscribeAuth = onAuthStateChanged(
      auth,
      user => {

        if (
          this.activeAdminUid !== null &&
          user?.uid !== this.activeAdminUid
        ) {
          void this.loadResident();
        }

      }
    );

  }

  // =========================================
  // VALIDATE CURRENT PAGE AND SESSION
  // =========================================

  private isCurrentLoad(
    version: number,
    adminUid?: string
  ): boolean {

    return (
      !this.destroyed &&
      this.loadVersion === version &&
      (
        adminUid === undefined ||
        auth.currentUser?.uid === adminUid
      )
    );

  }

  // =========================================
  // FORMAT DISPLAY VALUES
  // =========================================

  private readText(
    value: unknown,
    fallback = 'Not provided'
  ): string {

    return (
      typeof value === 'string' &&
      value.trim().length > 0
    )
      ? value.trim()
      : fallback;

  }

  formatStatus(status: string): string {

    switch (status) {

      case 'resident':
        return 'Resident';

      case 'pending':
        return 'Pending';

      case 'approved':
        return 'Approved';

      case 'rejected':
        return 'Rejected';

      case 'not_submitted':
        return 'Not Submitted';

      default:
        return 'Unknown';

    }

  }

  get documentTypeLabel(): string {

    if (!this.hasVerificationRequest) {
      return 'No verification request';
    }

    return this.isCertificateRequest
      ? 'Barangay Certificate of Residency'
      : 'Legacy Verification Images';

  }

  // =========================================
  // EXPAND CERTIFICATE PREVIEW
  // =========================================

  toggleCertificatePreview(): void {

    if (!this.frontImageUrl) {
      return;
    }

    this.expandedCertificate =
      !this.expandedCertificate;

  }

  // =========================================
  // RELEASE VERIFICATION IMAGE URLS
  // =========================================

  private clearImageUrls(): void {

    if (this.frontImageUrl) {
      URL.revokeObjectURL(this.frontImageUrl);
      this.frontImageUrl = null;
    }

    if (this.backImageUrl) {
      URL.revokeObjectURL(this.backImageUrl);
      this.backImageUrl = null;
    }

  }

  // =========================================
  // NEW: RELEASE RESIDENT PROFILE PHOTO
  // =========================================

  private clearResidentPhoto(): void {

    this.residentPhotoController?.abort();
    this.residentPhotoController = null;

    if (this.residentPhotoObjectUrl) {

      URL.revokeObjectURL(
        this.residentPhotoObjectUrl
      );

      this.residentPhotoObjectUrl = null;

    }

    this.residentPhotoUrl = null;
    this.isLoadingResidentPhoto = false;

  }

  // =========================================
  // NEW: VALIDATE GOOGLE PHOTO URL
  // =========================================

  private getSafeGooglePhotoURL(
    value: unknown
  ): string | null {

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
  // NEW: LOAD ACTUAL RESIDENT PROFILE PHOTO
  // =========================================

  private async loadResidentPhoto(
    residentUid: string,
    adminUid: string,
    version: number
  ): Promise<void> {

    if (
      !this.isCurrentLoad(version, adminUid) ||
      this.resident?.uid !== residentUid
    ) {
      return;
    }

    this.clearResidentPhoto();

    const controller = new AbortController();

    this.residentPhotoController = controller;
    this.isLoadingResidentPhoto = true;

    this.changeDetector.markForCheck();

    const isCurrentRequest = () => (
      this.isCurrentLoad(version, adminUid) &&
      this.activeAdminUid === adminUid &&
      this.resident?.uid === residentUid &&
      this.residentPhotoController === controller &&
      !controller.signal.aborted
    );

    try {

      const admin = auth.currentUser;

      if (!admin || admin.uid !== adminUid) {
        return;
      }

      const token = await getIdToken(admin);

      if (!isCurrentRequest()) {
        return;
      }

      const endpoint = buildBackendApiUrl(
        '/api/profile/resident-photo/' +
        encodeURIComponent(residentUid)
      );

      const response = await fetch(endpoint, {
        method: 'GET',

        headers: {
          Authorization: `Bearer ${token}`
        },

        cache: 'no-store',
        signal: controller.signal
      });

      if (!isCurrentRequest()) {
        await response.body?.cancel();
        return;
      }

      // No photo available.
      // Retain the default account icon.

      if (response.status === 404) {
        await response.body?.cancel();
        return;
      }

      if (!response.ok) {

        await response.body?.cancel();

        throw new Error(
          `Resident photo request failed: HTTP ${response.status}`
        );

      }

      const contentType = response.headers
        .get('content-type')
        ?.split(';')[0]
        .trim()
        .toLowerCase();

      // =====================================
      // GOOGLE PROVIDER PHOTO FALLBACK
      // =====================================

      if (contentType === 'application/json') {

        const result = await response.json();

        if (!isCurrentRequest()) {
          return;
        }

        if (result?.source === 'google') {

          this.residentPhotoUrl =
            this.getSafeGooglePhotoURL(
              result.photoURL
            );

        }

        return;

      }

      // =====================================
      // PROTECTED CLOUDINARY PROFILE PHOTO
      // =====================================

      if (
        contentType !== 'image/jpeg' &&
        contentType !== 'image/png'
      ) {

        await response.body?.cancel();

        throw new Error(
          'Unexpected resident profile photo format.'
        );

      }

      const reportedLength =
        response.headers.get('content-length');

      if (
        reportedLength !== null &&
        Number(reportedLength) > 5 * 1024 * 1024
      ) {

        await response.body?.cancel();

        throw new Error(
          'Resident profile photo exceeds the size limit.'
        );

      }

      const blob = await response.blob();

      if (!isCurrentRequest()) {
        return;
      }

      if (
        blob.size === 0 ||
        blob.size > 5 * 1024 * 1024
      ) {

        throw new Error(
          'Invalid resident profile photo size.'
        );

      }

      this.residentPhotoObjectUrl =
        URL.createObjectURL(blob);

      this.residentPhotoUrl =
        this.residentPhotoObjectUrl;

    } catch (error: unknown) {

      if (isCurrentRequest()) {

        console.warn(
          'Unable to load resident profile photo:',
          error
        );

      }

    } finally {

      if (
        this.residentPhotoController === controller
      ) {

        this.residentPhotoController = null;

        if (this.isCurrentLoad(version, adminUid)) {

          this.isLoadingResidentPhoto = false;

          this.changeDetector.markForCheck();

        }

      }

    }

  }

  // =========================================
  // NEW: PROFILE PHOTO ERROR FALLBACK
  // =========================================

  onResidentPhotoError(event: Event): void {

    const image = event.target;

    if (
      !(image instanceof HTMLImageElement) ||
      !this.residentPhotoUrl ||
      image.getAttribute('src') !== this.residentPhotoUrl
    ) {
      return;
    }

    this.clearResidentPhoto();

    this.changeDetector.markForCheck();

  }

  // =========================================
  // LOAD RESIDENT INFORMATION
  // =========================================

  async loadResident(): Promise<void> {

    if (this.destroyed) {
      return;
    }

    const version = ++this.loadVersion;

    this.imageController?.abort();
    this.imageController = null;

    this.clearResidentPhoto();

    this.activeAdminUid = null;

    this.isLoading = true;
    this.isProcessing = false;

    this.errorMessage = '';
    this.successMessage = '';

    this.resident = null;

    this.hasVerificationRequest = false;
    this.requestStatus = '';

    this.submittedAt = null;
    this.submittedTimestamp = null;

    this.demoOnly = false;

    this.isArchived = false;
    this.archivedAt = null;

    this.isCertificateRequest = false;
    this.certificateScreeningPassed = false;
    this.expandedCertificate = false;

    this.frontSampleSelected = false;
    this.backSampleSelected = false;

    this.hasFrontImage = false;
    this.hasBackImage = false;

    this.isLoadingImages = false;
    this.imageErrorMessage = '';

    this.clearImageUrls();

    this.changeDetector.markForCheck();

    let imageResidentUid: string | null = null;
    let imageAdminUid: string | null = null;

    try {

      await auth.authStateReady();

      if (!this.isCurrentLoad(version)) {
        return;
      }

      const admin = auth.currentUser;

      if (!admin) {

        this.errorMessage =
          'Please sign in as administrator.';

        return;

      }

      this.activeAdminUid = admin.uid;

      const uid =
        this.route.snapshot.paramMap.get('uid');

      if (!uid) {

        this.errorMessage =
          'Resident ID not found.';

        return;

      }

      const db = getFirestore(auth.app);

      // =====================================
      // GET RESIDENT PROFILE
      // =====================================

      const userRef = doc(db, 'users', uid);

      const userSnap =
        await getDocFromServer(userRef);

      if (!this.isCurrentLoad(version, admin.uid)) {
        return;
      }

      if (!userSnap.exists()) {

        this.errorMessage =
          'Resident profile not found.';

        return;

      }

      const userData = userSnap.data();

      if (
        userData['role'] !== 'resident' ||
        userData['uid'] !== uid
      ) {

        this.errorMessage =
          'This is not a valid resident account.';

        return;

      }

      this.resident = {
        uid,

        displayName: this.readText(
          userData['displayName'],
          'Unknown Resident'
        ),

        email: this.readText(
          userData['email'],
          'No email available'
        ),

        phoneNumber: this.readText(
          userData['phoneNumber']
        ),

        role: 'resident',

        verificationStatus: this.readText(
          userData['verificationStatus'],
          'unknown'
        )
      };

      // =====================================
      // NEW: LOAD RESIDENT AVATAR INDEPENDENTLY
      // =====================================

      void this.loadResidentPhoto(
        uid,
        admin.uid,
        version
      );

      // =====================================
      // GET VERIFICATION REQUEST
      // =====================================

      const requestRef = doc(
        db,
        'verificationRequests',
        uid
      );

      const requestSnap =
        await getDocFromServer(requestRef);

      if (!this.isCurrentLoad(version, admin.uid)) {
        return;
      }

      if (!requestSnap.exists()) {

        this.errorMessage =
          'Verification request not found.';

        return;

      }

      const requestData = requestSnap.data();

      if (requestData['uid'] !== uid) {

        this.errorMessage =
          'Verification request identity mismatch.';

        return;

      }

      this.hasVerificationRequest = true;

      this.requestStatus = this.readText(
        requestData['status'],
        'unknown'
      );

      this.demoOnly =
        requestData['demoOnly'] === true;

      // =====================================
      // ARCHIVE INFORMATION
      // =====================================

      this.isArchived =
        requestData['isArchived'] === true;

      const archivedTimestamp =
        requestData['archivedAt'];

      this.archivedAt =
        archivedTimestamp instanceof Timestamp
          ? archivedTimestamp.toDate()
          : null;

      // =====================================
      // CERTIFICATE VERIFICATION
      // =====================================

      this.isCertificateRequest =
        requestData['documentType'] ===
        'barangay_certificate_of_residency';

      this.certificateScreeningPassed =
        requestData['certificateScreeningPassed'] === true;

      // =====================================
      // DETECT PROTECTED CLOUDINARY IMAGES
      // =====================================

      this.hasFrontImage =
        typeof requestData['frontImagePublicId'] === 'string' &&
        requestData['frontImagePublicId'].length > 0 &&
        requestData['imageDeliveryType'] === 'authenticated';

      this.hasBackImage =
        typeof requestData['backImagePublicId'] === 'string' &&
        requestData['backImagePublicId'].length > 0 &&
        requestData['imageDeliveryType'] === 'authenticated';

      // Preserve legacy verification compatibility.

      this.frontSampleSelected =
        requestData['frontSampleSelected'] === true ||
        this.hasFrontImage;

      this.backSampleSelected =
        requestData['backSampleSelected'] === true ||
        this.hasBackImage;

      const timestamp = requestData['submittedAt'];

      this.submittedTimestamp =
        timestamp instanceof Timestamp
          ? timestamp
          : null;

      this.submittedAt =
        this.submittedTimestamp?.toDate() ?? null;

      if (
        this.hasFrontImage ||
        (
          !this.isCertificateRequest &&
          this.hasBackImage
        )
      ) {

        imageResidentUid = uid;
        imageAdminUid = admin.uid;

      }

    } catch (error: unknown) {

      if (!this.isCurrentLoad(version)) {
        return;
      }

      console.error(
        'User details error:',
        error
      );

      if (
        error instanceof FirebaseError &&
        error.code === 'permission-denied'
      ) {

        this.errorMessage =
          'Permission denied. Administrator access required.';

      } else {

        this.errorMessage =
          'Unable to load resident information.';

      }

    } finally {

      if (this.isCurrentLoad(version)) {

        this.isLoading = false;

        this.changeDetector.markForCheck();

      }

    }

    // Verification images load independently.

    if (
      imageResidentUid &&
      imageAdminUid &&
      this.isCurrentLoad(version, imageAdminUid)
    ) {

      await this.loadProtectedImages(
        imageResidentUid,
        imageAdminUid,
        version
      );

    }

  }

  // =========================================
  // FETCH PROTECTED VERIFICATION IMAGE
  // =========================================

  private async fetchProtectedImage(
    uid: string,
    side: ImageSide,
    token: string,
    signal: AbortSignal
  ): Promise<string> {

    const url =
      `${this.imageEndpoint}/${encodeURIComponent(uid)}/${side}`;

    const response = await fetch(url, {

      method: 'GET',

      headers: {
        Authorization: `Bearer ${token}`
      },

      cache: 'no-store',
      signal

    });

    if (!response.ok) {

      throw new Error(
        `Unable to load ${side} image (HTTP ${response.status}).`
      );

    }

    const contentType = response.headers
      .get('content-type')
      ?.split(';')[0]
      .trim();

    if (
      contentType !== 'image/jpeg' &&
      contentType !== 'image/png'
    ) {

      throw new Error(
        `Unexpected response for ${side} image.`
      );

    }

    const blob = await response.blob();

    if (
      blob.size === 0 ||
      blob.size > 5 * 1024 * 1024
    ) {

      throw new Error(
        `Invalid ${side} image size.`
      );

    }

    return URL.createObjectURL(blob);

  }

  // =========================================
  // LOAD PROTECTED VERIFICATION IMAGES
  // =========================================

  private async loadProtectedImages(
    uid: string,
    adminUid: string,
    version: number
  ): Promise<void> {

    if (!this.isCurrentLoad(version, adminUid)) {
      return;
    }

    this.imageController?.abort();

    const controller = new AbortController();

    this.imageController = controller;

    this.isLoadingImages = true;
    this.imageErrorMessage = '';

    this.changeDetector.markForCheck();

    try {

      const admin = auth.currentUser;

      if (!admin || admin.uid !== adminUid) {

        throw new Error(
          'Administrator session not found.'
        );

      }

      const token = await getIdToken(admin);

      if (
        !this.isCurrentLoad(version, adminUid) ||
        controller.signal.aborted
      ) {
        return;
      }

      const results = await Promise.allSettled([

        this.hasFrontImage
          ? this.fetchProtectedImage(
              uid,
              'front',
              token,
              controller.signal
            )
          : Promise.resolve(null),

        this.hasBackImage && !this.isCertificateRequest
          ? this.fetchProtectedImage(
              uid,
              'back',
              token,
              controller.signal
            )
          : Promise.resolve(null)

      ]);

      if (
        !this.isCurrentLoad(version, adminUid) ||
        controller.signal.aborted
      ) {

        for (const result of results) {

          if (
            result.status === 'fulfilled' &&
            result.value
          ) {

            URL.revokeObjectURL(result.value);

          }

        }

        return;

      }

      const [frontResult, backResult] = results;

      const failures: string[] = [];

      if (frontResult.status === 'fulfilled') {

        this.frontImageUrl = frontResult.value;

      } else {

        failures.push('front');

        console.error(
          'Front verification image error:',
          frontResult.reason
        );

      }

      if (backResult.status === 'fulfilled') {

        this.backImageUrl = backResult.value;

      } else {

        failures.push('back');

        console.error(
          'Back verification image error:',
          backResult.reason
        );

      }

      if (failures.length > 0) {

        this.imageErrorMessage =
          'Unable to display the protected verification image.';

      }

    } catch (error: unknown) {

      if (
        !this.isCurrentLoad(version, adminUid) ||
        controller.signal.aborted
      ) {
        return;
      }

      console.error(
        'Protected image loading error:',
        error
      );

      this.imageErrorMessage =
        'Unable to load protected verification images. Please check the backend and try again.';

    } finally {

      if (this.imageController === controller) {

        this.imageController = null;

        if (this.isCurrentLoad(version, adminUid)) {

          this.isLoadingImages = false;

          this.changeDetector.markForCheck();

        }

      }

    }

  }

  // =========================================
  // CHECK REQUEST REVIEW ELIGIBILITY
  // =========================================

  get canReview(): boolean {

    if (
      this.isLoading ||
      this.isProcessing ||
      this.resident === null ||
      !this.hasVerificationRequest ||
      !this.activeAdminUid ||
      auth.currentUser?.uid !== this.activeAdminUid
    ) {
      return false;
    }

    const validAccountStatus = [
      'not_submitted',
      'pending'
    ].includes(
      this.resident.verificationStatus
    );

    // Preserve review permissions, including
    // archived pending verification requests.

    return (
      validAccountStatus &&
      this.requestStatus === 'pending' &&
      this.demoOnly
    );

  }

  // =========================================
  // CHECK ORIGINAL SUBMISSION TIMESTAMP
  // =========================================

  private isSameSubmission(
    original: Timestamp | null,
    current: unknown
  ): boolean {

    if (original === null) {
      return !(current instanceof Timestamp);
    }

    return (
      current instanceof Timestamp &&
      original.isEqual(current)
    );

  }

  // =========================================
  // ADMINISTRATOR APPROVAL / REJECTION
  // =========================================

  async reviewResident(
    decision: 'approved' | 'rejected'
  ): Promise<void> {

    if (
      !this.canReview ||
      !this.resident ||
      (
        decision !== 'approved' &&
        decision !== 'rejected'
      )
    ) {
      return;
    }

    const admin = auth.currentUser;

    if (!admin) {
      return;
    }

    const residentUid = this.resident.uid;
    const version = this.loadVersion;

    const originalSubmission =
      this.submittedTimestamp;

    const confirmed = window.confirm(

      `This is a simulated review using test data only.\n\n` +

      `Do you want to ${decision === 'approved' ? 'ACCEPT' : 'DECLINE'} ` +

      `this resident's demo application?`

    );

    if (!confirmed) {
      return;
    }

    this.isProcessing = true;
    this.errorMessage = '';
    this.successMessage = '';

    this.changeDetector.markForCheck();

    try {

      const db = getFirestore(auth.app);

      const userRef = doc(
        db,
        'users',
        residentUid
      );

      const requestRef = doc(
        db,
        'verificationRequests',
        residentUid
      );

      // =====================================
      // ATOMIC VERIFICATION STATUS UPDATE
      // =====================================

      const archiveInformation =
        await runTransaction(

          db,

          async transaction => {

            const userSnapshot =
              await transaction.get(userRef);

            const requestSnapshot =
              await transaction.get(requestRef);

            if (
              !this.isCurrentLoad(version, admin.uid) ||
              this.activeAdminUid !== admin.uid
            ) {

              throw new Error(
                'Administrator session changed.'
              );

            }

            if (
              !userSnapshot.exists() ||
              !requestSnapshot.exists()
            ) {

              throw new Error(
                'The resident or verification request no longer exists.'
              );

            }

            const userData = userSnapshot.data();

            const requestData = requestSnapshot.data();

            if (
              userData['uid'] !== residentUid ||
              userData['role'] !== 'resident' ||
              requestData['uid'] !== residentUid ||
              requestData['demoOnly'] !== true ||

              ![
                'not_submitted',
                'pending'
              ].includes(
                userData['verificationStatus']
              ) ||

              requestData['status'] !== 'pending'
            ) {

              throw new Error(
                'This application is no longer eligible for review. Refresh the page.'
              );

            }

            // Prevent stale review decisions
            // after a different submission.

            if (
              !this.isSameSubmission(
                originalSubmission,
                requestData['submittedAt']
              )
            ) {

              throw new Error(
                'This application has changed. Refresh the page before reviewing it.'
              );

            }

            transaction.update(userRef, {
              verificationStatus: decision
            });

            // Preserve archive and certificate metadata.

            transaction.update(requestRef, {
              status: decision,
              reviewedBy: admin.uid,
              reviewedAt: serverTimestamp()
            });

            const archivedTimestamp =
              requestData['archivedAt'];

            return {

              isArchived:
                requestData['isArchived'] === true,

              archivedAt:
                archivedTimestamp instanceof Timestamp
                  ? archivedTimestamp.toDate()
                  : null

            };

          }

        );

      if (
        !this.isCurrentLoad(version, admin.uid) ||
        !this.resident
      ) {
        return;
      }

      this.resident = {
        ...this.resident,
        verificationStatus: decision
      };

      this.requestStatus = decision;

      this.isArchived =
        archiveInformation.isArchived;

      this.archivedAt =
        archiveInformation.archivedAt;

      this.successMessage =
        decision === 'approved'
          ? 'Demo application accepted successfully.'
          : 'Demo application declined successfully.';

    } catch (error: unknown) {

      if (!this.isCurrentLoad(version, admin.uid)) {
        return;
      }

      console.error(
        'Review error:',
        error
      );

      if (error instanceof FirebaseError) {

        this.errorMessage =
          error.code === 'permission-denied'
            ? 'Permission denied. Check administrator permissions and request status.'
            : 'Unable to save the review decision. Please try again.';

      } else if (error instanceof Error) {

        this.errorMessage = error.message;

      } else {

        this.errorMessage =
          'Unable to save the review decision. Please try again.';

      }

    } finally {

      if (this.isCurrentLoad(version, admin.uid)) {

        this.isProcessing = false;

        this.changeDetector.markForCheck();

      }

    }

  }

  // =========================================
  // COMPONENT CLEANUP
  // =========================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.loadVersion++;

    this.activeAdminUid = null;

    this.routeSubscription?.unsubscribe();
    this.unsubscribeAuth?.();

    this.imageController?.abort();
    this.imageController = null;

    this.clearImageUrls();

    this.clearResidentPhoto();

  }

}
