import { supabase } from './supabaseClient';
import type { Court } from '../types/booking';
import type {
  OpenPlayDraftFormInput,
  OpenPlayFacilitySnapshot,
  OpenPlayRotationMode,
  OpenPlaySession,
  OpenPlaySessionStatus,
  OpenPlaySessionWithCourts,
  OpenPlaySettings,
  OpenPlaySkillLevel,
} from '../types/openPlay';

export const OPEN_PLAY_TIMEZONE = 'Asia/Manila';
const MANILA_OFFSET = '+08:00';
const MIXED_SPORT_TOKENS = new Set(['all', 'all sports', 'mixed']);

export interface OpenPlaySupabaseClientLike {
  from: (table: string) => any;
  rpc: (fn: string, params?: Record<string, unknown>) => PromiseLike<{ data: any; error: any }>;
}

export interface OpenPlayMutationResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  isConflict?: boolean;
  isUnauthorized?: boolean;
  isFacilityDisabled?: boolean;
  isRetryableConcurrency?: boolean;
}

export interface OpenPlayValidationError {
  field: string;
  message: string;
}

/**
 * Convert an Asia/Manila date (`YYYY-MM-DD`) and 24-hour time (`HH:mm`) into an
 * explicit ISO-8601 timestamptz string (`YYYY-MM-DDTHH:mm:00+08:00`).
 * Philippines observes UTC+8 year-round with no DST.
 */
export function buildManilaIsoTimestamp(dateStr: string, timeStr: string): string | null {
  const d = (dateStr || '').trim();
  const t = (timeStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  if (!/^\d{2}:\d{2}(:\d{2})?$/.test(t)) return null;
  const hhmm = t.slice(0, 5);
  const [hh, mm] = hhmm.split(':').map(Number);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  const iso = `${d}T${hhmm}:00${MANILA_OFFSET}`;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return iso;
}

/**
 * Convert an Asia/Manila `datetime-local` input (`YYYY-MM-DDTHH:mm`) to
 * an explicit `+08:00` timestamptz string.
 */
export function buildManilaDateTimeIso(localDateTime: string): string | null {
  const raw = (localDateTime || '').trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/);
  if (!match) return null;
  return buildManilaIsoTimestamp(match[1], match[2]);
}

/**
 * Extract `{ date: 'YYYY-MM-DD', time: 'HH:mm', dateTimeLocal: 'YYYY-MM-DDTHH:mm' }`
 * in `Asia/Manila` from any ISO-8601 timestamptz string.
 */
export function isoToManilaParts(iso: string): {
  date: string;
  time: string;
  dateTimeLocal: string;
} {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return { date: '', time: '', dateTimeLocal: '' };
  }
  const manilaMs = ms + 8 * 60 * 60 * 1000;
  const d = new Date(manilaMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return {
    date: `${yyyy}-${mm}-${dd}`,
    time: `${hh}:${min}`,
    dateTimeLocal: `${yyyy}-${mm}-${dd}T${hh}:${min}`,
  };
}

/**
 * Format an ISO timestamp for display strictly in Asia/Manila.
 */
export function formatManilaTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: OPEN_PLAY_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

export function formatManilaDate(dateOrIso: string): string {
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(dateOrIso)
    ? `${dateOrIso}T00:00:00${MANILA_OFFSET}`
    : dateOrIso;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return dateOrIso || '—';
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: OPEN_PLAY_TIMEZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(ms));
}

export function formatManilaDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: OPEN_PLAY_TIMEZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

