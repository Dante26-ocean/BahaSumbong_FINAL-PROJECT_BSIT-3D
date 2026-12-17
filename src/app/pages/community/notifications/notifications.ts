
import {
  Component,
  NgZone,
  OnInit,
  OnDestroy,
  inject
} from '@angular/core';

import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import {
  onAuthStateChanged,
  User,
  Unsubscribe
} from 'firebase/auth';

import {
  collection,
  doc,
  onSnapshot,
  query,
  where,
  Timestamp,
  updateDoc,
  writeBatch
} from 'firebase/firestore';

import { auth, db } from '../../../firebase';

import {
  ResidentProfileService
} from '../../../services/resident-profile.service';

// ==========================================
// NOTIFICATION TYPES
// ==========================================

export type ReportNotificationStatus =
  | 'in_progress'
  | 'resolved'
  | 'rejected';

export type SupportNotificationStatus =
  | 'in_progress'
  | 'resolved';

export type ResidentNotificationStatus =
  | ReportNotificationStatus
  | SupportNotificationStatus;

export type ResidentNotificationType =
  | 'report'
  | 'support';

export type ResidentNotificationCollection =
  | 'reportNotifications'
  | 'supportNotifications';

// ==========================================
// RESIDENT NOTIFICATION DATA
// ==========================================

export interface ResidentNotification {

  // Unique display ID across both collections.
  id: string;

  // Actual Firestore document identifier.
  documentId: string;

  collectionName: ResidentNotificationCollection;
  type: ResidentNotificationType;

  reportId: string | null;
  supportRequestId: string | null;

  residentId: string;
  title: string;
  locationDescription: string;

  status: ResidentNotificationStatus;
  statusLabel: string;
  message: string;

  updatedAt: Date | null;
  updatedAtText: string;
  timestamp: number;

  isRead: boolean;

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
  // CENTRALIZED RESIDENT PROFILE SERVICE
  // ==========================================

  private readonly profileService =
    inject(ResidentProfileService);

  // ==========================================
  // SIDEBAR AND ACCOUNT INFORMATION
  // ==========================================

  sidebarCollapsed = false;
  mobileMenuOpen = false;

  // ==========================================
  // SYNCHRONIZED RESIDENT ACCOUNT
  // ==========================================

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

  // ==========================================
  // SIDEBAR AND MOBILE MENU CONTROLS
  // ==========================================

  toggleSidebar(): void {
    this.sidebarCollapsed = !this.sidebarCollapsed;
  }

  toggleMobileMenu(): void {
    this.mobileMenuOpen = !this.mobileMenuOpen;
  }

  closeMobileMenu(): void {
    this.mobileMenuOpen = false;
  }

  // ==========================================
  // NOTIFICATION STATES
  // ==========================================

  notifications: ResidentNotification[] = [];

  isLoading = true;
  errorMessage = '';

  // ==========================================
  // READ / UNREAD STATES
  // ==========================================

  actionErrorMessage = '';

  private readonly updatingNotificationIds =
    new Set<string>();

  // ==========================================
  // MARK ALL AS READ STATE
  // ==========================================

  isMarkingAllAsRead = false;

  // ==========================================
  // NOTIFICATION COUNTERS
  // ==========================================

  get unreadCount(): number {
    return this.notifications.filter(
      notification => !notification.isRead
    ).length;
  }

  get reportNotificationCount(): number {
    return this.notifications.filter(
      notification => notification.type === 'report'
    ).length;
  }

  get supportNotificationCount(): number {
    return this.notifications.filter(
      notification => notification.type === 'support'
    ).length;
  }

  // ==========================================
  // INDIVIDUAL UPDATE STATE
  // ==========================================

  get hasIndividualUpdates(): boolean {
    return this.updatingNotificationIds.size > 0;
  }

  isUpdatingNotification(
    notificationId: string
  ): boolean {

    return (
      this.isMarkingAllAsRead ||
      this.updatingNotificationIds.has(
        notificationId
      )
    );

  }

  // ==========================================
  // REAL-TIME SOURCE DATA
  // ==========================================

