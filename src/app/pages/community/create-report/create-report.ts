
import {
  Component, OnInit, OnDestroy,
  ElementRef, ViewChild, inject
} from '@angular/core';

import { FormsModule, NgForm } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { ActivatedRoute, RouterLink } from '@angular/router';

import {
  collection, doc, getDocFromServer, setDoc,
  serverTimestamp, onSnapshot, query, where, Unsubscribe
} from 'firebase/firestore';

import {
  map as createMap, tileLayer, circleMarker, layerGroup,
  Map as LeafletMap, CircleMarker, LayerGroup, LeafletMouseEvent
} from 'leaflet';

import { auth, db } from '../../../firebase';

import {
  buildBackendApiUrl
} from '../../../config/backend-api.config';

import {
  ResidentProfileService
} from '../../../services/resident-profile.service';

type ReportStep = 1 | 2 | 3 | 4;

type ProblemLevel = '' | 'minor' | 'medium' | 'high';

interface PhotoPreview {
  file: File;
  url: string;
}

interface LocationSearchResult {
  name: string;
  latitude: number;
  longitude: number;
}

// =====================================
// REPORT RECOVERY RECORD
// =====================================

interface PendingSubmission {
  version: 1 | 2 | 3;
  uid: string;
  reportId: string;
  latitude: number;
  longitude: number;
  problemType: string;
  description: string;
  title?: string;
  problemLevel?: string;
  address?: string;
}

@Component({
  selector: 'app-create-report',
  imports: [FormsModule, RouterLink, MatIconModule],
  templateUrl: './create-report.html',
  styleUrl: './create-report.css',
})
export class CreateReport implements OnInit, OnDestroy {

  private readonly route = inject(ActivatedRoute);

  // =====================================
  // CENTRALIZED RESIDENT PROFILE SERVICE
  // =====================================

  private readonly profileService =
    inject(ResidentProfileService);

  @ViewChild('photoInput')
  photoInput?: ElementRef<HTMLInputElement>;

  @ViewChild('cameraInput')
  cameraInput?: ElementRef<HTMLInputElement>;

  // =====================================
  // SIDEBAR AND ACCOUNT
  // =====================================

  sidebarCollapsed = false;
  addressDraft = '';

  private get synchronizedProfile() {

    const profile =
      this.profileService.profile();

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

  get accountPhotoUrl(): string | null {

    return (
      this.synchronizedProfile?.photoURL ||
      null
    );

  }

  get accountEmail(): string {

    return (
      this.synchronizedProfile?.email ||
      ''
    );

  }

  toggleSidebar(): void {
    this.sidebarCollapsed = !this.sidebarCollapsed;
  }

  // =====================================
  // LOCATION SEARCH
  // =====================================

  locationSearchQuery = '';
  locationResults: LocationSearchResult[] = [];
  locationSearchOpen = false;
  isSearchingLocation = false;
  locationSearchError = '';

  private reportMap: LeafletMap | null = null;

  private reportMapContainer:
    HTMLDivElement | null = null;

  private selectedPin: CircleMarker | null = null;

  private reportMapMarkers: LayerGroup | null = null;

  private unsubscribeMapReports:
    Unsubscribe | null = null;

  private mapSearchController:
    AbortController | null = null;

  private lastSearchAt = 0;

  private destroyed = false;

  private readonly cachedSearches =
    new Map<string, LocationSearchResult[]>();

  @ViewChild('reportLocationMap')
  set reportLocationMap(
    element: ElementRef<HTMLDivElement> | undefined
  ) {

    if (!element) {
      this.destroyReportMap();
      return;
    }

    if (this.destroyed || this.reportMap) {
      return;
    }

    this.createReportMap(
      element.nativeElement
    );

  }

  // =====================================
  // COMPONENT INITIALIZATION
  // =====================================

  ngOnInit(): void {

    this.loadMapCoordinates();

    void this.restorePendingSubmission();

  }

  ngOnDestroy(): void {

    this.destroyed = true;

    this.cancelLocationSearch();

    this.destroyReportMap();

    this.releasePhotoPreviews();

    // The shared profile service manages its
    // own profile picture and authentication state.

  }

  // =====================================
  // LEAFLET INITIALIZATION
  // =====================================

  private createReportMap(
    container: HTMLDivElement
  ): void {

    this.reportMapContainer = container;

    const center: [number, number] =
      this.hasSelectedLocation
        ? [this.latitude!, this.longitude!]
        : [8.5391, 124.7538];

    this.reportMap = createMap(container, {
      center,
      zoom: this.hasSelectedLocation ? 15 : 13,
      scrollWheelZoom: false
    });

    tileLayer(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }
    ).addTo(this.reportMap);

    this.reportMapMarkers =
      layerGroup().addTo(this.reportMap);

    this.reportMap.on(
      'click',
      (event: LeafletMouseEvent) => {

        if (
          this.isSubmitting ||
          this.createdReportId
        ) return;

        this.selectReportCoordinates(
          event.latlng.lat,
          event.latlng.lng
        );

      }
    );

    this.syncSelectedPin();

    void this.watchSavedReportMarkers(
      this.reportMap
    );

    requestAnimationFrame(() => {

      if (
        !this.destroyed &&
        this.reportMapContainer === container
      ) {

        this.reportMap?.invalidateSize({
          pan: false
        });

      }

    });

  }

