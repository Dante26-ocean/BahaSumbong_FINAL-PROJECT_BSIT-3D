
import {
  Component,
  OnInit,
  OnDestroy,
  ElementRef,
  ViewChild,
  inject,
  signal
} from '@angular/core';

import { DatePipe } from '@angular/common';

import {
  ActivatedRoute,
  RouterLink
} from '@angular/router';

import { MatIconModule } from '@angular/material/icon';

import type { User } from 'firebase/auth';

import {
  doc,
  onSnapshot,
  Timestamp,
  Unsubscribe
} from 'firebase/firestore';

import { auth, db } from '../../../firebase';

import {
  buildBackendApiUrl
} from '../../../config/backend-api.config';

import {
  ResidentProfileService
} from '../../../services/resident-profile.service';

// =========================================
// COMMUNITY REPORT STRUCTURE
// =========================================

interface CommunityReport {
  id: string;
  residentId: string;

  title: string;
  problemType: string;
  problemLevel: string;

  description: string;

  address: string;
  locationDescription: string;

  latitude: number | null;
  longitude: number | null;

  status: string;
  createdAt: Date | null;
  updatedAt: Date | null;

  photoCount: number;
}

// =========================================
// PROTECTED REPORT PHOTO
// =========================================

interface ProtectedPhoto {
  index: number;
  url: string;
}

@Component({
  selector: 'app-report-details',
  imports: [
    DatePipe,
    RouterLink,
    MatIconModule
  ],
  templateUrl: './report-details.html',
  styleUrl: './report-details.css',
})
export class ReportDetails implements OnInit, OnDestroy {

  private readonly route =
    inject(ActivatedRoute);

  // =========================================
  // CENTRALIZED RESIDENT PROFILE SERVICE
  // =========================================

  private readonly profileService =
    inject(ResidentProfileService);

  // =========================================
  // REPORT INFORMATION
  // =========================================

  readonly report =
    signal<CommunityReport | null>(null);

  readonly isLoading = signal(true);

  readonly errorMessage = signal('');

  // =========================================
  // SIDEBAR AND MOBILE NAVIGATION
  // =========================================

  sidebarCollapsed = false;

  mobileMenuOpen = false;

  // =========================================
  // SYNCHRONIZED RESIDENT ACCOUNT
  // =========================================

  private get synchronizedProfile() {

    const profile =
      this.profileService.profile();

    // Prevent displaying another resident's
    // profile information.

    if (
      !profile ||
      auth.currentUser?.uid !== profile.uid
    ) {
      return null;
    }

    return profile;

  }

  get displayName(): string {

    return (
      this.synchronizedProfile?.displayName ||
      'Resident'
    );

  }

  get accountEmail(): string {

    return (
      this.synchronizedProfile?.email ||
      ''
    );

  }

  get accountPhotoUrl(): string | null {

    return (
      this.synchronizedProfile?.photoURL ||
      null
    );

  }

  // =========================================
  // SIDEBAR AND MOBILE MENU CONTROLS
  // =========================================

  toggleSidebar(): void {

    this.sidebarCollapsed =
      !this.sidebarCollapsed;

  }

  toggleMobileMenu(): void {

    this.mobileMenuOpen =
      !this.mobileMenuOpen;

  }

  closeMobileMenu(): void {

    this.mobileMenuOpen = false;

  }

  // =========================================
  // HUMAN-READABLE PROBLEM TYPE
  // =========================================

  problemTypeLabel(problemType: string): string {

    switch (problemType) {

      case 'flooding':
        return 'Flooding';

      case 'blocked_drainage':
        return 'Clogged Drainage';

      case 'damaged_drainage':
        return 'Broken Drain / Gutter';

      case 'overflowing_water':
        return 'Overflowing Water';

      case 'others':
        return 'Others';

      case 'unknown':
      case '':
        return 'Unknown Problem Type';

      default:
        return problemType.replace(/_/g, ' ');

    }

  }

  // =========================================
  // HUMAN-READABLE PROBLEM LEVEL
  // =========================================

  problemLevelLabel(problemLevel: string): string {

    switch (problemLevel) {

      case 'minor':
        return 'Minor';

      case 'medium':
        return 'Medium';

      case 'high':
        return 'High';

      default:
        return 'Not specified';

    }

  }