  private reportNotificationItems:
    ResidentNotification[] = [];

  private supportNotificationItems:
    ResidentNotification[] = [];

  private reportNotificationsLoaded = false;
  private supportNotificationsLoaded = false;

  // ==========================================
  // FIREBASE LISTENERS
  // ==========================================

  private unsubscribeAuth:
    Unsubscribe | null = null;

  private unsubscribeReportNotifications:
    (() => void) | null = null;

  private unsubscribeSupportNotifications:
    (() => void) | null = null;

  private currentListenerId = 0;
  private isDestroyed = false;

  constructor(
    private readonly ngZone: NgZone
  ) {}

  // ==========================================
  // INITIALIZE NOTIFICATIONS
  // ==========================================

  ngOnInit(): void {

    this.unsubscribeAuth = onAuthStateChanged(

      auth,

      (user) => {

        if (this.isDestroyed) {
          return;
        }

        this.listenToResidentNotifications(user);

      },

      (error) => {

        if (this.isDestroyed) {
          return;
        }

        this.currentListenerId++;

        this.stopNotificationListeners();

        console.error(
          'Notification authentication failed:',
          error
        );

        this.ngZone.run(() => {

          this.notifications = [];

          this.reportNotificationItems = [];
          this.supportNotificationItems = [];

          this.reportNotificationsLoaded = false;
          this.supportNotificationsLoaded = false;

          this.isLoading = false;
          this.actionErrorMessage = '';

          this.errorMessage =
            'Unable to verify your account. Please sign in again.';

        });

      }

    );

  }

  // ==========================================
  // LISTEN TO RESIDENT NOTIFICATIONS
  // ==========================================

  private listenToResidentNotifications(
    user: User | null
  ): void {

    const listenerId =
      ++this.currentListenerId;

    // Stop listeners belonging to a previous
    // session, user, or refresh operation.

    this.stopNotificationListeners();

    this.ngZone.run(() => {

      this.notifications = [];

      this.reportNotificationItems = [];
      this.supportNotificationItems = [];

      this.reportNotificationsLoaded = false;
      this.supportNotificationsLoaded = false;

      this.isLoading = true;
      this.errorMessage = '';
      this.actionErrorMessage = '';

    });

    if (!user) {

      this.ngZone.run(() => {

        this.isLoading = false;

        this.errorMessage =
          'Please sign in to view your notifications.';

      });

      return;

    }

    try {

      // Existing two notification sources.

      this.listenToReportNotifications(
        user,
        listenerId
      );

      this.listenToSupportNotifications(
        user,
        listenerId
      );

    } catch (error) {

      this.handleNotificationListenerError(
        error,
        listenerId
      );

    }

  }

  // ==========================================
  // REPORT NOTIFICATION HISTORY
  // ==========================================

  private listenToReportNotifications(
    user: User,
    listenerId: number
  ): void {

    const residentNotificationsQuery = query(
      collection(db, 'reportNotifications'),
      where('residentId', '==', user.uid)
    );

    this.unsubscribeReportNotifications = onSnapshot(

      residentNotificationsQuery,

      (snapshot) => {

        if (
          this.isDestroyed ||
          listenerId !== this.currentListenerId
        ) {
          return;
        }

        const items: ResidentNotification[] = [];

        snapshot.forEach(notificationSnapshot => {

          const data = notificationSnapshot.data();

          // Defense-in-depth ownership validation.

          if (data['residentId'] !== user.uid) {
            return;
          }

          // Validate report status.

          const statusValue: unknown =
            data['status'];

          if (
            statusValue !== 'in_progress' &&
            statusValue !== 'resolved' &&
            statusValue !== 'rejected'
          ) {
            return;
          }

          const status: ReportNotificationStatus =
            statusValue;

          // Validate report identifier.

          const reportId =
            data['reportId'];

          if (
            typeof reportId !== 'string' ||
            reportId.trim().length === 0
          ) {
            return;
          }

          // Report information.

          const problemType = this.formatProblemType(
            data['problemType']
          );

          const locationDescription =
            typeof data['locationDescription'] === 'string'
              ? data['locationDescription']
              : '';

          // Notification date.

          const notificationDate = this.toNotificationDate(
            data['createdAt']
          );

          items.push({

            id: `report:${notificationSnapshot.id}`,

            documentId: notificationSnapshot.id,

            collectionName: 'reportNotifications',

            type: 'report',

            reportId,

            supportRequestId: null,

            residentId: user.uid,

            title: problemType,

            locationDescription,

            status,

            statusLabel: this.formatStatus(status),

            message: this.createReportNotificationMessage(
              status
            ),

            updatedAt: notificationDate,

            updatedAtText: notificationDate
              ? notificationDate.toLocaleString()
              : 'Date unavailable',

            timestamp: notificationDate
              ? notificationDate.getTime()
              : 0,

            isRead: data['isRead'] === true

          });

        });

        this.ngZone.run(() => {

          this.reportNotificationItems = items;

          this.reportNotificationsLoaded = true;

          this.updateCombinedNotificationList();

        });

      },

      (error) => {

        this.handleNotificationListenerError(
          error,
          listenerId
        );

      }

    );

  }

