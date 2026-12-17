
import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef
} from '@angular/core';

import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { FirebaseError } from 'firebase/app';

import {
  collection,
  doc,
  getDoc,
  getDocsFromServer,
  getFirestore,
  runTransaction,
  serverTimestamp,
  Timestamp
} from 'firebase/firestore';

import { auth } from '../../../firebase';

// =========================================
// VERIFICATION REQUEST STRUCTURE
// =========================================

interface VerificationRequest {
  uid: string;
  displayName: string;
  email: string;
  status: string;
  submittedAt: Date | null;
  submittedTimestamp: Timestamp | null;
  demoOnly: boolean;

  isArchived: boolean;
  archivedAt: Date | null;
  archivedBy: string | null;
}

type VerificationStatusFilter =
  | 'all'
  | 'pending'
  | 'approved'
  | 'rejected';

type ArchiveFilter = 'active' | 'archived';

@Component({
  selector: 'app-verification-requests',

  imports: [
    DatePipe,
    RouterLink,
    MatIconModule
  ],

  templateUrl: './verification-requests.html',
  styleUrl: './verification-requests.css',
})

export class VerificationRequests implements OnInit, OnDestroy {

  // =========================================
  // VERIFICATION REQUEST STATES
  // =========================================

  requests: VerificationRequest[] = [];

  isLoading = true;
  errorMessage = '';

  successMessage = '';
  archiveErrorMessage = '';

  updatingRequestId: string | null = null;

  private destroyed = false;
  private loadVersion = 0;
  private activeAdminUid: string | null = null;

  constructor(
    private readonly changeDetector: ChangeDetectorRef
  ) {}

  // =========================================
  // SEARCH AND FILTER STATES
  // =========================================

  searchQuery = '';

  selectedStatus: VerificationStatusFilter = 'pending';

  selectedArchiveFilter: ArchiveFilter = 'active';

  readonly statusFilters: {
    value: VerificationStatusFilter;
    label: string;
  }[] = [
    { value: 'all', label: 'All' },
    { value: 'pending', label: 'Pending' },
    { value: 'approved', label: 'Approved' },
    { value: 'rejected', label: 'Rejected' }
  ];

  // =========================================
  // VERIFICATION REQUEST COUNTERS
  // =========================================

  get totalRequestsCount(): number {
    return this.requests.length;
  }

  get pendingRequestsCount(): number {
    return this.requests.filter(
      request => request.status === 'pending'
    ).length;
  }

  get approvedRequestsCount(): number {
    return this.requests.filter(
      request => request.status === 'approved'
    ).length;
  }

  get rejectedRequestsCount(): number {
    return this.requests.filter(
      request => request.status === 'rejected'
    ).length;
  }

  get activeRequestsCount(): number {
    return this.requests.filter(
      request => !request.isArchived
    ).length;
  }

  get archivedRequestsCount(): number {
    return this.requests.filter(
      request => request.isArchived
    ).length;
  }

  // =========================================
  // FILTERED VERIFICATION REQUESTS
  // =========================================

  get filteredRequests(): VerificationRequest[] {

    const search =
      this.searchQuery.trim().toLowerCase();

    return this.requests.filter(request => {

      // FILTER BY ACTIVE OR ARCHIVED

      if (
        this.selectedArchiveFilter === 'active' &&
        request.isArchived
      ) {
        return false;
      }

      if (
        this.selectedArchiveFilter === 'archived' &&
        !request.isArchived
      ) {
        return false;
      }

      // FILTER BY VERIFICATION STATUS

      if (
        this.selectedStatus !== 'all' &&
        request.status !== this.selectedStatus
      ) {
        return false;
      }

      // SEARCH BY RESIDENT INFORMATION

      if (!search) {
        return true;
      }

      return [
        request.uid,
        request.displayName,
        request.email
      ].some(value =>
        value.toLowerCase().includes(search)
      );

    });

  }

  get hasActiveFilters(): boolean {

    return (
      this.searchQuery.trim() !== '' ||
      this.selectedStatus !== 'pending' ||
      this.selectedArchiveFilter !== 'active'
    );

  }

  // =========================================
  // SEARCH INPUT HANDLER
  // =========================================

