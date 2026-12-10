// ==============================================================================
// LockaCourt (AratReserve) — Shared HitPay Idempotent Capture & Reconciliation
// File: supabase/functions/_shared/hitpayReconciliation.ts
//
// Routes ALL HitPay capture confirmations — live webhooks, durable webhook
// retries, and scheduled API reconciliation (when no webhook arrives or the
// customer closes their browser) — through the EXACT SAME idempotent capture
// pipeline (`process_verified_payment_event`) and retry-safe QR pass / email
// delivery path.
//
// Runtime: Compatible with both Supabase Edge Functions (Deno) and Node.js (tsx).
// ==============================================================================

import {
  verifyHitPayCaptureWithApi,
  type HitPayCaptureVerificationResult,
  type HitPayFetchLike,
  type HitPaySandboxConfig,
} from './hitpay.ts';
import {
  sendBookingConfirmationEmailIdempotent,
  type EmailFetchLike,
} from './bookingPassEmail.ts';

export const HITPAY_WEBHOOK_MAX_RETRIES = 5;
export const HITPAY_RECONCILE_MAX_ATTEMPTS = 6;
export const HITPAY_RETRY_BACKOFF_SECONDS = [30, 120, 300, 900, 1800] as const;
export const HITPAY_OUTAGE_GRACE_EXTENSION_MINUTES = 10;
export const HITPAY_WEBHOOK_CLAIM_TTL_MS = 60_000;

export function computeWebhookClaimExpiresIso(
  nowMs: number = Date.now(),
  ttlMs: number = HITPAY_WEBHOOK_CLAIM_TTL_MS
): string {
  return new Date(nowMs + ttlMs).toISOString();
}

export function generateWebhookClaimId(): string {
  return crypto.randomUUID();
}

export interface SupabaseAdminLike {
  from: (table: string) => any;
  rpc: (
    fn: string,
    params?: Record<string, unknown>
  ) => Promise<{ data: any; error: { message?: string; code?: string } | null }>;
}

