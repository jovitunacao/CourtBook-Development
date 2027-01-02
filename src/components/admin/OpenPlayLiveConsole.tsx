import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  QrCode,
  Sparkles,
  Play,
  Trophy,
  Tv,
  Edit3,
  Copy,
  Check,
  Users,
  Clock,
  RotateCcw,
} from 'lucide-react';
import {
  checkinOpenPlayParticipant,
  completeOpenPlayMatch,
  correctOpenPlayMatchScore,
  createOpenPlayMatch,
  fetchOpenPlayLiveBoard,
  issueOpenPlayTvToken,
  subscribeToOpenPlaySessionRealtime,
  updateOpenPlayAttendanceStatus,
} from '../../lib/openPlayLiveService';
import {
  compareWaitingPriority,
  getAutoEligibleWaitingPlayers,
  suggestMultiCourtMatches,
  suggestNextDoublesMatch,
  type CourtManualOverride,
  type MatchSuggestion,
  type MultiCourtSuggestionResult,
} from '../../lib/matchmakingEngine';
import { formatManilaDateTime, formatManilaTime } from '../../lib/openPlayService';
import { getRotationModeLabel } from '../../types/openPlay';
import type {
  AttendanceStatus,
  OpenPlayLiveBoardSnapshot,
  OpenPlayLiveParticipant,
  OpenPlayMatchRecord,
} from '../../types/ecosystem';

interface OpenPlayLiveConsoleProps {
  sessionId: string;
  facilityId: string;
  onBack: () => void;
}

const EMPTY_DRAFT: CourtManualOverride = {
  teamAIds: ['', ''],
  teamBIds: ['', ''],
};

function draftFromSuggestion(sug: MatchSuggestion): CourtManualOverride {
  return {
    teamAIds: [sug.teamA[0]?.user_id || '', sug.teamA[1]?.user_id || ''],
    teamBIds: [sug.teamB[0]?.user_id || '', sug.teamB[1]?.user_id || ''],
  };
}

function getPlayerWaitLabel(p: OpenPlayLiveParticipant): string {
  if (p.last_played_at) return `Last played ${formatManilaTime(p.last_played_at)}`;
  if (p.checked_in_at) return `Checked in ${formatManilaTime(p.checked_in_at)}`;
  return p.queue_position != null ? `Queue #${p.queue_position}` : 'Waiting';
}

