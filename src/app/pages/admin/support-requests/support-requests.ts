
import {
  Component,
  OnInit,
  OnDestroy,
  computed,
  signal
} from '@angular/core';

import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';

import {
  ActivatedRoute,
  RouterLink
} from '@angular/router';

import { MatIconModule } from '@angular/material/icon';

import {
  addDoc,
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  Unsubscribe,
  where
} from 'firebase/firestore';

import { auth, db } from '../../../firebase';

// =========================================
// SUPPORT REQUEST TYPES
// =========================================

type SupportStatus =
  | 'open'
  | 'in_progress'
  | 'resolved';

type SupportFilter =
  | 'all'
  | SupportStatus;

interface SupportRequest {
  id: string;
  residentId: string;
  topic: string;
  subject: string;
  message: string;
  status: SupportStatus;
  createdAt: Date | null;
  updatedAt: Date | null;
}

interface SupportReply {
  id: string;
  supportRequestId: string;
  residentId: string;
  adminId: string;
  message: string;
  createdAt: Date | null;
}

// =========================================
// RESIDENT ACCOUNT INFORMATION
// =========================================

interface ResidentInformation {
  uid: string;
  displayName: string;
  email: string;
  phoneNumber: string;
  address: string;
  role: 'resident';
  verificationStatus: string;
}

@Component({
  selector: 'app-support-requests',
  standalone: true,

  imports: [
    DatePipe,
    FormsModule,
    RouterLink,
    MatIconModule
  ],

  templateUrl: './support-requests.html',
  styleUrl: './support-requests.css'
})

export class SupportRequests implements OnInit, OnDestroy {

  // =========================================
  // PAGE STATES
  // =========================================

  readonly isLoading = signal(true);
  readonly errorMessage = signal('');
  readonly successMessage = signal('');

  readonly requests = signal<SupportRequest[]>([]);

  readonly selectedRequestId =
    signal<string | null>(null);

  readonly updatingRequestId =
    signal<string | null>(null);

  private unsubscribeRequests:
    Unsubscribe | null = null;

  private unsubscribeRoute: {
    unsubscribe(): void;
  } | null = null;

  private destroyed = false;

  constructor(
    private readonly route: ActivatedRoute
  ) {}

  // =========================================
  // RESIDENT INFORMATION STATES
  // =========================================

  readonly selectedResident =
    signal<ResidentInformation | null>(null);

  readonly isLoadingResident = signal(false);

  readonly residentErrorMessage = signal('');

  private residentLoadVersion = 0;

  private activeResidentRequestKey:
    string | null = null;

  // =========================================
  // SEARCH AND STATUS FILTERS
  // =========================================

  readonly searchQuery = signal('');

  readonly statusFilters: {
    value: SupportFilter;
    label: string;
  }[] = [
    { value: 'all', label: 'All Requests' },
    { value: 'open', label: 'Open' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'resolved', label: 'Resolved' }
  ];

  readonly selectedFilter =
    signal<SupportFilter>('all');

  // =========================================
  // SUPPORT TOPIC LABELS
  // =========================================

  readonly topicLabels: Record<string, string> = {
    general: 'General Inquiry',
    account: 'Account and Login',
    verification: 'Account Verification',
    reports: 'Community Reports',
    technical: 'Technical Problem'
  };

  // =========================================
  // STATISTICS
  // =========================================

  readonly totalRequests = computed(
    () => this.requests().length
  );

  readonly openRequests = computed(
    () => this.requests().filter(
      request => request.status === 'open'
    ).length
  );

  readonly inProgressRequests = computed(
    () => this.requests().filter(
      request => request.status === 'in_progress'
    ).length
  );

  readonly resolvedRequests = computed(
    () => this.requests().filter(
      request => request.status === 'resolved'
    ).length
  );

  // =========================================
  // FILTERED SUPPORT REQUESTS
  // =========================================

