// ==============================================================================
// LockaCourt — Post-Login Routing Tests
// File: tests/frontend/auth-routing.test.ts
// ==============================================================================

import assert from 'node:assert/strict';

import {
  PLAYER_ACCOUNTS_DISABLED_NOTICE,
  resolvePostAuthDestination,
} from '../../src/lib/authRouting';
import type { AccountCapabilities } from '../../src/types/ecosystem';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

function makeCapabilities(overrides: Partial<AccountCapabilities> = {}): AccountCapabilities {
  return {
    user_id: 'user-1',
    email: 'user@example.com',
    has_player_profile: false,
    has_org_membership: false,
    is_club_officer: false,
    active_club_memberships_count: 0,
    org_roles: [],
    club_roles: [],
    ...overrides,
  };
}

console.log('\n=== LockaCourt Post-Login Routing Tests ===\n');

test('player-only account goes to the Player Portal', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_player_profile: true }),
    entryAccountType: 'neutral',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/player', notice: null });
});

test('partner-only account with an organization goes to /admin', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_org_membership: true }),
    entryAccountType: 'neutral',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/admin', notice: null });
});

test('partner-only account without an organization goes to /admin/clubs', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ is_club_officer: true }),
    entryAccountType: 'neutral',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/admin/clubs', notice: null });
});

test('dual-role neutral sign-in lands on the partner area, even with old player sign-up intent', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_player_profile: true, has_org_membership: true }),
    accountIntent: 'player',
    entryAccountType: 'neutral',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/admin', notice: null });
});

test('dual-role neutral sign-in without an organization lands on /admin/clubs', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_player_profile: true, is_club_officer: true }),
    accountIntent: 'player',
    entryAccountType: 'neutral',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/admin/clubs', notice: null });
});

test('dual-role explicit player sign-in goes to the Player Portal', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_player_profile: true, has_org_membership: true }),
    entryAccountType: 'player',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/player', notice: null });
});

test('player-only sign-in with player flag off shows a notice and stays on the page', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_player_profile: true }),
    entryAccountType: 'neutral',
    playerAccountsEnabled: false,
  });
  assert.equal(result.path, null);
  assert.equal(result.notice, PLAYER_ACCOUNTS_DISABLED_NOTICE);
});

test('dual-role explicit player sign-in with player flag off shows a notice', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_player_profile: true, has_org_membership: true }),
    entryAccountType: 'player',
    playerAccountsEnabled: false,
  });
  assert.equal(result.path, null);
  assert.equal(result.notice, PLAYER_ACCOUNTS_DISABLED_NOTICE);
});

test('dual-role neutral sign-in still goes to the partner area with player flag off', () => {
  const result = resolvePostAuthDestination({
    capabilities: makeCapabilities({ has_player_profile: true, has_org_membership: true }),
    entryAccountType: 'neutral',
    playerAccountsEnabled: false,
  });
  assert.deepEqual(result, { path: '/admin', notice: null });
});

test('demo sessions go to /admin', () => {
  const result = resolvePostAuthDestination({
    capabilities: null,
    entryAccountType: 'neutral',
    isDemo: true,
    playerAccountsEnabled: false,
  });
  assert.deepEqual(result, { path: '/admin', notice: null });
});

test('new player sign-up with no profile yet goes to the Player Portal', () => {
  const result = resolvePostAuthDestination({
    capabilities: null,
    accountIntent: 'player',
    entryAccountType: 'player',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/player', notice: null });
});

test('neutral sign-in with no capability signal defaults to /admin', () => {
  const result = resolvePostAuthDestination({
    capabilities: null,
    accountIntent: null,
    entryAccountType: 'neutral',
    playerAccountsEnabled: true,
  });
  assert.deepEqual(result, { path: '/admin', notice: null });
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);

if (failed > 0) {
  process.exit(1);
}
