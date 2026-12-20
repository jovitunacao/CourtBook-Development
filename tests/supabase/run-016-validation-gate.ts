// ==============================================================================
// LockACourt — Migration 016 Database Validation Gate (PGlite)
// Validates facility_landing_pages table, constraints, publish triggers,
// RLS policies (public vs draft vs owner/admin vs staff vs cross-tenant),
// and storage media path helper functions.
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

const OWNER_A = '11111111-1111-4111-8111-111111111601';
const ADMIN_A = '11111111-1111-4111-8111-111111111602';
const STAFF_A = '11111111-1111-4111-8111-111111111603';
const OUTSIDER = '11111111-1111-4111-8111-111111111604';

const ORG_A = '33333333-3333-4333-8333-333333333601';
const ORG_DEMO = '33333333-3333-4333-8333-333333333602';
const FAC_ACTIVE = '44444444-4444-4444-8444-444444444601';
const FAC_INACTIVE = '44444444-4444-4444-8444-444444444602';
const FAC_DEMO = '44444444-4444-4444-8444-444444444603';

async function main() {
  console.log('Running Migration 016 Database Validation Gate (PGlite)...');
  const db = await createDb();

  // Seed users, orgs, memberships, and facilities
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OWNER_A}', 'owner@venue.ph'),
      ('${ADMIN_A}', 'admin@venue.ph'),
      ('${STAFF_A}', 'staff@venue.ph'),
      ('${OUTSIDER}', 'outsider@venue.ph');

    INSERT INTO public.organizations (id, name, slug, is_demo) VALUES
      ('${ORG_A}', 'Alpha Courts Org', 'alpha-courts-org', false),
      ('${ORG_DEMO}', 'Demo Courts Org', 'demo-courts-org', true);

    INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
      ('${ORG_A}', '${OWNER_A}', 'owner'),
      ('${ORG_A}', '${ADMIN_A}', 'admin'),
      ('${ORG_A}', '${STAFF_A}', 'staff'),
      ('${ORG_DEMO}', '${OWNER_A}', 'owner');

    INSERT INTO public.facilities (id, organization_id, name, slug, is_active, is_demo) VALUES
      ('${FAC_ACTIVE}', '${ORG_A}', 'Alpha Arena', 'alpha-arena', true, false),
      ('${FAC_INACTIVE}', '${ORG_A}', 'Dormant Arena', 'dormant-arena', false, false),
      ('${FAC_DEMO}', '${ORG_DEMO}', 'Demo Arena', 'demo-arena', true, true);
  `);

  // 1. Owner inserts draft landing page
  await asRole(db, 'authenticated', OWNER_A, async () => {
    await db.query(
      `INSERT INTO public.facility_landing_pages (
        facility_id, is_published, headline, about, amenities, logo_path, facebook_url
      ) VALUES ($1, false, 'Premier Indoor Courts', 'Climate-controlled.', ARRAY['Free Parking'], $2, 'https://facebook.com/alpha')`,
      [FAC_ACTIVE, `facilities/${FAC_ACTIVE}/logo-1.png`]
    );
  });
  console.log('✓ Test 1: Owner can create a draft landing page');

  // 2. Anon & outsider cannot view unpublished draft
  const anonDraft = await asRole(db, 'anon', null, () =>
    db.query(`SELECT * FROM public.facility_landing_pages WHERE facility_id = $1`, [FAC_ACTIVE])
  );
  assert.equal(anonDraft.rows.length, 0, 'Anon must not read draft landing page');

  const outsiderDraft = await asRole(db, 'authenticated', OUTSIDER, () =>
    db.query(`SELECT * FROM public.facility_landing_pages WHERE facility_id = $1`, [FAC_ACTIVE])
  );
  assert.equal(outsiderDraft.rows.length, 0, 'Outsider must not read draft landing page');

  const staffDraft = await asRole(db, 'authenticated', STAFF_A, () =>
    db.query(`SELECT * FROM public.facility_landing_pages WHERE facility_id = $1`, [FAC_ACTIVE])
  );
  assert.equal(staffDraft.rows.length, 0, 'Non-admin staff must not read draft landing page');
  console.log('✓ Test 2: Unpublished draft hidden from anon, outsiders, and regular staff');

  // 3. Owner and Admin CAN preview draft & publish
  const adminDraft = await asRole(db, 'authenticated', ADMIN_A, () =>
    db.query(`SELECT headline, is_published FROM public.facility_landing_pages WHERE facility_id = $1`, [FAC_ACTIVE])
  );
  assert.equal(adminDraft.rows.length, 1);

  await asRole(db, 'authenticated', ADMIN_A, () =>
    db.query(`UPDATE public.facility_landing_pages SET is_published = true WHERE facility_id = $1`, [FAC_ACTIVE])
  );

  const anonPublished = await asRole(db, 'anon', null, () =>
    db.query(`SELECT headline, is_published FROM public.facility_landing_pages WHERE facility_id = $1`, [FAC_ACTIVE])
  );
  assert.equal(anonPublished.rows.length, 1, 'Anon can read published active non-demo landing page');
  console.log('✓ Test 3: Admin can preview & publish; public can view published page');

  // 4. Staff & Outsiders CANNOT modify or delete landing pages
  await asRole(db, 'authenticated', STAFF_A, async () => {
    const upd = await db.query(
      `UPDATE public.facility_landing_pages SET headline = 'Hacked' WHERE facility_id = $1`,
      [FAC_ACTIVE]
    );
    assert.equal(upd.affectedRows || 0, 0, 'Staff must update 0 rows via RLS');
    const del = await db.query(
      `DELETE FROM public.facility_landing_pages WHERE facility_id = $1`,
      [FAC_ACTIVE]
    );
    assert.equal(del.affectedRows || 0, 0, 'Staff must delete 0 rows via RLS');
  });

  const checkHeadline = await db.query<{ headline: string }>(
    `SELECT headline FROM public.facility_landing_pages WHERE facility_id = $1`,
    [FAC_ACTIVE]
  );
  assert.equal(checkHeadline.rows[0].headline, 'Premier Indoor Courts');

  await assert.rejects(() =>
    asRole(db, 'authenticated', OUTSIDER, () =>
      db.query(
        `INSERT INTO public.facility_landing_pages (facility_id, is_published) VALUES ($1, true)`,
        [FAC_INACTIVE]
      )
    )
  );
  console.log('✓ Test 4: Staff and outsiders cannot mutate facility_landing_pages');

  // 5. Inactive and demo facilities CANNOT be published
  await assert.rejects(() =>
    asRole(db, 'authenticated', OWNER_A, () =>
      db.query(
        `INSERT INTO public.facility_landing_pages (facility_id, is_published) VALUES ($1, true)`,
        [FAC_INACTIVE]
      )
    )
  );
  await assert.rejects(() =>
    asRole(db, 'authenticated', OWNER_A, () =>
      db.query(
        `INSERT INTO public.facility_landing_pages (facility_id, is_published) VALUES ($1, true)`,
        [FAC_DEMO]
      )
    )
  );
  console.log('✓ Test 5: Trigger blocks publishing inactive and demo facilities');

  // 6. Unsafe URLs & HTML rejected by constraints
  await assert.rejects(() =>
    asRole(db, 'authenticated', OWNER_A, () =>
      db.query(
        `UPDATE public.facility_landing_pages SET google_maps_url = 'javascript:alert(1)' WHERE facility_id = $1`,
        [FAC_ACTIVE]
      )
    )
  );
  await assert.rejects(() =>
    asRole(db, 'authenticated', OWNER_A, () =>
      db.query(
        `UPDATE public.facility_landing_pages SET headline = '<script>xss</script>' WHERE facility_id = $1`,
        [FAC_ACTIVE]
      )
    )
  );
  console.log('✓ Test 6: Database rejects javascript: URLs and executable HTML brackets');

  // 7. Media path helper security checks
  const readablePublished = await asRole(db, 'anon', null, () =>
    db.query(`SELECT public.is_facility_landing_media_readable($1) AS ok`, [
      `facilities/${FAC_ACTIVE}/logo-1.png`,
    ])
  );
  assert.equal((readablePublished.rows[0] as any).ok, true);

  const manageableStaff = await asRole(db, 'authenticated', STAFF_A, () =>
    db.query(`SELECT public.is_facility_landing_media_manageable($1) AS ok`, [
      `facilities/${FAC_ACTIVE}/logo-1.png`,
    ])
  );
  assert.equal((manageableStaff.rows[0] as any).ok, false);

  const manageableAdmin = await asRole(db, 'authenticated', ADMIN_A, () =>
    db.query(`SELECT public.is_facility_landing_media_manageable($1) AS ok`, [
      `facilities/${FAC_ACTIVE}/logo-1.png`,
    ])
  );
  assert.equal((manageableAdmin.rows[0] as any).ok, true);
  console.log('✓ Test 7: Storage media permission & visibility helpers verified');

  console.log('\nMigration 016 Database Validation Gate PASSED.');
}

main().catch((err) => {
  console.error('Migration 016 validation failed:', err);
  process.exit(1);
});