export function formatPhpPrice(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (safe === 0) return 'Free (₱0.00)';
  return `₱${safe.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function isSportCompatibleWithCourt(sessionSport: string, courtSport: string): boolean {
  const normalizedSession = (sessionSport || '').trim().toLowerCase();
  if (!normalizedSession) return false;
  if (MIXED_SPORT_TOKENS.has(normalizedSession)) return true;
  return normalizedSession === (courtSport || '').trim().toLowerCase();
}

/**
 * Filter courts strictly to enabled courts belonging to `facilityId` that match `sportType`.
 * Mirrors `enforce_opsc_invariants()` in Migration 007A.
 * Server-side RPCs remain authoritative for facility ownership, enablement, and conflicts.
 */
export function getEligibleCourtsForOpenPlay(
  courts: Court[],
  facilityId: string,
  sportType: string
): Court[] {
  const targetFac = (facilityId || '').trim();
  if (!targetFac) return [];
  return courts.filter((court) => {
    if (!court.id) return false;
    if (court.facilityId && court.facilityId !== targetFac) return false;
    if (!court.isEnabled) return false;
    return isSportCompatibleWithCourt(sportType, court.sportType);
  });
}

export function getIneligibleCourtsForOpenPlay(
  courts: Court[],
  facilityId: string,
  sportType: string
): Array<{ court: Court; reason: 'disabled' | 'sport_mismatch' | 'other_facility' }> {
  const targetFac = (facilityId || '').trim();
  const out: Array<{ court: Court; reason: 'disabled' | 'sport_mismatch' | 'other_facility' }> = [];
  for (const court of courts) {
    if (court.facilityId && targetFac && court.facilityId !== targetFac) {
      out.push({ court, reason: 'other_facility' });
      continue;
    }
    if (!court.isEnabled) {
      out.push({ court, reason: 'disabled' });
      continue;
    }
    if (!isSportCompatibleWithCourt(sportType, court.sportType)) {
      out.push({ court, reason: 'sport_mismatch' });
    }
  }
  return out;
}

export function buildDefaultDraftInput(opts: {
  courts: Court[];
  facilityId: string;
  defaultRotationMode?: OpenPlayRotationMode;
  winnersStayLimit?: number;
  openHour?: number;
  closeHour?: number;
  nowMs?: number;
}): OpenPlayDraftFormInput {
  const nowMs = opts.nowMs ?? Date.now();
  // Default to tomorrow in Asia/Manila
  const tomorrowParts = isoToManilaParts(new Date(nowMs + 24 * 60 * 60 * 1000).toISOString());
  const nowParts = isoToManilaParts(new Date(nowMs).toISOString());
  const openH = Math.max(0, Math.min(22, opts.openHour ?? 6));
  const closeH = Math.max(openH + 1, Math.min(24, opts.closeHour ?? 22));
  const startH = Math.min(Math.max(openH, 18), closeH - 2 >= openH ? closeH - 2 : openH);
  const endH = Math.min(startH + 2, closeH);

  const sameFacEnabled = opts.courts.filter(
    (c) => c.isEnabled && (!c.facilityId || c.facilityId === opts.facilityId)
  );
  const firstSport = sameFacEnabled[0]?.sportType || 'Pickleball';
  const defaultCourtIds = sameFacEnabled
    .filter((c) => isSportCompatibleWithCourt(firstSport, c.sportType))
    .slice(0, 1)
    .map((c) => c.id);

  const startTimeLocal = `${String(startH).padStart(2, '0')}:00`;
  const endTimeLocal = `${String(endH === 24 ? 23 : endH).padStart(2, '0')}:${endH === 24 ? '59' : '00'}`;

  return {
    title: '',
    description: '',
    sportType: firstSport,
    skillLevel: 'all_levels',
    rotationMode: opts.defaultRotationMode || 'four_in_four_out',
    winnersStayConsecutiveLimit: opts.winnersStayLimit ?? 2,
    sessionDate: tomorrowParts.date,
    startTimeLocal,
    endTimeLocal,
    registrationOpensLocal: nowParts.dateTimeLocal,
    registrationClosesLocal: `${tomorrowParts.date}T${startTimeLocal}`,
    minParticipants: 4,
    maxParticipants: 16,
    pricePerParticipant: 0,
    courtIds: defaultCourtIds,
  };
}

export function sessionToDraftFormInput(session: OpenPlaySessionWithCourts): OpenPlayDraftFormInput {
  const startParts = isoToManilaParts(session.start_time);
  const endParts = isoToManilaParts(session.end_time);
  const regOpenParts = isoToManilaParts(session.registration_opens_at);
  const regCloseParts = isoToManilaParts(session.registration_closes_at);

  return {
    title: session.title,
    description: session.description || '',
    sportType: session.sport_type,
    skillLevel: session.skill_level,
    rotationMode: session.rotation_mode,
    winnersStayConsecutiveLimit: session.winners_stay_consecutive_limit ?? 2,
    sessionDate: session.session_date || startParts.date,
    startTimeLocal: startParts.time,
    endTimeLocal: endParts.time,
    registrationOpensLocal: regOpenParts.dateTimeLocal,
    registrationClosesLocal: regCloseParts.dateTimeLocal,
    minParticipants: session.min_participants,
    maxParticipants: session.max_participants,
    pricePerParticipant: Number(session.price_per_participant ?? 0),
    courtIds: [...session.court_ids],
  };
}

/**
 * Client-side pre-flight validation matching 007a/007b constraints.
 * Database constraints and triggers remain the final source of truth.
 */
export function validateOpenPlayDraftInput(
  input: OpenPlayDraftFormInput,
  opts: {
    facilityId: string;
    courts: Court[];
    openHour?: number;
    closeHour?: number;
    nowMs?: number;
  }
): OpenPlayValidationError[] {
  const errors: OpenPlayValidationError[] = [];
  const nowMs = opts.nowMs ?? Date.now();
  const trimmedTitle = input.title.trim();

  if (trimmedTitle.length < 2 || trimmedTitle.length > 120) {
    errors.push({
      field: 'title',
      message: 'Session title must be between 2 and 120 characters.',
    });
  }

  if (input.description.trim().length > 1000) {
    errors.push({
      field: 'description',
      message: 'Description cannot exceed 1,000 characters.',
    });
  }

  const trimmedSport = input.sportType.trim();
  if (trimmedSport.length < 2 || trimmedSport.length > 50) {
    errors.push({
      field: 'sportType',
      message: 'Please choose a valid sport type.',
    });
  }

  if (
    input.rotationMode === 'winners_stay' &&
    (input.winnersStayConsecutiveLimit === null ||
      !Number.isInteger(input.winnersStayConsecutiveLimit) ||
      input.winnersStayConsecutiveLimit < 1 ||
      input.winnersStayConsecutiveLimit > 10)
  ) {
    errors.push({
      field: 'winnersStayConsecutiveLimit',
      message: 'Winners-stay consecutive game limit must be between 1 and 10.',
    });
  }

  const startIso = buildManilaIsoTimestamp(input.sessionDate, input.startTimeLocal);
  const endIso = buildManilaIsoTimestamp(input.sessionDate, input.endTimeLocal);

  if (!startIso) {
    errors.push({
      field: 'startTimeLocal',
      message: 'Enter a valid session date and start time in Asia/Manila.',
    });
  }
  if (!endIso) {
    errors.push({
      field: 'endTimeLocal',
      message: 'Enter a valid end time in Asia/Manila.',
    });
  }

  if (startIso && endIso) {
    const startMs = Date.parse(startIso);
    const endMs = Date.parse(endIso);
    if (startMs <= nowMs) {
      errors.push({
        field: 'startTimeLocal',
        message: 'Session start time must be in the future (Asia/Manila).',
      });
    }
    if (endMs <= startMs) {
      errors.push({
        field: 'endTimeLocal',
        message: 'End time must be after start time.',
      });
    }

    if (typeof opts.openHour === 'number' && typeof opts.closeHour === 'number') {
      const [sh, sm] = input.startTimeLocal.split(':').map(Number);
      const [eh, em] = input.endTimeLocal.split(':').map(Number);
      const startMinutes = sh * 60 + sm;
      const endMinutes = eh * 60 + em;
      if (startMinutes < opts.openHour * 60 || endMinutes > opts.closeHour * 60) {
        errors.push({
          field: 'startTimeLocal',
          message: `Session must be within facility operating hours (${String(opts.openHour).padStart(2, '0')}:00–${String(opts.closeHour).padStart(2, '0')}:00 Asia/Manila).`,
        });
      }
    }
  }

  const regOpenIso = buildManilaDateTimeIso(input.registrationOpensLocal);
  const regCloseIso = buildManilaDateTimeIso(input.registrationClosesLocal);
  if (!regOpenIso) {
    errors.push({
      field: 'registrationOpensLocal',
      message: 'Enter a valid registration open date and time (Asia/Manila).',
    });
  }
  if (!regCloseIso) {
    errors.push({
      field: 'registrationClosesLocal',
      message: 'Enter a valid registration close date and time (Asia/Manila).',
    });
  }
  if (regOpenIso && regCloseIso) {
    if (Date.parse(regCloseIso) < Date.parse(regOpenIso)) {
      errors.push({
        field: 'registrationClosesLocal',
        message: 'Registration close time must be on or after registration open time.',
      });
    }
    if (endIso && Date.parse(regCloseIso) > Date.parse(endIso)) {
      errors.push({
        field: 'registrationClosesLocal',
        message: 'Registration cannot close after the session ends.',
      });
    }
  }

  if (!Number.isInteger(input.minParticipants) || input.minParticipants < 1) {
    errors.push({
      field: 'minParticipants',
      message: 'Minimum participants must be at least 1.',
    });
  }
  if (
    !Number.isInteger(input.maxParticipants) ||
    input.maxParticipants < input.minParticipants ||
    input.maxParticipants > 200
  ) {
    errors.push({
      field: 'maxParticipants',
      message: 'Maximum participants must be between the minimum count and 200.',
    });
  }

  if (
    !Number.isFinite(input.pricePerParticipant) ||
    input.pricePerParticipant < 0
  ) {
    errors.push({
      field: 'pricePerParticipant',
      message: 'Price per player must be ₱0.00 or higher.',
    });
  }

  const uniqueCourts = Array.from(new Set(input.courtIds.filter(Boolean)));
  if (uniqueCourts.length === 0) {
    errors.push({
      field: 'courtIds',
      message: 'Select at least one enabled court in this facility.',
    });
  } else {
    const eligibleIds = new Set(
      getEligibleCourtsForOpenPlay(opts.courts, opts.facilityId, input.sportType).map((c) => c.id)
    );
    const invalid = uniqueCourts.filter((id) => !eligibleIds.has(id));
    if (invalid.length > 0) {
      errors.push({
        field: 'courtIds',
        message: 'One or more selected courts are disabled, belong to another facility, or do not match the session sport.',
      });
    }
  }

  return errors;
}

export function isMigration007MissingError(
  err: { code?: string; message?: string; details?: string } | null | undefined
): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = `${err.message || ''} ${err.details || ''}`.toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42883' ||
    (msg.includes('open_play_') && (msg.includes('does not exist') || msg.includes('could not find'))) ||
    msg.includes('could not find the function') ||
    msg.includes('could not find the table')
  );
}

export function classifyAndFormatOpenPlayError(
  err: { code?: string; message?: string; details?: string } | null | undefined,
  fallback: string
): {
  message: string;
  isConflict: boolean;
  isUnauthorized: boolean;
  isFacilityDisabled: boolean;
  isRetryableConcurrency: boolean;
} {
  const code = String(err?.code || '').toUpperCase();
  const raw = String(err?.message || '').trim();
  const lower = raw.toLowerCase();

  if (
    code === '23P01' ||
    lower.includes('overlap an existing reservation') ||
    lower.includes('conflict with an existing reservation') ||
    lower.includes('conflicts with an existing reservation') ||
    lower.includes('prevent_overlapping_court_allocations') ||
    lower.includes('exclusion_violation')
  ) {
    return {
      message:
        'Court slot conflict: One or more selected courts are already occupied by a private reservation, maintenance block, or another Open Play session during this time window. Your draft has been preserved—adjust the schedule or court selection and try again.',
      isConflict: true,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (code === '40001' || lower.includes('concurrent modification')) {
    return {
      message:
        'Court assignments changed while saving or publishing. Please refresh and try again—your draft has been preserved.',
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: true,
    };
  }

  if (
    lower.includes('access denied') ||
    lower.includes('authentication required') ||
    lower.includes('permission denied') ||
    code === '42501'
  ) {
    return {
      message:
        'Access denied: Only authorized owners and admins for this facility can manage or publish Open Play sessions.',
      isConflict: false,
      isUnauthorized: true,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (lower.includes('open play is currently disabled for this facility')) {
    return {
      message:
        'Open Play is currently disabled for this facility in database settings. Enable it only when approved for rollout.',
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: true,
      isRetryableConcurrency: false,
    };
  }

  if (lower.includes('outside facility operating hours')) {
    return {
      message: raw,
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (lower.includes('start_time must be in the future') || lower.includes('start_time is in the past')) {
    return {
      message: 'Session start time must be in the future (Asia/Manila). Update the date/time and try again.',
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (lower.includes('only draft open play sessions can be published')) {
    return {
      message: 'This session is no longer a draft and cannot be published again.',
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (
    lower.includes('missing or disabled') ||
    lower.includes('is disabled and cannot be assigned')
  ) {
    return {
      message:
        'One or more assigned courts are currently disabled or unavailable. Update your draft court selection and try again.',
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (lower.includes('do not exist in facility') || lower.includes('do not belong to facility')) {
    return {
      message: 'All selected courts must belong to the currently selected facility.',
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (lower.includes('incompatible')) {
    return {
      message: raw,
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  if (isMigration007MissingError(err)) {
    return {
      message: 'Open Play database module (Migrations 007A/007B) is not installed on this database.',
      isConflict: false,
      isUnauthorized: false,
      isFacilityDisabled: false,
      isRetryableConcurrency: false,
    };
  }

  return {
    message: raw || fallback,
    isConflict: false,
    isUnauthorized: false,
    isFacilityDisabled: false,
    isRetryableConcurrency: false,
  };
}

function getClient(override?: OpenPlaySupabaseClientLike | null): OpenPlaySupabaseClientLike | null {
  if (override !== undefined) return override;
  return (supabase as unknown as OpenPlaySupabaseClientLike | null) ?? null;
}

function normalizeSessionRow(row: Record<string, any>, courtIds: string[]): OpenPlaySessionWithCourts {
  return {
    id: String(row.id),
    organization_id: String(row.organization_id),
    facility_id: String(row.facility_id),
    title: String(row.title),
    description: row.description ?? null,
    sport_type: String(row.sport_type),
    skill_level: row.skill_level as OpenPlaySkillLevel,
    rotation_mode: row.rotation_mode as OpenPlayRotationMode,
    winners_stay_consecutive_limit:
      row.winners_stay_consecutive_limit === null || row.winners_stay_consecutive_limit === undefined
        ? null
        : Number(row.winners_stay_consecutive_limit),
    session_date: String(row.session_date),
    start_time: String(row.start_time),
    end_time: String(row.end_time),
    registration_opens_at: String(row.registration_opens_at),
    registration_closes_at: String(row.registration_closes_at),
    price_per_participant: Number(row.price_per_participant ?? 0),
    currency: 'PHP',
    min_participants: Number(row.min_participants ?? 2),
    max_participants: Number(row.max_participants ?? 16),
    confirmed_participants_count: Number(row.confirmed_participants_count ?? 0),
    held_participants_count: Number(row.held_participants_count ?? 0),
    status: row.status as OpenPlaySessionStatus,
    is_demo: Boolean(row.is_demo),
    published_at: row.published_at ?? null,
    created_at: row.created_at ?? undefined,
    updated_at: row.updated_at ?? undefined,
    court_ids: courtIds,
  };
}

export async function fetchFacilityOpenPlaySnapshot(
  facilityId: string,
  clientOverride?: OpenPlaySupabaseClientLike | null
): Promise<OpenPlayFacilitySnapshot> {
  const client = getClient(clientOverride);
  if (!client || !facilityId) {
    return { settings: null, sessions: [], error: 'Supabase client or active facility is unavailable.' };
  }

  const [settingsRes, sessionsRes, courtsRes] = await Promise.all([
    client.rpc('get_facility_open_play_settings', { p_facility_id: facilityId }),
    client
      .from('open_play_sessions')
      .select(
        'id, organization_id, facility_id, title, description, sport_type, skill_level, rotation_mode, winners_stay_consecutive_limit, session_date, start_time, end_time, registration_opens_at, registration_closes_at, price_per_participant, currency, min_participants, max_participants, confirmed_participants_count, held_participants_count, status, is_demo, published_at, created_at, updated_at'
      )
      .eq('facility_id', facilityId)
      .order('start_time', { ascending: true }),
    client
      .from('open_play_session_courts')
      .select('session_id, court_id')
      .eq('facility_id', facilityId),
  ]);

  const firstErr = settingsRes.error || sessionsRes.error || courtsRes.error;
  if (firstErr) {
    if (isMigration007MissingError(firstErr)) {
      return {
        settings: null,
        sessions: [],
        migrationMissing: true,
        error: 'Open Play database module (Migrations 007A/007B) is not installed on this database.',
      };
    }
    const formatted = classifyAndFormatOpenPlayError(firstErr, 'Unable to load Open Play sessions.');
    return { settings: null, sessions: [], error: formatted.message };
  }

  const courtMap = new Map<string, string[]>();
  for (const row of (courtsRes.data || []) as Array<{ session_id: string; court_id: string }>) {
    const sid = String(row.session_id);
    const list = courtMap.get(sid) || [];
    list.push(String(row.court_id));
    courtMap.set(sid, list);
  }

  const sessions = ((sessionsRes.data || []) as OpenPlaySession[]).map((s) =>
    normalizeSessionRow(s, courtMap.get(String(s.id)) || [])
  );

  const rawSettings = settingsRes.data as OpenPlaySettings | null;
  const settings: OpenPlaySettings | null = rawSettings
    ? {
        facility_id: String(rawSettings.facility_id),
        organization_id: String(rawSettings.organization_id),
        is_enabled: Boolean(rawSettings.is_enabled),
        default_rotation_mode: rawSettings.default_rotation_mode || 'four_in_four_out',
        default_hold_minutes: Number(rawSettings.default_hold_minutes ?? 15),
        winners_stay_consecutive_limit: Number(rawSettings.winners_stay_consecutive_limit ?? 2),
        updated_at: rawSettings.updated_at,
      }
    : null;

  return { settings, sessions };
}

export async function createOpenPlayDraftViaRpc(
  facilityId: string,
  input: OpenPlayDraftFormInput,
  opts?: { isDemo?: boolean; client?: OpenPlaySupabaseClientLike | null }
): Promise<OpenPlayMutationResult<{ session_id: string; status: string; court_ids: string[] }>> {
  const client = getClient(opts?.client);
  if (!client) {
    return { success: false, error: 'Supabase connection is not configured.' };
  }

  const startIso = buildManilaIsoTimestamp(input.sessionDate, input.startTimeLocal);
  const endIso = buildManilaIsoTimestamp(input.sessionDate, input.endTimeLocal);
  const regOpenIso = buildManilaDateTimeIso(input.registrationOpensLocal);
  const regCloseIso = buildManilaDateTimeIso(input.registrationClosesLocal);

  if (!startIso || !endIso || !regOpenIso || !regCloseIso) {
    return {
      success: false,
      error: 'Please enter valid Asia/Manila session times and registration window.',
    };
  }

  const dedupCourts = Array.from(new Set(input.courtIds.filter(Boolean)));
  const roundedPrice = Math.round(Number(input.pricePerParticipant) * 100) / 100;

  const { data, error } = await client.rpc('create_open_play_session', {
    p_facility_id: facilityId,
    p_title: input.title.trim(),
    p_sport_type: input.sportType.trim(),
    p_session_date: input.sessionDate.trim(),
    p_start_time: startIso,
    p_end_time: endIso,
    p_court_ids: dedupCourts,
    p_price_per_participant: roundedPrice,
    p_currency: 'PHP',
    p_min_participants: input.minParticipants,
    p_max_participants: input.maxParticipants,
    p_skill_level: input.skillLevel,
    p_rotation_mode: input.rotationMode,
    p_winners_stay_consecutive_limit:
      input.rotationMode === 'winners_stay' ? input.winnersStayConsecutiveLimit : null,
    p_registration_opens_at: regOpenIso,
    p_registration_closes_at: regCloseIso,
    p_description: input.description.trim() || null,
    p_is_demo: Boolean(opts?.isDemo),
  });

  if (error) {
    const classified = classifyAndFormatOpenPlayError(error, 'Failed to create Open Play draft.');
    return {
      success: false,
      error: classified.message,
      isConflict: classified.isConflict,
      isUnauthorized: classified.isUnauthorized,
      isFacilityDisabled: classified.isFacilityDisabled,
      isRetryableConcurrency: classified.isRetryableConcurrency,
    };
  }

  return {
    success: true,
    data: data as { session_id: string; status: string; court_ids: string[] },
  };
}

export async function updateOpenPlayDraftViaRpc(
  sessionId: string,
  input: OpenPlayDraftFormInput,
  opts?: { client?: OpenPlaySupabaseClientLike | null }
): Promise<OpenPlayMutationResult<{ session_id: string; status: string; court_ids: string[] }>> {
  const client = getClient(opts?.client);
  if (!client) {
    return { success: false, error: 'Supabase connection is not configured.' };
  }

  const startIso = buildManilaIsoTimestamp(input.sessionDate, input.startTimeLocal);
  const endIso = buildManilaIsoTimestamp(input.sessionDate, input.endTimeLocal);
  const regOpenIso = buildManilaDateTimeIso(input.registrationOpensLocal);
  const regCloseIso = buildManilaDateTimeIso(input.registrationClosesLocal);

  if (!startIso || !endIso || !regOpenIso || !regCloseIso) {
    return {
      success: false,
      error: 'Please enter valid Asia/Manila session times and registration window.',
    };
  }

  const dedupCourts = Array.from(new Set(input.courtIds.filter(Boolean)));
  const roundedPrice = Math.round(Number(input.pricePerParticipant) * 100) / 100;

  const { data, error } = await client.rpc('update_open_play_session', {
    p_session_id: sessionId,
    p_title: input.title.trim(),
    p_description: input.description.trim(),
    p_sport_type: input.sportType.trim(),
    p_skill_level: input.skillLevel,
    p_rotation_mode: input.rotationMode,
    p_winners_stay_consecutive_limit:
      input.rotationMode === 'winners_stay' ? input.winnersStayConsecutiveLimit : null,
    p_session_date: input.sessionDate.trim(),
    p_start_time: startIso,
    p_end_time: endIso,
    p_price_per_participant: roundedPrice,
    p_min_participants: input.minParticipants,
    p_max_participants: input.maxParticipants,
    p_registration_opens_at: regOpenIso,
    p_registration_closes_at: regCloseIso,
    p_court_ids: dedupCourts,
  });

  if (error) {
    const classified = classifyAndFormatOpenPlayError(error, 'Failed to update Open Play draft.');
    return {
      success: false,
      error: classified.message,
      isConflict: classified.isConflict,
      isUnauthorized: classified.isUnauthorized,
      isFacilityDisabled: classified.isFacilityDisabled,
      isRetryableConcurrency: classified.isRetryableConcurrency,
    };
  }

  return {
    success: true,
    data: data as { session_id: string; status: string; court_ids: string[] },
  };
}

export async function publishOpenPlaySessionViaRpc(
  sessionId: string,
  opts?: { client?: OpenPlaySupabaseClientLike | null }
): Promise<OpenPlayMutationResult<{ session_id: string; status: string; published_at?: string }>> {
  const client = getClient(opts?.client);
  if (!client) {
    return { success: false, error: 'Supabase connection is not configured.' };
  }

  const { data, error } = await client.rpc('publish_open_play_session', {
    p_session_id: sessionId,
  });

  if (error) {
    const classified = classifyAndFormatOpenPlayError(
      error,
      'Failed to publish Open Play session.'
    );
    return {
      success: false,
      error: classified.message,
      isConflict: classified.isConflict,
      isUnauthorized: classified.isUnauthorized,
      isFacilityDisabled: classified.isFacilityDisabled,
      isRetryableConcurrency: classified.isRetryableConcurrency,
    };
  }

  return {
    success: true,
    data: data as { session_id: string; status: string; published_at?: string },
  };
}
