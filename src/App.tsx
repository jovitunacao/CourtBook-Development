import React, { Suspense, useState, useEffect } from 'react';
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useNavigate,
  useLocation,
} from 'react-router-dom';
import {
  AlertCircle,
  RefreshCw,
  LogOut,
  Loader2,
  Bell,
} from 'lucide-react';
import { Navbar } from './components/Navbar';
import { Footer } from './components/Footer';
import { HomePage } from './components/HomePage';
import { VenueDirectory } from './components/VenueDirectory';
import { AdminPage } from './components/AdminPage';
import { FacilitySettingsPage } from './components/FacilitySettingsPage';
import { AuthModal, AuthModalMode } from './components/AuthModal';
import {
  resolvePostAuthDestination,
  type AuthAccountType,
  type PostAuthSuccessPayload,
} from './lib/authRouting';
import { ResetPasswordPage } from './components/ResetPasswordPage';
import { OwnerOnboardingWizard } from './components/OwnerOnboardingWizard';
import {
  ProtectedManagementGate,
  ManagementPortalNav,
  PortalModuleId,
} from './components/ManagementPortalShell';
import { PartnersPage } from './pages/PartnersPage';
import { FindBookingPage } from './pages/FindBookingPage';
import { OpenPlayPage } from './pages/OpenPlayPage';
import { usePageSeo } from './lib/seo';
import { Reservation, FacilitySettings, DEFAULT_FACILITY_SETTINGS } from './types/booking';
import { isOpenPlayBuildFlagEnabled } from './types/openPlay';
import {
  isClubsEnabled,
  isPlayerAccountsEnabled,
  isRebookEnabled,
} from './lib/featureFlags';
import { fetchPublishedLandingIds } from './lib/courtLandingService';
import { parseVenueSlugFromHostname } from './lib/venueSubdomain';
import {
  getStoredReservations,
  saveStoredReservations,
  resetToSampleReservations,
  clearAllReservations,
  getStoredFacilitySettings,
  saveStoredFacilitySettings,
  resetStoredFacilitySettings,
} from './utils/storage';
import { SupabaseAuthProvider, useSupabaseAuth } from './context/SupabaseAuthContext';
import { CustomerBookingProvider, useCustomerBooking } from './context/CustomerBookingContext';

// Dedicated Customer Booking Pages
import { SportSelectionPage } from './pages/book/SportSelectionPage';
import { LocationSelectionPage } from './pages/book/LocationSelectionPage';
import { VenueDirectoryPage } from './pages/book/VenueDirectoryPage';
import { ScheduleSelectionPage } from './pages/book/ScheduleSelectionPage';
import { GuestDetailsPage } from './pages/book/GuestDetailsPage';
import { PaymentReviewPage } from './pages/book/PaymentReviewPage';
import { ConfirmationPage } from './pages/book/ConfirmationPage';

// Lazy-loaded Player, Clubs & TV Display modules (zero bundle impact when flags are off)
const RegisterRoleSelectionPage = React.lazy(() =>
  import('./pages/RegisterRoleSelectionPage').then((m) => ({
    default: m.RegisterRoleSelectionPage,
  }))
);
const PlayerDashboardLayout = React.lazy(() =>
  import('./pages/player/PlayerDashboardLayout').then((m) => ({
    default: m.PlayerDashboardLayout,
  }))
);
const PlayerDashboardPage = React.lazy(() =>
  import('./pages/player/PlayerDashboardPage').then((m) => ({
    default: m.PlayerDashboardPage,
  }))
);
const ClubsDirectoryPage = React.lazy(() =>
  import('./pages/ClubsDirectoryPage').then((m) => ({
    default: m.ClubsDirectoryPage,
  }))
);
const PublicClubPage = React.lazy(() =>
  import('./pages/PublicClubPage').then((m) => ({
    default: m.PublicClubPage,
  }))
);
const OpenPlayTvDisplayPage = React.lazy(() =>
  import('./pages/OpenPlayTvDisplayPage').then((m) => ({
    default: m.OpenPlayTvDisplayPage,
  }))
);
const ClubsManagementPortalFallback = React.lazy(() =>
  import('./components/admin/ClubsManagementPage').then((m) => ({
    default: m.ClubsManagementPage,
  }))
);
const PrivacyPolicyPage = React.lazy(() =>
  import('./pages/PrivacyPolicyPage').then((m) => ({
    default: m.PrivacyPolicyPage,
  }))
);
const ScopedNotificationsFallback = React.lazy(() =>
  import('./components/admin/BusinessDirectoryModules').then((m) => ({
    default: m.NotificationsPageView,
  }))
);
const PublicCourtLandingPage = React.lazy(() =>
  import('./pages/PublicCourtLandingPage').then((m) => ({
    default: m.PublicCourtLandingPage,
  }))
);
const RebookMarketplacePage = React.lazy(() =>
  import('./pages/RebookMarketplacePage').then((m) => ({
    default: m.RebookMarketplacePage,
  }))
);

