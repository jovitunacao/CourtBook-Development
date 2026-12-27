// ==============================================================================
// LockaCourt — Player Accounts, Clubs, Membership Benefits, Community & Smart
// Open Play TypeScript Contracts
// ==============================================================================

import type { OpenPlayRotationMode, OpenPlaySessionStatus, OpenPlaySkillLevel } from './openPlay';

export type ProfileVisibility = 'public' | 'members_or_connections' | 'private';
export type SelfSkillLevel = 'beginner' | 'intermediate' | 'advanced' | 'competitive';
export type PreferredHand = 'right' | 'left' | 'ambidextrous';

export type ClubVisibility = 'public' | 'private' | 'invite_only';
export type ClubJoinPolicy = 'open' | 'approval_required' | 'invite_only';
export type ClubOfficerRole =
  | 'club_admin'
  | 'membership_officer'
  | 'event_organizer'
  | 'club_moderator';

export type MembershipRequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'withdrawn'
  | 'expired';

export type ClubMembershipStatus =
  | 'active'
  | 'pending_activation'
  | 'suspended'
  | 'expired'
  | 'cancelled';

export type BenefitType =
  | 'court_discount_percent'
  | 'court_discount_fixed'
  | 'merchandise_entitlement'
  | 'custom_perk'
  | 'guest_pass'
  | 'hour_allowance';

export type OpenPlayAccessScope = 'public' | 'members_only' | 'tier_restricted';

export type AttendanceStatus =
  | 'registered'
  | 'checked_in'
  | 'waiting'
  | 'playing'
  | 'resting'
  | 'withdrawn'
  | 'no_show'
  | 'completed';

export type OpenPlayMatchStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';

export interface PlayerSportEntry {
  id: string;
  user_id: string;
  sport_type: string;
  self_skill_level: SelfSkillLevel;
  verified_rating: number | null;
  rating_system: string | null;
  preferred_hand: PreferredHand | null;
  play_style: string | null;
  is_primary: boolean;
  updated_at?: string;
}

export interface PlayerProfile {
  user_id: string;
  display_name: string;
  full_name: string | null;
  username: string | null;
  avatar_path: string | null;
  avatar_url?: string | null;
  city: string | null;
  province: string | null;
  bio: string | null;
  profile_visibility: ProfileVisibility;
  discoverable: boolean;
  looking_for_games: boolean;
  show_stats_publicly: boolean;
  show_match_history_publicly: boolean;
  identity_qr_token?: string | null;
  sports: PlayerSportEntry[];
  updated_at?: string;
}

export interface PublicPlayerCard {
  user_id: string;
  display_name: string;
  username: string | null;
  avatar_path: string | null;
  city: string | null;
  province: string | null;
  bio: string | null;
  looking_for_games: boolean;
  primary_sport: string | null;
  primary_skill_level: SelfSkillLevel | null;
  verified_rating: number | null;
  connection_status: 'none' | 'pending_outgoing' | 'pending_incoming' | 'accepted';
  sports: PlayerSportEntry[];
}

export interface AccountCapabilities {
  user_id: string;
  email: string | null;
  has_player_profile: boolean;
  has_org_membership: boolean;
  is_club_officer: boolean;
  active_club_memberships_count: number;
  org_roles: string[];
  club_roles: Array<{ club_id: string; club_name: string; role: ClubOfficerRole }>;
}

export interface PlayerBookingSummary {
  reservation_id: string;
  reference_code: string;
  facility_id: string;
  facility_name: string;
  facility_address: string | null;
  court_id: string;
  court_name: string;
  sport_type: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  time_slot_label: string;
  duration_minutes: number;
  price: number;
  currency: string;
  status: string;
  checked_in_at: string | null;
  qr_pass_token: string | null;
  pass_status: string | null;
}

export interface ClubPublicBenefitSummary {
  id: string;
  title: string;
  description: string | null;
  benefit_type: BenefitType;
}

