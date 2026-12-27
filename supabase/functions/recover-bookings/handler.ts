// ==============================================================================
// LockaCourt (AratReserve) — Secure Email OTP Booking Recovery Handler
// File: supabase/functions/recover-bookings/handler.ts
//
// Security Guarantees:
//   - Anti-enumeration: request_otp ALWAYS returns identical HTTP 200 message
//     regardless of whether an email has bookings.
//   - CSPRNG 6-digit OTP stored strictly as salted SHA-256 hash (10-min TTL,
//     max 5 attempts, atomic single-use consumption).
//   - Fail-closed durable multi-bucket rate limiting via PostgreSQL RPC.
//   - Returns opaque QR pass credentials ONLY for authoritatively verified,
//     confirmed, paid reservations (via issue_booking_pass_for_reservation).
//   - Never leaks raw phone numbers, other users' data, or payment secrets.
// ==============================================================================

import {
  sendRecoveryOtpEmail,
  sha256Hex,
  timingSafeEqualStrings,
  type EmailFetchLike,
} from '../_shared/bookingPassEmail.ts';

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export interface RecoverBookingsDeps {
  supabaseAdmin: {
    from: (table: string) => any;
    rpc: (
      fn: string,
      params?: Record<string, unknown>
    ) => Promise<{ data: any; error: { message?: string; code?: string } | null }>;
  };
  env: Record<string, string | undefined>;
  remoteAddr?: string;
  trustedProxyIpHeader?: string;
  trustedProxyHops?: number;
  fetchFn?: EmailFetchLike;
  nowMs?: () => number;
  generateOtp?: () => string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OTP_REGEX = /^\d{6}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_REGEX = /^[0-9a-f:]{2,45}$/i;
const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const VALID_CAPTURE_EVENT_TYPES = new Set([
  'payment.paid',
  'checkout_session.payment.paid',
  'payment.captured',
  'payment_request.completed',
  'charge.created',
]);

const GENERIC_OTP_SENT_MESSAGE =
  'If bookings exist for that email address, a 6-digit verification code has been sent. It expires in 10 minutes.';

const GENERIC_OTP_INVALID_MESSAGE =
  'Invalid or expired verification code. Please check the code or request a new one.';

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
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

function isValidIp(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 45) return false;
  return IPV4_REGEX.test(trimmed) || (trimmed.includes(':') && IPV6_REGEX.test(trimmed));
}

function resolveClientIp(req: Request, deps: RecoverBookingsDeps): string {
  const headerName = (deps.trustedProxyIpHeader || '').trim().toLowerCase();
  if (headerName) {
    const val = (req.headers.get(headerName) || '').trim();
    if (isValidIp(val)) return val.replace(/[^a-z0-9.:_-]/gi, '_');
  }
  if (typeof deps.trustedProxyHops === 'number' && deps.trustedProxyHops >= 1) {
    const parts = (req.headers.get('x-forwarded-for') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      const candidate = parts[Math.max(0, parts.length - Math.floor(deps.trustedProxyHops))];
      if (candidate && isValidIp(candidate)) return candidate.replace(/[^a-z0-9.:_-]/gi, '_');
    }
  }
  if (deps.remoteAddr && isValidIp(deps.remoteAddr)) {
    return deps.remoteAddr.trim().replace(/[^a-z0-9.:_-]/gi, '_');
  }
  return 'unverified_client';
}

export function generateSecureSixDigitOtp(): string {
  // Rejection-sampled CSPRNG to eliminate modulo bias
  const maxValid = 4_294_000_000;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < maxValid) {
      return String(buf[0] % 1_000_000).padStart(6, '0');
    }
  }
}