export async function sha256Hex(input: string): Promise<string> {
  const enc = new TextEncoder();
  const hashBuffer = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function computeNextRetryIso(retryCount: number, nowMs: number = Date.now()): string {
  const idx = Math.max(0, Math.min(HITPAY_RETRY_BACKOFF_SECONDS.length - 1, retryCount));
  const delaySec = HITPAY_RETRY_BACKOFF_SECONDS[idx];
  return new Date(nowMs + delaySec * 1000).toISOString();
}

export type HitPayVerificationSource =
  | 'webhook'
  | 'webhook_retry'
  | 'scheduled_api_reconciliation';

export interface ExecuteIdempotentCaptureParams {
  supabaseAdmin: SupabaseAdminLike;
  env: Record<string, string | undefined>;
  webhookEventId: string;
  providerEventId: string;
  eventType: string;
  checkoutSessionId: string;
  providerPaymentId: string;
  reservationId?: string;
  openPlayRegistrationId?: string;
  verifiedAmount: number;
  verifiedAmountCentavos: number;
  currency: 'PHP';
  referenceNumber: string;
  requestStatus: string;
  paidAt?: string;
  verificationSource: HitPayVerificationSource;
  claimId?: string;
  fetchFn?: HitPayFetchLike;
  emailFetchFn?: EmailFetchLike;
  generateQrPngBase64?: (qrToken: string) => Promise<string | undefined>;
}

/**
 * Issues the opaque QR pass and sends the confirmation email strictly AFTER
 * authoritative committed payment capture & reservation confirmation.
 * Both operations are idempotent and non-fatal so delivery failures never
 * roll back settled financial records.
 */
export async function executePostSettlementPassAndEmail(params: {
  supabaseAdmin: SupabaseAdminLike;
  env: Record<string, string | undefined>;
  reservationId: string;
  capturedAmount: number;
  fetchFn?: HitPayFetchLike;
  emailFetchFn?: EmailFetchLike;
  generateQrPngBase64?: (qrToken: string) => Promise<string | undefined>;
}): Promise<{ passIssued: boolean; emailAttempted: boolean }> {
  try {
    const { data: passResult, error: passErr } = await params.supabaseAdmin.rpc(
      'issue_booking_pass_for_reservation',
      { p_reservation_id: params.reservationId }
    );

    const issuedToken =
      !passErr && passResult?.success === true && typeof passResult?.pass_token === 'string'
        ? passResult.pass_token
        : null;

    if (!issuedToken) {
      return { passIssued: false, emailAttempted: false };
    }

    const { data: fullRes } = await params.supabaseAdmin
      .from('reservations')
      .select(
        'id, facility_id, court_id, reference_code, customer_name, customer_email, booking_date, time_slot_label, duration_minutes, price, currency'
      )
      .eq('id', params.reservationId)
      .maybeSingle();

    const recipientEmail = String(fullRes?.customer_email || '').trim();
    if (!fullRes || !recipientEmail) {
      return { passIssued: true, emailAttempted: false };
    }

    const { data: fac } = await params.supabaseAdmin
      .from('facilities')
      .select('name, address, currency')
      .eq('id', fullRes.facility_id)
      .maybeSingle();

    const { data: court } = await params.supabaseAdmin
      .from('courts')
      .select('name, sport_type')
      .eq('id', fullRes.court_id)
      .maybeSingle();

    const { data: rentalRows } = await params.supabaseAdmin
      .from('reservation_equipment_items')
      .select('name, quantity, line_total')
      .eq('reservation_id', fullRes.id)
      .order('name', { ascending: true });

    const rentalItems = Array.isArray(rentalRows)
      ? rentalRows.map((item: Record<string, unknown>) => ({
          name: String(item.name || 'Equipment Rental'),
          quantity: Number(item.quantity || 0),
          line_total: Number(item.line_total || 0),
        }))
      : [];

    const qrPngBase64 = params.generateQrPngBase64
      ? await params.generateQrPngBase64(issuedToken).catch(() => undefined)
      : undefined;

    await sendBookingConfirmationEmailIdempotent({
      supabaseAdmin: params.supabaseAdmin,
      env: params.env,
      fetchFn: params.emailFetchFn || params.fetchFn || globalThis.fetch,
      data: {
        reservationId: fullRes.id,
        referenceCode: fullRes.reference_code,
        recipientEmail,
        customerName: String(fullRes.customer_name || 'Verified Guest'),
        facilityName: String(fac?.name || 'LockACourt Venue'),
        facilityAddress: String(fac?.address || ''),
        courtName: String(court?.name || 'Court'),
        sportType: String(court?.sport_type || ''),
        bookingDate: String(fullRes.booking_date || ''),
        timeSlotLabel: String(fullRes.time_slot_label || ''),
        durationMinutes: Number(fullRes.duration_minutes) || 60,
        currency: String(fullRes.currency || fac?.currency || '₱'),
        totalPrice: Number(fullRes.price ?? params.capturedAmount),
        rentalItems,
        qrPassToken: issuedToken,
        qrPngBase64,
        appBaseUrl: params.env.APP_BASE_URL,
      },
    });

    return { passIssued: true, emailAttempted: true };
  } catch (postErr: unknown) {
    console.error(
      '[hitpay-reconciliation] Non-fatal post-settlement pass/email warning:',
      postErr instanceof Error ? postErr.message : postErr
    );
    return { passIssued: false, emailAttempted: false };
  }
}

/**
 * Unified idempotent capture execution used by webhooks, webhook retries, and
 * scheduled API reconciliation.
 */
export async function executeIdempotentHitPayCapture(
  params: ExecuteIdempotentCaptureParams
): Promise<{
  ok: boolean;
  claimLost?: boolean;
  data?: Record<string, unknown>;
  error?: { message?: string; code?: string };
}> {
  const idempotencyKey = `wh_proc_hp_${params.providerEventId}_${params.providerPaymentId}`;
  const metadata: Record<string, unknown> = {
    raw_event_type: params.eventType,
    gateway_reverified: true,
    verification_source: params.verificationSource,
    hitpay_request_status: params.requestStatus,
    hitpay_verified_amount: params.verifiedAmount,
    hitpay_verified_amount_centavos: params.verifiedAmountCentavos,
    hitpay_verified_payment_id: params.providerPaymentId,
    reference_number: params.referenceNumber,
  };
  if (params.paidAt) {
    metadata.provider_paid_at = params.paidAt;
  }
  if (params.claimId) {
    metadata.processing_claim_id = params.claimId;
  }

  const { data: processResult, error: processError } = await params.supabaseAdmin.rpc(
    'process_verified_payment_event',
    {
      p_webhook_event_id: params.webhookEventId,
      p_provider_name: 'hitpay',
      p_provider_event_id: params.providerEventId,
      p_provider_payment_id: params.providerPaymentId,
      p_checkout_session_id: params.checkoutSessionId,
      p_captured_amount: params.verifiedAmount,
      p_currency: params.currency,
      p_idempotency_key: idempotencyKey,
      p_metadata: metadata,
    }
  );

  if (processError) {
    const isClaimLost = /Stale webhook processing claim/i.test(String(processError.message || ''));
    return { ok: false, claimLost: isClaimLost, error: processError };
  }

  if (processResult?.claim_lost === true || processResult?.status === 'stale_claim_rejected') {
    return {
      ok: false,
      claimLost: true,
      data: processResult as Record<string, unknown>,
      error: { message: 'Stale webhook processing claim rejected.' },
    };
  }

  // Strictly gate QR pass & confirmation email behind committed confirmation + settlement
  if (processResult?.outcome === 'confirmed_and_settled' && params.reservationId) {
    await executePostSettlementPassAndEmail({
      supabaseAdmin: params.supabaseAdmin,
      env: params.env,
      reservationId: params.reservationId,
      capturedAmount: params.verifiedAmount,
      fetchFn: params.fetchFn,
      emailFetchFn: params.emailFetchFn,
      generateQrPngBase64: params.generateQrPngBase64,
    });
  }

  return { ok: true, data: (processResult as Record<string, unknown>) || { success: true } };
}

/**
 * Updates `provider_webhook_events` failure state with bounded durable retry
 * metadata (next_retry_at, failure_classification, retry_count). When `claimId`
 * is provided, the update is fenced on `processing_state = 'processing'` AND
 * `processing_claim_id = claimId` so an expired worker cannot overwrite a
 * replacement worker's claim or completed result.
 */
export async function recordWebhookInboxFailure(params: {
  supabaseAdmin: SupabaseAdminLike;
  inboxId: string;
  reason: string;
  retryable: boolean;
  priorRetryCount?: number;
  maxRetries?: number;
  checkoutSessionId?: string;
  paymentId?: string;
  claimId?: string;
  nowMs?: number;
}): Promise<{
  exhausted: boolean;
  nextRetryAt: string | null;
  retryCount: number;
  claimLost: boolean;
}> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxRetries = params.maxRetries ?? HITPAY_WEBHOOK_MAX_RETRIES;
  const prior = Math.max(0, Number(params.priorRetryCount ?? 0));
  const nextCount = params.retryable ? prior + 1 : prior;
  const exhausted = params.retryable && nextCount >= maxRetries;
  const nextRetryAt = params.retryable && !exhausted ? computeNextRetryIso(prior, nowMs) : null;

  const richUpdate: Record<string, unknown> = {
    processing_state: 'failed',
    last_error: params.reason,
    updated_at: nowIso,
    last_attempt_at: nowIso,
    processing_claim_id: null,
    processing_claim_expires_at: null,
    failure_classification: params.retryable
      ? exhausted
        ? 'exhausted'
        : 'transient'
      : 'permanent',
    retry_count: nextCount,
    next_retry_at: nextRetryAt,
  };
  if (params.checkoutSessionId) {
    richUpdate.checkout_session_id = params.checkoutSessionId;
  }

  let updateQuery = params.supabaseAdmin
    .from('provider_webhook_events')
    .update(richUpdate)
    .eq('id', params.inboxId);

  if (params.claimId) {
    updateQuery = updateQuery
      .eq('processing_state', 'processing')
      .eq('processing_claim_id', params.claimId);
  }

  const updateRes = await (params.claimId ? updateQuery.select('id') : updateQuery);

  if (updateRes?.error && /column .* does not exist/i.test(String(updateRes.error.message || ''))) {
    await params.supabaseAdmin
      .from('provider_webhook_events')
      .update({
        processing_state: 'failed',
        last_error: params.reason,
        updated_at: nowIso,
      })
      .eq('id', params.inboxId);
  } else if (
    params.claimId &&
    !updateRes?.error &&
    Array.isArray(updateRes?.data) &&
    updateRes.data.length === 0
  ) {
    // Another worker reclaimed or finished this event — do not open review cases or claim ownership
    return { exhausted: false, nextRetryAt: null, retryCount: prior, claimLost: true };
  }

  if (exhausted && params.paymentId) {
    try {
      await params.supabaseAdmin.rpc('record_payment_reconciliation_outcome', {
        p_payment_id: params.paymentId,
        p_status: 'unresolved',
        p_error: params.reason,
        p_extend_grace_minutes: 0,
        p_open_review_case: 'webhook_retry_exhausted',
        p_case_summary: `Verified HitPay webhook exhausted ${maxRetries} retries: ${params.reason}`,
      });
    } catch {
      // Non-fatal in minimal test environments
    }
  }

  return { exhausted, nextRetryAt, retryCount: nextCount, claimLost: false };
}

