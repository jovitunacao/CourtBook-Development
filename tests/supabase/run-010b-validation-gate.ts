// ==============================================================================
// LockaCourt — Migration 010B Paid Open Play Registrations Validation Gate
// File: tests/supabase/run-010b-validation-gate.ts
//
// Validates on top of migrations 001..010a + 010b:
//   1. Idempotent re-application of 010b succeeds cleanly
//   2. Hosted Supabase `extensions` schema pgcrypto compatibility (001..010b +
//      010a search_path=public, pg_temp gate preserved)
//   3. Single-target XOR constraints on payments & payment_review_cases,
//      immutability trigger, and zero private reservations/allocations per player
//   4. Atomic spot hold, DB-authoritative pricing, duplicate active prevention,
//      checkout retry reuse, and last-spot contention (+ pg_proc FOR UPDATE check)
//   5. HitPay checkout binding guards & replay reuse
//   6. Verified settlement, exact 5% commission (4010/2010), balanced ledger,
//      reconciliation health, duplicate webhook idempotency, unrefunded cancel block
//   7. Hold expiry (`expire_stale_open_play_holds`), slot reassignment, and
//      late payment -> Account 2030 Customer Refund Liability + single review case
//   8. On-time expired hold recovery & 30-minute bounded HitPay grace cap
//   9. Open Play full refund reversal (`process_verified_refund_event`) & late-payment
//      liability refund reversal
//  10. Cross-customer & cross-tenant RLS + function ACL audit
//  11. Private court reservation settlement regression check
// ==============================================================================

import assert from 'node:assert/strict';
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
  '010a_open_play_customer_registrations.sql',
  '010b_open_play_paid_registrations.sql',
];

async function createDb(pgcryptoInExtensions: boolean = false): Promise<PGlite> {
  const db = new PGlite({
    extensions: { uuid_ossp, pgcrypto, btree_gist },
  });

  if (pgcryptoInExtensions) {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE EXTENSION IF NOT EXISTS "pgcrypto" SCHEMA extensions;
      CREATE EXTENSION IF NOT EXISTS "btree_gist";
    `);
  } else {
    await db.exec(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE EXTENSION IF NOT EXISTS "pgcrypto";
      CREATE EXTENSION IF NOT EXISTS "btree_gist";
    `);
  }

  await db.exec(`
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
    if (role === 'service_role') {
      await db.exec(`SELECT set_config('request.jwt.claim.role', 'service_role', true)`);
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '', true)`);
    } else if (role === 'anon') {
      await db.exec(`SELECT set_config('request.jwt.claim.role', 'anon', true)`);
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '', true)`);
    } else {
      await db.exec(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`);
      await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId || '']);
    }
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      await db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors
    }
    throw err;
  }
}

async function insertVerifiedCaptureWebhook(
  db: PGlite,
  opts: {
    providerEventId: string;
    checkoutSessionId: string;
    providerPaymentId: string;
    amount: number;
    referenceNumber: string;
    claimId?: string | null;
  }
): Promise<string> {
  const payload = {
    id: opts.providerEventId,
    payment_request_id: opts.checkoutSessionId,
    payment_id: opts.providerPaymentId,
    status: 'completed',
    amount: opts.amount.toFixed(2),
    currency: 'PHP',
    reference_number: opts.referenceNumber,
  };
  const res = await db.query<{ id: string }>(
    `INSERT INTO public.provider_webhook_events (
      provider_name, provider_event_id, event_type,
      signature_verification_status, payload_hash,
      processing_state, processing_claim_id, processing_claim_expires_at,
      checkout_session_id, payload
    ) VALUES (
      'hitpay', $1, 'payment_request.completed',
      'verified', md5($2),
      $3, $4::uuid, CASE WHEN $4 IS NOT NULL THEN now() + interval '1 minute' ELSE NULL END,
      $5, $2::jsonb
    ) RETURNING id`,
    [
      opts.providerEventId,
      JSON.stringify(payload),
      opts.claimId ? 'processing' : 'pending',
      opts.claimId ?? null,
      opts.checkoutSessionId,
    ]
  );
  return res.rows[0].id;
}

const OWNER_A = '11111111-1111-4111-8111-111111111101';
const OWNER_B = '11111111-1111-4111-8111-111111111102';
const PLAYER_A = '22222222-2222-4222-8222-222222222201';
const PLAYER_B = '22222222-2222-4222-8222-222222222202';
const PLAYER_C = '22222222-2222-4222-8222-222222222203';

const ORG_A = '33333333-3333-4333-8333-333333333301';
const ORG_B = '33333333-3333-4333-8333-333333333302';
const FAC_A = '44444444-4444-4444-8444-444444444401';
const FAC_B = '44444444-4444-4444-8444-444444444402';
const COURT_A1 = '55555555-5555-4555-8555-555555555501';
const COURT_A2 = '55555555-5555-4555-8555-555555555502';
const COURT_B1 = '55555555-5555-4555-8555-555555555503';

