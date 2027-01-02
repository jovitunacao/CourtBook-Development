// ==============================================================================
// LockaCourt — Deterministic Doubles Smart Matchmaking Engine (Pure AI-Free)
// Implements weighted fairness scoring + rotation rules across all 13 Open Play
// modes while strictly guaranteeing zero duplicate active players or busy courts.
// ==============================================================================

import type { OpenPlayLiveBoardSnapshot, OpenPlayLiveParticipant, OpenPlayMatchRecord, SelfSkillLevel } from '../types/ecosystem';
import type { OpenPlayRotationMode } from '../types/openPlay';

export interface MatchSuggestion {
  courtId: string;
  courtName: string;
  teamA: OpenPlayLiveParticipant[];
  teamB: OpenPlayLiveParticipant[];
  scoreBreakdown: {
    totalScore: number;
    skillBalanceScore: number;
    waitTimeScore: number;
    partnerVarietyScore: number;
    opponentVarietyScore: number;
    gameBalanceScore: number;
    modeApplied: OpenPlayRotationMode;
    reasonSummary: string;
  };
}

export interface GenerateMatchOptions {
  rotationMode: OpenPlayRotationMode;
  courts: Array<{ id: string; name: string }>;
  participants: OpenPlayLiveParticipant[];
  matches: OpenPlayMatchRecord[];
  winnersStayConsecutiveLimit?: number | null;
  targetCourtId?: string | null;
  randomSeed?: number;
}

const SKILL_NUMERIC_MAP: Record<SelfSkillLevel, number> = {
  beginner: 1,
  intermediate: 2,
  advanced: 3,
  competitive: 4,
};

export function getParticipantRatingValue(p: OpenPlayLiveParticipant): number {
  if (typeof p.verified_rating === 'number' && !Number.isNaN(p.verified_rating)) {
    return Math.max(1, Math.min(4, p.verified_rating));
  }
  return p.skill_level ? SKILL_NUMERIC_MAP[p.skill_level] || 2 : 2;
}

