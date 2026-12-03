// ==============================================================================
// LockaCourt — Migration 008A Financial Infrastructure Recovery Validation Gate
// File: tests/supabase/run-008a-validation-gate.ts
//
// Simulates the verified hosted Supabase drift (ouxlradqiuepqumkbdfj), runs:
//   1. Baseline 001..007b + 9 active/confirmed reservations & allocations +
//      disabled open_play_settings + 0.0500 commission rate
//   2. Simulated hosted drift (drops the 13 missing functions, 3 triggers, 4 views,
//      canonical_payload_hash constraint/NOT NULL, webhook created_at/updated_at,
//      payout UQs/FKs, and loosened PUBLIC ACLs)
//   3. supabase/diagnostics/008a_preflight_readonly.sql (read-only gap detection)
//   4. supabase/migrations/008a_financial_infrastructure_recovery.sql (1st apply)
//   5. supabase/migrations/008a_financial_infrastructure_recovery.sql (2nd idempotent apply)
//   6. supabase/diagnostics/008a_postflight_verify.sql (all PASS assertions)
//   7. Post-recovery runtime ledger, webhook, payout, Open Play overlap liability,
//      and Zero-Trust ACL/RLS verification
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

const BASE_MIGRATIONS = [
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
];

const IDS = {
  ownerA: '11111111-1111-4111-8111-111111111111',
  staffA: '22222222-2222-4222-8222-222222222222',
  ownerB: '33333333-3333-4333-8333-333333333333',
  orgA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  orgB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
  facA1: 'f1111111-1111-4111-8111-111111111111',
  facB1: 'f2222222-2222-4222-8222-222222222222',
  courtA1: 'c1111111-1111-4111-8111-111111111111',
  courtA2: 'c1111111-1111-4111-8111-111111111112',
  courtB1: 'c2222222-2222-4222-8222-222222222221',
};

