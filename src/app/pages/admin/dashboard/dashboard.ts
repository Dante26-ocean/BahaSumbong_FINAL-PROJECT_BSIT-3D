
import {
  Component,
  OnInit,
  OnDestroy,
  ElementRef,
  ViewChild,
  inject,
  signal,
  computed
} from '@angular/core';

import { DatePipe } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { Router, RouterLink } from '@angular/router';
import { signOut } from 'firebase/auth';

import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  where,
  Timestamp,
  Unsubscribe
} from 'firebase/firestore';

import {
  map as createMap,
  tileLayer,
  circleMarker,
  layerGroup,
  Map as LeafletMap,
  LayerGroup
} from 'leaflet';

import { auth, db } from '../../../firebase';

import {
  AdminLayout
} from '../../../shared-components/admin-layout/admin-layout';

// =========================================
// COMMUNITY REPORT STRUCTURE
// =========================================

interface CommunityReport {
  id: string;
  residentId: string;
  problemType: string;
  description: string;
  locationDescription: string;
  status: string;
  createdAt: Date | null;
  latitude: number | null;
  longitude: number | null;
}

// =========================================
// ANALYTICS CHART STRUCTURES
// =========================================

interface StatusChartItem {
  key: string;
  label: string;
  count: number;
  percentage: number;
  color: string;
  dashArray: string;
  dashOffset: number;
}

interface MonthlyChartItem {
  key: string;
  label: string;
  count: number;
  x: number;
  y: number;
  height: number;
}

interface ProblemTypeChartItem {
  key: string;
  label: string;
  shortLabel: string;
  count: number;
  y: number;
  barWidth: number;
}

