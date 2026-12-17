
import {
  Component,
  NgZone
} from '@angular/core';

import {
  Router,
  RouterLink
} from '@angular/router';

import { MatIconModule } from '@angular/material/icon';

import { signOut } from 'firebase/auth';

import { auth } from '../../../firebase';

import {
  ResidentProfileService
} from '../../../services/resident-profile.service';

// ==========================================
// RESIDENT PROFILE DATA STRUCTURE
// ==========================================

export interface ResidentProfile {

  uid: string;
  displayName: string;
  email: string;
  photoURL: string | null;
  phoneNumber?: string | null;
  address: string;
  role: 'resident';
  verificationStatus: string;

}

@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [
    RouterLink,
    MatIconModule
  ],
  templateUrl: './profile.html',
  styleUrl: './profile.css',
})
export class Profile {

  // ==========================================
  // SIDEBAR STATE
  // ==========================================

  sidebarCollapsed = false;

  toggleSidebar(): void {

    this.sidebarCollapsed = !this.sidebarCollapsed;

  }

  // ==========================================
  // LOGOUT STATE
  // ==========================================

  isLoggingOut = false;

  logoutErrorMessage = '';

  constructor(

    private readonly ngZone: NgZone,

    private readonly router: Router,

    private readonly profileService:
      ResidentProfileService

  ) {}

  // ==========================================
  // CENTRALIZED RESIDENT PROFILE
  // ==========================================

  get residentProfile(): ResidentProfile | null {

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

  // ==========================================
  // CENTRALIZED LOADING STATE
  // ==========================================

  get isLoading(): boolean {

    return this.profileService.isLoading();

  }

  // ==========================================
  // CENTRALIZED ERROR STATE
  // ==========================================

  get errorMessage(): string {

    if (this.isLoading) {
      return '';
    }

    if (!this.residentProfile) {

      return (

        this.profileService.errorMessage() ||

        'Please sign in to view your profile.'

      );

    }

    return '';

  }

  // ==========================================
  // CUSTOM PROFILE PHOTO WARNING
  // ==========================================

  get photoLoadWarning(): string {

    return this.profileService.photoWarning();

  }

  // ==========================================
  // SIDEBAR ACCOUNT INFORMATION
  // ==========================================

  get accountName(): string {

    return (

      this.residentProfile?.displayName ||

      'Resident'

    );

  }

  get accountEmail(): string {

    return (

      this.residentProfile?.email ||

      ''

    );

  }

  get accountPhotoUrl(): string | null {

    return (

      this.residentProfile?.photoURL ||

      null

    );

  }

  // ==========================================
  // VERIFICATION STATUS LABEL
  // ==========================================

  get verificationStatusLabel(): string {

    switch (this.residentProfile?.verificationStatus) {

      case 'approved':
        return 'Approved';

      case 'pending':
        return 'Pending';

      case 'rejected':
        return 'Rejected';

      case 'not_submitted':
        return 'Not Submitted';

      default:
        return 'Unknown';

    }

  }

  // ==========================================
  // RETRY PROFILE LOADING
  // ==========================================

  refreshProfile(): void {

    if (this.isLoggingOut) {
      return;
    }

    // Reinitialize the shared profile service
    // if its initial loading operation failed.

    window.location.reload();

  }

  // ==========================================
  // LOG OUT RESIDENT
  // ==========================================

  async logout(): Promise<void> {

    if (this.isLoggingOut) {
      return;
    }

    this.isLoggingOut = true;

    this.logoutErrorMessage = '';

    try {

      // Terminate the Firebase authentication session.

      await signOut(auth);

      // The shared ResidentProfileService automatically
      // clears the previous resident's private information.

      // Return to the existing login page.

      await this.router.navigateByUrl(

        '/login',

        {
          replaceUrl: true
        }

      );

    } catch (error) {

      console.error(
        'Failed to sign out:',
        error
      );

      this.ngZone.run(() => {

        this.logoutErrorMessage =
          'Unable to complete logout. Please try again.';

      });

    } finally {

      this.ngZone.run(() => {

        this.isLoggingOut = false;

      });

    }

  }

}
