// ==============================================================================
// LockaCourt — Paid Open Play Edge Handler & HitPay Reconciliation E2E Suite
// File: tests/payments/open-play-paid-registration.test.ts
//
// Wires the REAL Edge Function handlers:
//   - handleCreateCheckoutSessionRequest
//   - handleHitPayWebhookRequest
//   - handleReconcileHitPayRequest
// against a REAL PGlite PostgreSQL database running migrations 001..010b and a
// sandbox HitPay API mock fetchFn.
// ==============================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';

import { handleCreateCheckoutSessionRequest } from '../../supabase/functions/create-checkout-session/handler';
import { handleHitPayWebhookRequest } from '../../supabase/functions/hitpay-webhook/handler';
import { handleReconcileHitPayRequest } from '../../supabase/functions/reconcile-hitpay-payments/handler';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const MIGRATIONS = [
  '001_initial_schema.sql',
  '002_secure_reservation_operations.sql',
  '003_booking_confirmation.sql',
  '004_abuse_prevention_and_idempotency.sql',
  '005_financial_core_and_constraints.sql',
  '005a1_financial_journal_engine.sql',
  '005a2_financial_ledger_hardening.sql',
  '005b_payments_payouts_infrastructure.sql',
  '005b1_existing_infrastructure_hardening.sql',
  '005c_booking_payment_integration.sql',
  '005d_financial_reconciliation_audit.sql',
  '005e_hitpay_sandbox_support.sql',
  '005f_hitpay_security_hardening.sql',
  '005g_hitpay_refund_linkage_hardening.sql',
  '006a_equipment_catalog_and_storage.sql',
  '006b_guest_rental_checkout.sql',
  '007a_open_play_core_and_court_allocations.sql',
  '007b_open_play_audit_corrections.sql',
  '008a_financial_infrastructure_recovery.sql',
  '008b_service_role_payment_status_permissions.sql',
  '009a_booking_recovery_qr_pass_and_checkin.sql',
  '009b_hitpay_payment_reliability_and_reconciliation.sql',
  '010a_open_play_customer_registrations.sql',
  '010b_open_play_paid_registrations.sql',
];

const TEST_SALT = 'fx_sandbox_webhook_salt_000000000000';
const TEST_API_KEY = 'fx_sandbox_api_key_000000000000';
const TEST_CRON_SECRET = 'fx_reconcile_cron_secret_000000000000';
const TEST_SVC_KEY = 'fx_service_role_key_000000000000';

const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://sandbox-test.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: TEST_SVC_KEY,
  APP_BASE_URL: 'https://lockacourt.com',
  HITPAY_ENV: 'sandbox',
  HITPAY_SANDBOX_API_URL: 'https://api.sandbox.hit-pay.com',
  HITPAY_SANDBOX_API_KEY: TEST_API_KEY,
  HITPAY_SANDBOX_WEBHOOK_SALT: TEST_SALT,
  RECONCILE_CRON_SECRET: TEST_CRON_SECRET,
  ACTIVE_PAYMENT_PROVIDER: 'hitpay',
  ALLOWED_PAYMENT_PROVIDERS: 'hitpay',
};

function signWebhook(rawBody: string): string {
  return crypto.createHmac('sha256', TEST_SALT).update(rawBody, 'utf8').digest('hex');
}