  private destroyReportMap(): void {

    this.unsubscribeMapReports?.();
    this.unsubscribeMapReports = null;

    this.selectedPin = null;
    this.reportMapMarkers = null;
    this.reportMapContainer = null;

    this.reportMap?.remove();
    this.reportMap = null;

  }

  // =====================================
  // EXISTING FIRESTORE REPORT MARKERS
  // =====================================

  private async watchSavedReportMarkers(
    mapInstance: LeafletMap
  ): Promise<void> {

    try {

      await auth.authStateReady();

      const user = auth.currentUser;

      if (
        !user ||
        this.destroyed ||
        this.reportMap !== mapInstance
      ) return;

      const reportsQuery = query(
        collection(db, 'reports'),
        where('residentId', '==', user.uid)
      );

      this.unsubscribeMapReports = onSnapshot(

        reportsQuery,

        snapshot => {

          if (
            this.destroyed ||
            this.reportMap !== mapInstance
          ) return;

          const layer = this.reportMapMarkers;

          if (!layer) return;

          layer.clearLayers();

          for (const record of snapshot.docs) {

            const data = record.data();

            const latitude = data['latitude'];
            const longitude = data['longitude'];

            if (
              typeof latitude !== 'number' ||
              typeof longitude !== 'number' ||
              !Number.isFinite(latitude) ||
              !Number.isFinite(longitude) ||
              latitude < -90 ||
              latitude > 90 ||
              longitude < -180 ||
              longitude > 180
            ) continue;

            circleMarker(
              [latitude, longitude],
              {
                radius: 8,
                color: '#A84C00',
                weight: 2,
                fillColor: '#F59E0B',
                fillOpacity: 0.9,
                bubblingMouseEvents: false
              }
            )
              .bindPopup('Saved community report')
              .addTo(layer);

          }

        },

        error => {

          console.error(
            'Unable to display saved map markers:',
            error
          );

        }

      );

    } catch (error) {

      console.error(
        'Unable to initialize report map markers:',
        error
      );

    }

  }

  selectReportCoordinates(
    latitude: number,
    longitude: number
  ): void {

    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) return;

    this.latitude = latitude;
    this.longitude = longitude;
    this.errorMessage = '';

