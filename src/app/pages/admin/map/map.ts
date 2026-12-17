
import {
  Component,
  AfterViewInit,
  OnDestroy,
  ElementRef,
  ViewChild,
  signal,
  computed
} from '@angular/core';

import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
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

// =========================================
// MAPPED COMMUNITY REPORT STRUCTURE
// =========================================

interface MappedReport {
  id: string;
  residentId: string;
  title: string;
  latitude: number;
  longitude: number;
  problemType: string;
  description: string;
  locationDescription: string;
  status: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

@Component({
  selector: 'app-map',

  imports: [
    DatePipe,
    RouterLink,
    MatIconModule
  ],

  templateUrl: './map.html',
  styleUrl: './map.css',
})

export class Map implements AfterViewInit, OnDestroy {

  // =========================================
  // MAP CONTAINER
  // =========================================

  @ViewChild('mapContainer')
  mapContainer!: ElementRef<HTMLDivElement>;

  // =========================================
  // LEAFLET INSTANCES
  // =========================================

  private leafletMap: LeafletMap | null = null;

  private reportMarkers: LayerGroup | null = null;

  private mapResizeObserver: ResizeObserver | null = null;

  private resizeFrameId: number | null = null;

  // =========================================
  // FIRESTORE LISTENER AND SESSION
  // =========================================

  private unsubscribeReports: Unsubscribe | null = null;

  private activeAdminUid: string | null = null;

  private destroyed = false;

  // =========================================
  // MAP INFORMATION
  // =========================================

  readonly mappedReports = signal<MappedReport[]>([]);

  readonly totalReports = signal(0);

  readonly unmappedReports = computed(() => {

    return Math.max(
      0,
      this.totalReports() - this.mappedReports().length
    );

  });

  // =========================================
  // SELECTED REPORT
  // =========================================

  readonly selectedReportId = signal<string | null>(null);

  readonly selectedReport = computed(() => {

    const selectedId = this.selectedReportId();

    return this.mappedReports().find(
      report => report.id === selectedId
    ) ?? null;

  });

  // =========================================
  // LOADING AND ERROR STATES
  // =========================================

  readonly isLoading = signal(true);

  readonly errorMessage = signal('');

  // =========================================
  // DEFAULT MAP LOCATION
  // Tagoloan, Misamis Oriental, Philippines
  // =========================================

  private readonly defaultLatitude = 8.5391;

  private readonly defaultLongitude = 124.7538;

  // =========================================
  // COMPONENT INITIALIZATION
  // =========================================

  ngAfterViewInit(): void {

    queueMicrotask(() => {

      if (this.destroyed) {
        return;
      }

      try {

        this.initializeMap();

        void this.loadAllReportMarkers();

      } catch (error) {

        console.error(
          'Unable to initialize Administrator Map:',
          error
        );

        this.destroyMap();

        this.errorMessage.set(
          'Unable to display the Administrator Map.'
        );

        this.isLoading.set(false);

      }

    });

  }

  // =========================================
  // INITIALIZE LEAFLET MAP
  // =========================================

  private initializeMap(): void {

    if (
      this.leafletMap ||
      this.destroyed
    ) {
      return;
    }

    const container =
      this.mapContainer.nativeElement;

    this.leafletMap = createMap(
      container,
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

    // OPENSTREETMAP TILES

    tileLayer(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        maxZoom: 19,

        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }
    ).addTo(this.leafletMap);

    // REPORT MARKER LAYER

    this.reportMarkers = layerGroup().addTo(
      this.leafletMap
    );

    // PERSISTENT LAYOUT RESIZE SUPPORT

    this.mapResizeObserver = new ResizeObserver(() => {

      this.scheduleMapResize();

    });

    this.mapResizeObserver.observe(container);

    this.scheduleMapResize();

    console.log(
      'BahaSumbong Administrator Map initialized.'
    );

  }

  // =========================================
  // RESPONSIVE MAP RESIZING
  // =========================================

