// ==============================================================================
// LockaCourt — Customer Open Play Browsing & Free Registration Frontend Tests
// File: tests/frontend/open-play-customer.test.ts
//
// Validates:
//   1. Feature flag OFF by default (.env.example, isOpenPlayBuildFlagEnabled,
//      Navbar.tsx & App.tsx gating, HitPay sandbox preserved)
//   2. Availability state derivation for all session states (open_free, joined,
//      full, not_open_yet, closed, cancelled, ended, paid_coming_soon)
//   3. Error classifier maps backend DB errors to clear user-facing codes/copy
//   4. End-to-end openPlayCustomerService RPC adapter against real PGlite
//      (001..010a): public listing, free join, duplicate join, final-spot race,
//      cancellation, and unauthorized anon rejection
// ==============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';

import {
  isOpenPlayBuildFlagEnabled,
  type PublicOpenPlaySession,
} from '../../src/types/openPlay';
import {
  cancelMyOpenPlayRegistrationViaRpc,
  classifyCustomerOpenPlayError,
  fetchMyOpenPlayRegistrations,
  fetchPublicOpenPlaySessions,
  getPublicSessionRegistrationState,
  joinFreeOpenPlaySessionViaRpc,
  type OpenPlayCustomerClientLike,
} from '../../src/lib/openPlayCustomerService';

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

function makeBaseSession(overrides: Partial<PublicOpenPlaySession> = {}): PublicOpenPlaySession {
  const now = Date.parse('2026-12-10T10:00:00+08:00');
  return {
    id: 'sess-1',
    facility_id: 'fac-1',
    facility_name: 'Makati Smash Hub',
    facility_slug: 'makati-smash-hub',
    facility_address: '123 Ayala Ave, Makati',
    title: 'Evening Pickleball Drop-In',
    description: 'Fun social games',
    sport_type: 'Pickleball',
    skill_level: 'all_levels',
    rotation_mode: 'paddle_rack',
    winners_stay_consecutive_limit: null,
    session_date: '2026-12-11',
    start_time: new Date(now + 24 * 3600 * 1000).toISOString(),
    end_time: new Date(now + 26 * 3600 * 1000).toISOString(),
    registration_opens_at: new Date(now - 2 * 3600 * 1000).toISOString(),
    registration_closes_at: new Date(now + 23 * 3600 * 1000).toISOString(),
    price_per_participant: 0,
    currency: 'PHP',
    min_participants: 1,
    max_participants: 8,
    confirmed_participants_count: 3,
    held_participants_count: 0,
    spots_remaining: 5,
    court_names: ['Court 1'],
    status: 'published',
    ...overrides,
  };
}

