
import {
  Component,
  OnDestroy,
  ElementRef,
  ViewChild,
  signal,
  computed,
  inject,
  effect,
  untracked
} from '@angular/core';

import {
  DatePipe,
  NgTemplateOutlet
} from '@angular/common';

import { MatIconModule } from '@angular/material/icon';
import { Router, RouterLink } from '@angular/router';
import { signOut } from 'firebase/auth';

import {
  collection,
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
  LayerGroup,
  CircleMarker
} from 'leaflet';

import { auth, db } from '../../../firebase';

import {
  buildBackendApiUrl
} from '../../../config/backend-api.config';

import {
  ResidentProfileService
} from '../../../services/resident-profile.service';

// =========================================
// RESIDENT REPORT INTERFACE
// =========================================

interface ResidentReport {
  id: string;
  problemType: string;
  description: string;
  locationDescription: string;
  status: string;
  createdAt: Date | null;
  latitude: number | null;
  longitude: number | null;
  photoCount: number;
  photoFingerprint: string;
}

interface ReportThumbnailRequest {
  fingerprint: string;
  controller: AbortController | null;
  url: string | null;
}

interface LocationResult {
  name: string;
  latitude: number;
  longitude: number;
}

@Component({
  selector: 'app-dashboard',

  imports: [
    DatePipe,
    NgTemplateOutlet,
    RouterLink,
    MatIconModule
  ],

  templateUrl: './dashboard.html',
  styleUrl: './dashboard.css',

  // Search-only styles.
  // Original Figma CSS remains unchanged.

  styles: [`
    .search-form {
      position: relative;
      width: 100%;
      min-width: 0;
      border: 1px solid #8c9eb4;
      border-radius: 5px;
      color: var(--navy);
      background: transparent;
    }

    .search-form:focus-within {
      outline: 2px solid var(--blue);
      outline-offset: 2px;
    }

    .search-field {
      display: flex;
      align-items: center;
      width: 100%;
      height: 100%;
      min-width: 0;
    }

    .search-field input {
      flex: 1;
      min-width: 0;
      width: 100%;
      height: 100%;
      padding: 0 9px 0 12px;
      border: 0;
      outline: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 11px;
    }

    .search-field input::placeholder {
      color: currentColor;
      opacity: 0.8;
    }

    .search-submit {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 100%;
      border: 0;
      border-radius: inherit;
      background: transparent;
      color: inherit;
    }

    .search-submit mat-icon {
      width: 22px;
      height: 22px;
      font-size: 22px;
    }

    .search-dropdown {
      position: absolute;
      top: calc(100% + 7px);
      left: 0;
      right: 0;
      z-index: 7;
      max-height: min(270px, 45dvh);
      overflow-y: auto;
      color: #0d2440;
      background: #e7f0fa;
      border: 1px solid #94a8c0;
      border-radius: 8px;
      box-shadow: 0 4px 15px rgba(13,36,64,.24);
    }

    .search-dropdown-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 9px 0 12px;
      font-size: 11px;
      font-weight: 600;
    }

    .search-close {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 27px;
      height: 27px;
      border: 0;
      background: transparent;
      color: #0d2440;
    }

    .search-close mat-icon {
      font-size: 18px;
      height: 18px;
      width: 18px;
    }

    .search-feedback {
      margin: 0;
      padding: 10px 12px;
      font-size: 11px;
      line-height: 1.5;
    }

    .search-option {
      display: flex;
      align-items: flex-start;
      gap: 7px;
      width: 100%;
      padding: 9px 10px;
      border: 0;
      border-bottom: 1px solid #cad7e4;
      background: transparent;
      color: #0d2440;
      text-align: left;
      font-size: 11px;
      line-height: 1.4;
    }

    .search-option:hover,
    .search-option:focus-visible {
      background: #d9e7f7;
    }

    .search-option mat-icon {
      flex: none;
      width: 17px;
      height: 17px;
      font-size: 17px;
    }

    .search-option span {
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .search-credit {
      margin: 0;
      padding: 6px 10px 8px;
      color: #47617a;
      text-align: right;
      font-size: 9px;
    }

    .desktop-topbar,
    .mobile-header {
      position: relative;
      z-index: 5;
    }

    .search-form.mobile-search {
      color: #e7f0fa;
    }
  `]
})