  onSearchInput(event: Event): void {

    const target = event.target;

    if (!(target instanceof HTMLInputElement)) {
      return;
    }

    this.searchQuery = target.value;

  }

  clearSearch(): void {
    this.searchQuery = '';
  }

  // =========================================
  // STATUS FILTER TAB HANDLER
  // =========================================

  selectStatus(status: VerificationStatusFilter): void {

    if (!this.statusFilters.some(
      filter => filter.value === status
    )) {
      return;
    }

    this.selectedStatus = status;

  }

  // =========================================
  // ACTIVE / ARCHIVED FILTER HANDLER
  // =========================================

  selectArchiveFilter(filter: ArchiveFilter): void {

    if (
      filter !== 'active' &&
      filter !== 'archived'
    ) {
      return;
    }

    if (this.selectedArchiveFilter === filter) {
      return;
    }

    this.selectedArchiveFilter = filter;

    // Show all statuses when changing folders.

    this.selectedStatus = 'all';

  }

  clearSearchAndFilters(): void {

    this.searchQuery = '';
    this.selectedStatus = 'pending';
    this.selectedArchiveFilter = 'active';

  }

  // =========================================
  // FORMAT VERIFICATION STATUS
  // =========================================

  formatStatus(status: string): string {

    switch (status) {

      case 'pending':
        return 'Pending';

      case 'approved':
        return 'Approved';

      case 'rejected':
        return 'Rejected';

      default:
        return 'Unknown';

    }

  }

  // =========================================
  // UPDATED: CHECK ARCHIVE ELIGIBILITY
  // =========================================

  /*
    Pending, approved and rejected verification
    requests can now be archived and restored.

    Academic demo restrictions remain enforced.
  */

  canArchiveOrRestore(
    request: VerificationRequest
  ): boolean {

    return (
      request.demoOnly &&
      (
        request.status === 'pending' ||
        request.status === 'approved' ||
        request.status === 'rejected'
      )
    );

  }

  // =========================================
  // INITIALIZE VERIFICATION REQUESTS
  // =========================================

  ngOnInit(): void {
    void this.loadRequests();
  }

  // =========================================
  // VALIDATE ACTIVE PAGE AND SESSION
  // =========================================

  private isCurrentLoad(
    version: number,
    uid?: string
  ): boolean {

    return (
      !this.destroyed &&
      version === this.loadVersion &&
      (
        uid === undefined ||
        auth.currentUser?.uid === uid
      )
    );

  }

  private isCurrentSession(uid: string): boolean {

    return (
      !this.destroyed &&
      this.activeAdminUid === uid &&
      auth.currentUser?.uid === uid
    );

  }

  // =========================================
  // LOAD RESIDENT VERIFICATION REQUESTS
  // =========================================

