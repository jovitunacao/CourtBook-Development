import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Menu, X, LogOut, LayoutDashboard, ArrowRight } from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';

interface NavbarProps {
  currentTab?: 'home' | 'booking' | 'partners' | 'admin' | 'settings';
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
  const { user, isDemoSession, demoProfile, staffData, onboardingState, signOut } = useSupabaseAuth();

  const currentTab =
    propCurrentTab ||
    (location.pathname.startsWith('/book') || location.pathname === '/directory'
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
  const activeOrgName = isNeedsOnboarding
    ? 'Setup Portal'
    : staffData?.activeOrganization?.name || demoProfile?.orgName || user?.email;

  const isPartnerLanding = currentTab === 'partners';

  const handleNav = (tab: 'home' | 'booking' | 'partners' | 'admin' | 'settings') => {
    setMobileMenuOpen(false);
    if (setCurrentTab && tab !== 'partners') {
      setCurrentTab(tab);
    }

    if (tab === 'home') {
      navigate('/');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'booking') {
      navigate('/book/sport');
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
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200">
      {/* Subtle AratReserve Attribution Bar */}
      <div className="bg-[#101828] text-slate-300 text-[11px] py-1 px-4 text-center font-medium">
        <span>
          <strong className="text-white font-semibold">LockaCourt</strong>
          <span aria-hidden="true" className="mx-1.5 text-slate-500">·</span>
          Sports Court Reservation Platform by{' '}
          <a
            href="https://aratreserve.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-300 hover:text-white underline underline-offset-2 transition-colors"
          >
            AratReserve
          </a>
        </span>
      </div>

      {/* Strict 3-Zone Top Bar */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-8 h-16">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => handleNav('home')}
            className="flex items-center gap-2.5 text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155DFB] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="w-8 h-8 rounded-lg bg-[#155DFB] flex items-center justify-center text-white font-extrabold text-sm tracking-tight group-hover:bg-[#104ad6] transition-colors">
              L
            </span>
            <span className="font-extrabold text-lg tracking-tight text-[#101828] group-hover:text-[#155DFB] transition-colors whitespace-nowrap shrink-0">
              LockaCourt
            </span>
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-semibold"
          >
            <button
              type="button"
              onClick={() => handleNav('home')}
              className={`py-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                currentTab === 'home'
                  ? 'text-[#101828] border-[#155DFB]'
                  : 'text-slate-600 border-transparent hover:text-[#101828] hover:border-slate-300'
              }`}
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => handleNav('booking')}
              className={`py-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                currentTab === 'booking'
                  ? 'text-[#155DFB] border-[#155DFB]'
                  : 'text-slate-600 border-transparent hover:text-[#101828] hover:border-slate-300'
              }`}
            >
              Book a Court
            </button>
            <button
              type="button"
              onClick={() => handleNav('partners')}
              className={`py-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                currentTab === 'partners'
                  ? 'text-[#155DFB] border-[#155DFB]'
                  : 'text-slate-600 border-transparent hover:text-[#101828] hover:border-slate-300'
              }`}
            >
              For Business
            </button>
            {!isAuthenticated && (
              <button
                type="button"
                onClick={() => onOpenAuthModal?.('signin')}
                className="py-1.5 whitespace-nowrap shrink-0 text-slate-600 border-b-2 border-transparent hover:text-[#101828] hover:border-slate-300 transition-colors cursor-pointer"
              >
                Sign In
              </button>
            )}
          </nav>

          {/* Zone 3: Single Primary Action (CTA when public, Portal + Sign out when authenticated) */}
          <div className="hidden md:flex items-center gap-3 shrink-0">
            {isAuthenticated ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleNav('admin')}
                  className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    currentTab === 'admin' || currentTab === 'settings'
                      ? 'bg-[#101828] text-white'
                      : 'bg-[#155DFB] hover:bg-[#104ad6] text-white'
                  }`}
                >
                  <LayoutDashboard className="w-3.5 h-3.5" />
                  <span className="max-w-[140px] truncate">{activeOrgName || 'Management Portal'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => signOut()}
                  aria-label="Sign out"
                  title="Sign out"
                  className="p-2 rounded-xl text-slate-500 hover:text-red-600 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="navbar-primary-cta"
                onClick={handlePrimaryHeaderCta}
                className="px-4 py-2 rounded-xl text-sm font-bold text-white bg-[#155DFB] hover:bg-[#104ad6] whitespace-nowrap shrink-0 transition-colors inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                <span>{isPartnerLanding ? 'Become a Partner' : 'Find Your Court'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Mobile Menu Toggle */}
          <div className="md:hidden flex items-center">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Toggle navigation menu"
              aria-expanded={mobileMenuOpen}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-slate-200 bg-white px-4 py-3.5 space-y-1.5 shadow-lg">
          <button
            type="button"
            onClick={() => handleNav('home')}
            className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center ${
              currentTab === 'home'
                ? 'bg-[#F5F7FA] text-[#101828]'
                : 'text-slate-700 hover:bg-slate-50'
            }`}
          >
            Home
          </button>
          <button
            type="button"
            onClick={() => handleNav('booking')}
            className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center ${
              currentTab === 'booking'
                ? 'bg-blue-50 text-[#155DFB]'
                : 'text-slate-700 hover:bg-slate-50'
            }`}
          >
            Book a Court
          </button>
          <button
            type="button"
            onClick={() => handleNav('partners')}
            className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm flex items-center ${
              currentTab === 'partners'
                ? 'bg-blue-50 text-[#155DFB]'
                : 'text-slate-700 hover:bg-slate-50'
            }`}
          >
            For Business
          </button>

          <div className="pt-2 border-t border-slate-100 space-y-1.5">
            {isAuthenticated ? (
              <>
                <button
                  type="button"
                  onClick={() => handleNav('admin')}
                  className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm bg-[#101828] text-white flex items-center justify-between"
                >
                  <span>Management Portal</span>
                  <span className="text-xs text-slate-300 truncate max-w-[130px]">{activeOrgName}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleNav('settings')}
                  className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm text-slate-700 hover:bg-slate-50 flex items-center"
                >
                  Facility Settings
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    signOut();
                  }}
                  className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm text-red-600 hover:bg-red-50 flex items-center gap-2"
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
                  className="w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl font-semibold text-sm text-slate-700 hover:bg-slate-50 flex items-center"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={handlePrimaryHeaderCta}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl font-bold text-sm bg-[#155DFB] text-white text-center flex items-center justify-center gap-2"
                >
                  <span>{isPartnerLanding ? 'Become a LockaCourt Partner' : 'Find Your Court'}</span>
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