/**
 * Inserts or retrieves an immutable `provider_webhook_events` evidence row for
 * captures verified via authenticated HitPay API reconciliation when no webhook
 * was delivered (e.g. dropped webhook + closed browser).
 * Strips customer PII, lookup tokens, and secrets before persisting.
 */
export async function ensureApiReconciliationEvidenceRow(params: {
  supabaseAdmin: SupabaseAdminLike;
  verified: HitPayCaptureVerificationResult;
}): Promise<{ ok: boolean; inboxId?: string; providerEventId?: string; error?: string }> {
  const checkoutSessionId = params.verified.checkoutSessionId;
  const providerPaymentId = params.verified.providerPaymentId;
  if (
    !checkoutSessionId ||
    !providerPaymentId ||
    params.verified.verifiedAmount === undefined ||
    params.verified.verifiedAmountCentavos === undefined ||
    !params.verified.referenceNumber
  ) {
    return { ok: false, error: 'Incomplete verified capture snapshot for evidence row.' };
  }

  const providerEventId = `hp_reconcile_${checkoutSessionId}_${providerPaymentId}`;
  const sanitizedPayload: Record<string, unknown> = {
    id: checkoutSessionId,
    payment_request_id: checkoutSessionId,
    payment_id: providerPaymentId,
    status: 'completed',
    amount: (params.verified.verifiedAmountCentavos / 100).toFixed(2),
    currency: 'PHP',
    reference_number: params.verified.referenceNumber,
    source: 'scheduled_api_reconciliation',
    reconciled_at: new Date().toISOString(),
    ...(params.verified.paidAt ? { paid_at: params.verified.paidAt } : {}),
  };

  const payloadHash = await sha256Hex(
    JSON.stringify({
      id: sanitizedPayload.id,
      payment_id: sanitizedPayload.payment_id,
      status: sanitizedPayload.status,
      amount: sanitizedPayload.amount,
      currency: sanitizedPayload.currency,
      reference_number: sanitizedPayload.reference_number,
    })
  );

  const { data: inserted, error: insertErr } = await params.supabaseAdmin
    .from('provider_webhook_events')
    .insert({
      provider_name: 'hitpay',
      provider_event_id: providerEventId,
      event_type: 'payment_request.completed',
      signature_verification_status: 'verified',
      signature_header: 'reconciled_via_authenticated_hitpay_api',
      payload_hash: payloadHash,
      processing_state: 'pending',
      checkout_session_id: checkoutSessionId,
      last_error: null,
      payload: sanitizedPayload,
    })
    .select('id')
    .single();

  if (!insertErr && inserted?.id) {
    return { ok: true, inboxId: inserted.id, providerEventId };
  }

  if (insertErr?.code === '23505') {
    const { data: existing, error: fetchErr } = await params.supabaseAdmin
      .from('provider_webhook_events')
      .select('id')
      .eq('provider_name', 'hitpay')
      .eq('provider_event_id', providerEventId)
      .single();

    if (!fetchErr && existing?.id) {
      return { ok: true, inboxId: existing.id, providerEventId };
    }
  }

  return {
    ok: false,
    error: insertErr?.message || 'Failed to persist reconciliation evidence row.',
  };
}

