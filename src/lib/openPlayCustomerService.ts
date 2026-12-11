import {
  supabase,
  supabasePublishableKey,
  supabaseUrl,
} from './supabaseClient';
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
  | 'open_paid'
  | 'payment_pending'
  | 'paid_confirmed'
  | 'refund_review'
  | 'open_free'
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
    | 'payment_pending'
    | 'paid_only_required'
    | 'paid_not_supported'
    | 'provider_unavailable'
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

export interface PaidOpenPlayCheckoutResponse {
  success: boolean;
  reused?: boolean;
  reused_existing_hold?: boolean;
  open_play_registration_id: string;
  session_id: string;
  confirmation_code: string;
  registration_status: OpenPlayRegistrationStatus;
  hold_expires_at: string;
  payment_id: string;
  payment_status: string;
  provider_name: 'hitpay';
  checkout_session_id: string;
  checkout_url: string;
  expected_amount: number;
  currency: 'PHP';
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
    (msg.includes('open_play_registrations') && msg.includes('does not exist'))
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
      message: 'Please sign in to your account to pay and join Open Play sessions.',
    };
  }
  if (lower.includes('provider_not_configured') || lower.includes('hitpay sandbox')) {
    return {
      code: 'provider_unavailable',
      message: 'Online payment checkout is temporarily unavailable. Please try again later.',
    };
  }
  if (lower.includes('pending_payment') || lower.includes('payment pending')) {
    return {
      code: 'payment_pending',
      message: 'You already have a pending payment for this session. Complete or resume your checkout.',
    };
  }
  if (lower.includes('already have an active spot')) {
    return {
      code: 'already_registered',
      message: 'You already have an active spot in this Open Play session.',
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
  if (lower.includes('paid checkout is only available for paid open play')) {
    return {
      code: 'paid_only_required',
      message: 'Only paid Open Play sessions are available for online checkout.',
    };
  }
  if (lower.includes('paid open play registration is not yet available')) {
    return {
      code: 'paid_not_supported',
      message: 'Online payment for paid Open Play sessions is not enabled on this environment yet.',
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
 * Paid joining only is exposed for the first public release.
 */
export function getPublicSessionRegistrationState(
  session: PublicOpenPlaySession,
  registrationOrHasActive: CustomerOpenPlayRegistration | boolean | null | undefined,
  nowMs: number = Date.now()
): PublicSessionAvailabilityCode {
  if (registrationOrHasActive === true) {
    return Number(session.price_per_participant) > 0 ? 'paid_confirmed' : 'joined';
  }
  if (registrationOrHasActive && typeof registrationOrHasActive === 'object') {
    const reg = registrationOrHasActive;
    if (reg.registration_status === 'confirmed') {
      return Number(session.price_per_participant) > 0 || Number(reg.amount_due) > 0
        ? 'paid_confirmed'
        : 'joined';
    }
    if (reg.registration_status === 'pending_payment') {
      return 'payment_pending';
    }
    if (reg.registration_status === 'expired' && reg.refund_review_status) {
      return 'refund_review';
    }
  }

  if (session.status === 'cancelled') return 'cancelled';
  if (session.status === 'completed' || Date.parse(session.end_time) <= nowMs) return 'ended';
  if (session.status !== 'published') return 'closed';
  if (nowMs < Date.parse(session.registration_opens_at)) return 'not_open_yet';
  if (nowMs > Date.parse(session.registration_closes_at)) return 'closed';
  if (session.spots_remaining <= 0) return 'full';
  if (Number(session.price_per_participant) > 0) return 'open_paid';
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
    hold_expires_at: row.hold_expires_at ? String(row.hold_expires_at) : null,
    paid_at: row.paid_at ? String(row.paid_at) : null,
    expired_at: row.expired_at ? String(row.expired_at) : null,
    payment_id: row.payment_id ? String(row.payment_id) : null,
    payment_status: row.payment_status ? String(row.payment_status) : null,
    checkout_url: row.checkout_url ? String(row.checkout_url) : null,
    refund_review_status: row.refund_review_status ? String(row.refund_review_status) : null,
    refund_review_summary: row.refund_review_summary ? String(row.refund_review_summary) : null,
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

export interface EcosystemOpenPlaySession extends PublicOpenPlaySession {
  access_scope?: 'public' | 'members_only' | 'tier_restricted';
  club_id?: string | null;
  club_name?: string | null;
  allowed_tier_ids?: string[] | null;
  min_skill_level?: OpenPlaySkillLevel | null;
  max_skill_level?: OpenPlaySkillLevel | null;
  is_eligible_for_viewer?: boolean;
  ineligibility_reason?: string | null;
}

export async function fetchEcosystemOpenPlaySessions(opts?: {
  sportType?: string | null;
  facilityId?: string | null;
  client?: OpenPlayCustomerClientLike | null;
}): Promise<{ sessions: EcosystemOpenPlaySession[]; error?: string }> {
  const client = getClient(opts?.client);
  if (!client) {
    return { sessions: [], error: 'Open Play listing requires a configured Supabase connection.' };
  }

  const { data, error } = await client.rpc('get_ecosystem_open_play_sessions', {
    p_sport_type: opts?.sportType?.trim() || null,
    p_facility_id: opts?.facilityId?.trim() || null,
  });

  if (error) {
    return { sessions: [], error: error.message };
  }

  const rows = Array.isArray(data) ? data : [];
  return {
    sessions: rows.map((row: Record<string, any>) => ({
      ...normalizePublicSession(row),
      access_scope: row.access_scope || 'public',
      club_id: row.club_id ? String(row.club_id) : null,
      club_name: row.club_name ? String(row.club_name) : null,
      allowed_tier_ids: Array.isArray(row.allowed_tier_ids) ? row.allowed_tier_ids.map(String) : null,
      min_skill_level: (row.min_skill_level ? String(row.min_skill_level) : null) as OpenPlaySkillLevel | null,
      max_skill_level: (row.max_skill_level ? String(row.max_skill_level) : null) as OpenPlaySkillLevel | null,
      is_eligible_for_viewer:
        row.is_eligible_for_viewer === undefined ? true : Boolean(row.is_eligible_for_viewer),
      ineligibility_reason: row.ineligibility_reason ? String(row.ineligibility_reason) : null,
    })),
  };
}

export async function fetchMyOpenPlayAttendanceToken(
  registrationId: string
): Promise<string | null> {
  if (!supabase || !registrationId) return null;
  const { data, error } = await supabase
    .from('open_play_attendance')
    .select('qr_token')
    .eq('registration_id', registrationId)
    .maybeSingle();
  if (error || !data?.qr_token) return null;
  return String(data.qr_token);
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

export async function createOpenPlayCheckoutViaEdge(opts: {
  sessionId: string;
  accessToken: string | null | undefined;
  idempotencyKey?: string;
  fetchFn?: typeof fetch;
  supabaseUrlOverride?: string;
  supabaseKeyOverride?: string;
}): Promise<CustomerOpenPlayMutationResult<PaidOpenPlayCheckoutResponse>> {
  const token = String(opts.accessToken || '').trim();
  if (!token) {
    return {
      success: false,
      code: 'unauthorized',
      error: 'Please sign in to your LockaCourt account to pay and join an Open Play session.',
    };
  }

  const baseUrl = (opts.supabaseUrlOverride ?? supabaseUrl).trim().replace(/\/+$/, '');
  const anonKey = (opts.supabaseKeyOverride ?? supabasePublishableKey).trim();
  if (!baseUrl || !anonKey) {
    return {
      success: false,
      code: 'unknown',
      error: 'Payment checkout service is not configured in this environment.',
    };
  }

  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const idempotencyKey = (opts.idempotencyKey || `op_pay_${opts.sessionId}_${randomSuffix}`).trim();

  try {
    const res = await fetchImpl(`${baseUrl}/functions/v1/create-checkout-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        apikey: anonKey,
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify({
        target_type: 'open_play',
        open_play_session_id: opts.sessionId,
        idempotency_key: idempotencyKey,
        provider_name: 'hitpay',
      }),
    });

    const json = (await res.json().catch(() => null)) as Record<string, any> | null;
    if (!res.ok || !json?.checkout_url) {
      const errCode = String(json?.code || '').trim();
      const errMsg = String(json?.error || `Checkout request failed (${res.status}).`).trim();
      if (errCode === 'unauthorized' || res.status === 401) {
        return {
          success: false,
          code: 'unauthorized',
          error: 'Please sign in again to continue to checkout.',
        };
      }
      const classified = classifyCustomerOpenPlayError(
        { code: errCode, message: errMsg },
        'Unable to start Open Play payment checkout.'
      );
      return { success: false, code: classified.code, error: classified.message };
    }

    return {
      success: true,
      data: json as PaidOpenPlayCheckoutResponse,
    };
  } catch (err: unknown) {
    return {
      success: false,
      code: 'unknown',
      error:
        err instanceof Error
          ? err.message
          : 'Network error while connecting to checkout. Please try again.',
    };
  }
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
