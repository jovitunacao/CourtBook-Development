export type OpenPlayRotationMode =
  | 'four_in_four_out'
  | 'winners_stay'
  | 'paddle_rack'
  | 'manual'
  | 'skill_matched'
  | 'king_of_the_court'
  | 'round_robin'
  | 'smart_balanced'
  | 'social'
  | 'skill_based'
  | 'random'
  | 'fixed_partners'
  | 'hybrid_smart_match';

export type OpenPlaySkillLevel =
  | 'all_levels'
  | 'beginner'
  | 'intermediate'
  | 'advanced'
  | 'competitive';

export type OpenPlaySessionStatus =
  | 'draft'
  | 'published'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

export interface OpenPlaySettings {
  facility_id: string;
  organization_id: string;
  is_enabled: boolean;
  default_rotation_mode: OpenPlayRotationMode;
  default_hold_minutes: number;
  winners_stay_consecutive_limit: number;
  updated_at?: string;
}

export interface OpenPlaySession {
  id: string;
  organization_id: string;
  facility_id: string;
  title: string;
  description: string | null;
  sport_type: string;
  skill_level: OpenPlaySkillLevel;
  rotation_mode: OpenPlayRotationMode;
  winners_stay_consecutive_limit: number | null;
  session_date: string;
  start_time: string;
  end_time: string;
  registration_opens_at: string;
  registration_closes_at: string;
  price_per_participant: number;
  currency: 'PHP';
  min_participants: number;
  max_participants: number;
  confirmed_participants_count: number;
  held_participants_count: number;
  status: OpenPlaySessionStatus;
  is_demo: boolean;
  published_at?: string | null;
  created_at?: string;
  updated_at?: string;
  club_id?: string | null;
  access_scope?: 'public' | 'members_only' | 'tier_restricted';
  allowed_tier_ids?: string[] | null;
  min_skill_level?: OpenPlaySkillLevel | null;
  max_skill_level?: OpenPlaySkillLevel | null;
  auto_matchmaking_enabled?: boolean;
}

export interface OpenPlaySessionWithCourts extends OpenPlaySession {
  court_ids: string[];
}

export type OpenPlayRegistrationStatus =
  | 'pending_payment'
  | 'confirmed'
  | 'cancelled'
  | 'expired';

/** Strictly public, non-PII session shape returned by get_public_open_play_sessions. */
export interface PublicOpenPlaySession {
  id: string;
  facility_id: string;
  facility_name: string;
  facility_slug: string;
  facility_address: string | null;
  title: string;
  description: string | null;
  sport_type: string;
  skill_level: OpenPlaySkillLevel;
  rotation_mode: OpenPlayRotationMode;
  winners_stay_consecutive_limit: number | null;
  session_date: string;
  start_time: string;
  end_time: string;
  registration_opens_at: string;
  registration_closes_at: string;
  price_per_participant: number;
  currency: 'PHP';
  min_participants: number;
  max_participants: number;
  confirmed_participants_count: number;
  held_participants_count: number;
  spots_remaining: number;
  court_names: string[];
  status: OpenPlaySessionStatus;
  access_scope?: 'public' | 'members_only' | 'tier_restricted';
  club_id?: string | null;
  club_name?: string | null;
  allowed_tier_ids?: string[] | null;
  min_skill_level?: OpenPlaySkillLevel | null;
  max_skill_level?: OpenPlaySkillLevel | null;
  is_eligible_for_viewer?: boolean;
  ineligibility_reason?: string | null;
}

/** Authenticated customer's own registration row returned by get_my_open_play_registrations. */
export interface CustomerOpenPlayRegistration {
  registration_id: string;
  session_id: string;
  facility_id: string;
  facility_name: string;
  facility_address: string | null;
  confirmation_code: string;
  registration_status: OpenPlayRegistrationStatus;
  amount_due: number;
  currency: 'PHP';
  joined_at: string;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  session_title: string;
  sport_type: string;
  skill_level: OpenPlaySkillLevel;
  rotation_mode: OpenPlayRotationMode;
  session_date: string;
  start_time: string;
  end_time: string;
  session_status: OpenPlaySessionStatus;
  price_per_participant: number;
  spots_remaining: number;
  court_names: string[];
  hold_expires_at?: string | null;
  paid_at?: string | null;
  expired_at?: string | null;
  payment_id?: string | null;
  payment_status?: string | null;
  checkout_url?: string | null;
  refund_review_status?: string | null;
  refund_review_summary?: string | null;
}