function seededUnit(seed: number, key: string): number {
  let h = seed ^ 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

export function buildMatchHistoryGraphs(matches: OpenPlayMatchRecord[]) {
  const partnerCounts = new Map<string, number>();
  const opponentCounts = new Map<string, number>();

  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  for (const m of matches) {
    if (m.status === 'cancelled') continue;
    const teamA = m.participants.filter((p) => p.team_side === 'team_a').map((p) => p.user_id);
    const teamB = m.participants.filter((p) => p.team_side === 'team_b').map((p) => p.user_id);

    if (teamA.length === 2) {
      const k = pairKey(teamA[0], teamA[1]);
      partnerCounts.set(k, (partnerCounts.get(k) || 0) + 1);
    }
    if (teamB.length === 2) {
      const k = pairKey(teamB[0], teamB[1]);
      partnerCounts.set(k, (partnerCounts.get(k) || 0) + 1);
    }
    for (const a of teamA) {
      for (const b of teamB) {
        const k = pairKey(a, b);
        opponentCounts.set(k, (opponentCounts.get(k) || 0) + 1);
      }
    }
  }

  const getPartnerRepeats = (a: string, b: string) => partnerCounts.get(pairKey(a, b)) || 0;
  const getOpponentRepeats = (a: string, b: string) => opponentCounts.get(pairKey(a, b)) || 0;

  return { getPartnerRepeats, getOpponentRepeats };
}

export function getBusyCourtIds(matches: OpenPlayMatchRecord[]): Set<string> {
  const busy = new Set<string>();
  for (const m of matches) {
    if (m.status === 'scheduled' || m.status === 'in_progress') {
      busy.add(m.court_id);
    }
  }
  return busy;
}

export function getBusyPlayerIds(matches: OpenPlayMatchRecord[]): Set<string> {
  const busy = new Set<string>();
  for (const m of matches) {
    if (m.status === 'scheduled' || m.status === 'in_progress') {
      for (const p of m.participants) {
        busy.add(p.user_id);
      }
    }
  }
  return busy;
}

export function getEligibleAvailablePlayers(
  participants: OpenPlayLiveParticipant[],
  matches: OpenPlayMatchRecord[]
): OpenPlayLiveParticipant[] {
  const busyPlayers = getBusyPlayerIds(matches);
  return participants.filter(
    (p) =>
      (p.attendance_status === 'checked_in' ||
        p.attendance_status === 'waiting' ||
        p.attendance_status === 'resting') &&
      !busyPlayers.has(p.user_id)
  );
}

/**
 * Computes all 3 possible 2v2 pairings of a 4-player group and picks the best team split.
 */
function pickOptimalTeamSplit(
  four: OpenPlayLiveParticipant[],
  mode: OpenPlayRotationMode,
  graphs: ReturnType<typeof buildMatchHistoryGraphs>,
  maxGamesInPool: number,
  maxWaitMs: number,
  nowMs: number
) {
  const [p0, p1, p2, p3] = four;
  const splits: Array<[OpenPlayLiveParticipant[], OpenPlayLiveParticipant[]]> = [
    [[p0, p1], [p2, p3]],
    [[p0, p2], [p1, p3]],
    [[p0, p3], [p1, p2]],
  ];

  // Fixed-partner pairing boost if two players share a fixed partner link
  const respectsFixedPartner = (team: OpenPlayLiveParticipant[]) =>
    team[0].fixed_partner_user_id === team[1].user_id ||
    team[1].fixed_partner_user_id === team[0].user_id;

  let bestSplit = splits[0];
  let bestComposite = -Infinity;
  let bestDetails = {
    skillBalanceScore: 0,
    waitTimeScore: 0,
    partnerVarietyScore: 0,
    opponentVarietyScore: 0,
    gameBalanceScore: 0,
  };

  // Shared group fairness terms (Wait Time 30% + Game Balance 5%)
  const waitScores = four.map((p) => {
    const refTime = p.last_played_at
      ? Date.parse(p.last_played_at)
      : p.checked_in_at
      ? Date.parse(p.checked_in_at)
      : nowMs;
    const waited = Math.max(0, nowMs - refTime);
    return maxWaitMs > 0 ? Math.min(1, waited / maxWaitMs) : 0.5;
  });
  const waitTimeScore = waitScores.reduce((a, b) => a + b, 0) / 4;

  const gameDeficits = four.map((p) =>
    maxGamesInPool > 0 ? Math.max(0, 1 - p.games_played / (maxGamesInPool + 1)) : 1
  );
  const gameBalanceScore = gameDeficits.reduce((a, b) => a + b, 0) / 4;

  for (const [teamA, teamB] of splits) {
    const avgA = (getParticipantRatingValue(teamA[0]) + getParticipantRatingValue(teamA[1])) / 2;
    const avgB = (getParticipantRatingValue(teamB[0]) + getParticipantRatingValue(teamB[1])) / 2;
    const diff = Math.abs(avgA - avgB);
    const skillBalanceScore = Math.max(0, 1 - diff / 3);

    const partnerRepeats =
      graphs.getPartnerRepeats(teamA[0].user_id, teamA[1].user_id) +
      graphs.getPartnerRepeats(teamB[0].user_id, teamB[1].user_id);
    const partnerVarietyScore = 1 / (1 + partnerRepeats);

    let opponentRepeats = 0;
    for (const a of teamA) {
      for (const b of teamB) {
        opponentRepeats += graphs.getOpponentRepeats(a.user_id, b.user_id);
      }
    }
    const opponentVarietyScore = 1 / (1 + opponentRepeats * 0.5);

    let composite: number;
    if (mode === 'fixed_partners') {
      const fixedBonus =
        (respectsFixedPartner(teamA) ? 0.5 : 0) + (respectsFixedPartner(teamB) ? 0.5 : 0);
      composite = fixedBonus * 0.5 + skillBalanceScore * 0.3 + waitTimeScore * 0.2;
    } else if (mode === 'social' || mode === 'round_robin') {
      // Maximize fresh partner & opponent variety
      composite =
        0.2 * skillBalanceScore +
        0.25 * waitTimeScore +
        0.3 * partnerVarietyScore +
        0.2 * opponentVarietyScore +
        0.05 * gameBalanceScore;
    } else if (mode === 'skill_based' || mode === 'skill_matched') {
      // Prioritize closest rating parity
      const spread =
        Math.max(...four.map(getParticipantRatingValue)) -
        Math.min(...four.map(getParticipantRatingValue));
      const tightSkillScore = Math.max(0, 1 - spread / 3) * 0.5 + skillBalanceScore * 0.5;
      composite =
        0.5 * tightSkillScore +
        0.25 * waitTimeScore +
        0.15 * partnerVarietyScore +
        0.05 * opponentVarietyScore +
        0.05 * gameBalanceScore;
    } else {
      // Smart Balanced / Hybrid Smart Match / Default weights:
      // 35% skill balance + 30% wait time + 20% partner variety + 10% opponent variety + 5% game balance
      composite =
        0.35 * skillBalanceScore +
        0.3 * waitTimeScore +
        0.2 * partnerVarietyScore +
        0.1 * opponentVarietyScore +
        0.05 * gameBalanceScore;
    }

    if (composite > bestComposite) {
      bestComposite = composite;
      bestSplit = [teamA, teamB];
      bestDetails = {
        skillBalanceScore: Number(skillBalanceScore.toFixed(3)),
        waitTimeScore: Number(waitTimeScore.toFixed(3)),
        partnerVarietyScore: Number(partnerVarietyScore.toFixed(3)),
        opponentVarietyScore: Number(opponentVarietyScore.toFixed(3)),
        gameBalanceScore: Number(gameBalanceScore.toFixed(3)),
      };
    }
  }

  return {
    teamA: bestSplit[0],
    teamB: bestSplit[1],
    totalScore: Number(bestComposite.toFixed(4)),
    ...bestDetails,
  };
}

/** Recommend the next match only when automatic matchmaking is enabled. */
export function suggestAutomaticNextMatch(
  board: OpenPlayLiveBoardSnapshot,
  preferredCourtId: string,
  nowMs: number = Date.now()
): MatchSuggestion | null {
  if (!board.session.auto_matchmaking_enabled ||
      !['published', 'in_progress'].includes(board.session.status)) return null;

  const busyCourts = getBusyCourtIds(board.matches);
  const preferredCourt = board.courts.find((court) =>
    court.id === preferredCourtId && !busyCourts.has(court.id)
  );
  return suggestNextDoublesMatch({
    rotationMode: board.session.rotation_mode,
    courts: board.courts,
    targetCourtId: preferredCourt?.id,
    participants: board.participants,
    matches: board.matches,
    winnersStayConsecutiveLimit: board.session.winners_stay_consecutive_limit ?? 2,
  }, nowMs);
}

/**
 * Generates deterministic next-match recommendation for one free court (or all free courts).
 */
export function suggestNextDoublesMatch(
  options: GenerateMatchOptions,
  nowMs: number = Date.now()
): MatchSuggestion | null {
  const {
    rotationMode,
    courts,
    participants,
    matches,
    winnersStayConsecutiveLimit = 2,
    targetCourtId,
    randomSeed = 42,
  } = options;

  const busyCourts = getBusyCourtIds(matches);
  const freeCourts = courts.filter(
    (c) => !busyCourts.has(c.id) && (!targetCourtId || c.id === targetCourtId)
  );
  if (freeCourts.length === 0) return null;

  const available = getEligibleAvailablePlayers(participants, matches);
  if (available.length < 4) return null;

  const chosenCourt = freeCourts[0];
  const graphs = buildMatchHistoryGraphs(matches);
  const maxGamesInPool = Math.max(0, ...available.map((p) => p.games_played));
  const waitDurations = available.map((p) => {
    const t = p.last_played_at
      ? Date.parse(p.last_played_at)
      : p.checked_in_at
      ? Date.parse(p.checked_in_at)
      : nowMs;
    return Math.max(0, nowMs - t);
  });
  const maxWaitMs = Math.max(1, ...waitDurations);

  // Mode 1: Strict Queue / Four-In-Four-Out / Paddle Rack -> oldest waiting 4 players
  if (rotationMode === 'four_in_four_out' || rotationMode === 'paddle_rack') {
    const queueOrdered = [...available].sort((a, b) => {
      const restA = a.attendance_status === 'resting' ? 1 : 0;
      const restB = b.attendance_status === 'resting' ? 1 : 0;
      if (restA !== restB) return restA - restB;
      if (a.games_played !== b.games_played) return a.games_played - b.games_played;
      const ta = a.last_played_at ? Date.parse(a.last_played_at) : 0;
      const tb = b.last_played_at ? Date.parse(b.last_played_at) : 0;
      if (ta !== tb) return ta - tb;
      return (a.queue_position ?? 999) - (b.queue_position ?? 999);
    });
    const four = queueOrdered.slice(0, 4);
    const split = pickOptimalTeamSplit(four, rotationMode, graphs, maxGamesInPool, maxWaitMs, nowMs);
    return {
      courtId: chosenCourt.id,
      courtName: chosenCourt.name,
      teamA: split.teamA,
      teamB: split.teamB,
      scoreBreakdown: {
        ...split,
        modeApplied: rotationMode,
        reasonSummary: 'Next 4 waiting players assigned by queue order & fewest games played.',
      },
    };
  }

  // Mode 2: Random -> deterministic seeded shuffle prioritizing checked-in non-resting players
  if (rotationMode === 'random') {
    const shuffled = [...available].sort((a, b) => {
      const restA = a.attendance_status === 'resting' ? 1 : 0;
      const restB = b.attendance_status === 'resting' ? 1 : 0;
      if (restA !== restB) return restA - restB;
      return seededUnit(randomSeed, a.user_id) - seededUnit(randomSeed, b.user_id);
    });
    const four = shuffled.slice(0, 4);
    return {
      courtId: chosenCourt.id,
      courtName: chosenCourt.name,
      teamA: [four[0], four[1]],
      teamB: [four[2], four[3]],
      scoreBreakdown: {
        totalScore: 1,
        skillBalanceScore: 0.5,
        waitTimeScore: 0.5,
        partnerVarietyScore: 1,
        opponentVarietyScore: 1,
        gameBalanceScore: 0.5,
        modeApplied: rotationMode,
        reasonSummary: 'Randomized draw among available checked-in players.',
      },
    };
  }

  // Mode 3: Winners Stay / King of the Court
  if (rotationMode === 'winners_stay' || rotationMode === 'king_of_the_court') {
    const latestCompletedOnCourt = [...matches]
      .filter((m) => m.court_id === chosenCourt.id && m.status === 'completed')
      .sort((a, b) => b.match_number - a.match_number)[0];

    const availableMap = new Map(available.map((p) => [p.user_id, p]));
    const winLimit = Math.max(1, winnersStayConsecutiveLimit ?? 2);

    let stayingWinners: OpenPlayLiveParticipant[] = [];
    if (latestCompletedOnCourt && latestCompletedOnCourt.winning_side && latestCompletedOnCourt.winning_side !== 'draw') {
      const winningIds = latestCompletedOnCourt.participants
        .filter((p) => p.team_side === latestCompletedOnCourt.winning_side)
        .map((p) => p.user_id);
      const candidates = winningIds
        .map((id) => availableMap.get(id))
        .filter((p): p is OpenPlayLiveParticipant => Boolean(p));
      if (
        candidates.length === 2 &&
        candidates.every((c) => c.consecutive_wins < winLimit)
      ) {
        stayingWinners = candidates;
      }
    }

    if (stayingWinners.length === 2) {
      const stayingIds = new Set(stayingWinners.map((w) => w.user_id));
      const challengersPool = [...available]
        .filter((p) => !stayingIds.has(p.user_id))
        .sort((a, b) => {
          if (a.games_played !== b.games_played) return a.games_played - b.games_played;
          return (a.queue_position ?? 999) - (b.queue_position ?? 999);
        });
      if (challengersPool.length >= 2) {
        const challengers = challengersPool.slice(0, 2);
        return {
          courtId: chosenCourt.id,
          courtName: chosenCourt.name,
          teamA: stayingWinners,
          teamB: challengers,
          scoreBreakdown: {
            totalScore: 0.95,
            skillBalanceScore: 0.85,
            waitTimeScore: 0.9,
            partnerVarietyScore: 0.7,
            opponentVarietyScore: 0.9,
            gameBalanceScore: 0.8,
            modeApplied: rotationMode,
            reasonSummary:
              rotationMode === 'king_of_the_court'
                ? 'Court winners hold the court vs top waiting challengers.'
                : `Winners stay on court (under ${winLimit}-win cap) against next waiting challengers.`,
          },
        };
      }
    }
  }

  // Mode 4: Smart Balanced / Hybrid Smart Match / Skill-Based / Social / Fixed Partners
  // Rank candidates primarily by wait time & fewest games played so top candidate pool stays fair,
  // then evaluate combinations of the top 10 waiting candidates for maximum fairness & variety.
  const rankedCandidates = [...available].sort((a, b) => {
    const restA = a.attendance_status === 'resting' ? 1 : 0;
    const restB = b.attendance_status === 'resting' ? 1 : 0;
    if (restA !== restB) return restA - restB;
    if (a.games_played !== b.games_played) return a.games_played - b.games_played;
    const ta = a.last_played_at ? Date.parse(a.last_played_at) : 0;
    const tb = b.last_played_at ? Date.parse(b.last_played_at) : 0;
    if (ta !== tb) return ta - tb;
    return (a.queue_position ?? 999) - (b.queue_position ?? 999);
  });

  const pool = rankedCandidates.slice(0, Math.min(10, rankedCandidates.length));
  let bestCombo: {
    teamA: OpenPlayLiveParticipant[];
    teamB: OpenPlayLiveParticipant[];
    totalScore: number;
    skillBalanceScore: number;
    waitTimeScore: number;
    partnerVarietyScore: number;
    opponentVarietyScore: number;
    gameBalanceScore: number;
  } | null = null;

  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      for (let k = j + 1; k < pool.length; k++) {
        for (let l = k + 1; l < pool.length; l++) {
          const split = pickOptimalTeamSplit(
            [pool[i], pool[j], pool[k], pool[l]],
            rotationMode,
            graphs,
            maxGamesInPool,
            maxWaitMs,
            nowMs
          );
          if (!bestCombo || split.totalScore > bestCombo.totalScore) {
            bestCombo = split;
          }
        }
      }
    }
  }

  if (!bestCombo) return null;

  return {
    courtId: chosenCourt.id,
    courtName: chosenCourt.name,
    teamA: bestCombo.teamA,
    teamB: bestCombo.teamB,
    scoreBreakdown: {
      ...bestCombo,
      modeApplied: rotationMode,
      reasonSummary:
        rotationMode === 'skill_based' || rotationMode === 'skill_matched'
          ? 'Balanced teams selected by skill rating parity and wait queue.'
          : rotationMode === 'social' || rotationMode === 'round_robin'
          ? 'Fresh partner and opponent combinations prioritized from waiting players.'
          : 'Weighted Smart Match (35% skill balance, 30% wait time, 20% partner variety, 10% opponents, 5% games).',
    },
  };
}

