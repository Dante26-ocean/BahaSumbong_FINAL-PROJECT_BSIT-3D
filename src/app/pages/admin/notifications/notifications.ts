
import {
  Component,
  NgZone,
  ChangeDetectorRef,
  OnInit,
  OnDestroy,
  signal
} from '@angular/core';

import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import {
  onAuthStateChanged,
  User
} from 'firebase/auth';

import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  where,
  Timestamp
} from 'firebase/firestore';

import { auth, db } from '../../../firebase';

import {
  buildBackendApiUrl
} from '../../../config/backend-api.config';

// ==========================================
// NOTIFICATION TYPES
// ==========================================

export type AdminNotificationType =
  | 'verification_request'
  | 'community_report'
  | 'support_request';

type NotificationFilter =
  | 'all'
  | AdminNotificationType;

export interface AdminNotification {
  id: string;
  type: AdminNotificationType;
  referenceId: string;
  title: string;
  message: string;
  subtitle: string;
  date: Date | null;
  dateText: string;
  timestamp: number;
  targetRoute: string;
  photoFingerprint: string;
}

interface ThumbnailRequest {
  fingerprint: string;
  controller: AbortController;
  started: boolean;
  url: string | null;
}

@Component({
  selector: 'app-notifications',
  standalone: true,

  imports: [
    RouterLink,
    MatIconModule
  ],

  templateUrl: './notifications.html',
  styleUrl: './notifications.css',
})
export class Notifications implements OnInit, OnDestroy {

  // ==========================================
  // NOTIFICATION STATES
  // ==========================================

  notifications: AdminNotification[] = [];

  isLoading = true;
  isAuthorized = false;

  errorMessage = '';

  pendingVerificationCount = 0;
  pendingReportCount = 0;
  pendingSupportCount = 0;

  // ==========================================
  // SEARCH AND FILTER TABS
  // ==========================================

  searchQuery = '';

  selectedFilter: NotificationFilter = 'all';

  readonly filterTabs: {
    value: NotificationFilter;
    label: string;
  }[] = [
    {
      value: 'all',
      label: 'All'
    },
    {
      value: 'verification_request',
      label: 'Verification Requests'
    },
    {
      value: 'community_report',
      label: 'Community Reports'
    },
    {
      value: 'support_request',
      label: 'Support Requests'
    }
  ];

  // ==========================================
  // REAL-TIME NOTIFICATION DATA
  // ==========================================

  private verificationNotifications:
    AdminNotification[] = [];

  private reportNotifications:
    AdminNotification[] = [];

  private supportNotifications:
    AdminNotification[] = [];

  private verificationLoaded = false;
  private reportsLoaded = false;
  private supportLoaded = false;

  // ==========================================
  // FIREBASE LISTENERS
  // ==========================================

  private unsubscribeAuth:
    (() => void) | null = null;

  private unsubscribeVerifications:
    (() => void) | null = null;

  private unsubscribeReports:
    (() => void) | null = null;

  private unsubscribeSupport:
    (() => void) | null = null;

  private currentLoadId = 0;

  private isDestroyed = false;

  private activeAdminUid: string | null = null;

  // ==========================================
  // PROTECTED REPORT THUMBNAILS
  // ==========================================

  readonly thumbnailUrls =
    signal<Record<string, string>>({});

  private readonly thumbnailRequests =
    new Map<string, ThumbnailRequest>();

  private activeThumbnailLoads = 0;

  private readonly maxConcurrentThumbnails = 3;

  constructor(
    private readonly ngZone: NgZone,
    private readonly cdr: ChangeDetectorRef
  ) {}

  // ==========================================
  // COMPONENT INITIALIZATION
  // ==========================================

  ngOnInit(): void {

    this.unsubscribeAuth = onAuthStateChanged(

      auth,

      user => {
        void this.initializeNotifications(user);
      },

      error => {

        if (this.isDestroyed) {
          return;
        }

        console.error(
          'Administrator authentication error:',
          error
        );

        this.currentLoadId++;

        this.activeAdminUid = null;

        this.stopFirestoreListeners();

        this.clearThumbnails();

        this.updateUI(() => {

          this.resetNotificationData();

          this.isLoading = false;

          this.isAuthorized = false;

          this.errorMessage =
            'Unable to verify your administrator account.';

        });

      }

    );

  }

