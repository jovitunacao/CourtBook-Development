// ==============================================================================
// LockaCourt — Migration 014 Database Validation Gate (PGlite)
// Validates club discovery fixes, private/invite-only privacy, demo isolation,
// automatic URL slug generation + permanent immutability, club-media storage RLS
// helpers, scoped club_officers access (without org membership), publish /
// unpublish, soft-delete / archive + restore, downstream Open Play / QR /
// benefit preview guards, and financial ledger/commission preservation.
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

const OWNER_A = '11111111-1111-4111-8111-111111111401';
const OWNER_B = '11111111-1111-4111-8111-111111111402';
const OWNER_DEMO = '11111111-1111-4111-8111-111111111403';
const PLAYER_1 = '22222222-2222-4222-8222-222222222401';
const PLAYER_2 = '22222222-2222-4222-8222-222222222402';
const OFFICER_ADMIN = '22222222-2222-4222-8222-222222222403';
const OFFICER_MEM = '22222222-2222-4222-8222-222222222404';

const ORG_A = '33333333-3333-4333-8333-333333333401';
const ORG_B = '33333333-3333-4333-8333-333333333402';
const ORG_DEMO = '33333333-3333-4333-8333-333333333403';
const FAC_A1 = '44444444-4444-4444-8444-444444444401';
const FAC_A2 = '44444444-4444-4444-8444-444444444402';
const FAC_B1 = '44444444-4444-4444-8444-444444444403';
const COURT_A1 = '55555555-5555-4555-8555-555555555401';
const COURT_A2 = '55555555-5555-4555-8555-555555555402';

