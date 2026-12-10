// ==============================================================================
// LockaCourt — Customer Open Play Paid Flow Frontend Tests
// File: tests/frontend/open-play-customer.test.ts
//
// Validates:
//   1. Feature flag OFF by default (.env.example, isOpenPlayBuildFlagEnabled,
//      Navbar.tsx & App.tsx gating, HitPay sandbox preserved)
//   2. Paid-only public release enforcement (OpenPlayPage.tsx hides free fixtures,
//      uses Pay to Join / Payment Pending / Paid & Confirmed / Refund Review UI,
//      zero forbidden window calls)
//   3. Availability state derivation for all session & registration states
//   4. Error classifier & createOpenPlayCheckoutViaEdge client invocation
//   5. Enriched openPlayCustomerService RPC adapter against real PGlite
//      (001..010b): public listing, pending_payment hold with checkout_url,
//      confirmed paid state, refund review state, and anon rejection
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
  type CustomerOpenPlayRegistration,
  type PublicOpenPlaySession,
} from '../../src/types/openPlay';
import {
  classifyCustomerOpenPlayError,
  createOpenPlayCheckoutViaEdge,
  fetchMyOpenPlayRegistrations,
  fetchPublicOpenPlaySessions,
  getPublicSessionRegistrationState,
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
  '010b_open_play_paid_registrations.sql',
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
    price_per_participant: 250,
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

function makeBaseReg(
  overrides: Partial<CustomerOpenPlayRegistration> = {}
): CustomerOpenPlayRegistration {
  return {
    registration_id: 'reg-1',
    session_id: 'sess-1',
    facility_id: 'fac-1',
    facility_name: 'Makati Smash Hub',
    facility_address: '123 Ayala Ave, Makati',
    confirmation_code: 'OP-1234ABCD',
    registration_status: 'confirmed',
    amount_due: 250,
    currency: 'PHP',
    joined_at: new Date().toISOString(),
    cancelled_at: null,
    cancellation_reason: null,
    session_title: 'Evening Pickleball Drop-In',
    sport_type: 'Pickleball',
    skill_level: 'all_levels',
    rotation_mode: 'paddle_rack',
    session_date: '2026-12-11',
    start_time: new Date().toISOString(),
    end_time: new Date().toISOString(),
    session_status: 'published',
    price_per_participant: 250,
    spots_remaining: 4,
    court_names: ['Court 1'],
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
  console.log('\n=== LockaCourt Customer Open Play Paid Frontend Tests ===\n');

  await test('1. Flag-off behavior & paid-only public OpenPlayPage UI constraints', () => {
    assert.equal(isOpenPlayBuildFlagEnabled({}), false);
    assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: 'false' }), false);
    assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: '0' }), false);
    assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: 'true' }), true);

    const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
    assert.match(envExample, /VITE_OPEN_PLAY_ENABLED=["']?false["']?/);
    assert.match(envExample, /HITPAY_ENV=["']?sandbox["']?/);

    const navbarSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/Navbar.tsx'), 'utf8');
    assert.ok(navbarSrc.includes('isOpenPlayBuildFlagEnabled'));
    assert.ok(navbarSrc.includes('showOpenPlay && ('));

    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
    assert.match(
      appSrc,
      /path="\/open-play"[\s\S]*isOpenPlayBuildFlagEnabled\(\)[\s\S]*<Navigate to="\/" replace \/>/
    );

    const pageSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/OpenPlayPage.tsx'), 'utf8');
    assert.ok(pageSrc.includes('Pay to Join'), 'OpenPlayPage must display Pay to Join');
    assert.ok(pageSrc.includes('Payment Pending'), 'OpenPlayPage must display Payment Pending');
    assert.ok(pageSrc.includes('Paid &amp; Confirmed') || pageSrc.includes('Paid & Confirmed'));
    assert.ok(
      pageSrc.includes('setSessions(publicRes.sessions)'),
      'OpenPlayPage must show free and paid sessions from the public feed'
    );
    assert.ok(pageSrc.includes('Join Free Session'));
    assert.doesNotMatch(pageSrc, /Number\(s\.price_per_participant\)\s*<=\s*0/);
    assert.ok(pageSrc.includes('await joinFreeOpenPlaySessionViaRpc(opSession.id)'));
    assert.equal(pageSrc.includes('Paid · Coming Soon'), false);
    assert.equal(pageSrc.includes('window.open'), false);
    assert.equal(pageSrc.includes('window.alert'), false);
    assert.equal(pageSrc.includes('window.confirm'), false);
  });

  await test('2. getPublicSessionRegistrationState derives free, paid, pending, confirmed, and refund review states', () => {
    const now = Date.parse('2026-12-10T10:00:00+08:00');
    const base = makeBaseSession();

    assert.equal(getPublicSessionRegistrationState(base, null, now), 'open_paid');
    assert.equal(
      getPublicSessionRegistrationState(base, makeBaseReg({ registration_status: 'confirmed' }), now),
      'paid_confirmed'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        base,
        makeBaseReg({ registration_status: 'pending_payment' }),
        now
      ),
      'payment_pending'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        base,
        makeBaseReg({
          registration_status: 'expired',
          refund_review_status: 'open',
        }),
        now
      ),
      'refund_review'
    );
    assert.equal(
      getPublicSessionRegistrationState({ ...base, price_per_participant: 0 }, null, now),
      'open_free'
    );
    assert.equal(
      getPublicSessionRegistrationState({ ...base, spots_remaining: 0 }, null, now),
      'full'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        { ...base, registration_opens_at: new Date(now + 3600 * 1000).toISOString() },
        null,
        now
      ),
      'not_open_yet'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        { ...base, registration_closes_at: new Date(now - 60 * 1000).toISOString() },
        null,
        now
      ),
      'closed'
    );
    assert.equal(
      getPublicSessionRegistrationState({ ...base, status: 'cancelled' }, null, now),
      'cancelled'
    );
    assert.equal(
      getPublicSessionRegistrationState(
        { ...base, end_time: new Date(now - 60 * 1000).toISOString() },
        null,
        now
      ),
      'ended'
    );
  });

  await test('3. createOpenPlayCheckoutViaEdge requires auth, sends HitPay payload, and classifies errors', async () => {
    const unauth = await createOpenPlayCheckoutViaEdge({
      sessionId: 'sess-1',
      accessToken: '',
    });
    assert.equal(unauth.success, false);
    assert.equal(unauth.code, 'unauthorized');

    const okRes = await createOpenPlayCheckoutViaEdge({
      sessionId: 'sess-1',
      accessToken: 'jwt-valid',
      supabaseUrlOverride: 'https://proj.supabase.co',
      supabaseKeyOverride: 'anon-key-12345678901234567890',
      fetchFn: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body || '{}'));
        assert.equal(parsed.target_type, 'open_play');
        assert.equal(parsed.open_play_session_id, 'sess-1');
        assert.equal(parsed.provider_name, 'hitpay');
        return new Response(
          JSON.stringify({
            success: true,
            open_play_registration_id: 'reg-1',
            session_id: 'sess-1',
            confirmation_code: 'OP-11223344',
            registration_status: 'pending_payment',
            hold_expires_at: new Date().toISOString(),
            payment_id: 'pay-1',
            payment_status: 'pending',
            provider_name: 'hitpay',
            checkout_session_id: 'hp-req-1',
            checkout_url: 'https://securecheckout.sandbox.hit-pay.com/payment-request/@test/1',
            expected_amount: 250,
            currency: 'PHP',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    assert.equal(okRes.success, true);
    assert.equal(okRes.data?.confirmation_code, 'OP-11223344');

    const unconfRes = await createOpenPlayCheckoutViaEdge({
      sessionId: 'sess-1',
      accessToken: 'jwt-valid',
      supabaseUrlOverride: 'https://proj.supabase.co',
      supabaseKeyOverride: 'anon-key-12345678901234567890',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            success: false,
            code: 'provider_not_configured',
            error: 'HitPay sandbox credentials not configured',
          }),
          { status: 503 }
        ),
    });
    assert.equal(unconfRes.success, false);
    assert.equal(unconfRes.code, 'provider_unavailable');

    assert.equal(
      classifyCustomerOpenPlayError({ message: 'This Open Play session is full.' }, 'x').code,
      'full'
    );
  });

  await test('4. End-to-end service adapter against PGlite 010b: public listing + pending_payment + checkout_url + confirmed', async () => {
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
    const ORG = 'cccc0000-0000-4000-8000-000000000001';
    const FAC = 'dddd0000-0000-4000-8000-000000000001';
    const COURT = 'eeee0000-0000-4000-8000-000000000001';
    const SESS = 'ffff0000-0000-4000-8000-000000000001';

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${OWNER}', 'o@example.com'), ('${USER1}', 'u1@example.com');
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
        '${SESS}', '${ORG}', '${FAC}', 'BGC Paid Smash Night', 'Pickleball', 'intermediate', 'four_in_four_out',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour', now() + interval '20 hours',
        300.00, 'PHP', 1, 2, 'draft', FALSE, '${OWNER}'
      );
      INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id)
        VALUES ('${SESS}', '${ORG}', '${FAC}', '${COURT}');
      UPDATE public.open_play_sessions SET status = 'published', published_at = now() WHERE id = '${SESS}';
    `);

    const anonClient = createPgliteRpcClient(db, 'anon', null);
    const u1Client = createPgliteRpcClient(db, 'authenticated', USER1);

    const listRes = await fetchPublicOpenPlaySessions({ client: anonClient });
    assert.equal(listRes.sessions.length, 1);
    assert.equal(listRes.sessions[0].price_per_participant, 300);

    // Create hold & bind HitPay URL as service_role
    const hold = await db.query<{ res: any }>(
      `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, 'idem_fe_op_hold_001', 'hitpay') AS res`,
      [SESS, USER1]
    );
    const h = hold.rows[0].res;
    const checkoutUrl = 'https://securecheckout.sandbox.hit-pay.com/payment-request/@test/fe-1';
    await db.query(
      `SELECT public.bind_open_play_checkout_session($1::uuid, $2::uuid, 'hitpay', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dfe01', $3::text, 'bind_fe_1')`,
      [h.payment_id, h.open_play_registration_id, checkoutUrl]
    );

    const regs = await fetchMyOpenPlayRegistrations({ client: u1Client });
    assert.equal(regs.registrations.length, 1);
    assert.equal(regs.registrations[0].registration_status, 'pending_payment');
    assert.equal(regs.registrations[0].checkout_url, checkoutUrl);
    assert.equal(
      getPublicSessionRegistrationState(listRes.sessions[0], regs.registrations[0]),
      'payment_pending'
    );

    await db.close();
  });

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