  // ==========================================
  // UPDATE ANGULAR VIEW
  // ==========================================

  private updateUI(action: () => void): void {

    if (this.isDestroyed) {
      return;
    }

    this.ngZone.run(() => {

      action();

      this.cdr.markForCheck();

    });

  }

  // ==========================================
  // RESET NOTIFICATION DATA
  // ==========================================

  private resetNotificationData(): void {

    this.notifications = [];

    this.verificationNotifications = [];
    this.reportNotifications = [];
    this.supportNotifications = [];

    this.verificationLoaded = false;
    this.reportsLoaded = false;
    this.supportLoaded = false;

    this.pendingVerificationCount = 0;
    this.pendingReportCount = 0;
    this.pendingSupportCount = 0;

  }

  // ==========================================
  // VERIFY ADMINISTRATOR ACCESS
  // ==========================================

  private async initializeNotifications(
    user: User | null
  ): Promise<void> {

    if (this.isDestroyed) {
      return;
    }

    const loadId = ++this.currentLoadId;

    this.activeAdminUid = null;

    this.stopFirestoreListeners();

    this.clearThumbnails();

    this.updateUI(() => {

      this.resetNotificationData();

      this.isLoading = true;

      this.isAuthorized = false;

      this.errorMessage = '';

    });

    if (!user) {

      this.updateUI(() => {

        this.isLoading = false;

        this.errorMessage =
          'Please sign in as an administrator.';

      });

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

      if (
        this.isDestroyed ||
        loadId !== this.currentLoadId ||
        auth.currentUser?.uid !== user.uid
      ) {
        return;
      }

      if (!adminSnapshot.exists()) {

        this.updateUI(() => {

          this.isLoading = false;

          this.errorMessage =
            'Administrator account not found.';

        });

        return;

      }

      const adminData = adminSnapshot.data();

      const isValidAdministrator =
        adminData['uid'] === user.uid &&
        adminData['role'] === 'admin';

      if (!isValidAdministrator) {

        this.updateUI(() => {

          this.isLoading = false;

          this.errorMessage =
            'Administrator access is required.';

        });

        return;

      }

      this.activeAdminUid = user.uid;

      this.updateUI(() => {

        this.isAuthorized = true;

        this.errorMessage = '';

      });

      // START REAL-TIME FIRESTORE LISTENERS

      this.listenToVerificationRequests(loadId);

      this.listenToCommunityReports(loadId);

      this.listenToSupportRequests(loadId);

    } catch (error) {

      if (
        this.isDestroyed ||
        loadId !== this.currentLoadId
      ) {
        return;
      }

      this.currentLoadId++;

      this.activeAdminUid = null;

      this.stopFirestoreListeners();

      this.clearThumbnails();

      console.error(
        'Failed to initialize admin notifications:',
        error
      );

      this.updateUI(() => {

        this.resetNotificationData();

        this.isLoading = false;

        this.isAuthorized = false;

        this.errorMessage =
          'Unable to load administrator notifications.';

      });

    }

  }

  // ==========================================
  // VALIDATE CURRENT SESSION
  // ==========================================

  private isCurrentLoad(
    loadId: number
  ): boolean {

    return (
      !this.isDestroyed &&
      loadId === this.currentLoadId &&
      this.activeAdminUid !== null &&
      auth.currentUser?.uid === this.activeAdminUid
    );

  }

  // ==========================================
  // SEARCH AND FILTER FUNCTIONS
  // ==========================================

  get filteredNotifications(): AdminNotification[] {

    const search =
      this.searchQuery.trim().toLowerCase();

    return this.notifications.filter(
      notification => {

        const matchesFilter =
          this.selectedFilter === 'all' ||
          notification.type === this.selectedFilter;

        const searchableText = [

          notification.title,

          notification.message,

          notification.subtitle,

          notification.referenceId,

          notification.dateText,

          this.getNotificationTypeLabel(
            notification.type
          )

        ].join(' ').toLowerCase();

        const matchesSearch =
          !search ||
          searchableText.includes(search);

        return matchesFilter && matchesSearch;

      }
    );

  }

