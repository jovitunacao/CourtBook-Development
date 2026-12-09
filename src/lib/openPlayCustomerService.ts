import { supabase } from './supabaseClient';
import type {
  CustomerOpenPlayRegistration,
  OpenPlayRegistrationStatus,
  OpenPlayRotationMode,
  OpenPlaySessionStatus,
  OpenPlaySkillLevel,
  PublicOpenPlaySession,
} from '../types/openPlay';

export interface OpenPlayCustomerClientLike {
  rpc: (fn: string, params?: Record<string, unknown>) => PromiseLike<{ data: any; error: any }>;
}

export type PublicSessionAvailabilityCode =
  | 'open_free'
  | 'paid_coming_soon'
  | 'full'
  | 'not_open_yet'
  | 'closed'
  | 'cancelled'
  | 'ended'
  | 'joined';

export interface CustomerOpenPlayMutationResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  code?:
    | 'full'
    | 'closed'
    | 'not_open_yet'
    | 'cancelled'
    | 'already_registered'
    | 'paid_not_supported'
    | 'unauthorized'
    | 'facility_disabled'
    | 'not_found'
    | 'unknown';
}

export interface JoinOpenPlayResponse {
  success: boolean;
  registration_id: string;
  session_id: string;
  confirmation_code: string;
  status: OpenPlayRegistrationStatus;
  joined_at: string;
  confirmed_participants_count: number;
  spots_remaining: number;
}

export interface CancelOpenPlayResponse {
  success: boolean;
  registration_id: string;
  session_id: string;
  status: OpenPlayRegistrationStatus;
  cancelled_at: string;
  confirmed_participants_count: number;
  spots_remaining: number;
}

export function isMigration010AMissingError(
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
    msg.includes('could not find the function') ||
    msg.includes('open_play_registrations') && msg.includes('does not exist')
  );
}

export function classifyCustomerOpenPlayError(
  err: { code?: string; message?: string; details?: string } | null | undefined,
  fallback: string
): { message: string; code: NonNullable<CustomerOpenPlayMutationResult['code']> } {
  const raw = String(err?.message || '').trim();
  const lower = raw.toLowerCase();
  const pgCode = String(err?.code || '').toUpperCase();

  if (
    lower.includes('authentication required') ||
    lower.includes('permission denied') ||
    pgCode === '42501'
  ) {
    return {
      code: 'unauthorized',
      message: 'Please sign in to your account to join or manage Open Play registrations.',
    };
  }
  if (lower.includes('already have an active spot')) {
    return {
      code: 'already_registered',
      message: 'You already have a confirmed spot in this Open Play session.',
    };
  }
  if (lower.includes('session is full') || lower.includes('no spots remaining')) {
    return {
      code: 'full',
      message: 'This Open Play session is full. All available spots have been taken.',
    };
  }
  if (lower.includes('has been cancelled')) {
    return {
      code: 'cancelled',
      message: 'This Open Play session has been cancelled by the venue.',
    };
  }
  if (lower.includes('has not opened yet')) {
    return {
      code: 'not_open_yet',
      message: 'Registration has not opened yet for this session. Please check back later.',
    };
  }
  if (
    lower.includes('registration is closed') ||
    lower.includes('already ended') ||
    lower.includes('in progress') ||
    lower.includes('not open for public registration')
  ) {
    return {
      code: 'closed',
      message: 'Registration is closed for this Open Play session.',
    };
  }
  if (lower.includes('paid open play registration is not yet available')) {
    return {
      code: 'paid_not_supported',
      message: 'Online payment for paid Open Play sessions is not available yet. Only free sessions can be joined right now.',
    };
  }
  if (lower.includes('currently disabled for this facility')) {
    return {
      code: 'facility_disabled',
      message: 'Open Play is currently disabled at this venue.',
    };
  }
  if (lower.includes('not found') || lower.includes('no active open play registration')) {
    return {
      code: 'not_found',
      message: raw || 'This Open Play session or registration could not be found.',
    };
  }
  if (isMigration010AMissingError(err)) {
    return {
      code: 'unknown',
      message: 'Open Play registration is not enabled on this database yet.',
    };
  }
  return {
    code: 'unknown',
    message: raw || fallback,
  };
}

