
import {
  Component,
  OnInit,
  OnDestroy,
  signal,
  computed,
  inject
} from '@angular/core';

import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import {
  onAuthStateChanged,
  User,
  Unsubscribe
} from 'firebase/auth';

import { FirebaseError } from 'firebase/app';

import {
  doc,
  getDocFromServer,
  runTransaction
} from 'firebase/firestore';

import { auth, db } from '../../../firebase';

import {
  buildBackendApiUrl
} from '../../../config/backend-api.config';

import {
  AdminLayout
} from '../../../shared-components/admin-layout/admin-layout';

// ==========================================
// ADMINISTRATOR PROFILE STRUCTURE
// ==========================================

interface AdministratorProfile {
  uid: string;
  displayName: string;
  email: string;
  role: 'admin';
  phoneNumber: string;
  address: string;
  photoURL: string;
}

interface ProfileDraft {
  displayName: string;
  phoneNumber: string;
  address: string;
}

type EditableField =
  | 'displayName'
  | 'phoneNumber'
  | 'address';

@Component({
  selector: 'app-profile',

  imports: [
    RouterLink,
    MatIconModule
  ],

  templateUrl: './profile.html',
  styleUrl: './profile.css',
})

export class Profile implements OnInit, OnDestroy {

  // ==========================================
  // PERSISTENT ADMINISTRATOR LAYOUT
  // ==========================================

  readonly sharedLayout = inject(
    AdminLayout,
    {
      optional: true
    }
  );

  // ==========================================
  // ADMINISTRATOR PROFILE STATE
  // ==========================================

  readonly adminProfile =
    signal<AdministratorProfile | null>(null);

  readonly isLoading = signal(true);

  readonly isSaving = signal(false);

  readonly errorMessage = signal('');

  readonly saveErrorMessage = signal('');

  readonly successMessage = signal('');

  // ==========================================
  // PROFILE PHOTO STATE
  // ==========================================

  private readonly maxPhotoBytes =
    3 * 1024 * 1024;

  readonly selectedPhoto =
    signal<File | null>(null);

  readonly photoPreviewURL = signal('');

  readonly photoErrorMessage = signal('');

  readonly displayedPhotoURL = computed(() => {

    return (

      this.photoPreviewURL() ||

      (
        this.sharedLayout

          ? this.sharedLayout.adminPhotoURL()

          : this.adminProfile()?.photoURL || ''
      )

    );

  });

  readonly isLoadingPhoto = computed(() => {

    return (
      this.sharedLayout?.isLoadingAdminPhoto()
      ?? false
    );

  });

  // ==========================================
  // EDITABLE PROFILE DRAFT
  // ==========================================

  readonly draft = signal<ProfileDraft>({
    displayName: '',
    phoneNumber: '',
    address: ''
  });

  readonly editingField =
    signal<EditableField | null>(null);

  // ==========================================
  // CHECK UNSAVED TEXT CHANGES
  // ==========================================

  readonly hasTextChanges = computed(() => {

    const profile = this.adminProfile();

    const draft = this.draft();

    if (!profile) {
      return false;
    }

    return (

      draft.displayName.trim() !==
        profile.displayName ||

      draft.phoneNumber.trim() !==
        profile.phoneNumber ||

      draft.address.trim() !==
        profile.address

    );

  });

  // ==========================================
  // CHECK TEXT OR PHOTO CHANGES
  // ==========================================

  readonly hasChanges = computed(() => {

    return (

      this.hasTextChanges() ||

      this.selectedPhoto() !== null

    );

  });

  // ==========================================
  // SAVE BUTTON VALIDATION
  // ==========================================

  readonly canSave = computed(() => {

    const draft = this.draft();

    const name =
      draft.displayName.trim();

    const phone =
      draft.phoneNumber.trim();

    const address =
      draft.address.trim();

    return (

      this.adminProfile() !== null &&

      !this.isLoading() &&

      !this.isSaving() &&

      this.hasChanges() &&

      (
        !this.hasTextChanges() ||

        (
          name.length >= 2 &&

          name.length <= 100 &&

          phone.length <= 25 &&

          (
            phone === '' ||
            /^[+0-9(). -]+$/.test(phone)
          ) &&

          address.length <= 250
        )
      )

    );

  });

  // ==========================================
  // FIREBASE AUTHENTICATION LISTENER
  // ==========================================

