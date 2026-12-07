// ==============================================================================
// LockaCourt (AratReserve) — Scheduled HitPay Reconciliation & Webhook Retry
// File: supabase/functions/reconcile-hitpay-payments/handler.ts
//
// Recovers verified HitPay payments WITHOUT requiring the customer's browser:
//   1. Durable retry of signature-verified `provider_webhook_events` that failed
//      due to transient provider errors or propagation lag.
//   2. Scheduled API reconciliation of unresolved bound HitPay checkouts
//      (including checkouts whose reservation holds have expired).
//   3. Post-reconciliation invocation of `expire_stale_reservations()`.
//
// All HitPay API HTTP calls happen strictly OUTSIDE database transactions.
// Every confirmed capture executes through the exact same idempotent
// `process_verified_payment_event` RPC used by `hitpay-webhook`.
// ==============================================================================

import {
  isHitPaySandboxConfigured,
  resolveHitPaySandboxConfig,
  timingSafeEqualStrings,
  HitPayConfigError,
  type HitPayFetchLike,
} from '../_shared/hitpay.ts';
import {
  computeWebhookClaimExpiresIso,
  reconcileSingleHitPayPayment,
  recordWebhookInboxFailure,
  HITPAY_RECONCILE_MAX_ATTEMPTS,
  HITPAY_WEBHOOK_CLAIM_TTL_MS,
  HITPAY_WEBHOOK_MAX_RETRIES,
  type ReconcilePaymentOutcome,
  type SupabaseAdminLike,
  type UnresolvedPaymentCandidate,
} from '../_shared/hitpayReconciliation.ts';
import { processVerifiedHitPayInboxEvent } from '../hitpay-webhook/handler.ts';
import { type EmailFetchLike } from '../_shared/bookingPassEmail.ts';

export interface ReconcileHitPayDeps {
  supabaseAdmin: SupabaseAdminLike;
  env: Record<string, string | undefined>;
  fetchFn?: HitPayFetchLike;
  emailFetchFn?: EmailFetchLike;
  generateQrPngBase64?: (qrToken: string) => Promise<string | undefined>;
  retryDelaysMs?: number[];
  nowMs?: number;
}

type ReconcileMode = 'all' | 'retry_webhooks' | 'reconcile_payments' | 'expire_ready';

