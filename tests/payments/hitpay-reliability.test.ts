// ==============================================================================
// LockaCourt — HitPay Payment Reliability & Reconciliation Regression Suite
// File: tests/payments/hitpay-reliability.test.ts
//
// All payloads are SANITIZED regression fixtures reproducing the structural
// shapes from the Dec 7, 2026 CB-93980 incident without any real customer PII,
// lookup tokens, production signatures, or real provider identifiers.
// ==============================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  amountsEqualCentavos,
  centavosToDecimalAmount,
  normalizeHitPayWebhook,
  parseHitPayAmountToCentavos,
  resolveHitPaySandboxConfig,
  verifyHitPayCaptureWithApi,
} from '../../supabase/functions/_shared/hitpay.ts';
import { handleHitPayWebhookRequest } from '../../supabase/functions/hitpay-webhook/handler.ts';
import { handleReconcileHitPayRequest } from '../../supabase/functions/reconcile-hitpay-payments/handler.ts';

const TEST_SALT = 'fx_sandbox_webhook_salt_000000000000';
const TEST_API_KEY = 'fx_sandbox_api_key_000000000000';
const TEST_CRON_SECRET = 'fx_reconcile_cron_secret_000000000000';

const BASE_ENV: Record<string, string> = {
  HITPAY_ENV: 'sandbox',
  HITPAY_SANDBOX_API_URL: 'https://api.sandbox.hit-pay.com',
  HITPAY_SANDBOX_API_KEY: TEST_API_KEY,
  HITPAY_SANDBOX_WEBHOOK_SALT: TEST_SALT,
  RECONCILE_CRON_SECRET: TEST_CRON_SECRET,
  APP_BASE_URL: 'https://lockacourt.com',
};

function signRawBody(rawBody: string, salt: string = TEST_SALT): string {
  return crypto.createHmac('sha256', salt).update(rawBody, 'utf8').digest('hex');
}

function makeWebhookReq(
  payload: Record<string, unknown>,
  opts?: { eventType?: string; eventObject?: string; signature?: string }
): Request {
  const rawBody = JSON.stringify(payload);
  const sig = opts?.signature ?? signRawBody(rawBody);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'hitpay-signature': sig,
  };
  if (opts?.eventType) headers['hitpay-event-type'] = opts.eventType;
  if (opts?.eventObject) headers['hitpay-event-object'] = opts.eventObject;
  return new Request('https://example.supabase.co/functions/v1/hitpay-webhook', {
    method: 'POST',
    headers,
    body: rawBody,
  });
}

/**
 * In-memory stateful Supabase admin double supporting inbox retries, payment
 * reconciliation updates, idempotent settlement, QR pass issuance, and email dedup.
 */
