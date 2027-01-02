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
  computeAutoNextMatchSuggestion,
  suggestNextDoublesMatch,
  type AutoSuggestAfterCompletionResult,
  type MatchSuggestion,
} from '../../lib/matchmakingEngine';
import { formatManilaDateTime, formatManilaTime } from '../../lib/openPlayService';
import { getRotationModeLabel } from '../../types/openPlay';
import type { AttendanceStatus, OpenPlayLiveBoardSnapshot, OpenPlayMatchRecord } from '../../types/ecosystem';

interface OpenPlayLiveConsoleProps {
  sessionId: string;
  facilityId: string;
  onBack: () => void;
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

  // Match suggestion & override state
  const [selectedCourtId, setSelectedCourtId] = useState<string>('');
  const [suggestion, setSuggestion] = useState<MatchSuggestion | null>(null);
  const [teamAIds, setTeamAIds] = useState<[string, string]>(['', '']);
  const [teamBIds, setTeamBIds] = useState<[string, string]>(['', '']);
  const [hasManualOverride, setHasManualOverride] = useState(false);
  const hasManualOverrideRef = useRef(false);
  const selectedCourtIdRef = useRef('');
  const loadSeqRef = useRef(0);
  const [startingMatch, setStartingMatch] = useState(false);

  const setManualOverride = useCallback((value: boolean) => {
    hasManualOverrideRef.current = value;
    setHasManualOverride(value);
  }, []);

  useEffect(() => {
    selectedCourtIdRef.current = selectedCourtId;
  }, [selectedCourtId]);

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

