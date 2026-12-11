// ==============================================================================
// LockaCourt — Clubs, Memberships, Tiers, Benefits & Booking Preview Service
// ==============================================================================

import { supabase } from './supabaseClient';
import type {
  BenefitType,
  BookingBenefitPreviewResult,
  ClubAnnouncementRecord,
  ClubAuditEventRecord,
  ClubEventRecord,
  ClubJoinPolicy,
  ClubMembershipBenefit,
  ClubMembershipRecord,
  ClubMembershipRequestRecord,
  ClubMembershipStatus,
  ClubMembershipTier,
  ClubOfficerRole,
  ClubRecord,
  ClubVisibility,
} from '../types/ecosystem';

export interface OrgClubsSnapshot {
  clubs: ClubRecord[];
  requests: ClubMembershipRequestRecord[];
  memberships: ClubMembershipRecord[];
  tiers: ClubMembershipTier[];
  benefits: ClubMembershipBenefit[];
  officers: Array<{
    id: string;
    club_id: string;
    club_name: string;
    user_id: string;
    display_name: string;
    role: ClubOfficerRole;
    created_at: string;
  }>;
  announcements: ClubAnnouncementRecord[];
  events: ClubEventRecord[];
  audit_events: ClubAuditEventRecord[];
}

export interface PublicClubDetail {
  club: ClubRecord;
  tiers: ClubMembershipTier[];
  benefits: ClubMembershipBenefit[];
  announcements: ClubAnnouncementRecord[];
  events: ClubEventRecord[];
}

export async function fetchPublicClubsDirectory(filters?: {
  city?: string;
  sport?: string;
}): Promise<{ clubs: ClubRecord[]; error: string | null }> {
  if (!supabase) return { clubs: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_public_clubs_directory', {
    p_city: filters?.city || null,
    p_sport: filters?.sport || null,
  });
  if (error) return { clubs: [], error: error.message };
  return { clubs: (Array.isArray(data) ? data : []) as ClubRecord[], error: null };
}

export async function fetchPublicClubDetail(
  slug: string
): Promise<{ detail: PublicClubDetail | null; error: string | null }> {
  if (!supabase) return { detail: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_public_club_detail', {
    p_slug: slug,
  });
  if (error) return { detail: null, error: error.message };
  return { detail: (data as PublicClubDetail) || null, error: null };
}