  onSearchInput(event: Event): void {

    const input =
      event.target as HTMLInputElement;

    this.searchQuery = input.value;

  }

  selectFilter(
    filter: NotificationFilter
  ): void {

    this.selectedFilter = filter;

  }

  clearFilters(): void {

    this.searchQuery = '';

    this.selectedFilter = 'all';

  }

  // ==========================================
  // NOTIFICATION TYPE LABELS
  // ==========================================

  getNotificationTypeLabel(
    type: AdminNotificationType
  ): string {

    switch (type) {

      case 'verification_request':
        return 'Verification Request';

      case 'community_report':
        return 'Community Report';

      case 'support_request':
        return 'Support Request';

    }

  }

  getNotificationIcon(
    type: AdminNotificationType
  ): string {

    switch (type) {

      case 'verification_request':
        return 'verified_user';

      case 'community_report':
        return 'assignment';

      case 'support_request':
        return 'support_agent';

    }

  }

  // ==========================================
  // DIRECT NOTIFICATION NAVIGATION
  // ==========================================

  getNotificationRoute(
    notification: AdminNotification
  ): string[] {

    switch (notification.type) {

      case 'verification_request':

        return [
          '/admin/user-details',
          notification.referenceId
        ];

      case 'community_report':

        return [
          '/admin/reports'
        ];

      case 'support_request':

        return [
          '/admin/support-requests'
        ];

    }

  }

  getNotificationQueryParams(
    notification: AdminNotification
  ): Record<string, string> {

    switch (notification.type) {

      case 'community_report':

        return {
          reportId: notification.referenceId
        };

      case 'support_request':

        return {
          requestId: notification.referenceId
        };

      default:

        return {};

    }

  }

  // ==========================================
  // FORMAT DATES
  // ==========================================

  private readDate(value: unknown): Date | null {

    return value instanceof Timestamp
      ? value.toDate()
      : null;

  }

  private formatDate(date: Date | null): string {

    if (!date) {
      return 'Date unavailable';
    }

    const dateText = date.toLocaleDateString(
      'en-US',
      {
        month: 'long',
        day: 'numeric',
        year: 'numeric'
      }
    );

    const timeText = date.toLocaleTimeString(
      'en-US',
      {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }
    );

    return `${dateText} | ${timeText}`;

  }

  // ==========================================
  // CREATE NOTIFICATION OBJECT
  // ==========================================

  private createNotification(
    notification: Omit<
      AdminNotification,
      'dateText' | 'timestamp'
    >
  ): AdminNotification {

    return {

      ...notification,

      dateText:
        this.formatDate(notification.date),

      timestamp:
        notification.date?.getTime() ?? 0

    };

  }

  // ==========================================
  // LISTEN FOR VERIFICATION REQUESTS
  // ==========================================

  private listenToVerificationRequests(
    loadId: number
  ): void {

    const verificationQuery = query(

      collection(db, 'verificationRequests'),

      where('status', '==', 'pending')

    );

    this.unsubscribeVerifications = onSnapshot(

      verificationQuery,

      snapshot => {

        if (!this.isCurrentLoad(loadId)) {
          return;
        }

        const notifications:
          AdminNotification[] = [];

        snapshot.forEach(requestSnapshot => {

          const data = requestSnapshot.data();

          if (
            data['status'] !== 'pending' ||
            data['uid'] !== requestSnapshot.id
          ) {
            return;
          }

          const date =
            this.readDate(data['submittedAt']);

          notifications.push(
            this.createNotification({

              id: `verification-${requestSnapshot.id}`,

              type: 'verification_request',

              referenceId: requestSnapshot.id,

              title:
                'New Resident Verification Request',

              message:
                'A resident has submitted an account verification request awaiting administrator review.',

              subtitle:
                'Resident account verification',

              date,

              targetRoute:
                '/admin/verification-requests',

              photoFingerprint: ''

            })
          );

        });

        this.updateUI(() => {

          this.verificationNotifications =
            notifications;

          this.verificationLoaded = true;

          this.updateNotificationList();

        });

      },

      error => {

        this.handleListenerError(
          error,
          loadId
        );

      }

    );

  }

