import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Info,
  Loader2,
  LogIn,
  MapPin,
  QrCode,
  RefreshCw,
  Search,
  Ticket,
  Tv,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { isClubsEnabled, isOpenPlayEcosystemEnabled } from '../lib/featureFlags';
import {
  cancelMyOpenPlayRegistrationViaRpc,
  createOpenPlayCheckoutViaEdge,
  fetchEcosystemOpenPlaySessions,
  fetchMyOpenPlayAttendanceToken,
  fetchMyOpenPlayRegistrations,
  fetchPublicOpenPlaySessions,
  getPublicSessionRegistrationState,
  joinFreeOpenPlaySessionViaRpc,
  type EcosystemOpenPlaySession,
  type PublicSessionAvailabilityCode,
} from '../lib/openPlayCustomerService';
import { fetchOpenPlayLiveBoard } from '../lib/openPlayLiveService';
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
import type { OpenPlayLiveBoardSnapshot } from '../types/ecosystem';

interface OpenPlayPageProps {
  onOpenAuthModal: (mode?: 'signin' | 'register') => void;
}

interface PaidConfirmedModalState {
  registration: CustomerOpenPlayRegistration;
}

interface QrPassModalState {
  registration: CustomerOpenPlayRegistration;
  token: string;
  qrDataUrl: string;
}

const AVAILABILITY_META: Record<
  PublicSessionAvailabilityCode,
  { label: string; className: string; helperText?: string }
