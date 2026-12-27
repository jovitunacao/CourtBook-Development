// ==============================================================================
// LockACourt — Migration 019 Validation Gate (PGlite)
// Tests migrations 001–019 together (including 017_booking_discount_settlement,
// reserving 018 for the pending audit fix, and running 019 Rebook).
// Validates:
//   - Server-side default-disabled Rebook policy
//   - Direct booking transfers & external P2P resale listings
//   - QR rotation, old-token invalidation, manual reference-code blocking
//   - Former-holder pass masking in get_my_player_bookings()
//   - Completion-time revalidation (policy toggle, cutoff, markup cap, payment)
//   - HitPay payment & financial ledger immutability + 017 coexistence
//   - Tenant isolation, RBAC, auto-cancel triggers, and append-only audit trail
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

const MIGRATIONS_DIR = path.join(ROOT_DIR, 'supabase/migrations');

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
  '008a_financial_infrastructure_recovery.sql',
  '008b_service_role_payment_status_permissions.sql',
  '009a_booking_recovery_qr_pass_and_checkin.sql',
  '009b_hitpay_payment_reliability_and_reconciliation.sql',
  '010a_open_play_customer_registrations.sql',
  '010b_open_play_paid_registrations.sql',
  '011_player_accounts_profiles_and_rebook_readiness.sql',
  '012_clubs_memberships_tiers_benefits_and_announcements.sql',
  '013_smart_open_play_matchmaking_attendance_and_stats.sql',
  '014_clubs_discovery_slugs_media_and_lifecycle.sql',
  '015_club_membership_applications_consent_and_notifications.sql',
  '016_facility_landing_pages_and_media.sql',
  '017_booking_discount_settlement.sql',
];

function resolveMigrationOrder(diskFiles: string[]): string[] {
  const m018Files = diskFiles
    .filter((f) => /^018.*\.sql$/i.test(f))
    .sort((a, b) => a.localeCompare(b));
  return [
    ...BASE_MIGRATIONS,
    ...m018Files,
    '019_lockacourt_rebook_transfers_and_resale.sql',
  ];
}

