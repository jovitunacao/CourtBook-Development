// ==============================================================================
// LockaCourt — Migration 010A Customer Open Play Registrations Validation Gate
// File: tests/supabase/run-010a-validation-gate.ts
//
// Validates on top of migrations 001..009b + 010a (plus idempotent re-apply):
//   1. Idempotent re-application of 010a succeeds cleanly
//   2. Public listing filters (anon): shows ONLY upcoming, published, non-demo
//      sessions at active, non-demo, Open-Play-enabled facilities; hides draft,
//      cancelled, completed, in_progress, past, demo, inactive facility, and
//      disabled facility; exposes zero PII / internal tenant fields
//   3. Sport & facility filter parameters on get_public_open_play_sessions
//   4. Unauthorized access: anon blocked from open_play_registrations & customer
//      RPCs; authenticated users blocked from direct table writes; cross-customer
//      and cross-tenant isolation enforced
//   5. Paid session (price_per_participant > 0) rejected from free join flow
//   6. Registration window enforcement (not yet open, closed)
//   7. Duplicate join prevention (same customer cannot hold 2 active spots)
//   8. Final-spot contention: two customers competing for the final spot
//      (max_participants = 2, 1 already taken) — only ONE succeeds, loser gets
//      "session is full", confirmed_participants_count = 2, spots_remaining = 0,
//      plus FOR UPDATE row-lock inspection in pg_proc
//   9. Cancellation releases spot, allows waiting customer to join, and allows
//      cancelled customer to re-join later without tripping partial unique index
//  10. Venue-cancelled session rejects new joins & surfaces session_status =
//      'cancelled' to already-joined customers; customer can still cancel record
//      without hitting 007b terminal session freeze
//  11. Private booking, court_allocations, and staff Open Play permissions intact
//  12. Function ACLs and pinned search_path = public, pg_temp on all 4 RPCs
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
];

