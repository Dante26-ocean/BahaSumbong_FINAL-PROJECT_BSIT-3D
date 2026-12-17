
import {
  Component,
  NgZone,
  OnInit,
  OnDestroy
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import {
  onAuthStateChanged,
  User,
  Unsubscribe
} from 'firebase/auth';

import {
  doc,
  getDocFromServer,
  updateDoc
} from 'firebase/firestore';

import {
  auth,
  db
} from '../../../firebase';

import {
  buildBackendApiUrl
} from '../../../config/backend-api.config';

@Component({
  selector: 'app-edit-profile',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './edit-profile.html',
  styleUrl: './edit-profile.css',
})
export class EditProfile implements OnInit, OnDestroy {

  // ==========================================
  // RESIDENT PROFILE INFORMATION
  // ==========================================

  displayName = '';
  email = '';
  phoneNumber = '';
  address = '';

  photoURL: string | null = null;

  verificationStatus = '';

  private residentUid = '';

  private originalDisplayName = '';
  private originalPhoneNumber = '';
  private originalAddress = '';

  private storedDisplayName = '';

  // ==========================================
  // PROFILE PHOTO STATES
  // ==========================================

  selectedPhoto: File | null = null;

  selectedPhotoPreviewUrl: string | null = null;

  private savedPhotoObjectUrl: string | null = null;

  private sessionController: AbortController | null = null;

  photoLoadWarning = '';

  readonly maximumPhotoBytes = 3 * 1024 * 1024;

  private readonly maximumDownloadBytes =
    5 * 1024 * 1024;

  private readonly allowedPhotoTypes = [
    'image/jpeg',
    'image/png'
  ];

  // ==========================================
  // VALIDATION LIMITS
  // ==========================================

  readonly phoneNumberPattern =
    '^([+]?[0-9]{7,15})?$';

  readonly maximumAddressLength = 200;

  // ==========================================
  // COMPONENT STATES
  // ==========================================

  isLoading = true;
  isSaving = false;
  isAuthorized = false;

  errorMessage = '';
  successMessage = '';

  private unsubscribeAuth: Unsubscribe | null = null;

  private currentLoadId = 0;

  private isDestroyed = false;

  constructor(
    private readonly ngZone: NgZone
  ) {}

  // ==========================================
  // PROFILE PHOTO DISPLAY
  // ==========================================

  get displayedPhotoUrl(): string | null {

    return (
      this.selectedPhotoPreviewUrl ||
      this.photoURL
    );

  }

  // ==========================================
  // CHECK UNSAVED TEXT CHANGES
  // ==========================================

  get hasUnsavedTextChanges(): boolean {

    return (
      this.displayName.trim() !==
        this.originalDisplayName ||

      this.phoneNumber.trim() !==
        this.originalPhoneNumber ||

      this.address.trim() !==
        this.originalAddress
    );

  }

  // ==========================================
  // CHECK ALL UNSAVED CHANGES
  // ==========================================

  get hasUnsavedChanges(): boolean {

    return (
      this.hasUnsavedTextChanges ||
      this.selectedPhoto !== null
    );

  }

  // ==========================================
  // PHONE NUMBER VALIDATION
  // ==========================================

  get isPhoneNumberValid(): boolean {

    return new RegExp(
      this.phoneNumberPattern
    ).test(
      this.phoneNumber.trim()
    );

  }

  // ==========================================
  // ADDRESS VALIDATION
  // ==========================================

  get isAddressValid(): boolean {

    return (
      this.address.trim().length <=
      this.maximumAddressLength
    );

  }

  // ==========================================
  // VERIFY CURRENT COMPONENT SESSION
  // ==========================================

  private isCurrentSession(
    loadId: number,
    uid: string
  ): boolean {

    return (
      !this.isDestroyed &&
      loadId === this.currentLoadId &&
      auth.currentUser?.uid === uid
    );

  }

  // ==========================================
  // INITIALIZE COMPONENT
  // ==========================================

  ngOnInit(): void {

    this.unsubscribeAuth = onAuthStateChanged(

      auth,

      (user) => {

        if (this.isDestroyed) {
          return;
        }

        void this.loadResidentProfile(user);

      },

      () => {

        if (this.isDestroyed) {
          return;
        }

        this.currentLoadId++;

        this.ngZone.run(() => {

          this.sessionController?.abort();
          this.sessionController = null;

          this.clearSelectedPhoto();
          this.releaseSavedPhoto();

          this.photoURL = null;

          this.isLoading = false;
          this.isSaving = false;
          this.isAuthorized = false;

          this.residentUid = '';

          this.displayName = '';
          this.email = '';
          this.phoneNumber = '';
          this.address = '';
          this.verificationStatus = '';

          this.originalDisplayName = '';
          this.originalPhoneNumber = '';
          this.originalAddress = '';
          this.storedDisplayName = '';

          this.successMessage = '';
          this.photoLoadWarning = '';

          this.errorMessage =
            'Unable to verify your account.';

        });

      }

    );

  }

  // ==========================================
  // LOAD RESIDENT PROFILE
  // ==========================================

  private async loadResidentProfile(
    user: User | null
  ): Promise<void> {

    if (this.isDestroyed) {
      return;
    }

    const loadId = ++this.currentLoadId;

    // Cancel requests from the previous session.

    this.sessionController?.abort();

    const controller = new AbortController();

    this.sessionController = controller;

    this.ngZone.run(() => {

      this.clearSelectedPhoto();
      this.releaseSavedPhoto();

      this.isLoading = true;
      this.isSaving = false;
      this.isAuthorized = false;

      this.displayName = '';
      this.email = '';
      this.phoneNumber = '';
      this.address = '';

      this.photoURL = null;

      this.verificationStatus = '';

      this.residentUid = '';

      this.originalDisplayName = '';
      this.originalPhoneNumber = '';
      this.originalAddress = '';

      this.storedDisplayName = '';

      this.errorMessage = '';
      this.successMessage = '';
      this.photoLoadWarning = '';

    });

    if (!user) {

      this.ngZone.run(() => {

        this.isLoading = false;

        this.errorMessage =
          'Please sign in to edit your profile.';

      });

      return;

    }

    try {

      // ======================================
      // FIRESTORE REFERENCES
      // ======================================

      const userRef = doc(
        db,
        'users',
        user.uid
      );

      const verificationRef = doc(
        db,
        'verificationRequests',
        user.uid
      );

      const [
        userSnapshot,
        verificationSnapshot
      ] = await Promise.all([

        getDocFromServer(userRef),

        getDocFromServer(verificationRef)

      ]);

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      // ======================================
      // VALIDATE EXISTING ACCOUNT
      // ======================================

      if (
        !userSnapshot.exists() ||
        !verificationSnapshot.exists()
      ) {

        this.ngZone.run(() => {

          this.isLoading = false;

          this.errorMessage =
            'Your resident account could not be found.';

        });

        return;

      }

      const userData =
        userSnapshot.data();

      const verificationData =
        verificationSnapshot.data();

      const isApprovedResident =

        userData['uid'] === user.uid &&

        userData['role'] === 'resident' &&

        userData['verificationStatus'] ===
          'approved' &&

        verificationData['uid'] === user.uid &&

        verificationData['status'] ===
          'approved';

      if (!isApprovedResident) {

        this.ngZone.run(() => {

          this.isLoading = false;

          this.errorMessage =
            'Only approved residents can edit their profile.';

        });

        return;

      }

      // ======================================
      // PREPARE PROFILE INFORMATION
      // ======================================

      const rawFirestoreName =

        typeof userData['displayName'] === 'string'

          ? userData['displayName']

          : '';

      const firestoreName =
        rawFirestoreName.trim();

      const googleName =
        user.displayName?.trim() || '';

      const currentName =
        firestoreName || googleName || '';

      const currentEmail =

        user.email ||

        (
          typeof userData['email'] === 'string'

            ? userData['email']

            : ''
        );

      const currentPhoneNumber =

        typeof userData['phoneNumber'] === 'string'

          ? userData['phoneNumber'].trim()

          : '';

      const currentAddress =

        typeof userData['address'] === 'string'

          ? userData['address'].trim()

          : '';

      // ======================================
      // STORE PROFILE INFORMATION
      // ======================================

      this.ngZone.run(() => {

        this.residentUid = user.uid;

        this.displayName = currentName;

        this.originalDisplayName =
          currentName;

        this.storedDisplayName =
          rawFirestoreName;

        this.email = currentEmail;

        // Keep the Google picture as fallback.

        this.photoURL = user.photoURL;

        this.phoneNumber =
          currentPhoneNumber;

        this.originalPhoneNumber =
          currentPhoneNumber;

        this.address =
          currentAddress;

        this.originalAddress =
          currentAddress;

        this.verificationStatus =
          'approved';

        this.isAuthorized = true;

        this.errorMessage = '';

      });

      // ======================================
      // LOAD SAVED CUSTOM PROFILE PHOTO
      // ======================================

      if (userData['profilePhoto']) {

        await this.loadSavedProfilePhoto(

          user,

          loadId,

          controller.signal

        );

      }

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      this.ngZone.run(() => {

        this.isLoading = false;

      });

    } catch (error) {

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      console.error(
        'Failed to load edit profile:',
        error
      );

      this.ngZone.run(() => {

        this.isLoading = false;

        this.isAuthorized = false;

        this.errorMessage =
          'Unable to load your profile. Please try again.';

      });

    }

  }

  // ==========================================
  // LOAD PROTECTED PROFILE PHOTO
  // ==========================================

  private async loadSavedProfilePhoto(

    user: User,

    loadId: number,

    sessionSignal: AbortSignal

  ): Promise<void> {

    try {

      const token = await user.getIdToken();

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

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

            sessionSignal,

            AbortSignal.timeout(45000)

          ])

        }

      );

      if (!response.ok) {

        await response.body?.cancel();

        throw new Error(
          'Unable to retrieve saved profile photo.'
        );

      }

      const imageBlob =
        await response.blob();

      if (

        !this.allowedPhotoTypes.includes(
          imageBlob.type
        ) ||

        imageBlob.size === 0 ||

        imageBlob.size >
          this.maximumDownloadBytes

      ) {

        throw new Error(
          'Invalid saved profile photo.'
        );

      }

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      const objectUrl =
        URL.createObjectURL(imageBlob);

      this.ngZone.run(() => {

        this.releaseSavedPhoto();

        this.savedPhotoObjectUrl =
          objectUrl;

        this.photoURL =
          objectUrl;

        this.photoLoadWarning = '';

      });

    } catch {

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      // Do not prevent profile editing
      // if the custom photo cannot be loaded.

      this.ngZone.run(() => {

        this.photoLoadWarning =
          'Unable to load your custom profile photo. ' +
          'Your Google profile photo is used as a fallback when available.';

      });

    }

  }

  // ==========================================
  // SELECT A NEW PROFILE PHOTO
  // ==========================================

  selectProfilePhoto(event: Event): void {

    const input =
      event.target as HTMLInputElement;

    const file =
      input.files?.[0] || null;

    // Allow the same file to be selected again.

    input.value = '';

    if (

      !file ||

      this.isDestroyed ||

      this.isLoading ||

      this.isSaving ||

      !this.isAuthorized ||

      auth.currentUser?.uid !==
        this.residentUid

    ) {
      return;
    }

    this.errorMessage = '';
    this.successMessage = '';

    // Remove the previous unsaved selection.

    this.clearSelectedPhoto();

    // ======================================
    // VALIDATE IMAGE FORMAT
    // ======================================

    if (!this.allowedPhotoTypes.includes(
      file.type
    )) {

      this.errorMessage =
        'Only JPG, JPEG and PNG photos are allowed.';

      return;

    }

    // ======================================
    // VALIDATE IMAGE SIZE
    // ======================================

    if (file.size === 0) {

      this.errorMessage =
        'The selected photo is empty.';

      return;

    }

    if (file.size > this.maximumPhotoBytes) {

      this.errorMessage =
        'Profile photo must be 3 MB or smaller.';

      return;

    }

    // ======================================
    // CREATE LOCAL PHOTO PREVIEW
    // ======================================

    try {

      this.selectedPhotoPreviewUrl =
        URL.createObjectURL(file);

      this.selectedPhoto = file;

    } catch {

      this.clearSelectedPhoto();

      this.errorMessage =
        'Unable to preview the selected photo.';

    }

  }

  // ==========================================
  // UPLOAD SELECTED PROFILE PHOTO
  // ==========================================

  private async uploadSelectedProfilePhoto(

    file: File,

    user: User,

    loadId: number,

    sessionSignal: AbortSignal

  ): Promise<void> {

    const token =
      await user.getIdToken();

    if (!this.isCurrentSession(
      loadId,
      user.uid
    )) {

      throw new Error(
        'Your session has changed.'
      );

    }

    // ======================================
    // PREPARE MULTIPART FORM DATA
    // ======================================

    const formData = new FormData();

    formData.append(
      'photo',
      file,
      file.name
    );

    // ======================================
    // SEND PHOTO TO NODE.JS BACKEND
    // ======================================

    const response = await fetch(

      buildBackendApiUrl(
        '/api/profile/photo'
      ),

      {

        method: 'POST',

        headers: {

          Authorization: `Bearer ${token}`

        },

        // Do not manually set Content-Type.
        // The browser creates the multipart boundary.

        body: formData,

        cache: 'no-store',

        signal: AbortSignal.any([

          sessionSignal,

          AbortSignal.timeout(90000)

        ])

      }

    );

    const result =
      await response.json().catch(() => null);

    if (

      !response.ok ||

      result?.status !== 'success' ||

      result?.hasProfilePhoto !== true

    ) {

      throw new Error(

        typeof result?.message === 'string'

          ? result.message

          : 'Unable to confirm the profile photo upload.'

      );

    }

  }

  // ==========================================
  // SAVE RESIDENT PROFILE
  // ==========================================

  async saveProfile(): Promise<void> {

    if (

      this.isDestroyed ||

      this.isSaving ||

      this.isLoading ||

      !this.isAuthorized

    ) {
      return;
    }

    this.errorMessage = '';
    this.successMessage = '';

    // ======================================
    // NORMALIZE EDITABLE INFORMATION
    // ======================================

    const updatedName =
      this.displayName.trim();

    const updatedPhoneNumber =
      this.phoneNumber.trim();

    const updatedAddress =
      this.address.trim();

    // ======================================
    // VALIDATE DISPLAY NAME
    // ======================================

    if (updatedName.length < 2) {

      this.errorMessage =
        'Your name must contain at least 2 characters.';

      return;

    }

    if (updatedName.length > 100) {

      this.errorMessage =
        'Your name must not exceed 100 characters.';

      return;

    }

    // ======================================
    // VALIDATE PHONE NUMBER
    // ======================================

    if (!this.isPhoneNumberValid) {

      this.errorMessage =
        'Enter a valid phone number containing ' +
        '7 to 15 digits, with an optional leading + sign.';

      return;

    }

    // ======================================
    // VALIDATE ADDRESS
    // ======================================

    if (!this.isAddressValid) {

      this.errorMessage =
        'Your address must not exceed 200 characters.';

      return;

    }

    // ======================================
    // VALIDATE AUTHENTICATED USER
    // ======================================

    const currentUser =
      auth.currentUser;

    const sessionController =
      this.sessionController;

    if (

      !currentUser ||

      currentUser.uid !== this.residentUid ||

      !sessionController ||

      sessionController.signal.aborted

    ) {

      this.errorMessage =
        'Your session has changed. Please sign in again.';

      return;

    }

    // ======================================
    // CHECK UNSAVED CHANGES
    // ======================================

    if (!this.hasUnsavedChanges) {

      this.successMessage =
        'No changes to save.';

      return;

    }

    const hasTextChanges =
      this.hasUnsavedTextChanges;

    const photoToUpload =
      this.selectedPhoto;

    const loadId =
      this.currentLoadId;

    let textChangesSaved = false;

    let photoUploadStarted = false;

    // ======================================
    // PREPARE PERMITTED FIRESTORE UPDATES
    // ======================================

    const profileUpdates: {

      displayName?: string;

      phoneNumber?: string;

      address?: string;

    } = {};

    if (hasTextChanges) {

      if (
        updatedName !==
        this.storedDisplayName
      ) {

        profileUpdates.displayName =
          updatedName;

      }

      if (
        updatedPhoneNumber !==
        this.originalPhoneNumber
      ) {

        profileUpdates.phoneNumber =
          updatedPhoneNumber;

      }

      if (
        updatedAddress !==
        this.originalAddress
      ) {

        profileUpdates.address =
          updatedAddress;

      }

    }

    this.isSaving = true;

    try {

      // ====================================
      // SAVE PERSONAL INFORMATION FIRST
      // ====================================

      if (Object.keys(profileUpdates).length > 0) {

        const userRef = doc(
          db,
          'users',
          currentUser.uid
        );

        await updateDoc(

          userRef,

          profileUpdates

        );

        if (!this.isCurrentSession(
          loadId,
          currentUser.uid
        )) {
          return;
        }

        this.ngZone.run(() => {

          this.displayName =
            updatedName;

          this.originalDisplayName =
            updatedName;

          this.storedDisplayName =
            updatedName;

          this.phoneNumber =
            updatedPhoneNumber;

          this.originalPhoneNumber =
            updatedPhoneNumber;

          this.address =
            updatedAddress;

          this.originalAddress =
            updatedAddress;

        });

        textChangesSaved = true;

      }

      // ====================================
      // UPLOAD SELECTED PROFILE PHOTO
      // ====================================

      if (photoToUpload) {

        photoUploadStarted = true;

        await this.uploadSelectedProfilePhoto(

          photoToUpload,

          currentUser,

          loadId,

          sessionController.signal

        );

        if (!this.isCurrentSession(
          loadId,
          currentUser.uid
        )) {
          return;
        }

        this.ngZone.run(() => {

          // Release the previous downloaded photo.

          this.releaseSavedPhoto();

          // The selected preview is now the saved
          // picture for this component session.

          this.savedPhotoObjectUrl =
            this.selectedPhotoPreviewUrl;

          this.photoURL =
            this.savedPhotoObjectUrl;

          // Transfer ownership of the preview URL.
          // Do not revoke it while it is displayed.

          this.selectedPhotoPreviewUrl = null;

          this.selectedPhoto = null;

          this.photoLoadWarning = '';

        });

      }

      // ====================================
      // SUCCESS MESSAGE
      // ====================================

      if (!this.isCurrentSession(
        loadId,
        currentUser.uid
      )) {
        return;
      }

      this.ngZone.run(() => {

        this.errorMessage = '';

        this.successMessage =

          photoToUpload && textChangesSaved

            ? 'Your profile and profile photo have been updated successfully.'

            : photoToUpload

              ? 'Your profile photo has been updated successfully.'

              : textChangesSaved

                ? 'Your profile has been updated successfully.'

                : 'No changes to save.';

      });

    } catch (error) {

      if (!this.isCurrentSession(
        loadId,
        currentUser.uid
      )) {
        return;
      }

      console.error(
        'Failed to update resident profile.'
      );

      this.ngZone.run(() => {

        this.successMessage = '';

        if (photoUploadStarted) {

          const detail =

            error instanceof Error

              ? error.message

              : 'Unable to confirm the photo upload.';

          this.errorMessage =

            (
              textChangesSaved

                ? 'Personal information was saved, but the photo upload could not be confirmed. '

                : 'The photo upload could not be confirmed. '
            ) +

            detail +

            ' Refresh to check the saved photo before retrying.';

        } else {

          this.errorMessage =
            'Unable to update your profile. Please try again.';

        }

      });

    } finally {

      if (this.isCurrentSession(
        loadId,
        currentUser.uid
      )) {

        this.ngZone.run(() => {

          this.isSaving = false;

        });

      }

    }

  }

  // ==========================================
  // CLEAR UNSAVED PHOTO SELECTION
  // ==========================================

  private clearSelectedPhoto(): void {

    if (this.selectedPhotoPreviewUrl) {

      URL.revokeObjectURL(
        this.selectedPhotoPreviewUrl
      );

      this.selectedPhotoPreviewUrl = null;

    }

    this.selectedPhoto = null;

  }

  // ==========================================
  // RELEASE SAVED PHOTO OBJECT URL
  // ==========================================

  private releaseSavedPhoto(): void {

    if (this.savedPhotoObjectUrl) {

      URL.revokeObjectURL(
        this.savedPhotoObjectUrl
      );

      this.savedPhotoObjectUrl = null;

    }

  }

  // ==========================================
  // RESET UNSAVED CHANGES
  // ==========================================

  resetChanges(): void {

    if (

      this.isSaving ||

      this.isLoading ||

      !this.isAuthorized

    ) {
      return;
    }

    this.displayName =
      this.originalDisplayName;

    this.phoneNumber =
      this.originalPhoneNumber;

    this.address =
      this.originalAddress;

    // Restore the previously saved profile photo.

    this.clearSelectedPhoto();

    this.errorMessage = '';
    this.successMessage = '';

  }

  // ==========================================
  // CLEAN UP COMPONENT
  // ==========================================

  ngOnDestroy(): void {

    this.isDestroyed = true;

    this.currentLoadId++;

    this.sessionController?.abort();

    this.sessionController = null;

    if (this.unsubscribeAuth) {

      this.unsubscribeAuth();

      this.unsubscribeAuth = null;

    }

    // Clean up temporary browser photo URLs.

    this.clearSelectedPhoto();

    this.releaseSavedPhoto();

  }

}
