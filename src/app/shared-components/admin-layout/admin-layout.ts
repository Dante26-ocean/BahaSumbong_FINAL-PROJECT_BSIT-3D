
import {
  Component,
  OnInit,
  OnDestroy,
  HostListener,
  signal,
  computed
} from '@angular/core';

import {
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
  NavigationEnd,
  IsActiveMatchOptions
} from '@angular/router';

import { MatIconModule } from '@angular/material/icon';

import {
  User,
  onAuthStateChanged,
  signOut
} from 'firebase/auth';

import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  where,
  Unsubscribe
} from 'firebase/firestore';

import { Subscription } from 'rxjs';

import { auth, db } from '../../firebase';

import {
  buildBackendApiUrl
} from '../../config/backend-api.config';

@Component({
  selector: 'app-admin-layout',

  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    MatIconModule
  ],

  templateUrl: './admin-layout.html',
  styleUrl: './admin-layout.css',
})

export class AdminLayout implements OnInit, OnDestroy {

  // =========================================
  // LAYOUT STATES
  // =========================================

  readonly sidebarCollapsed = signal(false);
  readonly mobileMenuOpen = signal(false);

  readonly isLoading = signal(true);
  readonly errorMessage = signal('');
  readonly adminReady = signal(false);

  // =========================================
  // SIGN OUT STATES
  // =========================================

  readonly isSigningOut = signal(false);
  readonly signOutError = signal('');

  // =========================================
  // ADMINISTRATOR INFORMATION
  // =========================================

  readonly adminName = signal('Administrator');
  readonly adminEmail = signal('');
  readonly adminPhotoURL = signal('');

  readonly isLoadingAdminPhoto = signal(false);

  private fallbackPhotoURL = '';

  private protectedPhotoURL: string | null = null;

  private photoController: AbortController | null = null;

  private photoRequestVersion = 0;

  // =========================================
  // NAVIGATION OPTIONS
  // =========================================

  readonly navigationLinks = [
    {
      label: 'Home',
      icon: 'home',
      route: '/admin/dashboard'
    },
    {
      label: 'My reports',
      icon: 'assignment',
      route: '/admin/reports'
    },
    {
      label: 'Map',
      icon: 'map',
      route: '/admin/map'
    },
    {
      label: 'My profile',
      icon: 'person',
      route: '/admin/profile'
    }
  ];

  readonly activeLinkOptions: IsActiveMatchOptions = {
    paths: 'exact',
    queryParams: 'ignored',
    fragment: 'ignored',
    matrixParams: 'ignored'
  };

  // =========================================
  // ADMINISTRATOR NOTIFICATIONS
  // =========================================

  readonly pendingReports =
    signal<number | null>(null);

  readonly pendingVerificationRequests =
    signal<number | null>(null);

  readonly openSupportRequests =
    signal<number | null>(null);

  readonly pendingNotificationCount = computed(() => {

    const reports = this.pendingReports();

    const verifications =
      this.pendingVerificationRequests();

    const support =
      this.openSupportRequests();

    if (
      !this.adminReady() ||
      reports === null ||
      verifications === null ||
      support === null
    ) {
      return null;
    }

    return reports + verifications + support;

  });

  // =========================================
  // SUBSCRIPTIONS
  // =========================================

  private authUnsubscribe:
    (() => void) | null = null;

  private routerSubscription:
    Subscription | null = null;

  private notificationUnsubscribes:
    Unsubscribe[] = [];

  private destroyed = false;

  private sessionVersion = 0;

  constructor(
    private readonly router: Router
  ) {}

  // =========================================
  // COMPONENT INITIALIZATION
  // =========================================

  ngOnInit(): void {

    this.routerSubscription =
      this.router.events.subscribe(event => {

        if (event instanceof NavigationEnd) {

          this.closeMobileMenu();

        }

      });

    this.authUnsubscribe = onAuthStateChanged(

      auth,

      user => {

        void this.initializeAdministrator(user);

      },

      error => {

        if (this.destroyed) {
          return;
        }

        console.error(
          'Administrator authentication error:',
          error
        );

        this.sessionVersion++;

        this.stopNotificationListeners();

        this.clearAdministrator();

        this.errorMessage.set(
          'Unable to verify your administrator session.'
        );

        this.isLoading.set(false);

      }

    );

  }

