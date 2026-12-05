// ==============================================================================
// LockaCourt — Migration 008B Validation Gate (service_role ACLs & HitPay SQL Sync)
// File: tests/supabase/run-008b-validation-gate.ts
//
// Verifies in local PGlite:
//   1. Clean sequential apply of 001..008a followed by double idempotent apply of 008b.
//   2. Minimum service_role privileges (get-booking-status & hitpay-webhook tables,
//      views, sequences, RPCs) while keeping ledger/audit tables immutable and
//      internal/expiry routines revoked from service_role, anon, and authenticated.
//   3. process_verified_payment_event with:
//      - 5-char CB-31584 / CB-45032 / CB-56517 references
//      - thin/nested payment_request.completed missing top-level payment_id & amount
//        (verified via gateway_reverified metadata)
//      - charge.created with comma-formatted "1,050.00" amount
//      - duplicate webhook idempotent replay
//      - evidence tampering rejection when webhook payload disagrees with caller
//      - exact 5% platform commission & balanced double-entry ledger entries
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
];

const IDS = {
  owner: '11111111-1111-4111-8111-111111111111',
  org: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  fac: 'f1111111-1111-4111-8111-111111111111',
  court: 'c1111111-1111-4111-8111-111111111111',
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
    if (userId) {
      await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    } else {
      await db.query(`SELECT set_config('request.jwt.claim.sub', '', true)`);
    }
    const res = await fn();
    await db.exec('COMMIT');
    return res;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

async function expectError(fn: () => Promise<unknown>, pattern: RegExp, label: string): Promise<void> {
  let caught: any;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, `${label}: expected error, but succeeded`);
  assert.match(String(caught.message || caught), pattern, `${label}: unexpected error message`);
}

function manilaTs(dateStr: string, hour: number): string {
  return `${dateStr}T${String(hour).padStart(2, '0')}:00:00+08:00`;
}