  readonly filteredRequests = computed(() => {

    const filter = this.selectedFilter();

    const search =
      this.searchQuery().trim().toLowerCase();

    return this.requests().filter(request => {

      const matchesStatus =
        filter === 'all' ||
        request.status === filter;

      const searchableText = [
        request.id,
        request.residentId,
        request.subject,
        request.message,
        request.topic,
        this.getTopicLabel(request.topic),
        this.getStatusLabel(request.status),
        request.createdAt?.toLocaleString() || ''
      ].join(' ').toLowerCase();

      const matchesSearch =
        !search ||
        searchableText.includes(search);

      return matchesStatus && matchesSearch;

    });

  });

  // =========================================
  // SELECTED SUPPORT REQUEST
  // =========================================

  readonly selectedRequest = computed(() => {

    const selectedId =
      this.selectedRequestId();

    if (!selectedId) {
      return null;
    }

    return this.requests().find(
      request => request.id === selectedId
    ) ?? null;

  });

  // =========================================
  // ADMINISTRATOR REPLY STATES
  // =========================================

  replyMessage = '';

  readonly minimumReplyLength = 5;
  readonly maximumReplyLength = 2000;

  readonly isSendingReply = signal(false);

  readonly replyErrorMessage = signal('');
  readonly replySuccessMessage = signal('');

  readonly replies = signal<SupportReply[]>([]);

  readonly isLoadingReplies = signal(false);
  readonly repliesError = signal('');

  private unsubscribeReplies:
    Unsubscribe | null = null;

  private activeRepliesRequestId:
    string | null = null;

  // =========================================
  // COMPONENT INITIALIZATION
  // =========================================

  ngOnInit(): void {

    this.unsubscribeRoute =
      this.route.queryParamMap.subscribe(params => {

        if (this.destroyed) {
          return;
        }

        const requestedId =
          params.get('requestId');

        const validRequestId =
          requestedId &&
          /^[A-Za-z0-9_-]{1,128}$/.test(requestedId)
            ? requestedId
            : null;

        this.setSelectedRequest(validRequestId);

        if (validRequestId) {

          this.selectedFilter.set('all');
          this.searchQuery.set('');
          this.successMessage.set('');

        }

      });

    void this.initializeSupportRequests();

  }

  // =========================================
  // COMPONENT CLEANUP
  // =========================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.unsubscribeRoute?.unsubscribe();
    this.unsubscribeRoute = null;

    this.unsubscribeRequests?.();
    this.unsubscribeRequests = null;

    this.stopReplyListener();

