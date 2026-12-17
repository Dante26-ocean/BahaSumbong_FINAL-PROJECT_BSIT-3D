
import {
  Component, OnInit, OnDestroy, computed,
  signal, effect, untracked, inject
} from '@angular/core';

import { DatePipe } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { onAuthStateChanged } from 'firebase/auth';

import {
  collection, doc, getDocFromServer, onSnapshot,
  runTransaction, serverTimestamp, Timestamp, Unsubscribe
} from 'firebase/firestore';

import { auth, db } from '../../../firebase';
import { buildBackendApiUrl } from '../../../config/backend-api.config';
import { AdminLayout } from '../../../shared-components/admin-layout/admin-layout';

type ReportStatus = 'in_progress' | 'resolved' | 'rejected';

type ReviewReadiness =
  | 'ready'
  | 'needs_photos'
  | 'unclassified'
  | 'invalid_photos'
  | 'legacy_exempt';

type ArchiveView = 'active' | 'archived';

interface CommunityReport {
  id: string;
  residentId: string;
  title: string;
  address: string;
  problemLevel: string;
  problemType: string;
  description: string;
  locationDescription: string;
  status: string;
  createdAt: Date | null;
  updatedAt: Date | null;
  latitude: number | null;
  longitude: number | null;
  photoCount: number;
  photoFingerprint: string;
  reviewReadiness: ReviewReadiness;
  isArchived: boolean;
  archivedAt: Date | null;
  archivedBy: string | null;
}

interface ResidentInformation {
  uid: string;
  displayName: string;
  email: string;
  emailHref: string | null;
  phoneNumber: string;
  address: string;
  verificationStatus: string;
}

interface ResidentLookup {
  residentId: string;
  loading: boolean;
  error: string;
  resident: ResidentInformation | null;
}

interface ProtectedPhoto {
  index: number;
  url: string;
}

interface ThumbnailRequest {
  fingerprint: string;
  controller: AbortController;
  started: boolean;
  url: string | null;
}

@Component({
  selector: 'app-reports',
  imports: [DatePipe, RouterLink, MatIconModule],
  templateUrl: './reports.html',
  styleUrl: './reports.css',
  host: {
    '[class.in-admin-layout]': 'sharedLayout !== null'
  }
})
export class Reports implements OnInit, OnDestroy {

  // =========================================
  // PERSISTENT ADMIN LAYOUT
  // =========================================

  readonly sharedLayout = inject(AdminLayout, {
    optional: true
  });

  readonly adminName = signal('Administrator');
  readonly adminEmail = signal('');
  readonly adminPhotoURL = signal('');
  readonly menuOpen = signal(false);

  toggleMenu(): void {
    this.menuOpen.update(value => !value);
  }

  closeMenu(): void {
    this.menuOpen.set(false);
  }

  onAdminPhotoError(): void {
    this.adminPhotoURL.set('');
  }

  // =========================================
  // REPORT AND RESIDENT STATES
  // =========================================

  readonly reports = signal<CommunityReport[]>([]);
  readonly isLoading = signal(true);
  readonly errorMessage = signal('');

  readonly residentLookups =
    signal<Record<string, ResidentLookup>>({});

  private unsubscribeResidentAuth: (() => void) | null = null;

  readonly focusedReportId = signal<string | null>(null);

  // =========================================
  // ARCHIVE STATES
  // =========================================

  readonly archiveView = signal<ArchiveView>('active');

  readonly activeReportsCount = computed(() =>
    this.reports().filter(report => !report.isArchived).length
  );

  readonly archivedReportsCount = computed(() =>
    this.reports().filter(report => report.isArchived).length
  );

  // =========================================
  // SEARCH AND FILTERS
  // =========================================

  readonly searchQuery = signal('');
  readonly statusFilter = signal('all');
  readonly problemTypeFilter = signal('all');

  readonly availableStatuses = computed(() =>
    [...new Set(this.reports().map(report => report.status))].sort()
  );

  readonly availableProblemTypes = computed(() =>
    [...new Set(this.reports().map(report => report.problemType))].sort()
  );

  readonly statusTabs = computed(() => {

    const standard = [
      'all', 'pending', 'in_progress', 'resolved', 'rejected'
    ];

    const additional = this.availableStatuses()
      .filter(status => !standard.includes(status));

    return [...standard, ...additional];

  });

  readonly hasActiveFilters = computed(() =>
    this.searchQuery().trim() !== '' ||
    this.statusFilter() !== 'all' ||
    this.problemTypeFilter() !== 'all'
  );