  // ==========================================
  // LISTEN FOR COMMUNITY REPORTS
  // ==========================================

  private listenToCommunityReports(
    loadId: number
  ): void {

    const reportsQuery = query(

      collection(db, 'reports'),

      where('status', '==', 'pending')

    );

    this.unsubscribeReports = onSnapshot(

      reportsQuery,

      snapshot => {

        if (!this.isCurrentLoad(loadId)) {
          return;
        }

        const notifications:
          AdminNotification[] = [];

        snapshot.forEach(reportSnapshot => {

          const data = reportSnapshot.data();

          if (data['status'] !== 'pending') {
            return;
          }

          const problemType =
            this.formatProblemType(
              data['problemType']
            );

          const description =
            typeof data['description'] === 'string'
              ? data['description'].trim()
              : '';

          const location =
            typeof data['locationDescription'] === 'string'
              ? data['locationDescription'].trim()
              : '';

          const date =
            this.readDate(data['createdAt']);

          const message = location

            ? `A ${problemType.toLowerCase()} report was submitted at ${location}.`

            : `A new ${problemType.toLowerCase()} report is pending review.`;

          notifications.push(
            this.createNotification({

              id: `report-${reportSnapshot.id}`,

              type: 'community_report',

              referenceId: reportSnapshot.id,

              title: description || problemType,

              message,

              subtitle:
                location || 'Location unavailable',

              date,

              targetRoute: '/admin/reports',

              photoFingerprint:
                this.getPhotoFingerprint(data)

            })
          );

        });

        this.updateUI(() => {

          this.reportNotifications =
            notifications;

          this.reportsLoaded = true;

          this.updateNotificationList();

        });

      },

      error => {

        this.handleListenerError(
          error,
          loadId
        );

      }

    );

  }

  // ==========================================
  // LISTEN FOR SUPPORT REQUESTS
  // ==========================================

  private listenToSupportRequests(
    loadId: number
  ): void {

    const supportQuery = query(

      collection(db, 'supportRequests'),

      where('status', '==', 'open')

    );

    this.unsubscribeSupport = onSnapshot(

      supportQuery,

      snapshot => {

        if (!this.isCurrentLoad(loadId)) {
          return;
        }

        const notifications:
          AdminNotification[] = [];

        snapshot.forEach(supportSnapshot => {

          const data = supportSnapshot.data();

          if (data['status'] !== 'open') {
            return;
          }

          const subject =
            typeof data['subject'] === 'string'
              ? data['subject'].trim()
              : '';

          const date =
            this.readDate(data['createdAt']);

          notifications.push(
            this.createNotification({

              id: `support-${supportSnapshot.id}`,

              type: 'support_request',

              referenceId: supportSnapshot.id,

              title:
                subject || 'New Support Request',

              message: subject

                ? `A resident submitted a support request: ${subject}`

                : 'A resident submitted a support request awaiting review.',

              subtitle:
                'Open resident support request',

              date,

              targetRoute:
                '/admin/support-requests',

              photoFingerprint: ''

            })
          );

        });

        this.updateUI(() => {

          this.supportNotifications =
            notifications;

          this.supportLoaded = true;

          this.updateNotificationList();

        });

      },

      error => {

        this.handleListenerError(
          error,
          loadId
        );

      }

    );

  }

  // ==========================================
  // FORMAT REPORT PROBLEM TYPE
  // ==========================================

  private formatProblemType(
    value: unknown
  ): string {

    switch (value) {

      case 'flooding':
        return 'Flooding';

      case 'blocked_drainage':
        return 'Blocked Drainage';

      case 'damaged_drainage':
        return 'Damaged Drainage';

      case 'overflowing_water':
        return 'Overflowing Water';

      case 'others':
      case 'other':
        return 'Others';

      default:
        return 'Community Report';

    }

  }

  // ==========================================
  // COMBINE NOTIFICATION SOURCES
  // ==========================================