  // ==========================================
  // SUPPORT NOTIFICATION HISTORY
  // ==========================================

  private listenToSupportNotifications(
    user: User,
    listenerId: number
  ): void {

    const residentNotificationsQuery = query(
      collection(db, 'supportNotifications'),
      where('residentId', '==', user.uid)
    );

    this.unsubscribeSupportNotifications = onSnapshot(

      residentNotificationsQuery,

      (snapshot) => {

        if (
          this.isDestroyed ||
          listenerId !== this.currentListenerId
        ) {
          return;
        }

        const items: ResidentNotification[] = [];

        snapshot.forEach(notificationSnapshot => {

          const data = notificationSnapshot.data();

          // Defense-in-depth ownership validation.

          if (data['residentId'] !== user.uid) {
            return;
          }

          // Validate support status.

          const statusValue: unknown =
            data['status'];

          if (
            statusValue !== 'in_progress' &&
            statusValue !== 'resolved'
          ) {
            return;
          }

          const status: SupportNotificationStatus =
            statusValue;

          // Validate support request ID.

          const supportRequestId =
            data['supportRequestId'];

          if (
            typeof supportRequestId !== 'string' ||
            supportRequestId.trim().length === 0
          ) {
            return;
          }

          // Support request information.

          const subject =
            typeof data['subject'] === 'string'
              ? data['subject'].trim()
              : '';

          const title =
            subject || 'Support Request';

          // Notification date.

          const notificationDate = this.toNotificationDate(
            data['createdAt']
          );

          items.push({

            id: `support:${notificationSnapshot.id}`,

            documentId: notificationSnapshot.id,

            collectionName: 'supportNotifications',

            type: 'support',

            reportId: null,

            supportRequestId,

            residentId: user.uid,

            title,

            locationDescription: '',

            status,

            statusLabel: this.formatStatus(status),

            message: this.createSupportNotificationMessage(
              status
            ),

            updatedAt: notificationDate,

            updatedAtText: notificationDate
              ? notificationDate.toLocaleString()
              : 'Date unavailable',

            timestamp: notificationDate
              ? notificationDate.getTime()
              : 0,

            isRead: data['isRead'] === true

          });

        });

        this.ngZone.run(() => {

          this.supportNotificationItems = items;

          this.supportNotificationsLoaded = true;

          this.updateCombinedNotificationList();

        });

      },

      (error) => {

        this.handleNotificationListenerError(
          error,
          listenerId
        );

      }

    );

  }

  // ==========================================
  // COMBINE NOTIFICATION HISTORY
  // ==========================================

  private updateCombinedNotificationList(): void {

    // Wait for both collections before showing
    // the complete notification history.

    if (
      !this.reportNotificationsLoaded ||
      !this.supportNotificationsLoaded
    ) {
      return;
    }

    const combinedNotifications = [

      ...this.reportNotificationItems,

      ...this.supportNotificationItems

    ];

    // Newest notifications appear first.

    combinedNotifications.sort(
      (a, b) =>
        b.timestamp - a.timestamp ||
        a.id.localeCompare(b.id)
    );

    this.notifications = combinedNotifications;

    this.isLoading = false;
    this.errorMessage = '';

  }

