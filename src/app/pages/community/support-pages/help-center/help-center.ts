
import {
  Component,
  computed,
  signal,
  inject
} from '@angular/core';

import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import { auth } from '../../../../firebase';

import {
  ResidentProfileService
} from '../../../../services/resident-profile.service';

// =========================================
// HELP CENTER TYPES
// =========================================

export type HelpCategory =
  | 'all'
  | 'account'
  | 'reports'
  | 'map'
  | 'updates'
  | 'privacy';

export type HelpView =
  | 'home'
  | 'account'
  | 'reports';

export interface HelpArticle {
  id: string;
  category: Exclude<HelpCategory, 'all'>;
  question: string;
  answer: string;
  route?: string;
  routeLabel?: string;
}

export interface HelpCategoryOption {
  id: HelpCategory;
  label: string;
  icon: string;
}

interface ReportGuideStep {
  number: number;
  title: string;
  description: string;
  image: string;
  alt: string;
}

@Component({
  selector: 'app-help-center',
  standalone: true,
  imports: [
    RouterLink,
    MatIconModule
  ],
  templateUrl: './help-center.html',
  styleUrl: './help-center.css',
})
export class HelpCenter {

  // =========================================
  // CENTRALIZED RESIDENT PROFILE
  // =========================================

  private readonly profileService =
    inject(ResidentProfileService);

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
    return this.synchronizedProfile?.displayName
      || 'Resident';
  }

  get accountEmail(): string {
    return this.synchronizedProfile?.email
      || '';
  }

  get accountPhotoUrl(): string | null {
    return this.synchronizedProfile?.photoURL
      || null;
  }

  // =========================================
  // SIDEBAR
  // =========================================

  sidebarCollapsed = false;

  toggleSidebar(): void {
    this.sidebarCollapsed =
      !this.sidebarCollapsed;
  }

  // =========================================
  // HELP CENTER VIEW
  // =========================================

  readonly currentView =
    signal<HelpView>('home');

  readonly searchText = signal('');

  readonly selectedCategory =
    signal<HelpCategory>('all');

  readonly expandedArticleIds =
    signal<ReadonlySet<string>>(
      new Set<string>()
    );

  // =========================================
  // HELP CENTER CATEGORIES
  // =========================================

  readonly categories: HelpCategoryOption[] = [
    {
      id: 'all',
      label: 'All Topics',
      icon: 'help_outline'
    },
    {
      id: 'account',
      label: 'Account and Login',
      icon: 'person'
    },
    {
      id: 'reports',
      label: 'Community Reports',
      icon: 'assignment'
    },
    {
      id: 'map',
      label: 'Community Map',
      icon: 'map'
    },
    {
      id: 'updates',
      label: 'Report Updates',
      icon: 'notifications'
    },
    {
      id: 'privacy',
      label: 'Privacy and Safety',
      icon: 'security'
    }
  ];

  readonly reportCategories =
    this.categories.filter(
      category => category.id !== 'account'
    );

  // =========================================
  // ILLUSTRATED REPORT GUIDE
  // =========================================

  readonly reportGuide: ReportGuideStep[] = [
    {
      number: 1,
      title: 'Open the Report Page',
      description:
        'Click or tap Reports in the navigation bar. ' +
        'This opens the Report a Problem page, ' +
        'where you can create a community report.',
      image: '/Screenshot1.png',
      alt: 'Community Dashboard and Reports navigation'
    },
    {
      number: 2,
      title: 'Select the Location',
      description:
        'In the first step of the report form, ' +
        'click or tap the map to mark the problem location. ' +
        'Enter its address or nearby landmark. ' +
        'Orange markers represent previously submitted reports. ' +
        'Select Next to continue.',
      image: '/Screenshot2.png',
      alt: 'Report form location selection and address field'
    },
    {
      number: 3,
      title: 'Choose a Problem Type',
      description:
        'Select the appropriate problem type: Flooding, ' +
        'Clogged Drainage, Broken Drain or Gutter, ' +
        'Overflowing Water, or Others. ' +
        'Select Next to proceed.',
      image: '/Screenshot3.png',
      alt: 'Available problem types in the report form'
    },
    {
      number: 4,
      title: 'Provide Problem Details',
      description:
        'Enter a title and detailed description of ' +
        'the problem in your area. Select the ' +
        'appropriate problem level: Minor, Medium, or High. ' +
        'Provide accurate and relevant information.',
      image: '/Screenshot4.png',
      alt: 'Report title, description and problem level fields'
    },
    {
      number: 5,
      title: 'Add Supporting Photos',
      description:
        'Attach one to three supporting photos. ' +
        'Accepted formats are JPG and PNG, with a ' +
        'maximum size of 3 MB per photo. ' +
        'Review your complete report before submitting. ' +
        'Only take photographs from a safe location.',
      image: '/Screenshot5.png',
      alt: 'Supporting photo upload and report review section'
    },
    {
      number: 6,
      title: 'Report Submitted',
      description:
        'After a successful submission, a confirmation ' +
        'message and report ID will appear. ' +
        'Select View My Reports to check your submitted ' +
        'report and monitor its current status.',
      image: '/Screenshot6.png',
      alt: 'Successful report submission confirmation'
    }
  ];

  // =========================================
  // FREQUENTLY ASKED QUESTIONS
  // =========================================

  readonly articles: HelpArticle[] = [

    // ACCOUNT AND LOGIN

    {
      id: 'create-account',
      category: 'account',
      question: 'How do I create an account?',
      answer:
        'Sign in using your Google account, confirm ' +
        'your account information, and submit a ' +
        'Barangay Certificate of Residency for verification. ' +
        'Wait for administrator approval before accessing ' +
        'the community features.'
    },
    {
      id: 'resident-login',
      category: 'account',
      question: 'How do I log in to my account?',
      answer:
        'Open BahaSumbong and sign in using your ' +
        'registered Google account. Approved residents ' +
        'will be directed to the Community Dashboard. ' +
        'Administrators use a separate email and password login.'
    },
    {
      id: 'account-verification',
      category: 'account',
      question: 'Why do I need to verify my account?',
      answer:
        'Account verification allows authorized administrators ' +
        'to review resident registration requests before ' +
        'granting access to protected community features.'
    },
    {
      id: 'verification-document',
      category: 'account',
      question: 'What document is required for verification?',
      answer:
        'The academic demonstration requires an image ' +
        'of a Barangay Certificate of Residency. ' +
        'The image undergoes preliminary document screening ' +
        'before administrator review. This screening does ' +
        'not establish the official authenticity of a document. ' +
        'Use fictional demonstration documents when testing.'
    },
    {
      id: 'pending-verification',
      category: 'account',
      question: 'Why is my account still pending?',
      answer:
        'Your verification request is awaiting ' +
        'administrator review. You can access protected ' +
        'community features once your account is approved.'
    },
    {
      id: 'rejected-verification',
      category: 'account',
      question: 'What should I do if my verification is rejected?',
      answer:
        'Sign in again using your registered Google account ' +
        'and follow the verification instructions to ' +
        'resubmit your document for administrator review.'
    },
    {
      id: 'edit-profile',
      category: 'account',
      question: 'How can I update my profile?',
      answer:
        'Open My Profile and select Edit Profile. ' +
        'You can update your name, phone number, address ' +
        'and profile picture. Select Save Changes to save ' +
        'your information. Your Google account email ' +
        'and resident role cannot be changed through this page.',
      route: '/community/edit-profile',
      routeLabel: 'Open Edit Profile'
    },

    // COMMUNITY REPORTS

    {
      id: 'submit-report',
      category: 'reports',
      question: 'How do I submit a community report?',
      answer:
        'Complete the four steps in the Create Report form: ' +
        'Location and Address, Problem Type, Details, ' +
        'and Add Photos. Review your report before submitting it.',
      route: '/community/create-report',
      routeLabel: 'Create a Report'
    },
    {
      id: 'report-types',
      category: 'reports',
      question: 'What problems can I report?',
      answer:
        'BahaSumbong supports Flooding, Clogged Drainage, ' +
        'Broken Drain or Gutter, Overflowing Water, ' +
        'and Others for other drainage-related issues.'
    },
    {
      id: 'report-problem-level',
      category: 'reports',
      question: 'What are the available problem levels?',
      answer:
        'You can classify problems as Minor, Medium, or High. ' +
        'These classifications are resident-provided descriptions ' +
        'and are not official emergency severity assessments.'
    },
    {
      id: 'report-photos',
      category: 'reports',
      question: 'Are supporting photos required?',
      answer:
        'Yes. Each new report requires one to three supporting ' +
        'photos in JPG or PNG format, with a maximum size ' +
        'of 3 MB per photo. You can preview and remove ' +
        'selected photos before submission. Only take photos ' +
        'from a safe location.'
    },
    {
      id: 'failed-report',
      category: 'reports',
      question: 'What happens if my report upload is interrupted?',
      answer:
        'The system can remember an unfinished report within ' +
        'the current browser session. If photo uploading fails, ' +
        'you may need to select the photos again and retry ' +
        'using the same report ID. An available backend ' +
        'connection is required to complete the upload.'
    },
    {
      id: 'my-reports',
      category: 'reports',
      question: 'Where can I find my submitted reports?',
      answer:
        'Open My Reports to view, search and filter your ' +
        'submitted reports. Select a report to view its ' +
        'details, address, coordinates, status and photos.',
      route: '/community/my-reports',
      routeLabel: 'View My Reports'
    },

    // COMMUNITY MAP

    {
      id: 'select-location',
      category: 'map',
      question: 'How do I select a report location?',
      answer:
        'Open the Community Map and select the location ' +
        'of the flooding or drainage problem. A blue marker ' +
        'will appear. Confirm the coordinates and select ' +
        'Use This Location for My Report. You can also ' +
        'select the location directly in the report form.',
      route: '/community/map',
      routeLabel: 'Open Community Map'
    },
    {
      id: 'map-markers',
      category: 'map',
      question: 'What do the map markers mean?',
      answer:
        'The blue marker represents a newly selected report ' +
        'location. Orange markers represent your previously ' +
        'submitted reports with valid map coordinates. ' +
        'Select an orange marker to view its information.'
    },
    {
      id: 'location-address',
      category: 'map',
      question: 'Why do I need to enter a report address?',
      answer:
        'Map coordinates identify the geographic location ' +
        'of the problem. The manually entered address provides ' +
        'additional details such as a nearby street or landmark. ' +
        'This is separate from your personal profile address.'
    },

    // REPORT STATUS AND UPDATES

    {
      id: 'report-status',
      category: 'updates',
      question: 'What do the different report statuses mean?',
      answer:
        'Pending means the report is awaiting administrator review. ' +
        'In Progress means it has been marked for attention. ' +
        'Resolved means the administrator has marked it as resolved. ' +
        'Rejected means the administrator did not accept the report. ' +
        'These are academic system statuses and do not guarantee ' +
        'that physical repairs have been completed.'
    },
    {
      id: 'report-notifications',
      category: 'updates',
      question: 'How do I receive report status updates?',
      answer:
        'Open My Notifications to view updates for your ' +
        'submitted reports and support requests. Notification ' +
        'history is updated in real time when the corresponding ' +
        'records are created. The system does not send ' +
        'device push notifications.',
      route: '/community/notifications',
      routeLabel: 'View My Notifications'
    },
    {
      id: 'notification-read-status',
      category: 'updates',
      question: 'How do I manage unread notifications?',
      answer:
        'Select Mark as Read or Mark as Unread on an ' +
        'individual notification. You may also select ' +
        'Mark All as Read. The unread notification counter ' +
        'updates automatically.',
      route: '/community/notifications',
      routeLabel: 'Manage Notifications'
    },

    // PRIVACY AND SAFETY

    {
      id: 'photo-privacy',
      category: 'privacy',
      question: 'Who can view my report photos?',
      answer:
        'Report photos use protected image storage. ' +
        'Backend access is restricted to authorized ' +
        'administrators and approved residents viewing ' +
        'their own reports.'
    },
    {
      id: 'profile-photo-privacy',
      category: 'privacy',
      question: 'Is my custom profile picture protected?',
      answer:
        'Custom profile pictures use protected image storage. ' +
        'The backend verifies the signed-in resident before ' +
        'allowing access to their saved profile picture. ' +
        'The saved picture is displayed across synchronized ' +
        'resident pages.'
    },
    {
      id: 'flood-prediction',
      category: 'privacy',
      question: 'Does BahaSumbong predict floods?',
      answer:
        'No. BahaSumbong is an academic demonstration system ' +
        'for reporting and monitoring flood and drainage problems. ' +
        'It does not automatically detect or predict floods, ' +
        'issue official emergency warnings, or replace ' +
        'professional disaster monitoring and response services.'
    }

  ];

  // =========================================
  // FILTERED ARTICLES
  // =========================================

  readonly filteredArticles = computed(() => {

    const view = this.currentView();

    const category = this.selectedCategory();

    const search = this.searchText()
      .trim()
      .toLowerCase();

    const keywords = search
      .split(/\s+/)
      .filter(Boolean);

    return this.articles.filter(article => {

      // Separate account FAQs from report-related FAQs.

      if (
        view === 'account' &&
        article.category !== 'account'
      ) {
        return false;
      }

      if (
        view === 'reports' &&
        article.category === 'account'
      ) {
        return false;
      }

      if (
        category !== 'all' &&
        article.category !== category
      ) {
        return false;
      }

      const categoryLabel =
        this.categories.find(
          item => item.id === article.category
        )?.label || '';

      const searchableContent = [
        article.question,
        article.answer,
        categoryLabel
      ].join(' ').toLowerCase();

      return keywords.every(
        keyword => searchableContent.includes(keyword)
      );

    });

  });

  readonly totalArticles =
    this.articles.length;

  readonly visibleArticleCount = computed(
    () => this.filteredArticles().length
  );

  // =========================================
  // HELP CENTER NAVIGATION
  // =========================================

  openTopic(topic: 'account' | 'reports'): void {

    this.searchText.set('');

    this.selectedCategory.set('all');

    this.currentView.set(topic);

    // First account question expanded,
    // as shown in the Figma design.

    this.expandedArticleIds.set(
      topic === 'account'
        ? new Set(['create-account'])
        : new Set<string>()
    );

    this.scrollToTop();

  }

  backToHelpCenter(): void {

    this.currentView.set('home');

    this.searchText.set('');

    this.selectedCategory.set('all');

    this.expandedArticleIds.set(
      new Set<string>()
    );

    this.scrollToTop();

  }

  private scrollToTop(): void {

    if (typeof window !== 'undefined') {
      window.scrollTo({
        top: 0,
        behavior: 'auto'
      });
    }

  }

  // =========================================
  // SEARCH AND CATEGORY FILTERS
  // =========================================

  updateSearch(value: string): void {

    this.searchText.set(value);

  }

  selectCategory(category: HelpCategory): void {

    if (
      !this.categories.some(
        item => item.id === category
      )
    ) {
      return;
    }

    this.selectedCategory.set(category);

  }

  clearFilters(): void {

    this.searchText.set('');

    this.selectedCategory.set('all');

  }

  // =========================================
  // EXPAND OR COLLAPSE FAQ ANSWERS
  // =========================================

  toggleArticle(articleId: string): void {

    if (
      !this.articles.some(
        article => article.id === articleId
      )
    ) {
      return;
    }

    this.expandedArticleIds.update(current => {

      const updated = new Set(current);

      if (updated.has(articleId)) {

        updated.delete(articleId);

      } else {

        updated.add(articleId);

      }

      return updated;

    });

  }

  isArticleExpanded(articleId: string): boolean {

    return this.expandedArticleIds().has(articleId);

  }

}
