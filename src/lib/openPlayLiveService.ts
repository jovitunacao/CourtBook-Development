// ==============================================================================
// LockaCourt — Smart Open Play Live Matchmaking, Attendance & TV Board Service
// ==============================================================================

import { supabase } from './supabaseClient';
import type {
  AttendanceStatus,
  OpenPlayAccessScope,
  OpenPlayLiveBoardSnapshot,
} from '../types/ecosystem';
import type { OpenPlayRotationMode, OpenPlaySkillLevel } from '../types/openPlay';

export interface SanitizedTvDisplaySnapshot {
  valid: boolean;
  error?: string;
  session?: {
    id: string;
    title: string;
    sport_type: string;
    status: string;
    rotation_mode: OpenPlayRotationMode;
    facility_name: string;
  };
  active_matches?: Array<{
    court_name: string;
    round_number: number;
    match_number: number;
    team_a_names: string[];
    team_b_names: string[];
  }>;
  waiting_queue?: Array<{
    display_name: string;
    games_played: number;
    queue_position: number | null;
  }>;
  recent_completed?: Array<{
    match_number: number;
    court_name: string;
    team_a_score: number | null;
    team_b_score: number | null;
    winning_side: string | null;
  }>;
}

export async function fetchOpenPlayLiveBoard(
  sessionId: string
): Promise<{ board: OpenPlayLiveBoardSnapshot | null; error: string | null }> {
  if (!supabase || !sessionId) {
    return { board: null, error: 'Database client or session ID is missing.' };
  }
  const { data, error } = await supabase.rpc('get_open_play_live_board', {
    p_session_id: sessionId,
  });
  if (error) return { board: null, error: error.message };
  return { board: (data as OpenPlayLiveBoardSnapshot) || null, error: null };
}

export async function fetchSanitizedOpenPlayTvDisplay(
  sessionId: string,
  tvToken: string
): Promise<SanitizedTvDisplaySnapshot> {
  if (!supabase || !sessionId || !tvToken) {
    return { valid: false, error: 'Missing TV session token.' };
  }
  const { data, error } = await supabase.rpc('get_sanitized_open_play_tv_display', {
    p_session_id: sessionId,
    p_tv_token: tvToken,
  });
  if (error || !data) {
    return { valid: false, error: error?.message || 'Unable to load TV board.' };
  }

  const raw = data as Record<string, any>;
  return {
    valid: true,
    session: {
      id: sessionId,
      title: String(raw.title ?? ''),
      sport_type: String(raw.sport_type ?? ''),
      status: String(raw.status ?? ''),
      rotation_mode: raw.rotation_mode as OpenPlayRotationMode,
      facility_name: String(raw.facility_name ?? ''),
    },
    active_matches: Array.isArray(raw.active_matches) ? raw.active_matches : [],
    waiting_queue: Array.isArray(raw.waiting_queue) ? raw.waiting_queue : [],
    recent_completed: Array.isArray(raw.recent_completed) ? raw.recent_completed : [],
  };
}

export async function issueOpenPlayTvToken(
  sessionId: string
): Promise<{ tvToken: string | null; error: string | null }> {
  if (!supabase || !sessionId) {
    return { tvToken: null, error: 'Database client unavailable.' };
  }
  const { data, error } = await supabase.rpc('issue_open_play_tv_token', {
    p_session_id: sessionId,
  });
  if (error) return { tvToken: null, error: error.message };
  return { tvToken: data?.tv_token || data?.tv_display_token || null, error: null };
}

