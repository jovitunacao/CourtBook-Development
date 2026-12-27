import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  QrCode,
  CalendarCheck,
  Trophy,
  Award,
  Users,
  BarChart3,
  History,
  Upload,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  RefreshCw,
  RotateCcw,
  Plus,
  Trash2,
  ShieldCheck,
  UserPlus,
  Ban,
  Flag,
  X,
  Megaphone,
  Calendar,
  ArrowRight,
  ArrowLeftRight,
  Tag,
} from 'lucide-react';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import { useCustomerBooking } from '../../context/CustomerBookingContext';
import {
  blockPlayerAccount,
  createPlayerActivityListing,
  discoverPlayers,
  fetchActiveActivityListings,
  fetchMyPlayerBookings,
  fetchMyPlayerConnections,
  fetchMyPlayerStatsAndHistory,
  getSignedAvatarUrl,
  issueMyPlayerIdentityQr,
  removeMyPlayerSport,
  reportActivityListing,
  respondPlayerConnectionRequest,
  sendPlayerConnectionRequest,
  uploadPlayerAvatar,
  upsertMyPlayerProfile,
  upsertMyPlayerSport,
  type PlayerConnectionSummary,
} from '../../lib/playerService';
import {
  fetchMyClubMembershipsAndRequests,
  fetchMyClubsFeed,
  fetchPublicClubsDirectory,
  isPlayerProfileCompleteForClubApplication,
  resolveClubMediaUrl,
  withdrawClubMembershipRequest,
} from '../../lib/clubsService';
import { MembershipConsentModal } from '../../components/clubs/MembershipConsentModal';
import { RebookActionModal, type RebookActionMode } from '../../components/rebook/RebookActionModal';
import { RebookMarketplacePage } from '../RebookMarketplacePage';
import {
  fetchMyRebookBookingStates,
  formatRebookStatusLabel,
  isBookingEligibleForRebookClient,
} from '../../lib/rebookService';
import type { RebookBookingState } from '../../types/rebook';
import { fetchMyOpenPlayRegistrations } from '../../lib/openPlayCustomerService';
import { formatManilaDate, formatManilaDateTime, formatPhpPrice } from '../../lib/openPlayService';
import {
  isClubsEnabled,
  isCommunityEnabled,
  isOpenPlayEcosystemEnabled,
  isRebookEnabled,
} from '../../lib/featureFlags';
import type {
  ActivityListingRecord,
  ClubAnnouncementRecord,
  ClubEventRecord,
  ClubMembershipRecord,
  ClubMembershipRequestRecord,
  ClubRecord,
  PlayerBookingSummary,
  PlayerMatchHistoryEntry,
  PlayerSportStatSummary,
  PreferredHand,
  ProfileVisibility,
  PublicPlayerCard,
  SelfSkillLevel,
} from '../../types/ecosystem';
import type { CustomerOpenPlayRegistration } from '../../types/openPlay';
import { resolvePlayerSectionFromPath } from './PlayerDashboardLayout';

const SPORTS_CATALOG = ['Pickleball', 'Badminton', 'Tennis', 'Basketball', 'Volleyball', 'Padel'];

interface QrModalData {
  title: string;
  subtitle: string;
  codeText: string;
  token: string;
}