  private updateNotificationList(): void {

    if (
      !this.verificationLoaded ||
      !this.reportsLoaded ||
      !this.supportLoaded
    ) {
      return;
    }

    const combinedNotifications = [

      ...this.verificationNotifications,

      ...this.reportNotifications,

      ...this.supportNotifications

    ];

    combinedNotifications.sort(
      (a, b) => b.timestamp - a.timestamp
    );

    this.pendingVerificationCount =
      this.verificationNotifications.length;

    this.pendingReportCount =
      this.reportNotifications.length;

    this.pendingSupportCount =
      this.supportNotifications.length;

    this.notifications = combinedNotifications;

    this.isLoading = false;

    this.errorMessage = '';

    this.syncThumbnails();

  }

  // ==========================================
  // VALIDATE PROTECTED REPORT PHOTO REFERENCES
  // ==========================================

  private getPhotoFingerprint(
    data: Record<string, unknown>
  ): string {

    const photos = data['reportPhotos'];

    if (
      !Array.isArray(photos) ||
      photos.length < 1 ||
      photos.length > 3
    ) {
      return '';
    }

    const validPhotos = photos.every(photo => {

      if (
        !photo ||
        typeof photo !== 'object'
      ) {
        return false;
      }

      return (
        typeof photo['publicId'] === 'string' &&
        photo['publicId'].length > 0 &&
        ['jpg', 'jpeg', 'png'].includes(
          String(photo['format'])
        ) &&
        photo['deliveryType'] === 'authenticated'
      );

    });

    if (!validPhotos) {
      return '';
    }

    return JSON.stringify(
      photos.map(photo => [
        photo['publicId'],
        photo['format'],
        photo['deliveryType']
      ])
    );

  }

  // ==========================================
  // SYNCHRONIZE REPORT THUMBNAILS
  // ==========================================

  private syncThumbnails(): void {

    if (
      this.isDestroyed ||
      !this.isAuthorized ||
      !this.activeAdminUid
    ) {
      return;
    }

    const desired = new Map(

      this.notifications

        .filter(notification =>

          notification.type === 'community_report' &&

          notification.photoFingerprint !== ''

        )

        .map(notification => [

          notification.referenceId,

          notification

        ])

    );

    // Remove thumbnails for outdated reports.

    for (
      const [id, request] of this.thumbnailRequests
    ) {

      const notification = desired.get(id);

      if (
        !notification ||
        notification.photoFingerprint !== request.fingerprint
      ) {

        this.releaseThumbnail(id);

      }

    }

    // Queue protected photos.

    for (const notification of desired.values()) {

      const reportId =
        notification.referenceId;

      if (this.thumbnailRequests.has(reportId)) {
        continue;
      }

      this.thumbnailRequests.set(reportId, {

        fingerprint:
          notification.photoFingerprint,

        controller: new AbortController(),

        started: false,

        url: null

      });

    }

    this.processThumbnailQueue();

  }

  // ==========================================
  // LIMIT CONCURRENT PHOTO REQUESTS
  // ==========================================

  private processThumbnailQueue(): void {

    if (
      this.isDestroyed ||
      !this.activeAdminUid ||
      auth.currentUser?.uid !== this.activeAdminUid
    ) {
      return;
    }

    for (
      const [reportId, request] of this.thumbnailRequests
    ) {

      if (
        this.activeThumbnailLoads >=
        this.maxConcurrentThumbnails
      ) {
        break;
      }

      if (request.started) {
        continue;
      }

      request.started = true;

      this.activeThumbnailLoads++;

      void this.loadThumbnail(
        reportId,
        request
      ).finally(() => {

        this.activeThumbnailLoads--;

        this.processThumbnailQueue();

      });

    }

  }

  // ==========================================
  // LOAD PROTECTED REPORT PHOTO
  // ==========================================

