import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Shield,
  Calendar,
  SlidersHorizontal,
  LogIn,
  LogOut,
  UserPlus,
  ArrowLeft,
  PanelLeftClose,
  PanelLeftOpen,
  LayoutGrid,
  BarChart3,
  Wallet,
  ListChecks,
  Lock,
  ExternalLink,
  Bell,
  Building2,
  Package,
  Users,
  UserCheck,
  Receipt,
  HelpCircle,
  Menu,
  X,
  ChevronDown,
  QrCode,
  Trophy,
  Award,
  Globe,
  ArrowLeftRight,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { BrandLogo } from './BrandLogo';
import {
  buildDashboardNotifications,
  computeFinancialBreakdown,
} from '../lib/dashboardAnalytics';
import { DEFAULT_FACILITY_SETTINGS } from '../types/booking';
import { isOpenPlayBuildFlagEnabled } from '../types/openPlay';
import { isClubsEnabled, isRebookEnabled } from '../lib/featureFlags';

export type PortalModuleId =
  | 'overview'
  | 'reservations'
  | 'scan'
  | 'schedule'
  | 'open-play'
  | 'rebook'
  | 'clubs'
  | 'notifications'
  | 'facilities'
  | 'landing-page'
  | 'equipment'
  | 'customers'
  | 'staff'
  | 'financials'
  | 'analytics'
  | 'payouts'
  | 'settings'
  | 'support';

export const NOTIF_READ_EVENT = 'lockacourt:notif-read-updated';

export function resolvePortalModuleFromPath(
  pathname: string,
  openPlayEnabled: boolean = isOpenPlayBuildFlagEnabled(),
  clubsEnabled: boolean = isClubsEnabled()
): PortalModuleId {
  if (pathname === '/settings' || pathname.startsWith('/admin/settings')) return 'settings';
  if (pathname.startsWith('/admin/reservations')) return 'reservations';
  if (pathname.startsWith('/admin/scan')) return 'scan';
  if (pathname.startsWith('/admin/schedule')) return 'schedule';
  if (pathname.startsWith('/admin/open-play')) return openPlayEnabled ? 'open-play' : 'overview';
  if (pathname.startsWith('/admin/rebook')) return isRebookEnabled() ? 'rebook' : 'overview';
  if (pathname.startsWith('/admin/clubs')) return clubsEnabled ? 'clubs' : 'overview';
  if (pathname.startsWith('/admin/notifications')) return 'notifications';
  if (pathname.startsWith('/admin/landing-page')) return 'landing-page';
  if (pathname.startsWith('/admin/facilities')) return 'facilities';
  if (pathname.startsWith('/admin/equipment')) return 'equipment';
  if (pathname.startsWith('/admin/customers')) return 'customers';
  if (pathname.startsWith('/admin/staff')) return 'staff';
  if (pathname.startsWith('/admin/financials')) return 'financials';
  if (pathname.startsWith('/admin/analytics')) return 'analytics';
  if (pathname.startsWith('/admin/payouts')) return 'payouts';
  if (pathname.startsWith('/admin/support')) return 'support';
  return 'overview';
}

interface ProtectedManagementGateProps {
  targetLabel: string;
  onOpenSignIn: () => void;
  onOpenPartnerRegister: () => void;
}

