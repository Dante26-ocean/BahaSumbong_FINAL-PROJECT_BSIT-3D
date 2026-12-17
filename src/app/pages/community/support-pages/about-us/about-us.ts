
import {
  Component,
  inject
} from '@angular/core';

import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';

import { auth } from '../../../../firebase';

import {
  ResidentProfileService
} from '../../../../services/resident-profile.service';

// =========================================
// ABOUT US CARD STRUCTURE
// =========================================

interface AboutCard {
  title: string;
  description: string;
  icon: string;
}

// =========================================
// SYSTEM FEATURE STRUCTURE
// =========================================

interface SystemFeature {
  title: string;
  description: string;
  icon: string;
  route: string;
  routeLabel: string;
}

// =========================================
// USER ROLE STRUCTURE
// =========================================

interface SystemRole {
  title: string;
  description: string;
  icon: string;
}

@Component({
  selector: 'app-about-us',
  standalone: true,
  imports: [
    RouterLink,
    MatIconModule
  ],
  templateUrl: './about-us.html',
  styleUrl: './about-us.css',
})
export class AboutUs {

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
  // DESKTOP SIDEBAR
  // =========================================

  sidebarCollapsed = false;

  toggleSidebar(): void {

    this.sidebarCollapsed =
      !this.sidebarCollapsed;

  }

  // =========================================
  // SYSTEM INFORMATION
  // =========================================

  readonly systemName = 'BahaSumbong';

  readonly systemFullName =
    'BahaSumbong: A Flood-Prone Area & Drainage Mapping System';

  readonly systemDescription =
    'BahaSumbong is an academic demonstration web application ' +
    'designed to help community residents report flooding and ' +
    'drainage-related problems. It allows authorized administrators ' +
    'to review reports, monitor mapped locations, and update ' +
    'the status of submitted reports.';

  readonly systemObjective =
    'The main objective of BahaSumbong is to provide a ' +
    'centralized platform for community reporting and mapping ' +
    'of flood-prone locations and drainage concerns. ' +
    'The system helps organize submitted information so ' +
    'authorized personnel can identify reported areas ' +
    'that may require attention.';

  // =========================================
  // FIGMA ABOUT US CARDS
  // =========================================

  readonly aboutCards: AboutCard[] = [

    {
      title: 'Mission',
      description:
        'To provide a simple and reliable platform for ' +
        'reporting, mapping, and monitoring flood and ' +
        'drainage-related problems in the community.',
      icon: 'track_changes'
    },

    {
      title: 'Vision',
      description:
        'A safer and more resilient community through ' +
        'collaborative reporting and data-driven ' +
        'decision making.',
      icon: 'visibility'
    },

    {
      title: 'Our Team',
      description:
        'We are a group of dedicated BSIT students ' +
        'from USTP, committed to creating solutions ' +
        'that help our community be better prepared ' +
        'and more informed about flood and drainage concerns.',
      icon: 'groups'
    },

    {
      title: 'Our Goal',
      description:
        'To make it easier for everyone to report problems, ' +
        'track their status, and help build a safer and ' +
        'more flood-resilient community.',
      icon: 'lightbulb_outline'
    }

  ];

  // =========================================
  // EXISTING SYSTEM FEATURES
  // =========================================

  readonly features: SystemFeature[] = [

    {
      title: 'Community Reporting',
      description:
        'Approved residents can submit reports about ' +
        'flooding, clogged drainage, broken drains or gutters, ' +
        'overflowing water, and other drainage-related issues. ' +
        'Reports include a title, description, problem level, ' +
        'location, address, and supporting photos.',
      icon: 'description',
      route: '/community/create-report',
      routeLabel: 'Create Report'
    },

    {
      title: 'Interactive Community Map',
      description:
        'Residents can select locations on an interactive ' +
        'map and view their submitted reports with ' +
        'available geographic coordinates.',
      icon: 'map',
      route: '/community/map',
      routeLabel: 'Open Community Map'
    },

    {
      title: 'Report Status Tracking',
      description:
        'Residents can review their submitted reports ' +
        'and check whether the administrator has marked ' +
        'them as Pending, In Progress, Resolved, or Rejected.',
      icon: 'assignment',
      route: '/community/my-reports',
      routeLabel: 'View My Reports'
    },

    {
      title: 'Report Notifications',
      description:
        'Residents can view report status updates ' +
        'through the Notifications page.',
      icon: 'notifications',
      route: '/community/notifications',
      routeLabel: 'View Notifications'
    },

    {
      title: 'Help and Support',
      description:
        'Residents can find answers to common questions ' +
        'through the Help Center and use the Contact Us ' +
        'button to compose an email to the administrator ' +
        'through Gmail.',
      icon: 'help_outline',
      route: '/community/help-center',
      routeLabel: 'Open Help Center'
    }

  ];

  // =========================================
  // SYSTEM USER ROLES
  // =========================================

  readonly userRoles: SystemRole[] = [

    {
      title: 'Community Residents',
      description:
        'Residents sign in using Google, complete account ' +
        'verification, submit reports, select problem ' +
        'locations, and monitor their submitted reports.',
      icon: 'people'
    },

    {
      title: 'Community Administrators',
      description:
        'Authorized administrators review resident ' +
        'verification requests, examine community reports, ' +
        'monitor mapped report locations, update report ' +
        'statuses, and manage existing support requests.',
      icon: 'admin_panel_settings'
    }

  ];

  // =========================================
  // SYSTEM LIMITATIONS
  // =========================================

  readonly limitations: string[] = [

    'BahaSumbong does not predict future floods or typhoons.',

    'The system does not provide automatic flood warnings or emergency alerts.',

    'Submitted reports depend on information provided by residents and may require independent verification.',

    'The map displays submitted report locations and does not automatically determine whether an area is safe or dangerous.',

    'BahaSumbong is an academic demonstration system and is not an official disaster monitoring or emergency response service.',

    'The system does not replace professional inspections, local government assessments, or emergency response procedures.'

  ];

}
