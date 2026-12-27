// ==============================================================================
// LockaCourt — Modular Ecosystem Feature Flags
// Safely gates new Player Account, Clubs, Community, and Membership Benefits
// modules independently while defaulting all flags to OFF unless explicitly enabled.
// ==============================================================================

type EnvLike = Record<string, string | undefined>;

function readFlag(key: string, envOverride?: EnvLike): boolean {
  const metaEnv =
    envOverride ??
    (typeof import.meta !== 'undefined' && (import.meta as { env?: EnvLike }).env
      ? (import.meta as { env?: EnvLike }).env
      : undefined) ??
    (typeof process !== 'undefined' && process.env ? (process.env as EnvLike) : {});
  const raw = metaEnv?.[key] ?? 'false';
  return String(raw).trim().toLowerCase() === 'true';
}

export function isPlayerAccountsEnabled(envOverride?: EnvLike): boolean {
  return readFlag('VITE_PLAYER_ACCOUNTS_ENABLED', envOverride);
}

export function isClubsEnabled(envOverride?: EnvLike): boolean {
  return readFlag('VITE_CLUBS_ENABLED', envOverride);
}

export function isCommunityEnabled(envOverride?: EnvLike): boolean {
  return readFlag('VITE_COMMUNITY_ENABLED', envOverride);
}

export function isMembershipBenefitsEnabled(envOverride?: EnvLike): boolean {
  return readFlag('VITE_MEMBERSHIP_BENEFITS_ENABLED', envOverride);
}

export function isOpenPlayEcosystemEnabled(envOverride?: EnvLike): boolean {
  return readFlag('VITE_OPEN_PLAY_ENABLED', envOverride);
}

export function isRebookEnabled(envOverride?: EnvLike): boolean {
  return readFlag('VITE_REBOOK_ENABLED', envOverride);
}