function PlayerPortalDisabledNotice() {
  const navigate = useNavigate();
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-20" data-testid="player-portal-disabled-notice">
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center shadow-sm space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto">
          <AlertCircle className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-bold text-[#051332]">Player Portal is not enabled yet</h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          Player accounts are turned off on this site right now. Your account is not lost.
          Please return later or contact LockACourt support.
        </p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold transition-colors cursor-pointer"
        >
          Back to Home
        </button>
      </div>
    </div>
  );
}

function LockaCourtMainContent() {
  const navigate = useNavigate();
  const location = useLocation();
  usePageSeo(location.pathname);
  const hostVenueSlug =
    typeof window !== 'undefined' && window.location?.hostname
      ? parseVenueSlugFromHostname(window.location.hostname)
      : null;

  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [facilitySettings, setFacilitySettings] = useState<FacilitySettings>(DEFAULT_FACILITY_SETTINGS);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('signin');
  const [authModalAccountType, setAuthModalAccountType] = useState<AuthAccountType>('neutral');
  const [authRoutingNotice, setAuthRoutingNotice] = useState<string | null>(null);

  const {
    isConfigured,
    user,
    isDemoSession,
    onboardingState,
    accountCapabilities,
    refreshStaffData,
    signOut,
    mappedFacilitySettings,
    publicFacilitySettings,
    publicFacilities,
    publicFacilitiesLoading,
    publicFacilitiesError,
    refreshPublicFacilities,
    directoryCourts,
    setActivePublicFacilityId,
    adminDbNotifications,
    adminDbUnreadCount,
    markDbNotifRead,
    markAllDbNotifsRead,
  } = useSupabaseAuth();

  const { setSelectedFacilityId } = useCustomerBooking();

  // Active facility settings for administrative/demo views
  const activeSettings = mappedFacilitySettings || facilitySettings;
  // Active facility settings for public customer views
  const publicActiveSettings = isConfigured ? publicFacilitySettings : facilitySettings;

  // Authorization check for protected management routes (/admin, /settings):
  // - Live mode requires an authenticated Supabase session (`user`).
  // - Offline mode requires either a real `user` or explicit demo staff sign-in (`isDemoSession`).
  const isAuthorizedForManagement = isConfigured ? Boolean(user) : Boolean(user || isDemoSession);
  const isPortalRoute =
    location.pathname.startsWith('/admin') || location.pathname.startsWith('/settings');
  const isPlayerShellRoute =
    isPlayerAccountsEnabled() && location.pathname.startsWith('/player');
  const isTvDisplayRoute = location.pathname.startsWith('/open-play/display');
  const isActivePortalShell =
    isPortalRoute &&
    isAuthorizedForManagement &&
    ((!user && isDemoSession) || onboardingState === 'ready');
  const hideChromeForShell = isActivePortalShell || isPlayerShellRoute || isTvDisplayRoute;

  // Initialize from localStorage
  useEffect(() => {
    const loadedReservations = getStoredReservations();
    const loadedSettings = getStoredFacilitySettings();
    setReservations(loadedReservations);
    setFacilitySettings(loadedSettings);
  }, []);

  const [directoryPublishedLandingIds, setDirectoryPublishedLandingIds] = useState<Set<string>>(
    () => new Set()
  );

  useEffect(() => {
    if (location.pathname !== '/directory' || !isConfigured) {
      return;
    }
    const eligibleIds = publicFacilities
      .filter((f) => f.is_active !== false && !f.is_demo)
      .map((f) => f.id);
    if (eligibleIds.length === 0) {
      setDirectoryPublishedLandingIds(new Set());
      return;
    }
    let active = true;
    void fetchPublishedLandingIds(eligibleIds).then((result) => {
      if (active) setDirectoryPublishedLandingIds(result);
    });
    return () => {
      active = false;
    };
  }, [location.pathname, isConfigured, publicFacilities]);

  useEffect(() => {
    setAuthRoutingNotice(null);
  }, [location.pathname]);

  // Scroll cleanly to #for-owners when linked from other routes
  useEffect(() => {
    if (location.pathname === '/' && location.hash === '#for-owners') {
      const timer = setTimeout(() => {
        const el = document.getElementById('for-owners');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [location.pathname, location.hash]);

  const showToast = (message: string) => {
    setToastMessage(message);
    setTimeout(() => {
      setToastMessage((prev) => (prev === message ? null : prev));
    }, 3500);
  };

  const openAuthModal = (
    mode: AuthModalMode = 'signin',
    accountType: AuthAccountType = mode === 'register' ? 'partner' : 'neutral'
  ) => {
    setAuthModalMode(mode);
    setAuthModalAccountType(accountType);
    setAuthRoutingNotice(null);
    setIsAuthModalOpen(true);
  };

  const handleAuthSuccess = (payload: PostAuthSuccessPayload) => {
    const destination = resolvePostAuthDestination({
      capabilities: payload.capabilities,
      accountIntent: payload.accountIntent ?? null,
      entryAccountType: authModalAccountType,
      isDemo: payload.isDemo ?? false,
      playerAccountsEnabled: isPlayerAccountsEnabled(),
    });
    if (destination.notice) {
      setAuthRoutingNotice(destination.notice);
      return;
    }
    if (destination.path) {
      navigate(destination.path);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handlePartnerOnboarding = () => {
    if (isAuthorizedForManagement) {
      navigate('/admin');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    openAuthModal('register', 'partner');
  };

  const handleCancelReservation = (id: string) => {
    const updated = reservations.map((res) =>
      res.id === id ? { ...res, status: 'cancelled' as const } : res
    );
    setReservations(updated);
    saveStoredReservations(updated);
    showToast('Reservation was successfully cancelled. Slot reopened.');
  };

  const handleRestoreReservation = (id: string) => {
    const updated = reservations.map((res) =>
      res.id === id ? { ...res, status: 'confirmed' as const } : res
    );
    setReservations(updated);
    saveStoredReservations(updated);
    showToast('Reservation restored to confirmed.');
  };

  const handleDeleteReservation = (id: string) => {
    const updated = reservations.filter((res) => res.id !== id);
    setReservations(updated);
    saveStoredReservations(updated);
    showToast('Reservation removed from local demo storage.');
  };

  const handleResetDemoData = () => {
    const samples = resetToSampleReservations();
    setReservations(samples);
    showToast('Demonstration reservations reset to default sample data.');
  };

  const handleClearAllData = () => {
    const cleared = clearAllReservations();
    setReservations(cleared);
    showToast('All local demonstration reservations cleared.');
  };

  const handleSaveFacilitySettings = (newSettings: FacilitySettings) => {
    setFacilitySettings(newSettings);
    saveStoredFacilitySettings(newSettings);
    showToast('Facility settings and court configurations saved to localStorage!');
  };

  const handleResetFacilitySettings = () => {
    const reset = resetStoredFacilitySettings();
    setFacilitySettings(reset);
    showToast('Facility settings reverted to original defaults.');
  };

  const handleStartBooking = () => {
    navigate('/book/sport');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenAdmin = () => {
    navigate('/admin');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenSettings = () => {
    navigate('/settings');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const activeReservationsCount = reservations.filter(
    (r) => r.status === 'confirmed'
  ).length;

  // Render helper for authenticated administrative views (/admin/*, /settings)
  const renderProtectedAdministrativeScreen = (moduleId: PortalModuleId) => {
    const targetLabels: Record<PortalModuleId, string> = {
      overview: 'Partner Portal Overview',
      reservations: 'Reservations Management',
      scan: 'Scan Booking QR',
      schedule: 'Court Schedule',
      'open-play': 'Open Play',
      rebook: 'Rebook Transfers & Resale',
      clubs: 'Clubs & Memberships',
      notifications: 'Portal Notifications',
      facilities: 'Facilities & Courts',
      'landing-page': 'Public Landing Page',
      equipment: 'Equipment & Rentals',
      customers: 'Customers Directory',
      staff: 'Staff Management',
      financials: 'Financial Reports',
      analytics: 'Business Analytics',
      payouts: 'Payouts & Settlements',
      settings: 'Facility Settings',
      support: 'Help & Support',
    };

    if (!isAuthorizedForManagement) {
      return (
        <ProtectedManagementGate
          targetLabel={targetLabels[moduleId]}
          onOpenSignIn={() => openAuthModal('signin')}
          onOpenPartnerRegister={() => openAuthModal('register')}
        />
      );
    }

    // Authenticated offline demo staff session (no Supabase Auth `user`)
    if (!user && isDemoSession) {
      return (
        <ManagementPortalNav>
          {moduleId === 'settings' ? (
            <FacilitySettingsPage
              embeddedInPortal={true}
              settings={activeSettings}
              onSaveSettings={handleSaveFacilitySettings}
              onResetSettings={handleResetFacilitySettings}
              onNavigateToBooking={handleStartBooking}
              onNavigateToReservations={() => navigate('/admin/reservations')}
            />
          ) : (
            <AdminPage
              section={moduleId}
              settings={activeSettings}
              reservations={reservations}
              onCancelReservation={handleCancelReservation}
              onRestoreReservation={handleRestoreReservation}
              onDeleteReservation={handleDeleteReservation}
              onResetDemoData={handleResetDemoData}
              onClearAllData={handleClearAllData}
              onSaveSettings={handleSaveFacilitySettings}
              onResetSettings={handleResetFacilitySettings}
              onNavigateToBooking={handleStartBooking}
              onNavigateToSettings={handleOpenSettings}
            />
          )}
        </ManagementPortalNav>
      );
    }

    if (onboardingState === 'loading') {
      return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-20 flex items-center justify-center">
          <div className="bg-white rounded-2xl border border-slate-200/90 p-8 shadow-sm text-center max-w-md w-full space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#051332]">Opening Your Portal...</h3>
              <p className="text-xs text-slate-500">Loading your LockACourt partner workspace...</p>
            </div>
          </div>
        </div>
      );
    }

    if (onboardingState === 'error') {
      return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
          <div className="bg-white rounded-2xl border border-red-200/90 p-6 sm:p-8 shadow-sm space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center shrink-0 mt-0.5">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-lg font-bold text-slate-900">Unable to Load Your Workspace</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  We&apos;re having trouble loading your facility details right now. Please try again in a moment.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  navigate('/book/venues');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
              >
                View Public Directory
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => refreshStaffData()}
                  className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Verification</span>
                </button>
                <button
                  type="button"
                  onClick={() => signOut()}
                  className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (onboardingState === 'needs_onboarding') {
      if (
        (moduleId === 'clubs' || moduleId === 'notifications') &&
        isClubsEnabled() &&
        accountCapabilities?.is_club_officer
      ) {
        const mappedOfficerNotifs = adminDbNotifications.map((n) => ({
          id: n.id,
          source: 'db' as const,
          category: (n.category === 'club_membership_joined'
            ? 'club_membership_joined'
            : n.category === 'club_membership_request'
              ? 'club_membership_request'
              : 'system') as
            | 'club_membership_request'
            | 'club_membership_joined'
            | 'system',
          severity: (n.severity === 'high' ? 'high' : 'info') as 'high' | 'info',
          title: n.title,
          message: n.message,
          timestamp: n.created_at,
          actionLabel: n.action_label,
          targetPath: n.target_path,
          isRead: Boolean(n.read_at),
        }));

        return (
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
              <div className="flex items-center gap-3">
                <p className="text-xs font-bold uppercase tracking-wider text-[#155DFB]">
                  Scoped Club Officer Workspace
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/admin/clubs')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                    moduleId === 'clubs'
                      ? 'bg-[#051332] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Clubs
                </button>
                <button
                  type="button"
                  data-testid="notification-center-trigger"
                  onClick={() => navigate('/admin/notifications')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                    moduleId === 'notifications'
                      ? 'bg-[#051332] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>Notifications</span>
                  {adminDbUnreadCount > 0 && (
                    <span
                      data-testid="notification-unread-badge"
                      className="px-1.5 py-0.5 rounded bg-[#155DFB] text-white font-mono text-[10px] leading-none"
                    >
                      {adminDbUnreadCount}
                    </span>
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={() => navigate('/player')}
                className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] cursor-pointer"
              >
                Back to Player Dashboard
              </button>
            </div>
            <React.Suspense
              fallback={
                <div className="p-10 text-center text-xs text-slate-500">
                  Loading Clubs Workspace...
                </div>
              }
            >
              {moduleId === 'notifications' ? (
                <ScopedNotificationsFallback
                  notifications={mappedOfficerNotifs}
                  readIds={{}}
                  onMarkRead={(id) => void markDbNotifRead(id)}
                  onMarkAllRead={() => void markAllDbNotifsRead('admin')}
                  onNavigateModule={(path) => navigate(path)}
                />
              ) : (
                <ClubsManagementPortalFallback />
              )}
            </React.Suspense>
          </div>
        );
      }

      return (
        <OwnerOnboardingWizard
          onComplete={async () => {
            await refreshStaffData();
            navigate('/admin');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onNavigateToBooking={handleStartBooking}
        />
      );
    }

    if (!mappedFacilitySettings) {
      return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
          <div className="bg-white rounded-2xl border border-amber-200/90 p-6 sm:p-8 shadow-sm space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">Facility Setup Incomplete</h3>
                <p className="text-xs text-slate-600">
                  Your business account was found, but your venue settings could not be loaded right now. Please try again shortly.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => refreshStaffData()}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => signOut()}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <ManagementPortalNav>
        {moduleId === 'settings' ? (
          <FacilitySettingsPage
            embeddedInPortal={true}
            settings={mappedFacilitySettings}
            onSaveSettings={handleSaveFacilitySettings}
            onResetSettings={handleResetFacilitySettings}
            onNavigateToBooking={handleStartBooking}
            onNavigateToReservations={() => navigate('/admin/reservations')}
          />
        ) : (
          <AdminPage
            section={moduleId}
            settings={mappedFacilitySettings}
            reservations={reservations}
            onCancelReservation={handleCancelReservation}
            onRestoreReservation={handleRestoreReservation}
            onDeleteReservation={handleDeleteReservation}
            onResetDemoData={handleResetDemoData}
            onClearAllData={handleClearAllData}
            onSaveSettings={handleSaveFacilitySettings}
            onResetSettings={handleResetFacilitySettings}
            onNavigateToBooking={handleStartBooking}
            onNavigateToSettings={handleOpenSettings}
          />
        )}
      </ManagementPortalNav>
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-white text-slate-900 selection:bg-blue-100 selection:text-blue-900">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50">
          <div className="bg-slate-900 text-white text-xs font-semibold px-4 py-3 rounded-xl shadow-xl border border-slate-700 flex items-center gap-2.5">
            <span>{toastMessage}</span>
          </div>
        </div>
      )}

      {authRoutingNotice && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-2xl">
          <div
            role="status"
            data-testid="auth-routing-notice"
            className="bg-amber-50 border border-amber-200 text-amber-950 rounded-xl shadow-lg px-4 py-3 flex items-start gap-3"
          >
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-xs font-semibold leading-relaxed flex-1">{authRoutingNotice}</p>
            <button
              type="button"
              onClick={() => setAuthRoutingNotice(null)}
              className="text-xs font-bold text-amber-800 hover:text-amber-950 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Staff, Owner & Player Sign-In / Registration Modal */}
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        initialMode={authModalMode}
        accountType={authModalAccountType}
        onOpenRegister={(type) => openAuthModal('register', type)}
        onAuthSuccess={handleAuthSuccess}
      />

      {/* Public Primary Navigation (strictly decoupled from active Partner/Player Portal & TV routes) */}
      {!hideChromeForShell && (
        <Navbar
          activeReservationsCount={activeReservationsCount}
          onOpenAuthModal={(mode = 'signin') => openAuthModal(mode)}
        />
      )}

      {/* Main Routed Content */}
      <main className="flex-1">
        <Routes>
          {/* Public Customer Homepage (or venue landing page on <slug>.lockacourt.com) */}
          <Route
            path="/"
            element={
              hostVenueSlug ? (
                <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading venue...</div>}>
                  <PublicCourtLandingPage />
                </Suspense>
              ) : (
                <HomePage
                  settings={publicActiveSettings || facilitySettings}
                  onStartBooking={handleStartBooking}
                  onStartPartnerOnboarding={handlePartnerOnboarding}
                  onOpenAdmin={handleOpenAdmin}
                  activeReservationsCount={activeReservationsCount}
                />
              )
            }
          />

          {/* Role-Selection Onboarding Entry */}
          <Route
            path="/register"
            element={
              isPlayerAccountsEnabled() ? (
                <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading...</div>}>
                  <RegisterRoleSelectionPage
                    onSelectPlayerSignup={() => openAuthModal('register', 'player')}
                    onSelectPartnerSignup={handlePartnerOnboarding}
                    onOpenSignIn={() => openAuthModal('signin', 'neutral')}
                  />
                </Suspense>
              ) : (
                <Navigate to="/" replace />
              )
            }
          />

          {/* Player Portal Routes */}
          <Route
            path="/player/*"
            element={
              isPlayerAccountsEnabled() ? (
                <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading Player Portal...</div>}>
                  <PlayerDashboardLayout onOpenAuthModal={(mode = 'signin', type = 'player') => openAuthModal(mode, type)}>
                    <PlayerDashboardPage />
                  </PlayerDashboardLayout>
                </Suspense>
              ) : (
                <PlayerPortalDisabledNotice />
              )
            }
          />

          {/* Public Clubs Directory & Club Showcase Pages */}
          <Route
            path="/clubs"
            element={
              isClubsEnabled() ? (
                <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading Clubs...</div>}>
                  <ClubsDirectoryPage />
                </Suspense>
              ) : (
                <Navigate to="/" replace />
              )
            }
          />
          <Route
            path="/clubs/:slug"
            element={
              isClubsEnabled() ? (
                <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading Club...</div>}>
                  <PublicClubPage onOpenAuthModal={(mode = 'signin', type = 'player') => openAuthModal(mode, type)} />
                </Suspense>
              ) : (
                <Navigate to="/" replace />
              )
            }
          />

          {/* Public Privacy Policy */}
          <Route
            path="/privacy"
            element={
              <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading Privacy Policy...</div>}>
                <PrivacyPolicyPage />
              </Suspense>
            }
          />

          {/* Partner / Business Landing Page */}
          <Route
            path="/partners"
            element={
              <PartnersPage
                onOpenPartnerRegister={handlePartnerOnboarding}
              />
            }
          />

          {/* Customer Booking Recovery & Digital Pass Lookup */}
          <Route path="/find-booking" element={<FindBookingPage />} />

          {/* LockACourt Rebook Transfers & Resale Marketplace (Feature Flagged) */}
          <Route
            path="/rebook"
            element={
              isRebookEnabled() ? (
                <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading Rebook...</div>}>
                  <RebookMarketplacePage
                    onOpenAuthModal={(mode = 'signin', type = 'player') => openAuthModal(mode, type)}
                  />
                </Suspense>
              ) : (
                <Navigate to="/" replace />
              )
            }
          />

          {/* Customer Open Play Browsing & Registration (Feature Flagged) */}
          <Route
            path="/open-play"
            element={
              isOpenPlayBuildFlagEnabled() ? (
                <OpenPlayPage onOpenAuthModal={(mode = 'signin') => openAuthModal(mode, 'player')} />
              ) : (
                <Navigate to="/" replace />
              )
            }
          />

          {/* Sanitized Venue Open Play TV Display */}
          <Route
            path="/open-play/display/:sessionId"
            element={
              isOpenPlayBuildFlagEnabled() ? (
                <Suspense fallback={<div className="min-h-screen bg-[#051332] text-white flex items-center justify-center text-sm">Loading TV Display...</div>}>
                  <OpenPlayTvDisplayPage />
                </Suspense>
              ) : (
                <Navigate to="/" replace />
              )
            }
          />

          {/* Public Court Owner Venue Landing Pages */}
          <Route
            path="/courts/:slug"
            element={
              <Suspense fallback={<div className="py-16 text-center text-xs text-slate-500">Loading venue...</div>}>
                <PublicCourtLandingPage />
              </Suspense>
            }
          />

          {/* Preserved VenueDirectory component route */}
          <Route
            path="/directory"
            element={
              <VenueDirectory
                facilities={publicFacilities.filter((f) => f.is_active !== false && !f.is_demo)}
                directoryCourts={directoryCourts}
                isLoading={publicFacilitiesLoading}
                error={publicFacilitiesError}
                publishedLandingIds={directoryPublishedLandingIds}
                onViewLandingPage={(path) => {
                  navigate(path);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onSelectFacility={async (facilityId) => {
                  await setActivePublicFacilityId(facilityId);
                  setSelectedFacilityId(facilityId);
                  navigate('/book/schedule');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onRetry={refreshPublicFacilities}
              />
            }
          />

          {/* Customer Booking Dedicated Multi-Page Journey */}
          <Route path="/book/sport" element={<SportSelectionPage />} />
          <Route path="/book/location" element={<LocationSelectionPage />} />
          <Route path="/book/venues" element={<VenueDirectoryPage />} />
          <Route path="/book/schedule" element={<ScheduleSelectionPage />} />
          <Route path="/book/details" element={<GuestDetailsPage />} />
          <Route path="/book/payment" element={<PaymentReviewPage />} />
          <Route path="/book/confirmation" element={<ConfirmationPage />} />

          {/* Aliases & Redirects */}
          <Route path="/book" element={<Navigate to="/book/sport" replace />} />
          <Route path="/venues" element={<Navigate to="/book/venues" replace />} />
          <Route
            path="/booking/success"
            element={<Navigate to={`/book/confirmation${location.search}`} replace />}
          />
          <Route
            path="/booking/cancelled"
            element={<Navigate to={`/book/payment${location.search}`} replace />}
          />

          {/* Password Recovery Route */}
          <Route
            path="/reset-password"
            element={<ResetPasswordPage onOpenSignIn={() => openAuthModal('signin')} />}
          />

          {/* Protected Management Portal Views */}
          <Route path="/admin" element={renderProtectedAdministrativeScreen('overview')} />
          <Route path="/admin/reservations" element={renderProtectedAdministrativeScreen('reservations')} />
          <Route path="/admin/scan" element={renderProtectedAdministrativeScreen('scan')} />
          <Route path="/admin/schedule" element={renderProtectedAdministrativeScreen('schedule')} />
          <Route
            path="/admin/open-play"
            element={
              isOpenPlayBuildFlagEnabled() ? (
                renderProtectedAdministrativeScreen('open-play')
              ) : (
                <Navigate to="/admin" replace />
              )
            }
          />
          <Route
            path="/admin/rebook"
            element={
              isRebookEnabled() ? (
                renderProtectedAdministrativeScreen('rebook')
              ) : (
                <Navigate to="/admin" replace />
              )
            }
          />
          <Route
            path="/admin/clubs"
            element={
              isClubsEnabled() ? (
                renderProtectedAdministrativeScreen('clubs')
              ) : (
                <Navigate to="/admin" replace />
              )
            }
          />
          <Route path="/admin/notifications" element={renderProtectedAdministrativeScreen('notifications')} />
          <Route path="/admin/facilities" element={renderProtectedAdministrativeScreen('facilities')} />
          <Route path="/admin/landing-page" element={renderProtectedAdministrativeScreen('landing-page')} />
          <Route path="/admin/equipment" element={renderProtectedAdministrativeScreen('equipment')} />
          <Route path="/admin/customers" element={renderProtectedAdministrativeScreen('customers')} />
          <Route path="/admin/staff" element={renderProtectedAdministrativeScreen('staff')} />
          <Route path="/admin/financials" element={renderProtectedAdministrativeScreen('financials')} />
          <Route path="/admin/analytics" element={renderProtectedAdministrativeScreen('analytics')} />
          <Route path="/admin/payouts" element={renderProtectedAdministrativeScreen('payouts')} />
          <Route path="/admin/settings" element={renderProtectedAdministrativeScreen('settings')} />
          <Route path="/admin/support" element={renderProtectedAdministrativeScreen('support')} />
          <Route path="/settings" element={renderProtectedAdministrativeScreen('settings')} />

          {/* Catch-all redirect to Home */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      {/* Public Footer (strictly decoupled from active Partner/Player Portal & TV routes) */}
      {!hideChromeForShell && <Footer />}
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <SupabaseAuthProvider>
        <CustomerBookingProvider>
          <LockaCourtMainContent />
        </CustomerBookingProvider>
      </SupabaseAuthProvider>
    </BrowserRouter>
  );
}