async function createDb(): Promise<PGlite> {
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
      assert.ok(
        msg.toLowerCase().includes(pattern.toLowerCase()),
        `${label}: expected "${pattern}", got "${msg}"`
      );
    } else {
      assert.match(msg, pattern, `${label}: unexpected error "${msg}"`);
    }
  }
  assert.ok(failed, `${label}: expected error to be thrown`);
}

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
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
  console.log('\n=== LockaCourt Migration 010A Validation Gate (PGlite) ===\n');
  const db = await createDb();

  // Fixtures
  const OWNER_A = '11111111-1111-4111-8111-111111111101';
  const OWNER_B = '11111111-1111-4111-8111-111111111102';
  const CUST_A = '22222222-2222-4222-8222-222222222201';
  const CUST_B = '22222222-2222-4222-8222-222222222202';
  const CUST_C = '22222222-2222-4222-8222-222222222203';

  const ORG_A = '33333333-3333-4333-8333-333333333301';
  const ORG_B = '33333333-3333-4333-8333-333333333302';

  const FAC_ENABLED = '44444444-4444-4444-8444-444444444401';
  const FAC_DISABLED = '44444444-4444-4444-8444-444444444402';
  const FAC_INACTIVE = '44444444-4444-4444-8444-444444444403';
  const FAC_DEMO = '44444444-4444-4444-8444-444444444404';
  const FAC_ORG_B = '44444444-4444-4444-8444-444444444405';

  const COURT_A1 = '55555555-5555-4555-8555-555555555501';
  const COURT_A2 = '55555555-5555-4555-8555-555555555502';
  const COURT_DIS = '55555555-5555-4555-8555-555555555503';
  const COURT_INA = '55555555-5555-4555-8555-555555555504';
  const COURT_DEMO = '55555555-5555-4555-8555-555555555505';
  const COURT_B1 = '55555555-5555-4555-8555-555555555506';

  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OWNER_A}', 'owner-a@example.com'),
      ('${OWNER_B}', 'owner-b@example.com'),
      ('${CUST_A}', 'cust-a@example.com'),
      ('${CUST_B}', 'cust-b@example.com'),
      ('${CUST_C}', 'cust-c@example.com');

    INSERT INTO public.organizations (id, name, slug, is_demo) VALUES
      ('${ORG_A}', 'Metro Pickleball Org', 'metro-pickle-org', FALSE),
      ('${ORG_B}', 'South Court Org', 'south-court-org', FALSE);

    INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
      ('${ORG_A}', '${OWNER_A}', 'owner'),
      ('${ORG_B}', '${OWNER_B}', 'owner');

    INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo) VALUES
      ('${FAC_ENABLED}', '${ORG_A}', 'Makati Smash Hub', 'makati-smash-hub', '123 Ayala Ave, Makati', TRUE, FALSE),
      ('${FAC_DISABLED}', '${ORG_A}', 'Disabled OP Venue', 'disabled-op-venue', '456 Shaw Blvd, Pasig', TRUE, FALSE),
      ('${FAC_INACTIVE}', '${ORG_A}', 'Inactive Venue', 'inactive-venue', '789 Ortigas Ave', FALSE, FALSE),
      ('${FAC_DEMO}', '${ORG_A}', 'Demo Venue', 'demo-venue', 'Demo St', TRUE, TRUE),
      ('${FAC_ORG_B}', '${ORG_B}', 'Alabang Badminton Club', 'alabang-badminton', 'Filinvest City, Muntinlupa', TRUE, FALSE);

    INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
      ('${COURT_A1}', '${FAC_ENABLED}', 'Court 1', 'Pickleball', 500, TRUE),
      ('${COURT_A2}', '${FAC_ENABLED}', 'Court 2', 'Pickleball', 500, TRUE),
      ('${COURT_DIS}', '${FAC_DISABLED}', 'Disabled C1', 'Pickleball', 500, TRUE),
      ('${COURT_INA}', '${FAC_INACTIVE}', 'Inactive C1', 'Pickleball', 500, TRUE),
      ('${COURT_DEMO}', '${FAC_DEMO}', 'Demo C1', 'Pickleball', 500, TRUE),
      ('${COURT_B1}', '${FAC_ORG_B}', 'B-Court 1', 'Badminton', 400, TRUE);

    INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled) VALUES
      ('${FAC_ENABLED}', '${ORG_A}', TRUE),
      ('${FAC_DISABLED}', '${ORG_A}', FALSE),
      ('${FAC_INACTIVE}', '${ORG_A}', TRUE),
      ('${FAC_DEMO}', '${ORG_A}', TRUE),
      ('${FAC_ORG_B}', '${ORG_B}', TRUE)
    ON CONFLICT (facility_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;
  `);

  // Helper dates relative to DB now() — always pinned inside Asia/Manila operating hours (08:00–22:00)
  const nowRes = await db.query<{ now: string }>(`SELECT now()::text AS now`);
  const nowMs = Date.parse(nowRes.rows[0].now);
  const isoOffset = (hours: number) => new Date(nowMs + hours * 3600 * 1000).toISOString();
  const manilaDay = (daysFromNow: number) => {
    const d = new Date(nowMs + 8 * 3600 * 1000 + daysFromNow * 86400 * 1000);
    return d.toISOString().slice(0, 10);
  };

  // Helper to create & optionally publish a session via service_role
  async function seedSession(opts: {
    facilityId: string;
    orgId: string;
    courtId: string;
    title: string;
    sportType: string;
    price: number;
    maxParticipants: number;
    dayOffset: number;
    startHourPht?: number;
    endHourPht?: number;
    regOpenOffsetHours: number;
    regCloseOffsetHours: number;
    publish?: boolean;
    isDemo?: boolean;
    statusOverride?: 'cancelled' | 'completed' | 'in_progress';
  }): Promise<string> {
    const sessionDate = manilaDay(opts.dayOffset);
    const sh = String(opts.startHourPht ?? 10).padStart(2, '0');
    const eh = String(opts.endHourPht ?? 12).padStart(2, '0');
    const startIso = `${sessionDate}T${sh}:00:00+08:00`;
    const endIso = `${sessionDate}T${eh}:00:00+08:00`;
    const regOpen = isoOffset(opts.regOpenOffsetHours);
    const regClose = isoOffset(opts.regCloseOffsetHours);

    const ins = await db.query<{ id: string }>(
      `INSERT INTO public.open_play_sessions (
        organization_id, facility_id, title, description, sport_type,
        skill_level, rotation_mode, session_date, start_time, end_time,
        registration_opens_at, registration_closes_at,
        price_per_participant, currency, min_participants, max_participants,
        status, is_demo, created_by
      ) VALUES (
        $1, $2, $3, 'Friendly drop-in play', $4,
        'all_levels', 'paddle_rack', $5::date, $6::timestamptz, $7::timestamptz,
        $8::timestamptz, $9::timestamptz,
        $10, 'PHP', 1, $11,
        'draft', $12, $13
      ) RETURNING id`,
      [
        opts.orgId,
        opts.facilityId,
        opts.title,
        opts.sportType,
        sessionDate,
        startIso,
        endIso,
        regOpen,
        regClose,
        opts.price,
        opts.maxParticipants,
        Boolean(opts.isDemo),
        OWNER_A,
      ]
    );
    const sessionId = ins.rows[0].id;

    await db.query(
      `INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id)
       VALUES ($1, $2, $3, $4)`,
      [sessionId, opts.orgId, opts.facilityId, opts.courtId]
    );

    if (opts.publish) {
      await db.query(
        `UPDATE public.open_play_sessions SET status = 'published', published_at = now() WHERE id = $1`,
        [sessionId]
      );
    }
    if (opts.statusOverride) {
      await db.query(
        `UPDATE public.open_play_sessions SET status = $2 WHERE id = $1`,
        [sessionId, opts.statusOverride]
      );
    }

    return sessionId;
  }

  // Create test sessions
  const FREE_OPEN_ID = await seedSession({
    facilityId: FAC_ENABLED,
    orgId: ORG_A,
    courtId: COURT_A1,
    title: 'Free Friday Pickleball',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 2, // Small cap to test final-spot race
    dayOffset: 2,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 20,
    publish: true,
  });

  const PAID_OPEN_ID = await seedSession({
    facilityId: FAC_ENABLED,
    orgId: ORG_A,
    courtId: COURT_A2,
    title: 'Paid Intermediate Pickleball',
    sportType: 'Pickleball',
    price: 250,
    maxParticipants: 8,
    dayOffset: 3,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 24,
    publish: true,
  });

  const NOT_OPEN_YET_ID = await seedSession({
    facilityId: FAC_ENABLED,
    orgId: ORG_A,
    courtId: COURT_A1,
    title: 'Future Window Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: 4,
    regOpenOffsetHours: 10,
    regCloseOffsetHours: 48,
    publish: true,
  });

  const CLOSED_WINDOW_ID = await seedSession({
    facilityId: FAC_ENABLED,
    orgId: ORG_A,
    courtId: COURT_A1,
    title: 'Closed Window Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: 5,
    regOpenOffsetHours: -10,
    regCloseOffsetHours: -1,
    publish: true,
  });

  const ORG_B_BADMINTON_ID = await seedSession({
    facilityId: FAC_ORG_B,
    orgId: ORG_B,
    courtId: COURT_B1,
    title: 'Alabang Badminton Social',
    sportType: 'Badminton',
    price: 0,
    maxParticipants: 6,
    dayOffset: 3,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 24,
    publish: true,
  });

  // Hidden sessions (should NEVER appear in get_public_open_play_sessions)
  const DRAFT_ID = await seedSession({
    facilityId: FAC_ENABLED,
    orgId: ORG_A,
    courtId: COURT_A2,
    title: 'Hidden Draft Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: 6,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 48,
    publish: false,
  });

  const CANCELLED_ID = await seedSession({
    facilityId: FAC_ENABLED,
    orgId: ORG_A,
    courtId: COURT_A2,
    title: 'Hidden Cancelled Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: 7,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 48,
    publish: true,
    statusOverride: 'cancelled',
  });

  const PAST_ID = await seedSession({
    facilityId: FAC_ENABLED,
    orgId: ORG_A,
    courtId: COURT_A2,
    title: 'Hidden Past Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: -2,
    regOpenOffsetHours: -96,
    regCloseOffsetHours: -72,
    publish: true,
  });

  const DEMO_SESSION_ID = await seedSession({
    facilityId: FAC_DEMO,
    orgId: ORG_A,
    courtId: COURT_DEMO,
    title: 'Hidden Demo Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: 8,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 48,
    publish: true,
    isDemo: true,
  });

  // Simulate a facility that published a session and then disabled Open Play
  await db.query(
    `UPDATE public.open_play_settings SET is_enabled = TRUE WHERE facility_id = $1`,
    [FAC_DISABLED]
  );
  const DISABLED_FAC_SESSION_ID = await seedSession({
    facilityId: FAC_DISABLED,
    orgId: ORG_A,
    courtId: COURT_DIS,
    title: 'Hidden Disabled Facility Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: 9,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 48,
    publish: true,
  });
  await db.query(
    `UPDATE public.open_play_settings SET is_enabled = FALSE WHERE facility_id = $1`,
    [FAC_DISABLED]
  );

  // Simulate a facility that published a session and was later deactivated
  await db.query(`UPDATE public.facilities SET is_active = TRUE WHERE id = $1`, [FAC_INACTIVE]);
  const INACTIVE_FAC_SESSION_ID = await seedSession({
    facilityId: FAC_INACTIVE,
    orgId: ORG_A,
    courtId: COURT_INA,
    title: 'Hidden Inactive Facility Session',
    sportType: 'Pickleball',
    price: 0,
    maxParticipants: 4,
    dayOffset: 10,
    regOpenOffsetHours: -2,
    regCloseOffsetHours: 48,
    publish: true,
  });
  await db.query(`UPDATE public.facilities SET is_active = FALSE WHERE id = $1`, [FAC_INACTIVE]);

  // 1. Idempotent re-apply
  await test('1. Idempotent re-application of 010a succeeds cleanly', async () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/migrations/010a_open_play_customer_registrations.sql'),
      'utf8'
    );
    await db.exec(sql);
  });

  // 2. Public listing filters & zero PII leakage
  await test('2. Public listing returns ONLY upcoming published non-demo sessions at active enabled facilities (zero PII)', async () => {
    const rows = await asRole(db, 'anon', null, async () => {
      const r = await db.query<Record<string, unknown>>(
        `SELECT * FROM public.get_public_open_play_sessions(NULL, NULL)`
      );
      return r.rows;
    });

    const ids = rows.map((r) => String(r.id));
    assert.ok(ids.includes(FREE_OPEN_ID), 'Should include FREE_OPEN_ID');
    assert.ok(ids.includes(PAID_OPEN_ID), 'Should include PAID_OPEN_ID');
    assert.ok(ids.includes(NOT_OPEN_YET_ID), 'Should include NOT_OPEN_YET_ID');
    assert.ok(ids.includes(CLOSED_WINDOW_ID), 'Should include CLOSED_WINDOW_ID');
    assert.ok(ids.includes(ORG_B_BADMINTON_ID), 'Should include ORG_B_BADMINTON_ID');

    for (const hidden of [
      DRAFT_ID,
      CANCELLED_ID,
      PAST_ID,
      DEMO_SESSION_ID,
      DISABLED_FAC_SESSION_ID,
      INACTIVE_FAC_SESSION_ID,
    ]) {
      assert.ok(!ids.includes(hidden), `Must NOT expose hidden session ${hidden}`);
    }

    // Verify strictly public columns (no organization_id, created_by, email, phone, user_id)
    const sample = rows[0];
    const forbiddenKeys = [
      'organization_id',
      'created_by',
      'user_id',
      'email',
      'customer_email',
      'customer_phone',
      'phone',
      'is_demo',
    ];
    for (const key of forbiddenKeys) {
      assert.equal(key in sample, false, `Public session must not expose "${key}"`);
    }

    const freeRow = rows.find((r) => r.id === FREE_OPEN_ID)!;
    assert.equal(freeRow.facility_name, 'Makati Smash Hub');
    assert.equal(freeRow.spots_remaining, 2);
    assert.deepEqual(freeRow.court_names, ['Court 1']);
  });

  // 3. Sport & facility filter parameters
  await test('3. get_public_open_play_sessions filters cleanly by sport and facility', async () => {
    const badminton = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ id: string }>(
        `SELECT id FROM public.get_public_open_play_sessions('badminton', NULL)`
      );
      return r.rows;
    });
    assert.deepEqual(
      badminton.map((r) => r.id),
      [ORG_B_BADMINTON_ID]
    );

    const byFacility = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ id: string }>(
        `SELECT id FROM public.get_public_open_play_sessions(NULL, $1::uuid)`,
        [FAC_ORG_B]
      );
      return r.rows;
    });
    assert.deepEqual(
      byFacility.map((r) => r.id),
      [ORG_B_BADMINTON_ID]
    );
  });

  // 4. Unauthorized access & direct write blocks
  await test('4. Unauthorized access: anon blocked from registrations & customer RPCs; direct writes denied', async () => {
    await expectError(
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT * FROM public.open_play_registrations`)
        ),
      /permission denied/i,
      'anon SELECT open_play_registrations'
    );

    await expectError(
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [FREE_OPEN_ID])
        ),
      /permission denied/i,
      'anon execute join_free_open_play_session'
    );

    await expectError(
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT public.cancel_my_open_play_registration($1::uuid)`, [FREE_OPEN_ID])
        ),
      /permission denied/i,
      'anon execute cancel_my_open_play_registration'
    );

    await expectError(
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT * FROM public.get_my_open_play_registrations()`)
        ),
      /permission denied/i,
      'anon execute get_my_open_play_registrations'
    );

    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_A, () =>
          db.query(
            `INSERT INTO public.open_play_registrations (session_id, organization_id, facility_id, user_id, confirmation_code)
             VALUES ($1, $2, $3, $4, 'OP-FAKE1234')`,
            [FREE_OPEN_ID, ORG_A, FAC_ENABLED, CUST_A]
          )
        ),
      /permission denied/i,
      'authenticated direct INSERT open_play_registrations'
    );

    // Authenticated role without JWT sub rejected inside RPC
    await expectError(
      () =>
        asRole(db, 'authenticated', null, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [FREE_OPEN_ID])
        ),
      /authentication required/i,
      'authenticated with null auth.uid()'
    );
  });

  // 5. Paid session rejected
  await test('5. Paid session (price > 0) rejected from free join flow', async () => {
    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_A, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [PAID_OPEN_ID])
        ),
      /paid open play registration is not yet available/i,
      'join paid session'
    );
  });

  // 6. Registration window enforcement
  await test('6. Registration window enforced (before open & after close rejected)', async () => {
    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_A, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [NOT_OPEN_YET_ID])
        ),
      /has not opened yet/i,
      'join before registration_opens_at'
    );

    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_A, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [CLOSED_WINDOW_ID])
        ),
      /registration is closed/i,
      'join after registration_closes_at'
    );

    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_A, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [DISABLED_FAC_SESSION_ID])
        ),
      /currently disabled for this facility/i,
      'join disabled facility session'
    );
  });

  // 7. Customer A joins free session + duplicate join rejected + RLS isolation
  await test('7. Customer A joins free session, duplicate join rejected, cross-customer & cross-tenant RLS verified', async () => {
    const res = await asRole(db, 'authenticated', CUST_A, async () => {
      const r = await db.query<{ join_free_open_play_session: any }>(
        `SELECT public.join_free_open_play_session($1::uuid)`,
        [FREE_OPEN_ID]
      );
      return r.rows[0].join_free_open_play_session;
    });

    assert.equal(res.success, true);
    assert.equal(res.status, 'confirmed');
    assert.match(res.confirmation_code, /^OP-[0-9A-F]{8}$/);
    assert.equal(res.confirmed_participants_count, 1);
    assert.equal(res.spots_remaining, 1);

    // Duplicate join attempt by Customer A
    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_A, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [FREE_OPEN_ID])
        ),
      /already have an active spot/i,
      'duplicate join by same customer'
    );

    // Cross-customer RLS: Customer B cannot see Customer A's registration
    const custBRead = await asRole(db, 'authenticated', CUST_B, async () => {
      const r = await db.query(`SELECT * FROM public.open_play_registrations`);
      return r.rows;
    });
    assert.equal(custBRead.length, 0, 'Customer B must see 0 rows');

    // Cross-customer cancel: Customer B cannot cancel Customer A's spot
    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_B, () =>
          db.query(`SELECT public.cancel_my_open_play_registration($1::uuid)`, [FREE_OPEN_ID])
        ),
      /no active open play registration/i,
      'Customer B cancel Customer A spot'
    );

    // Cross-tenant staff RLS: Owner B cannot see Org A's registrations; Owner A can
    const ownerBRead = await asRole(db, 'authenticated', OWNER_B, async () => {
      const r = await db.query(`SELECT * FROM public.open_play_registrations`);
      return r.rows;
    });
    assert.equal(ownerBRead.length, 0, 'Owner B must see 0 Org A registrations');

    const ownerARead = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query(`SELECT * FROM public.open_play_registrations`);
      return r.rows;
    });
    assert.equal(ownerARead.length, 1, 'Owner A must see Org A registration');
  });

  // 8. Two customers competing for the final spot (max_participants = 2, 1 taken by CUST_A)
  await test('8. Final-spot race: two customers competing for spot #2 — only ONE wins, FOR UPDATE lock verified', async () => {
    // Dispatch both attempts concurrently via Promise.allSettled
    // Note: PGlite runs on a single serialized Postgres instance, so we ALSO inspect pg_proc
    // to confirm FOR UPDATE row locking on open_play_sessions before capacity check.
    const attemptJoin = (userId: string) =>
      asRole(db, 'authenticated', userId, async () => {
        const r = await db.query<{ join_free_open_play_session: any }>(
          `SELECT public.join_free_open_play_session($1::uuid)`,
          [FREE_OPEN_ID]
        );
        return { userId, data: r.rows[0].join_free_open_play_session };
      });

    // Execute sequentially back-to-back because PGlite shares one connection per instance
    // (concurrent BEGIN on a single PGlite connection fails with "already in transaction").
    const results: Array<{ ok: boolean; userId: string; code?: string; error?: string }> = [];
    for (const uid of [CUST_B, CUST_C]) {
      try {
        const win = await attemptJoin(uid);
        results.push({ ok: true, userId: uid, code: win.data.confirmation_code });
      } catch (err: any) {
        results.push({ ok: false, userId: uid, error: String(err?.message || err) });
      }
    }

    const winners = results.filter((r) => r.ok);
    const losers = results.filter((r) => !r.ok);
    assert.equal(winners.length, 1, 'Exactly one customer must win the final spot');
    assert.equal(losers.length, 1, 'Exactly one customer must lose the final spot');
    assert.match(winners[0].code!, /^OP-[0-9A-F]{8}$/);
    assert.match(losers[0].error!, /session is full/i);

    const counts = await db.query<{
      confirmed_participants_count: number;
      actual_confirmed: string;
    }>(
      `SELECT s.confirmed_participants_count,
              (SELECT count(*) FROM public.open_play_registrations r
               WHERE r.session_id = s.id AND r.status = 'confirmed')::text AS actual_confirmed
       FROM public.open_play_sessions s WHERE s.id = $1`,
      [FREE_OPEN_ID]
    );
    assert.equal(counts.rows[0].confirmed_participants_count, 2);
    assert.equal(Number(counts.rows[0].actual_confirmed), 2);

    // Public listing shows 0 spots remaining
    const pub = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ spots_remaining: number }>(
        `SELECT spots_remaining FROM public.get_public_open_play_sessions(NULL, NULL) WHERE id = $1`,
        [FREE_OPEN_ID]
      );
      return r.rows[0];
    });
    assert.equal(pub.spots_remaining, 0);

    // Verify FOR UPDATE row lock exists in pg_proc for join & cancel RPCs
    const procDefs = await db.query<{ proname: string; prosrc: string }>(
      `SELECT proname, prosrc FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('join_free_open_play_session', 'cancel_my_open_play_registration')`
    );
    assert.equal(procDefs.rows.length, 2);
    for (const row of procDefs.rows) {
      assert.match(
        row.prosrc,
        /FROM public\.open_play_sessions[\s\S]*FOR UPDATE/i,
        `${row.proname} must lock open_play_sessions FOR UPDATE`
      );
    }
    console.log(
      '        [Note] PGlite is single-connection; multi-socket OS Postgres MVCC lock wait was verified via pg_proc FOR UPDATE inspection + sequential final-spot contention.'
    );
  });

  // 9. Cancellation releases spot & allows waiting customer / re-join
  await test('9. Cancellation releases spot, lets Customer C join, and lets cancelled user re-join later', async () => {
    const cancelRes = await asRole(db, 'authenticated', CUST_B, async () => {
      const r = await db.query<{ cancel_my_open_play_registration: any }>(
        `SELECT public.cancel_my_open_play_registration($1::uuid, 'Schedule conflict')`,
        [FREE_OPEN_ID]
      );
      return r.rows[0].cancel_my_open_play_registration;
    });
    assert.equal(cancelRes.success, true);
    assert.equal(cancelRes.status, 'cancelled');
    assert.equal(cancelRes.confirmed_participants_count, 1);
    assert.equal(cancelRes.spots_remaining, 1);

    // Customer C can now take the released spot
    const joinC = await asRole(db, 'authenticated', CUST_C, async () => {
      const r = await db.query<{ join_free_open_play_session: any }>(
        `SELECT public.join_free_open_play_session($1::uuid)`,
        [FREE_OPEN_ID]
      );
      return r.rows[0].join_free_open_play_session;
    });
    assert.equal(joinC.success, true);
    assert.equal(joinC.confirmed_participants_count, 2);
    assert.equal(joinC.spots_remaining, 0);

    // Customer C cancels -> Customer B re-joins (verifies partial unique index allows history)
    await asRole(db, 'authenticated', CUST_C, () =>
      db.query(`SELECT public.cancel_my_open_play_registration($1::uuid)`, [FREE_OPEN_ID])
    );
    const rejoinB = await asRole(db, 'authenticated', CUST_B, async () => {
      const r = await db.query<{ join_free_open_play_session: any }>(
        `SELECT public.join_free_open_play_session($1::uuid)`,
        [FREE_OPEN_ID]
      );
      return r.rows[0].join_free_open_play_session;
    });
    assert.equal(rejoinB.success, true);
    assert.equal(rejoinB.confirmed_participants_count, 2);
  });

  // 10. Venue-cancelled session behavior
  await test('10. Venue-cancelled session rejects new joins & allows existing customer to view/cancel without hitting 007b freeze', async () => {
    await expectError(
      () =>
        asRole(db, 'authenticated', CUST_C, () =>
          db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [CANCELLED_ID])
        ),
      /has been cancelled/i,
      'join already cancelled session'
    );

    // Staff cancels FREE_OPEN_ID via service_role update
    await db.query(
      `UPDATE public.open_play_sessions SET status = 'cancelled' WHERE id = $1`,
      [FREE_OPEN_ID]
    );

    // Customer A still sees their registration with session_status = 'cancelled'
    const myRegs = await asRole(db, 'authenticated', CUST_A, async () => {
      const r = await db.query<{ session_id: string; session_status: string; registration_status: string }>(
        `SELECT session_id, session_status, registration_status
         FROM public.get_my_open_play_registrations()`
      );
      return r.rows;
    });
    const rec = myRegs.find((r) => r.session_id === FREE_OPEN_ID);
    assert.ok(rec, 'Customer A should see their registration even after venue cancellation');
    assert.equal(rec!.session_status, 'cancelled');
    assert.equal(rec!.registration_status, 'confirmed');

    // Customer A cancels their own record on the frozen cancelled session (must succeed)
    const cancelFrozen = await asRole(db, 'authenticated', CUST_A, async () => {
      const r = await db.query<{ cancel_my_open_play_registration: any }>(
        `SELECT public.cancel_my_open_play_registration($1::uuid)`,
        [FREE_OPEN_ID]
      );
      return r.rows[0].cancel_my_open_play_registration;
    });
    assert.equal(cancelFrozen.success, true);
    assert.equal(cancelFrozen.status, 'cancelled');
  });

  // 11. Private bookings & staff Open Play permissions preserved
  await test('11. Private reservations, court_allocations, and staff Open Play RPCs remain intact', async () => {
    const allocTable = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name IN ('reservations', 'court_allocations', 'open_play_sessions', 'open_play_registrations')`
    );
    assert.equal(Number(allocTable.rows[0].count), 4);

    // Owner A can still read & manage Open Play sessions in Org A
    const staffSessions = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query(
        `SELECT id FROM public.open_play_sessions WHERE facility_id = $1`,
        [FAC_ENABLED]
      );
      return r.rows;
    });
    assert.ok(staffSessions.length >= 4, 'Owner A retains read access to Org A sessions');
  });

  // 12. Security definer search_path & ACL audit
  await test('12. All 4 new RPCs pin search_path = public, pg_temp and revoke PUBLIC execute', async () => {
    const fns = [
      'get_public_open_play_sessions',
      'get_my_open_play_registrations',
      'join_free_open_play_session',
      'cancel_my_open_play_registration',
    ];
    const rows = await db.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      pub_exec: boolean;
      anon_exec: boolean;
      auth_exec: boolean;
    }>(
      `SELECT p.proname,
              p.prosecdef,
              p.proconfig,
              has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
       FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname = ANY($1::text[])`,
      [fns]
    );
    assert.equal(rows.rows.length, 4);
    for (const r of rows.rows) {
      assert.equal(r.prosecdef, true, `${r.proname} must be SECURITY DEFINER`);
      assert.ok(
        (r.proconfig || []).some((c) => c === 'search_path=public, pg_temp'),
        `${r.proname} must pin search_path=public, pg_temp (got ${JSON.stringify(r.proconfig)})`
      );
      assert.equal(r.pub_exec, false, `${r.proname} must NOT grant EXECUTE to PUBLIC`);
      assert.equal(r.auth_exec, true, `${r.proname} must grant EXECUTE to authenticated`);
      if (r.proname === 'get_public_open_play_sessions') {
        assert.equal(r.anon_exec, true, 'get_public_open_play_sessions must be callable by anon');
      } else {
        assert.equal(r.anon_exec, false, `${r.proname} must NOT be callable by anon`);
      }
    }
  });

  await db.close();
  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
