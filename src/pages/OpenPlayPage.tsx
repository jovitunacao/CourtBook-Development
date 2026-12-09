import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Info,
  Loader2,
  LogIn,
  MapPin,
  RefreshCw,
  Search,
  Ticket,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import {
  cancelMyOpenPlayRegistrationViaRpc,
  fetchMyOpenPlayRegistrations,
  fetchPublicOpenPlaySessions,
  getPublicSessionRegistrationState,
  joinFreeOpenPlaySessionViaRpc,
  type JoinOpenPlayResponse,
  type PublicSessionAvailabilityCode,
} from '../lib/openPlayCustomerService';
import {
  formatManilaDate,
  formatManilaDateTime,
  formatManilaTime,
  formatPhpPrice,
} from '../lib/openPlayService';
import {
  getRotationModeLabel,
  getSkillLevelLabel,
  type CustomerOpenPlayRegistration,
  type PublicOpenPlaySession,
} from '../types/openPlay';

interface OpenPlayPageProps {
  onOpenAuthModal: (mode?: 'signin' | 'register') => void;
}

interface JoinedConfirmationModalState {
  session: PublicOpenPlaySession;
  result: JoinOpenPlayResponse;
}

const AVAILABILITY_META: Record<
  PublicSessionAvailabilityCode,
  { label: string; className: string; helperText?: string }