export class Dashboard implements OnDestroy {

  // =========================================
  // CENTRALIZED RESIDENT PROFILE
  // =========================================

  private readonly profileService =
    inject(ResidentProfileService);

  readonly resident = computed(() => {

    const profile = this.profileService.profile();

    if (
      !profile ||
      auth.currentUser?.uid !== profile.uid
    ) {
      return null;
    }

    return profile;

  });

  readonly isLoading =
    this.profileService.isLoading;

  readonly errorMessage = computed(() => {

    if (this.isLoading()) {
      return '';
    }

    if (!this.resident()) {

      return (
        this.profileService.errorMessage() ||
        'Please sign in to continue.'
      );

    }

    return '';

  });

  readonly menuOpen = signal(false);

  private readonly residentUid = computed(
    () => this.resident()?.uid || null
  );

  private activeResidentId: string | null = null;

  private residentSessionId = 0;

  // =========================================
  // REPORTS AND STATISTICS
  // =========================================

  readonly reports =
    signal<ResidentReport[]>([]);

  readonly reportsLoading = signal(true);
  readonly reportsError = signal('');

  readonly totalReports = computed(
    () => this.reports().length
  );

  readonly pendingReports = computed(
    () => this.reports().filter(
      r => r.status === 'pending'
    ).length
  );

  readonly inProgressReports = computed(
    () => this.reports().filter(
      r => r.status === 'in_progress'
    ).length
  );

  readonly resolvedReports = computed(
    () => this.reports().filter(
      r => r.status === 'resolved'
    ).length
  );

  readonly rejectedReports = computed(
    () => this.reports().filter(
      r => r.status === 'rejected'
    ).length
  );

  readonly recentReports = computed(
    () => this.reports().slice(0, 5)
  );

  // =========================================
  // PROTECTED REPORT THUMBNAILS
  // =========================================

  readonly thumbnailUrls =
    signal<Record<string, string>>({});

  private readonly thumbnailRequests =
    new Map<string, ReportThumbnailRequest>();

  // =========================================
  // COMBINED NOTIFICATIONS
  // =========================================

  private readonly unreadReportNotificationsCount =
    signal<number | null>(null);

  private readonly unreadSupportNotificationsCount =
    signal<number | null>(null);

  readonly unreadNotificationsCount =
    computed<number | null>(() => {

      const a =
        this.unreadReportNotificationsCount();

      const b =
        this.unreadSupportNotificationsCount();

      return a === null || b === null
        ? null
        : a + b;

    });

  readonly isSigningOut = signal(false);
  readonly signOutError = signal('');

  private unsubscribeReports:
    Unsubscribe | null = null;

  private unsubscribeReportNotifications:
    Unsubscribe | null = null;

  private unsubscribeSupportNotifications:
    Unsubscribe | null = null;

  private destroyed = false;

  // =========================================
  // LEAFLET MAP
  // =========================================

  private dashboardMap:
    LeafletMap | null = null;

  private dashboardMarkers:
    LayerGroup | null = null;

  private searchedLocationMarker:
    CircleMarker | null = null;

  private mapResizeObserver:
    ResizeObserver | null = null;

  private readonly defaultLatitude = 8.5391;

  private readonly defaultLongitude = 124.7538;

  // =========================================
  // LOCATION SEARCH STATES
  // =========================================

  readonly locationQuery = signal('');

  readonly locationResults =
    signal<LocationResult[]>([]);

  readonly locationPanelOpen = signal(false);

  readonly locationSearchError = signal('');

