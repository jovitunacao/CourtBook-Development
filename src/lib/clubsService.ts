// ==============================================================================
// LockaCourt — Clubs, Memberships, Tiers, Benefits & Booking Preview Service
// ==============================================================================

import { supabase } from './supabaseClient';
import { CANONICAL_APP_BASE_URL } from './appUrl';
import { slugify } from '../utils/slugify';
import type {
  BenefitType,
  BookingBenefitPreviewResult,
  ClubAnnouncementRecord,
  ClubAuditEventRecord,
  ClubEventRecord,
  ClubJoinPolicy,
  ClubMembershipApplicationDetail,
  ClubMembershipBenefit,
  ClubMembershipRecord,
  ClubMembershipRequestRecord,
  ClubMembershipStatus,
  ClubMembershipTier,
  ClubOfficerRole,
  ClubRecord,
  ClubVisibility,
  PlayerProfile,
} from '../types/ecosystem';

export const MEMBERSHIP_CONSENT_VERSION = '2026-12-v1';
export const MEMBERSHIP_CONSENT_STATEMENT =
  'I authorize LockaCourt to share the listed profile information with authorized administrators of this club for membership verification and management.';
export const DEFAULT_SHARED_PROFILE_FIELDS = [
  'display_name',
  'full_name',
  'avatar_path',
  'city',
  'preferred_sports',
  'skill_levels',
  'playing_experience',
  'registration_date',
  'membership_note',
  'requested_tier',
] as const;

export function isPlayerProfileCompleteForClubApplication(
  profile: PlayerProfile | null | undefined
): boolean {
  const cleanName = (profile?.display_name || '').trim();
  if (cleanName.length < 2) return false;
  const lowered = cleanName.toLowerCase();
  return lowered !== 'player account' && lowered !== 'player' && lowered !== 'user';
}

const CLUB_MEDIA_BUCKET = 'club-media';
const ALLOWED_CLUB_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_CLUB_MEDIA_BYTES = 5 * 1024 * 1024;

export interface OrgClubsSnapshot {
  caller_is_org_admin?: boolean;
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

/**
 * Generates a preview slug matching the server-side `normalize_club_slug` rule:
 * lowercase alphanumeric words joined by single hyphens, guaranteed >= 2 chars.
 */
export function slugifyClubName(name: string): string {
  const clean = slugify(name);
  if (!clean) return 'club';
  if (clean.length === 1) return `${clean}-club`;
  return clean;
}

export function getClubPublicUrl(slug: string): string {
  const safeSlug = encodeURIComponent(slug.trim());
  return `${CANONICAL_APP_BASE_URL}/clubs/${safeSlug}`;
}

export function resolveClubMediaUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  const clean = path.trim();
  if (!clean || clean.includes('..')) return null;
  if (/^https:\/\//i.test(clean)) return clean;
  if (!/^clubs\/[0-9a-fA-F-]{36}\/[0-9a-fA-F-]{36}\/[A-Za-z0-9._-]+$/.test(clean)) {
    return null;
  }
  if (!supabase) return null;
  const { data } = supabase.storage.from(CLUB_MEDIA_BUCKET).getPublicUrl(clean);
  return data?.publicUrl || null;
}

export async function uploadClubMedia(
  orgId: string,
  clubId: string,
  kind: 'logo' | 'cover',
  file: File
): Promise<{ path?: string; error: string | null }> {
  if (!supabase) return { error: 'Storage client unavailable.' };
  if (!orgId || !clubId) return { error: 'Organization and club IDs are required.' };
  if (!ALLOWED_CLUB_MEDIA_TYPES.has(file.type)) {
    return { error: 'Unsupported image format. Upload JPEG, PNG, or WebP.' };
  }
  if (file.size > MAX_CLUB_MEDIA_BYTES) {
    return { error: 'Image must be 5 MB or smaller.' };
  }

  const ext =
    file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const objectPath = `clubs/${orgId}/${clubId}/${kind}-${Date.now()}.${ext}`;

  const { error } = await supabase.storage
    .from(CLUB_MEDIA_BUCKET)
    .upload(objectPath, file, {
      cacheControl: '3600',
      contentType: file.type,
      upsert: false,
    });

  if (error) return { error: error.message };
  return { path: objectPath, error: null };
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
  playerNote?: string | null,
  consentAccepted: boolean = false,
  consentVersion: string = MEMBERSHIP_CONSENT_VERSION,
  dataSharingScope: string[] = [...DEFAULT_SHARED_PROFILE_FIELDS]
): Promise<{ success: boolean; outcome?: string; requestId?: string; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  if (!consentAccepted) {
    return {
      success: false,
      error: 'Explicit profile sharing consent is required before submitting a club membership application.',
    };
  }
  const { data, error } = await supabase.rpc('submit_club_membership_request', {
    p_club_id: clubId,
    p_tier_id: tierId ?? null,
    p_player_note: playerNote ?? null,
    p_consent_accepted: true,
    p_consent_version: consentVersion,
    p_data_sharing_scope: dataSharingScope,
  });
  if (error) return { success: false, error: error.message };
  return {
    success: true,
    outcome: data?.outcome,
    requestId: data?.request_id,
    error: null,
  };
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
  organizationId?: string | null
): Promise<{ snapshot: OrgClubsSnapshot | null; error: string | null }> {
  if (!supabase) return { snapshot: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_org_clubs_snapshot', {
    p_organization_id: organizationId || null,
  });
  if (error) return { snapshot: null, error: error.message };
  return { snapshot: data as OrgClubsSnapshot, error: null };
}

