import type { AccountCapabilities } from '../types/ecosystem';

export type AuthAccountType = 'partner' | 'player' | 'neutral';
export type AuthAccountIntent = 'partner' | 'player' | null;

export interface PostAuthSuccessPayload {
  capabilities: AccountCapabilities | null;
  accountIntent?: AuthAccountIntent;
  isDemo?: boolean;
}

export interface PostAuthDestination {
  path: '/admin' | '/admin/clubs' | '/player' | null;
  notice: string | null;
}

export const PLAYER_ACCOUNTS_DISABLED_NOTICE =
  'Player accounts are not enabled yet. Your sign-in worked, but the Player Portal is not available. Please use a partner account or contact support.';

function playerDestination(playerAccountsEnabled: boolean): PostAuthDestination {
  if (!playerAccountsEnabled) {
    return { path: null, notice: PLAYER_ACCOUNTS_DISABLED_NOTICE };
  }
  return { path: '/player', notice: null };
}

/**
 * Pick the landing page from the signed-in user's database capabilities.
 * The login entry point is only a tie-breaker when capabilities cannot decide.
 */
export function resolvePostAuthDestination(input: {
  capabilities: AccountCapabilities | null;
  accountIntent?: AuthAccountIntent;
  entryAccountType?: AuthAccountType;
  isDemo?: boolean;
  playerAccountsEnabled: boolean;
}): PostAuthDestination {
  const {
    capabilities,
    accountIntent = null,
    entryAccountType = 'neutral',
    isDemo = false,
    playerAccountsEnabled,
  } = input;

  // Preview demo sessions are venue staff accounts only.
  if (isDemo) {
    return { path: '/admin', notice: null };
  }

  const hasOrg = Boolean(capabilities?.has_org_membership);
  const isClubOfficer = Boolean(capabilities?.is_club_officer);
  const hasPlayerProfile = Boolean(capabilities?.has_player_profile);
  const hasKnownPartner = hasOrg || isClubOfficer;
  const hasKnownPlayer = hasPlayerProfile;

  // Dual-role users: honor an explicit player entry, otherwise use the partner area.
  // Ignore the old sign-up intent here. Neutral sign-in defaults to the partner area.
  if (hasKnownPartner && hasKnownPlayer) {
    if (entryAccountType === 'player') {
      return playerDestination(playerAccountsEnabled);
    }
    return { path: hasOrg ? '/admin' : '/admin/clubs', notice: null };
  }

  if (hasKnownPlayer) {
    return playerDestination(playerAccountsEnabled);
  }

  if (hasKnownPartner) {
    return { path: hasOrg ? '/admin' : '/admin/clubs', notice: null };
  }

  // No capability signal yet (for example, a new account without a profile row).
  if (accountIntent === 'player' || (accountIntent === null && entryAccountType === 'player')) {
    return playerDestination(playerAccountsEnabled);
  }

  return { path: '/admin', notice: null };
}