    this.syncSelectedPin();

  }

  private syncSelectedPin(): void {

    if (
      !this.reportMap ||
      !this.hasSelectedLocation
    ) return;

    const position: [number, number] = [
      this.latitude!,
      this.longitude!
    ];

    if (!this.selectedPin) {

      this.selectedPin = circleMarker(
        position,
        {
          radius: 10,
          color: '#0d2440',
          weight: 2,
          fillColor: '#0866ff',
          fillOpacity: 1,
          bubblingMouseEvents: false
        }
      ).addTo(this.reportMap);

      this.selectedPin.bindPopup(
        'Selected report location'
      );

    } else {

      this.selectedPin.setLatLng(position);

    }

  }

  // =====================================
  // SEARCH PHILIPPINE LOCATIONS
  // =====================================

  cancelLocationSearch(): void {

    this.mapSearchController?.abort();
    this.mapSearchController = null;
    this.isSearchingLocation = false;

  }

  onLocationSearchInput(value: string): void {

    this.locationSearchQuery =
      value.slice(0, 120);

    this.locationSearchOpen = false;
    this.locationResults = [];
    this.locationSearchError = '';

    this.cancelLocationSearch();

  }

  onLocationSearchEnter(event: Event): void {

    event.preventDefault();

    void this.searchReportLocation();

  }

  async searchReportLocation(): Promise<void> {

    if (
      this.destroyed ||
      this.isSearchingLocation
    ) return;

    const text =
      this.locationSearchQuery.trim();

    this.locationSearchOpen = true;
    this.locationResults = [];
    this.locationSearchError = '';

    if (text.length < 3) {

      this.locationSearchError =
        'Enter at least 3 characters.';

      return;

    }

    const key = text.toLocaleLowerCase();

    const saved =
      this.cachedSearches.get(key);

    if (saved) {

      this.locationResults = saved;

      if (!saved.length) {

        this.locationSearchError =
          'No matching locations found.';

      }

      return;

    }

    if (Date.now() - this.lastSearchAt < 1200) {

      this.locationSearchError =
        'Please wait a moment before searching again.';

      return;

    }

    const controller = new AbortController();

    this.mapSearchController = controller;
    this.lastSearchAt = Date.now();
    this.isSearchingLocation = true;

    try {

      const url = new URL(
        'https://nominatim.openstreetmap.org/search'
      );

      url.searchParams.set('q', text);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('countrycodes', 'ph');
      url.searchParams.set('limit', '5');
      url.searchParams.set('accept-language', 'en');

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
          `Search HTTP ${response.status}`
        );

      }

      const body: unknown =
        await response.json();

      if (!Array.isArray(body)) {

        throw new Error(
          'Invalid location response.'
        );

      }

      const results: LocationSearchResult[] = [];

      for (const item of body) {

        if (
          !item ||
          typeof item !== 'object'
        ) continue;

        const data =
          item as Record<string, unknown>;

        const name = data['display_name'];

        const lat = Number(data['lat']);

        const lng = Number(data['lon']);

        if (
          typeof name !== 'string' ||
          !name.trim() ||
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < -90 ||
          lat > 90 ||
          lng < -180 ||
          lng > 180
        ) continue;

        results.push({
          name,
          latitude: lat,
          longitude: lng
        });

      }

      if (
        controller.signal.aborted ||
        this.destroyed ||
        this.mapSearchController !== controller
      ) return;

      this.cachedSearches.set(key, results);

      this.locationResults = results;

      if (!results.length) {

        this.locationSearchError =
          'No matching locations found.';

      }

    } catch (error) {

      if (
        !controller.signal.aborted &&
        !this.destroyed
      ) {

        console.error(
          'Report location search failed:',
          error
        );

        this.locationSearchError =
          'Location search is unavailable. Try again later.';

      }

    } finally {

      if (this.mapSearchController === controller) {

        this.mapSearchController = null;

        this.isSearchingLocation = false;

      }

    }

  }

  chooseSearchResult(
    place: LocationSearchResult
  ): void {

    this.selectReportCoordinates(
      place.latitude,
      place.longitude
    );

    this.reportMap?.flyTo(
      [place.latitude, place.longitude],
      15
    );

    this.locationSearchQuery = place.name;
    this.locationResults = [];
    this.locationSearchOpen = false;
    this.locationSearchError = '';

  }

  closeLocationSearch(): void {

    this.locationSearchOpen = false;

    this.cancelLocationSearch();

  }

  // =====================================
  // REPORT FORM STATE
  // =====================================

  currentStep: ReportStep = 1;

  readonly totalSteps = 4;

  latitude: number | null = null;

  longitude: number | null = null;

  problemType = '';
  title = '';
  description = '';

  problemLevel: ProblemLevel = '';

  private readonly allowedProblemTypes = [
    'flooding',
    'blocked_drainage',
    'damaged_drainage',
    'overflowing_water',
    'others'
  ];

  // Version 3 includes the address.
  // Versions 1 and 2 remain supported.

  private pendingRecordVersion: 1 | 2 | 3 = 3;

  get hasSelectedLocation(): boolean {

    return (
      this.latitude !== null &&
      this.longitude !== null &&
      Number.isFinite(this.latitude) &&
      Number.isFinite(this.longitude) &&
      this.latitude >= -90 &&
      this.latitude <= 90 &&
      this.longitude >= -180 &&
      this.longitude <= 180
    );

  }

  // =====================================
  // SUPPORTING PHOTOS AND PREVIEWS
  // =====================================

  readonly maxPhotos = 3;

  readonly maxPhotoBytes = 3 * 1024 * 1024;

  selectedPhotos: File[] = [];

  photoPreviews: PhotoPreview[] = [];

  isSubmitting = false;

  submissionComplete = false;

  errorMessage = '';

  successMessage = '';

  createdReportId: string | null = null;

  completedReportId: string | null = null;

  private pendingReportId: string | null = null;

  private pendingUserId: string | null = null;

  private isRestoring = true;

  private recoveryBlocked = false;

  private readonly storagePrefix =
    'bahasumbong:pending-report:';

  // =====================================
  // COORDINATES FROM COMMUNITY MAP
  // =====================================

  private loadMapCoordinates(): void {

    const latParam =
      this.route.snapshot.queryParamMap.get(
        'latitude'
      );

    const lngParam =
      this.route.snapshot.queryParamMap.get(
        'longitude'
      );

    if (
      latParam === null ||
      lngParam === null
    ) return;

    if (
      latParam.trim() === '' ||
      lngParam.trim() === ''
    ) {

      this.errorMessage =
        'Invalid coordinates. Select a location again.';

      return;

    }

    const lat = Number(latParam);

    const lng = Number(lngParam);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {

      this.errorMessage =
        'Invalid coordinates. Select a location again.';

      return;

    }

    this.latitude = lat;

    this.longitude = lng;

    this.syncSelectedPin();

  }

  // =====================================
  // STEP VALIDATION
  // =====================================

  nextStep(): void {

    if (
      this.isSubmitting ||
      this.submissionComplete ||
      this.pendingReportId
    ) return;

    this.errorMessage = '';

    // Map location validation.

    if (
      this.currentStep === 1 &&
      !this.hasSelectedLocation
    ) {

      this.errorMessage =
        'Please select a location on the map.';

      return;

    }

    // Address validation.

    if (
      this.currentStep === 1 &&
      !this.isAddressValid()
    ) {

      this.errorMessage =
        'Enter a report address of 1 to 40 characters.';

      return;

    }

    // Problem type validation.

    if (
      this.currentStep === 2 &&
      !this.allowedProblemTypes.includes(
        this.problemType
      )
    ) {

      this.errorMessage =
        'Please select a valid problem type.';

      return;

    }

    // Report details validation.

    if (this.currentStep === 3) {

      const titleLength =
        this.title.trim().length;

      const descriptionLength =
        this.description.trim().length;

      if (
        titleLength < 1 ||
        titleLength > 40
      ) {

        this.errorMessage =
          'Enter a problem title of 1 to 40 characters.';

        return;

      }

      if (
        descriptionLength < 10 ||
        descriptionLength > 1000
      ) {

        this.errorMessage =
          'Description must contain 10 to 1000 characters.';

        return;

      }

      if (
        !['minor', 'medium', 'high']
          .includes(this.problemLevel)
      ) {

        this.errorMessage =
          'Please select a problem level.';

        return;

      }

    }

    if (this.currentStep < 4) {

      this.currentStep =
        (this.currentStep + 1) as ReportStep;

    }

  }

  previousStep(): void {

    if (
      this.isSubmitting ||
      this.submissionComplete ||
      this.pendingReportId
    ) return;

    this.errorMessage = '';

    if (this.currentStep > 1) {

      this.currentStep =
        (this.currentStep - 1) as ReportStep;

    }

  }

  // =====================================
  // PHOTO SELECTION, PREVIEW, REMOVAL
  // =====================================

  onPhotosSelected(event: Event): void {

    if (
      this.isSubmitting ||
      this.submissionComplete
    ) return;

    this.errorMessage = '';

    const input =
      event.target as HTMLInputElement;

    const files =
      Array.from(input.files || []);

    input.value = '';

    if (!files.length) return;

    for (const file of files) {

      if (
        !['image/jpeg', 'image/png'].includes(
          file.type
        )
      ) {

        this.errorMessage =
          'Only JPG and PNG photos are allowed.';

        return;

      }

      if (
        file.size === 0 ||
        file.size > this.maxPhotoBytes
      ) {

        this.errorMessage =
          'Each photo must be 3 MB or smaller.';

        return;

      }

    }

    const uniqueFiles: File[] = [];

    for (const file of files) {

      const duplicate = [
        ...this.selectedPhotos,
        ...uniqueFiles
      ].some(existing =>
        existing.name === file.name &&
        existing.size === file.size &&
        existing.lastModified === file.lastModified
      );

      if (!duplicate) uniqueFiles.push(file);

    }

    if (!uniqueFiles.length) {

      this.errorMessage =
        'These photos are already selected.';

      return;

    }

    if (
      this.selectedPhotos.length +
      uniqueFiles.length > this.maxPhotos
    ) {

      this.errorMessage =
        'You can attach a maximum of 3 photos.';

      return;

    }

    // Temporary browser-only image previews.

    this.photoPreviews = [
      ...this.photoPreviews,
      ...uniqueFiles.map(file => ({
        file,
        url: URL.createObjectURL(file)
      }))
    ];

    this.selectedPhotos = [
      ...this.selectedPhotos,
      ...uniqueFiles
    ];

  }

  removePhoto(index: number): void {

    if (this.isSubmitting) return;

    const preview = this.photoPreviews[index];

    if (preview) {
      URL.revokeObjectURL(preview.url);
    }

    this.photoPreviews =
      this.photoPreviews.filter(
        (_, i) => i !== index
      );

    this.selectedPhotos =
      this.selectedPhotos.filter(
        (_, i) => i !== index
      );

    this.errorMessage = '';

  }

  private releasePhotoPreviews(): void {

    for (const preview of this.photoPreviews) {

      URL.revokeObjectURL(preview.url);

    }

    this.photoPreviews = [];

  }

  clearSelectedPhotos(): void {

    if (this.isSubmitting) return;

    this.releasePhotoPreviews();

    this.selectedPhotos = [];

    this.errorMessage = '';

    if (this.photoInput) {

      this.photoInput.nativeElement.value = '';

    }

    if (this.cameraInput) {

      this.cameraInput.nativeElement.value = '';

    }

  }

  // =====================================
  // ADDRESS VALIDATION
  // =====================================

  private isAddressValid(): boolean {

    const length =
      this.addressDraft.trim().length;

    return length >= 1 && length <= 40;

  }

  // =====================================
  // PHOTO VALIDATION
  // =====================================

  private arePhotosValid(): boolean {

    return (
      this.selectedPhotos.length >= 1 &&
      this.selectedPhotos.length <= this.maxPhotos &&

      this.selectedPhotos.every(photo =>
        ['image/jpeg', 'image/png'].includes(
          photo.type
        ) &&
        photo.size > 0 &&
        photo.size <= this.maxPhotoBytes
      )
    );

  }

  // =====================================
  // REPORT SUBMISSION RECOVERY
  // =====================================

  private storageKey(uid: string): string {

    return this.storagePrefix + uid;

  }

  private savePendingSubmission(
    uid: string,
    reportId: string
  ): void {

    const pending: PendingSubmission = {

      version: 3,

      uid,
      reportId,

      latitude: this.latitude!,
      longitude: this.longitude!,

      problemType: this.problemType,
      description: this.description.trim(),
      title: this.title.trim(),
      problemLevel: this.problemLevel,

      // Preserve the manually entered
      // report address.

      address: this.addressDraft.trim()

    };

    try {

      sessionStorage.setItem(
        this.storageKey(uid),
        JSON.stringify(pending)
      );

    } catch {

      throw new Error(
        'Browser session storage is unavailable. ' +
        'The unfinished report cannot be safely remembered.'
      );

    }

  }

  private readPendingSubmission(
    uid: string
  ): PendingSubmission | null {

    const raw = sessionStorage.getItem(
      this.storageKey(uid)
    );

    if (!raw) return null;

    const value: unknown = JSON.parse(raw);

    if (!value || typeof value !== 'object') {

      throw new Error('Invalid recovery record.');

    }

    const pending =
      value as Partial<PendingSubmission>;

    if (

      ![1, 2, 3].includes(
        pending.version as number
      ) ||

      pending.uid !== uid ||

      typeof pending.reportId !== 'string' ||

      !/^[A-Za-z0-9_-]{1,128}$/.test(
        pending.reportId
      ) ||

      typeof pending.latitude !== 'number' ||
      !Number.isFinite(pending.latitude) ||
      pending.latitude < -90 ||
      pending.latitude > 90 ||

      typeof pending.longitude !== 'number' ||
      !Number.isFinite(pending.longitude) ||
      pending.longitude < -180 ||
      pending.longitude > 180 ||

      typeof pending.problemType !== 'string' ||

      !this.allowedProblemTypes.includes(
        pending.problemType
      ) ||

      typeof pending.description !== 'string' ||
      pending.description.trim().length < 10 ||
      pending.description.trim().length > 1000 ||

      // Versions 2 and 3 include title and level.

      (
        pending.version !== 1 &&

        (
          typeof pending.title !== 'string' ||
          pending.title.trim().length < 1 ||
          pending.title.trim().length > 40 ||

          !['minor', 'medium', 'high'].includes(
            pending.problemLevel ?? ''
          )
        )
      ) ||

      // Only version 3 requires an address.

      (
        pending.version === 3 &&

        (
          typeof pending.address !== 'string' ||
          pending.address.trim().length < 1 ||
          pending.address.trim().length > 40
        )
      )

    ) {

      throw new Error('Invalid recovery record.');

    }

    return pending as PendingSubmission;

  }

  private clearPendingSubmission(
    uid: string
  ): void {

    try {

      sessionStorage.removeItem(
        this.storageKey(uid)
      );

    } catch (error) {

      console.warn(
        'Unable to clear recovery record:',
        error
      );

    }

  }

  private savedPhotoCount(
    data: Record<string, unknown>
  ): number {

    const photos = data['reportPhotos'];

    return Array.isArray(photos)
      ? photos.length
      : 0;

  }

  private isPermissionDenied(
    error: unknown
  ): boolean {

    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'permission-denied'
    );

  }

  // =====================================
  // VERIFY EXISTING REPORT DATA
  // =====================================

  private reportDataMatches(
    data: Record<string, unknown>,
    uid: string
  ): boolean {

    return (

      data['residentId'] === uid &&

      data['problemType'] === this.problemType &&

      data['description'] ===
        this.description.trim() &&

      (
        this.pendingRecordVersion === 1

          ? (
              !('title' in data) &&
              !('problemLevel' in data)
            )

          : (
              data['title'] === this.title.trim() &&
              data['problemLevel'] === this.problemLevel
            )
      ) &&

      (
        this.pendingRecordVersion !== 3 ||

        data['address'] === this.addressDraft.trim()
      ) &&

      data['latitude'] === this.latitude &&

      data['longitude'] === this.longitude

    );

  }

  // =====================================
  // RESTORE UNFINISHED REPORT
  // =====================================

  private async restorePendingSubmission(): Promise<void> {

    try {

      await auth.authStateReady();

      const user = auth.currentUser;

      if (!user) return;

      const pending =
        this.readPendingSubmission(user.uid);

      if (!pending) return;

      this.pendingReportId = pending.reportId;

      this.pendingUserId = user.uid;

      this.latitude = pending.latitude;

      this.longitude = pending.longitude;

      this.problemType = pending.problemType;

      this.description = pending.description;

      this.pendingRecordVersion = pending.version;

      this.title =
        pending.version !== 1
          ? pending.title!
          : '';

      this.problemLevel =
        pending.version !== 1
          ? pending.problemLevel as ProblemLevel
          : '';

      // Restore the saved address.
      // Older reports do not contain this field.

      this.addressDraft =
        pending.version === 3
          ? pending.address!.trim()
          : '';

      this.currentStep = 4;

      const reportRef = doc(
        db,
        'reports',
        pending.reportId
      );

      try {

        const snapshot =
          await getDocFromServer(reportRef);

        if (snapshot.exists()) {

          const data = snapshot.data();

          if (
            !this.reportDataMatches(
              data,
              user.uid
            )
          ) {

            throw new Error(
              'Recovered report information does not match.'
            );

          }

          this.createdReportId = pending.reportId;

          const photoCount =
            this.savedPhotoCount(data);

          if (photoCount > 0) {

            this.finishSubmission(
              pending.reportId,
              photoCount,
              user.uid
            );

            return;

          }

          if (data['status'] !== 'pending') {

            throw new Error(
              'This report no longer accepts photos.'
            );

          }

          if (
            Object.prototype.hasOwnProperty.call(
              data,
              'reportPhotos'
            )
          ) {

            throw new Error(
              'This report has an incomplete photo record.'
            );

          }

          this.errorMessage =
            'An unfinished report was recovered. ' +
            'Select your photos again, then retry the upload.';

          return;

        }

        this.errorMessage =
          'An unfinished report ID was recovered. ' +
          'Select your photos again to continue.';

      } catch (error) {

        if (this.isPermissionDenied(error)) {

          this.errorMessage =
            'Your unfinished report ID was restored. ' +
            'Its Firestore creation could not be confirmed. ' +
            'Select your photos again and submit using ' +
            'the same report ID.';

          return;

        }

        throw error;

      }

    } catch (error) {

      console.error(
        'Report recovery failed:',
        error
      );

      this.recoveryBlocked = true;

      this.errorMessage =
        'Unable to verify the saved report. ' +
        'Check your connection and refresh the page.';

    } finally {

      this.isRestoring = false;

    }

  }

  // =====================================
  // CREATE OR VERIFY REPORT
  // =====================================

  private async ensureReportExists(
    reportId: string,
    uid: string,
    isNewReservation: boolean,
    form: NgForm
  ): Promise<boolean> {

    const reportRef = doc(
      db,
      'reports',
      reportId
    );

    let needsCreation = isNewReservation;

    if (!isNewReservation) {

      try {

        const snapshot =
          await getDocFromServer(reportRef);

        if (snapshot.exists()) {

          const data = snapshot.data();

          if (
            !this.reportDataMatches(data, uid)
          ) {

            throw new Error(
              'Saved report information does not match.'
            );

          }

          this.createdReportId = reportId;

          const photoCount =
            this.savedPhotoCount(data);

          if (photoCount > 0) {

            this.finishSubmission(
              reportId,
              photoCount,
              uid,
              form
            );

            return true;

          }

          if (data['status'] !== 'pending') {

            throw new Error(
              'This report no longer accepts photos.'
            );

          }

          if (
            Object.prototype.hasOwnProperty.call(
              data,
              'reportPhotos'
            )
          ) {

            throw new Error(
              'The report photo record is incomplete.'
            );

          }

          return false;

        }

        needsCreation = true;

      } catch (error) {

        if (!this.isPermissionDenied(error)) {

          throw error;

        }

        needsCreation = true;

      }

    }

    if (needsCreation) {

      // Preserve the original locationDescription.
      // Do not replace coordinates with an address.

      const locationDescription =
        'Coordinates: ' +
        this.latitude!.toFixed(6) +
        ', ' +
        this.longitude!.toFixed(6);

      await setDoc(reportRef, {

        residentId: uid,

        problemType: this.problemType,

        description: this.description.trim(),

        // Preserve compatibility with version 1.

        ...(
          this.pendingRecordVersion !== 1

            ? {
                title: this.title.trim(),
                problemLevel: this.problemLevel
              }

            : {}
        ),

        // Save the report address independently
        // from the resident's personal address.

        ...(
          this.pendingRecordVersion === 3

            ? {
                address: this.addressDraft.trim()
              }

            : {}
        ),

        // Existing coordinates remain unchanged.

        locationDescription,

        latitude: this.latitude,

        longitude: this.longitude,

        status: 'pending',

        createdAt: serverTimestamp()

      });

      this.createdReportId = reportId;

    }

    return false;

  }

  // =====================================
  // PROTECTED PHOTO UPLOAD
  // =====================================

  private async uploadReportPhotos(
    reportId: string,
    firebaseToken: string
  ): Promise<void> {

    const formData = new FormData();

    for (const photo of this.selectedPhotos) {

      formData.append(
        'photos',
        photo,
        photo.name
      );

    }

    const response = await fetch(

      buildBackendApiUrl(
        '/api/reports/' +
        encodeURIComponent(reportId) +
        '/photos'
      ),

      {
        method: 'POST',

        headers: {
          Authorization: `Bearer ${firebaseToken}`
        },

        body: formData
      }

    );

    let responseData: {
      message?: string;
    } = {};

    try {

      responseData = await response.json();

    } catch {

      // Unexpected response content.

    }

    if (!response.ok) {

      throw new Error(
        responseData.message ||
        `Photo upload failed. HTTP ${response.status}`
      );

    }

  }

  // =====================================
  // SUCCESS AND PREVIEW CLEANUP
  // =====================================

  private finishSubmission(
    reportId: string,
    photoCount: number,
    uid: string,
    form?: NgForm
  ): void {

    this.completedReportId = reportId;

    this.submissionComplete = true;

    this.successMessage =
      'Your community report and ' +
      photoCount +
      ' supporting photo(s) were submitted successfully.';

    this.errorMessage = '';

    this.clearPendingSubmission(uid);

    this.pendingReportId = null;

    this.pendingUserId = null;

    this.createdReportId = null;

    // Reset recovery to the current version.

    this.pendingRecordVersion = 3;

    form?.resetForm();

    // Clear the report address after success.

    this.addressDraft = '';

    this.problemType = '';

    this.title = '';

    this.description = '';

    this.problemLevel = '';

    this.releasePhotoPreviews();

    this.selectedPhotos = [];

    if (this.photoInput) {

      this.photoInput.nativeElement.value = '';

    }

    if (this.cameraInput) {

      this.cameraInput.nativeElement.value = '';

    }

  }

  // =====================================
  // SUBMISSION / RETRY
  // =====================================

  async submitReport(
    form: NgForm
  ): Promise<void> {

    if (
      this.isSubmitting ||
      this.submissionComplete
    ) return;

    if (
      this.isRestoring ||
      this.recoveryBlocked
    ) {

      this.errorMessage =
        'Report recovery has not completed. ' +
        'Check your connection and refresh the page.';

      return;

    }

    if (this.currentStep !== 4) return;

    this.errorMessage = '';

    this.successMessage = '';

    // Existing map location validation.

    if (!this.hasSelectedLocation) {

      this.errorMessage =
        'Please select a valid map location.';

      return;

    }

    // Existing problem type validation.

    if (
      !this.allowedProblemTypes.includes(
        this.problemType
      )
    ) {

      this.errorMessage =
        'Please select a valid problem type.';

      return;

    }

    const description =
      this.description.trim();

    if (
      description.length < 10 ||
      description.length > 1000
    ) {

      this.errorMessage =
        'Description must contain 10 to 1000 characters.';

      return;

    }

    // Only version-3 submissions require an address.
    // Legacy retries remain supported.

    if (
      this.pendingRecordVersion === 3 &&
      !this.isAddressValid()
    ) {

      this.errorMessage =
        'Enter a report address of 1 to 40 characters.';

      return;

    }

    // Version 1 does not contain title or level.

    if (this.pendingRecordVersion !== 1) {

      const titleLength =
        this.title.trim().length;

      if (
        titleLength < 1 ||
        titleLength > 40
      ) {

        this.errorMessage =
          'Enter a problem title of 1 to 40 characters.';

        return;

      }

      if (
        !['minor', 'medium', 'high']
          .includes(this.problemLevel)
      ) {

        this.errorMessage =
          'Please select a problem level.';

        return;

      }

    }

    // Existing photo validation.

    if (!this.arePhotosValid()) {

      this.errorMessage =
        'Select 1 to 3 JPG or PNG photos, ' +
        'maximum 3 MB each.';

      return;

    }

    this.isSubmitting = true;

    try {

      await auth.authStateReady();

      const user = auth.currentUser;

      if (!user) {

        throw new Error(
          'Please sign in before submitting.'
        );

      }

      const uid = user.uid;

      if (
        this.pendingUserId &&
        this.pendingUserId !== uid
      ) {

        throw new Error(
          'This unfinished report belongs to another account.'
        );

      }

      const isNewReservation =
        this.pendingReportId === null;

      if (isNewReservation) {

        const reservedRef = doc(
          collection(db, 'reports')
        );

        this.savePendingSubmission(
          uid,
          reservedRef.id
        );

        this.pendingReportId = reservedRef.id;

        this.pendingUserId = uid;

      }

      const reportId = this.pendingReportId!;

      const alreadyComplete =
        await this.ensureReportExists(
          reportId,
          uid,
          isNewReservation,
          form
        );

      if (alreadyComplete) return;

      const token = await user.getIdToken();

      try {

        await this.uploadReportPhotos(
          reportId,
          token
        );

      } catch (uploadError) {

        try {

          const latest = await getDocFromServer(
            doc(db, 'reports', reportId)
          );

          if (
            latest.exists() &&

            this.reportDataMatches(
              latest.data(),
              uid
            )
          ) {

            const savedCount =
              this.savedPhotoCount(
                latest.data()
              );

            if (savedCount > 0) {

              this.finishSubmission(
                reportId,
                savedCount,
                uid,
                form
              );

              return;

            }

          }

        } catch (checkError) {

          console.warn(
            'Could not verify upload outcome:',
            checkError
          );

        }

        throw uploadError;

      }

      this.finishSubmission(
        reportId,
        this.selectedPhotos.length,
        uid,
        form
      );

    } catch (error: unknown) {

      console.error(
        'Report submission failed:',
        error
      );

      const message =
        error instanceof Error

          ? error.message

          : 'Unexpected submission error.';

      if (this.pendingReportId) {

        this.errorMessage =
          'Report ID: ' + this.pendingReportId +
          '. Submission was not confirmed. ' +
          message +
          ' Retry using this same report ID.';

      } else {

        this.errorMessage =
          'Unable to submit report. ' + message;

      }

    } finally {

      this.isSubmitting = false;

    }

  }

}
