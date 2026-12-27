// ==============================================================================
// LockaCourt (AratReserve) — Authenticated Venue QR Verification & Check-In
// File: supabase/functions/verify-checkin/handler.ts
//
// Security Guarantees:
//   - Requires valid Supabase Auth user JWT (Authorization: Bearer <token>).
//   - Restricts CORS to allowlisted origins (no wildcard on authenticated route).
//   - Verifies caller is an authorized owner/admin/staff of the target facility.
//   - Hashes opaque QR credential (SHA-256) server-side; never exposes token_hash
//     or other facilities' reservation details on cross-facility scans.
//   - Supports 2-step flow: action='verify' (preview details) -> staff confirms
//     -> action='checkin' (atomic row-locked confirm_booking_checkin RPC).
//   - Rejects pending, failed, cancelled, refunded, expired, revoked & duplicate
//     check-ins, recording immutable audit events.
// ==============================================================================

import { sha256Hex } from '../_shared/bookingPassEmail.ts';

export interface VerifyCheckinDeps {
  supabaseAdmin: {
    auth: {
      getUser: (jwt: string) => Promise<{
        data: { user: { id: string; email?: string } | null };
        error: { message?: string } | null;
      }>;
    };
    from: (table: string) => any;
    rpc: (
      fn: string,
      params?: Record<string, unknown>
    ) => Promise<{ data: any; error: { message?: string; code?: string } | null }>;
  };
  env: Record<string, string | undefined>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QR_TOKEN_REGEX = /^LCQ1_[A-Za-z0-9_-]{32,128}$/;
const REF_CODE_REGEX = /^CB-[A-Z0-9-]{5,30}$/i;
const VALID_STAFF_ROLES = new Set(['owner', 'admin', 'staff']);
const VALID_CAPTURE_EVENT_TYPES = new Set([
  'payment.paid',
  'checkout_session.payment.paid',
  'payment.captured',
  'payment_request.completed',
  'charge.created',
]);

export function buildAuthenticatedCorsHeaders(
  req: Request,
  env: Record<string, string | undefined>
): Record<string, string> {
  const reqOrigin = (req.headers.get('origin') || '').trim();
  const configuredOrigin = (() => {
    const raw = (env.APP_BASE_URL || '').trim();
    if (!raw) return '';
    try {
      return new URL(raw).origin;
    } catch {
      return '';
    }
  })();

  const allowedExact = new Set(
    [
      'https://lockacourt.com',
      'https://www.lockacourt.com',
      'http://localhost:3000',
      'http://localhost:5173',
      'http://127.0.0.1:3000',
      configuredOrigin,
    ].filter(Boolean)
  );

  let allowOrigin = configuredOrigin || 'https://lockacourt.com';
  if (reqOrigin) {
    if (allowedExact.has(reqOrigin)) {
      allowOrigin = reqOrigin;
    } else {
      try {
        const parsed = new URL(reqOrigin);
        if (
          parsed.protocol === 'https:' &&
          (parsed.hostname.endsWith('.lockacourt.com') || parsed.hostname.endsWith('.run.app'))
        ) {
          allowOrigin = parsed.origin;
        }
      } catch {
        // Keep default allowOrigin
      }
    }
  }

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      ...(extraHeaders || {}),
    },
  });
}

async function appendAuditEvent(
  deps: VerifyCheckinDeps,
  event: {
    organization_id: string;
    facility_id: string;
    reservation_id?: string | null;
    booking_pass_id?: string | null;
    reference_code?: string | null;
    action: 'scan_verified' | 'checkin_rejected';
    lookup_method: 'qr' | 'manual_ref';
    outcome_code: string;
    actor_user_id: string;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    await deps.supabaseAdmin.from('booking_checkin_audit_events').insert({
      organization_id: event.organization_id,
      facility_id: event.facility_id,
      reservation_id: event.reservation_id ?? null,
      booking_pass_id: event.booking_pass_id ?? null,
      reference_code: event.reference_code ?? null,
      action: event.action,
      lookup_method: event.lookup_method,
      outcome_code: event.outcome_code,
      actor_user_id: event.actor_user_id,
      metadata: event.metadata || {},
    });
  } catch (err) {
    console.error('[verify-checkin] Audit insert warning:', err);
  }
}