  private unsubscribeAuth:
    Unsubscribe | null = null;

  private destroyed = false;

  private currentLoadId = 0;

  // ==========================================
  // INITIALIZE COMPONENT
  // ==========================================

  ngOnInit(): void {

    this.unsubscribeAuth = onAuthStateChanged(

      auth,

      user => {

        void this.loadAdministratorProfile(user);

      },

      error => {

        if (this.destroyed) {
          return;
        }

        this.currentLoadId++;

        console.error(
          'Administrator authentication error:',
          error
        );

        this.clearProfile();

        this.errorMessage.set(
          'Unable to verify your administrator account.'
        );

        this.isLoading.set(false);

      }

    );

  }

  // ==========================================
  // CLEAR PROFILE INFORMATION
  // ==========================================

  private clearProfile(): void {

    this.clearSelectedPhoto();

    this.adminProfile.set(null);

    this.draft.set({
      displayName: '',
      phoneNumber: '',
      address: ''
    });

    this.editingField.set(null);

    this.isSaving.set(false);

    this.saveErrorMessage.set('');

    this.successMessage.set('');

  }

  // ==========================================
  // VALIDATE CURRENT ADMINISTRATOR SESSION
  // ==========================================

  private isCurrentSession(
    loadId: number,
    uid: string
  ): boolean {

    return (

      !this.destroyed &&

      loadId === this.currentLoadId &&

      auth.currentUser?.uid === uid

    );

  }

  // ==========================================
  // LOAD ADMINISTRATOR PROFILE
  // ==========================================

  private async loadAdministratorProfile(
    user: User | null,
    refreshPhoto = false
  ): Promise<void> {

    if (this.destroyed) {
      return;
    }

    const loadId =
      ++this.currentLoadId;

    this.isLoading.set(true);

    this.errorMessage.set('');

    this.clearProfile();

    if (!user) {

      this.errorMessage.set(
        'Please sign in as an administrator.'
      );

      this.isLoading.set(false);

      return;

    }

    try {

      const adminRef = doc(
        db,
        'users',
        user.uid
      );

      const adminSnapshot =
        await getDocFromServer(adminRef);

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      if (!adminSnapshot.exists()) {

        this.errorMessage.set(
          'Administrator account not found.'
        );

        return;

      }

      const adminData =
        adminSnapshot.data();

      // Verify administrator role and UID.

      if (
        adminData['uid'] !== user.uid ||
        adminData['role'] !== 'admin'
      ) {

        this.errorMessage.set(
          'Administrator access is required.'
        );

        return;

      }

      const firestoreDisplayName =

        typeof adminData['displayName'] === 'string'

          ? adminData['displayName'].trim()

          : '';

      const firebaseDisplayName =
        user.displayName?.trim() || '';

      const displayName =

        firestoreDisplayName ||

        firebaseDisplayName ||

        'Administrator';

      const email =

        user.email ||

        (
          typeof adminData['email'] === 'string'

            ? adminData['email']

            : ''
        );

      const phoneNumber =

        typeof adminData['phoneNumber'] === 'string'

          ? adminData['phoneNumber'].trim()

          : user.phoneNumber || '';

      const address =

        typeof adminData['address'] === 'string'

          ? adminData['address'].trim()

          : '';

      const photoURL =
        this.getSafePhotoURL(user.photoURL);

      const profile: AdministratorProfile = {

        uid: user.uid,

        displayName,

        email,

        role: 'admin',

        phoneNumber,

        address,

        photoURL

      };

      this.adminProfile.set(profile);

      this.resetDraft(profile);

      this.errorMessage.set('');

      // The persistent layout already retrieves
      // the saved photo during initialization.
      // Reload it when Refresh Profile is requested.

      if (
        refreshPhoto &&
        this.sharedLayout?.adminReady()
      ) {

        void this.sharedLayout.refreshAdminPhoto(

          user.uid,

          Boolean(adminData['profilePhoto'])

        ).then(loaded => {

          if (

            !loaded &&

            adminData['profilePhoto'] &&

            this.isCurrentSession(
              loadId,
              user.uid
            )

          ) {

            this.photoErrorMessage.set(
              'Unable to display your saved profile photo. Please try refreshing again.'
            );

          }

        });

      }

    } catch (error) {

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      console.error(
        'Unable to load administrator profile:',
        error
      );

      this.adminProfile.set(null);

      this.errorMessage.set(
        'Unable to retrieve your profile. ' +
        'Please check your connection and try again.'
      );

    } finally {

      if (this.isCurrentSession(
        loadId,
        user.uid
      )) {

        this.isLoading.set(false);

      }

    }

  }