  // =========================================
  // HUMAN-READABLE REPORT STATUS
  // =========================================

  statusLabel(status: string): string {

    switch (status) {

      case 'pending':
        return 'Pending';

      case 'in_progress':
        return 'In Progress';

      case 'resolved':
        return 'Resolved';

      case 'rejected':
        return 'Rejected';

      default:
        return 'Unknown';

    }

  }

  // =========================================
  // SUPPORTING PHOTO STATES
  // =========================================

  readonly photoUrls =
    signal<ProtectedPhoto[]>([]);

  // =========================================
  // PROTECTED PHOTO VIEWER
  // =========================================

  @ViewChild('photoViewer')
  private photoViewer?:
    ElementRef<HTMLDialogElement>;

  readonly selectedPhotoPosition =
    signal(0);

  // Open an existing protected photo.

  openPhotoViewer(position: number): void {

    const dialog =
      this.photoViewer?.nativeElement;

    if (
      !dialog ||
      !this.photoUrls()[position]
    ) {
      return;
    }

    this.selectedPhotoPosition.set(position);

    if (!dialog.open) {

      dialog.showModal();

    }

  }

  // Close the photo viewer.

  closePhotoViewer(): void {

    const dialog =
      this.photoViewer?.nativeElement;

    if (dialog?.open) {

      dialog.close();

    }

  }

  // Navigate between already-loaded photos.

  changePhoto(direction: number): void {

    const count =
      this.photoUrls().length;

    if (!count) {
      return;
    }

    this.selectedPhotoPosition.update(

      position =>

        (position + direction + count) % count

    );

  }

  // Close when clicking outside the viewer.

  onPhotoViewerBackdrop(event: MouseEvent): void {

    if (
      event.target ===
        this.photoViewer?.nativeElement
    ) {

      this.closePhotoViewer();

    }

  }

  // =========================================
  // PROTECTED PHOTO STATES
  // =========================================

  readonly isLoadingPhotos =
    signal(false);

  readonly photoError =
    signal('');

  private photoAbortController:
    AbortController | null = null;

  // Avoid downloading photos again when
  // only the report status changes.

  private photoFingerprint:
    string | null = null;

  // =========================================
  // FIRESTORE LISTENER
  // =========================================

  private unsubscribeReport:
    Unsubscribe | null = null;

  private destroyed = false;

  // =========================================
  // COMPONENT INITIALIZATION
  // =========================================

  ngOnInit(): void {

    void this.loadReportDetails();

  }

  ngOnDestroy(): void {

    this.destroyed = true;

    // Stop Firestore updates.

    this.unsubscribeReport?.();

    this.unsubscribeReport = null;

    // Cancel downloads and release report
    // image URLs.

    this.resetProtectedPhotos();

    // The centralized profile service manages
    // its own profile photo and authentication
    // lifecycle.

  }

  // =========================================
  // LOAD REPORT DETAILS
  // =========================================

