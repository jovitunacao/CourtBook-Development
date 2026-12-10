// ==============================================================================
// LockaCourt (AratReserve) — HitPay Sandbox Webhook Handler
// File: supabase/functions/hitpay-webhook/handler.ts
//
// Security & Verification Pipeline:
//   1. Checks Stage 2 sandbox configuration (fails closed with 503 if unconfigured)
//   2. Reads exact raw request body (rejects legacy form-urlencoded callbacks)
//   3. Verifies Hitpay-Signature HMAC-SHA256 hex digest over rawBody BEFORE any
//      JSON parsing or provider_webhook_events insert/update/dedup lookup
//   4. Enforces Stage 2 sandbox isolation (rejects live env/flags/URLs/payloads)
//   5. Stores verified event in append-only provider_webhook_events inbox with
//      duplicate payload_hash conflict detection, lease management & durable retry state
//   6. Authoritatively re-queries GET /v1/payment-requests/{id} (+ GET /v1/charges/{id}
//      fallback) or GET /v1/refund/{id} on HitPay Sandbox and compares ALL money
//      strictly in exact integer centavos BEFORE ledger settlement
// ==============================================================================

import {
  amountsEqualCentavos,
  assertHitPayPhpCurrency,
  assertHitPaySandboxPayload,
  centavosToDecimalAmount,
  getHitPayRefundStatus,
  isHitPaySandboxConfigured,
  normalizeHitPayWebhook,
  parseHitPayAmountToCentavos,
  resolveHitPaySandboxConfig,
  verifyHitPayCaptureWithApi,
  verifyHitPayWebhookSignatureAsync,
  HitPayConfigError,
  type HitPayFetchLike,
} from '../_shared/hitpay.ts';
import {
  computeWebhookClaimExpiresIso,
  executeIdempotentHitPayCapture,
  generateWebhookClaimId,
  recordWebhookInboxFailure,
  sha256Hex,
  HITPAY_WEBHOOK_CLAIM_TTL_MS,
  HITPAY_WEBHOOK_MAX_RETRIES,
  type HitPayVerificationSource,
} from '../_shared/hitpayReconciliation.ts';
import { type EmailFetchLike } from '../_shared/bookingPassEmail.ts';

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, hitpay-signature, hitpay-event-type, hitpay-event-object',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export interface HitPayWebhookDeps {
  supabaseAdmin: {
    from: (table: string) => any;
    rpc: (
      fn: string,
      params?: Record<string, unknown>
    ) => Promise<{ data: any; error: { message?: string; code?: string } | null }>;
  };
  env: Record<string, string | undefined>;
  fetchFn?: HitPayFetchLike;
  emailFetchFn?: EmailFetchLike;
  generateQrPngBase64?: (qrToken: string) => Promise<string | undefined>;
  retryDelaysMs?: number[];
  nowMs?: number;
  nowMsFn?: () => number;
}

const DEFAULT_REVERIFY_RETRY_DELAYS_MS = [400, 800, 1500];

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

export interface ProcessStoredWebhookResult {
  httpStatus: number;
  body: Record<string, unknown>;
  retryable: boolean;
  exhausted?: boolean;
  claimLost?: boolean;
}

/**
 * Processes an already HMAC-verified `provider_webhook_events` row through the
 * unified verification & idempotent settlement pipeline. Used by BOTH live
 * webhook delivery and the durable webhook retry worker (`reconcile-hitpay-payments`).
 */