> = {
  open_free: {
    label: 'Open · Free',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  joined: {
    label: 'Spot Confirmed',
    className: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  full: {
    label: 'Session Full',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    helperText: 'All spots are currently taken. Check back if a player cancels.',
  },
  not_open_yet: {
    label: 'Opens Soon',
    className: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  closed: {
    label: 'Registration Closed',
    className: 'bg-slate-100 text-slate-600 border-slate-200',
    helperText: 'The registration window for this session has closed.',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-red-50 text-red-700 border-red-200',
    helperText: 'This session was cancelled by the venue.',
  },
  ended: {
    label: 'Session Ended',
    className: 'bg-slate-100 text-slate-500 border-slate-200',
    helperText: 'This session has already ended.',
  },
  paid_coming_soon: {
    label: 'Paid · Coming Soon',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    helperText: 'Online payment for paid Open Play sessions is not available yet. Only free sessions can be joined right now.',
  },
};

export const OpenPlayPage: React.FC<OpenPlayPageProps> = ({ onOpenAuthModal }) => {
  const { user, isDemoSession, isConfigured } = useSupabaseAuth();
  const isSignedInCustomer = Boolean(user && !isDemoSession);

  const [activeTab, setActiveTab] = useState<'browse' | 'my-spots'>('browse');
  const [sessions, setSessions] = useState<PublicOpenPlaySession[]>([]);
  const [myRegistrations, setMyRegistrations] = useState<CustomerOpenPlayRegistration[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [migrationMissing, setMigrationMissing] = useState<boolean>(false);
  const [myRegError, setMyRegError] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedSport, setSelectedSport] = useState<string>('all');
  const [selectedFacilityId, setSelectedFacilityId] = useState<string>('all');

  // Inline feedback & mutation locks
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const busySessionRef = useRef<Set<string>>(new Set());
  const [confirmCancelSessionId, setConfirmCancelSessionId] = useState<string | null>(null);
  const [cardNotice, setCardNotice] = useState<{
    sessionId: string;
    type: 'error' | 'info' | 'success';
    message: string;
  } | null>(null);
  const [globalNotice, setGlobalNotice] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  // Post-join confirmation modal & copy state
  const [joinedConfirmation, setJoinedConfirmation] = useState<JoinedConfirmationModalState | null>(
    null
  );
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const loadData = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      setMyRegError(null);

      try {
        const publicRes = await fetchPublicOpenPlaySessions();
        if (publicRes.migrationMissing) {
          setMigrationMissing(true);
          setSessions([]);
          setLoadError(publicRes.error || 'Open Play browsing is not yet enabled on this database.');
        } else if (publicRes.error) {
          setMigrationMissing(false);
          setLoadError(publicRes.error);
        } else {
          setMigrationMissing(false);
          setSessions(publicRes.sessions);
        }

        if (isSignedInCustomer && !publicRes.migrationMissing) {
          const myRes = await fetchMyOpenPlayRegistrations();
          if (myRes.error) {
            setMyRegError(myRes.error);
          } else {
            setMyRegistrations(myRes.registrations);
          }
        } else {
          setMyRegistrations([]);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isSignedInCustomer]
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeRegistrationBySessionId = useMemo(() => {
    const map = new Map<string, CustomerOpenPlayRegistration>();
    for (const reg of myRegistrations) {
      if (reg.registration_status === 'confirmed') {
        map.set(reg.session_id, reg);
      }
    }
    return map;
  }, [myRegistrations]);

  const activeCount = useMemo(
    () => myRegistrations.filter((r) => r.registration_status === 'confirmed').length,
    [myRegistrations]
  );

  const sportOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      if (s.sport_type.trim()) set.add(s.sport_type.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [sessions]);

  const facilityOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sessions) {
      map.set(s.facility_id, s.facility_name);
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (selectedSport !== 'all' && s.sport_type.toLowerCase() !== selectedSport.toLowerCase()) {
        return false;
      }
      if (selectedFacilityId !== 'all' && s.facility_id !== selectedFacilityId) {
        return false;
      }
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.facility_name.toLowerCase().includes(q) ||
        (s.facility_address || '').toLowerCase().includes(q) ||
        s.sport_type.toLowerCase().includes(q) ||
        getSkillLevelLabel(s.skill_level).toLowerCase().includes(q)
      );
    });
  }, [sessions, searchQuery, selectedSport, selectedFacilityId]);

  const handleCopyCode = async (code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        setCopiedCode(code);
        setTimeout(() => {
          setCopiedCode((prev) => (prev === code ? null : prev));
        }, 2500);
      }
    } catch {
      // Clipboard may be blocked in restricted iframe contexts
    }
  };

  const handleJoinFreeSession = async (session: PublicOpenPlaySession) => {
    if (!isSignedInCustomer) {
      onOpenAuthModal('signin');
      return;
    }
    if (busySessionRef.current.has(session.id)) return;
    busySessionRef.current.add(session.id);
    setBusySessionId(session.id);
    setCardNotice(null);
    setGlobalNotice(null);

    try {
      const res = await joinFreeOpenPlaySessionViaRpc(session.id);
      if (res.success && res.data) {
        setJoinedConfirmation({ session, result: res.data });
        setCardNotice({
          sessionId: session.id,
          type: 'success',
          message: `Spot confirmed! Code: ${res.data.confirmation_code}`,
        });
        await loadData({ silent: true });
      } else {
        setCardNotice({
          sessionId: session.id,
          type: 'error',
          message: res.error || 'Unable to join this Open Play session.',
        });
        // Refresh so updated capacity / status (e.g. final spot just taken) reflects immediately
        await loadData({ silent: true });
      }
    } finally {
      busySessionRef.current.delete(session.id);
      setBusySessionId(null);
    }
  };

  const handleConfirmCancelSpot = async (sessionId: string, sessionTitle: string) => {
    if (!isSignedInCustomer) {
      onOpenAuthModal('signin');
      return;
    }
    if (busySessionRef.current.has(sessionId)) return;
    busySessionRef.current.add(sessionId);
    setBusySessionId(sessionId);
    setCardNotice(null);
    setGlobalNotice(null);

    try {
      const res = await cancelMyOpenPlayRegistrationViaRpc(sessionId);
      setConfirmCancelSessionId(null);
      if (res.success) {
        setGlobalNotice({
          type: 'info',
          message: `Your spot in "${sessionTitle}" has been cancelled and released.`,
        });
        await loadData({ silent: true });
      } else {
        setCardNotice({
          sessionId,
          type: 'error',
          message: res.error || 'Unable to cancel your registration.',
        });
        await loadData({ silent: true });
      }
    } finally {
      busySessionRef.current.delete(sessionId);
      setBusySessionId(null);
    }
  };

  const resetFilters = () => {
    setSearchQuery('');
    setSelectedSport('all');
    setSelectedFacilityId('all');
  };

  return (
    <div className="min-h-[calc(100vh-140px)] bg-slate-50">
      {/* Page Hero */}
      <section className="bg-[#051332] text-white border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
          <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-6">
            <div className="space-y-3 max-w-2xl">
              <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#38BDF8]">
                <Users className="w-3.5 h-3.5" />
                <span>Open Play Sessions · Asia/Manila (PHT)</span>
              </div>
              <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white">
                Drop In &amp; Join Open Play
              </h1>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                Browse upcoming published Open Play sessions across participating venues. Sign in to
                reserve or release your spot in free sessions instantly.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {!isSignedInCustomer && (
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('signin')}
                  data-testid="open-play-signin-cta"
                  className="px-4 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-sm font-bold inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Sign In to Join</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadData({ silent: true })}
                disabled={refreshing || loading}
                className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* View Tabs */}
          <div className="mt-8 flex items-center gap-2 border-b border-white/15">
            <button
              type="button"
              onClick={() => setActiveTab('browse')}
              data-testid="open-play-tab-browse"
              className={`px-4 py-2.5 text-sm font-bold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'browse'
                  ? 'border-[#38BDF8] text-white'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              Upcoming Sessions ({sessions.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('my-spots')}
              data-testid="open-play-tab-my-spots"
              className={`px-4 py-2.5 text-sm font-bold border-b-2 transition-colors cursor-pointer inline-flex items-center gap-2 ${
                activeTab === 'my-spots'
                  ? 'border-[#38BDF8] text-white'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              <span>My Spots</span>
              {isSignedInCustomer && activeCount > 0 && (
                <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-[#38BDF8] text-[#051332]">
                  {activeCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </section>

      {/* Main Content */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        {/* Global Status Notice */}
        {globalNotice && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 text-sm flex items-start justify-between gap-3 ${
              globalNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : globalNotice.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-900'
                : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {globalNotice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" />
              ) : globalNotice.type === 'error' ? (
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
              ) : (
                <Info className="w-4 h-4 mt-0.5 shrink-0 text-blue-600" />
              )}
              <span className="font-medium">{globalNotice.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setGlobalNotice(null)}
              aria-label="Dismiss message"
              className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Demo session info */}
        {isDemoSession && !user && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-900 flex items-start gap-2.5">
            <Info className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
            <span>
              You are viewing an offline demo session. Sign in with a verified LockACourt account to
              join or cancel Open Play spots.
            </span>
          </div>
        )}

        {/* Loading state */}
        {loading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
            <Loader2 className="w-7 h-7 animate-spin text-[#155DFB] mx-auto" />
            <p className="text-sm font-semibold text-slate-700">Loading upcoming Open Play sessions...</p>
          </div>
        ) : !isConfigured ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 sm:p-10 text-center space-y-2 max-w-xl mx-auto">
            <AlertCircle className="w-8 h-8 text-slate-400 mx-auto" />
            <h2 className="text-base font-bold text-slate-900">Service Connection Required</h2>
            <p className="text-sm text-slate-600">
              Live Open Play browsing requires an active Supabase connection.
            </p>
          </div>
        ) : loadError ? (
          <div className="bg-white rounded-2xl border border-red-200 p-8 text-center space-y-4 max-w-xl mx-auto">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900">
                {migrationMissing ? 'Open Play Registration Not Yet Available' : 'Unable to Load Sessions'}
              </h2>
              <p className="text-sm text-slate-600">{loadError}</p>
            </div>
            <button
              type="button"
              onClick={() => void loadData()}
              className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Try Again</span>
            </button>
          </div>
        ) : activeTab === 'browse' ? (
          <>
            {/* Filters Bar */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-6 relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by session title, venue, sport, or skill level..."
                    aria-label="Search Open Play sessions"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#155DFB]/20 focus:border-[#155DFB]"
                  />
                </div>
                <div className="md:col-span-3">
                  <select
                    value={selectedSport}
                    onChange={(e) => setSelectedSport(e.target.value)}
                    aria-label="Filter by sport"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB]/20 focus:border-[#155DFB]"
                  >
                    <option value="all">All Sports</option>
                    {sportOptions.map((sport) => (
                      <option key={sport} value={sport}>
                        {sport}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-3">
                  <select
                    value={selectedFacilityId}
                    onChange={(e) => setSelectedFacilityId(e.target.value)}
                    aria-label="Filter by venue"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB]/20 focus:border-[#155DFB]"
                  >
                    <option value="all">All Venues</option>
                    {facilityOptions.map((fac) => (
                      <option key={fac.id} value={fac.id}>
                        {fac.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {(searchQuery || selectedSport !== 'all' || selectedFacilityId !== 'all') && (
                <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                  <span>
                    Showing <strong className="text-slate-800">{filteredSessions.length}</strong> of{' '}
                    {sessions.length} upcoming sessions
                  </span>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="text-[#155DFB] font-semibold hover:underline cursor-pointer"
                  >
                    Clear filters
                  </button>
                </div>
              )}
            </div>

            {/* Session Cards */}
            {filteredSessions.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 sm:p-12 text-center space-y-3">
                <Calendar className="w-9 h-9 text-slate-300 mx-auto" />
                <h2 className="text-base font-bold text-slate-900">
                  {sessions.length === 0
                    ? 'No Upcoming Open Play Sessions'
                    : 'No Sessions Match Your Filters'}
                </h2>
                <p className="text-sm text-slate-500 max-w-md mx-auto">
                  {sessions.length === 0
                    ? 'Participating venues have not published upcoming Open Play sessions yet. Check back soon!'
                    : 'Try clearing your search or choosing a different sport or venue.'}
                </p>
                {sessions.length > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Show All Sessions
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {filteredSessions.map((session) => {
                  const activeReg = activeRegistrationBySessionId.get(session.id);
                  const state = getPublicSessionRegistrationState(session, Boolean(activeReg));
                  const meta = AVAILABILITY_META[state];
                  const isBusy = busySessionId === session.id;
                  const isConfirmingCancel = confirmCancelSessionId === session.id;
                  const noticeForCard =
                    cardNotice && cardNotice.sessionId === session.id ? cardNotice : null;
                  const isFree = Number(session.price_per_participant) === 0;

                  return (
                    <article
                      key={session.id}
                      data-testid={`open-play-card-${session.id}`}
                      className="bg-white rounded-2xl border border-slate-200 shadow-sm hover:border-slate-300 transition-colors flex flex-col justify-between p-5 sm:p-6 gap-4"
                    >
                      <div className="space-y-4">
                        {/* Top metadata row */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
                            <span className="px-2.5 py-1 rounded-md bg-slate-900 text-white">
                              {session.sport_type}
                            </span>
                            <span className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200">
                              {getSkillLevelLabel(session.skill_level)}
                            </span>
                          </div>
                          <span
                            className={`px-2.5 py-1 rounded-md text-xs font-bold border ${meta.className}`}
                          >
                            {state === 'open_free'
                              ? `Free · ${session.spots_remaining} ${
                                  session.spots_remaining === 1 ? 'spot' : 'spots'
                                } left`
                              : meta.label}
                          </span>
                        </div>

                        {/* Title & Description */}
                        <div className="space-y-1.5">
                          <h2 className="text-lg font-extrabold text-[#051332] leading-snug">
                            {session.title}
                          </h2>
                          {session.description && (
                            <p className="text-sm text-slate-600 line-clamp-2 leading-relaxed">
                              {session.description}
                            </p>
                          )}
                        </div>

                        {/* Venue, Date/Time, Rotation, Courts */}
                        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600 pt-1">
                          <div className="flex items-start gap-2">
                            <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                              <dt className="sr-only">Venue</dt>
                              <dd className="font-bold text-slate-900 truncate">
                                {session.facility_name}
                              </dd>
                              {session.facility_address && (
                                <dd className="text-slate-500 truncate">{session.facility_address}</dd>
                              )}
                            </div>
                          </div>

                          <div className="flex items-start gap-2">
                            <Calendar className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                            <div>
                              <dt className="sr-only">Schedule</dt>
                              <dd className="font-bold text-slate-900">
                                {formatManilaDate(session.start_time)}
                              </dd>
                              <dd className="text-slate-600">
                                {formatManilaTime(session.start_time)} –{' '}
                                {formatManilaTime(session.end_time)} PHT
                              </dd>
                            </div>
                          </div>

                          <div className="flex items-start gap-2">
                            <Clock className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                            <div>
                              <dt className="text-[11px] uppercase tracking-wide font-semibold text-slate-400">
                                Registration Window
                              </dt>
                              <dd className="text-slate-700 font-medium">
                                {state === 'not_open_yet'
                                  ? `Opens ${formatManilaDateTime(session.registration_opens_at)} PHT`
                                  : `Closes ${formatManilaDateTime(session.registration_closes_at)} PHT`}
                              </dd>
                            </div>
                          </div>

                          <div className="flex items-start gap-2">
                            <Users className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                            <div>
                              <dt className="text-[11px] uppercase tracking-wide font-semibold text-slate-400">
                                Rotation &amp; Courts
                              </dt>
                              <dd className="text-slate-700 font-medium">
                                {getRotationModeLabel(session.rotation_mode)}
                                {session.rotation_mode === 'winners_stay' &&
                                session.winners_stay_consecutive_limit
                                  ? ` (max ${session.winners_stay_consecutive_limit})`
                                  : ''}
                              </dd>
                              {session.court_names.length > 0 && (
                                <dd className="text-slate-500 truncate">
                                  {session.court_names.join(', ')}
                                </dd>
                              )}
                            </div>
                          </div>
                        </dl>

                        {/* Price & Capacity Bar */}
                        <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-slate-600">
                              Price per player:{' '}
                              <strong className={isFree ? 'text-emerald-700' : 'text-slate-900'}>
                                {formatPhpPrice(session.price_per_participant)}
                              </strong>
                            </span>
                            <span className="font-bold text-slate-800">
                              {session.confirmed_participants_count}/{session.max_participants} joined
                              {' · '}
                              <span
                                className={
                                  session.spots_remaining === 0
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                                }
                              >
                                {session.spots_remaining} left
                              </span>
                            </span>
                          </div>
                          <progress
                            value={
                              session.confirmed_participants_count + session.held_participants_count
                            }
                            max={Math.max(1, session.max_participants)}
                            aria-label={`Session capacity: ${session.confirmed_participants_count} of ${session.max_participants} joined`}
                            className={`w-full h-2 rounded-full overflow-hidden [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:rounded-full ${
                              session.spots_remaining === 0
                                ? '[&::-webkit-progress-value]:bg-amber-500 [&::-moz-progress-bar]:bg-amber-500'
                                : activeReg
                                ? '[&::-webkit-progress-value]:bg-[#155DFB] [&::-moz-progress-bar]:bg-[#155DFB]'
                                : '[&::-webkit-progress-value]:bg-emerald-500 [&::-moz-progress-bar]:bg-emerald-500'
                            }`}
                          />
                        </div>

                        {/* Active registration confirmation snippet */}
                        {activeReg && (
                          <div className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 text-blue-900">
                              <Ticket className="w-4 h-4 text-blue-600 shrink-0" />
                              <span>
                                Confirmation Code:{' '}
                                <strong className="font-mono tracking-wide">
                                  {activeReg.confirmation_code}
                                </strong>
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopyCode(activeReg.confirmation_code)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-blue-200 text-blue-700 font-semibold hover:bg-blue-100/60 cursor-pointer"
                            >
                              {copiedCode === activeReg.confirmation_code ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                        )}

                        {/* Inline card error / success feedback */}
                        {noticeForCard && (
                          <div
                            role="alert"
                            className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium flex items-start gap-2 ${
                              noticeForCard.type === 'error'
                                ? 'bg-red-50 border-red-200 text-red-800'
                                : noticeForCard.type === 'success'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-blue-50 border-blue-200 text-blue-800'
                            }`}
                          >
                            {noticeForCard.type === 'error' ? (
                              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                            ) : (
                              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                            )}
                            <span>{noticeForCard.message}</span>
                          </div>
                        )}
                      </div>

                      {/* Card Footer Actions */}
                      <div className="pt-3 border-t border-slate-100">
                        {activeReg ? (
                          isConfirmingCancel ? (
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-red-50/70 border border-red-200 rounded-xl p-3">
                              <span className="text-xs font-semibold text-red-900">
                                Release your spot in this session?
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmCancelSessionId(null)}
                                  className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 text-xs font-bold hover:bg-slate-50 cursor-pointer"
                                >
                                  Keep Spot
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleConfirmCancelSpot(session.id, session.title)
                                  }
                                  data-testid={`open-play-confirm-cancel-${session.id}`}
                                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                                >
                                  {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                  <span>Confirm Cancel</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5">
                                <CheckCircle2 className="w-4 h-4" />
                                <span>You&apos;re in this session</span>
                              </span>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmCancelSessionId(session.id)}
                                data-testid={`open-play-cancel-btn-${session.id}`}
                                className="px-3.5 py-2 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                              >
                                Cancel My Spot
                              </button>
                            </div>
                          )
                        ) : state === 'open_free' ? (
                          isSignedInCustomer ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleJoinFreeSession(session)}
                              data-testid={`open-play-join-btn-${session.id}`}
                              className="w-full py-2.5 px-4 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                            >
                              {isBusy ? (
                                <>
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                  <span>Reserving Your Spot...</span>
                                </>
                              ) : (
                                <span>Join Free Session</span>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onOpenAuthModal('signin')}
                              data-testid={`open-play-signin-join-${session.id}`}
                              className="w-full py-2.5 px-4 rounded-xl bg-[#051332] hover:bg-[#0b204d] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                            >
                              <LogIn className="w-4 h-4" />
                              <span>Sign In to Join (Free)</span>
                            </button>
                          )
                        ) : (
                          <div className="flex items-start gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
                            <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                            <span>
                              {state === 'not_open_yet'
                                ? `Registration opens on ${formatManilaDateTime(
                                    session.registration_opens_at
                                  )} PHT.`
                                : meta.helperText || 'Registration is currently unavailable.'}
                            </span>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : /* My Spots Tab */
        !isSignedInCustomer ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-4 max-w-lg mx-auto">
            <Ticket className="w-9 h-9 text-slate-300 mx-auto" />
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900">Sign In to View Your Spots</h2>
              <p className="text-sm text-slate-600">
                Sign in with your LockACourt account to see your confirmed and cancelled Open Play
                registrations.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenAuthModal('signin')}
              className="px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>Sign In</span>
            </button>
          </div>
        ) : myRegError ? (
          <div className="bg-white rounded-2xl border border-red-200 p-8 text-center space-y-3 max-w-lg mx-auto">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
            <p className="text-sm text-slate-700">{myRegError}</p>
            <button
              type="button"
              onClick={() => void loadData({ silent: true })}
              className="px-4 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : myRegistrations.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-4 max-w-lg mx-auto">
            <Ticket className="w-9 h-9 text-slate-300 mx-auto" />
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900">No Open Play Registrations Yet</h2>
              <p className="text-sm text-slate-500">
                Browse upcoming free Open Play sessions and reserve your spot in one click.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('browse')}
              className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-xs font-bold cursor-pointer"
            >
              Browse Upcoming Sessions
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {myRegistrations.map((reg) => {
              const isConfirmed = reg.registration_status === 'confirmed';
              const isSessionCancelled = reg.session_status === 'cancelled';
              const isSessionEnded =
                reg.session_status === 'completed' || Date.parse(reg.end_time) <= Date.now();
              const isBusy = busySessionId === reg.session_id;
              const isConfirmingCancel = confirmCancelSessionId === reg.session_id;

              return (
                <div
                  key={reg.registration_id}
                  className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                      {isSessionCancelled ? (
                        <span className="px-2.5 py-0.5 rounded-md bg-red-50 text-red-700 border border-red-200 inline-flex items-center gap-1">
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Session Cancelled by Venue</span>
                        </span>
                      ) : isConfirmed ? (
                        <span className="px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Confirmed</span>
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                          Cancelled by You
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white">
                        {reg.sport_type}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">
                        {getSkillLevelLabel(reg.skill_level)}
                      </span>
                    </div>

                    <h3 className="text-base font-extrabold text-[#051332]">{reg.session_title}</h3>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                        <MapPin className="w-3.5 h-3.5 text-slate-400" />
                        {reg.facility_name}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        {formatManilaDate(reg.start_time)} · {formatManilaTime(reg.start_time)} –{' '}
                        {formatManilaTime(reg.end_time)} PHT
                      </span>
                      {reg.court_names.length > 0 && (
                        <span className="text-slate-500">{reg.court_names.join(', ')}</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 pt-0.5">
                      <span>
                        Code:{' '}
                        <strong className="font-mono text-slate-800">
                          {reg.confirmation_code}
                        </strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyCode(reg.confirmation_code)}
                        className="text-[#155DFB] font-semibold hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedCode === reg.confirmation_code ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <span>·</span>
                      <span>{formatPhpPrice(reg.amount_due)}</span>
                    </div>
                  </div>

                  {isConfirmed && !isSessionEnded && (
                    <div className="shrink-0">
                      {isConfirmingCancel ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmCancelSessionId(null)}
                            className="px-3 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-bold hover:bg-slate-50 cursor-pointer"
                          >
                            Keep Spot
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleConfirmCancelSpot(reg.session_id, reg.session_title)
                            }
                            className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                          >
                            {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>Confirm Cancel</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmCancelSessionId(reg.session_id)}
                          className="px-4 py-2 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                        >
                          Cancel My Spot
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Post-Join Confirmation Modal */}
      {joinedConfirmation && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-play-confirmed-title"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h2
                    id="open-play-confirmed-title"
                    className="text-lg font-extrabold text-[#051332]"
                  >
                    You&apos;re Registered!
                  </h2>
                  <p className="text-xs text-slate-500">Your free Open Play spot is confirmed.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setJoinedConfirmation(null)}
                aria-label="Close confirmation"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-center space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Confirmation Code
              </div>
              <div
                data-testid="open-play-confirmation-code"
                className="text-2xl font-mono font-extrabold tracking-widest text-[#051332]"
              >
                {joinedConfirmation.result.confirmation_code}
              </div>
              <button
                type="button"
                onClick={() => void handleCopyCode(joinedConfirmation.result.confirmation_code)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-[#155DFB] hover:bg-blue-50 cursor-pointer"
              >
                {copiedCode === joinedConfirmation.result.confirmation_code ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Copied to Clipboard</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Code</span>
                  </>
                )}
              </button>
            </div>

            <dl className="space-y-2 text-xs text-slate-600">
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Session</dt>
                <dd className="font-bold text-slate-900 text-right">
                  {joinedConfirmation.session.title}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Venue</dt>
                <dd className="font-semibold text-slate-900 text-right">
                  {joinedConfirmation.session.facility_name}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Date &amp; Time</dt>
                <dd className="font-semibold text-slate-900 text-right">
                  {formatManilaDate(joinedConfirmation.session.start_time)} ·{' '}
                  {formatManilaTime(joinedConfirmation.session.start_time)} –{' '}
                  {formatManilaTime(joinedConfirmation.session.end_time)} PHT
                </dd>
              </div>
              {joinedConfirmation.session.court_names.length > 0 && (
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Courts</dt>
                  <dd className="font-semibold text-slate-900 text-right">
                    {joinedConfirmation.session.court_names.join(', ')}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Fee</dt>
                <dd className="font-bold text-emerald-700 text-right">Free (₱0.00)</dd>
              </div>
            </dl>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setJoinedConfirmation(null);
                  setActiveTab('my-spots');
                }}
                className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold cursor-pointer"
              >
                View My Spots
              </button>
              <button
                type="button"
                onClick={() => setJoinedConfirmation(null)}
                className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-xs font-bold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