export async function fetchClubMembershipApplicationDetail(
  requestId: string
): Promise<{ detail: ClubMembershipApplicationDetail | null; error: string | null }> {
  if (!supabase) return { detail: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_club_membership_application_detail', {
    p_request_id: requestId,
  });
  if (error) return { detail: null, error: error.message };
  return { detail: (data as ClubMembershipApplicationDetail) || null, error: null };
}

export async function createClub(input: {
  organization_id: string;
  name: string;
  slug?: string | null;
  description?: string;
  visibility: ClubVisibility;
  join_policy: ClubJoinPolicy;
  sport_focus: string[];
  city?: string;
  province?: string;
  facility_ids: string[];
  logo_path?: string | null;
  cover_path?: string | null;
}): Promise<{
  success: boolean;
  club_id?: string;
  slug?: string;
  is_demo?: boolean;
  error: string | null;
}> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('create_club', {
    p_organization_id: input.organization_id,
    p_name: input.name,
    p_slug: input.slug ?? null,
    p_description: input.description ?? null,
    p_visibility: input.visibility,
    p_join_policy: input.join_policy,
    p_sport_focus: input.sport_focus,
    p_city: input.city ?? null,
    p_province: input.province ?? null,
    p_facility_ids: input.facility_ids,
    p_logo_path: input.logo_path ?? null,
    p_cover_path: input.cover_path ?? null,
  });
  if (error) return { success: false, error: error.message };
  return {
    success: true,
    club_id: data?.club_id,
    slug: data?.slug,
    is_demo: Boolean(data?.is_demo),
    error: null,
  };
}

export async function updateClubDetails(input: {
  club_id: string;
  name?: string;
  description?: string | null;
  visibility?: ClubVisibility;
  join_policy?: ClubJoinPolicy;
  sport_focus?: string[];
  city?: string | null;
  province?: string | null;
  facility_ids?: string[];
  logo_path?: string | null;
  cover_path?: string | null;
  clear_logo?: boolean;
  clear_cover?: boolean;
}): Promise<{ success: boolean; slug?: string; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('update_club_details', {
    p_club_id: input.club_id,
    p_name: input.name ?? null,
    p_description: input.description !== undefined ? input.description : null,
    p_visibility: input.visibility ?? null,
    p_join_policy: input.join_policy ?? null,
    p_sport_focus: input.sport_focus ?? null,
    p_city: input.city !== undefined ? input.city : null,
    p_province: input.province !== undefined ? input.province : null,
    p_facility_ids: input.facility_ids ?? null,
    p_logo_path: input.logo_path ?? null,
    p_cover_path: input.cover_path ?? null,
    p_clear_logo: Boolean(input.clear_logo),
    p_clear_cover: Boolean(input.clear_cover),
  });
  if (error) return { success: false, error: error.message };
  return { success: true, slug: data?.slug, error: null };
}

export async function setClubPublishedStatus(
  clubId: string,
  isPublished: boolean
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('set_club_published_status', {
    p_club_id: clubId,
    p_is_published: isPublished,
  });
  return { success: !error, error: error?.message || null };
}

export async function archiveClub(
  clubId: string,
  reason?: string
): Promise<{
  success: boolean;
  active_members_preserved?: number;
  upcoming_events_count?: number;
  error: string | null;
}> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('archive_club', {
    p_club_id: clubId,
    p_reason: reason ?? null,
  });
  if (error) return { success: false, error: error.message };
  return {
    success: true,
    active_members_preserved: data?.active_members_preserved,
    upcoming_events_count: data?.upcoming_events_count,
    error: null,
  };
}

export async function restoreClub(
  clubId: string,
  publishImmediately: boolean = false
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('restore_club', {
    p_club_id: clubId,
    p_publish_immediately: publishImmediately,
  });
  return { success: !error, error: error?.message || null };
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