const SESS_PAID = '66666666-6666-4666-8666-666666666601';
const SESS_FREE = '66666666-6666-4666-8666-666666666602';
const SESS_RECOVER = '66666666-6666-4666-8666-666666666603';
const SESS_FULL = '66666666-6666-4666-8666-666666666604';

async function seedWorld(db: PGlite) {
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OWNER_A}', 'owner-a@lockacourt.test'),
      ('${OWNER_B}', 'owner-b@lockacourt.test'),
      ('${PLAYER_A}', 'player-a@lockacourt.test'),
      ('${PLAYER_B}', 'player-b@lockacourt.test'),
      ('${PLAYER_C}', 'player-c@lockacourt.test');

    INSERT INTO public.organizations (id, name, slug) VALUES
      ('${ORG_A}', 'Manila Smash Org', 'manila-smash-org'),
      ('${ORG_B}', 'Cebu Rally Org', 'cebu-rally-org');

    INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
      ('${ORG_A}', '${OWNER_A}', 'owner'),
      ('${ORG_B}', '${OWNER_B}', 'owner');

    INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo) VALUES
      ('${FAC_A}', '${ORG_A}', 'BGC Open Play Hub', 'bgc-open-play-hub', 'BGC High Street', TRUE, FALSE),
      ('${FAC_B}', '${ORG_B}', 'IT Park Pickleball', 'it-park-pickleball', 'Cebu IT Park', TRUE, FALSE);

    INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
      ('${COURT_A1}', '${FAC_A}', 'Court A1', 'Pickleball', 600, TRUE),
      ('${COURT_A2}', '${FAC_A}', 'Court A2', 'Pickleball', 600, TRUE),
      ('${COURT_B1}', '${FAC_B}', 'Court B1', 'Pickleball', 500, TRUE);

    INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled, default_hold_minutes) VALUES
      ('${FAC_A}', '${ORG_A}', TRUE, 15),
      ('${FAC_B}', '${ORG_B}', TRUE, 15)
    ON CONFLICT (facility_id) DO UPDATE
      SET is_enabled = EXCLUDED.is_enabled,
          default_hold_minutes = EXCLUDED.default_hold_minutes;

    INSERT INTO public.open_play_sessions (
      id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
      session_date, start_time, end_time, registration_opens_at, registration_closes_at,
      price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by
    ) VALUES
      (
        '${SESS_PAID}', '${ORG_A}', '${FAC_A}', 'BGC Paid Drop-In ₱250', 'Pickleball', 'all_levels', 'four_in_four_out',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '2 hours',
        now() + interval '24 hours',
        250.00, 'PHP', 1, 2, 'draft', FALSE, '${OWNER_A}'
      ),
      (
        '${SESS_FREE}', '${ORG_A}', '${FAC_A}', 'BGC Free Fixture', 'Pickleball', 'beginner', 'paddle_rack',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 3),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 3)::text || ' 09:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 3)::text || ' 11:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '2 hours',
        now() + interval '24 hours',
        0.00, 'PHP', 1, 4, 'draft', FALSE, '${OWNER_A}'
      ),
      (
        '${SESS_RECOVER}', '${ORG_A}', '${FAC_A}', 'BGC Recovery Session', 'Pickleball', 'intermediate', 'paddle_rack',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 4),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 4)::text || ' 16:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 4)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '2 hours',
        now() + interval '24 hours',
        400.00, 'PHP', 1, 2, 'draft', FALSE, '${OWNER_A}'
      ),
      (
        '${SESS_FULL}', '${ORG_A}', '${FAC_A}', 'BGC Late Payment Reassign Test', 'Pickleball', 'advanced', 'winners_stay',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 5),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 5)::text || ' 19:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 5)::text || ' 21:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '2 hours',
        now() + interval '24 hours',
        300.00, 'PHP', 1, 1, 'draft', FALSE, '${OWNER_A}'
      );
  `);

  for (const sid of [SESS_PAID, SESS_FREE, SESS_RECOVER, SESS_FULL]) {
    await db.query(
      `INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid)`,
      [sid, ORG_A, FAC_A, COURT_A1]
    );
  }

  await asRole(db, 'authenticated', OWNER_A, async () => {
    for (const sid of [SESS_PAID, SESS_FREE, SESS_RECOVER, SESS_FULL]) {
      await db.query(`SELECT public.publish_open_play_session($1::uuid)`, [sid]);
    }
  });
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
  console.log('\n=== LockaCourt Migration 010B Validation Gate (PGlite) ===\n');

  const db = await createDb(false);
  await seedWorld(db);

  // 1. Idempotency
  await test('1. Idempotent re-application of 010b succeeds cleanly', async () => {
    const sql010b = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/migrations/010b_open_play_paid_registrations.sql'),
      'utf8'
    );
    await db.exec(sql010b);
  });

  // 2. Hosted Supabase extensions schema pgcrypto fix + 010a search_path preservation
  await test('2. Hosted extensions-schema pgcrypto executes cleanly & preserves 010a search_path', async () => {
    const extDb = await createDb(true);
    await seedWorld(extDb);

    // Free join uses generate_open_play_confirmation_code() -> pgcrypto in extensions schema!
    const joinRes = await asRole(extDb, 'authenticated', PLAYER_A, async () => {
      const r = await extDb.query<{ res: any }>(
        `SELECT public.join_free_open_play_session($1::uuid) AS res`,
        [SESS_FREE]
      );
      return r.rows[0].res;
    });
    assert.equal(joinRes.success, true);
    assert.match(joinRes.confirmation_code, /^OP-[0-9A-F]{8}$/);

    // Verify 010a validation gate search_path assertion remains exact
    const procs = await extDb.query<{ proname: string; proconfig: string[] | null }>(
      `SELECT proname, proconfig
       FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname = ANY($1::text[])`,
      [[
        'get_public_open_play_sessions',
        'get_my_open_play_registrations',
        'join_free_open_play_session',
        'cancel_my_open_play_registration',
      ]]
    );
    assert.equal(procs.rows.length, 4);
    for (const p of procs.rows) {
      assert.ok(
        (p.proconfig || []).some((c) => c === 'search_path=public, pg_temp'),
        `${p.proname} must keep search_path=public, pg_temp`
      );
    }

    await extDb.close();
  });

  // 3. XOR constraints & zero private reservations/allocations
  await test('3. Payments & review cases enforce single-target XOR and create zero private reservations', async () => {
    const allocsBefore = await db.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM public.court_allocations`
    );

    // Both NULL -> fail
    await assert.rejects(
      () =>
        db.exec(`
          INSERT INTO public.payments (
            organization_id, facility_id, reservation_id, open_play_registration_id,
            provider_name, status, currency, expected_amount, commission_rate, commission_amount, owner_gross_share
          ) VALUES (
            '${ORG_A}', '${FAC_A}', NULL, NULL,
            'hitpay', 'pending', 'PHP', 250, 0.05, 12.50, 237.50
          )
        `),
      /chk_payments_single_booking_target|strictly one booking target/
    );

    // Review cases XOR check
    await assert.rejects(
      () =>
        db.exec(`
          INSERT INTO public.payment_review_cases (
            organization_id, facility_id, reservation_id, open_play_registration_id,
            payment_id, provider_name, checkout_session_id, case_type, status, amount_centavos, summary
          ) VALUES (
            '${ORG_A}', '${FAC_A}', NULL, NULL,
            gen_random_uuid(), 'hitpay', 'hp_x', 'late_payment_refund', 'open', 10000, 'invalid'
          )
        `),
      /chk_payment_review_cases_single_target/
    );

    const holdRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, $3::text, 'hitpay') AS res`,
        [SESS_PAID, PLAYER_A, 'idem_op_hold_player_a_001']
      );
      return r.rows[0].res;
    });
    assert.equal(holdRes.success, true);

    // Attempting to set both reservation_id & open_play_registration_id on payment fails
    const fakeResId = '77777777-7777-4777-8777-777777777701';
    await assert.rejects(
      () =>
        db.query(
          `UPDATE public.payments SET reservation_id = $1::uuid WHERE id = $2::uuid`,
          [fakeResId, holdRes.payment_id]
        ),
      /chk_payments_single_booking_target|strictly one booking target|fn_validate_payment_status_transition|immutable/i
    );

    const resCount = await db.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM public.reservations`
    );
    const allocsAfter = await db.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM public.court_allocations`
    );
    assert.equal(Number(resCount.rows[0].c), 0, 'Paid Open Play hold must create zero reservations');
    assert.equal(
      allocsAfter.rows[0].c,
      allocsBefore.rows[0].c,
      'Paid Open Play hold must create zero extra court_allocations'
    );
  });

  // 4. Capacity, DB pricing, retry reuse, & last-spot race
  let regAId = '';
  let payAId = '';
  let confCodeA = '';
  const hpSessA = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
  const hpUrlA = 'https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/op-a1';

  await test('4. Atomic hold enforces DB price (5% fee), checkout retry reuse, & last-spot contention', async () => {
    // Player A already holds spot #1 from test 3; bind HitPay session first
    const badBind = asRole(db, 'service_role', null, async () => {
      const rows = await db.query<{
        open_play_registration_id: string;
        payment_id: string;
        confirmation_code: string;
      }>(
        `SELECT p.open_play_registration_id, p.id AS payment_id, r.confirmation_code
         FROM public.payments p
         JOIN public.open_play_registrations r ON r.id = p.open_play_registration_id
         WHERE r.session_id = $1::uuid AND r.user_id = $2::uuid`,
        [SESS_PAID, PLAYER_A]
      );
      regAId = rows.rows[0].open_play_registration_id;
      payAId = rows.rows[0].payment_id;
      confCodeA = rows.rows[0].confirmation_code;

      return db.query(
        `SELECT public.bind_open_play_checkout_session($1::uuid, $2::uuid, 'hitpay', $3::varchar, $4::text, $5::text)`,
        [payAId, regAId, hpSessA, 'https://pay.hit-pay.com/live-should-fail', 'bind_bad_001']
      );
    });
    await assert.rejects(badBind, /sandbox\.hit-pay\.com/);

    const bindOk = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.bind_open_play_checkout_session($1::uuid, $2::uuid, 'hitpay', $3::varchar, $4::text, $5::text, '{"attempt":1}'::jsonb) AS res`,
        [payAId, regAId, hpSessA, hpUrlA, 'bind_ok_a_001']
      );
      return r.rows[0].res;
    });
    assert.equal(bindOk.success, true);
    assert.equal(bindOk.checkout_url, hpUrlA);

    // Retry with a different idempotency key returns the exact same hold & checkout_url
    const retryHold = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, $3::text, 'hitpay') AS res`,
        [SESS_PAID, PLAYER_A, 'idem_op_retry_different_key_002']
      );
      return r.rows[0].res;
    });
    assert.equal(retryHold.reused_existing_hold, true);
    assert.equal(retryHold.idempotent_replayed, true);
    assert.equal(retryHold.payment_id, payAId);
    assert.equal(retryHold.checkout_session_id, hpSessA);
    assert.equal(retryHold.checkout_url, hpUrlA);

    // Player B takes spot #2 (last spot)
    const holdB = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, $3::text, 'hitpay') AS res`,
        [SESS_PAID, PLAYER_B, 'idem_op_hold_player_b_001']
      );
      return r.rows[0].res;
    });
    assert.equal(holdB.expected_amount, 250);

    // Player C loses last-spot race
    await assert.rejects(
      () =>
        asRole(db, 'service_role', null, async () => {
          await db.query(
            `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, $3::text, 'hitpay')`,
            [SESS_PAID, PLAYER_C, 'idem_op_hold_player_c_001']
          );
        }),
      /session is full/i
    );

    const counts = await db.query<{
      confirmed_participants_count: number;
      held_participants_count: number;
    }>(
      `SELECT confirmed_participants_count, held_participants_count
       FROM public.open_play_sessions WHERE id = $1::uuid`,
      [SESS_PAID]
    );
    assert.equal(counts.rows[0].confirmed_participants_count, 0);
    assert.equal(counts.rows[0].held_participants_count, 2);

    // Inspect pg_proc FOR UPDATE lock inside create_open_play_checkout_hold
    const procDef = await db.query<{ prosrc: string }>(
      `SELECT prosrc FROM pg_proc WHERE proname = 'create_open_play_checkout_hold' AND pronamespace = 'public'::regnamespace`
    );
    assert.match(procDef.rows[0].prosrc, /FROM public\.open_play_sessions[\s\S]*FOR UPDATE/);
  });

  // 5. Verified settlement + 5% commission + ledger reconciliation + duplicate replay + paid cancel guard
  await test('5. Verified settlement confirms spot, posts 5% commission ledger, stays healthy & blocks unrefunded cancel', async () => {
    const claimA = '88888888-8888-4888-8888-888888888801';
    const whId = await insertVerifiedCaptureWebhook(db, {
      providerEventId: 'hp_evt_op_a1',
      checkoutSessionId: hpSessA,
      providerPaymentId: 'hp_pay_op_a1',
      amount: 250.0,
      referenceNumber: confCodeA,
      claimId: claimA,
    });

    const settle = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
          $1::uuid, 'hitpay', 'hp_evt_op_a1', 'hp_pay_op_a1', $2::varchar,
          250.00, 'PHP', 'wh_op_settle_a1',
          $3::jsonb
        ) AS res`,
        [
          whId,
          hpSessA,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_verified_amount: 250.0,
            hitpay_verified_payment_id: 'hp_pay_op_a1',
            hitpay_request_status: 'completed',
            reference_number: confCodeA,
            processing_claim_id: claimA,
          }),
        ]
      );
      return r.rows[0].res;
    });

    assert.equal(settle.success, true);
    assert.equal(settle.outcome, 'confirmed_and_settled');
    assert.equal(settle.target_type, 'open_play');
    assert.equal(settle.registration_status, 'confirmed');

    // Stale/duplicate webhook with second event ID is idempotent
    const whDup = await insertVerifiedCaptureWebhook(db, {
      providerEventId: 'hp_evt_op_a1_dup',
      checkoutSessionId: hpSessA,
      providerPaymentId: 'hp_pay_op_a1',
      amount: 250.0,
      referenceNumber: confCodeA,
    });
    const dupRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
          $1::uuid, 'hitpay', 'hp_evt_op_a1_dup', 'hp_pay_op_a1', $2::varchar,
          250.00, 'PHP', 'wh_op_settle_a1_dup',
          $3::jsonb
        ) AS res`,
        [
          whDup,
          hpSessA,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_verified_amount: 250.0,
            hitpay_verified_payment_id: 'hp_pay_op_a1',
            hitpay_request_status: 'completed',
            reference_number: confCodeA,
          }),
        ]
      );
      return r.rows[0].res;
    });
    assert.equal(dupRes.status, 'already_captured');

    // Verify exact 5% commission split (12.50 platform revenue, 237.50 unsettled clearing, 1010 gateway clearing debit)
    const entries = await db.query<{ account_code: string; entry_direction: string; amount: string }>(
      `SELECT le.account_code, le.entry_direction, le.amount::text
       FROM public.ledger_entries le
       JOIN public.financial_transactions ft ON ft.id = le.transaction_id
       WHERE ft.reference_id = $1::uuid
       ORDER BY le.account_code`,
      [regAId]
    );
    assert.deepEqual(
      entries.rows,
      [
        { account_code: '1010', entry_direction: 'DEBIT', amount: '250.00' },
        { account_code: '2010', entry_direction: 'CREDIT', amount: '237.50' },
        { account_code: '4010', entry_direction: 'CREDIT', amount: '12.50' },
      ]
    );

    const reconSummary = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { is_healthy: boolean; total_discrepancies: number } }>(
        `SELECT public.get_financial_reconciliation_summary($1::uuid) AS res`,
        [ORG_A]
      );
      return r.rows[0].res;
    });
    assert.equal(reconSummary.is_healthy, true);
    assert.equal(reconSummary.total_discrepancies, 0);

    // Paid confirmed registration rejects self-cancel without refund
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_A, async () => {
          await db.query(`SELECT public.cancel_my_open_play_registration($1::uuid)`, [SESS_PAID]);
        }),
      /Paid Open Play registrations cannot be self-cancelled/i
    );
  });

  // 6. Expiry -> Reassignment -> Late payment routes 100% to Account 2030 & 1 review case
  let lateRegId = '';
  let latePayId = '';
  await test('6. Expired unpaid hold releases spot; late payment after reassignment routes to Account 2030 + 1 review case', async () => {
    const holdB = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, $3::text, 'hitpay') AS res`,
        [SESS_FULL, PLAYER_A, 'idem_late_player_a_001']
      );
      return r.rows[0].res;
    });
    lateRegId = holdB.open_play_registration_id;
    latePayId = holdB.payment_id;
    const lateHpSess = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb99';
    await asRole(db, 'service_role', null, async () => {
      await db.query(
        `SELECT public.bind_open_play_checkout_session($1::uuid, $2::uuid, 'hitpay', $3::varchar, $4::text, 'bind_late_001')`,
        [latePayId, lateRegId, lateHpSess, 'https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/late1']
      );
    });

    // Simulate hold timeout (beyond 15m hold, no grace protection)
    await db.query(
      `UPDATE public.open_play_registrations
       SET hold_expires_at = now() - interval '25 minutes'
       WHERE id = $1::uuid`,
      [lateRegId]
    );
    await db.query(
      `UPDATE public.payments
       SET expires_at = now() - interval '25 minutes'
       WHERE id = $1::uuid`,
      [latePayId]
    );

    const expiredCnt = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ cnt: number }>(`SELECT public.expire_stale_open_play_holds() AS cnt`);
      return r.rows[0].cnt;
    });
    assert.ok(expiredCnt >= 1, 'Expected at least 1 stale hold expired');

    // Payments row must stay 'pending' so late payment can still post liability
    const latePayRow = await db.query<{ status: string }>(
      `SELECT status FROM public.payments WHERE id = $1::uuid`,
      [latePayId]
    );
    assert.equal(latePayRow.rows[0].status, 'pending');

    // Player B takes the released final spot of SESS_FULL (max=1) and pays
    const holdReassign = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, $3::text, 'hitpay') AS res`,
        [SESS_FULL, PLAYER_B, 'idem_reassign_player_b_001']
      );
      return r.rows[0].res;
    });
    const hpSessB = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb88';
    await asRole(db, 'service_role', null, async () => {
      await db.query(
        `SELECT public.bind_open_play_checkout_session($1::uuid, $2::uuid, 'hitpay', $3::varchar, $4::text, 'bind_re_b')`,
        [
          holdReassign.payment_id,
          holdReassign.open_play_registration_id,
          hpSessB,
          'https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/reb',
        ]
      );
    });
    const whRe = await insertVerifiedCaptureWebhook(db, {
      providerEventId: 'hp_evt_re_b',
      checkoutSessionId: hpSessB,
      providerPaymentId: 'hp_pay_re_b',
      amount: 300.0,
      referenceNumber: holdReassign.confirmation_code,
    });
    const settledB = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
          $1::uuid, 'hitpay', 'hp_evt_re_b', 'hp_pay_re_b', $2::varchar,
          300.00, 'PHP', 'wh_op_re_b_001', $3::jsonb
        ) AS res`,
        [
          whRe,
          hpSessB,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_verified_amount: 300.0,
            hitpay_verified_payment_id: 'hp_pay_re_b',
            hitpay_request_status: 'completed',
            reference_number: holdReassign.confirmation_code,
          }),
        ]
      );
      return r.rows[0].res;
    });
    assert.equal(settledB.outcome, 'confirmed_and_settled');

    // Now late payment arrives for Player A's expired/reassigned hold!
    const whLate = await insertVerifiedCaptureWebhook(db, {
      providerEventId: 'hp_evt_late_a',
      checkoutSessionId: lateHpSess,
      providerPaymentId: 'hp_pay_late_a',
      amount: 300.0,
      referenceNumber: holdB.confirmation_code,
    });
    const lateOutcome = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
          $1::uuid, 'hitpay', 'hp_evt_late_a', 'hp_pay_late_a', $2::varchar,
          300.00, 'PHP', 'wh_op_late_a_001', $3::jsonb
        ) AS res`,
        [
          whLate,
          lateHpSess,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_verified_amount: 300.0,
            hitpay_verified_payment_id: 'hp_pay_late_a',
            hitpay_request_status: 'completed',
            reference_number: holdB.confirmation_code,
          }),
        ]
      );
      return r.rows[0].res;
    });
    assert.equal(lateOutcome.outcome, 'late_payment_liability_recorded');
    assert.equal(lateOutcome.requires_refund, true);

    // Capacity must NEVER exceed max_participants (1)
    const sessFullCounts = await db.query<{
      confirmed_participants_count: number;
      held_participants_count: number;
      max_participants: number;
    }>(
      `SELECT confirmed_participants_count, held_participants_count, max_participants
       FROM public.open_play_sessions WHERE id = $1::uuid`,
      [SESS_FULL]
    );
    assert.equal(sessFullCounts.rows[0].confirmed_participants_count, 1);
    assert.equal(sessFullCounts.rows[0].held_participants_count, 0);

    // Verify 100% routed to Account 2030 & 1 review case created
    const lateEntries = await db.query<{ account_code: string; entry_direction: string; amount: string }>(
      `SELECT le.account_code, le.entry_direction, le.amount::text
       FROM public.ledger_entries le
       JOIN public.financial_transactions ft ON ft.id = le.transaction_id
       WHERE ft.reference_id = $1::uuid
       ORDER BY le.account_code`,
      [lateRegId]
    );
    assert.deepEqual(lateEntries.rows, [
      { account_code: '1010', entry_direction: 'DEBIT', amount: '300.00' },
      { account_code: '2030', entry_direction: 'CREDIT', amount: '300.00' },
    ]);

    const cases = await db.query<{ id: string; open_play_registration_id: string }>(
      `SELECT id, open_play_registration_id FROM public.payment_review_cases WHERE payment_id = $1::uuid`,
      [latePayId]
    );
    assert.equal(cases.rows.length, 1);
    assert.equal(cases.rows[0].open_play_registration_id, lateRegId);

    // Overall org reconciliation remains healthy with 0 discrepancies
    const recon = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { is_healthy: boolean; total_discrepancies: number } }>(
        `SELECT public.get_financial_reconciliation_summary($1::uuid) AS res`,
        [ORG_A]
      );
      return r.rows[0].res;
    });
    assert.equal(recon.is_healthy, true);
    assert.equal(recon.total_discrepancies, 0);
  });

  // 7. On-time expired recovery & 30m HitPay grace cap
  await test('7. On-time expired registration recovers cleanly and grace cap expires at +30m', async () => {
    const holdR = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, $3::text, 'hitpay') AS res`,
        [SESS_RECOVER, PLAYER_C, 'idem_recover_c_001']
      );
      return r.rows[0].res;
    });
    const hpSessR = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb77';
    await asRole(db, 'service_role', null, async () => {
      await db.query(
        `SELECT public.bind_open_play_checkout_session($1::uuid, $2::uuid, 'hitpay', $3::varchar, $4::text, 'bind_rec_c')`,
        [
          holdR.payment_id,
          holdR.open_play_registration_id,
          hpSessR,
          'https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/recc',
        ]
      );
    });

    // Extend outage grace for 10m while hold expired 5m ago -> protected from expire_stale_open_play_holds
    await db.query(
      `UPDATE public.open_play_registrations SET hold_expires_at = now() - interval '5 minutes' WHERE id = $1::uuid`,
      [holdR.open_play_registration_id]
    );
    await asRole(db, 'service_role', null, async () => {
      await db.query(
        `SELECT public.record_payment_reconciliation_outcome($1::uuid, 'transient_error', 'HitPay 503', 10, NULL, NULL)`,
        [holdR.payment_id]
      );
    });
    const protectedCheck = await db.query<{ protected: boolean }>(
      `SELECT public.is_open_play_reg_protected_by_hitpay_grace(id, hold_expires_at) AS protected
       FROM public.open_play_registrations WHERE id = $1::uuid`,
      [holdR.open_play_registration_id]
    );
    assert.equal(protectedCheck.rows[0].protected, true);

    // Move hold_expires_at to 35m ago -> hard 30m cap overrides grace!
    await db.query(
      `UPDATE public.open_play_registrations SET hold_expires_at = now() - interval '35 minutes' WHERE id = $1::uuid`,
      [holdR.open_play_registration_id]
    );
    await asRole(db, 'service_role', null, async () => {
      await db.query(`SELECT public.expire_stale_open_play_holds()`);
    });
    const expiredReg = await db.query<{ status: string }>(
      `SELECT status FROM public.open_play_registrations WHERE id = $1::uuid`,
      [holdR.open_play_registration_id]
    );
    assert.equal(expiredReg.rows[0].status, 'expired');

    // Now verify provider_paid_at BEFORE hold_expires_at -> recovers to confirmed because spot is still free!
    const paidBeforeExpiry = new Date(Date.now() - 40 * 60 * 1000).toISOString();
    const whRec = await insertVerifiedCaptureWebhook(db, {
      providerEventId: 'hp_evt_rec_c',
      checkoutSessionId: hpSessR,
      providerPaymentId: 'hp_pay_rec_c',
      amount: 400.0,
      referenceNumber: holdR.confirmation_code,
    });
    const recRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
          $1::uuid, 'hitpay', 'hp_evt_rec_c', 'hp_pay_rec_c', $2::varchar,
          400.00, 'PHP', 'wh_rec_c', $3::jsonb
        ) AS res`,
        [
          whRec,
          hpSessR,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_verified_amount: 400.0,
            hitpay_verified_payment_id: 'hp_pay_rec_c',
            hitpay_request_status: 'completed',
            reference_number: holdR.confirmation_code,
            provider_paid_at: paidBeforeExpiry,
          }),
        ]
      );
      return r.rows[0].res;
    });
    assert.equal(recRes.outcome, 'confirmed_and_settled');
    assert.equal(recRes.recovered_from_expired, true);
  });

  // 8. Refund reversal (regular & late-payment liability)
  await test('8. Verified refunds reverse settled Open Play commission & late-payment liability cleanly', async () => {
    const whRefA = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (
         provider_name, provider_event_id, event_type,
         signature_verification_status, payload_hash, processing_state,
         checkout_session_id, payload
       ) VALUES (
         'hitpay', 'hp_evt_refund_op_a1', 'charge.updated',
         'verified', md5('hp_evt_refund_op_a1'), 'pending',
         $1, $2::jsonb
       ) RETURNING id`,
      [
        hpSessA,
        JSON.stringify({
          id: 'hp_evt_refund_op_a1',
          refund_id: 'hp_ref_op_a1',
          payment_id: 'hp_pay_op_a1',
          payment_request_id: hpSessA,
          status: 'refunded',
          amount: '250.00',
          refund_amount: '250.00',
          currency: 'PHP',
        }),
      ]
    );

    const refA = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_refund_event(
          $1::uuid, 250.00, 'Venue rainout refund', 'hp_ref_op_a1',
          $2::jsonb,
          'refund_op_a1_001', false, '{}'::jsonb
        ) AS res`,
        [
          payAId,
          JSON.stringify({
            webhook_event_id: whRefA.rows[0].id,
            provider_name: 'hitpay',
            gateway_refund_verified: true,
            gateway_refund_payment_id: 'hp_pay_op_a1',
            gateway_refund_currency: 'PHP',
            verified_refund_amount: 250.0,
          }),
        ]
      );
      return r.rows[0].res;
    });
    assert.equal(refA.success, true);
    assert.equal(refA.status, 'refunded');

    const regStatus = await db.query<{ status: string }>(
      `SELECT status FROM public.open_play_registrations WHERE id = $1::uuid`,
      [regAId]
    );
    assert.equal(regStatus.rows[0].status, 'cancelled');

    const whRefLate = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (
         provider_name, provider_event_id, event_type,
         signature_verification_status, payload_hash, processing_state,
         checkout_session_id, payload
       ) VALUES (
         'hitpay', 'hp_evt_refund_late_a', 'charge.updated',
         'verified', md5('hp_evt_refund_late_a'), 'pending',
         '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb99', $1::jsonb
       ) RETURNING id`,
      [
        JSON.stringify({
          id: 'hp_evt_refund_late_a',
          refund_id: 'hp_ref_late_a',
          payment_id: 'hp_pay_late_a',
          payment_request_id: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb99',
          status: 'refunded',
          amount: '300.00',
          refund_amount: '300.00',
          currency: 'PHP',
        }),
      ]
    );

    const refLate = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_refund_event(
          $1::uuid, 300.00, 'Late payment auto-refunded', 'hp_ref_late_a',
          $2::jsonb,
          'refund_late_a_001', false, '{}'::jsonb
        ) AS res`,
        [
          latePayId,
          JSON.stringify({
            webhook_event_id: whRefLate.rows[0].id,
            provider_name: 'hitpay',
            gateway_refund_verified: true,
            gateway_refund_payment_id: 'hp_pay_late_a',
            gateway_refund_currency: 'PHP',
            verified_refund_amount: 300.0,
          }),
        ]
      );
      return r.rows[0].res;
    });
    assert.equal(refLate.success, true);

    const recon = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { is_healthy: boolean; total_discrepancies: number } }>(
        `SELECT public.get_financial_reconciliation_summary($1::uuid) AS res`,
        [ORG_A]
      );
      return r.rows[0].res;
    });
    assert.equal(recon.is_healthy, true);
    assert.equal(recon.total_discrepancies, 0);
  });

  // 9. Cross-customer & cross-tenant isolation + ACL check
  await test('9. Enriched get_my_open_play_registrations & tenant-isolated review cases + ACLs enforced', async () => {
    // Player A sees Player A's late-payment refund review details; Player C does not
    const aRegs = await asRole(db, 'authenticated', PLAYER_A, async () => {
      const r = await db.query<{ registration_id: string; refund_review_status: string | null }>(
        `SELECT registration_id, refund_review_status FROM public.get_my_open_play_registrations()`
      );
      return r.rows;
    });
    assert.ok(aRegs.some((r) => r.registration_id === lateRegId && r.refund_review_status === 'open'));

    const cRegs = await asRole(db, 'authenticated', PLAYER_C, async () => {
      const r = await db.query<{ registration_id: string }>(
        `SELECT registration_id FROM public.get_my_open_play_registrations()`
      );
      return r.rows;
    });
    assert.equal(cRegs.some((r) => r.registration_id === lateRegId), false);

    // Owner A sees Org A's Open Play review case in v_unresolved_hitpay_cases; Owner B sees 0
    const ownerACases = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ target_type: string; open_play_registration_id: string }>(
        `SELECT target_type, open_play_registration_id FROM public.v_unresolved_hitpay_cases`
      );
      return r.rows;
    });
    assert.ok(
      ownerACases.some(
        (c) => c.target_type === 'open_play' && c.open_play_registration_id === lateRegId
      )
    );

    const ownerBCases = await asRole(db, 'authenticated', OWNER_B, async () => {
      const r = await db.query(`SELECT case_id FROM public.v_unresolved_hitpay_cases`);
      return r.rows;
    });
    assert.equal(ownerBCases.length, 0);

    // Anon and authenticated cannot execute privileged service_role RPCs
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_A, async () => {
          await db.query(
            `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, 'idem_forbidden_0001', 'hitpay')`,
            [SESS_PAID, PLAYER_A]
          );
        }),
      /permission denied/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'anon', null, async () => {
          await db.query(`SELECT public.expire_stale_open_play_holds()`);
        }),
      /permission denied/i
    );
  });

  // 10. Private booking checkout + capture regression check
  await test('10. Existing private court booking checkout & capture flow remains 100% intact', async () => {
    const tomorrow = await db.query<{ d: string }>(
      `SELECT ((now() AT TIME ZONE 'Asia/Manila')::date + 7)::text AS d`
    );
    const privHold = await asRole(db, 'service_role', null, async () => {
      const startIso = `${tomorrow.rows[0].d}T10:00:00+08:00`;
      const r = await db.query<{ res: any }>(
        `SELECT public.create_booking_checkout_session(
          'idem_priv_regression_001', $1::uuid, $2::uuid,
          'Juan Dela Cruz', '09171234567', 'juan@example.com',
          $3::date, $4::timestamptz, 60, 'hitpay'
        ) AS res`,
        [FAC_A, COURT_A2, tomorrow.rows[0].d, startIso]
      );
      return r.rows[0].res;
    });
    const privHpSess = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3d1111';
    await asRole(db, 'service_role', null, async () => {
      await db.query(
        `SELECT public.bind_provider_checkout_session($1::uuid, $2::uuid, 'hitpay', $3::varchar, $4::text, 'bind_priv_001', '{}'::jsonb)`,
        [
          privHold.payment_id,
          privHold.reservation_id,
          privHpSess,
          'https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/priv1',
        ]
      );
    });
    const whPriv = await insertVerifiedCaptureWebhook(db, {
      providerEventId: 'hp_evt_priv_1',
      checkoutSessionId: privHpSess,
      providerPaymentId: 'hp_pay_priv_1',
      amount: 600.0,
      referenceNumber: privHold.reference_code,
    });
    const privRes = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
          $1::uuid, 'hitpay', 'hp_evt_priv_1', 'hp_pay_priv_1', $2::varchar,
          600.00, 'PHP', 'wh_priv_reg_001', $3::jsonb
        ) AS res`,
        [
          whPriv,
          privHpSess,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_verified_amount: 600.0,
            hitpay_verified_payment_id: 'hp_pay_priv_1',
            hitpay_request_status: 'completed',
            reference_number: privHold.reference_code,
          }),
        ]
      );
      return r.rows[0].res;
    });
    assert.equal(privRes.outcome, 'confirmed_and_settled');
    assert.equal(privRes.target_type, 'reservation');
  });

  await db.close();
  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
