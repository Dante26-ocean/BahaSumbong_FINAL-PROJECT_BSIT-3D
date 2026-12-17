
import {
  Component,
  OnInit,
  OnDestroy,
  computed,
  signal,
  inject
} from '@angular/core';

import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import {
  collection,
  query,
  where,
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

// =====================================
// REPORT DATA STRUCTURES
// =====================================

type StatusFilter =
  | 'all'
  | 'pending'
  | 'in_progress'
  | 'resolved';

interface CommunityReport {
  id: string;
  title: string;
  problemType: string;
  description: string;
  locationDescription: string;
  status: string;
  createdAt: Date | null;
  photoSignature: string | null;
}

interface CachedThumbnail {
  signature: string;
  url: string;
}

@Component({
  selector: 'app-my-reports',
  imports: [
    DatePipe,
    RouterLink,
    MatIconModule
  ],
  templateUrl: './my-reports.html',
  styleUrl: './my-reports.css',
})
export class MyReports implements OnInit, OnDestroy {

  // =====================================
  // CENTRALIZED RESIDENT PROFILE SERVICE
  // =====================================

  private readonly profileService =
    inject(ResidentProfileService);

  // =====================================
  // FIRESTORE REPORTS
  // =====================================

  readonly reports =
    signal<CommunityReport[]>([]);

  readonly isLoading = signal(true);

  readonly errorMessage = signal('');

  // =====================================
  // SEARCH AND STATUS FILTERS
  // =====================================

  readonly searchTerm = signal('');

  readonly selectedFilter =
    signal<StatusFilter>('all');

  readonly filters: ReadonlyArray<{
    value: StatusFilter;
    label: string;
  }> = [
    { value: 'all', label: 'All' },
    { value: 'pending', label: 'Pending' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'resolved', label: 'Resolved' }
  ];

  readonly visibleReports = computed(() => {

    const text = this.searchTerm()
      .trim()
      .toLocaleLowerCase();

    const filter = this.selectedFilter();

    return this.reports().filter(report => {

      // First, filter by report status.

      if (
        filter !== 'all' &&
        report.status !== filter
      ) {
        return false;
      }

      // Empty search displays all matching statuses.

      if (!text) {
        return true;
      }

      // Search the resident's actual report data.

      return [
        report.title,
        this.problemTypeLabel(report.problemType),
        report.problemType,
        report.locationDescription,
        report.description,
        this.statusLabel(report.status),
        report.id
      ].some(value =>
        value.toLocaleLowerCase().includes(text)
      );

    });

  });

  onSearchInput(event: Event): void {

    const input =
      event.target as HTMLInputElement;

    this.searchTerm.set(input.value);

  }

  selectFilter(filter: StatusFilter): void {

    this.selectedFilter.set(filter);

  }

  // =====================================
  // SIDEBAR AND SYNCHRONIZED ACCOUNT
  // =====================================

  sidebarCollapsed = false;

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

  toggleSidebar(): void {

    this.sidebarCollapsed =
      !this.sidebarCollapsed;

  }

  // =====================================
  // HUMAN-READABLE REPORT LABELS
  // =====================================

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

      default:
        return problemType.replace(/_/g, ' ');

    }

  }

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

  // =====================================
  // PROTECTED PHOTO THUMBNAILS
  // =====================================

  readonly thumbnailUrls =
    signal<Record<string, string>>({});

  private readonly thumbnailCache =
    new Map<string, CachedThumbnail>();

  private readonly photoControllers =
    new Set<AbortController>();

  private imageVersion = 0;

  // =====================================
  // FIRESTORE LISTENER
  // =====================================

  private unsubscribeReports:
    Unsubscribe | null = null;

  private destroyed = false;

  // =====================================
  // COMPONENT INITIALIZATION
  // =====================================

  ngOnInit(): void {

    void this.loadMyReports();

  }

  ngOnDestroy(): void {

    this.destroyed = true;

    this.unsubscribeReports?.();

    this.clearPhotoRequests();

    this.revokeAllThumbnails();

    // The centralized profile service manages
    // its own profile photo and authentication
    // lifecycle.

  }

  // =====================================
  // LOAD RESIDENT REPORTS
  // =====================================

  private async loadMyReports(): Promise<void> {

    try {

      await auth.authStateReady();

      if (this.destroyed) {
        return;
      }

      const user = auth.currentUser;

      if (!user) {

        this.errorMessage.set(
          'Please sign in to view your reports.'
        );

        this.isLoading.set(false);

        return;

      }

      // Preserve resident-only Firestore queries.

      const residentReports = query(

        collection(db, 'reports'),

        where(
          'residentId',
          '==',
          user.uid
        )

      );

      // Listen for report updates in real time.

      this.unsubscribeReports = onSnapshot(

        residentReports,

        snapshot => {

          if (this.destroyed) {
            return;
          }

          const items: CommunityReport[] =

            snapshot.docs.map(reportDoc => {

              const data = reportDoc.data();

              const time = data['createdAt'];

              // Identify the first attached photo.

              const photos: unknown =
                data['reportPhotos'];

              let signature: string | null = null;

              if (
                Array.isArray(photos) &&
                photos.length > 0
              ) {

                const first = photos[0];

                const publicId =

                  first && typeof first === 'object'

                    ? (
                        first as Record<string, unknown>
                      )['publicId']

                    : null;

                signature =
                  `${photos.length}:${
                    typeof publicId === 'string'
                      ? publicId
                      : reportDoc.id
                  }`;

              }

              const problemType =

                typeof data['problemType'] === 'string'

                  ? data['problemType']

                  : 'unknown';

              const savedTitle =

                typeof data['title'] === 'string'

                  ? data['title'].trim()

                  : '';

              return {

                id: reportDoc.id,

                title:
                  savedTitle ||
                  this.problemTypeLabel(problemType),

                problemType,

                description:

                  typeof data['description'] === 'string'

                    ? data['description']

                    : '',

                locationDescription:

                  typeof data['locationDescription'] === 'string'

                    ? data['locationDescription']

                    : 'Location unavailable',

                status:

                  typeof data['status'] === 'string'

                    ? data['status']

                    : 'unknown',

                createdAt:

                  time instanceof Timestamp

                    ? time.toDate()

                    : null,

                photoSignature: signature

              };

            });

          // Newest reports appear first.

          items.sort((a, b) =>

            (b.createdAt?.getTime() ?? 0) -

            (a.createdAt?.getTime() ?? 0)

          );

          this.reports.set(items);

          this.isLoading.set(false);

          this.errorMessage.set('');

          // Load only through the protected backend.

          this.refreshThumbnails(items, user);

        },

        error => {

          if (this.destroyed) {
            return;
          }

          console.error(
            'Error retrieving My Reports:',
            error
          );

          this.errorMessage.set(
            'Unable to retrieve your reports. ' +
            'Please check your connection or permissions.'
          );

          this.isLoading.set(false);

        }

      );

    } catch (error) {

      console.error(
        'Error initializing My Reports:',
        error
      );

      if (!this.destroyed) {

        this.errorMessage.set(
          'Something went wrong while loading your reports.'
        );

        this.isLoading.set(false);

      }

    }

  }

  // =====================================
  // CANCEL PENDING PHOTO FETCHES
  // =====================================

  private clearPhotoRequests(): void {

    this.imageVersion++;

    for (const controller of this.photoControllers) {

      controller.abort();

    }

    this.photoControllers.clear();

  }

  // =====================================
  // CLEAN UP BROWSER PHOTO URLS
  // =====================================

  private revokeAllThumbnails(): void {

    for (const item of this.thumbnailCache.values()) {

      URL.revokeObjectURL(item.url);

    }

    this.thumbnailCache.clear();

    this.thumbnailUrls.set({});

  }

  // =====================================
  // UPDATE PROTECTED PHOTO THUMBNAILS
  // =====================================

  private refreshThumbnails(

    reports: CommunityReport[],

    user: NonNullable<typeof auth.currentUser>

  ): void {

    this.clearPhotoRequests();

    const version =
      this.imageVersion;

    const currentSignatures = new Map(

      reports.map(report => [

        report.id,

        report.photoSignature

      ])

    );

    // Revoke old photos if report data changes.

    for (
      const [reportId, image]
      of this.thumbnailCache
    ) {

      if (
        currentSignatures.get(reportId) !==
        image.signature
      ) {

        URL.revokeObjectURL(image.url);

        this.thumbnailCache.delete(reportId);

      }

    }

    this.thumbnailUrls.set(

      Object.fromEntries(

        [...this.thumbnailCache].map(

          ([id, image]) => [id, image.url]

        )

      )

    );

    void this.fetchMissingThumbnails(

      reports,

      user,

      version

    );

  }

  // =====================================
  // FETCH FIRST PHOTO USING FIREBASE TOKEN
  // =====================================

  private async fetchMissingThumbnails(

    reports: CommunityReport[],

    user: NonNullable<typeof auth.currentUser>,

    version: number

  ): Promise<void> {

    const missing = reports.filter(

      report =>

        report.photoSignature !== null &&

        !this.thumbnailCache.has(report.id)

    );

    if (missing.length === 0) {
      return;
    }

    let token: string;

    try {

      token = await user.getIdToken();

    } catch (error) {

      console.warn(
        'Unable to authorize report thumbnails:',
        error
      );

      return;

    }

    if (
      this.destroyed ||
      version !== this.imageVersion
    ) {
      return;
    }

    let nextIndex = 0;

    // Use at most three concurrent image requests.

    const worker = async (): Promise<void> => {

      while (

        !this.destroyed &&

        version === this.imageVersion

      ) {

        const report =
          missing[nextIndex++];

        if (!report) {
          return;
        }

        const controller =
          new AbortController();

        this.photoControllers.add(controller);

        try {

          const endpoint = buildBackendApiUrl(

            '/api/reports/' +

            encodeURIComponent(report.id) +

            '/photos/0'

          );

          const response = await fetch(

            endpoint,

            {

              method: 'GET',

              headers: {

                Authorization: `Bearer ${token}`

              },

              cache: 'no-store',

              signal: controller.signal

            }

          );

          if (!response.ok) {

            throw new Error(
              `Photo request failed: HTTP ${response.status}`
            );

          }

          const mime = (

            response.headers.get('content-type') || ''

          )
            .split(';')[0]
            .trim()
            .toLowerCase();

          if (
            !['image/jpeg', 'image/png'].includes(mime)
          ) {

            throw new Error(
              'Unsupported protected photo type.'
            );

          }

          const blob =
            await response.blob();

          if (

            blob.size === 0 ||

            blob.size > 5 * 1024 * 1024

          ) {

            throw new Error(
              'Invalid protected photo size.'
            );

          }

          // Only create a local browser preview.

          const previewUrl =
            URL.createObjectURL(blob);

          const stillCurrent = this.reports().some(

            item =>

              item.id === report.id &&

              item.photoSignature ===
                report.photoSignature

          );

          if (

            this.destroyed ||

            controller.signal.aborted ||

            version !== this.imageVersion ||

            !stillCurrent

          ) {

            URL.revokeObjectURL(previewUrl);

            return;

          }

          this.thumbnailCache.set(report.id, {

            signature: report.photoSignature!,

            url: previewUrl

          });

          this.thumbnailUrls.update(urls => ({

            ...urls,

            [report.id]: previewUrl

          }));

        } catch (error) {

          if (!controller.signal.aborted) {

            console.warn(

              'Unable to load protected report photo:',

              report.id,

              error

            );

          }

        } finally {

          this.photoControllers.delete(controller);

        }

      }

    };

    await Promise.all(

      Array.from(

        {

          length: Math.min(3, missing.length)

        },

        () => worker()

      )

    );

  }

}