  readonly displayedReports = computed(() => {

    const requestedId = this.focusedReportId();

    if (requestedId) {
      return this.reports().filter(
        report => report.id === requestedId
      );
    }

    const showArchived = this.archiveView() === 'archived';
    const search = this.searchQuery().trim().toLowerCase();
    const selectedStatus = this.statusFilter();
    const selectedProblemType = this.problemTypeFilter();

    return this.reports().filter(report => {

      if (report.isArchived !== showArchived) {
        return false;
      }

      if (
        selectedStatus !== 'all' &&
        report.status !== selectedStatus
      ) {
        return false;
      }

      if (
        selectedProblemType !== 'all' &&
        report.problemType !== selectedProblemType
      ) {
        return false;
      }

      if (!search) {
        return true;
      }

      const searchableValues = [
        report.id,
        report.residentId,
        report.title,
        report.address,
        report.problemLevel,
        report.problemType,
        this.formatProblemType(report.problemType),
        report.description,
        report.locationDescription,
        report.status,
        this.formatStatus(report.status),
        report.latitude?.toString() || '',
        report.longitude?.toString() || ''
      ];

      return searchableValues.some(value =>
        value.toLowerCase().includes(search)
      );

    });

  });

  onSearchInput(event: Event): void {

    const target = event.target;

    if (!(target instanceof HTMLInputElement)) return;

    this.clearSelectedReportPhotos();
    this.searchQuery.set(target.value);

  }

  clearSearch(): void {
    this.clearSelectedReportPhotos();
    this.searchQuery.set('');
  }

  setStatusFilter(status: string): void {

    if (this.statusFilter() === status) return;

    this.clearSelectedReportPhotos();
    this.statusFilter.set(status);

  }

  onStatusFilterChange(event: Event): void {

    const target = event.target;

    if (!(target instanceof HTMLSelectElement)) return;

    this.setStatusFilter(target.value);

  }

  onProblemTypeFilterChange(event: Event): void {

    const target = event.target;

    if (!(target instanceof HTMLSelectElement)) return;

    this.clearSelectedReportPhotos();
    this.problemTypeFilter.set(target.value);

  }

  clearAllFilters(): void {

    this.clearSelectedReportPhotos();
    this.searchQuery.set('');
    this.statusFilter.set('all');
    this.problemTypeFilter.set('all');

  }

  formatProblemType(value: string): string {

    const label = value.trim()
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, letter => letter.toUpperCase());

