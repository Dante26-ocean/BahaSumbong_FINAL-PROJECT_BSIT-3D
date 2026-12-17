
import {
  Component,
  AfterViewInit,
  OnDestroy,
  ElementRef,
  ViewChild,
  signal,
  inject
} from '@angular/core';

import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import {
  collection,
  onSnapshot,
  query,
  where,
  Unsubscribe
} from 'firebase/firestore';

import {
  map as createMap,
  tileLayer,
  circleMarker,
  layerGroup,
  Map as LeafletMap,
  CircleMarker,
  LayerGroup,
  LeafletMouseEvent
} from 'leaflet';

import { auth, db } from '../../../firebase';

import {
  ResidentProfileService
} from '../../../services/resident-profile.service';

// =====================================
// NEWLY SELECTED REPORT LOCATION
// =====================================

interface ReportLocation {
  latitude: number;
  longitude: number;
}

// =====================================
// EXISTING REPORT WITH SAVED COORDINATES
// =====================================

interface MappedReport {
  id: string;
  latitude: number;
  longitude: number;
  problemType: string;
  status: string;
}

@Component({
  selector: 'app-map',
  imports: [
    RouterLink,
    MatIconModule
  ],
  templateUrl: './map.html',
  styleUrl: './map.css',
})
export class Map implements AfterViewInit, OnDestroy {

  // =====================================
  // CENTRALIZED RESIDENT PROFILE SERVICE
  // =====================================

  private readonly profileService =
    inject(ResidentProfileService);

  @ViewChild('mapContainer')
  mapContainer!: ElementRef<HTMLDivElement>;

  // =====================================
  // SIDEBAR AND ACCOUNT
  // =====================================

  sidebarCollapsed = false;

  mobileMenuOpen = false;

  // =====================================
  // SYNCHRONIZED RESIDENT PROFILE
  // =====================================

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

  // =====================================
  // SIDEBAR AND MOBILE MENU CONTROLS
  // =====================================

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

  // =====================================
  // LEAFLET INSTANCES
  // =====================================

  private leafletMap:
    LeafletMap | null = null;

  private selectedMarker:
    CircleMarker | null = null;

  private savedMarkers:
    LayerGroup | null = null;

  // Keep Leaflet responsive to layout changes.

  private mapResizeObserver:
    ResizeObserver | null = null;

  // =====================================
  // FIRESTORE LISTENER
  // =====================================

  private unsubscribeReports:
    Unsubscribe | null = null;

  private destroyed = false;

  // Newly selected location.

  readonly selectedLocation =
    signal<ReportLocation | null>(null);

  // Reports already saved in Firestore.

  readonly mappedReports =
    signal<MappedReport[]>([]);

  // Selected existing report.

  readonly selectedSavedReport =
    signal<MappedReport | null>(null);

  // Loading and error states.

  readonly reportsLoading = signal(true);

  readonly reportsError = signal('');

  // Tagoloan, Misamis Oriental, Philippines.

  private readonly defaultLatitude = 8.5391;

  private readonly defaultLongitude = 124.7538;

  // =====================================
  // COMPONENT INITIALIZATION
  // =====================================

  ngAfterViewInit(): void {

    this.initializeMap();

    this.observeMapSize();

    // Retrieve the resident's saved report markers.

    void this.loadSavedReportMarkers();

  }

  // =====================================
  // INITIALIZE LEAFLET MAP
  // =====================================

  private initializeMap(): void {

    if (this.leafletMap) {
      return;
    }

    this.leafletMap = createMap(

      this.mapContainer.nativeElement,

      {
        center: [
          this.defaultLatitude,
          this.defaultLongitude
        ],

        zoom: 13,

        zoomControl: true,

        scrollWheelZoom: true
      }

    );

    // OpenStreetMap tiles.

    tileLayer(

      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',

      {
        maxZoom: 19,

        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }

    ).addTo(this.leafletMap);

    // Separate layer for reports from Firestore.

    this.savedMarkers =
      layerGroup().addTo(this.leafletMap);

    // Click the map to select a NEW report location.

    this.leafletMap.on(

      'click',

      (event: LeafletMouseEvent) => {

        this.markReportLocation(
          event.latlng.lat,
          event.latlng.lng
        );

      }

    );

    console.log(
      'BahaSumbong interactive map initialized.'
    );

  }

  // =====================================
  // RESPONSIVE MAP RESIZING
  // =====================================

  private observeMapSize(): void {

    if (
      this.destroyed ||
      !this.leafletMap ||
      typeof ResizeObserver === 'undefined'
    ) {
      return;
    }

    this.mapResizeObserver?.disconnect();

    this.mapResizeObserver =
      new ResizeObserver(() => {

        if (this.destroyed) {
          return;
        }

        this.leafletMap?.invalidateSize({

          pan: false,

          debounceMoveend: true

        });

      });

    this.mapResizeObserver.observe(
      this.mapContainer.nativeElement
    );

  }

  // =====================================
  // SELECT A NEW REPORT LOCATION
  // =====================================

