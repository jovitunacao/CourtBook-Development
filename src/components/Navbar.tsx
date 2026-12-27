import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Menu, X, LogOut, LayoutDashboard, ArrowRight, User } from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { BrandLogo } from './BrandLogo';
import { isOpenPlayBuildFlagEnabled } from '../types/openPlay';
import { isClubsEnabled, isPlayerAccountsEnabled, isRebookEnabled } from '../lib/featureFlags';

type NavbarTab =
  | 'home'
  | 'booking'
  | 'rebook'
  | 'open-play'
  | 'clubs'
  | 'find-booking'
  | 'partners'
  | 'register'
  | 'player'
  | 'admin'
  | 'settings';

interface NavbarProps {
  currentTab?: 'home' | 'booking' | 'open-play' | 'find-booking' | 'partners' | 'admin' | 'settings';
  setCurrentTab?: (tab: 'home' | 'booking' | 'admin' | 'settings') => void;
  activeReservationsCount?: number;
  facilityName?: string;
  onOpenAuthModal?: (mode?: 'signin' | 'register') => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentTab: propCurrentTab,
  setCurrentTab,
  onOpenAuthModal,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const { user, isDemoSession, demoProfile, staffData, onboardingState, accountCapabilities, signOut } =
    useSupabaseAuth();

  const showOpenPlay = isOpenPlayBuildFlagEnabled();
  const showClubs = isClubsEnabled();
  const showPlayerAccounts = isPlayerAccountsEnabled();
  const showRebook = isRebookEnabled();

  const currentTab: NavbarTab =
    propCurrentTab ||
    (location.pathname.startsWith('/rebook')
      ? 'rebook'
      : location.pathname.startsWith('/open-play')
      ? 'open-play'
      : location.pathname.startsWith('/clubs')
      ? 'clubs'
      : location.pathname.startsWith('/find-booking')
      ? 'find-booking'
      : location.pathname.startsWith('/register')
      ? 'register'
      : location.pathname.startsWith('/player')
      ? 'player'
      : location.pathname.startsWith('/book') || location.pathname === '/directory'
      ? 'booking'
      : location.pathname.startsWith('/partners')
      ? 'partners'
      : location.pathname.startsWith('/admin')
      ? 'admin'
      : location.pathname.startsWith('/settings')
      ? 'settings'
      : 'home');

  const isAuthenticated = Boolean(user || isDemoSession);
  const isNeedsOnboarding = Boolean(user && onboardingState === 'needs_onboarding');
  const hasOrgMembership = Boolean(
    isDemoSession || accountCapabilities?.has_org_membership || staffData?.activeOrganization
  );
  const hasClubOfficer = Boolean(accountCapabilities?.is_club_officer);
  const showPartnerButton = !showPlayerAccounts || hasOrgMembership || hasClubOfficer || !isNeedsOnboarding;
  const activeOrgName = isNeedsOnboarding
    ? 'Setup Portal'
    : staffData?.activeOrganization?.name || demoProfile?.orgName || user?.email;

  const isPartnerLanding = currentTab === 'partners';

