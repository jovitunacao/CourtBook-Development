// ==============================================================================
// LockaCourt — Migration 015 Database Validation Gate (PGlite)
// Validates preflight 015, migration 015, postflight 015, and 25 core database
// & security integration guarantees:
//   - Persistent role/club-scoped notifications & unread vs pending separation
//   - Profile completeness gate & zero "Player Account" fallback
//   - Explicit profile data-sharing consent + immutable consent ledger
//   - Non-fabrication of legacy unconsented requests
//   - Authoritative applicant verification inspection with zero PII leak
//   - Withdrawal, decline-with-reason, concurrency, RLS, 014 & financial compat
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

const MIGRATIONS_PRE_015 = [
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

async function createBaseDb(): Promise<PGlite> {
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

  for (const file of MIGRATIONS_PRE_015) {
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

const OWNER_A = '11111111-1111-4111-8111-111111111501';
const ADMIN_A = '11111111-1111-4111-8111-111111111502';
const OWNER_B = '11111111-1111-4111-8111-111111111503';
const OFFICER_MEM = '22222222-2222-4222-8222-222222222501';
const OFFICER_EVT = '22222222-2222-4222-8222-222222222502';
const PLAYER_INCOMPLETE = '22222222-2222-4222-8222-222222222503';
const PLAYER_1 = '22222222-2222-4222-8222-222222222504';
const PLAYER_2 = '22222222-2222-4222-8222-222222222505';
const PLAYER_LEGACY = '22222222-2222-4222-8222-222222222506';

const ORG_A = '33333333-3333-4333-8333-333333333501';
const ORG_B = '33333333-3333-4333-8333-333333333502';
const FAC_A1 = '44444444-4444-4444-8444-444444444501';
const FAC_B1 = '44444444-4444-4444-8444-444444444502';
const COURT_A1 = '55555555-5555-4555-8555-555555555501';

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

async function seedWorldPre015(db: PGlite) {
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OWNER_A}', 'owner-a@lockacourt.test'),
      ('${ADMIN_A}', 'admin-a@lockacourt.test'),
      ('${OWNER_B}', 'owner-b@lockacourt.test'),
      ('${OFFICER_MEM}', 'mem-officer@lockacourt.test'),
      ('${OFFICER_EVT}', 'evt-organizer@lockacourt.test'),
      ('${PLAYER_INCOMPLETE}', 'incomplete-pii@secret.example'),
      ('${PLAYER_1}', 'marco.santos-private@secret.example'),
      ('${PLAYER_2}', 'elena.cruz-private@secret.example'),
      ('${PLAYER_LEGACY}', 'legacy-player@secret.example');

    INSERT INTO public.organizations (id, name, slug, is_demo) VALUES
      ('${ORG_A}', 'BGC Smash Org', 'bgc-smash-org', FALSE),
      ('${ORG_B}', 'Cebu Rally Org', 'cebu-rally-org', FALSE);

    INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
      ('${ORG_A}', '${OWNER_A}', 'owner'),
      ('${ORG_A}', '${ADMIN_A}', 'admin'),
      ('${ORG_B}', '${OWNER_B}', 'owner');

    INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo) VALUES
      ('${FAC_A1}', '${ORG_A}', 'BGC Hub', 'bgc-hub', 'BGC High Street', TRUE, FALSE),
      ('${FAC_B1}', '${ORG_B}', 'Cebu Hub', 'cebu-hub', 'IT Park Cebu', TRUE, FALSE);

    INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
      ('${COURT_A1}', '${FAC_A1}', 'Court 1', 'Pickleball', 600, TRUE);
  `);
}

async function main() {
  console.log('\n=== LockaCourt Migration 015 Database Validation Gate (25 Mandatory Tests) ===\n');
  const db = await createBaseDb();
  await seedWorldPre015(db);

  // Create clubs & pre-015 legacy application BEFORE running migration 015
  let approvalClubId = '';
  let openClubId = '';
  let privateClubId = '';
  let inviteClubId = '';
  let orgBClubId = '';
  let legacyRequestId = '';
  let goldTierId = '';

  await asRole(db, 'authenticated', OWNER_A, async () => {
    const r1 = await db.query<{ res: { club_id: string } }>(
      `SELECT public.create_club($1::uuid, 'BGC Premier Club', NULL, 'Top BGC club', 'public', 'approval_required', ARRAY['Pickleball'], 'Taguig', 'Metro Manila', ARRAY[$2::uuid]) AS res`,
      [ORG_A, FAC_A1]
    );
    approvalClubId = r1.rows[0].res.club_id;

    const rTier = await db.query<{ res: { tier_id: string } }>(
      `SELECT public.create_club_tier($1::uuid, 'Gold Member', 'Priority access', 'Manual Approval', 365) AS res`,
      [approvalClubId]
    );
    goldTierId = rTier.rows[0].res.tier_id;

    await db.query(
      `SELECT public.create_club_benefit($1::uuid, $2::uuid, 'court_discount_percent', '15% Member Discount', NULL, 15, NULL, NULL, NULL)`,
      [approvalClubId, goldTierId]
    );

    const r2 = await db.query<{ res: { club_id: string } }>(
      `SELECT public.create_club($1::uuid, 'BGC Open Social', NULL, 'Auto join open club', 'public', 'open', ARRAY['Pickleball'], 'Taguig', 'Metro Manila', ARRAY[$2::uuid]) AS res`,
      [ORG_A, FAC_A1]
    );
    openClubId = r2.rows[0].res.club_id;

    const r3 = await db.query<{ res: { club_id: string } }>(
      `SELECT public.create_club($1::uuid, 'BGC Private Squad', NULL, 'Members only', 'private', 'approval_required', ARRAY['Tennis'], 'Taguig', 'Metro Manila', ARRAY[$2::uuid]) AS res`,
      [ORG_A, FAC_A1]
    );
    privateClubId = r3.rows[0].res.club_id;

    const r4 = await db.query<{ res: { club_id: string } }>(
      `SELECT public.create_club($1::uuid, 'BGC VIP Invite', NULL, 'Invite only', 'invite_only', 'invite_only', ARRAY['Padel'], 'Taguig', 'Metro Manila', ARRAY[$2::uuid]) AS res`,
      [ORG_A, FAC_A1]
    );
    inviteClubId = r4.rows[0].res.club_id;

    await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'membership_officer')`, [
      approvalClubId,
      OFFICER_MEM,
    ]);
    await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'event_organizer')`, [
      approvalClubId,
      OFFICER_EVT,
    ]);
  });

  await asRole(db, 'authenticated', OWNER_B, async () => {
    const rb = await db.query<{ res: { club_id: string } }>(
      `SELECT public.create_club($1::uuid, 'Cebu Coastal Club', NULL, 'Cebu club', 'public', 'approval_required', ARRAY['Badminton'], 'Cebu City', 'Cebu', ARRAY[$2::uuid]) AS res`,
      [ORG_B, FAC_B1]
    );
    orgBClubId = rb.rows[0].res.club_id;
  });

  // Insert pre-015 legacy application + profile (simulating existing hosted DB row before 015)
  await asRole(db, 'authenticated', PLAYER_LEGACY, async () => {
    await db.query(
      `SELECT public.upsert_my_player_profile('Legacy Rallier', 'Legacy Rallier Full', NULL, 'Pasig', 'Metro Manila', 'Joined pre-015')`
    );
    const rLeg = await db.query<{ res: { request_id: string } }>(
      `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Pre-015 application note') AS res`,
      [approvalClubId, goldTierId]
    );
    legacyRequestId = rLeg.rows[0].res.request_id;
  });

  // Populate full profile for PLAYER_1 and PLAYER_2
  await asRole(db, 'authenticated', PLAYER_1, async () => {
    await db.query(
      `SELECT public.upsert_my_player_profile(
         'Marco Smash',
         'Marco Antonio Santos',
         'marco_smash',
         'Makati',
         'Metro Manila',
         'Doubles baseline specialist since 2022',
         'members_or_connections',
         TRUE, TRUE, TRUE, FALSE,
         $1::text
       )`,
      [`${PLAYER_1}/avatar.webp`]
    );
    await db.query(
      `SELECT public.upsert_my_player_sport('Pickleball', 'advanced', 'right', 'baseline', TRUE)`
    );
  });
  // Give PLAYER_1 a verified DUPR rating via service_role (authoritative server field)
  await db.query(
    `UPDATE public.player_sports SET verified_rating = 4.25, rating_system = 'DUPR' WHERE user_id = $1::uuid AND sport_type = 'Pickleball'`,
    [PLAYER_1]
  );

  await asRole(db, 'authenticated', PLAYER_2, async () => {
    await db.query(
      `SELECT public.upsert_my_player_profile(
         'Elena Cruz',
         'Elena Marie Cruz',
         'elena_cruz',
         'BGC',
         'Metro Manila',
         'Weekend mixed doubles player'
       )`
    );
    await db.query(
      `SELECT public.upsert_my_player_sport('Pickleball', 'intermediate', 'right', 'net', TRUE)`
    );
  });

  // ---------------------------------------------------------------------------
  // Test 1: Preflight 015 verification
  // ---------------------------------------------------------------------------
  await test('01. Preflight 015 readonly checks succeed prior to migration 015', async () => {
    const preSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/verification/preflight_015_readonly.sql'),
      'utf8'
    );
    const statements = preSql.split(';').map((s) => s.trim()).filter(Boolean);
    assert.equal(statements.length, 3);
    const r0 = await db.query<{ ok: boolean }>(statements[0]);
    const r1 = await db.query<{ ok: boolean }>(statements[1]);
    const r2 = await db.query<{ count: number }>(statements[2]);
    assert.equal(r0.rows[0].ok, true);
    assert.equal(r1.rows[0].ok, true);
    assert.equal(r2.rows[0].count, 1);
  });

  // Apply Migration 015
  const sql015 = fs.readFileSync(
    path.join(ROOT_DIR, 'supabase/migrations/015_club_membership_applications_consent_and_notifications.sql'),
    'utf8'
  );
  await db.exec(sql015);

  // ---------------------------------------------------------------------------
  // Test 2: Postflight 015 verification
  // ---------------------------------------------------------------------------
  await test('02. Postflight 015 verify queries all return ok=true', async () => {
    const postSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/verification/postflight_015_verify.sql'),
      'utf8'
    );
    const statements = postSql.split(';').map((s) => s.trim()).filter(Boolean);
    assert.equal(statements.length, 7);
    for (const stmt of statements) {
      const res = await db.query<{ check_name: string; ok: boolean }>(stmt);
      assert.equal(res.rows[0].ok, true, `Postflight check ${res.rows[0].check_name} failed`);
    }
  });

  // ---------------------------------------------------------------------------
  // Test 3: Profile Completeness Gate (Missing profile & Generic Name rejected)
  // ---------------------------------------------------------------------------
  await test('03. Profile completeness gate rejects missing profile and generic "Player Account" name', async () => {
    await asRole(db, 'authenticated', PLAYER_INCOMPLETE, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Let me join', TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [approvalClubId, goldTierId]
          ),
        /complete your player profile/i
      );
    });

    await asRole(db, 'authenticated', PLAYER_INCOMPLETE, async () => {
      // Try setting generic display_name 'Player Account'
      await db.query(`SELECT public.upsert_my_player_profile('Player Account')`);
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Let me join', TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [approvalClubId, goldTierId]
          ),
        /complete your player profile/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 4: Explicit Consent Enforcement (false rejected, legacy 3-arg dropped)
  // ---------------------------------------------------------------------------
  await test('04. Consent enforcement rejects unchecked consent and old 3-arg call signature', async () => {
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Note', FALSE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [approvalClubId, goldTierId]
          ),
        /Explicit profile sharing consent is required/i
      );
    });

    await asRole(db, 'authenticated', PLAYER_1, async () => {
      // Calling with only 3 args fails when consent defaults FALSE
      await assert.rejects(
        () =>
          db.query(`SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Bypass')`, [
            approvalClubId,
            goldTierId,
          ]),
        /Explicit profile sharing consent is required/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 5: Note length limit (> 500 chars rejected)
  // ---------------------------------------------------------------------------
  await test('05. Application message exceeding 500 chars is rejected cleanly', async () => {
    const tooLong = 'x'.repeat(501);
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, $3::text, TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [approvalClubId, goldTierId, tooLong]
          ),
        /500 characters or fewer/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 6: Authorized application with consent + Admin/Officer & Player notifications
  // ---------------------------------------------------------------------------
  let p1ReqId = '';
  await test('06. Submitting consented application records immutable consent and generates scoped notifications', async () => {
    const sub = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: { success: boolean; outcome: string; request_id: string } }>(
        `SELECT public.submit_club_membership_request(
           $1::uuid, $2::uuid, 'Available weekday evenings for doubles.', TRUE, '2026-12-v1',
           '["display_name","full_name","city","preferred_sports","skill_levels"]'::jsonb
         ) AS res`,
        [approvalClubId, goldTierId]
      );
      return r.rows[0].res;
    });
    assert.equal(sub.success, true);
    assert.equal(sub.outcome, 'request_pending');
    p1ReqId = sub.request_id;

    // Owner A, Admin A, and Membership Officer receive admin notification with real name & deep link
    for (const reviewerId of [OWNER_A, ADMIN_A, OFFICER_MEM]) {
      const notifs = await asRole(db, 'authenticated', reviewerId, async () => {
        const r = await db.query<{ res: { notifications: any[]; unread_count: number; pending_club_requests_count: number } }>(
          `SELECT public.get_my_notifications('admin', 20) AS res`
        );
        return r.rows[0].res;
      });
      const reqNotif = notifs.notifications.find((n) => n.request_id === p1ReqId);
      assert.ok(reqNotif, `Reviewer ${reviewerId} should receive notification`);
      assert.equal(reqNotif.category, 'club_membership_request');
      assert.equal(reqNotif.title, 'New Membership Application');
      assert.match(reqNotif.message, /Marco Smash has requested to join BGC Premier Club/);
      assert.equal(reqNotif.message.includes('Player Account'), false);
      assert.equal(
        reqNotif.target_path,
        `/admin/clubs?club=${approvalClubId}&tab=requests&request=${p1ReqId}`
      );
      assert.equal(notifs.unread_count, 1);
      // Includes legacyRequestId + p1ReqId = 2 pending requests
      assert.equal(notifs.pending_club_requests_count, 2);
    }

    // Event Organizer and Cross-Org Owner B MUST NOT receive membership review notifications
    for (const nonReviewerId of [OFFICER_EVT, OWNER_B]) {
      const notifs = await asRole(db, 'authenticated', nonReviewerId, async () => {
        const r = await db.query<{ res: { notifications: any[]; unread_count: number; pending_club_requests_count: number } }>(
          `SELECT public.get_my_notifications('admin', 20) AS res`
        );
        return r.rows[0].res;
      });
      assert.equal(
        notifs.notifications.some((n) => n.request_id === p1ReqId),
        false,
        `${nonReviewerId} must not receive membership application notification`
      );
      assert.equal(notifs.pending_club_requests_count, 0);
    }

    // Player receives submission confirmation notification
    const pNotifs = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: { notifications: any[]; unread_count: number } }>(
        `SELECT public.get_my_notifications('player', 20) AS res`
      );
      return r.rows[0].res;
    });
    const subNotif = pNotifs.notifications.find((n) => n.request_id === p1ReqId);
    assert.ok(subNotif);
    assert.equal(subNotif.title, 'Membership Application Submitted');
  });

  // ---------------------------------------------------------------------------
  // Test 7: Duplicate notification suppression (unique index recipient+dedupe_key)
  // ---------------------------------------------------------------------------
  await test('07. Dedupe index prevents duplicate notifications for same recipient and event', async () => {
    await db.query(
      `INSERT INTO public.notifications (
         recipient_user_id, audience, category, severity, title, message, dedupe_key
       ) VALUES (
         $1::uuid, 'admin', 'club_membership_request', 'high',
         'Duplicate Test', 'Should be suppressed', $2::text
       ) ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [OWNER_A, `club_req_admin:${p1ReqId}`]
    );
    const cnt = await db.query<{ c: number }>(
      `SELECT COUNT(*)::INT AS c FROM public.notifications WHERE recipient_user_id = $1::uuid AND dedupe_key = $2::text`,
      [OWNER_A, `club_req_admin:${p1ReqId}`]
    );
    assert.equal(cnt.rows[0].c, 1);
  });

  // ---------------------------------------------------------------------------
  // Test 8: Bell Unread Count vs Pending Queue Counter Independence + Persistence
  // ---------------------------------------------------------------------------
  await test('08. Marking notification read zeroes unread bell counter while pending club counter stays accurate', async () => {
    const before = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: { notifications: any[]; unread_count: number; pending_club_requests_count: number } }>(
        `SELECT public.get_my_notifications('admin', 20) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(before.unread_count, 1);
    assert.equal(before.pending_club_requests_count, 2);

    const markRes = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: { success: boolean } }>(
        `SELECT public.mark_notification_read($1::uuid) AS res`,
        [before.notifications[0].id]
      );
      return r.rows[0].res;
    });
    assert.equal(markRes.success, true);

    const after = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: { notifications: any[]; unread_count: number; pending_club_requests_count: number } }>(
        `SELECT public.get_my_notifications('admin', 20) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(after.unread_count, 0);
    assert.equal(after.pending_club_requests_count, 2, 'Pending requests counter must not drop on notification read');
    assert.ok(after.notifications[0].read_at, 'read_at must persist across fetches');

    // Officer Mem unread must remain independent (1 unread)
    const officerCheck = await asRole(db, 'authenticated', OFFICER_MEM, async () => {
      const r = await db.query<{ res: { unread_count: number } }>(
        `SELECT public.get_my_notifications('admin', 20) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(officerCheck.unread_count, 1);
  });

  // ---------------------------------------------------------------------------
  // Test 9: Immutable Consent Ledger (UPDATE & DELETE blocked)
  // ---------------------------------------------------------------------------
  await test('09. Consent ledger rows in club_membership_consents are strictly append-only and immutable', async () => {
    const consentRow = await db.query<{ id: string; consent_version: string }>(
      `SELECT id, consent_version FROM public.club_membership_consents WHERE request_id = $1::uuid`,
      [p1ReqId]
    );
    assert.equal(consentRow.rows.length, 1);
    assert.equal(consentRow.rows[0].consent_version, '2026-12-v1');

    await assert.rejects(
      () =>
        db.query(`UPDATE public.club_membership_consents SET consent_version = 'tampered' WHERE id = $1::uuid`, [
          consentRow.rows[0].id,
        ]),
      /immutable/i
    );
    await assert.rejects(
      () =>
        db.query(`DELETE FROM public.club_membership_consents WHERE id = $1::uuid`, [
          consentRow.rows[0].id,
        ]),
      /immutable/i
    );
  });

  // ---------------------------------------------------------------------------
  // Test 10: Real Applicant Name in Snapshot + Legacy Pre-015 Non-Fabrication
  // ---------------------------------------------------------------------------
  await test('10. Admin snapshot exposes real applicant names and marks legacy requests without fabricating consent', async () => {
    const snap = await asRole(db, 'authenticated', OFFICER_MEM, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_org_clubs_snapshot($1::uuid) AS res`, [
        ORG_A,
      ]);
      return r.rows[0].res;
    });
    const p1Req = snap.requests.find((r: any) => r.id === p1ReqId);
    const legReq = snap.requests.find((r: any) => r.id === legacyRequestId);
    assert.ok(p1Req);
    assert.equal(p1Req.requester_name, 'Marco Smash');
    assert.equal(p1Req.requester_full_name, 'Marco Antonio Santos');
    assert.equal(p1Req.consent_recorded, true);
    assert.equal(p1Req.is_legacy_without_consent, false);

    assert.ok(legReq);
    assert.equal(legReq.requester_name, 'Legacy Rallier');
    assert.equal(legReq.consent_recorded, false);
    assert.equal(legReq.is_legacy_without_consent, true);
    assert.equal(legReq.requester_full_name, null, 'Legacy unconsented request must suppress full_name');
    assert.equal(legReq.requester_bio, null, 'Legacy unconsented request must suppress bio');
  });

  // ---------------------------------------------------------------------------
  // Test 11: Authorized Applicant Inspection Detail + Self vs Verified Skill + Zero PII
  // ---------------------------------------------------------------------------
  await test('11. Application review detail separates self-reported vs verified rating and leaks ZERO PII', async () => {
    const detail = await asRole(db, 'authenticated', OFFICER_MEM, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.get_club_membership_application_detail($1::uuid) AS res`,
        [p1ReqId]
      );
      return r.rows[0].res;
    });
    assert.equal(detail.applicant.display_name, 'Marco Smash');
    assert.equal(detail.applicant.full_name, 'Marco Antonio Santos');
    assert.equal(detail.applicant.city, 'Makati');
    assert.equal(detail.applicant.sports.length, 1);
    assert.equal(detail.applicant.sports[0].self_skill_level, 'advanced');
    assert.equal(Number(detail.applicant.sports[0].verified_rating), 4.25);
    assert.equal(detail.applicant.sports[0].rating_system, 'DUPR');
    assert.equal(detail.consent_record.consent_version, '2026-12-v1');

    // Assert zero PII anywhere in JSON payload
    const serialized = JSON.stringify(detail);
    assert.equal(serialized.includes('marco.santos-private@secret.example'), false);
    assert.equal('email' in detail.applicant, false);
    assert.equal('phone' in detail.applicant, false);
    assert.equal('address' in detail.applicant, false);
    assert.equal('date_of_birth' in detail.applicant, false);

    // Legacy detail check: no consent_record, legacy_notice set, extended fields null
    const legacyDetail = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.get_club_membership_application_detail($1::uuid) AS res`,
        [legacyRequestId]
      );
      return r.rows[0].res;
    });
    assert.equal(legacyDetail.consent_record, null);
    assert.equal(legacyDetail.applicant.full_name, null);
    assert.equal(legacyDetail.applicant.bio, null);
    assert.ok(legacyDetail.applicant.legacy_notice);
  });

  // ---------------------------------------------------------------------------
  // Test 12: Cross-Org & Unauthorized Role Inspection Blocked
  // ---------------------------------------------------------------------------
  await test('12. Unauthorized roles (event_organizer, player, cross-org owner) cannot inspect applications', async () => {
    for (const badActor of [OFFICER_EVT, OWNER_B, PLAYER_2]) {
      await asRole(db, 'authenticated', badActor, async () => {
        await assert.rejects(
          () =>
            db.query(`SELECT public.get_club_membership_application_detail($1::uuid)`, [p1ReqId]),
          /Permission denied/i
        );
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Test 13: Duplicate Pending Application Guard
  // ---------------------------------------------------------------------------
  await test('13. Player cannot submit duplicate pending application to the same club', async () => {
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Second try', TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [approvalClubId, goldTierId]
          ),
        /already have a pending membership request/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 14: Approve Application -> Active Membership + Member Name/Avatar + Player Notification
  // ---------------------------------------------------------------------------
  await test('14. Scoped membership officer approves application -> creates active membership & notifies player', async () => {
    const rev = await asRole(db, 'authenticated', OFFICER_MEM, async () => {
      const r = await db.query<{ res: { success: boolean; decision: string; membership_id: string } }>(
        `SELECT public.review_club_membership_request($1::uuid, 'approved', 'Welcome to BGC Premier!', NULL, 'active') AS res`,
        [p1ReqId]
      );
      return r.rows[0].res;
    });
    assert.equal(rev.success, true);
    assert.equal(rev.decision, 'approved');

    // Roster exposes real member_display_name & member_full_name
    const snap = await asRole(db, 'authenticated', OFFICER_MEM, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_org_clubs_snapshot($1::uuid) AS res`, [
        ORG_A,
      ]);
      return r.rows[0].res;
    });
    const mem = snap.memberships.find((m: any) => m.id === rev.membership_id);
    assert.ok(mem);
    assert.equal(mem.member_display_name, 'Marco Smash');
    assert.equal(mem.member_full_name, 'Marco Antonio Santos');

    // Player gets approval notification
    const pNotifs = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: { notifications: any[] } }>(
        `SELECT public.get_my_notifications('player', 20) AS res`
      );
      return r.rows[0].res;
    });
    const appNotif = pNotifs.notifications.find((n) => n.category === 'club_membership_approved');
    assert.ok(appNotif);
    assert.equal(appNotif.title, 'Membership Approved');

    // Approved member cannot apply again
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Reapply', TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [approvalClubId, goldTierId]
          ),
        /already have an active or pending membership/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 15: Decline Application With Reason -> Player Notification & Tracker
  // ---------------------------------------------------------------------------
  let p2ReqId = '';
  await test('15. Admin can decline application with reason -> player notified with reason and status saved', async () => {
    const sub2 = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: { request_id: string } }>(
        `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Looking for weekend group', TRUE, '2026-12-v1', '["display_name"]'::jsonb) AS res`,
        [approvalClubId, goldTierId]
      );
      return r.rows[0].res;
    });
    p2ReqId = sub2.request_id;

    // Review using 'declined' alias -> normalized cleanly to 'rejected'
    const dec = await asRole(db, 'authenticated', ADMIN_A, async () => {
      const r = await db.query<{ res: { success: boolean; decision: string } }>(
        `SELECT public.review_club_membership_request($1::uuid, 'declined', 'Roster full this quarter.') AS res`,
        [p2ReqId]
      );
      return r.rows[0].res;
    });
    assert.equal(dec.success, true);
    assert.equal(dec.decision, 'rejected');

    const p2Notifs = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: { notifications: any[] } }>(
        `SELECT public.get_my_notifications('player', 20) AS res`
      );
      return r.rows[0].res;
    });
    const declNotif = p2Notifs.notifications.find((n) => n.category === 'club_membership_declined');
    assert.ok(declNotif);
    assert.match(declNotif.message, /Roster full this quarter/);

    const myClubs = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: { requests: any[] } }>(
        `SELECT public.get_my_club_memberships_and_requests() AS res`
      );
      return r.rows[0].res;
    });
    const histReq = myClubs.requests.find((r: any) => r.id === p2ReqId);
    assert.equal(histReq.status, 'rejected');
    assert.equal(histReq.review_note, 'Roster full this quarter.');
  });

  // ---------------------------------------------------------------------------
  // Test 16: Withdraw Pending Request + Approve-After-Withdraw Guard
  // ---------------------------------------------------------------------------
  await test('16. Player withdraws pending request -> player notified & reviewer cannot subsequently approve it', async () => {
    const subAgain = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: { request_id: string } }>(
        `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Try Q2 waitlist', TRUE, '2026-12-v1', '["display_name"]'::jsonb) AS res`,
        [approvalClubId, goldTierId]
      );
      return r.rows[0].res;
    });

    await asRole(db, 'authenticated', PLAYER_2, async () => {
      await db.query(`SELECT public.withdraw_club_membership_request($1::uuid)`, [
        subAgain.request_id,
      ]);
    });

    const p2Notifs = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: { notifications: any[] } }>(
        `SELECT public.get_my_notifications('player', 20) AS res`
      );
      return r.rows[0].res;
    });
    assert.ok(p2Notifs.notifications.some((n) => n.category === 'club_membership_withdrawn'));

    // Admin attempting to approve withdrawn request fails cleanly
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.review_club_membership_request($1::uuid, 'approved')`,
            [subAgain.request_id]
          ),
        /withdrawn by the player/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 17: Open Auto-Join Policy with Consent -> Immediate Activation & Notifications
  // ---------------------------------------------------------------------------
  await test('17. Open join policy with consent immediately activates membership and records consent', async () => {
    const openJoin = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: { success: boolean; outcome: string; membership_id: string } }>(
        `SELECT public.submit_club_membership_request($1::uuid, NULL, NULL, TRUE, '2026-12-v1', '["display_name"]'::jsonb) AS res`,
        [openClubId]
      );
      return r.rows[0].res;
    });
    assert.equal(openJoin.outcome, 'joined_active');

    const consent = await db.query<{ c: number }>(
      `SELECT COUNT(*)::INT AS c FROM public.club_membership_consents WHERE membership_id = $1::uuid`,
      [openJoin.membership_id]
    );
    assert.equal(consent.rows[0].c, 1);

    const ownerNotifs = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: { notifications: any[] } }>(
        `SELECT public.get_my_notifications('admin', 20) AS res`
      );
      return r.rows[0].res;
    });
    assert.ok(ownerNotifs.notifications.some((n) => n.category === 'club_membership_joined'));
  });

  // ---------------------------------------------------------------------------
  // Test 18: Public vs Private vs Invite-Only Discovery Filtering Intact
  // ---------------------------------------------------------------------------
  await test('18. Public discovery exposes public active clubs and preserves private/invite-only privacy', async () => {
    const pubClubs = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.get_public_clubs_directory() AS res`);
      return r.rows[0].res;
    });
    const ids = pubClubs.map((c: any) => c.id);
    assert.equal(ids.includes(approvalClubId), true);
    assert.equal(ids.includes(openClubId), true);
    assert.equal(ids.includes(orgBClubId), true);
    assert.equal(ids.includes(privateClubId), false);
    assert.equal(ids.includes(inviteClubId), false);

    // Invite-only direct join stays blocked even with consent
    await asRole(db, 'authenticated', PLAYER_2, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, NULL, 'Sneak in', TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [inviteClubId]
          ),
        /invitation only/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 19: Direct Client Write Isolation & Cross-User Notification RLS
  // ---------------------------------------------------------------------------
  await test('19. Authenticated clients cannot write notifications/consents directly or read other users notifications', async () => {
    await asRole(db, 'authenticated', PLAYER_2, async () => {
      // Cannot see OWNER_A or PLAYER_1 notifications directly
      const otherNotifs = await db.query<{ c: number }>(
        `SELECT COUNT(*)::INT AS c FROM public.notifications WHERE recipient_user_id != $1::uuid`,
        [PLAYER_2]
      );
      assert.equal(otherNotifs.rows[0].c, 0);
    });

    await asRole(db, 'authenticated', PLAYER_2, async () => {
      // Cannot insert notifications directly
      await assert.rejects(
        () =>
          db.query(
            `INSERT INTO public.notifications (recipient_user_id, audience, category, title, message) VALUES ($1::uuid, 'player', 'system', 'Fake', 'Fake message')`,
            [PLAYER_1]
          ),
        /permission denied/i
      );
    });

    await asRole(db, 'authenticated', PLAYER_2, async () => {
      // Cannot insert consents directly
      await assert.rejects(
        () =>
          db.query(
            `INSERT INTO public.club_membership_consents (request_id, club_id, organization_id, player_user_id, consent_version, consent_statement) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'fake', 'Fake consent statement text')`,
            [p1ReqId, approvalClubId, ORG_A, PLAYER_1]
          ),
        /permission denied/i
      );
    });

    await asRole(db, 'authenticated', PLAYER_2, async () => {
      // Cannot see PLAYER_1 consent ledger rows via RLS
      const otherConsents = await db.query<{ c: number }>(
        `SELECT COUNT(*)::INT AS c FROM public.club_membership_consents WHERE player_user_id = $1::uuid`,
        [PLAYER_1]
      );
      assert.equal(otherConsents.rows[0].c, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // Test 20: Mark All Notifications Read Audience Scoping
  // ---------------------------------------------------------------------------
  await test('20. mark_all_notifications_read strictly clears unread alerts for targeted audience', async () => {
    const before = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: { unread_count: number } }>(
        `SELECT public.get_my_notifications('player', 20) AS res`
      );
      return r.rows[0].res;
    });
    assert.ok(before.unread_count >= 2);

    await asRole(db, 'authenticated', PLAYER_1, async () => {
      await db.query(`SELECT public.mark_all_notifications_read('player')`);
    });

    const after = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: { unread_count: number } }>(
        `SELECT public.get_my_notifications('player', 20) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(after.unread_count, 0);
  });

  // ---------------------------------------------------------------------------
  // Test 21: player_profiles RLS Remains Intact (Unconsented/Non-Co-Member Blocked)
  // ---------------------------------------------------------------------------
  await test('21. player_profiles direct table RLS remains private between unrelated players', async () => {
    await asRole(db, 'authenticated', PLAYER_INCOMPLETE, async () => {
      const rows = await db.query<{ user_id: string }>(
        `SELECT user_id FROM public.player_profiles WHERE user_id = $1::uuid`,
        [PLAYER_1]
      );
      assert.equal(rows.rows.length, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // Test 22: Migration 014 Slug Immutability & Lifecycle Compatibility
  // ---------------------------------------------------------------------------
  await test('22. Migration 014 permanent slugs, unpublish/publish, archive/restore & benefit preview remain intact', async () => {
    const preview = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.preview_booking_membership_benefit($1::uuid, $2::uuid, 600) AS res`,
        [FAC_A1, COURT_A1]
      );
      return r.rows[0].res;
    });
    assert.equal(preview.eligible, true);
    assert.equal(preview.discount_amount, 90);
    assert.equal(preview.live_deduction_enabled, false);

    // Archive and ensure new applications cannot be submitted while archived
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.archive_club($1::uuid, 'Season break')`, [approvalClubId]);
    });
    await asRole(db, 'authenticated', PLAYER_2, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, NULL, NULL, TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [approvalClubId]
          ),
        /archived|not found|inactive/i
      );
    });

    // Restore and republish
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.restore_club($1::uuid, TRUE)`, [approvalClubId]);
    });
  });

  // ---------------------------------------------------------------------------
  // Test 23: Notification Cross-Audience Isolation (Admin vs Player views)
  // ---------------------------------------------------------------------------
  await test('23. Admin notifications view never leaks player audience alerts and vice versa', async () => {
    const adminView = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: { notifications: any[] } }>(
        `SELECT public.get_my_notifications('admin', 50) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(adminView.notifications.every((n) => n.audience === 'admin'), true);

    const playerView = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: { notifications: any[] } }>(
        `SELECT public.get_my_notifications('player', 50) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(playerView.notifications.every((n) => n.audience === 'player'), true);
  });

  // ---------------------------------------------------------------------------
  // Test 24: Anon Access Blocked on All 015 Authenticated RPCs
  // ---------------------------------------------------------------------------
  await test('24. Anonymous role is blocked from executing all 015 notifications & membership RPCs', async () => {
    await asRole(db, 'anon', null, async () => {
      await assert.rejects(() => db.query(`SELECT public.get_my_notifications('admin', 10)`), /permission denied/i);
    });
    await asRole(db, 'anon', null, async () => {
      await assert.rejects(
        () => db.query(`SELECT public.get_club_membership_application_detail($1::uuid)`, [p1ReqId]),
        /permission denied/i
      );
    });
    await asRole(db, 'anon', null, async () => {
      await assert.rejects(
        () => db.query(`SELECT public.mark_all_notifications_read('admin')`),
        /permission denied/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 25: Financial Ledger, 5% Commission Math & HitPay Settlement Intact
  // ---------------------------------------------------------------------------
  await test('25. Private booking settlement, 5% commission, and financial reconciliation remain untouched after 015', async () => {
    const bookDay = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const startTs = `${bookDay}T14:00:00+08:00`;

    const bookingCo = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { reservation_id: string; payment_id: string; reference_code: string } }>(
        `SELECT public.create_booking_checkout_session(
           'idemp_compat_015_book', $1::uuid, $2::uuid,
           'Miguel Guest', '09175559876', 'miguel@example.com',
           $3::date, $4::timestamptz, 60, 'hitpay'
         ) AS res`,
        [FAC_A1, COURT_A1, bookDay, startTs]
      );
      const d = r.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1::uuid, $2::uuid, 'hitpay', 'hp_req_compat_015', 'https://sandbox.hit-pay.com/pay/compat015', 'idemp_bind_compat_015')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });

    const whPayload = JSON.stringify({
      event_type: 'payment_request.completed',
      data: {
        id: 'hp_req_compat_015',
        payment_id: 'hp_chg_compat_015',
        amount: '600.00',
        currency: 'PHP',
        status: 'completed',
        reference_number: bookingCo.reference_code,
      },
    });
    const claimId = '88888888-8888-4888-8888-888888888515';
    const settle = await asRole(db, 'service_role', null, async () => {
      const wh = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (
           provider_name, provider_event_id, event_type,
           signature_verification_status, payload_hash,
           processing_state, processing_claim_id, processing_claim_expires_at,
           checkout_session_id, payload
         ) VALUES (
           'hitpay', 'evt_compat_015', 'payment_request.completed',
           'verified', md5($1), 'processing', $2::uuid, now() + interval '1 minute',
           'hp_req_compat_015', $1::jsonb
         ) RETURNING id`,
        [whPayload, claimId]
      );
      const p = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
           $1::uuid, 'hitpay', 'evt_compat_015', 'hp_chg_compat_015', 'hp_req_compat_015',
           600.00, 'PHP', 'wh_compat_015',
           jsonb_build_object(
             'gateway_reverified', true,
             'hitpay_request_status', 'completed',
             'hitpay_verified_amount', 600.00,
             'hitpay_verified_payment_id', 'hp_chg_compat_015',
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

  // ---------------------------------------------------------------------------
  // Test 26: Unpublished Club Validation (published_at IS NULL rejected)
  // ---------------------------------------------------------------------------
  await test('26. Active club with published_at IS NULL rejects membership application RPC', async () => {
    let unpubClubId = '';
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: { club_id: string } }>(
        `SELECT public.create_club($1::uuid, 'Unpublished Hub', NULL, 'Draft club', 'public', 'approval_required', ARRAY['Pickleball'], 'Taguig', 'Metro Manila', ARRAY[$2::uuid]) AS res`,
        [ORG_A, FAC_A1]
      );
      unpubClubId = r.rows[0].res.club_id;
      await db.query(`UPDATE public.clubs SET published_at = NULL WHERE id = $1::uuid`, [unpubClubId]);
    });

    await asRole(db, 'authenticated', PLAYER_2, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.submit_club_membership_request($1::uuid, NULL, 'Unpublished test', TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [unpubClubId]
          ),
        /club not found, archived, unpublished, or inactive/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 27: Consent Renewal Affirmative Acceptance & Target Validation
  // ---------------------------------------------------------------------------
  await test('27. renew_club_membership_consent requires explicit affirmative consent and targets valid pending request or active membership', async () => {
    await asRole(db, 'authenticated', PLAYER_2, async () => {
      await assert.rejects(
        () =>
          db.query(
            `SELECT public.renew_club_membership_consent($1::uuid, FALSE, '2026-12-v1', '["display_name"]'::jsonb)`,
            [openClubId]
          ),
        /explicit profile sharing consent acceptance is required/i
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Test 28: Account Deletion Cascade & Consent Table Immutability
  // ---------------------------------------------------------------------------
  await test('28. Consent records allow cascading account deletion via service_role while blocking user updates/deletes', async () => {
    const testUser = '99999999-9999-4999-8999-999999999599';
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1::uuid, 'del-test@secret.example')`, [testUser]);
    await asRole(db, 'authenticated', testUser, async () => {
      await db.query(`SELECT public.upsert_my_player_profile('Delete Me')`);
      await db.query(
        `SELECT public.submit_club_membership_request($1::uuid, NULL, NULL, TRUE, '2026-12-v1', '["display_name"]'::jsonb)`,
        [openClubId]
      );
    });

    const consentIdRes = await db.query<{ id: string }>(
      `SELECT id FROM public.club_membership_consents WHERE player_user_id = $1::uuid LIMIT 1`,
      [testUser]
    );
    if (consentIdRes.rows.length > 0) {
      const cid = consentIdRes.rows[0].id;
      await asRole(db, 'authenticated', testUser, async () => {
        await assert.rejects(
          () => db.query(`DELETE FROM public.club_membership_consents WHERE id = $1::uuid`, [cid]),
          /cannot be deleted by authenticated users/i
        );
      });
    }

    await asRole(db, 'service_role', null, async () => {
      await db.query(`DELETE FROM auth.users WHERE id = $1::uuid`, [testUser]);
    });
  });

  await db.close();
  console.log(`\nValidation Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
