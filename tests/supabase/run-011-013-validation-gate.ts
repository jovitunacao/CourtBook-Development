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
      path.join(ROOT_DIR, 'supabase/migrations/postflight_011_013_verify.sql'),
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

  await db.close();
  console.log(`\nValidation Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