export async function checkinOpenPlayParticipant(input: {
  facilityId: string;
  sessionId?: string | null;
  qrToken?: string | null;
  confirmationCode?: string | null;
  userId?: string | null;
}): Promise<{
  success: boolean;
  attendance_id?: string;
  session_id?: string;
  user_id?: string;
  attendance_status?: string;
  checked_in_at?: string;
  confirmation_code?: string;
  error?: string;
}> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const rawInput = (input.qrToken || input.confirmationCode || '').trim();
  const isQr = rawInput.startsWith('LCOP_');

  const { data, error } = await supabase.rpc('checkin_open_play_participant', {
    p_facility_id: input.facilityId,
    p_session_id: input.sessionId ?? null,
    p_qr_token: isQr ? rawInput : null,
    p_confirmation_code: !isQr && rawInput ? rawInput.toUpperCase() : null,
    p_user_id: input.userId ?? null,
  });
  if (error) return { success: false, error: error.message };
  return {
    success: true,
    attendance_id: data?.attendance_id,
    session_id: data?.session_id,
    user_id: data?.user_id,
    attendance_status: data?.attendance_status,
    checked_in_at: data?.checked_in_at,
    confirmation_code: isQr ? undefined : rawInput.toUpperCase() || undefined,
  };
}

export async function updateOpenPlayAttendanceStatus(
  sessionId: string,
  userId: string,
  newStatus: AttendanceStatus
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('update_open_play_attendance_status', {
    p_session_id: sessionId,
    p_user_id: userId,
    p_new_status: newStatus,
  });
  return { success: !error, error: error?.message || null };
}

export async function createOpenPlayMatch(input: {
  sessionId: string;
  courtId: string;
  rotationMode: OpenPlayRotationMode;
  teamAUserIds: string[];
  teamBUserIds: string[];
}): Promise<{ success: boolean; matchId?: string; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('create_open_play_match', {
    p_session_id: input.sessionId,
    p_court_id: input.courtId,
    p_team_a_user_ids: input.teamAUserIds,
    p_team_b_user_ids: input.teamBUserIds,
    p_rotation_mode: input.rotationMode,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, matchId: data?.match_id, error: null };
}

export async function completeOpenPlayMatch(input: {
  matchId: string;
  teamAScore: number;
  teamBScore: number;
  expectedVersion?: number | null;
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('complete_open_play_match', {
    p_match_id: input.matchId,
    p_team_a_score: input.teamAScore,
    p_team_b_score: input.teamBScore,
    p_expected_version: input.expectedVersion ?? null,
  });
  return { success: !error, error: error?.message || null };
}

export async function correctOpenPlayMatchScore(input: {
  matchId: string;
  teamAScore: number;
  teamBScore: number;
  reason: string;
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('correct_open_play_match_score', {
    p_match_id: input.matchId,
    p_team_a_score: input.teamAScore,
    p_team_b_score: input.teamBScore,
    p_reason: input.reason,
  });
  return { success: !error, error: error?.message || null };
}

export async function configureOpenPlaySessionAccess(input: {
  sessionId: string;
  clubId?: string | null;
  accessScope: OpenPlayAccessScope;
  allowedTierIds?: string[] | null;
  minSkillLevel?: OpenPlaySkillLevel | null;
  maxSkillLevel?: OpenPlaySkillLevel | null;
  autoMatchmakingEnabled?: boolean;
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('configure_open_play_session_access', {
    p_session_id: input.sessionId,
    p_access_scope: input.accessScope,
    p_club_id: input.clubId ?? null,
    p_allowed_tier_ids: input.allowedTierIds ?? [],
    p_min_skill_level: input.minSkillLevel ?? null,
    p_max_skill_level: input.maxSkillLevel ?? null,
    p_auto_matchmaking_enabled: input.autoMatchmakingEnabled ?? true,
  });
  return { success: !error, error: error?.message || null };
}

export function subscribeToOpenPlaySessionRealtime(
  sessionId: string,
  onChange: () => void
): () => void {
  if (!supabase || !sessionId) return () => {};

  const channel = supabase
    .channel(`open-play-live-${sessionId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'open_play_matches',
        filter: `session_id=eq.${sessionId}`,
      },
      () => onChange()
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'open_play_attendance',
        filter: `session_id=eq.${sessionId}`,
      },
      () => onChange()
    )
    .subscribe();

  return () => {
    void supabase?.removeChannel(channel);
  };
}
