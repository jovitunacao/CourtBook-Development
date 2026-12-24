import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { handleCreateCheckoutSessionRequest } from '../../supabase/functions/create-checkout-session/handler';
import { GuestCheckoutForm } from '../../src/components/booking/GuestCheckoutForm';
import type { SupabaseCourt, SupabaseFacility } from '../../src/lib/supabaseClient';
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
  '011_player_accounts_profiles_and_rebook_readiness.sql',
  '012_clubs_memberships_tiers_benefits_and_announcements.sql',
  '013_smart_open_play_matchmaking_attendance_and_stats.sql',
  '014_clubs_discovery_slugs_media_and_lifecycle.sql',
  '015_club_membership_applications_consent_and_notifications.sql',
  '016_facility_landing_pages_and_media.sql',
];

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
    const res = await fn();
    await db.exec('COMMIT');
    return res;
  } catch (err) {
    try {
      await db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

const player = '10000000-0000-4000-8000-000000000002';
const outsider = '10000000-0000-4000-8000-000000000003';
const organization = '20000000-0000-4000-8000-000000000001';
const facilityId = '30000000-0000-4000-8000-000000000001';
const courtId = '40000000-0000-4000-8000-000000000001';
const club = '50000000-0000-4000-8000-000000000001';

async function stageCheckout(db: PGlite, bookingDate: string, startTime: string) {
  await db.exec(fs.readFileSync(
    path.join(ROOT_DIR, 'supabase/migrations/017_booking_discount_settlement.sql'), 'utf8'
  ));
  const quote = () => asRole(db, 'authenticated', player, async () => {
    const { rows: [row] } = await db.query<{ quote: { court_amount_due: number } }>(
      'SELECT public.quote_booking_court_discount($1, $2, 60) AS quote', [facilityId, courtId]
    );
    return row.quote.court_amount_due;
  });
  assert.equal(await quote(), 350);
  await db.query('INSERT INTO public.booking_discount_settlement_facilities VALUES ($1)', [facilityId]);
  const stagedAmount = await quote();
  assert.equal(stagedAmount, 315);

  const requestAmounts: number[] = [];
  const stageRequest = async (key: string, options: { amount?: number; token?: string; start?: string } = {}) =>
    handleCreateCheckoutSessionRequest(new Request('http://staging.invalid/create-checkout-session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'Idempotency-Key': key,
        Authorization: `Bearer ${options.token ?? 'qa-player-2-fixture'}`,
      },
      body: JSON.stringify({
        facility_id: facilityId, court_id: courtId, customer_name: 'QA Player 2',
        customer_email: 'qa-player-2@example.test', booking_date: bookingDate,
        start_time: options.start ?? startTime, duration_minutes: 60,
        accepted_booking_amount: options.amount,
      }),
    }), {
      env: {
        SUPABASE_URL: 'http://database.invalid', SUPABASE_SERVICE_ROLE_KEY: 'local-staging-test-service-role',
        APP_BASE_URL: 'https://staging.invalid', PAYMONGO_SECRET_KEY: 'sk_test_fixture',
        FORCE_PAYMENT_PROVIDER: 'paymongo', ENVIRONMENT: 'staging',
      },
      supabaseAdmin: {
        auth: {
          getUser: async (token) => token === 'qa-player-2-fixture'
            ? { data: { user: { id: player } }, error: null }
            : { data: { user: null }, error: { message: 'Invalid fixture token' } },
        },
        rpc: async (fn, params = {}) => {
          assert.ok(['create_quoted_booking_checkout_session', 'create_booking_checkout_session',
            'bind_provider_checkout_session'].includes(fn), fn);
          try {
            const args = Object.entries(params);
            const data = await asRole(db, 'service_role', null, async () => {
              const { rows: [row] } = await db.query<{ data: unknown }>(
                `SELECT public.${fn}(${args.map(([name], index) => `${name} => $${index + 1}`).join(', ')}) AS data`,
                args.map(([, value]) => value)
              );
              return row.data;
            });
            return { data, error: null };
          } catch (error) {
            const err = error as { code?: string; message?: string };
            return { data: null, error: { code: err.code, message: err.message } };
          }
        },
      },
      fetchFn: async (url, init) => {
        assert.equal(url, 'https://api.paymongo.com/v1/checkout_sessions');
        assert.equal(init?.method, 'POST');
        const attributes = JSON.parse(String(init.body)).data.attributes;
        assert.equal(attributes.line_items[0].currency, 'PHP');
        requestAmounts.push(attributes.line_items[0].amount);
        return Response.json({
          data: { id: `cs_fake_${requestAmounts.length}`, attributes: { checkout_url: 'https://provider.invalid/fake' } },
        });
      },
    });

  const at = (hours: number) => new Date(new Date(startTime).valueOf() + hours * 3600000).toISOString();
  assert.equal((await stageRequest('discount-stage-invalid-auth', { amount: 315, token: 'invalid' })).status, 401);
  const mismatch = await stageRequest('discount-stage-price-change', { amount: 300 });
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).code, 'booking_price_changed');
  assert.deepEqual(requestAmounts, []);

  const result = await stageRequest('discount-stage-confirmed-quote', { amount: 315 });
  const settled = await result.json();
  assert.equal(result.status, 200, JSON.stringify(settled));
  assert.equal(settled.expected_amount, 315);
  assert.equal(settled.checkout_session_id, 'cs_fake_1');
  assert.deepEqual(requestAmounts, [31500]);

  const { rows: [payment] } = await db.query(`
    SELECT r.price::float8 AS price, p.expected_amount::float8 AS expected_amount,
           p.commission_amount::float8 AS commission, p.owner_gross_share::float8 AS owner_share,
           p.checkout_session_id
    FROM public.payments p JOIN public.reservations r ON r.id = p.reservation_id
    WHERE p.id = $1`, [settled.payment_id]);
  assert.deepEqual(payment, { price: 315, expected_amount: 315, commission: 15.75,
    owner_share: 299.25, checkout_session_id: 'cs_fake_1' });

  const equipment = '60000000-0000-4000-8000-000000000001';
  await db.query(`
    INSERT INTO public.facility_equipment_items (
      id, organization_id, facility_id, name, item_type, pricing_mode,
      unit_price, total_quantity, usable_quantity
    ) VALUES ($1, $2, $3, 'QA Paddle', 'rental', 'per_booking', 50, 4, 4)
  `, [equipment, organization, facilityId]);
  const { rows: [rental] } = await asRole(db, 'service_role', null, () => db.query<{
    result: { rental_total: number; expected_amount: number };
  }>(`
    SELECT public.create_quoted_rental_checkout_session(
      'discount-stage-rental-quote', $1, $2, 'QA Rental Player', NULL,
      'qa-rental@example.test', $3, $4, 60, 'manual_test', $5::jsonb, $6, 365
    ) AS result
  `, [facilityId, courtId, bookingDate, at(-1), JSON.stringify({ [equipment]: 1 }), player]));
  assert.equal(rental.result.rental_total, 50);
  assert.equal(rental.result.expected_amount, 365);

  await db.query('DELETE FROM public.booking_discount_settlement_facilities WHERE facility_id = $1', [facilityId]);
  assert.equal(await quote(), 350);
  const replay = await stageRequest('discount-stage-confirmed-quote', { amount: 315 });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).payment_id, settled.payment_id);
  assert.deepEqual(requestAmounts, [31500]);
  const guest = await stageRequest('discount-stage-standard-guest', { token: 'guest', start: at(1) });
  assert.equal(guest.status, 200, JSON.stringify(await guest.clone().json()));
  assert.equal((await guest.json()).expected_amount, 350);
  assert.deepEqual(requestAmounts, [31500, 35000]);
  const captured = await asRole(db, 'service_role', null, async () => {
    const { rows: [webhook] } = await db.query<{ id: string }>(`
      INSERT INTO public.provider_webhook_events (
        provider_name, provider_event_id, event_type, signature_verification_status,
        signature_header, payload_hash, processing_state, payload
      ) VALUES ('paymongo', 'evt_fake_discount', 'checkout_session.payment.paid', 'verified',
                'fake-stage-signature', repeat('a', 64), 'pending',
                jsonb_build_object('checkout_session_id', $1::text, 'payments',
                  jsonb_build_array(jsonb_build_object('id', 'pay_fake_discount', 'attributes',
                    jsonb_build_object('amount', 31500, 'currency', 'PHP', 'status', 'paid')))))
      RETURNING id
    `, [settled.checkout_session_id]);
    const { rows: [event] } = await db.query<{ result: { outcome: string } }>(`
      SELECT public.process_verified_payment_event(
        $1, 'paymongo', 'evt_fake_discount', 'pay_fake_discount', $2, 315, 'PHP',
        'discount-stage-verified-capture', '{}'::jsonb
      ) AS result
    `, [webhook.id, settled.checkout_session_id]);
    return event.result;
  });
  assert.equal(captured.outcome, 'confirmed_and_settled');
  const refund = await asRole(db, 'service_role', null, async () => {
    const { rows: [webhook] } = await db.query<{ id: string }>(`
      INSERT INTO public.provider_webhook_events (
        provider_name, provider_event_id, event_type, signature_verification_status,
        signature_header, payload_hash, processing_state, payload
      ) VALUES ('paymongo', 'evt_fake_discount_refund', 'refund.succeeded', 'verified',
                'fake-stage-signature', repeat('b', 64), 'pending',
                jsonb_build_object('data', jsonb_build_object('id', 'ref_fake_discount',
                  'attributes', jsonb_build_object('payment_id', 'pay_fake_discount',
                    'amount', 31500, 'currency', 'PHP', 'status', 'succeeded'))))
      RETURNING id
    `);
    const { rows: [event] } = await db.query<{ result: { total_refunded: number } }>(`
      SELECT public.process_verified_refund_event(
        $1, 315, 'Local staging refund', 'ref_fake_discount',
        jsonb_build_object('webhook_event_id', $2::uuid, 'provider_refund_id', 'ref_fake_discount',
          'status', 'succeeded', 'amount', 315), 'discount-stage-verified-refund'
      ) AS result
    `, [settled.payment_id, webhook.id]);
    return event.result;
  });
  assert.equal(refund.total_refunded, 315);

  console.log('PASS: fake ₱315 capture and refund posted in the ledger; ₱50 rental is added after the court discount');
  console.log('PASS: staging quote, booking, payment row and fake provider all use ₱315; anonymous checkout stays at ₱350');
  console.log('PASS: unauthenticated discounts and stale prices are rejected before the provider; existing checkouts replay after disable');
  return stagedAmount;
}