function createPgliteRpcClient(
  db: PGlite,
  role: 'anon' | 'authenticated',
  userId: string | null
): OpenPlayCustomerClientLike {
  return {
    async rpc(fn: string, params?: Record<string, unknown>) {
      await db.exec('BEGIN');
      try {
        await db.exec(`SET LOCAL ROLE ${role}`);
        if (userId) {
          await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
        } else {
          await db.exec(`SELECT set_config('request.jwt.claim.sub', '', true)`);
        }

        let data: any;
        if (fn === 'get_public_open_play_sessions') {
          const r = await db.query(
            `SELECT * FROM public.get_public_open_play_sessions($1::text, $2::uuid)`,
            [params?.p_sport_type ?? null, params?.p_facility_id ?? null]
          );
          data = r.rows;
        } else if (fn === 'get_my_open_play_registrations') {
          const r = await db.query(`SELECT * FROM public.get_my_open_play_registrations()`);
          data = r.rows;
        } else if (fn === 'join_free_open_play_session') {
          const r = await db.query<{ res: any }>(
            `SELECT public.join_free_open_play_session($1::uuid) AS res`,
            [params?.p_session_id]
          );
          data = r.rows[0]?.res ?? null;
        } else if (fn === 'cancel_my_open_play_registration') {
          const r = await db.query<{ res: any }>(
            `SELECT public.cancel_my_open_play_registration($1::uuid, $2::text) AS res`,
            [params?.p_session_id, params?.p_reason ?? null]
          );
          data = r.rows[0]?.res ?? null;
        } else {
          throw new Error(`Unsupported RPC in test adapter: ${fn}`);
        }

        await db.exec('COMMIT');
        return { data, error: null };
      } catch (err: any) {
        try {
          await db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        return {
          data: null,
          error: {
            code: err?.code,
            message: String(err?.message || err),
          },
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
  console.log('\n=== LockaCourt Customer Open Play Frontend Tests ===\n');

  await test('1. Flag-off behavior: VITE_OPEN_PLAY_ENABLED defaults to false and gates Navbar + App route', () => {
    assert.equal(isOpenPlayBuildFlagEnabled({}), false);
    assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: 'false' }), false);
    assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: '0' }), false);
    assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: 'true' }), true);

    const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
    assert.match(envExample, /VITE_OPEN_PLAY_ENABLED=["']?false["']?/);
    if (envExample.includes('HITPAY_ENV')) {
      assert.match(envExample, /HITPAY_ENV=["']?sandbox["']?/);
    }

    const navbarSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/Navbar.tsx'), 'utf8');
    assert.ok(navbarSrc.includes('isOpenPlayBuildFlagEnabled'));
    assert.ok(navbarSrc.includes('showOpenPlay && ('));
    assert.ok(navbarSrc.includes('navbar-open-play-link'));
    assert.ok(navbarSrc.includes('mobile-open-play-link'));

    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
    assert.match(
      appSrc,
      /path="\/open-play"[\s\S]*isOpenPlayBuildFlagEnabled\(\)[\s\S]*<Navigate to="\/" replace \/>/
    );
    assert.ok(
      appSrc.includes("!location.pathname.startsWith('/open-play')"),
      'AuthModal must keep customer on /open-play after sign-in'
    );
  });

  await test('2. getPublicSessionRegistrationState derives all UI states accurately', () => {
    const now = Date.parse('2026-12-10T10:00:00+08:00');
    const base = makeBaseSession();

    assert.equal(getPublicSessionRegistrationState(base, false, now), 'open_free');
    assert.equal(getPublicSessionRegistrationState(base, true, now), 'joined');
    assert.equal(
      getPublicSessionRegistrationState({ ...base, spots_remaining: 0 }, false, now),
      'full'
    );
    assert.equal(
      getPublicSessionRegistrationState({ ...base, price_per_participant: 150 }, false, now),
      'paid_coming_soon'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        { ...base, registration_opens_at: new Date(now + 3600 * 1000).toISOString() },
        false,
        now
      ),
      'not_open_yet'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        { ...base, registration_closes_at: new Date(now - 60 * 1000).toISOString() },
        false,
        now
      ),
      'closed'
    );
    assert.equal(
      getPublicSessionRegistrationState({ ...base, status: 'cancelled' }, false, now),
      'cancelled'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        { ...base, end_time: new Date(now - 60 * 1000).toISOString() },
        false,
        now
      ),
      'ended'
    );
  });

  await test('3. classifyCustomerOpenPlayError maps DB errors to clean user-facing codes and messages', () => {
    assert.equal(
      classifyCustomerOpenPlayError({ message: 'This Open Play session is full.' }, 'x').code,
      'full'
    );
    assert.equal(
      classifyCustomerOpenPlayError(
        { message: 'You already have an active spot in this Open Play session.' },
        'x'
      ).code,
      'already_registered'
    );
    assert.equal(
      classifyCustomerOpenPlayError(
        { message: 'Registration has not opened yet for this session.' },
        'x'
      ).code,
      'not_open_yet'
    );
    assert.equal(
      classifyCustomerOpenPlayError(
        { message: 'Registration is closed for this Open Play session.' },
        'x'
      ).code,
      'closed'
    );
    assert.equal(
      classifyCustomerOpenPlayError(
        { message: 'This Open Play session has been cancelled.' },
        'x'
      ).code,
      'cancelled'
    );
    assert.equal(
      classifyCustomerOpenPlayError(
        { message: 'Paid Open Play registration is not yet available.' },
        'x'
      ).code,
      'paid_not_supported'
    );
    assert.equal(
      classifyCustomerOpenPlayError({ code: '42501', message: 'permission denied' }, 'x').code,
      'unauthorized'
    );
  });

  await test('4. End-to-end service adapter against PGlite: browse, join, duplicate, final-spot race, cancel, anon denial', async () => {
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

    const OWNER = 'aaaa0000-0000-4000-8000-000000000001';
    const USER1 = 'bbbb0000-0000-4000-8000-000000000001';
    const USER2 = 'bbbb0000-0000-4000-8000-000000000002';
    const ORG = 'cccc0000-0000-4000-8000-000000000001';
    const FAC = 'dddd0000-0000-4000-8000-000000000001';
    const COURT = 'eeee0000-0000-4000-8000-000000000001';
    const SESS = 'ffff0000-0000-4000-8000-000000000001';

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${OWNER}', 'o@example.com'),
        ('${USER1}', 'u1@example.com'),
        ('${USER2}', 'u2@example.com');
      INSERT INTO public.organizations (id, name, slug) VALUES ('${ORG}', 'Test Org', 'test-org');
      INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('${ORG}', '${OWNER}', 'owner');
      INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo)
        VALUES ('${FAC}', '${ORG}', 'BGC Court Club', 'bgc-court-club', 'High Street, BGC', TRUE, FALSE);
      INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled)
        VALUES ('${COURT}', '${FAC}', 'Center Court', 'Pickleball', 600, TRUE);
      INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled)
        VALUES ('${FAC}', '${ORG}', TRUE)
        ON CONFLICT (facility_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;
      INSERT INTO public.open_play_sessions (
        id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
        session_date, start_time, end_time, registration_opens_at, registration_closes_at,
        price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by
      ) VALUES (
        '${SESS}', '${ORG}', '${FAC}', 'BGC Last-Spot Rally', 'Pickleball', 'intermediate', 'four_in_four_out',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 10:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 12:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour',
        now() + interval '20 hours',
        0, 'PHP', 1, 1, 'draft', FALSE, '${OWNER}'
      );
      INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id)
        VALUES ('${SESS}', '${ORG}', '${FAC}', '${COURT}');
      UPDATE public.open_play_sessions
        SET status = 'published', published_at = now()
        WHERE id = '${SESS}';
    `);

    const anonClient = createPgliteRpcClient(db, 'anon', null);
    const u1Client = createPgliteRpcClient(db, 'authenticated', USER1);
    const u2Client = createPgliteRpcClient(db, 'authenticated', USER2);

    // Anon can browse public sessions
    const listRes = await fetchPublicOpenPlaySessions({ client: anonClient });
    assert.equal(listRes.error, undefined);
    assert.equal(listRes.sessions.length, 1);
    assert.equal(listRes.sessions[0].spots_remaining, 1);
    assert.equal(listRes.sessions[0].facility_name, 'BGC Court Club');

    // Anon cannot join
    const anonJoin = await joinFreeOpenPlaySessionViaRpc(SESS, { client: anonClient });
    assert.equal(anonJoin.success, false);
    assert.equal(anonJoin.code, 'unauthorized');

    // User 1 wins the single spot
    const u1Join = await joinFreeOpenPlaySessionViaRpc(SESS, { client: u1Client });
    assert.equal(u1Join.success, true);
    assert.match(u1Join.data!.confirmation_code, /^OP-[0-9A-F]{8}$/);
    assert.equal(u1Join.data!.spots_remaining, 0);

    // User 1 duplicate join rejected
    const u1Dup = await joinFreeOpenPlaySessionViaRpc(SESS, { client: u1Client });
    assert.equal(u1Dup.success, false);
    assert.equal(u1Dup.code, 'already_registered');

    // User 2 competing for the same final spot is rejected as full
    const u2Join = await joinFreeOpenPlaySessionViaRpc(SESS, { client: u2Client });
    assert.equal(u2Join.success, false);
    assert.equal(u2Join.code, 'full');

    // User 1 fetches own registrations; User 2 sees none
    const u1Regs = await fetchMyOpenPlayRegistrations({ client: u1Client });
    assert.equal(u1Regs.registrations.length, 1);
    assert.equal(u1Regs.registrations[0].registration_status, 'confirmed');
    const u2Regs = await fetchMyOpenPlayRegistrations({ client: u2Client });
    assert.equal(u2Regs.registrations.length, 0);

    // User 1 cancels -> User 2 can now join
    const u1Cancel = await cancelMyOpenPlayRegistrationViaRpc(SESS, 'Plans changed', {
      client: u1Client,
    });
    assert.equal(u1Cancel.success, true);
    assert.equal(u1Cancel.data!.spots_remaining, 1);

    const u2Retry = await joinFreeOpenPlaySessionViaRpc(SESS, { client: u2Client });
    assert.equal(u2Retry.success, true);
    assert.equal(u2Retry.data!.spots_remaining, 0);

    await db.close();
  });

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