function buildAllowedCorsHeaders(
  req: Request,
  env: Record<string, string | undefined>
): Record<string, string> {
  const reqOrigin = (req.headers.get('origin') || '').trim();
  const configuredOrigin = (env.APP_BASE_URL || 'https://lockacourt.com').trim().replace(/\/+$/, '');
  const allowedOrigins = new Set<string>([configuredOrigin, 'https://lockacourt.com']);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
  if (reqOrigin && allowedOrigins.has(reqOrigin)) {
    headers['Access-Control-Allow-Origin'] = reqOrigin;
  }
  return headers;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function extractBearerToken(req: Request): string {
  const authHeader = req.headers.get('authorization') || req.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : '';
}

export async function handleReconcileHitPayRequest(
  req: Request,
  deps: ReconcileHitPayDeps
): Promise<Response> {
  const env = deps.env || {};
  const corsHeaders = buildAllowedCorsHeaders(req, env);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed.' }, 405, corsHeaders);
  }

  // 1. Strict constant-time server-to-server authorization (fail closed if unconfigured)
  const cronSecret = (env.RECONCILE_CRON_SECRET || '').trim();
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!cronSecret && !serviceRoleKey) {
    return jsonResponse(
      {
        success: false,
        code: 'reconciliation_auth_not_configured',
        error: 'Reconciliation authorization secret is not configured.',
      },
      503,
      corsHeaders
    );
  }

  const providedToken = extractBearerToken(req);
  const authorizedByCron = Boolean(cronSecret && timingSafeEqualStrings(providedToken, cronSecret));
  const authorizedByServiceRole = Boolean(
    serviceRoleKey && timingSafeEqualStrings(providedToken, serviceRoleKey)
  );
  if (!authorizedByCron && !authorizedByServiceRole) {
    return jsonResponse(
      { success: false, code: 'unauthorized', error: 'Unauthorized reconciliation request.' },
      401,
      corsHeaders
    );
  }

  // 2. Enforce HitPay sandbox-only configuration
  let config: ReturnType<typeof resolveHitPaySandboxConfig>;
  try {
    config = resolveHitPaySandboxConfig(env);
    if (!isHitPaySandboxConfigured(config)) {
      return jsonResponse(
        {
          success: false,
          code: 'provider_not_configured',
          error: 'HitPay sandbox credentials are not configured.',
        },
        503,
        corsHeaders
      );
    }
  } catch (cfgErr: unknown) {
    return jsonResponse(
      {
        success: false,
        error:
          cfgErr instanceof HitPayConfigError
            ? cfgErr.message
            : 'Invalid HitPay sandbox configuration.',
      },
      500,
      corsHeaders
    );
  }

  // 3. Parse optional request body safely
  let mode: ReconcileMode = 'all';
  let limit = 20;
  let filterCheckoutSessionId = '';
  const rawBody = await req.text().catch(() => '');
  if (rawBody.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const requestedMode = String(rec.mode || 'all').trim();
        if (
          requestedMode === 'all' ||
          requestedMode === 'retry_webhooks' ||
          requestedMode === 'reconcile_payments' ||
          requestedMode === 'expire_ready'
        ) {
          mode = requestedMode;
        } else {
          return jsonResponse(
            { success: false, error: `Unsupported reconciliation mode "${requestedMode}".` },
            400,
            corsHeaders
          );
        }
        if (rec.limit !== undefined) {
          const parsedLimit = Number(rec.limit);
          if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
            return jsonResponse(
              { success: false, error: 'limit must be an integer between 1 and 50.' },
              400,
              corsHeaders
            );
          }
          limit = parsedLimit;
        }
        if (typeof rec.checkout_session_id === 'string' && rec.checkout_session_id.trim()) {
          filterCheckoutSessionId = rec.checkout_session_id.trim();
        }
      }
    } catch {
      return jsonResponse({ success: false, error: 'Invalid JSON body.' }, 400, corsHeaders);
    }
  }

  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleCutoffIso = new Date(nowMs - HITPAY_WEBHOOK_CLAIM_TTL_MS).toISOString();
  const claimExpiresIso = computeWebhookClaimExpiresIso(nowMs);
  const retryDelaysMs = Array.isArray(deps.retryDelaysMs) ? deps.retryDelaysMs : [250, 600];

  const summary = {
    mode,
    executedAt: nowIso,
    webhooksRetried: 0,
    staleClaimsRecovered: 0,
    webhooksSettled: 0,
    webhooksDeferred: 0,
    webhooksExhausted: 0,
    webhooksPermanentFailed: 0,
    paymentsChecked: 0,
    paymentsCaptured: 0,
    paymentsConfirmedUnpaid: 0,
    paymentsStillPending: 0,
    paymentsDeferred: 0,
    paymentsFlagged: 0,
    paymentsErrored: 0,
    reservationsExpired: 0,
    paymentOutcomes: [] as ReconcilePaymentOutcome[],
  };

  // Step A: Durable retry of due signature-verified webhook events AND recovery
  // of stale/expired processing claims & orphaned pending rows (filtered BEFORE limit).
  if (mode === 'all' || mode === 'retry_webhooks') {
    let whQuery = deps.supabaseAdmin
      .from('provider_webhook_events')
      .select(
        'id, provider_event_id, event_type, payload, retry_count, max_retries, checkout_session_id, processing_state, processing_claim_expires_at, updated_at'
      )
      .eq('provider_name', 'hitpay')
      .eq('signature_verification_status', 'verified')
      .or(
        [
          `and(processing_state.eq.failed,failure_classification.eq.transient,next_retry_at.lte.${nowIso})`,
          `and(processing_state.eq.processing,processing_claim_expires_at.lte.${nowIso})`,
          `and(processing_state.eq.processing,processing_claim_expires_at.is.null,updated_at.lte.${staleCutoffIso})`,
          `and(processing_state.eq.pending,updated_at.lte.${staleCutoffIso})`,
        ].join(',')
      )
      .order('updated_at', { ascending: true })
      .limit(limit);

    if (filterCheckoutSessionId) {
      whQuery = whQuery.eq('checkout_session_id', filterCheckoutSessionId);
    }

    const { data: dueEvents } = await whQuery;
    const rows = Array.isArray(dueEvents) ? dueEvents : [];

    for (const row of rows) {
      const priorState = String(row.processing_state || '');
      const isStaleProcessing = priorState === 'processing';
      const priorRetryCount = Math.max(0, Number(row.retry_count ?? 0));
      const maxRetries = Math.max(1, Number(row.max_retries ?? HITPAY_WEBHOOK_MAX_RETRIES));

      if (priorRetryCount >= maxRetries) {
        if (isStaleProcessing || priorState === 'pending') {
          await recordWebhookInboxFailure({
            supabaseAdmin: deps.supabaseAdmin,
            inboxId: row.id,
            reason: `Stale webhook claim exceeded max retries (${maxRetries}).`,
            retryable: true,
            priorRetryCount,
            maxRetries,
            checkoutSessionId: row.checkout_session_id || undefined,
            nowMs,
          });
          summary.webhooksExhausted += 1;
        }
        continue;
      }

      // Atomically claim processing lease with an explicit expiration timestamp
      // so concurrent cron runs never double-process a due retry or stale claim.
      let claimQuery = deps.supabaseAdmin
        .from('provider_webhook_events')
        .update({
          processing_state: 'processing',
          processing_claim_expires_at: claimExpiresIso,
          last_attempt_at: nowIso,
          updated_at: nowIso,
          ...(isStaleProcessing ? { last_error: 'Recovered stale processing claim' } : {}),
        })
        .eq('id', row.id)
        .eq('processing_state', priorState);

      if (isStaleProcessing && row.updated_at) {
        claimQuery = claimQuery.eq('updated_at', row.updated_at);
      }

      const { data: leased, error: leaseErr } = await claimQuery.select('id').single();

      if (leaseErr || !leased) {
        continue;
      }

      summary.webhooksRetried += 1;
      if (isStaleProcessing) {
        summary.staleClaimsRecovered += 1;
      }

      const payloadObj =
        row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {};

      const res = await processVerifiedHitPayInboxEvent({
        inboxId: row.id,
        parsedPayload: payloadObj,
        storedEventType: String(row.event_type || ''),
        storedProviderEventId: String(row.provider_event_id || ''),
        priorRetryCount,
        maxRetries,
        verificationSource: 'webhook_retry',
        config,
        deps: {
          supabaseAdmin: deps.supabaseAdmin,
          env,
          fetchFn: deps.fetchFn,
          emailFetchFn: deps.emailFetchFn,
          generateQrPngBase64: deps.generateQrPngBase64,
          retryDelaysMs,
          nowMs,
        },
      });

      if (res.httpStatus >= 200 && res.httpStatus < 300) {
        summary.webhooksSettled += 1;
      } else if (res.exhausted) {
        summary.webhooksExhausted += 1;
      } else if (res.retryable) {
        summary.webhooksDeferred += 1;
      } else {
        summary.webhooksPermanentFailed += 1;
      }
    }
  }

  // Step B: Scheduled API reconciliation of unresolved bound HitPay checkouts.
  // Eligibility is filtered IN THE DATABASE QUERY BEFORE .limit(limit) so old
  // confirmed_unpaid, resolved, or exhausted unresolved rows cannot starve newer
  // pending payments.
  if (mode === 'all' || mode === 'reconcile_payments') {
    let payQuery = deps.supabaseAdmin
      .from('payments')
      .select(
        'id, reservation_id, checkout_session_id, provider_payment_id, expected_amount, currency, status, reconciliation_status, reconciliation_attempts'
      )
      .eq('provider_name', 'hitpay')
      .in('status', ['pending', 'processing', 'requires_action'])
      .not('checkout_session_id', 'like', 'cs_pending_%')
      .or(
        `reconciliation_status.is.null,reconciliation_status.in.(none,pending_check,transient_error),and(reconciliation_status.eq.unresolved,reconciliation_attempts.lt.${HITPAY_RECONCILE_MAX_ATTEMPTS})`
      )
      .order('created_at', { ascending: true })
      .limit(limit);

    if (filterCheckoutSessionId) {
      payQuery = payQuery.eq('checkout_session_id', filterCheckoutSessionId);
    }

    const { data: candidatePayments } = await payQuery;
    const payRows = Array.isArray(candidatePayments) ? candidatePayments : [];

    for (const pay of payRows) {
      const reconStatus = String(pay.reconciliation_status || 'none').toLowerCase();
      if (reconStatus === 'confirmed_unpaid' || reconStatus === 'resolved') {
        continue;
      }
      const attempts = Math.max(0, Number(pay.reconciliation_attempts ?? 0));
      if (reconStatus === 'unresolved' && attempts >= HITPAY_RECONCILE_MAX_ATTEMPTS) {
        continue;
      }

      const checkoutSessionId = String(pay.checkout_session_id || '').trim();
      if (!checkoutSessionId || checkoutSessionId.startsWith('cs_pending_')) {
        continue;
      }

      const { data: reservationRow } = await deps.supabaseAdmin
        .from('reservations')
        .select('id, reference_code, hold_expires_at, status')
        .eq('id', pay.reservation_id)
        .maybeSingle();

      if (!reservationRow || !reservationRow.reference_code) {
        continue;
      }

      const candidate: UnresolvedPaymentCandidate = {
        id: pay.id,
        reservation_id: pay.reservation_id,
        checkout_session_id: checkoutSessionId,
        provider_payment_id: pay.provider_payment_id ?? null,
        expected_amount: pay.expected_amount,
        currency: pay.currency ?? 'PHP',
        reconciliation_attempts: attempts,
        reference_code: String(reservationRow.reference_code).trim(),
        hold_expires_at: reservationRow.hold_expires_at ?? null,
        reservation_status: reservationRow.status ?? null,
      };

      summary.paymentsChecked += 1;
      const outcome = await reconcileSingleHitPayPayment({
        payment: candidate,
        supabaseAdmin: deps.supabaseAdmin,
        config,
        env,
        fetchFn: deps.fetchFn,
        emailFetchFn: deps.emailFetchFn,
        generateQrPngBase64: deps.generateQrPngBase64,
        retryDelaysMs,
        nowMs,
      });

      summary.paymentOutcomes.push(outcome);
      switch (outcome.action) {
        case 'captured':
          summary.paymentsCaptured += 1;
          break;
        case 'confirmed_unpaid':
          summary.paymentsConfirmedUnpaid += 1;
          break;
        case 'still_pending':
          summary.paymentsStillPending += 1;
          break;
        case 'transient_deferred':
          summary.paymentsDeferred += 1;
          break;
        case 'unresolved_flagged':
          summary.paymentsFlagged += 1;
          break;
        case 'error':
          summary.paymentsErrored += 1;
          break;
      }
    }
  }

  // Step C: Run stale reservation expiration AFTER reconciliation has checked unresolved holds
  if (mode === 'all' || mode === 'expire_ready') {
    const { data: expiredCount, error: expireErr } = await deps.supabaseAdmin.rpc(
      'expire_stale_reservations'
    );
    if (!expireErr && typeof expiredCount === 'number') {
      summary.reservationsExpired = expiredCount;
    }
  }

  return jsonResponse({ success: true, ...summary }, 200, corsHeaders);
}
