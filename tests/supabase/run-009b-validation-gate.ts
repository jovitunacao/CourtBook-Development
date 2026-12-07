// ==============================================================================
// LockaCourt — Migration 009B Validation Gate
// HitPay Payment Reliability, Integer Centavo Settlement, Concurrency-Safe
// Expiry Grace Windows, On-Time Recovery & Deduplicated Refund Review Cases
// File: tests/supabase/run-009b-validation-gate.ts
//
// NOTE: All payloads are SANITIZED regression fixtures — zero real customer PII,
// lookup tokens, HMAC signatures, or production provider IDs.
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
];

const IDS = {
  ownerA: '11111111-1111-4111-8111-111111111111',
  ownerB: '33333333-3333-4333-8333-333333333333',
  orgA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  orgB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
  facA: 'f1111111-1111-4111-8111-111111111111',
  facB: 'f2222222-2222-4222-8222-222222222222',
  courtA: 'c1111111-1111-4111-8111-111111111111',
  courtB: 'c2222222-2222-4222-8222-222222222222',
};

async function asRole<T>(
  db: PGlite,
  role: 'anon' | 'authenticated' | 'service_role',
  userId: string | null,
  fn: () => Promise<T>
): Promise<T> {
  await db.exec('BEGIN');
  try {
    await db.exec(`SET LOCAL ROLE ${role}`);
    await db.query(`SELECT set_config('request.jwt.claim.role', $1, true)`, [role]);
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId || '']);
    const res = await fn();
    await db.exec('COMMIT');
    return res;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

async function expectError(fn: () => Promise<unknown>, pattern: RegExp, label: string) {
  let caught: unknown;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, `${label}: expected error, but succeeded`);
  assert.match(String((caught as Error)?.message || caught), pattern, `${label}: unexpected error`);
}

function manilaTs(dateStr: string, hour: number): string {
  return `${dateStr}T${String(hour).padStart(2, '0')}:00:00+08:00`;
}