export interface ClubRecord {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string | null;
  logo_path: string | null;
  cover_path: string | null;
  visibility: ClubVisibility;
  join_policy: ClubJoinPolicy;
  sport_focus: string[];
  city: string | null;
  province: string | null;
  is_active: boolean;
  is_demo: boolean;
  published_at?: string | null;
  deleted_at?: string | null;
  deleted_by?: string | null;
  archived_reason?: string | null;
  caller_role?: 'org_admin' | ClubOfficerRole | null;
  facility_ids: string[];
  facility_names: string[];
  active_member_count: number;
  upcoming_events_count?: number;
  pending_requests_count?: number;
  public_benefits?: ClubPublicBenefitSummary[];
  created_at?: string;
}

export interface ClubMembershipTier {
  id: string;
  club_id: string;
  name: string;
  description: string | null;
  display_price_label: string | null;
  duration_days: number | null;
  is_active: boolean;
  display_order: number;
}

export interface ClubMembershipBenefit {
  id: string;
  club_id: string;
  tier_id: string | null;
  tier_name?: string | null;
  benefit_type: BenefitType;
  title: string;
  description: string | null;
  discount_percent: number | null;
  discount_fixed_php: number | null;
  allowance_quantity: number | null;
  merchandise_item_name: string | null;
  is_implemented: boolean;
  is_active: boolean;
}

export type NotificationAudience = 'admin' | 'player';

export type DbNotificationCategory =
  | 'club_membership_request'
  | 'club_membership_approved'
  | 'club_membership_declined'
  | 'club_membership_withdrawn'
  | 'club_membership_joined'
  | 'rebook_listing_claimed'
  | 'rebook_transfer_requested'
  | 'rebook_transfer_completed'
  | 'rebook_transfer_cancelled'
  | 'system';