  const showMsg = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice((p) => (p?.text === text ? null : p)), 4500);
  }, []);

  const loadBoard = useCallback(
    async (options?: {
      completedCourtId?: string | null;
    }): Promise<{
      board: OpenPlayLiveBoardSnapshot;
      autoResult: AutoSuggestAfterCompletionResult;
    } | null> => {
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
        setBoard(res.board);
        const autoResult = computeAutoNextMatchSuggestion({
          autoMatchmakingEnabled: res.board.session.auto_matchmaking_enabled,
          sessionStatus: res.board.session.status,
          hasManualOverride: hasManualOverrideRef.current,
          rotationMode: res.board.session.rotation_mode,
          courts: res.board.courts,
          participants: res.board.participants,
          matches: res.board.matches,
          completedCourtId: options?.completedCourtId,
          preferredCourtId: selectedCourtIdRef.current,
          winnersStayConsecutiveLimit: res.board.session.winners_stay_consecutive_limit ?? 2,
        });

        if (autoResult.suggestion) {
          const sug = autoResult.suggestion;
          selectedCourtIdRef.current = sug.courtId;
          setSelectedCourtId(sug.courtId);
          setSuggestion(sug);
          setTeamAIds([sug.teamA[0]?.user_id || '', sug.teamA[1]?.user_id || '']);
          setTeamBIds([sug.teamB[0]?.user_id || '', sug.teamB[1]?.user_id || '']);
        } else {
          const firstCourtId = res.board.courts[0]?.id ?? '';
          if (firstCourtId && !selectedCourtIdRef.current) {
            selectedCourtIdRef.current = firstCourtId;
            setSelectedCourtId(firstCourtId);
          }
          if (autoResult.reason !== 'manual_override') {
            setSuggestion(null);
            setTeamAIds(['', '']);
            setTeamBIds(['', '']);
          }
        }

        setLoading(false);
        return { board: res.board, autoResult };
      }
      setLoading(false);
      return null;
    },
    [sessionId, showMsg]
  );

  useEffect(() => {
    setBoard(null);
    setLoading(true);
    selectedCourtIdRef.current = '';
    setSelectedCourtId('');
    setManualOverride(false);
    setSuggestion(null);
    setTeamAIds(['', '']);
    setTeamBIds(['', '']);

    void loadBoard();
    const unsub = subscribeToOpenPlaySessionRealtime(sessionId, () => {
      void loadBoard();
    });
    return () => {
      loadSeqRef.current += 1;
      unsub();
    };
  }, [sessionId, loadBoard, setManualOverride]);

  const busyCourtIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of board?.matches || []) {
      if (m.status === 'in_progress' || m.status === 'scheduled') {
        set.add(m.court_id);
      }
    }
    return set;
  }, [board]);

  const activeMatches = useMemo(
    () => (board?.matches || []).filter((m) => m.status === 'in_progress' || m.status === 'scheduled'),
    [board]
  );
  const completedMatches = useMemo(
    () => (board?.matches || []).filter((m) => m.status === 'completed'),
    [board]
  );

  const eligibleQueue = useMemo(
    () =>
      (board?.participants || []).filter(
        (p) => p.attendance_status === 'waiting' || p.attendance_status === 'checked_in'
      ),
    [board]
  );

  const handleSuggestMatch = () => {
    if (!board) return;
    const courtId =
      (selectedCourtId && !busyCourtIds.has(selectedCourtId) ? selectedCourtId : null) ||
      board.courts.find((c) => !busyCourtIds.has(c.id))?.id ||
      board.courts[0]?.id;
    if (!courtId) {
      showMsg('error', 'No courts assigned to this Open Play session.');
      return;
    }
    selectedCourtIdRef.current = courtId;
    setSelectedCourtId(courtId);
    const sug = suggestNextDoublesMatch({
      rotationMode: board.session.rotation_mode,
      courts: board.courts,
      targetCourtId: courtId,
      participants: board.participants,
      matches: board.matches,
      winnersStayConsecutiveLimit: board.session.winners_stay_consecutive_limit ?? 2,
    });
    if (!sug) {
      showMsg('error', 'Need at least 4 checked-in / waiting players off-court to suggest a doubles match.');
      return;
    }
    setManualOverride(false);
    setSuggestion(sug);
    setTeamAIds([sug.teamA[0]?.user_id || '', sug.teamA[1]?.user_id || '']);
    setTeamBIds([sug.teamB[0]?.user_id || '', sug.teamB[1]?.user_id || '']);
  };

  const handleStartMatch = async () => {
    if (!board || !selectedCourtId) return;
    const allIds = [...teamAIds, ...teamBIds].filter(Boolean);
    if (allIds.length !== 4 || new Set(allIds).size !== 4) {
      showMsg('error', 'Select 4 distinct players across Team A and Team B.');
      return;
    }
    setStartingMatch(true);
    try {
      const res = await createOpenPlayMatch({
        sessionId: board.session.id,
        courtId: selectedCourtId,
        rotationMode: board.session.rotation_mode,
        teamAUserIds: teamAIds,
        teamBUserIds: teamBIds,
      });
      if (!res.success) {
        showMsg('error', res.error || 'Could not start match.');
      } else {
        setManualOverride(false);
        setSuggestion(null);
        setTeamAIds(['', '']);
        setTeamBIds(['', '']);
        showMsg('success', 'Match started and players moved to Playing.');
        await loadBoard();
      }
    } finally {
      setStartingMatch(false);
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

    const refreshed = await loadBoard({ completedCourtId: m.court_id });
    if (!refreshed) {
      showMsg('success', `Match #${m.match_number} completed (${a}–${b}). Player stats updated.`);
      return;
    }

    const { autoResult } = refreshed;
    if (autoResult.suggestion) {
      showMsg(
        'success',
        `Match #${m.match_number} completed (${a}–${b}). Next matchup suggested on ${autoResult.suggestion.courtName}.`
      );
    } else if (autoResult.reason === 'manual_override') {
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
      await loadBoard();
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
            onClick={() => void loadBoard()}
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
        {/* Left: Check-In & Player Queue */}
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

          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold text-[#051332] inline-flex items-center gap-1.5">
                <Users className="w-4 h-4 text-[#155DFB]" />
                <span>Roster &amp; Queue ({board.participants.length})</span>
              </h2>
              <span className="font-bold text-emerald-700 tabular-nums">
                {eligibleQueue.length} waiting
              </span>
            </div>

            {board.participants.length === 0 ? (
              <p className="text-slate-500 py-4 text-center">No confirmed participants yet.</p>
            ) : (
              <div className="space-y-2 max-h-[500px] overflow-y-auto">
                {board.participants.map((p) => (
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
                            }).then(() => loadBoard())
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
                          ).then(() => loadBoard())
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
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Deterministic Smart Matchmaker & Active Courts */}
        <div className="lg:col-span-7 space-y-5">
          {/* Next Match Generator */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#155DFB]" />
                <h2 className="text-sm font-extrabold text-[#051332]">
                  Deterministic Smart Matchmaker
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Target Court"
                  value={selectedCourtId}
                  onChange={(e) => setSelectedCourtId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-bold text-[#051332]"
                >
                  {board.courts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {busyCourtIds.has(c.id) ? '(Active Match)' : '(Open)'}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="suggest-next-match-btn"
                  onClick={handleSuggestMatch}
                  className="px-3.5 py-1.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Suggest Next Doubles</span>
                </button>
              </div>
            </div>

            {suggestion && (
              <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 space-y-1 text-[11px] text-blue-950">
                <p className="font-bold">{suggestion.scoreBreakdown.reasonSummary}</p>
                <p className="tabular-nums text-blue-800">
                  Wait Fairness: {suggestion.scoreBreakdown.waitTimeScore} · Skill Balance:{' '}
                  {suggestion.scoreBreakdown.skillBalanceScore} · Partner Variety:{' '}
                  {suggestion.scoreBreakdown.partnerVarietyScore} · Opponent Variety:{' '}
                  {suggestion.scoreBreakdown.opponentVarietyScore}
                </p>
              </div>
            )}

            {hasManualOverride && (
              <div
                data-testid="manual-override-indicator"
                className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-900 flex items-center justify-between gap-2"
              >
                <span>Manual lineup override active — auto-suggestions will not replace your selection.</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <p className="font-extrabold text-[#051332]">Team A</p>
                {[0, 1].map((idx) => (
                  <select
                    key={`a-${idx}`}
                    data-testid={`team-a-player-${idx}`}
                    value={teamAIds[idx]}
                    onChange={(e) => {
                      const next = [...teamAIds] as [string, string];
                      next[idx] = e.target.value;
                      setTeamAIds(next);
                      setSuggestion(null);
                      setManualOverride(true);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="">Select Player...</option>
                    {board.participants
                      .filter((p) => p.attendance_status !== 'no_show' && p.attendance_status !== 'withdrawn')
                      .map((p) => (
                        <option key={p.user_id} value={p.user_id}>
                          {p.display_name} ({p.attendance_status})
                        </option>
                      ))}
                  </select>
                ))}
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <p className="font-extrabold text-[#051332]">Team B</p>
                {[0, 1].map((idx) => (
                  <select
                    key={`b-${idx}`}
                    data-testid={`team-b-player-${idx}`}
                    value={teamBIds[idx]}
                    onChange={(e) => {
                      const next = [...teamBIds] as [string, string];
                      next[idx] = e.target.value;
                      setTeamBIds(next);
                      setSuggestion(null);
                      setManualOverride(true);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="">Select Player...</option>
                    {board.participants
                      .filter((p) => p.attendance_status !== 'no_show' && p.attendance_status !== 'withdrawn')
                      .map((p) => (
                        <option key={p.user_id} value={p.user_id}>
                          {p.display_name} ({p.attendance_status})
                        </option>
                      ))}
                  </select>
                ))}
              </div>
            </div>

            <button
              type="button"
              disabled={startingMatch}
              onClick={() => void handleStartMatch()}
              className="w-full py-2.5 rounded-xl bg-[#051332] hover:bg-[#0c2459] text-white font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Start Match on Selected Court</span>
            </button>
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
                      void loadBoard();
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