  private markReportLocation(

    latitude: number,

    longitude: number

  ): void {

    if (!this.leafletMap) {
      return;
    }

    this.selectedLocation.set({

      latitude,

      longitude

    });

    if (this.selectedMarker) {

      this.selectedMarker.setLatLng([

        latitude,

        longitude

      ]);

    } else {

      // Blue marker: newly selected location.

      this.selectedMarker = circleMarker(

        [latitude, longitude],

        {

          radius: 10,

          color: '#0F1F33',

          weight: 3,

          fillColor: '#2E5E99',

          fillOpacity: 1,

          bubblingMouseEvents: false

        }

      ).addTo(this.leafletMap);

      this.selectedMarker.bindPopup(
        'Selected new report location'
      );

    }

    this.selectedMarker.openPopup();

  }

  // =====================================
  // CLEAR SELECTED LOCATION
  // =====================================

  clearSelectedLocation(): void {

    if (this.selectedMarker) {

      this.selectedMarker.remove();

      this.selectedMarker = null;

    }

    this.selectedLocation.set(null);

  }

  // =====================================
  // LOAD RESIDENT'S SAVED REPORT MARKERS
  // =====================================

  private async loadSavedReportMarkers(): Promise<void> {

    try {

      await auth.authStateReady();

      if (this.destroyed) {
        return;
      }

      const currentUser =
        auth.currentUser;

      if (!currentUser) {

        this.reportsError.set(
          'Please sign in to view your saved reports.'
        );

        this.reportsLoading.set(false);

        return;

      }

      // Match the existing Firestore ownership rules.

      const reportsQuery = query(

        collection(db, 'reports'),

        where(
          'residentId',
          '==',
          currentUser.uid
        )

      );

      // Receive real-time report changes.

      this.unsubscribeReports = onSnapshot(

        reportsQuery,

        (snapshot) => {

          if (
            this.destroyed ||
            !this.savedMarkers
          ) {
            return;
          }

          // Remove old displayed markers before refreshing.

          this.savedMarkers.clearLayers();

          const reportsWithCoordinates:
            MappedReport[] = [];

          for (const reportDoc of snapshot.docs) {

            const data =
              reportDoc.data();

            const latitude =
              data['latitude'];

            const longitude =
              data['longitude'];

            // Older reports may not have coordinates.

            if (

              typeof latitude !== 'number' ||

              typeof longitude !== 'number' ||

              !Number.isFinite(latitude) ||

              !Number.isFinite(longitude) ||

              latitude < -90 ||

              latitude > 90 ||

              longitude < -180 ||

              longitude > 180

            ) {
              continue;
            }

            const report: MappedReport = {

              id: reportDoc.id,

              latitude,

              longitude,

              problemType:

                typeof data['problemType'] === 'string'

                  ? data['problemType']

                  : 'unknown',

              status:

                typeof data['status'] === 'string'

                  ? data['status']

                  : 'unknown'

            };

            reportsWithCoordinates.push(report);

            // Orange marker: an existing saved report.

            const marker = circleMarker(

              [latitude, longitude],

              {

                radius: 9,

                color: '#A84C00',

                weight: 2,

                fillColor: '#F59E0B',

                fillOpacity: 0.9,

                // Prevent clicking an existing marker
                // from selecting a new location.

                bubblingMouseEvents: false

              }

            );

            marker.bindPopup(
              'Saved community report'
            );

            // Display report details below the map.

            marker.on('click', () => {

              this.selectedSavedReport.set(report);

            });

            marker.addTo(this.savedMarkers);

          }

          this.mappedReports.set(
            reportsWithCoordinates
          );

          // Keep the selected report updated.

          const selectedId =
            this.selectedSavedReport()?.id;

          const updatedSelection =

            reportsWithCoordinates.find(

              report => report.id === selectedId

            ) ?? null;

          this.selectedSavedReport.set(
            updatedSelection
          );

          this.reportsError.set('');

          this.reportsLoading.set(false);

        },

        (error) => {

          if (this.destroyed) {
            return;
          }

          console.error(
            'Error loading map report markers:',
            error
          );

          this.reportsError.set(
            'Unable to load saved report markers.'
          );

          this.reportsLoading.set(false);

        }

      );

    } catch (error) {

      console.error(
        'Error initializing report markers:',
        error
      );

      if (!this.destroyed) {

        this.reportsError.set(
          'Unable to initialize saved report locations.'
        );

        this.reportsLoading.set(false);

      }

    }

  }

  // =====================================
  // COMPONENT CLEANUP
  // =====================================

  ngOnDestroy(): void {

    this.destroyed = true;

    // Stop observing map dimensions.

    this.mapResizeObserver?.disconnect();

    this.mapResizeObserver = null;

    // Stop Firestore updates.

    this.unsubscribeReports?.();

    this.unsubscribeReports = null;

    // Remove the selected location marker.

    if (this.selectedMarker) {

      this.selectedMarker.remove();

      this.selectedMarker = null;

    }

    // Remove all saved report markers.

    if (this.savedMarkers) {

      this.savedMarkers.clearLayers();

      this.savedMarkers = null;

    }

    // Destroy Leaflet map.

    if (this.leafletMap) {

      this.leafletMap.remove();

      this.leafletMap = null;

    }

    // The centralized ResidentProfileService
    // manages its own profile photo and
    // authentication lifecycle.

  }

}
