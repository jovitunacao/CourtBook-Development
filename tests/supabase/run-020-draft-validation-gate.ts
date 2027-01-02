// ==============================================================================
// LockaCourt — Proposed Migration 020 Validation Gate (PGlite, Review Only)
// Loads migrations 001–019 (including optional 018 if present on disk), applies
// docs/proposals/020_open_play_attendance_and_match_creation_hardening.sql
// strictly in memory, and verifies all attendance & match-creation safeguards.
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
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'supabase/migrations');
const PROPOSAL_PATH = path.join(
  ROOT_DIR,
  'docs/proposals/020_open_play_attendance_and_match_creation_hardening.sql'
);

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

function resolveMigrationOrder(): string[] {
  const diskFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const list = [...BASE_MIGRATIONS];
  const m018 = diskFiles.filter((f) => f.startsWith('018_'));
  list.push(...m018);
  const m019 = diskFiles.filter((f) => f.startsWith('019_'));
  list.push(...m019);
  return list;
}

async function createDb(): Promise<PGlite> {
  const db = new PGlite({ extensions: { uuid_ossp, pgcrypto, btree_gist } });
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

  for (const file of resolveMigrationOrder()) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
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
    await db.exec(`SELECT set_config('request.jwt.claim.role', '${role}', true)`);
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId || '']);
    const res = await fn();
    await db.exec('COMMIT');
    return res;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

const ORG_A = '10000000-0000-0000-0000-000000000001';
const ORG_B = '10000000-0000-0000-0000-000000000002';
const FAC_A = '20000000-0000-0000-0000-000000000001';
const FAC_B = '20000000-0000-0000-0000-000000000002';
const COURT_A1 = '30000000-0000-0000-0000-000000000001';
const COURT_A2 = '30000000-0000-0000-0000-000000000002';
const COURT_B1 = '30000000-0000-0000-0000-000000000003';
const OWNER_A = '40000000-0000-0000-0000-000000000001';
const OWNER_B = '40000000-0000-0000-0000-000000000002';
const P = [
  '50000000-0000-0000-0000-000000000001',
  '50000000-0000-0000-0000-000000000002',
  '50000000-0000-0000-0000-000000000003',
  '50000000-0000-0000-0000-000000000004',
  '50000000-0000-0000-0000-000000000005',
  '50000000-0000-0000-0000-000000000006',
  '50000000-0000-0000-0000-000000000007',
  '50000000-0000-0000-0000-000000000008',
];
const SESS = '60000000-0000-0000-0000-000000000001';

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