export const OpenPlayLiveConsole: React.FC<OpenPlayLiveConsoleProps> = ({
  sessionId,
  facilityId,
  onBack,
}) => {
  const [board, setBoard] = useState<OpenPlayLiveBoardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Check-in by code
  const [checkinCode, setCheckinCode] = useState('');

  // Per-court advisory suggestion & manual override state
  const [selectedCourtId, setSelectedCourtId] = useState<string>('');
  const [courtSuggestions, setCourtSuggestions] = useState<Record<string, MatchSuggestion>>({});
  const [courtDrafts, setCourtDrafts] = useState<Record<string, CourtManualOverride>>({});
  const [manualOverrideCourts, setManualOverrideCourts] = useState<Record<string, boolean>>({});
  const [staleOverrideCourts, setStaleOverrideCourts] = useState<string[]>([]);
  const [startingCourtIds, setStartingCourtIds] = useState<Record<string, boolean>>({});

  // Refs prevent stale closures across async RPCs and concurrent realtime updates
  const selectedCourtIdRef = useRef('');
  const courtSuggestionsRef = useRef<Record<string, MatchSuggestion>>({});
  const courtDraftsRef = useRef<Record<string, CourtManualOverride>>({});
  const manualOverrideCourtsRef = useRef<Record<string, boolean>>({});
  const courtSeedsRef = useRef<Record<string, number>>({});
  const pendingCompletedCourtIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const boardRef = useRef<OpenPlayLiveBoardSnapshot | null>(null);

  // Live Score Entry Map
  const [scoreInputs, setScoreInputs] = useState<Record<string, { a: string; b: string }>>({});

  // Score Correction Dialog
  const [correctingMatch, setCorrectingMatch] = useState<OpenPlayMatchRecord | null>(null);
  const [corrA, setCorrA] = useState('11');
  const [corrB, setCorrB] = useState('9');
  const [corrReason, setCorrReason] = useState('');

  // TV Display URL
  const [tvUrl, setTvUrl] = useState<string | null>(null);
  const [copiedTv, setCopiedTv] = useState(false);

  useEffect(() => {
    selectedCourtIdRef.current = selectedCourtId;
  }, [selectedCourtId]);

  useEffect(() => {
    boardRef.current = board;
  }, [board]);

  const showMsg = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice((p) => (p?.text === text ? null : p)), 4500);
  }, []);

  const buildManualOverridesMap = useCallback((): Record<string, CourtManualOverride> => {
    const map: Record<string, CourtManualOverride> = {};
    for (const [courtId, isManual] of Object.entries(manualOverrideCourtsRef.current)) {
      if (isManual && courtDraftsRef.current[courtId]) {
        map[courtId] = courtDraftsRef.current[courtId];
      }
    }
    return map;
  }, []);

  const applyMultiCourtPlan = useCallback(
    (
      nextBoard: OpenPlayLiveBoardSnapshot,
      options?: {
        completedCourtId?: string | null;
        preserveExisting?: boolean;
        targetCourtIds?: string[];
      }
    ): MultiCourtSuggestionResult => {
      const manualOverrides = buildManualOverridesMap();
      const result = suggestMultiCourtMatches({
        autoMatchmakingEnabled: nextBoard.session.auto_matchmaking_enabled,
        sessionStatus: nextBoard.session.status,
        rotationMode: nextBoard.session.rotation_mode,
        courts: nextBoard.courts,
        participants: nextBoard.participants,
        matches: nextBoard.matches,
        manualOverrides,
        prioritizedCourtId: options?.completedCourtId || selectedCourtIdRef.current || null,
        targetCourtIds: options?.targetCourtIds,
        winnersStayConsecutiveLimit: nextBoard.session.winners_stay_consecutive_limit ?? 2,
        courtSeeds: courtSeedsRef.current,
        preserveSuggestions: options?.preserveExisting ? courtSuggestionsRef.current : undefined,
      });

      const nextSuggestions = { ...result.suggestionsByCourt };
      const nextDrafts: Record<string, CourtManualOverride> = {};

      // Keep every court with a manual override intact (even if stale so staff sees it clearly)
      for (const [courtId, isManual] of Object.entries(manualOverrideCourtsRef.current)) {
        if (isManual && courtDraftsRef.current[courtId]) {
          nextDrafts[courtId] = courtDraftsRef.current[courtId];
        }
      }

      // Populate auto-suggested drafts for non-overridden open courts
      for (const [courtId, sug] of Object.entries(nextSuggestions)) {
        if (!manualOverrideCourtsRef.current[courtId]) {
          nextDrafts[courtId] = draftFromSuggestion(sug);
        }
      }

      courtSuggestionsRef.current = nextSuggestions;
      courtDraftsRef.current = nextDrafts;
      setCourtSuggestions(nextSuggestions);
      setCourtDrafts(nextDrafts);
      setStaleOverrideCourts(result.staleOverrideCourtIds);

      // Keep selectedCourtId pointing to an open/suggested court when available
      const currentSelected = selectedCourtIdRef.current;
      const currentIsFree = result.freeCourts.some((c) => c.id === currentSelected);
      const completedIsFree =
        options?.completedCourtId && result.freeCourts.some((c) => c.id === options.completedCourtId);

      const nextSelected =
        (completedIsFree ? options!.completedCourtId! : null) ||
        (currentIsFree ? currentSelected : null) ||
        result.suggestions[0]?.courtId ||
        result.freeCourts[0]?.id ||
        nextBoard.courts[0]?.id ||
        '';

      if (nextSelected && nextSelected !== currentSelected) {
        selectedCourtIdRef.current = nextSelected;
        setSelectedCourtId(nextSelected);
      }

      return result;
    },
    [buildManualOverridesMap]
  );

  const loadBoard = useCallback(
    async (options?: {
      completedCourtId?: string | null;
      preserveExisting?: boolean;
    }): Promise<{
      board: OpenPlayLiveBoardSnapshot;
      plan: MultiCourtSuggestionResult;
    } | null> => {
      if (options?.completedCourtId) {
        pendingCompletedCourtIdRef.current = options.completedCourtId;
      }
      const seq = ++loadSeqRef.current;
      const res = await fetchOpenPlayLiveBoard(sessionId);
      if (seq !== loadSeqRef.current) {
        return null;
      }
      if (res.error) {
        showMsg('error', res.error);
        setLoading(false);
        return null;
      }
      if (res.board) {
        const completedCourtId =
          options?.completedCourtId ?? pendingCompletedCourtIdRef.current ?? null;
        pendingCompletedCourtIdRef.current = null;
        boardRef.current = res.board;
        setBoard(res.board);

        const plan = applyMultiCourtPlan(res.board, {
          completedCourtId,
          preserveExisting: options?.preserveExisting ?? false,
        });

        setLoading(false);
        return { board: res.board, plan };
      }
      setLoading(false);
      return null;
    },
    [sessionId, showMsg, applyMultiCourtPlan]
  );

  useEffect(() => {
    boardRef.current = null;
    setBoard(null);
    setLoading(true);
    selectedCourtIdRef.current = '';
    setSelectedCourtId('');
    courtSuggestionsRef.current = {};
    setCourtSuggestions({});
    courtDraftsRef.current = {};
    setCourtDrafts({});
    manualOverrideCourtsRef.current = {};
    setManualOverrideCourts({});
    setStaleOverrideCourts([]);
    setStartingCourtIds({});
    courtSeedsRef.current = {};
    pendingCompletedCourtIdRef.current = null;

    void loadBoard({ preserveExisting: false });
    const unsub = subscribeToOpenPlaySessionRealtime(sessionId, () => {
      void loadBoard({ preserveExisting: true });
    });
    return () => {
      loadSeqRef.current += 1;
      unsub();
    };
  }, [sessionId, loadBoard]);

  const busyCourtIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of board?.matches || []) {
      if (m.status === 'in_progress' || m.status === 'scheduled') {
        set.add(m.court_id);
      }
    }
    return set;
  }, [board]);

  const freeCourts = useMemo(
    () => (board?.courts || []).filter((c) => !busyCourtIds.has(c.id)),
    [board, busyCourtIds]
  );

  const activeMatches = useMemo(
    () => (board?.matches || []).filter((m) => m.status === 'in_progress' || m.status === 'scheduled'),
    [board]
  );
  const completedMatches = useMemo(
    () => (board?.matches || []).filter((m) => m.status === 'completed'),
    [board]
  );

  const eligibleQueue = useMemo(
    () => (board ? getAutoEligibleWaitingPlayers(board.participants, board.matches) : []),
    [board]
  );

  const proposedCourtByUserId = useMemo(() => {
    const map = new Map<string, string>();
    const courtNameById = new Map((board?.courts || []).map((c) => [c.id, c.name]));
    for (const court of freeCourts) {
      const draft = courtDrafts[court.id];
      if (!draft) continue;
      for (const uid of [...draft.teamAIds, ...draft.teamBIds]) {
        if (uid && !map.has(uid)) {
          map.set(uid, courtNameById.get(court.id) || court.name);
        }
      }
    }
    return map;
  }, [board, freeCourts, courtDrafts]);

  const remainingWaitingQueue = useMemo(() => {
    if (!board) return [];
    const autoEligible = getAutoEligibleWaitingPlayers(board.participants, board.matches);
    return autoEligible
      .filter((p) => !proposedCourtByUserId.has(p.user_id))
      .sort((a, b) => compareWaitingPriority(a, b));
  }, [board, proposedCourtByUserId]);

  const setCourtManualPlayer = (
    courtId: string,
    team: 'teamAIds' | 'teamBIds',
    index: 0 | 1,
    playerId: string
  ) => {
    const current = courtDraftsRef.current[courtId] || EMPTY_DRAFT;
    const updatedTeam = [...current[team]] as [string, string];
    updatedTeam[index] = playerId;
    const nextDraft: CourtManualOverride = {
      ...current,
      [team]: updatedTeam,
    };

    const nextDrafts = { ...courtDraftsRef.current, [courtId]: nextDraft };
    const nextManual = { ...manualOverrideCourtsRef.current, [courtId]: true };
    courtDraftsRef.current = nextDrafts;
    manualOverrideCourtsRef.current = nextManual;
    setCourtDrafts(nextDrafts);
    setManualOverrideCourts(nextManual);

    // Clear auto-suggestion metadata for this overridden court only
    const nextSuggestions = { ...courtSuggestionsRef.current };
    delete nextSuggestions[courtId];
    courtSuggestionsRef.current = nextSuggestions;
    setCourtSuggestions(nextSuggestions);

    // Recompute ONLY non-overridden courts so they avoid colliding with this manual pick
    if (boardRef.current) {
      applyMultiCourtPlan(boardRef.current, { preserveExisting: true });
    }
  };

  const clearCourtOverride = (courtId: string) => {
    const nextManual = { ...manualOverrideCourtsRef.current };
    delete nextManual[courtId];
    manualOverrideCourtsRef.current = nextManual;
    setManualOverrideCourts(nextManual);

    if (boardRef.current) {
      const plan = applyMultiCourtPlan(boardRef.current, {
        preserveExisting: true,
        targetCourtIds: [courtId],
      });
      const sug = plan.suggestionsByCourt[courtId];
      if (sug) {
        showMsg('success', `Restored automatic matchup suggestion on ${sug.courtName}.`);
      }
    }
  };

  const handleRegenerateCourt = (courtId: string) => {
    const currentBoard = boardRef.current;
    if (!currentBoard) return;
    if (busyCourtIds.has(courtId)) {
      showMsg('error', 'That court currently has an active match.');
      return;
    }

    // Bump seed for this court only so random mode rotates deterministically
    courtSeedsRef.current[courtId] = (courtSeedsRef.current[courtId] ?? 42) + 1;

    // Clear manual override for THIS court only (other courts' overrides stay intact)
    const nextManual = { ...manualOverrideCourtsRef.current };
    delete nextManual[courtId];
    manualOverrideCourtsRef.current = nextManual;
    setManualOverrideCourts(nextManual);

    // Reserve all other free courts' manual overrides & existing auto-suggestions
    const reservedOtherIds = new Set<string>();
    for (const c of freeCourts) {
      if (c.id === courtId) continue;
      const isManual = manualOverrideCourtsRef.current[c.id];
      const otherDraft = isManual ? courtDraftsRef.current[c.id] : undefined;
      const otherSug = !isManual ? courtSuggestionsRef.current[c.id] : undefined;
      const ids = otherDraft
        ? [...otherDraft.teamAIds, ...otherDraft.teamBIds]
        : otherSug
        ? [...otherSug.teamA, ...otherSug.teamB].map((p) => p.user_id)
        : [];
      for (const uid of ids) {
        if (uid) reservedOtherIds.add(uid);
      }
    }

    const availableForCourt = getAutoEligibleWaitingPlayers(
      currentBoard.participants,
      currentBoard.matches,
      reservedOtherIds
    );
    const sug = suggestNextDoublesMatch({
      rotationMode: currentBoard.session.rotation_mode,
      courts: currentBoard.courts,
      targetCourtId: courtId,
      participants: availableForCourt,
      matches: currentBoard.matches,
      winnersStayConsecutiveLimit: currentBoard.session.winners_stay_consecutive_limit ?? 2,
      randomSeed: courtSeedsRef.current[courtId],
    });

    if (!sug) {
      showMsg(
        'error',
        'Need at least 4 unassigned checked-in / waiting players off-court to suggest a doubles match.'
      );
      if (currentBoard) {
        applyMultiCourtPlan(currentBoard, { preserveExisting: true, targetCourtIds: [courtId] });
      }
      return;
    }

    const nextSuggestions = { ...courtSuggestionsRef.current, [courtId]: sug };
    const nextDrafts = { ...courtDraftsRef.current, [courtId]: draftFromSuggestion(sug) };
    courtSuggestionsRef.current = nextSuggestions;
    courtDraftsRef.current = nextDrafts;
    setCourtSuggestions(nextSuggestions);
    setCourtDrafts(nextDrafts);
    setStaleOverrideCourts((prev) => prev.filter((id) => id !== courtId));
    selectedCourtIdRef.current = courtId;
    setSelectedCourtId(courtId);
  };

  const handleSuggestAllOpenCourts = () => {
    const currentBoard = boardRef.current;
    if (!currentBoard) return;
    if (freeCourts.length === 0) {
      showMsg('error', 'No open courts available right now.');
      return;
    }
    const plan = applyMultiCourtPlan(currentBoard, {
      preserveExisting: false,
      targetCourtIds: freeCourts.filter((c) => !manualOverrideCourtsRef.current[c.id]).map((c) => c.id),
    });
    if (plan.suggestions.length === 0) {
      showMsg(
        'error',
        'Need at least 4 checked-in / waiting players off-court to suggest a doubles match.'
      );
      return;
    }
    showMsg(
      'success',
      `Updated suggestions across ${plan.suggestions.length} open ${
        plan.suggestions.length === 1 ? 'court' : 'courts'
      }.`
    );
  };

  const handleStartMatchForCourt = async (courtId: string) => {
    const currentBoard = boardRef.current;
    if (!currentBoard || !courtId || startingCourtIds[courtId]) return;

    const draft = courtDraftsRef.current[courtId] || EMPTY_DRAFT;
    const allIds = [...draft.teamAIds, ...draft.teamBIds].filter(Boolean);
    if (allIds.length !== 4 || new Set(allIds).size !== 4) {
      showMsg('error', 'Select 4 distinct players across Team A and Team B.');
      return;
    }

    setStartingCourtIds((prev) => ({ ...prev, [courtId]: true }));
    try {
      const res = await createOpenPlayMatch({
        sessionId: currentBoard.session.id,
        courtId,
        rotationMode: currentBoard.session.rotation_mode,
        teamAUserIds: draft.teamAIds,
        teamBUserIds: draft.teamBIds,
      });
      if (!res.success) {
        showMsg(
          'error',
          res.error || 'Could not start match. Refreshing board to reconcile latest court state.'
        );
        await loadBoard({ preserveExisting: false });
      } else {
        const nextManual = { ...manualOverrideCourtsRef.current };
        delete nextManual[courtId];
        manualOverrideCourtsRef.current = nextManual;
        setManualOverrideCourts(nextManual);

        const nextSuggestions = { ...courtSuggestionsRef.current };
        delete nextSuggestions[courtId];
        courtSuggestionsRef.current = nextSuggestions;
        setCourtSuggestions(nextSuggestions);

        const nextDrafts = { ...courtDraftsRef.current };
        delete nextDrafts[courtId];
        courtDraftsRef.current = nextDrafts;
        setCourtDrafts(nextDrafts);

        const courtName =
          currentBoard.courts.find((c) => c.id === courtId)?.name || 'selected court';
        showMsg('success', `Match started on ${courtName} and players moved to Playing.`);
        await loadBoard({ preserveExisting: true });
      }
    } finally {
      setStartingCourtIds((prev) => ({ ...prev, [courtId]: false }));
    }
  };

  const handleCompleteMatch = async (m: OpenPlayMatchRecord) => {
    const scores = scoreInputs[m.id] || { a: '11', b: '9' };
    const a = parseInt(scores.a, 10);
    const b = parseInt(scores.b, 10);
    if (Number.isNaN(a) || Number.isNaN(b) || a < 0 || b < 0) {
      showMsg('error', 'Enter valid non-negative scores for both teams.');
      return;
    }
    const res = await completeOpenPlayMatch({
      matchId: m.id,
      teamAScore: a,
      teamBScore: b,
      expectedVersion: m.version,
    });
    if (!res.success) {
      showMsg('error', res.error || 'Could not record match result.');
      return;
    }

    const refreshed = await loadBoard({
      completedCourtId: m.court_id,
      preserveExisting: true,
    });
    if (!refreshed) {
      showMsg('success', `Match #${m.match_number} completed (${a}–${b}). Player stats updated.`);
      return;
    }

    const { plan } = refreshed;
    const courtSuggestion = plan.suggestionsByCourt[m.court_id];
    if (courtSuggestion) {
      showMsg(
        'success',
        `Match #${m.match_number} completed (${a}–${b}). Next matchup suggested on ${courtSuggestion.courtName}.`
      );
    } else if (manualOverrideCourtsRef.current[m.court_id]) {
      showMsg(
        'success',
        `Match #${m.match_number} completed (${a}–${b}). Manual lineup override preserved.`
      );
    } else {
      showMsg('success', `Match #${m.match_number} completed (${a}–${b}). Player stats updated.`);
    }
  };

  const handleCheckinCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkinCode.trim()) return;
    const val = checkinCode.trim();
    const res = await checkinOpenPlayParticipant({
      facilityId,
      sessionId,
      qrToken: val.startsWith('LCOP_') ? val : null,
      confirmationCode: val.startsWith('LCOP_') ? null : val,
    });
    if (!res.success) showMsg('error', res.error || 'Check-in failed.');
    else {
      setCheckinCode('');
      showMsg('success', `Checked in (${res.confirmation_code || 'QR Pass verified'}).`);
      await loadBoard({ preserveExisting: true });
    }
  };

  const handleLaunchTv = async () => {
    const res = await issueOpenPlayTvToken(sessionId);
    if (!res.tvToken) {
      showMsg('error', res.error || 'Unable to generate TV Display token.');
      return;
    }
    const fullUrl = `${window.location.origin}/open-play/display/${sessionId}?token=${encodeURIComponent(
      res.tvToken
    )}`;
    setTvUrl(fullUrl);
  };

  if (loading || !board) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
        Loading Live Matchmaking Console...
      </div>
    );
  }

  const isMultiCourtView = freeCourts.length > 1;
  const singleCourtId =
    (selectedCourtId && freeCourts.some((c) => c.id === selectedCourtId) ? selectedCourtId : '') ||
    freeCourts[0]?.id ||
    board.courts[0]?.id ||
    '';

  const renderCourtMatchCard = (
    court: { id: string; name: string },
    options: { isSingleView: boolean }
  ) => {
    const sug = courtSuggestions[court.id];
    const draft = courtDrafts[court.id] || EMPTY_DRAFT;
    const isManual = Boolean(manualOverrideCourts[court.id]);
    const isStale = staleOverrideCourts.includes(court.id);
    const isBusy = busyCourtIds.has(court.id);
    const isStarting = Boolean(startingCourtIds[court.id]);

    const statusBadge = isBusy
      ? { label: 'Active Match', className: 'bg-blue-50 text-blue-800 border-blue-200' }
      : isStale
      ? { label: 'Stale Override', className: 'bg-red-50 text-red-800 border-red-200' }
      : isManual
      ? { label: 'Manual Override', className: 'bg-amber-50 text-amber-900 border-amber-200' }
      : sug
      ? { label: 'Auto-Suggested', className: 'bg-emerald-50 text-emerald-800 border-emerald-200' }
      : { label: 'Needs 4 Players', className: 'bg-slate-100 text-slate-600 border-slate-200' };

    return (
      <div
        key={court.id}
        data-testid={options.isSingleView ? undefined : `court-suggestion-card-${court.id}`}
        className={`rounded-xl border p-4 space-y-3 ${
          isStale
            ? 'border-red-200 bg-red-50/30'
            : isManual
            ? 'border-amber-200 bg-amber-50/30'
            : sug
            ? 'border-blue-200 bg-blue-50/20'
            : 'border-slate-200 bg-slate-50/50'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-extrabold text-[#051332]">{court.name}</h3>
            <span
              className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${statusBadge.className}`}
            >
              {statusBadge.label}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {isManual && (
              <button
                type="button"
                data-testid={`clear-override-${court.id}`}
                onClick={() => clearCourtOverride(court.id)}
                className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-50 text-amber-900 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Use Auto</span>
              </button>
            )}
            <button
              type="button"
              data-testid={options.isSingleView ? 'suggest-next-match-btn' : `regenerate-court-${court.id}`}
              onClick={() => handleRegenerateCourt(court.id)}
              disabled={isBusy}
              className="px-3 py-1 rounded-lg bg-[#155DFB] hover:bg-[#104ad6] text-white font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3 h-3" />
              <span>{options.isSingleView ? 'Suggest Next Doubles' : 'Regenerate'}</span>
            </button>
          </div>
        </div>

        {sug && (
          <div className="p-2.5 rounded-lg bg-blue-50 border border-blue-200 space-y-0.5 text-[11px] text-blue-950">
            <p className="font-bold">{sug.scoreBreakdown.reasonSummary}</p>
            <p className="tabular-nums text-blue-800">
              Wait Fairness: {sug.scoreBreakdown.waitTimeScore} · Skill Balance:{' '}
              {sug.scoreBreakdown.skillBalanceScore} · Partner Variety:{' '}
              {sug.scoreBreakdown.partnerVarietyScore} · Opponent Variety:{' '}
              {sug.scoreBreakdown.opponentVarietyScore}
            </p>
          </div>
        )}

        {isManual && (
          <div
            data-testid={options.isSingleView ? 'manual-override-indicator' : `manual-override-${court.id}`}
            className={`px-3 py-2 rounded-lg border text-[11px] font-semibold ${
              isStale
                ? 'bg-red-50 border-red-200 text-red-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            {isStale
              ? 'Manual lineup needs review — a selected player or court is no longer available or is duplicated across courts.'
              : 'Manual lineup override active — auto-suggestions will not replace your selection.'}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(['teamAIds', 'teamBIds'] as const).map((teamKey) => {
            const label = teamKey === 'teamAIds' ? 'Team A' : 'Team B';
            const prefix = teamKey === 'teamAIds' ? 'team-a' : 'team-b';
            return (
              <div key={teamKey} className="p-2.5 rounded-lg bg-white border border-slate-200 space-y-2">
                <p className="font-extrabold text-[#051332]">{label}</p>
                {([0, 1] as const).map((idx) => (
                  <select
                    key={`${court.id}-${prefix}-${idx}`}
                    aria-label={`${court.name} ${label} Player ${idx + 1}`}
                    data-testid={
                      options.isSingleView
                        ? `${prefix}-player-${idx}`
                        : `court-${court.id}-${prefix}-${idx}`
                    }
                    value={draft[teamKey][idx]}
                    onChange={(e) => setCourtManualPlayer(court.id, teamKey, idx, e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="">Select Player...</option>
                    {board.participants
                      .filter(
                        (p) =>
                          p.attendance_status !== 'no_show' && p.attendance_status !== 'withdrawn'
                      )
                      .map((p) => {
                        const proposedElsewhere = proposedCourtByUserId.get(p.user_id);
                        const suffix =
                          proposedElsewhere && proposedElsewhere !== court.name
                            ? ` · Proposed: ${proposedElsewhere}`
                            : '';
                        return (
                          <option key={p.user_id} value={p.user_id}>
                            {p.display_name} ({p.attendance_status}){suffix}
                          </option>
                        );
                      })}
                  </select>
                ))}
              </div>
            );
          })}
        </div>

        <button
          type="button"
          data-testid={options.isSingleView ? undefined : `start-court-${court.id}`}
          disabled={isStarting || isBusy}
          onClick={() => void handleStartMatchForCourt(court.id)}
          className="w-full py-2 rounded-xl bg-[#051332] hover:bg-[#0c2459] text-white font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Play className="w-3.5 h-3.5 text-[#38BDF8]" />
          <span>
            {isStarting
              ? `Starting on ${court.name}...`
              : options.isSingleView
              ? 'Start Match on Selected Court'
              : `Start Match on ${court.name}`}
          </span>
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-6" data-testid="open-play-live-console">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-[#051332] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Open Play Sessions</span>
          </button>
          <h1 className="text-xl font-extrabold text-[#051332]">
            {board.session.title} · Live Organizer Console
          </h1>
          <p className="text-xs text-slate-600">
            {board.session.sport_type} · {getRotationModeLabel(board.session.rotation_mode)} ·{' '}
            {formatManilaTime(board.session.start_time)}–{formatManilaTime(board.session.end_time)} PHT
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleLaunchTv()}
            className="px-3.5 py-2 rounded-xl bg-[#051332] hover:bg-[#0b204d] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Tv className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Get TV Display Link</span>
          </button>
          <button
            type="button"
            onClick={() => void loadBoard({ preserveExisting: true })}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Sync Board</span>
          </button>
        </div>
      </div>

      {tvUrl && (
        <div className="bg-[#051332] text-white rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="min-w-0 flex-1">
            <p className="font-bold text-[#38BDF8]">Sanitized Venue TV Display URL</p>
            <p className="font-mono text-[11px] truncate text-slate-200">{tvUrl}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(tvUrl);
                setCopiedTv(true);
                setTimeout(() => setCopiedTv(false), 2000);
              }}
              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedTv ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedTv ? 'Copied' : 'Copy Link'}</span>
            </button>
            <a
              href={tvUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-lg bg-[#155DFB] font-bold text-white"
            >
              Open TV Board
            </a>
          </div>
        </div>
      )}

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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Check-In, Remaining Queue & Roster */}
        <div className="lg:col-span-5 space-y-4">
          <form
            onSubmit={handleCheckinCode}
            className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs"
          >
            <div className="flex items-center gap-2 font-extrabold text-[#051332]">
              <QrCode className="w-4 h-4 text-[#155DFB]" />
              <span>Check In Player (OP Code or LCOP QR)</span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={checkinCode}
                onChange={(e) => setCheckinCode(e.target.value)}
                placeholder="OP-XXXXXX or LCOP_..."
                className="flex-1 px-3 py-2 rounded-xl border border-slate-200 font-mono"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#051332] text-white font-bold cursor-pointer"
              >
                Check In
              </button>
            </div>
          </form>

          {/* Remaining Waiting Queue after Proposed Court Assignments */}
          <div
            data-testid="remaining-waiting-queue"
            className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-extrabold text-[#051332] inline-flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[#155DFB]" />
                <span>Waiting Queue ({remainingWaitingQueue.length})</span>
              </h2>
              <span className="text-[11px] font-semibold text-slate-500">
                After proposed courts
              </span>
            </div>
            {remainingWaitingQueue.length === 0 ? (
              <p className="text-slate-500 py-2">
                {eligibleQueue.length === 0
                  ? 'No eligible checked-in or waiting players right now.'
                  : 'All eligible waiting players are assigned to proposed matchups.'}
              </p>
            ) : (
              <div className="space-y-1.5 max-h-[220px] overflow-y-auto">
                {remainingWaitingQueue.map((p, idx) => (
                  <div
                    key={p.user_id}
                    data-testid={`waiting-queue-player-${p.user_id}`}
                    className="px-2.5 py-2 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-[#051332] truncate">
                        {idx + 1}. {p.display_name}
                        {p.skill_level ? ` · ${p.skill_level}` : ''}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {p.games_played}G · {getPlayerWaitLabel(p)}
                      </p>
                    </div>
                    <span className="text-[10px] font-bold uppercase text-emerald-700 shrink-0">
                      {p.attendance_status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold text-[#051332] inline-flex items-center gap-1.5">
                <Users className="w-4 h-4 text-[#155DFB]" />
                <span>Roster &amp; Status ({board.participants.length})</span>
              </h2>
              <span className="font-bold text-emerald-700 tabular-nums">
                {eligibleQueue.length} waiting
              </span>
            </div>

            {board.participants.length === 0 ? (
              <p className="text-slate-500 py-4 text-center">No confirmed participants yet.</p>
            ) : (
              <div className="space-y-2 max-h-[500px] overflow-y-auto">
                {board.participants.map((p) => {
                  const proposedCourt = proposedCourtByUserId.get(p.user_id);
                  return (
                    <div
                      key={p.registration_id}
                      className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-extrabold text-[#051332] truncate">
                          {p.display_name}
                          {p.skill_level ? ` · ${p.skill_level}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {p.confirmation_code} · {p.games_played}G ({p.wins_count}W/{p.losses_count}L)
                          {proposedCourt ? ` · Proposed: ${proposedCourt}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {p.attendance_status === 'registered' && (
                          <button
                            type="button"
                            onClick={() =>
                              void checkinOpenPlayParticipant({
                                facilityId,
                                sessionId,
                                userId: p.user_id,
                              }).then(() => loadBoard({ preserveExisting: true }))
                            }
                            className="px-2.5 py-1 rounded-lg bg-[#155DFB] text-white font-bold cursor-pointer"
                          >
                            Check In
                          </button>
                        )}
                        <select
                          aria-label={`Status for ${p.display_name}`}
                          value={p.attendance_status}
                          onChange={(e) =>
                            void updateOpenPlayAttendanceStatus(
                              sessionId,
                              p.user_id,
                              e.target.value as AttendanceStatus
                            ).then(() => loadBoard({ preserveExisting: true }))
                          }
                          className="px-2 py-1 rounded-lg border border-slate-200 bg-white font-semibold text-[11px]"
                        >
                          <option value="registered">registered</option>
                          <option value="checked_in">checked_in</option>
                          <option value="waiting">waiting</option>
                          <option value="playing">playing</option>
                          <option value="resting">resting</option>
                          <option value="no_show">no_show</option>
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Deterministic Smart Matchmaker & Active Courts */}
        <div className="lg:col-span-7 space-y-5">
          {/* Proposed Matchups (Single-Court OR Grouped Multi-Court) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#155DFB]" />
                  <h2 className="text-sm font-extrabold text-[#051332]">
                    {isMultiCourtView
                      ? `Suggested Matchups (${freeCourts.length} Open Courts)`
                      : 'Deterministic Smart Matchmaker'}
                  </h2>
                </div>
                <p className="text-[11px] text-slate-500">
                  Suggestions are advisory until you click Start Match on a court.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Target Court"
                  value={selectedCourtId}
                  onChange={(e) => {
                    selectedCourtIdRef.current = e.target.value;
                    setSelectedCourtId(e.target.value);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-bold text-[#051332]"
                >
                  {board.courts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {busyCourtIds.has(c.id) ? '(Active Match)' : '(Open)'}
                    </option>
                  ))}
                </select>
                {isMultiCourtView && (
                  <button
                    type="button"
                    data-testid="suggest-all-courts-btn"
                    onClick={handleSuggestAllOpenCourts}
                    className="px-3.5 py-1.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Refresh Auto Courts</span>
                  </button>
                )}
              </div>
            </div>

            {!board.session.auto_matchmaking_enabled && (
              <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 font-medium">
                Automatic matchmaking is disabled for this session. You can still assign or suggest matches manually.
              </div>
            )}

            {isMultiCourtView ? (
              <div className="space-y-3" data-testid="multi-court-suggestions">
                {freeCourts.map((court) =>
                  renderCourtMatchCard(court, { isSingleView: false })
                )}
              </div>
            ) : (
              singleCourtId && (() => {
                const court = board.courts.find((c) => c.id === singleCourtId);
                return court ? renderCourtMatchCard(court, { isSingleView: true }) : null;
              })()
            )}
          </div>

          {/* Active Court Matches */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
            <h2 className="text-sm font-extrabold text-[#051332]">
              Active Court Matches ({activeMatches.length})
            </h2>
            {activeMatches.length === 0 ? (
              <p className="text-slate-500">No matches currently in progress.</p>
            ) : (
              <div className="space-y-3">
                {activeMatches.map((m) => {
                  const teamA = m.participants.filter((p) => p.team_side === 'team_a');
                  const teamB = m.participants.filter((p) => p.team_side === 'team_b');
                  const cur = scoreInputs[m.id] || { a: '11', b: '9' };
                  return (
                    <div
                      key={m.id}
                      data-testid={`active-match-card-${m.court_id}`}
                      className="p-4 rounded-xl border border-blue-200 bg-blue-50/40 space-y-3"
                    >
                      <div className="flex items-center justify-between font-bold text-[#051332]">
                        <span>
                          {m.court_name} · Round {m.round_number} · Match #{m.match_number}
                        </span>
                        <span className="text-[#155DFB] uppercase">{m.status}</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center">
                        <div className="p-2 rounded-lg bg-white border border-slate-200 font-bold text-[#051332]">
                          {teamA.map((p) => p.display_name).join(' & ')}
                        </div>
                        <div className="flex items-center justify-center gap-2">
                          <input
                            type="number"
                            min={0}
                            aria-label="Team A Score"
                            value={cur.a}
                            onChange={(e) =>
                              setScoreInputs((prev) => ({
                                ...prev,
                                [m.id]: { ...cur, a: e.target.value },
                              }))
                            }
                            className="w-14 px-2 py-1.5 rounded-lg border border-slate-300 text-center font-mono font-black"
                          />
                          <span className="font-bold text-slate-400">–</span>
                          <input
                            type="number"
                            min={0}
                            aria-label="Team B Score"
                            value={cur.b}
                            onChange={(e) =>
                              setScoreInputs((prev) => ({
                                ...prev,
                                [m.id]: { ...cur, b: e.target.value },
                              }))
                            }
                            className="w-14 px-2 py-1.5 rounded-lg border border-slate-300 text-center font-mono font-black"
                          />
                        </div>
                        <div className="p-2 rounded-lg bg-white border border-slate-200 font-bold text-[#051332] text-right">
                          {teamB.map((p) => p.display_name).join(' & ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCompleteMatch(m)}
                        className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                      >
                        Record Final Score &amp; Rotate Players
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Completed Matches + Audited Score Correction */}
          {completedMatches.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
              <h2 className="text-sm font-extrabold text-[#051332] inline-flex items-center gap-1.5">
                <Trophy className="w-4 h-4 text-[#155DFB]" />
                <span>Completed Matches ({completedMatches.length})</span>
              </h2>
              <div className="space-y-2">
                {completedMatches.map((m) => {
                  const teamA = m.participants.filter((p) => p.team_side === 'team_a');
                  const teamB = m.participants.filter((p) => p.team_side === 'team_b');
                  return (
                    <div
                      key={m.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <p className="font-bold text-[#051332]">
                          {teamA.map((p) => p.display_name).join(' & ')} vs{' '}
                          {teamB.map((p) => p.display_name).join(' & ')}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {m.court_name} · {m.completed_at ? formatManilaDateTime(m.completed_at) : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-sm font-black text-[#051332] tabular-nums">
                          {m.team_a_score}–{m.team_b_score}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setCorrectingMatch(m);
                            setCorrA(String(m.team_a_score ?? 0));
                            setCorrB(String(m.team_b_score ?? 0));
                            setCorrReason('');
                          }}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-[#051332] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Correct</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Audited Score Correction Modal */}
      {correctingMatch && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#051332]/65 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 space-y-4 text-xs">
            <h2 className="text-base font-extrabold text-[#051332]">
              Correct Match #{correctingMatch.match_number} Score (Audited)
            </h2>
            <p className="text-slate-600">
              Authoritative player win/loss and point differentials will be recalculated immediately and logged in the match audit trail.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">Team A Score</label>
                <input
                  type="number"
                  min={0}
                  value={corrA}
                  onChange={(e) => setCorrA(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Team B Score</label>
                <input
                  type="number"
                  min={0}
                  value={corrB}
                  onChange={(e) => setCorrB(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold mb-1">Correction Reason *</label>
              <input
                type="text"
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                placeholder="e.g. Swapped final rally score on Court 1"
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCorrectingMatch(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!corrReason.trim()) return;
                  void correctOpenPlayMatchScore({
                    matchId: correctingMatch.id,
                    teamAScore: parseInt(corrA, 10) || 0,
                    teamBScore: parseInt(corrB, 10) || 0,
                    reason: corrReason.trim(),
                  }).then((r) => {
                    if (r.error) showMsg('error', r.error);
                    else {
                      setCorrectingMatch(null);
                      showMsg('success', 'Match score corrected & player stats recalculated.');
                      void loadBoard({ preserveExisting: true });
                    }
                  });
                }}
                className="px-4 py-2 rounded-xl bg-[#155DFB] text-white font-bold cursor-pointer"
              >
                Save Correction
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
