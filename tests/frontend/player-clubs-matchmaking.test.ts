// ==============================================================================
// LockaCourt — Player Accounts, Clubs, Benefits & Deterministic Matchmaking Tests
// File: tests/frontend/player-clubs-matchmaking.test.ts
// ==============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isClubsEnabled,
  isCommunityEnabled,
  isMembershipBenefitsEnabled,
  isOpenPlayEcosystemEnabled,
  isPlayerAccountsEnabled,
} from '../../src/lib/featureFlags';
import {
  computeAutoNextMatchSuggestion,
  getAutoEligibleWaitingPlayers,
  getBusyCourtIds,
  getBusyPlayerIds,
  getEligibleAvailablePlayers,
  suggestAutomaticNextMatch,
  suggestMultiCourtMatches,
  suggestNextDoublesMatch,
} from '../../src/lib/matchmakingEngine';
import {
  DEFAULT_SHARED_PROFILE_FIELDS,
  MEMBERSHIP_CONSENT_STATEMENT,
  MEMBERSHIP_CONSENT_VERSION,
  getClubPublicUrl,
  isPlayerProfileCompleteForClubApplication,
  resolveClubMediaUrl,
  slugifyClubName,
} from '../../src/lib/clubsService';
import type { OpenPlayLiveBoardSnapshot, OpenPlayLiveParticipant, OpenPlayMatchRecord, PlayerProfile } from '../../src/types/ecosystem';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

