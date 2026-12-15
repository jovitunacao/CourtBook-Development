import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { User, Session } from '@supabase/supabase-js';
import {
  supabase,
  isSupabaseConfigured,
  fetchStaffMembershipLookup,
  fetchAuthenticatedStaffData,
  fetchFacilityReservations,
  cancelReservationViaRpc,
  approveBookingRequestViaRpc,
  declineBookingRequestViaRpc,
  updateFacilityConfirmationSettingsViaRpc,
  fetchPublicFacilitiesWithStatus,
  fetchPublicCourts,
  fetchFacilityFinancialSnapshot,
  addDaysToDateString,
  getTodayStringInTimezone,
  getLocalDateTimeUtcMs,
  StaffMembershipData,
  StaffLookupResult,
  SupabaseFacility,
  SupabaseCourt,
  SupabaseReservationRow,
  FacilityReservationsResult,
} from '../lib/supabaseClient';
import { FacilitySettings, FacilityFinancialSnapshot, Reservation } from '../types/booking';
import {
  AdjustEquipmentStockInput,
  CreateEquipmentItemInput,
  EquipmentCatalogSnapshot,
  EquipmentInventoryAuditEvent,
  FacilityEquipmentItem,
  UpdateEquipmentItemInput,
} from '../types/equipment';
import {
  adjustFacilityEquipmentStockViaRpc,
  createFacilityEquipmentItemViaRpc,
  fetchFacilityEquipmentSnapshot,
  setFacilityEquipmentActiveViaRpc,
  updateFacilityEquipmentItemViaRpc,
} from '../lib/equipmentService';
import { getAuthEmailRedirectUrl } from '../lib/appUrl';
import type {
  AccountCapabilities,
  DbNotificationRecord,
  NotificationAudience,
  PlayerProfile,
} from '../types/ecosystem';
import { fetchMyAccountCapabilities, fetchMyPlayerProfile } from '../lib/playerService';
import {
  NOTIFICATIONS_UPDATED_EVENT,
  fetchMyNotifications,
  markAllDbNotificationsRead,
  markDbNotificationRead,
  subscribeToUserNotifications,
} from '../lib/notificationsService';
import { isPlayerAccountsEnabled, isClubsEnabled } from '../lib/featureFlags';

export type OnboardingState = 'loading' | 'needs_onboarding' | 'ready' | 'error';

export interface DemoAccountProfile {
  email: string;
  role: 'owner' | 'admin' | 'staff';
  orgName: string;
  orgSlug: string;
  facilityName: string;
  facilitySlug: string;
  hourlyRate: number;
  sportType: string;
}

export const FICTIONAL_ACCOUNTS: Record<'user_a' | 'user_b', DemoAccountProfile> = {
  user_a: {
    email: 'user_a_pickleball@booksuite.demo',
    role: 'owner',
    orgName: 'Demo Pickleball Center',
    orgSlug: 'courtbook-test-pickleball-a',
    facilityName: 'Demo Pickleball Center',
    facilitySlug: 'courtbook-pickleball-test',
    hourlyRate: 350,
    sportType: 'Pickleball',
  },
  user_b: {
    email: 'user_b_badminton@booksuite.demo',
    role: 'owner',
    orgName: 'Demo Badminton Center',
    orgSlug: 'courtbook-test-badminton-b',
    facilityName: 'Demo Badminton Center',
    facilitySlug: 'courtbook-badminton-test',
    hourlyRate: 250,
    sportType: 'Badminton',
  },
};

interface SupabaseAuthContextType {
  isConfigured: boolean;
  isLoading: boolean;
  onboardingState: OnboardingState;
  membershipLookupError: string | null;
  user: User | null;
  session: Session | null;
  staffData: StaffMembershipData | null;
  isDemoSession: boolean;
  demoProfile: DemoAccountProfile | null;
  supabaseReservations: Reservation[];
  financialSnapshot: FacilityFinancialSnapshot | null;
  financialLoading: boolean;
  refreshFinancialData: () => Promise<void>;
  equipmentSnapshot: EquipmentCatalogSnapshot;
  equipmentLoading: boolean;
  refreshEquipmentCatalog: () => Promise<void>;
  createEquipmentItem: (input: Omit<CreateEquipmentItemInput, 'facilityId'>) => Promise<{ success: boolean; error?: string }>;
  updateEquipmentItem: (input: UpdateEquipmentItemInput) => Promise<{ success: boolean; error?: string }>;
  toggleEquipmentActive: (equipmentItemId: string, isActive: boolean) => Promise<{ success: boolean; error?: string }>;
  adjustEquipmentStock: (input: AdjustEquipmentStockInput) => Promise<{ success: boolean; error?: string }>;
  activePortalRole: 'owner' | 'admin' | 'staff';
  setDemoRolePreview: (role: 'owner' | 'staff') => void;
  isUsingSupabaseData: boolean;
  authError: string | null;
  isPasswordRecovery: boolean;
  signIn: (email: string, password: string) => Promise<{
    success: boolean;
    error?: string;
    capabilities?: AccountCapabilities | null;
    accountIntent?: 'partner' | 'player' | null;
  }>;
  signUp: (
    email: string,
    password: string,
    acceptanceMetadata?: {
      commissionAcceptedAt: string;
      commissionAgreementVersion: string;
    },
    accountIntent?: 'partner' | 'player'
  ) => Promise<{
    success: boolean;
    sessionCreated: boolean;
    needsEmailVerification?: boolean;
    error?: string;
    capabilities?: AccountCapabilities | null;
    accountIntent?: 'partner' | 'player';
  }>;
  accountCapabilities: AccountCapabilities | null;
  playerProfile: PlayerProfile | null;
  refreshPlayerProfile: () => Promise<AccountCapabilities | null>;
  adminDbNotifications: DbNotificationRecord[];
  adminDbUnreadCount: number;
  pendingClubRequestsCount: number;
  playerDbNotifications: DbNotificationRecord[];
  playerDbUnreadCount: number;
  refreshDbNotifications: () => Promise<void>;
  markDbNotifRead: (notificationId: string) => Promise<void>;
  markAllDbNotifsRead: (audience: NotificationAudience) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<{ success: boolean; error?: string }>;
  updatePassword: (newPassword: string) => Promise<{ success: boolean; error?: string }>;
  clearPasswordRecovery: () => void;
  signOut: () => Promise<void>;
  simulateDemoSignIn: (account: 'user_a' | 'user_b') => void;
  clearAuthError: () => void;
  refreshStaffData: () => Promise<void>;
  switchOrganization: (orgId: string) => Promise<void>;
  switchFacility: (facilityId: string) => Promise<void>;
  cancelStaffReservation: (id: string, reason?: string) => Promise<{ success: boolean; error?: string }>;
  approveStaffReservation: (id: string, notes?: string) => Promise<{ success: boolean; error?: string }>;
  declineStaffReservation: (id: string, reason?: string) => Promise<{ success: boolean; error?: string }>;
  updateConfirmationSettings: (mode: 'instant' | 'manual_approval', holdMinutes?: number) => Promise<{ success: boolean; error?: string }>;
  mappedFacilitySettings: FacilitySettings | null;
  publicFacilitySettings: FacilitySettings | null;
  publicFacilities: SupabaseFacility[];
  publicFacilitiesLoading: boolean;
  publicFacilitiesError: string | null;
  refreshPublicFacilities: () => Promise<void>;
  publicCourts: SupabaseCourt[];
  directoryCourts: SupabaseCourt[];
  publicCourtsLoading: boolean;
  activePublicFacility: SupabaseFacility | null;
  setActivePublicFacilityId: (facilityId: string) => Promise<void>;
}

const SupabaseAuthContext = createContext<SupabaseAuthContextType | undefined>(undefined);

function mapSupabaseRowsToReservations(
  rows: SupabaseReservationRow[],
  courts: SupabaseCourt[]
): Reservation[] {
  return rows.map((r) => {
    const court = courts.find((c) => c.id === r.court_id);
    return {
      id: r.id,
      referenceCode: r.reference_code,
      courtId: r.court_id,
      courtName: court ? court.name : 'Court',
      date: r.booking_date,
      timeSlotId: `${r.start_time}`,
      timeSlotLabel: r.time_slot_label || 'Reserved Slot',
      startTime: r.start_time,
      endTime: r.end_time,
      durationMinutes: Number(r.duration_minutes) || 60,
      customerName: r.customer_name,
      customerPhone: r.customer_phone || undefined,
      customerEmail: r.customer_email || undefined,
      price: Number(r.price),
      status: r.status,
      holdExpiresAt: r.hold_expires_at,
      reviewedAt: r.reviewed_at,
      reviewedBy: r.reviewed_by,
      reviewNotes: r.review_notes,
      createdAt: r.created_at,
    };
  });
}