> = {
  open_paid: {
    label: 'Open · Pay to Join',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  payment_pending: {
    label: 'Payment Pending',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  paid_confirmed: {
    label: 'Paid & Confirmed',
    className: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  joined: {
    label: 'Spot Confirmed',
    className: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  refund_review: {
    label: 'Refund Review Opened',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    helperText:
      'Your payment arrived after the hold expired or after the session reached capacity. A refund review has been opened.',
  },
  full: {
    label: 'Session Full',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    helperText: 'All spots are currently held or confirmed. Check back if an unpaid hold expires.',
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
  open_free: {
    label: 'Open · Free',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
};

export const OpenPlayPage: React.FC<OpenPlayPageProps> = ({ onOpenAuthModal }) => {
  const { user, session, isDemoSession, isConfigured } = useSupabaseAuth();
  const [searchParams, setSearchParams] = useSearchParams();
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

  // Payment return verification state (?op_ref=...)
  const returnedOpRef = searchParams.get('op_ref')?.trim() || '';
  const [verifyingPaymentRef, setVerifyingPaymentRef] = useState<string | null>(null);
  const handledReturnRef = useRef<string | null>(null);

  // Confirmation modal & copy state
  const [paidConfirmation, setPaidConfirmation] = useState<PaidConfirmedModalState | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [ecosystemById, setEcosystemById] = useState<Record<string, EcosystemOpenPlaySession>>({});
  const [qrPassModal, setQrPassModal] = useState<QrPassModalState | null>(null);
  const [liveBoardModal, setLiveBoardModal] = useState<OpenPlayLiveBoardSnapshot | null>(null);
  const [loadingLiveBoard, setLoadingLiveBoard] = useState<string | null>(null);

  const loadData = useCallback(
    async (opts?: { silent?: boolean }): Promise<CustomerOpenPlayRegistration[]> => {
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      setMyRegError(null);

      let loadedRegs: CustomerOpenPlayRegistration[] = [];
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

          if (isClubsEnabled() || isOpenPlayEcosystemEnabled()) {
            const ecoRes = await fetchEcosystemOpenPlaySessions();
            const map: Record<string, EcosystemOpenPlaySession> = {};
            for (const s of ecoRes.sessions) {
              map[s.id] = s;
            }
            setEcosystemById(map);
          }
        }

        if (isSignedInCustomer && !publicRes.migrationMissing) {
          const myRes = await fetchMyOpenPlayRegistrations();
          if (myRes.error) {
            setMyRegError(myRes.error);
          } else {
            loadedRegs = myRes.registrations;
            setMyRegistrations(myRes.registrations);
          }
        } else {
          setMyRegistrations([]);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }

      return loadedRegs;
    },
    [isSignedInCustomer]
  );

  const handleOpenQrPass = async (reg: CustomerOpenPlayRegistration) => {
    const token =
      (await fetchMyOpenPlayAttendanceToken(reg.registration_id)) || reg.confirmation_code;
    try {
      const qrDataUrl = await QRCode.toDataURL(token, { width: 220, margin: 1 });
      setQrPassModal({ registration: reg, token, qrDataUrl });
    } catch {
      setQrPassModal({ registration: reg, token, qrDataUrl: '' });
    }
  };

  const handleOpenLiveBoard = async (sessionId: string) => {
    setLoadingLiveBoard(sessionId);
    try {
      const res = await fetchOpenPlayLiveBoard(sessionId);
      if (res.board) {
        setLiveBoardModal(res.board);
      } else {
        setGlobalNotice({
          type: 'info',
          message: res.error || 'Live court rotation will appear once check-in starts.',
        });
      }
    } finally {
      setLoadingLiveBoard(null);
    }
  };

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Verify authoritative settlement status when returning from HitPay (?op_ref=OP-...)
  useEffect(() => {
    if (!returnedOpRef || !isSignedInCustomer) return;
    if (handledReturnRef.current === returnedOpRef) return;
    handledReturnRef.current = returnedOpRef;

    let cancelled = false;
    const clearReturnParams = () => {
      const next = new URLSearchParams(searchParams);
      next.delete('op_ref');
      next.delete('pay');
      setSearchParams(next, { replace: true });
    };

    const verifyReturn = async () => {
      setVerifyingPaymentRef(returnedOpRef);
      setActiveTab('my-spots');

      for (let attempt = 0; attempt < 6; attempt++) {
        if (cancelled) return;
        const regs = await loadData({ silent: true });
        if (cancelled) return;

        const matched = regs.find((r) => r.confirmation_code === returnedOpRef);
        if (matched) {
          if (matched.registration_status === 'confirmed') {
            setVerifyingPaymentRef(null);
            setPaidConfirmation({ registration: matched });
            clearReturnParams();
            return;
          }
          if (matched.registration_status === 'expired' && matched.refund_review_status) {
            setVerifyingPaymentRef(null);
            setGlobalNotice({
              type: 'info',
              message:
                matched.refund_review_summary ||
                `Payment for ${matched.confirmation_code} was received after the hold expired or the session filled. A refund review has been opened.`,
            });
            clearReturnParams();
            return;
          }
          if (matched.registration_status === 'expired') {
            setVerifyingPaymentRef(null);
            setGlobalNotice({
              type: 'error',
              message: `Your hold (${matched.confirmation_code}) expired before payment completed.`,
            });
            clearReturnParams();
            return;
          }
        }

        if (attempt < 5) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }

      if (!cancelled) {
        setVerifyingPaymentRef(null);
        setGlobalNotice({
          type: 'info',
          message: `Waiting for HitPay payment confirmation for ${returnedOpRef}. You can click "Refresh Status" below or resume checkout if payment wasn't completed.`,
        });
      }
    };

    void verifyReturn();

    return () => {
      cancelled = true;
    };
  }, [returnedOpRef, isSignedInCustomer, loadData, searchParams, setSearchParams]);

  // Prioritize confirmed > pending_payment > expired with refund_review_status per session
  const registrationBySessionId = useMemo(() => {
    const map = new Map<string, CustomerOpenPlayRegistration>();
    const rank = (r: CustomerOpenPlayRegistration): number => {
      if (r.registration_status === 'confirmed') return 3;
      if (r.registration_status === 'pending_payment') return 2;
      if (r.registration_status === 'expired' && r.refund_review_status) return 1;
      return 0;
    };
    for (const reg of myRegistrations) {
      const rRank = rank(reg);
      if (rRank === 0) continue;
      const prev = map.get(reg.session_id);
      if (!prev || rRank > rank(prev)) {
        map.set(reg.session_id, reg);
      }
    }
    return map;
  }, [myRegistrations]);

  const activeCount = useMemo(
    () =>
      myRegistrations.filter(
        (r) => r.registration_status === 'confirmed' || r.registration_status === 'pending_payment'
      ).length,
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

  const handleJoin = async (opSession: PublicOpenPlaySession | { id: string }) => {
    if (!isSignedInCustomer || !session?.access_token) {
      onOpenAuthModal('signin');
      return;
    }
    if (busySessionRef.current.has(opSession.id)) return;
    busySessionRef.current.add(opSession.id);
    setBusySessionId(opSession.id);
    setCardNotice(null);
    setGlobalNotice(null);

    try {
      if ('price_per_participant' in opSession && Number(opSession.price_per_participant) === 0) {
        const res = await joinFreeOpenPlaySessionViaRpc(opSession.id);
        setCardNotice({
          sessionId: opSession.id,
          type: res.success ? 'success' : 'error',
          message: res.success ? 'Your spot is confirmed.' : res.error || 'Unable to join this session.',
        });
        await loadData({ silent: true });
        return;
      }

      const res = await createOpenPlayCheckoutViaEdge({
        sessionId: opSession.id,
        accessToken: session.access_token,
      });

      if (res.success && res.data?.checkout_url) {
        window.location.assign(res.data.checkout_url);
        return;
      }

      setCardNotice({
        sessionId: opSession.id,
        type: 'error',
        message: res.error || 'Unable to start payment checkout for this Open Play session.',
      });
      await loadData({ silent: true });
    } finally {
      busySessionRef.current.delete(opSession.id);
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
                Browse upcoming published Open Play sessions across participating venues. Sign in,
                join free sessions, or complete checkout for paid sessions.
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
        {/* Payment return verification banner */}
        {verifyingPaymentRef && (
          <div
            role="status"
            className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900 flex items-center gap-3"
          >
            <Loader2 className="w-4 h-4 animate-spin text-[#155DFB] shrink-0" />
            <span className="font-medium">
              Verifying payment confirmation for{' '}
              <strong className="font-mono">{verifyingPaymentRef}</strong>... Your spot will be
              confirmed automatically once HitPay settlement is verified.
            </span>
          </div>
        )}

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
              join Open Play sessions.
            </span>
          </div>
        )}

        {/* Loading state */}
        {loading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
            <Loader2 className="w-7 h-7 animate-spin text-[#155DFB] mx-auto" />
            <p className="text-sm font-semibold text-slate-700">
              Loading upcoming Open Play sessions...
            </p>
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
                {filteredSessions.map((opSession) => {
                  const reg = registrationBySessionId.get(opSession.id);
                  const state = getPublicSessionRegistrationState(opSession, reg);
                  const meta = AVAILABILITY_META[state];
                  const isBusy = busySessionId === opSession.id;
                  const eco = ecosystemById[opSession.id];
                  const isViewerBlocked = eco && eco.is_eligible_for_viewer === false;
                  const noticeForCard =
                    cardNotice && cardNotice.sessionId === opSession.id ? cardNotice : null;

                  return (
                    <article
                      key={opSession.id}
                      data-testid={`open-play-card-${opSession.id}`}
                      className="bg-white rounded-2xl border border-slate-200 shadow-sm hover:border-slate-300 transition-colors flex flex-col justify-between p-5 sm:p-6 gap-4"
                    >
                      <div className="space-y-4">
                        {/* Top metadata row */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
                            <span className="px-2.5 py-1 rounded-md bg-slate-900 text-white">
                              {opSession.sport_type}
                            </span>
                            <span className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200">
                              {getSkillLevelLabel(opSession.skill_level)}
                            </span>
                            {eco?.club_name && (
                              <span className="px-2.5 py-1 rounded-md bg-blue-50 text-[#155DFB] border border-blue-200 inline-flex items-center gap-1">
                                <Award className="w-3 h-3" />
                                <span>{eco.club_name}</span>
                              </span>
                            )}
                          </div>
                          <span
                            className={`px-2.5 py-1 rounded-md text-xs font-bold border ${meta.className}`}
                          >
                            {state === 'open_paid'
                              ? `${formatPhpPrice(opSession.price_per_participant)} · ${
                                  opSession.spots_remaining
                                } ${opSession.spots_remaining === 1 ? 'spot' : 'spots'} left`
                              : meta.label}
                          </span>
                        </div>

                        {/* Title & Description */}
                        <div className="space-y-1.5">
                          <h2 className="text-lg font-extrabold text-[#051332] leading-snug">
                            {opSession.title}
                          </h2>
                          {opSession.description && (
                            <p className="text-sm text-slate-600 line-clamp-2 leading-relaxed">
                              {opSession.description}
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
                                {opSession.facility_name}
                              </dd>
                              {opSession.facility_address && (
                                <dd className="text-slate-500 truncate">
                                  {opSession.facility_address}
                                </dd>
                              )}
                            </div>
                          </div>

                          <div className="flex items-start gap-2">
                            <Calendar className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                            <div>
                              <dt className="sr-only">Schedule</dt>
                              <dd className="font-bold text-slate-900">
                                {formatManilaDate(opSession.start_time)}
                              </dd>
                              <dd className="text-slate-600">
                                {formatManilaTime(opSession.start_time)} –{' '}
                                {formatManilaTime(opSession.end_time)} PHT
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
                                  ? `Opens ${formatManilaDateTime(opSession.registration_opens_at)} PHT`
                                  : `Closes ${formatManilaDateTime(
                                      opSession.registration_closes_at
                                    )} PHT`}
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
                                {getRotationModeLabel(opSession.rotation_mode)}
                                {opSession.rotation_mode === 'winners_stay' &&
                                opSession.winners_stay_consecutive_limit
                                  ? ` (max ${opSession.winners_stay_consecutive_limit})`
                                  : ''}
                              </dd>
                              {opSession.court_names.length > 0 && (
                                <dd className="text-slate-500 truncate">
                                  {opSession.court_names.join(', ')}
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
                              <strong className="text-slate-900">
                                {formatPhpPrice(opSession.price_per_participant)}
                              </strong>
                            </span>
                            <span className="font-bold text-slate-800">
                              {opSession.confirmed_participants_count}/{opSession.max_participants}{' '}
                              confirmed
                              {opSession.held_participants_count > 0 && (
                                <span className="text-amber-700">
                                  {' '}
                                  · {opSession.held_participants_count} held
                                </span>
                              )}
                              {' · '}
                              <span
                                className={
                                  opSession.spots_remaining === 0
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                                }
                              >
                                {opSession.spots_remaining} left
                              </span>
                            </span>
                          </div>
                          <progress
                            value={
                              opSession.confirmed_participants_count +
                              opSession.held_participants_count
                            }
                            max={Math.max(1, opSession.max_participants)}
                            aria-label={`Session capacity: ${
                              opSession.confirmed_participants_count +
                              opSession.held_participants_count
                            } of ${opSession.max_participants} taken or held`}
                            className={`w-full h-2 rounded-full overflow-hidden [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:rounded-full ${
                              opSession.spots_remaining === 0
                                ? '[&::-webkit-progress-value]:bg-amber-500 [&::-moz-progress-bar]:bg-amber-500'
                                : state === 'paid_confirmed'
                                ? '[&::-webkit-progress-value]:bg-[#155DFB] [&::-moz-progress-bar]:bg-[#155DFB]'
                                : state === 'payment_pending'
                                ? '[&::-webkit-progress-value]:bg-amber-500 [&::-moz-progress-bar]:bg-amber-500'
                                : '[&::-webkit-progress-value]:bg-emerald-500 [&::-moz-progress-bar]:bg-emerald-500'
                            }`}
                          />
                        </div>

                        {/* Confirmed snippet */}
                        {reg && state === 'paid_confirmed' && (
                          <div className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 text-blue-900">
                              <Ticket className="w-4 h-4 text-blue-600 shrink-0" />
                              <span>
                                Confirmation Code:{' '}
                                <strong className="font-mono tracking-wide">
                                  {reg.confirmation_code}
                                </strong>
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopyCode(reg.confirmation_code)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-blue-200 text-blue-700 font-semibold hover:bg-blue-100/60 cursor-pointer"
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
                          </div>
                        )}

                        {/* Payment Pending snippet */}
                        {reg && state === 'payment_pending' && (
                          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 space-y-1">
                            <div className="flex items-center justify-between gap-2 font-bold">
                              <span>Hold Reference: {reg.confirmation_code}</span>
                              {reg.hold_expires_at && (
                                <span>
                                  Expires {formatManilaDateTime(reg.hold_expires_at)} PHT
                                </span>
                              )}
                            </div>
                            <p className="text-amber-800">
                              Your spot is temporarily held. Complete payment via HitPay to confirm
                              your registration.
                            </p>
                          </div>
                        )}

                        {/* Refund review snippet */}
                        {reg && state === 'refund_review' && (
                          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                            <span>
                              {reg.refund_review_summary ||
                                'Late payment captured after hold expiry or full capacity. Refund review is open.'}
                            </span>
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
                        {state === 'paid_confirmed' && reg ? (
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5">
                              <CheckCircle2 className="w-4 h-4" />
                              <span>
                                Paid &amp; Confirmed ({formatPhpPrice(reg.amount_due)})
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setActiveTab('my-spots')}
                              className="text-xs font-bold text-[#155DFB] hover:underline cursor-pointer text-left sm:text-right"
                            >
                              View Spot Details
                            </button>
                          </div>
                        ) : state === 'payment_pending' && reg ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {reg.checkout_url ? (
                              <a
                                href={reg.checkout_url}
                                data-testid={`open-play-resume-pay-${opSession.id}`}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors"
                              >
                                <CreditCard className="w-4 h-4" />
                                <span>
                                  Complete Payment · {formatPhpPrice(opSession.price_per_participant)}
                                </span>
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleJoin({ id: opSession.id })}
                                data-testid={`open-play-resume-pay-${opSession.id}`}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                              >
                                {isBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                                <span>Resume Checkout</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={refreshing}
                              onClick={() => void loadData({ silent: true })}
                              className="px-3.5 py-2.5 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
                              />
                              <span>Check Status</span>
                            </button>
                          </div>
                        ) : isViewerBlocked && (state === 'open_paid' || state === 'open_free') ? (
                          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 space-y-1.5">
                            <p className="font-semibold">
                              {eco?.ineligibility_reason ||
                                'Membership or skill eligibility required to join this session.'}
                            </p>
                            {eco?.club_id && isClubsEnabled() && (
                              <Link
                                to="/clubs"
                                className="inline-flex items-center gap-1 font-bold text-[#155DFB] hover:underline"
                              >
                                <span>Browse Clubs to Request Membership</span>
                              </Link>
                            )}
                          </div>
                        ) : state === 'open_paid' || state === 'open_free' ? (
                          isSignedInCustomer ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleJoin(opSession)}
                              data-testid={`open-play-${state === 'open_free' ? 'free' : 'pay'}-btn-${opSession.id}`}
                              className="w-full py-2.5 px-4 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                            >
                              {isBusy ? (
                                <>
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                  <span>{state === 'open_free' ? 'Joining...' : 'Holding Spot & Opening Checkout...'}</span>
                                </>
                              ) : state === 'open_free' ? (
                                <span>Join Free Session</span>
                              ) : (
                                <>
                                  <CreditCard className="w-4 h-4" />
                                  <span>
                                    Pay to Join · {formatPhpPrice(opSession.price_per_participant)}
                                  </span>
                                </>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onOpenAuthModal('signin')}
                              data-testid={`open-play-signin-join-${opSession.id}`}
                              className="w-full py-2.5 px-4 rounded-xl bg-[#051332] hover:bg-[#0b204d] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                            >
                              <LogIn className="w-4 h-4" />
                              <span>
                                {state === 'open_free'
                                  ? 'Sign In to Join Free'
                                  : `Sign In to Pay & Join (${formatPhpPrice(opSession.price_per_participant)})`}
                              </span>
                            </button>
                          )
                        ) : (
                          <div className="flex items-start gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
                            <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                            <span>
                              {state === 'not_open_yet'
                                ? `Registration opens on ${formatManilaDateTime(
                                    opSession.registration_opens_at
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
                Sign in with your LockACourt account to track pending checkouts, confirmed Open Play
                passes, and refund reviews.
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
                Browse upcoming Open Play sessions and pay to lock in your spot.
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
              const isPendingPayment = reg.registration_status === 'pending_payment';
              const isExpired = reg.registration_status === 'expired';
              const isPaidSpot = Number(reg.amount_due) > 0;
              const isSessionCancelled = reg.session_status === 'cancelled';
              const isSessionEnded =
                reg.session_status === 'completed' || Date.parse(reg.end_time) <= Date.now();
              const isBusy = busySessionId === reg.session_id;
              const isConfirmingCancel = confirmCancelSessionId === reg.session_id;

              return (
                <div
                  key={reg.registration_id}
                  data-testid={`my-spot-row-${reg.registration_id}`}
                  className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                      {isSessionCancelled && !isPendingPayment ? (
                        <span className="px-2.5 py-0.5 rounded-md bg-red-50 text-red-700 border border-red-200 inline-flex items-center gap-1">
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Session Cancelled by Venue</span>
                        </span>
                      ) : isConfirmed ? (
                        <span className="px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isPaidSpot ? 'Paid & Confirmed' : 'Confirmed'}</span>
                        </span>
                      ) : isPendingPayment ? (
                        <span className="px-2.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" />
                          <span>Payment Pending</span>
                        </span>
                      ) : isExpired && reg.refund_review_status ? (
                        <span className="px-2.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 inline-flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>Refund Review Opened</span>
                        </span>
                      ) : isExpired ? (
                        <span className="px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                          Hold Expired
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                          Cancelled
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
                      {isPendingPayment && reg.hold_expires_at && (
                        <>
                          <span>·</span>
                          <span className="text-amber-700 font-medium">
                            Hold expires {formatManilaDateTime(reg.hold_expires_at)} PHT
                          </span>
                        </>
                      )}
                    </div>

                    {isExpired && reg.refund_review_status && (
                      <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                        {reg.refund_review_summary ||
                          'Verified payment arrived after hold expiry or when the session was already full. Our support team has an open refund review case.'}
                      </p>
                    )}
                  </div>

                  {isPendingPayment && !isSessionEnded && (
                    <div className="shrink-0 flex flex-wrap items-center gap-2">
                      {reg.checkout_url ? (
                        <a
                          href={reg.checkout_url}
                          className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-xs font-bold inline-flex items-center gap-1.5"
                        >
                          <CreditCard className="w-3.5 h-3.5" />
                          <span>Complete Payment</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleJoin({ id: reg.session_id })}
                          className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Resume Checkout</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={refreshing}
                        onClick={() => void loadData({ silent: true })}
                        className="px-3 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold cursor-pointer disabled:opacity-60"
                      >
                        Refresh Status
                      </button>
                    </div>
                  )}

                  {isConfirmed && (
                    <div className="shrink-0 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleOpenQrPass(reg)}
                        className="px-3.5 py-2 rounded-xl bg-[#051332] hover:bg-[#0c2459] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <QrCode className="w-3.5 h-3.5 text-[#38BDF8]" />
                        <span>Check-In QR</span>
                      </button>
                      {!isSessionEnded && (
                        <button
                          type="button"
                          disabled={loadingLiveBoard === reg.session_id}
                          onClick={() => void handleOpenLiveBoard(reg.session_id)}
                          className="px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-[#051332] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Tv className="w-3.5 h-3.5 text-[#155DFB]" />
                          <span>Live Queue</span>
                        </button>
                      )}
                      {!isPaidSpot && !isSessionEnded && (
                        isConfirmingCancel ? (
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
                        )
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Paid & Confirmed Modal */}
      {paidConfirmation && (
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
                    Paid &amp; Confirmed!
                  </h2>
                  <p className="text-xs text-slate-500">
                    Your Open Play payment has been verified and settled.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPaidConfirmation(null)}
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
                {paidConfirmation.registration.confirmation_code}
              </div>
              <button
                type="button"
                onClick={() => void handleCopyCode(paidConfirmation.registration.confirmation_code)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-[#155DFB] hover:bg-blue-50 cursor-pointer"
              >
                {copiedCode === paidConfirmation.registration.confirmation_code ? (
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
                  {paidConfirmation.registration.session_title}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Venue</dt>
                <dd className="font-semibold text-slate-900 text-right">
                  {paidConfirmation.registration.facility_name}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Date &amp; Time</dt>
                <dd className="font-semibold text-slate-900 text-right">
                  {formatManilaDate(paidConfirmation.registration.start_time)} ·{' '}
                  {formatManilaTime(paidConfirmation.registration.start_time)} –{' '}
                  {formatManilaTime(paidConfirmation.registration.end_time)} PHT
                </dd>
              </div>
              {paidConfirmation.registration.court_names.length > 0 && (
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Courts</dt>
                  <dd className="font-semibold text-slate-900 text-right">
                    {paidConfirmation.registration.court_names.join(', ')}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Amount Paid</dt>
                <dd className="font-bold text-emerald-700 text-right">
                  {formatPhpPrice(paidConfirmation.registration.amount_due)}
                </dd>
              </div>
            </dl>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  const targetReg = paidConfirmation.registration;
                  setPaidConfirmation(null);
                  setActiveTab('my-spots');
                  void handleOpenQrPass(targetReg);
                }}
                className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5 text-[#155DFB]" />
                <span>Show Check-In QR</span>
              </button>
              <button
                type="button"
                onClick={() => setPaidConfirmation(null)}
                className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-xs font-bold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Open Play LCOP_ Check-In QR Pass Modal */}
      {qrPassModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-sm w-full p-6 text-center space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-[#051332]">Open Play Check-In QR</h2>
              <button
                type="button"
                onClick={() => setQrPassModal(null)}
                aria-label="Close QR pass"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1 text-xs text-slate-600">
              <p className="font-bold text-slate-900">{qrPassModal.registration.session_title}</p>
              <p>{qrPassModal.registration.facility_name}</p>
            </div>
            {qrPassModal.qrDataUrl && (
              <div className="inline-block p-3 rounded-2xl bg-white border border-slate-200 shadow-xs">
                <img
                  src={qrPassModal.qrDataUrl}
                  alt="Open Play Check-In QR Code"
                  className="w-48 h-48 mx-auto"
                />
              </div>
            )}
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
              <p className="text-[11px] uppercase tracking-wider font-bold text-slate-500">
                Confirmation Code
              </p>
              <p className="font-mono font-black text-base text-[#051332]">
                {qrPassModal.registration.confirmation_code}
              </p>
            </div>
            <p className="text-[11px] text-slate-500">
              Present this QR pass at the front desk to enter the active court rotation queue.
            </p>
          </div>
        </div>
      )}

      {/* Player Read-Only Live Court Board Modal */}
      {liveBoardModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-extrabold text-[#051332]">
                  {liveBoardModal.session.title} · Live Queue &amp; Courts
                </h2>
                <p className="text-xs text-slate-500">
                  {liveBoardModal.session.facility_name} ·{' '}
                  {getRotationModeLabel(liveBoardModal.session.rotation_mode)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLiveBoardModal(null)}
                aria-label="Close live board"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <h3 className="font-extrabold text-[#051332]">
                On Court Now (
                {liveBoardModal.matches.filter((m) => m.status === 'in_progress').length})
              </h3>
              {liveBoardModal.matches.filter((m) => m.status === 'in_progress').length === 0 ? (
                <p className="text-slate-500">Waiting for organizer to start the next match.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {liveBoardModal.matches
                    .filter((m) => m.status === 'in_progress')
                    .map((m) => (
                      <div
                        key={m.id}
                        className="p-3 rounded-xl bg-blue-50/50 border border-blue-200 space-y-1.5"
                      >
                        <p className="font-bold text-[#155DFB]">
                          {m.court_name} · Match #{m.match_number}
                        </p>
                        <p className="font-semibold text-[#051332]">
                          {m.participants
                            .filter((p) => p.team_side === 'team_a')
                            .map((p) => p.display_name)
                            .join(' & ')}{' '}
                          vs{' '}
                          {m.participants
                            .filter((p) => p.team_side === 'team_b')
                            .map((p) => p.display_name)
                            .join(' & ')}
                        </p>
                      </div>
                    ))}
                </div>
              )}
            </div>

            <div className="space-y-2 text-xs">
              <h3 className="font-extrabold text-[#051332]">
                Player Queue ({liveBoardModal.participants.length})
              </h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {liveBoardModal.participants.map((p, idx) => (
                  <div
                    key={p.registration_id}
                    className="px-3.5 py-2 flex items-center justify-between gap-2"
                  >
                    <span className="font-bold text-[#051332]">
                      {idx + 1}. {p.display_name}
                    </span>
                    <span className="text-slate-600 tabular-nums">
                      {p.attendance_status.replace('_', ' ')} · {p.games_played}G
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