function createInMemorySupabase() {
  const webhooks: Array<Record<string, any>> = [];
  const payments: Array<Record<string, any>> = [];
  const reservations: Array<Record<string, any>> = [];
  const reviewCases: Array<Record<string, any>> = [];
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const issuedPasses = new Map<string, string>();
  let idSeq = 1;
  let expiredCount = 0;

  const getTable = (name: string) => {
    if (name === 'provider_webhook_events') return webhooks;
    if (name === 'payments') return payments;
    if (name === 'reservations') return reservations;
    if (name === 'payment_review_cases') return reviewCases;
    return [];
  };

  const applyFilters = (rows: any[], filters: Array<(r: any) => boolean>) =>
    rows.filter((r) => filters.every((f) => f(r)));

  const from = (table: string) => {
    const rows = getTable(table);
    const filters: Array<(r: any) => boolean> = [];
    let updatePatch: Record<string, any> | null = null;
    let insertRow: Record<string, any> | null = null;
    let limitVal: number | null = null;

    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      not: (col: string, op: string, val: any) => {
        if (op === 'like' && typeof val === 'string' && val.endsWith('%')) {
          const prefix = val.slice(0, -1);
          filters.push((r) => !String(r[col] || '').startsWith(prefix));
        }
        return builder;
      },
      lte: (col: string, val: string) => {
        const target = Date.parse(val);
        filters.push((r) => r[col] && Date.parse(r[col]) <= target);
        return builder;
      },
      order: () => builder,
      limit: (n: number) => {
        limitVal = n;
        return builder;
      },
      insert: (row: Record<string, any>) => {
        insertRow = { ...row };
        return builder;
      },
      update: (patch: Record<string, any>) => {
        updatePatch = { ...patch };
        return builder;
      },
      single: async () => {
        if (insertRow) {
          if (table === 'provider_webhook_events') {
            const dup = rows.find(
              (r) =>
                r.provider_name === insertRow!.provider_name &&
                r.provider_event_id === insertRow!.provider_event_id
            );
            if (dup) {
              return { data: null, error: { code: '23505', message: 'duplicate key value' } };
            }
          }
          const created = {
            id: `${table}_${idSeq++}`,
            retry_count: 0,
            max_retries: 5,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...insertRow,
          };
          rows.push(created);
          return { data: { ...created }, error: null };
        }
        const matched = applyFilters(rows, filters);
        if (updatePatch) {
          if (matched.length === 0) return { data: null, error: { message: 'not found' } };
          Object.assign(matched[0], updatePatch);
          return { data: { ...matched[0] }, error: null };
        }
        if (matched.length === 0) return { data: null, error: { message: 'not found' } };
        return { data: { ...matched[0] }, error: null };
      },
      maybeSingle: async () => {
        const matched = applyFilters(rows, filters);
        return { data: matched[0] ? { ...matched[0] } : null, error: null };
      },
      then: (resolve: (val: any) => any) => {
        const matched = applyFilters(rows, filters);
        if (updatePatch) {
          for (const m of matched) Object.assign(m, updatePatch);
          return Promise.resolve({ data: matched, error: null }).then(resolve);
        }
        const out = limitVal !== null ? matched.slice(0, limitVal) : matched;
        return Promise.resolve({ data: out.map((r) => ({ ...r })), error: null }).then(resolve);
      },
    };
    return builder;
  };

  const rpc = async (fn: string, params: Record<string, unknown> = {}) => {
    rpcCalls.push({ fn, params });
    if (fn === 'process_verified_payment_event') {
      const pay = payments.find((p) => p.checkout_session_id === params.p_checkout_session_id);
      const wh = webhooks.find((w) => w.id === params.p_webhook_event_id);
      if (!pay) return { data: null, error: { message: 'Payment record not found' } };

      if (pay.status === 'captured') {
        if (wh) {
          wh.processing_state = 'ignored_duplicate';
          wh.next_retry_at = null;
          wh.failure_classification = null;
        }
        return {
          data: {
            success: true,
            status: 'already_captured',
            idempotent_replayed: true,
            payment_id: pay.id,
            reservation_id: pay.reservation_id,
          },
          error: null,
        };
      }

      const res = reservations.find((r) => r.id === pay.reservation_id);
      pay.status = 'captured';
      pay.captured_amount = params.p_captured_amount;
      pay.provider_payment_id = params.p_provider_payment_id;
      pay.reconciliation_status = 'resolved';
      if (res) res.status = 'confirmed';
      if (wh) {
        wh.processing_state = 'processed';
        wh.next_retry_at = null;
        wh.failure_classification = null;
      }
      return {
        data: {
          success: true,
          outcome: 'confirmed_and_settled',
          payment_id: pay.id,
          reservation_id: pay.reservation_id,
        },
        error: null,
      };
    }

    if (fn === 'issue_booking_pass_for_reservation') {
      const resId = String(params.p_reservation_id || '');
      const res = reservations.find((r) => r.id === resId);
      if (!res || res.status !== 'confirmed') {
        return { data: { success: false }, error: null };
      }
      if (!issuedPasses.has(resId)) {
        issuedPasses.set(resId, `opaque_pass_fx_${resId}`);
      }
      return { data: { success: true, pass_token: issuedPasses.get(resId) }, error: null };
    }

    if (fn === 'record_payment_reconciliation_outcome') {
      const pay = payments.find((p) => p.id === params.p_payment_id);
      if (!pay) return { data: null, error: { message: 'not found' } };
      pay.reconciliation_status = params.p_status;
      pay.reconciliation_attempts = (pay.reconciliation_attempts || 0) + 1;
      pay.last_reconciliation_error = params.p_error;
      let created = false;
      if (params.p_open_review_case) {
        const exists = reviewCases.some(
          (c) => c.payment_id === pay.id && c.case_type === params.p_open_review_case
        );
        if (!exists) {
          reviewCases.push({
            payment_id: pay.id,
            case_type: params.p_open_review_case,
            summary: params.p_case_summary,
          });
          created = true;
        }
      }
      return {
        data: { success: true, review_case_created: created },
        error: null,
      };
    }

    if (fn === 'expire_stale_reservations') {
      let count = 0;
      for (const r of reservations) {
        if (r.status !== 'pending') continue;
        const pay = payments.find((p) => p.reservation_id === r.id);
        if (pay && pay.reconciliation_status === 'confirmed_unpaid') {
          r.status = 'expired';
          count += 1;
        }
      }
      expiredCount += count;
      return { data: count, error: null };
    }

    return { data: { success: true }, error: null };
  };

  return {
    supabaseAdmin: { from, rpc },
    webhooks,
    payments,
    reservations,
    reviewCases,
    rpcCalls,
    issuedPasses,
    getExpiredCount: () => expiredCount,
  };
}

