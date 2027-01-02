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
 * Strict automatic matchmaking eligibility:
 * - Includes ONLY checked_in and waiting participants.
 * - Excludes resting, registered, withdrawn, no_show, playing, and anyone assigned
 *   to a scheduled or in_progress match (plus any explicitly reserved player IDs).
 * - Deduplicates by user_id to protect against malformed snapshots.
 */
export function getAutoEligibleWaitingPlayers(
  participants: OpenPlayLiveParticipant[],
  matches: OpenPlayMatchRecord[],
  excludedUserIds?: ReadonlySet<string>
): OpenPlayLiveParticipant[] {
  const busyPlayers = getBusyPlayerIds(matches);
  const seen = new Set<string>();
  const result: OpenPlayLiveParticipant[] = [];
  for (const p of participants) {
    if (seen.has(p.user_id)) continue;
    if (p.attendance_status !== 'checked_in' && p.attendance_status !== 'waiting') continue;
    if (busyPlayers.has(p.user_id)) continue;
    if (excludedUserIds?.has(p.user_id)) continue;
    seen.add(p.user_id);
    result.push(p);
  }
  return result;
}

/**
 * Returns the timestamp (ms) when a waiting player last became eligible to play.
 * Falls back from last_played_at -> checked_in_at -> nowMs.
 */
export function getEffectiveWaitStartMs(p: OpenPlayLiveParticipant, nowMs: number = Date.now()): number {
  const raw = p.last_played_at || p.checked_in_at;
  if (!raw) return nowMs;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? nowMs : parsed;
}

/**
 * Deterministic fairness comparator for waiting players:
 * 1. Non-resting before resting (when resting is present in manual pools)
 * 2. Fewer games played
 * 3. Longer wait time (earlier last_played_at / checked_in_at)
 * 4. Earlier queue_position
 * 5. Lexicographical user_id tie-breaker
 */
export function compareWaitingPriority(
  a: OpenPlayLiveParticipant,
  b: OpenPlayLiveParticipant,
  nowMs: number = Date.now()
): number {
  const restA = a.attendance_status === 'resting' ? 1 : 0;
  const restB = b.attendance_status === 'resting' ? 1 : 0;
  if (restA !== restB) return restA - restB;
  if (a.games_played !== b.games_played) return a.games_played - b.games_played;
  const ta = getEffectiveWaitStartMs(a, nowMs);
  const tb = getEffectiveWaitStartMs(b, nowMs);
  if (ta !== tb) return ta - tb;
  const qa = a.queue_position ?? 999999;
  const qb = b.queue_position ?? 999999;
  if (qa !== qb) return qa - qb;
  return a.user_id.localeCompare(b.user_id);
}

function areFixedPartners(a: OpenPlayLiveParticipant, b: OpenPlayLiveParticipant): boolean {
  return a.fixed_partner_user_id === b.user_id || b.fixed_partner_user_id === a.user_id;
}

/**
 * Groups available players into fixed-partner pairs where both partners are present
 * and mutually or one-way linked, plus remaining solo players.
 */