  readonly isSearchingLocation = signal(false);

  private locationSearchController:
    AbortController | null = null;

  private lastLocationRequestAt = 0;

  private readonly locationSearchCache =
    new Map<string, LocationResult[]>();

  // =========================================
  // MAP CONTAINER
  // =========================================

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
  // INITIALIZE CENTRALIZED PROFILE SYNC
  // =========================================

  constructor(
    private readonly router: Router
  ) {

    effect(() => {

      const uid = this.residentUid();

      untracked(() => {

        this.synchronizeResidentSession(uid);

      });

    });

  }

  // =========================================
  // SYNCHRONIZE RESIDENT SESSION
  // =========================================

  private synchronizeResidentSession(
    uid: string | null
  ): void {

    if (
      this.destroyed ||
      this.activeResidentId === uid
    ) {
      return;
    }

    // Clean up the previous resident's data.

    this.stopResidentSession();

    if (
      !uid ||
      auth.currentUser?.uid !== uid
    ) {
      return;
    }

    this.activeResidentId = uid;

    const sessionId =
      this.residentSessionId;

    // Start report and notification listeners
    // only when the resident UID changes.
    //
    // Changing a name or profile picture does
    // not restart the map or these listeners.

    this.subscribeToResidentReports(
      uid,
      sessionId
    );

    this.subscribeToUnreadNotifications(
      uid,
      sessionId
    );

  }

  // =========================================
  // VALIDATE ACTIVE RESIDENT SESSION
  // =========================================

  private isActiveResidentSession(
    uid: string,
    sessionId: number
  ): boolean {

    return (
      !this.destroyed &&
      this.residentSessionId === sessionId &&
      this.activeResidentId === uid &&
      auth.currentUser?.uid === uid &&
      this.residentUid() === uid
    );

  }

  // =========================================
  // CLEAN UP RESIDENT SESSION
  // =========================================

  private stopResidentSession(): void {

    this.residentSessionId++;

    this.activeResidentId = null;

    this.unsubscribeReports?.();

    this.unsubscribeReports = null;

    this.stopUnreadNotificationListeners();

    this.clearReportThumbnails();

    this.cancelLocationSearch();

    this.reports.set([]);

    this.reportsLoading.set(true);

    this.reportsError.set('');

    this.unreadReportNotificationsCount.set(null);

    this.unreadSupportNotificationsCount.set(null);

    this.locationQuery.set('');

    this.locationResults.set([]);

    this.locationPanelOpen.set(false);

    this.locationSearchError.set('');

    this.dashboardMarkers?.clearLayers();

    this.searchedLocationMarker?.remove();

    this.searchedLocationMarker = null;

  }