async function main() {
  const db = await createDb();
  try {
    for (const file of ['booking_discount_quote.sql', 'booking_discount_checkout.sql']) {
      await db.exec(fs.readFileSync(path.join(ROOT_DIR, 'supabase/qa', file), 'utf8'));
    }

    await db.exec(`
      INSERT INTO auth.users (id, email)
      VALUES ('${player}', 'qa-player-2@example.test'), ('${outsider}', 'other-player@example.test');
      INSERT INTO public.organizations (id, name, slug)
      VALUES ('${organization}', 'QA Courts', 'qa-courts');
      INSERT INTO public.facilities (id, organization_id, name, slug, is_active, is_demo)
      VALUES ('${facilityId}', '${organization}', 'QA Pickleball Facility', 'qa-pickleball', true, false);
      INSERT INTO public.courts (id, facility_id, name, hourly_rate)
      VALUES ('${courtId}', '${facilityId}', 'Court A', 350);
      INSERT INTO public.clubs (id, organization_id, name, slug, is_active)
      VALUES ('${club}', '${organization}', 'QA Test Club', 'qa-club', true);
      INSERT INTO public.club_facilities (club_id, facility_id, organization_id)
      VALUES ('${club}', '${facilityId}', '${organization}');
      INSERT INTO public.club_membership_benefits (club_id, organization_id, benefit_type, title, discount_percent)
      VALUES ('${club}', '${organization}', 'court_discount_percent', 'QA 10% Court Discount', 10);
      INSERT INTO public.club_memberships (club_id, organization_id, user_id, membership_code)
      VALUES ('${club}', '${organization}', '${player}', 'QA-MEMBER-2'),
             ('${club}', '${organization}', '${outsider}', 'QA-OTHER-MEMBER');
      INSERT INTO public.qa_booking_discount_scope (user_id, facility_id)
      VALUES ('${player}', '${facilityId}');
    `);

    const readQuote = async (userId: string) => asRole(db, 'authenticated', userId, async () => {
      const { rows: [row] } = await db.query<{ quote: { live_deduction_enabled: boolean; court_amount_due: number; discount_amount: number } }>(
        'SELECT public.qa_booking_discount_quote($1, $2, 60) AS quote', [facilityId, courtId]
      );
      return row.quote;
    });

    const quote = await readQuote(player);
    assert.equal(quote.live_deduction_enabled, true);
    assert.equal(quote.discount_amount, 35);
    assert.equal(quote.court_amount_due, 315);
    assert.equal((await readQuote(outsider)).court_amount_due, 350);

    const { rows: [slot] } = await db.query<{ date: string; starts_at: string }>(`
      SELECT ((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text AS date,
             (((now() AT TIME ZONE 'Asia/Manila')::date + 2 + time '18:00')
               AT TIME ZONE 'Asia/Manila')::text AS starts_at
    `);
    const checkout = async () => {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [player]);
      const { rows: [row] } = await db.query<{ checkout: { expected_amount: number; payment_id: string; reservation_id: string; idempotent_replayed?: boolean } }>(`
        SELECT public.create_booking_checkout_session(
          'qa-discount-settlement-0001', $1, $2, 'QA Player 2', NULL,
          'qa-player-2@example.test', $3, $4, 60, 'manual_test'
        ) AS checkout
      `, [facilityId, courtId, slot.date, slot.starts_at]);
      return row.checkout;
    };

    const settled = await checkout();
    assert.equal(settled.expected_amount, quote.court_amount_due);
    const { rows: [record] } = await db.query(
      `SELECT r.price::float8 AS price, p.expected_amount::float8 AS expected_amount,
              p.provider_name, p.status
       FROM public.payments p JOIN public.reservations r ON r.id = p.reservation_id
       WHERE p.id = $1 AND r.id = $2`, [settled.payment_id, settled.reservation_id]
    );
    assert.deepEqual(record, { price: 315, expected_amount: 315, provider_name: 'manual_test', status: 'pending' });
    const replay = await checkout();
    assert.equal(replay.idempotent_replayed, true);
    assert.equal(replay.payment_id, settled.payment_id);
    assert.equal(replay.expected_amount, 315);

    const { rows: [stageSlot] } = await db.query<{ date: string; starts_at: string }>(`
      SELECT ($1::date + 1)::text AS date,
             (($1::date + 1 + time '18:00') AT TIME ZONE 'Asia/Manila')::text AS starts_at
    `, [slot.date]);
    const stagedAmount = await stageCheckout(db, stageSlot.date, stageSlot.starts_at);

    await db.query('UPDATE public.clubs SET is_active = false WHERE id = $1', [club]);
    assert.equal((await readQuote(player)).court_amount_due, 350);

    const facility = { id: facilityId, name: 'QA Pickleball Facility', timezone: 'Asia/Manila', currency: '₱' } as SupabaseFacility;
    const court = { id: courtId, name: 'Court A', hourly_rate: 350, sport_type: 'Pickleball' } as SupabaseCourt;
    const noop = () => {};
    const form = renderToStaticMarkup(
      <GuestCheckoutForm
        facility={facility} court={court} selectedDate={slot.date}
        startTimeIso={slot.starts_at} durationMinutes={60}
        customerName="QA Player 2" customerEmail="" customerPhone=""
        onNameChange={noop} onEmailChange={noop} onPhoneChange={noop}
        onProceedToPayment={noop} onBack={noop} canProceed={false}
        quotedCourtAmountDue={stagedAmount}
      />
    );
    assert.match(form, /Total Due<\/div><div[^>]*>₱315\.00<\/div>/);
    console.log('PASS: QA Player 2 Total Due ₱315.00, reservation and manual-test expected amount ₱315.00');
    console.log('PASS: unscoped member and inactive club stay at ₱350.00; safe retry reuses the same payment');
    if (process.argv.includes('--serve')) {
      createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'none'");
        response.end(`<!doctype html><title>Local staging – Guest Information</title><h1>Guest Information</h1><p>Local staging fixture: QA Player 2. Payment disabled.</p>${form}`);
      }).listen(4175, '127.0.0.1', () => console.log('http://127.0.0.1:4175/'));
    }
  } finally {
    await db.close();
  }
}
void main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