  private async loadThumbnail(
    reportId: string,
    request: ThumbnailRequest
  ): Promise<void> {

    try {

      const admin = auth.currentUser;

      if (
        !admin ||
        admin.uid !== this.activeAdminUid
      ) {
        return;
      }

      const token = await admin.getIdToken();

      if (
        this.isDestroyed ||
        request.controller.signal.aborted ||
        auth.currentUser?.uid !== admin.uid ||
        this.activeAdminUid !== admin.uid
      ) {
        return;
      }

      const endpoint = buildBackendApiUrl(

        '/api/reports/' +

        encodeURIComponent(reportId) +

        '/photos/0'

      );

      const response = await fetch(endpoint, {

        method: 'GET',

        headers: {

          Authorization: `Bearer ${token}`

        },

        cache: 'no-store',

        signal: request.controller.signal

      });

      if (!response.ok) {
        return;
      }

      const contentType = response.headers

        .get('content-type')

        ?.split(';')[0]

        .trim()

        .toLowerCase();

      if (
        contentType !== 'image/jpeg' &&
        contentType !== 'image/png'
      ) {
        return;
      }

      const blob = await response.blob();

      if (
        blob.size === 0 ||
        blob.size > 5 * 1024 * 1024 ||
        this.isDestroyed ||
        request.controller.signal.aborted ||
        auth.currentUser?.uid !== admin.uid ||
        this.activeAdminUid !== admin.uid ||
        this.thumbnailRequests.get(reportId) !== request
      ) {
        return;
      }

      const url = URL.createObjectURL(blob);

      request.url = url;

      this.thumbnailUrls.update(previous => ({

        ...previous,

        [reportId]: url

      }));

    } catch (error) {

      if (
        !request.controller.signal.aborted &&
        !this.isDestroyed
      ) {

        console.warn(
          'Unable to load notification thumbnail:',
          error
        );

      }

    }

  }

  // ==========================================
  // RELEASE PROTECTED THUMBNAILS
  // ==========================================

  private releaseThumbnail(
    reportId: string
  ): void {

    const request =
      this.thumbnailRequests.get(reportId);

    if (request) {

      request.controller.abort();

      if (request.url) {

        URL.revokeObjectURL(request.url);

      }

      this.thumbnailRequests.delete(reportId);

    }

    this.thumbnailUrls.update(previous => {

      const updated = {
        ...previous
      };

      delete updated[reportId];

      return updated;

    });

  }

  onThumbnailError(
    reportId: string
  ): void {

    const request =
      this.thumbnailRequests.get(reportId);

    if (request?.url) {

      URL.revokeObjectURL(request.url);

      request.url = null;

    }

    this.thumbnailUrls.update(previous => {

      const updated = {
        ...previous
      };

      delete updated[reportId];

      return updated;

    });

  }

  private clearThumbnails(): void {

    for (
      const request of this.thumbnailRequests.values()
    ) {

      request.controller.abort();

      if (request.url) {

        URL.revokeObjectURL(request.url);

      }

    }

    this.thumbnailRequests.clear();

    this.thumbnailUrls.set({});

  }

  // ==========================================
  // FIRESTORE ERROR HANDLING
  // ==========================================

  private handleListenerError(
    error: unknown,
    loadId: number
  ): void {

    if (!this.isCurrentLoad(loadId)) {
      return;
    }

    console.error(
      'Administrator notification listener error:',
      error
    );

    this.currentLoadId++;

    this.activeAdminUid = null;

    this.stopFirestoreListeners();

    this.clearThumbnails();

    this.updateUI(() => {

      this.resetNotificationData();

      this.isLoading = false;

      this.errorMessage =
        'Unable to retrieve notifications. Please check your connection or permissions.';

    });

  }

  // ==========================================
  // REFRESH NOTIFICATIONS
  // ==========================================

  refreshNotifications(): void {

    if (this.isDestroyed) {
      return;
    }

    void this.initializeNotifications(
      auth.currentUser
    );

  }

  // ==========================================
  // STOP FIRESTORE LISTENERS
  // ==========================================

  private stopFirestoreListeners(): void {

    this.unsubscribeVerifications?.();

    this.unsubscribeVerifications = null;

    this.unsubscribeReports?.();

    this.unsubscribeReports = null;

    this.unsubscribeSupport?.();

    this.unsubscribeSupport = null;

  }

  // ==========================================
  // COMPONENT CLEANUP
  // ==========================================

  ngOnDestroy(): void {

    this.isDestroyed = true;

    this.currentLoadId++;

    this.activeAdminUid = null;

    this.stopFirestoreListeners();

    this.clearThumbnails();

    this.unsubscribeAuth?.();

    this.unsubscribeAuth = null;

  }

}