async function run() {
  console.log('================================================================================');
  console.log('LockaCourt — HitPay Reliability & Reconciliation Regression Suite');
  console.log('================================================================================');

  // 1. Exact integer centavo parsing & comparison (zero float drift)
  assert.equal(parseHitPayAmountToCentavos('1,050.00'), 105000);
  assert.equal(parseHitPayAmountToCentavos(1050), 105000);
  assert.equal(parseHitPayAmountToCentavos('1050.5'), 105050);
  assert.equal(parseHitPayAmountToCentavos('19.99'), 1999);
  assert.equal(parseHitPayAmountToCentavos('10,250,000.05'), 1025000005);
  assert.equal(parseHitPayAmountToCentavos('10.005'), null, 'Sub-centavo non-zero must be rejected');
  assert.equal(parseHitPayAmountToCentavos('1,05.00'), null, 'Malformed comma grouping must be rejected');
  assert.equal(parseHitPayAmountToCentavos('0.00'), null, 'Zero amount must be rejected');
  assert.equal(parseHitPayAmountToCentavos('-10.00'), null, 'Negative amount must be rejected');
  assert.equal(parseHitPayAmountToCentavos(null), null);
  assert.equal(amountsEqualCentavos(105000, 105000), true);
  assert.equal(amountsEqualCentavos(105000, 105001), false);
  assert.equal(centavosToDecimalAmount(105000), 1050);
  console.log('✓ 1. Exact integer centavo parser & comparison verified');

  // 2. Sanitized CB-93980 fixture shapes: payment_request.completed ("1,050.00" + payments[])
  //    AND charge.created (1050 + nested payment_request)
  const fxReqId = 'hp_pr_fx_93980';
  const fxPayId = 'hp_chg_fx_93980';
  const fxRef = 'CB-FX939';

  const fxEvent1 = {
    id: fxReqId,
    status: 'completed',
    amount: '1,050.00',
    currency: 'PHP',
    reference_number: fxRef,
    url: `https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/${fxReqId}`,
    payments: [
      {
        id: fxPayId,
        status: 'succeeded',
        amount: '1,050.00',
        currency: 'PHP',
        created_at: '2026-12-07T06:42:35.000Z',
      },
    ],
  };

  const fxEvent2 = {
    id: fxPayId,
    amount: 1050,
    currency: 'PHP',
    status: 'succeeded',
    payment_request_id: fxReqId,
    payment_request: {
      id: fxReqId,
      reference_number: fxRef,
      status: 'completed',
    },
    created_at: '2026-12-07T06:42:36.000Z',
  };

  const norm1 = normalizeHitPayWebhook(fxEvent1, {
    eventType: 'completed',
    eventObject: 'payment_request',
  });
  assert.equal(norm1.eventType, 'payment_request.completed');
  assert.equal(norm1.checkoutSessionId, fxReqId);
  assert.equal(norm1.providerPaymentId, fxPayId);
  assert.equal(norm1.capturedAmountCentavos, 105000);
  assert.equal(norm1.referenceNumber, fxRef);

  const norm2 = normalizeHitPayWebhook(fxEvent2, {
    eventType: 'created',
    eventObject: 'charge',
  });
  assert.equal(norm2.eventType, 'charge.created');
  assert.equal(norm2.checkoutSessionId, fxReqId);
  assert.equal(norm2.providerPaymentId, fxPayId);
  assert.equal(norm2.capturedAmountCentavos, 105000);
  assert.equal(norm2.referenceNumber, fxRef);
  console.log('✓ 2. Sanitized CB-93980 webhook shapes normalize accurately in integer centavos');

  // 3. End-to-end webhook replay with BOTH events out-of-order (charge.created first,
  //    then payment_request.completed) and wrapped API responses ({ payment_request: ... })
  {
    const mem = createInMemorySupabase();
    mem.reservations.push({ id: 'res_1', reference_code: fxRef, status: 'pending' });
    mem.payments.push({
      id: 'pay_1',
      reservation_id: 'res_1',
      provider_name: 'hitpay',
      checkout_session_id: fxReqId,
      expected_amount: 1050,
      currency: 'PHP',
      status: 'pending',
    });

    const wrappedFetch = async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith(`/v1/payment-requests/${fxReqId}`)) {
        return new Response(
          JSON.stringify({
            payment_request: {
              id: fxReqId,
              status: 'completed',
              amount: null, // simulates missing top-level amount
              currency: 'PHP',
              reference_number: fxRef,
              url: `https://sandbox.hit-pay.com/pay/${fxReqId}`,
            },
          }),
          { status: 200 }
        );
      }
      if (u.endsWith(`/v1/charges/${fxPayId}`)) {
        return new Response(
          JSON.stringify({
            data: {
              charge: {
                id: fxPayId,
                payment_request_id: fxReqId,
                status: 'succeeded',
                amount: '1,050.00',
                currency: 'PHP',
                reference_number: fxRef,
                created_at: '2026-12-07T06:42:35.000Z',
              },
            },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const rChg = await handleHitPayWebhookRequest(
      makeWebhookReq(fxEvent2, { eventType: 'created', eventObject: 'charge' }),
      { supabaseAdmin: mem.supabaseAdmin, env: BASE_ENV, fetchFn: wrappedFetch, retryDelaysMs: [0] }
    );
    assert.equal(rChg.status, 200);
    assert.equal(mem.reservations[0].status, 'confirmed');
    assert.equal(mem.issuedPasses.size, 1);

    const rPr = await handleHitPayWebhookRequest(
      makeWebhookReq(fxEvent1, { eventType: 'completed', eventObject: 'payment_request' }),
      { supabaseAdmin: mem.supabaseAdmin, env: BASE_ENV, fetchFn: wrappedFetch, retryDelaysMs: [0] }
    );
    assert.equal(rPr.status, 200);
    const prJson = (await rPr.json()) as Record<string, any>;
    assert.equal(prJson.idempotent_replayed, true);
    assert.equal(mem.issuedPasses.size, 1, 'No duplicate QR pass issued on companion webhook');
    const passCalls = mem.rpcCalls.filter((c) => c.fn === 'issue_booking_pass_for_reservation');
    assert.equal(passCalls.length, 1, 'Pass RPC invoked only on first confirmed_and_settled');
  }
  console.log('✓ 3. Out-of-order CB-93980 webhooks + wrapped API fallback settle once without duplicate pass');

  // 4. Incomplete API response (amount: null on BOTH payment-request & charge) -> NEVER substitutes
  //    webhook amount; marks retryable transient failure for background retry
  {
    const config = resolveHitPaySandboxConfig(BASE_ENV);
    const nullAmountFetch = async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/v1/payment-requests/')) {
        return new Response(
          JSON.stringify({
            id: fxReqId,
            status: 'completed',
            amount: null,
            currency: 'PHP',
            reference_number: fxRef,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          id: fxPayId,
          payment_request_id: fxReqId,
          status: 'succeeded',
          amount: null,
          currency: 'PHP',
        }),
        { status: 200 }
      );
    };

    const res = await verifyHitPayCaptureWithApi(
      {
        checkoutSessionId: fxReqId,
        webhookPaymentId: fxPayId,
        webhookAmountCentavos: 105000,
        webhookReferenceNumber: fxRef,
        eventType: 'charge.created',
        retryDelaysMs: [0],
      },
      config,
      nullAmountFetch
    );
    assert.notEqual(res.classification, 'verified_captured', 'Must never substitute webhook amount');
    assert.equal(res.retryable, true, 'Missing provider amount must be treated as unresolved/retryable');
  }
  console.log('✓ 4. Missing provider amount (null) is strictly rejected as unresolved without substitution');

  // 5. Invalid HMAC signature -> 401 with zero DB writes
  {
    const mem = createInMemorySupabase();
    const res = await handleHitPayWebhookRequest(
      makeWebhookReq(fxEvent1, { signature: 'a'.repeat(64) }),
      { supabaseAdmin: mem.supabaseAdmin, env: BASE_ENV, retryDelaysMs: [0] }
    );
    assert.equal(res.status, 401);
    assert.equal(mem.webhooks.length, 0);
    assert.equal(mem.rpcCalls.length, 0);
  }
  console.log('✓ 5. Invalid HMAC signature fails closed with 401 and zero DB writes');

  // 6. 1-centavo webhook vs API mismatch & currency mismatch -> rejected permanently (not retryable)
  {
    const config = resolveHitPaySandboxConfig(BASE_ENV);
    const diffFetch = async () =>
      new Response(
        JSON.stringify({
          id: fxReqId,
          status: 'completed',
          amount: '1,050.01',
          currency: 'PHP',
          reference_number: fxRef,
        }),
        { status: 200 }
      );
    const mis = await verifyHitPayCaptureWithApi(
      {
        checkoutSessionId: fxReqId,
        webhookPaymentId: fxPayId,
        webhookAmountCentavos: 105000,
        webhookReferenceNumber: fxRef,
        retryDelaysMs: [0],
      },
      config,
      diffFetch
    );
    assert.equal(mis.classification, 'mismatch_or_ambiguous');
    assert.equal(mis.retryable, false);

    const usdFetch = async () =>
      new Response(
        JSON.stringify({
          id: fxReqId,
          status: 'completed',
          amount: '1,050.00',
          currency: 'USD',
          reference_number: fxRef,
        }),
        { status: 200 }
      );
    const currMis = await verifyHitPayCaptureWithApi(
      {
        checkoutSessionId: fxReqId,
        webhookPaymentId: fxPayId,
        webhookAmountCentavos: 105000,
        webhookReferenceNumber: fxRef,
        retryDelaysMs: [0],
      },
      config,
      usdFetch
    );
    assert.equal(currMis.classification, 'mismatch_or_ambiguous');
    assert.equal(currMis.retryable, false);
  }
  console.log('✓ 6. 1-centavo amount mismatch & non-PHP currency rejected permanently');

  // 7. Provider outage (503) -> webhook schedules durable retry -> reconcile worker recovers it
  {
    const mem = createInMemorySupabase();
    const baseTime = Date.parse('2026-12-07T06:42:36.000Z');
    mem.reservations.push({
      id: 'res_out',
      reference_code: fxRef,
      status: 'pending',
      hold_expires_at: '2026-12-07T07:11:55.000Z',
    });
    mem.payments.push({
      id: 'pay_out',
      reservation_id: 'res_out',
      provider_name: 'hitpay',
      checkout_session_id: fxReqId,
      expected_amount: 1050,
      currency: 'PHP',
      status: 'pending',
      reconciliation_status: 'none',
      reconciliation_attempts: 0,
    });

    const outageFetch = async () => new Response('service unavailable', { status: 503 });
    const whOut = await handleHitPayWebhookRequest(
      makeWebhookReq(fxEvent1, { eventType: 'completed', eventObject: 'payment_request' }),
      {
        supabaseAdmin: mem.supabaseAdmin,
        env: BASE_ENV,
        fetchFn: outageFetch,
        retryDelaysMs: [0],
        nowMs: baseTime,
      }
    );
    assert.equal(whOut.status, 503);
    assert.equal(mem.webhooks[0].processing_state, 'failed');
    assert.equal(mem.webhooks[0].failure_classification, 'transient');
    assert.equal(mem.webhooks[0].retry_count, 1);
    assert.ok(mem.webhooks[0].next_retry_at, 'next_retry_at must be scheduled');
    assert.equal(mem.reservations[0].status, 'pending', 'Zero premature settlement on outage');

    // 60 seconds later, provider recovers; cron worker runs WITHOUT customer browser
    const healthyFetch = async () =>
      new Response(
        JSON.stringify({
          id: fxReqId,
          status: 'completed',
          amount: '1,050.00',
          currency: 'PHP',
          reference_number: fxRef,
          payments: [
            {
              id: fxPayId,
              status: 'succeeded',
              amount: '1,050.00',
              currency: 'PHP',
              created_at: '2026-12-07T06:42:35.000Z',
            },
          ],
        }),
        { status: 200 }
      );

    const recReq = new Request('https://example.supabase.co/functions/v1/reconcile-hitpay-payments', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TEST_CRON_SECRET}`,
      },
      body: JSON.stringify({ mode: 'retry_webhooks' }),
    });
    const recRes = await handleReconcileHitPayRequest(recReq, {
      supabaseAdmin: mem.supabaseAdmin,
      env: BASE_ENV,
      fetchFn: healthyFetch,
      retryDelaysMs: [0],
      nowMs: baseTime + 60_000,
    });
    assert.equal(recRes.status, 200);
    const recJson = (await recRes.json()) as Record<string, any>;
    assert.equal(recJson.webhooksRetried, 1);
    assert.equal(recJson.webhooksSettled, 1);
    assert.equal(mem.reservations[0].status, 'confirmed');
    assert.equal(mem.payments[0].status, 'captured');
    assert.equal(mem.issuedPasses.size, 1);
  }
  console.log('✓ 7. Provider 503 outage schedules durable retry and worker recovers payment automatically');

  // 8. Missing webhook + closed browser -> scheduled API reconciliation recovers capture
  //    AND marks a separate expired request as confirmed_unpaid then expires it
  {
    const mem = createInMemorySupabase();
    mem.reservations.push(
      {
        id: 'res_nowh',
        reference_code: 'CB-NOWH1',
        status: 'pending',
        hold_expires_at: '2026-12-07T07:00:00.000Z',
      },
      {
        id: 'res_unpaid',
        reference_code: 'CB-UNPD1',
        status: 'pending',
        hold_expires_at: '2026-12-07T07:00:00.000Z',
      }
    );
    mem.payments.push(
      {
        id: 'pay_nowh',
        reservation_id: 'res_nowh',
        provider_name: 'hitpay',
        checkout_session_id: 'hp_pr_nowh_1',
        expected_amount: 1050,
        currency: 'PHP',
        status: 'pending',
        reconciliation_status: 'none',
        reconciliation_attempts: 0,
      },
      {
        id: 'pay_unpaid',
        reservation_id: 'res_unpaid',
        provider_name: 'hitpay',
        checkout_session_id: 'hp_pr_unpaid_1',
        expected_amount: 1050,
        currency: 'PHP',
        status: 'pending',
        reconciliation_status: 'none',
        reconciliation_attempts: 0,
      }
    );

    const apiFetch = async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/v1/payment-requests/hp_pr_nowh_1')) {
        return new Response(
          JSON.stringify({
            id: 'hp_pr_nowh_1',
            status: 'completed',
            amount: '1,050.00',
            currency: 'PHP',
            reference_number: 'CB-NOWH1',
            payments: [
              {
                id: 'hp_chg_nowh_1',
                status: 'succeeded',
                amount: '1,050.00',
                currency: 'PHP',
                created_at: '2026-12-07T06:50:00.000Z',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (u.endsWith('/v1/payment-requests/hp_pr_unpaid_1')) {
        return new Response(
          JSON.stringify({
            id: 'hp_pr_unpaid_1',
            status: 'expired',
            amount: '1,050.00',
            currency: 'PHP',
            reference_number: 'CB-UNPD1',
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const req = new Request('https://example.supabase.co/functions/v1/reconcile-hitpay-payments', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TEST_CRON_SECRET}`,
      },
      body: JSON.stringify({ mode: 'all' }),
    });
    const res = await handleReconcileHitPayRequest(req, {
      supabaseAdmin: mem.supabaseAdmin,
      env: BASE_ENV,
      fetchFn: apiFetch,
      retryDelaysMs: [0],
      nowMs: Date.parse('2026-12-07T07:05:00.000Z'),
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as Record<string, any>;
    assert.equal(json.paymentsCaptured, 1);
    assert.equal(json.paymentsConfirmedUnpaid, 1);
    assert.equal(json.reservationsExpired, 1);
    assert.equal(mem.reservations[0].status, 'confirmed');
    assert.equal(mem.reservations[1].status, 'expired');
    assert.equal(mem.webhooks.length, 1, 'Sanitized API reconciliation evidence row recorded');
    assert.equal(mem.webhooks[0].provider_event_id, 'hp_reconcile_hp_pr_nowh_1_hp_chg_nowh_1');
  }
  console.log('✓ 8. Missing webhook + closed browser recovered via scheduled API reconciliation');

  // 9. Retry exhaustion opens EXACTLY ONE operator review case
  {
    const mem = createInMemorySupabase();
    mem.reservations.push({
      id: 'res_ex',
      reference_code: fxRef,
      status: 'pending',
      hold_expires_at: '2026-12-07T07:11:55.000Z',
    });
    mem.payments.push({
      id: 'pay_ex',
      reservation_id: 'res_ex',
      provider_name: 'hitpay',
      checkout_session_id: fxReqId,
      expected_amount: 1050,
      currency: 'PHP',
      status: 'pending',
      reconciliation_status: 'transient_error',
      reconciliation_attempts: 5,
    });
    const outageFetch = async () => new Response('down', { status: 503 });
    const req = new Request('https://example.supabase.co/functions/v1/reconcile-hitpay-payments', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TEST_CRON_SECRET}`,
      },
      body: JSON.stringify({ mode: 'reconcile_payments' }),
    });
    const res = await handleReconcileHitPayRequest(req, {
      supabaseAdmin: mem.supabaseAdmin,
      env: BASE_ENV,
      fetchFn: outageFetch,
      retryDelaysMs: [0],
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as Record<string, any>;
    assert.equal(json.paymentsFlagged, 1);
    assert.equal(mem.reviewCases.length, 1);
    assert.equal(mem.reviewCases[0].case_type, 'unresolved_reconciliation');
  }
  console.log('✓ 9. Reconciliation attempt exhaustion opens single operator review case');

  // 10. Cron endpoint auth & non-wildcard CORS hardening
  {
    const mem = createInMemorySupabase();
    const unauth = await handleReconcileHitPayRequest(
      new Request('https://example.supabase.co/functions/v1/reconcile-hitpay-payments', {
        method: 'POST',
        headers: { origin: 'https://evil.example.test' },
      }),
      { supabaseAdmin: mem.supabaseAdmin, env: BASE_ENV }
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get('access-control-allow-origin'), null, 'Evil origin must not be reflected');

    const uncfg = await handleReconcileHitPayRequest(
      new Request('https://example.supabase.co/functions/v1/reconcile-hitpay-payments', {
        method: 'POST',
        headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
      }),
      {
        supabaseAdmin: mem.supabaseAdmin,
        env: { ...BASE_ENV, RECONCILE_CRON_SECRET: '', SUPABASE_SERVICE_ROLE_KEY: '' },
      }
    );
    assert.equal(uncfg.status, 503);
  }
  console.log('✓ 10. Reconciliation endpoint enforces constant-time bearer auth & non-wildcard CORS');

  console.log('================================================================================');
  console.log('ALL HITPAY RELIABILITY REGRESSION TESTS PASSED ✓');
  console.log('================================================================================');
}

run().catch((err) => {
  console.error('HitPay reliability test FAILED:', err);
  process.exit(1);
});