  const handleNav = (tab: NavbarTab) => {
    setMobileMenuOpen(false);
    if (
      setCurrentTab &&
      (tab === 'home' || tab === 'booking' || tab === 'admin' || tab === 'settings')
    ) {
      setCurrentTab(tab);
    }

    if (tab === 'home') {
      navigate('/');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'booking') {
      navigate('/book/sport');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'rebook') {
      navigate('/rebook');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'open-play') {
      navigate('/open-play');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'clubs') {
      navigate('/clubs');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'find-booking') {
      navigate('/find-booking');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'register') {
      navigate('/register');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'player') {
      navigate('/player');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'partners') {
      navigate('/partners');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'admin') {
      navigate('/admin');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'settings') {
      navigate('/settings');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handlePrimaryHeaderCta = () => {
    setMobileMenuOpen(false);
    if (isPartnerLanding) {
      onOpenAuthModal?.('register');
      return;
    }
    navigate('/book/sport');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <header className="sticky top-0 z-40 bg-[#051332] text-white border-b border-white/10 shadow-sm">
      {/* Subtle AratReserve Attribution Bar */}
      <div className="bg-[#030d24] border-b border-white/10 text-slate-300 text-[11px] py-1 px-3 text-center font-medium leading-tight">
        <span>
          <strong className="text-white font-semibold">LockACourt</strong>
          <span aria-hidden="true" className="mx-1.5 text-slate-500">·</span>
          Sports Court Reservation Platform by{' '}
          <a
            href="https://aratreserve.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#38BDF8] hover:text-white underline underline-offset-2 transition-colors"
          >
            AratReserve
          </a>
        </span>
      </div>

      {/* Clean 3-Zone Top Bar */}
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-4 lg:gap-6 xl:gap-8 h-[60px] md:h-[76px]">
          {/* Zone 1: Prominent Unboxed Brand Logo */}
          <button
            type="button"
            onClick={() => handleNav('home')}
            aria-label="LockACourt Home"
            data-testid="navbar-brand-logo-btn"
            className="flex items-center text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-opacity hover:opacity-95"
          >
            <BrandLogo variant="header" surface="dark" />
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links */}
          <nav
            aria-label="Primary navigation"
            className="hidden lg:flex items-center gap-5 xl:gap-7 text-sm font-semibold"
          >
            <button
              type="button"
              onClick={() => handleNav('home')}
              className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                currentTab === 'home'
                  ? 'text-white border-[#38BDF8]'
                  : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
              }`}
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => handleNav('booking')}
              className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                currentTab === 'booking'
                  ? 'text-white border-[#38BDF8]'
                  : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
              }`}
            >
              Book a Court
            </button>
            {showRebook && (
              <button
                type="button"
                data-testid="navbar-rebook-link"
                onClick={() => handleNav('rebook')}
                className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  currentTab === 'rebook'
                    ? 'text-white border-[#38BDF8]'
                    : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
                }`}
              >
                Rebook
              </button>
            )}
            {showOpenPlay && (
              <button
                type="button"
                data-testid="navbar-open-play-link"
                onClick={() => handleNav('open-play')}
                className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  currentTab === 'open-play'
                    ? 'text-white border-[#38BDF8]'
                    : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
                }`}
              >
                Open Play
              </button>
            )}
            {showClubs && (
              <button
                type="button"
                data-testid="navbar-clubs-link"
                onClick={() => handleNav('clubs')}
                className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  currentTab === 'clubs'
                    ? 'text-white border-[#38BDF8]'
                    : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
                }`}
              >
                Clubs
              </button>
            )}
            <button
              type="button"
              data-testid="navbar-find-booking-link"
              onClick={() => handleNav('find-booking')}
              className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                currentTab === 'find-booking'
                  ? 'text-white border-[#38BDF8]'
                  : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
              }`}
            >
              Find My Booking
            </button>
            <button
              type="button"
              onClick={() => handleNav('partners')}
              className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                currentTab === 'partners'
                  ? 'text-white border-[#38BDF8]'
                  : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
              }`}
            >
              For Business
            </button>
            {!isAuthenticated && (
              <>
                <button
                  type="button"
                  onClick={() => onOpenAuthModal?.('signin')}
                  className="py-2 whitespace-nowrap shrink-0 text-slate-300 border-b-2 border-transparent hover:text-white hover:border-white/35 transition-colors cursor-pointer"
                >
                  Sign In
                </button>
                {showPlayerAccounts && (
                  <button
                    type="button"
                    data-testid="navbar-register-link"
                    onClick={() => handleNav('register')}
                    className={`py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                      currentTab === 'register'
                        ? 'text-white border-[#38BDF8]'
                        : 'text-slate-300 border-transparent hover:text-white hover:border-white/35'
                    }`}
                  >
                    Register
                  </button>
                )}
              </>
            )}
          </nav>

          {/* Zone 3: Single / Dual-Role Primary Action */}
          <div className="hidden lg:flex items-center gap-2.5 shrink-0">
            {isAuthenticated ? (
              <div className="flex items-center gap-2">
                {showPlayerAccounts && !isDemoSession && (
                  <button
                    type="button"
                    data-testid="navbar-player-portal-btn"
                    onClick={() => handleNav('player')}
                    className={`px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      currentTab === 'player'
                        ? 'bg-[#38BDF8] text-[#051332]'
                        : 'bg-white/10 hover:bg-white/20 text-white border border-white/15'
                    }`}
                  >
                    <User className="w-3.5 h-3.5" />
                    <span>Player Portal</span>
                  </button>
                )}
                {showPartnerButton && (
                  <button
                    type="button"
                    onClick={() => handleNav('admin')}
                    className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      currentTab === 'admin' || currentTab === 'settings'
                        ? 'bg-[#38BDF8] text-[#051332]'
                        : 'bg-[#155DFB] hover:bg-[#2a6eff] text-white'
                    }`}
                  >
                    <LayoutDashboard className="w-3.5 h-3.5" />
                    <span className="max-w-[150px] truncate">{activeOrgName || 'Management Portal'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => signOut()}
                  aria-label="Sign out"
                  title="Sign out"
                  className="p-2.5 rounded-xl text-slate-300 hover:text-red-300 hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="navbar-primary-cta"
                onClick={handlePrimaryHeaderCta}
                className="px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-[#155DFB] hover:bg-[#2a6eff] whitespace-nowrap shrink-0 transition-colors inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <span>{isPartnerLanding ? 'Become a Partner' : 'Find Your Court'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Mobile Menu Toggle */}
          <div className="lg:hidden flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Toggle navigation menu"
              aria-expanded={mobileMenuOpen}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-white/10 bg-[#051332] px-4 py-3.5 space-y-1.5 shadow-xl">
          <button
            type="button"
            onClick={() => handleNav('home')}
            className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center transition-colors ${
              currentTab === 'home'
                ? 'bg-[#155DFB]/20 text-[#38BDF8] border border-[#38BDF8]/30'
                : 'text-slate-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            Home
          </button>
          <button
            type="button"
            onClick={() => handleNav('booking')}
            className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center transition-colors ${
              currentTab === 'booking'
                ? 'bg-[#155DFB]/20 text-[#38BDF8] border border-[#38BDF8]/30'
                : 'text-slate-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            Book a Court
          </button>
          {showOpenPlay && (
            <button
              type="button"
              data-testid="mobile-open-play-link"
              onClick={() => handleNav('open-play')}
              className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center transition-colors ${
                currentTab === 'open-play'
                  ? 'bg-[#155DFB]/20 text-[#38BDF8] border border-[#38BDF8]/30'
                  : 'text-slate-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              Open Play
            </button>
          )}
          {showClubs && (
            <button
              type="button"
              data-testid="mobile-clubs-link"
              onClick={() => handleNav('clubs')}
              className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center transition-colors ${
                currentTab === 'clubs'
                  ? 'bg-[#155DFB]/20 text-[#38BDF8] border border-[#38BDF8]/30'
                  : 'text-slate-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              Clubs
            </button>
          )}
          <button
            type="button"
            data-testid="mobile-find-booking-link"
            onClick={() => handleNav('find-booking')}
            className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center transition-colors ${
              currentTab === 'find-booking'
                ? 'bg-[#155DFB]/20 text-[#38BDF8] border border-[#38BDF8]/30'
                : 'text-slate-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            Find My Booking
          </button>
          <button
            type="button"
            onClick={() => handleNav('partners')}
            className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center transition-colors ${
              currentTab === 'partners'
                ? 'bg-[#155DFB]/20 text-[#38BDF8] border border-[#38BDF8]/30'
                : 'text-slate-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            For Business
          </button>

          <div className="pt-2 border-t border-white/10 space-y-1.5">
            {isAuthenticated ? (
              <>
                {showPlayerAccounts && !isDemoSession && (
                  <button
                    type="button"
                    onClick={() => handleNav('player')}
                    className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm bg-white/10 text-white border border-white/15 flex items-center justify-between gap-2"
                  >
                    <span>Player Portal</span>
                  </button>
                )}
                {showPartnerButton && (
                  <button
                    type="button"
                    onClick={() => handleNav('admin')}
                    className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm bg-[#155DFB] text-white flex items-center justify-between gap-2"
                  >
                    <span>Management Portal</span>
                    <span className="text-xs text-blue-100 truncate max-w-[130px]">{activeOrgName}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleNav('settings')}
                  className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm text-slate-200 hover:bg-white/10 flex items-center"
                >
                  Facility Settings
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    signOut();
                  }}
                  className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm text-red-300 hover:bg-red-500/15 flex items-center gap-2"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign Out</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenAuthModal?.('signin');
                  }}
                  className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm text-slate-200 hover:bg-white/10 flex items-center"
                >
                  Sign In
                </button>
                {showPlayerAccounts && (
                  <button
                    type="button"
                    onClick={() => handleNav('register')}
                    className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm text-slate-200 hover:bg-white/10 flex items-center"
                  >
                    Register
                  </button>
                )}
                <button
                  type="button"
                  onClick={handlePrimaryHeaderCta}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl font-bold text-sm bg-[#155DFB] hover:bg-[#2a6eff] text-white text-center flex items-center justify-center gap-2"
                >
                  <span>{isPartnerLanding ? 'Become a LockACourt Partner' : 'Find Your Court'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
};