  // ==========================================
  // VALIDATE EXISTING PHOTO URL
  // ==========================================

  private getSafePhotoURL(
    value: string | null
  ): string {

    if (!value) {
      return '';
    }

    try {

      const url = new URL(value);

      return url.protocol === 'https:'
        ? url.href
        : '';

    } catch {

      return '';

    }

  }

  // ==========================================
  // OPEN PROFILE PHOTO SELECTOR
  // ==========================================

  openPhotoSelector(
    input: HTMLInputElement
  ): void {

    if (
      this.isSaving() ||
      !this.adminProfile()
    ) {
      return;
    }

    this.photoErrorMessage.set('');

    // Allow selecting the same file again.

    input.value = '';

    input.click();

  }

  // ==========================================
  // SELECT AND PREVIEW PROFILE PHOTO
  // ==========================================

  onPhotoSelected(
    event: Event
  ): void {

    const input =
      event.target as HTMLInputElement;

    const file =
      input.files?.[0];

    input.value = '';

    if (
      !file ||
      this.isSaving() ||
      !this.adminProfile()
    ) {
      return;
    }

    this.photoErrorMessage.set('');

    this.saveErrorMessage.set('');

    this.successMessage.set('');

    // JPG and PNG only.

    if (![
      'image/jpeg',
      'image/png'
    ].includes(file.type)) {

      this.photoErrorMessage.set(
        'Please select a JPG or PNG photo.'
      );

      return;

    }

    // Maximum allowed size: 3 MB.

    if (
      file.size === 0 ||
      file.size > this.maxPhotoBytes
    ) {

      this.photoErrorMessage.set(
        'Profile photo must be a valid image of 3 MB or smaller.'
      );

      return;

    }

    // Release the previous unsaved preview.

    this.clearSelectedPhoto();

    // This URL is used only for the local preview.
    // It is never stored in Firestore.

    const previewURL =
      URL.createObjectURL(file);

    this.selectedPhoto.set(file);

    this.photoPreviewURL.set(previewURL);

  }

  // ==========================================
  // CLEAR UNSAVED PHOTO SELECTION
  // ==========================================

  private clearSelectedPhoto(): void {

    const previousURL =
      this.photoPreviewURL();

    if (previousURL) {

      URL.revokeObjectURL(previousURL);

    }

    this.photoPreviewURL.set('');

    this.selectedPhoto.set(null);

    this.photoErrorMessage.set('');

  }

  removeSelectedPhoto(): void {

    if (this.isSaving()) {
      return;
    }

    this.clearSelectedPhoto();

    this.saveErrorMessage.set('');

    this.successMessage.set('');

  }

  // ==========================================
  // HANDLE PHOTO DISPLAY ERRORS
  // ==========================================

  onProfilePhotoError(event: Event): void {

    const image =
      event.target as HTMLImageElement;

    if (
      image.getAttribute('src') !==
      this.displayedPhotoURL()
    ) {
      return;
    }

    if (this.photoPreviewURL()) {

      this.clearSelectedPhoto();

      this.photoErrorMessage.set(
        'The selected image could not be displayed. Please choose another photo.'
      );

      return;

    }

    if (this.sharedLayout) {

      this.sharedLayout.onAdminPhotoError();

    } else {

      this.adminProfile.update(profile => {

        return profile

          ? {
              ...profile,
              photoURL: ''
            }

          : null;

      });

    }

  }

  // ==========================================
  // RESET EDITABLE PROFILE FIELDS
  // ==========================================

  private resetDraft(
    profile: AdministratorProfile
  ): void {

    this.draft.set({

      displayName:
        profile.displayName,

      phoneNumber:
        profile.phoneNumber,

      address:
        profile.address

    });

    this.editingField.set(null);

  }

  // ==========================================
  // ACTIVATE INDIVIDUAL FIELD EDITING
  // ==========================================

  startEditing(
    field: EditableField,
    input: HTMLInputElement
  ): void {

    if (
      this.isSaving() ||
      !this.adminProfile()
    ) {
      return;
    }

    this.editingField.set(field);

    this.successMessage.set('');

    this.saveErrorMessage.set('');

    input.focus();

    input.select();

  }