function createPgliteSupabaseAdmin(
  db: PGlite,
  jwtToUser: Record<string, { id: string; email?: string; is_anonymous?: boolean }>
) {
  function splitTopLevelCommas(expr: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 0) {
        out.push(expr.slice(start, i).trim());
        start = i + 1;
      }
    }
    const tail = expr.slice(start).trim();
    if (tail) out.push(tail);
    return out;
  }

  function compileOrClause(clause: string, params: unknown[]): string {
    if (clause.startsWith('and(') && clause.endsWith(')')) {
      return (
        '(' +
        splitTopLevelCommas(clause.slice(4, -1))
          .map((sub) => compileOrClause(sub, params))
          .join(' AND ') +
        ')'
      );
    }
    if (clause.startsWith('or(') && clause.endsWith(')')) {
      return (
        '(' +
        splitTopLevelCommas(clause.slice(3, -1))
          .map((sub) => compileOrClause(sub, params))
          .join(' OR ') +
        ')'
      );
    }
    const firstDot = clause.indexOf('.');
    const secondDot = clause.indexOf('.', firstDot + 1);
    const col = clause.slice(0, firstDot).replace(/[^a-z0-9_]/gi, '');
    const op = clause.slice(firstDot + 1, secondDot);
    const val = clause.slice(secondDot + 1);

    if (op === 'is' && val === 'null') return `"${col}" IS NULL`;
    if (op === 'eq') {
      params.push(val);
      return `"${col}"::text = $${params.length}`;
    }
    if (op === 'lt') {
      params.push(Number(val));
      return `"${col}" < $${params.length}`;
    }
    if (op === 'lte') {
      params.push(val);
      return `"${col}" <= $${params.length}::timestamptz`;
    }
    if (op === 'in' && val.startsWith('(') && val.endsWith(')')) {
      const items = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim());
      params.push(items);
      return `"${col}"::text = ANY($${params.length}::text[])`;
    }
    return 'TRUE';
  }

  const from = (table: string) => {
    const safeTable = table.replace(/[^a-z0-9_]/gi, '');
    const whereSql: string[] = [];
    const params: unknown[] = [];
    let selectCols = '*';
    let orderSql = '';
    let limitSql = '';
    let insertObj: Record<string, unknown> | null = null;
    let updateObj: Record<string, unknown> | null = null;

    const buildWhere = () => (whereSql.length > 0 ? `WHERE ${whereSql.join(' AND ')}` : '');

    const runQuery = async (singleMode: 'many' | 'single' | 'maybeSingle') => {
      try {
        if (insertObj) {
          const cols = Object.keys(insertObj);
          const vals = cols.map((c) => {
            const v = insertObj![c];
            params.push(v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
            return `$${params.length}${v !== null && typeof v === 'object' ? '::jsonb' : ''}`;
          });
          const sql = `INSERT INTO public."${safeTable}" (${cols
            .map((c) => `"${c}"`)
            .join(', ')}) VALUES (${vals.join(', ')}) RETURNING ${selectCols}`;
          const res = await db.query(sql, params);
          return singleMode === 'many'
            ? { data: res.rows, error: null }
            : { data: res.rows[0] ?? null, error: null };
        }

        if (updateObj) {
          const sets = Object.keys(updateObj).map((c) => {
            const v = updateObj![c];
            params.push(v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
            return `"${c}" = $${params.length}${v !== null && typeof v === 'object' ? '::jsonb' : ''}`;
          });
          const sql = `UPDATE public."${safeTable}" SET ${sets.join(', ')} ${buildWhere()} RETURNING ${selectCols}`;
          const res = await db.query(sql, params);
          if (singleMode === 'single' && res.rows.length === 0) {
            return { data: null, error: { message: 'Row not found' } };
          }
          return singleMode === 'many'
            ? { data: res.rows, error: null }
            : { data: res.rows[0] ?? null, error: null };
        }

        const sql = `SELECT ${selectCols} FROM public."${safeTable}" ${buildWhere()} ${orderSql} ${limitSql}`;
        const res = await db.query(sql, params);
        if (singleMode === 'single') {
          if (res.rows.length === 0) return { data: null, error: { message: 'Row not found' } };
          return { data: res.rows[0], error: null };
        }
        if (singleMode === 'maybeSingle') {
          return { data: res.rows[0] ?? null, error: null };
        }
        return { data: res.rows, error: null };
      } catch (err: any) {
        return {
          data: null,
          error: { code: err?.code, message: String(err?.message || err) },
        };
      }
    };

    const builder: any = {
      select(cols: string = '*') {
        selectCols = cols;
        return builder;
      },
      insert(row: Record<string, unknown>) {
        insertObj = row;
        return builder;
      },
      update(patch: Record<string, unknown>) {
        updateObj = patch;
        return builder;
      },
      eq(col: string, val: unknown) {
        const c = col.replace(/[^a-z0-9_]/gi, '');
        params.push(val);
        whereSql.push(`"${c}"::text = $${params.length}::text`);
        return builder;
      },
      is(col: string, val: unknown) {
        const c = col.replace(/[^a-z0-9_]/gi, '');
        if (val === null) whereSql.push(`"${c}" IS NULL`);
        else {
          params.push(val);
          whereSql.push(`"${c}" = $${params.length}`);
        }
        return builder;
      },
      in(col: string, vals: unknown[]) {
        const c = col.replace(/[^a-z0-9_]/gi, '');
        params.push(vals.map(String));
        whereSql.push(`"${c}"::text = ANY($${params.length}::text[])`);
        return builder;
      },
      not(col: string, op: string, val: unknown) {
        const c = col.replace(/[^a-z0-9_]/gi, '');
        if (op === 'like') {
          params.push(String(val));
          whereSql.push(`"${c}" NOT LIKE $${params.length}`);
        }
        return builder;
      },
      or(expr: string) {
        const branches = splitTopLevelCommas(expr).map((b) => compileOrClause(b, params));
        whereSql.push(`(${branches.join(' OR ')})`);
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        const c = col.replace(/[^a-z0-9_]/gi, '');
        orderSql = `ORDER BY "${c}" ${opts?.ascending === false ? 'DESC' : 'ASC'}`;
        return builder;
      },
      limit(n: number) {
        limitSql = `LIMIT ${Math.max(1, Number(n))}`;
        return builder;
      },
      single: () => runQuery('single'),
      maybeSingle: () => runQuery('maybeSingle'),
      then: (resolve: (v: any) => any, reject?: (e: any) => any) =>
        runQuery('many').then(resolve, reject),
    };

    return builder;
  };

  return {
    auth: {
      async getUser(jwt: string) {
        const u = jwtToUser[jwt];
        if (!u) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user: u }, error: null };
      },
    },
    from,
    async rpc(fn: string, params: Record<string, unknown> = {}) {
      await db.exec('BEGIN');
      try {
        await db.exec('SET LOCAL ROLE service_role');
        await db.exec(`SELECT set_config('request.jwt.claim.role', 'service_role', true)`);
        const keys = Object.keys(params);
        const argsSql = keys
          .map((k, idx) => {
            const v = params[k];
            const cast =
              k === 'p_metadata' || k === 'p_refund_evidence' || k === 'p_rentals'
                ? '::jsonb'
                : '';
            return `${k} => $${idx + 1}${cast}`;
          })
          .join(', ');
        const vals = keys.map((k) => {
          const v = params[k];
          if (v === undefined) return null;
          if (v !== null && typeof v === 'object') return JSON.stringify(v);
          return v;
        });
        const sql = `SELECT public.${fn}(${argsSql}) AS res`;
        const r = await db.query<{ res: any }>(sql, vals);
        await db.exec('COMMIT');
        return { data: r.rows[0]?.res ?? null, error: null };
      } catch (err: any) {
        try {
          await db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        return {
          data: null,
          error: { code: err?.code, message: String(err?.message || err) },
        };
      }
    },
  };
}

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

