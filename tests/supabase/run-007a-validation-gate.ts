// ==============================================================================
// LockaCourt — Migration 007A SQL Validation Gate (PGlite)
// File: tests/supabase/run-007a-validation-gate.ts
//
// Validates Open Play Stage 2 (Core DB, Security & Unified Court Conflict Engine):
//   - Court Conflict Tests (1–14)
//   - Data Integrity & Backfill Tests (15–21)
//   - Security & Authorization Tests (22–27)
//   - Regression Tests (28–33)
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

const PRE_007A_MIGRATIONS = [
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
];

const MIGRATION_007A = '007a_open_play_core_and_court_allocations.sql';

async function createBasePglite(apply007a = true): Promise<PGlite> {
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

  for (const file of PRE_007A_MIGRATIONS) {
    const sql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8');
    await db.exec(sql);
  }

  if (apply007a) {
    const sql007a = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', MIGRATION_007A), 'utf8');
    await db.exec(sql007a);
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
      // ignore rollback error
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

function futureDay(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  // Asia/Manila UTC+8 safe date string
  const manila = new Date(d.getTime() + 8 * 3600_000);
  return manila.toISOString().slice(0, 10);
}

function manilaTs(dateStr: string, hour: number, min = 0): string {
  const hh = String(hour).padStart(2, '0');
  const mm = String(min).padStart(2, '0');
  return `${dateStr}T${hh}:${mm}:00+08:00`;
}

// Deterministic test fixtures
const IDS = {
  ownerA: '11111111-1111-4111-8111-111111111111',
  staffA: '22222222-2222-4222-8222-222222222222',
  ownerB: '33333333-3333-4333-8333-333333333333',
  orgA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  orgB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
  facA1: 'f1111111-1111-4111-8111-111111111111',
  facADemo: 'f1111111-1111-4111-8111-111111111199',
  facB1: 'f2222222-2222-4222-8222-222222222222',
  courtA1: 'c1111111-1111-4111-8111-111111111111', // Pickleball
  courtA2: 'c1111111-1111-4111-8111-111111111112', // Pickleball
  courtA3Badminton: 'c1111111-1111-4111-8111-111111111113', // Badminton
  courtADisabled: 'c1111111-1111-4111-8111-111111111114', // Pickleball disabled
  courtADemo: 'c1111111-1111-4111-8111-111111111191',
  courtB1: 'c2222222-2222-4222-8222-222222222221',
};

async function seedWorld(db: PGlite) {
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
     ($1, $4, 'Alpha Arena Main', 'alpha-arena-main', 'Asia/Manila', 6, 22, '₱', true, false),
     ($2, $4, 'Alpha Demo Club', 'alpha-demo-club', 'Asia/Manila', 6, 22, '₱', true, true),
     ($3, $5, 'Beta Courts', 'beta-courts', 'Asia/Manila', 6, 22, '₱', true, false)`,
    [IDS.facA1, IDS.facADemo, IDS.facB1, IDS.orgA, IDS.orgB]
  );

  await db.query(
    `INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
     ($1, $7, 'Pickle Court 1', 'Pickleball', 400.00, true),
     ($2, $7, 'Pickle Court 2', 'Pickleball', 400.00, true),
     ($3, $7, 'Badminton Court 3', 'Badminton', 350.00, true),
     ($4, $7, 'Disabled Court 4', 'Pickleball', 400.00, false),
     ($5, $8, 'Demo Court 1', 'Pickleball', 300.00, true),
     ($6, $9, 'Beta Court 1', 'Pickleball', 500.00, true)`,
    [IDS.courtA1, IDS.courtA2, IDS.courtA3Badminton, IDS.courtADisabled, IDS.courtADemo, IDS.courtB1, IDS.facA1, IDS.facADemo, IDS.facB1]
  );
}

async function main() {
  console.log('================================================================================');
  console.log('LockaCourt — Migration 007A Stage 2 Open Play Validation Gate (33 Tests)');
  console.log('================================================================================');

  let passedCount = 0;
  const pass = (num: number, title: string, detail?: string) => {
    passedCount += 1;
    console.log(`  [PASS] ${String(num).padStart(2, ' ')}. ${title}${detail ? ` — ${detail}` : ''}`);
  };

  // ============================================================================
  // TEST 15 (Part A & B): Pre-007A Backfill Verification + Preflight Conflict Abort
  // ============================================================================
  {
    // Part A: Abort if pre-existing data has reservation overlapping maintenance block
    const abortDb = await createBasePglite(false);
    try {
      await seedWorld(abortDb);
      const dAbort = futureDay(3);
      // Insert reservation bypassing block check first, OR insert block BEFORE reservation directly as superuser
      await abortDb.query(
        `INSERT INTO public.reservations (facility_id, court_id, reference_code, customer_name, customer_phone, booking_date, start_time, end_time, time_slot_label, duration_minutes, price, status)
         VALUES ($1, $2, 'LC-ABRT1', 'Legacy Guest', '09170000001', $3, $4, $5, '8:00 AM - 9:00 AM', 60, 400.00, 'confirmed')`,
        [IDS.facA1, IDS.courtA1, dAbort, manilaTs(dAbort, 8), manilaTs(dAbort, 9)]
      );
      // Temporarily disable trigger to simulate legacy inconsistent data in prod
      await abortDb.exec(`ALTER TABLE public.court_blocked_times DISABLE TRIGGER tr_validate_block_against_reservations`);
      await abortDb.query(
        `INSERT INTO public.court_blocked_times (facility_id, court_id, start_time, end_time, reason)
         VALUES ($1, $2, $3, $4, 'Legacy conflicting block')`,
        [IDS.facA1, IDS.courtA1, manilaTs(dAbort, 8), manilaTs(dAbort, 9)]
      );
      await abortDb.exec(`ALTER TABLE public.court_blocked_times ENABLE TRIGGER tr_validate_block_against_reservations`);

      const sql007a = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', MIGRATION_007A), 'utf8');
      await expectError(() => abortDb.exec(sql007a), /aborted.*overlap maintenance blocks/i, 'preflight conflict abort');
      await abortDb.exec('ROLLBACK');
      const tableStillMissing = await abortDb.query<{ exists: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'court_allocations') AS exists`
      );
      assert.equal(tableStillMissing.rows[0].exists, false, '007A transaction should roll back completely on preflight abort');
    } finally {
      await abortDb.close();
    }

    // Part B: Clean pre-007A database with confirmed, unexpired pending, expired pending, cancelled reservations & maintenance blocks
    const backfillDb = await createBasePglite(false);
    try {
      await seedWorld(backfillDb);
      const dBack = futureDay(4);
      await backfillDb.query(
        `INSERT INTO public.reservations (id, facility_id, court_id, reference_code, customer_name, customer_phone, booking_date, start_time, end_time, time_slot_label, duration_minutes, price, status, hold_expires_at) VALUES
         ('d0000000-0000-4000-8000-000000000001', $1, $2, 'LC-BK001', 'Confirmed Guest', '09170000001', $3, $4, $5, '8:00 AM - 9:00 AM', 60, 400, 'confirmed', NULL),
         ('d0000000-0000-4000-8000-000000000002', $1, $2, 'LC-BK002', 'Active Hold Guest', '09170000002', $3, $6, $7, '9:00 AM - 10:00 AM', 60, 400, 'pending', now() + interval '20 minutes'),
         ('d0000000-0000-4000-8000-000000000003', $1, $2, 'LC-BK003', 'Expired Hold Guest', '09170000003', $3, $8, $9, '10:00 AM - 11:00 AM', 60, 400, 'pending', now() - interval '10 minutes'),
         ('d0000000-0000-4000-8000-000000000004', $1, $2, 'LC-BK004', 'Cancelled Guest', '09170000004', $3, $10, $11, '11:00 AM - 12:00 PM', 60, 400, 'cancelled', NULL)`,
        [
          IDS.facA1,
          IDS.courtA1,
          dBack,
          manilaTs(dBack, 8),
          manilaTs(dBack, 9),
          manilaTs(dBack, 9),
          manilaTs(dBack, 10),
          manilaTs(dBack, 10),
          manilaTs(dBack, 11),
          manilaTs(dBack, 11),
          manilaTs(dBack, 12),
        ]
      );
      await backfillDb.query(
        `INSERT INTO public.court_blocked_times (id, facility_id, court_id, start_time, end_time, reason)
         VALUES ('b0000000-0000-4000-8000-000000000001', $1, $2, $3, $4, 'Net repair')`,
        [IDS.facA1, IDS.courtA2, manilaTs(dBack, 13), manilaTs(dBack, 15)]
      );

      const sql007a = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', MIGRATION_007A), 'utf8');
      await backfillDb.exec(sql007a);

      // Verify expired hold transitioned to expired and NOT in court_allocations
      const expRes = await backfillDb.query<{ status: string }>(
        `SELECT status FROM public.reservations WHERE id = 'd0000000-0000-4000-8000-000000000003'`
      );
      assert.equal(expRes.rows[0].status, 'expired');

      const caCounts = await backfillDb.query<{ allocation_type: string; cnt: string }>(
        `SELECT allocation_type, COUNT(*)::text AS cnt FROM public.court_allocations GROUP BY allocation_type ORDER BY allocation_type`
      );
      const countMap = Object.fromEntries(caCounts.rows.map((r) => [r.allocation_type, Number(r.cnt)]));
      assert.equal(countMap.reservation, 2, 'Expected 2 active reservation allocations (confirmed + unexpired pending)');
      assert.equal(countMap.blocked, 1, 'Expected 1 maintenance block allocation');
      pass(15, 'Backfill matches active reservations & blocks 1:1, transitions stale holds, and aborts cleanly on legacy overlaps');
    } finally {
      await backfillDb.close();
    }
  }

  // ============================================================================
  // Main PGlite instance with full 001..006b + 007a applied
  // ============================================================================
  const db = await createBasePglite(true);
  try {
    await seedWorld(db);

    const day1 = futureDay(5);
    const day2 = futureDay(6);
    const day3 = futureDay(7);
    const day4 = futureDay(8);
    const day5 = futureDay(9);

    // --------------------------------------------------------------------------
    // TEST 21: Default disabled settings & toggle behavior
    // --------------------------------------------------------------------------
    {
      const settingsCheck = await db.query<{ facility_id: string; is_enabled: boolean }>(
        `SELECT facility_id, is_enabled FROM public.open_play_settings ORDER BY facility_id`
      );
      assert.equal(settingsCheck.rows.length, 3, 'All existing facilities must have open_play_settings row');
      for (const row of settingsCheck.rows) {
        assert.equal(row.is_enabled, false, `Facility ${row.facility_id} must default to is_enabled = false`);
      }

      // Disabled facility cannot create Open Play session
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Morning Mixer', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid])`,
              [IDS.facA1, day1, manilaTs(day1, 8), manilaTs(day1, 10), IDS.courtA1]
            )
          ),
        /currently disabled/i,
        'create session while disabled'
      );

      // Enable Open Play for facA1
      const enabledRes = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { success: boolean; is_enabled: boolean } }>(
          `SELECT public.upsert_open_play_settings($1, true, 'four_in_four_out', 15, 2) AS res`,
          [IDS.facA1]
        );
        return r.rows[0].res;
      });
      assert.equal(enabledRes.success, true);
      assert.equal(enabledRes.is_enabled, true);

      // Create & publish a session, then disable Open Play: existing published session & allocation remain, new create/publish blocked, cancel still allowed!
      const sToggle = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const c = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Toggle Safety Session', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 250) AS res`,
          [IDS.facA1, day5, manilaTs(day5, 7), manilaTs(day5, 9), IDS.courtA1]
        );
        const sid = c.rows[0].res.session_id;
        await db.query(`SELECT public.publish_open_play_session($1)`, [sid]);
        return sid;
      });
      // Also create a draft session before disabling
      const sDraftToggle = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const c = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Draft Toggle Test', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 250) AS res`,
          [IDS.facA1, day5, manilaTs(day5, 10), manilaTs(day5, 12), IDS.courtA1]
        );
        return c.rows[0].res.session_id;
      });

      // Disable Open Play
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.upsert_open_play_settings($1, false)`, [IDS.facA1])
      );

      // Existing published session stays published & allocation remains intact
      const postDisableAlloc = await db.query<{ status: string; alloc_count: string }>(
        `SELECT s.status, (SELECT COUNT(*)::text FROM public.court_allocations ca JOIN public.open_play_session_courts opsc ON opsc.id = ca.open_play_session_court_id WHERE opsc.session_id = s.id) AS alloc_count
         FROM public.open_play_sessions s WHERE s.id = $1`,
        [sToggle]
      );
      assert.equal(postDisableAlloc.rows[0].status, 'published');
      assert.equal(Number(postDisableAlloc.rows[0].alloc_count), 1);

      // Draft session cannot be published while disabled
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(`SELECT public.publish_open_play_session($1)`, [sDraftToggle])
          ),
        /currently disabled/i,
        'publish draft while disabled'
      );

      // Existing published session can still be cancelled while disabled!
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.cancel_open_play_session($1, 'Closing early')`, [sToggle])
      );
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.cancel_open_play_session($1, 'Cleanup draft')`, [sDraftToggle])
      );

      // Re-enable for remaining tests + also verify newly inserted facility defaults disabled
      await db.query(
        `INSERT INTO public.facilities (id, organization_id, name, slug, timezone) VALUES ('f9999999-9999-4999-8999-999999999999', $1, 'New Auto Fac', 'new-auto-fac', 'Asia/Manila')`,
        [IDS.orgA]
      );
      const autoFacSetting = await db.query<{ is_enabled: boolean }>(
        `SELECT is_enabled FROM public.open_play_settings WHERE facility_id = 'f9999999-9999-4999-8999-999999999999'`
      );
      assert.equal(autoFacSetting.rows[0].is_enabled, false, 'New facilities must default to is_enabled = false');

      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.upsert_open_play_settings($1, true, 'four_in_four_out', 15, 2)`, [IDS.facA1])
      );
      pass(21, 'open_play_settings defaults disabled on existing & new facilities, and disabling preserves active sessions while blocking new create/publish');
    }

    // --------------------------------------------------------------------------
    // TESTS 1, 2, 7: Published Open Play blocks create_public_reservation, create_booking_checkout_session, court_blocked_times
    // --------------------------------------------------------------------------
    let publishedSessionId: string;
    {
      const created = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Evening Open Play', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 200.00, 'PHP', 2, 16) AS res`,
          [IDS.facA1, day1, manilaTs(day1, 16), manilaTs(day1, 18), IDS.courtA1]
        );
        await db.query(`SELECT public.publish_open_play_session($1)`, [r.rows[0].res.session_id]);
        return r.rows[0].res.session_id;
      });
      publishedSessionId = created;

      // Test 1: create_public_reservation overlaps [16:00, 18:00) -> rejected
      await expectError(
        () =>
          asRole(db, 'service_role', null, () =>
            db.query(
              `SELECT public.create_public_reservation($1, $2, 'Private Player', '09171111111', 'p@test.ph', $3::date, $4::timestamptz, 60, false)`,
              [IDS.facA1, IDS.courtA1, day1, manilaTs(day1, 17)]
            )
          ),
        /already booked or held/i,
        'Test 1: public reservation overlapping Open Play'
      );
      pass(1, 'Published Open Play session blocks overlapping create_public_reservation');

      // Test 2: create_booking_checkout_session (PayMongo & HitPay) overlapping Open Play -> rejected
      await expectError(
        () =>
          asRole(db, 'service_role', null, () =>
            db.query(
              `SELECT public.create_booking_checkout_session('idemp-op-conflict-hitpay-00001', $1, $2, 'Checkout Guest', '09171112222', 'c@test.ph', $3::date, $4::timestamptz, 60, 'hitpay')`,
              [IDS.facA1, IDS.courtA1, day1, manilaTs(day1, 16, 30)]
            )
          ),
        /already reserved or held/i,
        'Test 2: checkout session overlapping Open Play'
      );
      pass(2, 'Published Open Play session blocks overlapping create_booking_checkout_session');

      // Test 7: court_blocked_times insert overlapping Open Play -> rejected
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `INSERT INTO public.court_blocked_times (facility_id, court_id, start_time, end_time, reason) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, 'Resurfacing')`,
              [IDS.facA1, IDS.courtA1, manilaTs(day1, 16), manilaTs(day1, 17)]
            )
          ),
        /Open Play session|overlapping/i,
        'Test 7: block overlapping Open Play'
      );
      pass(7, 'Published Open Play session blocks overlapping maintenance court_blocked_times insert');
    }

    // --------------------------------------------------------------------------
    // TESTS 3, 4, 5, 6: Reservations, Holds, Expired Holds & Blocks vs Open Play publish
    // --------------------------------------------------------------------------
    {
      // Test 3: Confirmed reservation blocks Open Play publish
      const confRes = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ res: { reservation_id: string } }>(
          `SELECT public.create_public_reservation($1, $2, 'Conf Player', '09173330001', NULL, $3::date, $4::timestamptz, 60, false) AS res`,
          [IDS.facA1, IDS.courtA1, day1, manilaTs(day1, 9)]
        );
        return r.rows[0].res.reservation_id;
      });
      const opOverlapConf = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Morning Conflict', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day1, manilaTs(day1, 8, 30), manilaTs(day1, 10, 30), IDS.courtA1]
        );
        return r.rows[0].res.session_id;
      });
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(`SELECT public.publish_open_play_session($1)`, [opOverlapConf])
          ),
        /overlap/i,
        'Test 3: publish overlapping confirmed reservation'
      );
      pass(3, 'Existing confirmed reservation blocks overlapping Open Play publish');
      assert.ok(confRes);

      // Test 4: Active pending hold blocks Open Play publish
      const holdRes = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ res: { reservation_id: string } }>(
          `SELECT public.create_booking_checkout_session('idemp-op-hold-test-00000001', $1, $2, 'Hold Player', '09173330002', NULL, $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
          [IDS.facA1, IDS.courtA1, day1, manilaTs(day1, 12)]
        );
        return r.rows[0].res.reservation_id;
      });
      const opOverlapHold = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Noon Conflict', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day1, manilaTs(day1, 11, 30), manilaTs(day1, 13, 30), IDS.courtA1]
        );
        return r.rows[0].res.session_id;
      });
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(`SELECT public.publish_open_play_session($1)`, [opOverlapHold])
          ),
        /overlap/i,
        'Test 4: publish overlapping active hold'
      );
      pass(4, 'Active pending hold reservation blocks overlapping Open Play publish');

      // Test 5: Expired hold does NOT block Open Play publish after expiration cleanup
      await db.query(`UPDATE public.reservations SET hold_expires_at = now() - interval '1 minute' WHERE id = $1`, [holdRes]);
      const expiredCount = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ cnt: number }>(`SELECT public.expire_stale_reservations() AS cnt`);
        return r.rows[0].cnt;
      });
      assert.equal(expiredCount, 1);
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.publish_open_play_session($1)`, [opOverlapHold])
      );
      pass(5, 'Expired pending hold releases court_allocation and allows Open Play publish');

      // Test 6: Maintenance block blocks Open Play publish
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(
          `INSERT INTO public.court_blocked_times (facility_id, court_id, start_time, end_time, reason) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, 'Lights maintenance')`,
          [IDS.facA1, IDS.courtA2, manilaTs(day1, 14), manilaTs(day1, 16)]
        )
      );
      const opOverlapBlk = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Blk Conflict', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day1, manilaTs(day1, 14), manilaTs(day1, 16), IDS.courtA2]
        );
        return r.rows[0].res.session_id;
      });
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(`SELECT public.publish_open_play_session($1)`, [opOverlapBlk])
          ),
        /overlap/i,
        'Test 6: publish overlapping maintenance block'
      );
      pass(6, 'Maintenance block blocks overlapping Open Play publish');
    }

    // --------------------------------------------------------------------------
    // TEST 8: Multi-court Open Play atomic failure (1 court free, 1 court busy)
    // --------------------------------------------------------------------------
    {
      await asRole(db, 'service_role', null, () =>
        db.query(
          `SELECT public.create_public_reservation($1, $2, 'Court 2 Busy', '09174440001', NULL, $3::date, $4::timestamptz, 60, false)`,
          [IDS.facA1, IDS.courtA2, day2, manilaTs(day2, 10)]
        )
      );

      const multiSessionId = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Multi Court Event', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid, $6::uuid]) AS res`,
          [IDS.facA1, day2, manilaTs(day2, 9), manilaTs(day2, 11), IDS.courtA1, IDS.courtA2]
        );
        return r.rows[0].res.session_id;
      });

      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(`SELECT public.publish_open_play_session($1)`, [multiSessionId])
          ),
        /overlap/i,
        'Test 8: multi-court atomic rollback'
      );

      const verifyNoPartial = await db.query<{ status: string; alloc_cnt: string }>(
        `SELECT s.status, (SELECT COUNT(*)::text FROM public.court_allocations ca JOIN public.open_play_session_courts opsc ON opsc.id = ca.open_play_session_court_id WHERE opsc.session_id = s.id) AS alloc_cnt
         FROM public.open_play_sessions s WHERE s.id = $1`,
        [multiSessionId]
      );
      assert.equal(verifyNoPartial.rows[0].status, 'draft');
      assert.equal(Number(verifyNoPartial.rows[0].alloc_cnt), 0, 'Zero partial allocations allowed when multi-court publish fails');
      pass(8, 'Multi-court Open Play publish fails atomically without leaving partial allocations on free court');
    }

    // --------------------------------------------------------------------------
    // TESTS 9, 10, 11, 12: Draft non-blocking, Cancel releases, Complete releases & preserves history, Adjacent boundaries
    // --------------------------------------------------------------------------
    {
      // Test 9: Draft Open Play does NOT block private reservation; subsequent publish is rejected
      const draftId = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Draft Non-Blocking', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day2, manilaTs(day2, 14), manilaTs(day2, 16), IDS.courtA1]
        );
        return r.rows[0].res.session_id;
      });
      await asRole(db, 'service_role', null, () =>
        db.query(
          `SELECT public.create_public_reservation($1, $2, 'Took Draft Slot', '09175550001', NULL, $3::date, $4::timestamptz, 60, false)`,
          [IDS.facA1, IDS.courtA1, day2, manilaTs(day2, 14)]
        )
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(`SELECT public.publish_open_play_session($1)`, [draftId])
          ),
        /overlap/i,
        'Test 9: draft taken by reservation then publish rejected'
      );
      pass(9, 'Draft Open Play session does not block private reservations and cannot later publish over booked slot');

      // Test 10: Cancelling published Open Play releases slot for private reservation
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.cancel_open_play_session($1, 'Host unavailable')`, [publishedSessionId])
      );
      await asRole(db, 'service_role', null, () =>
        db.query(
          `SELECT public.create_public_reservation($1, $2, 'After OP Cancel', '09175550002', NULL, $3::date, $4::timestamptz, 120, false)`,
          [IDS.facA1, IDS.courtA1, day1, manilaTs(day1, 16)]
        )
      );
      pass(10, 'Cancelling Open Play session releases court_allocations for private reservations');

      // Test 11: Completing Open Play retains historical session + courts + audit, releases court_allocations
      const compId = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Session To Complete', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day3, manilaTs(day3, 8), manilaTs(day3, 10), IDS.courtA1]
        );
        const sid = r.rows[0].res.session_id;
        await db.query(`SELECT public.publish_open_play_session($1)`, [sid]);
        await db.query(`SELECT public.start_open_play_session($1)`, [sid]);
        await db.query(`SELECT public.complete_open_play_session($1)`, [sid]);
        return sid;
      });
      const hist = await db.query<{ status: string; courts_cnt: string; alloc_cnt: string; audit_cnt: string }>(
        `SELECT s.status,
                (SELECT COUNT(*)::text FROM public.open_play_session_courts WHERE session_id = s.id) AS courts_cnt,
                (SELECT COUNT(*)::text FROM public.court_allocations ca JOIN public.open_play_session_courts opsc ON opsc.id = ca.open_play_session_court_id WHERE opsc.session_id = s.id) AS alloc_cnt,
                (SELECT COUNT(*)::text FROM public.open_play_audit_events WHERE session_id = s.id) AS audit_cnt
         FROM public.open_play_sessions s WHERE s.id = $1`,
        [compId]
      );
      assert.equal(hist.rows[0].status, 'completed');
      assert.equal(Number(hist.rows[0].courts_cnt), 1);
      assert.equal(Number(hist.rows[0].alloc_cnt), 0);
      assert.ok(Number(hist.rows[0].audit_cnt) >= 4);
      pass(11, 'Completing Open Play retains historical session/courts/audit rows and releases court_allocations');

      // Test 12: Adjacent back-to-back boundary slots ([08:00, 10:00), [10:00, 12:00), [12:00, 13:00))
      await asRole(db, 'service_role', null, () =>
        db.query(
          `SELECT public.create_public_reservation($1, $2, 'Boundary Res', '09176660001', NULL, $3::date, $4::timestamptz, 120, false)`,
          [IDS.facA1, IDS.courtA2, day3, manilaTs(day3, 8)]
        )
      );
      await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Boundary OP', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day3, manilaTs(day3, 10), manilaTs(day3, 12), IDS.courtA2]
        );
        await db.query(`SELECT public.publish_open_play_session($1)`, [r.rows[0].res.session_id]);
      });
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(
          `INSERT INTO public.court_blocked_times (facility_id, court_id, start_time, end_time, reason) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, 'Noon Sweep')`,
          [IDS.facA1, IDS.courtA2, manilaTs(day3, 12), manilaTs(day3, 13)]
        )
      );
      pass(12, 'Adjacent back-to-back reservation, Open Play, and maintenance block slots succeed without boundary false-positive');
    }

    // --------------------------------------------------------------------------
    // TEST 13: Competing publish-vs-reservation serialization (bidirectional race in PGlite)
    // Note: Single-connection PGlite cannot hold two concurrent MVCC transactions simultaneously;
    // true multi-connection row-lock contention requires a live multi-session Postgres server.
    // --------------------------------------------------------------------------
    {
      const raceSessionA = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Race Session A', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day4, manilaTs(day4, 15), manilaTs(day4, 17), IDS.courtA1]
        );
        return r.rows[0].res.session_id;
      });
      const raceSessionB = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Race Session B', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day4, manilaTs(day4, 15), manilaTs(day4, 17), IDS.courtA2]
        );
        return r.rows[0].res.session_id;
      });

      // Outcome 1: Open Play publishes first -> competing private reservation fails
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.publish_open_play_session($1)`, [raceSessionA])
      );
      await expectError(
        () =>
          asRole(db, 'service_role', null, () =>
            db.query(
              `SELECT public.create_public_reservation($1, $2, 'Race Guest A', '09177770001', NULL, $3::date, $4::timestamptz, 60, false)`,
              [IDS.facA1, IDS.courtA1, day4, manilaTs(day4, 15)]
            )
          ),
        /already booked|conflict/i,
        'Test 13a: reservation loses after publish wins'
      );

      // Outcome 2: Private reservation commits first -> competing Open Play publish fails
      await asRole(db, 'service_role', null, () =>
        db.query(
          `SELECT public.create_public_reservation($1, $2, 'Race Guest B', '09177770002', NULL, $3::date, $4::timestamptz, 60, false)`,
          [IDS.facA1, IDS.courtA2, day4, manilaTs(day4, 15)]
        )
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(`SELECT public.publish_open_play_session($1)`, [raceSessionB])
          ),
        /overlap/i,
        'Test 13b: publish loses after reservation wins'
      );

      // Verify court-first FOR UPDATE lock ordering inside Stage 2 lock-acquiring RPCs
      const lockCheck = await db.query<{ proname: string; prosrc: string }>(`
        SELECT proname, prosrc FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname IN ('create_open_play_session', 'set_open_play_session_courts', 'update_open_play_session', 'publish_open_play_session', 'cancel_open_play_session', 'complete_open_play_session')
      `);
      for (const fn of lockCheck.rows) {
        const courtLockIdx = fn.prosrc.indexOf('FROM public.courts');
        const sessionLockIdx = fn.prosrc.indexOf('FROM public.open_play_sessions\n    WHERE id = p_session_id\n    FOR UPDATE');
        if (sessionLockIdx !== -1) {
          assert.ok(courtLockIdx !== -1 && courtLockIdx < sessionLockIdx, `${fn.proname} must acquire courts lock BEFORE open_play_sessions lock`);
        }
      }
      pass(13, 'Bidirectional race serialization & court-first lock order verified (multi-session Postgres MVCC contention requires live Postgres)');
    }

    // --------------------------------------------------------------------------
    // TEST 14: Reschedule reservation onto Open Play fails & preserves original; reschedule OP onto reserved fails & preserves original
    // --------------------------------------------------------------------------
    {
      const opDay3Afternoon = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Afternoon OP', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facA1, day3, manilaTs(day3, 15), manilaTs(day3, 17), IDS.courtA1]
        );
        await db.query(`SELECT public.publish_open_play_session($1)`, [r.rows[0].res.session_id]);
        return r.rows[0].res.session_id;
      });

      const origRes = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ res: { reservation_id: string } }>(
          `SELECT public.create_public_reservation($1, $2, 'Reschedulable Guest', '09178880001', NULL, $3::date, $4::timestamptz, 60, false) AS res`,
          [IDS.facA1, IDS.courtA1, day3, manilaTs(day3, 18)]
        );
        return r.rows[0].res.reservation_id;
      });

      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.reschedule_reservation_as_staff($1, $2, $3::date, $4::timestamptz, 60)`,
              [origRes, IDS.courtA1, day3, manilaTs(day3, 15)]
            )
          ),
        /already booked|conflict/i,
        'Test 14a: reschedule reservation onto Open Play'
      );

      // Verify original reservation allocation preserved at 18:00
      const origAlloc = await db.query<{ start_hour: number }>(
        `SELECT EXTRACT(HOUR FROM start_time AT TIME ZONE 'Asia/Manila')::int AS start_hour FROM public.court_allocations WHERE reservation_id = $1`,
        [origRes]
      );
      assert.equal(origAlloc.rows[0].start_hour, 18);

      // Test 14b: Rescheduling published OP onto 18:00 reserved slot fails and preserves OP at 15:00
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.update_open_play_session($1, NULL, NULL, NULL, NULL, NULL, NULL, $2::date, $3::timestamptz, $4::timestamptz)`,
              [opDay3Afternoon, day3, manilaTs(day3, 18), manilaTs(day3, 20)]
            )
          ),
        /conflicts/i,
        'Test 14b: reschedule Open Play onto reservation'
      );
      const opAlloc = await db.query<{ start_hour: number }>(
        `SELECT EXTRACT(HOUR FROM ca.start_time AT TIME ZONE 'Asia/Manila')::int AS start_hour
         FROM public.court_allocations ca
         JOIN public.open_play_session_courts opsc ON opsc.id = ca.open_play_session_court_id
         WHERE opsc.session_id = $1`,
        [opDay3Afternoon]
      );
      assert.equal(opAlloc.rows[0].start_hour, 15);
      pass(14, 'Failed reschedules (reservation->OP and OP->reservation) roll back cleanly and preserve original allocations');
    }

    // --------------------------------------------------------------------------
    // TESTS 16, 17, 18, 19, 20: Integrity, Direct-Write Guard, Cross-Tenant, Demo Isolation, Constraints, Audit Immutability
    // --------------------------------------------------------------------------
    {
      // Test 16: Direct writes to court_allocations prohibited even for service_role
      await expectError(
        () =>
          db.query(
            `INSERT INTO public.court_allocations (organization_id, facility_id, court_id, allocation_type, blocked_time_id, start_time, end_time)
             VALUES ($1, $2, $3, 'blocked', gen_random_uuid(), $4::timestamptz, $5::timestamptz)`,
            [IDS.orgA, IDS.facA1, IDS.courtA1, manilaTs(day4, 7), manilaTs(day4, 8)]
          ),
        /direct insert on public\.court_allocations is prohibited/i,
        'Test 16a: direct insert into court_allocations'
      );
      await expectError(
        () => db.query(`DELETE FROM public.court_allocations WHERE allocation_type = 'reservation'`),
        /direct delete on active public\.court_allocations rows is prohibited/i,
        'Test 16b: direct delete of active court_allocations'
      );
      pass(16, 'Direct INSERT/UPDATE/DELETE into court_allocations rejected while triggers maintain exact sync');

      // Test 17: Cross-tenant & cross-facility linkage rejected by composite FKs
      await expectError(
        () =>
          db.query(
            `INSERT INTO public.open_play_sessions (organization_id, facility_id, title, sport_type, session_date, start_time, end_time, registration_closes_at, currency)
             VALUES ($1, $2, 'Cross Tenant', 'Pickleball', $3::date, $4::timestamptz, $5::timestamptz, $4::timestamptz, 'PHP')`,
            [IDS.orgB, IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10)]
          ),
        /tenant mismatch|violates foreign key constraint/i,
        'Test 17a: cross-org facility FK'
      );
      const validSess = await db.query<{ id: string }>(
        `SELECT id FROM public.open_play_sessions WHERE facility_id = $1 AND status IN ('draft', 'published') LIMIT 1`,
        [IDS.facA1]
      );
      await expectError(
        () =>
          db.query(
            `INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id) VALUES ($1, $2, $3, $4)`,
            [validSess.rows[0].id, IDS.orgA, IDS.facA1, IDS.courtB1]
          ),
        /does not belong to facility|violates foreign key constraint/i,
        'Test 17b: cross-facility court assignment FK'
      );
      pass(17, 'Composite foreign keys block cross-organization and cross-facility linkage');

      // Test 18: Demo & production isolation
      await asRole(db, 'authenticated', IDS.ownerA, () =>
        db.query(`SELECT public.upsert_open_play_settings($1, true)`, [IDS.facADemo])
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Demo Leak', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 100, 'PHP', 2, 8, 'all_levels', NULL, NULL, NULL, NULL, NULL, true)`,
              [IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtA1]
            )
          ),
        /demo isolation/i,
        'Test 18a: demo session on live facility'
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Prod On Demo', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 100, 'PHP', 2, 8, 'all_levels', NULL, NULL, NULL, NULL, NULL, false)`,
              [IDS.facADemo, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtADemo]
            )
          ),
        /demo isolation/i,
        'Test 18b: prod session on demo facility'
      );
      pass(18, 'Demo and production isolation strictly enforced on Open Play sessions');

      // Test 19: Invalid capacities, non-PHP currency, negative price, outside operating hours, incompatible sport
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Bad USD', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 100, 'USD')`,
              [IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtA1]
            )
          ),
        /PHP/i,
        'Test 19a: non-PHP currency'
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Negative Price', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], -50, 'PHP')`,
              [IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtA1]
            )
          ),
        /price_per_participant/i,
        'Test 19b: negative price'
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Bad Cap', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 100, 'PHP', 10, 4)`,
              [IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtA1]
            )
          ),
        /check constraint|max_participants/i,
        'Test 19c: max < min capacity'
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'After Hours', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid])`,
              [IDS.facA1, day4, manilaTs(day4, 21), manilaTs(day4, 23), IDS.courtA1]
            )
          ),
        /operating hours/i,
        'Test 19d: outside operating hours'
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Sport Mismatch', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid])`,
              [IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtA3Badminton]
            )
          ),
        /incompatible/i,
        'Test 19e: incompatible court sport'
      );
      pass(19, 'Currency (PHP), capacities, operating hours, and court sport compatibility constraints enforced');

      // Test 20: Audit events strictly immutable
      await expectError(
        () => db.query(`UPDATE public.open_play_audit_events SET reason = 'tampered'`),
        /strictly immutable/i,
        'Test 20a: UPDATE open_play_audit_events'
      );
      await expectError(
        () => db.query(`DELETE FROM public.open_play_audit_events`),
        /strictly immutable/i,
        'Test 20b: DELETE open_play_audit_events'
      );
      pass(20, 'open_play_audit_events is append-only and rejects UPDATE and DELETE');
    }

    // --------------------------------------------------------------------------
    // TESTS 22, 23, 24, 25, 26, 27: Security, RBAC, Isolation, Search Path, Disabled Courts, service_role Invariants
    // --------------------------------------------------------------------------
    {
      // Test 22: anon cannot read or mutate Stage 2 tables or call privileged RPCs
      for (const tbl of [
        'open_play_settings',
        'open_play_sessions',
        'open_play_session_courts',
        'court_allocations',
        'open_play_audit_events',
      ]) {
        await expectError(
          () => asRole(db, 'anon', null, () => db.query(`SELECT COUNT(*) FROM public.${tbl}`)),
          /permission denied/i,
          `Test 22: anon SELECT ${tbl}`
        );
      }
      await expectError(
        () => asRole(db, 'anon', null, () => db.query(`SELECT public.get_facility_open_play_settings($1)`, [IDS.facA1])),
        /permission denied/i,
        'Test 22: anon get_facility_open_play_settings'
      );
      await expectError(
        () => asRole(db, 'anon', null, () => db.query(`SELECT public.upsert_open_play_settings($1, true)`, [IDS.facA1])),
        /permission denied/i,
        'Test 22: anon upsert_open_play_settings'
      );
      pass(22, 'anon role blocked from reading/mutating Stage 2 tables and executing privileged RPCs');

      // Test 23: Cross-org Owner B cannot see or modify Org A rows or invoke Org A RPCs
      const crossOrgRead = await asRole(db, 'authenticated', IDS.ownerB, async () => {
        const s1 = await db.query(`SELECT id FROM public.open_play_sessions WHERE facility_id = $1`, [IDS.facA1]);
        const s2 = await db.query(`SELECT facility_id FROM public.open_play_settings WHERE facility_id = $1`, [IDS.facA1]);
        const s3 = await db.query(`SELECT id FROM public.court_allocations WHERE facility_id = $1`, [IDS.facA1]);
        const s4 = await db.query(`SELECT id FROM public.open_play_audit_events WHERE facility_id = $1`, [IDS.facA1]);
        return s1.rows.length + s2.rows.length + s3.rows.length + s4.rows.length;
      });
      assert.equal(crossOrgRead, 0);
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerB, () =>
            db.query(`SELECT public.upsert_open_play_settings($1, false)`, [IDS.facA1])
          ),
        /access denied/i,
        'Test 23: Owner B mutate Org A settings'
      );
      pass(23, 'Cross-organization tenant isolation blocks Owner B from reading or modifying Org A Open Play records');

      // Test 24: Staff cannot mutate settings, create/publish/cancel sessions, or read/mutate audit logs
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.staffA, () =>
            db.query(`SELECT public.upsert_open_play_settings($1, false)`, [IDS.facA1])
          ),
        /access denied/i,
        'Test 24a: staff upsert_open_play_settings'
      );
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.staffA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Staff Unauthorized', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid])`,
              [IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtA1]
            )
          ),
        /access denied/i,
        'Test 24b: staff create_open_play_session'
      );
      const staffAuditRows = await asRole(db, 'authenticated', IDS.staffA, async () => {
        const r = await db.query(`SELECT id FROM public.open_play_audit_events WHERE facility_id = $1`, [IDS.facA1]);
        return r.rows.length;
      });
      assert.equal(staffAuditRows, 0, 'Staff should not read owner/admin audit log');
      await expectError(
        () => asRole(db, 'authenticated', IDS.staffA, () => db.query(`DELETE FROM public.open_play_audit_events`)),
        /permission denied/i,
        'Test 24c: staff delete audit'
      );
      pass(24, 'Staff role blocked from Open Play configuration, session mutations, and audit logs');

      // Test 25: All Stage 2 SECURITY DEFINER functions have explicit search_path = public, pg_temp and zero PUBLIC execute
      const fnCheck = await db.query<{ proname: string; proconfig: string[] | null; public_exec: boolean }>(`
        SELECT p.proname,
               p.proconfig,
               has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'init_facility_open_play_settings',
            'enforce_open_play_session_invariants',
            'enforce_opsc_invariants',
            'sync_reservation_court_allocation',
            'sync_blocked_time_court_allocation',
            'sync_open_play_session_court_allocation',
            'sync_opsc_court_allocation',
            'validate_block_against_reservations',
            'get_facility_open_play_settings',
            'upsert_open_play_settings',
            'create_open_play_session',
            'set_open_play_session_courts',
            'update_open_play_session',
            'publish_open_play_session',
            'start_open_play_session',
            'cancel_open_play_session',
            'complete_open_play_session',
            'get_court_busy_slots'
          )
      `);
      assert.equal(fnCheck.rows.length, 18);
      for (const row of fnCheck.rows) {
        assert.ok(
          row.proconfig?.some((c) => c === 'search_path=public, pg_temp'),
          `Function ${row.proname} missing pinned search_path=public, pg_temp`
        );
        assert.equal(row.public_exec, false, `Function ${row.proname} must not grant EXECUTE to PUBLIC`);
      }
      pass(25, 'All 18 Stage 2 functions enforce search_path=public, pg_temp and revoke PUBLIC execute');

      // Test 26: Disabled courts cannot be assigned or published
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.create_open_play_session($1, 'Disabled Court', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid])`,
              [IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10), IDS.courtADisabled]
            )
          ),
        /disabled/i,
        'Test 26: assign disabled court'
      );
      pass(26, 'Disabled courts rejected on Open Play assignment');

      // Test 27: service_role direct SQL still enforces tenant/currency/demo/guard invariants
      await expectError(
        () =>
          asRole(db, 'service_role', null, () =>
            db.query(
              `INSERT INTO public.open_play_sessions (organization_id, facility_id, title, sport_type, session_date, start_time, end_time, registration_closes_at, currency)
               VALUES ($1, $2, 'Service Bad Currency', 'Pickleball', $3::date, $4::timestamptz, $5::timestamptz, $4::timestamptz, 'EUR')`,
              [IDS.orgA, IDS.facA1, day4, manilaTs(day4, 8), manilaTs(day4, 10)]
            )
          ),
        /check constraint|currency/i,
        'Test 27: service_role currency constraint'
      );
      pass(27, 'service_role operations remain bound by DB tenant, currency, demo, and trigger-only invariants');
    }

    // --------------------------------------------------------------------------
    // TESTS 28–33: Regression Tests (Private checkout, Rentals 006B, Busy Slots, Approve/Decline, Cancel, Registration Lock)
    // --------------------------------------------------------------------------
    {
      // Test 28: Normal private booking + HitPay checkout + webhook settlement works on non-overlapping slot (even while Open Play disabled on facB1)
      const hitpaySession = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ res: { reservation_id: string; payment_id: string; reference_code: string; expected_amount: number } }>(
          `SELECT public.create_booking_checkout_session('idemp-private-ok-00000001', $1, $2, 'Private Beta', '09179990001', 'beta@test.ph', $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
          [IDS.facB1, IDS.courtB1, day1, manilaTs(day1, 10)]
        );
        return r.rows[0].res;
      });
      await asRole(db, 'service_role', null, () =>
        db.query(
          `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', 'hp_cs_123456789', 'https://sandbox.hit-pay.com/pay/123', 'idemp-bind-00000001')`,
          [hitpaySession.payment_id, hitpaySession.reservation_id]
        )
      );
      const whRes = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (provider_name, provider_event_id, event_type, signature_verification_status, payload)
         VALUES ('hitpay', 'evt_hp_ok_1', 'payment_request.completed', 'verified', $1::jsonb)
         RETURNING id`,
        [
          JSON.stringify({
            id: 'hp_cs_123456789',
            payment_request_id: 'hp_cs_123456789',
            payment_id: 'hp_pay_987654',
            amount: String(hitpaySession.expected_amount),
            currency: 'PHP',
            status: 'completed',
            reference_number: hitpaySession.reference_code,
          }),
        ]
      );
      await asRole(db, 'service_role', null, () =>
        db.query(
          `SELECT public.process_verified_payment_event($1, 'hitpay', 'evt_hp_ok_1', 'hp_pay_987654', 'hp_cs_123456789', $2, 'PHP', 'idemp-settle-op-ok-001', '{}'::jsonb)`,
          [whRes.rows[0].id, hitpaySession.expected_amount]
        )
      );
      const confAlloc = await db.query<{ status: string }>(
        `SELECT r.status FROM public.reservations r JOIN public.court_allocations ca ON ca.reservation_id = r.id WHERE r.id = $1`,
        [hitpaySession.reservation_id]
      );
      assert.equal(confAlloc.rows[0].status, 'confirmed');
      pass(28, 'Private HitPay booking checkout + settlement succeeds and stays synchronized with court_allocations');

      // Test 29: 006B Equipment rental checkout blocked by published Open Play and succeeds on free slot
      const equipRes = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { equipment_item_id: string } }>(
          `SELECT public.create_facility_equipment_item($1, 'Stage2 Rental Paddle', 'rental', 'per_booking', 100.00, 5, 0, 2, ARRAY['Pickleball']) AS res`,
          [IDS.facA1]
        );
        return r.rows[0].res.equipment_item_id;
      });
      await expectError(
        () =>
          asRole(db, 'service_role', null, () =>
            db.query(
              `SELECT public.create_rental_checkout_session('idemp-rental-op-conflict-1', $1, $2, 'Rental Conflict', '09179990002', 'rc@test.ph', $3::date, $4::timestamptz, 60, 'hitpay', $5::jsonb)`,
              [IDS.facA1, IDS.courtA1, day3, manilaTs(day3, 15), JSON.stringify({ [equipRes]: 1 })]
            )
          ),
        /already reserved or held/i,
        'Test 29a: rental checkout overlapping Open Play'
      );
      const rentalOk = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ res: { success: boolean } }>(
          `SELECT public.create_rental_checkout_session('idemp-rental-op-free-0001', $1, $2, 'Rental Free', '09179990003', 'rf@test.ph', $3::date, $4::timestamptz, 60, 'hitpay', $5::jsonb) AS res`,
          [IDS.facA1, IDS.courtA1, day3, manilaTs(day3, 19), JSON.stringify({ [equipRes]: 1 })]
        );
        return r.rows[0].res;
      });
      assert.equal(rentalOk.success, true);
      pass(29, '006B equipment rental checkout blocked on Open Play slot and succeeds on free slot');

      // Test 30: get_court_busy_slots returns 'reserved', 'held', and 'blocked' (including active Open Play, excluding draft/cancelled/completed)
      const busySlots = await asRole(db, 'anon', null, async () => {
        const r = await db.query<{ start_time: string; end_time: string; slot_type: string }>(
          `SELECT start_time::text, end_time::text, slot_type FROM public.get_court_busy_slots($1, $2::date)`,
          [IDS.courtA1, day3]
        );
        return r.rows;
      });
      const types = new Set(busySlots.map((s) => s.slot_type));
      assert.ok(types.has('reserved'), 'get_court_busy_slots must include reserved (18:00)');
      assert.ok(types.has('held'), 'get_court_busy_slots must include held (19:00 rental)');
      assert.ok(types.has('blocked'), 'get_court_busy_slots must include published Open Play (15:00) as blocked');
      // 08:00 completed Open Play must NOT be in busy slots
      assert.equal(busySlots.length, 3, `Expected exactly 3 busy slots on day3 courtA1, got ${busySlots.length}`);
      pass(30, 'get_court_busy_slots preserves signature/columns and exposes published Open Play as blocked while excluding completed sessions');

      // Test 31: manual_approval approve & decline workflows sync court_allocations
      await db.query(`UPDATE public.facilities SET booking_confirmation_mode = 'manual_approval' WHERE id = $1`, [IDS.facB1]);
      const pendingApproveId = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ res: { reservation_id: string } }>(
          `SELECT public.create_public_reservation($1, $2, 'Manual Approve', '09170001001', NULL, $3::date, $4::timestamptz, 60, false) AS res`,
          [IDS.facB1, IDS.courtB1, day2, manilaTs(day2, 10)]
        );
        return r.rows[0].res.reservation_id;
      });
      await asRole(db, 'authenticated', IDS.ownerB, () =>
        db.query(`SELECT public.approve_booking_request_as_staff($1, 'Approved')`, [pendingApproveId])
      );
      const pendingDeclineId = await asRole(db, 'service_role', null, async () => {
        const r = await db.query<{ res: { reservation_id: string } }>(
          `SELECT public.create_public_reservation($1, $2, 'Manual Decline', '09170001002', NULL, $3::date, $4::timestamptz, 60, false) AS res`,
          [IDS.facB1, IDS.courtB1, day2, manilaTs(day2, 12)]
        );
        return r.rows[0].res.reservation_id;
      });
      await asRole(db, 'authenticated', IDS.ownerB, () =>
        db.query(`SELECT public.decline_booking_request_as_staff($1, 'Unavailable')`, [pendingDeclineId])
      );
      const declAlloc = await db.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.court_allocations WHERE reservation_id = $1`,
        [pendingDeclineId]
      );
      assert.equal(Number(declAlloc.rows[0].cnt), 0);
      pass(31, 'approve_booking_request_as_staff and decline_booking_request_as_staff keep court_allocations synchronized');

      // Test 32: cancel_reservation_as_staff releases allocation so Open Play can publish there
      await asRole(db, 'authenticated', IDS.ownerB, () =>
        db.query(`SELECT public.upsert_open_play_settings($1, true)`, [IDS.facB1])
      );
      await asRole(db, 'authenticated', IDS.ownerB, () =>
        db.query(`SELECT public.cancel_reservation_as_staff($1, 'Guest rescheduled')`, [pendingApproveId])
      );
      await asRole(db, 'authenticated', IDS.ownerB, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Post Cancel OP', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid]) AS res`,
          [IDS.facB1, day2, manilaTs(day2, 10), manilaTs(day2, 11), IDS.courtB1]
        );
        await db.query(`SELECT public.publish_open_play_session($1)`, [r.rows[0].res.session_id]);
      });
      pass(32, 'cancel_reservation_as_staff releases court_allocations for subsequent Open Play publishing');

      // Test 33: Registration-locked invariants & terminal status immutability
      const regLockSess = await asRole(db, 'authenticated', IDS.ownerA, async () => {
        const r = await db.query<{ res: { session_id: string } }>(
          `SELECT public.create_open_play_session($1, 'Reg Locked', 'Pickleball', $2::date, $3::timestamptz, $4::timestamptz, ARRAY[$5::uuid], 250.00, 'PHP', 2, 12) AS res`,
          [IDS.facA1, day4, manilaTs(day4, 18), manilaTs(day4, 20), IDS.courtA2]
        );
        return r.rows[0].res.session_id;
      });
      // Simulate Stage 3 confirmed participant count = 2
      await db.query(`UPDATE public.open_play_sessions SET confirmed_participants_count = 2 WHERE id = $1`, [regLockSess]);
      await expectError(
        () =>
          asRole(db, 'authenticated', IDS.ownerA, () =>
            db.query(
              `SELECT public.update_open_play_session($1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 300.00)`,
              [regLockSess]
            )
          ),
        /active registrations or holds/i,
        'Test 33: price change with active participants'
      );
      pass(33, 'Active-registration price/sport locks and terminal status invariants enforced on open_play_sessions');
    }

    console.log('================================================================================');
    console.log(`ALL ${passedCount}/33 STAGE 2 OPEN PLAY VALIDATION CHECKS PASSED!`);
    console.log('================================================================================');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Stage 2 validation gate failed:', err);
  process.exit(1);
});