function generateSaltHex(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function checkRateLimit(
  deps: RecoverBookingsDeps,
  rateKey: string,
  maxAttempts: number,
  windowSeconds: number
): Promise<{ ok: boolean; allowed: boolean; retryAfter: number }> {
  try {
    const { data, error } = await deps.supabaseAdmin.rpc('check_and_increment_rate_limit', {
      p_rate_key: rateKey,
      p_max_attempts: maxAttempts,
      p_window_seconds: windowSeconds,
    });
    if (!error && data && typeof data.allowed === 'boolean') {
      return {
        ok: true,
        allowed: data.allowed,
        retryAfter: Number(data.retry_after_seconds) || windowSeconds,
      };
    }
    return { ok: false, allowed: false, retryAfter: 0 };
  } catch {
    return { ok: false, allowed: false, retryAfter: 0 };
  }
}

export async function handleRecoverBookingsRequest(
  req: Request,
  deps: RecoverBookingsDeps
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed.' }, 405);
  }

  let body: { action?: string; email?: string; otp?: string };
  try {
    body = (await req.json()) as { action?: string; email?: string; otp?: string };
  } catch {
    return jsonResponse({ success: false, error: 'Invalid request payload.' }, 400);
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse({ success: false, error: 'Invalid request payload.' }, 400);
  }

  const action = String(body.action || '').trim().toLowerCase();
  const normalizedEmail = String(body.email || '').trim().toLowerCase();

  if (!normalizedEmail || normalizedEmail.length > 254 || !EMAIL_REGEX.test(normalizedEmail)) {
    return jsonResponse({ success: false, error: 'Please enter a valid email address.' }, 400);
  }

  const clientIp = resolveClientIp(req, deps);
  const emailHash = await sha256Hex(normalizedEmail);
  const emailBucket = emailHash.slice(0, 16);
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();

  if (action === 'request_otp') {
    const ipRl = await checkRateLimit(deps, `otp_req_ip_${clientIp}`, 10, 600);
    if (!ipRl.ok) {
      return jsonResponse(
        { success: false, error: 'Booking recovery is temporarily unavailable. Please try again shortly.' },
        503
      );
    }
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, error: 'Too many recovery requests. Please wait before requesting another code.' },
        429,
        { 'Retry-After': String(ipRl.retryAfter) }
      );
    }

    const emailRl = await checkRateLimit(deps, `otp_req_email_${emailBucket}`, 5, 900);
    if (!emailRl.ok) {
      return jsonResponse(
        { success: false, error: 'Booking recovery is temporarily unavailable. Please try again shortly.' },
        503
      );
    }
    if (!emailRl.allowed) {
      return jsonResponse(
        { success: false, error: 'Too many recovery requests for this email. Please wait before trying again.' },
        429,
        { 'Retry-After': String(emailRl.retryAfter) }
      );
    }

    // Look up whether any reservation exists for this email (case-insensitive)
    const { data: matchingReservations, error: lookupErr } = await deps.supabaseAdmin
      .from('reservations')
      .select('id')
      .ilike('customer_email', normalizedEmail)
      .order('created_at', { ascending: false });

    if (lookupErr) {
      console.error('[recover-bookings] Email reservation check error:', lookupErr.message);
      return jsonResponse({ success: false, error: 'Unable to process recovery request right now.' }, 500);
    }

    if (Array.isArray(matchingReservations) && matchingReservations.length > 0) {
      const otpCode = deps.generateOtp ? deps.generateOtp() : generateSecureSixDigitOtp();
      const otpSalt = generateSaltHex(16);
      const otpHash = await sha256Hex(`${otpSalt}:${otpCode}`);
      const expiresAt = new Date(nowMs + OTP_TTL_MINUTES * 60_000).toISOString();

      const { error: insertErr } = await deps.supabaseAdmin
        .from('booking_recovery_otps')
        .insert({
          email_hash: emailHash,
          otp_salt: otpSalt,
          otp_hash: otpHash,
          attempt_count: 0,
          max_attempts: OTP_MAX_ATTEMPTS,
          expires_at: expiresAt,
          requested_ip: clientIp.slice(0, 64),
        });

      if (insertErr) {
        console.error('[recover-bookings] OTP insert error:', insertErr.message);
        return jsonResponse({ success: false, error: 'Unable to issue verification code right now.' }, 500);
      }

      const emailRes = await sendRecoveryOtpEmail({
        env: deps.env,
        recipientEmail: normalizedEmail,
        otpCode,
        expiresMinutes: OTP_TTL_MINUTES,
        fetchFn: deps.fetchFn,
      });

      if (!emailRes.sent && !emailRes.skipped) {
        console.error('[recover-bookings] OTP email dispatch failure:', emailRes.error);
      }
    }

    // Always return identical 200 response to prevent email/booking enumeration
    return jsonResponse(
      {
        success: true,
        message: GENERIC_OTP_SENT_MESSAGE,
        expires_in_seconds: OTP_TTL_MINUTES * 60,
      },
      200
    );
  }

  if (action === 'verify_otp') {
    const cleanOtp = String(body.otp || '').replace(/\s+/g, '');
    if (!OTP_REGEX.test(cleanOtp)) {
      return jsonResponse(
        { success: false, error: 'Please enter the 6-digit verification code sent to your email.' },
        400
      );
    }

    const ipRl = await checkRateLimit(deps, `otp_ver_ip_${clientIp}`, 20, 600);
    if (!ipRl.ok) {
      return jsonResponse(
        { success: false, error: 'Booking recovery is temporarily unavailable. Please try again shortly.' },
        503
      );
    }
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, error: 'Too many verification attempts. Please wait before trying again.' },
        429,
        { 'Retry-After': String(ipRl.retryAfter) }
      );
    }

    const emailRl = await checkRateLimit(deps, `otp_ver_email_${emailBucket}`, 10, 900);
    if (!emailRl.ok) {
      return jsonResponse(
        { success: false, error: 'Booking recovery is temporarily unavailable. Please try again shortly.' },
        503
      );
    }
    if (!emailRl.allowed) {
      return jsonResponse(
        { success: false, error: 'Too many verification attempts for this email. Please wait.' },
        429,
        { 'Retry-After': String(emailRl.retryAfter) }
      );
    }

    // Fetch latest OTP challenge for this email hash
    const { data: otpRows, error: otpErr } = await deps.supabaseAdmin
      .from('booking_recovery_otps')
      .select('id, otp_salt, otp_hash, attempt_count, max_attempts, expires_at, consumed_at')
      .eq('email_hash', emailHash)
      .order('created_at', { ascending: false });

    if (otpErr) {
      console.error('[recover-bookings] OTP lookup error:', otpErr.message);
      return jsonResponse({ success: false, error: 'Unable to verify code right now.' }, 500);
    }

    const activeChallenge = Array.isArray(otpRows)
      ? otpRows.find((r: Record<string, any>) => !r.consumed_at)
      : null;

    if (!activeChallenge) {
      return jsonResponse({ success: false, error: GENERIC_OTP_INVALID_MESSAGE }, 403);
    }

    const expiresAtMs = Date.parse(String(activeChallenge.expires_at || ''));
    if (Number.isNaN(expiresAtMs) || expiresAtMs <= nowMs) {
      return jsonResponse({ success: false, error: GENERIC_OTP_INVALID_MESSAGE }, 403);
    }

    const attempts = Number(activeChallenge.attempt_count || 0);
    const maxAttempts = Number(activeChallenge.max_attempts || OTP_MAX_ATTEMPTS);
    if (attempts >= maxAttempts) {
      return jsonResponse(
        {
          success: false,
          code: 'otp_attempts_exceeded',
          error: 'Too many incorrect codes. Please request a new verification code.',
        },
        403
      );
    }

    const candidateHash = await sha256Hex(`${activeChallenge.otp_salt}:${cleanOtp}`);
    if (!timingSafeEqualStrings(candidateHash, String(activeChallenge.otp_hash || ''))) {
      await deps.supabaseAdmin
        .from('booking_recovery_otps')
        .update({ attempt_count: attempts + 1 })
        .eq('id', activeChallenge.id);

      return jsonResponse({ success: false, error: GENERIC_OTP_INVALID_MESSAGE }, 403);
    }

    // Atomically consume OTP (single-use)
    const { data: consumed, error: consumeErr } = await deps.supabaseAdmin
      .from('booking_recovery_otps')
      .update({ consumed_at: new Date(nowMs).toISOString() })
      .eq('id', activeChallenge.id)
      .is('consumed_at', null)
      .select('id')
      .maybeSingle();

    if (consumeErr || !consumed) {
      return jsonResponse({ success: false, error: GENERIC_OTP_INVALID_MESSAGE }, 403);
    }

    // Retrieve up to 20 most recent reservations matching exact email (case-insensitive)
    const { data: reservations, error: resErr } = await deps.supabaseAdmin
      .from('reservations')
      .select(
        `
        id,
        facility_id,
        court_id,
        user_id,
        entitlement_user_id,
        reference_code,
        customer_name,
        customer_email,
        booking_date,
        start_time,
        end_time,
        time_slot_label,
        duration_minutes,
        price,
        currency,
        status,
        hold_expires_at,
        checked_in_at,
        created_at
      `
      )
      .ilike('customer_email', normalizedEmail)
      .order('booking_date', { ascending: false });

    if (resErr) {
      console.error('[recover-bookings] Reservations lookup error:', resErr.message);
      return jsonResponse({ success: false, error: 'Unable to retrieve bookings right now.' }, 500);
    }

    const exactMatches = (Array.isArray(reservations) ? reservations : [])
      .filter((r: Record<string, any>) => String(r.customer_email || '').trim().toLowerCase() === normalizedEmail)
      .slice(0, 20);

    const bookings: Array<Record<string, unknown>> = [];

    for (const r of exactMatches) {
      const { data: fac } = await deps.supabaseAdmin
        .from('facilities')
        .select('id, organization_id, name, address, currency')
        .eq('id', r.facility_id)
        .maybeSingle();

      const { data: court } = await deps.supabaseAdmin
        .from('courts')
        .select('id, name, sport_type, facility_id')
        .eq('id', r.court_id)
        .maybeSingle();

      if (!fac || !court || court.facility_id !== r.facility_id) continue;

      const { data: payRows } = await deps.supabaseAdmin
        .from('payments')
        .select(
          'id, organization_id, facility_id, reservation_id, status, expected_amount, captured_amount, provider_name, provider_payment_id, checkout_session_id, verified_capture_evidence, captured_at'
        )
        .eq('reservation_id', r.id)
        .order('created_at', { ascending: false });

      const payment = Array.isArray(payRows) && payRows.length > 0 ? payRows[0] : null;

      const { data: rentalRows } = await deps.supabaseAdmin
        .from('reservation_equipment_items')
        .select('equipment_item_id, name, quantity, pricing_mode, unit_price, line_total')
        .eq('reservation_id', r.id)
        .order('name', { ascending: true });

      const rentalItems = Array.isArray(rentalRows)
        ? rentalRows.map((item: Record<string, any>) => ({
            equipment_item_id: String(item.equipment_item_id || ''),
            name: String(item.name || 'Equipment Rental'),
            quantity: Number(item.quantity || 0),
            pricing_mode: String(item.pricing_mode || 'per_booking'),
            unit_price: Number(item.unit_price || 0),
            line_total: Number(item.line_total || 0),
          }))
        : [];

      const rentalTotal =
        Math.round(rentalItems.reduce((sum, i) => sum + i.line_total, 0) * 100) / 100;
      const reservationPrice = Number(r.price || 0);
      const courtTotal = Math.max(0, Math.round((reservationPrice - rentalTotal) * 100) / 100);

      // Authoritative payment settlement verification
      const rawResStatus = String(r.status || 'pending').toLowerCase().trim();
      const rawPayStatus = String(payment?.status || 'pending').toLowerCase().trim();
      const evidence = payment?.verified_capture_evidence;
      const isPlainObj = Boolean(evidence) && typeof evidence === 'object' && !Array.isArray(evidence);
      const whId = isPlainObj ? String(evidence.webhook_event_id || '').trim() : '';
      const provEvtId = isPlainObj ? String(evidence.provider_event_id || '').trim() : '';

      let verified = false;
      if (
        rawResStatus === 'confirmed' &&
        payment &&
        rawPayStatus === 'captured' &&
        payment.organization_id === fac.organization_id &&
        payment.facility_id === r.facility_id &&
        payment.captured_at &&
        payment.provider_payment_id &&
        payment.checkout_session_id &&
        !String(payment.checkout_session_id).startsWith('cs_pending_') &&
        Math.abs(Number(payment.captured_amount) - Number(payment.expected_amount)) < 0.001 &&
        Math.abs(Number(payment.captured_amount) - reservationPrice) < 0.001 &&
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
            .select('id, organization_id, facility_id, transaction_type, reference_id, metadata')
            .eq('reference_id', r.id)
            .eq('transaction_type', 'booking_settlement')
            .eq('organization_id', fac.organization_id)
            .eq('facility_id', r.facility_id)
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
            verified = true;
          }
        }
      }

      let qrPassToken: string | null = null;
      let passStatus: string | null = null;
      let checkedInAt: string | null = r.checked_in_at ? String(r.checked_in_at) : null;

      if (verified) {
        const isEntitlementMoved = Boolean(
          r.entitlement_user_id && r.entitlement_user_id !== r.user_id
        );
        let hasRebookTransfer = isEntitlementMoved;
        if (!hasRebookTransfer) {
          try {
            const { data: transferEvt, error: transferErr } = await deps.supabaseAdmin
              .from('rebook_audit_events')
              .select('id')
              .eq('reservation_id', r.id)
              .eq('event_type', 'entitlement_transferred')
              .limit(1)
              .maybeSingle();
            if (transferErr) {
              const code = String((transferErr as { code?: string }).code || '');
              if (code !== '42P01' && code !== 'PGRST205') {
                hasRebookTransfer = true;
              }
            } else if (transferEvt) {
              hasRebookTransfer = true;
            }
          } catch {
            hasRebookTransfer = true;
          }
        }

        if (hasRebookTransfer) {
          qrPassToken = null;
          passStatus = 'transferred';
        } else {
          try {
            const { data: passData } = await deps.supabaseAdmin.rpc(
              'issue_booking_pass_for_reservation',
              { p_reservation_id: r.id }
            );
            if (passData?.success && typeof passData.pass_token === 'string') {
              qrPassToken = passData.pass_token;
              passStatus = String(passData.status || 'active');
              if (passData.checked_in_at) {
                checkedInAt = String(passData.checked_in_at);
              }
            }
          } catch {
            // Non-fatal fallback
          }
        }
      }

      const isHoldExpired =
        Boolean(r.hold_expires_at) &&
        Date.parse(String(r.hold_expires_at)) <= nowMs &&
        rawResStatus !== 'confirmed';

      let status: 'pending' | 'processing' | 'confirmed' | 'failed' | 'cancelled' | 'expired' = 'pending';
      if (rawPayStatus === 'failed' || (isPlainObj && evidence.amount_mismatch === true)) {
        status = 'failed';
      } else if (
        rawResStatus === 'cancelled' ||
        rawResStatus === 'declined' ||
        ['cancelled', 'refunded', 'partially_refunded', 'disputed'].includes(rawPayStatus)
      ) {
        status = 'cancelled';
      } else if (rawResStatus === 'expired' || isHoldExpired || (isPlainObj && evidence.late_payment === true)) {
        status = 'expired';
      } else if (verified) {
        status = 'confirmed';
      } else if (rawPayStatus === 'processing' || rawPayStatus === 'requires_action') {
        status = 'processing';
      }

      bookings.push({
        verified,
        status,
        reservation_status: rawResStatus,
        payment_status: rawPayStatus,
        reservation_id: r.id,
        reference_code: r.reference_code,
        customer_name: r.customer_name,
        facility_name: fac.name,
        facility_address: fac.address || '',
        court_name: court.name,
        sport_type: court.sport_type || 'Court Sport',
        booking_date: r.booking_date,
        time_slot_label: r.time_slot_label,
        duration_minutes: Number(r.duration_minutes) || 60,
        currency: r.currency || fac.currency || '₱',
        total_price: reservationPrice,
        court_total: courtTotal,
        rental_total: rentalTotal,
        rental_items: rentalItems,
        confirmed_at: verified && payment?.captured_at ? String(payment.captured_at) : null,
        qr_pass_token: verified ? qrPassToken : null,
        pass_status: verified ? passStatus : null,
        checked_in_at: checkedInAt,
        settlement_verified: verified,
        has_capture_evidence: verified,
      });
    }

    return jsonResponse(
      {
        success: true,
        bookings,
      },
      200
    );
  }

  return jsonResponse({ success: false, error: 'Unsupported recovery action.' }, 400);
}