/**
 * Derive UI availability state for a public Open Play session card.
 * The database RPC remains the authoritative enforcer of every rule.
 */
export function getPublicSessionRegistrationState(
  session: PublicOpenPlaySession,
  hasActiveRegistration: boolean,
  nowMs: number = Date.now()
): PublicSessionAvailabilityCode {
  if (hasActiveRegistration) return 'joined';
  if (session.status === 'cancelled') return 'cancelled';
  if (session.status === 'completed' || Date.parse(session.end_time) <= nowMs) return 'ended';
  if (session.status !== 'published') return 'closed';
  if (nowMs < Date.parse(session.registration_opens_at)) return 'not_open_yet';
  if (nowMs > Date.parse(session.registration_closes_at)) return 'closed';
  if (session.spots_remaining <= 0) return 'full';
  if (Number(session.price_per_participant) > 0) return 'paid_coming_soon';
  return 'open_free';
}

function getClient(override?: OpenPlayCustomerClientLike | null): OpenPlayCustomerClientLike | null {
  if (override !== undefined) return override;
  return (supabase as unknown as OpenPlayCustomerClientLike | null) ?? null;
}

function normalizePublicSession(row: Record<string, any>): PublicOpenPlaySession {
  const maxP = Number(row.max_participants ?? 0);
  const confP = Number(row.confirmed_participants_count ?? 0);
  const heldP = Number(row.held_participants_count ?? 0);
  return {
    id: String(row.id),
    facility_id: String(row.facility_id),
    facility_name: String(row.facility_name ?? ''),
    facility_slug: String(row.facility_slug ?? ''),
    facility_address: row.facility_address ? String(row.facility_address) : null,
    title: String(row.title ?? ''),
    description: row.description ? String(row.description) : null,
    sport_type: String(row.sport_type ?? ''),
    skill_level: row.skill_level as OpenPlaySkillLevel,
    rotation_mode: row.rotation_mode as OpenPlayRotationMode,
    winners_stay_consecutive_limit:
      row.winners_stay_consecutive_limit === null || row.winners_stay_consecutive_limit === undefined
        ? null
        : Number(row.winners_stay_consecutive_limit),
    session_date: String(row.session_date ?? ''),
    start_time: String(row.start_time ?? ''),
    end_time: String(row.end_time ?? ''),
    registration_opens_at: String(row.registration_opens_at ?? ''),
    registration_closes_at: String(row.registration_closes_at ?? ''),
    price_per_participant: Number(row.price_per_participant ?? 0),
    currency: 'PHP',
    min_participants: Number(row.min_participants ?? 1),
    max_participants: maxP,
    confirmed_participants_count: confP,
    held_participants_count: heldP,
    spots_remaining:
      row.spots_remaining !== undefined && row.spots_remaining !== null
        ? Math.max(0, Number(row.spots_remaining))
        : Math.max(0, maxP - confP - heldP),
    court_names: Array.isArray(row.court_names) ? row.court_names.map(String) : [],
    status: row.status as OpenPlaySessionStatus,
  };
}

function normalizeCustomerRegistration(row: Record<string, any>): CustomerOpenPlayRegistration {
  return {
    registration_id: String(row.registration_id),
    session_id: String(row.session_id),
    facility_id: String(row.facility_id),
    facility_name: String(row.facility_name ?? ''),
    facility_address: row.facility_address ? String(row.facility_address) : null,
    confirmation_code: String(row.confirmation_code ?? ''),
    registration_status: row.registration_status as OpenPlayRegistrationStatus,
    amount_due: Number(row.amount_due ?? 0),
    currency: 'PHP',
    joined_at: String(row.joined_at ?? ''),
    cancelled_at: row.cancelled_at ? String(row.cancelled_at) : null,
    cancellation_reason: row.cancellation_reason ? String(row.cancellation_reason) : null,
    session_title: String(row.session_title ?? ''),
    sport_type: String(row.sport_type ?? ''),
    skill_level: row.skill_level as OpenPlaySkillLevel,
    rotation_mode: row.rotation_mode as OpenPlayRotationMode,
    session_date: String(row.session_date ?? ''),
    start_time: String(row.start_time ?? ''),
    end_time: String(row.end_time ?? ''),
    session_status: row.session_status as OpenPlaySessionStatus,
    price_per_participant: Number(row.price_per_participant ?? 0),
    spots_remaining: Math.max(0, Number(row.spots_remaining ?? 0)),
    court_names: Array.isArray(row.court_names) ? row.court_names.map(String) : [],
  };
}

