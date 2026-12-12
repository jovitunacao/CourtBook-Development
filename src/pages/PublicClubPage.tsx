import React, { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Award,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Gift,
  MapPin,
  Megaphone,
  Users,
  Copy,
  Check,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import {
  fetchMyClubMembershipsAndRequests,
  fetchPublicClubDetail,
  getClubPublicUrl,
  resolveClubMediaUrl,
  type PublicClubDetail,
} from '../lib/clubsService';
import { MembershipConsentModal } from '../components/clubs/MembershipConsentModal';
import { formatManilaDate, formatManilaTime } from '../lib/openPlayService';

interface PublicClubPageProps {
  onOpenAuthModal: (mode?: 'signin' | 'register', accountType?: 'player' | 'partner') => void;
}

export const PublicClubPage: React.FC<PublicClubPageProps> = ({ onOpenAuthModal }) => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isDemoSession, playerProfile, refreshPlayerProfile } = useSupabaseAuth();

  const [detail, setDetail] = useState<PublicClubDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedTierId, setSelectedTierId] = useState<string>('');
  const [note, setNote] = useState('');
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isActiveMember, setIsActiveMember] = useState(false);
  const [hasPendingReq, setHasPendingReq] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const loadDetail = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPublicClubDetail(slug);
      if (res.error || !res.detail?.club) {
        setError(res.error || 'This club is private, unpublished, archived, or does not exist.');
        setDetail(null);
      } else {
        setDetail(res.detail);
        if (res.detail.tiers.length > 0) {
          setSelectedTierId(res.detail.tiers[0].id);
        }
        if (user && !isDemoSession) {
          const myRes = await fetchMyClubMembershipsAndRequests();
          setIsActiveMember(
            myRes.memberships.some((m) => m.club_id === res.detail!.club.id && m.status === 'active')
          );
          setHasPendingReq(
            myRes.requests.some((r) => r.club_id === res.detail!.club.id && r.status === 'pending')
          );
        }
      }
    } finally {
      setLoading(false);
    }
  }, [slug, user, isDemoSession]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const applyClubId = params.get('applyClub');
    if (applyClubId && detail?.club && detail.club.id === applyClubId && user && !isDemoSession) {
      setConsentModalOpen(true);
      params.delete('applyClub');
      const nextSearch = params.toString();
      navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ''}`, { replace: true });
    }
  }, [location.pathname, location.search, detail?.club, user, isDemoSession, navigate]);

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    if (!user || isDemoSession) {
      onOpenAuthModal('signin', 'player');
      return;
    }
    setFeedback(null);
    void refreshPlayerProfile();
    setConsentModalOpen(true);
  };

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-14 text-center text-xs text-slate-500">
        Loading club showcase...
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="max-w-xl mx-auto px-4 py-14 text-center space-y-4">
        <AlertCircle className="w-8 h-8 text-slate-400 mx-auto" />
        <p className="text-sm font-bold text-[#051332]">{error || 'Club not found'}</p>
        <button
          type="button"
          onClick={() => navigate('/clubs')}
          className="px-4 py-2 rounded-xl bg-[#051332] text-white text-xs font-bold cursor-pointer"
        >
          Back to Clubs Directory
        </button>
      </div>
    );
  }

  const { club, tiers, benefits, announcements, events } = detail;
  const coverUrl = resolveClubMediaUrl(club.cover_path);
  const logoUrl = resolveClubMediaUrl(club.logo_path);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(getClubPublicUrl(club.slug));
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      // Clipboard blocked in strict iframe
    }
  };

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA]">
      <section className="bg-[#051332] text-white border-b border-white/10">
        {coverUrl && (
          <div className="h-44 sm:h-56 w-full overflow-hidden border-b border-white/10">
            <img
              src={coverUrl}
              alt={`${club.name} cover`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover opacity-85"
            />
          </div>
        )}
        <div className="max-w-5xl mx-auto py-8 sm:py-10 px-4 sm:px-6 lg:px-8 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => navigate('/clubs')}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All Clubs</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white cursor-pointer"
            >
              {copiedUrl ? <Check className="w-3.5 h-3.5 text-[#38BDF8]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedUrl ? 'Link Copied' : 'Copy Club Link'}</span>
            </button>
          </div>

          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="flex items-start gap-4">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt={`${club.name} logo`}
                  referrerPolicy="no-referrer"
                  className="w-16 h-16 rounded-2xl object-cover border border-white/20 shrink-0 bg-white"
                />
              ) : (
                <div className="w-16 h-16 rounded-2xl bg-white/10 border border-white/15 text-white font-extrabold text-xl flex items-center justify-center shrink-0">
                  {club.name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-[#38BDF8]">
                  {club.sport_focus.join(' · ') || 'Sports Club'}
                </p>
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">{club.name}</h1>
                {club.description && (
                  <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">{club.description}</p>
                )}
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300 pt-1">
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-[#38BDF8]" />
                    {club.facility_names.join(', ') || club.city || 'Participating Facility'}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#38BDF8]" />
                    {club.active_member_count} active members
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-5">
          {tiers.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-[#155DFB]" />
                <h2 className="text-sm font-extrabold text-[#051332]">Membership Tiers</h2>
              </div>
              <div className="space-y-2">
                {tiers.map((t) => (
                  <div key={t.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs">
                    <div className="flex justify-between font-bold text-[#051332]">
                      <span>{t.name}</span>
                      <span>{t.display_price_label || 'Facility Approved'}</span>
                    </div>
                    {t.description && <p className="text-slate-600 mt-1">{t.description}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {benefits.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Gift className="w-4 h-4 text-[#155DFB]" />
                <h2 className="text-sm font-extrabold text-[#051332]">Member Perks &amp; Benefits</h2>
              </div>
              <div className="space-y-2 text-xs">
                {benefits.map((b) => (
                  <div key={b.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                    <p className="font-bold text-[#051332]">
                      {b.title}
                      {b.tier_name ? ` · ${b.tier_name}` : ''}
                    </p>
                    {b.description && <p className="text-slate-600 mt-0.5">{b.description}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {announcements.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Megaphone className="w-4 h-4 text-[#155DFB]" />
                <h2 className="text-sm font-extrabold text-[#051332]">Public Announcements</h2>
              </div>
              {announcements.map((a) => (
                <div key={a.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1">
                  <p className="font-bold text-[#051332]">{a.title}</p>
                  <p className="text-slate-600">{a.body}</p>
                </div>
              ))}
            </div>
          )}

          {events.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#155DFB]" />
                <h2 className="text-sm font-extrabold text-[#051332]">Upcoming Public Events</h2>
              </div>
              {events.map((ev) => (
                <div key={ev.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1">
                  <p className="font-bold text-[#051332]">{ev.title}</p>
                  <p className="text-slate-600">
                    {formatManilaDate(ev.starts_at)} · {formatManilaTime(ev.starts_at)} PHT
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Apply / Join Box */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4">
          <h2 className="text-base font-extrabold text-[#051332]">Join This Club</h2>

          {feedback && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{feedback.text}</span>
            </div>
          )}

          {isActiveMember ? (
            <div className="space-y-3 text-xs">
              <p className="font-bold text-emerald-700">You are an active member of {club.name}.</p>
              <button
                type="button"
                onClick={() => navigate('/player/clubs')}
                className="w-full py-2.5 rounded-xl bg-[#051332] text-white font-bold cursor-pointer"
              >
                Open Membership QR in Player Portal
              </button>
            </div>
          ) : hasPendingReq ? (
            <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
              Your membership request is currently pending review by the club officers.
            </p>
          ) : club.join_policy === 'invite_only' ? (
            <p className="text-xs text-slate-600">
              This club is invite-only. Contact the host facility directly for membership activation.
            </p>
          ) : (
            <form onSubmit={handleApply} className="space-y-3 text-xs">
              {tiers.length > 0 && (
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Select Tier</label>
                  <select
                    value={selectedTierId}
                    onChange={(e) => setSelectedTierId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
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
                <label className="block font-bold text-[#051332] mb-1">Note for Club Organizers (optional)</label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value.slice(0, 500))}
                  placeholder="Share your skill level or playing schedule..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>

              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer"
              >
                {!user || isDemoSession
                  ? 'Sign In to Apply'
                  : club.join_policy === 'open'
                  ? 'Join Club Now'
                  : 'Submit Membership Request'}
              </button>
            </form>
          )}
        </div>
      </div>

      <MembershipConsentModal
        isOpen={consentModalOpen}
        club={club}
        playerProfile={playerProfile}
        tiers={tiers}
        initialTierId={selectedTierId || null}
        initialNote={note}
        onClose={() => setConsentModalOpen(false)}
        onSuccess={({ outcome }) => {
          setConsentModalOpen(false);
          setNote('');
          setFeedback({
            type: 'success',
            text:
              outcome === 'joined_active'
                ? 'Membership activated! Your member pass is now ready in your Player Portal.'
                : 'Your membership application has been sent to the club organizers.',
          });
          void loadDetail();
        }}
      />
    </div>
  );
};