@Component({
  selector: 'app-dashboard',
  imports: [
    DatePipe,
    RouterLink,
    MatIconModule
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.css',
  host: {
    '[class.in-admin-layout]': 'sharedLayout !== null'
  },
})

export class Dashboard implements OnInit, OnDestroy {

  // =========================================
  // DASHBOARD STATES
  // =========================================

  readonly isLoading = signal(true);
  readonly errorMessage = signal('');

  // Detect the persistent administrator layout.
  // Retain the original sidebar until it is connected.

  readonly sharedLayout = inject(AdminLayout, {
    optional: true
  });

  readonly menuOpen = signal(false);

  readonly adminName = signal('Administrator');
  readonly adminEmail = signal('');
  readonly adminPhotoURL = signal('');

  readonly reports = signal<CommunityReport[]>([]);

  // =========================================
  // REPORT STATISTICS
  // =========================================

  readonly totalReports = computed(
    () => this.reports().length
  );

  readonly pendingReports = computed(
    () => this.reports().filter(
      report => report.status === 'pending'
    ).length
  );

  readonly inProgressReports = computed(
    () => this.reports().filter(
      report => report.status === 'in_progress'
    ).length
  );

  readonly resolvedReports = computed(
    () => this.reports().filter(
      report => report.status === 'resolved'
    ).length
  );

  readonly rejectedReports = computed(
    () => this.reports().filter(
      report => report.status === 'rejected'
    ).length
  );

  readonly recentReports = computed(
    () => this.reports().slice(0, 5)
  );

  readonly mappedReportsCount = computed(
    () => this.reports().filter(
      report =>
        report.latitude !== null &&
        report.longitude !== null
    ).length
  );

  // =========================================
  // REPORT STATUS DISTRIBUTION CHART
  // =========================================

  readonly statusChart = computed<StatusChartItem[]>(() => {

    const total = this.totalReports();
    const circumference = 2 * Math.PI * 70;

    const statuses = [
      {
        key: 'pending',
        label: 'Pending',
        count: this.pendingReports(),
        color: '#d97706'
      },
      {
        key: 'in_progress',
        label: 'In Progress',
        count: this.inProgressReports(),
        color: '#2E5E99'
      },
      {
        key: 'resolved',
        label: 'Resolved',
        count: this.resolvedReports(),
        color: '#16a34a'
      },
      {
        key: 'rejected',
        label: 'Rejected',
        count: this.rejectedReports(),
        color: '#dc2626'
      }
    ];

    const knownCount = statuses.reduce(
      (sum, item) => sum + item.count,
      0
    );

    const unknownCount = total - knownCount;

    if (unknownCount > 0) {
      statuses.push({
        key: 'unknown',
        label: 'Unknown Status',
        count: unknownCount,
        color: '#64748b'
      });
    }

    let currentOffset = 0;

    return statuses.map(item => {

      const segmentLength = total > 0
        ? (item.count / total) * circumference
        : 0;

      const result: StatusChartItem = {
        ...item,

        percentage: total > 0
          ? Math.round((item.count / total) * 1000) / 10
          : 0,

        dashArray: `${segmentLength} ${circumference}`,

        dashOffset: -currentOffset
      };

      currentOffset += segmentLength;

      return result;

    });

  });

  // =========================================
  // MONTHLY REPORT SUBMISSIONS
  // =========================================

  readonly monthlyChart = computed<MonthlyChartItem[]>(() => {

    const now = new Date();

    const months = Array.from(
      { length: 6 },
      (_, index) => {

        const date = new Date(
          now.getFullYear(),
          now.getMonth() - 5 + index,
          1
        );

        const key =
          `${date.getFullYear()}-` +
          `${String(date.getMonth() + 1).padStart(2, '0')}`;

        const label =
          `${date.toLocaleString('en-US', { month: 'short' })} ` +
          `${String(date.getFullYear()).slice(-2)}`;

        return {
          key,
          label,
          count: 0
        };

      }
    );

    const counts = new Map(
      months.map(month => [month.key, 0])
    );

    for (const report of this.reports()) {

      if (!report.createdAt) {
        continue;
      }

      const date = report.createdAt;

      const key =
        `${date.getFullYear()}-` +
        `${String(date.getMonth() + 1).padStart(2, '0')}`;

      if (counts.has(key)) {
        counts.set(
          key,
          (counts.get(key) ?? 0) + 1
        );
      }

    }

    const maxCount = Math.max(
      1,
      ...Array.from(counts.values())
    );

    return months.map((month, index) => {

      const count = counts.get(month.key) ?? 0;
      const height = (count / maxCount) * 135;

      return {
        key: month.key,
        label: month.label,
        count,
        x: 50 + index * 92,
        y: 195 - height,
        height
      };

    });

  });

  readonly recentSixMonthsTotal = computed(
    () => this.monthlyChart().reduce(
      (sum, month) => sum + month.count,
      0
    )
  );

  // =========================================
  // MOST COMMON PROBLEM TYPES
  // =========================================

  readonly problemTypeChart = computed<ProblemTypeChartItem[]>(() => {

    const counts = new Map<
      string,
      { label: string; count: number }
    >();

    for (const report of this.reports()) {

      const label = this.formatProblemType(
        report.problemType
      );

      const key = label.toLocaleLowerCase('en-US');

      const previous = counts.get(key);

      counts.set(key, {
        label,
        count: (previous?.count ?? 0) + 1
      });

    }

    const sorted = Array.from(
      counts,
      ([key, value]) => ({
        key,
        ...value
      })
    ).sort(
      (a, b) =>
        b.count - a.count ||
        a.label.localeCompare(b.label)
    );

    const display = sorted.slice(0, 5);

    const otherCount = sorted
      .slice(5)
      .reduce(
        (sum, item) => sum + item.count,
        0
      );

    if (otherCount > 0) {
      display.push({
        key: 'other-types',
        label: 'Other problem types',
        count: otherCount
      });
    }

    const maxCount = Math.max(
      1,
      ...display.map(item => item.count)
    );

    return display.map((item, index) => ({

      ...item,

      shortLabel: item.label.length > 30
        ? `${item.label.slice(0, 27)}...`
        : item.label,

      y: 24 + index * 48,

      barWidth: (item.count / maxCount) * 345

    }));

  });

  readonly problemChartHeight = computed(
    () => 50 + this.problemTypeChart().length * 48
  );

  // =========================================
  // ADMINISTRATOR NOTIFICATION COUNT
  // =========================================

  readonly pendingVerificationRequests =
    signal<number | null>(null);

  readonly openSupportRequests =
    signal<number | null>(null);

  readonly pendingNotificationCount =
    computed<number | null>(() => {

      // Use the persistent notification count
      // when inside the shared layout.

      if (this.sharedLayout) {
        return this.sharedLayout.pendingNotificationCount();
      }

      const verifications =
        this.pendingVerificationRequests();

      const supportRequests =
        this.openSupportRequests();

      if (
        this.isLoading() ||
        this.errorMessage() ||
        verifications === null ||
        supportRequests === null
      ) {
        return null;
      }

      return (
        this.pendingReports() +
        verifications +
        supportRequests
      );

    });

  // =========================================
  // SIGN OUT STATES
  // =========================================

  readonly isSigningOut = signal(false);
  readonly signOutError = signal('');

  // =========================================
  // FIRESTORE LISTENERS
  // =========================================

  private unsubscribeReports: Unsubscribe | null = null;

  private unsubscribeVerifications: Unsubscribe | null = null;

  private unsubscribeSupport: Unsubscribe | null = null;

  private destroyed = false;

  // =========================================
  // LEAFLET DASHBOARD MAP
  // =========================================

  private dashboardMap: LeafletMap | null = null;

  private dashboardMarkers: LayerGroup | null = null;

  private mapResizeObserver: ResizeObserver | null = null;

  private readonly defaultLatitude = 8.5391;
  private readonly defaultLongitude = 124.7538;

  readonly mapError = signal('');

  @ViewChild('dashboardMapContainer')
  set dashboardMapContainer(
    element: ElementRef<HTMLDivElement> | undefined
  ) {

    if (this.destroyed) {
      return;
    }

    if (!element) {
      this.destroyDashboardMap();
      return;
    }

    if (this.dashboardMap) {
      return;
    }

    this.initializeDashboardMap(
      element.nativeElement
    );

  }

  // =========================================
  // COMPONENT LIFECYCLE
  // =========================================

  constructor(
    private readonly router: Router
  ) {}

  ngOnInit(): void {

    void this.initializeDashboard();

  }

  ngOnDestroy(): void {

    this.destroyed = true;

    this.stopFirestoreListeners();

    this.destroyDashboardMap();

  }

  // =========================================
  // FALLBACK SIDEBAR
  // =========================================

  toggleMenu(): void {

    this.menuOpen.update(value => !value);

  }

  closeMenu(): void {

    this.menuOpen.set(false);

  }

  // =========================================
  // PROFILE PHOTO FALLBACK
  // =========================================

  onAdminPhotoError(): void {

    this.adminPhotoURL.set('');

  }

  // =========================================
  // FORMAT PROBLEM TYPES
  // =========================================

  formatProblemType(raw: string): string {

    const label = raw
      .trim()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ');

    return label
      ? label.replace(/\b\w/g, char => char.toUpperCase())
      : 'Unknown';

  }

  // =========================================
  // ADMIN DASHBOARD INITIALIZATION
  // =========================================

  private async initializeDashboard(): Promise<void> {

    try {

      await auth.authStateReady();

      if (this.destroyed) {
        return;
      }

      const currentUser = auth.currentUser;

      if (!currentUser) {

        this.errorMessage.set(
          'Please sign in as an administrator.'
        );

        this.isLoading.set(false);

        return;

      }

      const adminRef = doc(
        db,
        'users',
        currentUser.uid
      );

      const adminSnap = await getDocFromServer(
        adminRef
      );

      if (
        this.destroyed ||
        auth.currentUser?.uid !== currentUser.uid
      ) {
        return;
      }

      if (!adminSnap.exists()) {

        this.errorMessage.set(
          'Administrator account not found.'
        );

        this.isLoading.set(false);

        return;

      }

      const adminData = adminSnap.data();

      // Preserve administrator role and UID validation.

      if (
        adminData['role'] !== 'admin' ||
        adminData['uid'] !== currentUser.uid
      ) {

        this.errorMessage.set(
          'You do not have permission to access this dashboard.'
        );

        this.isLoading.set(false);

        return;

      }

      this.adminName.set(
        typeof adminData['displayName'] === 'string'
          ? adminData['displayName']
          : currentUser.displayName || 'Administrator'
      );

      this.adminEmail.set(
        currentUser.email || ''
      );

      const photoURL = currentUser.photoURL || '';

      this.adminPhotoURL.set(
        photoURL.startsWith('https://')
          ? photoURL
          : ''
      );

      this.subscribeToReports();

      // Avoid duplicate verification and support
      // listeners when the shared layout is mounted.

      if (!this.sharedLayout) {
        this.subscribeToPendingNotifications();
      }

    } catch (error) {

      console.error(
        'Error initializing Admin Dashboard:',
        error
      );

      if (!this.destroyed) {

        this.errorMessage.set(
          'Unable to initialize the Administrator Dashboard.'
        );

        this.isLoading.set(false);

      }

    }

  }

  // =========================================
  // REAL-TIME COMMUNITY REPORT RETRIEVAL
  // =========================================

  private subscribeToReports(): void {

    const reportsRef = collection(
      db,
      'reports'
    );

    this.unsubscribeReports = onSnapshot(

      reportsRef,

      snapshot => {

        if (this.destroyed) {
          return;
        }

        const allReports: CommunityReport[] =
          snapshot.docs.map(reportDoc => {

            const data = reportDoc.data();

            const createdAt = data['createdAt'];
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
                  ? data['residentId']
                  : '',

              problemType:
                typeof data['problemType'] === 'string'
                  ? data['problemType']
                  : 'unknown',

              description:
                typeof data['description'] === 'string'
                  ? data['description']
                  : '',

              locationDescription:
                typeof data['locationDescription'] === 'string'
                  ? data['locationDescription']
                  : '',

              status:
                typeof data['status'] === 'string'
                  ? data['status']
                  : 'unknown',

              createdAt:
                createdAt instanceof Timestamp
                  ? createdAt.toDate()
                  : null,

              latitude: validCoordinates
                ? latitude as number
                : null,

              longitude: validCoordinates
                ? longitude as number
                : null

            };

          });

        allReports.sort((a, b) => {

          const dateA =
            a.createdAt?.getTime() ?? 0;

          const dateB =
            b.createdAt?.getTime() ?? 0;

          return dateB - dateA;

        });

        this.reports.set(allReports);

        this.renderDashboardReportMarkers();

        this.errorMessage.set('');

        this.isLoading.set(false);

      },

      error => {

        if (this.destroyed) {
          return;
        }

        console.error(
          'Error retrieving dashboard reports:',
          error
        );

        this.reports.set([]);

        this.dashboardMarkers?.clearLayers();

        if (error.code === 'permission-denied') {

          this.errorMessage.set(
            'Permission denied. Administrator access is required.'
          );

        } else {

          this.errorMessage.set(
            'Unable to retrieve community reports. ' +
            'Please check your connection.'
          );

        }

        this.isLoading.set(false);

      }

    );

  }

  // =========================================
  // INITIALIZE EMBEDDED LEAFLET MAP
  // =========================================

  private initializeDashboardMap(
    container: HTMLDivElement
  ): void {

    if (
      this.dashboardMap ||
      this.destroyed
    ) {
      return;
    }

    try {

      this.dashboardMap = createMap(container, {

        center: [
          this.defaultLatitude,
          this.defaultLongitude
        ],

        zoom: 13,
        zoomControl: true,
        scrollWheelZoom: false

      });

      tileLayer(
        'https://tile.openstreetmap.org/{z}/{x}/{y}.png',

        {
          maxZoom: 19,

          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }

      ).addTo(this.dashboardMap);

      this.dashboardMarkers =
        layerGroup().addTo(this.dashboardMap);

      this.renderDashboardReportMarkers();

      // Resize the map when the persistent sidebar
      // expands or collapses.

      this.mapResizeObserver =
        new ResizeObserver(() => {

          if (!this.destroyed) {

            this.dashboardMap?.invalidateSize({
              pan: false
            });

          }

        });

      this.mapResizeObserver.observe(container);

      requestAnimationFrame(() => {

        if (!this.destroyed) {

          this.dashboardMap?.invalidateSize({
            pan: false
          });

        }

      });

    } catch (error) {

      console.error(
        'Unable to initialize dashboard map:',
        error
      );

      this.destroyDashboardMap();

      this.mapError.set(
        'Unable to display the map. You can still open the full Community Map.'
      );

    }

  }

  // =========================================
  // REPORT MARKER COLORS
  // =========================================

  private getReportMarkerColor(
    status: string
  ): string {

    switch (status) {

      case 'pending':
        return '#d97706';

      case 'in_progress':
        return '#2E5E99';

      case 'resolved':
        return '#16a34a';

      case 'rejected':
        return '#dc2626';

      default:
        return '#64748b';

    }

  }

  // =========================================
  // RENDER ACTUAL FIRESTORE REPORT MARKERS
  // =========================================

  private renderDashboardReportMarkers(): void {

    if (!this.dashboardMarkers) {
      return;
    }

    this.dashboardMarkers.clearLayers();

    for (const report of this.reports()) {

      if (
        report.latitude === null ||
        report.longitude === null
      ) {
        continue;
      }

      const color = this.getReportMarkerColor(
        report.status
      );

      const marker = circleMarker(

        [
          report.latitude,
          report.longitude
        ],

        {
          radius: 10,
          color: '#ffffff',
          weight: 3,
          fillColor: color,
          fillOpacity: 0.95,
          bubblingMouseEvents: false
        }

      );

      // Use textContent instead of inserting
      // resident-submitted text as raw HTML.

      const popup = document.createElement('div');

      const title = document.createElement('strong');

      title.textContent = this.formatProblemType(
        report.problemType
      );

      const location = document.createElement('p');

      location.textContent =
        report.locationDescription ||
        'Location unavailable';

      const status = document.createElement('p');

      status.textContent =
        'Status: ' +
        this.formatProblemType(report.status);

      popup.append(
        title,
        location,
        status
      );

      marker.bindPopup(popup);

      marker.addTo(
        this.dashboardMarkers
      );

    }

  }

  // =========================================
  // CLEAN UP LEAFLET MAP
  // =========================================

  private destroyDashboardMap(): void {

    this.mapResizeObserver?.disconnect();
    this.mapResizeObserver = null;

    this.dashboardMarkers?.clearLayers();
    this.dashboardMarkers = null;

    this.dashboardMap?.remove();
    this.dashboardMap = null;

  }

  // =========================================
  // FALLBACK NOTIFICATION LISTENERS
  // =========================================

  private subscribeToPendingNotifications(): void {

    this.unsubscribeVerifications?.();
    this.unsubscribeSupport?.();

    this.pendingVerificationRequests.set(null);
    this.openSupportRequests.set(null);

    const verificationQuery = query(
      collection(db, 'verificationRequests'),
      where('status', '==', 'pending')
    );

    this.unsubscribeVerifications = onSnapshot(

      verificationQuery,

      snapshot => {

        if (this.destroyed) {
          return;
        }

        const count = snapshot.docs.filter(item => {

          const data = item.data();

          return (
            data['status'] === 'pending' &&
            data['uid'] === item.id
          );

        }).length;

        this.pendingVerificationRequests.set(count);

      },

      error => {

        if (this.destroyed) {
          return;
        }

        console.error(
          'Unable to count pending verifications:',
          error
        );

        this.pendingVerificationRequests.set(null);

      }

    );

    const supportQuery = query(
      collection(db, 'supportRequests'),
      where('status', '==', 'open')
    );

    this.unsubscribeSupport = onSnapshot(

      supportQuery,

      snapshot => {

        if (this.destroyed) {
          return;
        }

        const count = snapshot.docs.filter(
          item => item.data()['status'] === 'open'
        ).length;

        this.openSupportRequests.set(count);

      },

      error => {

        if (this.destroyed) {
          return;
        }

        console.error(
          'Unable to count open support requests:',
          error
        );

        this.openSupportRequests.set(null);

      }

    );

  }

  // =========================================
  // FIRESTORE LISTENER CLEANUP
  // =========================================

  private stopFirestoreListeners(): void {

    this.unsubscribeReports?.();
    this.unsubscribeReports = null;

    this.unsubscribeVerifications?.();
    this.unsubscribeVerifications = null;

    this.unsubscribeSupport?.();
    this.unsubscribeSupport = null;

  }

  // =========================================
  // ADMINISTRATOR SIGN OUT
  // =========================================

  async signOutAdministrator(): Promise<void> {

    if (this.isSigningOut()) {
      return;
    }

    this.isSigningOut.set(true);
    this.signOutError.set('');

    try {

      await signOut(auth);

      this.stopFirestoreListeners();

      this.destroyDashboardMap();

      this.reports.set([]);

      this.adminName.set('Administrator');
      this.adminEmail.set('');
      this.adminPhotoURL.set('');

      this.pendingVerificationRequests.set(null);
      this.openSupportRequests.set(null);

      this.isLoading.set(true);

      await this.router.navigate(['/login']);

    } catch (error) {

      console.error(
        'Administrator sign-out failed:',
        error
      );

      if (!this.destroyed) {

        this.signOutError.set(
          'Unable to complete sign out. Please try again.'
        );

      }

    } finally {

      if (!this.destroyed) {
        this.isSigningOut.set(false);
      }

    }

  }

}