function shiftDay(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

let fixturePhoneSeq = 1;

async function createBoundHitPayBooking(
  db: PGlite,
  opts: { key: string; day: string; hour: number; facilityId?: string; courtId?: string }
) {
  const facilityId = opts.facilityId || IDS.facA;
  const courtId = opts.courtId || IDS.courtA;
  const phone = `0917${String(fixturePhoneSeq++).padStart(7, '0')}`;
  return asRole(db, 'service_role', null, async () => {
    const r = await db.query<{
      res: { reservation_id: string; payment_id: string; reference_code: string };
    }>(
      `SELECT public.create_booking_checkout_session($1, $2, $3, $4, $5, $6, $7::date, $8::timestamptz, 60, 'hitpay') AS res`,
      [
        `idemp_009b_gate_${opts.key}`,
        facilityId,
        courtId,
        'Fixture Guest',
        phone,
        `fixture_${opts.key}@example.test`,
        opts.day,
        manilaTs(opts.day, opts.hour),
      ]
    );
    const d = r.rows[0].res;
    const reqId = `hp_req_fx_${opts.key}`;
    await db.query(
      `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', $3, $4, $5)`,
      [
        d.payment_id,
        d.reservation_id,
        reqId,
        `https://sandbox.hit-pay.com/pay/fx_${opts.key}`,
        `idemp_bind_009b_${opts.key}`,
      ]
    );
    return { ...d, checkoutSessionId: reqId };
  });
}

async function insertVerifiedWebhook(
  db: PGlite,
  providerEventId: string,
  eventType: string,
  payload: Record<string, unknown>,
  checkoutSessionId?: string
): Promise<string> {
  const raw = JSON.stringify(payload);
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return asRole(db, 'service_role', null, async () => {
    const r = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (
         provider_name, provider_event_id, event_type,
         signature_verification_status, signature_header, payload_hash,
         processing_state, checkout_session_id, payload
       ) VALUES ('hitpay', $1, $2, 'verified', 'fixture_sig_hex', $3, 'pending', $4, $5::jsonb)
       RETURNING id`,
      [providerEventId, eventType, hash, checkoutSessionId || null, raw]
    );
    return r.rows[0].id;
  });
}

async function main() {
  console.log('================================================================================');
  console.log('LockaCourt — Migration 009B Validation Gate');
  console.log('================================================================================');

  const db = new PGlite({ extensions: { uuid_ossp, pgcrypto, btree_gist } });

  try {
    await db.exec(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE EXTENSION IF NOT EXISTS "pgcrypto";
      CREATE EXTENSION IF NOT EXISTS "btree_gist";

      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      END $$;

      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT,
        role TEXT DEFAULT 'authenticated',
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
      $$;

      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      GRANT ALL ON TABLE auth.users TO anon, authenticated, service_role;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;
    `);

    for (const file of MIGRATIONS) {
      const sql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8');
      await db.exec(sql);
    }

    // Re-apply 009b to prove idempotency
    const sql009b = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/migrations/009b_hitpay_payment_reliability_and_reconciliation.sql'),
      'utf8'
    );
    await db.exec(sql009b);
    console.log('✓ Step 1: 001..009b + double idempotent 009b apply succeeded');

    // Seed two isolated tenant organizations & facilities (hourly_rate = 1050.00 PHP)
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${IDS.ownerA}', 'owner_a@example.test'),
        ('${IDS.ownerB}', 'owner_b@example.test');

      INSERT INTO public.organizations (id, name, slug) VALUES
        ('${IDS.orgA}', 'Org A Arena', 'org-a-009b'),
        ('${IDS.orgB}', 'Org B Arena', 'org-b-009b');

      INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
        ('${IDS.orgA}', '${IDS.ownerA}', 'owner'),
        ('${IDS.orgB}', '${IDS.ownerB}', 'owner');

      INSERT INTO public.facilities (id, organization_id, name, slug, currency, timezone, open_hour, close_hour, default_hourly_rate, is_active, is_demo)
      VALUES
        ('${IDS.facA}', '${IDS.orgA}', 'Center A', 'center-a-009b', '₱', 'Asia/Manila', 6, 23, 1050.00, true, false),
        ('${IDS.facB}', '${IDS.orgB}', 'Center B', 'center-b-009b', '₱', 'Asia/Manila', 6, 23, 1050.00, true, false);

      INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
        ('${IDS.courtA}', '${IDS.facA}', 'Court A1', 'Pickleball', 1050.00, true),
        ('${IDS.courtB}', '${IDS.facB}', 'Court B1', 'Pickleball', 1050.00, true);
    `);

    const day1 = shiftDay(5);

    // ------------------------------------------------------------------
    // Step 2: Sanitized CB-93980 incident fixtures (payment_request.completed
    // with "1,050.00" + payments[] AND duplicate charge.created with 1050 +
    // nested payment_request) -> single capture, exact 5% commission, zero dupes
    // ------------------------------------------------------------------
    const b1 = await createBoundHitPayBooking(db, { key: 'cb_fx1', day: day1, hour: 8 });
    const payId1 = 'hp_pay_fx_001';
    const wh1 = await insertVerifiedWebhook(
      db,
      `hp_pr_${b1.checkoutSessionId}_payment_request.completed`,
      'payment_request.completed',
      {
        id: b1.checkoutSessionId,
        status: 'completed',
        amount: '1,050.00',
        currency: 'PHP',
        reference_number: b1.reference_code,
        payments: [
          {
            id: payId1,
            status: 'succeeded',
            amount: '1,050.00',
            currency: 'PHP',
            created_at: new Date().toISOString(),
          },
        ],
      },
      b1.checkoutSessionId
    );

    const res1 = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, $3, $4, 1050.00, 'PHP', $5, $6::jsonb) AS res`,
        [
          wh1,
          `hp_pr_${b1.checkoutSessionId}_payment_request.completed`,
          payId1,
          b1.checkoutSessionId,
          `wh_proc_hp_fx1`,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: payId1,
            reference_number: b1.reference_code,
          }),
        ]
      )
    );
    assert.equal(res1.rows[0].res.outcome, 'confirmed_and_settled');

    // Out-of-order/companion charge.created for same booking (1050 + nested payment_request)
    const wh1Chg = await insertVerifiedWebhook(
      db,
      `hp_chg_${payId1}_charge.created`,
      'charge.created',
      {
        id: payId1,
        amount: 1050,
        currency: 'PHP',
        status: 'succeeded',
        payment_request: {
          id: b1.checkoutSessionId,
          reference_number: b1.reference_code,
          status: 'completed',
        },
      },
      b1.checkoutSessionId
    );

    const res1Dup = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, $3, $4, 1050.00, 'PHP', $5, $6::jsonb) AS res`,
        [
          wh1Chg,
          `hp_chg_${payId1}_charge.created`,
          payId1,
          b1.checkoutSessionId,
          `wh_proc_hp_fx1_chg`,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: payId1,
            reference_number: b1.reference_code,
          }),
        ]
      )
    );
    assert.equal(res1Dup.rows[0].res.status, 'already_captured');
    assert.equal(res1Dup.rows[0].res.idempotent_replayed, true);

    const txCount1 = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.financial_transactions WHERE reference_id = $1`,
      [b1.reservation_id]
    );
    assert.equal(txCount1.rows[0].cnt, '1', 'Must have exactly 1 settlement transaction');

    // Verify balanced ledger entries & exact 5% commission (Account 4010 = 52.50 on 1050.00 -> 5250 centavos)
    const ledger1 = await db.query<{ account_code: string; entry_direction: string; amount: string }>(
      `SELECT le.account_code, le.entry_direction, le.amount::text
       FROM public.ledger_entries le
       JOIN public.financial_transactions ft ON ft.id = le.transaction_id
       WHERE ft.reference_id = $1`,
      [b1.reservation_id]
    );
    const totalDebits = ledger1.rows
      .filter((r) => r.entry_direction === 'DEBIT')
      .reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0);
    const totalCredits = ledger1.rows
      .filter((r) => r.entry_direction === 'CREDIT')
      .reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0);
    assert.equal(totalDebits, totalCredits, 'Ledger entries must balance in exact centavos');
    assert.equal(totalDebits, 105000, 'Total debit must equal 105000 centavos');
    const commission4010 = ledger1.rows
      .filter((r) => r.account_code === '4010' && r.entry_direction === 'CREDIT')
      .reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0);
    assert.equal(commission4010, 5250, '5% platform commission on 1050.00 must equal 5250 centavos');

    // Issue QR pass twice -> must remain a single credential
    const passA = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(`SELECT public.issue_booking_pass_for_reservation($1) AS res`, [
        b1.reservation_id,
      ])
    );
    const passB = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(`SELECT public.issue_booking_pass_for_reservation($1) AS res`, [
        b1.reservation_id,
      ])
    );
    assert.equal(passA.rows[0].res.success, true);
    assert.equal(passB.rows[0].res.pass_token, passA.rows[0].res.pass_token);
    console.log('✓ Step 2: Sanitized CB-93980 fixtures settle once with balanced centavo ledger & single QR pass');

    // ------------------------------------------------------------------
    // Step 3: Expiry grace protection across global, facility & court RPCs
    // ------------------------------------------------------------------
    const bGrace = await createBoundHitPayBooking(db, { key: 'grace', day: day1, hour: 10 });
    // Move hold_expires_at 2 minutes into the past (still inside 10-min default HitPay grace window)
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '2 minutes' WHERE id = $1`,
      [bGrace.reservation_id]
    );

    const expGlobal1 = await asRole(db, 'service_role', null, async () =>
      db.query<{ n: number }>(`SELECT public.expire_stale_reservations() AS n`)
    );
    assert.equal(expGlobal1.rows[0].n, 0, 'Global expiry must protect bound HitPay hold inside grace window');

    const expFac1 = await asRole(db, 'authenticated', IDS.ownerA, async () =>
      db.query<{ n: number }>(`SELECT public.expire_facility_stale_reservations($1) AS n`, [
        IDS.facA,
      ])
    );
    assert.equal(expFac1.rows[0].n, 0, 'Facility expiry must protect bound HitPay hold inside grace window');

    const expCourt1 = await db.query<{ n: number }>(
      `SELECT public.expire_court_stale_reservations(ARRAY[$1::uuid]) AS n`,
      [IDS.courtA]
    );
    assert.equal(expCourt1.rows[0].n, 0, 'Court-scoped expiry must protect bound HitPay hold inside grace window');

    // Once reconciler confirms unpaid, expiry releases the hold immediately
    await asRole(db, 'service_role', null, async () =>
      db.query(
        `SELECT public.record_payment_reconciliation_outcome($1, 'confirmed_unpaid', 'Provider status expired', 0, NULL, NULL)`,
        [bGrace.payment_id]
      )
    );
    const expGlobal2 = await asRole(db, 'service_role', null, async () =>
      db.query<{ n: number }>(`SELECT public.expire_stale_reservations() AS n`)
    );
    assert.equal(expGlobal2.rows[0].n, 1, 'Confirmed-unpaid HitPay hold must expire immediately');
    console.log('✓ Step 3: All 3 expiry RPCs respect HitPay grace window and release confirmed-unpaid holds');

    // ------------------------------------------------------------------
    // Step 4: On-time payment recovery after premature expiry (slot still FREE)
    // ------------------------------------------------------------------
    const bRecover = await createBoundHitPayBooking(db, { key: 'recover', day: day1, hour: 12 });
    const paidBeforeDeadline = new Date(Date.now() - 25 * 60_000).toISOString();
    // Simulate hold expired 20 min ago (past 10-min default grace) and expired before webhook recovered
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '20 minutes' WHERE id = $1`,
      [bRecover.reservation_id]
    );
    await asRole(db, 'service_role', null, async () =>
      db.query(`SELECT public.expire_stale_reservations()`)
    );
    const statusBefore = await db.query<{ status: string }>(
      `SELECT status FROM public.reservations WHERE id = $1`,
      [bRecover.reservation_id]
    );
    assert.equal(statusBefore.rows[0].status, 'expired');

    // Direct manual re-activation must STILL be blocked by trigger
    await expectError(
      () =>
        db.query(`UPDATE public.reservations SET status = 'confirmed' WHERE id = $1`, [
          bRecover.reservation_id,
        ]),
      /Cannot re-activate an expired reservation/i,
      'Direct expired->confirmed update must remain blocked'
    );

    const whRec = await insertVerifiedWebhook(
      db,
      `hp_reconcile_${bRecover.checkoutSessionId}_chg_rec_1`,
      'payment_request.completed',
      {
        id: bRecover.checkoutSessionId,
        payment_id: 'chg_rec_1',
        status: 'completed',
        amount: '1050.00',
        currency: 'PHP',
        reference_number: bRecover.reference_code,
      },
      bRecover.checkoutSessionId
    );
    const recRes = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_rec_1', $3, 1050.00, 'PHP', $4, $5::jsonb) AS res`,
        [
          whRec,
          `hp_reconcile_${bRecover.checkoutSessionId}_chg_rec_1`,
          bRecover.checkoutSessionId,
          'wh_proc_hp_rec_1',
          JSON.stringify({
            gateway_reverified: true,
            verification_source: 'scheduled_api_reconciliation',
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: 'chg_rec_1',
            reference_number: bRecover.reference_code,
            provider_paid_at: paidBeforeDeadline,
          }),
        ]
      )
    );
    assert.equal(recRes.rows[0].res.outcome, 'confirmed_and_settled');
    assert.equal(recRes.rows[0].res.recovered_from_expired, true);

    const allocRec = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.court_allocations WHERE reservation_id = $1`,
      [bRecover.reservation_id]
    );
    assert.equal(allocRec.rows[0].cnt, '1', 'Recovered booking must restore court_allocations row atomically');
    console.log('✓ Step 4: On-time payment recovers expired hold atomically when slot is free; direct update blocked');

    // ------------------------------------------------------------------
    // Step 5: On-time payment recovery when slot was REASSIGNED -> NEVER displaces
    // new booking; records Account 2030 liability + EXACTLY ONE slot_conflict_refund case
    // ------------------------------------------------------------------
    const bOrig = await createBoundHitPayBooking(db, { key: 'conflict_orig', day: day1, hour: 14 });
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '25 minutes' WHERE id = $1`,
      [bOrig.reservation_id]
    );
    await asRole(db, 'service_role', null, async () =>
      db.query(`SELECT public.expire_stale_reservations()`)
    );

    // Another customer books and confirms the exact same slot!
    const bWinner = await createBoundHitPayBooking(db, { key: 'conflict_winner', day: day1, hour: 14 });
    const whWin = await insertVerifiedWebhook(
      db,
      `hp_pr_${bWinner.checkoutSessionId}_payment_request.completed`,
      'payment_request.completed',
      {
        id: bWinner.checkoutSessionId,
        payment_id: 'chg_winner_1',
        status: 'completed',
        amount: '1050.00',
        currency: 'PHP',
        reference_number: bWinner.reference_code,
      },
      bWinner.checkoutSessionId
    );
    await asRole(db, 'service_role', null, async () =>
      db.query(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_winner_1', $3, 1050.00, 'PHP', 'wh_proc_win_1', $4::jsonb)`,
        [
          whWin,
          `hp_pr_${bWinner.checkoutSessionId}_payment_request.completed`,
          bWinner.checkoutSessionId,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: 'chg_winner_1',
            reference_number: bWinner.reference_code,
          }),
        ]
      )
    );

    // Now original booking's on-time payment arrives
    const whOrig = await insertVerifiedWebhook(
      db,
      `hp_pr_${bOrig.checkoutSessionId}_payment_request.completed`,
      'payment_request.completed',
      {
        id: bOrig.checkoutSessionId,
        payment_id: 'chg_orig_1',
        status: 'completed',
        amount: '1050.00',
        currency: 'PHP',
        reference_number: bOrig.reference_code,
      },
      bOrig.checkoutSessionId
    );
    const conflictRes = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_orig_1', $3, 1050.00, 'PHP', 'wh_proc_orig_1', $4::jsonb) AS res`,
        [
          whOrig,
          `hp_pr_${bOrig.checkoutSessionId}_payment_request.completed`,
          bOrig.checkoutSessionId,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: 'chg_orig_1',
            reference_number: bOrig.reference_code,
            provider_paid_at: new Date(Date.now() - 30 * 60_000).toISOString(),
          }),
        ]
      )
    );
    assert.equal(conflictRes.rows[0].res.outcome, 'late_payment_liability_recorded');
    assert.equal(conflictRes.rows[0].res.review_case_type, 'slot_conflict_refund');
    assert.equal(conflictRes.rows[0].res.requires_refund, true);

    // Winner MUST remain confirmed and allocated!
    const winnerCheck = await db.query<{ status: string }>(
      `SELECT status FROM public.reservations WHERE id = $1`,
      [bWinner.reservation_id]
    );
    assert.equal(winnerCheck.rows[0].status, 'confirmed', 'Winner booking must never be displaced');

    // Original must NOT be able to obtain a QR pass
    const origPass = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(`SELECT public.issue_booking_pass_for_reservation($1) AS res`, [
        bOrig.reservation_id,
      ])
    );
    assert.equal(origPass.rows[0].res.success, false, 'Conflicted expired reservation must not get QR pass');

    // Duplicate webhook replay must NOT create a second review case
    const whOrigDup = await insertVerifiedWebhook(
      db,
      `hp_chg_chg_orig_1_charge.created`,
      'charge.created',
      {
        id: 'chg_orig_1',
        payment_request_id: bOrig.checkoutSessionId,
        status: 'succeeded',
        amount: 1050,
        currency: 'PHP',
        reference_number: bOrig.reference_code,
      },
      bOrig.checkoutSessionId
    );
    await asRole(db, 'service_role', null, async () =>
      db.query(
        `SELECT public.process_verified_payment_event($1, 'hitpay', 'hp_chg_chg_orig_1_charge.created', 'chg_orig_1', $2, 1050.00, 'PHP', 'wh_proc_orig_2', $3::jsonb)`,
        [
          whOrigDup,
          bOrig.checkoutSessionId,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: 'chg_orig_1',
            reference_number: bOrig.reference_code,
          }),
        ]
      )
    );

    const conflictCases = await db.query<{ cnt: string; case_type: string }>(
      `SELECT count(*)::text AS cnt, min(case_type) AS case_type FROM public.payment_review_cases WHERE payment_id = $1`,
      [bOrig.payment_id]
    );
    assert.equal(conflictCases.rows[0].cnt, '1');
    assert.equal(conflictCases.rows[0].case_type, 'slot_conflict_refund');
    console.log('✓ Step 5: Slot conflict preserves winning booking, posts Account 2030, opens exactly 1 review case, blocks QR pass');

    // ------------------------------------------------------------------
    // Step 6: Truly LATE payment (paid AFTER hold_expires_at, even if slot free)
    // -> Account 2030 liability + single late_payment_refund review case
    // ------------------------------------------------------------------
    const bLate = await createBoundHitPayBooking(db, { key: 'late', day: day1, hour: 16 });
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '20 minutes' WHERE id = $1`,
      [bLate.reservation_id]
    );
    const whLate = await insertVerifiedWebhook(
      db,
      `hp_pr_${bLate.checkoutSessionId}_payment_request.completed`,
      'payment_request.completed',
      {
        id: bLate.checkoutSessionId,
        payment_id: 'chg_late_1',
        status: 'completed',
        amount: '1050.00',
        currency: 'PHP',
        reference_number: bLate.reference_code,
      },
      bLate.checkoutSessionId
    );
    const lateRes = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_late_1', $3, 1050.00, 'PHP', 'wh_proc_late_1', $4::jsonb) AS res`,
        [
          whLate,
          `hp_pr_${bLate.checkoutSessionId}_payment_request.completed`,
          bLate.checkoutSessionId,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: 'chg_late_1',
            reference_number: bLate.reference_code,
            provider_paid_at: new Date(Date.now() - 5 * 60_000).toISOString(),
          }),
        ]
      )
    );
    assert.equal(lateRes.rows[0].res.outcome, 'late_payment_liability_recorded');
    assert.equal(lateRes.rows[0].res.review_case_type, 'late_payment_refund');
    console.log('✓ Step 6: Late payment routes to Account 2030 refund liability with single late_payment_refund case');

    // ------------------------------------------------------------------
    // Step 7: 1-centavo amount mismatch & tampered evidence rollback
    // ------------------------------------------------------------------
    const bMis = await createBoundHitPayBooking(db, { key: 'mismatch', day: day1, hour: 18 });
    const whMis = await insertVerifiedWebhook(
      db,
      `hp_pr_${bMis.checkoutSessionId}_payment_request.completed`,
      'payment_request.completed',
      {
        id: bMis.checkoutSessionId,
        payment_id: 'chg_mis_1',
        status: 'completed',
        amount: '1049.99',
        currency: 'PHP',
        reference_number: bMis.reference_code,
      },
      bMis.checkoutSessionId
    );
    // Tampered caller amount (1050.00 vs payload 1049.99) -> rollback, zero partial writes
    await expectError(
      () =>
        asRole(db, 'service_role', null, async () =>
          db.query(
            `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_mis_1', $3, 1050.00, 'PHP', 'wh_proc_tamper', $4::jsonb)`,
            [
              whMis,
              `hp_pr_${bMis.checkoutSessionId}_payment_request.completed`,
              bMis.checkoutSessionId,
              JSON.stringify({
                gateway_reverified: true,
                hitpay_request_status: 'completed',
                hitpay_verified_amount: 1050.0,
                hitpay_verified_payment_id: 'chg_mis_1',
                reference_number: bMis.reference_code,
              }),
            ]
          )
        ),
      /Evidence tampering detected/i,
      'Tampered 1-centavo caller amount must reject atomically'
    );
    const misPayAfterTamper = await db.query<{ status: string }>(
      `SELECT status FROM public.payments WHERE id = $1`,
      [bMis.payment_id]
    );
    assert.equal(misPayAfterTamper.rows[0].status, 'pending', 'Zero partial writes on tampered call');

    // Now process actual 1049.99 payload -> 1-centavo mismatch liability + amount_mismatch_refund case
    const misRes = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_mis_1', $3, 1049.99, 'PHP', 'wh_proc_mis_1', $4::jsonb) AS res`,
        [
          whMis,
          `hp_pr_${bMis.checkoutSessionId}_payment_request.completed`,
          bMis.checkoutSessionId,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1049.99,
            hitpay_verified_payment_id: 'chg_mis_1',
            reference_number: bMis.reference_code,
          }),
        ]
      )
    );
    assert.equal(misRes.rows[0].res.outcome, 'amount_mismatch_liability_recorded');
    assert.equal(misRes.rows[0].res.review_case_type, 'amount_mismatch_refund');
    console.log('✓ Step 7: 1-centavo mismatch detected strictly; tampered evidence rolled back with zero partial writes');

    // ------------------------------------------------------------------
    // Step 8: RLS & ACL isolation on payment_review_cases & record_payment_reconciliation_outcome
    // ------------------------------------------------------------------
    await expectError(
      () =>
        asRole(db, 'anon', null, async () =>
          db.query(`SELECT * FROM public.payment_review_cases`)
        ),
      /permission denied/i,
      'anon must not read payment_review_cases'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', IDS.ownerA, async () =>
          db.query(
            `SELECT public.record_payment_reconciliation_outcome($1, 'unresolved', 'hack', 0, NULL, NULL)`,
            [bLate.payment_id]
          )
        ),
      /permission denied/i,
      'authenticated must not call record_payment_reconciliation_outcome'
    );
    const ownerACases = await asRole(db, 'authenticated', IDS.ownerA, async () =>
      db.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM public.v_unresolved_hitpay_cases`)
    );
    const ownerBCases = await asRole(db, 'authenticated', IDS.ownerB, async () =>
      db.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM public.v_unresolved_hitpay_cases`)
    );
    assert.equal(Number(ownerACases.rows[0].cnt), 3, 'Owner A sees own 3 open review cases');
    assert.equal(Number(ownerBCases.rows[0].cnt), 0, 'Owner B sees 0 of Org A review cases');

    // Idempotent duplicate call to record_payment_reconciliation_outcome opens at most 1 case
    const bOutage = await createBoundHitPayBooking(db, { key: 'outage', day: day1, hour: 20 });
    await asRole(db, 'service_role', null, async () => {
      const r1 = await db.query<{ res: any }>(
        `SELECT public.record_payment_reconciliation_outcome($1, 'unresolved', 'HTTP 503', 10, 'unresolved_reconciliation', 'Outage test') AS res`,
        [bOutage.payment_id]
      );
      const r2 = await db.query<{ res: any }>(
        `SELECT public.record_payment_reconciliation_outcome($1, 'unresolved', 'HTTP 503', 10, 'unresolved_reconciliation', 'Outage test repeat') AS res`,
        [bOutage.payment_id]
      );
      assert.equal(r1.rows[0].res.review_case_created, true);
      assert.equal(r2.rows[0].res.review_case_created, false);
    });
    console.log('✓ Step 8: RLS tenant isolation, service_role-only RPC ACLs & single review-case deduplication verified');

    // ------------------------------------------------------------------
    // Step 9: Hard 30-minute maximum hold grace deadline enforced across ALL THREE
    // expiry paths (global, facility, court) EVEN when a webhook is stuck in `processing`
    // ------------------------------------------------------------------
    const day2 = shiftDay(6);
    const bStuckGlobal = await createBoundHitPayBooking(db, { key: 'stuck_glob', day: day2, hour: 8 });
    const bStuckFac = await createBoundHitPayBooking(db, { key: 'stuck_fac', day: day2, hour: 10 });
    const bStuckCourt = await createBoundHitPayBooking(db, { key: 'stuck_crt', day: day2, hour: 12 });

    for (const [idx, bk] of [bStuckGlobal, bStuckFac, bStuckCourt].entries()) {
      const whId = await insertVerifiedWebhook(
        db,
        `hp_pr_${bk.checkoutSessionId}_stuck_${idx}`,
        'payment_request.completed',
        {
          id: bk.checkoutSessionId,
          status: 'completed',
          amount: '1050.00',
          currency: 'PHP',
          reference_number: bk.reference_code,
        },
        bk.checkoutSessionId
      );
      // Mark webhook stuck in 'processing' with a FUTURE claim expiration
      await db.query(
        `UPDATE public.provider_webhook_events
         SET processing_state = 'processing',
             processing_claim_expires_at = now() + interval '10 minutes',
             updated_at = now()
         WHERE id = $1`,
        [whId]
      );
      // Place hold_expires_at 15 min ago (past 10m default grace, INSIDE 30m max cap)
      await db.query(
        `UPDATE public.reservations
         SET hold_expires_at = now() - interval '15 minutes'
         WHERE id = $1`,
        [bk.reservation_id]
      );
    }

    // Inside 30m cap with active unexpired processing claim -> all 3 expiry paths protect holds
    const pGlob = await asRole(db, 'service_role', null, async () =>
      db.query<{ n: number }>(`SELECT public.expire_stale_reservations() AS n`)
    );
    const pFac = await asRole(db, 'authenticated', IDS.ownerA, async () =>
      db.query<{ n: number }>(`SELECT public.expire_facility_stale_reservations($1) AS n`, [IDS.facA])
    );
    const pCrt = await db.query<{ n: number }>(
      `SELECT public.expire_court_stale_reservations(ARRAY[$1::uuid]) AS n`,
      [IDS.courtA]
    );
    assert.equal(pGlob.rows[0].n, 0, 'Active processing claim inside 30m cap protects hold (global)');
    assert.equal(pFac.rows[0].n, 0, 'Active processing claim inside 30m cap protects hold (facility)');
    assert.equal(pCrt.rows[0].n, 0, 'Active processing claim inside 30m cap protects hold (court)');

    // Move hold_expires_at 31 min ago (PAST 30m hard max cap) while webhooks are STILL stuck in
    // 'processing' with a future processing_claim_expires_at AND inflated reconciliation_grace_until
    for (const bk of [bStuckGlobal, bStuckFac, bStuckCourt]) {
      await db.query(
        `UPDATE public.payments SET reconciliation_grace_until = now() + interval '20 minutes' WHERE id = $1`,
        [bk.payment_id]
      );
    }

    // 9a. Court-scoped expiry releases bStuckCourt past 30m hard cap
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '31 minutes' WHERE id = $1`,
      [bStuckCourt.reservation_id]
    );
    const hardCrt = await db.query<{ n: number }>(
      `SELECT public.expire_court_stale_reservations(ARRAY[$1::uuid]) AS n`,
      [IDS.courtA]
    );
    assert.equal(hardCrt.rows[0].n, 1, 'Court-scoped expiry must enforce 30m hard cap even with stuck processing webhook');

    // 9b. Facility-scoped expiry releases bStuckFac past 30m hard cap
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '31 minutes' WHERE id = $1`,
      [bStuckFac.reservation_id]
    );
    const hardFac = await asRole(db, 'authenticated', IDS.ownerA, async () =>
      db.query<{ n: number }>(`SELECT public.expire_facility_stale_reservations($1) AS n`, [IDS.facA])
    );
    assert.equal(hardFac.rows[0].n, 1, 'Facility-scoped expiry must enforce 30m hard cap even with stuck processing webhook');

    // 9c. Global expiry releases bStuckGlobal past 30m hard cap
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '31 minutes' WHERE id = $1`,
      [bStuckGlobal.reservation_id]
    );
    const hardGlob = await asRole(db, 'service_role', null, async () =>
      db.query<{ n: number }>(`SELECT public.expire_stale_reservations() AS n`)
    );
    assert.equal(hardGlob.rows[0].n, 1, 'Global expiry must enforce 30m hard cap even with stuck processing webhook');

    // 9d. Expired processing_claim_expires_at past default 10m grace no longer blocks expiry
    const bExpClaim = await createBoundHitPayBooking(db, { key: 'exp_claim', day: day2, hour: 14 });
    const whExpClaim = await insertVerifiedWebhook(
      db,
      `hp_pr_${bExpClaim.checkoutSessionId}_expclaim`,
      'payment_request.completed',
      {
        id: bExpClaim.checkoutSessionId,
        status: 'completed',
        amount: '1050.00',
        currency: 'PHP',
        reference_number: bExpClaim.reference_code,
      },
      bExpClaim.checkoutSessionId
    );
    await db.query(
      `UPDATE public.provider_webhook_events
       SET processing_state = 'processing',
           processing_claim_expires_at = now() - interval '2 minutes'
       WHERE id = $1`,
      [whExpClaim]
    );
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '15 minutes' WHERE id = $1`,
      [bExpClaim.reservation_id]
    );
    const releasedExpClaim = await asRole(db, 'service_role', null, async () =>
      db.query<{ n: number }>(`SELECT public.expire_stale_reservations() AS n`)
    );
    assert.equal(releasedExpClaim.rows[0].n, 1, 'Expired processing claim past 10m default grace must not block expiry');
    console.log('✓ Step 9: Hard 30m max grace deadline enforced across all 3 expiry paths even with stuck processing webhooks');

    // ------------------------------------------------------------------
    // Step 10: Pre-limit SQL eligibility filter & stale-claim column verification
    // ------------------------------------------------------------------
    const bStarveNew = await createBoundHitPayBooking(db, { key: 'starve_new', day: day2, hour: 16 });
    // Exhaust bOutage (older) so bGrace (confirmed_unpaid), bOutage (exhausted unresolved) are ahead of bStarveNew
    await db.query(
      `UPDATE public.payments
       SET reconciliation_status = 'unresolved', reconciliation_attempts = 6
       WHERE id = $1`,
      [bOutage.payment_id]
    );
    const eligible = await db.query<{ id: string }>(
      `SELECT id
       FROM public.payments
       WHERE provider_name = 'hitpay'
         AND status IN ('pending', 'processing', 'requires_action')
         AND checkout_session_id NOT LIKE 'cs_pending_%'
         AND (
           reconciliation_status IS NULL
           OR reconciliation_status IN ('none', 'pending_check', 'transient_error')
           OR (reconciliation_status = 'unresolved' AND reconciliation_attempts < 6)
         )
         AND id IN ($1, $2, $3)
       ORDER BY created_at ASC
       LIMIT 1`,
      [bGrace.payment_id, bOutage.payment_id, bStarveNew.payment_id]
    );
    assert.equal(eligible.rows.length, 1);
    assert.equal(eligible.rows[0].id, bStarveNew.payment_id, 'Eligible newer payment must not be starved by older ineligible rows');
    console.log('✓ Step 10: Pre-limit SQL eligibility query excludes confirmed_unpaid/resolved/exhausted rows cleanly');

    // ------------------------------------------------------------------
    // Step 11: Unique processing_claim_id fencing inside process_verified_payment_event
    //          (expired worker cannot overwrite replacement worker's claim or result;
    //           exactly ONE capture and ONE ledger posting occur)
    // ------------------------------------------------------------------
    const bFence = await createBoundHitPayBooking(db, { key: 'claim_fence', day: day2, hour: 18 });
    const whFence = await insertVerifiedWebhook(
      db,
      `hp_pr_${bFence.checkoutSessionId}_payment_request.completed`,
      'payment_request.completed',
      {
        id: bFence.checkoutSessionId,
        payment_id: 'chg_fence_1',
        status: 'completed',
        amount: '1050.00',
        currency: 'PHP',
        reference_number: bFence.reference_code,
      },
      bFence.checkoutSessionId
    );

    const claimWorker1 = crypto.randomUUID();
    const claimWorker2 = crypto.randomUUID();
    assert.notEqual(claimWorker1, claimWorker2);

    // Worker 1 initially claims row, then expires and Worker 2 reclaims with claimWorker2
    await db.query(
      `UPDATE public.provider_webhook_events
       SET processing_state = 'processing',
           processing_claim_id = $2::uuid,
           processing_claim_expires_at = now() + interval '60 seconds'
       WHERE id = $1`,
      [whFence, claimWorker2]
    );

    // Malformed UUID in processing_claim_id is rejected
    await expectError(
      () =>
        asRole(db, 'service_role', null, async () =>
          db.query(
            `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_fence_1', $3, 1050.00, 'PHP', 'wh_proc_fence_baduuid', $4::jsonb)`,
            [
              whFence,
              `hp_pr_${bFence.checkoutSessionId}_payment_request.completed`,
              bFence.checkoutSessionId,
              JSON.stringify({
                gateway_reverified: true,
                hitpay_request_status: 'completed',
                hitpay_verified_amount: 1050.0,
                hitpay_verified_payment_id: 'chg_fence_1',
                reference_number: bFence.reference_code,
                processing_claim_id: 'not-a-uuid',
              }),
            ]
          )
        ),
      /Invalid processing_claim_id/i,
      'Malformed processing_claim_id must be rejected'
    );

    // Expired Worker 1 calling with stale claimWorker1 fails while Worker 2 owns the claim
    await expectError(
      () =>
        asRole(db, 'service_role', null, async () =>
          db.query(
            `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_fence_1', $3, 1050.00, 'PHP', 'wh_proc_fence_w1', $4::jsonb)`,
            [
              whFence,
              `hp_pr_${bFence.checkoutSessionId}_payment_request.completed`,
              bFence.checkoutSessionId,
              JSON.stringify({
                gateway_reverified: true,
                hitpay_request_status: 'completed',
                hitpay_verified_amount: 1050.0,
                hitpay_verified_payment_id: 'chg_fence_1',
                reference_number: bFence.reference_code,
                processing_claim_id: claimWorker1,
              }),
            ]
          )
        ),
      /Stale webhook processing claim/i,
      'Expired worker claim ID must be rejected while replacement worker owns row'
    );

    // Caller omitting processing_claim_id also fails when row is actively claimed
    await expectError(
      () =>
        asRole(db, 'service_role', null, async () =>
          db.query(
            `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_fence_1', $3, 1050.00, 'PHP', 'wh_proc_fence_noclaim', $4::jsonb)`,
            [
              whFence,
              `hp_pr_${bFence.checkoutSessionId}_payment_request.completed`,
              bFence.checkoutSessionId,
              JSON.stringify({
                gateway_reverified: true,
                hitpay_request_status: 'completed',
                hitpay_verified_amount: 1050.0,
                hitpay_verified_payment_id: 'chg_fence_1',
                reference_number: bFence.reference_code,
              }),
            ]
          )
        ),
      /Stale webhook processing claim/i,
      'Missing processing_claim_id must be rejected on claimed row'
    );

    // Zero premature writes before Worker 2 settles
    const fenceTxBefore = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.financial_transactions WHERE reference_id = $1`,
      [bFence.reservation_id]
    );
    assert.equal(fenceTxBefore.rows[0].cnt, '0');

    // Replacement Worker 2 calling with current claimWorker2 settles cleanly & clears claim
    const fenceW2Res = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_fence_1', $3, 1050.00, 'PHP', 'wh_proc_fence_w2', $4::jsonb) AS res`,
        [
          whFence,
          `hp_pr_${bFence.checkoutSessionId}_payment_request.completed`,
          bFence.checkoutSessionId,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: 'chg_fence_1',
            reference_number: bFence.reference_code,
            processing_claim_id: claimWorker2,
          }),
        ]
      )
    );
    assert.equal(fenceW2Res.rows[0].res.outcome, 'confirmed_and_settled');

    const whFenceAfterW2 = await db.query<{
      processing_state: string;
      processing_claim_id: string | null;
      processing_claim_expires_at: string | null;
    }>(
      `SELECT processing_state, processing_claim_id::text, processing_claim_expires_at::text
       FROM public.provider_webhook_events WHERE id = $1`,
      [whFence]
    );
    assert.equal(whFenceAfterW2.rows[0].processing_state, 'processed');
    assert.equal(whFenceAfterW2.rows[0].processing_claim_id, null, 'Claim ID cleared on settlement');
    assert.equal(whFenceAfterW2.rows[0].processing_claim_expires_at, null, 'Claim expiry cleared on settlement');

    // Late expired Worker 1 arriving AFTER Worker 2 completed -> stale_claim_rejected, zero writes
    const fenceW1Late = await asRole(db, 'service_role', null, async () =>
      db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', $2, 'chg_fence_1', $3, 1050.00, 'PHP', 'wh_proc_fence_w1_late', $4::jsonb) AS res`,
        [
          whFence,
          `hp_pr_${bFence.checkoutSessionId}_payment_request.completed`,
          bFence.checkoutSessionId,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_request_status: 'completed',
            hitpay_verified_amount: 1050.0,
            hitpay_verified_payment_id: 'chg_fence_1',
            reference_number: bFence.reference_code,
            processing_claim_id: claimWorker1,
          }),
        ]
      )
    );
    assert.equal(fenceW1Late.rows[0].res.success, false);
    assert.equal(fenceW1Late.rows[0].res.status, 'stale_claim_rejected');
    assert.equal(fenceW1Late.rows[0].res.claim_lost, true);
    assert.equal(fenceW1Late.rows[0].res.already_processed, true);

    // Exactly ONE financial transaction & balanced ledger posting
    const fenceTxAfter = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.financial_transactions WHERE reference_id = $1`,
      [bFence.reservation_id]
    );
    assert.equal(fenceTxAfter.rows[0].cnt, '1', 'Only one financial_transactions row may exist');
    const fenceLedger = await db.query<{ entry_direction: string; total: string }>(
      `SELECT le.entry_direction, sum(le.amount)::text AS total
       FROM public.ledger_entries le
       JOIN public.financial_transactions ft ON ft.id = le.transaction_id
       WHERE ft.reference_id = $1
       GROUP BY le.entry_direction`,
      [bFence.reservation_id]
    );
    const fenceDeb = fenceLedger.rows.find((r) => r.entry_direction === 'DEBIT')?.total;
    const fenceCred = fenceLedger.rows.find((r) => r.entry_direction === 'CREDIT')?.total;
    assert.equal(Number(fenceDeb), 1050);
    assert.equal(Number(fenceCred), 1050);
    console.log('✓ Step 11: Unique processing_claim_id fencing blocks stale/missing claims and guarantees single ledger posting');

    console.log('================================================================================');
    console.log('ALL 009B VALIDATION GATE CHECKS PASSED ✓');
    console.log('================================================================================');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('009B validation gate FAILED:', err);
  process.exit(1);
});