export const ProtectedManagementGate: React.FC<ProtectedManagementGateProps> = ({
  targetLabel,
  onOpenSignIn,
  onOpenPartnerRegister,
}) => {
  const navigate = useNavigate();

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-14 px-4 sm:px-6 lg:px-8 flex items-center justify-center">
      <div
        data-testid="protected-management-gate"
        className="max-w-lg w-full bg-white rounded-2xl border border-slate-200 p-7 sm:p-9 shadow-sm space-y-6"
      >
        <div className="space-y-4">
          <BrandLogo variant="gate" surface="light" />
          <div className="flex items-start gap-4">
            <div className="w-11 h-11 rounded-xl bg-[#051332] text-white flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5 text-[#38BDF8]" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
                Restricted Management Route
              </p>
              <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
                Sign in to access {targetLabel}
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                This portal is restricted to verified facility owners, administrators, and authorized staff members.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <button
            type="button"
            onClick={onOpenSignIn}
            className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>Owner &amp; Staff Login</span>
          </button>

          <button
            type="button"
            onClick={onOpenPartnerRegister}
            className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-[#051332] text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <UserPlus className="w-4 h-4 text-slate-600" />
            <span>Partner Sign-Up</span>
          </button>
        </div>

        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-slate-600 hover:text-[#051332] flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Homepage</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/book/sport')}
            className="text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
          >
            Looking to book a court?
          </button>
        </div>
      </div>
    </div>
  );
};

interface SidebarNavItem {
  id: PortalModuleId;
  label: string;
  path: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeCount?: number;
  badgeTestId?: string;
}

interface SidebarNavGroup {
  title: string;
  items: SidebarNavItem[];
}

interface ManagementPortalNavProps {
  children?: React.ReactNode;
}

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'lockacourt_portal_sidebar_collapsed';

function readStoredSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export const ManagementPortalNav: React.FC<ManagementPortalNavProps> = ({ children }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    staffData,
    demoProfile,
    isDemoSession,
    activePortalRole,
    setDemoRolePreview,
    supabaseReservations,
    financialSnapshot,
    mappedFacilitySettings,
    switchOrganization,
    switchFacility,
    signOut,
    adminDbUnreadCount,
    pendingClubRequestsCount,
  } = useSupabaseAuth();

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readStoredSidebarCollapsed()
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [readNotifVersion, setReadNotifVersion] = useState(0);
  const [collapsedTooltip, setCollapsedTooltip] = useState<{
    label: string;
    top: number;
    left: number;
  } | null>(null);

  const toggleDesktopSidebar = () => {
    setCollapsedTooltip(null);
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage quota / private mode restrictions
      }
      return next;
    });
  };

  const activeModule = resolvePortalModuleFromPath(location.pathname);
  const orgName = staffData?.activeOrganization?.name || demoProfile?.orgName || 'LockACourt Portal';
  const facilityName =
    staffData?.activeFacility?.name || mappedFacilitySettings?.name || demoProfile?.facilityName || 'Primary Venue';
  const roleLabel = activePortalRole || staffData?.activeRole || demoProfile?.role || 'staff';
  const isFinancialAuthorized = roleLabel === 'owner' || roleLabel === 'admin';
  const isPreviewOnly = Boolean(isDemoSession && !user);
  const userEmail = user?.email || demoProfile?.email || 'Partner Account';

  const activeSettings = mappedFacilitySettings || DEFAULT_FACILITY_SETTINGS;
  const notifStorageKey = `lockacourt_notif_read_${activeSettings.id || activeSettings.name}_${roleLabel}`;

  useEffect(() => {
    const onNotifUpdate = () => setReadNotifVersion((v) => v + 1);
    window.addEventListener(NOTIF_READ_EVENT, onNotifUpdate);
    return () => window.removeEventListener(NOTIF_READ_EVENT, onNotifUpdate);
  }, []);

  // Automatically dismiss any mobile drawer when entering desktop/laptop widths (>= 860px)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 860px)');
    const syncDrawer = (matches: boolean) => {
      if (matches) setMobileDrawerOpen(false);
    };
    syncDrawer(mq.matches);
    const onMediaChange = (e: MediaQueryListEvent) => syncDrawer(e.matches);
    mq.addEventListener('change', onMediaChange);
    return () => mq.removeEventListener('change', onMediaChange);
  }, []);

  // Close mobile drawer on route navigation or Escape key (never alters desktop sidebarCollapsed)
  useEffect(() => {
    setMobileDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileDrawerOpen]);

  const unreadNotificationCount = useMemo(() => {
    void readNotifVersion;
    let readMap: Record<string, boolean> = {};
    try {
      const saved = localStorage.getItem(notifStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') readMap = parsed;
      }
    } catch {
      readMap = {};
    }
    const financialMetrics = computeFinancialBreakdown(
      supabaseReservations,
      financialSnapshot,
      roleLabel,
      { preset: 'all', dayCount: 30, label: 'All Dates', startDate: null, endDate: null }
    );
    const items = buildDashboardNotifications(
      supabaseReservations,
      financialMetrics,
      roleLabel,
      facilityName
    );
    const localUnread = items.filter((n) => !readMap[n.id]).length;
    return localUnread + (adminDbUnreadCount || 0);
  }, [
    readNotifVersion,
    notifStorageKey,
    supabaseReservations,
    financialSnapshot,
    roleLabel,
    facilityName,
    adminDbUnreadCount,
  ]);

  const navigationGroups: SidebarNavGroup[] = [
    {
      title: 'Workspace',
      items: [
        { id: 'overview', label: 'Overview', path: '/admin', icon: LayoutGrid },
        { id: 'reservations', label: 'Reservations', path: '/admin/reservations', icon: ListChecks },
        { id: 'scan', label: 'Scan Booking QR', path: '/admin/scan', icon: QrCode },
        { id: 'schedule', label: 'Court Schedule', path: '/admin/schedule', icon: Calendar },
        ...(isOpenPlayBuildFlagEnabled()
          ? [{ id: 'open-play' as const, label: 'Open Play', path: '/admin/open-play', icon: Trophy }]
          : []),
        ...(isRebookEnabled()
          ? [{ id: 'rebook' as const, label: 'Rebook Transfers', path: '/admin/rebook', icon: ArrowLeftRight }]
          : []),
        ...(isClubsEnabled()
          ? [
              {
                id: 'clubs' as const,
                label: 'Clubs',
                path: '/admin/clubs',
                icon: Award,
                badgeCount: pendingClubRequestsCount,
                badgeTestId: 'clubs-pending-badge',
              },
            ]
          : []),
        {
          id: 'notifications',
          label: 'Notifications',
          path: '/admin/notifications',
          icon: Bell,
          badgeCount: unreadNotificationCount,
          badgeTestId: 'sidebar-notifications-badge',
        },
      ],
    },
    {
      title: 'Facility Management',
      items: [
        { id: 'facilities', label: 'Facilities & Courts', path: '/admin/facilities', icon: Building2 },
        {
          id: 'landing-page',
          label: 'Landing Page',
          path: '/admin/landing-page',
          icon: isFinancialAuthorized ? Globe : Lock,
        },
        { id: 'equipment', label: 'Equipment & Rentals', path: '/admin/equipment', icon: Package },
        { id: 'customers', label: 'Customers', path: '/admin/customers', icon: Users },
        { id: 'staff', label: 'Staff Management', path: '/admin/staff', icon: UserCheck },
      ],
    },
    {
      title: 'Business',
      items: [
        {
          id: 'financials',
          label: 'Financial Reports',
          path: '/admin/financials',
          icon: isFinancialAuthorized ? Wallet : Lock,
        },
        { id: 'analytics', label: 'Business Analytics', path: '/admin/analytics', icon: BarChart3 },
        {
          id: 'payouts',
          label: 'Payouts',
          path: '/admin/payouts',
          icon: isFinancialAuthorized ? Receipt : Lock,
        },
      ],
    },
    {
      title: 'Preferences',
      items: [
        { id: 'settings', label: 'Settings', path: '/settings', icon: SlidersHorizontal },
        { id: 'support', label: 'Help & Support', path: '/admin/support', icon: HelpCircle },
      ],
    },
  ];

  const activeMeta = useMemo(() => {
    for (const g of navigationGroups) {
      const found = g.items.find((i) => i.id === activeModule);
      if (found) return { groupTitle: g.title, label: found.label };
    }
    return { groupTitle: 'Workspace', label: 'Overview' };
  }, [activeModule, unreadNotificationCount, isFinancialAuthorized]);

  const handleNavClick = (path: string) => {
    navigate(path);
    setMobileDrawerOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSignOut = async () => {
    setMobileDrawerOpen(false);
    await signOut();
  };

  const showTooltipForTarget = (target: HTMLElement, label: string) => {
    if (!sidebarCollapsed) return;
    const rect = target.getBoundingClientRect();
    setCollapsedTooltip({
      label,
      top: rect.top + rect.height / 2,
      left: rect.right + 10,
    });
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] min-[860px]:flex">
      {/* Mobile / Narrow-Tablet Drawer Backdrop Overlay (< 860px only) */}
      {mobileDrawerOpen && (
        <div
          aria-hidden="true"
          data-testid="mobile-portal-backdrop"
          onClick={() => setMobileDrawerOpen(false)}
          className="fixed inset-0 z-40 bg-[#051332]/60 backdrop-blur-[1px] min-[860px]:hidden"
        />
      )}

      {/* Persistent Midnight Navy Left Sidebar (>= 860px) & Dismissible Drawer (< 860px) */}
      <aside
        data-testid="management-portal-nav"
        aria-label="Partner Portal Sidebar"
        className={`fixed inset-y-0 left-0 z-50 w-[260px] bg-[#051332] text-white border-r border-white/10 flex flex-col justify-between transition-[transform,width] duration-200 ease-out ${
          mobileDrawerOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
        } min-[860px]:translate-x-0 min-[860px]:sticky min-[860px]:top-0 min-[860px]:h-screen min-[860px]:shrink-0 min-[860px]:shadow-none ${
          sidebarCollapsed ? 'min-[860px]:w-[68px]' : 'min-[860px]:w-[260px]'
        }`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          {/* Sidebar Brand Header + Desktop Collapse / Mobile Close */}
          <div
            className={`px-3.5 py-4 border-b border-white/10 flex items-center justify-between gap-2 shrink-0 ${
              sidebarCollapsed
                ? 'min-[860px]:flex-col min-[860px]:gap-2.5 min-[860px]:px-2 min-[860px]:py-3'
                : ''
            }`}
          >
            <button
              type="button"
              onClick={() => handleNavClick('/admin')}
              className="flex items-center focus-visible:outline-2 focus-visible:outline-[#38BDF8] rounded cursor-pointer"
              aria-label="LockACourt Portal Overview"
            >
              <span className="min-[860px]:hidden">
                <BrandLogo variant="sidebar-expanded" surface="dark" />
              </span>
              <span className="hidden min-[860px]:inline-flex">
                <BrandLogo
                  variant={sidebarCollapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}
                  surface="dark"
                />
              </span>
            </button>

            <button
              type="button"
              data-testid="sidebar-collapse-btn"
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!sidebarCollapsed}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              onClick={toggleDesktopSidebar}
              className="hidden min-[860px]:inline-flex min-w-[34px] min-h-[34px] items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              data-testid="mobile-drawer-close-btn"
              aria-label="Close portal navigation"
              onClick={() => setMobileDrawerOpen(false)}
              className="min-[860px]:hidden min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Organization / Facility Summary */}
          {!sidebarCollapsed && (
            <div className="mx-3 mt-3 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 space-y-0.5 shrink-0">
              <p className="text-xs font-bold text-white truncate">{orgName}</p>
              <p className="text-[11px] text-slate-300 truncate">{facilityName}</p>
            </div>
          )}

          {/* 4-Group Modular Navigation (Independently scrollable) */}
          <nav
            aria-label="Management portal navigation"
            onScroll={() => setCollapsedTooltip(null)}
            className={`flex-1 overflow-y-auto py-3 space-y-5 ${
              sidebarCollapsed ? 'px-3 min-[860px]:px-2' : 'px-3'
            }`}
          >
            {navigationGroups.map((group) => (
              <div key={group.title} className="space-y-1">
                {!sidebarCollapsed ? (
                  <p className="px-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {group.title}
                  </p>
                ) : (
                  <div className="mx-2 my-1 border-t border-white/10" aria-hidden="true" />
                )}
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeModule === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`nav-${item.id}`}
                        title={item.label}
                        aria-label={item.label}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => handleNavClick(item.path)}
                        onMouseEnter={(e) => showTooltipForTarget(e.currentTarget, item.label)}
                        onMouseLeave={() => setCollapsedTooltip(null)}
                        onFocus={(e) => showTooltipForTarget(e.currentTarget, item.label)}
                        onBlur={() => setCollapsedTooltip(null)}
                        className={`w-full min-h-[40px] px-2.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                          sidebarCollapsed
                            ? 'min-[860px]:justify-center min-[860px]:px-2'
                            : 'justify-between'
                        } ${
                          active
                            ? 'bg-[#155DFB] text-white font-bold'
                            : 'text-slate-300 hover:text-white hover:bg-white/10'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon className="w-4 h-4 shrink-0" />
                          <span
                            className={`truncate ${sidebarCollapsed ? 'min-[860px]:hidden' : ''}`}
                          >
                            {item.label}
                          </span>
                        </span>
                        {!sidebarCollapsed && typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                          <span
                            data-testid={item.badgeTestId}
                            className={`px-1.5 py-0.5 rounded font-mono text-[10px] leading-none shrink-0 tabular-nums ${
                              item.id === 'clubs'
                                ? 'bg-amber-400/20 text-amber-300'
                                : 'bg-white/15 text-[#38BDF8]'
                            }`}
                          >
                            {item.badgeCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-3 border-t border-white/10 shrink-0 space-y-1.5">
          <button
            type="button"
            onClick={() => handleNavClick('/book/sport')}
            title="Public Booking Site"
            aria-label="Public Booking Site"
            onMouseEnter={(e) => showTooltipForTarget(e.currentTarget, 'Public Booking Site')}
            onMouseLeave={() => setCollapsedTooltip(null)}
            onFocus={(e) => showTooltipForTarget(e.currentTarget, 'Public Booking Site')}
            onBlur={() => setCollapsedTooltip(null)}
            className={`w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors flex items-center text-xs font-semibold cursor-pointer ${
              sidebarCollapsed ? 'min-[860px]:justify-center min-[860px]:px-1.5' : 'justify-between'
            }`}
          >
            <span className={sidebarCollapsed ? 'min-[860px]:hidden' : ''}>Public Booking Site</span>
            <ExternalLink className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          </button>
          {!sidebarCollapsed && (
            <p className="px-2.5 text-[10px] text-slate-400">
              LockACourt · AratReserve
            </p>
          )}
        </div>
      </aside>

      {/* Non-clipped Tooltip for Collapsed Desktop Icon Rail */}
      {sidebarCollapsed && collapsedTooltip && (
        <div
          role="tooltip"
          data-testid="collapsed-sidebar-tooltip"
          style={{ top: collapsedTooltip.top, left: collapsedTooltip.left }}
          className="hidden min-[860px]:block fixed -translate-y-1/2 z-[60] pointer-events-none px-2.5 py-1.5 rounded-lg bg-[#051332] text-white text-xs font-bold border border-white/15 shadow-xl whitespace-nowrap"
        >
          {collapsedTooltip.label}
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        {/* Dedicated Portal Top Header (Strictly separate from customer marketing Navbar) */}
        <header
          data-testid="portal-top-header"
          className="sticky top-0 z-30 bg-white border-b border-slate-200 px-3 sm:px-6 h-16 flex items-center justify-between gap-3 shrink-0"
        >
          {/* Left Zone: Mobile Drawer Toggle (< 860px) + Breadcrumb */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              data-testid="mobile-sidebar-toggle"
              aria-label="Open portal navigation"
              aria-expanded={mobileDrawerOpen}
              onClick={() => setMobileDrawerOpen(true)}
              className="min-[860px]:hidden min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl border border-slate-200 text-[#051332] hover:bg-slate-50 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>

            <span className="min-[860px]:hidden shrink-0" aria-hidden="true">
              <BrandLogo variant="sidebar-collapsed" surface="light" />
            </span>

            <nav aria-label="Breadcrumb" className="min-w-0 flex items-center gap-1.5 text-xs">
              <span className="hidden md:inline text-slate-400 font-medium whitespace-nowrap">
                LockACourt Portal
              </span>
              <span className="hidden md:inline text-slate-300">/</span>
              <span className="hidden sm:inline text-slate-500 font-medium whitespace-nowrap">
                {activeMeta.groupTitle}
              </span>
              <span className="hidden sm:inline text-slate-300">/</span>
              <span className="font-extrabold text-[#051332] truncate">{activeMeta.label}</span>
            </nav>
          </div>

          {/* Right Zone: Switchers (when applicable) + Notification Bell + Account / Sign Out */}
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {staffData && staffData.userOrganizations.length > 1 && (
              <div className="relative hidden xl:inline-block">
                <select
                  aria-label="Switch organization"
                  value={staffData.activeOrganization?.id || ''}
                  onChange={(e) => switchOrganization(e.target.value)}
                  className="appearance-none bg-[#F5F7FA] border border-slate-200 rounded-xl pl-3 pr-7 py-1.5 text-xs font-bold text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer max-w-[180px] truncate"
                >
                  {staffData.userOrganizations.map((uo) => (
                    <option key={uo.organization.id} value={uo.organization.id}>
                      {uo.organization.name} ({uo.role})
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-2.5 pointer-events-none" />
              </div>
            )}

            {staffData && staffData.availableFacilities.length > 1 && (
              <div className="relative inline-block">
                <select
                  aria-label="Switch facility"
                  data-testid="facility-switcher"
                  value={staffData.activeFacility?.id || ''}
                  onChange={(e) => switchFacility(e.target.value)}
                  className="appearance-none bg-[#F5F7FA] border border-slate-200 rounded-xl pl-2.5 sm:pl-3 pr-7 py-1.5 text-xs font-bold text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer max-w-[140px] sm:max-w-[200px] truncate"
                >
                  {staffData.availableFacilities.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-2.5 pointer-events-none" />
              </div>
            )}

            <button
              type="button"
              data-testid="notification-center-trigger"
              aria-label={`Notifications (${unreadNotificationCount} unread)`}
              onClick={() => handleNavClick('/admin/notifications')}
              className={`min-h-[40px] min-w-[40px] px-2.5 rounded-xl border inline-flex items-center justify-center gap-1.5 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                activeModule === 'notifications'
                  ? 'bg-[#051332] text-white border-[#051332]'
                  : 'bg-white hover:bg-slate-50 text-[#051332] border-slate-200'
              }`}
            >
              <Bell className="w-4 h-4 text-[#155DFB]" />
              {unreadNotificationCount > 0 && (
                <span
                  data-testid="notification-unread-badge"
                  className="px-1.5 py-0.5 rounded bg-[#155DFB] text-white font-mono text-[10px] leading-none tabular-nums"
                >
                  {unreadNotificationCount}
                </span>
              )}
            </button>

            <div className="hidden md:flex flex-col items-end leading-tight pl-1">
              <span className="text-xs font-bold text-[#051332] max-w-[170px] truncate">
                {userEmail}
              </span>
              <span className="text-[11px] font-semibold text-slate-500 capitalize">
                {roleLabel}
                {isPreviewOnly ? ' · Preview' : ''}
              </span>
            </div>

            <button
              type="button"
              aria-label="Sign out"
              data-testid="portal-signout-btn"
              onClick={handleSignOut}
              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        {/* Preview-Only Role Switcher (strictly hidden in live authenticated sessions) */}
        {isPreviewOnly && (
          <div
            data-testid="preview-role-bar"
            className="bg-amber-50/70 border-b border-amber-200 px-3 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <span className="font-semibold text-amber-950">
              Preview Environment · Sample {demoProfile?.sportType || 'Venue'} Portal
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-amber-900">Preview Role:</span>
              <div className="inline-flex rounded-lg border border-amber-200 p-0.5 bg-white">
                <button
                  type="button"
                  data-testid="preview-role-owner-btn"
                  onClick={() => setDemoRolePreview('owner')}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                    activePortalRole === 'owner'
                      ? 'bg-[#051332] text-white font-bold'
                      : 'text-slate-600 hover:text-[#051332]'
                  }`}
                >
                  Owner
                </button>
                <button
                  type="button"
                  data-testid="preview-role-staff-btn"
                  onClick={() => setDemoRolePreview('staff')}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                    activePortalRole === 'staff'
                      ? 'bg-[#051332] text-white font-bold'
                      : 'text-slate-600 hover:text-[#051332]'
                  }`}
                >
                  Staff (Masked Finance)
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Main Portal Viewport */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 sm:py-8 max-w-7xl w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
};