  // =========================================
  // INITIALIZE LEAFLET DASHBOARD MAP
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

  }

  // =========================================
  // DISPLAY REAL FIRESTORE REPORT MARKERS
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

      const marker = circleMarker(

        [
          report.latitude,
          report.longitude
        ],

        {
          radius: 9,
          color: '#A84C00',
          weight: 2,
          fillColor: '#F59E0B',
          fillOpacity: 0.9,
          bubblingMouseEvents: false
        }

      );

      marker.bindPopup(
        'Saved community report'
      );

      marker.addTo(
        this.dashboardMarkers
      );

    }

  }

  // =========================================
  // LOCATION SEARCH INPUT
  // =========================================

  onLocationQueryInput(event: Event): void {

    const input =
      event.target as HTMLInputElement;

    this.locationQuery.set(
      input.value.slice(0, 120)
    );

    this.locationResults.set([]);

    this.locationSearchError.set('');

    this.locationPanelOpen.set(false);

    this.cancelLocationSearch();

  }

  private cancelLocationSearch(): void {

    this.locationSearchController?.abort();

    this.locationSearchController = null;

    this.isSearchingLocation.set(false);

  }

  // =========================================
  // SEARCH PHILIPPINE LOCATIONS
  // =========================================

  async searchLocations(
    event: Event
  ): Promise<void> {

    event.preventDefault();

    if (
      this.destroyed ||
      this.isSearchingLocation() ||
      !this.resident()
    ) {
      return;
    }

    const queryText =
      this.locationQuery().trim();

    this.locationPanelOpen.set(true);

    this.locationResults.set([]);

    this.locationSearchError.set('');

    if (queryText.length < 3) {

      this.locationSearchError.set(
        'Enter at least three letters to search for a location.'
      );

      return;

    }

    const key =
      queryText.toLocaleLowerCase();

    const cached =
      this.locationSearchCache.get(key);

    if (cached) {

      this.locationResults.set(cached);

      if (!cached.length) {

        this.locationSearchError.set(
          'No matching Philippine locations found.'
        );

      }

      return;

    }

    // Limit requests from this browser tab.

    const now = Date.now();

    if (
      now - this.lastLocationRequestAt < 1200
    ) {

      this.locationSearchError.set(
        'Please wait a moment before searching again.'
      );

      return;

    }

    const controller =
      new AbortController();

    this.locationSearchController =
      controller;

    this.lastLocationRequestAt = now;

    this.isSearchingLocation.set(true);

    try {

      const url = new URL(
        'https://nominatim.openstreetmap.org/search'
      );

      url.searchParams.set(
        'q',
        queryText
      );

      url.searchParams.set(
        'format',
        'jsonv2'
      );

      url.searchParams.set(
        'limit',
        '5'
      );

      url.searchParams.set(
        'countrycodes',
        'ph'
      );

      url.searchParams.set(
        'accept-language',
        'en'
      );

      // Prioritize Northern Mindanao without
      // excluding other Philippine locations.

      url.searchParams.set(
        'viewbox',
        '124.55,8.75,125.0,8.3'
      );

      const response = await fetch(

        url.toString(),

        {
          method: 'GET',

          headers: {
            Accept: 'application/json'
          },

          signal: controller.signal
        }

      );

      if (!response.ok) {

        throw new Error(
          `Location lookup HTTP ${response.status}`
        );

      }

      const body: unknown =
        await response.json();

      if (!Array.isArray(body)) {

        throw new Error(
          'Invalid location search response.'
        );

      }

      const matches: LocationResult[] = [];

      for (const item of body) {

        if (
          !item ||
          typeof item !== 'object'
        ) {
          continue;
        }

        const place =
          item as Record<string, unknown>;

        const latitude =
          Number(place['lat']);

        const longitude =
          Number(place['lon']);

        const name =
          place['display_name'];

        if (
          typeof name !== 'string' ||
          !name.trim() ||
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          latitude < -90 ||
          latitude > 90 ||
          longitude < -180 ||
          longitude > 180
        ) {
          continue;
        }

        matches.push({
          name,
          latitude,
          longitude
        });

      }

      if (
        this.destroyed ||
        controller.signal.aborted ||
        this.locationSearchController !== controller
      ) {
        return;
      }

      this.locationSearchCache.set(
        key,
        matches
      );

      this.locationResults.set(matches);

      if (!matches.length) {

        this.locationSearchError.set(
          'No matching Philippine locations found.'
        );

      }

    } catch (error) {

      if (
        this.destroyed ||
        controller.signal.aborted ||
        this.locationSearchController !== controller
      ) {
        return;
      }

      console.error(
        'Dashboard location search failed:',
        error
      );

      this.locationSearchError.set(
        'Location search is unavailable. Please try again later.'
      );

    } finally {

      if (
        this.locationSearchController === controller
      ) {

        this.locationSearchController = null;

        if (!this.destroyed) {

          this.isSearchingLocation.set(false);

        }

      }

    }

  }

  // =========================================
  // SELECT A SEARCH RESULT
  // =========================================

  selectLocationResult(
    location: LocationResult
  ): void {

    if (
      !this.dashboardMap ||
      this.destroyed
    ) {

      this.locationSearchError.set(
        'The dashboard map is not ready.'
      );

      return;

    }

    this.locationQuery.set(
      location.name
    );

    this.locationResults.set([]);

    this.locationPanelOpen.set(false);

    this.locationSearchError.set('');

    this.dashboardMap.flyTo(

      [
        location.latitude,
        location.longitude
      ],

      15,

      {
        duration: 0.8
      }

    );

    // Blue: searched location.
    // Orange: existing Firestore reports.

    if (this.searchedLocationMarker) {

      this.searchedLocationMarker.setLatLng([

        location.latitude,
        location.longitude

      ]);

    } else {

      this.searchedLocationMarker =
        circleMarker(

          [
            location.latitude,
            location.longitude
          ],

          {
            radius: 8,
            color: '#0D2440',
            weight: 2,
            fillColor: '#0866FF',
            fillOpacity: 0.95,
            bubblingMouseEvents: false
          }

        ).addTo(this.dashboardMap);

      this.searchedLocationMarker.bindPopup(
        'Searched location'
      );

    }

    this.searchedLocationMarker.openPopup();

  }

  closeLocationResults(): void {

    this.locationPanelOpen.set(false);

    this.cancelLocationSearch();

  }

  // =========================================
  // PROTECTED REPORT PHOTO THUMBNAILS
  // =========================================

  private synchronizeReportThumbnails(): void {

    const wanted = new Map(

      this.recentReports()

        .filter(
          r => r.photoCount >= 1 &&
               r.photoCount <= 3
        )

        .map(
          r => [r.id, r.photoFingerprint]
        )

    );

    for (
      const [id, request]
      of this.thumbnailRequests
    ) {

      if (
        wanted.get(id) !== request.fingerprint
      ) {

        request.controller?.abort();

        if (request.url) {

          URL.revokeObjectURL(
            request.url
          );

        }

        this.thumbnailRequests.delete(id);

      }

    }

    for (const report of this.recentReports()) {

      if (
        !wanted.has(report.id) ||
        this.thumbnailRequests.has(report.id)
      ) {
        continue;
      }

      const controller =
        new AbortController();

      const request: ReportThumbnailRequest = {

        fingerprint: report.photoFingerprint,

        controller,

        url: null

      };

      this.thumbnailRequests.set(
        report.id,
        request
      );

      void this.loadReportThumbnail(

        report.id,

        request,

        controller

      );

    }

    this.publishThumbnailUrls();

  }

  private async loadReportThumbnail(

    reportId: string,

    request: ReportThumbnailRequest,

    controller: AbortController

  ): Promise<void> {

    const currentUser = auth.currentUser;

    const sessionId =
      this.residentSessionId;

    if (

      !currentUser ||

      !this.isActiveResidentSession(
        currentUser.uid,
        sessionId
      )

    ) {
      return;
    }

    const isCurrentRequest = () => (

      this.isActiveResidentSession(
        currentUser.uid,
        sessionId
      ) &&

      !controller.signal.aborted &&

      this.thumbnailRequests.get(reportId) ===
        request

    );

    try {

      const token =
        await currentUser.getIdToken();

      if (!isCurrentRequest()) {
        return;
      }

      const endpoint = buildBackendApiUrl(

        '/api/reports/' +

        encodeURIComponent(reportId) +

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
          `Protected thumbnail request failed (${response.status}).`
        );

      }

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
          'Unexpected protected image type.'
        );

      }

      const blob = await response.blob();

      if (!blob.size) {

        throw new Error(
          'Protected image is empty.'
        );

      }

      if (!isCurrentRequest()) {
        return;
      }

      const url =
        URL.createObjectURL(blob);

      if (!isCurrentRequest()) {

        URL.revokeObjectURL(url);

        return;

      }

      request.url = url;

      request.controller = null;

      this.publishThumbnailUrls();

    } catch (error) {

      if (isCurrentRequest()) {

        console.error(
          'Unable to load dashboard report thumbnail:',
          error
        );

        request.controller = null;

      }

    }

  }

  private publishThumbnailUrls(): void {

    const urls: Record<string, string> = {};

    for (
      const [id, request]
      of this.thumbnailRequests
    ) {

      if (request.url) {

        urls[id] = request.url;

      }

    }

    this.thumbnailUrls.set(urls);

  }

  private clearReportThumbnails(): void {

    for (
      const request
      of this.thumbnailRequests.values()
    ) {

      request.controller?.abort();

      if (request.url) {

        URL.revokeObjectURL(
          request.url
        );

      }

    }

    this.thumbnailRequests.clear();

    this.thumbnailUrls.set({});

  }

  // =========================================
  // REAL-TIME RESIDENT REPORTS
  // =========================================

  private subscribeToResidentReports(

    residentId: string,

    sessionId: number

  ): void {

    this.reportsLoading.set(true);

    this.reportsError.set('');

    const reportsQuery = query(

      collection(db, 'reports'),

      where(
        'residentId',
        '==',
        residentId
      )

    );

    this.unsubscribeReports = onSnapshot(

      reportsQuery,

      snapshot => {

        if (!this.isActiveResidentSession(
          residentId,
          sessionId
        )) {
          return;
        }

        const residentReports: ResidentReport[] =

          snapshot.docs.map(reportDoc => {

            const data = reportDoc.data();

            const createdAtValue =
              data['createdAt'];

            const photoReferences =

              Array.isArray(data['reportPhotos'])

                ? data['reportPhotos']

                : [];

            const latitude =
              data['latitude'];

            const longitude =
              data['longitude'];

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

              problemType:
                data['problemType'] || 'unknown',

              description:
                data['description'] || '',

              locationDescription:
                data['locationDescription'] || '',

              status:
                data['status'] || 'unknown',

              createdAt:

                createdAtValue instanceof Timestamp

                  ? createdAtValue.toDate()

                  : null,

              latitude:

                validCoordinates

                  ? latitude

                  : null,

              longitude:

                validCoordinates

                  ? longitude

                  : null,

              photoCount:
                photoReferences.length,

              photoFingerprint:
                JSON.stringify(photoReferences)

            };

          });

        residentReports.sort(

          (a, b) =>

            (b.createdAt?.getTime() ?? 0) -

            (a.createdAt?.getTime() ?? 0)

        );

        this.reports.set(residentReports);

        this.synchronizeReportThumbnails();

        this.renderDashboardReportMarkers();

        this.reportsLoading.set(false);

        this.reportsError.set('');

      },

      error => {

        if (!this.isActiveResidentSession(
          residentId,
          sessionId
        )) {
          return;
        }

        console.error(
          'Error loading resident reports:',
          error
        );

        this.reportsError.set(
          'Unable to load your reports. Please check your connection or permissions.'
        );

        this.reportsLoading.set(false);

      }

    );

  }

  // =========================================
  // REAL-TIME NOTIFICATIONS
  // =========================================

  private subscribeToUnreadNotifications(

    residentId: string,

    sessionId: number

  ): void {

    this.stopUnreadNotificationListeners();

    this.unreadReportNotificationsCount.set(null);

    this.unreadSupportNotificationsCount.set(null);

    const reportQuery = query(

      collection(
        db,
        'reportNotifications'
      ),

      where(
        'residentId',
        '==',
        residentId
      )

    );

    const supportQuery = query(

      collection(
        db,
        'supportNotifications'
      ),

      where(
        'residentId',
        '==',
        residentId
      )

    );

    this.unsubscribeReportNotifications =
      onSnapshot(

        reportQuery,

        snapshot => {

          if (!this.isActiveResidentSession(
            residentId,
            sessionId
          )) {
            return;
          }

          this.unreadReportNotificationsCount.set(

            snapshot.docs.filter(item => {

              const data = item.data();

              return (

                data['residentId'] === residentId &&

                data['isRead'] !== true

              );

            }).length

          );

        },

        error => {

          if (!this.isActiveResidentSession(
            residentId,
            sessionId
          )) {
            return;
          }

          console.error(
            'Error loading unread report notifications:',
            error
          );

          this.unreadReportNotificationsCount.set(null);

        }

      );

    this.unsubscribeSupportNotifications =
      onSnapshot(

        supportQuery,

        snapshot => {

          if (!this.isActiveResidentSession(
            residentId,
            sessionId
          )) {
            return;
          }

          this.unreadSupportNotificationsCount.set(

            snapshot.docs.filter(item => {

              const data = item.data();

              return (

                data['residentId'] === residentId &&

                data['isRead'] !== true

              );

            }).length

          );

        },

        error => {

          if (!this.isActiveResidentSession(
            residentId,
            sessionId
          )) {
            return;
          }

          console.error(
            'Error loading unread support notifications:',
            error
          );

          this.unreadSupportNotificationsCount.set(null);

        }

      );

  }

  private stopUnreadNotificationListeners(): void {

    this.unsubscribeReportNotifications?.();

    this.unsubscribeReportNotifications = null;

    this.unsubscribeSupportNotifications?.();

    this.unsubscribeSupportNotifications = null;

  }

  // =========================================
  // COMMUNITY NAVIGATION
  // =========================================

  toggleMenu(): void {

    this.menuOpen.update(
      open => !open
    );

  }

  formatProblemType(value: string): string {

    const formatted =
      value.replace(/[_-]/g, ' ').trim();

    return (

      formatted.charAt(0).toUpperCase() +

      formatted.slice(1)

    );

  }

  goToNotifications(): void {

    void this.router.navigate([
      '/community/notifications'
    ]);

  }

  goToProfile(): void {

    void this.router.navigate([
      '/community/profile'
    ]);

  }

  goToCreateReport(): void {

    void this.router.navigate([
      '/community/create-report'
    ]);

  }

  goToMyReports(): void {

    void this.router.navigate([
      '/community/my-reports'
    ]);

  }

  goToCommunityMap(): void {

    void this.router.navigate([
      '/community/map'
    ]);

  }

  goToHelpCenter(): void {

    void this.router.navigate([
      '/community/help-center'
    ]);

  }

  // =========================================
  // RESIDENT SIGN OUT
  // =========================================

  async signOutResident(): Promise<void> {

    if (this.isSigningOut()) {
      return;
    }

    this.isSigningOut.set(true);

    this.signOutError.set('');

    try {

      await signOut(auth);

      if (!this.destroyed) {

        this.stopResidentSession();

      }

    } catch (error) {

      console.error(
        'Resident sign-out failed:',
        error
      );

      if (!this.destroyed) {

        this.signOutError.set(
          'Unable to sign out. Please try again.'
        );

        this.isSigningOut.set(false);

      }

      return;

    }

    try {

      await this.router.navigate(['/login']);

    } catch (error) {

      console.error(
        'Unable to navigate to login:',
        error
      );

      if (!this.destroyed) {

        this.signOutError.set(
          'You have been signed out, but the login page could not be opened.'
        );

      }

    } finally {

      if (!this.destroyed) {

        this.isSigningOut.set(false);

      }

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

    this.searchedLocationMarker?.remove();

    this.searchedLocationMarker = null;

    this.dashboardMap?.remove();

    this.dashboardMap = null;

  }

  // =========================================
  // COMPONENT CLEANUP
  // =========================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.stopResidentSession();

    this.destroyDashboardMap();

    this.locationSearchCache.clear();

    // The centralized ResidentProfileService
    // remains available to other community pages.
    //
    // Angular automatically destroys the effect
    // associated with this Dashboard component.

  }

}