async function main() {
  console.log('\n=== LockaCourt Paid Open Play Edge + Reconciliation E2E Tests ===\n');

  const db = new PGlite({ extensions: { uuid_ossp, pgcrypto, btree_gist } });
  await db.exec(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE EXTENSION IF NOT EXISTS "pgcrypto";
    CREATE EXTENSION IF NOT EXISTS "btree_gist";
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT);
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
    $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT ALL ON TABLE auth.users TO anon, authenticated, service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;
  `);

  for (const file of MIGRATIONS) {
    await db.exec(fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8'));
  }

  const OWNER = 'aaaa1111-1111-4111-8111-111111111101';
  const P1 = 'bbbb1111-1111-4111-8111-111111111101';
  const P2 = 'bbbb1111-1111-4111-8111-111111111102';
  const ORG = 'cccc1111-1111-4111-8111-111111111101';
  const FAC = 'dddd1111-1111-4111-8111-111111111101';
  const COURT = 'eeee1111-1111-4111-8111-111111111101';
  const COURT2 = 'eeee1111-1111-4111-8111-111111111102';
  const SESS_1 = 'ffff1111-1111-4111-8111-111111111101';
  const SESS_LAST = 'ffff1111-1111-4111-8111-111111111102';

  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OWNER}', 'owner@lockacourt.test'),
      ('${P1}', 'player1@lockacourt.test'),
      ('${P2}', 'player2@lockacourt.test');
    INSERT INTO public.organizations (id, name, slug) VALUES ('${ORG}', 'E2E Org', 'e2e-org');
    INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('${ORG}', '${OWNER}', 'owner');
    INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo)
      VALUES ('${FAC}', '${ORG}', 'BGC Rally Club', 'bgc-rally-club', 'BGC', TRUE, FALSE);
    INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
      ('${COURT}', '${FAC}', 'Court 1', 'Pickleball', 600, TRUE),
      ('${COURT2}', '${FAC}', 'Court 2', 'Pickleball', 750, TRUE);
    INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled, default_hold_minutes)
      VALUES ('${FAC}', '${ORG}', TRUE, 15)
      ON CONFLICT (facility_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;
    INSERT INTO public.open_play_sessions (
      id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
      session_date, start_time, end_time, registration_opens_at, registration_closes_at,
      price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by
    ) VALUES
      (
        '${SESS_1}', '${ORG}', '${FAC}', 'Paid Open Play ₱350', 'Pickleball', 'all_levels', 'paddle_rack',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 17:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 19:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour', now() + interval '24 hours',
        350.00, 'PHP', 1, 4, 'draft', FALSE, '${OWNER}'
      ),
      (
        '${SESS_LAST}', '${ORG}', '${FAC}', 'Last-Spot Paid Session ₱500', 'Pickleball', 'intermediate', 'winners_stay',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 3),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 3)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 3)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour', now() + interval '24 hours',
        500.00, 'PHP', 1, 1, 'draft', FALSE, '${OWNER}'
      );
  `);

  for (const sid of [SESS_1, SESS_LAST]) {
    await db.query(
      `INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid)`,
      [sid, ORG, FAC, COURT]
    );
  }

  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${OWNER}', true);`);
  for (const sid of [SESS_1, SESS_LAST]) {
    await db.query(`SELECT public.publish_open_play_session($1::uuid)`, [sid]);
  }
  await db.exec('COMMIT');

  const supabaseAdmin = createPgliteSupabaseAdmin(db, {
    'jwt-player-1': { id: P1, email: 'player1@lockacourt.test' },
    'jwt-player-2': { id: P2, email: 'player2@lockacourt.test' },
  });

  // HitPay Sandbox API double
  const hitpayRequests = new Map<string, Record<string, any>>();
  let hitpayPostCount = 0;
  let hpSeq = 1;

  const hitpayFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();

    if (method === 'POST' && url.endsWith('/v1/payment-requests')) {
      hitpayPostCount++;
      const reqId = `9b1deb4d-3b7d-4bad-9bdd-2b0d7b3d000${hpSeq++}`;
      const bodyStr = String(init?.body || '{}');
      const params = new URLSearchParams(bodyStr);
      const amount = params.get('amount') || '0.00';
      const ref = params.get('reference_number') || '';
      const checkoutUrl = `https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/${reqId}`;
      const rec = {
        id: reqId,
        amount,
        currency: 'PHP',
        reference_number: ref,
        status: 'pending',
        url: checkoutUrl,
        payments: [] as any[],
      };
      hitpayRequests.set(reqId, rec);
      return new Response(JSON.stringify(rec), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (method === 'GET' && url.includes('/v1/payment-requests/')) {
      const reqId = url.split('/v1/payment-requests/')[1].split('?')[0];
      const rec = hitpayRequests.get(reqId);
      if (!rec) return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
      return new Response(JSON.stringify(rec), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (method === 'GET' && url.includes('/v1/refund/')) {
      const refId = url.split('/v1/refund/')[1].split('?')[0];
      if (refId === 'hp_ref_op_e2e_1') {
        const p1Req = Array.from(hitpayRequests.values())[0];
        return new Response(
          JSON.stringify({
            id: refId,
            payment_id: p1Req.payments[0]?.id,
            status: 'succeeded',
            currency: 'PHP',
            amount_refunded: '350.00',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    }

    return new Response(JSON.stringify({ message: 'Unhandled mock route' }), { status: 404 });
  };

  // 1. Rejects unauthenticated Open Play checkout
  await test('1. create-checkout-session rejects unauthenticated Open Play call with 401', async () => {
    const res = await handleCreateCheckoutSessionRequest(
      new Request('https://example.supabase.co/functions/v1/create-checkout-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'idem_anon_op_reject_001',
        },
        body: JSON.stringify({
          target_type: 'open_play',
          open_play_session_id: SESS_1,
        }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch }
    );
    assert.equal(res.status, 401);
  });

  // 2. Creates authoritative hold + HitPay request, reuses on retry, confirms via reconciliation without webhook
  let p1SessId = '';
  let p1ConfCode = '';
  await test('2. Pay-to-Join uses DB price, reuses existing checkout on retry, and reconciler confirms if webhook missed', async () => {
    const res1 = await handleCreateCheckoutSessionRequest(
      new Request('https://example.supabase.co/functions/v1/create-checkout-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer jwt-player-1',
          'idempotency-key': 'idem_p1_op_checkout_001',
        },
        body: JSON.stringify({
          target_type: 'open_play',
          open_play_session_id: SESS_1,
          // Attempted tampered price should be completely ignored
          expected_amount: 1,
        }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch }
    );
    assert.equal(res1.status, 200);
    const body1 = await res1.json();
    assert.equal(body1.expected_amount, 350);
    assert.match(body1.confirmation_code, /^OP-[0-9A-F]{8}$/);
    assert.match(body1.checkout_url, /^https:\/\/securecheckout\.sandbox\.hit-pay\.com\//);
    p1SessId = body1.checkout_session_id;
    p1ConfCode = body1.confirmation_code;
    assert.equal(hitpayPostCount, 1);

    // Retry checkout -> must reuse existing checkout_url with ZERO extra HitPay POST
    const resRetry = await handleCreateCheckoutSessionRequest(
      new Request('https://example.supabase.co/functions/v1/create-checkout-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer jwt-player-1',
          'idempotency-key': 'idem_p1_op_checkout_retry_002',
        },
        body: JSON.stringify({
          target_type: 'open_play',
          open_play_session_id: SESS_1,
        }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch }
    );
    assert.equal(resRetry.status, 200);
    const bodyRetry = await resRetry.json();
    assert.equal(bodyRetry.reused, true);
    assert.equal(bodyRetry.checkout_session_id, p1SessId);
    assert.equal(bodyRetry.checkout_url, body1.checkout_url);
    assert.equal(hitpayPostCount, 1, 'Retry must not create a duplicate HitPay payment request');

    // Simulate customer completing payment on HitPay while browser closes & webhook never arrives
    const hpRec = hitpayRequests.get(p1SessId)!;
    hpRec.status = 'completed';
    hpRec.payments = [
      {
        id: 'hp_pay_op_e2e_1',
        status: 'succeeded',
        amount: '350.00',
        currency: 'PHP',
      },
    ];

    const reconRes = await handleReconcileHitPayRequest(
      new Request('https://example.supabase.co/functions/v1/reconcile-hitpay-payments', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${TEST_CRON_SECRET}`,
        },
        body: JSON.stringify({ mode: 'reconcile_payments', checkout_session_id: p1SessId }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch, retryDelaysMs: [0] }
    );
    assert.equal(reconRes.status, 200);
    const reconJson = await reconRes.json();
    assert.equal(reconJson.paymentsCaptured, 1);

    const regRow = await db.query<{ status: string }>(
      `SELECT status FROM public.open_play_registrations WHERE confirmation_code = $1`,
      [p1ConfCode]
    );
    assert.equal(regRow.rows[0].status, 'confirmed');
  });

  // 3. Last-spot expiry -> Reassignment -> Late HitPay webhook opens Account 2030 review case
  await test('3. Reconciler expires stale hold, Player 2 takes last spot, late HitPay webhook posts 2030 liability', async () => {
    const r1 = await handleCreateCheckoutSessionRequest(
      new Request('https://example.supabase.co/functions/v1/create-checkout-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer jwt-player-1',
          'idempotency-key': 'idem_last_p1_00001',
        },
        body: JSON.stringify({ target_type: 'open_play', open_play_session_id: SESS_LAST }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch }
    );
    assert.equal(r1.status, 200);
    const j1 = await r1.json();

    // Competing Player 2 rejected 409 while held
    const r2Blocked = await handleCreateCheckoutSessionRequest(
      new Request('https://example.supabase.co/functions/v1/create-checkout-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer jwt-player-2',
          'idempotency-key': 'idem_last_p2_block_01',
        },
        body: JSON.stringify({ target_type: 'open_play', open_play_session_id: SESS_LAST }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch }
    );
    assert.equal(r2Blocked.status, 409);

    // Expire Player 1's hold and run scheduled reconciliation + expiry
    await db.query(
      `UPDATE public.open_play_registrations SET hold_expires_at = now() - interval '45 minutes' WHERE id = $1::uuid`,
      [j1.open_play_registration_id]
    );
    await db.query(
      `UPDATE public.payments SET expires_at = now() - interval '45 minutes' WHERE id = $1::uuid`,
      [j1.payment_id]
    );

    const expireRes = await handleReconcileHitPayRequest(
      new Request('https://example.supabase.co/functions/v1/reconcile-hitpay-payments', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${TEST_CRON_SECRET}`,
        },
        body: JSON.stringify({ mode: 'expire_ready' }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch, retryDelaysMs: [0] }
    );
    assert.equal(expireRes.status, 200);
    const expireJson = await expireRes.json();
    assert.ok(expireJson.openPlayHoldsExpired >= 1);

    // Player 2 acquires freed spot and pays via HitPay webhook
    const r2 = await handleCreateCheckoutSessionRequest(
      new Request('https://example.supabase.co/functions/v1/create-checkout-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer jwt-player-2',
          'idempotency-key': 'idem_last_p2_win_001',
        },
        body: JSON.stringify({ target_type: 'open_play', open_play_session_id: SESS_LAST }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch }
    );
    assert.equal(r2.status, 200);
    const j2 = await r2.json();

    const hp2 = hitpayRequests.get(j2.checkout_session_id)!;
    hp2.status = 'completed';
    hp2.payments = [{ id: 'hp_pay_last_2', status: 'succeeded', amount: '500.00', currency: 'PHP' }];
    const whBody2 = JSON.stringify({
      id: 'evt_last_p2',
      payment_request_id: j2.checkout_session_id,
      payment_id: 'hp_pay_last_2',
      status: 'completed',
      amount: '500.00',
      currency: 'PHP',
      reference_number: j2.confirmation_code,
    });
    const whRes2 = await handleHitPayWebhookRequest(
      new Request('https://example.supabase.co/functions/v1/hitpay-webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'hitpay-event-type': 'payment_request.completed',
          'hitpay-signature': signWebhook(whBody2),
        },
        body: whBody2,
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch, retryDelaysMs: [0] }
    );
    assert.equal(whRes2.status, 200);

    // Now Player 1's late payment completes at HitPay & fires webhook
    const hp1 = hitpayRequests.get(j1.checkout_session_id)!;
    hp1.status = 'completed';
    hp1.payments = [{ id: 'hp_pay_late_1', status: 'succeeded', amount: '500.00', currency: 'PHP' }];
    const whBodyLate = JSON.stringify({
      id: 'evt_last_p1_late',
      payment_request_id: j1.checkout_session_id,
      payment_id: 'hp_pay_late_1',
      status: 'completed',
      amount: '500.00',
      currency: 'PHP',
      reference_number: j1.confirmation_code,
    });
    const whResLate = await handleHitPayWebhookRequest(
      new Request('https://example.supabase.co/functions/v1/hitpay-webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'hitpay-event-type': 'payment_request.completed',
          'hitpay-signature': signWebhook(whBodyLate),
        },
        body: whBodyLate,
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch, retryDelaysMs: [0] }
    );
    assert.equal(whResLate.status, 200);
    const lateJson = await whResLate.json();
    assert.equal(lateJson.outcome, 'late_payment_liability_recorded');
    assert.equal(lateJson.requires_refund, true);

    // Verify SESS_LAST confirmed count stays capped at max_participants (1) and 1 review case opened
    const capCheck = await db.query<{ c: number; max_p: number }>(
      `SELECT confirmed_participants_count AS c, max_participants AS max_p FROM public.open_play_sessions WHERE id = $1::uuid`,
      [SESS_LAST]
    );
    assert.equal(capCheck.rows[0].c, 1);
    assert.equal(capCheck.rows[0].max_p, 1);

    const caseCount = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM public.payment_review_cases WHERE open_play_registration_id = $1::uuid`,
      [j1.open_play_registration_id]
    );
    assert.equal(Number(caseCount.rows[0].cnt), 1);
  });

  // 4. Refund webhook on Open Play payment
  await test('4. HitPay refund webhook reverses settled Open Play registration cleanly', async () => {
    const refBody = JSON.stringify({
      id: 'evt_refund_op_1',
      refund_id: 'hp_ref_op_e2e_1',
      payment_id: 'hp_pay_op_e2e_1',
      payment_request_id: p1SessId,
      status: 'refunded',
      amount: '350.00',
      refund_amount: '350.00',
      currency: 'PHP',
    });
    const refRes = await handleHitPayWebhookRequest(
      new Request('https://example.supabase.co/functions/v1/hitpay-webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'hitpay-event-type': 'charge.updated',
          'hitpay-signature': signWebhook(refBody),
        },
        body: refBody,
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch, retryDelaysMs: [0] }
    );
    assert.equal(refRes.status, 200);
    const regRow = await db.query<{ status: string }>(
      `SELECT status FROM public.open_play_registrations WHERE confirmation_code = $1`,
      [p1ConfCode]
    );
    assert.equal(regRow.rows[0].status, 'cancelled');
  });

  // 5. Private booking regression check via Edge handlers
  await test('5. Private booking checkout + HitPay webhook remains 100% healthy through updated handlers', async () => {
    const dRes = await db.query<{ d: string }>(
      `SELECT ((now() AT TIME ZONE 'Asia/Manila')::date + 8)::text AS d`
    );
    const privRes = await handleCreateCheckoutSessionRequest(
      new Request('https://example.supabase.co/functions/v1/create-checkout-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'idem_priv_e2e_regression_1',
        },
        body: JSON.stringify({
          facility_id: FAC,
          court_id: COURT2,
          customer_name: 'Maria Clara',
          customer_email: 'maria@example.com',
          booking_date: dRes.rows[0].d,
          start_time: `${dRes.rows[0].d}T09:00:00+08:00`,
          duration_minutes: 60,
          provider_name: 'hitpay',
        }),
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch }
    );
    assert.equal(privRes.status, 200);
    const privJson = await privRes.json();

    const hpPriv = hitpayRequests.get(privJson.checkout_session_id)!;
    hpPriv.status = 'completed';
    hpPriv.payments = [{ id: 'hp_pay_priv_e2e', status: 'succeeded', amount: '750.00', currency: 'PHP' }];
    const whBody = JSON.stringify({
      id: 'evt_priv_e2e_1',
      payment_request_id: privJson.checkout_session_id,
      payment_id: 'hp_pay_priv_e2e',
      status: 'completed',
      amount: '750.00',
      currency: 'PHP',
      reference_number: privJson.reference_code,
    });
    const whPriv = await handleHitPayWebhookRequest(
      new Request('https://example.supabase.co/functions/v1/hitpay-webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'hitpay-event-type': 'payment_request.completed',
          'hitpay-signature': signWebhook(whBody),
        },
        body: whBody,
      }),
      { supabaseAdmin, env: ENV, fetchFn: hitpayFetch, retryDelaysMs: [0] }
    );
    assert.equal(whPriv.status, 200);
    const whJson = await whPriv.json();
    assert.equal(whJson.outcome, 'confirmed_and_settled');
    assert.equal(whJson.target_type, 'reservation');
  });

  await db.close();
  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