  // ==========================================
  // FIRESTORE LISTENER ERROR HANDLING
  // ==========================================

  private handleNotificationListenerError(
    error: unknown,
    listenerId: number
  ): void {

    if (
      this.isDestroyed ||
      listenerId !== this.currentListenerId
    ) {
      return;
    }

    console.error(
      'Failed to retrieve resident notifications:',
      error
    );

    // Prevent remaining callbacks from publishing
    // incomplete data after either listener fails.

    this.currentListenerId++;

    this.stopNotificationListeners();

    this.ngZone.run(() => {

      this.notifications = [];

      this.reportNotificationItems = [];
      this.supportNotificationItems = [];

      this.reportNotificationsLoaded = false;
      this.supportNotificationsLoaded = false;

      this.isLoading = false;

      this.errorMessage =
        'Unable to load your notifications. ' +
        'Please check your connection and permissions.';

    });

  }

  // ==========================================
  // MARK INDIVIDUAL NOTIFICATION READ / UNREAD
  // ==========================================

  async setNotificationReadStatus(
    notification: ResidentNotification,
    nextIsRead: boolean
  ): Promise<void> {

    if (
      this.isDestroyed ||
      this.isMarkingAllAsRead ||
      this.updatingNotificationIds.has(
        notification.id
      ) ||
      notification.isRead === nextIsRead
    ) {
      return;
    }

    const currentUser =
      auth.currentUser;

    // Validate current resident.

    if (
      !currentUser ||
      currentUser.uid !== notification.residentId
    ) {

      this.ngZone.run(() => {

        this.actionErrorMessage =
          'Your session is no longer valid. ' +
          'Please sign in again.';

      });

      return;

    }

    this.ngZone.run(() => {

      this.actionErrorMessage = '';

      this.updatingNotificationIds.add(
        notification.id
      );

    });

    try {

      // Update the correct collection.

      const notificationRef = doc(
        db,
        notification.collectionName,
        notification.documentId
      );

      // Firestore rules permit changes to
      // the isRead field only.

      await updateDoc(notificationRef, {
        isRead: nextIsRead
      });

      // The corresponding real-time listener
      // updates the display automatically.

    } catch (error) {

      console.error(
        'Failed to update notification read status:',
        error
      );

      if (!this.isDestroyed) {

        this.ngZone.run(() => {

          this.actionErrorMessage =
            'Unable to update the notification. ' +
            'Please try again.';

        });

      }

    } finally {

      if (!this.isDestroyed) {

        this.ngZone.run(() => {

          this.updatingNotificationIds.delete(
            notification.id
          );

        });

      }

    }

  }

  // ==========================================
  // MARK ALL NOTIFICATIONS AS READ
  // ==========================================

