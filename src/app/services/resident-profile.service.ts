
import {
  Injectable,
  OnDestroy,
  signal
} from '@angular/core';

import {
  onAuthStateChanged,
  User,
  Unsubscribe
} from 'firebase/auth';

import {
  doc,
  onSnapshot,
  DocumentData
} from 'firebase/firestore';

import {
  auth,
  db
} from '../firebase';

import {
  buildBackendApiUrl
} from '../config/backend-api.config';

// ==========================================
// RESIDENT PROFILE INTERFACE
// ==========================================

export interface ResidentProfileData {

  uid: string;

  displayName: string;

  email: string;

  phoneNumber: string;

  address: string;

  photoURL: string | null;

  role: 'resident';

  verificationStatus: 'approved';

}

// ==========================================
// CENTRALIZED RESIDENT PROFILE SERVICE
// ==========================================

@Injectable({
  providedIn: 'root'
})
export class ResidentProfileService
  implements OnDestroy {

  // ========================================
  // PRIVATE PROFILE STATES
  // ========================================

  private readonly profileState =
    signal<ResidentProfileData | null>(null);

  private readonly loadingState =
    signal(true);

  private readonly errorState =
    signal('');

  private readonly photoWarningState =
    signal('');

  // ========================================
  // PUBLIC READ-ONLY SIGNALS
  // ========================================

  readonly profile =
    this.profileState.asReadonly();

  readonly isLoading =
    this.loadingState.asReadonly();

  readonly errorMessage =
    this.errorState.asReadonly();

  readonly photoWarning =
    this.photoWarningState.asReadonly();

  // ========================================
  // FIREBASE LISTENERS
  // ========================================

  private unsubscribeAuth:
    Unsubscribe | null = null;

  private unsubscribeUser:
    Unsubscribe | null = null;

  private unsubscribeVerification:
    Unsubscribe | null = null;

  private userData:
    DocumentData | null | undefined;

  private verificationData:
    DocumentData | null | undefined;

  // ========================================
  // PROFILE PHOTO MANAGEMENT
  // ========================================

  private photoObjectUrl:
    string | null = null;

  private photoKey:
    string | null = null;

  private photoController:
    AbortController | null = null;

  private readonly maximumPhotoBytes =
    5 * 1024 * 1024;

  // ========================================
  // SESSION PROTECTION
  // ========================================

  private sessionId = 0;

  private isDestroyed = false;

  // ========================================
  // INITIALIZE AUTH LISTENER
  // ========================================

  constructor() {

    this.unsubscribeAuth =
      onAuthStateChanged(

        auth,

        user => {

          if (this.isDestroyed) {
            return;
          }

          this.startSession(user);

        },

        () => {

          this.resetSession();

          this.loadingState.set(false);

          this.errorState.set(
            'Unable to verify your account.'
          );

        }

      );

  }

  // ========================================
  // CHECK CURRENT SESSION
  // ========================================

  private isCurrentSession(

    sessionId: number,

    uid: string

  ): boolean {

    return (

      !this.isDestroyed &&

      this.sessionId === sessionId &&

      auth.currentUser?.uid === uid

    );

  }

  // ========================================
  // START RESIDENT PROFILE SESSION
  // ========================================

  private startSession(
    user: User | null
  ): void {

    this.resetSession();

    if (!user) {

      this.loadingState.set(false);

      return;

    }

    const sessionId =
      this.sessionId;

    this.loadingState.set(true);

    // ======================================
    // RESIDENT DOCUMENT REFERENCE
    // ======================================

    const userRef = doc(

      db,

      'users',

      user.uid

    );

    // ======================================
    // VERIFICATION DOCUMENT REFERENCE
    // ======================================

    const verificationRef = doc(

      db,

      'verificationRequests',

      user.uid

    );

    // ======================================
    // LISTEN FOR PROFILE CHANGES
    // ======================================

    this.unsubscribeUser =
      onSnapshot(

        userRef,

        {
          includeMetadataChanges: true
        },

        snapshot => {

          if (!this.isCurrentSession(
            sessionId,
            user.uid
          )) {
            return;
          }

          // Use server-confirmed information.

          if (

            snapshot.metadata.fromCache ||

            snapshot.metadata.hasPendingWrites

          ) {
            return;
          }

          this.userData =

            snapshot.exists()

              ? snapshot.data()

              : null;

          this.synchronizeProfile(
            user,
            sessionId
          );

        },

        () => {

          this.handleListenerError(
            sessionId,
            user.uid
          );

        }

      );

    // ======================================
    // LISTEN FOR VERIFICATION CHANGES
    // ======================================

    this.unsubscribeVerification =
      onSnapshot(

        verificationRef,

        {
          includeMetadataChanges: true
        },

        snapshot => {

          if (!this.isCurrentSession(
            sessionId,
            user.uid
          )) {
            return;
          }

          if (

            snapshot.metadata.fromCache ||

            snapshot.metadata.hasPendingWrites

          ) {
            return;
          }

          this.verificationData =

            snapshot.exists()

              ? snapshot.data()

              : null;

          this.synchronizeProfile(
            user,
            sessionId
          );

        },

        () => {

          this.handleListenerError(
            sessionId,
            user.uid
          );

        }

      );

  }

  // ========================================
  // SYNCHRONIZE RESIDENT PROFILE
  // ========================================

  private synchronizeProfile(

    user: User,

    sessionId: number

  ): void {

    if (!this.isCurrentSession(
      sessionId,
      user.uid
    )) {
      return;
    }

    // Wait until both documents are loaded.

    if (

      this.userData === undefined ||

      this.verificationData === undefined

    ) {
      return;
    }

    const userData =
      this.userData;

    const verificationData =
      this.verificationData;

    // ======================================
    // VALIDATE RESIDENT APPROVAL
    // ======================================

    const isApprovedResident =

      userData?.['uid'] === user.uid &&

      userData?.['role'] === 'resident' &&

      userData?.['verificationStatus'] ===
        'approved' &&

      verificationData?.['uid'] ===
        user.uid &&

      verificationData?.['status'] ===
        'approved';

    if (
      !isApprovedResident ||
      !userData
    ) {

      this.profileState.set(null);

      this.clearPhoto();

      this.photoWarningState.set('');

      this.loadingState.set(false);

      this.errorState.set(
        'Approved resident access required.'
      );

      return;

    }

    // ======================================
    // PREPARE SAVED PROFILE INFORMATION
    // ======================================

    const displayName =

      this.readString(
        userData['displayName']
      ) ||

      user.displayName?.trim() ||

      'Resident';

    const email =

      user.email ||

      this.readString(
        userData['email']
      );

    const phoneNumber =
      this.readString(
        userData['phoneNumber']
      );

    const address =
      this.readString(
        userData['address']
      );

    // ======================================
    // CHECK CUSTOM PROFILE PHOTO REFERENCE
    // ======================================

    const photo =
      userData['profilePhoto'];

    const validPhotoReference =

      photo !== null &&

      typeof photo === 'object' &&

      typeof photo.publicId === 'string' &&

      photo.publicId.length > 0 &&

      photo.deliveryType === 'authenticated' &&

      ['jpg', 'jpeg', 'png'].includes(
        photo.format
      );

    const nextPhotoKey =

      validPhotoReference

        ? JSON.stringify([
            photo.publicId,
            photo.format,
            photo.deliveryType
          ])

        : null;

    const photoChanged =
      nextPhotoKey !== this.photoKey;

    // ======================================
    // RELEASE OLD PHOTO WHEN REPLACED
    // ======================================

    if (photoChanged) {

      this.clearPhoto();

      this.photoKey =
        nextPhotoKey;

      this.photoWarningState.set('');

    }

    // ======================================
    // UPDATE CENTRALIZED PROFILE STATE
    // ======================================

    this.profileState.set({

      uid: user.uid,

      displayName,

      email,

      phoneNumber,

      address,

      photoURL:

        this.photoObjectUrl ||

        user.photoURL ||

        null,

      role: 'resident',

      verificationStatus: 'approved'

    });

    this.loadingState.set(false);

    this.errorState.set('');

    // ======================================
    // HANDLE INVALID PHOTO REFERENCES
    // ======================================

    if (photo && !validPhotoReference) {

      this.photoWarningState.set(
        'The saved profile photo reference is invalid.'
      );

    } else if (!nextPhotoKey) {

      this.photoWarningState.set('');

    }

    // ======================================
    // DOWNLOAD ONLY WHEN PHOTO CHANGES
    // ======================================

    if (
      photoChanged &&
      nextPhotoKey
    ) {

      void this.loadProtectedPhoto(

        user,

        sessionId,

        nextPhotoKey

      );

    }

  }

  // ========================================
  // RETRIEVE PROTECTED PROFILE PHOTO
  // ========================================

  private async loadProtectedPhoto(

    user: User,

    sessionId: number,

    photoKey: string

  ): Promise<void> {

    this.photoController?.abort();

    const controller =
      new AbortController();

    this.photoController =
      controller;

    const isCurrentRequest = () =>

      this.isCurrentSession(
        sessionId,
        user.uid
      ) &&

      this.photoController === controller &&

      !controller.signal.aborted &&

      this.photoKey === photoKey;

    try {

      // ====================================
      // RETRIEVE FIREBASE LOGIN TOKEN
      // ====================================

      const token =
        await user.getIdToken();

      if (!isCurrentRequest()) {
        return;
      }

      // ====================================
      // REQUEST PHOTO FROM SECURE BACKEND
      // ====================================

      const response = await fetch(

        buildBackendApiUrl(
          '/api/profile/photo'
        ),

        {

          method: 'GET',

          headers: {

            Authorization: `Bearer ${token}`

          },

          cache: 'no-store',

          signal: AbortSignal.any([

            controller.signal,

            AbortSignal.timeout(45000)

          ])

        }

      );

      if (!response.ok) {

        await response.body?.cancel();

        throw new Error(
          'Unable to retrieve profile photo.'
        );

      }

      // ====================================
      // VALIDATE RETURNED IMAGE
      // ====================================

      const photoBlob =
        await response.blob();

      if (

        ![
          'image/jpeg',
          'image/png'
        ].includes(photoBlob.type) ||

        photoBlob.size === 0 ||

        photoBlob.size >
          this.maximumPhotoBytes

      ) {

        throw new Error(
          'Invalid profile photo response.'
        );

      }

      if (!isCurrentRequest()) {
        return;
      }

      const currentProfile =
        this.profileState();

      if (
        !currentProfile ||
        currentProfile.uid !== user.uid
      ) {
        return;
      }

      // ====================================
      // CREATE PROTECTED BROWSER IMAGE URL
      // ====================================

      const objectUrl =
        URL.createObjectURL(photoBlob);

      this.releasePhotoObjectUrl();

      this.photoObjectUrl =
        objectUrl;

      // ====================================
      // UPDATE ALL CONNECTED COMPONENTS
      // ====================================

      this.profileState.set({

        ...currentProfile,

        photoURL: objectUrl

      });

      this.photoWarningState.set('');

    } catch {

      if (!isCurrentRequest()) {
        return;
      }

      // Keep the Google photo as fallback.

      this.photoWarningState.set(

        'Unable to load your custom profile photo. ' +

        'Your Google profile photo is used when available.'

      );

    } finally {

      if (
        this.photoController === controller
      ) {

        this.photoController = null;

      }

    }

  }

  // ========================================
  // HANDLE FIRESTORE LISTENER ERRORS
  // ========================================

  private handleListenerError(

    sessionId: number,

    uid: string

  ): void {

    if (!this.isCurrentSession(
      sessionId,
      uid
    )) {
      return;
    }

    this.resetSession();

    this.loadingState.set(false);

    this.errorState.set(
      'Unable to load resident profile information.'
    );

  }

  // ========================================
  // READ OPTIONAL TEXT VALUES SAFELY
  // ========================================

  private readString(
    value: unknown
  ): string {

    return (

      typeof value === 'string'

        ? value.trim()

        : ''

    );

  }

  // ========================================
  // RELEASE TEMPORARY IMAGE URL
  // ========================================

  private releasePhotoObjectUrl(): void {

    if (this.photoObjectUrl) {

      URL.revokeObjectURL(
        this.photoObjectUrl
      );

      this.photoObjectUrl = null;

    }

  }

  // ========================================
  // CLEAR PROFILE PHOTO STATE
  // ========================================

  private clearPhoto(): void {

    this.photoController?.abort();

    this.photoController = null;

    this.releasePhotoObjectUrl();

    this.photoKey = null;

  }

  // ========================================
  // RESET PROFILE SESSION
  // ========================================

  private resetSession(): void {

    this.sessionId++;

    if (this.unsubscribeUser) {

      this.unsubscribeUser();

      this.unsubscribeUser = null;

    }

    if (this.unsubscribeVerification) {

      this.unsubscribeVerification();

      this.unsubscribeVerification = null;

    }

    this.userData = undefined;

    this.verificationData = undefined;

    this.profileState.set(null);

    this.clearPhoto();

    this.loadingState.set(true);

    this.errorState.set('');

    this.photoWarningState.set('');

  }

  // ========================================
  // COMPONENT CLEANUP
  // ========================================

  ngOnDestroy(): void {

    this.isDestroyed = true;

    if (this.unsubscribeAuth) {

      this.unsubscribeAuth();

      this.unsubscribeAuth = null;

    }

    this.resetSession();

  }

}