export interface DbNotificationRecord {
  id: string;
  recipient_user_id: string;
  audience: NotificationAudience;
  category: DbNotificationCategory;
  severity: 'info' | 'high';
  title: string;
  message: string;
  action_label: string | null;
  target_path: string | null;
  organization_id: string | null;
  facility_id: string | null;
  club_id: string | null;
  request_id: string | null;
  actor_user_id: string | null;
  metadata: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

export interface ApplicantSportSummary {
  sport_type: string;
  self_skill_level: SelfSkillLevel;
  verified_rating: number | null;
  rating_system: string | null;
  preferred_hand?: PreferredHand | null;
  play_style?: string | null;
  is_primary: boolean;
}

export interface ClubMembershipRequestRecord {
  id: string;
  club_id: string;
  club_name?: string;
  club_slug?: string;
  club_is_active?: boolean;
  club_deleted_at?: string | null;
  user_id: string;
  requester_name?: string;
  requester_full_name?: string | null;
  requester_avatar_path?: string | null;
  requester_city?: string | null;
  requester_province?: string | null;
  requester_bio?: string | null;
  requester_account_created_at?: string | null;
  requester_sports?: ApplicantSportSummary[];
  requested_tier_id: string | null;
  requested_tier_name?: string | null;
  status: MembershipRequestStatus;
  player_note: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  consent_recorded?: boolean;
  consent_version?: string | null;
  consent_timestamp?: string | null;
  data_sharing_scope?: string[] | null;
  is_legacy_without_consent?: boolean;
}

export interface ClubMembershipApplicationDetail {
  request: ClubMembershipRequestRecord;
  applicant: {
    display_name: string;
    full_name: string | null;
    avatar_path: string | null;
    city: string | null;
    province: string | null;
    bio: string | null;
    registered_at: string | null;
    sports: ApplicantSportSummary[];
    legacy_notice: string | null;
  };
  consent_record: {
    id: string;
    consent_version: string;
    consent_statement: string;
    shared_fields: string[];
    consented_at: string;
  } | null;
}

export interface ClubMembershipRecord {
  id: string;
  club_id: string;
  club_name?: string;
  club_slug?: string;
  club_is_active?: boolean;
  club_deleted_at?: string | null;
  user_id: string;
  member_display_name?: string;
  member_full_name?: string | null;
  member_avatar_path?: string | null;
  member_city?: string | null;
  tier_id: string | null;
  tier_name?: string | null;
  status: ClubMembershipStatus;
  membership_code: string;
  membership_qr_token?: string | null;
  started_at: string | null;
  expires_at: string | null;
  notes?: string | null;
}

export interface ClubAnnouncementRecord {
  id: string;
  club_id: string;
  club_name?: string;
  title: string;
  body: string;
  visibility: 'public' | 'members' | 'tier';
  target_tier_id: string | null;
  is_pinned: boolean;
  published_at: string;
}

export interface ClubEventRecord {
  id: string;
  club_id: string;
  club_name?: string;
  title: string;
  description: string | null;
  sport_type: string | null;
  location_label: string | null;
  starts_at: string;
  ends_at: string | null;
  visibility: 'public' | 'members' | 'tier';
  target_tier_id: string | null;
  linked_open_play_session_id: string | null;
}

export interface ClubAuditEventRecord {
  id: string;
  club_id: string;
  event_type: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface BookingBenefitPreviewResult {
  eligible: boolean;
  preview_only: boolean;
  live_deduction_enabled: boolean;
  court_amount_due?: number;
  club_id?: string;
  club_name?: string;
  tier_name?: string | null;
  benefit_id?: string;
  benefit_title?: string;
  benefit_type?: 'court_discount_percent' | 'court_discount_fixed';
  base_amount: number;
  discount_amount: number;
  preview_final_amount: number;
  reason?: string;
}

export interface OpenPlayLiveParticipant {
  registration_id: string;
  user_id: string;
  display_name: string;
  confirmation_code: string;
  attendance_status: AttendanceStatus;
  skill_level: SelfSkillLevel | null;
  verified_rating: number | null;
  games_played: number;
  wins_count: number;
  losses_count: number;
  consecutive_wins: number;
  last_played_at: string | null;
  queue_position: number | null;
  fixed_partner_user_id: string | null;
  checked_in_at: string | null;
}

export interface OpenPlayMatchRecord {
  id: string;
  session_id: string;
  court_id: string;
  court_name: string;
  round_number: number;
  match_number: number;
  rotation_mode: OpenPlayRotationMode;
  status: OpenPlayMatchStatus;
  team_a_score: number | null;
  team_b_score: number | null;
  winning_side: 'team_a' | 'team_b' | 'draw' | null;
  version: number;
  started_at: string | null;
  completed_at: string | null;
  corrected_at: string | null;
  participants: Array<{
    user_id: string;
    display_name: string;
    team_side: 'team_a' | 'team_b';
    skill_level: SelfSkillLevel | null;
  }>;
}

export interface OpenPlayLiveBoardSnapshot {
  session: {
    id: string;
    facility_id: string;
    facility_name: string;
    title: string;
    sport_type: string;
    status: OpenPlaySessionStatus;
    rotation_mode: OpenPlayRotationMode;
    winners_stay_consecutive_limit: number | null;
    start_time: string;
    end_time: string;
    access_scope: OpenPlayAccessScope;
    club_id: string | null;
    min_skill_level: OpenPlaySkillLevel | null;
    max_skill_level: OpenPlaySkillLevel | null;
    auto_matchmaking_enabled: boolean;
  };
  courts: Array<{ id: string; name: string }>;
  participants: OpenPlayLiveParticipant[];
  matches: OpenPlayMatchRecord[];
}

export interface PlayerSportStatSummary {
  sport_type: string;
  matches_played: number;
  wins: number;
  losses: number;
  win_rate_percent: number;
  points_for: number;
  points_against: number;
  current_win_streak: number;
  last_played_at: string | null;
}

export interface PlayerMatchHistoryEntry {
  match_id: string;
  session_id: string;
  session_title: string;
  facility_name: string;
  court_name: string;
  sport_type: string;
  team_side: 'team_a' | 'team_b';
  winning_side: 'team_a' | 'team_b' | 'draw' | null;
  team_a_score: number | null;
  team_b_score: number | null;
  did_win: boolean;
  partner_names: string[];
  opponent_names: string[];
  completed_at: string;
}

export interface ActivityListingRecord {
  id: string;
  user_id: string;
  author_display_name: string;
  sport_type: string;
  city: string;
  province: string | null;
  desired_skill_level: OpenPlaySkillLevel;
  title: string;
  notes: string | null;
  preferred_date: string | null;
  visibility: 'public' | 'connections_only';
  expires_at: string;
  created_at: string;
}