  finishEditing(
    field: EditableField
  ): void {

    if (
      this.editingField() === field
    ) {

      this.editingField.set(null);

    }

  }

  // ==========================================
  // UPDATE FORM DRAFT
  // ==========================================

  updateField(
    field: EditableField,
    event: Event
  ): void {

    if (
      this.isSaving() ||
      this.editingField() !== field
    ) {
      return;
    }

    const input =
      event.target as HTMLInputElement;

    this.draft.update(previous => ({

      ...previous,

      [field]: input.value

    }));

    this.saveErrorMessage.set('');

    this.successMessage.set('');

  }

  // ==========================================
  // CANCEL UNSAVED CHANGES
  // ==========================================

  cancelChanges(): void {

    if (this.isSaving()) {
      return;
    }

    const profile =
      this.adminProfile();

    if (!profile) {
      return;
    }

    this.resetDraft(profile);

    this.clearSelectedPhoto();

    this.saveErrorMessage.set('');

    this.successMessage.set('');

  }

  // ==========================================
  // UPLOAD PROFILE PHOTO TO PROTECTED BACKEND
  // ==========================================

  private async uploadProfilePhoto(
    file: File,
    user: User,
    loadId: number
  ): Promise<void> {

    const token =
      await user.getIdToken();

    if (!this.isCurrentSession(
      loadId,
      user.uid
    )) {

      throw new Error(
        'Administrator session changed.'
      );

    }

    const formData = new FormData();

    // Must match the backend's upload.single('photo').

    formData.append(
      'photo',
      file,
      file.name
    );

    const response = await fetch(

      buildBackendApiUrl(
        '/api/profile/photo'
      ),

      {
        method: 'POST',

        headers: {
          Authorization: `Bearer ${token}`
        },

        cache: 'no-store',

        body: formData
      }

    );

    // Do not manually set Content-Type.
    // The browser supplies the multipart boundary.

    if (!response.ok) {

      await response.body?.cancel();

      switch (response.status) {

        case 400:

          throw new Error(
            'Please select a valid JPG or PNG photo of 3 MB or smaller.'
          );

        case 401:

          throw new Error(
            'Your login session has expired. Please sign in again.'
          );

        case 403:

          throw new Error(
            'You do not have permission to upload a profile photo. Check that the updated backend is running.'
          );

        case 409:

          throw new Error(
            'Another profile photo upload is in progress.'
          );

        case 503:

          throw new Error(
            'Profile photo storage is currently unavailable.'
          );

        default:

          throw new Error(
            'Unable to upload your profile photo. Please try again.'
          );

      }

    }

    const result = await response.json();

    if (
      result?.status !== 'success' ||
      result?.hasProfilePhoto !== true
    ) {

      throw new Error(
        'Unable to confirm that your profile photo was saved.'
      );

    }

  }

  // ==========================================
  // SAVE ADMINISTRATOR PROFILE
  // ==========================================