  async loadRequests(): Promise<void> {

    if (this.destroyed) {
      return;
    }

    const version = ++this.loadVersion;

    this.isLoading = true;
    this.errorMessage = '';
    this.requests = [];

    this.activeAdminUid = null;

    this.changeDetector.markForCheck();

    try {

      await auth.authStateReady();

      if (!this.isCurrentLoad(version)) {
        return;
      }

      const user = auth.currentUser;

      if (!user) {

        this.errorMessage =
          'Please sign in as an administrator.';

        return;
      }

      const db = getFirestore(auth.app);

      // Existing route guard and Firestore rules
      // enforce administrator authorization.

      const requestsRef = collection(
        db,
        'verificationRequests'
      );

      // Read current server data.

      const snapshot = await getDocsFromServer(
        requestsRef
      );

      if (!this.isCurrentLoad(version)) {
        return;
      }

      if (auth.currentUser?.uid !== user.uid) {

        this.errorMessage =
          'Administrator session changed. Please sign in again.';

        return;
      }

      const loadedRequests: VerificationRequest[] =
        await Promise.all(

          snapshot.docs.map(async requestDoc => {

            const requestData = requestDoc.data();

            const userRef = doc(
              db,
              'users',
              requestDoc.id
            );

            const userSnap = await getDoc(userRef);

            const userData = userSnap.exists()
              ? userSnap.data()
              : null;

            const timestamp =
              requestData['submittedAt'];

            const archivedTimestamp =
              requestData['archivedAt'];

            const displayName =
              typeof userData?.['displayName'] === 'string' &&
              userData['displayName'].trim().length > 0
                ? userData['displayName'].trim()
                : 'Unknown Resident';

            const email =
              typeof userData?.['email'] === 'string' &&
              userData['email'].trim().length > 0
                ? userData['email'].trim()
                : 'No email available';

            const status =
              typeof requestData['status'] === 'string'
                ? requestData['status']
                : 'unknown';

            return {

              uid: requestDoc.id,

              displayName,

              email,

              status,

              demoOnly:
                requestData['demoOnly'] === true,

              submittedAt:
                timestamp instanceof Timestamp
                  ? timestamp.toDate()
                  : null,

              submittedTimestamp:
                timestamp instanceof Timestamp
                  ? timestamp
                  : null,

              // Older requests without archive
              // fields are automatically active.

              isArchived:
                requestData['isArchived'] === true,

              archivedAt:
                archivedTimestamp instanceof Timestamp
                  ? archivedTimestamp.toDate()
                  : null,

              archivedBy:
                typeof requestData['archivedBy'] === 'string'
                  ? requestData['archivedBy']
                  : null

            };

          })

        );

      if (!this.isCurrentLoad(version)) {
        return;
      }

      if (auth.currentUser?.uid !== user.uid) {

        this.errorMessage =
          'Administrator session changed. Please sign in again.';

        return;
      }

      // Newest requests appear first.

      loadedRequests.sort((a, b) => {

        const dateA =
          a.submittedAt?.getTime() ?? 0;

        const dateB =
          b.submittedAt?.getTime() ?? 0;

        return dateB - dateA;

      });

      this.requests = loadedRequests;
      this.activeAdminUid = user.uid;

    } catch (error: unknown) {

      if (!this.isCurrentLoad(version)) {
        return;
      }

      console.error(
        'Error loading verification requests:',
        error
      );

      if (
        error instanceof FirebaseError &&
        error.code === 'permission-denied'
      ) {

        this.errorMessage =
          'Permission denied. Please check administrator access.';

      } else {

        this.errorMessage =
          'Unable to load verification requests.';

      }

    } finally {

      if (this.isCurrentLoad(version)) {

        this.isLoading = false;

        this.changeDetector.markForCheck();

      }

    }

  }

  // =========================================
  // REFRESH REQUESTS
  // =========================================

  refreshRequests(): void {

    if (
      this.destroyed ||
      this.isLoading ||
      this.updatingRequestId !== null
    ) {
      return;
    }

    this.successMessage = '';
    this.archiveErrorMessage = '';

    void this.loadRequests();

  }

  // =========================================
  // COMPARE ORIGINAL SUBMISSION TIMESTAMP
  // =========================================

  private isSameSubmission(
    original: Timestamp | null,
    current: unknown
  ): boolean {

    if (original === null) {
      return !(current instanceof Timestamp);
    }

    return (
      current instanceof Timestamp &&
      original.isEqual(current)
    );

  }

  // =========================================
  // ARCHIVE VERIFICATION REQUEST
  // =========================================

  async archiveRequest(
    request: VerificationRequest
  ): Promise<void> {

    if (
      request.isArchived ||
      !this.canArchiveOrRestore(request)
    ) {
      return;
    }

    await this.updateArchiveState(request, true);

  }

  // =========================================
  // RESTORE VERIFICATION REQUEST
  // =========================================

  async restoreRequest(
    request: VerificationRequest
  ): Promise<void> {

    if (
      !request.isArchived ||
      !this.canArchiveOrRestore(request)
    ) {
      return;
    }

    await this.updateArchiveState(request, false);

  }

  // =========================================
  // FIRESTORE ARCHIVE / RESTORE TRANSACTION
  // =========================================