export interface OpenPlayDraftFormInput {
  title: string;
  description: string;
  sportType: string;
  skillLevel: OpenPlaySkillLevel;
  rotationMode: OpenPlayRotationMode;
  winnersStayConsecutiveLimit: number | null;
  /** YYYY-MM-DD in Asia/Manila */
  sessionDate: string;
  /** HH:mm in Asia/Manila (24-hour) */
  startTimeLocal: string;
  /** HH:mm in Asia/Manila (24-hour) */
  endTimeLocal: string;
  /** YYYY-MM-DDTHH:mm in Asia/Manila */
  registrationOpensLocal: string;
  /** YYYY-MM-DDTHH:mm in Asia/Manila */
  registrationClosesLocal: string;
  minParticipants: number;
  maxParticipants: number;
  /** Price per player in PHP (>= 0) */
  pricePerParticipant: number;
  courtIds: string[];
  accessScope?: 'public' | 'members_only' | 'tier_restricted';
  clubId?: string | null;
  allowedTierIds?: string[];
  minSkillLevel?: OpenPlaySkillLevel | null;
  maxSkillLevel?: OpenPlaySkillLevel | null;
  autoMatchmakingEnabled?: boolean;
}

export interface OpenPlayFacilitySnapshot {
  settings: OpenPlaySettings | null;
  sessions: OpenPlaySessionWithCourts[];
  migrationMissing?: boolean;
  error?: string;
}

export const OPEN_PLAY_ROTATION_OPTIONS: Array<{
  value: OpenPlayRotationMode;
  label: string;
  description: string;
}> = [
  {
    value: 'four_in_four_out',
    label: '4-In / 4-Out',
    description: 'All four players rotate off together after each game.',
  },
  {
    value: 'winners_stay',
    label: 'Winners Stay',
    description: 'Winning pair stays on court up to the consecutive game limit.',
  },
  {
    value: 'paddle_rack',
    label: 'Paddle Rack / Queue',
    description: 'Standard first-in, first-out queue rotation.',
  },
  {
    value: 'skill_matched',
    label: 'Skill Matched',
    description: 'Group players by comparable skill level each round.',
  },
  {
    value: 'king_of_the_court',
    label: 'King of the Court',
    description: 'Winners move up a court; challengers rotate down.',
  },
  {
    value: 'round_robin',
    label: 'Round Robin',
    description: 'Structured pairings across participating players.',
  },
  {
    value: 'smart_balanced',
    label: 'Smart Balanced (AI-Free Algorithm)',
    description: 'Balances team skill, queue wait time, and partner/opponent variety.',
  },
  {
    value: 'social',
    label: 'Social Mixer',
    description: 'Prioritizes rotating new partners and opponents across the session.',
  },
  {
    value: 'skill_based',
    label: 'Skill-Based Pods',
    description: 'Groups closely rated players for competitive games.',
  },
  {
    value: 'random',
    label: 'Shuffled Draw',
    description: 'Randomized fair queue selection among waiting players.',
  },
  {
    value: 'fixed_partners',
    label: 'Fixed Partners',
    description: 'Keeps pre-paired doubles partners together against rotating opponents.',
  },
  {
    value: 'hybrid_smart_match',
    label: 'Hybrid Smart Match',
    description: 'Blends skill-matched pods early with social variety and winners stay.',
  },
  {
    value: 'manual',
    label: 'Manual Host Rotation',
    description: 'Staff or host assigns matches manually during the session.',
  },
];

export const OPEN_PLAY_SKILL_OPTIONS: Array<{
  value: OpenPlaySkillLevel;
  label: string;
}> = [
  { value: 'all_levels', label: 'All Levels' },
  { value: 'beginner', label: 'Beginner' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'advanced', label: 'Advanced' },
  { value: 'competitive', label: 'Competitive' },
];

export const OPEN_PLAY_STATUS_LABELS: Record<OpenPlaySessionStatus, string> = {
  draft: 'Draft',
  published: 'Published',
  in_progress: 'In Progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function getRotationModeLabel(mode: OpenPlayRotationMode): string {
  return OPEN_PLAY_ROTATION_OPTIONS.find((o) => o.value === mode)?.label || mode;
}

export function getSkillLevelLabel(level: OpenPlaySkillLevel): string {
  return OPEN_PLAY_SKILL_OPTIONS.find((o) => o.value === level)?.label || level;
}

export function isOpenPlayBuildFlagEnabled(
  envOverride?: Record<string, string | undefined>
): boolean {
  const metaEnv = envOverride ?? import.meta.env;
  const raw = metaEnv?.VITE_OPEN_PLAY_ENABLED ?? 'false';
  return raw.trim().toLowerCase() === 'true';
}