  async saveProfile(
    event: Event
  ): Promise<void> {

    event.preventDefault();

    if (!this.canSave()) {
      return;
    }

    const profile =
      this.adminProfile();

    const user =
      auth.currentUser;

    if (
      !profile ||
      !user ||
      user.uid !== profile.uid
    ) {

      this.saveErrorMessage.set(
        'Administrator session is no longer available.'
      );

      return;

    }

    const loadId = this.currentLoadId;

    const draft = this.draft();

    const photo = this.selectedPhoto();

    const textChanged =
      this.hasTextChanges();

    const updates: ProfileDraft = {

      displayName:
        draft.displayName.trim(),

      phoneNumber:
        draft.phoneNumber.trim(),

      address:
        draft.address.trim()

    };

    this.isSaving.set(true);

    this.editingField.set(null);

    this.saveErrorMessage.set('');

    this.successMessage.set('');

    this.photoErrorMessage.set('');

    let textSaved = false;

    let photoSaved = false;

    try {

      // ======================================
      // SAVE TEXT PROFILE FIELDS
      // ======================================

      // Skip the Firestore transaction when
      // the administrator only changed a photo.

      if (textChanged) {

        const adminRef = doc(
          db,
          'users',
          user.uid
        );

        await runTransaction(

          db,

          async transaction => {

            const snapshot =
              await transaction.get(adminRef);

            if (

              !this.isCurrentSession(
                loadId,
                user.uid
              ) ||

              !snapshot.exists() ||

              snapshot.data()['uid'] !== user.uid ||

              snapshot.data()['role'] !== 'admin'

            ) {

              throw new Error(
                'Administrator authorization required.'
              );

            }

            const current =
              snapshot.data();

            // Avoid a no-op write, which may
            // be rejected by the existing rules.

            if (
              current['displayName'] !== updates.displayName ||

              (current['phoneNumber'] ?? '') !== updates.phoneNumber ||

              (current['address'] ?? '') !== updates.address
            ) {

              transaction.update(
                adminRef,
                {

                  displayName:
                    updates.displayName,

                  phoneNumber:
                    updates.phoneNumber,

                  address:
                    updates.address

                }
              );

            }

          }

        );

        textSaved = true;

        if (!this.isCurrentSession(
          loadId,
          user.uid
        )) {
          return;
        }

        const updatedProfile: AdministratorProfile = {

          ...profile,

          ...updates

        };

        this.adminProfile.set(
          updatedProfile
        );

        this.resetDraft(
          updatedProfile
        );

        if (this.sharedLayout?.adminReady()) {

          this.sharedLayout.adminName.set(
            updatedProfile.displayName
          );

        }

      }

      // ======================================
      // SAVE SELECTED PROFILE PHOTO
      // ======================================

      if (photo) {

        if (!this.sharedLayout?.adminReady()) {

          throw new Error(
            'The administrator layout is not ready. Please reopen your profile.'
          );

        }

        await this.uploadProfilePhoto(

          photo,

          user,

          loadId

        );

        photoSaved = true;

        // Reload the photo from the protected
        // backend into the persistent layout.
        //
        // The sidebar and Profile page both
        // use this shared saved image URL.

        const photoLoaded =
          await this.sharedLayout.refreshAdminPhoto(
            user.uid,
            true
          );

        if (!this.isCurrentSession(
          loadId,
          user.uid
        )) {
          return;
        }

        this.clearSelectedPhoto();

        if (!photoLoaded) {

          this.successMessage.set(
            'Your profile photo was saved successfully.'
          );

          this.photoErrorMessage.set(
            'The saved photo could not be displayed yet. Use Refresh Profile to retrieve it again.'
          );

          return;

        }

      }

      // ======================================
      // SUCCESS MESSAGE
      // ======================================

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      if (textSaved && photoSaved) {

        this.successMessage.set(
          'Your profile and profile photo have been updated successfully.'
        );

      } else if (photoSaved) {

        this.successMessage.set(
          'Your profile photo has been updated successfully.'
        );

      } else {

        this.successMessage.set(
          'Your profile has been updated successfully.'
        );

      }

    } catch (error: unknown) {

      if (!this.isCurrentSession(
        loadId,
        user.uid
      )) {
        return;
      }

      console.error(
        'Unable to save administrator profile:',
        error
      );

      if (

        error instanceof FirebaseError &&

        error.code === 'permission-denied'

      ) {

        this.saveErrorMessage.set(
          'Profile editing is not permitted by the current security rules.'
        );

      } else if (textSaved && photo && !photoSaved) {

        // Preserve successfully saved text fields.
        // Keep the unsaved photo available to retry.

        this.saveErrorMessage.set(

          'Your personal information was saved, but the photo upload failed. ' +

          (
            error instanceof Error

              ? error.message

              : 'Please try saving the photo again.'
          )

        );

      } else {

        this.saveErrorMessage.set(

          error instanceof Error

            ? error.message

            : 'Unable to save your changes. Please try again.'

        );

      }

    } finally {

      if (this.isCurrentSession(
        loadId,
        user.uid
      )) {

        this.isSaving.set(false);

      }

    }

  }

  // ==========================================
  // REFRESH ADMINISTRATOR PROFILE
  // ==========================================

  refreshProfile(): void {

    if (
      this.destroyed ||
      this.isSaving()
    ) {
      return;
    }

    if (this.hasChanges()) {

      const confirmed = window.confirm(
        'Discard your unsaved changes and refresh your profile?'
      );

      if (!confirmed) {
        return;
      }

    }

    void this.loadAdministratorProfile(

      auth.currentUser,

      true

    );

  }

  // ==========================================
  // COMPONENT CLEANUP
  // ==========================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.currentLoadId++;

    this.clearSelectedPhoto();

    this.unsubscribeAuth?.();

    this.unsubscribeAuth = null;

  }

}
