import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Award,
  MapPin,
  Search,
  Users,
  ArrowRight,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import {
  fetchMyClubMembershipsAndRequests,
  fetchPublicClubsDirectory,
  resolveClubMediaUrl,
} from '../lib/clubsService';
import { MembershipConsentModal } from '../components/clubs/MembershipConsentModal';
import type {
  ClubMembershipRecord,
  ClubMembershipRequestRecord,
  ClubRecord,
} from '../types/ecosystem';

export const ClubsDirectoryPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isDemoSession, playerProfile, refreshPlayerProfile } = useSupabaseAuth();

  const [clubs, setClubs] = useState<ClubRecord[]>([]);
  const [memberships, setMemberships] = useState<ClubMembershipRecord[]>([]);
  const [requests, setRequests] = useState<ClubMembershipRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [sportFilter, setSportFilter] = useState('all');
  const [cityFilter, setCityFilter] = useState('all');
  const [consentModalClub, setConsentModalClub] = useState<ClubRecord | null>(null);

  const loadClubs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dirRes, myRes] = await Promise.all([
        fetchPublicClubsDirectory(),
        user && !isDemoSession
          ? fetchMyClubMembershipsAndRequests()
          : Promise.resolve({ memberships: [], requests: [], error: null }),
      ]);
      if (dirRes.error) {
        setError(dirRes.error);
      } else {
        setClubs(dirRes.clubs);
      }
      if (!myRes.error) {
        setMemberships(myRes.memberships);
        setRequests(myRes.requests);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load clubs directory.');
    } finally {
      setLoading(false);
    }
  }, [user, isDemoSession]);

  useEffect(() => {
    void loadClubs();
  }, [loadClubs]);

  useEffect(() => {
    const onFocus = () => {
      void loadClubs();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadClubs]);

  const sportOptions = useMemo(() => {
    const s = new Set<string>();
    for (const c of clubs) {
      for (const sp of c.sport_focus) {
        if (sp.trim()) s.add(sp.trim());
      }
    }
    return Array.from(s).sort();
  }, [clubs]);

  const cityOptions = useMemo(() => {
    const cities = new Set<string>();
    for (const c of clubs) {
      if (c.city?.trim()) cities.add(c.city.trim());
    }
    return Array.from(cities).sort();
  }, [clubs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return clubs.filter((c) => {
      if (
        sportFilter !== 'all' &&
        !c.sport_focus.some((s) => s.toLowerCase() === sportFilter.toLowerCase())
      ) {
        return false;
      }
      if (
        cityFilter !== 'all' &&
        (c.city || '').trim().toLowerCase() !== cityFilter.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.city || '').toLowerCase().includes(q) ||
        c.facility_names.some((f) => f.toLowerCase().includes(q)) ||
        c.sport_focus.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [clubs, query, sportFilter, cityFilter]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const applyClubId = params.get('applyClub');
    if (applyClubId && user && !isDemoSession && clubs.length > 0) {
      const targetClub = clubs.find((c) => c.id === applyClubId);
      if (targetClub) {
        setConsentModalClub(targetClub);
        params.delete('applyClub');
        const nextSearch = params.toString();
        navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ''}`, { replace: true });
      }
    }
  }, [location.pathname, location.search, clubs, user, isDemoSession, navigate]);

  const handleOpenApplyConsent = (club: ClubRecord) => {
    setActionNotice(null);
    void refreshPlayerProfile();
    setConsentModalClub(club);
  };

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA]">
      <section className="bg-[#051332] text-white border-b border-white/10 py-10 sm:py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#38BDF8]">
              LockACourt Clubs Directory
            </p>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              Find Your Sports Club &amp; Community
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              Join facility-managed sports clubs across the Philippines for member Open Play sessions, court benefit previews, and club events.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadClubs()}
            className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer self-start md:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Directory</span>
          </button>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        {actionNotice && (
          <div
            role={actionNotice.type === 'error' ? 'alert' : 'status'}
            className={`p-3.5 rounded-xl border text-xs flex items-center gap-2.5 ${
              actionNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {actionNotice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span className="font-semibold">{actionNotice.text}</span>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-200 p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-6 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search club name, city, or host venue..."
              className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm"
            />
          </div>
          <div className="md:col-span-3">
            <select
              aria-label="Filter clubs by sport"
              value={sportFilter}
              onChange={(e) => setSportFilter(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm bg-white"
            >
              <option value="all">All Sports</option>
              {sportOptions.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <select
              aria-label="Filter clubs by city"
              value={cityFilter}
              onChange={(e) => setCityFilter(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm bg-white"
            >
              <option value="all">All Cities</option>
              {cityOptions.map((ct) => (
                <option key={ct} value={ct}>
                  {ct}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading && clubs.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-xs text-slate-500">
            Loading clubs directory...
          </div>
        ) : error ? (
          <div
            role="alert"
            className="bg-white rounded-2xl border border-red-200 p-8 text-center space-y-3"
          >
            <AlertCircle className="w-7 h-7 text-red-600 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-bold text-[#051332]">Unable to load public clubs</p>
              <p className="text-xs text-red-700">{error}</p>
            </div>
            <button
              type="button"
              onClick={() => void loadClubs()}
              className="px-4 py-2 rounded-xl bg-[#051332] text-white text-xs font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
            <Award className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-bold text-[#051332]">
              {clubs.length === 0
                ? 'No public clubs listed yet'
                : 'No clubs match your current filters'}
            </p>
            <p className="text-xs text-slate-500">
              {clubs.length === 0
                ? 'Participating venue partners can publish public clubs from their Partner Portal.'
                : 'Try clearing your search or selecting All Sports / All Cities.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((club) => {
              const coverUrl = resolveClubMediaUrl(club.cover_path);
              const logoUrl = resolveClubMediaUrl(club.logo_path);
              const activeMem = memberships.find(
                (m) => m.club_id === club.id && m.status === 'active'
              );
              const pendingReq = requests.find(
                (r) => r.club_id === club.id && r.status === 'pending'
              );
              const benefitTitles = (club.public_benefits || []).slice(0, 2).map((b) => b.title);

              return (
                <article
                  key={club.id}
                  className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col justify-between hover:border-slate-300 transition-colors"
                >
                  <div>
                    {coverUrl ? (
                      <div className="h-28 w-full bg-slate-100 border-b border-slate-200 overflow-hidden">
                        <img
                          src={coverUrl}
                          alt={`${club.name} cover`}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      </div>
                    ) : (
                      <div className="h-2 bg-[#051332]" />
                    )}

                    <div className="p-5 space-y-2.5">
                      <div className="flex items-center justify-between text-xs font-bold">
                        <span className="text-[#155DFB]">
                          {club.sport_focus.join(' · ') || 'Multi-Sport'}
                        </span>
                        <span className="text-slate-500 inline-flex items-center gap-1 tabular-nums">
                          <Users className="w-3.5 h-3.5" />
                          {club.active_member_count}
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        {logoUrl ? (
                          <img
                            src={logoUrl}
                            alt={`${club.name} logo`}
                            referrerPolicy="no-referrer"
                            className="w-10 h-10 rounded-xl object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-xl bg-[#051332] text-white font-extrabold text-xs flex items-center justify-center shrink-0">
                            {club.name.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <h2 className="text-base font-extrabold text-[#051332] truncate">
                            {club.name}
                          </h2>
                          <p className="text-[11px] text-slate-500">
                            {club.join_policy === 'open'
                              ? 'Open Auto-Join'
                              : club.join_policy === 'approval_required'
                                ? 'Approval Required'
                                : 'Invite Only'}
                          </p>
                        </div>
                      </div>

                      {club.description && (
                        <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                          {club.description}
                        </p>
                      )}

                      <p className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>
                          {club.facility_names.join(', ') || club.city || 'Participating Venue'}
                          {club.city && club.facility_names.length > 0 ? ` · ${club.city}` : ''}
                        </span>
                      </p>

                      {benefitTitles.length > 0 && (
                        <p className="text-[11px] text-emerald-700 font-semibold">
                          Member perks: {benefitTitles.join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="px-5 py-3.5 bg-[#F5F7FA] border-t border-slate-100 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => navigate(`/clubs/${club.slug}`)}
                      className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-[#051332] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>View Club</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>

                    {user && !isDemoSession && (
                      activeMem ? (
                        <span className="text-xs font-bold text-emerald-700 ml-auto">
                          Active Member
                        </span>
                      ) : pendingReq ? (
                        <span className="text-xs font-bold text-amber-700 ml-auto">
                          Request Pending
                        </span>
                      ) : club.join_policy !== 'invite_only' ? (
                        <button
                          type="button"
                          onClick={() => handleOpenApplyConsent(club)}
                          className="ml-auto px-3.5 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer"
                        >
                          {club.join_policy === 'open' ? 'Join Club' : 'Request Membership'}
                        </button>
                      ) : null
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <MembershipConsentModal
        isOpen={Boolean(consentModalClub)}
        club={consentModalClub}
        playerProfile={playerProfile}
        onClose={() => setConsentModalClub(null)}
        onSuccess={({ outcome, clubName }) => {
          setConsentModalClub(null);
          setActionNotice({
            type: 'success',
            text:
              outcome === 'joined_active'
                ? `Joined ${clubName}! Your membership pass is active in your Player Portal.`
                : `Membership request sent to ${clubName}.`,
          });
          void loadClubs();
        }}
      />
    </div>
  );
};