  private async updateArchiveState(
    request: VerificationRequest,
    archive: boolean
  ): Promise<void> {

    if (
      this.destroyed ||
      this.isLoading ||
      this.updatingRequestId !== null ||
      !this.canArchiveOrRestore(request)
    ) {
      return;
    }

    const admin = auth.currentUser;

    this.successMessage = '';
    this.archiveErrorMessage = '';

    if (
      !admin ||
      !this.isCurrentSession(admin.uid)
    ) {

      this.archiveErrorMessage =
        'Administrator session unavailable. Please sign in again.';

      this.changeDetector.markForCheck();

      return;
    }

    const confirmed = window.confirm(

      archive

        ? `Archive the verification request of ${request.displayName}?\n\n` +
          `The resident's verification status and account access will not change.`

        : `Restore the verification request of ${request.displayName}?\n\n` +
          `The request will return to the Active list.`

    );

    if (!confirmed) {
      return;
    }

    this.updatingRequestId = request.uid;

    this.changeDetector.markForCheck();

    let committed = false;

    try {

      const db = getFirestore(auth.app);

      const requestRef = doc(
        db,
        'verificationRequests',
        request.uid
      );

      await runTransaction(
        db,
        async transaction => {

          const snapshot =
            await transaction.get(requestRef);

          if (!this.isCurrentSession(admin.uid)) {

            throw new Error(
              'Administrator session changed.'
            );

          }

          if (!snapshot.exists()) {

            throw new Error(
              'This verification request no longer exists.'
            );

          }

          const currentData = snapshot.data();

          // Validate the existing request identity.

          if (
            currentData['uid'] !== request.uid ||
            currentData['demoOnly'] !== true
          ) {

            throw new Error(
              'This request is not eligible for archiving.'
            );

          }

          // =====================================
          // UPDATED: ALLOW ALL VALID STATUSES
          // =====================================

          if (
            currentData['status'] !== 'pending' &&
            currentData['status'] !== 'approved' &&
            currentData['status'] !== 'rejected'
          ) {

            throw new Error(
              'Only pending, approved or rejected requests can be archived or restored.'
            );

          }

          // Prevent changes to a stale application
          // following resubmission or review.

          if (
            currentData['status'] !== request.status ||
            !this.isSameSubmission(
              request.submittedTimestamp,
              currentData['submittedAt']
            )
          ) {

            throw new Error(
              'This application has changed. Refresh the requests and try again.'
            );

          }

          const currentArchived =
            currentData['isArchived'] === true;

          if (
            currentArchived !== request.isArchived ||
            currentArchived === archive
          ) {

            throw new Error(
              'The archive state has changed. Refresh the requests and try again.'
            );

          }

          // Only update archive metadata.
          // Do not change verification status,
          // certificate references or user data.

          transaction.update(requestRef, {

            isArchived: archive,

            archivedAt:
              archive
                ? serverTimestamp()
                : null,

            archivedBy:
              archive
                ? admin.uid
                : null

          });

        }
      );

      committed = true;

      if (!this.isCurrentSession(admin.uid)) {
        return;
      }

      // Reload the updated server data.

      await this.loadRequests();

      if (this.destroyed) {
        return;
      }

      if (auth.currentUser?.uid !== admin.uid) {
        return;
      }

      this.successMessage = archive

        ? 'Verification request archived successfully.'

        : 'Verification request restored successfully.';

    } catch (error: unknown) {

      if (
        this.destroyed ||
        auth.currentUser?.uid !== admin.uid
      ) {
        return;
      }

      console.error(
        'Verification archive operation failed:',
        error
      );

      if (committed) {

        this.successMessage =
          'The archive change was saved.';

        this.archiveErrorMessage =
          'Unable to refresh the list. Please refresh the page.';

      } else if (error instanceof FirebaseError) {

        this.archiveErrorMessage =
          error.code === 'permission-denied'

            ? 'Permission denied. Please check the published Firestore archive rules.'

            : 'Unable to save the archive change. Please try again.';

      } else if (error instanceof Error) {

        this.archiveErrorMessage = error.message;

      } else {

        this.archiveErrorMessage =
          'Unable to save the archive change.';

      }

    } finally {

      if (!this.destroyed) {

        this.updatingRequestId = null;

        this.changeDetector.markForCheck();

      }

    }

  }

  // =========================================
  // COMPONENT CLEANUP
  // =========================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.loadVersion++;

    this.activeAdminUid = null;

  }

}