  private scheduleMapResize(): void {

    if (
      this.destroyed ||
      !this.leafletMap
    ) {
      return;
    }

    if (this.resizeFrameId !== null) {

      cancelAnimationFrame(
        this.resizeFrameId
      );

    }

    this.resizeFrameId = requestAnimationFrame(() => {

      this.resizeFrameId = null;

      if (
        this.destroyed ||
        !this.leafletMap
      ) {
        return;
      }

      const container =
        this.leafletMap.getContainer();

      if (
        container.clientWidth === 0 ||
        container.clientHeight === 0
      ) {
        return;
      }

      this.leafletMap.invalidateSize({
        pan: false,
        debounceMoveend: true
      });

    });

  }

  // =========================================
  // READ OPTIONAL TEXT FIELDS
  // =========================================

  private readText(
    value: unknown,
    fallback = ''
  ): string {

    return typeof value === 'string'
      ? value.trim() || fallback
      : fallback;

  }

  // =========================================
  // FORMAT PROBLEM TYPE
  // =========================================

  getProblemTypeLabel(type: string): string {

    switch (type) {

      case 'flooding':
        return 'Flooding';

      case 'blocked_drainage':
        return 'Blocked Drainage';

      case 'damaged_drainage':
        return 'Damaged Drainage';

      case 'overflowing_water':
        return 'Overflowing Water';

      case 'other':
      case 'others':
        return 'Others';

      case 'unknown':
        return 'Unavailable';

      default:
        return type.replace(/_/g, ' ');

    }

  }

  // =========================================
  // FORMAT REPORT STATUS
  // =========================================

  getStatusLabel(status: string): string {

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
        return 'Unavailable';

    }

  }

  // =========================================
  // LOAD ALL COMMUNITY REPORT MARKERS
  // =========================================