  // =========================================
  // COMPONENT CLEANUP
  // =========================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.sessionVersion++;

    this.authUnsubscribe?.();
    this.authUnsubscribe = null;

    this.routerSubscription?.unsubscribe();
    this.routerSubscription = null;

    this.stopNotificationListeners();

    this.clearAdministrator();

  }

  // =========================================
  // DESKTOP SIDEBAR
  // =========================================

  toggleDesktopSidebar(): void {

    this.sidebarCollapsed.update(
      value => !value
    );

  }

  // =========================================
  // MOBILE SIDEBAR
  // =========================================

  toggleMobileMenu(): void {

    this.mobileMenuOpen.update(
      value => !value
    );

  }

  closeMobileMenu(): void {

    this.mobileMenuOpen.set(false);

  }

  @HostListener('document:keydown.escape')
  onEscape(): void {

    this.closeMobileMenu();

  }

  @HostListener('window:resize')
  onWindowResize(): void {

    if (window.innerWidth >= 901) {

      this.closeMobileMenu();

    }

  }

  // =========================================
  // NEW: ADMINISTRATOR SIGN OUT
  // =========================================

  async signOutAdministrator(): Promise<void> {

    if (
      this.destroyed ||
      this.isSigningOut() ||
      !this.adminReady()
    ) {
      return;
    }

    const user = auth.currentUser;

    this.signOutError.set('');

    if (!user) {

      await this.router.navigateByUrl(
        '/login',
        { replaceUrl: true }
      );

      return;

    }

    const confirmed = window.confirm(
      'Are you sure you want to sign out?'
    );

    if (!confirmed) {
      return;
    }

    this.isSigningOut.set(true);

    try {

      // End the actual Firebase authentication session.

      await signOut(auth);

      if (this.destroyed) {
        return;
      }

      // Existing authentication listener will also
      // clear administrator information and subscriptions.

      this.closeMobileMenu();

      // Replace the current history entry with Login.

      const navigated = await this.router.navigateByUrl(
        '/login',
        { replaceUrl: true }
      );

      if (!navigated && !this.destroyed) {

        this.errorMessage.set(
          'You have signed out. Please return to Login.'
        );

      }

    } catch (error: unknown) {

      if (this.destroyed) {
        return;
      }

      console.error(
        'Administrator sign-out error:',
        error
      );

      if (auth.currentUser) {

        this.signOutError.set(
          'Unable to sign out. Please try again.'
        );

      } else {

        this.errorMessage.set(
          'You have signed out. Please return to Login.'
        );

      }

    } finally {

      if (!this.destroyed) {

        this.isSigningOut.set(false);

      }

    }

  }

  // =========================================
  // VALIDATE FALLBACK PHOTO URL
  // =========================================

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

  // =========================================
  // ADMINISTRATOR PHOTO FALLBACK
  // =========================================

  onAdminPhotoError(): void {

    if (this.protectedPhotoURL) {

      this.releaseProtectedPhoto();

      this.adminPhotoURL.set(
        this.fallbackPhotoURL
      );

    } else {

      this.fallbackPhotoURL = '';

      this.adminPhotoURL.set('');

    }

  }

  // =========================================
  // VERIFY ADMINISTRATOR SESSION
  // =========================================

  private async initializeAdministrator(
    user: User | null
  ): Promise<void> {

    if (this.destroyed) {
      return;
    }

    const version = ++this.sessionVersion;

    this.stopNotificationListeners();

    this.clearAdministrator();

    this.isLoading.set(true);

    this.errorMessage.set('');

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

      const adminSnap =
        await getDocFromServer(adminRef);

      if (!this.isCurrentSession(
        version,
        user.uid
      )) {
        return;
      }

      if (!adminSnap.exists()) {

        this.errorMessage.set(
          'Administrator account not found.'
        );

        return;

      }

      const adminData = adminSnap.data();

      if (
        adminData['role'] !== 'admin' ||
        adminData['uid'] !== user.uid
      ) {

        this.errorMessage.set(
          'Administrator access is required.'
        );

        return;

      }

      const displayName =
        typeof adminData['displayName'] === 'string'
          ? adminData['displayName'].trim()
          : '';

      this.adminName.set(

        displayName ||
        user.displayName ||
        'Administrator'

      );

      this.adminEmail.set(
        user.email || ''
      );

      this.fallbackPhotoURL =
        this.getSafePhotoURL(user.photoURL);

      this.adminPhotoURL.set(
        this.fallbackPhotoURL
      );

      this.adminReady.set(true);

      this.subscribeToNotifications(
        version,
        user.uid
      );

      // Load the custom photo independently.
      // Do not block the persistent layout.

      if (adminData['profilePhoto']) {

        void this.refreshAdminPhoto(
          user.uid,
          true
        );

      }

    } catch (error) {

      console.error(
        'Unable to initialize administrator layout:',
        error
      );

      if (this.isCurrentSession(
        version,
        user.uid
      )) {

        this.stopNotificationListeners();

        this.clearAdministrator();

        this.errorMessage.set(
          'Unable to load your administrator account.'
        );

      }

    } finally {

      if (this.isCurrentSession(
        version,
        user.uid
      )) {

        this.isLoading.set(false);

      }

    }

  }

  // =========================================
  // VALIDATE ASYNCHRONOUS SESSION
  // =========================================

  private isCurrentSession(
    version: number,
    uid: string
  ): boolean {

    return (
      !this.destroyed &&
      this.sessionVersion === version &&
      auth.currentUser?.uid === uid
    );

  }

  // =========================================
  // RETRIEVE PROTECTED ADMINISTRATOR PHOTO
  // =========================================

  async refreshAdminPhoto(
    uid: string,
    hasCustomPhoto = true
  ): Promise<boolean> {

    const user = auth.currentUser;

    if (
      this.destroyed ||
      !this.adminReady() ||
      !user ||
      user.uid !== uid
    ) {
      return false;
    }

    const session = this.sessionVersion;

    const requestVersion =
      ++this.photoRequestVersion;

    this.photoController?.abort();

    this.photoController = null;

    if (!hasCustomPhoto) {

      this.releaseProtectedPhoto();

      this.adminPhotoURL.set(
        this.fallbackPhotoURL
      );

      this.isLoadingAdminPhoto.set(false);

      return true;

    }

    const controller =
      new AbortController();

    this.photoController = controller;

    this.isLoadingAdminPhoto.set(true);

    const isCurrentRequest = () => (

      this.isCurrentSession(session, uid) &&

      requestVersion ===
        this.photoRequestVersion &&

      !controller.signal.aborted

    );

    try {

      const token = await user.getIdToken();

      if (!isCurrentRequest()) {
        return false;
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

          signal: controller.signal
        }

      );

      if (!isCurrentRequest()) {

        await response.body?.cancel();

        return false;

      }

      if (response.status === 404) {

        await response.body?.cancel();

        this.releaseProtectedPhoto();

        this.adminPhotoURL.set(
          this.fallbackPhotoURL
        );

        return false;

      }

      if (!response.ok) {

        await response.body?.cancel();

        throw new Error(
          `Profile photo request failed: HTTP ${response.status}`
        );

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

        await response.body?.cancel();

        throw new Error(
          'Unexpected profile photo format.'
        );

      }

      const blob = await response.blob();

      if (!isCurrentRequest()) {
        return false;
      }

      if (
        blob.size === 0 ||
        blob.size > 5 * 1024 * 1024
      ) {

        throw new Error(
          'Invalid profile photo size.'
        );

      }

      const newURL =
        URL.createObjectURL(blob);

      this.releaseProtectedPhoto();

      this.protectedPhotoURL = newURL;

      this.adminPhotoURL.set(newURL);

      return true;

    } catch (error) {

      if (isCurrentRequest()) {

        console.warn(
          'Unable to retrieve protected administrator photo:',
          error
        );

      }

      return false;

    } finally {

      if (isCurrentRequest()) {

        this.photoController = null;

        this.isLoadingAdminPhoto.set(false);

      }

    }

  }

  // =========================================
  // RELEASE TEMPORARY PHOTO URL
  // =========================================

  private releaseProtectedPhoto(): void {

    if (this.protectedPhotoURL) {

      URL.revokeObjectURL(
        this.protectedPhotoURL
      );

      this.protectedPhotoURL = null;

    }

  }

  // =========================================
  // PERSISTENT NOTIFICATION COUNT
  // =========================================

  private subscribeToNotifications(
    version: number,
    uid: string
  ): void {

    const reportsQuery = query(

      collection(db, 'reports'),

      where('status', '==', 'pending')

    );

    const verificationQuery = query(

      collection(db, 'verificationRequests'),

      where('status', '==', 'pending')

    );

    const supportQuery = query(

      collection(db, 'supportRequests'),

      where('status', '==', 'open')

    );

    // PENDING COMMUNITY REPORTS

    this.notificationUnsubscribes.push(

      onSnapshot(

        reportsQuery,

        snapshot => {

          if (!this.isCurrentSession(
            version,
            uid
          )) {
            return;
          }

          this.pendingReports.set(
            snapshot.size
          );

        },

        error => {

          if (!this.isCurrentSession(
            version,
            uid
          )) {
            return;
          }

          console.error(
            'Unable to count pending reports:',
            error
          );

          this.pendingReports.set(null);

        }

      )

    );

    // PENDING VERIFICATION REQUESTS

    this.notificationUnsubscribes.push(

      onSnapshot(

        verificationQuery,

        snapshot => {

          if (!this.isCurrentSession(
            version,
            uid
          )) {
            return;
          }

          const count = snapshot.docs.filter(item => {

            const data = item.data();

            return (
              data['status'] === 'pending' &&
              data['uid'] === item.id
            );

          }).length;

          this.pendingVerificationRequests.set(
            count
          );

        },

        error => {

          if (!this.isCurrentSession(
            version,
            uid
          )) {
            return;
          }

          console.error(
            'Unable to count verification requests:',
            error
          );

          this.pendingVerificationRequests.set(null);

        }

      )

    );

    // OPEN SUPPORT REQUESTS

    this.notificationUnsubscribes.push(

      onSnapshot(

        supportQuery,

        snapshot => {

          if (!this.isCurrentSession(
            version,
            uid
          )) {
            return;
          }

          const count = snapshot.docs.filter(
            item => item.data()['status'] === 'open'
          ).length;

          this.openSupportRequests.set(count);

        },

        error => {

          if (!this.isCurrentSession(
            version,
            uid
          )) {
            return;
          }

          console.error(
            'Unable to count support requests:',
            error
          );

          this.openSupportRequests.set(null);

        }

      )

    );

  }

  // =========================================
  // NOTIFICATION LISTENER CLEANUP
  // =========================================

  private stopNotificationListeners(): void {

    for (
      const unsubscribe of
      this.notificationUnsubscribes
    ) {

      unsubscribe();

    }

    this.notificationUnsubscribes = [];

    this.pendingReports.set(null);

    this.pendingVerificationRequests.set(null);

    this.openSupportRequests.set(null);

  }

  // =========================================
  // CLEAR ADMINISTRATOR INFORMATION
  // =========================================

  private clearAdministrator(): void {

    this.photoRequestVersion++;

    this.photoController?.abort();

    this.photoController = null;

    this.releaseProtectedPhoto();

    this.fallbackPhotoURL = '';

    this.isLoadingAdminPhoto.set(false);

    this.adminReady.set(false);

    this.adminName.set('Administrator');

    this.adminEmail.set('');

    this.adminPhotoURL.set('');

    this.signOutError.set('');

    this.closeMobileMenu();

  }

}