function buildFixedPartnerUnits(
  ranked: OpenPlayLiveParticipant[]
): {
  pairs: Array<[OpenPlayLiveParticipant, OpenPlayLiveParticipant]>;
  solos: OpenPlayLiveParticipant[];
} {
  const used = new Set<string>();
  const pairs: Array<[OpenPlayLiveParticipant, OpenPlayLiveParticipant]> = [];
  const solos: OpenPlayLiveParticipant[] = [];
  const byId = new Map(ranked.map((p) => [p.user_id, p]));

  // First pass: mutual fixed-partner links take precedence
  for (const p of ranked) {
    if (used.has(p.user_id) || !p.fixed_partner_user_id) continue;
    const partner = byId.get(p.fixed_partner_user_id);
    if (partner && !used.has(partner.user_id) && partner.fixed_partner_user_id === p.user_id) {
      pairs.push([p, partner]);
      used.add(p.user_id);
      used.add(partner.user_id);
    }
  }

  // Second pass: one-way valid fixed-partner links where both players are available
  for (const p of ranked) {
    if (used.has(p.user_id) || !p.fixed_partner_user_id) continue;
    const partner = byId.get(p.fixed_partner_user_id);
    if (partner && !used.has(partner.user_id)) {
      pairs.push([p, partner]);
      used.add(p.user_id);
      used.add(partner.user_id);
    }
  }

  for (const p of ranked) {
    if (!used.has(p.user_id)) solos.push(p);
  }

  return { pairs, solos };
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
    const queueOrdered = [...available].sort((a, b) => compareWaitingPriority(a, b, nowMs));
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
        .sort((a, b) => compareWaitingPriority(a, b, nowMs));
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
  // Rank candidates strictly by fewest games played + wait time + queue position.
  const rankedCandidates = [...available].sort((a, b) => compareWaitingPriority(a, b, nowMs));

  // Fixed Partners mode: preserve valid fixed-partner pairs as atomic units so multi-court
  // assignments never split linked partners across different courts.
  if (rotationMode === 'fixed_partners') {
    const { pairs, solos } = buildFixedPartnerUnits(rankedCandidates);
    let teamA: OpenPlayLiveParticipant[] = [];
    let teamB: OpenPlayLiveParticipant[] = [];

    if (pairs.length >= 2) {
      teamA = [...pairs[0]];
      teamB = [...pairs[1]];
    } else if (pairs.length === 1 && solos.length >= 2) {
      teamA = [...pairs[0]];
      teamB = [solos[0], solos[1]];
    } else {
      const four = rankedCandidates.slice(0, 4);
      const fallbackSplit = pickOptimalTeamSplit(four, rotationMode, graphs, maxGamesInPool, maxWaitMs, nowMs);
      teamA = fallbackSplit.teamA;
      teamB = fallbackSplit.teamB;
    }

    const split = pickOptimalTeamSplit(
      [...teamA, ...teamB],
      rotationMode,
      graphs,
      maxGamesInPool,
      maxWaitMs,
      nowMs
    );
    const preservesPair =
      areFixedPartners(teamA[0], teamA[1]) || areFixedPartners(teamB[0], teamB[1]);

    return {
      courtId: chosenCourt.id,
      courtName: chosenCourt.name,
      teamA: preservesPair ? teamA : split.teamA,
      teamB: preservesPair ? teamB : split.teamB,
      scoreBreakdown: {
        ...split,
        modeApplied: rotationMode,
        reasonSummary: preservesPair
          ? 'Fixed partnerships preserved while prioritizing waiting queue and balance.'
          : 'Balanced teams selected from waiting players (no eligible fixed pairs available).',
      },
    };
  }

  // Anti-starvation guarantee: always anchor the #1 highest-priority waiting player
  // (fewest games played / longest wait time) into every candidate combination evaluated
  // so rating outliers can never be skipped indefinitely across rounds.
  const pool = rankedCandidates.slice(0, Math.min(10, rankedCandidates.length));
  const anchorUserId = rankedCandidates[0]?.user_id;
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
          const four = [pool[i], pool[j], pool[k], pool[l]];
          if (anchorUserId && !four.some((p) => p.user_id === anchorUserId)) {
            continue;
          }
          const split = pickOptimalTeamSplit(
            four,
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

export interface CourtManualOverride {
  teamAIds: [string, string];
  teamBIds: [string, string];
}

export interface MultiCourtSuggestionOptions {
  autoMatchmakingEnabled?: boolean;
  sessionStatus?: string | null;
  rotationMode: OpenPlayRotationMode;
  courts: Array<{ id: string; name: string }>;
  participants: OpenPlayLiveParticipant[];
  matches: OpenPlayMatchRecord[];
  manualOverrides?: Record<string, CourtManualOverride>;
  targetCourtIds?: string[];
  prioritizedCourtId?: string | null;
  winnersStayConsecutiveLimit?: number | null;
  randomSeed?: number;
  courtSeeds?: Record<string, number>;
  preserveSuggestions?: Record<string, MatchSuggestion>;
}

export interface MultiCourtSuggestionResult {
  suggestionsByCourt: Record<string, MatchSuggestion>;
  suggestions: MatchSuggestion[];
  remainingWaitingQueue: OpenPlayLiveParticipant[];
  reservedUserIds: Set<string>;
  freeCourts: Array<{ id: string; name: string }>;
  eligibleWaitingCount: number;
  disabledReason: 'disabled' | 'no_free_court' | 'insufficient_players' | null;
  staleOverrideCourtIds: string[];
}

function getCourtStayingWinners(
  courtId: string,
  matches: OpenPlayMatchRecord[],
  eligibleById: Map<string, OpenPlayLiveParticipant>,
  reservedIds: ReadonlySet<string>,
  winLimit: number
): OpenPlayLiveParticipant[] {
  const latestCompletedOnCourt = [...matches]
    .filter((m) => m.court_id === courtId && m.status === 'completed')
    .sort((a, b) => b.match_number - a.match_number)[0];

  if (
    !latestCompletedOnCourt ||
    !latestCompletedOnCourt.winning_side ||
    latestCompletedOnCourt.winning_side === 'draw'
  ) {
    return [];
  }

  const winningIds = latestCompletedOnCourt.participants
    .filter((p) => p.team_side === latestCompletedOnCourt.winning_side)
    .map((p) => p.user_id);

  if (winningIds.length !== 2) return [];

  const candidates = winningIds
    .map((id) => (reservedIds.has(id) ? undefined : eligibleById.get(id)))
    .filter((p): p is OpenPlayLiveParticipant => Boolean(p));

  if (candidates.length === 2 && candidates.every((c) => c.consecutive_wins < winLimit)) {
    return candidates;
  }
  return [];
}

/**
 * Generates independent, non-overlapping doubles suggestions for every available court.
 * Guarantees:
 * - Zero duplicate players across simultaneous court suggestions and valid manual overrides.
 * - Strict exclusion of resting, registered-only, withdrawn, no-show, and actively playing players.
 * - Court-specific Winners Stay / King of the Court holder reservation via a two-pass algorithm.
 * - Fixed-partner pairs stay together across multi-court assignments in fixed_partners mode.
 * - Preserves valid unrelated court suggestions during unrelated real-time refreshes.
 * - Computes the remaining waiting queue after all proposed court assignments.
 */
export function suggestMultiCourtMatches(
  options: MultiCourtSuggestionOptions,
  nowMs: number = Date.now()
): MultiCourtSuggestionResult {
  const {
    autoMatchmakingEnabled = true,
    sessionStatus,
    rotationMode,
    courts,
    participants,
    matches,
    manualOverrides = {},
    targetCourtIds,
    prioritizedCourtId,
    winnersStayConsecutiveLimit = 2,
    randomSeed = 42,
    courtSeeds = {},
    preserveSuggestions = {},
  } = options;

  const busyCourts = getBusyCourtIds(matches);
  const freeCourts = courts.filter((c) => !busyCourts.has(c.id));
  const freeCourtIdSet = new Set(freeCourts.map((c) => c.id));
  const waitingEligible = getAutoEligibleWaitingPlayers(participants, matches).sort((a, b) =>
    compareWaitingPriority(a, b, nowMs)
  );
  const eligibleById = new Map(waitingEligible.map((p) => [p.user_id, p]));

  const reservedUserIds = new Set<string>();
  const staleOverrideCourtIds: string[] = [];

  // Step 1: Reserve players explicitly assigned in valid per-court manual overrides
  for (const [courtId, override] of Object.entries(manualOverrides)) {
    if (!override) continue;
    const selected = [...override.teamAIds, ...override.teamBIds].filter(Boolean);
    if (!freeCourtIdSet.has(courtId)) {
      if (selected.length > 0) staleOverrideCourtIds.push(courtId);
      continue;
    }

    let isStale = false;
    const courtSeen = new Set<string>();
    for (const uid of selected) {
      if (courtSeen.has(uid) || !eligibleById.has(uid) || reservedUserIds.has(uid)) {
        isStale = true;
      } else {
        courtSeen.add(uid);
        reservedUserIds.add(uid);
      }
    }
    if (isStale) staleOverrideCourtIds.push(courtId);
  }

  const isDisabled =
    autoMatchmakingEnabled === false ||
    (sessionStatus && sessionStatus !== 'published' && sessionStatus !== 'in_progress');

  if (isDisabled) {
    return {
      suggestionsByCourt: {},
      suggestions: [],
      remainingWaitingQueue: waitingEligible.filter((p) => !reservedUserIds.has(p.user_id)),
      reservedUserIds,
      freeCourts,
      eligibleWaitingCount: waitingEligible.length,
      disabledReason: 'disabled',
      staleOverrideCourtIds,
    };
  }

  if (freeCourts.length === 0) {
    return {
      suggestionsByCourt: {},
      suggestions: [],
      remainingWaitingQueue: waitingEligible.filter((p) => !reservedUserIds.has(p.user_id)),
      reservedUserIds,
      freeCourts,
      eligibleWaitingCount: waitingEligible.length,
      disabledReason: 'no_free_court',
      staleOverrideCourtIds,
    };
  }

  const targetSet = targetCourtIds ? new Set(targetCourtIds) : null;
  const suggestionsByCourt: Record<string, MatchSuggestion> = {};
  const winLimit = Math.max(1, winnersStayConsecutiveLimit ?? 2);
  const isHoldersMode = rotationMode === 'winners_stay' || rotationMode === 'king_of_the_court';

  // Step 2: Preserve still-valid unrelated court suggestions to avoid churn during realtime updates
  for (const court of freeCourts) {
    if (manualOverrides[court.id]) continue;
    if (targetSet && targetSet.has(court.id)) continue;
    if (prioritizedCourtId && court.id === prioritizedCourtId) continue;
    const existing = preserveSuggestions[court.id];
    if (!existing) continue;

    const existingIds = [...existing.teamA, ...existing.teamB].map((p) => p.user_id);
    const allDistinctAndAvailable =
      existingIds.length === 4 &&
      new Set(existingIds).size === 4 &&
      existingIds.every((id) => eligibleById.has(id) && !reservedUserIds.has(id));

    if (!allDistinctAndAvailable) continue;

    // Refresh participant references so latest stats/names stay accurate
    const freshTeamA = existing.teamA.map((p) => eligibleById.get(p.user_id)!);
    const freshTeamB = existing.teamB.map((p) => eligibleById.get(p.user_id)!);
    suggestionsByCourt[court.id] = {
      ...existing,
      courtName: court.name,
      teamA: freshTeamA,
      teamB: freshTeamB,
    };
    for (const id of existingIds) reservedUserIds.add(id);
  }

  // Order courts requiring calculation (prioritized court first, then session order)
  const courtsToAssign = freeCourts
    .filter((c) => !manualOverrides[c.id] && !suggestionsByCourt[c.id])
    .filter((c) => !targetSet || targetSet.has(c.id))
    .sort((a, b) => {
      if (prioritizedCourtId) {
        if (a.id === prioritizedCourtId) return -1;
        if (b.id === prioritizedCourtId) return 1;
      }
      return 0;
    });

  // Step 3 (Two-pass Winners Stay / King of the Court):
  // Pass A reserves each court's winning pair to THEIR OWN court before challengers are picked,
  // preventing Court 1 from accidentally stealing Court 2's staying winners as challengers.
  const reservedHoldersByCourt = new Map<string, OpenPlayLiveParticipant[]>();
  if (isHoldersMode) {
    for (const court of courtsToAssign) {
      const holders = getCourtStayingWinners(
        court.id,
        matches,
        eligibleById,
        reservedUserIds,
        winLimit
      );
      if (holders.length === 2) {
        reservedHoldersByCourt.set(court.id, holders);
        reservedUserIds.add(holders[0].user_id);
        reservedUserIds.add(holders[1].user_id);
      }
    }
  }

  // Pass B: Build independent suggestions for each open court without duplicating any player
  for (const court of courtsToAssign) {
    const holders = reservedHoldersByCourt.get(court.id);

    if (holders && holders.length === 2) {
      const challengersPool = waitingEligible.filter((p) => !reservedUserIds.has(p.user_id));
      if (challengersPool.length >= 2) {
        const challengers = challengersPool.slice(0, 2);
        reservedUserIds.add(challengers[0].user_id);
        reservedUserIds.add(challengers[1].user_id);
        suggestionsByCourt[court.id] = {
          courtId: court.id,
          courtName: court.name,
          teamA: holders,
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
        continue;
      } else {
        // Release holders back into the general pool if fewer than 2 challengers remain
        reservedUserIds.delete(holders[0].user_id);
        reservedUserIds.delete(holders[1].user_id);
      }
    }

    const courtAvailable = waitingEligible.filter((p) => !reservedUserIds.has(p.user_id));
    if (courtAvailable.length < 4) continue;

    const sug = suggestNextDoublesMatch(
      {
        rotationMode,
        courts,
        participants: courtAvailable,
        matches,
        targetCourtId: court.id,
        winnersStayConsecutiveLimit: winLimit,
        randomSeed: courtSeeds[court.id] ?? randomSeed + courts.indexOf(court) * 17,
      },
      nowMs
    );

    if (sug) {
      const ids = [...sug.teamA, ...sug.teamB].map((p) => p.user_id);
      if (ids.length === 4 && new Set(ids).size === 4) {
        suggestionsByCourt[court.id] = sug;
        for (const id of ids) reservedUserIds.add(id);
      }
    }
  }

  const orderedSuggestions = freeCourts
    .map((c) => suggestionsByCourt[c.id])
    .filter((s): s is MatchSuggestion => Boolean(s));

  const remainingWaitingQueue = waitingEligible.filter((p) => !reservedUserIds.has(p.user_id));

  let disabledReason: MultiCourtSuggestionResult['disabledReason'] = null;
  if (orderedSuggestions.length === 0 && Object.keys(manualOverrides).length === 0) {
    disabledReason = waitingEligible.length < 4 ? 'insufficient_players' : null;
  }

  return {
    suggestionsByCourt,
    suggestions: orderedSuggestions,
    remainingWaitingQueue,
    reservedUserIds,
    freeCourts,
    eligibleWaitingCount: waitingEligible.length,
    disabledReason,
    staleOverrideCourtIds,
  };
}


