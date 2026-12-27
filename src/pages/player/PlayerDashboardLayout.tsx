import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutGrid,
  CalendarCheck,
  Trophy,
  Compass,
  Award,
  Users,
  History,
  BarChart3,
  UserCircle,
  SlidersHorizontal,
  Menu,
  X,
  LogOut,
  LogIn,
  Building2,
  ExternalLink,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowLeft,
  QrCode,
  Bell,
  CheckCheck,
  ArrowLeftRight,
} from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import { formatManilaDateTime } from '../../lib/openPlayService';
import {
  isClubsEnabled,
  isCommunityEnabled,
  isOpenPlayEcosystemEnabled,
  isRebookEnabled,
} from '../../lib/featureFlags';

export type PlayerSectionId =
  | 'overview'
  | 'bookings'
  | 'rebook'
  | 'open-play'
  | 'discover-clubs'
  | 'my-clubs'
  | 'community'
  | 'history'
  | 'stats'
  | 'profile'
  | 'settings';

export function resolvePlayerSectionFromPath(pathname: string): PlayerSectionId {
  if (pathname.startsWith('/player/bookings')) return 'bookings';
  if (pathname.startsWith('/player/rebook')) return isRebookEnabled() ? 'rebook' : 'overview';
  if (pathname.startsWith('/player/open-play')) return 'open-play';
  if (pathname.startsWith('/player/discover-clubs')) return 'discover-clubs';
  if (pathname.startsWith('/player/clubs')) return 'my-clubs';
  if (pathname.startsWith('/player/community')) return isCommunityEnabled() ? 'community' : 'overview';
  if (pathname.startsWith('/player/history')) return 'history';
  if (pathname.startsWith('/player/stats')) return 'stats';
  if (pathname.startsWith('/player/profile')) return 'profile';
  if (pathname.startsWith('/player/settings')) return 'settings';
  return 'overview';
}

interface PlayerDashboardLayoutProps {
  onOpenAuthModal: (mode?: 'signin' | 'register', accountType?: 'player' | 'partner') => void;
  children: React.ReactNode;
}