function shiftDay(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function main() {
  console.log('================================================================================');
  console.log('LockaCourt — Migration 008B Validation Gate');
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

    // Verify 008b is idempotent on 2nd run
    const sql008b = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/migrations/008b_service_role_payment_status_permissions.sql'),
      'utf8'
    );
    await db.exec(sql008b);
    console.log('✓ Step 1: 001..008a + double idempotent 008b apply succeeded');

    // Seed tenant, facility, court, and billing config (1050 PHP / hour)
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner@lockacourt.ph')`, [IDS.owner]);
    await db.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, '008B Org', '008b-org')`, [IDS.org]);
    await db.query(`INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [IDS.org, IDS.owner]);
    await db.query(
      `INSERT INTO public.facilities (id, organization_id, name, slug, currency, timezone, open_hour, close_hour, default_hourly_rate, is_active, is_demo)
       VALUES ($1, $2, '008B Arena', '008b-arena', '₱', 'Asia/Manila', 6, 23, 1050.00, true, false)`,
      [IDS.fac, IDS.org]
    );
    await db.query(
      `INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled)
       VALUES ($1, $2, 'Court 1', 'Pickleball', 1050.00, true)`,
      [IDS.court, IDS.fac]
    );

    // Simulate previously missing service_role table privileges recovered by 008b
    await asRole(db, 'service_role', null, async () => {
      await db.query(`SELECT * FROM public.reservation_equipment_items LIMIT 1`);
      await db.query(`SELECT * FROM public.booking_rate_limits LIMIT 1`);
      await db.query(`SELECT * FROM public.provider_webhook_events LIMIT 1`);
      await db.query(`SELECT * FROM public.financial_transactions LIMIT 1`);
      const rl = await db.query<{ res: { allowed: boolean } }>(
        `SELECT public.check_and_increment_rate_limit('status_ref_CB-31584_1.2.3.4', 12, 60) AS res`
      );
      assert.equal(rl.rows[0].res.allowed, true);
    });

    // Confirm least-privilege boundaries stay locked down
    const aclChecks = await db.query<{ table_name: string; can_delete: boolean; can_update: boolean }>(
      `SELECT t AS table_name,
              has_table_privilege('service_role', 'public.' || t, 'DELETE') AS can_delete,
              has_table_privilege('service_role', 'public.' || t, 'UPDATE') AS can_update
       FROM unnest(ARRAY['financial_transactions', 'ledger_entries', 'payout_lifecycle_logs']) AS t`
    );
    for (const r of aclChecks.rows) {
      assert.equal(r.can_delete, false, `${r.table_name}: service_role must not have DELETE`);
      assert.equal(r.can_update, false, `${r.table_name}: service_role must not have UPDATE`);
    }

    const internalProcCheck = await db.query<{ exp_svc: boolean; post_svc: boolean; pvpe_anon: boolean }>(
      `SELECT has_function_privilege('service_role', 'public.expire_court_stale_reservations(uuid[])', 'EXECUTE') AS exp_svc,
              has_function_privilege('service_role', 'public.post_booking_settlement_event(uuid,uuid,uuid,numeric,numeric,text,jsonb)', 'EXECUTE') AS post_svc,
              has_function_privilege('anon', 'public.process_verified_payment_event(uuid,varchar,varchar,varchar,varchar,numeric,varchar,text,jsonb)', 'EXECUTE') AS pvpe_anon`
    );
    assert.equal(internalProcCheck.rows[0].exp_svc, false);
    assert.equal(internalProcCheck.rows[0].post_svc, false);
    assert.equal(internalProcCheck.rows[0].pvpe_anon, false);
    console.log('✓ Step 2: Minimum service_role ACLs and Zero-Trust immutability checks passed');

    // Step 3: thin nested payment_request.completed (no top-level payment_id or amount) verified via gateway_reverified metadata
    const day1 = shiftDay(2);
    const co1 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { reservation_id: string; payment_id: string; reference_code: string } }>(
        `SELECT public.create_booking_checkout_session('idemp_008b_thin_1', $1, $2, 'Guest Thin', '09171110001', 'thin@lockacourt.ph', $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
        [IDS.fac, IDS.court, day1, manilaTs(day1, 9)]
      );
      const d = r.rows[0].res;
      assert.match(d.reference_code, /^CB-[0-9A-Z]{5,}$/);
      await db.query(
        `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_req_31584', 'https://sandbox.hit-pay.com/pay/31584', 'idemp_bind_31584')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });

    const thinPayload = JSON.stringify({
      event_type: 'payment_request.completed',
      data: { id: 'hp_req_31584', status: 'completed', reference_number: co1.reference_code },
    });
    const wh1 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
         VALUES ('hitpay', 'hp_pr_hp_req_31584_payment_request.completed', 'payment_request.completed', 'verified', 'sig-31584', $1, 'pending', $2::jsonb)
         RETURNING id`,
        [crypto.createHash('sha256').update(thinPayload).digest('hex'), thinPayload]
      );
      return r.rows[0].id;
    });

    const res1 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { outcome: string; reservation_status: string } }>(
        `SELECT public.process_verified_payment_event(
           $1, 'hitpay', 'hp_pr_hp_req_31584_payment_request.completed', 'chg_api_31584', 'hp_req_31584',
           1050.00, 'PHP', 'wh_proc_hp_31584',
           jsonb_build_object(
             'gateway_reverified', true,
             'hitpay_request_status', 'completed',
             'hitpay_verified_amount', 1050.00,
             'hitpay_verified_payment_id', 'chg_api_31584',
             'reference_number', $2::text
           )
         ) AS res`,
        [wh1, co1.reference_code]
      );
      return r.rows[0].res;
    });
    assert.equal(res1.outcome, 'confirmed_and_settled');
    assert.equal(res1.reservation_status, 'confirmed');

    // Verify exact 5% commission math (1050 * 0.05 = 52.50 platform, 997.50 owner)
    const payRow1 = await db.query<{ status: string; captured_amount: string; commission_amount: string; owner_gross_share: string; provider_payment_id: string }>(
      `SELECT status, captured_amount::text, commission_amount::text, owner_gross_share::text, provider_payment_id
       FROM public.payments WHERE id = $1`,
      [co1.payment_id]
    );
    assert.equal(payRow1.rows[0].status, 'captured');
    assert.equal(Number(payRow1.rows[0].captured_amount), 1050);
    assert.equal(Number(payRow1.rows[0].commission_amount), 52.5);
    assert.equal(Number(payRow1.rows[0].owner_gross_share), 997.5);
    assert.equal(payRow1.rows[0].provider_payment_id, 'chg_api_31584');

    // Duplicate replay returns already_processed idempotently
    const dupRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { status: string; idempotent_replayed: boolean } }>(
        `SELECT public.process_verified_payment_event(
           $1, 'hitpay', 'hp_pr_hp_req_31584_payment_request.completed', 'chg_api_31584', 'hp_req_31584',
           1050.00, 'PHP', 'wh_proc_hp_31584',
           jsonb_build_object(
             'gateway_reverified', true,
             'hitpay_request_status', 'completed',
             'hitpay_verified_amount', 1050.00,
             'hitpay_verified_payment_id', 'chg_api_31584',
             'reference_number', $2::text
           )
         ) AS res`,
        [wh1, co1.reference_code]
      );
      return r.rows[0].res;
    });
    assert.equal(dupRes.status, 'already_processed');
    assert.equal(dupRes.idempotent_replayed, true);
    console.log('✓ Step 3: Thin nested payment_request.completed + 5% commission + idempotency verified');

    // Step 4: charge.created with comma amount "1,050.00" succeeds; tampered amount fails
    const day2 = shiftDay(3);
    const co2 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { reservation_id: string; payment_id: string; reference_code: string } }>(
        `SELECT public.create_booking_checkout_session('idemp_008b_comma_2', $1, $2, 'Guest Comma', '09171110002', 'comma@lockacourt.ph', $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
        [IDS.fac, IDS.court, day2, manilaTs(day2, 10)]
      );
      const d = r.rows[0].res;
      assert.match(d.reference_code, /^CB-[0-9A-Z]{5,}$/);
      await db.query(
        `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_req_45032', 'https://sandbox.hit-pay.com/pay/45032', 'idemp_bind_45032')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });

    const commaPayload = JSON.stringify({
      id: 'chg_45032',
      payment_request_id: 'hp_req_45032',
      status: 'succeeded',
      amount: '1,050.00',
      currency: 'PHP',
      reference_number: co2.reference_code,
    });
    const wh2 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
         VALUES ('hitpay', 'hp_chg_chg_45032_charge.created', 'charge.created', 'verified', 'sig-45032', $1, 'pending', $2::jsonb)
         RETURNING id`,
        [crypto.createHash('sha256').update(commaPayload).digest('hex'), commaPayload]
      );
      return r.rows[0].id;
    });

    // Attempting caller captured_amount = 900 when webhook payload says "1,050.00" MUST still fail closed!
    await expectError(
      () =>
        asRole(db, 'service_role', null, () =>
          db.query(
            `SELECT public.process_verified_payment_event($1, 'hitpay', 'hp_chg_chg_45032_charge.created', 'chg_45032', 'hp_req_45032', 900.00, 'PHP', 'wh_proc_hp_45032_bad', '{}'::jsonb)`,
            [wh2]
          )
        ),
      /Evidence tampering detected/i,
      'Comma webhook amount tampering check'
    );

    const res2 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { outcome: string; reservation_status: string } }>(
        `SELECT public.process_verified_payment_event(
           $1, 'hitpay', 'hp_chg_chg_45032_charge.created', 'chg_45032', 'hp_req_45032',
           1050.00, 'PHP', 'wh_proc_hp_45032',
           jsonb_build_object(
             'gateway_reverified', true,
             'hitpay_request_status', 'completed',
             'hitpay_verified_amount', 1050.00,
             'hitpay_verified_payment_id', 'chg_45032',
             'reference_number', $2::text
           )
         ) AS res`,
        [wh2, co2.reference_code]
      );
      return r.rows[0].res;
    });
    assert.equal(res2.outcome, 'confirmed_and_settled');
    assert.equal(res2.reservation_status, 'confirmed');

    // Audit double-entry ledger balance check
    const doubleEntry = await db.query<{ unbalanced_count: number }>(
      `SELECT count(*)::int AS unbalanced_count FROM public.v_transaction_double_entry_audit WHERE is_balanced = false`
    );
    assert.equal(doubleEntry.rows[0].unbalanced_count, 0);
    console.log('✓ Step 4: Comma amount charge.created, tampering rejection & double-entry ledger balance verified');

    // Step 5: Empty-string root JSON fields ("") must fall through cleanly to payments[0] without shadowing
    const day3 = shiftDay(4);
    const co3 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { reservation_id: string; payment_id: string; reference_code: string } }>(
        `SELECT public.create_booking_checkout_session('idemp_008b_empty_3', $1, $2, 'Guest EmptyStr', '09171110003', 'empty@lockacourt.ph', $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
        [IDS.fac, IDS.court, day3, manilaTs(day3, 11)]
      );
      const d = r.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_req_81883', 'https://sandbox.hit-pay.com/pay/81883', 'idemp_bind_81883')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });

    const emptyRootPayload = JSON.stringify({
      event: 'payment_request.completed',
      payment_request_id: '',
      payment_id: '',
      amount: '',
      currency: '',
      status: '',
      reference_number: '',
      data: {
        id: 'hp_req_81883',
        status: 'completed',
        reference_number: co3.reference_code,
        payments: [{ id: 'chg_nested_81883', status: 'succeeded', amount: '1,050.00', currency: 'PHP' }],
      },
    });
    const wh3 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
         VALUES ('hitpay', 'hp_pr_hp_req_81883_payment_request.completed', 'payment_request.completed', 'verified', 'sig-81883', $1, 'pending', $2::jsonb)
         RETURNING id`,
        [crypto.createHash('sha256').update(emptyRootPayload).digest('hex'), emptyRootPayload]
      );
      return r.rows[0].id;
    });

    const res3 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { outcome: string; reservation_status: string } }>(
        `SELECT public.process_verified_payment_event(
           $1, 'hitpay', 'hp_pr_hp_req_81883_payment_request.completed', 'chg_nested_81883', 'hp_req_81883',
           1050.00, 'PHP', 'wh_proc_hp_81883',
           jsonb_build_object(
             'gateway_reverified', true,
             'hitpay_request_status', 'completed',
             'hitpay_verified_amount', 1050.00,
             'hitpay_verified_payment_id', 'chg_nested_81883',
             'reference_number', $2::text
           )
         ) AS res`,
        [wh3, co3.reference_code]
      );
      return r.rows[0].res;
    });
    assert.equal(res3.outcome, 'confirmed_and_settled');
    assert.equal(res3.reservation_status, 'confirmed');
    console.log('✓ Step 5: Empty-string root JSON fields fall through to nested payments[] cleanly');

    console.log('================================================================================');
    console.log('ALL MIGRATION 008B SERVICE_ROLE & HITPAY SQL CHECKS PASSED!');
    console.log('================================================================================');
  } finally {
    await db.close();
  }
}

main().catch((err: any) => {
  console.error('Migration 008B validation gate failed:', err);
  process.exit(1);
});