async function createBaseDb(): Promise<PGlite> {
  const db = new PGlite({
    extensions: { uuid_ossp, pgcrypto, btree_gist },
  });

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

  for (const file of BASE_MIGRATIONS) {
    const sql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8');
    await db.exec(sql);
  }

  return db;
}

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
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '', true)`);
    }
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      await db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

async function expectError(fn: () => Promise<unknown>, pattern: RegExp | string, label: string) {
  let failed = false;
  try {
    await fn();
  } catch (err: unknown) {
    failed = true;
    const msg = String((err as { message?: string })?.message || err);
    if (typeof pattern === 'string') {
      assert.ok(msg.toLowerCase().includes(pattern.toLowerCase()), `${label}: expected "${pattern}", got "${msg}"`);
    } else {
      assert.match(msg, pattern, `${label}: unexpected error message "${msg}"`);
    }
  }
  assert.ok(failed, `${label}: expected error to be thrown`);
}

function shiftDay(daysOffset: number): string {
  const d = new Date(Date.now() + daysOffset * 86_400_000);
  const manila = new Date(d.getTime() + 8 * 3600_000);
  return manila.toISOString().slice(0, 10);
}

function manilaTs(dateStr: string, hour: number, min = 0): string {
  const hh = String(hour).padStart(2, '0');
  const mm = String(min).padStart(2, '0');
  return `${dateStr}T${hh}:${mm}:00+08:00`;
}

async function seedWorldWith9Reservations(db: PGlite) {
  await db.query(
    `INSERT INTO auth.users (id, email) VALUES
     ($1, 'ownera@lockacourt.ph'),
     ($2, 'staffa@lockacourt.ph'),
     ($3, 'ownerb@lockacourt.ph')`,
    [IDS.ownerA, IDS.staffA, IDS.ownerB]
  );

  await db.query(
    `INSERT INTO public.organizations (id, name, slug) VALUES
     ($1, 'Org Alpha', 'org-alpha'),
     ($2, 'Org Beta', 'org-beta')`,
    [IDS.orgA, IDS.orgB]
  );

  await db.query(
    `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
     ($1, $3, 'owner'),
     ($1, $4, 'staff'),
     ($2, $5, 'owner')`,
    [IDS.orgA, IDS.orgB, IDS.ownerA, IDS.staffA, IDS.ownerB]
  );

  await db.query(
    `INSERT INTO public.facilities (id, organization_id, name, slug, timezone, open_hour, close_hour, currency, is_active, is_demo) VALUES
     ($1, $3, 'Alpha Arena Main', 'alpha-arena-main', 'Asia/Manila', 6, 22, '₱', true, false),
     ($2, $4, 'Beta Courts', 'beta-courts', 'Asia/Manila', 6, 22, '₱', true, false)`,
    [IDS.facA1, IDS.facB1, IDS.orgA, IDS.orgB]
  );

  await db.query(
    `INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
     ($1, $4, 'Pickle Court 1', 'Pickleball', 400.00, true),
     ($2, $4, 'Pickle Court 2', 'Pickleball', 400.00, true),
     ($3, $5, 'Beta Court 1', 'Pickleball', 500.00, true)`,
    [IDS.courtA1, IDS.courtA2, IDS.courtB1, IDS.facA1, IDS.facB1]
  );

  // Initialize Open Play settings as DISABLED (matching hosted state)
  await asRole(db, 'authenticated', IDS.ownerA, () =>
    db.query(`SELECT public.upsert_open_play_settings($1, false)`, [IDS.facA1])
  );
  await asRole(db, 'authenticated', IDS.ownerB, () =>
    db.query(`SELECT public.upsert_open_play_settings($1, false)`, [IDS.facB1])
  );

  // Create 9 active/confirmed reservations across future dates (matching hosted 9-reservation baseline)
  const dayStart = shiftDay(2);
  for (let i = 0; i < 9; i++) {
    const courtId = i < 4 ? IDS.courtA1 : i < 7 ? IDS.courtA2 : IDS.courtB1;
    const facId = i < 7 ? IDS.facA1 : IDS.facB1;
    const hour = 8 + (i % 4) * 2;
    await asRole(db, 'service_role', null, () =>
      db.query(
        `SELECT public.create_public_reservation($1, $2, $3, $4, NULL, $5::date, $6::timestamptz, 60, false)`,
        [facId, courtId, `Baseline Guest ${i + 1}`, `0917000100${i}`, dayStart, manilaTs(dayStart, hour)]
      )
    );
  }
}

async function simulateHostedDrift(db: PGlite) {
  await db.exec(`
    -- 1. Drop 4 missing 005D audit views
    DROP VIEW IF EXISTS public.v_financial_reconciliation_overview CASCADE;
    DROP VIEW IF EXISTS public.v_payout_lifecycle_reconciliation CASCADE;
    DROP VIEW IF EXISTS public.v_payment_commission_audit CASCADE;
    DROP VIEW IF EXISTS public.v_transaction_double_entry_audit CASCADE;

    -- 2. Drop 3 missing triggers & 13 missing functions
    DROP TRIGGER IF EXISTS trg_enforce_financial_tx_canonical_hash ON public.financial_transactions;
    DROP TRIGGER IF EXISTS trg_enforce_positive_ledger_entry_amount ON public.ledger_entries;
    DROP TRIGGER IF EXISTS trg_protect_payout_lifecycle_logs_immutability ON public.payout_lifecycle_logs;

    DO $$
    DECLARE
      r RECORD;
    BEGIN
      FOR r IN
        SELECT p.oid::regprocedure::text AS sig
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
            'enforce_financial_tx_canonical_hash',
            'enforce_positive_ledger_entry_amount',
            'fn_protect_payout_lifecycle_logs_immutability',
            'create_booking_checkout_session',
            'bind_provider_checkout_session',
            'process_verified_payment_event',
            'process_verified_refund_event',
            'process_settlement_clearing',
            'request_owner_payout',
            'confirm_owner_payout_disbursement',
            'fail_owner_payout_release',
            'reconcile_organization_finances',
            'get_financial_reconciliation_summary'
          ])
      LOOP
        EXECUTE 'DROP FUNCTION IF EXISTS ' || r.sig || ' CASCADE';
      END LOOP;
    END $$;

    -- 3. Drop repaired columns & constraints to match verified hosted drift
    ALTER TABLE public.financial_transactions
      DROP CONSTRAINT IF EXISTS chk_financial_tx_canonical_hash_md5;
    ALTER TABLE public.financial_transactions
      ALTER COLUMN canonical_payload_hash DROP NOT NULL;

    -- Replace fn_protect_webhook_inbox_immutability without updated_at reference while column is dropped
    DROP TRIGGER IF EXISTS trg_protect_webhook_inbox_immutability ON public.provider_webhook_events;
    DROP FUNCTION IF EXISTS public.fn_protect_webhook_inbox_immutability() CASCADE;
    ALTER TABLE public.provider_webhook_events
      DROP COLUMN IF EXISTS created_at,
      DROP COLUMN IF EXISTS updated_at;

    ALTER TABLE public.payout_lifecycle_logs DROP CONSTRAINT IF EXISTS fk_payout_lifecycle_logs_payout_org;
    ALTER TABLE public.payouts DROP CONSTRAINT IF EXISTS fk_payouts_method_org;
    ALTER TABLE public.payouts DROP CONSTRAINT IF EXISTS fk_payouts_journal_reserve_org;
    ALTER TABLE public.payouts DROP CONSTRAINT IF EXISTS fk_payouts_journal_terminal_org;
    ALTER TABLE public.settlement_items DROP CONSTRAINT IF EXISTS fk_settlement_items_payment_org_fac;
    ALTER TABLE public.payout_methods DROP CONSTRAINT IF EXISTS uq_payout_methods_id_org;
    ALTER TABLE public.payouts DROP CONSTRAINT IF EXISTS uq_payouts_id_org;
    ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS uq_payments_id_org_facility;

    -- 4. Loosen ACLs to simulate drifted PUBLIC grants
    DO $$
    DECLARE
      r RECORD;
    BEGIN
      FOR r IN
        SELECT p.oid::regprocedure::text AS sig
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND (p.proname LIKE 'post_%' OR p.proname = 'create_rental_checkout_session')
      LOOP
        EXECUTE 'GRANT EXECUTE ON FUNCTION ' || r.sig || ' TO PUBLIC, anon, authenticated';
      END LOOP;
    END $$;
    GRANT SELECT ON public.v_masked_payout_methods TO PUBLIC, anon;
  `);
}

async function main() {
  console.log('================================================================================');
  console.log('LockaCourt — Migration 008A Financial Recovery & Verification Gate');
  console.log('================================================================================');

  const db = await createBaseDb();
  try {
    await seedWorldWith9Reservations(db);
    await simulateHostedDrift(db);
    console.log('✓ Step 1: Seeded 9 active reservations + disabled Open Play + simulated hosted DB drift');

    // Step 2: Execute Read-Only Preflight SQL on drifted DB
    const preflightSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/diagnostics/008a_preflight_readonly.sql'),
      'utf8'
    );
    const preflightResults = await db.exec(preflightSql);
    assert.ok(preflightResults.length >= 10, 'Preflight SQL should execute all diagnostic queries cleanly');

    const fnCheckResult = preflightResults[1];
    const fnRows = fnCheckResult.rows as Array<{ proname: string; exists_in_db: boolean }>;
    const missingInPreflight = fnRows.filter((r) => !r.exists_in_db).map((r) => r.proname);
    assert.equal(missingInPreflight.length, 14, `Expected 14 missing functions in drifted preflight (13 + webhook trigger fn), found: ${missingInPreflight.join(', ')}`);

    const viewCheckResult = preflightResults[3];
    const missingViews = (viewCheckResult.rows as Array<{ view_name: string; exists_in_db: boolean }>)
      .filter((r) => !r.exists_in_db)
      .map((r) => r.view_name);
    assert.deepEqual(
      missingViews.sort(),
      [
        'v_financial_reconciliation_overview',
        'v_payment_commission_audit',
        'v_payout_lifecycle_reconciliation',
        'v_transaction_double_entry_audit',
      ],
      'Preflight must detect all 4 missing 005D views'
    );
    console.log('✓ Step 2: Read-only 008a_preflight_readonly.sql executed cleanly & detected drifted objects');

    // Step 3: Apply 008a_financial_infrastructure_recovery.sql (1st run)
    const migration008aSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/migrations/008a_financial_infrastructure_recovery.sql'),
      'utf8'
    );
    await db.exec(migration008aSql);
    console.log('✓ Step 3: Applied 008a_financial_infrastructure_recovery.sql cleanly (atomic COMMIT + internal checks)');

    // Step 4: Re-apply 008a_financial_infrastructure_recovery.sql (Idempotency check)
    await db.exec(migration008aSql);
    console.log('✓ Step 4: Re-applied 008a_financial_infrastructure_recovery.sql (strict idempotency verified)');

    // Step 5: Execute Read-Only Postflight Verification SQL
    const postflightSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/diagnostics/008a_postflight_verify.sql'),
      'utf8'
    );
    const postResults = await db.exec(postflightSql);
    assert.equal(postResults.length, 9, 'Postflight SQL should execute all 9 verification queries');

    // Check every verification_status row in sections 1..4
    for (let idx = 0; idx < 4; idx++) {
      const rows = postResults[idx].rows as Array<Record<string, unknown>>;
      assert.ok(rows.length > 0, `Postflight section ${idx + 1} returned 0 rows`);
      for (const row of rows) {
        assert.equal(
          row.verification_status,
          'PASS',
          `Postflight section ${idx + 1} failed row: ${JSON.stringify(row)}`
        );
      }
    }

    // Section 4B column nullability statuses
    const colStatusRow = postResults[4].rows[0] as Record<string, string>;
    assert.equal(colStatusRow.canonical_payload_hash_not_null_status, 'PASS');
    assert.equal(colStatusRow.webhook_updated_at_status, 'PASS');
    assert.equal(colStatusRow.webhook_created_at_status, 'PASS');

    // Section 5A commission rate 0.0500
    const commRow = postResults[5].rows[0] as { default_commission_rate: string; commission_rate_status: string };
    assert.equal(commRow.commission_rate_status, 'PASS');
    assert.equal(Number(commRow.default_commission_rate), 0.05);

    // Section 5B open_play_settings remains disabled
    const opRow = postResults[6].rows[0] as {
      facilities_with_open_play_settings: number;
      enabled_count: number;
      open_play_disabled_status: string;
    };
    assert.equal(Number(opRow.facilities_with_open_play_settings), 2);
    assert.equal(Number(opRow.enabled_count), 0);
    assert.equal(opRow.open_play_disabled_status, 'PASS');

    // Section 5C all 9 reservations + court allocations intact
    const bookingRow = postResults[7].rows[0] as { active_reservations: number; reservation_allocations: number };
    assert.equal(Number(bookingRow.active_reservations), 9);
    assert.equal(Number(bookingRow.reservation_allocations), 9);

    // Section 5D reconciliation summary healthy
    const summaryRow = postResults[8].rows[0] as { financial_reconciliation_summary: { is_healthy: boolean; total_discrepancies: number } };
    assert.equal(summaryRow.financial_reconciliation_summary.is_healthy, true);
    assert.equal(summaryRow.financial_reconciliation_summary.total_discrepancies, 0);
    console.log('✓ Step 5: 008a_postflight_verify.sql returned PASS on all functions, triggers, views, constraints, ACLs, 5% fee, Open Play disabled, and 9 reservations');

    // Step 6: Runtime Trigger Guards, Webhook Immutability, HitPay Capture, Clearing, Payout Lifecycle & Refund
    // 6a. Trigger guards: invalid canonical_payload_hash & non-positive ledger amount rejected
    await expectError(
      () =>
        db.query(
          `INSERT INTO public.financial_transactions (organization_id, transaction_type, idempotency_key, description, canonical_payload_hash)
           VALUES ($1, 'booking_settlement', 'bad-hash-008a', 'Bad hash test', 'not-an-md5')`,
          [IDS.orgA]
        ),
      /canonical_payload_hash|md5/i,
      'Trigger guard: canonical_payload_hash MD5 enforcement'
    );

    const dayFuture = shiftDay(4);
    // Book 120 mins at ₱400/hr = ₱800.00 total (5% = ₱40.00 fee, ₱760.00 owner share) so payout >= ₱500 min succeeds
    const coHitPay = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{
        res: {
          reservation_id: string;
          payment_id: string;
          reference_code: string;
          expected_amount: number;
          commission_amount: number;
          owner_gross_share: number;
        };
      }>(
        `SELECT public.create_booking_checkout_session('idemp_008a_hp_booking_001', $1, $2, 'Recovery Test Guest', '09178880001', 'rec@lockacourt.ph', $3::date, $4::timestamptz, 120, 'hitpay') AS res`,
        [IDS.facA1, IDS.courtA1, dayFuture, manilaTs(dayFuture, 10)]
      );
      return r.rows[0].res;
    });
    assert.equal(Number(coHitPay.expected_amount), 800);
    assert.equal(Number(coHitPay.commission_amount), 40);
    assert.equal(Number(coHitPay.owner_gross_share), 760);

    await asRole(db, 'service_role', null, () =>
      db.query(
        `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_cs_008a_1', 'https://sandbox.hit-pay.com/pay/008a1', 'idemp_bind_008a_hp_001')`,
        [coHitPay.payment_id, coHitPay.reservation_id]
      )
    );

    const whPayload = JSON.stringify({
      id: 'hp_cs_008a_1',
      payment_request_id: 'hp_cs_008a_1',
      payment_id: 'hp_pay_008a_1',
      amount: '800.00',
      currency: 'PHP',
      status: 'completed',
      reference_number: coHitPay.reference_code,
    });
    const whHash = crypto.createHash('sha256').update(whPayload).digest('hex');

    const whInsert = await db.query<{ id: string; created_at: string; updated_at: string }>(
      `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
       VALUES ('hitpay', 'evt_hp_008a_1', 'payment_request.completed', 'verified', 'sig-ok', $1, 'pending', $2::jsonb)
       RETURNING id, created_at::text, updated_at::text`,
      [whHash, whPayload]
    );
    assert.ok(whInsert.rows[0].created_at);
    assert.ok(whInsert.rows[0].updated_at);

    // Webhook immutability trigger blocks payload tampering
    await expectError(
      () =>
        db.query(
          `UPDATE public.provider_webhook_events SET payload = '{}'::jsonb WHERE id = $1`,
          [whInsert.rows[0].id]
        ),
      /immutable/i,
      'Webhook payload tampering rejected'
    );

    const settleHp = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { outcome: string; reservation_status: string; journal_transaction_id: string } }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', 'evt_hp_008a_1', 'hp_pay_008a_1', 'hp_cs_008a_1', 800.00, 'PHP', 'idemp-settle-008a-1', '{}'::jsonb) AS res`,
        [whInsert.rows[0].id]
      );
      return r.rows[0].res;
    });
    assert.equal(settleHp.outcome, 'confirmed_and_settled');
    assert.equal(settleHp.reservation_status, 'confirmed');

    // Non-positive ledger entry rejected even by direct SQL
    await expectError(
      () =>
        db.query(
          `INSERT INTO public.ledger_entries (transaction_id, organization_id, account_code, entry_direction, amount, entry_order, running_balance)
           VALUES ($1, $2, '1010', 'DEBIT', 0.00, 99, 0.00)`,
          [settleHp.journal_transaction_id, IDS.orgA]
        ),
      /positive/i,
      'Trigger guard: non-positive ledger_entries amount rejected'
    );

    // Create settlement batch + item matching 760.00 net settled & clear funds to available balance
    const batchInsert = await db.query<{ id: string }>(
      `INSERT INTO public.settlement_batches (provider_name, provider_batch_id, settlement_date, total_gross_amount, total_net_amount, total_fee_amount, status, verified_at)
       VALUES ('hitpay', 'batch_hp_008a_001', CURRENT_DATE, 800.00, 760.00, 40.00, 'pending_reconciliation', now())
       RETURNING id`
    );
    const batchId = batchInsert.rows[0].id;
    await db.query(
      `INSERT INTO public.settlement_items (batch_id, payment_id, provider_payment_id, organization_id, facility_id, gross_amount, provider_fee_amount, net_settled_amount, settlement_status)
       VALUES ($1, $2, 'hp_pay_008a_1', $3, $4, 800.00, 40.00, 760.00, 'matched')`,
      [batchId, coHitPay.payment_id, IDS.orgA, IDS.facA1]
    );

    const clearRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; net_amount: number } }>(
        `SELECT public.process_settlement_clearing($1, $2, $3, 760.00, 'batch_hp_008a_001', 'idemp_clear_008a_001') AS res`,
        [batchId, IDS.orgA, IDS.facA1]
      );
      return r.rows[0].res;
    });
    assert.equal(clearRes.success, true);
    assert.equal(Number(clearRes.net_amount), 760);

    const pmMethod = await db.query<{ id: string }>(
      `INSERT INTO public.payout_methods (organization_id, method_type, provider_name, provider_recipient_token, account_holder_name, masked_account_number, bank_code, bank_name, is_active, is_default, verification_status)
       VALUES ($1, 'bank_transfer', 'hitpay', 'tok_alpha_008a', 'Org Alpha Owner', '****4321', 'BPI', 'Bank of the Philippine Islands', true, true, 'verified')
       RETURNING id`,
      [IDS.orgA]
    );

    const payoutReq = await asRole(db, 'authenticated', IDS.ownerA, async () => {
      const r = await db.query<{ res: { success: boolean; payout_id: string; status: string } }>(
        `SELECT public.request_owner_payout($1, $2, 500.00, 'idemp_payout_req_008a_001') AS res`,
        [IDS.orgA, pmMethod.rows[0].id]
      );
      return r.rows[0].res;
    });
    assert.equal(payoutReq.success, true);
    assert.equal(payoutReq.status, 'approved_reserved');

    // payout_lifecycle_logs immutability trigger blocks UPDATE and DELETE
    await expectError(
      () =>
        db.query(`UPDATE public.payout_lifecycle_logs SET trigger_source = 'tamper' WHERE payout_id = $1`, [
          payoutReq.payout_id,
        ]),
      /immutable/i,
      'Trigger guard: payout_lifecycle_logs UPDATE blocked'
    );
    await expectError(
      () =>
        db.query(`DELETE FROM public.payout_lifecycle_logs WHERE payout_id = $1`, [
          payoutReq.payout_id,
        ]),
      /immutable/i,
      'Trigger guard: payout_lifecycle_logs DELETE blocked'
    );

    // Authoritative payout disbursement confirmation via verified webhook event
    const whPayoutPaidPayload = JSON.stringify({
      data: {
        id: 'hp_po_008a_001',
        attributes: {
          amount: 50000,
          currency: 'PHP',
          status: 'paid',
          destination: pmMethod.rows[0].id,
          metadata: { organization_id: IDS.orgA },
        },
      },
    });
    const whPayoutPaid = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
       VALUES ('hitpay', 'evt_hp_po_paid_008a_1', 'payout.paid', 'verified', 'sig-po-paid', $1, 'pending', $2::jsonb)
       RETURNING id`,
      [crypto.createHash('sha256').update(whPayoutPaidPayload).digest('hex'), whPayoutPaidPayload]
    );

    const payoutConfirm = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; status: string } }>(
        `SELECT public.confirm_owner_payout_disbursement(
           $1, 'hp_po_008a_001',
           jsonb_build_object('webhook_event_id', $2::uuid, 'provider_reference', 'hp_po_008a_001', 'disbursement_status', 'succeeded'),
           'idemp_payout_disb_008a_1'
         ) AS res`,
        [payoutReq.payout_id, whPayoutPaid.rows[0].id]
      );
      return r.rows[0].res;
    });
    assert.equal(payoutConfirm.success, true);
    assert.equal(payoutConfirm.status, 'paid');

    // Book another ₱800 & clear to fund a second ₱500 payout that fails & releases reserve
    const coHitPay2 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{
        res: { reservation_id: string; payment_id: string; reference_code: string };
      }>(
        `SELECT public.create_booking_checkout_session('idemp_008a_hp_booking_002', $1, $2, 'Recovery Test Guest 2', '09178880009', 'rec2@lockacourt.ph', $3::date, $4::timestamptz, 120, 'hitpay') AS res`,
        [IDS.facA1, IDS.courtA1, dayFuture, manilaTs(dayFuture, 14)]
      );
      const d = r.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_cs_008a_2', 'https://sandbox.hit-pay.com/pay/008a2', 'idemp_bind_008a_hp_002')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });
    const wh2Payload = JSON.stringify({
      id: 'hp_cs_008a_2',
      payment_request_id: 'hp_cs_008a_2',
      payment_id: 'hp_pay_008a_2',
      amount: '800.00',
      currency: 'PHP',
      status: 'completed',
      reference_number: coHitPay2.reference_code,
    });
    const wh2 = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
       VALUES ('hitpay', 'evt_hp_008a_2', 'payment_request.completed', 'verified', 'sig-ok2', $1, 'pending', $2::jsonb)
       RETURNING id`,
      [crypto.createHash('sha256').update(wh2Payload).digest('hex'), wh2Payload]
    );
    await asRole(db, 'service_role', null, () =>
      db.query(
        `SELECT public.process_verified_payment_event($1, 'hitpay', 'evt_hp_008a_2', 'hp_pay_008a_2', 'hp_cs_008a_2', 800.00, 'PHP', 'idemp_settle_008a_002', '{}'::jsonb)`,
        [wh2.rows[0].id]
      )
    );
    const batch2 = await db.query<{ id: string }>(
      `INSERT INTO public.settlement_batches (provider_name, provider_batch_id, settlement_date, total_gross_amount, total_net_amount, total_fee_amount, status, verified_at)
       VALUES ('hitpay', 'batch_hp_008a_002', CURRENT_DATE, 800.00, 760.00, 40.00, 'pending_reconciliation', now())
       RETURNING id`
    );
    await db.query(
      `INSERT INTO public.settlement_items (batch_id, payment_id, provider_payment_id, organization_id, facility_id, gross_amount, provider_fee_amount, net_settled_amount, settlement_status)
       VALUES ($1, $2, 'hp_pay_008a_2', $3, $4, 800.00, 40.00, 760.00, 'matched')`,
      [batch2.rows[0].id, coHitPay2.payment_id, IDS.orgA, IDS.facA1]
    );
    await asRole(db, 'service_role', null, () =>
      db.query(
        `SELECT public.process_settlement_clearing($1, $2, $3, 760.00, 'batch_hp_008a_002', 'idemp_clear_008a_002')`,
        [batch2.rows[0].id, IDS.orgA, IDS.facA1]
      )
    );

    const payoutReqFail = await asRole(db, 'authenticated', IDS.ownerA, async () => {
      const r = await db.query<{ res: { success: boolean; payout_id: string; status: string } }>(
        `SELECT public.request_owner_payout($1, $2, 500.00, 'idemp_payout_req_fail_008a_1') AS res`,
        [IDS.orgA, pmMethod.rows[0].id]
      );
      return r.rows[0].res;
    });
    assert.equal(payoutReqFail.success, true);

    const whPayoutFailPayload = JSON.stringify({
      data: {
        id: 'hp_po_fail_008a_001',
        attributes: {
          currency: 'PHP',
          status: 'failed',
          failure_code: 'ACCOUNT_NUMBER_INVALID',
          destination: pmMethod.rows[0].id,
          metadata: { organization_id: IDS.orgA },
        },
      },
    });
    const whPayoutFail = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
       VALUES ('hitpay', 'evt_hp_po_fail_008a_1', 'payout.failed', 'verified', 'sig-po-fail', $1, 'pending', $2::jsonb)
       RETURNING id`,
      [crypto.createHash('sha256').update(whPayoutFailPayload).digest('hex'), whPayoutFailPayload]
    );
    const payoutFailRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; status: string } }>(
        `SELECT public.fail_owner_payout_release(
           $1, 'Simulated bank rail failure',
           jsonb_build_object('webhook_event_id', $2::uuid, 'failure_code', 'ACCOUNT_NUMBER_INVALID', 'provider_status', 'failed'),
           'idemp_payout_fail_008a_1'
         ) AS res`,
        [payoutReqFail.payout_id, whPayoutFail.rows[0].id]
      );
      return r.rows[0].res;
    });
    assert.equal(payoutFailRes.success, true);
    assert.equal(payoutFailRes.status, 'failed');

    // Partial refund on HitPay ₱800 capture (₱100.00) + reconciliation audit views check
    const whRefundPayload = JSON.stringify({
      refund_id: 'ref_hp_008a_1',
      payment_id: 'hp_pay_008a_1',
      payment_request_id: 'hp_cs_008a_1',
      status: 'partially_refunded',
      amount_refunded: '100.00',
      currency: 'PHP',
    });
    const whRefund = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
       VALUES ('hitpay', 'evt_hp_ref_008a_1', 'charge.updated', 'verified', 'sig-ref', $1, 'pending', $2::jsonb)
       RETURNING id`,
      [crypto.createHash('sha256').update(whRefundPayload).digest('hex'), whRefundPayload]
    );
    const refundRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { status: string; total_refunded: number } }>(
        `SELECT public.process_verified_refund_event(
           $1, 100.00, 'Partial refund check', 'ref_hp_008a_1',
           jsonb_build_object(
             'webhook_event_id', $2::uuid,
             'gateway_refund_verified', true,
             'verified_refund_amount', 100.00,
             'gateway_refund_payment_id', 'hp_pay_008a_1',
             'gateway_refund_currency', 'PHP'
           ),
           'idemp-ref-008a-1', true
         ) AS res`,
        [coHitPay.payment_id, whRefund.rows[0].id]
      );
      return r.rows[0].res;
    });
    assert.equal(refundRes.status, 'partially_refunded');
    assert.equal(Number(refundRes.total_refunded), 100);
    console.log('✓ Step 6: Trigger guards, HitPay settlement, clearing, payout disbursement/failure & partial refund passed');

    // Step 7: Late payment after Open Play court_allocations claim routes cleanly to Account 2030
    const dayLate = shiftDay(6);
    const lateCo = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{
        res: { reservation_id: string; payment_id: string; reference_code: string; expected_amount: number };
      }>(
        `SELECT public.create_booking_checkout_session('idemp_008a_late_booking_001', $1, $2, 'Late Conflict Guest', '09178880002', 'late@lockacourt.ph', $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
        [IDS.facA1, IDS.courtA2, dayLate, manilaTs(dayLate, 14)]
      );
      const d = r.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_cs_008a_late_1', 'https://sandbox.hit-pay.com/pay/008alate', 'idemp-bind-008a-late-1')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });

    // Enable Open Play temporarily only for facA1 inside a sub-check? No — let's keep open_play_settings disabled
    // at end by testing direct court_allocations conflict or restoring open_play_settings = false afterwards.
    await asRole(db, 'authenticated', IDS.ownerA, () =>
      db.query(`SELECT public.upsert_open_play_settings($1, true, 'four_in_four_out', 15, 2)`, [IDS.facA1])
    );
    await db.query(
      `UPDATE public.reservations SET hold_expires_at = now() - interval '2 minutes' WHERE id = $1`,
      [lateCo.reservation_id]
    );
    await asRole(db, 'authenticated', IDS.ownerA, async () => {
      const c = await db.query<{ res: { session_id: string } }>(
        `SELECT public.create_open_play_session($1, '008A Overlap Guard', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
        [IDS.facA1, dayLate, manilaTs(dayLate, 14), manilaTs(dayLate, 16), IDS.courtA2]
      );
      await db.query(`SELECT public.publish_open_play_session($1)`, [c.rows[0].res.session_id]);
    });

    const whLatePayload = JSON.stringify({
      id: 'hp_cs_008a_late_1',
      payment_request_id: 'hp_cs_008a_late_1',
      payment_id: 'hp_pay_008a_late_1',
      amount: String(lateCo.expected_amount),
      currency: 'PHP',
      status: 'completed',
      reference_number: lateCo.reference_code,
    });
    const whLate = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
       VALUES ('hitpay', 'evt_hp_008a_late_1', 'payment_request.completed', 'verified', 'sig-late', $1, 'pending', $2::jsonb)
       RETURNING id`,
      [crypto.createHash('sha256').update(whLatePayload).digest('hex'), whLatePayload]
    );
    const lateSettle = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { outcome: string; requires_refund: boolean } }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', 'evt_hp_008a_late_1', 'hp_pay_008a_late_1', 'hp_cs_008a_late_1', $2, 'PHP', 'idemp-settle-008a-late-1', '{}'::jsonb) AS res`,
        [whLate.rows[0].id, lateCo.expected_amount]
      );
      return r.rows[0].res;
    });
    assert.equal(lateSettle.outcome, 'late_payment_liability_recorded');
    assert.equal(lateSettle.requires_refund, true);

    // Disable Open Play back to confirm feature setting control
    await asRole(db, 'authenticated', IDS.ownerA, () =>
      db.query(`SELECT public.upsert_open_play_settings($1, false)`, [IDS.facA1])
    );
    console.log('✓ Step 7: Late verified payment over court_allocations conflict routed cleanly to Account 2030');

    // Step 7b: Rental checkout coexistence (create_rental_checkout_session + stale hold expiry without premature payment cancellation -> Account 2030)
    const dayRental = shiftDay(7);
    const equipCreateRes = await asRole(db, 'authenticated', IDS.ownerA, async () => {
      const r = await db.query<{ res: { equipment_item_id: string } }>(
        `SELECT public.create_facility_equipment_item(
           $1, 'Pro Pickleball Paddle 008A', 'rental', 'per_booking', 120.00, 4, 0, 4,
           ARRAY['Pickleball'], false, ARRAY[]::uuid[], 'Stage 008A rental test', NULL, 1, 'PHP', 'Initial stock'
         ) AS res`,
        [IDS.facA1]
      );
      return r.rows[0].res;
    });
    const equipId = equipCreateRes.equipment_item_id;

    const rentalCo = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{
        res: {
          reservation_id: string;
          payment_id: string;
          reference_code: string;
          expected_amount: number;
          rental_total: number;
        };
      }>(
        `SELECT public.create_rental_checkout_session(
           'idemp_008a_rental_late_01', $1, $2, 'Rental Late Guest', '09178880005', 'rental_late@lockacourt.ph',
           $3::date, $4::timestamptz, 60, 'hitpay', jsonb_build_object($5::text, 2)
         ) AS res`,
        [IDS.facA1, IDS.courtA2, dayRental, manilaTs(dayRental, 16), equipId]
      );
      const d = r.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_cs_008a_rent_late_1', 'https://sandbox.hit-pay.com/pay/008arent', 'idemp-bind-008a-rent-1')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });
    assert.equal(Number(rentalCo.rental_total), 240);

    // Expire both reservation hold and payment expires_at, then confirm an unrelated booking triggers expiry WITHOUT cancelling pending payment
    await db.query(`UPDATE public.reservations SET hold_expires_at = now() - interval '3 minutes' WHERE id = $1`, [
      rentalCo.reservation_id,
    ]);
    await db.query(`UPDATE public.payments SET expires_at = now() - interval '3 minutes' WHERE id = $1`, [
      rentalCo.payment_id,
    ]);

    await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { reservation_id: string; payment_id: string } }>(
        `SELECT public.create_booking_checkout_session('idemp_008a_claim_slot_01', $1, $2, 'Successor Guest', '09178880006', 'succ@lockacourt.ph', $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
        [IDS.facA1, IDS.courtA2, dayRental, manilaTs(dayRental, 16)]
      );
      return r.rows[0].res;
    });

    const rentalPayRow = await db.query<{ status: string }>(
      `SELECT status FROM public.payments WHERE id = $1`,
      [rentalCo.payment_id]
    );
    assert.equal(
      rentalPayRow.rows[0].status,
      'pending',
      'Stale hold expiry must NOT prematurely cancel pending payment before late webhook'
    );

    const whRentLatePayload = JSON.stringify({
      id: 'hp_cs_008a_rent_late_1',
      payment_request_id: 'hp_cs_008a_rent_late_1',
      payment_id: 'hp_pay_008a_rent_late_1',
      amount: String(rentalCo.expected_amount),
      currency: 'PHP',
      status: 'completed',
      reference_number: rentalCo.reference_code,
    });
    const whRentLate = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, signature_header, payload_hash, processing_state, payload)
       VALUES ('hitpay', 'evt_hp_008a_rent_late_1', 'payment_request.completed', 'verified', 'sig-rent-late', $1, 'pending', $2::jsonb)
       RETURNING id`,
      [crypto.createHash('sha256').update(whRentLatePayload).digest('hex'), whRentLatePayload]
    );
    const rentLateSettle = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { outcome: string; requires_refund: boolean } }>(
        `SELECT public.process_verified_payment_event($1, 'hitpay', 'evt_hp_008a_rent_late_1', 'hp_pay_008a_rent_late_1', 'hp_cs_008a_rent_late_1', $2, 'PHP', 'idemp-settle-008a-rent-late-1', '{}'::jsonb) AS res`,
        [whRentLate.rows[0].id, rentalCo.expected_amount]
      );
      return r.rows[0].res;
    });
    assert.equal(rentLateSettle.outcome, 'late_payment_liability_recorded');
    assert.equal(rentLateSettle.requires_refund, true);
    console.log('✓ Step 7b: Rental checkout coexistence & late payment Account 2030 settlement verified');

    // Step 8: Zero-Trust ACL & Tenant Isolation + Reconcile Audit Views
    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT * FROM public.v_financial_reconciliation_overview`)),
      /permission denied/i,
      'Zero-Trust: anon blocked from audit view'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.ownerA, () => db.query(`SELECT public.get_financial_reconciliation_summary(NULL)`)),
      /explicit organization_id/i,
      'Zero-Trust: authenticated owner cannot request NULL global reconciliation'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.staffA, () => db.query(`SELECT * FROM public.reconcile_organization_finances($1)`, [IDS.orgA])),
      /access denied/i,
      'Zero-Trust: staff blocked from reconcile_organization_finances'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.ownerB, () => db.query(`SELECT public.request_owner_payout($1, $2, 500.00, 'idemp_xtenant_008a')`, [IDS.orgA, pmMethod.rows[0].id])),
      /access denied/i,
      'Zero-Trust: cross-tenant payout request blocked'
    );

    const ownerSummary = await asRole(db, 'authenticated', IDS.ownerA, async () => {
      const ov = await db.query<{ organization_id: string }>(`SELECT organization_id FROM public.v_financial_reconciliation_overview`);
      const de = await db.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM public.v_transaction_double_entry_audit`);
      const pc = await db.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM public.v_payment_commission_audit`);
      const pl = await db.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM public.v_payout_lifecycle_reconciliation`);
      const masked = await db.query<{ masked_account_number: string }>(`SELECT masked_account_number FROM public.v_masked_payout_methods`);
      const sum = await db.query<{ res: { total_discrepancies: number; double_entry_balanced: boolean; commission_policy_compliant: boolean } }>(
        `SELECT public.get_financial_reconciliation_summary($1) AS res`,
        [IDS.orgA]
      );
      return {
        ovCount: ov.rows.length,
        deCount: de.rows[0].cnt,
        pcCount: pc.rows[0].cnt,
        plCount: pl.rows[0].cnt,
        maskedCount: masked.rows.length,
        sum: sum.rows[0].res,
      };
    });
    assert.equal(ownerSummary.ovCount, 1);
    assert.ok(ownerSummary.deCount >= 6);
    assert.ok(ownerSummary.pcCount >= 2);
    assert.equal(ownerSummary.plCount, 2);
    assert.equal(ownerSummary.maskedCount, 1);
    assert.equal(ownerSummary.sum.double_entry_balanced, true);
    assert.equal(ownerSummary.sum.commission_policy_compliant, true);

    // Owner B cannot see Org A rows through RLS-protected views
    const ownerBViews = await asRole(db, 'authenticated', IDS.ownerB, async () => {
      const r1 = await db.query(`SELECT * FROM public.v_transaction_double_entry_audit WHERE organization_id = $1`, [IDS.orgA]);
      const r2 = await db.query(`SELECT * FROM public.v_masked_payout_methods WHERE organization_id = $1`, [IDS.orgA]);
      return r1.rows.length + r2.rows.length;
    });
    assert.equal(ownerBViews, 0);
    console.log('✓ Step 8: Zero-Trust ACLs, RLS isolation & 005D audit views verified');

    console.log('================================================================================');
    console.log('ALL MIGRATION 008A RECOVERY & VERIFICATION CHECKS PASSED!');
    console.log('================================================================================');
  } finally {
    await db.close();
  }
}

main().catch((err: any) => {
  console.error('Migration 008A validation gate failed:', {
    message: err?.message,
    code: err?.code,
    detail: err?.detail,
    hint: err?.hint,
    where: err?.where,
    position: err?.position,
  });
  process.exit(1);
});