export const PlayerDashboardLayout: React.FC<PlayerDashboardLayoutProps> = ({
  onOpenAuthModal,
  children,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    isDemoSession,
    accountCapabilities,
    playerProfile,
    playerDbNotifications,
    playerDbUnreadCount,
    markDbNotifRead,
    markAllDbNotifsRead,
    signOut,
  } = useSupabaseAuth();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);
  const activeSection = resolvePlayerSectionFromPath(location.pathname);

  useEffect(() => {
    setMobileOpen(false);
    setNotifOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!mobileOpen && !notifOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setNotifOpen(false);
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (
        notifOpen &&
        notifContainerRef.current &&
        !notifContainerRef.current.contains(e.target as Node)
      ) {
        setNotifOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [mobileOpen, notifOpen]);

  const showClubs = isClubsEnabled();
  const showOpenPlay = isOpenPlayEcosystemEnabled();
  const showCommunity = isCommunityEnabled();
  const showRebook = isRebookEnabled();

  const navGroups = useMemo(() => {
    const playItems: Array<{
      id: PlayerSectionId;
      label: string;
      path: string;
      icon: React.ComponentType<{ className?: string }>;
    }> = [
      { id: 'overview', label: 'Overview', path: '/player', icon: LayoutGrid },
      { id: 'bookings', label: 'My Bookings', path: '/player/bookings', icon: CalendarCheck },
      ...(showRebook
        ? [{ id: 'rebook' as const, label: 'Rebook & Transfers', path: '/player/rebook', icon: ArrowLeftRight }]
        : []),
      ...(showOpenPlay
        ? [{ id: 'open-play' as const, label: 'My Open Play', path: '/player/open-play', icon: Trophy }]
        : []),
      { id: 'history', label: 'Match History', path: '/player/history', icon: History },
      { id: 'stats', label: 'Player Stats', path: '/player/stats', icon: BarChart3 },
    ];

    const clubItems: Array<{
      id: PlayerSectionId;
      label: string;
      path: string;
      icon: React.ComponentType<{ className?: string }>;
    }> = [
      ...(showClubs
        ? [
            { id: 'discover-clubs' as const, label: 'Discover Clubs', path: '/player/discover-clubs', icon: Compass },
            { id: 'my-clubs' as const, label: 'My Clubs', path: '/player/clubs', icon: Award },
          ]
        : []),
      ...(showCommunity
        ? [{ id: 'community' as const, label: 'Community', path: '/player/community', icon: Users }]
        : []),
    ];

    const accountItems: Array<{
      id: PlayerSectionId;
      label: string;
      path: string;
      icon: React.ComponentType<{ className?: string }>;
    }> = [
      { id: 'profile', label: 'My Profile & QR ID', path: '/player/profile', icon: UserCircle },
      { id: 'settings', label: 'Privacy & Settings', path: '/player/settings', icon: SlidersHorizontal },
    ];

    return [
      { title: 'Play & Bookings', items: playItems },
      ...(clubItems.length > 0 ? [{ title: 'Clubs & Community', items: clubItems }] : []),
      { title: 'Account', items: accountItems },
    ];
  }, [showClubs, showOpenPlay, showCommunity, showRebook]);

  const activeTitle = useMemo(() => {
    for (const g of navGroups) {
      const match = g.items.find((i) => i.id === activeSection);
      if (match) return match.label;
    }
    return 'Player Portal';
  }, [navGroups, activeSection]);

  const hasPartnerPortal = Boolean(
    accountCapabilities?.has_org_membership || accountCapabilities?.is_club_officer
  );

  if (!user || isDemoSession) {
    return (
      <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-14 px-4 sm:px-6 lg:px-8 flex items-center justify-center">
        <div
          data-testid="player-portal-auth-gate"
          className="max-w-lg w-full bg-white rounded-2xl border border-slate-200 p-7 sm:p-9 shadow-sm space-y-6"
        >
          <div className="space-y-4">
            <BrandLogo variant="gate" surface="light" />
            <div className="flex items-start gap-4">
              <div className="w-11 h-11 rounded-xl bg-[#051332] text-white flex items-center justify-center shrink-0">
                <QrCode className="w-5 h-5 text-[#38BDF8]" />
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
                  Player Portal
                </p>
                <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
                  Sign in to open your Player Portal
                </h1>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Manage your booking passes, Player ID QR, club memberships, Open Play queue, and match history. Guest booking checkout remains available anytime without an account.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <button
              type="button"
              onClick={() => onOpenAuthModal('signin', 'player')}
              className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>Player Sign In</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenAuthModal('register', 'player')}
              className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-[#051332] text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <span>Create Player Account</span>
            </button>
          </div>

          <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="text-slate-600 hover:text-[#051332] flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Home</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/book/sport')}
              className="text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
            >
              Continue as Guest Booking
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] min-[860px]:flex">
      {mobileOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-40 bg-[#051332]/60 backdrop-blur-[1px] min-[860px]:hidden"
        />
      )}

      <aside
        data-testid="player-portal-nav"
        aria-label="Player Portal Sidebar"
        className={`fixed inset-y-0 left-0 z-50 w-[260px] bg-[#051332] text-white border-r border-white/10 flex flex-col justify-between transition-[transform,width] duration-200 ease-out ${
          mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
        } min-[860px]:translate-x-0 min-[860px]:sticky min-[860px]:top-0 min-[860px]:h-screen min-[860px]:shrink-0 ${
          collapsed ? 'min-[860px]:w-[68px]' : 'min-[860px]:w-[260px]'
        }`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          <div
            className={`px-3.5 py-4 border-b border-white/10 flex items-center justify-between gap-2 shrink-0 ${
              collapsed ? 'min-[860px]:flex-col min-[860px]:gap-2.5 min-[860px]:px-2' : ''
            }`}
          >
            <button
              type="button"
              onClick={() => navigate('/player')}
              aria-label="LockACourt Player Portal"
              className="flex items-center cursor-pointer"
            >
              <span className="min-[860px]:hidden">
                <BrandLogo variant="sidebar-expanded" surface="dark" />
              </span>
              <span className="hidden min-[860px]:inline-flex">
                <BrandLogo
                  variant={collapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}
                  surface="dark"
                />
              </span>
            </button>

            <button
              type="button"
              onClick={() => setCollapsed((p) => !p)}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden min-[860px]:inline-flex min-w-[34px] min-h-[34px] items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation"
              className="min-[860px]:hidden min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {!collapsed && (
            <div className="mx-3 mt-3 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 space-y-0.5 shrink-0">
              <p className="text-xs font-bold text-white truncate">
                {playerProfile?.display_name || user.email?.split('@')[0] || 'LockACourt Player'}
              </p>
              <p className="text-[11px] text-[#38BDF8] font-semibold truncate">
                Player Account
                {playerProfile?.city ? ` · ${playerProfile.city}` : ''}
              </p>
            </div>
          )}

          <nav aria-label="Player navigation" className="flex-1 overflow-y-auto py-3 px-3 space-y-5">
            {navGroups.map((group) => (
              <div key={group.title} className="space-y-1">
                {!collapsed ? (
                  <p className="px-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {group.title}
                  </p>
                ) : (
                  <div className="mx-2 my-1 border-t border-white/10" aria-hidden="true" />
                )}
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`player-nav-${item.id}`}
                        onClick={() => navigate(item.path)}
                        title={item.label}
                        className={`w-full min-h-[40px] px-2.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                          collapsed ? 'min-[860px]:justify-center min-[860px]:px-2' : ''
                        } ${
                          active
                            ? 'bg-[#155DFB] text-white font-bold'
                            : 'text-slate-300 hover:text-white hover:bg-white/10'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className={`truncate ${collapsed ? 'min-[860px]:hidden' : ''}`}>
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        <div className="p-3 border-t border-white/10 space-y-1.5 shrink-0">
          {hasPartnerPortal && (
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className={`w-full min-h-[36px] px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white transition-colors flex items-center gap-2 text-xs font-bold cursor-pointer ${
                collapsed ? 'min-[860px]:justify-center min-[860px]:px-1.5' : 'justify-between'
              }`}
            >
              <span className={collapsed ? 'min-[860px]:hidden' : ''}>Switch to Partner Portal</span>
              <Building2 className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/book/sport')}
            className={`w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors flex items-center text-xs font-semibold cursor-pointer ${
              collapsed ? 'min-[860px]:justify-center min-[860px]:px-1.5' : 'justify-between'
            }`}
          >
            <span className={collapsed ? 'min-[860px]:hidden' : ''}>Book a Court</span>
            <ExternalLink className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-3 sm:px-6 h-16 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open player menu"
              className="min-[860px]:hidden min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl border border-slate-200 text-[#051332] hover:bg-slate-50 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0 flex items-center gap-1.5 text-xs">
              <span className="hidden sm:inline text-slate-400 font-medium">Player Portal</span>
              <span className="hidden sm:inline text-slate-300">/</span>
              <span className="font-extrabold text-[#051332] truncate">{activeTitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="relative" ref={notifContainerRef}>
              <button
                type="button"
                data-testid="player-notification-trigger"
                aria-label="Player notifications"
                aria-expanded={notifOpen}
                onClick={() => setNotifOpen((prev) => !prev)}
                className="relative min-w-[38px] min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-[#051332] inline-flex items-center justify-center cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {playerDbUnreadCount > 0 && (
                  <span
                    data-testid="player-notification-badge"
                    className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-extrabold flex items-center justify-center tabular-nums"
                  >
                    {playerDbUnreadCount > 99 ? '99+' : playerDbUnreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div
                  data-testid="player-notifications-dropdown"
                  className="absolute right-0 mt-2 w-80 sm:w-96 bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden z-50"
                >
                  <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-[#F5F7FA]">
                    <div>
                      <p className="text-xs font-extrabold text-[#051332]">Notifications</p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {playerDbUnreadCount} unread update{playerDbUnreadCount === 1 ? '' : 's'}
                      </p>
                    </div>
                    {playerDbUnreadCount > 0 && (
                      <button
                        type="button"
                        data-testid="player-mark-all-read-btn"
                        onClick={() => void markAllDbNotifsRead('player')}
                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-[#155DFB] hover:bg-blue-50 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        <span>Mark all read</span>
                      </button>
                    )}
                  </div>

                  <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
                    {playerDbNotifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">
                        No notifications yet. Membership updates and club responses will appear here.
                      </div>
                    ) : (
                      playerDbNotifications.map((n) => {
                        const isUnread = !n.read_at;
                        const safeTarget =
                          n.target_path && n.target_path.startsWith('/') && !n.target_path.startsWith('//')
                            ? n.target_path
                            : '/player/clubs';
                        return (
                          <div
                            key={n.id}
                            className={`p-3.5 text-xs space-y-1.5 transition-colors ${
                              isUnread ? 'bg-blue-50/40' : 'bg-white'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  if (isUnread) void markDbNotifRead(n.id);
                                  setNotifOpen(false);
                                  navigate(safeTarget);
                                }}
                                className="text-left space-y-1 flex-1 cursor-pointer"
                              >
                                <div className="flex items-center gap-1.5">
                                  {isUnread && (
                                    <span className="w-2 h-2 rounded-full bg-[#155DFB] shrink-0" />
                                  )}
                                  <p className="font-extrabold text-[#051332]">{n.title}</p>
                                </div>
                                <p className="text-slate-600 leading-relaxed">{n.message}</p>
                                <p className="text-[10px] text-slate-400">
                                  {formatManilaDateTime(n.created_at)}
                                </p>
                              </button>
                              {isUnread && (
                                <button
                                  type="button"
                                  onClick={() => void markDbNotifRead(n.id)}
                                  className="text-[10px] font-bold text-[#155DFB] hover:underline shrink-0 cursor-pointer"
                                >
                                  Mark read
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            {hasPartnerPortal && (
              <button
                type="button"
                onClick={() => navigate('/admin')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#051332] text-xs font-bold cursor-pointer"
              >
                <Building2 className="w-3.5 h-3.5 text-[#155DFB]" />
                <span>Partner Portal</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/book/sport')}
              className="px-3 py-1.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer"
            >
              Book Court
            </button>
            <button
              type="button"
              onClick={() => signOut()}
              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-red-50 hover:text-red-700 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 sm:py-8 max-w-7xl w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
};