    this.clearResidentInformation();

  }

  // =========================================
  // INITIALIZE SUPPORT REQUESTS
  // =========================================

  private async initializeSupportRequests():
    Promise<void> {

    try {

      await auth.authStateReady();

      if (this.destroyed) {
        return;
      }

      if (!auth.currentUser) {

        this.errorMessage.set(
          'Please sign in as an administrator.'
        );

        this.isLoading.set(false);
        return;

      }

      this.subscribeToSupportRequests();

    } catch (error) {

      console.error(
        'Unable to initialize support requests:',
        error
      );

      if (!this.destroyed) {

        this.errorMessage.set(
          'Unable to initialize the support inbox.'
        );

        this.isLoading.set(false);

      }

    }

  }

  // =========================================
  // REAL-TIME SUPPORT REQUEST LISTENER
  // =========================================

  private subscribeToSupportRequests(): void {

    this.isLoading.set(true);
    this.errorMessage.set('');

    this.unsubscribeRequests?.();

    const requestsCollection = collection(
      db,
      'supportRequests'
    );

    this.unsubscribeRequests = onSnapshot(

      requestsCollection,

      snapshot => {

        if (this.destroyed) {
          return;
        }

        const supportRequests: SupportRequest[] =
          snapshot.docs.map(requestDoc => {

            const data = requestDoc.data();

            const statusValue = data['status'];

            const status: SupportStatus =
              statusValue === 'resolved'
                ? 'resolved'
                : statusValue === 'in_progress'
                  ? 'in_progress'
                  : 'open';

            return {

              id: requestDoc.id,

              residentId:
                typeof data['residentId'] === 'string'
                  ? data['residentId']
                  : '',

              topic:
                typeof data['topic'] === 'string'
                  ? data['topic']
                  : 'general',

              subject:
                typeof data['subject'] === 'string'
                  ? data['subject']
                  : '',

              message:
                typeof data['message'] === 'string'
                  ? data['message']
                  : '',

              status,

              createdAt:
                data['createdAt'] instanceof Timestamp
                  ? data['createdAt'].toDate()
                  : null,

              updatedAt:
                data['updatedAt'] instanceof Timestamp
                  ? data['updatedAt'].toDate()
                  : null

            };

          });

        supportRequests.sort((a, b) => {

          const dateA =
            a.createdAt?.getTime() ?? 0;

          const dateB =
            b.createdAt?.getTime() ?? 0;

          return dateB - dateA;

        });

        this.requests.set(supportRequests);

        this.isLoading.set(false);
        this.errorMessage.set('');

        const selectedId =
          this.selectedRequestId();

        if (
          selectedId &&
          !supportRequests.some(
            request => request.id === selectedId
          )
        ) {

          this.setSelectedRequest(null);

        } else {

          this.syncSelectedRequestReplies();

          this.syncSelectedResident();

        }

      },

      error => {

        if (this.destroyed) {
          return;
        }

        console.error(
          'Unable to load support requests:',
          error
        );

        this.errorMessage.set(
          'Unable to load support requests. ' +
          'Please check administrator permissions and your connection.'
        );

        this.requests.set([]);

        this.isLoading.set(false);

        this.setSelectedRequest(null);

        this.stopReplyListener();

      }

    );

  }

  // =========================================
  // SEARCH AND FILTER ACTIONS
  // =========================================

  onSearchInput(event: Event): void {

    const input =
      event.target as HTMLInputElement;

    this.searchQuery.set(input.value);

  }

  clearSearch(): void {

    this.searchQuery.set('');

  }

  selectFilter(filter: SupportFilter): void {

    if (
      !this.statusFilters.some(
        option => option.value === filter
      )
    ) {
      return;
    }

    this.selectedFilter.set(filter);

  }

  clearFilters(): void {

    this.searchQuery.set('');

    this.selectedFilter.set('all');

  }

  // =========================================
  // FORMAT LABELS
  // =========================================

  getTopicLabel(topic: string): string {

    return this.topicLabels[topic] ?? topic;

  }

  getStatusLabel(status: SupportStatus): string {

    switch (status) {

      case 'open':
        return 'Open';

      case 'in_progress':
        return 'In Progress';

      case 'resolved':
        return 'Resolved';

    }

  }

  getTopicIcon(topic: string): string {

    switch (topic) {

      case 'account':
        return 'manage_accounts';

      case 'verification':
        return 'verified_user';

      case 'reports':
        return 'assignment';

      case 'technical':
        return 'build';

      default:
        return 'support_agent';

    }

  }

  getVerificationLabel(status: string): string {

    switch (status) {

      case 'approved':
        return 'Approved';

      case 'pending':
        return 'Pending';

      case 'rejected':
        return 'Rejected';

      case 'not_submitted':
        return 'Not Submitted';

      default:
        return 'Unavailable';

    }

  }

  // =========================================
  // VIEW REQUEST DETAILS
  // =========================================

  viewRequest(requestId: string): void {

    const exists = this.requests().some(
      request => request.id === requestId
    );

    if (!exists) {
      return;
    }

    this.setSelectedRequest(requestId);

    this.errorMessage.set('');
    this.successMessage.set('');

  }

  closeRequestDetails(): void {

    this.setSelectedRequest(null);

  }

  // =========================================
  // SELECT REQUEST AND RELATED INFORMATION
  // =========================================

  private setSelectedRequest(
    requestId: string | null
  ): void {

    const selectionChanged =
      this.selectedRequestId() !== requestId;

    this.selectedRequestId.set(requestId);

    if (selectionChanged) {

      this.replyMessage = '';

      this.replyErrorMessage.set('');
      this.replySuccessMessage.set('');

      this.clearResidentInformation();

    }

    this.syncSelectedRequestReplies();

    this.syncSelectedResident();

  }

  // =========================================
  // CLEAR RESIDENT INFORMATION
  // =========================================

  private clearResidentInformation(): void {

    this.residentLoadVersion++;

    this.activeResidentRequestKey = null;

    this.selectedResident.set(null);

    this.isLoadingResident.set(false);

    this.residentErrorMessage.set('');

  }

  // =========================================
  // SYNCHRONIZE SELECTED RESIDENT INFORMATION
  // =========================================

  private syncSelectedResident(
    forceRefresh = false
  ): void {

    if (this.destroyed) {
      return;
    }

    const request =
      this.selectedRequest();

    if (!request) {

      this.clearResidentInformation();

      return;

    }

    const requestKey =
      `${request.id}:${request.residentId}`;

    // Avoid unnecessary reads when only the
    // support request status has changed.

    if (
      !forceRefresh &&
      this.activeResidentRequestKey === requestKey
    ) {
      return;
    }

    this.clearResidentInformation();

    this.activeResidentRequestKey = requestKey;

    if (
      !request.residentId ||
      request.residentId.includes('/')
    ) {

      this.residentErrorMessage.set(
        'The resident account for this request is unavailable.'
      );

      return;

    }

    const loadVersion =
      this.residentLoadVersion;

    this.isLoadingResident.set(true);

    void this.loadResidentInformation(
      request,
      loadVersion
    );

  }

  // =========================================
  // RETRIEVE ACTUAL RESIDENT ACCOUNT DETAILS
  // =========================================

  private async loadResidentInformation(
    request: SupportRequest,
    loadVersion: number
  ): Promise<void> {

    const adminUid =
      auth.currentUser?.uid;

    if (!adminUid) {

      this.isLoadingResident.set(false);

      this.residentErrorMessage.set(
        'Administrator session is unavailable.'
      );

      return;

    }

    // Prevent a previous request from displaying
    // its resident information in another request.

    const isCurrentLoad = (): boolean => {

      const currentRequest =
        this.selectedRequest();

      return (

        !this.destroyed &&

        this.residentLoadVersion === loadVersion &&

        auth.currentUser?.uid === adminUid &&

        currentRequest?.id === request.id &&

        currentRequest?.residentId === request.residentId

      );

    };

    try {

      const residentRef = doc(
        db,
        'users',
        request.residentId
      );

      // Retrieve only the selected resident.
      // Existing Firestore rules enforce access.

      const residentSnapshot =
        await getDocFromServer(residentRef);

      if (!isCurrentLoad()) {
        return;
      }

      if (!residentSnapshot.exists()) {

        this.residentErrorMessage.set(
          'The resident account could not be found.'
        );

        return;

      }

      const data =
        residentSnapshot.data();

      // Confirm account ownership and role.

      if (

        data['uid'] !== request.residentId ||

        data['role'] !== 'resident'

      ) {

        this.residentErrorMessage.set(
          'The resident account information is invalid.'
        );

        return;

      }

      const readText = (
        value: unknown
      ): string => {

        return typeof value === 'string'
          ? value.trim()
          : '';

      };

      this.selectedResident.set({

        uid: request.residentId,

        displayName:
          readText(data['displayName']),

        email:
          readText(data['email']),

        phoneNumber:
          readText(data['phoneNumber']),

        address:
          readText(data['address']),

        role: 'resident',

        verificationStatus:
          readText(data['verificationStatus'])

      });

      this.residentErrorMessage.set('');

    } catch (error) {

      if (!isCurrentLoad()) {
        return;
      }

      console.error(
        'Unable to retrieve resident information:',
        error
      );

      this.selectedResident.set(null);

      this.residentErrorMessage.set(
        'Unable to load resident information. ' +
        'Please check your connection and permissions.'
      );

    } finally {

      if (isCurrentLoad()) {

        this.isLoadingResident.set(false);

      }

    }

  }

  // =========================================
  // REFRESH SELECTED RESIDENT INFORMATION
  // =========================================

  refreshResidentInformation(): void {

    if (
      this.destroyed ||
      this.isLoadingResident()
    ) {
      return;
    }

    this.syncSelectedResident(true);

  }

  // =========================================
  // REAL-TIME REPLY HISTORY
  // =========================================

  private syncSelectedRequestReplies(): void {

    const request = this.selectedRequest();

    if (!request) {

      this.stopReplyListener();

      this.replies.set([]);
      this.isLoadingReplies.set(false);
      this.repliesError.set('');

      return;

    }

    if (
      this.activeRepliesRequestId === request.id
    ) {
      return;
    }

    this.stopReplyListener();

    this.activeRepliesRequestId = request.id;

    this.replies.set([]);
    this.repliesError.set('');
    this.isLoadingReplies.set(true);

    const requestId = request.id;

    const repliesQuery = query(

      collection(db, 'supportReplies'),

      where('supportRequestId', '==', requestId)

    );

    this.unsubscribeReplies = onSnapshot(

      repliesQuery,

      snapshot => {

        if (
          this.destroyed ||
          this.activeRepliesRequestId !== requestId
        ) {
          return;
        }

        const replyItems: SupportReply[] = [];

        snapshot.forEach(replyDoc => {

          const data = replyDoc.data();

          if (
            data['supportRequestId'] !== requestId
          ) {
            return;
          }

          if (
            typeof data['message'] !== 'string' ||
            typeof data['residentId'] !== 'string' ||
            typeof data['adminId'] !== 'string'
          ) {
            return;
          }

          const createdAt = data['createdAt'];

          replyItems.push({

            id: replyDoc.id,

            supportRequestId: requestId,

            residentId: data['residentId'],

            adminId: data['adminId'],

            message: data['message'],

            createdAt:
              createdAt instanceof Timestamp
                ? createdAt.toDate()
                : null

          });

        });

        replyItems.sort((a, b) => {

          const dateA =
            a.createdAt?.getTime() ?? 0;

          const dateB =
            b.createdAt?.getTime() ?? 0;

          return (
            dateA - dateB ||
            a.id.localeCompare(b.id)
          );

        });

        this.replies.set(replyItems);

        this.isLoadingReplies.set(false);
        this.repliesError.set('');

      },

      error => {

        if (
          this.destroyed ||
          this.activeRepliesRequestId !== requestId
        ) {
          return;
        }

        console.error(
          'Unable to load administrator replies:',
          error
        );

        this.replies.set([]);

        this.repliesError.set(
          'Unable to load the reply history. ' +
          'Please check your connection and permissions.'
        );

        this.isLoadingReplies.set(false);

      }

    );

  }

  // =========================================
  // STOP REPLY LISTENER
  // =========================================

  private stopReplyListener(): void {

    this.activeRepliesRequestId = null;

    this.unsubscribeReplies?.();
    this.unsubscribeReplies = null;

  }

  // =========================================
  // ALLOWED STATUS TRANSITIONS
  // =========================================

  private canChangeStatus(
    currentStatus: string,
    nextStatus: SupportStatus
  ): boolean {

    if (currentStatus === 'open') {

      return nextStatus === 'in_progress'
        || nextStatus === 'resolved';

    }

    if (currentStatus === 'in_progress') {

      return nextStatus === 'resolved';

    }

    return false;

  }

  // =========================================
  // UPDATE REQUEST STATUS
  // =========================================

  async updateRequestStatus(
    requestId: string,
    nextStatus: SupportStatus
  ): Promise<void> {

    if (
      this.destroyed ||
      this.updatingRequestId()
    ) {
      return;
    }

    const request = this.requests().find(
      item => item.id === requestId
    );

    if (!request) {

      this.errorMessage.set(
        'The selected support request was not found.'
      );

      return;

    }

    if (!this.canChangeStatus(
      request.status,
      nextStatus
    )) {

      this.errorMessage.set(
        'This status change is not allowed.'
      );

      return;

    }

    this.errorMessage.set('');
    this.successMessage.set('');
    this.updatingRequestId.set(requestId);

    try {

      await auth.authStateReady();

      if (!auth.currentUser) {

        throw new Error(
          'Administrator session is unavailable.'
        );

      }

      const requestRef = doc(
        db,
        'supportRequests',
        requestId
      );

      // Atomic status update and notification.

      await runTransaction(

        db,

        async transaction => {

          const requestSnapshot =
            await transaction.get(requestRef);

          if (!requestSnapshot.exists()) {

            throw new Error(
              'Support request no longer exists.'
            );

          }

          const latestData =
            requestSnapshot.data();

          const currentStatus =
            latestData['status'];

          if (!this.canChangeStatus(
            currentStatus,
            nextStatus
          )) {

            throw new Error(
              'The request status has changed. ' +
              'Please review its current status.'
            );

          }

          const notificationRef = doc(
            db,
            'supportNotifications',
            `${requestId}_${nextStatus}`
          );

          transaction.update(requestRef, {

            status: nextStatus,

            updatedAt: serverTimestamp()

          });

          transaction.set(notificationRef, {

            supportRequestId: requestId,

            residentId: latestData['residentId'],

            topic: latestData['topic'],

            subject: latestData['subject'],

            status: nextStatus,

            createdAt: serverTimestamp(),

            isRead: false

          });

        }

      );

      if (!this.destroyed) {

        this.successMessage.set(
          'Support request status updated successfully.'
        );

      }

    } catch (error) {

      console.error(
        'Unable to update support request:',
        error
      );

      if (!this.destroyed) {

        this.errorMessage.set(
          'Unable to update the support request. ' +
          'Please check its current status and try again.'
        );

      }

    } finally {

      if (!this.destroyed) {

        this.updatingRequestId.set(null);

      }

    }

  }

  // =========================================
  // SEND ADMINISTRATOR REPLY
  // =========================================

  async sendSupportReply(
    requestId: string
  ): Promise<void> {

    if (
      this.destroyed ||
      this.isSendingReply()
    ) {
      return;
    }

    const request = this.selectedRequest();

    if (
      !request ||
      request.id !== requestId ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)
    ) {

      this.replyErrorMessage.set(
        'Please select a valid support request.'
      );

      return;

    }

    const replyText =
      this.replyMessage.trim();

    if (
      replyText.length < this.minimumReplyLength ||
      replyText.length > this.maximumReplyLength
    ) {

      this.replyErrorMessage.set(
        'Your reply must contain between ' +
        '5 and 2000 characters.'
      );

      return;

    }

    if (!request.residentId) {

      this.replyErrorMessage.set(
        'The resident account for this request is unavailable.'
      );

      return;

    }

    this.replyErrorMessage.set('');
    this.replySuccessMessage.set('');
    this.isSendingReply.set(true);

    try {

      await auth.authStateReady();

      const currentUser =
        auth.currentUser;

      if (!currentUser) {

        throw new Error(
          'Administrator session is unavailable.'
        );

      }

      const supportRepliesCollection =
        collection(db, 'supportReplies');

      await addDoc(

        supportRepliesCollection,

        {

          supportRequestId: request.id,

          residentId: request.residentId,

          adminId: currentUser.uid,

          message: replyText,

          createdAt: serverTimestamp()

        }

      );

      if (
        !this.destroyed &&
        this.selectedRequestId() === requestId
      ) {

        this.replyMessage = '';

        this.replySuccessMessage.set(
          'Your reply was sent and saved successfully.'
        );

        this.replyErrorMessage.set('');

      }

    } catch (error) {

      console.error(
        'Unable to send support reply:',
        error
      );

      if (
        !this.destroyed &&
        this.selectedRequestId() === requestId
      ) {

        this.replyErrorMessage.set(
          'Unable to send the reply. ' +
          'Please check your connection and permissions.'
        );

      }

    } finally {

      if (!this.destroyed) {

        this.isSendingReply.set(false);

      }

    }

  }

}