function makeParticipant(
  userId: string,
  name: string,
  overrides: Partial<OpenPlayLiveParticipant> = {}
): OpenPlayLiveParticipant {
  return {
    registration_id: `reg-${userId}`,
    user_id: userId,
    display_name: name,
    confirmation_code: `OP-${userId.slice(0, 6).toUpperCase()}`,
    attendance_status: 'waiting',
    skill_level: 'intermediate',
    verified_rating: 2,
    games_played: 0,
    wins_count: 0,
    losses_count: 0,
    consecutive_wins: 0,
    last_played_at: null,
    queue_position: 1,
    fixed_partner_user_id: null,
    checked_in_at: '2026-12-10T09:00:00Z',
    ...overrides,
  };
}

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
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
  console.log('\n=== LockaCourt Ecosystem, Matchmaking & Feature Flag Frontend Tests ===\n');

  await test('1. All new feature flags default to OFF in .env.example & helpers', () => {
    const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
    assert.match(envExample, /VITE_PLAYER_ACCOUNTS_ENABLED=["']?false["']?/);
    assert.match(envExample, /VITE_CLUBS_ENABLED=["']?false["']?/);
    assert.match(envExample, /VITE_COMMUNITY_ENABLED=["']?false["']?/);
    assert.match(envExample, /VITE_MEMBERSHIP_BENEFITS_ENABLED=["']?false["']?/);
    assert.match(envExample, /VITE_OPEN_PLAY_ENABLED=["']?false["']?/);
    assert.match(envExample, /HITPAY_ENV=["']?sandbox["']?/);

    assert.equal(isPlayerAccountsEnabled({}), false);
    assert.equal(isClubsEnabled({}), false);
    assert.equal(isCommunityEnabled({}), false);
    assert.equal(isMembershipBenefitsEnabled({}), false);
    assert.equal(isOpenPlayEcosystemEnabled({}), false);

    assert.equal(isPlayerAccountsEnabled({ VITE_PLAYER_ACCOUNTS_ENABLED: 'true' }), true);
    assert.equal(isClubsEnabled({ VITE_CLUBS_ENABLED: 'true' }), true);
    assert.equal(isCommunityEnabled({ VITE_COMMUNITY_ENABLED: 'true' }), true);
    assert.equal(isMembershipBenefitsEnabled({ VITE_MEMBERSHIP_BENEFITS_ENABLED: 'true' }), true);
    assert.equal(isOpenPlayEcosystemEnabled({ VITE_OPEN_PLAY_ENABLED: 'true' }), true);
  });

  await test('2. UI components avoid forbidden browser dialogs (window.alert/open/confirm)', () => {
    const filesToCheck = [
      'src/pages/RegisterRoleSelectionPage.tsx',
      'src/pages/player/PlayerDashboardLayout.tsx',
      'src/pages/player/PlayerDashboardPage.tsx',
      'src/components/admin/ClubsManagementPage.tsx',
      'src/components/admin/OpenPlayModals.tsx',
      'src/components/admin/OpenPlayLiveConsole.tsx',
      'src/pages/OpenPlayTvDisplayPage.tsx',
      'src/pages/ClubsDirectoryPage.tsx',
      'src/pages/PublicClubPage.tsx',
      'src/pages/book/GuestDetailsPage.tsx',
      'src/components/clubs/MembershipConsentModal.tsx',
      'src/pages/PrivacyPolicyPage.tsx',
    ];
    for (const rel of filesToCheck) {
      const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.equal(src.includes('window.alert'), false, `${rel} must not use window.alert`);
      assert.equal(src.includes('window.open'), false, `${rel} must not use window.open`);
      assert.equal(src.includes('window.confirm'), false, `${rel} must not use window.confirm`);
    }
  });

  await test('3. Matchmaking excludes busy courts, no_show/withdrawn/playing players, and yields 4 distinct players', () => {
    const courts = [
      { id: 'c1', name: 'Court 1' },
      { id: 'c2', name: 'Court 2' },
    ];
    const participants: OpenPlayLiveParticipant[] = [
      makeParticipant('u1', 'Alex', { skill_level: 'advanced', verified_rating: 3 }),
      makeParticipant('u2', 'Bea', { skill_level: 'beginner', verified_rating: 1 }),
      makeParticipant('u3', 'Carl', { skill_level: 'advanced', verified_rating: 3 }),
      makeParticipant('u4', 'Dana', { skill_level: 'beginner', verified_rating: 1 }),
      makeParticipant('u5', 'Eli', { attendance_status: 'no_show' }),
      makeParticipant('u6', 'Faye', { attendance_status: 'withdrawn' }),
      makeParticipant('u7', 'Gio', { attendance_status: 'playing' }),
    ];

    const activeMatches: OpenPlayMatchRecord[] = [
      {
        id: 'm1',
        session_id: 's1',
        court_id: 'c1',
        court_name: 'Court 1',
        round_number: 1,
        match_number: 1,
        rotation_mode: 'smart_balanced',
        status: 'in_progress',
        team_a_score: null,
        team_b_score: null,
        winning_side: null,
        version: 1,
        started_at: '2026-12-10T10:00:00Z',
        completed_at: null,
        corrected_at: null,
        participants: [{ user_id: 'u7', display_name: 'Gio', team_side: 'team_a', skill_level: 'intermediate' }],
      },
    ];

    assert.equal(getBusyCourtIds(activeMatches).has('c1'), true);
    assert.equal(getBusyPlayerIds(activeMatches).has('u7'), true);

    const eligible = getEligibleAvailablePlayers(participants, activeMatches);
    assert.equal(eligible.length, 4);

    const sug = suggestNextDoublesMatch({
      rotationMode: 'smart_balanced',
      courts,
      participants,
      matches: activeMatches,
    });
    assert.ok(sug, 'Should suggest match on free court c2');
    assert.equal(sug.courtId, 'c2');
    const selectedIds = [...sug.teamA, ...sug.teamB].map((p) => p.user_id);
    assert.equal(new Set(selectedIds).size, 4, 'Must select 4 distinct players');
    assert.equal(selectedIds.includes('u5'), false);
    assert.equal(selectedIds.includes('u6'), false);
    assert.equal(selectedIds.includes('u7'), false);

    // Smart balanced pairs (Adv + Beg) vs (Adv + Beg) for rating parity
    const avgA =
      (sug.teamA[0].verified_rating! + sug.teamA[1].verified_rating!) / 2;
    const avgB =
      (sug.teamB[0].verified_rating! + sug.teamB[1].verified_rating!) / 2;
    assert.equal(avgA, avgB, 'Smart balanced should balance team average skill ratings');
  });

  await test('Automatic suggestions respect session settings, select free courts and refresh after a completed match', () => {
    const board: OpenPlayLiveBoardSnapshot = {
      session: {
        id: 's1', facility_id: 'f1', facility_name: 'QA', title: 'Balanced QA',
        sport_type: 'Pickleball', status: 'in_progress', rotation_mode: 'smart_balanced',
        winners_stay_consecutive_limit: 2, start_time: '2026-12-10T09:00:00Z',
        end_time: '2026-12-10T12:00:00Z', access_scope: 'public', club_id: null,
        min_skill_level: null, max_skill_level: null, auto_matchmaking_enabled: true,
      },
      courts: [{ id: 'c1', name: 'Court 1' }, { id: 'c2', name: 'Court 2' }],
      participants: ['u1', 'u2', 'u3', 'u4'].map((id) => makeParticipant(id, id)),
      matches: [],
    };
    const now = Date.parse('2026-12-10T10:00:00Z');
    const first = suggestAutomaticNextMatch(board, 'c2', now);
    assert.equal(first?.courtId, 'c2');
    assert.equal(new Set([...first!.teamA, ...first!.teamB].map((p) => p.user_id)).size, 4);
    board.session.auto_matchmaking_enabled = false;
    assert.equal(suggestAutomaticNextMatch(board, 'c2', now), null);
    board.session.auto_matchmaking_enabled = true;
    board.session.status = 'completed';
    assert.equal(suggestAutomaticNextMatch(board, 'c2', now), null);
    board.session.status = 'in_progress';
    board.matches = [{
      id: 'm1', session_id: 's1', court_id: 'c2', court_name: 'Court 2',
      round_number: 1, match_number: 1, rotation_mode: 'smart_balanced', status: 'in_progress',
      team_a_score: null, team_b_score: null, winning_side: null, version: 1,
      started_at: '2026-12-10T09:30:00Z', completed_at: null, corrected_at: null, participants: [],
    }];
    assert.equal(suggestAutomaticNextMatch(board, 'c2', now)?.courtId, 'c1');
    board.participants[3].attendance_status = 'playing';
    assert.equal(suggestAutomaticNextMatch(board, 'c2', now), null);
    board.matches[0].status = 'completed';
    board.participants[3].attendance_status = 'waiting';
    assert.equal(suggestAutomaticNextMatch(board, 'c2', now)?.courtId, 'c2');
  });

  await test('4. Winners Stay respects consecutive win limit & King of the Court rotates properly', () => {
    const courts = [{ id: 'c1', name: 'Court 1' }];
    const participants: OpenPlayLiveParticipant[] = [
      makeParticipant('w1', 'Win1', { consecutive_wins: 1, games_played: 1 }),
      makeParticipant('w2', 'Win2', { consecutive_wins: 1, games_played: 1 }),
      makeParticipant('ch1', 'Chal1', { games_played: 0, queue_position: 1 }),
      makeParticipant('ch2', 'Chal2', { games_played: 0, queue_position: 2 }),
      makeParticipant('ch3', 'Chal3', { games_played: 0, queue_position: 3 }),
      makeParticipant('ch4', 'Chal4', { games_played: 0, queue_position: 4 }),
    ];
    const matches: OpenPlayMatchRecord[] = [
      {
        id: 'm1',
        session_id: 's1',
        court_id: 'c1',
        court_name: 'Court 1',
        round_number: 1,
        match_number: 1,
        rotation_mode: 'winners_stay',
        status: 'completed',
        team_a_score: 11,
        team_b_score: 5,
        winning_side: 'team_a',
        version: 2,
        started_at: '2026-12-10T10:00:00Z',
        completed_at: '2026-12-10T10:15:00Z',
        corrected_at: null,
        participants: [
          { user_id: 'w1', display_name: 'Win1', team_side: 'team_a', skill_level: 'intermediate' },
          { user_id: 'w2', display_name: 'Win2', team_side: 'team_a', skill_level: 'intermediate' },
          { user_id: 'ch3', display_name: 'Chal3', team_side: 'team_b', skill_level: 'intermediate' },
          { user_id: 'ch4', display_name: 'Chal4', team_side: 'team_b', skill_level: 'intermediate' },
        ],
      },
    ];

    const underCap = suggestNextDoublesMatch({
      rotationMode: 'winners_stay',
      courts,
      participants,
      matches,
      winnersStayConsecutiveLimit: 2,
    });
    assert.ok(underCap);
    assert.deepEqual(
      underCap.teamA.map((p) => p.user_id),
      ['w1', 'w2']
    );

    // At cap (2 consecutive wins with limit 2), winners step off so waiting challengers play
    const cappedParticipants = participants.map((p) =>
      p.user_id === 'w1' || p.user_id === 'w2' ? { ...p, consecutive_wins: 2 } : p
    );
    const overCap = suggestNextDoublesMatch({
      rotationMode: 'winners_stay',
      courts,
      participants: cappedParticipants,
      matches,
      winnersStayConsecutiveLimit: 2,
    });
    assert.ok(overCap);
    const nextIds = [...overCap.teamA, ...overCap.teamB].map((p) => p.user_id);
    assert.equal(nextIds.includes('w1'), false);
    assert.equal(nextIds.includes('w2'), false);
  });

  await test('5. Fixed Partners pairs linked partners on the same team', () => {
    const courts = [{ id: 'c1', name: 'Court 1' }];
    const participants: OpenPlayLiveParticipant[] = [
      makeParticipant('p1', 'PairA1', { fixed_partner_user_id: 'p2' }),
      makeParticipant('p2', 'PairA2', { fixed_partner_user_id: 'p1' }),
      makeParticipant('p3', 'PairB1', { fixed_partner_user_id: 'p4' }),
      makeParticipant('p4', 'PairB2', { fixed_partner_user_id: 'p3' }),
    ];
    const sug = suggestNextDoublesMatch({
      rotationMode: 'fixed_partners',
      courts,
      participants,
      matches: [],
    });
    assert.ok(sug);
    const aIds = sug.teamA.map((p) => p.user_id).sort();
    const bIds = sug.teamB.map((p) => p.user_id).sort();
    assert.equal(
      (aIds.join(',') === 'p1,p2' && bIds.join(',') === 'p3,p4') ||
        (aIds.join(',') === 'p3,p4' && bIds.join(',') === 'p1,p2'),
      true
    );
  });

  await test('6. Club slug generation, public URL builder & media path validator behave deterministically', () => {
    assert.equal(slugifyClubName('BGC Pickleball Club'), 'bgc-pickleball-club');
    assert.equal(slugifyClubName('Café Smash BGC!'), 'cafe-smash-bgc');
    assert.equal(slugifyClubName('A'), 'a-club');
    assert.equal(slugifyClubName('   ---   '), 'club');
    assert.equal(getClubPublicUrl('bgc-pickleball-club'), 'https://lockacourt.com/clubs/bgc-pickleball-club');

    // Path safety checks in resolveClubMediaUrl
    assert.equal(resolveClubMediaUrl(null), null);
    assert.equal(resolveClubMediaUrl('clubs/33333333-3333-4333-8333-333333333301/44444444-4444-4444-8444-444444444401/../evil.png'), null);
    assert.equal(resolveClubMediaUrl('javascript:alert(1)'), null);
    assert.equal(resolveClubMediaUrl('https://cdn.lockacourt.test/clubs/hero.webp'), 'https://cdn.lockacourt.test/clubs/hero.webp');
  });

  await test('7. Clubs management, discovery, and public pages preserve UX improvements & security constraints', () => {
    const clubsAdminSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/admin/ClubsManagementPage.tsx'), 'utf8');
    assert.equal(clubsAdminSrc.includes('Public URL preview'), true);
    assert.equal(clubsAdminSrc.includes('Edit Club &amp; Media'), true);
    assert.equal(clubsAdminSrc.includes('Archive Club'), true);
    assert.equal(clubsAdminSrc.includes('Restore Club'), true);
    assert.equal(clubsAdminSrc.includes('setClubPublishedStatus'), true);
    assert.equal(clubsAdminSrc.includes('setClubSlug'), false, 'Create Club must not keep manual slug state');

    const playerDashSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/player/PlayerDashboardPage.tsx'), 'utf8');
    assert.equal(playerDashSrc.includes('clubsDiscoverError'), true);
    assert.equal(playerDashSrc.includes('refreshClubDiscovery'), true);
    assert.equal(playerDashSrc.includes('referrerPolicy="no-referrer"'), true);

    const directorySrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/ClubsDirectoryPage.tsx'), 'utf8');
    assert.equal(directorySrc.includes('Unable to load public clubs'), true);
    assert.equal(directorySrc.includes('referrerPolicy="no-referrer"'), true);

    const publicClubSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/PublicClubPage.tsx'), 'utf8');
    assert.equal(publicClubSrc.includes('Copy Club Link'), true);
    assert.equal(publicClubSrc.includes('referrerPolicy="no-referrer"'), true);
  });

  await test('8. Profile completeness validator rejects null, blank, or generic fallback names', () => {
    const base: PlayerProfile = {
      user_id: 'u1',
      display_name: 'Marco Smash',
      full_name: null,
      username: null,
      avatar_path: null,
      city: 'Makati',
      province: null,
      bio: null,
      profile_visibility: 'members_or_connections',
      discoverable: true,
      looking_for_games: false,
      show_stats_publicly: true,
      show_match_history_publicly: false,
      identity_qr_token: null,
      sports: [],
    };
    assert.equal(isPlayerProfileCompleteForClubApplication(null), false);
    assert.equal(isPlayerProfileCompleteForClubApplication({ ...base, display_name: '' }), false);
    assert.equal(isPlayerProfileCompleteForClubApplication({ ...base, display_name: 'Player Account' }), false);
    assert.equal(isPlayerProfileCompleteForClubApplication({ ...base, display_name: 'user' }), false);
    assert.equal(isPlayerProfileCompleteForClubApplication({ ...base, display_name: 'A' }), false);
    assert.equal(isPlayerProfileCompleteForClubApplication(base), true);
    assert.ok(MEMBERSHIP_CONSENT_VERSION.length > 0);
    assert.ok(MEMBERSHIP_CONSENT_STATEMENT.includes('authorize LockaCourt'));
    assert.equal((DEFAULT_SHARED_PROFILE_FIELDS as readonly string[]).includes('email'), false);
    assert.equal((DEFAULT_SHARED_PROFILE_FIELDS as readonly string[]).includes('phone'), false);
  });

  await test('9. Privacy policy, Membership Consent Modal, Notifications & Review UI contracts hold', () => {
    const modalSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/clubs/MembershipConsentModal.tsx'),
      'utf8'
    );
    assert.equal(modalSrc.includes('profile-incomplete-gate'), true);
    assert.equal(modalSrc.includes('membership-consent-checkbox'), true);
    assert.equal(modalSrc.includes('disabled={!consentChecked || submitting}'), true);
    assert.equal(modalSrc.includes('/privacy'), true);

    const privacySrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/PrivacyPolicyPage.tsx'), 'utf8');
    assert.equal(privacySrc.includes('Club Profile Sharing'), true);
    assert.equal(privacySrc.includes('Information Kept Strictly Private'), true);

    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
    assert.equal(appSrc.includes('path="/privacy"'), true);

    const directorySrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/ClubsDirectoryPage.tsx'), 'utf8');
    assert.equal(directorySrc.includes('MembershipConsentModal'), true);
    assert.equal(directorySrc.includes('applyClub'), true);

    const publicClubSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/PublicClubPage.tsx'), 'utf8');
    assert.equal(publicClubSrc.includes('MembershipConsentModal'), true);

    const playerDashSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/player/PlayerDashboardPage.tsx'), 'utf8');
    assert.equal(playerDashSrc.includes('MembershipConsentModal'), true);
    assert.equal(playerDashSrc.includes('return-to-club-application-btn'), true);
    assert.equal(playerDashSrc.includes('player-application-history'), true);

    const playerLayoutSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/pages/player/PlayerDashboardLayout.tsx'),
      'utf8'
    );
    assert.equal(playerLayoutSrc.includes('player-notification-trigger'), true);
    assert.equal(playerLayoutSrc.includes('player-notifications-dropdown'), true);

    const shellSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/ManagementPortalShell.tsx'),
      'utf8'
    );
    assert.equal(shellSrc.includes('clubs-pending-badge'), true);
    assert.equal(shellSrc.includes('notification-unread-badge'), true);

    const clubsAdminSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/admin/ClubsManagementPage.tsx'),
      'utf8'
    );
    assert.equal(clubsAdminSrc.includes('application-review-modal'), true);
    assert.equal(clubsAdminSrc.includes('application-decision-modal'), true);
    assert.equal(clubsAdminSrc.includes('fetchClubMembershipApplicationDetail'), true);
    assert.equal(clubsAdminSrc.includes('Self-Reported Skill'), true);
    assert.equal(clubsAdminSrc.includes('Verified Rating'), true);
  });

  await test('10. Match completion auto-suggests next matchup when 4 waiting players & court free, preserving manual overrides', () => {
    const courts = [
      { id: 'c1', name: 'Court 1' },
      { id: 'c2', name: 'Court 2' },
    ];
    const completedMatch: OpenPlayMatchRecord = {
      id: 'm-comp-1',
      session_id: 's1',
      court_id: 'c1',
      court_name: 'Court 1',
      round_number: 1,
      match_number: 1,
      rotation_mode: 'winners_stay',
      status: 'completed',
      team_a_score: 11,
      team_b_score: 7,
      winning_side: 'team_a',
      version: 2,
      started_at: '2026-12-10T10:00:00Z',
      completed_at: '2026-12-10T10:15:00Z',
      corrected_at: null,
      participants: [
        { user_id: 'u1', display_name: 'Alex', team_side: 'team_a', skill_level: 'intermediate' },
        { user_id: 'u2', display_name: 'Bea', team_side: 'team_a', skill_level: 'intermediate' },
        { user_id: 'u3', display_name: 'Carl', team_side: 'team_b', skill_level: 'intermediate' },
        { user_id: 'u4', display_name: 'Dana', team_side: 'team_b', skill_level: 'intermediate' },
      ],
    };

    const participantsAfterCompletion: OpenPlayLiveParticipant[] = [
      makeParticipant('u1', 'Alex', { attendance_status: 'waiting', games_played: 1, wins_count: 1, consecutive_wins: 1 }),
      makeParticipant('u2', 'Bea', { attendance_status: 'waiting', games_played: 1, wins_count: 1, consecutive_wins: 1 }),
      makeParticipant('u3', 'Carl', { attendance_status: 'waiting', games_played: 1, losses_count: 1, consecutive_wins: 0 }),
      makeParticipant('u4', 'Dana', { attendance_status: 'waiting', games_played: 1, losses_count: 1, consecutive_wins: 0 }),
      makeParticipant('u5', 'Eli', { attendance_status: 'checked_in', games_played: 0, queue_position: 1 }),
      makeParticipant('u6', 'Faye', { attendance_status: 'waiting', games_played: 0, queue_position: 2 }),
    ];

    // 10a. Auto-suggests immediately on the newly freed court with winners staying vs top challengers
    const suggested = computeAutoNextMatchSuggestion({
      autoMatchmakingEnabled: true,
      hasManualOverride: false,
      rotationMode: 'winners_stay',
      courts,
      participants: participantsAfterCompletion,
      matches: [completedMatch],
      completedCourtId: 'c1',
      preferredCourtId: 'c2',
      winnersStayConsecutiveLimit: 2,
    });
    assert.equal(suggested.reason, 'suggested');
    assert.ok(suggested.suggestion);
    assert.equal(suggested.suggestion.courtId, 'c1');
    assert.deepEqual(
      suggested.suggestion.teamA.map((p) => p.user_id).sort(),
      ['u1', 'u2']
    );
    assert.deepEqual(
      suggested.suggestion.teamB.map((p) => p.user_id).sort(),
      ['u5', 'u6']
    );

    // 10b. Manual override blocks auto-suggestion so organizer's selection is preserved
    const manualPreserved = computeAutoNextMatchSuggestion({
      autoMatchmakingEnabled: true,
      hasManualOverride: true,
      rotationMode: 'smart_balanced',
      courts,
      participants: participantsAfterCompletion,
      matches: [completedMatch],
      completedCourtId: 'c1',
    });
    assert.equal(manualPreserved.reason, 'manual_override');
    assert.equal(manualPreserved.suggestion, null);

    // 10c. Session auto_matchmaking_enabled === false or inactive session status disables auto-suggestion
    const disabled = computeAutoNextMatchSuggestion({
      autoMatchmakingEnabled: false,
      hasManualOverride: false,
      rotationMode: 'smart_balanced',
      courts,
      participants: participantsAfterCompletion,
      matches: [completedMatch],
      completedCourtId: 'c1',
    });
    assert.equal(disabled.reason, 'disabled');
    assert.equal(disabled.suggestion, null);

    const completedSession = computeAutoNextMatchSuggestion({
      autoMatchmakingEnabled: true,
      sessionStatus: 'completed',
      hasManualOverride: false,
      rotationMode: 'smart_balanced',
      courts,
      participants: participantsAfterCompletion,
      matches: [completedMatch],
      completedCourtId: 'c1',
    });
    assert.equal(completedSession.reason, 'disabled');
    assert.equal(completedSession.suggestion, null);

    // 10d. Fewer than 4 waiting/checked-in players (resting player is NOT auto-drafted)
    const threeWaitingOneResting: OpenPlayLiveParticipant[] = [
      makeParticipant('u1', 'Alex', { attendance_status: 'waiting' }),
      makeParticipant('u2', 'Bea', { attendance_status: 'checked_in' }),
      makeParticipant('u3', 'Carl', { attendance_status: 'waiting' }),
      makeParticipant('u4', 'Dana', { attendance_status: 'resting' }),
    ];
    const notEnough = computeAutoNextMatchSuggestion({
      autoMatchmakingEnabled: true,
      hasManualOverride: false,
      rotationMode: 'smart_balanced',
      courts,
      participants: threeWaitingOneResting,
      matches: [completedMatch],
      completedCourtId: 'c1',
    });
    assert.equal(notEnough.reason, 'insufficient_players');
    assert.equal(notEnough.suggestion, null);

    // 10e. No free court prevents auto-suggestion
    const allCourtsBusy: OpenPlayMatchRecord[] = [
      { ...completedMatch, id: 'm-active-1', court_id: 'c1', status: 'in_progress' },
      {
        ...completedMatch,
        id: 'm-active-2',
        court_id: 'c2',
        court_name: 'Court 2',
        status: 'in_progress',
        participants: [],
      },
    ];
    const noCourt = computeAutoNextMatchSuggestion({
      autoMatchmakingEnabled: true,
      hasManualOverride: false,
      rotationMode: 'smart_balanced',
      courts,
      participants: participantsAfterCompletion,
      matches: allCourtsBusy,
      completedCourtId: 'c1',
    });
    assert.equal(noCourt.reason, 'no_free_court');
    assert.equal(noCourt.suggestion, null);

    // 10f. OpenPlayLiveConsole unified multi-court wiring contract (initial load + post-match completion)
    const consoleSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/admin/OpenPlayLiveConsole.tsx'),
      'utf8'
    );
    assert.equal(consoleSrc.includes('suggestMultiCourtMatches'), true);
    assert.equal(consoleSrc.includes('sessionStatus: nextBoard.session.status'), true);
    assert.equal(consoleSrc.includes('completedCourtId: m.court_id'), true);
    assert.equal(consoleSrc.includes('manualOverrideCourtsRef.current'), true);
    assert.equal(consoleSrc.includes('manual-override-indicator'), true);
    assert.equal(consoleSrc.includes('Manual lineup override preserved.'), true);
    assert.equal(consoleSrc.includes('remaining-waiting-queue'), true);
  });

  await test('11. Multi-court matchmaking: 1 court/4 players, 2 courts/8 players, 3 courts/14 players with zero duplicates', () => {
    const now = Date.parse('2026-12-10T10:30:00Z');

    // 1 court, 4 eligible players
    const oneCourt = suggestMultiCourtMatches(
      {
        autoMatchmakingEnabled: true,
        sessionStatus: 'in_progress',
        rotationMode: 'smart_balanced',
        courts: [{ id: 'c1', name: 'Court 1' }],
        participants: ['u1', 'u2', 'u3', 'u4'].map((id, i) =>
          makeParticipant(id, `P${i + 1}`, { queue_position: i + 1 })
        ),
        matches: [],
      },
      now
    );
    assert.equal(oneCourt.suggestions.length, 1);
    assert.equal(oneCourt.remainingWaitingQueue.length, 0);
    const ids1 = oneCourt.suggestions.flatMap((s) => [...s.teamA, ...s.teamB].map((p) => p.user_id));
    assert.equal(new Set(ids1).size, 4);

    // 2 courts, 8 eligible players
    const twoCourts = suggestMultiCourtMatches(
      {
        autoMatchmakingEnabled: true,
        sessionStatus: 'in_progress',
        rotationMode: 'smart_balanced',
        courts: [
          { id: 'c1', name: 'Court 1' },
          { id: 'c2', name: 'Court 2' },
        ],
        participants: Array.from({ length: 8 }, (_, i) =>
          makeParticipant(`u${i + 1}`, `P${i + 1}`, {
            skill_level: i % 2 === 0 ? 'advanced' : 'beginner',
            verified_rating: i % 2 === 0 ? 3 : 1,
            queue_position: i + 1,
          })
        ),
        matches: [],
      },
      now
    );
    assert.equal(twoCourts.suggestions.length, 2);
    assert.equal(twoCourts.remainingWaitingQueue.length, 0);
    const ids2 = twoCourts.suggestions.flatMap((s) => [...s.teamA, ...s.teamB].map((p) => p.user_id));
    assert.equal(ids2.length, 8);
    assert.equal(new Set(ids2).size, 8, 'No duplicate players across 2 court suggestions');

    // 3 courts, 14 eligible players -> 3 full suggestions (12 players) + 2 waiting queue
    const threeCourts = suggestMultiCourtMatches(
      {
        autoMatchmakingEnabled: true,
        sessionStatus: 'in_progress',
        rotationMode: 'smart_balanced',
        courts: [
          { id: 'c1', name: 'Court 1' },
          { id: 'c2', name: 'Court 2' },
          { id: 'c3', name: 'Court 3' },
        ],
        participants: Array.from({ length: 14 }, (_, i) =>
          makeParticipant(`u${i + 1}`, `P${i + 1}`, {
            queue_position: i + 1,
            games_played: i < 12 ? 0 : 2,
          })
        ),
        matches: [],
      },
      now
    );
    assert.equal(threeCourts.suggestions.length, 3);
    const ids3 = threeCourts.suggestions.flatMap((s) => [...s.teamA, ...s.teamB].map((p) => p.user_id));
    assert.equal(ids3.length, 12);
    assert.equal(new Set(ids3).size, 12, 'No duplicate players across 3 court suggestions');
    assert.equal(threeCourts.remainingWaitingQueue.length, 2);
    assert.deepEqual(
      threeCourts.remainingWaitingQueue.map((p) => p.user_id).sort(),
      ['u13', 'u14']
    );
  });

  await test('12. Strict eligibility excludes resting, registered, withdrawn, no_show, and active match players', () => {
    const activeMatch: OpenPlayMatchRecord = {
      id: 'm-act',
      session_id: 's1',
      court_id: 'c1',
      court_name: 'Court 1',
      round_number: 1,
      match_number: 1,
      rotation_mode: 'smart_balanced',
      status: 'scheduled',
      team_a_score: null,
      team_b_score: null,
      winning_side: null,
      version: 1,
      started_at: '2026-12-10T10:00:00Z',
      completed_at: null,
      corrected_at: null,
      participants: [
        { user_id: 'u-sched', display_name: 'ScheduledPlayer', team_side: 'team_a', skill_level: 'intermediate' },
      ],
    };

    const participants = [
      makeParticipant('u-w1', 'Wait1', { attendance_status: 'waiting' }),
      makeParticipant('u-w2', 'Wait2', { attendance_status: 'checked_in' }),
      makeParticipant('u-w3', 'Wait3', { attendance_status: 'waiting' }),
      makeParticipant('u-rest', 'Resting', { attendance_status: 'resting' }),
      makeParticipant('u-reg', 'Registered', { attendance_status: 'registered' }),
      makeParticipant('u-wd', 'Withdrawn', { attendance_status: 'withdrawn' }),
      makeParticipant('u-ns', 'NoShow', { attendance_status: 'no_show' }),
      makeParticipant('u-play', 'Playing', { attendance_status: 'playing' }),
      makeParticipant('u-sched', 'ScheduledPlayer', { attendance_status: 'waiting' }),
      makeParticipant('u-w1', 'Wait1Duplicate', { attendance_status: 'waiting' }),
    ];

    const eligible = getAutoEligibleWaitingPlayers(participants, [activeMatch]);
    assert.deepEqual(
      eligible.map((p) => p.user_id),
      ['u-w1', 'u-w2', 'u-w3']
    );

    const res = suggestMultiCourtMatches({
      autoMatchmakingEnabled: true,
      sessionStatus: 'in_progress',
      rotationMode: 'smart_balanced',
      courts: [
        { id: 'c1', name: 'Court 1' },
        { id: 'c2', name: 'Court 2' },
      ],
      participants,
      matches: [activeMatch],
    });
    assert.equal(res.suggestions.length, 0);
    assert.equal(res.disabledReason, 'insufficient_players');
    assert.equal(res.remainingWaitingQueue.length, 3);
  });

  await test('13. Per-court manual overrides reserve players exclusively and detect stale overrides', () => {
    const participants = Array.from({ length: 8 }, (_, i) =>
      makeParticipant(`u${i + 1}`, `P${i + 1}`, { queue_position: i + 1 })
    );
    const courts = [
      { id: 'c1', name: 'Court 1' },
      { id: 'c2', name: 'Court 2' },
    ];

    const res = suggestMultiCourtMatches({
      autoMatchmakingEnabled: true,
      sessionStatus: 'in_progress',
      rotationMode: 'smart_balanced',
      courts,
      participants,
      matches: [],
      manualOverrides: {
        c1: { teamAIds: ['u1', 'u2'], teamBIds: ['u3', 'u4'] },
      },
    });

    assert.equal(res.suggestionsByCourt['c1'], undefined, 'Overridden court must not be overwritten');
    assert.ok(res.suggestionsByCourt['c2'], 'Non-overridden court should still auto-suggest');
    const c2Ids = [...res.suggestionsByCourt['c2'].teamA, ...res.suggestionsByCourt['c2'].teamB].map(
      (p) => p.user_id
    );
    assert.deepEqual(c2Ids.sort(), ['u5', 'u6', 'u7', 'u8']);
    assert.deepEqual(res.staleOverrideCourtIds, []);

    // If a manually selected player becomes resting, override is flagged stale
    const withResting = participants.map((p) =>
      p.user_id === 'u2' ? { ...p, attendance_status: 'resting' as const } : p
    );
    const staleRes = suggestMultiCourtMatches({
      autoMatchmakingEnabled: true,
      sessionStatus: 'in_progress',
      rotationMode: 'smart_balanced',
      courts,
      participants: withResting,
      matches: [],
      manualOverrides: {
        c1: { teamAIds: ['u1', 'u2'], teamBIds: ['u3', 'u4'] },
      },
    });
    assert.deepEqual(staleRes.staleOverrideCourtIds, ['c1']);
  });

  await test('14. Multi-court Winners Stay keeps each court winners on their own court without cross-stealing', () => {
    const courts = [
      { id: 'c1', name: 'Court 1' },
      { id: 'c2', name: 'Court 2' },
    ];
    const matches: OpenPlayMatchRecord[] = [
      {
        id: 'm1',
        session_id: 's1',
        court_id: 'c1',
        court_name: 'Court 1',
        round_number: 1,
        match_number: 1,
        rotation_mode: 'winners_stay',
        status: 'completed',
        team_a_score: 11,
        team_b_score: 8,
        winning_side: 'team_a',
        version: 2,
        started_at: '2026-12-10T09:00:00Z',
        completed_at: '2026-12-10T09:15:00Z',
        corrected_at: null,
        participants: [
          { user_id: 'w1', display_name: 'W1', team_side: 'team_a', skill_level: 'intermediate' },
          { user_id: 'w2', display_name: 'W2', team_side: 'team_a', skill_level: 'intermediate' },
          { user_id: 'l1', display_name: 'L1', team_side: 'team_b', skill_level: 'intermediate' },
          { user_id: 'l2', display_name: 'L2', team_side: 'team_b', skill_level: 'intermediate' },
        ],
      },
      {
        id: 'm2',
        session_id: 's1',
        court_id: 'c2',
        court_name: 'Court 2',
        round_number: 1,
        match_number: 2,
        rotation_mode: 'winners_stay',
        status: 'completed',
        team_a_score: 11,
        team_b_score: 6,
        winning_side: 'team_b',
        version: 2,
        started_at: '2026-12-10T09:00:00Z',
        completed_at: '2026-12-10T09:16:00Z',
        corrected_at: null,
        participants: [
          { user_id: 'l3', display_name: 'L3', team_side: 'team_a', skill_level: 'intermediate' },
          { user_id: 'l4', display_name: 'L4', team_side: 'team_a', skill_level: 'intermediate' },
          { user_id: 'w3', display_name: 'W3', team_side: 'team_b', skill_level: 'intermediate' },
          { user_id: 'w4', display_name: 'W4', team_side: 'team_b', skill_level: 'intermediate' },
        ],
      },
    ];
    const participants: OpenPlayLiveParticipant[] = [
      makeParticipant('w1', 'W1', { games_played: 1, consecutive_wins: 1 }),
      makeParticipant('w2', 'W2', { games_played: 1, consecutive_wins: 1 }),
      makeParticipant('w3', 'W3', { games_played: 1, consecutive_wins: 1 }),
      makeParticipant('w4', 'W4', { games_played: 1, consecutive_wins: 1 }),
      makeParticipant('ch1', 'C1', { games_played: 0, queue_position: 1 }),
      makeParticipant('ch2', 'C2', { games_played: 0, queue_position: 2 }),
      makeParticipant('ch3', 'C3', { games_played: 0, queue_position: 3 }),
      makeParticipant('ch4', 'C4', { games_played: 0, queue_position: 4 }),
    ];

    const res = suggestMultiCourtMatches({
      autoMatchmakingEnabled: true,
      sessionStatus: 'in_progress',
      rotationMode: 'winners_stay',
      courts,
      participants,
      matches,
      winnersStayConsecutiveLimit: 2,
    });

    assert.equal(res.suggestions.length, 2);
    assert.deepEqual(
      res.suggestionsByCourt['c1'].teamA.map((p) => p.user_id).sort(),
      ['w1', 'w2'],
      'Court 1 winners must hold Court 1'
    );
    assert.deepEqual(
      res.suggestionsByCourt['c2'].teamA.map((p) => p.user_id).sort(),
      ['w3', 'w4'],
      'Court 2 winners must hold Court 2 (not stolen as challengers on Court 1)'
    );
    const allAssigned = res.suggestions.flatMap((s) => [...s.teamA, ...s.teamB].map((p) => p.user_id));
    assert.equal(new Set(allAssigned).size, 8);
  });

  await test('15. Queue starvation prevention anchors longest-waiting rating outlier & preserves fixed pairs', () => {
    const now = Date.parse('2026-12-10T11:00:00Z');
    const participants: OpenPlayLiveParticipant[] = [
      makeParticipant('outlier', 'CompetitiveOutlier', {
        skill_level: 'competitive',
        verified_rating: 4,
        games_played: 0,
        checked_in_at: '2026-12-10T09:00:00Z',
        queue_position: 1,
      }),
      ...Array.from({ length: 7 }, (_, i) =>
        makeParticipant(`mid${i + 1}`, `Mid${i + 1}`, {
          skill_level: 'intermediate',
          verified_rating: 2,
          games_played: 0,
          checked_in_at: `2026-12-10T09:${10 + i}:00Z`,
          queue_position: i + 2,
        })
      ),
    ];

    const sug = suggestNextDoublesMatch(
      {
        rotationMode: 'skill_based',
        courts: [{ id: 'c1', name: 'Court 1' }],
        participants,
        matches: [],
      },
      now
    );
    assert.ok(sug);
    const picked = [...sug.teamA, ...sug.teamB].map((p) => p.user_id);
    assert.equal(
      picked.includes('outlier'),
      true,
      'Longest-waiting / fewest-games outlier player must not starve indefinitely'
    );

    // Fixed partners stay paired together across 2 simultaneous courts
    const fpPlayers: OpenPlayLiveParticipant[] = [
      makeParticipant('fp1a', 'FP1A', { fixed_partner_user_id: 'fp1b', queue_position: 1 }),
      makeParticipant('fp2a', 'FP2A', { fixed_partner_user_id: 'fp2b', queue_position: 2 }),
      makeParticipant('fp3a', 'FP3A', { fixed_partner_user_id: 'fp3b', queue_position: 3 }),
      makeParticipant('fp4a', 'FP4A', { fixed_partner_user_id: 'fp4b', queue_position: 4 }),
      makeParticipant('fp1b', 'FP1B', { fixed_partner_user_id: 'fp1a', queue_position: 5 }),
      makeParticipant('fp2b', 'FP2B', { fixed_partner_user_id: 'fp2a', queue_position: 6 }),
      makeParticipant('fp3b', 'FP3B', { fixed_partner_user_id: 'fp3a', queue_position: 7 }),
      makeParticipant('fp4b', 'FP4B', { fixed_partner_user_id: 'fp4a', queue_position: 8 }),
    ];
    const fpRes = suggestMultiCourtMatches(
      {
        autoMatchmakingEnabled: true,
        sessionStatus: 'in_progress',
        rotationMode: 'fixed_partners',
        courts: [
          { id: 'c1', name: 'Court 1' },
          { id: 'c2', name: 'Court 2' },
        ],
        participants: fpPlayers,
        matches: [],
      },
      now
    );
    assert.equal(fpRes.suggestions.length, 2);
    for (const s of fpRes.suggestions) {
      assert.equal(s.teamA[0].fixed_partner_user_id, s.teamA[1].user_id);
      assert.equal(s.teamB[0].fixed_partner_user_id, s.teamB[1].user_id);
    }
  });

  await test('16. Unrelated real-time refresh preserves valid court suggestions without churn', () => {
    const courts = [
      { id: 'c1', name: 'Court 1' },
      { id: 'c2', name: 'Court 2' },
    ];
    const initialParticipants = Array.from({ length: 8 }, (_, i) =>
      makeParticipant(`u${i + 1}`, `P${i + 1}`, { queue_position: i + 1 })
    );
    const first = suggestMultiCourtMatches({
      autoMatchmakingEnabled: true,
      sessionStatus: 'in_progress',
      rotationMode: 'smart_balanced',
      courts,
      participants: initialParticipants,
      matches: [],
    });
    const c1Before = [...first.suggestionsByCourt['c1'].teamA, ...first.suggestionsByCourt['c1'].teamB]
      .map((p) => p.user_id);

    // Simulate a new player checking in (unrelated update)
    const afterCheckin = [
      ...initialParticipants,
      makeParticipant('u9', 'NewPlayer', { queue_position: 9, checked_in_at: '2026-12-10T09:59:00Z' }),
    ];
    const refreshed = suggestMultiCourtMatches({
      autoMatchmakingEnabled: true,
      sessionStatus: 'in_progress',
      rotationMode: 'smart_balanced',
      courts,
      participants: afterCheckin,
      matches: [],
      preserveSuggestions: first.suggestionsByCourt,
    });
    const c1After = [...refreshed.suggestionsByCourt['c1'].teamA, ...refreshed.suggestionsByCourt['c1'].teamB]
      .map((p) => p.user_id);
    assert.deepEqual(c1After, c1Before, 'Valid unrelated Court 1 suggestion must stay steady');
    assert.deepEqual(
      refreshed.remainingWaitingQueue.map((p) => p.user_id),
      ['u9']
    );
  });

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