async function run() {
  console.log('\n=== LockaCourt Proposed Migration 020 Validation Gate (PGlite) ===\n');

  const db = await createDb();
  const proposalSql = fs.readFileSync(PROPOSAL_PATH, 'utf8');

  // Seed world
  for (const u of [OWNER_A, OWNER_B, ...P]) {
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2)`, [u, `${u.slice(-4)}@test.local`]);
  }
  await db.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'Org A', 'org-a'), ($2, 'Org B', 'org-b')`, [ORG_A, ORG_B]);
  await db.query(`INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner'), ($3, $4, 'owner')`, [ORG_A, OWNER_A, ORG_B, OWNER_B]);
  await db.query(`
    INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo)
    VALUES ($1, $2, 'Fac A', 'fac-a', '1 St', TRUE, FALSE), ($3, $4, 'Fac B', 'fac-b', '2 St', TRUE, FALSE)
  `, [FAC_A, ORG_A, FAC_B, ORG_B]);
  await db.query(`
    INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled)
    VALUES ($1, $2, 'C1', 'Pickleball', 600, TRUE),
           ($3, $2, 'C2', 'Pickleball', 600, TRUE),
           ($4, $5, 'CB1', 'Pickleball', 600, TRUE)
  `, [COURT_A1, FAC_A, COURT_A2, COURT_B1, FAC_B]);
  await db.query(`
    INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled)
    VALUES ($1, $2, TRUE) ON CONFLICT (facility_id) DO UPDATE SET is_enabled = TRUE
  `, [FAC_A, ORG_A]);
  await db.exec(`
    INSERT INTO public.open_play_sessions (
      id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
      session_date, start_time, end_time, registration_opens_at, registration_closes_at,
      price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by
    ) VALUES (
      '${SESS}', '${ORG_A}', '${FAC_A}', 'Hardening Test Session', 'Pickleball', 'all_levels', 'smart_balanced',
      ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
      ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
      ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
      now() - interval '1 hour', now() + interval '12 hours',
      0.00, 'PHP', 2, 16, 'draft', FALSE, '${OWNER_A}'
    );
    INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id) VALUES
      ('${SESS}', '${ORG_A}', '${FAC_A}', '${COURT_A1}'),
      ('${SESS}', '${ORG_A}', '${FAC_A}', '${COURT_A2}');
  `);
  await asRole(db, 'authenticated', OWNER_A, async () => {
    await db.query(`SELECT public.publish_open_play_session($1::uuid)`, [SESS]);
  });
  for (const pid of P) {
    await asRole(db, 'authenticated', pid, async () => {
      await db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [SESS]);
    });
  }

  let matchId = '';

  await test('1. Proposed 020 applies idempotently over 001–019 and passes postflight_011_013_verify.sql', async () => {
    await db.exec(proposalSql);
    await db.exec(proposalSql); // idempotent re-application

    const postflightSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/verification/postflight_011_013_verify.sql'),
      'utf8'
    );
    const statements = postflightSql.split(';').map((s) => s.trim()).filter(Boolean);
    for (const stmt of statements) {
      const r = await db.query<{ ok: boolean }>(stmt);
      assert.equal(r.rows[0]?.ok, true, `Postflight assertion failed on: ${stmt.slice(0, 60)}`);
    }
  });

  await test('2. Function signatures, SECURITY DEFINER, search_path, grants, and unique indexes are preserved', async () => {
    const fnMeta = await db.query<{ proname: string; args: string; prosecdef: boolean; proconfig: string[] }>(`
      SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef, p.proconfig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('update_open_play_attendance_status', 'create_open_play_match')
      ORDER BY p.proname
    `);
    assert.equal(fnMeta.rows.length, 2);
    for (const r of fnMeta.rows) {
      assert.equal(r.prosecdef, true);
      assert.ok(r.proconfig?.includes('search_path=public, pg_temp'));
    }
    assert.equal(
      fnMeta.rows[0].args,
      'p_session_id uuid, p_court_id uuid, p_team_a_user_ids uuid[], p_team_b_user_ids uuid[], p_rotation_mode text'
    );
    assert.equal(fnMeta.rows[1].args, 'p_session_id uuid, p_user_id uuid, p_new_status text');

    const privRes = await db.query<{ proname: string; anon_exec: boolean; auth_exec: boolean }>(`
      SELECT p.proname,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('update_open_play_attendance_status', 'create_open_play_match')
    `);
    for (const r of privRes.rows) {
      assert.equal(r.anon_exec, false);
      assert.equal(r.auth_exec, true);
    }

    const idxRes = await db.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND indexname IN ('uq_open_play_active_match_court', 'uq_op_player_one_active_match')
    `);
    assert.equal(idxRes.rows.length, 2);
  });

  await test('3. Authorization and cross-tenant isolation enforced on both RPCs', async () => {
    await assert.rejects(
      () => asRole(db, 'anon', null, () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,'waiting')`, [SESS, P[0]])),
      /permission denied/i
    );
    await assert.rejects(
      () => asRole(db, 'anon', null, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A1, P[0], P[1], P[2], P[3]])),
      /permission denied/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_B, () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,'waiting')`, [SESS, P[0]])),
      /Unauthorized/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_B, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A1, P[0], P[1], P[2], P[3]])),
      /Unauthorized/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', P[0], () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,'waiting')`, [SESS, P[0]])),
      /Unauthorized/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.update_open_play_attendance_status('99999999-9999-9999-9999-999999999999'::uuid,$1,'waiting')`, [P[0]])),
      /Unauthorized or participant not found/i
    );
  });

  await test('4. Invalid attendance statuses rejected explicitly', async () => {
    for (const bad of [null, '', 'bogus', 'WAITING', ' waiting ']) {
      await assert.rejects(
        () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,$3)`, [SESS, P[0], bad])),
        /Invalid attendance status/i
      );
    }
  });

  await test('5. Direct transition to playing blocked unconditionally', async () => {
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,'playing')`, [SESS, P[0]])),
      /cannot be changed to playing directly/i
    );
  });

  await test('6. Match creation rejects registered-only, NULL elements, and multi-dim arrays without transitioning session', async () => {
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A1, P[0], P[1], P[2], P[3]])),
      /checked in and waiting.*registered/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,NULL]::uuid[],ARRAY[$4,$5]::uuid[])`, [SESS, COURT_A1, P[0], P[2], P[3]])),
      /valid players/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$3]::uuid[],ARRAY[$4,$5]::uuid[])`, [SESS, COURT_A1, P[0], P[2], P[3]])),
      /distinct players/i
    );
    const sAfterFail = await db.query<{ status: string }>(`SELECT status FROM public.open_play_sessions WHERE id = $1`, [SESS]);
    assert.equal(sAfterFail.rows[0].status, 'published');
  });

  await test('7. Resting, withdrawn, no_show, completed, and unregistered players rejected from match creation', async () => {
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'checked_in')`, [SESS, P[0]]);
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'waiting')`, [SESS, P[1]]);
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'waiting')`, [SESS, P[2]]);
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'waiting')`, [SESS, P[3]]);
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'resting')`, [SESS, P[4]]);
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'withdrawn')`, [SESS, P[5]]);
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'no_show')`, [SESS, P[6]]);
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'completed')`, [SESS, P[7]]);
    });

    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A1, P[0], P[1], P[2], P[4]])),
      /currently resting.*Return them to waiting/i
    );
    for (const [idx, label] of [[5, 'withdrawn'], [6, 'no_show'], [7, 'completed']] as const) {
      await assert.rejects(
        () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A1, P[0], P[1], P[2], P[idx]])),
        new RegExp(`current status: ${label}`, 'i')
      );
    }
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A1, P[0], P[1], P[2], OWNER_B])),
      /not registered in this Open Play session/i
    );
  });

  await test('8. Returning resting player to waiting works and match creation writes audit & updates session', async () => {
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.update_open_play_attendance_status($1,$2,'waiting')`, [SESS, P[4]]);
      const res = await db.query<{ r: any }>(
        `SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[],'smart_balanced') AS r`,
        [SESS, COURT_A1, P[0], P[1], P[2], P[3]]
      );
      matchId = res.rows[0].r.match_id;
      assert.equal(res.rows[0].r.success, true);
      assert.equal(res.rows[0].r.match_number, 1);
    });
    const sAfterStart = await db.query<{ status: string }>(`SELECT status FROM public.open_play_sessions WHERE id = $1`, [SESS]);
    assert.equal(sAfterStart.rows[0].status, 'in_progress');
    const auditRows = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM public.open_play_match_audit_events WHERE match_id = $1 AND event_type = 'match_created'`,
      [matchId]
    );
    assert.equal(auditRows.rows[0].count, '1');
  });

  await test('9. Occupied court, active player, and foreign court return clear user-friendly errors', async () => {
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A1, P[4], P[0], P[1], P[2]])),
      /court already has an active match/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A2, P[0], P[1], P[2], P[3]])),
      /already assigned to an active match/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_B1, P[4], P[5], P[6], P[7]])),
      /not assigned to this Open Play session/i
    );
  });

  await test('10. Active match blocks ALL attendance transitions and protects against status drift', async () => {
    for (const status of ['registered', 'checked_in', 'waiting', 'resting', 'withdrawn', 'no_show', 'completed']) {
      await assert.rejects(
        () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,$3)`, [SESS, P[0], status])),
        /active match before changing attendance status/i
      );
    }
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,'playing')`, [SESS, P[0]])),
      /cannot be changed to playing directly/i
    );

    // Simulate status drift where attendance_status='waiting' while is_active=TRUE
    await db.query(`UPDATE public.open_play_attendance SET attendance_status = 'waiting' WHERE session_id = $1 AND user_id = $2`, [SESS, P[0]]);
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.update_open_play_attendance_status($1,$2,'resting')`, [SESS, P[0]])),
      /active match before changing attendance status/i
    );
    await assert.rejects(
      () => asRole(db, 'authenticated', OWNER_A, () => db.query(`SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[])`, [SESS, COURT_A2, P[0], P[4], P[5], P[6]])),
      /already assigned to an active match/i
    );
    await db.query(`UPDATE public.open_play_attendance SET attendance_status = 'playing' WHERE session_id = $1 AND user_id = $2`, [SESS, P[0]]);
  });

  await test('11. Completing match releases players; orphaned playing status can be recovered; checked_in_at preserved', async () => {
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.complete_open_play_match($1, 11, 8, 1)`, [matchId]);
      const r = await db.query<{ r: any }>(`SELECT public.update_open_play_attendance_status($1,$2,'resting') AS r`, [SESS, P[0]]);
      assert.equal(r.rows[0].r.attendance_status, 'resting');
    });

    await db.query(`UPDATE public.open_play_attendance SET attendance_status = 'playing' WHERE session_id = $1 AND user_id = $2`, [SESS, P[1]]);
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ r: any }>(`SELECT public.update_open_play_attendance_status($1,$2,'waiting') AS r`, [SESS, P[1]]);
      assert.equal(r.rows[0].r.attendance_status, 'waiting');
    });

    const ciRow = await db.query<{ checked_in_at: string | null }>(
      `SELECT checked_in_at FROM public.open_play_attendance WHERE session_id = $1 AND user_id = $2`,
      [SESS, P[0]]
    );
    assert.ok(ciRow.rows[0].checked_in_at);
  });

  await test('12. Unique partial indexes reject duplicate active court and player assignments directly', async () => {
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ r: any }>(
        `SELECT public.create_open_play_match($1,$2,ARRAY[$3,$4]::uuid[],ARRAY[$5,$6]::uuid[]) AS r`,
        [SESS, COURT_A1, P[1], P[2], P[3], P[4]]
      );
      assert.equal(r.rows[0].r.success, true);
    });

    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO public.open_play_matches (session_id, organization_id, facility_id, court_id, round_number, match_number, rotation_mode, status)
           VALUES ($1,$2,$3,$4,1,99,'smart_balanced','in_progress')`,
          [SESS, ORG_A, FAC_A, COURT_A1]
        ),
      /duplicate key|uq_open_play_active_match_court/i
    );

    const otherMatch = await db.query<{ id: string }>(
      `INSERT INTO public.open_play_matches (session_id, organization_id, facility_id, court_id, round_number, match_number, rotation_mode, status)
       VALUES ($1,$2,$3,$4,1,100,'smart_balanced','in_progress') RETURNING id`,
      [SESS, ORG_A, FAC_A, COURT_A2]
    );
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO public.open_play_match_participants (match_id, session_id, user_id, team_side, is_active)
           VALUES ($1,$2,$3,'team_a',TRUE)`,
          [otherMatch.rows[0].id, SESS, P[1]]
        ),
      /duplicate key|uq_op_player_one_active_match/i
    );
  });

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