export const PlayerDashboardPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const section = resolvePlayerSectionFromPath(location.pathname);

  const { user, playerProfile, refreshPlayerProfile, refreshDbNotifications } = useSupabaseAuth();
  const { setSelectedFacilityId, setSelectedCourtId } = useCustomerBooking();

  const clubsEnabled = isClubsEnabled();
  const communityEnabled = isCommunityEnabled();
  const openPlayEnabled = isOpenPlayEcosystemEnabled();
  const rebookEnabled = isRebookEnabled();

  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [bookings, setBookings] = useState<PlayerBookingSummary[]>([]);
  const [rebookStates, setRebookStates] = useState<Record<string, RebookBookingState>>({});
  const [rebookModalTarget, setRebookModalTarget] = useState<{
    booking: PlayerBookingSummary;
    mode: RebookActionMode;
  } | null>(null);
  const [openPlayRegs, setOpenPlayRegs] = useState<CustomerOpenPlayRegistration[]>([]);
  const [sportStats, setSportStats] = useState<PlayerSportStatSummary[]>([]);
  const [matchHistory, setMatchHistory] = useState<PlayerMatchHistoryEntry[]>([]);
  const [memberships, setMemberships] = useState<ClubMembershipRecord[]>([]);
  const [clubRequests, setClubRequests] = useState<ClubMembershipRequestRecord[]>([]);
  const [publicClubs, setPublicClubs] = useState<ClubRecord[]>([]);
  const [clubAnnouncements, setClubAnnouncements] = useState<ClubAnnouncementRecord[]>([]);
  const [clubEvents, setClubEvents] = useState<ClubEventRecord[]>([]);
  const [discoveredPlayers, setDiscoveredPlayers] = useState<PublicPlayerCard[]>([]);
  const [connections, setConnections] = useState<PlayerConnectionSummary[]>([]);
  const [activityListings, setActivityListings] = useState<ActivityListingRecord[]>([]);

  // Profile & Sports Editor state
  const [displayName, setDisplayName] = useState('');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [city, setCity] = useState('');
  const [province, setProvince] = useState('');
  const [bio, setBio] = useState('');
  const [visibility, setVisibility] = useState<ProfileVisibility>('members_or_connections');
  const [discoverable, setDiscoverable] = useState(false);
  const [lookingForGames, setLookingForGames] = useState(false);
  const [showStatsPublicly, setShowStatsPublicly] = useState(true);
  const [showHistoryPublicly, setShowHistoryPublicly] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [newSportType, setNewSportType] = useState('Pickleball');
  const [newSportSkill, setNewSportSkill] = useState<SelfSkillLevel>('intermediate');
  const [newSportHand, setNewSportHand] = useState<PreferredHand>('right');
  const [newSportPrimary, setNewSportPrimary] = useState(false);

  // Community filter & activity listing composer
  const [discoverSportFilter, setDiscoverSportFilter] = useState('');
  const [discoverCityFilter, setDiscoverCityFilter] = useState('');
  const [listingTitle, setListingTitle] = useState('');
  const [listingSport, setListingSport] = useState('Pickleball');
  const [listingCity, setListingCity] = useState('');
  const [listingSkill, setListingSkill] = useState<'all_levels' | SelfSkillLevel>('all_levels');
  const [listingNotes, setListingNotes] = useState('');
  const [reportingId, setReportingId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');

  // Club search & discovery filters
  const [clubSearch, setClubSearch] = useState('');
  const [clubSportFilter, setClubSportFilter] = useState('all');
  const [clubCityFilter, setClubCityFilter] = useState('all');
  const [clubsDiscoverError, setClubsDiscoverError] = useState<string | null>(null);
  const [clubsDiscoverLoading, setClubsDiscoverLoading] = useState(false);
  const [consentModalClub, setConsentModalClub] = useState<ClubRecord | null>(null);
  const [profileSavedForReturn, setProfileSavedForReturn] = useState(false);
  const handledApplyClubRef = useRef<string | null>(null);

  // QR Pass modal
  const [qrModal, setQrModal] = useState<QrModalData | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const returnToParam = searchParams.get('returnTo');
  const applyClubParam = searchParams.get('applyClub');
  const highlightedRequestId = searchParams.get('request');
  const safeReturnTo = useMemo(() => {
    if (returnToParam && returnToParam.startsWith('/') && !returnToParam.startsWith('//')) {
      return returnToParam;
    }
    return '/player/discover-clubs';
  }, [returnToParam]);

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice((prev) => (prev?.text === text ? null : prev)), 4500);
  }, []);

  useEffect(() => {
    if (!playerProfile) return;
    setDisplayName(playerProfile.display_name || '');
    setFullName(playerProfile.full_name || '');
    setUsername(playerProfile.username || '');
    setCity(playerProfile.city || '');
    setProvince(playerProfile.province || '');
    setBio(playerProfile.bio || '');
    setVisibility(playerProfile.profile_visibility || 'members_or_connections');
    setDiscoverable(Boolean(playerProfile.discoverable));
    setLookingForGames(Boolean(playerProfile.looking_for_games));
    setShowStatsPublicly(Boolean(playerProfile.show_stats_publicly));
    setShowHistoryPublicly(Boolean(playerProfile.show_match_history_publicly));
    if (playerProfile.avatar_path) {
      void getSignedAvatarUrl(playerProfile.avatar_path).then(setAvatarUrl);
    } else {
      setAvatarUrl(null);
    }
  }, [playerProfile]);

  const refreshClubDiscovery = useCallback(async () => {
    if (!clubsEnabled) return;
    setClubsDiscoverLoading(true);
    setClubsDiscoverError(null);
    try {
      const [pubClubsRes, clubsMemRes] = await Promise.all([
        fetchPublicClubsDirectory(),
        user ? fetchMyClubMembershipsAndRequests() : Promise.resolve({ memberships: [], requests: [], error: null }),
      ]);
      if (pubClubsRes.error) {
        setClubsDiscoverError(pubClubsRes.error);
      } else {
        setPublicClubs(pubClubsRes.clubs);
      }
      if (!clubsMemRes.error) {
        setMemberships(clubsMemRes.memberships);
        setClubRequests(clubsMemRes.requests);
      }
    } catch (err: any) {
      setClubsDiscoverError(err?.message || 'Unable to load public clubs directory.');
    } finally {
      setClubsDiscoverLoading(false);
    }
  }, [clubsEnabled, user]);

  const loadAll = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setClubsDiscoverError(null);
    try {
      const [bRes, rbRes, sRes, opRes, clubsMemRes, pubClubsRes, feedRes, discRes, connRes, actRes] =
        await Promise.all([
          fetchMyPlayerBookings(),
          rebookEnabled
            ? fetchMyRebookBookingStates()
            : Promise.resolve({ statesByReservation: {}, error: null }),
          fetchMyPlayerStatsAndHistory(),
          openPlayEnabled ? fetchMyOpenPlayRegistrations() : Promise.resolve({ registrations: [] }),
          clubsEnabled
            ? fetchMyClubMembershipsAndRequests()
            : Promise.resolve({ memberships: [], requests: [], error: null }),
          clubsEnabled
            ? fetchPublicClubsDirectory()
            : Promise.resolve({ clubs: [], error: null }),
          clubsEnabled
            ? fetchMyClubsFeed()
            : Promise.resolve({ announcements: [], events: [], error: null }),
          communityEnabled
            ? discoverPlayers({
                sportType: discoverSportFilter || undefined,
                city: discoverCityFilter || undefined,
              })
            : Promise.resolve({ players: [] }),
          communityEnabled ? fetchMyPlayerConnections() : Promise.resolve({ connections: [] }),
          communityEnabled ? fetchActiveActivityListings() : Promise.resolve({ listings: [] }),
        ]);

      setBookings(bRes.bookings);
      setRebookStates(rbRes.statesByReservation);
      setSportStats(sRes.sportStats);
      setMatchHistory(sRes.matchHistory);
      setOpenPlayRegs(opRes.registrations);
      setMemberships(clubsMemRes.memberships);
      setClubRequests(clubsMemRes.requests);
      if (pubClubsRes.error) {
        setClubsDiscoverError(pubClubsRes.error);
      } else {
        setPublicClubs(pubClubsRes.clubs);
      }
      setClubAnnouncements(feedRes.announcements);
      setClubEvents(feedRes.events);
      setDiscoveredPlayers(discRes.players);
      setConnections(connRes.connections);
      setActivityListings(actRes.listings);
    } catch (err: any) {
      setClubsDiscoverError(err?.message || 'Unable to load public clubs directory.');
    } finally {
      setLoading(false);
    }
  }, [user, openPlayEnabled, clubsEnabled, communityEnabled, rebookEnabled, discoverSportFilter, discoverCityFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Ensure fresh club discovery data whenever switching to Discover Clubs or refocusing window
  useEffect(() => {
    if (section === 'discover-clubs' && clubsEnabled) {
      void refreshClubDiscovery();
    }
  }, [section, clubsEnabled, refreshClubDiscovery]);

  useEffect(() => {
    if (section !== 'discover-clubs' || !clubsEnabled) return;
    const onFocus = () => {
      void refreshClubDiscovery();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [section, clubsEnabled, refreshClubDiscovery]);

  // Auto-open consent modal when returning from profile completion (?applyClub=<id>)
  useEffect(() => {
    if (section !== 'discover-clubs' || !applyClubParam || publicClubs.length === 0) return;
    if (handledApplyClubRef.current === applyClubParam) return;
    const target = publicClubs.find((c) => c.id === applyClubParam);
    if (!target) return;
    const alreadyMember = memberships.some((m) => m.club_id === target.id && m.status === 'active');
    const alreadyPending = clubRequests.some((r) => r.club_id === target.id && r.status === 'pending');
    handledApplyClubRef.current = applyClubParam;
    if (!alreadyMember && !alreadyPending && target.join_policy !== 'invite_only') {
      setConsentModalClub(target);
    }
  }, [section, applyClubParam, publicClubs, memberships, clubRequests]);

  useEffect(() => {
    if (!qrModal) {
      setQrDataUrl(null);
      return;
    }
    void QRCode.toDataURL(qrModal.token, {
      width: 240,
      margin: 2,
      color: { dark: '#051332', light: '#FFFFFF' },
    }).then(setQrDataUrl);
  }, [qrModal]);

  const handleCopy = async (val: string) => {
    try {
      await navigator.clipboard?.writeText(val);
      setCopiedKey(val);
      setTimeout(() => setCopiedKey((p) => (p === val ? null : p)), 2500);
    } catch {
      // Clipboard blocked in strict iframe
    }
  };

  const handleOpenIdentityQr = async () => {
    const existing = playerProfile?.identity_qr_token;
    if (existing) {
      setQrModal({
        title: 'LockACourt Player Identity QR',
        subtitle: playerProfile?.display_name || user?.email || 'Player',
        codeText: `ID: ${existing.slice(0, 14)}...`,
        token: existing,
      });
      return;
    }
    const res = await issueMyPlayerIdentityQr();
    if (res.token) {
      await refreshPlayerProfile();
      setQrModal({
        title: 'LockACourt Player Identity QR',
        subtitle: playerProfile?.display_name || user?.email || 'Player',
        codeText: `ID: ${res.token.slice(0, 14)}...`,
        token: res.token,
      });
    } else {
      showToast('error', res.error || 'Could not issue Player Identity QR.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      showToast('error', 'Display name is required.');
      return;
    }
    setSavingProfile(true);
    try {
      const res = await upsertMyPlayerProfile({
        display_name: displayName.trim(),
        full_name: fullName.trim() || null,
        username: username.trim() || null,
        city: city.trim() || null,
        province: province.trim() || null,
        bio: bio.trim() || null,
        profile_visibility: visibility,
        discoverable,
        looking_for_games: lookingForGames,
        show_stats_publicly: showStatsPublicly,
        show_match_history_publicly: showHistoryPublicly,
        avatar_path: playerProfile?.avatar_path ?? null,
      });
      if (res.error) {
        showToast('error', res.error);
      } else {
        await refreshPlayerProfile();
        if (applyClubParam) {
          setProfileSavedForReturn(true);
        }
        showToast('success', 'Player profile & privacy preferences saved.');
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    const up = await uploadPlayerAvatar(user.id, file);
    if (up.error || !up.path) {
      showToast('error', up.error || 'Avatar upload failed.');
      return;
    }
    const res = await upsertMyPlayerProfile({
      display_name: displayName.trim() || user.email?.split('@')[0] || 'Player',
      avatar_path: up.path,
      full_name: fullName.trim() || null,
      username: username.trim() || null,
      city: city.trim() || null,
      province: province.trim() || null,
      bio: bio.trim() || null,
      profile_visibility: visibility,
      discoverable,
      looking_for_games: lookingForGames,
      show_stats_publicly: showStatsPublicly,
      show_match_history_publicly: showHistoryPublicly,
    });
    if (!res.error) {
      await refreshPlayerProfile();
      showToast('success', 'Avatar updated.');
    }
  };

  const handleAddSport = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await upsertMyPlayerSport({
      sport_type: newSportType,
      self_skill_level: newSportSkill,
      preferred_hand: newSportHand,
      is_primary: newSportPrimary,
    });
    if (res.error) {
      showToast('error', res.error);
    } else {
      await refreshPlayerProfile();
      showToast('success', `${newSportType} rating saved.`);
    }
  };

  const handleRemoveSport = async (id: string) => {
    const res = await removeMyPlayerSport(id);
    if (res.error) showToast('error', res.error);
    else {
      await refreshPlayerProfile();
      showToast('success', 'Sport removed.');
    }
  };

  const handleRebookSlot = (b: PlayerBookingSummary) => {
    setSelectedFacilityId(b.facility_id);
    setSelectedCourtId(b.court_id);
    navigate('/book/schedule');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenConsentForClub = (club: ClubRecord) => {
    setConsentModalClub(club);
  };

  const handleReturnToClubApplication = () => {
    if (!applyClubParam) return;
    const base = safeReturnTo;
    const hasQuery = base.includes('?');
    const hasApply = base.includes('applyClub=');
    const target = hasApply
      ? base
      : `${base}${hasQuery ? '&' : '?'}applyClub=${encodeURIComponent(applyClubParam)}`;
    navigate(target);
  };

  const handleWithdrawRequest = async (requestId: string) => {
    const res = await withdrawClubMembershipRequest(requestId);
    if (!res.success) showToast('error', res.error || 'Could not withdraw request.');
    else {
      showToast('success', 'Membership request withdrawn.');
      await Promise.all([loadAll(), refreshDbNotifications()]);
    }
  };

  const handlePostListing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!listingTitle.trim() || !listingCity.trim()) {
      showToast('error', 'Title and city are required for your looking-for-players post.');
      return;
    }
    const res = await createPlayerActivityListing({
      title: listingTitle.trim(),
      sport_type: listingSport,
      city: listingCity.trim(),
      desired_skill_level: listingSkill,
      notes: listingNotes.trim() || undefined,
    });
    if (!res.success) showToast('error', res.error || 'Could not post listing.');
    else {
      setListingTitle('');
      setListingNotes('');
      showToast('success', 'Activity listing posted.');
      await loadAll();
    }
  };

  const clubSportOptions = useMemo(() => {
    const s = new Set<string>();
    for (const c of publicClubs) {
      for (const sp of c.sport_focus) {
        if (sp.trim()) s.add(sp.trim());
      }
    }
    return Array.from(s).sort();
  }, [publicClubs]);

  const clubCityOptions = useMemo(() => {
    const cities = new Set<string>();
    for (const c of publicClubs) {
      if (c.city?.trim()) cities.add(c.city.trim());
    }
    return Array.from(cities).sort();
  }, [publicClubs]);

  const filteredPublicClubs = useMemo(() => {
    const q = clubSearch.trim().toLowerCase();
    return publicClubs.filter((c) => {
      if (
        clubSportFilter !== 'all' &&
        !c.sport_focus.some((sp) => sp.toLowerCase() === clubSportFilter.toLowerCase())
      ) {
        return false;
      }
      if (
        clubCityFilter !== 'all' &&
        (c.city || '').trim().toLowerCase() !== clubCityFilter.toLowerCase()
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
  }, [publicClubs, clubSearch, clubSportFilter, clubCityFilter]);

  const totalMatches = useMemo(
    () => sportStats.reduce((sum, s) => sum + Number(s.matches_played || 0), 0),
    [sportStats]
  );
  const totalWins = useMemo(
    () => sportStats.reduce((sum, s) => sum + Number(s.wins || 0), 0),
    [sportStats]
  );

  return (
    <div className="space-y-6" data-testid={`player-section-${section}`}>
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2.5 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span className="font-semibold">{notice.text}</span>
        </div>
      )}

      {/* OVERVIEW */}
      {section === 'overview' && (
        <div className="space-y-6">
          <div className="bg-[#051332] text-white rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={playerProfile?.display_name || 'Player avatar'}
                  className="w-14 h-14 rounded-2xl object-cover border border-white/20"
                />
              ) : (
                <div className="w-14 h-14 rounded-2xl bg-white/10 border border-white/15 flex items-center justify-center text-xl font-extrabold text-[#38BDF8]">
                  {(playerProfile?.display_name || user?.email || 'P').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#38BDF8]">
                  Player Account Hub
                </p>
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
                  {playerProfile?.display_name || user?.email?.split('@')[0] || 'Welcome Player'}
                </h1>
                <p className="text-xs text-slate-300 mt-0.5">
                  {playerProfile?.city ? `${playerProfile.city} · ` : ''}
                  {playerProfile?.sports?.length
                    ? playerProfile.sports.map((s) => `${s.sport_type} (${s.self_skill_level})`).join(' · ')
                    : 'Add your sports & skill levels in My Profile'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="player-id-qr-btn"
                onClick={() => void handleOpenIdentityQr()}
                className="px-4 py-2.5 rounded-xl bg-white text-[#051332] hover:bg-slate-100 text-xs font-extrabold inline-flex items-center gap-2 cursor-pointer"
              >
                <QrCode className="w-4 h-4 text-[#155DFB]" />
                <span>Player ID QR</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/book/sport')}
                className="px-4 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-xs font-bold cursor-pointer"
              >
                Book a Court
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Linked Bookings
              </p>
              <p className="text-2xl font-extrabold text-[#051332] mt-1 tabular-nums">
                {bookings.length}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Active Clubs
              </p>
              <p className="text-2xl font-extrabold text-[#051332] mt-1 tabular-nums">
                {memberships.filter((m) => m.status === 'active').length}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Open Play Spots
              </p>
              <p className="text-2xl font-extrabold text-[#155DFB] mt-1 tabular-nums">
                {openPlayRegs.filter((r) => r.registration_status === 'confirmed').length}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Verified Matches
              </p>
              <p className="text-2xl font-extrabold text-emerald-700 mt-1 tabular-nums">
                {totalMatches} ({totalWins}W)
              </p>
            </div>
          </div>

          {clubsEnabled && (clubAnnouncements.length > 0 || clubEvents.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-[#155DFB]" />
                  <h2 className="text-sm font-extrabold text-[#051332]">Club Announcements</h2>
                </div>
                {clubAnnouncements.slice(0, 4).map((a) => (
                  <div key={a.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                    <p className="text-[11px] font-bold text-[#155DFB]">{a.club_name}</p>
                    <p className="text-xs font-extrabold text-[#051332]">{a.title}</p>
                    <p className="text-xs text-slate-600 line-clamp-2">{a.body}</p>
                  </div>
                ))}
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-[#155DFB]" />
                  <h2 className="text-sm font-extrabold text-[#051332]">Upcoming Club Events</h2>
                </div>
                {clubEvents.slice(0, 4).map((ev) => (
                  <div key={ev.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                    <p className="text-[11px] font-bold text-[#155DFB]">
                      {ev.club_name} · {formatManilaDate(ev.starts_at)}
                    </p>
                    <p className="text-xs font-extrabold text-[#051332]">{ev.title}</p>
                    <p className="text-xs text-slate-600">
                      {formatManilaDateTime(ev.starts_at)} PHT
                      {ev.location_label ? ` · ${ev.location_label}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* BOOKINGS */}
      {section === 'bookings' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-extrabold text-[#051332]">My Court Bookings</h1>
              <p className="text-xs text-slate-600">
                Bookings placed while signed into this account, including digital QR passes and Rebook shortcuts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {bookings.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
              <CalendarCheck className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">No bookings linked yet</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Historical guest bookings remain private and can be accessed via Find My Booking. Any court booked while signed in will appear here automatically.
              </p>
              <button
                type="button"
                onClick={() => navigate('/book/sport')}
                className="px-4 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
              >
                Book a Court
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {bookings.map((b) => {
                const rbState = rebookStates[b.reservation_id];
                const eligibility = rebookEnabled
                  ? isBookingEligibleForRebookClient(b, rbState)
                  : { eligible: false, reason: null };
                const isTransferredOut =
                  rbState?.is_transferred_out || b.pass_status === 'transferred';

                return (
                <article
                  key={b.reservation_id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                      <span className="font-mono text-[#051332]">{b.reference_code}</span>
                      <span className="text-slate-300">·</span>
                      <span className="uppercase text-[#155DFB]">{b.status}</span>
                      {isTransferredOut && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-500">Transferred Out (QR Revoked)</span>
                        </>
                      )}
                      {rbState?.is_transferred_in && !isTransferredOut && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-emerald-700">Received via Rebook</span>
                        </>
                      )}
                      {rbState?.active_listing_status && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-amber-700">
                            Resale: {formatRebookStatusLabel(rbState.active_listing_status)}
                          </span>
                        </>
                      )}
                      {rbState?.active_transfer_status && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-amber-700">
                            Transfer: {formatRebookStatusLabel(rbState.active_transfer_status)}
                          </span>
                        </>
                      )}
                      {b.checked_in_at && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-emerald-700">Checked In</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-base font-extrabold text-[#051332]">
                      {b.facility_name} — {b.court_name}
                    </h3>
                    <p className="text-xs text-slate-600">
                      {b.booking_date} · {b.time_slot_label} ({b.duration_minutes} mins) ·{' '}
                      <strong className="tabular-nums">{formatPhpPrice(b.price)}</strong>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {b.qr_pass_token && !isTransferredOut && (
                      <button
                        type="button"
                        onClick={() =>
                          setQrModal({
                            title: 'Venue Booking QR Pass',
                            subtitle: `${b.facility_name} · ${b.court_name}`,
                            codeText: b.reference_code,
                            token: b.qr_pass_token!,
                          })
                        }
                        className="px-3.5 py-2 rounded-xl bg-[#051332] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <QrCode className="w-3.5 h-3.5 text-[#38BDF8]" />
                        <span>View QR Pass</span>
                      </button>
                    )}
                    {rebookEnabled && eligibility.eligible && (
                      <>
                        {(!rbState || rbState.transfers_enabled) && (
                          <button
                            type="button"
                            onClick={() =>
                              setRebookModalTarget({ booking: b, mode: 'transfer' })
                            }
                            className="px-3 py-2 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-bold text-[#155DFB] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                            <span>Transfer</span>
                          </button>
                        )}
                        {(!rbState || rbState.resale_enabled) && (
                          <button
                            type="button"
                            onClick={() =>
                              setRebookModalTarget({ booking: b, mode: 'resale' })
                            }
                            className="px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs font-bold text-emerald-800 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Tag className="w-3.5 h-3.5" />
                            <span>List for Resale</span>
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRebookSlot(b)}
                      className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Rebook This Court</span>
                    </button>
                  </div>
                </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* REBOOK & TRANSFERS */}
      {section === 'rebook' && rebookEnabled && (
        <RebookMarketplacePage embedded={true} />
      )}

      {/* OPEN PLAY */}
      {section === 'open-play' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-extrabold text-[#051332]">My Open Play Sessions</h1>
              <p className="text-xs text-slate-600">
                Your Open Play spots, check-in QR passes (LCOP), and live court status.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/open-play')}
              className="px-4 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
            >
              Browse Open Play
            </button>
          </div>

          {openPlayRegs.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
              <Trophy className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">No Open Play registrations</p>
              <p className="text-xs text-slate-500">Join a session to receive your Open Play QR pass.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {openPlayRegs.map((reg) => (
                <div
                  key={reg.registration_id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                      <span className="uppercase text-[#155DFB]">{reg.registration_status}</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-[#051332]">{reg.confirmation_code}</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-600">{reg.sport_type}</span>
                    </div>
                    <h3 className="text-base font-extrabold text-[#051332]">{reg.session_title}</h3>
                    <p className="text-xs text-slate-600">
                      {reg.facility_name} · {formatManilaDateTime(reg.start_time)} PHT
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {reg.registration_status === 'confirmed' && (
                      <button
                        type="button"
                        onClick={() =>
                          setQrModal({
                            title: 'Open Play Check-In Pass',
                            subtitle: reg.session_title,
                            codeText: reg.confirmation_code,
                            token: `LCOP_${reg.confirmation_code}`,
                          })
                        }
                        className="px-3.5 py-2 rounded-xl bg-[#051332] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <QrCode className="w-3.5 h-3.5 text-[#38BDF8]" />
                        <span>Check-In QR</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate(`/open-play?session=${reg.session_id}`)}
                      className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#051332] cursor-pointer"
                    >
                      Open Session
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* DISCOVER CLUBS */}
      {section === 'discover-clubs' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-extrabold text-[#051332]">Discover Clubs</h1>
              <p className="text-xs text-slate-600">
                Join facility-managed sports clubs to unlock member Open Play &amp; court benefits.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refreshClubDiscovery()}
              disabled={clubsDiscoverLoading}
              className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${clubsDiscoverLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs">
            <input
              type="text"
              value={clubSearch}
              onChange={(e) => setClubSearch(e.target.value)}
              placeholder="Search club name, venue, or city..."
              className="sm:col-span-6 px-3.5 py-2 rounded-xl border border-slate-200 bg-white"
            />
            <select
              aria-label="Filter clubs by sport"
              value={clubSportFilter}
              onChange={(e) => setClubSportFilter(e.target.value)}
              className="sm:col-span-3 px-3 py-2 rounded-xl border border-slate-200 bg-white"
            >
              <option value="all">All Sports</option>
              {clubSportOptions.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter clubs by city"
              value={clubCityFilter}
              onChange={(e) => setClubCityFilter(e.target.value)}
              className="sm:col-span-3 px-3 py-2 rounded-xl border border-slate-200 bg-white"
            >
              <option value="all">All Cities</option>
              {clubCityOptions.map((ct) => (
                <option key={ct} value={ct}>
                  {ct}
                </option>
              ))}
            </select>
          </div>

          {clubsDiscoverError ? (
            <div
              role="alert"
              className="bg-white rounded-2xl border border-red-200 p-6 text-center space-y-3"
            >
              <AlertCircle className="w-7 h-7 text-red-600 mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-[#051332]">Unable to load public clubs</p>
                <p className="text-xs text-red-700">{clubsDiscoverError}</p>
              </div>
              <button
                type="button"
                onClick={() => void refreshClubDiscovery()}
                className="px-4 py-2 rounded-xl bg-[#051332] text-white text-xs font-bold cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : clubsDiscoverLoading && publicClubs.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
              Loading public clubs directory...
            </div>
          ) : filteredPublicClubs.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
              <Award className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-[#051332]">
                {publicClubs.length === 0
                  ? 'No public clubs available right now.'
                  : 'No clubs match your current filters.'}
              </p>
              {publicClubs.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setClubSearch('');
                    setClubSportFilter('all');
                    setClubCityFilter('all');
                  }}
                  className="px-3.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-[#051332] cursor-pointer"
                >
                  Clear Filters
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredPublicClubs.map((club) => {
                const activeMem = memberships.find(
                  (m) => m.club_id === club.id && m.status === 'active'
                );
                const pendingReq = clubRequests.find(
                  (r) => r.club_id === club.id && r.status === 'pending'
                );
                const coverUrl = resolveClubMediaUrl(club.cover_path);
                const logoUrl = resolveClubMediaUrl(club.logo_path);
                const benefitTitles = (club.public_benefits || []).slice(0, 2).map((b) => b.title);

                return (
                  <article
                    key={club.id}
                    className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col justify-between"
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
                        <div className="flex items-center justify-between gap-2 text-xs font-bold">
                          <span className="text-[#155DFB]">
                            {club.sport_focus.join(' · ') || 'Multi-Sport'}
                          </span>
                          <span className="text-slate-500 tabular-nums">
                            {club.active_member_count} members ·{' '}
                            {club.join_policy === 'open'
                              ? 'Open Join'
                              : club.join_policy === 'approval_required'
                                ? 'Approval Required'
                                : 'Invite Only'}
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
                            <h3 className="text-base font-extrabold text-[#051332] truncate">
                              {club.name}
                            </h3>
                            <p className="text-[11px] text-slate-500 truncate">
                              {club.facility_names.join(' · ') || club.city || 'Participating Venue'}
                              {club.city && club.facility_names.length > 0 ? ` · ${club.city}` : ''}
                            </p>
                          </div>
                        </div>
                        {club.description && (
                          <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                            {club.description}
                          </p>
                        )}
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
                        className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-[#051332] hover:bg-slate-50 cursor-pointer"
                      >
                        View Club
                      </button>
                      {activeMem ? (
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
                          onClick={() => handleOpenConsentForClub(club)}
                          className="ml-auto px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer"
                        >
                          {club.join_policy === 'open' ? 'Join Club' : 'Request Membership'}
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* MY CLUBS */}
      {section === 'my-clubs' && (
        <div className="space-y-6">
          <div>
            <h1 className="text-xl font-extrabold text-[#051332]">My Clubs &amp; Memberships</h1>
            <p className="text-xs text-slate-600">
              Active club cards, membership QR credentials, and pending applications.
            </p>
          </div>

          {memberships.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
              <Award className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">No club memberships yet</p>
              <button
                type="button"
                onClick={() => navigate('/player/discover-clubs')}
                className="px-4 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
              >
                Explore Clubs
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {memberships.map((m) => {
                const isArchivedClub = Boolean(m.club_deleted_at);
                const isInactiveClub = m.club_is_active === false;
                return (
                  <div
                    key={m.id}
                    className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
                  >
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span
                        className={`uppercase ${
                          isArchivedClub || isInactiveClub
                            ? 'text-slate-500'
                            : m.status === 'active'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {m.status}
                        {isArchivedClub ? ' · Club Archived' : isInactiveClub ? ' · Unpublished' : ''}
                      </span>
                      <span className="font-mono text-slate-500">{m.membership_code}</span>
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-[#051332]">{m.club_name}</h3>
                      <p className="text-xs text-slate-600">{m.tier_name || 'Standard Member'}</p>
                    </div>
                    <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                      {m.membership_qr_token && !isArchivedClub && !isInactiveClub && (
                        <button
                          type="button"
                          onClick={() =>
                            setQrModal({
                              title: 'Club Membership Pass',
                              subtitle: `${m.club_name} · ${m.tier_name || 'Member'}`,
                              codeText: m.membership_code,
                              token: m.membership_qr_token!,
                            })
                          }
                          className="px-3.5 py-2 rounded-xl bg-[#051332] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <QrCode className="w-3.5 h-3.5 text-[#38BDF8]" />
                          <span>Membership QR</span>
                        </button>
                      )}
                      {m.club_slug && !isArchivedClub && !isInactiveClub && (
                        <button
                          type="button"
                          onClick={() => navigate(`/clubs/${m.club_slug}`)}
                          className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#051332] cursor-pointer"
                        >
                          Open Club Page
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {clubRequests.filter((r) => r.status === 'pending').length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <h2 className="text-sm font-extrabold text-[#051332]">Pending Membership Applications</h2>
              <div className="space-y-2.5">
                {clubRequests
                  .filter((r) => r.status === 'pending')
                  .map((r) => (
                    <div
                      key={r.id}
                      data-testid={`player-pending-req-${r.id}`}
                      className={`flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl border text-xs ${
                        highlightedRequestId === r.id
                          ? 'bg-blue-50/50 border-[#155DFB]'
                          : 'bg-slate-50 border-slate-100'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-extrabold text-[#051332]">{r.club_name}</p>
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold uppercase">
                            Pending Review
                          </span>
                          {r.consent_recorded ? (
                            <span className="px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-[#155DFB] text-[10px] font-bold">
                              Consent Recorded
                            </span>
                          ) : r.is_legacy_without_consent ? (
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-bold">
                              Legacy Application
                            </span>
                          ) : null}
                        </div>
                        <p className="text-slate-500">
                          Tier: {r.requested_tier_name || 'Standard'} · Submitted {formatManilaDateTime(r.created_at)}
                        </p>
                        {r.player_note && (
                          <p className="text-slate-700">&ldquo;{r.player_note}&rdquo;</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleWithdrawRequest(r.id)}
                        className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 font-bold hover:bg-red-50 cursor-pointer"
                      >
                        Withdraw
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {clubRequests.filter((r) => r.status !== 'pending').length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3" data-testid="player-application-history">
              <h2 className="text-sm font-extrabold text-[#051332]">Application History</h2>
              <div className="space-y-2.5">
                {clubRequests
                  .filter((r) => r.status !== 'pending')
                  .map((r) => {
                    const statusDisplay =
                      r.status === 'rejected'
                        ? 'Declined'
                        : r.status.charAt(0).toUpperCase() + r.status.slice(1);
                    const badgeClasses =
                      r.status === 'approved'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : r.status === 'rejected'
                          ? 'bg-red-50 text-red-800 border-red-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200';

                    return (
                      <div
                        key={r.id}
                        data-testid={`player-history-req-${r.id}`}
                        className={`p-3.5 rounded-xl border text-xs space-y-1.5 ${
                          highlightedRequestId === r.id
                            ? 'bg-blue-50/50 border-[#155DFB]'
                            : 'bg-slate-50 border-slate-100'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-extrabold text-[#051332]">{r.club_name}</p>
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold uppercase ${badgeClasses}`}
                            >
                              {statusDisplay}
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-500">
                            {r.reviewed_at
                              ? `Updated ${formatManilaDateTime(r.reviewed_at)}`
                              : `Submitted ${formatManilaDateTime(r.created_at)}`}
                          </span>
                        </div>
                        <p className="text-slate-600">
                          Tier: {r.requested_tier_name || 'Standard'}
                        </p>
                        {r.review_note && (
                          <p
                            className={`p-2 rounded-lg border text-[11px] ${
                              r.status === 'rejected'
                                ? 'bg-red-50 border-red-200 text-red-900'
                                : 'bg-white border-slate-200 text-slate-700'
                            }`}
                          >
                            <strong>
                              {r.status === 'rejected' ? 'Club Decision Reason:' : 'Club Note:'}
                            </strong>{' '}
                            {r.review_note}
                          </p>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* COMMUNITY */}
      {section === 'community' && communityEnabled && (
        <div className="space-y-6">
          <div>
            <h1 className="text-xl font-extrabold text-[#051332]">Player Community</h1>
            <p className="text-xs text-slate-600">
              Opt-in player discovery, friend connections, and looking-for-players posts. Blocked players are strictly hidden.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Connections & Looking for Players */}
            <div className="lg:col-span-5 space-y-5">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="text-sm font-extrabold text-[#051332]">My Connections</h2>
                {connections.length === 0 ? (
                  <p className="text-xs text-slate-500">No connections or requests yet.</p>
                ) : (
                  <div className="space-y-2.5">
                    {connections.map((c) => (
                      <div
                        key={c.connection_id}
                        className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <p className="font-bold text-[#051332]">{c.display_name}</p>
                          <p className="text-slate-500">
                            {c.city || 'Philippines'} · {c.status}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {c.status === 'pending' && c.direction === 'incoming' && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void respondPlayerConnectionRequest(c.connection_id, 'accepted').then(
                                    () => loadAll()
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-[#155DFB] text-white font-bold cursor-pointer"
                              >
                                Accept
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void respondPlayerConnectionRequest(c.connection_id, 'declined').then(
                                    () => loadAll()
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg border border-slate-200 text-slate-700 font-bold cursor-pointer"
                              >
                                Decline
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            title="Block player"
                            onClick={() => void blockPlayerAccount(c.other_user_id).then(() => loadAll())}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <form
                onSubmit={handlePostListing}
                className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
              >
                <h2 className="text-sm font-extrabold text-[#051332]">Post Looking for Players</h2>
                <input
                  type="text"
                  value={listingTitle}
                  onChange={(e) => setListingTitle(e.target.value)}
                  placeholder="e.g. Looking for 2 intermediate pickleball doubles players"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={listingSport}
                    onChange={(e) => setListingSport(e.target.value)}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    {SPORTS_CATALOG.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  <select
                    value={listingSkill}
                    onChange={(e) => setListingSkill(e.target.value as 'all_levels' | SelfSkillLevel)}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    <option value="all_levels">All Levels</option>
                    <option value="beginner">Beginner</option>
                    <option value="intermediate">Intermediate</option>
                    <option value="advanced">Advanced</option>
                    <option value="competitive">Competitive</option>
                  </select>
                </div>
                <input
                  type="text"
                  value={listingCity}
                  onChange={(e) => setListingCity(e.target.value)}
                  placeholder="City (e.g. Makati)"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
                <textarea
                  rows={2}
                  value={listingNotes}
                  onChange={(e) => setListingNotes(e.target.value)}
                  placeholder="Preferred time, club, or court details (no phone numbers)"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
                <button
                  type="submit"
                  className="w-full py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer"
                >
                  Publish 7-Day Listing
                </button>
              </form>
            </div>

            {/* Right: Player Discovery & Activity Board */}
            <div className="lg:col-span-7 space-y-5">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-extrabold text-[#051332]">Discover Players</h2>
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={discoverSportFilter}
                      onChange={(e) => setDiscoverSportFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white"
                    >
                      <option value="">All Sports</option>
                      {SPORTS_CATALOG.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={discoverCityFilter}
                      onChange={(e) => setDiscoverCityFilter(e.target.value)}
                      placeholder="Filter city..."
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs w-32"
                    />
                  </div>
                </div>
                {discoveredPlayers.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No discoverable players match your filters. Enable discovery in Privacy Settings to appear here.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {discoveredPlayers.map((p) => (
                      <div
                        key={p.user_id}
                        className="p-3.5 rounded-xl border border-slate-200 space-y-2 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-extrabold text-[#051332]">{p.display_name}</p>
                            <p className="text-slate-500">
                              {p.city || 'Philippines'}
                              {p.primary_sport ? ` · ${p.primary_sport} (${p.primary_skill_level})` : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            title="Block player"
                            onClick={() => void blockPlayerAccount(p.user_id).then(() => loadAll())}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {p.bio && <p className="text-slate-600 line-clamp-2">{p.bio}</p>}
                        {p.connection_status === 'none' ? (
                          <button
                            type="button"
                            onClick={() =>
                              void sendPlayerConnectionRequest(p.user_id).then(() => loadAll())
                            }
                            className="w-full py-1.5 rounded-lg bg-[#051332] text-white font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>Connect</span>
                          </button>
                        ) : (
                          <p className="font-bold text-[#155DFB] capitalize">
                            {p.connection_status.replace('_', ' ')}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="text-sm font-extrabold text-[#051332]">Looking for Players Board</h2>
                {activityListings.length === 0 ? (
                  <p className="text-xs text-slate-500">No active player listings right now.</p>
                ) : (
                  <div className="space-y-2.5">
                    {activityListings.map((l) => (
                      <div key={l.id} className="p-3.5 rounded-xl bg-slate-50 border border-slate-100 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[#155DFB]">
                            {l.sport_type} · {l.desired_skill_level} · {l.city}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setReportingId(l.id);
                              setReportReason('');
                            }}
                            className="text-slate-400 hover:text-red-600 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Flag className="w-3 h-3" />
                            <span>Report</span>
                          </button>
                        </div>
                        <p className="font-extrabold text-[#051332]">{l.title}</p>
                        {l.notes && <p className="text-slate-600">{l.notes}</p>}
                        <p className="text-[11px] text-slate-500">Posted by {l.author_display_name}</p>
                        {reportingId === l.id && (
                          <div className="flex gap-2 pt-1">
                            <input
                              type="text"
                              value={reportReason}
                              onChange={(e) => setReportReason(e.target.value)}
                              placeholder="Reason for report..."
                              className="flex-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                if (!reportReason.trim()) return;
                                void reportActivityListing(l.id, reportReason.trim()).then(() => {
                                  setReportingId(null);
                                  showToast('success', 'Listing reported to moderators.');
                                });
                              }}
                              className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold cursor-pointer"
                            >
                              Submit
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MATCH HISTORY */}
      {section === 'history' && (
        <div className="space-y-4">
          <div>
            <h1 className="text-xl font-extrabold text-[#051332]">Match History</h1>
            <p className="text-xs text-slate-600">
              Completed doubles &amp; singles matches recorded by venue organizers and club hosts.
            </p>
          </div>
          {matchHistory.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
              <History className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">No verified match history yet</p>
              <p className="text-xs text-slate-500">Matches recorded during live Open Play sessions will appear here.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {matchHistory.map((m) => (
                <div
                  key={m.match_id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-bold">
                      <span className={m.did_win ? 'text-emerald-700' : 'text-slate-600'}>
                        {m.did_win ? 'WIN' : 'LOSS'}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="text-[#155DFB]">{m.sport_type}</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-500">{formatManilaDate(m.completed_at)}</span>
                    </div>
                    <p className="font-extrabold text-[#051332] text-sm">
                      {m.session_title} · {m.facility_name} ({m.court_name})
                    </p>
                    <p className="text-slate-600">
                      Partner: {m.partner_names.join(', ') || 'Solo'} vs{' '}
                      {m.opponent_names.join(', ')}
                    </p>
                  </div>
                  <div className="font-mono text-lg font-black text-[#051332] tabular-nums shrink-0">
                    {m.team_a_score ?? 0} – {m.team_b_score ?? 0}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PLAYER STATS */}
      {section === 'stats' && (
        <div className="space-y-4">
          <div>
            <h1 className="text-xl font-extrabold text-[#051332]">Authoritative Player Statistics</h1>
            <p className="text-xs text-slate-600">
              Server-recomputed totals per sport from completed Open Play matches (strictly tamper-resistant).
            </p>
          </div>
          {sportStats.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
              <BarChart3 className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">No statistics recorded yet</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {sportStats.map((st) => (
                <div key={st.sport_type} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-extrabold text-[#051332]">{st.sport_type}</h3>
                    <span className="font-mono text-xs font-bold text-[#155DFB] tabular-nums">
                      {st.win_rate_percent}% Win Rate
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2 text-center bg-slate-50 rounded-xl p-3 text-xs">
                    <div>
                      <p className="text-slate-500">Played</p>
                      <p className="font-extrabold text-[#051332] tabular-nums">{st.matches_played}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Wins</p>
                      <p className="font-extrabold text-emerald-700 tabular-nums">{st.wins}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Losses</p>
                      <p className="font-extrabold text-slate-700 tabular-nums">{st.losses}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Streak</p>
                      <p className="font-extrabold text-[#155DFB] tabular-nums">{st.current_win_streak}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PROFILE & SETTINGS */}
      {(section === 'profile' || section === 'settings') && (
        <div className="space-y-4">
          {section === 'profile' && applyClubParam && (
            <div
              data-testid="profile-return-banner"
              className={`p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 text-xs ${
                profileSavedForReturn || isPlayerProfileCompleteForClubApplication(playerProfile)
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-blue-50 border-blue-200 text-[#051332]'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
                <div>
                  <p className="font-extrabold">
                    {profileSavedForReturn || isPlayerProfileCompleteForClubApplication(playerProfile)
                      ? 'Your Player Profile is ready for your club membership application.'
                      : 'Complete your Display Name below and save your Player Profile to continue your club membership application.'}
                  </p>
                </div>
              </div>
              {(profileSavedForReturn || isPlayerProfileCompleteForClubApplication(playerProfile)) && (
                <button
                  type="button"
                  data-testid="return-to-club-application-btn"
                  onClick={handleReturnToClubApplication}
                  className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Return to Club Application</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <form
              onSubmit={handleSaveProfile}
              className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-3">
                <h1 className="text-lg font-extrabold text-[#051332]">
                  {section === 'profile' ? 'Player Profile & Identity' : 'Privacy & Discovery Settings'}
                </h1>
              <button
                type="button"
                onClick={() => void handleOpenIdentityQr()}
                className="px-3 py-1.5 rounded-xl bg-[#051332] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>My QR ID</span>
              </button>
            </div>

            <div className="flex items-center gap-4 pb-2 border-b border-slate-100">
              {avatarUrl ? (
                <img src={avatarUrl} alt="Avatar" className="w-14 h-14 rounded-2xl object-cover" />
              ) : (
                <div className="w-14 h-14 rounded-2xl bg-slate-100 text-[#051332] flex items-center justify-center font-extrabold">
                  {(displayName || 'P').slice(0, 1).toUpperCase()}
                </div>
              )}
              <label className="px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-[#155DFB]" />
                <span>Upload Avatar</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleAvatarUpload}
                  className="hidden"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#051332] mb-1">Display Name *</label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#051332] mb-1">Username</label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. rally_queen"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#051332] mb-1">Full Name (Private)</label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#051332] mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#051332] mb-1">Province</label>
                <input
                  type="text"
                  value={province}
                  onChange={(e) => setProvince(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#051332] mb-1">Profile Visibility</label>
                <select
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value as ProfileVisibility)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="public">Public (Opt-in)</option>
                  <option value="members_or_connections">Club Members &amp; Connections</option>
                  <option value="private">Private</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#051332] mb-1">Bio</label>
              <textarea
                rows={2}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={discoverable}
                  onChange={(e) => setDiscoverable(e.target.checked)}
                />
                <span>Allow other players to discover my profile in Community</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lookingForGames}
                  onChange={(e) => setLookingForGames(e.target.checked)}
                />
                <span>Show &ldquo;Looking for Games&rdquo; status</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showStatsPublicly}
                  onChange={(e) => setShowStatsPublicly(e.target.checked)}
                />
                <span>Allow clubmates &amp; connections to view my stats</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showHistoryPublicly}
                  onChange={(e) => setShowHistoryPublicly(e.target.checked)}
                />
                <span>Allow connections to view my match history</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={savingProfile}
              className="px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {savingProfile ? 'Saving...' : 'Save Profile & Privacy'}
            </button>
          </form>

          {/* Sports & Ratings Manager */}
          <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4">
            <h2 className="text-base font-extrabold text-[#051332]">Sports &amp; Skill Levels</h2>
            <div className="space-y-2">
              {(playerProfile?.sports || []).length === 0 ? (
                <p className="text-xs text-slate-500">No sports added yet.</p>
              ) : (
                (playerProfile?.sports || []).map((sp) => (
                  <div
                    key={sp.id}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <p className="font-extrabold text-[#051332]">
                        {sp.sport_type}
                        {sp.is_primary ? ' · Primary' : ''}
                      </p>
                      <p className="text-slate-600 capitalize">
                        {sp.self_skill_level}
                        {sp.preferred_hand ? ` · ${sp.preferred_hand} hand` : ''}
                        {sp.verified_rating ? ` · Verified ${sp.verified_rating}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRemoveSport(sp.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleAddSport} className="space-y-2.5 pt-3 border-t border-slate-100">
              <p className="text-xs font-bold text-[#051332]">Add or Update Sport</p>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={newSportType}
                  onChange={(e) => setNewSportType(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  {SPORTS_CATALOG.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <select
                  value={newSportSkill}
                  onChange={(e) => setNewSportSkill(e.target.value as SelfSkillLevel)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="beginner">Beginner</option>
                  <option value="intermediate">Intermediate</option>
                  <option value="advanced">Advanced</option>
                  <option value="competitive">Competitive</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2 items-center">
                <select
                  value={newSportHand}
                  onChange={(e) => setNewSportHand(e.target.value as PreferredHand)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="right">Right-handed</option>
                  <option value="left">Left-handed</option>
                  <option value="ambidextrous">Ambidextrous</option>
                </select>
                <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newSportPrimary}
                    onChange={(e) => setNewSportPrimary(e.target.checked)}
                  />
                  <span>Primary sport</span>
                </label>
              </div>
              <button
                type="submit"
                className="w-full py-2 rounded-xl bg-[#051332] hover:bg-[#0b204d] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Save Sport Rating</span>
              </button>
            </form>
          </div>
          </div>
        </div>
      )}

      <MembershipConsentModal
        isOpen={Boolean(consentModalClub)}
        club={consentModalClub}
        playerProfile={playerProfile}
        onClose={() => setConsentModalClub(null)}
        onSuccess={(res) => {
          setConsentModalClub(null);
          showToast(
            'success',
            res.outcome === 'joined_active'
              ? `Welcome! Your membership in ${res.clubName} is active.`
              : `Membership application submitted to ${res.clubName} for review.`
          );
          void loadAll();
          void refreshDbNotifications();
        }}
      />

      {/* Reusable QR Pass Modal */}
      {qrModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#051332]/65 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-sm w-full p-6 text-center space-y-4">
            <div className="flex items-start justify-between text-left">
              <div>
                <h2 className="text-base font-extrabold text-[#051332]">{qrModal.title}</h2>
                <p className="text-xs text-slate-500">{qrModal.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setQrModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {qrDataUrl && (
              <img
                src={qrDataUrl}
                alt={qrModal.title}
                className="w-52 h-52 mx-auto rounded-xl border border-slate-200 p-2"
              />
            )}
            <p className="font-mono text-xs font-bold text-[#051332]">{qrModal.codeText}</p>
            <button
              type="button"
              onClick={() => void handleCopy(qrModal.token)}
              className="w-full py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#155DFB] hover:bg-blue-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {copiedKey === qrModal.token ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Token Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Credential Token</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
      {rebookModalTarget && (
        <RebookActionModal
          booking={rebookModalTarget.booking}
          bookingState={rebookStates[rebookModalTarget.booking.reservation_id]}
          initialMode={rebookModalTarget.mode}
          onClose={() => setRebookModalTarget(null)}
          onCompleted={(msg) => {
            showToast('success', msg);
            void loadAll();
          }}
        />
      )}
    </div>
  );
};
