// ==============================================================================
// LockaCourt — Migrations 011, 012 & 013 Database Validation Gate (PGlite)
// Validates unified capabilities, player profile privacy, blocks, cross-org
// club isolation, membership requests, non-stackable booking benefit preview,
// Open Play access restrictions, concurrency-safe matchmaking, audited score
// corrections, TV display sanitization, and QR token verification.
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
];

async function createDb(pgcryptoInExtensions: boolean = false): Promise<PGlite> {
  const db = new PGlite({
    extensions: { uuid_ossp, pgcrypto, btree_gist },
  });

  if (pgcryptoInExtensions) {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE EXTENSION IF NOT EXISTS "pgcrypto" SCHEMA extensions;
      CREATE EXTENSION IF NOT EXISTS "btree_gist";
    `);
  } else {
    await db.exec(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE EXTENSION IF NOT EXISTS "pgcrypto";
      CREATE EXTENSION IF NOT EXISTS "btree_gist";
    `);
  }

  await db.exec(`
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
    if (file === '011_player_accounts_profiles_and_rebook_readiness.sql') {
      const preflightSql = fs.readFileSync(
        path.join(ROOT_DIR, 'supabase/verification/preflight_011_013_readonly.sql'),
        'utf8'
      );
      const stmts = preflightSql.split(';').map((s) => s.trim()).filter(Boolean);
      for (const stmt of stmts) {
        const r = await db.query<{ ok: boolean }>(stmt);
        assert.equal(r.rows[0]?.ok, true, `Preflight assertion failed on: ${stmt.slice(0, 60)}`);
      }
    }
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

const OWNER_A = '11111111-1111-4111-8111-111111111101';
const OWNER_B = '11111111-1111-4111-8111-111111111102';
const PLAYER_1 = '22222222-2222-4222-8222-222222222201';
const PLAYER_2 = '22222222-2222-4222-8222-222222222202';
const PLAYER_3 = '22222222-2222-4222-8222-222222222203';
const PLAYER_4 = '22222222-2222-4222-8222-222222222204';

const ORG_A = '33333333-3333-4333-8333-333333333301';
const ORG_B = '33333333-3333-4333-8333-333333333302';
const FAC_A = '44444444-4444-4444-8444-444444444401';
const FAC_B = '44444444-4444-4444-8444-444444444402';
const COURT_A1 = '55555555-5555-4555-8555-555555555501';
const COURT_A2 = '55555555-5555-4555-8555-555555555502';

const SESS_CLUB = '66666666-6666-4666-8666-666666666601';

async function seedWorld(db: PGlite) {
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OWNER_A}', 'owner-a@lockacourt.test'),
      ('${OWNER_B}', 'owner-b@lockacourt.test'),
      ('${PLAYER_1}', 'p1@lockacourt.test'),
      ('${PLAYER_2}', 'p2@lockacourt.test'),
      ('${PLAYER_3}', 'p3@lockacourt.test'),
      ('${PLAYER_4}', 'p4@lockacourt.test');

    INSERT INTO public.organizations (id, name, slug) VALUES
      ('${ORG_A}', 'Manila Smash Org', 'manila-smash-org'),
      ('${ORG_B}', 'Cebu Rally Org', 'cebu-rally-org');

    INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
      ('${ORG_A}', '${OWNER_A}', 'owner'),
      ('${ORG_B}', '${OWNER_B}', 'owner');

    INSERT INTO public.facilities (id, organization_id, name, slug, address, is_active, is_demo) VALUES
      ('${FAC_A}', '${ORG_A}', 'BGC Hub', 'bgc-hub', 'BGC High Street', TRUE, FALSE),
      ('${FAC_B}', '${ORG_B}', 'IT Park Hub', 'it-park-hub', 'Cebu IT Park', TRUE, FALSE);

    INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
      ('${COURT_A1}', '${FAC_A}', 'Court 1', 'Pickleball', 600, TRUE),
      ('${COURT_A2}', '${FAC_A}', 'Court 2', 'Pickleball', 600, TRUE);

    INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled) VALUES
      ('${FAC_A}', '${ORG_A}', TRUE)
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
  console.log('\n=== LockaCourt Migrations 011–013 Validation Gate (PGlite) ===\n');

  const db = await createDb(true); // test hosted extensions-schema pgcrypto!
  await seedWorld(db);

  await test('1. Idempotent re-application of 011..013 and postflight check pass cleanly', async () => {
    for (const file of [
      '011_player_accounts_profiles_and_rebook_readiness.sql',
      '012_clubs_memberships_tiers_benefits_and_announcements.sql',
      '013_smart_open_play_matchmaking_attendance_and_stats.sql',
    ]) {
      await db.exec(fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8'));
    }

    const postflightSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/verification/postflight_011_013_verify.sql'),
      'utf8'
    );
    const statements = postflightSql.split(';').map((s) => s.trim()).filter(Boolean);
    for (const stmt of statements) {
      const r = await db.query<{ ok: boolean }>(stmt);
      assert.equal(r.rows[0]?.ok, true, `Postflight assertion failed on: ${stmt.slice(0, 50)}`);
    }
  });

  await test('2. Unified capabilities support overlapping owner + player identity & strict privacy/block isolation', async () => {
    // Owner A also creates a player profile -> overlapping capabilities!
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(
        `SELECT public.upsert_my_player_profile('Coach Alex', 'Alex Santos Secret Name', 'coach_alex', 'Taguig', 'Metro Manila', 'Doubles fan', 'public', TRUE, TRUE, TRUE, FALSE, NULL)`
      );
      const caps = await db.query<{ res: any }>(`SELECT public.get_my_account_capabilities() AS res`);
      assert.equal(caps.rows[0].res.has_player_profile, true);
      assert.equal(caps.rows[0].res.has_org_membership, true);
      assert.ok(caps.rows[0].res.org_roles.includes('owner'));
    });

    // Player 1 & Player 2 profiles + private Player 3
    for (const [uid, name, vis, disc] of [
      [PLAYER_1, 'Marco P', 'public', true],
      [PLAYER_2, 'Bianca L', 'public', true],
      [PLAYER_3, 'Stealth User', 'private', false],
      [PLAYER_4, 'Rico D', 'public', true],
    ] as const) {
      await asRole(db, 'authenticated', uid, async () => {
        await db.query(
          `SELECT public.upsert_my_player_profile($1, 'Private Full Name', NULL, 'Taguig', 'NCR', NULL, $2, $3, TRUE, TRUE, FALSE, NULL)`,
          [name, vis, disc]
        );
        await db.query(
          `SELECT public.upsert_my_player_sport('Pickleball', 'intermediate', 'right', 'Balanced', TRUE)`
        );
      });
    }

    // Player 1 blocks Player 2 -> Player 2 cannot see Player 1 in discovery or connect
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      await db.query(`SELECT public.block_player($1::uuid)`, [PLAYER_2]);
    });

    const p2Discovery = await asRole(db, 'authenticated', PLAYER_2, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.discover_players('Pickleball', 'Taguig', NULL, FALSE) AS res`);
      return r.rows[0].res;
    });
    assert.equal(p2Discovery.some((p) => p.user_id === PLAYER_1), false, 'Blocked player must be excluded from discovery');
    assert.equal(p2Discovery.some((p) => p.user_id === PLAYER_3), false, 'Private profile must be excluded');

    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_2, async () => {
          await db.query(`SELECT public.send_player_connection_request($1::uuid)`, [PLAYER_1]);
        }),
      /Cannot connect with this player/
    );
  });

  let clubId = '';
  let tierGoldId = '';
  let merchBenefitId = '';
  let reqId1 = '';
  let memId1 = '';
  let memQrToken = '';

  await test('3. Clubs enforce same-org facility boundary, prevent duplicate pending requests & compute non-stackable booking preview', async () => {
    // Cross-org facility attachment fails cleanly
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(
            `SELECT public.create_club($1::uuid, 'Cross Org Club', 'cross-org-club', NULL, 'public', 'approval_required', ARRAY['Pickleball'], 'Taguig', 'NCR', ARRAY[$2::uuid])`,
            [ORG_A, FAC_B]
          );
        }),
      /Cross-tenant facility assignment rejected/
    );

    const created = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club($1::uuid, 'BGC Dinkers Club', 'bgc-dinkers', 'Premier doubles club', 'public', 'approval_required', ARRAY['Pickleball'], 'Taguig', 'NCR', ARRAY[$2::uuid]) AS res`,
        [ORG_A, FAC_A]
      );
      return r.rows[0].res;
    });
    clubId = created.club_id;

    // Add tier + 2 overlapping discounts (10% vs ₱120 fixed on ₱600 -> ₱120 wins) + merch entitlement
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const t = await db.query<{ res: any }>(
        `SELECT public.create_club_tier($1::uuid, 'Gold Member', 'Priority Open Play & Perks', 'Free Manual Approval', 365) AS res`,
        [clubId]
      );
      tierGoldId = t.rows[0].res.tier_id;

      await db.query(
        `SELECT public.create_club_benefit($1::uuid, $2::uuid, 'court_discount_percent', '10% Off Court Rate', NULL, 10, NULL, NULL, NULL)`,
        [clubId, tierGoldId]
      );
      await db.query(
        `SELECT public.create_club_benefit($1::uuid, $2::uuid, 'court_discount_fixed', 'PHP 120 Off Booking', NULL, NULL, 120, NULL, NULL)`,
        [clubId, tierGoldId]
      );
      const m = await db.query<{ res: any }>(
        `SELECT public.create_club_benefit($1::uuid, $2::uuid, 'merchandise_entitlement', 'Welcome Club Dri-Fit', NULL, NULL, NULL, 1, 'LockaCourt Dri-Fit Tee') AS res`,
        [clubId, tierGoldId]
      );
      merchBenefitId = m.rows[0].res.benefit_id;
    });

    // Player 1 submits membership request -> duplicate pending request rejected
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Love morning doubles!') AS res`,
        [clubId, tierGoldId]
      );
      reqId1 = r.rows[0].res.request_id;
    });

    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_1, async () => {
          await db.query(
            `SELECT public.submit_club_membership_request($1::uuid, $2::uuid, 'Duplicate try')`,
            [clubId, tierGoldId]
          );
        }),
      /already have a pending membership request/i
    );

    // Owner approves request -> membership created + LCMEM_ QR token issued
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const rev = await db.query<{ res: any }>(
        `SELECT public.review_club_membership_request($1::uuid, 'approved', 'Welcome aboard!', $2::uuid, 'active') AS res`,
        [reqId1, tierGoldId]
      );
      memId1 = rev.rows[0].res.membership_id;
    });

    // Non-stackable preview on ₱600 booking -> highest discount ₱120 wins (not 60+120=180)
    const preview = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.preview_booking_membership_benefit($1::uuid, $2::uuid, 600) AS res`,
        [FAC_A, COURT_A1]
      );
      return r.rows[0].res;
    });
    assert.equal(preview.eligible, true);
    assert.equal(preview.preview_only, true);
    assert.equal(preview.live_deduction_enabled, false);
    assert.equal(Number(preview.discount_amount), 120);
    assert.equal(Number(preview.preview_final_amount), 480);

    // Merch redemption respects allowance_quantity = 1
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.redeem_club_benefit($1::uuid, $2::uuid, 1, 'Size L')`, [merchBenefitId, memId1]);
    });
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(`SELECT public.redeem_club_benefit($1::uuid, $2::uuid, 1, 'Second attempt')`, [merchBenefitId, memId1]);
        }),
      /already fully redeemed/i
    );

    // Fetch Player 1 membership QR & verify at FAC_A vs reject at FAC_B
    const myClubs = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_my_club_memberships_and_requests() AS res`);
      return r.rows[0].res;
    });
    memQrToken = myClubs.memberships[0].membership_qr_token;
    assert.match(memQrToken, /^LCMEM_/);

    const qrValid = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.verify_ecosystem_qr_pass($1::uuid, $2::text) AS res`,
        [FAC_A, memQrToken]
      );
      return r.rows[0].res;
    });
    assert.equal(qrValid.valid, true);
    assert.equal(qrValid.qr_type, 'club_membership');

    const qrWrongFac = await asRole(db, 'authenticated', OWNER_B, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.verify_ecosystem_qr_pass($1::uuid, $2::text) AS res`,
        [FAC_B, memQrToken]
      );
      return r.rows[0].res;
    });
    assert.equal(qrWrongFac.valid, false);
  });

  await test('4. Smart Open Play enforces club restriction, LCOP check-in, no double-booked players, idempotent completion & audited corrections', async () => {
    // Create & publish a members-only smart_balanced Open Play session
    await db.exec(`
      INSERT INTO public.open_play_sessions (
        id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
        session_date, start_time, end_time, registration_opens_at, registration_closes_at,
        price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by,
        club_id, access_scope
      ) VALUES (
        '${SESS_CLUB}', '${ORG_A}', '${FAC_A}', 'Club Night Smart Doubles', 'Pickleball', 'all_levels', 'smart_balanced',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour', now() + interval '12 hours',
        0.00, 'PHP', 2, 16, 'draft', FALSE, '${OWNER_A}',
        '${clubId}', 'members_only'
      );
      INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id) VALUES
        ('${SESS_CLUB}', '${ORG_A}', '${FAC_A}', '${COURT_A1}'),
        ('${SESS_CLUB}', '${ORG_A}', '${FAC_A}', '${COURT_A2}');
    `);

    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.publish_open_play_session($1::uuid)`, [SESS_CLUB]);
    });

    // Non-member Player 2 cannot join members_only session!
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_2, async () => {
          await db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [SESS_CLUB]);
        }),
      /restricted to active club members/i
    );

    // Approve Player 2, 3, 4 into club (making it an open join or approving manually)
    for (const pid of [PLAYER_2, PLAYER_3, PLAYER_4]) {
      let rid = '';
      await asRole(db, 'authenticated', pid, async () => {
        const r = await db.query<{ res: any }>(`SELECT public.submit_club_membership_request($1::uuid, NULL, NULL) AS res`, [clubId]);
        rid = r.rows[0].res.request_id;
      });
      await asRole(db, 'authenticated', OWNER_A, async () => {
        await db.query(`SELECT public.review_club_membership_request($1::uuid, 'approved', NULL, NULL, 'active')`, [rid]);
      });
    }

    // All 4 join & check in via LCOP QR / user
    for (const pid of [PLAYER_1, PLAYER_2, PLAYER_3, PLAYER_4]) {
      await asRole(db, 'authenticated', pid, async () => {
        await db.query(`SELECT public.join_free_open_play_session($1::uuid)`, [SESS_CLUB]);
      });
    }

    const attRows = await db.query<{ user_id: string; qr_token: string }>(
      `SELECT user_id, qr_token FROM public.open_play_attendance WHERE session_id = $1::uuid`,
      [SESS_CLUB]
    );
    assert.equal(attRows.rows.length, 4);
    for (const row of attRows.rows) {
      assert.match(row.qr_token, /^LCOP_/);
      await asRole(db, 'authenticated', OWNER_A, async () => {
        const ci = await db.query<{ res: any }>(
          `SELECT public.checkin_open_play_participant($1::uuid, NULL, $2::text, NULL, NULL) AS res`,
          [FAC_A, row.qr_token]
        );
        assert.equal(ci.rows[0].res.attendance_status, 'waiting');
      });
    }

    // Create Match 1 on COURT_A1 -> blocks assigning any same player or COURT_A1 concurrently
    let matchId = '';
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const m = await db.query<{ res: any }>(
        `SELECT public.create_open_play_match($1::uuid, $2::uuid, ARRAY[$3::uuid, $4::uuid], ARRAY[$5::uuid, $6::uuid], 'smart_balanced') AS res`,
        [SESS_CLUB, COURT_A1, PLAYER_1, PLAYER_2, PLAYER_3, PLAYER_4]
      );
      matchId = m.rows[0].res.match_id;
    });

    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(
            `SELECT public.create_open_play_match($1::uuid, $2::uuid, ARRAY[$3::uuid, $4::uuid], ARRAY[$5::uuid, $6::uuid], 'smart_balanced')`,
            [SESS_CLUB, COURT_A2, PLAYER_1, PLAYER_2, PLAYER_3, PLAYER_4]
          );
        }),
      /checked in and available|already assigned/i
    );

    // Complete Match 1 twice -> idempotent stats update (1 win for Team A, 0 double counting)
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.complete_open_play_match($1::uuid, 11, 7, 1)`, [matchId]);
      const replay = await db.query<{ res: any }>(`SELECT public.complete_open_play_match($1::uuid, 11, 7, NULL) AS res`, [matchId]);
      assert.equal(replay.rows[0].res.idempotent_replay, true);
    });

    let p1Stats = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_my_player_stats_and_history() AS res`);
      return r.rows[0].res;
    });
    assert.equal(p1Stats.sport_stats[0].matches_played, 1);
    assert.equal(p1Stats.sport_stats[0].wins, 1);
    assert.equal(p1Stats.sport_stats[0].points_for, 11);

    // Audited score correction flips winner cleanly without duplicating matches_played
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(
        `SELECT public.correct_open_play_match_score($1::uuid, 9, 11, 'Referee sheet transpose fix')`,
        [matchId]
      );
    });
    p1Stats = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_my_player_stats_and_history() AS res`);
      return r.rows[0].res;
    });
    assert.equal(p1Stats.sport_stats[0].matches_played, 1);
    assert.equal(p1Stats.sport_stats[0].wins, 0);
    assert.equal(p1Stats.sport_stats[0].losses, 1);
    assert.equal(p1Stats.sport_stats[0].points_for, 9);

    // Direct client mutation on player_sport_stats fails cleanly
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', PLAYER_1, async () => {
          await db.query(`UPDATE public.player_sport_stats SET wins = 999 WHERE user_id = $1::uuid`, [PLAYER_1]);
        }),
      /permission denied/i
    );

    // Sanitized TV Display returns zero emails/phone/PII and authorizes via token
    let tvToken = '';
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const t = await db.query<{ res: any }>(`SELECT public.issue_open_play_tv_token($1::uuid) AS res`, [SESS_CLUB]);
      tvToken = t.rows[0].res.tv_token;
    });
    const tvData = await asRole(db, 'anon', null, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.get_sanitized_open_play_tv_display($1::uuid, $2::text) AS res`,
        [SESS_CLUB, tvToken]
      );
      return r.rows[0].res;
    });
    assert.equal(tvData.title, 'Club Night Smart Doubles');
    assert.equal(JSON.stringify(tvData).includes('lockacourt.test'), false);

    // Non-token anon rejected
    await assert.rejects(
      () =>
        asRole(db, 'anon', null, async () => {
          await db.query(`SELECT public.get_sanitized_open_play_tv_display($1::uuid, 'bad_tok')`, [SESS_CLUB]);
        }),
      /Valid TV display token/
    );
  });

  await test('5. members_or_connections privacy hides from strangers even when discoverable, allows shared club members & accepted connections', async () => {
    const MEMBER_PRIV = '22222222-2222-4222-8222-222222222205';
    const STRANGER = '22222222-2222-4222-8222-222222222206';
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'priv@lockacourt.test'), ($2, 'stranger@lockacourt.test')`, [MEMBER_PRIV, STRANGER]);

    await asRole(db, 'authenticated', MEMBER_PRIV, async () => {
      await db.query(
        `SELECT public.upsert_my_player_profile('Lowkey Member', 'Lowkey Full', NULL, 'Taguig', 'NCR', NULL, 'members_or_connections', TRUE, TRUE, TRUE, FALSE, NULL)`
      );
      await db.query(
        `SELECT public.upsert_my_player_sport('Pickleball', 'intermediate', 'right', 'Balanced', TRUE)`
      );
    });
    await asRole(db, 'authenticated', STRANGER, async () => {
      await db.query(
        `SELECT public.upsert_my_player_profile('Stranger Player', 'Stranger Full', NULL, 'Taguig', 'NCR', NULL, 'public', TRUE, TRUE, TRUE, FALSE, NULL)`
      );
      await db.query(
        `SELECT public.upsert_my_player_sport('Pickleball', 'intermediate', 'right', 'Balanced', TRUE)`
      );
    });

    // Stranger cannot discover MEMBER_PRIV despite discoverable = TRUE
    const strangerList = await asRole(db, 'authenticated', STRANGER, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.discover_players('Pickleball', 'Taguig', NULL, FALSE) AS res`);
      return r.rows[0].res;
    });
    assert.equal(strangerList.some((p) => p.user_id === MEMBER_PRIV), false, 'Stranger must not see members_or_connections profile');

    // Approve MEMBER_PRIV into Club 1 -> PLAYER_1 (also Club 1 member) CAN see MEMBER_PRIV
    let reqPriv = '';
    await asRole(db, 'authenticated', MEMBER_PRIV, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.submit_club_membership_request($1::uuid, NULL, NULL) AS res`, [clubId]);
      reqPriv = r.rows[0].res.request_id;
    });
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.review_club_membership_request($1::uuid, 'approved', NULL, NULL, 'active')`, [reqPriv]);
    });

    const peerMemberList = await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.discover_players('Pickleball', 'Taguig', NULL, FALSE) AS res`);
      return r.rows[0].res;
    });
    assert.equal(peerMemberList.some((p) => p.user_id === MEMBER_PRIV), true, 'Shared active club member should see members_or_connections profile');

    // Accepted connection also grants visibility to an accepted connection outside the club
    let connId = '';
    await asRole(db, 'authenticated', MEMBER_PRIV, async () => {
      const c = await db.query<{ res: any }>(`SELECT public.send_player_connection_request($1::uuid) AS res`, [STRANGER]);
      connId = c.rows[0].res.id;
    });
    await asRole(db, 'authenticated', STRANGER, async () => {
      await db.query(`SELECT public.respond_player_connection_request($1::uuid, 'accepted')`, [connId]);
    });
    const strangerAfterAccept = await asRole(db, 'authenticated', STRANGER, async () => {
      const r = await db.query<{ res: any[] }>(`SELECT public.discover_players('Pickleball', 'Taguig', NULL, FALSE) AS res`);
      return r.rows[0].res;
    });
    assert.equal(strangerAfterAccept.some((p) => p.user_id === MEMBER_PRIV), true, 'Accepted connection should see members_or_connections profile');
  });

  await test('6. Club officer roles are strictly scoped by role and club, prevent escalation, and block org staff/cross-org links', async () => {
    const MEM_OFF = '77777777-7777-4777-8777-777777777701';
    const EVT_ORG = '77777777-7777-4777-8777-777777777702';
    const CLUB_MOD = '77777777-7777-4777-8777-777777777703';
    const ORG_STAFF = '77777777-7777-4777-8777-777777777704';
    const CLUB_2_ID_RES = await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_club($1::uuid, 'Second BGC Club', 'second-bgc-club', NULL, 'public', 'approval_required', ARRAY['Pickleball'], 'Taguig', 'NCR', ARRAY[$2::uuid]) AS res`,
        [ORG_A, FAC_A]
      );
      return r.rows[0].res.club_id as string;
    });

    await db.query(
      `INSERT INTO auth.users (id, email) VALUES
         ($1, 'memoff@lockacourt.test'),
         ($2, 'evtorg@lockacourt.test'),
         ($3, 'mod@lockacourt.test'),
         ($4, 'orgstaff@lockacourt.test')`,
      [MEM_OFF, EVT_ORG, CLUB_MOD, ORG_STAFF]
    );
    await db.query(
      `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, 'staff')`,
      [ORG_A, ORG_STAFF]
    );

    // Owner assigns scoped officers on Club 1 ONLY
    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'membership_officer')`, [clubId, MEM_OFF]);
      await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'event_organizer')`, [clubId, EVT_ORG]);
      await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'club_moderator')`, [clubId, CLUB_MOD]);
    });

    // Org 'staff' must NOT receive club admin snapshot for ORG_A
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', ORG_STAFF, async () => {
          await db.query(`SELECT public.get_org_clubs_snapshot($1::uuid)`, [ORG_A]);
        }),
      /Not authorized/i
    );

    // membership_officer snapshot only sees Club 1, NOT Club 2, and has email masked
    const memOffSnap = await asRole(db, 'authenticated', MEM_OFF, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_org_clubs_snapshot($1::uuid) AS res`, [ORG_A]);
      return r.rows[0].res;
    });
    assert.equal(memOffSnap.clubs.length, 1);
    assert.equal(memOffSnap.clubs[0].id, clubId);
    assert.equal(memOffSnap.clubs.some((c: any) => c.id === CLUB_2_ID_RES), false);
    assert.equal(
      memOffSnap.officers.every((o: any) => !o.email && !String(o.display_name || '').includes('@')),
      true
    );

    // membership_officer cannot escalate (assign officers / create tiers / manage Club 2)
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', MEM_OFF, async () => {
          await db.query(`SELECT public.assign_club_officer($1::uuid, $2::uuid, 'club_admin')`, [clubId, MEM_OFF]);
        }),
      /owners\/admins or club admins/i
    );
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', MEM_OFF, async () => {
          await db.query(`SELECT public.create_club_tier($1::uuid, 'Platinum', NULL, NULL, NULL)`, [clubId]);
        }),
      /requires organization or club admin permission/i
    );
    // membership_officer CANNOT approve or manage Club 2 requests
    let c2ReqId = '';
    await asRole(db, 'authenticated', PLAYER_1, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.submit_club_membership_request($1::uuid, NULL, NULL) AS res`, [CLUB_2_ID_RES]);
      c2ReqId = r.rows[0].res.request_id;
    });
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', MEM_OFF, async () => {
          await db.query(`SELECT public.review_club_membership_request($1::uuid, 'approved', NULL, NULL, 'active')`, [c2ReqId]);
        }),
      /Permission denied/i
    );

    // Owner approves Club 2 membership, then verify membership_officer scoped to Club 1 still cannot touch Club 2 membership
    let memId2 = '';
    await asRole(db, 'authenticated', OWNER_A, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.review_club_membership_request($1::uuid, 'approved', NULL, NULL, 'active') AS res`, [c2ReqId]);
      memId2 = r.rows[0].res.membership_id;
    });
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', MEM_OFF, async () => {
          await db.query(`SELECT public.update_club_membership_status($1::uuid, 'paused', NULL, NULL)`, [memId2]);
        }),
      /Permission denied/i
    );

    // event_organizer can create Club 1 event, CANNOT approve memberships or see requests/memberships/audit in snapshot
    const evtSnap = await asRole(db, 'authenticated', EVT_ORG, async () => {
      const r = await db.query<{ res: any }>(`SELECT public.get_org_clubs_snapshot($1::uuid) AS res`, [ORG_A]);
      return r.rows[0].res;
    });
    assert.equal(evtSnap.requests.length, 0);
    assert.equal(evtSnap.memberships.length, 0);
    assert.equal(evtSnap.audit_events.length, 0);

    await asRole(db, 'authenticated', EVT_ORG, async () => {
      const ev = await db.query<{ res: any }>(
        `SELECT public.create_club_event($1::uuid, 'Saturday Socials', 'Club rally', 'Pickleball', 'BGC', now() + interval '2 days', NULL, 'members', NULL, NULL) AS res`,
        [clubId]
      );
      assert.equal(ev.rows[0].res.success, true);
    });
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', EVT_ORG, async () => {
          await db.query(`SELECT public.review_club_membership_request($1::uuid, 'approved', NULL, NULL, 'active')`, [c2ReqId]);
        }),
      /Permission denied/i
    );

    // Cross-org Open Play session link inside create_club_event must fail
    const SESS_ORG_B = '66666666-6666-4666-8666-666666666699';
    await db.exec(`
      INSERT INTO public.open_play_sessions (
        id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
        session_date, start_time, end_time, registration_opens_at, registration_closes_at,
        price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by
      ) VALUES (
        '${SESS_ORG_B}', '${ORG_B}', '${FAC_B}', 'Org B Event', 'Pickleball', 'all_levels', 'winners_stay',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 2),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour', now() + interval '12 hours',
        0.00, 'PHP', 2, 12, 'draft', FALSE, '${OWNER_B}'
      );
    `);
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(
            `SELECT public.create_club_event($1::uuid, 'Cross Org Link', NULL, 'Pickleball', 'BGC', now() + interval '1 day', NULL, 'public', NULL, $2::uuid)`,
            [clubId, SESS_ORG_B]
          );
        }),
      /same organization/i
    );

    // club_moderator can post announcements in Club 1, CANNOT create events or manage memberships
    await asRole(db, 'authenticated', CLUB_MOD, async () => {
      const an = await db.query<{ res: any }>(
        `SELECT public.create_club_announcement($1::uuid, 'Mod Notice', 'Please bring balls', 'members', NULL, FALSE) AS res`,
        [clubId]
      );
      assert.equal(an.rows[0].res.success, true);
    });
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', CLUB_MOD, async () => {
          await db.query(
            `SELECT public.create_club_event($1::uuid, 'Unauthorized Event', NULL, 'Pickleball', NULL, now() + interval '1 day', NULL, 'members', NULL, NULL)`,
            [clubId]
          );
        }),
      /Permission denied/i
    );
  });

  await test('7. Paid Open Play enforces club restriction in checkout hold, preserves 5% commission, and score correction syncs attendance streaks', async () => {
    const SESS_PAID_CLUB = '66666666-6666-4666-8666-666666666602';
    const NON_MEM = '22222222-2222-4222-8222-222222222209';
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'nonmem@lockacourt.test')`, [NON_MEM]);

    await db.exec(`
      INSERT INTO public.open_play_sessions (
        id, organization_id, facility_id, title, sport_type, skill_level, rotation_mode,
        session_date, start_time, end_time, registration_opens_at, registration_closes_at,
        price_per_participant, currency, min_participants, max_participants, status, is_demo, created_by,
        club_id, access_scope
      ) VALUES (
        '${SESS_PAID_CLUB}', '${ORG_A}', '${FAC_A}', 'Paid Club Masters', 'Pickleball', 'all_levels', 'winners_stay',
        ((now() AT TIME ZONE 'Asia/Manila')::date + 3),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 3)::text || ' 18:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        ((((now() AT TIME ZONE 'Asia/Manila')::date + 3)::text || ' 20:00:00')::timestamp AT TIME ZONE 'Asia/Manila'),
        now() - interval '1 hour', now() + interval '12 hours',
        250.00, 'PHP', 2, 8, 'draft', FALSE, '${OWNER_A}',
        '${clubId}', 'members_only'
      );
      INSERT INTO public.open_play_session_courts (session_id, organization_id, facility_id, court_id) VALUES
        ('${SESS_PAID_CLUB}', '${ORG_A}', '${FAC_A}', '${COURT_A2}');
    `);

    await asRole(db, 'authenticated', OWNER_A, async () => {
      await db.query(`SELECT public.publish_open_play_session($1::uuid)`, [SESS_PAID_CLUB]);
    });
    // Verify configure_open_play_session_access rejects members_only with NULL club_id
    await assert.rejects(
      () =>
        asRole(db, 'authenticated', OWNER_A, async () => {
          await db.query(`SELECT public.configure_open_play_session_access($1::uuid, 'members_only', NULL, NULL, NULL, NULL, TRUE)`, [SESS_PAID_CLUB]);
        }),
      /Select a club assigned to this facility/i
    );

    // Paid checkout hold must reject non-member!
    await assert.rejects(
      () =>
        asRole(db, 'service_role', null, async () => {
          await db.query(
            `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, 'idemp_nonmem_paid', 'hitpay')`,
            [SESS_PAID_CLUB, NON_MEM]
          );
        }),
      /restricted to active club members/i
    );

    // Active member PLAYER_1 can hold & settle paid spot with intact 5% commission split (12.50 / 237.50)
    const hold = await asRole(db, 'service_role', null, async () => {
      const h = await db.query<{ res: any }>(
        `SELECT public.create_open_play_checkout_hold($1::uuid, $2::uuid, 'idemp_mem_paid_013', 'hitpay') AS res`,
        [SESS_PAID_CLUB, PLAYER_1]
      );
      const d = h.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1::uuid, NULL, 'hitpay', 'hp_req_013_paid', 'https://sandbox.hit-pay.com/pay/013paid', 'idemp_bind_013_paid')`,
        [d.payment_id]
      );
      return d;
    });

    const whPayload = JSON.stringify({
      id: 'hp_evt_013_paid',
      payment_request_id: 'hp_req_013_paid',
      payment_id: 'hp_pay_013_paid',
      status: 'completed',
      amount: '250.00',
      currency: 'PHP',
      reference_number: hold.confirmation_code,
    });
    const claimId = '88888888-8888-4888-8888-888888888813';
    const settle = await asRole(db, 'service_role', null, async () => {
      const wh = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (
           provider_name, provider_event_id, event_type,
           signature_verification_status, payload_hash,
           processing_state, processing_claim_id, processing_claim_expires_at,
           checkout_session_id, payload
         ) VALUES (
           'hitpay', 'hp_evt_013_paid', 'payment_request.completed',
           'verified', md5($1), 'processing', $2::uuid, now() + interval '1 minute',
           'hp_req_013_paid', $1::jsonb
         ) RETURNING id`,
        [whPayload, claimId]
      );
      const res = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
           $1::uuid, 'hitpay', 'hp_evt_013_paid', 'hp_pay_013_paid', 'hp_req_013_paid',
           250.00, 'PHP', 'wh_op_013_paid', $2::jsonb
         ) AS res`,
        [
          wh.rows[0].id,
          JSON.stringify({
            gateway_reverified: true,
            hitpay_verified_amount: 250.0,
            hitpay_verified_payment_id: 'hp_pay_013_paid',
            hitpay_request_status: 'completed',
            reference_number: hold.confirmation_code,
            processing_claim_id: claimId,
          }),
        ]
      );
      return res.rows[0].res;
    });
    assert.equal(settle.outcome, 'confirmed_and_settled');
    assert.equal(settle.target_type, 'open_play');

    const entries = await db.query<{ account_code: string; entry_direction: string; amount: string }>(
      `SELECT le.account_code, le.entry_direction, le.amount::text
       FROM public.ledger_entries le
       JOIN public.financial_transactions ft ON ft.id = le.transaction_id
       WHERE ft.reference_id = $1::uuid
       ORDER BY le.account_code`,
      [hold.open_play_registration_id]
    );
    assert.deepEqual(entries.rows, [
      { account_code: '1010', entry_direction: 'DEBIT', amount: '250.00' },
      { account_code: '2010', entry_direction: 'CREDIT', amount: '237.50' },
      { account_code: '4010', entry_direction: 'CREDIT', amount: '12.50' },
    ]);

    // Attendance streak sync check from Match 1 score correction (Test 4 flipped Player 1/2 from win -> loss and Player 3/4 from loss -> win)
    const syncedAtt = await db.query<{ user_id: string; wins_count: number; losses_count: number; consecutive_wins: number }>(
      `SELECT user_id, wins_count, losses_count, consecutive_wins
       FROM public.open_play_attendance
       WHERE session_id = $1::uuid`,
      [SESS_CLUB]
    );
    const p1Att = syncedAtt.rows.find((r) => r.user_id === PLAYER_1);
    const p3Att = syncedAtt.rows.find((r) => r.user_id === PLAYER_3);
    assert.equal(p1Att?.wins_count, 0);
    assert.equal(p1Att?.losses_count, 1);
    assert.equal(p1Att?.consecutive_wins, 0);
    assert.equal(p3Att?.wins_count, 1);
    assert.equal(p3Att?.losses_count, 0);
    assert.equal(p3Att?.consecutive_wins, 1);
  });

  await test('8. Existing private court booking checkout, HitPay settlement, 5% commission, and LCQ1 QR pass generation stay compatible on 001..013', async () => {
    const bookDay = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const startTs = `${bookDay}T09:00:00+08:00`;

    const bookingCo = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { reservation_id: string; payment_id: string; reference_code: string } }>(
        `SELECT public.create_booking_checkout_session(
           'idemp_compat_013_book', $1::uuid, $2::uuid,
           'Miguel Guest', '09175551234', 'miguel@example.com',
           $3::date, $4::timestamptz, 60, 'hitpay'
         ) AS res`,
        [FAC_A, COURT_A1, bookDay, startTs]
      );
      const d = r.rows[0].res;
      await db.query(
        `SELECT public.bind_provider_checkout_session($1::uuid, $2::uuid, 'hitpay', 'hp_req_compat_013', 'https://sandbox.hit-pay.com/pay/compat013', 'idemp_bind_compat_013')`,
        [d.payment_id, d.reservation_id]
      );
      return d;
    });

    const whPayload = JSON.stringify({
      event_type: 'payment_request.completed',
      data: {
        id: 'hp_req_compat_013',
        payment_id: 'hp_chg_compat_013',
        amount: '600.00',
        currency: 'PHP',
        status: 'completed',
        reference_number: bookingCo.reference_code,
      },
    });
    const claimId = '88888888-8888-4888-8888-888888888814';
    const settle = await asRole(db, 'service_role', null, async () => {
      const wh = await db.query<{ id: string }>(
        `INSERT INTO public.provider_webhook_events (
           provider_name, provider_event_id, event_type,
           signature_verification_status, payload_hash,
           processing_state, processing_claim_id, processing_claim_expires_at,
           checkout_session_id, payload
         ) VALUES (
           'hitpay', 'evt_compat_013', 'payment_request.completed',
           'verified', md5($1), 'processing', $2::uuid, now() + interval '1 minute',
           'hp_req_compat_013', $1::jsonb
         ) RETURNING id`,
        [whPayload, claimId]
      );
      const p = await db.query<{ res: any }>(
        `SELECT public.process_verified_payment_event(
           $1::uuid, 'hitpay', 'evt_compat_013', 'hp_chg_compat_013', 'hp_req_compat_013',
           600.00, 'PHP', 'wh_compat_013',
           jsonb_build_object(
             'gateway_reverified', true,
             'hitpay_request_status', 'completed',
             'hitpay_verified_amount', 600.00,
             'hitpay_verified_payment_id', 'hp_chg_compat_013',
             'reference_number', $2::text,
             'processing_claim_id', $3::text
           )
         ) AS res`,
        [wh.rows[0].id, bookingCo.reference_code, claimId]
      );
      return p.rows[0].res;
    });
    assert.equal(settle.outcome, 'confirmed_and_settled');

    const pass = await asRole(db, 'service_role', null, async () => {
      const p = await db.query<{ res: { success: boolean; pass_token: string } }>(
        `SELECT public.issue_booking_pass_for_reservation($1::uuid) AS res`,
        [bookingCo.reservation_id]
      );
      return p.rows[0].res;
    });
    assert.equal(pass.success, true);
    assert.match(pass.pass_token, /^LCQ1_/);

    // Check 5% commission on PHP 600 -> 30.00 platform revenue + 570.00 unsettled clearing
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