  async markAllNotificationsAsRead(): Promise<void> {

    // Avoid simultaneous bulk and individual updates.

    if (
      this.isDestroyed ||
      this.isLoading ||
      this.isMarkingAllAsRead ||
      this.hasIndividualUpdates
    ) {
      return;
    }

    const currentUser =
      auth.currentUser;

    if (!currentUser) {

      this.ngZone.run(() => {

        this.actionErrorMessage =
          'Please sign in to update notifications.';

      });

      return;

    }

    // Find resident's unread notifications.

    const unreadNotifications =
      this.notifications.filter(notification => {

        return (
          notification.residentId === currentUser.uid &&
          notification.isRead === false
        );

      });

    if (unreadNotifications.length === 0) {
      return;
    }

    this.ngZone.run(() => {

      this.actionErrorMessage = '';

      this.isMarkingAllAsRead = true;

    });

    let committedCount = 0;

    try {

      // Keep each batch below Firestore's
      // maximum batch write count.

      const batchSize = 400;

      for (
        let start = 0;
        start < unreadNotifications.length;
        start += batchSize
      ) {

        // Stop if the active account changes.

        if (
          this.isDestroyed ||
          auth.currentUser?.uid !== currentUser.uid
        ) {

          throw new Error('SESSION_CHANGED');

        }

        const batch = writeBatch(db);

        const currentChunk =
          unreadNotifications.slice(
            start,
            start + batchSize
          );

        // Add both notification types.

        for (const notification of currentChunk) {

          const notificationRef = doc(
            db,
            notification.collectionName,
            notification.documentId
          );

          // Only modify isRead, as permitted
          // by the current Firestore rules.

          batch.update(notificationRef, {
            isRead: true
          });

        }

        await batch.commit();

        committedCount += currentChunk.length;

      }

      // Both real-time listeners update the
      // list and unread count automatically.

    } catch (error) {

      console.error(
        'Failed to mark all notifications as read:',
        error
      );

      if (!this.isDestroyed) {

        this.ngZone.run(() => {

          if (
            error instanceof Error &&
            error.message === 'SESSION_CHANGED'
          ) {

            this.actionErrorMessage =
              'Your session changed. ' +
              'Please sign in again.';

          } else if (committedCount > 0) {

            this.actionErrorMessage =
              'Some notifications were marked as read, ' +
              'but the remaining updates failed. ' +
              'Please try again.';

          } else {

            this.actionErrorMessage =
              'Unable to mark all notifications as read. ' +
              'Please try again.';

          }

        });

      }

    } finally {

      if (!this.isDestroyed) {

        this.ngZone.run(() => {

          this.isMarkingAllAsRead = false;

        });

      }

    }

  }

  // ==========================================
  // NOTIFICATION DATE HELPERS
  // ==========================================

  private toNotificationDate(
    value: unknown
  ): Date | null {

    return value instanceof Timestamp
      ? value.toDate()
      : null;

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
        return 'Others';

      default:
        return 'Community Report';

    }

  }

  // ==========================================
  // FORMAT NOTIFICATION STATUS
  // ==========================================

  private formatStatus(
    status: ResidentNotificationStatus
  ): string {

    switch (status) {

      case 'in_progress':
        return 'In Progress';

      case 'resolved':
        return 'Resolved';

      case 'rejected':
        return 'Rejected';

    }

  }

  // ==========================================
  // REPORT NOTIFICATION MESSAGE
  // ==========================================

  private createReportNotificationMessage(
    status: ReportNotificationStatus
  ): string {

    switch (status) {

      case 'in_progress':
        return (
          'Your submitted report is now in progress.'
        );

      case 'resolved':
        return (
          'Your submitted report has been marked as resolved.'
        );

      case 'rejected':
        return (
          'Your submitted report has been rejected.'
        );

    }

  }

  // ==========================================
  // SUPPORT NOTIFICATION MESSAGE
  // ==========================================

  private createSupportNotificationMessage(
    status: SupportNotificationStatus
  ): string {

    switch (status) {

      case 'in_progress':
        return (
          'Your support request is now in progress.'
        );

      case 'resolved':
        return (
          'Your support request has been marked as resolved.'
        );

    }

  }

  // ==========================================
  // REFRESH NOTIFICATIONS
  // ==========================================

  refreshNotifications(): void {

    if (
      this.isDestroyed ||
      this.isMarkingAllAsRead
    ) {
      return;
    }

    this.listenToResidentNotifications(
      auth.currentUser
    );

  }

  // ==========================================
  // STOP REAL-TIME LISTENERS
  // ==========================================

  private stopNotificationListeners(): void {

    this.unsubscribeReportNotifications?.();

    this.unsubscribeReportNotifications = null;

    this.unsubscribeSupportNotifications?.();

    this.unsubscribeSupportNotifications = null;

  }

  // ==========================================
  // CLEAN UP ALL LISTENERS
  // ==========================================

  ngOnDestroy(): void {

    this.isDestroyed = true;

    this.currentListenerId++;

    this.stopNotificationListeners();

    this.unsubscribeAuth?.();

    this.unsubscribeAuth = null;

    this.updatingNotificationIds.clear();

    // The centralized ResidentProfileService
    // manages its own profile photo and
    // authentication lifecycle.

  }

}