function mapFacilityToSettings(
  facility: SupabaseFacility,
  courts: SupabaseCourt[]
): FacilitySettings {
  return {
    id: facility.id,
    slug: facility.slug,
    name: facility.name,
    tagline: facility.tagline || 'Professional Court Reservations',
    address: facility.address || 'Facility Grounds',
    currency: facility.currency || '₱',
    timezone: facility.timezone || 'Asia/Manila',
    bookingConfirmationMode: facility.booking_confirmation_mode || 'instant',
    holdDurationMinutes: facility.hold_duration_minutes || 30,
    openHour: facility.open_hour || 8,
    closeHour: facility.close_hour || 22,
    defaultHourlyRate: facility.default_hourly_rate || 350,
    courts: courts.map((c) => ({
      id: c.id,
      facilityId: c.facility_id || facility.id,
      name: c.name,
      sportType: c.sport_type,
      tag: c.tag || 'Standard Court',
      type: c.surface_type || 'Professional Surface',
      description: c.description || 'Regulation sports court.',
      hourlyRate: Number(c.hourly_rate),
      isEnabled: c.is_enabled,
    })),
  };
}

export const SupabaseAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isLoading, setIsLoading] = useState<boolean>(isSupabaseConfigured);
  const [onboardingState, setOnboardingState] = useState<OnboardingState>('ready');
  const [membershipLookupError, setMembershipLookupError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [staffData, setStaffData] = useState<StaffMembershipData | null>(null);
  const [isDemoSession, setIsDemoSession] = useState<boolean>(false);
  const [demoProfile, setDemoProfile] = useState<DemoAccountProfile | null>(null);
  const [demoRolePreview, setDemoRolePreviewState] = useState<'owner' | 'staff'>('owner');
  const [supabaseReservations, setSupabaseReservations] = useState<Reservation[]>([]);
  const [financialSnapshot, setFinancialSnapshot] = useState<FacilityFinancialSnapshot | null>(null);
  const [financialLoading, setFinancialLoading] = useState<boolean>(false);
  const [equipmentSnapshot, setEquipmentSnapshot] = useState<EquipmentCatalogSnapshot>({
    status: 'available',
    items: [],
    auditEvents: [],
    auditAccessible: true,
    errorMessage: null,
  });
  const [equipmentLoading, setEquipmentLoading] = useState<boolean>(false);
  const [demoEquipmentItems, setDemoEquipmentItems] = useState<FacilityEquipmentItem[]>([]);
  const [demoEquipmentAudit, setDemoEquipmentAudit] = useState<EquipmentInventoryAuditEvent[]>([]);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);
  const [accountCapabilities, setAccountCapabilities] = useState<AccountCapabilities | null>(null);
  const [playerProfile, setPlayerProfile] = useState<PlayerProfile | null>(null);
  const [adminDbNotifications, setAdminDbNotifications] = useState<DbNotificationRecord[]>([]);
  const [adminDbUnreadCount, setAdminDbUnreadCount] = useState<number>(0);
  const [pendingClubRequestsCount, setPendingClubRequestsCount] = useState<number>(0);
  const [playerDbNotifications, setPlayerDbNotifications] = useState<DbNotificationRecord[]>([]);
  const [playerDbUnreadCount, setPlayerDbUnreadCount] = useState<number>(0);

  // Public facilities for customers (never auto-selects first facility)
  const PUBLIC_FACILITY_STORAGE_KEY = 'courtbook_selected_public_facility_id';
  const [publicFacilities, setPublicFacilities] = useState<SupabaseFacility[]>([]);
  const [publicFacilitiesLoading, setPublicFacilitiesLoading] = useState<boolean>(isSupabaseConfigured);
  const [publicFacilitiesError, setPublicFacilitiesError] = useState<string | null>(null);
  const [publicCourts, setPublicCourts] = useState<SupabaseCourt[]>([]);
  const [directoryCourts, setDirectoryCourts] = useState<SupabaseCourt[]>([]);
  const [publicCourtsLoading, setPublicCourtsLoading] = useState<boolean>(false);
  const [activePublicFacilityId, setActivePublicFacilityId] = useState<string>('');
  const publicFacilityRequestRef = React.useRef<number>(0);

  const loadPublicData = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) {
      setPublicFacilitiesLoading(false);
      setPublicFacilitiesError(null);
      return;
    }

    setPublicFacilitiesLoading(true);
    setPublicFacilitiesError(null);
    try {
      const [facRes, allCourts] = await Promise.all([
        fetchPublicFacilitiesWithStatus(),
        fetchPublicCourts(),
      ]);

      if (facRes.error) {
        console.warn('Could not load public facilities:', facRes.error);
        setPublicFacilities([]);
        setDirectoryCourts([]);
        setPublicFacilitiesError('We could not load available court venues right now. Please try again shortly.');
        setPublicFacilitiesLoading(false);
        return;
      }

      const facs = facRes.data;
      setPublicFacilities(facs);
      setDirectoryCourts(allCourts);

      // Restore previously selected venue from sessionStorage if still active
      let savedId = '';
      try {
        savedId = sessionStorage.getItem(PUBLIC_FACILITY_STORAGE_KEY) || '';
      } catch {}

      if (savedId && facs.some((f) => f.id === savedId)) {
        const reqId = ++publicFacilityRequestRef.current;
        setActivePublicFacilityId(savedId);
        setPublicCourtsLoading(true);
        const courts = await fetchPublicCourts(savedId);
        if (publicFacilityRequestRef.current === reqId) {
          setPublicCourts(courts);
          setPublicCourtsLoading(false);
        }
      } else {
        if (savedId) {
          try {
            sessionStorage.removeItem(PUBLIC_FACILITY_STORAGE_KEY);
          } catch {}
        }
        setActivePublicFacilityId('');
        setPublicCourts([]);
      }
    } catch (err: any) {
      console.warn('Could not load public facilities:', err);
      setPublicFacilities([]);
      setPublicFacilitiesError('We could not load available court venues right now. Please try again shortly.');
    } finally {
      setPublicFacilitiesLoading(false);
    }
  }, []);

  // Load public facilities & directory courts on mount
  useEffect(() => {
    loadPublicData();
  }, [loadPublicData]);

  // When public facility changes, immediately clear stale courts and load only the selected facility's courts
  const handleSelectPublicFacility = useCallback(async (facilityId: string) => {
    const reqId = ++publicFacilityRequestRef.current;

    if (!facilityId) {
      setActivePublicFacilityId('');
      setPublicCourts([]);
      setPublicCourtsLoading(false);
      try {
        sessionStorage.removeItem(PUBLIC_FACILITY_STORAGE_KEY);
      } catch {}
      return;
    }

    setActivePublicFacilityId(facilityId);
    setPublicCourts([]);
    try {
      sessionStorage.setItem(PUBLIC_FACILITY_STORAGE_KEY, facilityId);
    } catch {}

    if (isSupabaseConfigured && supabase) {
      setPublicCourtsLoading(true);
      try {
        const courts = await fetchPublicCourts(facilityId);
        if (publicFacilityRequestRef.current === reqId) {
          setPublicCourts(courts);
        }
      } finally {
        if (publicFacilityRequestRef.current === reqId) {
          setPublicCourtsLoading(false);
        }
      }
    }
  }, []);

  const refreshDbNotifications = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase || !user || isDemoSession) {
      setAdminDbNotifications([]);
      setAdminDbUnreadCount(0);
      setPendingClubRequestsCount(0);
      setPlayerDbNotifications([]);
      setPlayerDbUnreadCount(0);
      return;
    }
    try {
      const [adminRes, playerRes] = await Promise.all([
        fetchMyNotifications('admin', 50),
        fetchMyNotifications('player', 50),
      ]);
      if (!adminRes.error) {
        setAdminDbNotifications(adminRes.notifications);
        setAdminDbUnreadCount(adminRes.unreadCount);
        setPendingClubRequestsCount(adminRes.pendingClubRequestsCount);
      }
      if (!playerRes.error) {
        setPlayerDbNotifications(playerRes.notifications);
        setPlayerDbUnreadCount(playerRes.unreadCount);
      }
    } catch {
      // Ignore gracefully when migration 015 is not yet applied
    }
  }, [user, isDemoSession]);

  const markDbNotifRead = useCallback(
    async (notificationId: string) => {
      const res = await markDbNotificationRead(notificationId);
      if (res.success) {
        await refreshDbNotifications();
      }
    },
    [refreshDbNotifications]
  );

  const markAllDbNotifsRead = useCallback(
    async (audience: NotificationAudience) => {
      const res = await markAllDbNotificationsRead(audience);
      if (res.success) {
        await refreshDbNotifications();
      }
    },
    [refreshDbNotifications]
  );

  useEffect(() => {
    void refreshDbNotifications();
    if (!isSupabaseConfigured || !user || isDemoSession) return;
    const unsubscribe = subscribeToUserNotifications(user.id, () => {
      void refreshDbNotifications();
    });
    const onFocus = () => void refreshDbNotifications();
    const onUpdated = () => void refreshDbNotifications();
    window.addEventListener('focus', onFocus);
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdated);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdated);
    };
  }, [user, isDemoSession, refreshDbNotifications]);

  const refreshPlayerProfile = useCallback(async (): Promise<AccountCapabilities | null> => {
    if (!isSupabaseConfigured || !supabase) return null;
    try {
      // Read capabilities even when flags are off so routing can identify the account type.
      const [caps, profile] = await Promise.all([
        fetchMyAccountCapabilities(),
        isPlayerAccountsEnabled() ? fetchMyPlayerProfile() : Promise.resolve(null),
      ]);
      setAccountCapabilities(caps);
      setPlayerProfile(profile);
      return caps;
    } catch {
      // Gracefully ignore when 011/012 migrations are not yet applied
      return null;
    }
  }, []);

  // Load real Supabase staff data for an authenticated user
  // Strictly complies with Requirement 7:
  // Determine needs_onboarding ONLY after successful authenticated membership lookup confirms the user has no organization membership (0 rows).
  // Never infer it solely from staffData === null (if query fails/errors, state must be 'error').
  const loadStaffDataForUser = useCallback(
    async (
      userId: string,
      preferredOrgId?: string,
      preferredFacilityId?: string
    ): Promise<AccountCapabilities | null> => {
      setOnboardingState('loading');
      setMembershipLookupError(null);
      // Wait for account capabilities before the login flow picks a landing page.
      const capabilities = await refreshPlayerProfile();
      try {
        const lookup = await fetchStaffMembershipLookup(userId, preferredOrgId, preferredFacilityId);

        if (lookup.error) {
          console.error('Membership lookup failed for user:', userId, lookup.error);
          setStaffData(null);
          setSupabaseReservations([]);
          setMembershipLookupError(lookup.error);
          setOnboardingState('error');
          return capabilities;
        }

        if (!lookup.hasMemberships || !lookup.data) {
          // Query succeeded with 0 memberships -> strictly confirmed needs_onboarding
          setStaffData(null);
          setSupabaseReservations([]);
          setMembershipLookupError(null);
          setOnboardingState('needs_onboarding');
          return capabilities;
        }

        // Requirement 7: Treat an organization with no facility or a facility with no courts as an incomplete
        // onboarding state (needs_onboarding), not an authentication failure or database error.
        if (!lookup.data.activeFacility || lookup.data.courts.length === 0) {
          setStaffData(lookup.data);
          setSupabaseReservations([]);
          setMembershipLookupError(null);
          setOnboardingState('needs_onboarding');
          return capabilities;
        }

        // Query reservations for active facility BEFORE declaring workspace ready
        const resResult = await fetchFacilityReservations(lookup.data.activeFacility.id);

        if (resResult.error) {
          console.error('Failed to load reservations for active facility:', resResult.error);
          setStaffData(lookup.data);
          setSupabaseReservations([]);
          setFinancialSnapshot(null);
          setMembershipLookupError(
            `Failed to load facility reservations: ${resResult.error}`
          );
          setOnboardingState('error');
          return capabilities;
        }

        // All required workspace data (organization, facility, courts, and reservations query)
        // successfully loaded without error -> set workspace ready!
        // Legitimate organizations with zero reservations (resResult.data is []) are preserved as valid, ready workspaces.
        setStaffData(lookup.data);
        setSupabaseReservations(mapSupabaseRowsToReservations(resResult.data, lookup.data.courts));
        setMembershipLookupError(null);
        setOnboardingState('ready');

        // Load strictly role-gated read-only financial snapshot (never blocks operational schedule access)
        if (lookup.data.activeOrganization) {
          setFinancialLoading(true);
          try {
            const snap = await fetchFacilityFinancialSnapshot(
              lookup.data.activeOrganization.id,
              lookup.data.activeFacility.id,
              lookup.data.activeRole
            );
            setFinancialSnapshot(snap);
          } finally {
            setFinancialLoading(false);
          }
        } else {
          setFinancialSnapshot(null);
        }

        // Load facility equipment catalog from Migration 006A foundation (non-blocking)
        setEquipmentLoading(true);
        try {
          const eqSnap = await fetchFacilityEquipmentSnapshot(
            lookup.data.activeFacility.id,
            lookup.data.activeRole
          );
          setEquipmentSnapshot(eqSnap);
        } finally {
          setEquipmentLoading(false);
        }
        return capabilities;
      } catch (err: any) {
        console.error('Failed to load staff data:', err);
        setStaffData(null);
        setSupabaseReservations([]);
        setFinancialSnapshot(null);
        setEquipmentSnapshot({
          status: 'error',
          items: [],
          auditEvents: [],
          auditAccessible: false,
          errorMessage: 'Workspace failed to load.',
        });
        setMembershipLookupError(err?.message || 'Failed to verify organization membership');
        setOnboardingState('error');
        return capabilities;
      }
    },
    [refreshPlayerProfile]
  );

  // Initialize and restore session from Supabase on mount
  useEffect(() => {
    let isMounted = true;

    async function initAuth() {
      if (!isSupabaseConfigured || !supabase) {
        if (isMounted) setIsLoading(false);
        return;
      }

      try {
        const { data: sessionData, error } = await supabase.auth.getSession();
        if (error) {
          console.warn('Error reading stored session:', error);
          if (isMounted) setOnboardingState('ready');
        } else if (sessionData?.session) {
          if (isMounted) {
            setSession(sessionData.session);
            setUser(sessionData.session.user);
            await loadStaffDataForUser(sessionData.session.user.id);
          }
        } else {
          if (isMounted) setOnboardingState('ready');
        }
      } catch (err) {
        console.error('Auth initialization error:', err);
        if (isMounted) setOnboardingState('ready');
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    initAuth();

    // Listen for auth state changes
    if (supabase) {
      const { data: authListener } = supabase.auth.onAuthStateChange(
        async (event, newSession) => {
          if (!isMounted) return;
          if (event === 'PASSWORD_RECOVERY') {
            setIsPasswordRecovery(true);
          }
          setSession(newSession);
          setUser(newSession?.user || null);

          if (newSession?.user) {
            setIsDemoSession(false);
            setDemoProfile(null);
            await loadStaffDataForUser(newSession.user.id);
          } else {
            setStaffData(null);
            setAccountCapabilities(null);
            setPlayerProfile(null);
            setSupabaseReservations([]);
            setFinancialSnapshot(null);
            setEquipmentSnapshot({
              status: 'available',
              items: [],
              auditEvents: [],
              auditAccessible: true,
              errorMessage: null,
            });
            setOnboardingState('ready');
            setMembershipLookupError(null);
          }
        }
      );

      return () => {
        isMounted = false;
        authListener?.subscription.unsubscribe();
      };
    } else {
      return () => {
        isMounted = false;
      };
    }
  }, [loadStaffDataForUser]);

  const isConnectionOrServiceFailure = (message?: string, status?: number): boolean => {
    if (status && status >= 500) return true;
    const msg = (message || '').toLowerCase();
    return (
      msg.includes('failed to fetch') ||
      msg.includes('fetch') ||
      msg.includes('network') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('unavailable') ||
      msg.includes('bad gateway') ||
      msg.includes('gateway') ||
      msg.includes('internal server error') ||
      msg.includes('econnrefused') ||
      msg.includes('service')
    );
  };

  // Real Supabase sign in - strictly uses credentials provided by user (never falls back to demo on live error)
  const signIn = async (
    email: string,
    password: string
  ): Promise<{
    success: boolean;
    error?: string;
    capabilities?: AccountCapabilities | null;
    accountIntent?: 'partner' | 'player' | null;
  }> => {
    setAuthError(null);
    if (!isSupabaseConfigured || !supabase) {
      const err = 'Sign-in is not available in this preview environment.';
      setAuthError(err);
      return { success: false, error: err };
    }

    setIsLoading(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        console.warn('Partner sign-in failed:', error.message);
        const lower = error.message.toLowerCase();
        let friendlyError = 'Invalid email or password. Please check your details and try again.';
        if (isConnectionOrServiceFailure(error.message, (error as any).status)) {
          friendlyError = "We're having trouble connecting right now. Please try again in a moment.";
        } else if (lower.includes('email not confirmed') || lower.includes('confirm')) {
          friendlyError = 'Please confirm your email address using the link we sent you before signing in.';
        } else if (lower.includes('too many') || lower.includes('rate') || (error as any).status === 429) {
          friendlyError = 'Too many sign-in attempts. Please wait a moment and try again.';
        }
        setAuthError(friendlyError);
        return { success: false, error: friendlyError };
      }

      let capabilities: AccountCapabilities | null = null;
      let accountIntent: 'partner' | 'player' | null = null;
      if (data.session && data.user) {
        setSession(data.session);
        setUser(data.user);
        setIsDemoSession(false);
        setDemoProfile(null);
        capabilities = await loadStaffDataForUser(data.user.id);
        const rawIntent = data.user.user_metadata?.account_intent;
        accountIntent = rawIntent === 'player' || rawIntent === 'partner' ? rawIntent : null;
      }

      return { success: true, capabilities, accountIntent };
    } catch (err: any) {
      console.error('Unexpected sign-in connection error:', err);
      const msg = "We're having trouble connecting right now. Please try again in a moment.";
      setAuthError(msg);
      return { success: false, error: msg };
    } finally {
      setIsLoading(false);
    }
  };

  // Real Supabase sign up for prospective court owners or players
  const signUp = async (
    email: string,
    password: string,
    acceptanceMetadata?: {
      commissionAcceptedAt: string;
      commissionAgreementVersion: string;
    },
    accountIntent: 'partner' | 'player' = 'partner'
  ): Promise<{
    success: boolean;
    sessionCreated: boolean;
    needsEmailVerification?: boolean;
    error?: string;
    capabilities?: AccountCapabilities | null;
    accountIntent?: 'partner' | 'player';
  }> => {
    setAuthError(null);
    if (!isSupabaseConfigured || !supabase) {
      const err = 'Account registration is not available in this preview environment.';
      setAuthError(err);
      return { success: false, sessionCreated: false, error: err };
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = 'Please enter a valid email address.';
      setAuthError(err);
      return { success: false, sessionCreated: false, error: err };
    }

    if (!password || password.length < 8) {
      const err = 'Password must be at least 8 characters long.';
      setAuthError(err);
      return { success: false, sessionCreated: false, error: err };
    }

    setIsLoading(true);
    try {
      const userDataMeta: Record<string, string> = { account_intent: accountIntent };
      if (acceptanceMetadata) {
        userDataMeta.commission_agreement_version = acceptanceMetadata.commissionAgreementVersion;
        userDataMeta.commission_agreement_accepted_at = acceptanceMetadata.commissionAcceptedAt;
      }

      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          emailRedirectTo: getAuthEmailRedirectUrl(accountIntent === 'player' ? '/player' : '/admin'),
          data: userDataMeta,
        },
      });

      const isDuplicateError = error && (
        error.message.toLowerCase().includes('already registered') ||
        error.message.toLowerCase().includes('already exists') ||
        error.message.toLowerCase().includes('user already has an account')
      );

      // GoTrue with user enumeration protection returns data.user with empty identities if already registered
      const identities = data?.user?.identities;
      const isDuplicateIdentity = identities && identities.length === 0;

      if (isDuplicateError || isDuplicateIdentity) {
        // Privacy-preserving: Do not disclose whether this email address is already registered.
        return {
          success: true,
          sessionCreated: false,
          needsEmailVerification: true,
        };
      }

      if (error) {
        console.warn('Partner registration failed:', error.message);
        const lower = error.message.toLowerCase();
        const friendlyError =
          lower.includes('password') && !isConnectionOrServiceFailure(error.message, (error as any).status)
            ? 'Please choose a stronger password with at least 8 characters.'
            : 'Account registration is temporarily unavailable. Please try again shortly.';
        setAuthError(friendlyError);
        return { success: false, sessionCreated: false, error: friendlyError };
      }

      if (data?.session && data.user) {
        // Active session created immediately (e.g., auto-confirm is enabled)
        setSession(data.session);
        setUser(data.user);
        setIsDemoSession(false);
        setDemoProfile(null);
        const capabilities = await loadStaffDataForUser(data.user.id);
        return {
          success: true,
          sessionCreated: true,
          needsEmailVerification: false,
          capabilities,
          accountIntent,
        };
      }

      // No active session: email confirmation required
      return { success: true, sessionCreated: false, needsEmailVerification: true };
    } catch (err: any) {
      console.error('Unexpected partner registration error:', err);
      const msg = 'Account registration is temporarily unavailable. Please try again shortly.';
      setAuthError(msg);
      return { success: false, sessionCreated: false, error: msg };
    } finally {
      setIsLoading(false);
    }
  };

  // Password reset email request
  const requestPasswordReset = async (
    email: string
  ): Promise<{ success: boolean; error?: string }> => {
    setAuthError(null);
    if (!isSupabaseConfigured || !supabase) {
      const err = 'Password recovery is not available in this preview environment.';
      setAuthError(err);
      return { success: false, error: err };
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = 'Please enter a valid email address.';
      setAuthError(err);
      return { success: false, error: err };
    }

    setIsLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: getAuthEmailRedirectUrl('/reset-password'),
      });

      if (error) {
        console.warn('Password reset request notice:', error.message);
        if (isConnectionOrServiceFailure(error.message, (error as any).status)) {
          const msg = "We're having trouble connecting right now. Please try again in a moment.";
          setAuthError(msg);
          return { success: false, error: msg };
        }
        if ((error as any).status === 429 || error.message.toLowerCase().includes('rate')) {
          const msg = 'Please wait a moment before requesting another reset email.';
          setAuthError(msg);
          return { success: false, error: msg };
        }
      }

      // Privacy-preserving: always report generic success unless service unavailable or rate limited
      return { success: true };
    } catch (err: any) {
      console.error('Password reset connection error:', err);
      const msg = "We're having trouble connecting right now. Please try again in a moment.";
      setAuthError(msg);
      return { success: false, error: msg };
    } finally {
      setIsLoading(false);
    }
  };

  // Complete password update for authenticated recovery session
  const updatePassword = async (
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> => {
    setAuthError(null);
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Password updates are not available in this preview environment.' };
    }
    if (!newPassword || newPassword.length < 8) {
      return { success: false, error: 'Password must be at least 8 characters long.' };
    }

    setIsLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        console.warn('Password update failed:', error.message);
        const friendly = isConnectionOrServiceFailure(error.message, (error as any).status)
          ? "We're having trouble connecting right now. Please try again in a moment."
          : 'Unable to update your password right now. Please request a fresh reset link and try again.';
        setAuthError(friendly);
        return { success: false, error: friendly };
      }
      setIsPasswordRecovery(false);
      return { success: true };
    } catch (err: any) {
      console.error('Unexpected password update error:', err);
      const msg = "We're having trouble connecting right now. Please try again in a moment.";
      setAuthError(msg);
      return { success: false, error: msg };
    } finally {
      setIsLoading(false);
    }
  };

  const clearPasswordRecovery = () => {
    setIsPasswordRecovery(false);
  };

  // Sign out (handles both real and demo sessions)
  const signOut = async () => {
    setIsLoading(true);
    try {
      if (supabase && session) {
        await supabase.auth.signOut();
      }
    } catch (err) {
      console.warn('Error during sign-out:', err);
    } finally {
      setUser(null);
      setSession(null);
      setStaffData(null);
      setAccountCapabilities(null);
      setPlayerProfile(null);
      setIsDemoSession(false);
      setDemoProfile(null);
      setDemoRolePreviewState('owner');
      setSupabaseReservations([]);
      setFinancialSnapshot(null);
      setDemoEquipmentItems([]);
      setDemoEquipmentAudit([]);
      setEquipmentSnapshot({
        status: 'available',
        items: [],
        auditEvents: [],
        auditAccessible: true,
        errorMessage: null,
      });
      setAuthError(null);
      setIsPasswordRecovery(false);
      setOnboardingState('ready');
      setMembershipLookupError(null);
      setIsLoading(false);
    }
  };

  // Demo simulation mode when Supabase is not connected - local state ONLY
  const simulateDemoSignIn = (account: 'user_a' | 'user_b') => {
    const profile = FICTIONAL_ACCOUNTS[account];
    setIsDemoSession(true);
    setDemoProfile(profile);
    setDemoRolePreviewState('owner');
    setUser(null);
    setSession(null);
    setStaffData(null);
    setAuthError(null);

    const todayManila = getTodayStringInTimezone('Asia/Manila');
    const tomorrowManila = addDaysToDateString(todayManila, 1);
    const yesterdayManila = addDaysToDateString(todayManila, -1);

    const isPickleball = account === 'user_a';
    const primaryCourtId = isPickleball ? 'court-a' : 'court-b';
    const primaryCourtName = isPickleball ? 'Court A' : 'Court B';
    const secondCourtId = isPickleball ? 'court-a2' : 'court-b2';
    const secondCourtName = isPickleball ? 'Court 2 · Championship' : 'Court 2 · Maple Pro';
    const thirdCourtId = isPickleball ? 'court-a3' : 'court-b3';
    const thirdCourtName = isPickleball ? 'Court 3 · Club Acrylic' : 'Court 3 · Training';

    const makeIso = (ymd: string, hour: number) =>
      new Date(getLocalDateTimeUtcMs(ymd, hour, 0, 'Asia/Manila')).toISOString();

    const sampleDemoReservations: Reservation[] = [
      {
        id: `demo-${account}-1`,
        referenceCode: isPickleball ? 'PKB-DEMO-01' : 'BDM-DEMO-01',
        courtId: primaryCourtId,
        courtName: primaryCourtName,
        date: todayManila,
        timeSlotId: '09:00-10:00',
        timeSlotLabel: '09:00 AM – 10:00 AM',
        startTime: makeIso(todayManila, 9),
        endTime: makeIso(todayManila, 10),
        durationMinutes: 60,
        customerName: isPickleball ? 'Sofia Chen' : 'Liam Gallagher',
        customerPhone: '+63 917 555 0192',
        price: profile.hourlyRate,
        status: 'confirmed',
        createdAt: new Date(Date.now() - 3600000 * 5).toISOString(),
      },
      {
        id: `demo-${account}-2`,
        referenceCode: isPickleball ? 'PKB-DEMO-02' : 'BDM-DEMO-02',
        courtId: secondCourtId,
        courtName: secondCourtName,
        date: todayManila,
        timeSlotId: '17:00-19:00',
        timeSlotLabel: '05:00 PM – 07:00 PM',
        startTime: makeIso(todayManila, 17),
        endTime: makeIso(todayManila, 19),
        durationMinutes: 120,
        customerName: isPickleball ? 'Marcus Reyes' : 'Hannah Cruz',
        customerPhone: '+63 918 555 0418',
        price: profile.hourlyRate * 2,
        status: 'confirmed',
        createdAt: new Date(Date.now() - 3600000 * 3).toISOString(),
      },
      {
        id: `demo-${account}-3`,
        referenceCode: isPickleball ? 'PKB-DEMO-03' : 'BDM-DEMO-03',
        courtId: primaryCourtId,
        courtName: primaryCourtName,
        date: todayManila,
        timeSlotId: '19:00-20:00',
        timeSlotLabel: '07:00 PM – 08:00 PM',
        startTime: makeIso(todayManila, 19),
        endTime: makeIso(todayManila, 20),
        durationMinutes: 60,
        customerName: isPickleball ? 'Daniel Tan' : 'Chloe Villanueva',
        customerPhone: '+63 927 555 0731',
        price: profile.hourlyRate,
        status: 'pending',
        holdExpiresAt: new Date(Date.now() + 24 * 60000).toISOString(),
        createdAt: new Date(Date.now() - 6 * 60000).toISOString(),
      },
      {
        id: `demo-${account}-4`,
        referenceCode: isPickleball ? 'PKB-DEMO-04' : 'BDM-DEMO-04',
        courtId: thirdCourtId,
        courtName: thirdCourtName,
        date: yesterdayManila,
        timeSlotId: '18:00-20:00',
        timeSlotLabel: '06:00 PM – 08:00 PM',
        startTime: makeIso(yesterdayManila, 18),
        endTime: makeIso(yesterdayManila, 20),
        durationMinutes: 120,
        customerName: isPickleball ? 'Coach Andrea Lim' : 'Kevin Ong',
        customerPhone: '+63 917 555 0894',
        price: profile.hourlyRate * 2,
        status: 'completed',
        createdAt: new Date(Date.now() - 3600000 * 26).toISOString(),
      },
      {
        id: `demo-${account}-5`,
        referenceCode: isPickleball ? 'PKB-DEMO-05' : 'BDM-DEMO-05',
        courtId: secondCourtId,
        courtName: secondCourtName,
        date: tomorrowManila,
        timeSlotId: '10:00-11:00',
        timeSlotLabel: '10:00 AM – 11:00 AM',
        startTime: makeIso(tomorrowManila, 10),
        endTime: makeIso(tomorrowManila, 11),
        durationMinutes: 60,
        customerName: isPickleball ? 'Bea Mendoza' : 'Rafael Santos',
        customerPhone: '+63 920 555 0249',
        price: profile.hourlyRate,
        status: 'confirmed',
        createdAt: new Date(Date.now() - 3600000 * 1).toISOString(),
      },
      {
        id: `demo-${account}-6`,
        referenceCode: isPickleball ? 'PKB-DEMO-06' : 'BDM-DEMO-06',
        courtId: thirdCourtId,
        courtName: thirdCourtName,
        date: todayManila,
        timeSlotId: '14:00-15:00',
        timeSlotLabel: '02:00 PM – 03:00 PM',
        startTime: makeIso(todayManila, 14),
        endTime: makeIso(todayManila, 15),
        durationMinutes: 60,
        customerName: 'Samira Navarro',
        customerPhone: '+63 919 555 0662',
        price: profile.hourlyRate,
        status: 'cancelled',
        createdAt: new Date(Date.now() - 3600000 * 8).toISOString(),
      },
    ];
    setSupabaseReservations(sampleDemoReservations);
    setFinancialSnapshot({
      isAuthorized: true,
      role: 'owner',
      source: 'preview',
      balances: null,
      reconciliation: null,
      payments: [],
      transactions: [],
      error: null,
      fetchedAt: new Date().toISOString(),
    });

    const demoFacId = isPickleball ? 'demo-facility-pickleball' : 'demo-facility-badminton';
    const demoOrgId = isPickleball ? 'demo-org-pickleball' : 'demo-org-badminton';
    const nowIso = new Date().toISOString();
    const earlierIso = new Date(Date.now() - 86400000 * 2).toISOString();

    const seedItems: FacilityEquipmentItem[] = isPickleball
      ? [
          {
            id: 'eq-demo-pkb-1',
            organizationId: demoOrgId,
            facilityId: demoFacId,
            name: 'Pro Carbon Pickleball Paddle',
            description: 'T700 raw carbon fiber face paddle with cushioned octagonal grip.',
            itemType: 'rental',
            pricingMode: 'per_booking',
            unitPrice: 120,
            currency: 'PHP',
            totalQuantity: 10,
            usableQuantity: 8,
            maintenanceQuantity: 2,
            lostOrRetiredQuantity: 0,
            maxPerBooking: 4,
            sportTypes: ['Pickleball'],
            restrictToCourts: true,
            eligibleCourtIds: [primaryCourtId, secondCourtId],
            imagePath: null,
            categoryKey: 'pickleball_paddle',
            isActive: true,
            displayOrder: 1,
            createdAt: earlierIso,
            updatedAt: nowIso,
          },
          {
            id: 'eq-demo-pkb-2',
            organizationId: demoOrgId,
            facilityId: demoFacId,
            name: 'Outdoor Competition Pickleball (Pack of 3)',
            description: '40-hole rotationally molded outdoor tournament balls.',
            itemType: 'consumable',
            pricingMode: 'per_unit',
            unitPrice: 180,
            currency: 'PHP',
            totalQuantity: 24,
            usableQuantity: 24,
            maintenanceQuantity: 0,
            lostOrRetiredQuantity: 0,
            maxPerBooking: 5,
            sportTypes: ['Pickleball'],
            restrictToCourts: false,
            eligibleCourtIds: [],
            imagePath: null,
            categoryKey: 'pickleball_ball',
            isActive: true,
            displayOrder: 2,
            createdAt: earlierIso,
            updatedAt: nowIso,
          },
          {
            id: 'eq-demo-pkb-3',
            organizationId: demoOrgId,
            facilityId: demoFacId,
            name: 'Microfiber Cooling Court Towel',
            description: 'Freshly laundered high-absorption courtside towel.',
            itemType: 'rental',
            pricingMode: 'per_booking',
            unitPrice: 50,
            currency: 'PHP',
            totalQuantity: 18,
            usableQuantity: 16,
            maintenanceQuantity: 2,
            lostOrRetiredQuantity: 0,
            maxPerBooking: 6,
            sportTypes: ['Pickleball'],
            restrictToCourts: false,
            eligibleCourtIds: [],
            imagePath: null,
            categoryKey: 'sports_towel',
            isActive: true,
            displayOrder: 3,
            createdAt: earlierIso,
            updatedAt: nowIso,
          },
        ]
      : [
          {
            id: 'eq-demo-bdm-1',
            organizationId: demoOrgId,
            facilityId: demoFacId,
            name: 'Graphite Pro Badminton Racket',
            description: 'Lightweight 4U carbon graphite frame strung at 24 lbs.',
            itemType: 'rental',
            pricingMode: 'per_hour',
            unitPrice: 100,
            currency: 'PHP',
            totalQuantity: 12,
            usableQuantity: 10,
            maintenanceQuantity: 1,
            lostOrRetiredQuantity: 1,
            maxPerBooking: 4,
            sportTypes: ['Badminton'],
            restrictToCourts: false,
            eligibleCourtIds: [],
            imagePath: null,
            categoryKey: 'badminton_racket',
            isActive: true,
            displayOrder: 1,
            createdAt: earlierIso,
            updatedAt: nowIso,
          },
          {
            id: 'eq-demo-bdm-2',
            organizationId: demoOrgId,
            facilityId: demoFacId,
            name: 'Tournament Feather Shuttlecock Tube (12s)',
            description: 'Speed 77 goose feather shuttlecocks for match play.',
            itemType: 'consumable',
            pricingMode: 'per_unit',
            unitPrice: 650,
            currency: 'PHP',
            totalQuantity: 20,
            usableQuantity: 20,
            maintenanceQuantity: 0,
            lostOrRetiredQuantity: 0,
            maxPerBooking: 4,
            sportTypes: ['Badminton'],
            restrictToCourts: false,
            eligibleCourtIds: [],
            imagePath: null,
            categoryKey: 'badminton_shuttlecock',
            isActive: true,
            displayOrder: 2,
            createdAt: earlierIso,
            updatedAt: nowIso,
          },
        ];

    const seedAudit: EquipmentInventoryAuditEvent[] = seedItems.map((it, idx) => ({
      id: `eq-audit-init-${idx + 1}`,
      equipmentItemId: it.id,
      organizationId: it.organizationId,
      facilityId: it.facilityId,
      eventType: 'initial_stock',
      usableDelta: it.usableQuantity,
      maintenanceDelta: it.maintenanceQuantity,
      lostOrRetiredDelta: it.lostOrRetiredQuantity,
      totalDelta: it.totalQuantity,
      usableBefore: 0,
      usableAfter: it.usableQuantity,
      maintenanceBefore: 0,
      maintenanceAfter: it.maintenanceQuantity,
      lostOrRetiredBefore: 0,
      lostOrRetiredAfter: it.lostOrRetiredQuantity,
      totalBefore: 0,
      totalAfter: it.totalQuantity,
      reason: 'Initial catalog opening stock balance',
      createdByUserId: 'demo-owner',
      createdByLabel: 'Facility Owner (Preview)',
      createdAt: earlierIso,
    }));

    setDemoEquipmentItems(seedItems);
    setDemoEquipmentAudit(seedAudit);
  };

  const setDemoRolePreview = (role: 'owner' | 'staff') => {
    if (!isDemoSession) return;
    setDemoRolePreviewState(role);
    setFinancialSnapshot((prev) => ({
      isAuthorized: role === 'owner',
      role,
      source: role === 'owner' ? 'preview' : 'restricted',
      balances: null,
      reconciliation: null,
      payments: [],
      transactions: [],
      error: null,
      fetchedAt: prev?.fetchedAt || new Date().toISOString(),
    }));
  };

  const refreshFinancialData = async () => {
    if (user && staffData?.activeOrganization && staffData?.activeFacility) {
      setFinancialLoading(true);
      try {
        const snap = await fetchFacilityFinancialSnapshot(
          staffData.activeOrganization.id,
          staffData.activeFacility.id,
          staffData.activeRole
        );
        setFinancialSnapshot(snap);
      } finally {
        setFinancialLoading(false);
      }
    }
  };

  const refreshEquipmentCatalog = async () => {
    if (user && staffData?.activeFacility) {
      setEquipmentLoading(true);
      try {
        const eqSnap = await fetchFacilityEquipmentSnapshot(
          staffData.activeFacility.id,
          staffData.activeRole
        );
        setEquipmentSnapshot(eqSnap);
      } finally {
        setEquipmentLoading(false);
      }
    }
  };

  const createEquipmentItem = async (
    input: Omit<CreateEquipmentItemInput, 'facilityId'>
  ): Promise<{ success: boolean; error?: string }> => {
    const roleNow = staffData?.activeRole || (isDemoSession ? demoRolePreview : 'staff');
    if (roleNow !== 'owner' && roleNow !== 'admin') {
      return { success: false, error: 'Only facility owners or administrators can add equipment items.' };
    }

    if (isDemoSession) {
      if (!input.name.trim()) return { success: false, error: 'Equipment name is required.' };
      if (!Number.isFinite(input.unitPrice) || input.unitPrice <= 0) {
        return { success: false, error: 'Unit price must be greater than ₱0.00.' };
      }
      if (input.itemType === 'consumable' && input.pricingMode !== 'per_unit') {
        return { success: false, error: 'Consumable items must use Per Unit pricing.' };
      }
      if (input.itemType === 'rental' && input.pricingMode === 'per_unit') {
        return { success: false, error: 'Rental items must use Per Hour or Per Booking pricing.' };
      }
      if (input.restrictToCourts && input.eligibleCourtIds.length === 0) {
        return { success: false, error: 'Select at least one eligible court when court restriction is enabled.' };
      }
      const usable = Math.max(0, Math.floor(input.usableQuantity));
      const maint = input.itemType === 'consumable' ? 0 : Math.max(0, Math.floor(input.maintenanceQuantity || 0));
      const total = usable + maint;
      const nowIso = new Date().toISOString();
      const facId = demoProfile?.facilitySlug || 'demo-facility';
      const orgId = demoProfile?.orgSlug || 'demo-org';
      const newId = `eq-demo-${Date.now()}`;
      const newItem: FacilityEquipmentItem = {
        id: newId,
        organizationId: orgId,
        facilityId: facId,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        itemType: input.itemType,
        pricingMode: input.pricingMode,
        unitPrice: Number(input.unitPrice),
        currency: 'PHP',
        totalQuantity: total,
        usableQuantity: usable,
        maintenanceQuantity: maint,
        lostOrRetiredQuantity: 0,
        maxPerBooking: Math.max(1, Math.min(100, Math.floor(input.maxPerBooking))),
        sportTypes: input.sportTypes,
        restrictToCourts: input.restrictToCourts,
        eligibleCourtIds: input.restrictToCourts ? input.eligibleCourtIds : [],
        imagePath: null,
        categoryKey: input.categoryKey,
        isActive: true,
        displayOrder: demoEquipmentItems.length + 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setDemoEquipmentItems((prev) => [...prev, newItem]);
      setDemoEquipmentAudit((prev) => [
        {
          id: `eq-audit-${Date.now()}`,
          equipmentItemId: newId,
          organizationId: orgId,
          facilityId: facId,
          eventType: 'initial_stock',
          usableDelta: usable,
          maintenanceDelta: maint,
          lostOrRetiredDelta: 0,
          totalDelta: total,
          usableBefore: 0,
          usableAfter: usable,
          maintenanceBefore: 0,
          maintenanceAfter: maint,
          lostOrRetiredBefore: 0,
          lostOrRetiredAfter: 0,
          totalBefore: 0,
          totalAfter: total,
          reason: input.reason?.trim() || 'Initial catalog entry via Owner Portal',
          createdByUserId: 'demo-owner',
          createdByLabel: 'Facility Owner (Preview)',
          createdAt: nowIso,
        },
        ...prev,
      ]);
      return { success: true };
    }

    if (!staffData?.activeFacility) {
      return { success: false, error: 'Active facility unavailable.' };
    }

    const res = await createFacilityEquipmentItemViaRpc({
      ...input,
      facilityId: staffData.activeFacility.id,
    });
    if (res.success) {
      await refreshEquipmentCatalog();
    }
    return { success: res.success, error: res.error };
  };

  const updateEquipmentItem = async (
    input: UpdateEquipmentItemInput
  ): Promise<{ success: boolean; error?: string }> => {
    const roleNow = staffData?.activeRole || (isDemoSession ? demoRolePreview : 'staff');
    if (roleNow !== 'owner' && roleNow !== 'admin') {
      return { success: false, error: 'Only facility owners or administrators can update equipment details.' };
    }

    if (isDemoSession) {
      const target = demoEquipmentItems.find((i) => i.id === input.equipmentItemId);
      if (!target) return { success: false, error: 'Equipment item not found.' };
      if (!input.name.trim()) return { success: false, error: 'Equipment name is required.' };
      if (!Number.isFinite(input.unitPrice) || input.unitPrice <= 0) {
        return { success: false, error: 'Unit price must be greater than ₱0.00.' };
      }
      if (target.itemType === 'consumable' && input.pricingMode !== 'per_unit') {
        return { success: false, error: 'Consumable items must use Per Unit pricing.' };
      }
      if (target.itemType === 'rental' && input.pricingMode === 'per_unit') {
        return { success: false, error: 'Rental items must use Per Hour or Per Booking pricing.' };
      }
      if (input.restrictToCourts && input.eligibleCourtIds.length === 0) {
        return { success: false, error: 'Select at least one eligible court when court restriction is enabled.' };
      }
      const nowIso = new Date().toISOString();
      setDemoEquipmentItems((prev) =>
        prev.map((item) =>
          item.id === input.equipmentItemId
            ? {
                ...item,
                name: input.name.trim(),
                description: input.description?.trim() || null,
                pricingMode: input.pricingMode,
                unitPrice: Number(input.unitPrice),
                maxPerBooking: Math.max(1, Math.min(100, Math.floor(input.maxPerBooking))),
                sportTypes: input.sportTypes,
                restrictToCourts: input.restrictToCourts,
                eligibleCourtIds: input.restrictToCourts ? input.eligibleCourtIds : [],
                categoryKey: input.categoryKey,
                updatedAt: nowIso,
              }
            : item
        )
      );
      setDemoEquipmentAudit((prev) => [
        {
          id: `eq-audit-${Date.now()}`,
          equipmentItemId: target.id,
          organizationId: target.organizationId,
          facilityId: target.facilityId,
          eventType: 'details_updated',
          usableDelta: 0,
          maintenanceDelta: 0,
          lostOrRetiredDelta: 0,
          totalDelta: 0,
          usableBefore: target.usableQuantity,
          usableAfter: target.usableQuantity,
          maintenanceBefore: target.maintenanceQuantity,
          maintenanceAfter: target.maintenanceQuantity,
          lostOrRetiredBefore: target.lostOrRetiredQuantity,
          lostOrRetiredAfter: target.lostOrRetiredQuantity,
          totalBefore: target.totalQuantity,
          totalAfter: target.totalQuantity,
          reason: `Updated equipment details (${input.name.trim()})`,
          createdByUserId: 'demo-owner',
          createdByLabel: 'Facility Owner (Preview)',
          createdAt: nowIso,
        },
        ...prev,
      ]);
      return { success: true };
    }

    if (!staffData?.activeFacility) {
      return { success: false, error: 'Active facility unavailable.' };
    }
    const res = await updateFacilityEquipmentItemViaRpc(staffData.activeFacility.id, input);
    if (res.success) {
      await refreshEquipmentCatalog();
    }
    return res;
  };

  const toggleEquipmentActive = async (
    equipmentItemId: string,
    isActive: boolean
  ): Promise<{ success: boolean; error?: string }> => {
    const roleNow = staffData?.activeRole || (isDemoSession ? demoRolePreview : 'staff');
    if (roleNow !== 'owner' && roleNow !== 'admin') {
      return { success: false, error: 'Only facility owners or administrators can change item activation.' };
    }

    if (isDemoSession) {
      const target = demoEquipmentItems.find((i) => i.id === equipmentItemId);
      if (!target) return { success: false, error: 'Equipment item not found.' };
      const nowIso = new Date().toISOString();
      setDemoEquipmentItems((prev) =>
        prev.map((i) => (i.id === equipmentItemId ? { ...i, isActive, updatedAt: nowIso } : i))
      );
      setDemoEquipmentAudit((prev) => [
        {
          id: `eq-audit-${Date.now()}`,
          equipmentItemId: target.id,
          organizationId: target.organizationId,
          facilityId: target.facilityId,
          eventType: isActive ? 'catalog_reactivated' : 'catalog_deactivated',
          usableDelta: 0,
          maintenanceDelta: 0,
          lostOrRetiredDelta: 0,
          totalDelta: 0,
          usableBefore: target.usableQuantity,
          usableAfter: target.usableQuantity,
          maintenanceBefore: target.maintenanceQuantity,
          maintenanceAfter: target.maintenanceQuantity,
          lostOrRetiredBefore: target.lostOrRetiredQuantity,
          lostOrRetiredAfter: target.lostOrRetiredQuantity,
          totalBefore: target.totalQuantity,
          totalAfter: target.totalQuantity,
          reason: isActive ? 'Item reactivated in catalog' : 'Item deactivated from catalog',
          createdByUserId: 'demo-owner',
          createdByLabel: 'Facility Owner (Preview)',
          createdAt: nowIso,
        },
        ...prev,
      ]);
      return { success: true };
    }

    const res = await setFacilityEquipmentActiveViaRpc(equipmentItemId, isActive);
    if (res.success) {
      await refreshEquipmentCatalog();
    }
    return res;
  };

  const adjustEquipmentStock = async (
    input: AdjustEquipmentStockInput
  ): Promise<{ success: boolean; error?: string }> => {
    const roleNow = staffData?.activeRole || (isDemoSession ? demoRolePreview : 'staff');
    if (roleNow !== 'owner' && roleNow !== 'admin') {
      return { success: false, error: 'Only facility owners or administrators can adjust physical stock.' };
    }

    if (isDemoSession) {
      const target = demoEquipmentItems.find((i) => i.id === input.equipmentItemId);
      if (!target) return { success: false, error: 'Equipment item not found.' };
      const qty = Math.floor(input.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        return { success: false, error: 'Quantity must be a positive whole number.' };
      }
      if (input.reason.trim().length < 3) {
        return { success: false, error: 'Please provide a descriptive reason (at least 3 characters).' };
      }
      if (
        target.itemType === 'consumable' &&
        (input.adjustmentType === 'maintenance_in' ||
          input.adjustmentType === 'maintenance_out' ||
          input.fromMaintenance)
      ) {
        return { success: false, error: 'Consumable items do not support maintenance inventory movements.' };
      }

      let uDelta = 0;
      let mDelta = 0;
      let lrDelta = 0;
      let tDelta = 0;

      switch (input.adjustmentType) {
        case 'stock_addition':
          uDelta = qty;
          tDelta = qty;
          break;
        case 'maintenance_in':
          uDelta = -qty;
          mDelta = qty;
          break;
        case 'maintenance_out':
          uDelta = qty;
          mDelta = -qty;
          break;
        case 'damaged_writeoff':
        case 'lost_writeoff':
        case 'retired':
          if (input.fromMaintenance) {
            mDelta = -qty;
          } else {
            uDelta = -qty;
          }
          lrDelta = qty;
          break;
        case 'reconciliation_adjustment':
          if (input.fromMaintenance) {
            mDelta = -qty;
          } else {
            uDelta = -qty;
          }
          lrDelta = qty;
          break;
      }

      const uAfter = target.usableQuantity + uDelta;
      const mAfter = target.maintenanceQuantity + mDelta;
      const lrAfter = target.lostOrRetiredQuantity + lrDelta;
      const tAfter = target.totalQuantity + tDelta;

      if (uAfter < 0 || mAfter < 0 || lrAfter < 0 || tAfter < 0) {
        return {
          success: false,
          error: 'This adjustment would reduce usable or maintenance stock below zero.',
        };
      }

      const nowIso = new Date().toISOString();
      setDemoEquipmentItems((prev) =>
        prev.map((it) =>
          it.id === target.id
            ? {
                ...it,
                usableQuantity: uAfter,
                maintenanceQuantity: mAfter,
                lostOrRetiredQuantity: lrAfter,
                totalQuantity: tAfter,
                updatedAt: nowIso,
              }
            : it
        )
      );
      setDemoEquipmentAudit((prev) => [
        {
          id: `eq-audit-${Date.now()}`,
          equipmentItemId: target.id,
          organizationId: target.organizationId,
          facilityId: target.facilityId,
          eventType: input.adjustmentType,
          usableDelta: uDelta,
          maintenanceDelta: mDelta,
          lostOrRetiredDelta: lrDelta,
          totalDelta: tDelta,
          usableBefore: target.usableQuantity,
          usableAfter: uAfter,
          maintenanceBefore: target.maintenanceQuantity,
          maintenanceAfter: mAfter,
          lostOrRetiredBefore: target.lostOrRetiredQuantity,
          lostOrRetiredAfter: lrAfter,
          totalBefore: target.totalQuantity,
          totalAfter: tAfter,
          reason: input.reason.trim(),
          createdByUserId: 'demo-owner',
          createdByLabel: 'Facility Owner (Preview)',
          createdAt: nowIso,
        },
        ...prev,
      ]);
      return { success: true };
    }

    const res = await adjustFacilityEquipmentStockViaRpc(input);
    if (res.success) {
      await refreshEquipmentCatalog();
    }
    return res;
  };

  const clearAuthError = () => {
    setAuthError(null);
  };

  const refreshStaffData = async () => {
    if (user) {
      setIsLoading(true);
      await loadStaffDataForUser(
        user.id,
        staffData?.activeOrganization?.id,
        staffData?.activeFacility?.id
      );
      setIsLoading(false);
    }
  };

  // Support switching organization for multi-org staff members
  const switchOrganization = async (orgId: string) => {
    if (user) {
      setIsLoading(true);
      await loadStaffDataForUser(user.id, orgId);
      setIsLoading(false);
    }
  };

  // Support switching facility for multi-facility organizations
  const switchFacility = async (facilityId: string) => {
    if (user && staffData?.activeOrganization) {
      setIsLoading(true);
      await loadStaffDataForUser(user.id, staffData.activeOrganization.id, facilityId);
      setIsLoading(false);
    }
  };

  const cancelStaffReservation = async (
    id: string,
    reason: string = 'Staff cancellation'
  ): Promise<{ success: boolean; error?: string }> => {
    if (isDemoSession) {
      // In demo simulation mode, update local state only
      setSupabaseReservations((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status: 'cancelled' } : r))
      );
      return { success: true };
    }

    if (!supabase || !staffData?.activeFacility) {
      return { success: false, error: 'Not authenticated with Supabase.' };
    }

    const res = await cancelReservationViaRpc(id, reason);
    if (res.success) {
      // Refresh reservations for the active facility
      const freshResult = await fetchFacilityReservations(staffData.activeFacility.id);
      if (!freshResult.error) {
        setSupabaseReservations(mapSupabaseRowsToReservations(freshResult.data, staffData.courts));
      }
    }
    return res;
  };

  const approveStaffReservation = async (
    id: string,
    notes?: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (isDemoSession) {
      setSupabaseReservations((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status: 'confirmed', reviewNotes: notes } : r))
      );
      return { success: true };
    }

    if (!supabase || !staffData?.activeFacility) {
      return { success: false, error: 'Not authenticated with Supabase.' };
    }

    const res = await approveBookingRequestViaRpc(id, notes);
    if (res.success) {
      const freshResult = await fetchFacilityReservations(staffData.activeFacility.id);
      if (!freshResult.error) {
        setSupabaseReservations(mapSupabaseRowsToReservations(freshResult.data, staffData.courts));
      }
    }
    return res;
  };

  const declineStaffReservation = async (
    id: string,
    reason?: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (isDemoSession) {
      setSupabaseReservations((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status: 'declined', reviewNotes: reason } : r))
      );
      return { success: true };
    }

    if (!supabase || !staffData?.activeFacility) {
      return { success: false, error: 'Not authenticated with Supabase.' };
    }

    const res = await declineBookingRequestViaRpc(id, reason);
    if (res.success) {
      const freshResult = await fetchFacilityReservations(staffData.activeFacility.id);
      if (!freshResult.error) {
        setSupabaseReservations(mapSupabaseRowsToReservations(freshResult.data, staffData.courts));
      }
    }
    return res;
  };

  const updateConfirmationSettings = async (
    mode: 'instant' | 'manual_approval',
    holdMinutes: number = 30
  ): Promise<{ success: boolean; error?: string }> => {
    if (isDemoSession) {
      return { success: true };
    }

    if (!supabase || !staffData?.activeFacility) {
      return { success: false, error: 'Not authenticated with Supabase.' };
    }

    const res = await updateFacilityConfirmationSettingsViaRpc(
      staffData.activeFacility.id,
      mode,
      holdMinutes
    );

    if (res.success) {
      await refreshStaffData();
    }
    return res;
  };

  const activePublicFacility =
    publicFacilities.find((f) => f.id === activePublicFacilityId) || null;

  // Filter public courts strictly for active public facility (never fall back to other facilities)
  const activePublicCourts = activePublicFacility
    ? publicCourts.filter((c) => c.facility_id === activePublicFacility.id)
    : [];

  const publicFacilitySettings: FacilitySettings | null = useMemo(() => {
    if (!activePublicFacility) return null;
    return mapFacilityToSettings(activePublicFacility, activePublicCourts);
  }, [activePublicFacility, activePublicCourts]);

  // Derive mapped facility settings if available:
  // 1. Staff authenticated active facility
  // 2. If authenticated without organization (needs_onboarding), do NOT fall back to Tenant A
  // 3. Live active public facility (from Supabase BookSuite database) for visitors
  // 4. Demo profile if in simulation
  const mappedFacilitySettings: FacilitySettings | null = useMemo(() => {
    if (staffData?.activeFacility) {
      return mapFacilityToSettings(staffData.activeFacility, staffData.courts);
    }
    // Requirement 10: Do not fall back to displaying Tenant A's administrative data for an authenticated user without an organization
    if (user && (onboardingState === 'needs_onboarding' || onboardingState === 'error')) {
      return null;
    }
    if (publicFacilitySettings) {
      return publicFacilitySettings;
    }
    if (demoProfile) {
      const isPickleball = demoProfile.sportType === 'Pickleball';
      return {
        id: undefined,
        name: demoProfile.facilityName,
        tagline: `${demoProfile.sportType} Center & Court Management`,
        address: '100 Athletics Way, Sports Complex',
        currency: '₱',
        timezone: 'Asia/Manila',
        openHour: 8,
        closeHour: 22,
        defaultHourlyRate: demoProfile.hourlyRate,
        courts: [
          {
            id: isPickleball ? 'court-a' : 'court-b',
            facilityId: undefined,
            name: isPickleball ? 'Court A' : 'Court B',
            sportType: demoProfile.sportType,
            tag: 'Competition Court',
            type: 'Indoor Cushioned Pro Surface',
            description: `Regulation ${demoProfile.sportType} court at ₱${demoProfile.hourlyRate}/hr.`,
            hourlyRate: demoProfile.hourlyRate,
            isEnabled: true,
          },
          {
            id: isPickleball ? 'court-a2' : 'court-b2',
            facilityId: undefined,
            name: isPickleball ? 'Court 2 · Championship' : 'Court 2 · Maple Pro',
            sportType: demoProfile.sportType,
            tag: 'Tournament Court',
            type: 'Pro Tournament Surface',
            description: `Tournament-grade ${demoProfile.sportType} court at ₱${demoProfile.hourlyRate}/hr.`,
            hourlyRate: demoProfile.hourlyRate,
            isEnabled: true,
          },
          {
            id: isPickleball ? 'court-a3' : 'court-b3',
            facilityId: undefined,
            name: isPickleball ? 'Court 3 · Club Acrylic' : 'Court 3 · Training',
            sportType: demoProfile.sportType,
            tag: 'Club Standard',
            type: 'Standard Club Surface',
            description: `Open-play ${demoProfile.sportType} court at ₱${demoProfile.hourlyRate}/hr.`,
            hourlyRate: demoProfile.hourlyRate,
            isEnabled: true,
          },
        ],
      };
    }
    return null;
  }, [staffData, user, onboardingState, activePublicFacility, activePublicCourts, publicCourts, demoProfile]);

  const isUsingSupabaseData = Boolean(staffData?.activeFacility) || isDemoSession;
  const activePortalRole: 'owner' | 'admin' | 'staff' = staffData?.activeRole
    ? staffData.activeRole
    : isDemoSession
    ? demoRolePreview
    : 'staff';

  const resolvedEquipmentSnapshot: EquipmentCatalogSnapshot = useMemo(() => {
    if (isDemoSession && !user) {
      const canAudit = activePortalRole === 'owner' || activePortalRole === 'admin';
      return {
        status: 'demo',
        items: demoEquipmentItems,
        auditEvents: canAudit ? demoEquipmentAudit : [],
        auditAccessible: canAudit,
        errorMessage: null,
      };
    }
    return equipmentSnapshot;
  }, [isDemoSession, user, activePortalRole, demoEquipmentItems, demoEquipmentAudit, equipmentSnapshot]);

  return (
    <SupabaseAuthContext.Provider
      value={{
        isConfigured: isSupabaseConfigured,
        isLoading,
        onboardingState,
        membershipLookupError,
        user,
        session,
        staffData,
        isDemoSession,
        demoProfile,
        supabaseReservations,
        financialSnapshot,
        financialLoading,
        refreshFinancialData,
        equipmentSnapshot: resolvedEquipmentSnapshot,
        equipmentLoading,
        refreshEquipmentCatalog,
        createEquipmentItem,
        updateEquipmentItem,
        toggleEquipmentActive,
        adjustEquipmentStock,
        activePortalRole,
        setDemoRolePreview,
        isUsingSupabaseData,
        authError,
        isPasswordRecovery,
        signIn,
        signUp,
        requestPasswordReset,
        updatePassword,
        clearPasswordRecovery,
        signOut,
        simulateDemoSignIn,
        clearAuthError,
        refreshStaffData,
        switchOrganization,
        switchFacility,
        cancelStaffReservation,
        approveStaffReservation,
        declineStaffReservation,
        updateConfirmationSettings,
        mappedFacilitySettings,
        publicFacilitySettings,
        publicFacilities,
        publicFacilitiesLoading,
        publicFacilitiesError,
        refreshPublicFacilities: loadPublicData,
        publicCourts: activePublicCourts,
        directoryCourts,
        publicCourtsLoading,
        activePublicFacility,
        setActivePublicFacilityId: handleSelectPublicFacility,
        accountCapabilities,
        playerProfile,
        refreshPlayerProfile,
        adminDbNotifications,
        adminDbUnreadCount,
        pendingClubRequestsCount,
        playerDbNotifications,
        playerDbUnreadCount,
        refreshDbNotifications,
        markDbNotifRead,
        markAllDbNotifsRead,
      }}
    >
      {children}
    </SupabaseAuthContext.Provider>
  );
};

export function useSupabaseAuth(): SupabaseAuthContextType {
  const context = useContext(SupabaseAuthContext);
  if (!context) {
    throw new Error('useSupabaseAuth must be used within a SupabaseAuthProvider');
  }
  return context;
}
