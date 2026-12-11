// ==============================================================================
// LockaCourt — Role Selection Onboarding Entry (/register)
// Offers non-exclusive entry for "I'm a Player" vs "I'm a Court Owner".
// Preserves Partner commission transparency & OwnerOnboardingWizard routing.
// ==============================================================================

import React from 'react';
import { useNavigate } from 'react-router-dom';
import { User, Building2, ArrowRight, CheckCircle2, Trophy, ShieldCheck, ArrowLeft } from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';

interface RegisterRoleSelectionPageProps {
  onSelectPlayerSignup: () => void;
  onSelectPartnerSignup: () => void;
  onOpenSignIn: () => void;
}

export const RegisterRoleSelectionPage: React.FC<RegisterRoleSelectionPageProps> = ({
  onSelectPlayerSignup,
  onSelectPartnerSignup,
  onOpenSignIn,
}) => {
  const navigate = useNavigate();
  const { user, accountCapabilities } = useSupabaseAuth();

  return (
    <div className="min-h-[calc(100vh-180px)] bg-[#F5F7FA] py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl mx-auto space-y-8">
        <div className="space-y-3 text-center max-w-2xl mx-auto">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-[#051332] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Home</span>
          </button>
          <p className="text-xs font-extrabold uppercase tracking-wider text-[#155DFB]">
            Choose Your LockACourt Experience
          </p>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-[#051332] tracking-tight">
            Join LockACourt
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Whether you play weekly doubles or manage a multi-court sports hub, one LockACourt account lets you grow across both worlds.
          </p>
        </div>

        {user && (
          <div className="bg-white border border-blue-200 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-700">
              Signed in as <strong className="text-[#051332]">{user.email}</strong>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => navigate('/player')}
                className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer"
              >
                Open Player Portal
              </button>
              {accountCapabilities?.has_org_membership ? (
                <button
                  type="button"
                  onClick={() => navigate('/admin')}
                  className="px-4 py-2 rounded-xl bg-[#051332] hover:bg-[#0a2152] text-white text-xs font-bold cursor-pointer"
                >
                  Open Partner Portal
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate('/admin')}
                  className="px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-[#051332] text-xs font-bold cursor-pointer"
                >
                  Register a Venue
                </button>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
          {/* Option 1: Player Account */}
          <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-7 shadow-xs flex flex-col justify-between space-y-6">
            <div className="space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-100 text-[#155DFB] flex items-center justify-center">
                <Trophy className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-xl font-extrabold text-[#051332]">I&apos;m a Player</h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Book courts faster, keep your Player ID QR, join sports clubs, track Open Play stats, and connect with players nearby.
                </p>
              </div>
              <ul className="space-y-2 text-xs text-slate-700 pt-2 border-t border-slate-100">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>Sports profile, verified skill level &amp; Player ID QR pass</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>Club memberships, Open Play QR check-in &amp; live court boards</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>Verified match history &amp; authoritative win/loss statistics</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              data-testid="register-player-btn"
              onClick={() => {
                if (user) {
                  navigate('/player');
                } else {
                  onSelectPlayerSignup();
                }
              }}
              className="w-full min-h-[46px] py-3 px-4 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <User className="w-4 h-4" />
              <span>{user ? 'Go to Player Portal' : 'Continue as a Player'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Option 2: Court Owner / Partner Account */}
          <div className="bg-[#051332] text-white rounded-2xl border border-white/10 p-6 sm:p-7 shadow-sm flex flex-col justify-between space-y-6">
            <div className="space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-white/10 border border-white/15 text-[#38BDF8] flex items-center justify-center">
                <Building2 className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-xl font-extrabold text-white">I&apos;m a Court Owner</h2>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  Launch your venue portal with online HitPay bookings, QR check-in, Open Play matchmaking, club management, and transparent 5% commission.
                </p>
              </div>
              <ul className="space-y-2 text-xs text-slate-200 pt-2 border-t border-white/10">
                <li className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" />
                  <span>Zero monthly subscription · 5% per successful paid booking</span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" />
                  <span>Live schedule calendar, QR scanner &amp; immutable ledger</span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" />
                  <span>Manage clubs, membership tiers &amp; smart Open Play rotations</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              data-testid="register-owner-btn"
              onClick={onSelectPartnerSignup}
              className="w-full min-h-[46px] py-3 px-4 rounded-xl bg-white hover:bg-slate-100 text-[#051332] text-sm font-extrabold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Building2 className="w-4 h-4" />
              <span>Register My Facility</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {!user && (
          <div className="text-center text-xs text-slate-600">
            Already have a LockACourt account?{' '}
            <button
              type="button"
              onClick={onOpenSignIn}
              className="font-bold text-[#155DFB] hover:underline cursor-pointer"
            >
              Sign in here
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