export async function processVerifiedHitPayInboxEvent(params: {
  inboxId: string;
  parsedPayload: Record<string, unknown>;
  headerEventType?: string;
  headerEventObject?: string;
  storedEventType?: string;
  storedProviderEventId?: string;
  priorRetryCount?: number;
  maxRetries?: number;
  claimId?: string;
  verificationSource: HitPayVerificationSource;
  config: ReturnType<typeof resolveHitPaySandboxConfig>;
  deps: HitPayWebhookDeps;
}): Promise<ProcessStoredWebhookResult> {
  const { deps, config, parsedPayload, inboxId, claimId } = params;
  const env = deps.env || {};
  const fetchFn = deps.fetchFn || globalThis.fetch;
  const getNowMs = () => (deps.nowMsFn ? deps.nowMsFn() : deps.nowMs ?? Date.now());
  const maxRetries = params.maxRetries ?? HITPAY_WEBHOOK_MAX_RETRIES;
  const priorRetryCount = params.priorRetryCount ?? 0;

  const normalized = normalizeHitPayWebhook(parsedPayload, {
    eventType: params.headerEventType || params.storedEventType || '',
    eventObject: params.headerEventObject || '',
  });
  const providerEventId =
    params.storedProviderEventId || normalized.providerEventId || `hp_gen_${crypto.randomUUID()}`;
  const eventType = params.storedEventType || normalized.eventType || 'unknown';

  const failInbox = async (
    reason: string,
    httpStatus: number,
    options?: {
      code?: string;
      retryable?: boolean;
      checkoutSessionId?: string;
      paymentId?: string;
    }
  ): Promise<ProcessStoredWebhookResult> => {
    const retryable = Boolean(options?.retryable);
    let exhausted = false;
    let claimLost = false;
    if (inboxId) {
      const rec = await recordWebhookInboxFailure({
        supabaseAdmin: deps.supabaseAdmin,
        inboxId,
        reason,
        retryable,
        priorRetryCount,
        maxRetries,
        checkoutSessionId: options?.checkoutSessionId || normalized.checkoutSessionId,
        paymentId: options?.paymentId,
        claimId,
        nowMs: getNowMs(),
      });
      exhausted = rec.exhausted;
      claimLost = rec.claimLost;
    }
    if (claimLost) {
      return {
        httpStatus: 409,
        body: {
          success: false,
          status: 'stale_claim_rejected',
          claim_lost: true,
          error: 'Webhook processing claim expired and was superseded by another worker.',
        },
        retryable: false,
        claimLost: true,
      };
    }
    const body: Record<string, unknown> = options?.code
      ? { success: false, code: options.code, error: reason }
      : { success: false, error: reason };
    if (retryable) {
      body.retryable = !exhausted;
    }
    return { httpStatus, body, retryable: retryable && !exhausted, exhausted };
  };

  // Enforce sandbox-only payload isolation (reject live mode payloads in Stage 2)
  const sandboxCheck = assertHitPaySandboxPayload(parsedPayload);
  if (!sandboxCheck.valid) {
    return failInbox(sandboxCheck.error || 'Non-sandbox webhook event rejected.', 400);
  }

  // Capture Events
  if (normalized.status === 'paid') {
    if (eventType !== 'payment_request.completed' && eventType !== 'charge.created') {
      return failInbox(`Unsupported HitPay capture event type "${eventType}".`, 400);
    }

    const webhookCurrencyRaw = (normalized.currency || '').trim().toUpperCase();
    if (webhookCurrencyRaw) {
      try {
        assertHitPayPhpCurrency(webhookCurrencyRaw);
      } catch (currErr: unknown) {
        return failInbox(
          currErr instanceof Error ? currErr.message : 'Unsupported currency.',
          400
        );
      }
    }

    const retryDelays = Array.isArray(deps.retryDelaysMs)
      ? deps.retryDelaysMs
      : DEFAULT_REVERIFY_RETRY_DELAYS_MS;

    // Network call strictly outside any DB transaction
    const verified = await verifyHitPayCaptureWithApi(
      {
        checkoutSessionId: normalized.checkoutSessionId,
        webhookPaymentId: normalized.providerPaymentId,
        webhookAmountCentavos: normalized.capturedAmountCentavos,
        webhookReferenceNumber: normalized.referenceNumber,
        eventType,
        retryDelaysMs: retryDelays,
        isScheduledReconciliation: params.verificationSource === 'webhook_retry',
      },
      config,
      fetchFn
    );

    if (verified.classification !== 'verified_captured') {
      // Try best-effort lookup of paymentId only if we might exhaust retries and need an operator review case
      let linkedPaymentId: string | undefined;
      if (verified.retryable && priorRetryCount + 1 >= maxRetries && verified.checkoutSessionId) {
        const { data: payRow } = await deps.supabaseAdmin
          .from('payments')
          .select('id')
          .eq('provider_name', 'hitpay')
          .eq('checkout_session_id', verified.checkoutSessionId)
          .maybeSingle();
        linkedPaymentId = payRow?.id;
      }

      return failInbox(
        verified.error || 'Unable to verify HitPay capture with authoritative API.',
        verified.httpStatus,
        {
          code: verified.code,
          retryable: verified.retryable,
          checkoutSessionId: verified.checkoutSessionId,
          paymentId: linkedPaymentId,
        }
      );
    }

    const checkoutSessionId = verified.checkoutSessionId!;
    const providerPaymentId = verified.providerPaymentId!;
    const verifiedAmount = verified.verifiedAmount!;
    const verifiedAmountCentavos = verified.verifiedAmountCentavos!;
    const remoteRef = verified.referenceNumber!;

    // Verify provider reference matches stored reservation reference_code or Open Play confirmation_code BEFORE settlement
    const { data: storedPayment, error: payLookupErr } = await deps.supabaseAdmin
      .from('payments')
      .select('id, reservation_id, open_play_registration_id, provider_name, checkout_session_id')
      .eq('provider_name', 'hitpay')
      .eq('checkout_session_id', checkoutSessionId)
      .maybeSingle();

    if (payLookupErr || !storedPayment) {
      return failInbox('Associated HitPay payment record not found for capture webhook.', 400, {
        retryable: Boolean(payLookupErr),
        checkoutSessionId,
      });
    }

    if (storedPayment.reservation_id) {
      const { data: storedReservation, error: resLookupErr } = await deps.supabaseAdmin
        .from('reservations')
        .select('id, reference_code')
        .eq('id', storedPayment.reservation_id)
        .maybeSingle();

      if (resLookupErr || !storedReservation) {
        return failInbox('Associated reservation record not found for HitPay capture webhook.', 400, {
          retryable: Boolean(resLookupErr),
          checkoutSessionId,
          paymentId: storedPayment.id,
        });
      }

      if (String(storedReservation.reference_code || '').trim() !== remoteRef) {
        return failInbox(
          `Booking reference mismatch: HitPay reference_number ("${remoteRef}") does not match stored booking reference_code ("${storedReservation.reference_code}").`,
          400,
          {
            code: 'reference_mismatch',
            retryable: false,
            checkoutSessionId,
            paymentId: storedPayment.id,
          }
        );
      }
    } else if (storedPayment.open_play_registration_id) {
      const { data: storedOpReg, error: opLookupErr } = await deps.supabaseAdmin
        .from('open_play_registrations')
        .select('id, confirmation_code')
        .eq('id', storedPayment.open_play_registration_id)
        .maybeSingle();

      if (opLookupErr || !storedOpReg) {
        return failInbox(
          'Associated Open Play registration record not found for HitPay capture webhook.',
          400,
          {
            retryable: Boolean(opLookupErr),
            checkoutSessionId,
            paymentId: storedPayment.id,
          }
        );
      }

      if (String(storedOpReg.confirmation_code || '').trim() !== remoteRef) {
        return failInbox(
          `Booking reference mismatch: HitPay reference_number ("${remoteRef}") does not match stored Open Play confirmation_code ("${storedOpReg.confirmation_code}").`,
          400,
          {
            code: 'reference_mismatch',
            retryable: false,
            checkoutSessionId,
            paymentId: storedPayment.id,
          }
        );
      }
    } else {
      return failInbox(
        'Associated HitPay payment record lacks a reservation or Open Play registration target.',
        400,
        {
          retryable: false,
          checkoutSessionId,
          paymentId: storedPayment.id,
        }
      );
    }

    const captureRes = await executeIdempotentHitPayCapture({
      supabaseAdmin: deps.supabaseAdmin,
      env,
      webhookEventId: inboxId,
      providerEventId,
      eventType,
      checkoutSessionId,
      providerPaymentId,
      reservationId: storedPayment.reservation_id ?? undefined,
      openPlayRegistrationId: storedPayment.open_play_registration_id ?? undefined,
      verifiedAmount,
      verifiedAmountCentavos,
      currency: 'PHP',
      referenceNumber: remoteRef,
      requestStatus: verified.requestStatus || 'completed',
      paidAt: verified.paidAt,
      verificationSource: params.verificationSource,
      claimId,
      fetchFn,
      emailFetchFn: deps.emailFetchFn,
      generateQrPngBase64: deps.generateQrPngBase64,
    });

    if (captureRes.claimLost) {
      return {
        httpStatus: 409,
        body: {
          success: false,
          status: 'stale_claim_rejected',
          claim_lost: true,
          error: 'Webhook processing claim expired and was superseded by another worker.',
        },
        retryable: false,
        claimLost: true,
      };
    }

    if (!captureRes.ok) {
      const msg = captureRes.error?.message || 'Unable to reconcile HitPay payment capture event.';
      console.error('[hitpay-webhook] process_verified_payment_event error:', msg);
      const isClientMismatch =
        msg.includes('not found') ||
        msg.includes('mismatch') ||
        msg.includes('Unsupported') ||
        msg.includes('tampering');

      const failRec = await recordWebhookInboxFailure({
        supabaseAdmin: deps.supabaseAdmin,
        inboxId,
        reason: msg,
        retryable: !isClientMismatch,
        priorRetryCount,
        maxRetries,
        checkoutSessionId,
        paymentId: storedPayment.id,
        claimId,
        nowMs: getNowMs(),
      });

      if (failRec.claimLost) {
        return {
          httpStatus: 409,
          body: {
            success: false,
            status: 'stale_claim_rejected',
            claim_lost: true,
            error: 'Webhook processing claim expired and was superseded by another worker.',
          },
          retryable: false,
          claimLost: true,
        };
      }

      return {
        httpStatus: isClientMismatch ? 400 : 500,
        body: { success: false, error: 'Unable to reconcile HitPay payment capture event.' },
        retryable: !isClientMismatch,
      };
    }

    return {
      httpStatus: 200,
      body: captureRes.data || { success: true },
      retryable: false,
    };
  }

  // Refund Webhook Events (safe repeated partial & final refunds, strict integer centavos)
  if (normalized.status === 'refunded') {
    const providerRefundId = (normalized.refundId || '').trim();
    const explicitPayloadPaymentId = String(
      parsedPayload.payment_id ||
        parsedPayload.charge_id ||
        parsedPayload.provider_payment_id ||
        ''
    ).trim();
    const webhookCurrency = String(parsedPayload.currency || '').trim().toUpperCase();

    if (!providerRefundId) {
      return failInbox(
        'Ambiguous HitPay refund webhook: missing distinct refund_id. Ambiguous refund payloads are quarantined without posting ledger entries.',
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    if (!explicitPayloadPaymentId) {
      return failInbox(
        'Missing payment linkage in HitPay refund webhook: payment_id or charge_id matching the captured payment is required.',
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    if (providerRefundId === explicitPayloadPaymentId) {
      return failInbox(
        'Ambiguous HitPay refund webhook: refund_id cannot equal original charge/payment_id.',
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    if (webhookCurrency !== 'PHP') {
      return failInbox(
        `Missing or non-PHP HitPay refund webhook currency "${webhookCurrency || 'missing'}". Explicit PHP currency is required.`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    const valRefundedAmountCentavos = parseHitPayAmountToCentavos(parsedPayload.refunded_amount);
    const valAmountRefundedCentavos = parseHitPayAmountToCentavos(parsedPayload.amount_refunded);
    if (
      valRefundedAmountCentavos !== null &&
      valAmountRefundedCentavos !== null &&
      !amountsEqualCentavos(valRefundedAmountCentavos, valAmountRefundedCentavos)
    ) {
      return failInbox(
        `Ambiguous HitPay refund payload: refunded_amount (${centavosToDecimalAmount(valRefundedAmountCentavos)}) disagrees with amount_refunded (${centavosToDecimalAmount(valAmountRefundedCentavos)}).`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    type RefundPaymentRow = {
      id: string;
      provider_payment_id?: string | null;
      checkout_session_id?: string | null;
      status?: string | null;
      captured_amount?: number | string | null;
      refunded_amount?: number | string | null;
      currency?: string | null;
      verified_capture_evidence?: Record<string, unknown> | null;
    };

    const { data: byPay } = await deps.supabaseAdmin
      .from('payments')
      .select(
        'id, provider_payment_id, checkout_session_id, status, captured_amount, refunded_amount, currency, verified_capture_evidence'
      )
      .eq('provider_name', 'hitpay')
      .eq('provider_payment_id', explicitPayloadPaymentId)
      .maybeSingle();

    const paymentRecord: RefundPaymentRow | null = byPay || null;

    if (!paymentRecord) {
      if (normalized.checkoutSessionId) {
        const { data: bySess } = await deps.supabaseAdmin
          .from('payments')
          .select('id, provider_payment_id')
          .eq('provider_name', 'hitpay')
          .eq('checkout_session_id', normalized.checkoutSessionId)
          .maybeSingle();

        if (bySess) {
          return failInbox(
            `Mismatched HitPay refund linkage: webhook payment_id "${explicitPayloadPaymentId}" does not match original captured payment "${bySess.provider_payment_id || 'none'}".`,
            422,
            { code: 'ambiguous_refund_event' }
          );
        }
      }

      return failInbox('Associated HitPay payment record not found for refund webhook.', 404);
    }

    const storedPaymentId = String(paymentRecord.provider_payment_id || '').trim();
    if (!storedPaymentId || storedPaymentId !== explicitPayloadPaymentId) {
      return failInbox(
        `Mismatched HitPay refund linkage: webhook payment_id "${explicitPayloadPaymentId}" does not match original captured payment "${storedPaymentId || 'missing'}".`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    if (
      normalized.checkoutSessionId &&
      paymentRecord.checkout_session_id &&
      normalized.checkoutSessionId !== paymentRecord.checkout_session_id
    ) {
      return failInbox(
        `Mismatched HitPay refund linkage: payment_request_id "${normalized.checkoutSessionId}" does not match stored checkout_session_id "${paymentRecord.checkout_session_id}".`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    if (String(paymentRecord.currency || '').trim().toUpperCase() !== 'PHP') {
      return failInbox(
        `Stored payment currency "${paymentRecord.currency || 'missing'}" is not PHP.`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    if (providerRefundId === storedPaymentId) {
      return failInbox(
        'Ambiguous HitPay refund webhook: refund_id matches stored charge ID.',
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    const existingEvidence =
      paymentRecord.verified_capture_evidence &&
      typeof paymentRecord.verified_capture_evidence === 'object'
        ? paymentRecord.verified_capture_evidence
        : {};
    const existingRefundEntry = existingEvidence[`refund_${providerRefundId}`] as
      | Record<string, unknown>
      | undefined;

    if (existingRefundEntry) {
      if (inboxId) {
        let dupUpd = deps.supabaseAdmin
          .from('provider_webhook_events')
          .update({
            processing_state: 'ignored_duplicate',
            processing_claim_id: null,
            processing_claim_expires_at: null,
            processed_at: new Date(getNowMs()).toISOString(),
            last_error: null,
          })
          .eq('id', inboxId);
        if (claimId) {
          dupUpd = dupUpd.eq('processing_state', 'processing').eq('processing_claim_id', claimId);
        }
        await dupUpd;
      }

      return {
        httpStatus: 200,
        retryable: false,
        body: {
          success: true,
          status: 'already_refunded',
          idempotent_replayed: true,
          payment_id: paymentRecord.id,
          provider_refund_id: providerRefundId,
          total_refunded: Number(paymentRecord.refunded_amount || 0),
        },
      };
    }

    const refundRecheck = await getHitPayRefundStatus(providerRefundId, config, fetchFn);
    if (!refundRecheck.ok || !refundRecheck.data) {
      const isTransient = refundRecheck.statusCode === 429 || refundRecheck.statusCode >= 500;
      return failInbox(
        refundRecheck.error || 'Unable to verify refund record via HitPay sandbox API.',
        502,
        { retryable: isTransient, paymentId: paymentRecord.id }
      );
    }

    const remoteRefund = refundRecheck.data;
    if (String(remoteRefund.id || '').trim() !== providerRefundId) {
      return failInbox(
        'Ambiguous HitPay refund verification: remote refund ID mismatch.',
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    const remoteRefundStatus = String(remoteRefund.status || '').trim().toLowerCase();
    if (!['succeeded', 'completed', 'refunded'].includes(remoteRefundStatus)) {
      return failInbox(
        `Authoritative HitPay refund status is "${remoteRefundStatus || 'missing'}", expected succeeded/refunded.`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    const remoteRefundCurrency = String(remoteRefund.currency || '').trim().toUpperCase();
    if (remoteRefundCurrency !== 'PHP') {
      return failInbox(
        `Authoritative HitPay refund API missing or non-PHP currency "${remoteRefundCurrency || 'missing'}".`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    const remoteChargeId = String(
      remoteRefund.payment_id ||
        remoteRefund.charge_id ||
        (remoteRefund as Record<string, unknown>).provider_payment_id ||
        ''
    ).trim();
    if (!remoteChargeId) {
      return failInbox(
        'Missing payment linkage in HitPay refund API response: payment_id/charge_id is required.',
        422,
        { code: 'ambiguous_refund_event' }
      );
    }
    if (remoteChargeId !== storedPaymentId) {
      return failInbox(
        `Ambiguous HitPay refund linkage: refund belongs to payment "${remoteChargeId}", expected "${storedPaymentId}".`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    const verifiedIncrementalCentavos = parseHitPayAmountToCentavos(
      remoteRefund.amount_refunded ?? remoteRefund.refunded_amount ?? remoteRefund.amount
    );
    if (verifiedIncrementalCentavos === null || verifiedIncrementalCentavos <= 0) {
      return failInbox(
        'Authoritative HitPay refund API missing positive refund amount.',
        422,
        { code: 'ambiguous_refund_event' }
      );
    }
    const verifiedIncrementalAmount = centavosToDecimalAmount(verifiedIncrementalCentavos);

    const priorRefundedRaw = Number(paymentRecord.refunded_amount || 0);
    const priorRefundedCentavos =
      priorRefundedRaw > 0
        ? parseHitPayAmountToCentavos(paymentRecord.refunded_amount) ??
          Math.round(priorRefundedRaw * 100)
        : 0;
    const expectedCumulativeCentavos = priorRefundedCentavos + verifiedIncrementalCentavos;
    const expectedCumulative = centavosToDecimalAmount(expectedCumulativeCentavos);

    const explicitIncrementalCentavos = parseHitPayAmountToCentavos(parsedPayload.refund_amount);
    const chargeRefundFieldCentavos = valAmountRefundedCentavos ?? valRefundedAmountCentavos;
    const payloadAmountFieldCentavos = parseHitPayAmountToCentavos(parsedPayload.amount);

    if (
      explicitIncrementalCentavos !== null &&
      !amountsEqualCentavos(explicitIncrementalCentavos, verifiedIncrementalCentavos)
    ) {
      return failInbox(
        `Ambiguous HitPay refund payload: refund_amount (${centavosToDecimalAmount(explicitIncrementalCentavos)}) disagrees with HitPay API (${verifiedIncrementalAmount}).`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    if (chargeRefundFieldCentavos !== null) {
      const matchesIncremental = amountsEqualCentavos(
        chargeRefundFieldCentavos,
        verifiedIncrementalCentavos
      );
      const matchesCumulative =
        explicitIncrementalCentavos === null &&
        amountsEqualCentavos(chargeRefundFieldCentavos, expectedCumulativeCentavos);

      if (!matchesIncremental && !matchesCumulative) {
        return failInbox(
          `Ambiguous HitPay refund payload: webhook refund field (${centavosToDecimalAmount(chargeRefundFieldCentavos)}) matches neither incremental (${verifiedIncrementalAmount}) nor cumulative (${expectedCumulative}).`,
          422,
          { code: 'ambiguous_refund_event' }
        );
      }
    } else if (explicitIncrementalCentavos === null) {
      if (
        payloadAmountFieldCentavos === null ||
        !amountsEqualCentavos(payloadAmountFieldCentavos, verifiedIncrementalCentavos)
      ) {
        const payloadLabel =
          payloadAmountFieldCentavos !== null
            ? centavosToDecimalAmount(payloadAmountFieldCentavos)
            : 'null';
        return failInbox(
          `Ambiguous HitPay refund payload: webhook amount (${payloadLabel}) does not match verified refund amount (${verifiedIncrementalAmount}).`,
          422,
          { code: 'ambiguous_refund_event' }
        );
      }
    }

    const capturedTotalCentavos = parseHitPayAmountToCentavos(paymentRecord.captured_amount) ?? 0;
    if (capturedTotalCentavos > 0 && expectedCumulativeCentavos > capturedTotalCentavos) {
      return failInbox(
        `Ambiguous HitPay refund amount: cumulative refund (${expectedCumulative}) exceeds captured amount (${centavosToDecimalAmount(capturedTotalCentavos)}).`,
        422,
        { code: 'ambiguous_refund_event' }
      );
    }

    const { data: refundRes, error: refundErr } = await deps.supabaseAdmin.rpc(
      'process_verified_refund_event',
      {
        p_payment_id: paymentRecord.id,
        p_refund_amount: verifiedIncrementalAmount,
        p_reason: String(parsedPayload.reason || 'HitPay verified refund webhook'),
        p_provider_refund_id: providerRefundId,
        p_refund_evidence: {
          webhook_event_id: inboxId,
          provider_event_id: providerEventId,
          provider_name: 'hitpay',
          gateway_refund_verified: true,
          verified_refund_amount: verifiedIncrementalAmount,
          verified_refund_amount_centavos: verifiedIncrementalCentavos,
          gateway_refund_payment_id: remoteChargeId,
          gateway_refund_currency: remoteRefundCurrency,
        },
        p_idempotency_key: `wh_refund_hp_${providerRefundId}_${paymentRecord.id}`,
        p_is_partial: String(parsedPayload.status || '').toLowerCase() === 'partially_refunded',
        p_metadata: { raw_event_type: eventType },
      }
    );

    if (refundErr) {
      console.error('[hitpay-webhook] process_verified_refund_event error:', refundErr.message);
      return failInbox('Unable to process HitPay refund webhook event.', 500, {
        retryable: true,
        paymentId: paymentRecord.id,
      });
    }

    return {
      httpStatus: 200,
      retryable: false,
      body: (refundRes as Record<string, unknown>) || {
        success: true,
        status: 'refund_processed',
      },
    };
  }

  // Non-capture failed/canceled/expired or informational events: acknowledge safely
  if (inboxId) {
    let ackUpd = deps.supabaseAdmin
      .from('provider_webhook_events')
      .update({
        processing_state: 'processed',
        processing_claim_id: null,
        processing_claim_expires_at: null,
        processed_at: new Date(getNowMs()).toISOString(),
        last_error: null,
      })
      .eq('id', inboxId);
    if (claimId) {
      ackUpd = ackUpd.eq('processing_state', 'processing').eq('processing_claim_id', claimId);
    }
    await ackUpd;
  }

  return {
    httpStatus: 200,
    retryable: false,
    body: { success: true, status: 'acknowledged', event_type: eventType },
  };
}

export async function handleHitPayWebhookRequest(
  req: Request,
  deps: HitPayWebhookDeps
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const contentType = (req.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return jsonResponse(
      {
        success: false,
        error:
          'Legacy form-urlencoded HitPay webhooks are rejected. Modern JSON dashboard webhooks with Hitpay-Signature header are required.',
      },
      400
    );
  }

  const env = deps.env || {};

  // 1. Fail closed on sandbox configuration / live credentials / missing webhook salt or API key
  let config: ReturnType<typeof resolveHitPaySandboxConfig>;
  try {
    config = resolveHitPaySandboxConfig(env);
    if (!isHitPaySandboxConfigured(config)) {
      return jsonResponse(
        {
          success: false,
          status: 'provider_not_configured',
          code: 'provider_not_configured',
          provider_name: 'hitpay',
          is_ready: false,
          error:
            'provider_not_configured: HitPay sandbox API key or webhook signing secret is not configured.',
        },
        503
      );
    }
  } catch (cfgErr: unknown) {
    console.error('[hitpay-webhook] Sandbox config failure:', cfgErr);
    return jsonResponse(
      {
        success: false,
        error:
          cfgErr instanceof HitPayConfigError
            ? cfgErr.message
            : 'Invalid HitPay sandbox configuration.',
      },
      500
    );
  }

  // 2. Read raw request body & verify Hitpay-Signature BEFORE any DB write, update, or dedup lookup
  const rawBody = await req.text();
  if (!rawBody || rawBody.trim().length === 0) {
    return jsonResponse({ success: false, error: 'Empty webhook body.' }, 400);
  }

  const signatureHeader =
    req.headers.get('hitpay-signature') || req.headers.get('Hitpay-Signature') || '';
  const headerEventType =
    req.headers.get('hitpay-event-type') || req.headers.get('Hitpay-Event-Type') || '';
  const headerEventObject =
    req.headers.get('hitpay-event-object') || req.headers.get('Hitpay-Event-Object') || '';

  const verification = await verifyHitPayWebhookSignatureAsync(
    rawBody,
    signatureHeader,
    config.webhookSalt
  );

  if (!verification.isValid) {
    return jsonResponse(
      {
        success: false,
        code: 'invalid_signature',
        error: verification.error || 'Invalid or forged HitPay webhook signature.',
      },
      401
    );
  }

  let parsedPayload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ success: false, error: 'Webhook JSON payload must be an object.' }, 400);
    }
    parsedPayload = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ success: false, error: 'Invalid JSON webhook payload.' }, 400);
  }

  const payloadHash = await sha256Hex(rawBody);
  const normalized = normalizeHitPayWebhook(parsedPayload, {
    eventType: headerEventType,
    eventObject: headerEventObject,
  });

  const providerEventId = normalized.providerEventId || `hp_gen_${crypto.randomUUID()}`;
  const eventType = normalized.eventType || 'unknown';

  // 3. Ingest HMAC-verified event into append-only provider_webhook_events inbox
  //    with an immediate expiring processing claim + unique claim ID so concurrent
  //    duplicates cannot race and expired workers cannot overwrite replacement results.
  const getNowMs = () => (deps.nowMsFn ? deps.nowMsFn() : deps.nowMs ?? Date.now());
  const claimNowMs = getNowMs();
  const claimNowIso = new Date(claimNowMs).toISOString();
  const claimExpiresIso = computeWebhookClaimExpiresIso(claimNowMs);
  let activeClaimId: string | undefined = generateWebhookClaimId();

  const insertPayload: Record<string, unknown> = {
    provider_name: 'hitpay',
    provider_event_id: providerEventId,
    event_type: eventType,
    signature_verification_status: 'verified',
    signature_header: signatureHeader,
    payload_hash: payloadHash,
    processing_state: 'processing',
    processing_claim_id: activeClaimId,
    processing_claim_expires_at: claimExpiresIso,
    last_attempt_at: claimNowIso,
    last_error: null,
    payload: parsedPayload,
  };
  if (normalized.checkoutSessionId) {
    insertPayload.checkout_session_id = normalized.checkoutSessionId;
  }

  let { data: inboxRecord, error: inboxError } = await deps.supabaseAdmin
    .from('provider_webhook_events')
    .insert(insertPayload)
    .select('id')
    .single();

  if (
    inboxError &&
    /column .* does not exist/i.test(String(inboxError.message || ''))
  ) {
    delete insertPayload.checkout_session_id;
    delete insertPayload.processing_claim_id;
    delete insertPayload.processing_claim_expires_at;
    delete insertPayload.last_attempt_at;
    activeClaimId = undefined;
    const retryInsert = await deps.supabaseAdmin
      .from('provider_webhook_events')
      .insert(insertPayload)
      .select('id')
      .single();
    inboxRecord = retryInsert.data;
    inboxError = retryInsert.error;
  }

  let activeInboxId: string = inboxRecord?.id;
  let priorRetryCount = 0;

  if (inboxError) {
    if (inboxError.code === '23505') {
      const { data: existingEvent, error: fetchErr } = await deps.supabaseAdmin
        .from('provider_webhook_events')
        .select(
          'id, payload_hash, processing_state, processing_claim_id, processing_claim_expires_at, retry_count, updated_at, created_at'
        )
        .eq('provider_name', 'hitpay')
        .eq('provider_event_id', providerEventId)
        .single();

      if (fetchErr || !existingEvent) {
        return jsonResponse({ error: 'Failed to inspect duplicate HitPay webhook event.' }, 500);
      }

      if (existingEvent.payload_hash !== payloadHash) {
        await deps.supabaseAdmin
          .from('provider_webhook_events')
          .update({ last_error: 'Conflicting payload hash for duplicate provider_event_id' })
          .eq('id', existingEvent.id);

        return jsonResponse(
          {
            success: false,
            error: 'Conflicting payload hash for duplicate provider_event_id',
          },
          409
        );
      }

      if (existingEvent.processing_state === 'processed') {
        return jsonResponse(
          {
            success: true,
            status: 'already_processed',
            message: 'Duplicate HitPay webhook event already processed.',
          },
          200
        );
      }

      if (existingEvent.processing_state === 'ignored_duplicate') {
        return jsonResponse(
          {
            success: true,
            status: 'already_processed',
            idempotent_replayed: true,
            message: 'Duplicate HitPay webhook event already acknowledged.',
          },
          200
        );
      }

      priorRetryCount = Math.max(0, Number(existingEvent.retry_count ?? 0));
      const reclaimNowMs = getNowMs();
      const reclaimNowIso = new Date(reclaimNowMs).toISOString();
      const reclaimExpiresIso = computeWebhookClaimExpiresIso(reclaimNowMs);
      activeClaimId = generateWebhookClaimId();

      if (existingEvent.processing_state === 'processing') {
        const claimExpiryMs = existingEvent.processing_claim_expires_at
          ? Date.parse(existingEvent.processing_claim_expires_at)
          : NaN;
        const claimIsActive = Number.isFinite(claimExpiryMs)
          ? claimExpiryMs > reclaimNowMs
          : reclaimNowMs - new Date(existingEvent.updated_at || existingEvent.created_at).getTime() <
            HITPAY_WEBHOOK_CLAIM_TTL_MS;

        if (claimIsActive) {
          return jsonResponse(
            {
              success: false,
              status: 'currently_processing',
              retryable: true,
              message: 'Webhook event is currently being processed under an active lease.',
            },
            409
          );
        }

        let reclaimQuery = deps.supabaseAdmin
          .from('provider_webhook_events')
          .update({
            processing_state: 'processing',
            processing_claim_id: activeClaimId,
            processing_claim_expires_at: reclaimExpiresIso,
            last_attempt_at: reclaimNowIso,
            last_error: 'Recovered stale processing lease',
            updated_at: reclaimNowIso,
          })
          .eq('id', existingEvent.id)
          .eq('processing_state', 'processing')
          .eq('updated_at', existingEvent.updated_at);

        if (existingEvent.processing_claim_id) {
          reclaimQuery = reclaimQuery.eq('processing_claim_id', existingEvent.processing_claim_id);
        }

        const { data: reclaimed, error: reclaimErr } = await reclaimQuery.select('id').single();

        if (reclaimErr || !reclaimed) {
          return jsonResponse(
            {
              success: false,
              status: 'currently_processing',
              retryable: true,
              message: 'Concurrent stale lease recovery detected.',
            },
            409
          );
        }

        activeInboxId = reclaimed.id;
      } else {
        const { data: leased, error: leaseErr } = await deps.supabaseAdmin
          .from('provider_webhook_events')
          .update({
            processing_state: 'processing',
            processing_claim_id: activeClaimId,
            processing_claim_expires_at: reclaimExpiresIso,
            last_attempt_at: reclaimNowIso,
            updated_at: reclaimNowIso,
            last_error: null,
          })
          .eq('id', existingEvent.id)
          .eq('processing_state', existingEvent.processing_state)
          .select('id')
          .single();

        if (leaseErr || !leased) {
          return jsonResponse(
            {
              success: false,
              status: 'currently_processing',
              retryable: true,
              message: 'Concurrent webhook retry detected.',
            },
            409
          );
        }

        activeInboxId = leased.id;
      }
    } else {
      console.error('[hitpay-webhook] Inbox insert failed:', inboxError.message);
      return jsonResponse({ error: 'Unable to record webhook event.' }, 500);
    }
  }

  const outcome = await processVerifiedHitPayInboxEvent({
    inboxId: activeInboxId,
    parsedPayload,
    headerEventType,
    headerEventObject,
    storedEventType: eventType,
    storedProviderEventId: providerEventId,
    priorRetryCount,
    claimId: activeClaimId,
    verificationSource: 'webhook',
    config,
    deps,
  });

  return jsonResponse(outcome.body, outcome.httpStatus);
}
