import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Lock,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  DEFAULT_SHARED_PROFILE_FIELDS,
  MEMBERSHIP_CONSENT_STATEMENT,
  MEMBERSHIP_CONSENT_VERSION,
  isPlayerProfileCompleteForClubApplication,
  submitClubMembershipRequest,
} from '../../lib/clubsService';
import type { ClubMembershipTier, ClubRecord, PlayerProfile } from '../../types/ecosystem';

interface MembershipConsentModalProps {
  isOpen: boolean;
  club: ClubRecord | null;
  playerProfile: PlayerProfile | null;
  tiers?: ClubMembershipTier[];
  initialTierId?: string | null;
  initialNote?: string;
  onClose: () => void;
  onSuccess: (result: { outcome?: string; requestId?: string; clubName: string }) => void;
}

const SHARED_FIELD_LABELS = [
  'Display name (and full name if configured)',
  'Profile photo',
  'City / Municipality',
  'Preferred sports & self-reported skill levels',
  'Playing experience / bio',
  'LockACourt account registration date',
  'Application message & requested tier',
];

export const MembershipConsentModal: React.FC<MembershipConsentModalProps> = ({
  isOpen,
  club,
  playerProfile,
  tiers = [],
  initialTierId = null,
  initialNote = '',
  onClose,
  onSuccess,
}) => {
  const navigate = useNavigate();
  const location = useLocation();

  const [selectedTierId, setSelectedTierId] = useState<string>(initialTierId || '');
  const [note, setNote] = useState<string>(initialNote);
  const [consentChecked, setConsentChecked] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedTierId(initialTierId || tiers[0]?.id || '');
      setNote(initialNote || '');
      setConsentChecked(false);
      setError(null);
    }
  }, [isOpen, club?.id, initialTierId, initialNote, tiers]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, submitting, onClose]);

  if (!isOpen || !club) return null;

  const profileComplete = isPlayerProfileCompleteForClubApplication(playerProfile);
  const returnPath = `${location.pathname}${location.search}`;
  const isOpenPolicy = club.join_policy === 'open';

  const handleCompleteProfileRedirect = () => {
    onClose();
    navigate(
      `/player/profile?returnTo=${encodeURIComponent(returnPath)}&applyClub=${encodeURIComponent(club.id)}`
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileComplete || !consentChecked || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await submitClubMembershipRequest(
        club.id,
        selectedTierId || null,
        note.trim() || null,
        true,
        MEMBERSHIP_CONSENT_VERSION,
        [...DEFAULT_SHARED_PROFILE_FIELDS]
      );
      if (!res.success) {
        setError(res.error || 'Unable to submit membership application.');
        return;
      }
      onSuccess({
        outcome: res.outcome,
        requestId: res.requestId,
        clubName: club.name,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="membership-consent-dialog-title"
      data-testid="membership-consent-modal"
      className="fixed inset-0 z-50 bg-[#051332]/65 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full shadow-2xl overflow-hidden my-auto">
        <div className="px-5 py-4 bg-[#051332] text-white flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#38BDF8]">
              {club.name}
            </p>
            <h2
              id="membership-consent-dialog-title"
              className="text-base font-extrabold tracking-tight truncate"
            >
              Request Club Membership
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close membership dialog"
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!profileComplete ? (
          <div data-testid="profile-incomplete-gate" className="p-6 space-y-5 text-xs">
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-extrabold text-sm text-[#051332]">
                  Please complete your player profile before requesting club membership.
                </p>
                <p className="leading-relaxed text-amber-900">
                  Club administrators rely on your Player Profile name, city, and preferred sports to review applications accurately.
                </p>
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="complete-profile-cta"
                onClick={handleCompleteProfileRedirect}
                className="px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <UserCheck className="w-4 h-4" />
                <span>Complete Player Profile</span>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-4 text-xs">
            <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2">
              <div className="flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
                <p className="font-bold text-[#051332] leading-relaxed">
                  Applying to <span className="text-[#155DFB]">{club.name}</span> will share your basic LockACourt player profile with authorized club administrators and membership officers for review:
                </p>
              </div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1 pl-6 list-disc text-[11px] text-slate-700">
                {SHARED_FIELD_LABELS.map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-start gap-2 text-[11px] text-slate-600">
              <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                Your email address, phone number, residential address, payment details, and private account credentials are <strong>never shared</strong>.
              </span>
            </div>

            {tiers.length > 0 && (
              <div>
                <label
                  htmlFor="consent-tier-select"
                  className="block font-bold text-[#051332] mb-1"
                >
                  Membership Tier
                </label>
                <select
                  id="consent-tier-select"
                  value={selectedTierId}
                  onChange={(e) => setSelectedTierId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold"
                >
                  {tiers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.display_price_label || 'Facility Approved'})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="consent-application-note"
                  className="font-bold text-[#051332]"
                >
                  Reason for joining / message (optional)
                </label>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {note.length} / 500
                </span>
              </div>
              <textarea
                id="consent-application-note"
                rows={3}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value.slice(0, 500))}
                placeholder="Share your playing availability, preferred sports, or introduction..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 resize-none focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
              />
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="membership-consent-checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#155DFB] focus:ring-[#155DFB] cursor-pointer shrink-0"
                />
                <span className="text-[11px] sm:text-xs font-semibold text-[#051332] leading-relaxed">
                  {MEMBERSHIP_CONSENT_STATEMENT}
                </span>
              </label>
              <div className="pl-6 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
                <span>Consent policy version {MEMBERSHIP_CONSENT_VERSION}</span>
                <Link
                  to="/privacy"
                  onClick={onClose}
                  className="font-bold text-[#155DFB] hover:underline"
                >
                  Read Privacy Policy
                </Link>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-900 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span className="font-semibold">{error}</span>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="membership-consent-submit-btn"
                disabled={!consentChecked || submitting}
                className="px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {submitting
                    ? 'Submitting...'
                    : isOpenPolicy
                      ? 'Confirm & Join Club'
                      : 'Submit Application'}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