  private async loadReportDetails(): Promise<void> {

    try {

      const reportId =
        this.route.snapshot.paramMap.get(
          'reportId'
        );

      if (!reportId) {

        this.errorMessage.set(
          'No report ID was provided.'
        );

        this.isLoading.set(false);

        return;

      }

      // Wait for Firebase Authentication.

      await auth.authStateReady();

      if (this.destroyed) {
        return;
      }

      const currentUser =
        auth.currentUser;

      if (!currentUser) {

        this.errorMessage.set(
          'Please sign in to view this report.'
        );

        this.isLoading.set(false);

        return;

      }

      // Reference the selected report.

      const reportRef = doc(

        db,

        'reports',

        reportId

      );

      // Listen for real-time Firestore updates.

      this.unsubscribeReport = onSnapshot(

        reportRef,

        (snapshot) => {

          if (this.destroyed) {
            return;
          }

          // =================================
          // REPORT DOES NOT EXIST
          // =================================

          if (!snapshot.exists()) {

            this.report.set(null);

            this.resetProtectedPhotos();

            this.errorMessage.set(
              'Report not found.'
            );

            this.isLoading.set(false);

            return;

          }

          const data =
            snapshot.data();

          // =================================
          // VERIFY REPORT OWNERSHIP
          // =================================

          if (
            data['residentId'] !==
              currentUser.uid
          ) {

            this.report.set(null);

            this.resetProtectedPhotos();

            this.errorMessage.set(
              'You do not have permission to view this report.'
            );

            this.isLoading.set(false);

            return;

          }

          // Backend and Firestore rules provide
          // the actual access enforcement.

          // =================================
          // PROCESS TIMESTAMPS
          // =================================

          const createdAt =
            data['createdAt'];

          const updatedAt =
            data['updatedAt'];

          // =================================
          // PROCESS MAP COORDINATES
          // =================================

          const latitude =

            typeof data['latitude'] === 'number'

              ? data['latitude']

              : null;

          const longitude =

            typeof data['longitude'] === 'number'

              ? data['longitude']

              : null;

          // =================================
          // PROCESS PHOTO REFERENCES
          // =================================

          const photoReferences =

            Array.isArray(data['reportPhotos'])

              ? data['reportPhotos']

              : [];

          // =================================
          // PROCESS TITLE AND PROBLEM TYPE
          // =================================

          const problemType =

            typeof data['problemType'] === 'string'

              ? data['problemType']

              : 'unknown';

          const savedTitle =

            typeof data['title'] === 'string'

              ? data['title'].trim()

              : '';

          // =================================
          // UPDATE REPORT INFORMATION
          // =================================

          this.report.set({

            id: snapshot.id,

            residentId: data['residentId'],

            // Older reports use the problem type
            // when no title was saved.

            title:

              savedTitle ||

              this.problemTypeLabel(problemType),

            problemType,

            problemLevel:

              typeof data['problemLevel'] === 'string'

                ? data['problemLevel']

                : '',

            description:

              typeof data['description'] === 'string'

                ? data['description']

                : '',

            // =================================
            // RETRIEVE SAVED REPORT ADDRESS
            // =================================

            address:

              typeof data['address'] === 'string'

                ? data['address'].trim()

                : '',

            locationDescription:

              typeof data['locationDescription'] === 'string'

                ? data['locationDescription']

                : '',

            latitude,

            longitude,

            status:

              typeof data['status'] === 'string'

                ? data['status']

                : 'unknown',

            createdAt:

              createdAt instanceof Timestamp

                ? createdAt.toDate()

                : null,

            updatedAt:

              updatedAt instanceof Timestamp

                ? updatedAt.toDate()

                : null,

            photoCount:
              photoReferences.length

          });

          // =================================
          // LOAD PHOTOS ONLY WHEN CHANGED
          // =================================

          const fingerprint =

            snapshot.id + ':' +

            JSON.stringify(photoReferences);

          if (
            this.photoFingerprint !== fingerprint
          ) {

            this.photoFingerprint =
              fingerprint;

            this.beginProtectedPhotoLoading(

              snapshot.id,

              photoReferences.length,

              currentUser

            );

          }

          this.errorMessage.set('');

          this.isLoading.set(false);

        },

        (error) => {

          if (this.destroyed) {
            return;
          }

          console.error(
            'Error retrieving report details:',
            error
          );

          this.report.set(null);

          this.resetProtectedPhotos();

          if (
            error.code === 'permission-denied'
          ) {

            this.errorMessage.set(
              'You do not have permission to view this report.'
            );

          } else {

            this.errorMessage.set(
              'Unable to retrieve report details. ' +
              'Please check your connection.'
            );

          }

          this.isLoading.set(false);

        }

      );

    } catch (error) {

      console.error(
        'Error initializing Report Details:',
        error
      );

      if (!this.destroyed) {

        this.report.set(null);

        this.resetProtectedPhotos();

        this.errorMessage.set(
          'Something went wrong while loading the report.'
        );

        this.isLoading.set(false);

      }

    }

  }

  // =========================================
  // START PROTECTED PHOTO LOADING
  // =========================================

  private beginProtectedPhotoLoading(

    reportId: string,

    photoCount: number,

    currentUser: User

  ): void {

    // Cancel older requests and release old URLs.

    this.discardProtectedPhotos();

    if (photoCount === 0) {
      return;
    }

    // Existing backend maximum: three photos.

    if (photoCount > 3) {

      this.photoError.set(
        'This report contains an unsupported photo count.'
      );

      return;

    }

    const controller =
      new AbortController();

    this.photoAbortController =
      controller;

    this.isLoadingPhotos.set(true);

    void this.fetchProtectedPhotos(

      reportId,

      photoCount,

      currentUser,

      controller

    );

  }