export type AutoSuggestReason =
  | 'suggested'
  | 'manual_override'
  | 'disabled'
  | 'no_free_court'
  | 'insufficient_players';

export interface AutoSuggestAfterCompletionOptions {
  autoMatchmakingEnabled?: boolean;
  sessionStatus?: string | null;
  hasManualOverride?: boolean;
  rotationMode: OpenPlayRotationMode;
  courts: Array<{ id: string; name: string }>;
  participants: OpenPlayLiveParticipant[];
  matches: OpenPlayMatchRecord[];
  completedCourtId?: string | null;
  preferredCourtId?: string | null;
  winnersStayConsecutiveLimit?: number | null;
  randomSeed?: number;
}

export interface AutoSuggestAfterCompletionResult {
  suggestion: MatchSuggestion | null;
  reason: AutoSuggestReason;
}

/**
 * Computes the next matchup suggestion automatically on initial load, board refresh,
 * or immediately after a match completes.
 * Strictly respects manual overrides, session status, the auto_matchmaking_enabled flag,
 * court availability, and requires at least 4 eligible waiting/checked-in players.
 */
export function computeAutoNextMatchSuggestion(
  options: AutoSuggestAfterCompletionOptions,
  nowMs: number = Date.now()
): AutoSuggestAfterCompletionResult {
  const {
    autoMatchmakingEnabled = true,
    sessionStatus,
    hasManualOverride = false,
    rotationMode,
    courts,
    participants,
    matches,
    completedCourtId,
    preferredCourtId,
    winnersStayConsecutiveLimit = 2,
    randomSeed = 42,
  } = options;

  if (hasManualOverride) {
    return { suggestion: null, reason: 'manual_override' };
  }

  if (
    autoMatchmakingEnabled === false ||
    (sessionStatus && sessionStatus !== 'published' && sessionStatus !== 'in_progress')
  ) {
    return { suggestion: null, reason: 'disabled' };
  }

  const busyCourts = getBusyCourtIds(matches);
  const freeCourts = courts.filter((c) => !busyCourts.has(c.id));
  if (freeCourts.length === 0) {
    return { suggestion: null, reason: 'no_free_court' };
  }

  const busyPlayers = getBusyPlayerIds(matches);
  const waitingEligible = participants.filter(
    (p) =>
      (p.attendance_status === 'checked_in' || p.attendance_status === 'waiting') &&
      !busyPlayers.has(p.user_id)
  );
  if (waitingEligible.length < 4) {
    return { suggestion: null, reason: 'insufficient_players' };
  }

  const targetCourtId =
    (completedCourtId && freeCourts.some((c) => c.id === completedCourtId) ? completedCourtId : null) ||
    (preferredCourtId && freeCourts.some((c) => c.id === preferredCourtId) ? preferredCourtId : null) ||
    freeCourts[0].id;

  const suggestion = suggestNextDoublesMatch(
    {
      rotationMode,
      courts,
      participants: waitingEligible,
      matches,
      targetCourtId,
      winnersStayConsecutiveLimit,
      randomSeed,
    },
    nowMs
  );

  return {
    suggestion,
    reason: suggestion ? 'suggested' : 'insufficient_players',
  };
}

