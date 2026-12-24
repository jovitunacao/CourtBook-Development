import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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
        quotedCourtAmountDue={quote.court_amount_due}
      />
    );
    assert.match(form, /Total Due<\/div><div[^>]*>₱315\.00<\/div>/);
    console.log('PASS: QA Player 2 Total Due ₱315.00, reservation and manual-test expected amount ₱315.00');
    console.log('PASS: unscoped member and inactive club stay at ₱350.00; safe retry reuses the same payment');
    if (process.argv.includes('--serve')) {
      createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'none'");
        response.end(`<!doctype html><title>Local QA – Guest Information</title><h1>Guest Information</h1><p>Local QA fixture: QA Player 2. Payment disabled.</p>${form}`);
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