async function seedWorld(db: PGlite) {
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OWNER_A}', 'owner-a@lockacourt.test'),
      ('${OWNER_B}', 'owner-b@lockacourt.test'),
      ('${OWNER_DEMO}', 'owner-demo@lockacourt.test'),
      ('${PLAYER_1}', 'p1@lockacourt.test'),
      ('${PLAYER_2}', 'p2@lockacourt.test'),
      ('${OFFICER_ADMIN}', 'officer-admin@lockacourt.test'),
      ('${OFFICER_MEM}', 'officer-mem@lockacourt.test');

    INSERT INTO public.organizations (id, name, slug, is_demo) VALUES
      ('${ORG_A}', 'Manila Smash Org', 'manila-smash-org', FALSE),
      ('${ORG_B}', 'Cebu Rally Org', 'cebu-rally-org', FALSE),
      ('${ORG_DEMO}', 'Sandbox Demo Org', 'sandbox-demo-org', TRUE);

    INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
      ('${ORG_A}', '${OWNER_A}', 'owner'),
      ('${ORG_B}', '${OWNER_B}', 'owner'),
      ('${ORG_DEMO}', '${OWNER_DEMO}', 'owner');

    INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo) VALUES
      ('${FAC_A1}', '${ORG_A}', 'BGC Hub North', 'bgc-hub-north', 'BGC High Street', TRUE, FALSE),
      ('${FAC_A2}', '${ORG_A}', 'Makati Atrium', 'makati-atrium', 'Ayala Ave', TRUE, FALSE),
      ('${FAC_B1}', '${ORG_B}', 'Cebu IT Hub', 'cebu-it-hub', 'Cebu IT Park', TRUE, FALSE);

    INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
      ('${COURT_A1}', '${FAC_A1}', 'Court 1', 'Pickleball', 600, TRUE),
      ('${COURT_A2}', '${FAC_A1}', 'Court 2', 'Pickleball', 600, TRUE);

    INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled) VALUES
      ('${FAC_A1}', '${ORG_A}', TRUE)
    ON CONFLICT (facility_id) DO UPDATE SET is_enabled = TRUE;
  `);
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
  console.log('\n=== LockaCourt Migration 014 Validation Gate (PGlite) ===\n');

  const db = await createDb();
  await seedWorld(db);

  let publicClubId = '';
  let publicClubSlug = '';
  let privateClubId = '';
  let privateClubSlug = '';
  let inviteClubId = '';
  let inviteClubSlug = '';
  let demoClubSlug = '';
  let tierId = '';
  let benefitPctId = '';
  let benefitMerchId = '';
  let membershipIdP1 = '';
  let membershipQrP1 = '';
  let inviteIdActive = '';
  let openPlaySessId = '';

  await test('1. Idempotent re-application of 014 and postflight_014_verify assertions pass', async () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/migrations/014_clubs_discovery_slugs_media_and_lifecycle.sql'),
      'utf8'
    );
    await db.exec(sql);

    const postflightSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/verification/postflight_014_verify.sql'),
      'utf8'
    );
    const statements = postflightSql.split(';').map((s) => s.trim()).filter(Boolean);
    for (const stmt of statements) {
      const r = await db.query<{ check_name: string; ok: boolean }>(stmt);
      assert.equal(r.rows[0]?.ok, true, `Postflight assertion failed: ${r.rows[0]?.check_name}`);
    }
  });

  await test('2. Newly created public non-demo clubs appear immediately in Discover Clubs while private, invite-only, and demo clubs remain hidden', async () => {
    const createdPub = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club(
           $1::uuid, 'Café Smash BGC!', NULL, 'Neighborhood pickleball club',
           'public', 'open', ARRAY['Pickleball', 'Padel'], 'Taguig', 'Metro Manila',
           ARRAY[$2::uuid]
         ) AS res`,
        [ORG_A, FAC_A1]
      );
      return r.rows[0].res;
    });
    assert.equal(createdPub.success, true);
    assert.equal(createdPub.slug, 'cafe-smash-bgc');
    assert.equal(createdPub.is_demo, false);
    publicClubId = createdPub.club_id;
    publicClubSlug = createdPub.slug;

    // Create private & invite-only clubs in Org A, and a public club inside a demo org
    const createdPriv = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club(
           $1::uuid, 'Private Vault Club', NULL, 'Members only vault',
           'private', 'approval_required', ARRAY['Pickleball'], 'Makati', 'Metro Manila',
           ARRAY[$2::uuid]
         ) AS res`,
        [ORG_A, FAC_A2]
      );
      return r.rows[0].res;
    });
    privateClubId = createdPriv.club_id;
    privateClubSlug = createdPriv.slug;

    const createdInv = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club(
           $1::uuid, 'Invite Masters', NULL, 'Curated roster',
           'invite_only', 'invite_only', ARRAY['Tennis'], 'Taguig', 'Metro Manila',
           ARRAY[$2::uuid]
         ) AS res`,
        [ORG_A, FAC_A1]
      );
      return r.rows[0].res;
    });
    inviteClubId = createdInv.club_id;
    inviteClubSlug = createdInv.slug;

    const createdDemo = await asRole(db, 'authenticated', OWNER_DEMO, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club(
           $1::uuid, 'Sandbox Showcase Club', NULL, 'Demo org club',
           'public', 'open', ARRAY['Pickleball'], 'Taguig', 'Metro Manila',
           ARRAY[]::uuid[]
         ) AS res`,
        [ORG_DEMO]
      );
      return r.rows[0].res;
    });
    assert.equal(createdDemo.is_demo, true);
    demoClubSlug = createdDemo.slug;

    // Immediate discovery as signed-in player
    const playerDir = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.get_public_clubs_directory(NULL, NULL) AS res`);
      return r.rows[0].res;
    });
    assert.equal(playerDir.length, 1);
    assert.equal(playerDir[0].id, publicClubId);
    assert.equal(playerDir[0].slug, 'cafe-smash-bgc');
    assert.deepEqual(playerDir[0].facility_names, ['BGC Hub North']);

    // Case-insensitive sport + partial city filter
    const filteredDir = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any[] }>(
        `SELECT public.get_public_clubs_directory('tagu', 'pickleball') AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(filteredDir.length, 1);
    assert.equal(filteredDir[0].id, publicClubId);

    // Non-members cannot view private, invite-only, or demo club via get_public_club_detail
    const privDetail = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_public_club_detail($1) AS res`, [privateClubSlug]);
      return r.rows[0].res;
    });
    const invDetail = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_public_club_detail($1) AS res`, [inviteClubSlug]);
      return r.rows[0].res;
    });
    const demoDetail = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_public_club_detail($1) AS res`, [demoClubSlug]);
      return r.rows[0].res;
    });
    assert.equal(privDetail, null);
    assert.equal(invDetail, null);
    assert.equal(demoDetail, null);
  });

  await test('3. Automatic slug normalization resolves collisions deterministically and permanently freezes slugs on rename/direct UPDATE', async () => {
    const n1 = await db.query<{ s: string }>(`SELECT public.normalize_club_slug('  !!  ') AS s`);
    const n2 = await db.query<{ s: string }>(`SELECT public.normalize_club_slug('A') AS s`);
    assert.equal(n1.rows[0].s, 'club');
    assert.equal(n2.rows[0].s, 'a-club');

    const dup1 = await asRole(db, 'authenticated', OWNER_B, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club($1::uuid, 'BGC Rally Club', NULL, NULL, 'public', 'open', ARRAY['Pickleball'], 'Cebu', 'Cebu', ARRAY[$2::uuid]) AS res`,
        [ORG_B, FAC_B1]
      );
      return r.rows[0].res;
    });
    const dup2 = await asRole(db, 'authenticated', OWNER_B, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club($1::uuid, 'BGC Rally Club', NULL, NULL, 'public', 'open', ARRAY['Pickleball'], 'Cebu', 'Cebu', ARRAY[$2::uuid]) AS res`,
        [ORG_B, FAC_B1]
      );
      return r.rows[0].res;
    });
    const dup3 = await asRole(db, 'authenticated', OWNER_B, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club($1::uuid, 'BGC Rally Club', NULL, NULL, 'public', 'open', ARRAY['Pickleball'], 'Cebu', 'Cebu', ARRAY[$2::uuid]) AS res`,
        [ORG_B, FAC_B1]
      );
      return r.rows[0].res;
    });

    assert.equal(dup1.slug, 'bgc-rally-club');
    assert.equal(dup2.slug, 'bgc-rally-club-2');
    assert.equal(dup3.slug, 'bgc-rally-club-3');

    // Renaming via update_club_details must keep slug intact
    const upd = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.update_club_details(
           $1::uuid, 'Café Smash BGC Elite', 'Updated description',
           NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, FALSE, FALSE
         ) AS res`,
        [publicClubId]
      );
      return r.rows[0].res;
    });
    assert.equal(upd.slug, publicClubSlug);

    // Direct SQL mutation of slug or organization_id is blocked by trigger
    await assert.rejects(
      () => db.query(`UPDATE public.clubs SET slug = 'tampered-slug' WHERE id = $1::uuid`, [publicClubId]),
      /slug cannot be modified/i
    );
    await assert.rejects(
      () => db.query(`UPDATE public.clubs SET organization_id = $2::uuid WHERE id = $1::uuid`, [publicClubId, ORG_B]),
      /organization_id cannot be modified/i
    );
  });

  await test('4. Club media paths & storage RLS helpers enforce tenant scope and prevent path traversal', async () => {
    const validLogo = `clubs/${ORG_A}/${publicClubId}/logo-170000.png`;
    const validCover = `clubs/${ORG_A}/${publicClubId}/cover-170000.webp`;
    const badTraversal = `clubs/${ORG_A}/${publicClubId}/../secret.png`;
    const wrongClubPath = `clubs/${ORG_A}/${privateClubId}/logo-170000.png`;

    const checks = await db.query<{ v1: boolean; v2: boolean; v3: boolean }>(
      `SELECT
         public.is_valid_club_media_path($1, $2::uuid, $3::uuid) AS v1,
         public.is_valid_club_media_path($4, $2::uuid, $3::uuid) AS v2,
         public.is_valid_club_media_path($5, $2::uuid, $3::uuid) AS v3`,
      [validLogo, ORG_A, publicClubId, badTraversal, wrongClubPath]
    );
    assert.equal(checks.rows[0].v1, true);
    assert.equal(checks.rows[0].v2, false);
    assert.equal(checks.rows[0].v3, false);

    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(
            `SELECT public.update_club_details($1::uuid, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, $2, NULL, FALSE, FALSE)`,
            [publicClubId, wrongClubPath]
          );
        }),
      /Invalid club logo storage path/i
    );

    // Owner updates logo & cover + assigns second facility in Org A
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(
        `SELECT public.update_club_details($1::uuid, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ARRAY[$2::uuid, $3::uuid], $4, $5, FALSE, FALSE)`,
        [publicClubId, FAC_A1, FAC_A2, validLogo, validCover]
      );
    });

    // Manageability & readability checks
    const ownerCanManage = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ ok: boolean }>(`SELECT public.is_club_media_manageable($1) AS ok`, [validLogo]);
      return r.rows[0].ok;
    });
    const otherOwnerCanManage = await asRole(db, 'authenticated', OWNER_B, async () => {
      const r = await db.query<{ ok: boolean }>(`SELECT public.is_club_media_manageable($1) AS ok`, [validLogo]);
      return r.rows[0].ok;
    });
    const anonCanReadPublic = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ ok: boolean }>(`SELECT public.is_club_media_readable($1) AS ok`, [validLogo]);
      return r.rows[0].ok;
    });
    const anonCanReadPrivate = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ ok: boolean }>(`SELECT public.is_club_media_readable($1) AS ok`, [wrongClubPath]);
      return r.rows[0].ok;
    });

    assert.equal(ownerCanManage, true);
    assert.equal(otherOwnerCanManage, false);
    assert.equal(anonCanReadPublic, true);
    assert.equal(anonCanReadPrivate, false);

    // Clear cover image cleanly
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(
        `SELECT public.update_club_details($1::uuid, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, FALSE, TRUE)`,
        [publicClubId]
      );
    });
    const mediaRow = await db.query<{ logo_path: string | null; cover_path: string | null }>(
      `SELECT logo_path, cover_path FROM public.clubs WHERE id = $1::uuid`,
      [publicClubId]
    );
    assert.equal(mediaRow.rows[0].logo_path, validLogo);
    assert.equal(mediaRow.rows[0].cover_path, null);
  });

  await test('5. Scoped club_officers (even without organization_members row) get role-scoped access', async () => {
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'club_admin')`, [publicClubId, OFFICER_ADMIN]);
      await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'membership_officer')`, [publicClubId, OFFICER_MEM]);
    });

    // OFFICER_ADMIN has NO organization_members row -> get_my_account_capabilities & get_org_clubs_snapshot(NULL) work
    const caps = await asRole(db, 'authenticated', OFFICER_ADMIN, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_my_account_capabilities() AS res`);
      return r.rows[0].res;
    });
    assert.equal(caps.has_org_membership, false);
    assert.equal(caps.is_club_officer, true);

    const adminSnap = await asRole(db, 'authenticated', OFFICER_ADMIN, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_org_clubs_snapshot(NULL) AS res`);
      return r.rows[0].res;
    });
    assert.equal(adminSnap.caller_is_org_admin, false);
    assert.equal(adminSnap.clubs.length, 1);
    assert.equal(adminSnap.clubs[0].id, publicClubId);
    assert.equal(adminSnap.clubs[0].caller_role, 'club_admin');

    // club_admin can update details of assigned club
    await asRole(db, 'authenticated', OFFICER_ADMIN, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.update_club_details($1::uuid, NULL, 'Updated by scoped club admin', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, FALSE, FALSE) AS res`,
        [publicClubId]
      );
      assert.equal(r.rows[0].res.success, true);
    });

    // membership_officer cannot update club details, toggle published status, or archive club
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OFFICER_MEM, async () => {
          await db.query(
            `SELECT public.update_club_details($1::uuid, NULL, 'Hacked', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, FALSE, FALSE)`,
            [publicClubId]
          );
        }),
      /club admins can edit club details/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OFFICER_MEM, async () => {
          await db.query(`SELECT public.set_club_published_status($1::uuid, false)`, [publicClubId]);
        }),
      /change club publication status/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OFFICER_MEM, async () => {
          await db.query(`SELECT public.archive_club($1::uuid, 'Nope')`, [publicClubId]);
        }),
      /archive a club/i
    );
  });

  await test('6. Unpublish, soft-delete/archive, and restore enforce all safety blocks while preserving historical data', async () => {
    // Setup tier, discount benefit, merchandise benefit, active member PLAYER_1, open play session, invitation, reservation, stats
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const t = await db.query<{ res: any }>(
        `SELECT public.create_club_tier($1::uuid, 'Gold', 'VIP perks', 'PHP 900/mo', 30) AS res`,
        [publicClubId]
      );
      tierId = t.rows[0].res.tier_id;

      const b1 = await db.query<{ res: any }>(
        `SELECT public.create_club_benefit($1::uuid, $2::uuid, 'court_discount_percent', '15% Off Courts', 'Member discount', 15, NULL, NULL, NULL) AS res`,
        [publicClubId, tierId]
      );
      benefitPctId = b1.rows[0].res.benefit_id;

      const b2 = await db.query<{ res: any }>(
        `SELECT public.create_club_benefit($1::uuid, $2::uuid, 'merchandise_entitlement', 'Free Grip', 'Club jersey/grip', NULL, NULL, 2, 'Overgrip') AS res`,
        [publicClubId, tierId]
      );
      benefitMerchId = b2.rows[0].res.benefit_id;
    });

    // PLAYER_1 joins public club (join_policy = open), gets assigned Gold tier, and PLAYER_2 submits pending request after switching to approval_required
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      const j = await db.query<{ res: any }>(
        `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, NULL) AS res`,
        [publicClubId, tierId]
      );
      assert.equal(j.rows[0].res.outcome, 'joined_active');
      membershipIdP1 = j.rows[0].res.membership_id;
    });

    const memRow = await db.query<{ membership_qr_token: string }>(
      `SELECT membership_qr_token FROM public.club_memberships WHERE id = $1::uuid`,
      [membershipIdP1]
    );
    membershipQrP1 = memRow.rows[0].membership_qr_token;

    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(
        `SELECT public.update_club_details($1::uuid, NULL, NULL, NULL, 'approval_required', NULL, NULL, NULL, NULL, NULL, NULL, FALSE, FALSE)`,
        [publicClubId]
      );
    });
    const reqP2 = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Let me in') AS res`,
        [publicClubId, tierId]
      );
      return r.rows[0].res.request_id;
    });

    // Redeem one merchandise benefit before archiving, and create an active invitation, Open Play session & club event
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.redeem_club_benefit($1::uuid, $2::uuid, 1, 'Pre-archive gift')`, [
        benefitMerchId,
        membershipIdP1,
      ]);
      await db.query(
        `SELECT public.create_club_event($1::uuid, 'Saturday Social', 'Weekly rally', 'Pickleball', 'BGC', now() + interval '3 days', NULL, 'members', NULL, NULL)`,
        [publicClubId]
      );
    });

    const invIns = await db.query<{ id: string }>(
      `INSERT INTO public.club_invitations (club_id, organization_id, token_hash, created_by, status)
       VALUES ($1::uuid, $2::uuid, encode(extensions.digest('INVITE014', 'sha256'), 'hex'), $3::uuid, 'active')
       RETURNING id`,
      [publicClubId, ORG_A, OWNER_A]
    );
    inviteIdActive = invIns.rows[0].id;

    await db.exec(`
      INSERT INTO public.open_play_sessions (
        id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
        session_date, start_time, end_time, registration_opens_at, registration_closes_at,
        price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by,
        club_id, access_scope
      ) VALUES (
        '66666666-6666-4666-8666-666666666414', '${ORG_A}', '${FAC_A1}', 'Club Only Open Play', 'Pickleball', 'all_levels', 'winners_stay',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour', now() + interval '12 hours',
        0.00, 'PHP', 2, 12, 'draft', FALSE, '${OWNER_A}',
        '${publicClubId}', 'members_only'
      );
      INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id) VALUES
        ('66666666-6666-4666-8666-666666666414', '${ORG_A}', '${FAC_A1}', '${COURT_A2}');
    `);
    openPlaySessId = '66666666-6666-4666-8666-666666666414';
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.publish_open_play_session($1::uuid)`, [openPlaySessId]);
    });

    // While club is published, benefit preview & QR pass & Open Play eligibility work!
    const prePreview = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.preview_booking_membership_benefit($1::uuid, $2::uuid, 600) AS res`,
        [FAC_A1, COURT_A1]
      );
      return r.rows[0].res;
    });
    assert.equal(prePreview.eligible, true);
    assert.equal(prePreview.discount_amount, 90);
    assert.equal(prePreview.live_deduction_enabled, false);

    const preQr = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.verify_ecosystem_qr_pass($1::uuid, $2) AS res`,
        [FAC_A1, membershipQrP1]
      );
      return r.rows[0].res;
    });
    assert.equal(preQr.valid, true);

    // 6A. Unpublish -> hides from public discovery & detail, keeps deleted_at NULL & slug intact
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.set_club_published_status($1::uuid, false)`, [publicClubId]);
    });
    const unpubDir = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.get_public_clubs_directory(NULL, NULL) AS res`);
      return r.rows[0].res;
    });
    assert.equal(unpubDir.some((c) => c.id === publicClubId), false);
    const unpubDetail = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_public_club_detail($1) AS res`, [publicClubSlug]);
      return r.rows[0].res;
    });
    assert.equal(unpubDetail, null);

    // Republish restores discovery without altering slug
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.set_club_published_status($1::uuid, true)`, [publicClubId]);
    });
    const repubDir = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.get_public_clubs_directory(NULL, NULL) AS res`);
      return r.rows[0].res;
    });
    assert.equal(repubDir.some((c) => c.id === publicClubId && c.slug === publicClubSlug), true);

    // 6B. Archive (soft delete) -> hides everywhere, revokes invitations, blocks mutations/QR/benefits/Open Play, keeps historical data!
    const archived = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.archive_club($1::uuid, 'Renovating courts') AS res`,
        [publicClubId]
      );
      return r.rows[0].res;
    });
    assert.equal(archived.success, true);
    assert.equal(archived.active_members_preserved, 1);
    assert.equal(archived.revoked_invitations_count, 1);

    const invStatus = await db.query<{ status: string }>(
      `SELECT status FROM public.club_invitations WHERE id = $1::uuid`,
      [inviteIdActive]
    );
    assert.equal(invStatus.rows[0].status, 'revoked');

    // Hidden from public discovery, public detail, and player feed
    const archDir = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.get_public_clubs_directory(NULL, NULL) AS res`);
      return r.rows[0].res;
    });
    assert.equal(archDir.some((c) => c.id === publicClubId), false);

    // Cannot submit new request, approve pending request, edit details, publish, redeem perks, create comms/tiers/benefits, preview discount, verify QR, or join Open Play
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_2, async () => {
          await db.query(`SELECT public.submit_club_membership_request($1::uuid, NULL, NULL)`, [publicClubId]);
        }),
      /not found or inactive/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(`SELECT public.review_club_membership_request($1::uuid, 'approved', NULL, NULL, 'active')`, [reqP2]);
        }),
      /archived or unpublished/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(`SELECT public.set_club_published_status($1::uuid, true)`, [publicClubId]);
        }),
      /Archived clubs cannot be published/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(`SELECT public.redeem_club_benefit($1::uuid, $2::uuid, 1, NULL)`, [benefitMerchId, membershipIdP1]);
        }),
      /archived or unpublished/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(`SELECT public.create_club_announcement($1::uuid, 'News', 'Body', 'members', NULL, FALSE)`, [publicClubId]);
        }),
      /club is archived/i
    );

    const archPreview = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.preview_booking_membership_benefit($1::uuid, $2::uuid, 600) AS res`,
        [FAC_A1, COURT_A1]
      );
      return r.rows[0].res;
    });
    assert.equal(archPreview.eligible, false);

    const archQr = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.verify_ecosystem_qr_pass($1::uuid, $2) AS res`,
        [FAC_A1, membershipQrP1]
      );
      return r.rows[0].res;
    });
    assert.equal(archQr.valid, false);

    const archElig = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.verify_open_play_entry_eligibility($1::uuid, $2::uuid) AS res`,
        [openPlaySessId, PLAYER_1]
      );
      return r.rows[0].res;
    });
    assert.equal(archElig.eligible, false);
    assert.match(archElig.reason, /inactive or archived/i);

    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_1, async () => {
          await db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [openPlaySessId]);
        }),
      /inactive or archived/i
    );

    // Historical memberships, benefit redemptions, club events, and audit logs remain preserved!
    const preserved = await db.query<{ mem_cnt: string; red_cnt: string; evt_cnt: string; audit_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.club_memberships WHERE club_id = $1::uuid)::text AS mem_cnt,
         (SELECT COUNT(*) FROM public.club_benefit_redemptions WHERE club_id = $1::uuid)::text AS red_cnt,
         (SELECT COUNT(*) FROM public.club_events WHERE club_id = $1::uuid)::text AS evt_cnt,
         (SELECT COUNT(*) FROM public.club_audit_events WHERE club_id = $1::uuid AND event_type = 'club_archived')::text AS audit_cnt`,
      [publicClubId]
    );
    assert.equal(preserved.rows[0].mem_cnt, '1');
    assert.equal(preserved.rows[0].red_cnt, '1');
    assert.equal(preserved.rows[0].evt_cnt, '1');
    assert.equal(preserved.rows[0].audit_cnt, '1');

    // 6C. Restore keeps club Unpublished until published, and preserves slug + historical data
    const restored = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.restore_club($1::uuid, false) AS res`, [publicClubId]);
      return r.rows[0].res;
    });
    assert.equal(restored.success, true);
    assert.equal(restored.is_active, false);
    assert.equal(restored.deleted_at, null);

    // Publish restored club and confirm original slug and benefits work again
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.set_club_published_status($1::uuid, true)`, [publicClubId]);
    });
    const postRestorePreview = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.preview_booking_membership_benefit($1::uuid, $2::uuid, 600) AS res`,
        [FAC_A1, COURT_A1]
      );
      return r.rows[0].res;
    });
    assert.equal(postRestorePreview.eligible, true);
    assert.equal(postRestorePreview.discount_amount, 90);
    assert.equal(postRestorePreview.live_deduction_enabled, false);
  });

  await test('7. Private court booking settlement, 5% commission, and financial reconciliation stay untouched after 014', async () => {
    const bookDay = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
    const startTs = `${bookDay}T10:00:00+08:00`;

    const bookingCo = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { reservation_id: string; payment_id: string; reference_code: string } }>(
        `SELECT public.create_booking_checkout_session(
           'idemp_compat_014_book', $1::uuid, $2::uuid,
           'Miguel Guest', '09175551234', 'miguel@example.com',
           $3::date, $4::timestamptz, 60, 'hitpay'
         ) AS res`,
        [FAC_A1, COURT_A1, bookDay, startTs]
      );
      const d = r.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1::uuid, $2::uuid, 'hitpay', 'hp_req_compat_014', 'https://sandbox.hit-pay.com/pay/compat014', 'idemp_bind_compat_014')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });

    const whPayload = JSON.stringify({
      event_type: 'payment_request.completed',
      data: {
        id: 'hp_req_compat_014',
        payment_id: 'hp_chg_compat_014',
        amount: '600.00',
        currency: 'PHP',
        status: 'completed',
        reference_number: bookingCo.reference_code,
      },
    });
    const claimId = '88888888-8888-4888-8888-888888888414';
    const settle = await asRole(db, 'service_role', null, async () => {
      const wh = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (
           provider_name, provider_event_id, event_type,
           signature_verification_status, payload_hash,
           processing_state, processing_claim_id, processing_claim_expires_at,
           checkout_session_id, payload
         ) VALUES (
           'hitpay', 'evt_compat_014', 'payment_request.completed',
           'verified', md5($1), 'processing', $2::uuid, now() + interval '1 minute',
           'hp_req_compat_014', $1::jsonb
         ) RETURNING id`,
        [whPayload, claimId]
      );
      const p = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
           $1::uuid, 'hitpay', 'evt_compat_014', 'hp_chg_compat_014', 'hp_req_compat_014',
           600.00, 'PHP', 'wh_compat_014',
           jsonb_build_object(
             'gateway_reverified', true,
             'hitpay_request_status', 'completed',
             'hitpay_verified_amount', 600.00,
             'hitpay_verified_payment_id', 'hp_chg_compat_014',
             'reference_number', $2::text,
             'processing_claim_id', $3::text
           )
         ) AS res`,
        [wh.rows[0].id, bookingCo.reference_code, claimId]
      );
      return p.rows[0].res;
    });
    assert.equal(settle.outcome, 'confirmed_and_settled');

    const entries = await db.query<{ account_code: string; entry_direction: string; amount: string }>(
      `SELECT le.account_code, le.entry_direction, le.amount::text
       FROM public.ledger_entries le
       JOIN public.financial_transactions ft ON ft.id = le.transaction_id
       WHERE ft.reference_id = $1::uuid
       ORDER BY le.account_code`,
      [bookingCo.reservation_id]
    );
    assert.deepEqual(entries.rows, [
      { account_code: '1010', entry_direction: 'DEBIT', amount: '600.00' },
      { account_code: '2010', entry_direction: 'CREDIT', amount: '570.00' },
      { account_code: '4010', entry_direction: 'CREDIT', amount: '30.00' },
    ]);

    const reconSummary = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { is_healthy: boolean; total_discrepancies: number } }>(
        `SELECT public.get_financial_reconciliation_summary($1::uuid) AS res`,
        [ORG_A]
      );
      return r.rows[0].res;
    });
    assert.equal(reconSummary.is_healthy, true);
    assert.equal(reconSummary.total_discrepancies, 0);
  });

  await db.close();
  console.log(`\nValidation Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