  private async loadAllReportMarkers(): Promise<void> {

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

      // VERIFY ADMINISTRATOR ACCOUNT

      const adminRef = doc(
        db,
        'users',
        currentUser.uid
      );

      const adminSnap = await getDocFromServer(
        adminRef
      );

      if (this.destroyed) {
        return;
      }

      if (auth.currentUser?.uid !== currentUser.uid) {

        this.errorMessage.set(
          'Your administrator session has changed. Please sign in again.'
        );

        this.isLoading.set(false);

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

      if (
        adminData['role'] !== 'admin' ||
        adminData['uid'] !== currentUser.uid
      ) {

        this.errorMessage.set(
          'You do not have permission to view the Administrator Map.'
        );

        this.isLoading.set(false);

        return;

      }

      this.activeAdminUid = currentUser.uid;

      // =====================================
      // ALL COMMUNITY REPORTS
      // =====================================

      /*
        Unlike the resident map, this reference
        is not filtered by residentId.

        Administrators can view reports submitted
        by every resident, subject to Firestore
        security rules.
      */

      const reportsRef = collection(
        db,
        'reports'
      );

      this.unsubscribeReports?.();

      // =====================================
      // REAL-TIME FIRESTORE LISTENER
      // =====================================

      this.unsubscribeReports = onSnapshot(

        reportsRef,

        snapshot => {

          if (
            this.destroyed ||
            !this.reportMarkers
          ) {
            return;
          }

          if (
            !this.activeAdminUid ||
            auth.currentUser?.uid !== this.activeAdminUid
          ) {

            this.clearReportData();

            this.errorMessage.set(
              'Your administrator session is no longer available.'
            );

            this.isLoading.set(false);

            return;

          }

          const markersLayer = this.reportMarkers;

          markersLayer.clearLayers();

          // Count all submitted community reports.

          this.totalReports.set(snapshot.size);

          const validReports: MappedReport[] = [];

          for (const reportDoc of snapshot.docs) {

            const data = reportDoc.data();

            const latitude = data['latitude'];

            const longitude = data['longitude'];

            // VALIDATE MAP COORDINATES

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

            const createdAt = data['createdAt'];

            const updatedAt = data['updatedAt'];

            const problemType = this.readText(
              data['problemType'],
              'unknown'
            );

            const report: MappedReport = {

              id: reportDoc.id,

              residentId: this.readText(
                data['residentId']
              ),

              title: this.readText(
                data['title'],
                this.getProblemTypeLabel(problemType)
              ),

              latitude,

              longitude,

              problemType,

              description: this.readText(
                data['description']
              ),

              locationDescription:

                this.readText(
                  data['locationDescription']
                ) ||

                this.readText(
                  data['address']
                ),

              status: this.readText(
                data['status'],
                'unknown'
              ),

              createdAt:
                createdAt instanceof Timestamp
                  ? createdAt.toDate()
                  : null,

              updatedAt:
                updatedAt instanceof Timestamp
                  ? updatedAt.toDate()
                  : null

            };

            validReports.push(report);

            // =================================
            // ORANGE COMMUNITY REPORT MARKER
            // =================================

            const marker = circleMarker(
              [latitude, longitude],
              {
                radius: 10,

                color: '#A84C00',

                weight: 2,

                fillColor: '#F59E0B',

                fillOpacity: 0.9,

                bubblingMouseEvents: false
              }
            );

            // Safe static popup content.

            marker.bindPopup(
              'Submitted community report'
            );

            marker.on('click', () => {

              if (
                this.destroyed ||
                !this.activeAdminUid ||
                auth.currentUser?.uid !== this.activeAdminUid
              ) {
                return;
              }

              this.selectedReportId.set(
                report.id
              );

            });

            marker.addTo(markersLayer);

          }

          this.mappedReports.set(validReports);

          // Preserve selection when possible.

          const selectedId = this.selectedReportId();

          if (
            selectedId &&
            !validReports.some(
              report => report.id === selectedId
            )
          ) {

            this.selectedReportId.set(null);

          }

          this.errorMessage.set('');

          this.isLoading.set(false);

        },

        error => {

          if (this.destroyed) {
            return;
          }

          console.error(
            'Error retrieving administrator map reports:',
            error
          );

          this.clearReportData();

          if (error.code === 'permission-denied') {

            this.errorMessage.set(
              'Permission denied. Administrator access is required.'
            );

          } else {

            this.errorMessage.set(
              'Unable to load report markers. Please check your connection.'
            );

          }

          this.isLoading.set(false);

        }

      );

    } catch (error) {

      console.error(
        'Error initializing Administrator Map:',
        error
      );

      if (!this.destroyed) {

        this.clearReportData();

        this.errorMessage.set(
          'Something went wrong while loading the Administrator Map.'
        );

        this.isLoading.set(false);

      }

    }

  }

  // =========================================
  // CLEAR SELECTED REPORT
  // =========================================

  clearSelectedReport(): void {

    this.selectedReportId.set(null);

    this.leafletMap?.closePopup();

  }

  // =========================================
  // CLEAR COMMUNITY REPORT DATA
  // =========================================

  private clearReportData(): void {

    this.mappedReports.set([]);

    this.totalReports.set(0);

    this.selectedReportId.set(null);

    this.reportMarkers?.clearLayers();

    this.leafletMap?.closePopup();

  }

  // =========================================
  // DESTROY LEAFLET RESOURCES
  // =========================================

  private destroyMap(): void {

    this.mapResizeObserver?.disconnect();

    this.mapResizeObserver = null;

    if (this.resizeFrameId !== null) {

      cancelAnimationFrame(
        this.resizeFrameId
      );

      this.resizeFrameId = null;

    }

    if (this.reportMarkers) {

      this.reportMarkers.clearLayers();

      this.reportMarkers = null;

    }

    if (this.leafletMap) {

      this.leafletMap.remove();

      this.leafletMap = null;

    }

  }

  // =========================================
  // COMPONENT CLEANUP
  // =========================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.activeAdminUid = null;

    this.unsubscribeReports?.();

    this.unsubscribeReports = null;

    this.destroyMap();

  }

}