export async function fetchMyClubMembershipsAndRequests(): Promise<{
  memberships: ClubMembershipRecord[];
  requests: ClubMembershipRequestRecord[];
  error: string | null;
}> {
  if (!supabase) return { memberships: [], requests: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_my_club_memberships_and_requests');
  if (error) return { memberships: [], requests: [], error: error.message };
  return {
    memberships: (data?.memberships || []) as ClubMembershipRecord[],
    requests: (data?.requests || []) as ClubMembershipRequestRecord[],
    error: null,
  };
}

export async function fetchMyClubsFeed(): Promise<{
  announcements: ClubAnnouncementRecord[];
  events: ClubEventRecord[];
  error: string | null;
}> {
  if (!supabase) return { announcements: [], events: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_my_clubs_feed');
  if (error) return { announcements: [], events: [], error: error.message };
  return {
    announcements: (data?.announcements || []) as ClubAnnouncementRecord[],
    events: (data?.events || []) as ClubEventRecord[],
    error: null,
  };
}

export async function submitClubMembershipRequest(
  clubId: string,
  tierId?: string | null,
  playerNote?: string | null
): Promise<{ success: boolean; outcome?: string; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('submit_club_membership_request', {
    p_club_id: clubId,
    p_tier_id: tierId ?? null,
    p_player_note: playerNote ?? null,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, outcome: data?.outcome, error: null };
}

export async function withdrawClubMembershipRequest(
  requestId: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('withdraw_club_membership_request', {
    p_request_id: requestId,
  });
  return { success: !error, error: error?.message || null };
}

export async function fetchOrgClubsSnapshot(
  organizationId: string
): Promise<{ snapshot: OrgClubsSnapshot | null; error: string | null }> {
  if (!supabase) return { snapshot: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_org_clubs_snapshot', {
    p_organization_id: organizationId,
  });
  if (error) return { snapshot: null, error: error.message };
  return { snapshot: data as OrgClubsSnapshot, error: null };
}

export async function createClub(input: {
  organization_id: string;
  name: string;
  slug: string;
  description?: string;
  visibility: ClubVisibility;
  join_policy: ClubJoinPolicy;
  sport_focus: string[];
  city?: string;
  province?: string;
  facility_ids: string[];
}): Promise<{ success: boolean; club_id?: string; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('create_club', {
    p_organization_id: input.organization_id,
    p_name: input.name,
    p_slug: input.slug,
    p_description: input.description ?? null,
    p_visibility: input.visibility,
    p_join_policy: input.join_policy,
    p_sport_focus: input.sport_focus,
    p_city: input.city ?? null,
    p_province: input.province ?? null,
    p_facility_ids: input.facility_ids,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, club_id: data?.club_id, error: null };
}

export async function createClubTier(input: {
  club_id: string;
  name: string;
  description?: string;
  display_price_label?: string;
  duration_days?: number | null;
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('create_club_tier', {
    p_club_id: input.club_id,
    p_name: input.name,
    p_description: input.description ?? null,
    p_display_price_label: input.display_price_label ?? null,
    p_duration_days: input.duration_days ?? null,
  });
  return { success: !error, error: error?.message || null };
}

export async function createClubBenefit(input: {
  club_id: string;
  tier_id: string | null;
  benefit_type: BenefitType;
  title: string;
  description?: string;
  discount_percent?: number | null;
  discount_fixed_php?: number | null;
  allowance_quantity?: number | null;
  merchandise_item_name?: string | null;
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('create_club_benefit', {
    p_club_id: input.club_id,
    p_tier_id: input.tier_id,
    p_benefit_type: input.benefit_type,
    p_title: input.title,
    p_description: input.description ?? null,
    p_discount_percent: input.discount_percent ?? null,
    p_discount_fixed_php: input.discount_fixed_php ?? null,
    p_allowance_quantity: input.allowance_quantity ?? null,
    p_merchandise_item_name: input.merchandise_item_name ?? null,
  });
  return { success: !error, error: error?.message || null };
}

export async function redeemClubBenefit(
  benefitId: string,
  membershipId: string,
  quantity: number = 1,
  notes?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('redeem_club_benefit', {
    p_benefit_id: benefitId,
    p_membership_id: membershipId,
    p_quantity: quantity,
    p_notes: notes ?? null,
  });
  return { success: !error, error: error?.message || null };
}

export async function reviewClubMembershipRequest(input: {
  request_id: string;
  decision: 'approved' | 'rejected';
  review_note?: string;
  tier_id_override?: string | null;
  initial_status?: 'active' | 'pending_activation';
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('review_club_membership_request', {
    p_request_id: input.request_id,
    p_decision: input.decision,
    p_review_note: input.review_note ?? null,
    p_tier_id_override: input.tier_id_override ?? null,
    p_initial_status: input.initial_status ?? 'active',
  });
  return { success: !error, error: error?.message || null };
}

export async function updateClubMembershipStatus(
  membershipId: string,
  newStatus: ClubMembershipStatus,
  tierId?: string | null,
  notes?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('update_club_membership_status', {
    p_membership_id: membershipId,
    p_new_status: newStatus,
    p_tier_id: tierId ?? null,
    p_notes: notes ?? null,
  });
  return { success: !error, error: error?.message || null };
}

export async function assignClubOfficer(
  clubId: string,
  userId: string,
  role: ClubOfficerRole
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('assign_club_officer', {
    p_club_id: clubId,
    p_user_id: userId,
    p_role: role,
  });
  return { success: !error, error: error?.message || null };
}

export async function createClubAnnouncement(input: {
  club_id: string;
  title: string;
  body: string;
  visibility: 'public' | 'members' | 'tier';
  target_tier_id?: string | null;
  is_pinned?: boolean;
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('create_club_announcement', {
    p_club_id: input.club_id,
    p_title: input.title,
    p_body: input.body,
    p_visibility: input.visibility,
    p_target_tier_id: input.target_tier_id ?? null,
    p_is_pinned: input.is_pinned ?? false,
  });
  return { success: !error, error: error?.message || null };
}

export async function createClubEvent(input: {
  club_id: string;
  title: string;
  description?: string;
  sport_type?: string;
  location_label?: string;
  starts_at: string;
  ends_at?: string | null;
  visibility: 'public' | 'members' | 'tier';
  target_tier_id?: string | null;
  linked_open_play_session_id?: string | null;
}): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('create_club_event', {
    p_club_id: input.club_id,
    p_title: input.title,
    p_description: input.description ?? null,
    p_sport_type: input.sport_type ?? null,
    p_location_label: input.location_label ?? null,
    p_starts_at: input.starts_at,
    p_ends_at: input.ends_at ?? null,
    p_visibility: input.visibility,
    p_target_tier_id: input.target_tier_id ?? null,
    p_linked_open_play_session_id: input.linked_open_play_session_id ?? null,
  });
  return { success: !error, error: error?.message || null };
}

export async function previewBookingMembershipBenefit(
  facilityId: string,
  courtId: string | null,
  baseAmount: number
): Promise<BookingBenefitPreviewResult | null> {
  if (!supabase || !facilityId || baseAmount <= 0) return null;
  const { data, error } = await supabase.rpc('preview_booking_membership_benefit', {
    p_facility_id: facilityId,
    p_court_id: courtId,
    p_base_amount: baseAmount,
  });
  if (error || !data) return null;
  return data as BookingBenefitPreviewResult;
}

export interface EcosystemQrVerificationResult {
  valid: boolean;
  qr_type: 'player_identity' | 'club_membership' | 'unknown';
  error?: string;
  user_id?: string;
  display_name?: string;
  username?: string | null;
  city?: string | null;
  membership_id?: string;
  membership_code?: string;
  status?: string;
  club_name?: string;
  tier_name?: string | null;
  member_name?: string;
  expires_at?: string | null;
}

export async function verifyEcosystemQrPass(
  facilityId: string,
  qrToken: string
): Promise<EcosystemQrVerificationResult> {
  if (!supabase) {
    return { valid: false, qr_type: 'unknown', error: 'Database client unavailable.' };
  }
  const { data, error } = await supabase.rpc('verify_ecosystem_qr_pass', {
    p_facility_id: facilityId,
    p_qr_token: qrToken,
  });
  if (error || !data) {
    return {
      valid: false,
      qr_type: 'unknown',
      error: error?.message || 'Unable to verify pass.',
    };
  }
  return data as EcosystemQrVerificationResult;
}