    return label || 'Unknown';

  }

  formatStatus(value: string): string {

    const label = value.trim()
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, letter => letter.toUpperCase());

    return label || 'Unknown';

  }

  setArchiveView(view: ArchiveView): void {

    if (this.archiveView() === view) return;

    this.clearSelectedReportPhotos();
    this.archiveView.set(view);

    this.statusSuccess.set('');
    this.statusError.set('');
    this.archiveSuccess.set('');
    this.archiveError.set('');

  }

  // =========================================
  // REVIEW READINESS
  // =========================================

  readonly readyForReviewCount = computed(() =>
    this.reports().filter(report => this.canReview(report)).length
  );

  readonly needsAttentionCount = computed(() =>
    this.reports().filter(report => !this.canReview(report)).length
  );

  readonly updatingReportId = signal<string | null>(null);
  readonly statusSuccess = signal('');
  readonly statusError = signal('');

  readonly archivingReportId = signal<string | null>(null);
  readonly archiveSuccess = signal('');
  readonly archiveError = signal('');

  // =========================================
  // PROTECTED PHOTOS
  // =========================================

  readonly selectedReportId = signal<string | null>(null);
  readonly photoUrls = signal<ProtectedPhoto[]>([]);
  readonly isLoadingPhotos = signal(false);
  readonly photoError = signal('');

  private selectedPhotoFingerprint: string | null = null;
  private photoAbortController: AbortController | null = null;

  // =========================================
  // PROTECTED THUMBNAILS
  // =========================================

  readonly thumbnailUrls = signal<Record<string, string>>({});

  private readonly thumbnailRequests =
    new Map<string, ThumbnailRequest>();

  private activeThumbnailRequests = 0;
  private readonly maxThumbnailRequests = 3;

  private unsubscribeReports: Unsubscribe | null = null;

  private unsubscribeRoute: {
    unsubscribe(): void;
  } | null = null;

  private destroyed = false;
  private activeAdminUid: string | null = null;

  constructor(private readonly route: ActivatedRoute) {

    effect(() => {

      const displayed = this.displayedReports();

      untracked(() => {
        this.synchronizeThumbnails(displayed);
        this.synchronizeResidentLookups(displayed);
      });

    });

  }

  // =========================================
  // COMPONENT INITIALIZATION
  // =========================================

  ngOnInit(): void {

    this.unsubscribeRoute =
      this.route.queryParamMap.subscribe(params => {

        const reportId = params.get('reportId');

        const validReportId =
          reportId && /^[A-Za-z0-9_-]{1,128}$/.test(reportId)
            ? reportId
            : null;

        this.clearSelectedReportPhotos();
        this.focusedReportId.set(validReportId);

        this.statusSuccess.set('');
        this.statusError.set('');
        this.archiveSuccess.set('');
        this.archiveError.set('');

      });

    this.unsubscribeResidentAuth = onAuthStateChanged(auth, user => {

      if (this.activeAdminUid && user?.uid !== this.activeAdminUid) {
        this.residentLookups.set({});
      }

    });

    void this.loadAllReports();

  }

  // =========================================
  // COMPONENT CLEANUP
  // =========================================

  ngOnDestroy(): void {

    this.destroyed = true;
    this.activeAdminUid = null;

    this.unsubscribeRoute?.unsubscribe();
    this.unsubscribeRoute = null;

    this.unsubscribeReports?.();
    this.unsubscribeReports = null;

    this.unsubscribeResidentAuth?.();
    this.unsubscribeResidentAuth = null;

    this.residentLookups.set({});

    this.releasePhotoResources();
    this.clearAllThumbnails();

  }

  // =========================================
  // RESIDENT INFORMATION
  // =========================================

  private readText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
  }

  // =========================================
  // UPDATED: DIRECT GMAIL REDIRECTION
  // =========================================

  private buildEmailHref(email: string): string | null {

    return /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)

      ? 'https://mail.google.com/mail/?view=cm&fs=1&to=' +
        encodeURIComponent(email)

      : null;

  }

  onReportToggle(event: Event, reportId: string): void {

    const element = event.target;

    if (!(element instanceof HTMLDetailsElement) || this.destroyed) {
      return;
    }

    if (!element.open) {
      this.removeResidentLookup(reportId);
      return;
    }

    if (!element.isConnected) return;

    const report = this.displayedReports().find(
      item => item.id === reportId
    );

    if (report && !this.residentLookups()[reportId]) {
      void this.loadResidentInformation(report);
    }

  }

  private removeResidentLookup(reportId: string): void {

    if (!Object.prototype.hasOwnProperty.call(
      this.residentLookups(), reportId
    )) return;

    this.residentLookups.update(previous => {

      const next = { ...previous };

      delete next[reportId];

      return next;

    });

  }

  private synchronizeResidentLookups(
    reports: CommunityReport[]
  ): void {

    const visible = new Map(
      reports.map(report => [report.id, report])
    );

    for (const [id, state] of Object.entries(this.residentLookups())) {

      const report = visible.get(id);

      if (!report) {

        this.removeResidentLookup(id);

      } else if (report.residentId !== state.residentId) {

        this.removeResidentLookup(id);

        void this.loadResidentInformation(report);

      }

    }

  }

  // =========================================
  // LOAD RESIDENT INFORMATION
  // =========================================

  async loadResidentInformation(
    report: CommunityReport
  ): Promise<void> {

    const adminUid = this.activeAdminUid;

    if (
      this.destroyed ||
      !adminUid ||
      auth.currentUser?.uid !== adminUid
    ) return;

    if (!this.displayedReports().some(
      item => item.id === report.id &&
        item.residentId === report.residentId
    )) return;

    const pending: ResidentLookup = {
      residentId: report.residentId,
      loading: true,
      error: '',
      resident: null
    };

    this.residentLookups.update(previous => ({
      ...previous,
      [report.id]: pending
    }));

    const isCurrent = () =>
      !this.destroyed &&
      auth.currentUser?.uid === adminUid &&
      this.activeAdminUid === adminUid &&
      this.residentLookups()[report.id] === pending &&
      this.displayedReports().some(item =>
        item.id === report.id &&
        item.residentId === report.residentId
      );

    const complete = (
      resident: ResidentInformation | null,
      error = ''
    ) => {

      if (!isCurrent()) return;

      this.residentLookups.update(previous => ({
        ...previous,
        [report.id]: {
          ...pending,
          loading: false,
          resident,
          error
        }
      }));

    };

    if (!/^[A-Za-z0-9_-]{1,128}$/.test(report.residentId)) {

      complete(null, 'Resident ID unavailable or invalid.');

      return;

    }

    try {

      const snapshot = await getDocFromServer(
        doc(db, 'users', report.residentId)
      );

      if (!isCurrent()) return;

      if (!snapshot.exists()) {

        complete(null, 'Resident profile not found.');

        return;

      }

      const data = snapshot.data();

      if (
        data['uid'] !== report.residentId ||
        data['role'] !== 'resident'
      ) {

        complete(null, 'Resident profile could not be verified.');

        return;

      }

      const email = this.readText(data['email']);

      complete({
        uid: report.residentId,
        displayName: this.readText(data['displayName']),
        email,
        emailHref: this.buildEmailHref(email),
        phoneNumber: this.readText(data['phoneNumber']),
        address: this.readText(data['address']),
        verificationStatus: this.readText(data['verificationStatus'])
      });

    } catch (error) {

      if (!isCurrent()) return;

      complete(
        null,
        (error as { code?: string })?.code === 'permission-denied'
          ? 'Permission denied while reading resident information.'
          : 'Unable to load resident information. Please try again.'
      );

    }

  }

  // =========================================
  // VALIDATE PROTECTED PHOTO REFERENCES
  // =========================================

  private hasValidPhotoReferences(
    data: Record<string, unknown>
  ): boolean {

    const photos = data['reportPhotos'];

    if (
      !Array.isArray(photos) ||
      photos.length < 1 ||
      photos.length > 3
    ) return false;

    return photos.every(photo => {

      if (!photo || typeof photo !== 'object') return false;

      const item = photo as Record<string, unknown>;

      return (
        typeof item['publicId'] === 'string' &&
        item['publicId'].length > 0 &&
        ['jpg', 'jpeg', 'png'].includes(String(item['format'])) &&
        item['deliveryType'] === 'authenticated'
      );

    });

  }

  private getReviewReadiness(
    data: Record<string, unknown>
  ): ReviewReadiness {

    if (this.hasValidPhotoReferences(data)) return 'ready';

    if (Object.prototype.hasOwnProperty.call(data, 'reportPhotos')) {

      const photos = data['reportPhotos'];

      return Array.isArray(photos) && photos.length === 0
        ? 'needs_photos'
        : 'invalid_photos';

    }

    if (data['legacyPhotoExempt'] === true) return 'legacy_exempt';

    return 'unclassified';

  }

  canReview(report: CommunityReport): boolean {

    return report.reviewReadiness === 'ready' ||
      report.reviewReadiness === 'legacy_exempt';

  }

  private canReviewDocument(
    data: Record<string, unknown>
  ): boolean {

    const readiness = this.getReviewReadiness(data);

    return readiness === 'ready' || readiness === 'legacy_exempt';

  }

  // =========================================
  // LOAD ALL COMMUNITY REPORTS
  // =========================================

  private async loadAllReports(): Promise<void> {

    try {

      await auth.authStateReady();

      if (this.destroyed) return;

      const currentUser = auth.currentUser;

      if (!currentUser) {

        this.errorMessage.set('Please sign in as an administrator.');
        this.isLoading.set(false);

        return;

      }

      const adminSnap = await getDocFromServer(
        doc(db, 'users', currentUser.uid)
      );

      if (this.destroyed) return;

      if (
        !adminSnap.exists() ||
        adminSnap.data()['role'] !== 'admin' ||
        adminSnap.data()['uid'] !== currentUser.uid ||
        auth.currentUser?.uid !== currentUser.uid
      ) {

        this.errorMessage.set('Administrator access is required.');
        this.isLoading.set(false);

        return;

      }

      this.activeAdminUid = currentUser.uid;

      const adminData = adminSnap.data();

      this.adminName.set(
        typeof adminData['displayName'] === 'string'
          ? adminData['displayName']
          : currentUser.displayName || 'Administrator'
      );

      this.adminEmail.set(currentUser.email || '');

      const photoURL = currentUser.photoURL || '';

      this.adminPhotoURL.set(
        photoURL.startsWith('https://') ? photoURL : ''
      );

      this.unsubscribeReports = onSnapshot(

        collection(db, 'reports'),

        snapshot => {

          if (
            this.destroyed ||
            auth.currentUser?.uid !== this.activeAdminUid
          ) return;

          const allReports: CommunityReport[] =
            snapshot.docs.map(reportDoc => {

              const data = reportDoc.data();

              const rawPhotos = data['reportPhotos'];

              const photos = Array.isArray(rawPhotos)
                ? rawPhotos
                : [];

              const createdAt = data['createdAt'];
              const updatedAt = data['updatedAt'];
              const archivedAt = data['archivedAt'];

              const latitude = data['latitude'];
              const longitude = data['longitude'];

              const validCoordinates =
                typeof latitude === 'number' &&
                typeof longitude === 'number' &&
                Number.isFinite(latitude) &&
                Number.isFinite(longitude) &&
                latitude >= -90 &&
                latitude <= 90 &&
                longitude >= -180 &&
                longitude <= 180;

              return {

                id: reportDoc.id,

                residentId:
                  typeof data['residentId'] === 'string'
                    ? data['residentId'] : '',

                title: this.readText(data['title']),

                address: this.readText(data['address']),

                problemLevel: this.readText(data['problemLevel']),

                problemType:
                  typeof data['problemType'] === 'string'
                    ? data['problemType'] : 'unknown',

                description:
                  typeof data['description'] === 'string'
                    ? data['description'] : '',

                locationDescription:
                  typeof data['locationDescription'] === 'string'
                    ? data['locationDescription'] : '',

                status:
                  typeof data['status'] === 'string'
                    ? data['status'] : 'unknown',

                createdAt:
                  createdAt instanceof Timestamp
                    ? createdAt.toDate() : null,

                updatedAt:
                  updatedAt instanceof Timestamp
                    ? updatedAt.toDate() : null,

                latitude: validCoordinates ? latitude as number : null,

                longitude: validCoordinates ? longitude as number : null,

                photoCount: photos.length,

                photoFingerprint: JSON.stringify(photos),

                reviewReadiness: this.getReviewReadiness(data),

                isArchived: data['isArchived'] === true,

                archivedAt:
                  archivedAt instanceof Timestamp
                    ? archivedAt.toDate() : null,

                archivedBy:
                  typeof data['archivedBy'] === 'string'
                    ? data['archivedBy'] : null

              };

            });

          allReports.sort((a, b) =>
            (b.createdAt?.getTime() ?? 0) -
            (a.createdAt?.getTime() ?? 0)
          );

          this.reports.set(allReports);

          const selectedId = this.selectedReportId();

          if (selectedId) {

            const selected = allReports.find(
              report => report.id === selectedId
            );

            if (!selected) {

              this.clearSelectedReportPhotos();

            } else if (
              selected.photoFingerprint !== this.selectedPhotoFingerprint
            ) {

              this.startProtectedPhotoLoading(selected);

            }

          }

          this.errorMessage.set('');
          this.isLoading.set(false);

        },

        error => {

          if (this.destroyed) return;

          console.error('Error loading administrator reports:', error);

          this.reports.set([]);
          this.clearSelectedReportPhotos();
          this.clearAllThumbnails();

          this.errorMessage.set(
            error.code === 'permission-denied'
              ? 'Permission denied. Administrator access is required.'
              : 'Unable to retrieve reports. Please check your connection.'
          );

          this.isLoading.set(false);

        }

      );

    } catch (error) {

      console.error('Error initializing administrator reports:', error);

      if (!this.destroyed) {

        this.errorMessage.set(
          'Unable to initialize administrator reports.'
        );

        this.isLoading.set(false);

      }

    }

  }

  // =========================================
  // PROTECTED THUMBNAILS
  // =========================================

  private synchronizeThumbnails(
    reports: CommunityReport[]
  ): void {

    if (
      this.destroyed ||
      !this.activeAdminUid ||
      auth.currentUser?.uid !== this.activeAdminUid
    ) return;

    const desired = new Map(

      reports

        .filter(report =>
          report.reviewReadiness === 'ready' &&
          report.photoCount >= 1 &&
          report.photoCount <= 3
        )

        .map(report => [report.id, report])

    );

    for (const [id, request] of this.thumbnailRequests) {

      const report = desired.get(id);

      if (!report || report.photoFingerprint !== request.fingerprint) {

        this.releaseThumbnail(id);

      }

    }

    for (const report of desired.values()) {

      if (this.thumbnailRequests.has(report.id)) continue;

      this.thumbnailRequests.set(report.id, {

        fingerprint: report.photoFingerprint,

        controller: new AbortController(),

        started: false,

        url: null

      });

    }

    this.processThumbnailQueue();

  }

  private processThumbnailQueue(): void {

    if (
      this.destroyed ||
      !this.activeAdminUid ||
      auth.currentUser?.uid !== this.activeAdminUid
    ) return;

    for (const [id, request] of this.thumbnailRequests) {

      if (this.activeThumbnailRequests >= this.maxThumbnailRequests) {
        break;
      }

      if (request.started || request.controller.signal.aborted) {
        continue;
      }

      request.started = true;

      this.activeThumbnailRequests++;

      void this.loadThumbnail(id, request).finally(() => {

        this.activeThumbnailRequests--;

        this.processThumbnailQueue();

      });

    }

  }

  private async loadThumbnail(
    reportId: string,
    request: ThumbnailRequest
  ): Promise<void> {

    try {

      const currentUser = auth.currentUser;

      if (!currentUser || currentUser.uid !== this.activeAdminUid) {
        return;
      }

      const token = await currentUser.getIdToken();

      if (
        request.controller.signal.aborted ||
        this.destroyed ||
        auth.currentUser?.uid !== currentUser.uid
      ) return;

      const endpoint = buildBackendApiUrl(
        '/api/reports/' + encodeURIComponent(reportId) + '/photos/0'
      );

      const response = await fetch(endpoint, {

        method: 'GET',

        headers: {
          Authorization: `Bearer ${token}`
        },

        cache: 'no-store',

        signal: request.controller.signal

      });

      if (!response.ok) return;

      const type = response.headers.get('content-type')
        ?.split(';')[0].trim().toLowerCase();

      if (type !== 'image/jpeg' && type !== 'image/png') return;

      const blob = await response.blob();

      if (
        blob.size < 1 ||
        blob.size > 5 * 1024 * 1024 ||
        this.destroyed ||
        request.controller.signal.aborted ||
        auth.currentUser?.uid !== currentUser.uid ||
        this.thumbnailRequests.get(reportId) !== request
      ) return;

      const url = URL.createObjectURL(blob);

      request.url = url;

      this.thumbnailUrls.update(previous => ({
        ...previous,
        [reportId]: url
      }));

    } catch (error) {

      if (!request.controller.signal.aborted && !this.destroyed) {

        console.warn('Unable to load report thumbnail:', error);

      }

    }

  }

  private releaseThumbnail(reportId: string): void {

    const request = this.thumbnailRequests.get(reportId);

    if (request) {

      request.controller.abort();

      if (request.url) URL.revokeObjectURL(request.url);

      this.thumbnailRequests.delete(reportId);

    }

    this.thumbnailUrls.update(previous => {

      const updated = { ...previous };

      delete updated[reportId];

      return updated;

    });

  }

  onThumbnailError(reportId: string): void {

    const request = this.thumbnailRequests.get(reportId);

    if (request?.url) {

      URL.revokeObjectURL(request.url);

      request.url = null;

    }

    this.thumbnailUrls.update(previous => {

      const updated = { ...previous };

      delete updated[reportId];

      return updated;

    });

  }

  private clearAllThumbnails(): void {

    for (const request of this.thumbnailRequests.values()) {

      request.controller.abort();

      if (request.url) URL.revokeObjectURL(request.url);

    }

    this.thumbnailRequests.clear();

    this.thumbnailUrls.set({});

  }

  // =========================================
  // SUPPORTING PHOTOS
  // =========================================

  viewReportPhotos(report: CommunityReport): void {

    if (this.destroyed || report.photoCount === 0) return;

    this.selectedReportId.set(report.id);

    this.startProtectedPhotoLoading(report);

  }

  private startProtectedPhotoLoading(
    report: CommunityReport
  ): void {

    this.releasePhotoResources();

    this.selectedPhotoFingerprint = report.photoFingerprint;

    if (report.photoCount < 1) return;

    if (report.photoCount > 3) {

      this.photoError.set(
        'This report contains an unsupported number of photos.'
      );

      return;

    }

    const controller = new AbortController();

    this.photoAbortController = controller;

    this.isLoadingPhotos.set(true);

    void this.fetchProtectedPhotos(
      report.id, report.photoCount, controller
    );

  }

  private async fetchProtectedPhotos(
    reportId: string,
    photoCount: number,
    controller: AbortController
  ): Promise<void> {

    const loadedPhotos: ProtectedPhoto[] = [];

    try {

      await auth.authStateReady();

      const currentUser = auth.currentUser;

      if (!currentUser || currentUser.uid !== this.activeAdminUid) {

        throw new Error('Administrator session not found.');

      }

      const token = await currentUser.getIdToken();

      if (controller.signal.aborted || this.destroyed) return;

      for (let index = 0; index < photoCount; index++) {

        const endpoint = buildBackendApiUrl(

          '/api/reports/' +
          encodeURIComponent(reportId) +
          '/photos/' + index

        );

        const response = await fetch(endpoint, {

          method: 'GET',

          headers: {
            Authorization: `Bearer ${token}`
          },

          cache: 'no-store',

          signal: controller.signal

        });

        if (!response.ok) {

          throw new Error(
            'Unable to load photo ' + (index + 1) +
            '. HTTP ' + response.status
          );

        }

        const type = response.headers.get('content-type')
          ?.split(';')[0].trim().toLowerCase();

        if (type !== 'image/jpeg' && type !== 'image/png') {

          throw new Error(
            'The backend returned an invalid image type.'
          );

        }

        const blob = await response.blob();

        if (
          controller.signal.aborted ||
          this.destroyed ||
          auth.currentUser?.uid !== currentUser.uid
        ) return;

        if (blob.size < 1 || blob.size > 5 * 1024 * 1024) {

          throw new Error(
            'The downloaded image has an invalid size.'
          );

        }

        loadedPhotos.push({

          index,

          url: URL.createObjectURL(blob)

        });

      }

      if (
        controller.signal.aborted ||
        this.destroyed ||
        auth.currentUser?.uid !== currentUser.uid
      ) return;

      this.photoUrls.set([...loadedPhotos]);

      loadedPhotos.length = 0;

      this.photoError.set('');

    } catch (error) {

      if (controller.signal.aborted || this.destroyed) return;

      console.error(
        'Administrator photo retrieval failed:',
        error
      );

      this.photoError.set(

        error instanceof Error

          ? error.message

          : 'Unable to load supporting photos.'

      );

    } finally {

      for (const photo of loadedPhotos) {

        URL.revokeObjectURL(photo.url);

      }

      if (this.photoAbortController === controller) {

        this.photoAbortController = null;

        if (!this.destroyed) this.isLoadingPhotos.set(false);

      }

    }

  }

  retryPhotoLoading(): void {

    const reportId = this.selectedReportId();

    if (!reportId) return;

    const report = this.reports().find(
      item => item.id === reportId
    );

    if (report) this.startProtectedPhotoLoading(report);

  }

  clearSelectedReportPhotos(): void {

    this.selectedReportId.set(null);

    this.selectedPhotoFingerprint = null;

    this.releasePhotoResources();

  }

  private releasePhotoResources(): void {

    this.photoAbortController?.abort();

    this.photoAbortController = null;

    for (const photo of this.photoUrls()) {

      URL.revokeObjectURL(photo.url);

    }

    this.photoUrls.set([]);

    this.isLoadingPhotos.set(false);

    this.photoError.set('');

  }

  // =========================================
  // STATUS TRANSITION PROTECTION
  // =========================================

  private isAllowedTransition(
    current: string,
    next: ReportStatus
  ): boolean {

    if (current === 'pending') {

      return [
        'in_progress',
        'resolved',
        'rejected'
      ].includes(next);

    }

    if (current === 'in_progress') {

      return [
        'resolved',
        'rejected'
      ].includes(next);

    }

    return false;

  }

  // =========================================
  // UPDATE REPORT STATUS
  // =========================================

  async updateReportStatus(
    report: CommunityReport,
    next: ReportStatus
  ): Promise<void> {

    if (
      this.updatingReportId() !== null ||
      this.archivingReportId() !== null
    ) return;

    this.statusSuccess.set('');

    this.statusError.set('');

    if (report.isArchived) {

      this.statusError.set(
        'Restore this report before changing its status.'
      );

      return;

    }

    if (!this.canReview(report)) {

      this.statusError.set(
        'This report is not confirmed ready for administrator review.'
      );

      return;

    }

    if (!this.isAllowedTransition(report.status, next)) {

      this.statusError.set(
        'This report status transition is not allowed.'
      );

      return;

    }

    if (next === 'resolved' || next === 'rejected') {

      const confirmed = window.confirm(

        'Mark this report as ' +

        next.replace('_', ' ') +

        '? This is a final decision.'

      );

      if (!confirmed) return;

    }

    this.updatingReportId.set(report.id);

    try {

      await auth.authStateReady();

      if (!auth.currentUser || auth.currentUser.uid !== this.activeAdminUid) {

        throw new Error('Administrator session not found.');

      }

      const reportRef = doc(db, 'reports', report.id);

      await runTransaction(db, async transaction => {

        const snap = await transaction.get(reportRef);

        if (!snap.exists()) throw new Error('REPORT_NOT_FOUND');

        const latest = snap.data();

        if (latest['isArchived'] === true) {

          throw new Error('REPORT_ARCHIVED');

        }

        if (!this.canReviewDocument(latest)) {

          throw new Error('REPORT_NOT_READY');

        }

        if (!this.isAllowedTransition(latest['status'], next)) {

          throw new Error('STATUS_CHANGED');

        }

        const notificationRef = doc(

          db,

          'reportNotifications',

          report.id + '_' + next

        );

        transaction.update(reportRef, {

          status: next,

          updatedAt: serverTimestamp()

        });

        transaction.set(notificationRef, {

          reportId: report.id,

          residentId: latest['residentId'],

          problemType: latest['problemType'],

          locationDescription: latest['locationDescription'],

          status: next,

          createdAt: serverTimestamp(),

          isRead: false

        });

      });

      if (!this.destroyed) {

        this.statusSuccess.set(

          'Report ' + report.id +

          ' updated to ' + next.replace('_', ' ') + '.'

        );

      }

    } catch (error: unknown) {

      console.error('Error updating report status:', error);

      if (this.destroyed) return;

      const code = (error as { code?: string })?.code;

      const message = error instanceof Error
        ? error.message
        : '';

      if (message === 'REPORT_ARCHIVED') {

        this.statusError.set(
          'The report was archived. Restore it before changing its status.'
        );

      } else if (message === 'REPORT_NOT_READY') {

        this.statusError.set(
          'This report is still missing confirmed photos or a verified legacy exemption.'
        );

      } else if (message === 'STATUS_CHANGED') {

        this.statusError.set(
          'This report status changed. Please review the latest status.'
        );

      } else if (message === 'REPORT_NOT_FOUND') {

        this.statusError.set(
          'This report no longer exists.'
        );

      } else if (code === 'permission-denied') {

        this.statusError.set(
          'Permission denied. Administrator access or a valid status transition is required.'
        );

      } else {

        this.statusError.set(
          'Unable to update report status. Please try again.'
        );

      }

    } finally {

      if (!this.destroyed) this.updatingReportId.set(null);

    }

  }

  // =========================================
  // ARCHIVE AND RESTORE
  // =========================================

  async updateReportArchive(
    report: CommunityReport,
    archive: boolean
  ): Promise<void> {

    if (
      this.destroyed ||
      this.archivingReportId() !== null ||
      this.updatingReportId() !== null
    ) return;

    this.archiveSuccess.set('');

    this.archiveError.set('');

    if (report.isArchived === archive) return;

    if (archive) {

      const confirmed = window.confirm(

        'Archive report ' + report.id +

        '? The report, photos, and current status ' +

        'will be preserved. You can restore it later.'

      );

      if (!confirmed) return;

    }

    this.archivingReportId.set(report.id);

    try {

      await auth.authStateReady();

      if (this.destroyed) return;

      const currentUser = auth.currentUser;

      if (!currentUser || currentUser.uid !== this.activeAdminUid) {

        throw new Error('ADMIN_SESSION_MISSING');

      }

      const adminSnap = await getDocFromServer(
        doc(db, 'users', currentUser.uid)
      );

      if (
        !adminSnap.exists() ||
        adminSnap.data()['role'] !== 'admin' ||
        adminSnap.data()['uid'] !== currentUser.uid
      ) {

        throw new Error('ADMIN_ACCESS_REQUIRED');

      }

      const reportRef = doc(db, 'reports', report.id);

      await runTransaction(db, async transaction => {

        const snap = await transaction.get(reportRef);

        if (!snap.exists()) throw new Error('REPORT_NOT_FOUND');

        const currentArchived = snap.data()['isArchived'] === true;

        if (currentArchived === archive) {

          throw new Error('ARCHIVE_STATE_CHANGED');

        }

        transaction.update(reportRef, {

          isArchived: archive,

          archivedAt: archive ? serverTimestamp() : null,

          archivedBy: archive ? currentUser.uid : null,

          updatedAt: serverTimestamp()

        });

      });

      if (!this.destroyed) {

        if (this.selectedReportId() === report.id) {

          this.clearSelectedReportPhotos();

        }

        this.archiveSuccess.set(

          'Report ' + report.id +

          (archive

            ? ' archived successfully.'

            : ' restored successfully.')

        );

      }

    } catch (error: unknown) {

      console.error('Error updating report archive state:', error);

      if (this.destroyed) return;

      const message = error instanceof Error
        ? error.message
        : '';

      const code = (error as { code?: string })?.code;

      if (message === 'REPORT_NOT_FOUND') {

        this.archiveError.set(
          'This report no longer exists.'
        );

      } else if (message === 'ARCHIVE_STATE_CHANGED') {

        this.archiveError.set(
          'Another administrator already changed this report. Review its latest archive state.'
        );

      } else if (
        message === 'ADMIN_SESSION_MISSING' ||
        message === 'ADMIN_ACCESS_REQUIRED' ||
        code === 'permission-denied'
      ) {

        this.archiveError.set(
          'Permission denied. An authorized administrator and compatible Firestore rules are required.'
        );

      } else {

        this.archiveError.set(
          'Unable to change the report archive state. Please try again.'
        );

      }

    } finally {

      if (!this.destroyed) this.archivingReportId.set(null);

    }

  }

}