export async function handleVerifyCheckinRequest(
  req: Request,
  deps: VerifyCheckinDeps
): Promise<Response> {
  const corsHeaders = buildAuthenticatedCorsHeaders(req, deps.env || {});

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed.' }, 405, corsHeaders);
  }

  // 1. Authenticate caller via Supabase Auth JWT
  const authHeader = (req.headers.get('authorization') || '').trim();
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const jwt = bearerMatch ? bearerMatch[1].trim() : '';

  if (!jwt) {
    return jsonResponse(
      { success: false, code: 'unauthorized', error: 'Staff authentication is required.' },
      401,
      corsHeaders
    );
  }

  const { data: userData, error: authErr } = await deps.supabaseAdmin.auth.getUser(jwt);
  const staffUser = userData?.user;
  if (authErr || !staffUser || !UUID_REGEX.test(staffUser.id)) {
    return jsonResponse(
      { success: false, code: 'unauthorized', error: 'Invalid or expired staff session.' },
      401,
      corsHeaders
    );
  }

  // 2. Parse & validate request body
  let body: {
    action?: string;
    facility_id?: string;
    qr_token?: string;
    reference_code?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse({ success: false, error: 'Invalid request payload.' }, 400, corsHeaders);
  }

  const action = String(body?.action || '').trim().toLowerCase();
  const facilityId = String(body?.facility_id || '').trim();
  const qrToken = String(body?.qr_token || '').trim();
  const referenceCode = String(body?.reference_code || '').trim().toUpperCase();

  if (action !== 'verify' && action !== 'checkin') {
    return jsonResponse(
      { success: false, error: 'Action must be "verify" or "checkin".' },
      400,
      corsHeaders
    );
  }

  if (!UUID_REGEX.test(facilityId)) {
    return jsonResponse(
      { success: false, error: 'A valid facility_id is required.' },
      400,
      corsHeaders
    );
  }

  if (!qrToken && !referenceCode) {
    return jsonResponse(
      { success: false, error: 'Please scan a QR pass or enter a booking reference code.' },
      400,
      corsHeaders
    );
  }

  if (qrToken && !QR_TOKEN_REGEX.test(qrToken)) {
    return jsonResponse(
      {
        success: false,
        valid_for_checkin: false,
        code: 'invalid_qr_credential',
        error: 'Unrecognized QR code format. Expected a valid LockACourt booking pass.',
      },
      400,
      corsHeaders
    );
  }

  if (!qrToken && referenceCode && !REF_CODE_REGEX.test(referenceCode)) {
    return jsonResponse(
      {
        success: false,
        valid_for_checkin: false,
        code: 'invalid_reference_format',
        error: 'Invalid booking reference format (e.g. CB-81883).',
      },
      400,
      corsHeaders
    );
  }

  // 3. Durable rate limit per authenticated staff member (fail closed)
  try {
    const { data: rl, error: rlErr } = await deps.supabaseAdmin.rpc(
      'check_and_increment_rate_limit',
      {
        p_rate_key: `checkin_staff_${staffUser.id}`,
        p_max_attempts: 60,
        p_window_seconds: 60,
      }
    );
    if (rlErr || !rl || typeof rl.allowed !== 'boolean') {
      return jsonResponse(
        { success: false, error: 'Check-in service is temporarily unavailable.' },
        503,
        corsHeaders
      );
    }
    if (!rl.allowed) {
      return jsonResponse(
        { success: false, error: 'Too many scan requests. Please wait a moment.' },
        429,
        corsHeaders,
        { 'Retry-After': String(rl.retry_after_seconds || 60) }
      );
    }
  } catch {
    return jsonResponse(
      { success: false, error: 'Check-in service is temporarily unavailable.' },
      503,
      corsHeaders
    );
  }

  // 4. Verify facility exists and caller is authorized staff/admin/owner of that facility's org
  const { data: facility, error: facErr } = await deps.supabaseAdmin
    .from('facilities')
    .select('id, organization_id, name, currency')
    .eq('id', facilityId)
    .maybeSingle();

  if (facErr || !facility) {
    return jsonResponse(
      { success: false, code: 'facility_not_found', error: 'Target facility not found.' },
      404,
      corsHeaders
    );
  }

  const { data: membership, error: memErr } = await deps.supabaseAdmin
    .from('organization_members')
    .select('id, role')
    .eq('organization_id', facility.organization_id)
    .eq('user_id', staffUser.id)
    .maybeSingle();

  if (memErr || !membership || !VALID_STAFF_ROLES.has(String(membership.role || '').toLowerCase())) {
    await appendAuditEvent(deps, {
      organization_id: facility.organization_id,
      facility_id: facility.id,
      reference_code: referenceCode || null,
      action: 'checkin_rejected',
      lookup_method: qrToken ? 'qr' : 'manual_ref',
      outcome_code: 'unauthorized_staff',
      actor_user_id: staffUser.id,
    });
    return jsonResponse(
      {
        success: false,
        valid_for_checkin: false,
        code: 'unauthorized',
        error: 'You are not authorized to verify or check in bookings for this facility.',
      },
      403,
      corsHeaders
    );
  }

  const lookupMethod: 'qr' | 'manual_ref' = qrToken ? 'qr' : 'manual_ref';

  // 5A. Explicit staff check-in confirmation -> atomic DB RPC
  if (action === 'checkin') {
    const { data: rpcRes, error: rpcErr } = await deps.supabaseAdmin.rpc(
      'confirm_booking_checkin',
      {
        p_facility_id: facility.id,
        p_actor_user_id: staffUser.id,
        p_qr_token: qrToken || null,
        p_reference_code: qrToken ? null : referenceCode,
      }
    );

    if (rpcErr || !rpcRes) {
      console.error('[verify-checkin] confirm_booking_checkin RPC error:', rpcErr?.message);
      return jsonResponse(
        { success: false, error: 'Unable to record check-in right now. Please try again.' },
        500,
        corsHeaders
      );
    }

    if (rpcRes.success === true) {
      return jsonResponse(
        {
          success: true,
          code: 'checked_in',
          reservation_id: rpcRes.reservation_id,
          reference_code: rpcRes.reference_code,
          checked_in_at: rpcRes.checked_in_at,
          checked_in_by: rpcRes.checked_in_by,
          message: 'Guest check-in confirmed and logged.',
        },
        200,
        corsHeaders
      );
    }

    const code = String(rpcRes.code || 'checkin_rejected');
    const httpStatus =
      code === 'already_checked_in'
        ? 409
        : code === 'wrong_facility' || code === 'unauthorized'
        ? 403
        : code === 'not_found' || code === 'invalid_qr_credential'
        ? 404
        : 422;

    return jsonResponse(
      {
        success: false,
        valid_for_checkin: false,
        code,
        reference_code: code === 'wrong_facility' ? undefined : rpcRes.reference_code,
        checked_in_at: rpcRes.checked_in_at || undefined,
        error: String(rpcRes.error || 'Check-in was rejected.'),
      },
      httpStatus,
      corsHeaders
    );
  }

  // 5B. Preview & verify step (action === 'verify') — read-only booking inspection + audit event
  let passRow: Record<string, any> | null = null;
  let reservation: Record<string, any> | null = null;

  if (qrToken) {
    const tokenHash = await sha256Hex(qrToken);
    const { data: foundPass, error: passErr } = await deps.supabaseAdmin
      .from('booking_passes')
      .select('id, reservation_id, facility_id, status, issued_at, checked_in_at, checked_in_by, revoked_at, revoked_reason')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (passErr) {
      console.error('[verify-checkin] Pass lookup error:', passErr.message);
      return jsonResponse({ success: false, error: 'Unable to verify QR pass.' }, 500, corsHeaders);
    }

    if (!foundPass) {
      await appendAuditEvent(deps, {
        organization_id: facility.organization_id,
        facility_id: facility.id,
        action: 'checkin_rejected',
        lookup_method: 'qr',
        outcome_code: 'invalid_qr_credential',
        actor_user_id: staffUser.id,
      });
      return jsonResponse(
        {
          success: false,
          valid_for_checkin: false,
          code: 'invalid_qr_credential',
          error: 'Invalid or unrecognized booking QR pass.',
        },
        404,
        corsHeaders
      );
    }

    passRow = foundPass;
    const { data: foundRes } = await deps.supabaseAdmin
      .from('reservations')
      .select(
        'id, facility_id, court_id, user_id, entitlement_user_id, reference_code, customer_name, booking_date, time_slot_label, duration_minutes, price, currency, status, hold_expires_at, checked_in_at, checked_in_by'
      )
      .eq('id', foundPass.reservation_id)
      .maybeSingle();
    reservation = foundRes || null;
  } else {
    const { data: foundRes, error: resErr } = await deps.supabaseAdmin
      .from('reservations')
      .select(
        'id, facility_id, court_id, user_id, entitlement_user_id, reference_code, customer_name, booking_date, time_slot_label, duration_minutes, price, currency, status, hold_expires_at, checked_in_at, checked_in_by'
      )
      .eq('reference_code', referenceCode)
      .maybeSingle();

    if (resErr) {
      console.error('[verify-checkin] Reservation lookup error:', resErr.message);
      return jsonResponse({ success: false, error: 'Unable to look up booking.' }, 500, corsHeaders);
    }

    reservation = foundRes || null;
    if (reservation) {
      const { data: foundPass } = await deps.supabaseAdmin
        .from('booking_passes')
        .select('id, status, issued_at, checked_in_at, checked_in_by, revoked_at, revoked_reason')
        .eq('reservation_id', reservation.id)
        .maybeSingle();
      passRow = foundPass || null;
    }
  }

  if (!reservation) {
    await appendAuditEvent(deps, {
      organization_id: facility.organization_id,
      facility_id: facility.id,
      reference_code: referenceCode || null,
      action: 'checkin_rejected',
      lookup_method: lookupMethod,
      outcome_code: 'not_found',
      actor_user_id: staffUser.id,
    });
    return jsonResponse(
      {
        success: false,
        valid_for_checkin: false,
        code: 'not_found',
        error: 'Booking not found for this reference.',
      },
      404,
      corsHeaders
    );
  }

  // Strict facility boundary check — NEVER return another facility's booking info
  if (reservation.facility_id !== facility.id) {
    await appendAuditEvent(deps, {
      organization_id: facility.organization_id,
      facility_id: facility.id,
      action: 'checkin_rejected',
      lookup_method: lookupMethod,
      outcome_code: 'wrong_facility',
      actor_user_id: staffUser.id,
      metadata: { note: 'Cross-facility scan blocked' },
    });
    return jsonResponse(
      {
        success: false,
        valid_for_checkin: false,
        code: 'wrong_facility',
        error: 'This booking belongs to a different facility and cannot be verified here.',
      },
      403,
      corsHeaders
    );
  }

  // Load court, payment, and itemized equipment rentals
  const { data: court } = await deps.supabaseAdmin
    .from('courts')
    .select('id, name, sport_type')
    .eq('id', reservation.court_id)
    .maybeSingle();

  const { data: payRows } = await deps.supabaseAdmin
    .from('payments')
    .select(
      'id, organization_id, facility_id, status, expected_amount, captured_amount, provider_name, provider_payment_id, checkout_session_id, verified_capture_evidence, captured_at'
    )
    .eq('reservation_id', reservation.id)
    .order('created_at', { ascending: false });

  const payment = Array.isArray(payRows) && payRows.length > 0 ? payRows[0] : null;

  const { data: rentalRows } = await deps.supabaseAdmin
    .from('reservation_equipment_items')
    .select('equipment_item_id, name, quantity, pricing_mode, unit_price, line_total')
    .eq('reservation_id', reservation.id)
    .order('name', { ascending: true });

  const rentalItems = Array.isArray(rentalRows)
    ? rentalRows.map((item: Record<string, any>) => ({
        equipment_item_id: String(item.equipment_item_id || ''),
        name: String(item.name || 'Equipment Rental'),
        quantity: Number(item.quantity || 0),
        line_total: Number(item.line_total || 0),
      }))
    : [];

  const rentalTotal =
    Math.round(rentalItems.reduce((sum, i) => sum + i.line_total, 0) * 100) / 100;
  const totalPrice = Number(reservation.price || 0);
  const courtTotal = Math.max(0, Math.round((totalPrice - rentalTotal) * 100) / 100);

  const rawResStatus = String(reservation.status || 'pending').toLowerCase().trim();
  const rawPayStatus = String(payment?.status || 'pending').toLowerCase().trim();
  const evidence = payment?.verified_capture_evidence;
  const isPlainObj = Boolean(evidence) && typeof evidence === 'object' && !Array.isArray(evidence);
  const whId = isPlainObj ? String(evidence.webhook_event_id || '').trim() : '';
  const provEvtId = isPlainObj ? String(evidence.provider_event_id || '').trim() : '';

  let paymentVerified = false;
  if (
    rawResStatus === 'confirmed' &&
    payment &&
    rawPayStatus === 'captured' &&
    payment.organization_id === facility.organization_id &&
    payment.facility_id === facility.id &&
    payment.captured_at &&
    payment.provider_payment_id &&
    payment.checkout_session_id &&
    !String(payment.checkout_session_id).startsWith('cs_pending_') &&
    Math.abs(Number(payment.captured_amount) - Number(payment.expected_amount)) < 0.001 &&
    Math.abs(Number(payment.captured_amount) - totalPrice) < 0.001 &&
    isPlainObj &&
    evidence.amount_mismatch !== true &&
    evidence.late_payment !== true &&
    UUID_REGEX.test(whId) &&
    provEvtId.length > 0
  ) {
    const { data: whRow } = await deps.supabaseAdmin
      .from('provider_webhook_events')
      .select('id, provider_name, provider_event_id, event_type, signature_verification_status, processing_state')
      .eq('id', whId)
      .maybeSingle();

    const whOk =
      Boolean(whRow) &&
      whRow.signature_verification_status === 'verified' &&
      whRow.processing_state === 'processed' &&
      whRow.provider_event_id === provEvtId &&
      whRow.provider_name === payment.provider_name &&
      VALID_CAPTURE_EVENT_TYPES.has(String(whRow.event_type || ''));

    if (whOk) {
      const { data: txRow } = await deps.supabaseAdmin
        .from('financial_transactions')
        .select('id, metadata')
        .eq('reference_id', reservation.id)
        .eq('transaction_type', 'booking_settlement')
        .eq('organization_id', facility.organization_id)
        .eq('facility_id', facility.id)
        .maybeSingle();

      const txMeta =
        txRow?.metadata && typeof txRow.metadata === 'object'
          ? (txRow.metadata as Record<string, unknown>)
          : null;

      if (
        txMeta &&
        String(txMeta.webhook_event_id || '').trim() === whId &&
        String(txMeta.provider_payment_id || '').trim() === String(payment.provider_payment_id).trim() &&
        String(txMeta.checkout_session_id || '').trim() === String(payment.checkout_session_id).trim()
      ) {
        paymentVerified = true;
      }
    }
  }

  const checkedInAt = reservation.checked_in_at || passRow?.checked_in_at || null;
  const isAlreadyCheckedIn = Boolean(checkedInAt) || passRow?.status === 'checked_in';

  let requiresRotatedQr = false;
  if (lookupMethod === 'manual_ref') {
    requiresRotatedQr = Boolean(
      reservation.entitlement_user_id && reservation.entitlement_user_id !== reservation.user_id
    );
    if (!requiresRotatedQr) {
      try {
        const { data: transferEvt, error: transferErr } = await deps.supabaseAdmin
          .from('rebook_audit_events')
          .select('id')
          .eq('reservation_id', reservation.id)
          .eq('event_type', 'entitlement_transferred')
          .limit(1)
          .maybeSingle();
        if (transferErr) {
          const errCode = String((transferErr as { code?: string }).code || '');
          if (errCode !== '42P01' && errCode !== 'PGRST205') {
            requiresRotatedQr = true;
          }
        } else if (transferEvt) {
          requiresRotatedQr = true;
        }
      } catch {
        requiresRotatedQr = true;
      }
    }
  }

  let code = 'ready_for_checkin';
  let validForCheckin = false;
  let message = 'Payment verified. Ready for staff check-in confirmation.';

  if (requiresRotatedQr) {
    code = 'rebook_qr_required';
    message = 'This booking was transferred via Rebook. Scan the current holder’s rotated QR pass to check in.';
  } else if (rawResStatus === 'cancelled' || rawResStatus === 'declined') {
    code = 'reservation_cancelled';
    message = 'This reservation was cancelled and cannot be checked in.';
  } else if (rawResStatus === 'expired') {
    code = 'reservation_expired';
    message = 'This reservation has expired and cannot be checked in.';
  } else if (['refunded', 'partially_refunded', 'disputed', 'cancelled'].includes(rawPayStatus)) {
    code = 'payment_refunded_or_cancelled';
    message = 'Payment was refunded or cancelled. Check-in is not allowed.';
  } else if (passRow?.status === 'revoked') {
    code = 'pass_revoked';
    message = 'This digital booking pass has been revoked.';
  } else if (!paymentVerified) {
    code = 'payment_not_verified';
    message = 'Payment is not authoritatively verified yet.';
  } else if (isAlreadyCheckedIn) {
    code = 'already_checked_in';
    message = 'This booking has already been checked in.';
  } else {
    validForCheckin = true;
  }

  await appendAuditEvent(deps, {
    organization_id: facility.organization_id,
    facility_id: facility.id,
    reservation_id: reservation.id,
    booking_pass_id: passRow?.id || null,
    reference_code: reservation.reference_code,
    action: validForCheckin ? 'scan_verified' : 'checkin_rejected',
    lookup_method: lookupMethod,
    outcome_code: code,
    actor_user_id: staffUser.id,
  });

  return jsonResponse(
    {
      success: true,
      valid_for_checkin: validForCheckin,
      code,
      message,
      lookup_method: lookupMethod,
      booking: {
        reservation_id: reservation.id,
        reference_code: reservation.reference_code,
        customer_name: reservation.customer_name,
        facility_name: facility.name,
        court_name: court?.name || 'Court',
        sport_type: court?.sport_type || 'Court Sport',
        booking_date: reservation.booking_date,
        time_slot_label: reservation.time_slot_label,
        duration_minutes: Number(reservation.duration_minutes) || 60,
        reservation_status: rawResStatus,
        payment_status: rawPayStatus,
        payment_verified: paymentVerified,
        provider_name: payment?.provider_name || null,
        currency: reservation.currency || facility.currency || '₱',
        total_price: totalPrice,
        court_total: courtTotal,
        rental_total: rentalTotal,
        rental_items: rentalItems,
        pass_status: passRow?.status || null,
        checked_in_at: checkedInAt,
        checked_in_by: reservation.checked_in_by || passRow?.checked_in_by || null,
      },
    },
    200,
    corsHeaders
  );
}