export interface UnresolvedPaymentCandidate {
  id: string;
  reservation_id?: string | null;
  open_play_registration_id?: string | null;
  checkout_session_id: string;
  provider_payment_id?: string | null;
  expected_amount: number | string;
  currency?: string | null;
  reconciliation_attempts?: number | null;
  reference_code: string;
  hold_expires_at?: string | null;
  reservation_status?: string | null;
}

export interface ReconcilePaymentOutcome {
  paymentId: string;
  checkoutSessionId: string;
  action:
    | 'captured'
    | 'confirmed_unpaid'
    | 'still_pending'
    | 'transient_deferred'
    | 'unresolved_flagged'
    | 'error';
  rpcOutcome?: string;
  error?: string;
}

/**
 * Reconciles a single bound HitPay payment by calling the HitPay Sandbox API
 * OUTSIDE any database transaction, then executing the atomic DB RPC to either
 * settle capture, confirm unpaid (eligible for expiry), or extend bounded grace /
 * open a single operator review case.
 */
export async function reconcileSingleHitPayPayment(params: {
  payment: UnresolvedPaymentCandidate;
  supabaseAdmin: SupabaseAdminLike;
  config: HitPaySandboxConfig;
  env: Record<string, string | undefined>;
  fetchFn?: HitPayFetchLike;
  emailFetchFn?: EmailFetchLike;
  generateQrPngBase64?: (qrToken: string) => Promise<string | undefined>;
  retryDelaysMs?: number[];
  maxAttempts?: number;
  nowMs?: number;
}): Promise<ReconcilePaymentOutcome> {
  const { payment, supabaseAdmin, config, env } = params;
  const fetchFn = params.fetchFn || globalThis.fetch;
  const nowMs = params.nowMs ?? Date.now();
  const maxAttempts = params.maxAttempts ?? HITPAY_RECONCILE_MAX_ATTEMPTS;
  const priorAttempts = Math.max(0, Number(payment.reconciliation_attempts ?? 0));
  const nextAttempts = priorAttempts + 1;

  // Step 1: Network lookup strictly OUTSIDE any DB transaction
  const verified = await verifyHitPayCaptureWithApi(
    {
      checkoutSessionId: payment.checkout_session_id,
      webhookPaymentId: payment.provider_payment_id || undefined,
      eventType: 'payment_request.completed',
      retryDelaysMs: params.retryDelaysMs ?? [250, 600],
      isScheduledReconciliation: true,
    },
    config,
    fetchFn
  );

  // Step 2: Apply authoritative outcome atomically in DB
  if (verified.classification === 'verified_captured') {
    if (verified.referenceNumber !== String(payment.reference_code || '').trim()) {
      const targetLabel = payment.open_play_registration_id
        ? 'open play registration'
        : 'reservation';
      const reason = `Reference mismatch during reconciliation: HitPay ("${verified.referenceNumber}") vs ${targetLabel} ("${payment.reference_code}").`;
      await supabaseAdmin.rpc('record_payment_reconciliation_outcome', {
        p_payment_id: payment.id,
        p_status: 'unresolved',
        p_error: reason,
        p_extend_grace_minutes: 0,
        p_open_review_case: 'unresolved_reconciliation',
        p_case_summary: reason,
      });
      return {
        paymentId: payment.id,
        checkoutSessionId: payment.checkout_session_id,
        action: 'unresolved_flagged',
        error: reason,
      };
    }

    const evidence = await ensureApiReconciliationEvidenceRow({
      supabaseAdmin,
      verified,
    });
    if (!evidence.ok || !evidence.inboxId || !evidence.providerEventId) {
      return {
        paymentId: payment.id,
        checkoutSessionId: payment.checkout_session_id,
        action: 'error',
        error: evidence.error || 'Unable to store reconciliation evidence.',
      };
    }

    const captureRes = await executeIdempotentHitPayCapture({
      supabaseAdmin,
      env,
      webhookEventId: evidence.inboxId,
      providerEventId: evidence.providerEventId,
      eventType: 'payment_request.completed',
      checkoutSessionId: verified.checkoutSessionId!,
      providerPaymentId: verified.providerPaymentId!,
      reservationId: payment.reservation_id ?? undefined,
      openPlayRegistrationId: payment.open_play_registration_id ?? undefined,
      verifiedAmount: verified.verifiedAmount!,
      verifiedAmountCentavos: verified.verifiedAmountCentavos!,
      currency: 'PHP',
      referenceNumber: verified.referenceNumber!,
      requestStatus: verified.requestStatus || 'completed',
      paidAt: verified.paidAt,
      verificationSource: 'scheduled_api_reconciliation',
      fetchFn,
      emailFetchFn: params.emailFetchFn,
      generateQrPngBase64: params.generateQrPngBase64,
    });

    if (!captureRes.ok) {
      await recordWebhookInboxFailure({
        supabaseAdmin,
        inboxId: evidence.inboxId,
        reason: captureRes.error?.message || 'Reconciliation capture RPC failed.',
        retryable: true,
        checkoutSessionId: payment.checkout_session_id,
        paymentId: payment.id,
        nowMs,
      });
      return {
        paymentId: payment.id,
        checkoutSessionId: payment.checkout_session_id,
        action: 'error',
        error: captureRes.error?.message || 'Reconciliation capture RPC failed.',
      };
    }

    return {
      paymentId: payment.id,
      checkoutSessionId: payment.checkout_session_id,
      action: 'captured',
      rpcOutcome: String(captureRes.data?.outcome || captureRes.data?.status || 'captured'),
    };
  }

  if (verified.classification === 'terminal_unpaid') {
    await supabaseAdmin.rpc('record_payment_reconciliation_outcome', {
      p_payment_id: payment.id,
      p_status: 'confirmed_unpaid',
      p_error: verified.error || 'Provider reports terminal unpaid status.',
      p_extend_grace_minutes: 0,
      p_open_review_case: null,
      p_case_summary: null,
    });
    return {
      paymentId: payment.id,
      checkoutSessionId: payment.checkout_session_id,
      action: 'confirmed_unpaid',
    };
  }

  if (verified.classification === 'still_pending') {
    const holdDeadlineMs = payment.hold_expires_at ? Date.parse(payment.hold_expires_at) : NaN;
    const isPastHold = Number.isFinite(holdDeadlineMs) && holdDeadlineMs <= nowMs;
    const reachedMax = isPastHold && nextAttempts >= maxAttempts;

    // If hold has already expired and HitPay still reports plain 'pending' (not completed),
    // mark confirmed_unpaid after checking so the slot can release cleanly instead of holding forever;
    // any future late payment is still handled safely via Account 2030 refund liability.
    await supabaseAdmin.rpc('record_payment_reconciliation_outcome', {
      p_payment_id: payment.id,
      p_status: reachedMax ? 'confirmed_unpaid' : 'pending_check',
      p_error: verified.error || 'HitPay payment request still pending.',
      p_extend_grace_minutes: 0,
      p_open_review_case: null,
      p_case_summary: null,
    });
    return {
      paymentId: payment.id,
      checkoutSessionId: payment.checkout_session_id,
      action: reachedMax ? 'confirmed_unpaid' : 'still_pending',
    };
  }

  if (verified.classification === 'transient_error') {
    const exhausted = nextAttempts >= maxAttempts;
    await supabaseAdmin.rpc('record_payment_reconciliation_outcome', {
      p_payment_id: payment.id,
      p_status: exhausted ? 'unresolved' : 'transient_error',
      p_error: verified.error || 'HitPay API transient outage during reconciliation.',
      // Bounded outage grace extension (SQL caps maximum total grace at 30 minutes past hold_expires_at)
      p_extend_grace_minutes: exhausted ? 0 : HITPAY_OUTAGE_GRACE_EXTENSION_MINUTES,
      p_open_review_case: exhausted ? 'unresolved_reconciliation' : null,
      p_case_summary: exhausted
        ? `HitPay reconciliation exhausted ${maxAttempts} attempts due to provider errors: ${verified.error || 'unknown'}`
        : null,
    });
    return {
      paymentId: payment.id,
      checkoutSessionId: payment.checkout_session_id,
      action: exhausted ? 'unresolved_flagged' : 'transient_deferred',
      error: verified.error,
    };
  }

  // mismatch_or_ambiguous (e.g. completed request with null amount from HitPay API)
  const shouldFlag = !verified.retryable || nextAttempts >= maxAttempts;
  await supabaseAdmin.rpc('record_payment_reconciliation_outcome', {
    p_payment_id: payment.id,
    p_status: shouldFlag ? 'unresolved' : 'transient_error',
    p_error: verified.error || 'Ambiguous or incomplete HitPay API evidence.',
    p_extend_grace_minutes: shouldFlag ? 0 : HITPAY_OUTAGE_GRACE_EXTENSION_MINUTES,
    p_open_review_case: shouldFlag ? 'unresolved_reconciliation' : null,
    p_case_summary: shouldFlag
      ? `Unresolved HitPay evidence for ${payment.reference_code}: ${verified.error || 'incomplete API response'}`
      : null,
  });
  return {
    paymentId: payment.id,
    checkoutSessionId: payment.checkout_session_id,
    action: shouldFlag ? 'unresolved_flagged' : 'transient_deferred',
    error: verified.error,
  };
}