  // =========================================
  // FETCH AUTHENTICATED REPORT PHOTOS
  // =========================================

  private async fetchProtectedPhotos(

    reportId: string,

    photoCount: number,

    currentUser: User,

    controller: AbortController

  ): Promise<void> {

    const loadedPhotos: ProtectedPhoto[] = [];

    try {

      // Retrieve the current Firebase login token.

      const firebaseToken =
        await currentUser.getIdToken();

      if (
        controller.signal.aborted ||
        this.destroyed
      ) {
        return;
      }

      // Download each protected photo.

      for (
        let index = 0;
        index < photoCount;
        index++
      ) {

        // Centralized backend photo URL.

        const endpoint = buildBackendApiUrl(

          '/api/reports/' +

          encodeURIComponent(reportId) +

          '/photos/' +

          index

        );

        const response = await fetch(

          endpoint,

          {

            method: 'GET',

            headers: {

              Authorization:
                `Bearer ${firebaseToken}`

            },

            cache: 'no-store',

            signal: controller.signal

          }

        );

        // =================================
        // HANDLE BACKEND ERROR
        // =================================

        if (!response.ok) {

          throw new Error(

            'Photo ' + (index + 1) +

            ' could not be loaded. HTTP ' +

            response.status

          );

        }

        // =================================
        // VALIDATE RESPONSE TYPE
        // =================================

        const contentType =

          response.headers

            .get('content-type')

            ?.split(';')[0]

            .trim()

            .toLowerCase();

        if (

          contentType !== 'image/jpeg' &&

          contentType !== 'image/png'

        ) {

          throw new Error(
            'The backend returned an invalid image type.'
          );

        }

        // Convert protected response into a Blob.

        const imageBlob =
          await response.blob();

        if (
          controller.signal.aborted ||
          this.destroyed
        ) {
          return;
        }

        // Create a temporary browser image URL.

        const objectUrl =
          URL.createObjectURL(imageBlob);

        loadedPhotos.push({

          index,

          url: objectUrl

        });

      }

      if (
        controller.signal.aborted ||
        this.destroyed
      ) {
        return;
      }

      // All photos loaded successfully.

      this.photoUrls.set([
        ...loadedPhotos
      ]);

      // Ownership of URLs is transferred
      // to the component state.

      loadedPhotos.length = 0;

      this.photoError.set('');

    } catch (error) {

      if (
        controller.signal.aborted ||
        this.destroyed
      ) {
        return;
      }

      console.error(
        'Protected report photo loading failed:',
        error
      );

      this.photoError.set(

        error instanceof Error

          ? error.message

          : 'Unable to load supporting photos.'

      );

    } finally {

      // Release temporary URLs that were not
      // transferred to component state.

      for (const photo of loadedPhotos) {

        URL.revokeObjectURL(
          photo.url
        );

      }

      if (
        this.photoAbortController === controller
      ) {

        this.photoAbortController = null;

        if (!this.destroyed) {

          this.isLoadingPhotos.set(false);

        }

      }

    }

  }

  // =========================================
  // RETRY FAILED PHOTO DOWNLOAD
  // =========================================

  retryPhotoLoading(): void {

    const currentReport =
      this.report();

    const currentUser =
      auth.currentUser;

    if (

      !currentReport ||

      !currentUser ||

      currentReport.photoCount === 0

    ) {
      return;
    }

    this.beginProtectedPhotoLoading(

      currentReport.id,

      currentReport.photoCount,

      currentUser

    );

  }

  // =========================================
  // RELEASE PROTECTED IMAGE URLS
  // =========================================

  private discardProtectedPhotos(): void {

    // Close the viewer before releasing photos.

    this.closePhotoViewer();

    // Cancel an existing request.

    this.photoAbortController?.abort();

    this.photoAbortController = null;

    // Release browser object URLs.

    for (const photo of this.photoUrls()) {

      URL.revokeObjectURL(
        photo.url
      );

    }

    this.photoUrls.set([]);

    this.isLoadingPhotos.set(false);

    this.photoError.set('');

  }

  // =========================================
  // RESET PHOTO STATE
  // =========================================

  private resetProtectedPhotos(): void {

    this.photoFingerprint = null;

    this.discardProtectedPhotos();

  }

}