export async function fetchPublicOpenPlaySessions(opts?: {
  sportType?: string | null;
  facilityId?: string | null;
  client?: OpenPlayCustomerClientLike | null;
}): Promise<{ sessions: PublicOpenPlaySession[]; migrationMissing?: boolean; error?: string }> {
  const client = getClient(opts?.client);
  if (!client) {
    return { sessions: [], error: 'Open Play listing requires a configured Supabase connection.' };
  }

  const { data, error } = await client.rpc('get_public_open_play_sessions', {
    p_sport_type: opts?.sportType?.trim() || null,
    p_facility_id: opts?.facilityId?.trim() || null,
  });

  if (error) {
    if (isMigration010AMissingError(error)) {
      return {
        sessions: [],
        migrationMissing: true,
        error: 'Open Play public browsing is not yet enabled on this database.',
      };
    }
    const classified = classifyCustomerOpenPlayError(error, 'Unable to load Open Play sessions.');
    return { sessions: [], error: classified.message };
  }

  const rows = Array.isArray(data) ? data : [];
  return { sessions: rows.map(normalizePublicSession) };
}

export async function fetchMyOpenPlayRegistrations(opts?: {
  client?: OpenPlayCustomerClientLike | null;
}): Promise<{ registrations: CustomerOpenPlayRegistration[]; error?: string }> {
  const client = getClient(opts?.client);
  if (!client) {
    return { registrations: [] };
  }

  const { data, error } = await client.rpc('get_my_open_play_registrations');
  if (error) {
    const classified = classifyCustomerOpenPlayError(
      error,
      'Unable to load your Open Play registrations.'
    );
    return { registrations: [], error: classified.message };
  }

  const rows = Array.isArray(data) ? data : [];
  return { registrations: rows.map(normalizeCustomerRegistration) };
}

export async function joinFreeOpenPlaySessionViaRpc(
  sessionId: string,
  opts?: { client?: OpenPlayCustomerClientLike | null }
): Promise<CustomerOpenPlayMutationResult<JoinOpenPlayResponse>> {
  const client = getClient(opts?.client);
  if (!client) {
    return { success: false, code: 'unknown', error: 'Supabase connection is not configured.' };
  }

  const { data, error } = await client.rpc('join_free_open_play_session', {
    p_session_id: sessionId,
  });

  if (error) {
    const classified = classifyCustomerOpenPlayError(error, 'Unable to join Open Play session.');
    return { success: false, code: classified.code, error: classified.message };
  }

  return { success: true, data: data as JoinOpenPlayResponse };
}

export async function cancelMyOpenPlayRegistrationViaRpc(
  sessionId: string,
  reason?: string | null,
  opts?: { client?: OpenPlayCustomerClientLike | null }
): Promise<CustomerOpenPlayMutationResult<CancelOpenPlayResponse>> {
  const client = getClient(opts?.client);
  if (!client) {
    return { success: false, code: 'unknown', error: 'Supabase connection is not configured.' };
  }

  const { data, error } = await client.rpc('cancel_my_open_play_registration', {
    p_session_id: sessionId,
    p_reason: reason?.trim() || null,
  });

  if (error) {
    const classified = classifyCustomerOpenPlayError(
      error,
      'Unable to cancel your Open Play registration.'
    );
    return { success: false, code: classified.code, error: classified.message };
  }

  return { success: true, data: data as CancelOpenPlayResponse };
}