async function createDb(): Promise<PGlite> {
  const db = new PGlite({
    extensions: { uuid_ossp, pgcrypto, btree_gist },
  });

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE EXTENSION IF NOT EXISTS "pgcrypto" SCHEMA extensions;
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

  const diskFiles = fs.readdirSync(MIGRATIONS_DIR);
  const migrationsToRun = resolveMigrationOrder(diskFiles);
  const found018 = migrationsToRun.filter((f) => /^018/i.test(f));
  console.log(
    found018.length > 0
      ? `  Detected migration 018 file(s): ${found018.join(', ')}`
      : '  No migration 018 file present yet (slot reserved); continuing 017 -> 019.'
  );

  for (const file of migrationsToRun) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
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
    const res = await fn();
    await db.exec('COMMIT');
    return res;
  } catch (err) {
    try {
      await db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

async function expectError(label: string, fn: () => Promise<unknown>, pattern: RegExp) {
  let caught: Error | null = null;
  try {
    await fn();
  } catch (err) {
    caught = err as Error;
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

async function createSettledBookingWithPass(
  db: PGlite,
  opts: {
    key: string;
    facilityId: string;
    courtId: string;
    day: string;
    hour: number;
    ownerUserId: string;
    email: string;
    phone: string;
    name: string;
  }
) {
  const co = await asRole(db, 'service_role', null, async () => {
    const r = await db.query<{
      res: { reservation_id: string; payment_id: string; reference_code: string };
    }>(
      `SELECT public.create_booking_checkout_session($1, $2, $3, $4, $5, $6, $7::date, $8::timestamptz, 60, 'hitpay') AS res`,
      [
        `idemp_019_gate_${opts.key}`,
        opts.facilityId,
        opts.courtId,
        opts.name,
        opts.phone,
        opts.email,
        opts.day,
        manilaTs(opts.day, opts.hour),
      ]
    );
    const d = r.rows[0].res;
    await db.query(
      `UPDATE public.reservations SET user_id = $1 WHERE id = $2`,
      [opts.ownerUserId, d.reservation_id]
    );
    await db.query(
      `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', $3, $4, $5)`,
      [
        d.payment_id,
        d.reservation_id,
        `hp_req_019_${opts.key}`,
        `https://sandbox.hit-pay.com/pay/${opts.key}`,
        `idemp_bind_019_gate_${opts.key}`,
      ]
    );
    return d;
  });

  const expectedAmt = Number(
    (
      await db.query<{ expected_amount: string }>(
        `SELECT expected_amount::text FROM public.payments WHERE id = $1`,
        [co.payment_id]
      )
    ).rows[0].expected_amount
  );

  const payload = JSON.stringify({
    event_type: 'payment_request.completed',
    data: {
      id: `hp_req_019_${opts.key}`,
      payment_id: `chg_019_${opts.key}`,
      amount: expectedAmt.toFixed(2),
      currency: 'PHP',
      status: 'completed',
      reference_number: co.reference_code,
    },
  });

  const passToken = await asRole(db, 'service_role', null, async () => {
    const wh = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (
         provider_name, provider_event_id, event_type,
         signature_verification_status, signature_header, payload_hash,
         processing_state, payload
       ) VALUES ('hitpay', $1, 'payment_request.completed', 'verified', 'sig', $2, 'pending', $3::jsonb)
       RETURNING id`,
      [
        `evt_019_${opts.key}`,
        crypto.createHash('sha256').update(payload).digest('hex'),
        payload,
      ]
    );

    const proc = await db.query<{ res: { outcome: string } }>(
      `SELECT public.process_verified_payment_event(
         $1, 'hitpay', $2, $3, $4, $8::numeric, 'PHP', $5,
         jsonb_build_object(
           'gateway_reverified', true,
           'hitpay_request_status', 'completed',
           'hitpay_verified_amount', $8::numeric,
           'hitpay_verified_payment_id', $7::text,
           'reference_number', $6::text
         )
       ) AS res`,
      [
        wh.rows[0].id,
        `evt_019_${opts.key}`,
        `chg_019_${opts.key}`,
        `hp_req_019_${opts.key}`,
        `wh_proc_019_gate_${opts.key}`,
        co.reference_code,
        `chg_019_${opts.key}`,
        expectedAmt,
      ]
    );
    assert.equal(proc.rows[0].res.outcome, 'confirmed_and_settled');

    const issued = await db.query<{ res: { pass_token: string; success: boolean } }>(
      `SELECT public.issue_booking_pass_for_reservation($1) AS res`,
      [co.reservation_id]
    );
    assert.equal(issued.rows[0].res.success, true);
    return issued.rows[0].res.pass_token;
  });

  return { ...co, passToken };
}

async function run() {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`  PASS ${passed}: ${name}`);
  };

  console.log('Running Migration 019 (Migrations 001–019 + LockACourt Rebook) Validation Gate...');

  // Verify old 017 Rebook file is removed and gate accommodates optional migration 018.
  const filesOnDisk = fs.readdirSync(MIGRATIONS_DIR);
  assert.equal(
    filesOnDisk.some((f) => f.startsWith('017_lockacourt_rebook')),
    false,
    'Old 017 Rebook migration file must not exist'
  );
  assert.equal(
    filesOnDisk.includes('017_booking_discount_settlement.sql'),
    true,
    '017_booking_discount_settlement.sql must remain intact'
  );
  assert.equal(
    filesOnDisk.includes('019_lockacourt_rebook_transfers_and_resale.sql'),
    true,
    '019_lockacourt_rebook_transfers_and_resale.sql must exist'
  );
  // Confirm resolver places any 018_*.sql strictly between 017 and 019.
  const simWith018 = resolveMigrationOrder([
    ...filesOnDisk,
    '018_pending_audit_fix.sql',
    '018b_followup_audit_fix.sql',
  ]);
  const idx017 = simWith018.indexOf('017_booking_discount_settlement.sql');
  const idx018a = simWith018.indexOf('018_pending_audit_fix.sql');
  const idx018b = simWith018.indexOf('018b_followup_audit_fix.sql');
  const idx019 = simWith018.indexOf('019_lockacourt_rebook_transfers_and_resale.sql');
  assert.ok(idx017 < idx018a && idx018a < idx018b && idx018b < idx019);

  const db = await createDb();

  // Seed users
  const ownerA = crypto.randomUUID();
  const staffA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  const seller = crypto.randomUUID();
  const buyer = crypto.randomUUID();
  const stranger = crypto.randomUUID();

  await db.query(
    `INSERT INTO auth.users (id, email) VALUES
      ($1, 'ownera@lockacourt.test'),
      ($2, 'staffa@lockacourt.test'),
      ($3, 'ownerb@lockacourt.test'),
      ($4, 'seller@lockacourt.test'),
      ($5, 'buyer@lockacourt.test'),
      ($6, 'stranger@lockacourt.test')`,
    [ownerA, staffA, ownerB, seller, buyer, stranger]
  );

  await db.query(
    `INSERT INTO public.player_profiles (user_id, display_name, full_name, profile_visibility)
     VALUES
       ($1, 'Marco P.', 'Marco PrivateFull', 'public'),
       ($2, 'Elena R.', 'Elena PrivateFull', 'public'),
       ($3, 'Sam T.', 'Sam PrivateFull', 'public')`,
    [seller, buyer, stranger]
  );

  const orgA = await asRole(db, 'authenticated', ownerA, async () => {
    const r = await db.query<{ id: string }>(
      `SELECT public.create_organization_with_owner('Org Alpha', 'org-alpha-019', 'alpha@lockacourt.test', false) AS id`
    );
    return r.rows[0].id;
  });
  const orgB = await asRole(db, 'authenticated', ownerB, async () => {
    const r = await db.query<{ id: string }>(
      `SELECT public.create_organization_with_owner('Org Beta', 'org-beta-019', 'beta@lockacourt.test', false) AS id`
    );
    return r.rows[0].id;
  });

  await db.query(
    `INSERT INTO public.organization_members (organization_id, user_id, role)
     VALUES ($1, $2, 'staff')`,
    [orgA, staffA]
  );

  const facA = (
    await db.query<{ id: string }>(
      `INSERT INTO public.facilities (organization_id, name, slug, address, currency, default_hourly_rate, is_active, is_demo)
       VALUES ($1, 'Alpha Court Club', 'alpha-club-019', 'Makati City', '₱', 1000.00, true, false)
       RETURNING id`,
      [orgA]
    )
  ).rows[0].id;
  const courtA = (
    await db.query<{ id: string }>(
      `INSERT INTO public.courts (facility_id, name, sport_type, hourly_rate, is_enabled)
       VALUES ($1, 'Court 1', 'Pickleball', 1000.00, true)
       RETURNING id`,
      [facA]
    )
  ).rows[0].id;

  const facB = (
    await db.query<{ id: string }>(
      `INSERT INTO public.facilities (organization_id, name, slug, address, currency, default_hourly_rate, is_active, is_demo)
       VALUES ($1, 'Beta Court Club', 'beta-club-019', 'BGC Taguig', '₱', 1000.00, true, false)
       RETURNING id`,
      [orgB]
    )
  ).rows[0].id;
  const courtB = (
    await db.query<{ id: string }>(
      `INSERT INTO public.courts (facility_id, name, sport_type, hourly_rate, is_enabled)
       VALUES ($1, 'Court B1', 'Tennis', 1000.00, true)
       RETURNING id`,
      [facB]
    )
  ).rows[0].id;

  const facDemo = (
    await db.query<{ id: string }>(
      `INSERT INTO public.facilities (organization_id, name, slug, address, currency, default_hourly_rate, is_active, is_demo)
       VALUES ($1, 'Demo Court Club', 'demo-club-019', 'Demo City', '₱', 1000.00, true, true)
       RETURNING id`,
      [orgA]
    )
  ).rows[0].id;
  const courtDemo = (
    await db.query<{ id: string }>(
      `INSERT INTO public.courts (facility_id, name, sport_type, hourly_rate, is_enabled)
       VALUES ($1, 'Demo Court', 'Pickleball', 1000.00, true)
       RETURNING id`,
      [facDemo]
    )
  ).rows[0].id;

  const dayResale = shiftDay(3);
  const dayGift = shiftDay(4);
  const dayPaidXfer = shiftDay(5);
  const dayCancel = shiftDay(6);
  const dayRefund = shiftDay(7);
  const dayDemo = shiftDay(8);
  const dayReval = shiftDay(2);
  const dayRevalPay = shiftDay(11);
  const dayCutoff = shiftDay(0);

  const bResale = await createSettledBookingWithPass(db, {
    key: 'resale',
    facilityId: facA,
    courtId: courtA,
    day: dayResale,
    hour: 10,
    ownerUserId: seller,
    email: 'seller@lockacourt.test',
    phone: '09171111111',
    name: 'Marco PrivateFull',
  });

  const bGift = await createSettledBookingWithPass(db, {
    key: 'gift',
    facilityId: facA,
    courtId: courtA,
    day: dayGift,
    hour: 12,
    ownerUserId: seller,
    email: 'seller@lockacourt.test',
    phone: '09171111111',
    name: 'Marco PrivateFull',
  });

  const bPaidXfer = await createSettledBookingWithPass(db, {
    key: 'paidxfer',
    facilityId: facA,
    courtId: courtA,
    day: dayPaidXfer,
    hour: 14,
    ownerUserId: seller,
    email: 'seller@lockacourt.test',
    phone: '09171111111',
    name: 'Marco PrivateFull',
  });

  const bCancel = await createSettledBookingWithPass(db, {
    key: 'cancel',
    facilityId: facA,
    courtId: courtA,
    day: dayCancel,
    hour: 16,
    ownerUserId: seller,
    email: 'seller@lockacourt.test',
    phone: '09171111111',
    name: 'Marco PrivateFull',
  });

  const bRefund = await createSettledBookingWithPass(db, {
    key: 'refund',
    facilityId: facA,
    courtId: courtA,
    day: dayRefund,
    hour: 18,
    ownerUserId: seller,
    email: 'seller@lockacourt.test',
    phone: '09171111111',
    name: 'Marco PrivateFull',
  });

  const bReval = await createSettledBookingWithPass(db, {
    key: 'reval',
    facilityId: facA,
    courtId: courtA,
    day: dayReval,
    hour: 10,
    ownerUserId: seller,
    email: 'seller@lockacourt.test',
    phone: '09171111111',
    name: 'Marco PrivateFull',
  });

  const bRevalPay = await createSettledBookingWithPass(db, {
    key: 'revalpay',
    facilityId: facA,
    courtId: courtA,
    day: dayRevalPay,
    hour: 12,
    ownerUserId: seller,
    email: 'seller@lockacourt.test',
    phone: '09171111111',
    name: 'Marco PrivateFull',
  });

  const unpaidResId = (
    await db.query<{ id: string }>(
      `INSERT INTO public.reservations (
         facility_id, court_id, user_id, customer_name, customer_phone, customer_email,
         booking_date, start_time, end_time, time_slot_label, duration_minutes, price, status, reference_code
       ) VALUES (
         $1, $2, $3, 'Marco', '09171111111', 'seller@lockacourt.test',
         $4::date, $5::timestamptz, $6::timestamptz, '10:00 AM - 11:00 AM', 60, 1000.00, 'confirmed', 'LAC-UNPAID-019'
       ) RETURNING id`,
      [facA, courtA, seller, shiftDay(9), manilaTs(shiftDay(9), 10), manilaTs(shiftDay(9), 11)]
    )
  ).rows[0].id;

  const demoResId = (
    await db.query<{ id: string }>(
      `INSERT INTO public.reservations (
         facility_id, court_id, user_id, customer_name, customer_phone, customer_email,
         booking_date, start_time, end_time, time_slot_label, duration_minutes, price, status, reference_code
       ) VALUES (
         $1, $2, $3, 'Marco', '09171111111', 'seller@lockacourt.test',
         $4::date, $5::timestamptz, $6::timestamptz, '10:00 AM - 11:00 AM', 60, 1000.00, 'confirmed', 'LAC-DEMO-019'
       ) RETURNING id`,
      [facDemo, courtDemo, seller, dayDemo, manilaTs(dayDemo, 10), manilaTs(dayDemo, 11)]
    )
  ).rows[0].id;

  const cutoffResId = (
    await db.query<{ id: string }>(
      `INSERT INTO public.reservations (
         facility_id, court_id, user_id, customer_name, customer_phone, customer_email,
         booking_date, start_time, end_time, time_slot_label, duration_minutes, price, status, reference_code
       ) VALUES (
         $1, $2, $3, 'Marco', '09171111111', 'seller@lockacourt.test',
         $4::date, now() + interval '30 minutes', now() + interval '90 minutes', 'Soon', 60, 1000.00, 'confirmed', 'LAC-SOON-019'
       ) RETURNING id`,
      [facA, courtA, seller, dayCutoff]
    )
  ).rows[0].id;

  await check('Migration 017 discount settlement coexists cleanly with 019', async () => {
    const tbl = await db.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name = 'booking_discount_settlement_facilities'
       ) AS exists`
    );
    assert.equal(tbl.rows[0].exists, true);
    const cnt = await db.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM public.booking_discount_settlement_facilities`
    );
    assert.equal(Number(cnt.rows[0].c), 0);
  });

  await check('Server-side Rebook defaults to DISABLED until owner explicitly opts in', async () => {
    const defaultPolicy = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{
        res: { rebook_enabled: boolean; transfers_enabled: boolean; resale_enabled: boolean };
      }>(`SELECT public.get_facility_rebook_policy($1) AS res`, [facA])
    );
    assert.equal(defaultPolicy.rows[0].res.rebook_enabled, false);
    assert.equal(defaultPolicy.rows[0].res.transfers_enabled, false);
    assert.equal(defaultPolicy.rows[0].res.resale_enabled, false);

    const states = await asRole(db, 'authenticated', seller, () =>
      db.query<{
        reservation_id: string;
        rebook_enabled: boolean;
        transfers_enabled: boolean;
        resale_enabled: boolean;
      }>(`SELECT reservation_id, rebook_enabled, transfers_enabled, resale_enabled FROM public.get_my_rebook_booking_states()`)
    );
    const s = states.rows.find((r) => r.reservation_id === bResale.reservation_id);
    assert.ok(s);
    assert.equal(s.rebook_enabled, false);
    assert.equal(s.transfers_enabled, false);
    assert.equal(s.resale_enabled, false);

    await expectError(
      'resale blocked when disabled by default',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_rebook_listing($1, 900, 'GCash')`, [bResale.reservation_id])
        ),
      /disabled LockACourt Rebook/i
    );
    await expectError(
      'direct transfer blocked when disabled by default',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_direct_rebook_transfer($1, NULL, 0)`, [bGift.reservation_id])
        ),
      /disabled LockACourt Rebook/i
    );

    // Owner A explicitly enables Rebook (0% markup cap, 120-min cutoff, verified payment required)
    const enabled = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{
        res: { rebook_enabled: boolean; transfers_enabled: boolean; resale_enabled: boolean };
      }>(
        `SELECT public.upsert_facility_rebook_policy($1, true, true, true, 120, 0, false, true) AS res`,
        [facA]
      )
    );
    assert.equal(enabled.rows[0].res.rebook_enabled, true);
    assert.equal(enabled.rows[0].res.transfers_enabled, true);
    assert.equal(enabled.rows[0].res.resale_enabled, true);
  });

  let resaleListingId = '';
  let resalePaymentBefore: Record<string, unknown> = {};
  let resaleLedgerCountBefore = 0;

  await check('Snapshot original payment & ledger rows before resale', async () => {
    const pay = await db.query(
      `SELECT id, status, expected_amount, captured_amount, provider_payment_id FROM public.payments WHERE reservation_id = $1`,
      [bResale.reservation_id]
    );
    resalePaymentBefore = pay.rows[0] as Record<string, unknown>;
    const ft = await db.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM public.financial_transactions WHERE reference_id = $1`,
      [bResale.reservation_id]
    );
    resaleLedgerCountBefore = Number(ft.rows[0].c);
    assert.ok(resaleLedgerCountBefore >= 1);
  });

  await check('Reject ineligible bookings (unpaid, demo, past cutoff, non-owner)', async () => {
    await expectError(
      'unverified payment',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_rebook_listing($1, 900, 'GCash')`, [unpaidResId])
        ),
      /verified captured payment/i
    );
    await expectError(
      'demo venue',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_rebook_listing($1, 900, 'GCash')`, [demoResId])
        ),
      /non-demo/i
    );
    await expectError(
      'past cutoff',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_rebook_listing($1, 900, 'GCash')`, [cutoffResId])
        ),
      /cutoff window/i
    );
    await expectError(
      'non-owner listing',
      () =>
        asRole(db, 'authenticated', stranger, () =>
          db.query(`SELECT public.create_rebook_listing($1, 900, 'GCash')`, [bResale.reservation_id])
        ),
      /current booking holder/i
    );
  });

  await check('Enforce default 0% face-value markup cap & create valid resale listing', async () => {
    await expectError(
      'above face value',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_rebook_listing($1, 1500, 'GCash')`, [bResale.reservation_id])
        ),
      /exceeds the venue limit/i
    );

    const created = await asRole(db, 'authenticated', seller, () =>
      db.query<{ res: { listing_id: string; status: string } }>(
        `SELECT public.create_rebook_listing(
           $1, 900.00, 'GCash', 'Send to GCash 0917-SECRET-1234', 'Schedule conflict'
         ) AS res`,
        [bResale.reservation_id]
      )
    );
    resaleListingId = created.rows[0].res.listing_id;
    assert.equal(created.rows[0].res.status, 'active');

    await expectError(
      'duplicate open listing',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_rebook_listing($1, 800, 'GCash')`, [bResale.reservation_id])
        ),
      /already has an active resale listing/i
    );
  });

  await check('Public browse leaks ZERO PII, reference codes, reservation IDs, or payment notes', async () => {
    const anonBrowse = await asRole(db, 'anon', null, () =>
      db.query<Record<string, unknown>>(`SELECT * FROM public.browse_rebook_listings('Pickleball', 'Alpha', NULL)`)
    );
    assert.equal(anonBrowse.rows.length, 1);
    const row = anonBrowse.rows[0];
    assert.equal(row.listing_id, resaleListingId);
    assert.equal(row.seller_display_name, 'Marco P.');
    assert.equal('external_payment_note' in row, false);
    assert.equal('reservation_id' in row, false);
    assert.equal('reference_code' in row, false);
    assert.equal('seller_user_id' in row, false);
    assert.equal(JSON.stringify(row).includes('SECRET-1234'), false);
    assert.equal(JSON.stringify(row).includes('PrivateFull'), false);
    assert.equal(JSON.stringify(row).includes(bResale.reference_code), false);
  });

  await check('Self-claim blocked; claim → release → reject → re-claim lifecycle works', async () => {
    await expectError(
      'self-claim',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.claim_rebook_listing($1)`, [resaleListingId])
        ),
      /own resale listing/i
    );

    const claim1 = await asRole(db, 'authenticated', buyer, () =>
      db.query<{ res: { status: string; external_payment_note: string } }>(
        `SELECT public.claim_rebook_listing($1) AS res`,
        [resaleListingId]
      )
    );
    assert.equal(claim1.rows[0].res.status, 'claimed_awaiting_payment');
    assert.equal(claim1.rows[0].res.external_payment_note, 'Send to GCash 0917-SECRET-1234');

    await expectError(
      'stranger payment sent',
      () =>
        asRole(db, 'authenticated', stranger, () =>
          db.query(`SELECT public.mark_rebook_listing_payment_sent($1, 'REF123')`, [resaleListingId])
        ),
      /claiming buyer/i
    );

    const rel = await asRole(db, 'authenticated', buyer, () =>
      db.query<{ res: { status: string } }>(
        `SELECT public.release_rebook_listing_claim($1, 'Changed mind') AS res`,
        [resaleListingId]
      )
    );
    assert.equal(rel.rows[0].res.status, 'active');

    await asRole(db, 'authenticated', stranger, () =>
      db.query(`SELECT public.claim_rebook_listing($1)`, [resaleListingId])
    );
    const rej = await asRole(db, 'authenticated', seller, () =>
      db.query<{ res: { status: string } }>(
        `SELECT public.reject_rebook_listing_claim($1, 'No reply') AS res`,
        [resaleListingId]
      )
    );
    assert.equal(rej.rows[0].res.status, 'active');

    await asRole(db, 'authenticated', buyer, () =>
      db.query(`SELECT public.claim_rebook_listing($1)`, [resaleListingId])
    );
    const sent = await asRole(db, 'authenticated', buyer, () =>
      db.query<{ res: { status: string } }>(
        `SELECT public.mark_rebook_listing_payment_sent($1, 'GCASH-99887766') AS res`,
        [resaleListingId]
      )
    );
    assert.equal(sent.rows[0].res.status, 'payment_marked_sent');
  });

  let rotatedBuyerToken = '';

  await check('Seller confirms → entitlement moves, QR rotates, old QR & manual ref BOTH fail check-in', async () => {
    const confirmed = await asRole(db, 'authenticated', seller, () =>
      db.query<{ res: { status: string; transfer: { qr_rotated: boolean } } }>(
        `SELECT public.confirm_rebook_listing_payment($1) AS res`,
        [resaleListingId]
      )
    );
    assert.equal(confirmed.rows[0].res.status, 'completed');
    assert.equal(confirmed.rows[0].res.transfer.qr_rotated, true);

    const resRow = (
      await db.query<{ user_id: string; entitlement_user_id: string; price: string }>(
        `SELECT user_id, entitlement_user_id, price::text FROM public.reservations WHERE id = $1`,
        [bResale.reservation_id]
      )
    ).rows[0];
    assert.equal(resRow.user_id, seller);
    assert.equal(resRow.entitlement_user_id, buyer);
    assert.equal(Number(resRow.price), Number(resalePaymentBefore.expected_amount));

    // Seller MUST NOT see rotated QR pass
    const sellerBookings = await asRole(db, 'authenticated', seller, () =>
      db.query<{ reservation_id: string; qr_pass_token: string | null; pass_status: string }>(
        `SELECT reservation_id, qr_pass_token, pass_status FROM public.get_my_player_bookings()`
      )
    );
    const sellerItem = sellerBookings.rows.find((r) => r.reservation_id === bResale.reservation_id);
    assert.ok(sellerItem);
    assert.equal(sellerItem.qr_pass_token, null);
    assert.equal(sellerItem.pass_status, 'transferred');

    // Buyer receives fresh LCQ1_ token
    const buyerBookings = await asRole(db, 'authenticated', buyer, () =>
      db.query<{ reservation_id: string; qr_pass_token: string | null; pass_status: string }>(
        `SELECT reservation_id, qr_pass_token, pass_status FROM public.get_my_player_bookings()`
      )
    );
    const buyerItem = buyerBookings.rows.find((r) => r.reservation_id === bResale.reservation_id);
    assert.ok(buyerItem);
    assert.ok(buyerItem.qr_pass_token && buyerItem.qr_pass_token.startsWith('LCQ1_'));
    assert.notEqual(buyerItem.qr_pass_token, bResale.passToken);
    assert.equal(buyerItem.pass_status, 'active');
    rotatedBuyerToken = buyerItem.qr_pass_token;

    // Old QR token MUST FAIL venue check-in
    const oldCheckin = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [facA, staffA, bResale.passToken]
      )
    );
    assert.equal(oldCheckin.rows[0].res.success, false);
    assert.equal(oldCheckin.rows[0].res.code, 'invalid_qr_credential');

    // Manual reference code check-in MUST FAIL on transferred booking
    const manualCheckin = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, NULL, $3) AS res`,
        [facA, staffA, bResale.reference_code]
      )
    );
    assert.equal(manualCheckin.rows[0].res.success, false);
    assert.equal(manualCheckin.rows[0].res.code, 'rebook_qr_required');

    // New buyer QR token SUCCEEDS venue check-in
    const newCheckin = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [facA, staffA, rotatedBuyerToken]
      )
    );
    assert.equal(newCheckin.rows[0].res.success, true);

    const auditRows = await db.query<{ action: string; outcome_code: string; metadata: unknown }>(
      `SELECT action, outcome_code, metadata FROM public.booking_checkin_audit_events WHERE reservation_id = $1`,
      [bResale.reservation_id]
    );
    assert.ok(auditRows.rows.some((r) => r.action === 'pass_revoked' && r.outcome_code === 'rebook_qr_rotated'));
    assert.ok(auditRows.rows.some((r) => r.action === 'pass_issued' && r.outcome_code === 'rebook_qr_reissued'));
    assert.ok(auditRows.rows.some((r) => r.action === 'checkin_rejected' && r.outcome_code === 'rebook_qr_required'));
    const allAuditJson = JSON.stringify(auditRows.rows);
    assert.equal(allAuditJson.includes(bResale.passToken), false);
    assert.equal(allAuditJson.includes(rotatedBuyerToken), false);
  });

  await check('Existing HitPay payment & financial ledger records are completely unchanged', async () => {
    const payAfter = (
      await db.query(
        `SELECT id, status, expected_amount, captured_amount, provider_payment_id FROM public.payments WHERE reservation_id = $1`,
        [bResale.reservation_id]
      )
    ).rows[0];
    assert.deepEqual(payAfter, resalePaymentBefore);

    const ftAfter = Number(
      (
        await db.query<{ c: string }>(
          `SELECT count(*)::text AS c FROM public.financial_transactions WHERE reference_id = $1`,
          [bResale.reservation_id]
        )
      ).rows[0].c
    );
    assert.equal(ftAfter, resaleLedgerCountBefore);
  });

  await check('Completion-time revalidation blocks disabled policy, tightened cutoff, lowered markup cap, and ineligible payment', async () => {
    // Allow temporary +20% markup to list above face value, then tighten before completion
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(
        `SELECT public.upsert_facility_rebook_policy($1, true, true, true, 120, 20.0, false, true)`,
        [facA]
      )
    );
    const lReval = (
      await asRole(db, 'authenticated', seller, () =>
        db.query<{ res: { listing_id: string } }>(
          `SELECT public.create_rebook_listing($1, 1150.00, 'GCash') AS res`,
          [bReval.reservation_id]
        )
      )
    ).rows[0].res.listing_id;

    await asRole(db, 'authenticated', buyer, () =>
      db.query(`SELECT public.claim_rebook_listing($1)`, [lReval])
    );
    await asRole(db, 'authenticated', buyer, () =>
      db.query(`SELECT public.mark_rebook_listing_payment_sent($1, 'GCASH-REVAL')`, [lReval])
    );

    // 1) Owner disables rebook_enabled after buyer claimed -> completion MUST fail
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(
        `SELECT public.upsert_facility_rebook_policy($1, false, true, true, 120, 20.0, false, true)`,
        [facA]
      )
    );
    await expectError(
      'completion fails when venue disables Rebook',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.confirm_rebook_listing_payment($1)`, [lReval])
        ),
      /disabled LockACourt Rebook/i
    );

    // 2) Owner re-enables Rebook but disables resale_enabled -> completion MUST fail
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(
        `SELECT public.upsert_facility_rebook_policy($1, true, true, false, 120, 20.0, false, true)`,
        [facA]
      )
    );
    await expectError(
      'completion fails when venue disables resale',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.confirm_rebook_listing_payment($1)`, [lReval])
        ),
      /disabled booking resale/i
    );

    // 3) Owner tightens cutoff window past remaining booking time -> completion MUST fail
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(
        `SELECT public.upsert_facility_rebook_policy($1, true, true, true, 10080, 20.0, false, true)`,
        [facA]
      )
    );
    await expectError(
      'completion fails when cutoff tightened past start',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.confirm_rebook_listing_payment($1)`, [lReval])
        ),
      /cutoff window/i
    );

    // 4) Owner lowers markup cap back to 0% -> completion for 1150 listing MUST fail
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(
        `SELECT public.upsert_facility_rebook_policy($1, true, true, true, 120, 0.0, false, true)`,
        [facA]
      )
    );
    await expectError(
      'completion fails when markup cap lowered below asking price',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.confirm_rebook_listing_payment($1)`, [lReval])
        ),
      /exceeds the current venue limit/i
    );

    // 5) Venue policy CANNOT disable require_verified_payment (RPC + table CHECK + internal helper).
    await expectError(
      'venue cannot disable require_verified_payment via RPC',
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.upsert_facility_rebook_policy($1, true, true, true, 120, 0.0, false, false)`,
            [facA]
          )
        ),
      /mandatory|cannot be disabled/i
    );
    await expectError(
      'table CHECK blocks setting require_verified_payment=false directly',
      () =>
        db.query(
          `UPDATE public.facility_rebook_policies SET require_verified_payment = FALSE WHERE facility_id = $1`,
          [facA]
        ),
      /check constraint/i
    );
    await expectError(
      'internal helper enforces verified captured payment even when flag=false',
      () => db.query(`SELECT public._rebook_assert_payment_eligible($1, FALSE)`, [unpaidResId]),
      /verified captured payment/i
    );

    // 6) Payment changing to disputed triggers auto-cancel AND blocks new listing creation.
    const lRevalPay = (
      await asRole(db, 'authenticated', seller, () =>
        db.query<{ res: { listing_id: string } }>(
          `SELECT public.create_rebook_listing($1, 900.00, 'GCash') AS res`,
          [bRevalPay.reservation_id]
        )
      )
    ).rows[0].res.listing_id;
    await asRole(db, 'authenticated', buyer, () =>
      db.query(`SELECT public.claim_rebook_listing($1)`, [lRevalPay])
    );

    await db.query(`UPDATE public.payments SET status = 'disputed' WHERE reservation_id = $1`, [
      bRevalPay.reservation_id,
    ]);
    const disputedStatus = (
      await db.query<{ status: string }>(`SELECT status FROM public.rebook_listings WHERE id = $1`, [
        lRevalPay,
      ])
    ).rows[0].status;
    assert.equal(disputedStatus, 'cancelled');
    await expectError(
      'disputed payment blocked on new listing',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.create_rebook_listing($1, 900.00, 'GCash')`, [
            bRevalPay.reservation_id,
          ])
        ),
      /Payment status \(disputed\) is not eligible/i
    );

    // Unverified booking must never appear in browse_rebook_listings even if inserted directly.
    const rawUnpaidListingId = (
      await db.query<{ id: string }>(
        `INSERT INTO public.rebook_listings (
           reservation_id, organization_id, facility_id, seller_user_id,
           original_price, asking_price, currency, payment_method_hint, status, expires_at
         ) VALUES (
           $1, $2, $3, $4, 1000.00, 800.00, '₱', 'GCash', 'active', now() + interval '2 days'
         ) RETURNING id`,
        [unpaidResId, orgA, facA, seller]
      )
    ).rows[0].id;
    const browseRows = await asRole(db, 'anon', null, () =>
      db.query<{ listing_id: string }>(`SELECT listing_id FROM public.browse_rebook_listings(NULL, NULL, $1)`, [facA])
    );
    assert.equal(
      browseRows.rows.some((r) => r.listing_id === rawUnpaidListingId),
      false,
      'Unverified booking listing must never appear in public browse'
    );
    await db.query(`DELETE FROM public.rebook_listings WHERE id = $1`, [rawUnpaidListingId]);

    // Clean up lReval and restore baseline policy
    await asRole(db, 'authenticated', seller, () =>
      db.query(`SELECT public.cancel_rebook_listing($1, 'Test cleanup')`, [lReval])
    );
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(
        `SELECT public.upsert_facility_rebook_policy($1, true, true, true, 120, 0.0, false, true)`,
        [facA]
      )
    );
  });

  await check('Direct free/gift token transfer stores hash only, consumes token, and rotates QR', async () => {
    const created = await asRole(db, 'authenticated', seller, () =>
      db.query<{ res: { transfer_id: string; transfer_token: string } }>(
        `SELECT public.create_direct_rebook_transfer($1, NULL, 0, NULL, NULL, 'Enjoy the court!') AS res`,
        [bGift.reservation_id]
      )
    );
    const { transfer_id, transfer_token } = created.rows[0].res;
    assert.ok(transfer_token.startsWith('LCRB1_'));

    const dbRow = (
      await db.query<{ transfer_token_hash: string }>(
        `SELECT transfer_token_hash FROM public.rebook_transfers WHERE id = $1`,
        [transfer_id]
      )
    ).rows[0];
    assert.equal(
      dbRow.transfer_token_hash,
      crypto.createHash('sha256').update(transfer_token).digest('hex')
    );

    const accepted = await asRole(db, 'authenticated', buyer, () =>
      db.query<{ res: { status: string } }>(
        `SELECT public.accept_rebook_transfer(NULL, $1) AS res`,
        [transfer_token]
      )
    );
    assert.equal(accepted.rows[0].res.status, 'completed');

    await expectError(
      'reuse single-use token',
      () =>
        asRole(db, 'authenticated', stranger, () =>
          db.query(`SELECT public.accept_rebook_transfer(NULL, $1)`, [transfer_token])
        ),
      /not found or invalid/i
    );

    await expectError(
      're-transfer blocked by default',
      () =>
        asRole(db, 'authenticated', buyer, () =>
          db.query(`SELECT public.create_rebook_listing($1, 900, 'GCash')`, [bGift.reservation_id])
        ),
      /does not allow re-transferring/i
    );
  });

  await check('Direct paid P2P token transfer lifecycle works cleanly', async () => {
    const created = await asRole(db, 'authenticated', seller, () =>
      db.query<{ res: { transfer_id: string; transfer_token: string } }>(
        `SELECT public.create_direct_rebook_transfer($1, NULL, 750, 'Maya', 'Maya 0917-000', 'Split cost') AS res`,
        [bPaidXfer.reservation_id]
      )
    );
    const { transfer_id, transfer_token } = created.rows[0].res;

    const accepted = await asRole(db, 'authenticated', buyer, () =>
      db.query<{ res: { status: string } }>(
        `SELECT public.accept_rebook_transfer(NULL, $1) AS res`,
        [transfer_token]
      )
    );
    assert.equal(accepted.rows[0].res.status, 'awaiting_payment');

    await asRole(db, 'authenticated', buyer, () =>
      db.query(`SELECT public.mark_rebook_transfer_payment_sent($1, 'MAYA-1122')`, [transfer_id])
    );
    const done = await asRole(db, 'authenticated', seller, () =>
      db.query<{ res: { status: string } }>(
        `SELECT public.confirm_rebook_transfer_payment($1) AS res`,
        [transfer_id]
      )
    );
    assert.equal(done.rows[0].res.status, 'completed');
  });

  await check('Auto-cancel triggers fire on reservation cancel and payment refund', async () => {
    const lCancel = (
      await asRole(db, 'authenticated', seller, () =>
        db.query<{ res: { listing_id: string } }>(
          `SELECT public.create_rebook_listing($1, 900, 'GCash') AS res`,
          [bCancel.reservation_id]
        )
      )
    ).rows[0].res.listing_id;

    const tRefund = (
      await asRole(db, 'authenticated', seller, () =>
        db.query<{ res: { transfer_id: string } }>(
          `SELECT public.create_direct_rebook_transfer($1, NULL, 0) AS res`,
          [bRefund.reservation_id]
        )
      )
    ).rows[0].res.transfer_id;

    await db.query(`UPDATE public.reservations SET status = 'cancelled' WHERE id = $1`, [
      bCancel.reservation_id,
    ]);
    await db.query(`UPDATE public.payments SET status = 'refunded' WHERE reservation_id = $1`, [
      bRefund.reservation_id,
    ]);

    const cStatus = (
      await db.query<{ status: string }>(`SELECT status FROM public.rebook_listings WHERE id = $1`, [
        lCancel,
      ])
    ).rows[0].status;
    assert.equal(cStatus, 'cancelled');

    const rRow = (
      await db.query<{ status: string; transfer_token_hash: string | null }>(
        `SELECT status, transfer_token_hash FROM public.rebook_transfers WHERE id = $1`,
        [tRefund]
      )
    ).rows[0];
    assert.equal(rRow.status, 'cancelled');
    assert.equal(rRow.transfer_token_hash, null);
  });

  await check('Tenant isolation, RBAC (owner vs staff vs cross-tenant vs anon), and audit immutability', async () => {
    const staffPolicy = await asRole(db, 'authenticated', staffA, () =>
      db.query<{ res: { rebook_enabled: boolean } }>(
        `SELECT public.get_facility_rebook_policy($1) AS res`,
        [facA]
      )
    );
    assert.equal(staffPolicy.rows[0].res.rebook_enabled, true);

    await expectError(
      'staff cannot update policy',
      () =>
        asRole(db, 'authenticated', staffA, () =>
          db.query(
            `SELECT public.upsert_facility_rebook_policy($1, false, true, true, 120, 0, false, true)`,
            [facA]
          )
        ),
      /owners or admins/i
    );

    await expectError(
      'cross-tenant audit read',
      () =>
        asRole(db, 'authenticated', ownerB, () =>
          db.query(`SELECT public.get_facility_rebook_audit($1)`, [facA])
        ),
      /not authorized/i
    );
    await expectError(
      'cross-tenant policy write',
      () =>
        asRole(db, 'authenticated', ownerB, () =>
          db.query(
            `SELECT public.upsert_facility_rebook_policy($1, false, true, true, 120, 0, false, true)`,
            [facA]
          )
        ),
      /owners or admins/i
    );

    const updated = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{ res: { max_resale_markup_percent: number; allow_retransfer: boolean } }>(
        `SELECT public.upsert_facility_rebook_policy($1, true, true, true, 60, 10.0, true, true) AS res`,
        [facA]
      )
    );
    assert.equal(Number(updated.rows[0].res.max_resale_markup_percent), 10);
    assert.equal(updated.rows[0].res.allow_retransfer, true);

    await expectError(
      'anon cannot read rebook_listings table',
      () => asRole(db, 'anon', null, () => db.query(`SELECT * FROM public.rebook_listings`)),
      /permission denied/i
    );
    await expectError(
      'authenticated cannot mutate rebook_audit_events',
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(`DELETE FROM public.rebook_audit_events`)
        ),
      /permission denied|append-only/i
    );
    await expectError(
      'audit log immutable even for service_role',
      () =>
        asRole(db, 'service_role', null, () =>
          db.query(`DELETE FROM public.rebook_audit_events`)
        ),
      /permission denied|append-only/i
    );
    await expectError(
      'audit log trigger blocks superuser delete',
      () => db.query(`DELETE FROM public.rebook_audit_events`),
      /append-only/i
    );

    const notifCount = Number(
      (
        await db.query<{ c: string }>(
          `SELECT count(*)::text AS c FROM public.notifications WHERE category LIKE 'rebook_%'`
        )
      ).rows[0].c
    );
    assert.ok(notifCount >= 4, `expected >= 4 rebook notifications, got ${notifCount}`);
    assert.ok(courtB && facB);
  });

  await check('Atomic legacy QR retrieval & manual-ref RPCs lock reservations FOR UPDATE and block round-trip leaks', async () => {
    // 1) Confirm both atomic RPCs are SECURITY DEFINER with pinned search_path and lock reservations FOR UPDATE.
    const fnRows = await db.query<{ proname: string; prosecdef: boolean; prosrc: string; proconfig: string[] | null }>(
      `SELECT proname, prosecdef, prosrc, proconfig
       FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('get_legacy_booking_pass_for_reservation', 'check_booking_manual_ref_eligibility')`
    );
    assert.equal(fnRows.rows.length, 2);
    for (const fn of fnRows.rows) {
      assert.equal(fn.prosecdef, true, `${fn.proname} must be SECURITY DEFINER`);
      assert.ok((fn.proconfig || []).some((c) => c.startsWith('search_path=')), `${fn.proname} must pin search_path`);
      assert.match(fn.prosrc, /FROM\s+public\.reservations[\s\S]*?FOR\s+UPDATE/i, `${fn.proname} must lock reservations FOR UPDATE`);
    }

    // 2) Confirm anon & authenticated cannot invoke either service_role-only RPC.
    await expectError(
      'authenticated cannot call get_legacy_booking_pass_for_reservation',
      () =>
        asRole(db, 'authenticated', seller, () =>
          db.query(`SELECT public.get_legacy_booking_pass_for_reservation($1)`, [bReval.reservation_id])
        ),
      /permission denied/i
    );
    await expectError(
      'anon cannot call check_booking_manual_ref_eligibility',
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT public.check_booking_manual_ref_eligibility($1, $2)`, [facA, bReval.reference_code])
        ),
      /permission denied/i
    );

    // 3) Untransferred verified booking returns active LCQ1_ pass & allows manual_ref.
    const untransferredPass = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { success: boolean; pass_token: string; status: string } }>(
        `SELECT public.get_legacy_booking_pass_for_reservation($1) AS res`,
        [bReval.reservation_id]
      )
    );
    assert.equal(untransferredPass.rows[0].res.success, true);
    assert.ok(untransferredPass.rows[0].res.pass_token.startsWith('LCQ1_'));

    const untransferredRef = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { exists: boolean; requires_qr: boolean; code: string } }>(
        `SELECT public.check_booking_manual_ref_eligibility($1, $2) AS res`,
        [facA, bReval.reference_code]
      )
    );
    assert.equal(untransferredRef.rows[0].res.exists, true);
    assert.equal(untransferredRef.rows[0].res.requires_qr, false);
    assert.equal(untransferredRef.rows[0].res.code, 'ok');

    // Cross-facility lookup returns not_found (no tenant leakage).
    const wrongFacRef = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { exists: boolean; requires_qr: boolean; code: string } }>(
        `SELECT public.check_booking_manual_ref_eligibility($1, $2) AS res`,
        [facB, bReval.reference_code]
      )
    );
    assert.equal(wrongFacRef.rows[0].res.exists, false);
    assert.equal(wrongFacRef.rows[0].res.code, 'not_found');

    // 4) Transferred booking (bResale) is blocked atomically.
    const xferPass = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { success: boolean; transferred: boolean; code: string; pass_token: string | null; status: string } }>(
        `SELECT public.get_legacy_booking_pass_for_reservation($1) AS res`,
        [bResale.reservation_id]
      )
    );
    assert.equal(xferPass.rows[0].res.success, false);
    assert.equal(xferPass.rows[0].res.transferred, true);
    assert.equal(xferPass.rows[0].res.pass_token, null);
    assert.equal(xferPass.rows[0].res.status, 'transferred');

    const xferRef = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { exists: boolean; requires_qr: boolean; code: string } }>(
        `SELECT public.check_booking_manual_ref_eligibility($1, $2) AS res`,
        [facA, bResale.reference_code]
      )
    );
    assert.equal(xferRef.rows[0].res.exists, true);
    assert.equal(xferRef.rows[0].res.requires_qr, true);
    assert.equal(xferRef.rows[0].res.code, 'rebook_qr_required');

    // 5) Round-trip transfer (seller -> buyer -> seller) with allow_retransfer=true
    //    MUST STILL block legacy QR retrieval and manual_ref check-in atomically!
    const t1 = (
      await asRole(db, 'authenticated', seller, () =>
        db.query<{ res: { transfer_token: string } }>(
          `SELECT public.create_direct_rebook_transfer($1, NULL, 0) AS res`,
          [bReval.reservation_id]
        )
      )
    ).rows[0].res.transfer_token;
    await asRole(db, 'authenticated', buyer, () =>
      db.query(`SELECT public.accept_rebook_transfer(NULL, $1)`, [t1])
    );
    const t2 = (
      await asRole(db, 'authenticated', buyer, () =>
        db.query<{ res: { transfer_token: string } }>(
          `SELECT public.create_direct_rebook_transfer($1, NULL, 0) AS res`,
          [bReval.reservation_id]
        )
      )
    ).rows[0].res.transfer_token;
    await asRole(db, 'authenticated', seller, () =>
      db.query(`SELECT public.accept_rebook_transfer(NULL, $1)`, [t2])
    );

    const rtPass = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { success: boolean; transferred: boolean; pass_token: string | null; status: string } }>(
        `SELECT public.get_legacy_booking_pass_for_reservation($1) AS res`,
        [bReval.reservation_id]
      )
    );
    assert.equal(rtPass.rows[0].res.success, false);
    assert.equal(rtPass.rows[0].res.transferred, true);
    assert.equal(rtPass.rows[0].res.pass_token, null);
    assert.equal(rtPass.rows[0].res.status, 'transferred');

    const rtRef = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { exists: boolean; requires_qr: boolean; code: string } }>(
        `SELECT public.check_booking_manual_ref_eligibility($1, $2) AS res`,
        [facA, bReval.reference_code]
      )
    );
    assert.equal(rtRef.rows[0].res.requires_qr, true);
    assert.equal(rtRef.rows[0].res.code, 'rebook_qr_required');

    const rtConfirm = await asRole(db, 'service_role', null, () =>
      db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, NULL, $3) AS res`,
        [facA, staffA, bReval.reference_code]
      )
    );
    assert.equal(rtConfirm.rows[0].res.success, false);
    assert.equal(rtConfirm.rows[0].res.code, 'rebook_qr_required');
  });

  await check('Reservation-first lock order and post-lock QR hash recheck enforced across check-in and Rebook', async () => {
    const fnRows = await db.query<{ proname: string; prosrc: string }>(
      `SELECT proname, prosrc
       FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN (
           'confirm_booking_checkin',
           '_rebook_execute_entitlement_transfer',
           '_rebook_validate_reservation_eligible'
         )`
    );
    assert.equal(fnRows.rows.length, 3);

    for (const fn of fnRows.rows) {
      const resLockIdx = fn.prosrc.search(/FROM\s+public\.reservations\b[^;]*?FOR\s+UPDATE/i);
      const passLockIdx = fn.prosrc.search(/FROM\s+public\.booking_passes\b[^;]*?FOR\s+UPDATE/i);
      assert.ok(resLockIdx >= 0, `${fn.proname} must lock public.reservations FOR UPDATE`);
      assert.ok(passLockIdx >= 0, `${fn.proname} must lock public.booking_passes FOR UPDATE`);
      assert.ok(
        resLockIdx < passLockIdx,
        `${fn.proname} must lock public.reservations BEFORE public.booking_passes`
      );
    }

    const checkinSrc = fnRows.rows.find((r) => r.proname === 'confirm_booking_checkin')!.prosrc;
    const passLockPos = checkinSrc.search(/FROM\s+public\.booking_passes\b[^;]*?FOR\s+UPDATE/i);
    const recheckPos = checkinSrc.indexOf('v_pass.token_hash IS DISTINCT FROM v_token_hash');
    assert.ok(
      recheckPos > passLockPos,
      'confirm_booking_checkin must recheck v_pass.token_hash immediately after locking booking_passes'
    );
    // Ensure QR path does NOT lock booking_passes before reservations.
    const qrBranch = checkinSrc.slice(
      checkinSrc.indexOf('IF v_clean_qr IS NOT NULL THEN'),
      checkinSrc.indexOf('ELSE', checkinSrc.indexOf('IF v_clean_qr IS NOT NULL THEN'))
    );
    assert.match(qrBranch, /FROM\s+public\.booking_passes\s+WHERE\s+token_hash\s*=\s*v_token_hash;/i);
    assert.equal(
      /WHERE\s+token_hash\s*=\s*v_token_hash\s+FOR\s+UPDATE/i.test(qrBranch),
      false,
      'QR branch must NOT lock booking_passes during initial token_hash lookup'
    );
  });

  await check('Account-deletion FK anonymization succeeds in rebook_audit_events while preserving immutability', async () => {
    const deletedUser = crypto.randomUUID();
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'deleted@lockacourt.test')`, [
      deletedUser,
    ]);

    const auditId = (
      await db.query<{ id: string }>(
        `INSERT INTO public.rebook_audit_events (
           organization_id, facility_id, actor_user_id, event_type,
           old_holder_user_id, new_holder_user_id,
           old_token_hash_prefix, new_token_hash_prefix, metadata
         ) VALUES (
           $1, $2, $3, 'entitlement_transferred',
           $3, $3,
           'abcdef123456', '654321fedcba', '{"source_type":"transfer"}'::jsonb
         ) RETURNING id`,
        [orgA, facA, deletedUser]
      )
    ).rows[0].id;

    // 1) Direct UPDATE to NULL out user FK is STILL blocked (even as superuser).
    await expectError(
      'direct UPDATE cannot anonymize actor_user_id',
      () =>
        db.query(`UPDATE public.rebook_audit_events SET actor_user_id = NULL WHERE id = $1`, [
          auditId,
        ]),
      /append-only/i
    );

    // 2) Direct UPDATE to tamper with metadata is STILL blocked.
    await expectError(
      'direct UPDATE cannot modify metadata',
      () =>
        db.query(`UPDATE public.rebook_audit_events SET metadata = '{}'::jsonb WHERE id = $1`, [
          auditId,
        ]),
      /append-only/i
    );

    // 3) Direct DELETE is STILL blocked.
    await expectError(
      'direct DELETE cannot remove audit row',
      () => db.query(`DELETE FROM public.rebook_audit_events WHERE id = $1`, [auditId]),
      /append-only/i
    );

    // 4) Nested trigger attempting to anonymize a STILL-EXISTING user MUST be blocked.
    const activeAuditId = (
      await db.query<{ id: string }>(
        `INSERT INTO public.rebook_audit_events (
           organization_id, facility_id, actor_user_id, event_type, metadata
         ) VALUES ($1, $2, $3, 'policy_updated', '{"keep":true}'::jsonb)
         RETURNING id`,
        [orgA, facA, ownerA]
      )
    ).rows[0].id;

    await db.exec(`
      CREATE TEMP TABLE _tmp_trigger_probe (target_id UUID);
      CREATE OR REPLACE FUNCTION pg_temp.try_spoof_anonymize() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE public.rebook_audit_events SET actor_user_id = NULL WHERE id = NEW.target_id;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_probe AFTER INSERT ON _tmp_trigger_probe
        FOR EACH ROW EXECUTE FUNCTION pg_temp.try_spoof_anonymize();
    `);
    await expectError(
      'nested trigger cannot anonymize still-existing user',
      () => db.query(`INSERT INTO _tmp_trigger_probe VALUES ($1)`, [activeAuditId]),
      /append-only/i
    );
    await db.exec(`DROP TABLE _tmp_trigger_probe;`);

    // 5) Genuine account deletion (DELETE FROM auth.users) succeeds via ON DELETE SET NULL!
    await db.query(`DELETE FROM auth.users WHERE id = $1`, [deletedUser]);

    const after = (
      await db.query<{
        actor_user_id: string | null;
        old_holder_user_id: string | null;
        new_holder_user_id: string | null;
        event_type: string;
        old_token_hash_prefix: string;
        new_token_hash_prefix: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT actor_user_id, old_holder_user_id, new_holder_user_id,
                event_type, old_token_hash_prefix, new_token_hash_prefix, metadata
         FROM public.rebook_audit_events WHERE id = $1`,
        [auditId]
      )
    ).rows[0];

    assert.ok(after, 'Audit row must remain preserved after account deletion');
    assert.equal(after.actor_user_id, null);
    assert.equal(after.old_holder_user_id, null);
    assert.equal(after.new_holder_user_id, null);
    assert.equal(after.event_type, 'entitlement_transferred');
    assert.equal(after.old_token_hash_prefix, 'abcdef123456');
    assert.equal(after.new_token_hash_prefix, '654321fedcba');
    assert.deepEqual(after.metadata, { source_type: 'transfer' });
  });

  await db.close();
  console.log(`\nMigration 019 validation gate PASSED (${passed}/${passed} checks).`);
}

run().catch((err) => {
  console.error('\nMigration 019 validation gate FAILED:', err);
  process.exit(1);
});
