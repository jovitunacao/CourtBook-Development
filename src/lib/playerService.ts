// ==============================================================================
// LockaCourt — Player Accounts, Profiles, Connections & Community Service
// ==============================================================================

import { supabase } from './supabaseClient';
import type {
  AccountCapabilities,
  ActivityListingRecord,
  PlayerBookingSummary,
  PlayerMatchHistoryEntry,
  PlayerProfile,
  PlayerSportStatSummary,
  ProfileVisibility,
  PreferredHand,
  PublicPlayerCard,
  SelfSkillLevel,
} from '../types/ecosystem';

export interface PlayerConnectionSummary {
  connection_id: string;
  status: 'pending' | 'accepted' | 'declined';
  direction: 'outgoing' | 'incoming';
  other_user_id: string;
  display_name: string;
  username: string | null;
  city: string | null;
  province: string | null;
  looking_for_games: boolean;
  created_at: string;
}

export async function fetchMyAccountCapabilities(): Promise<AccountCapabilities | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('get_my_account_capabilities');
  if (error || !data || !data.authenticated) return null;
  return data as AccountCapabilities;
}

export async function fetchMyPlayerProfile(): Promise<PlayerProfile | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('get_my_player_profile');
  if (error || !data) return null;
  return data as PlayerProfile;
}

export async function upsertMyPlayerProfile(input: {
  display_name: string;
  full_name?: string | null;
  username?: string | null;
  city?: string | null;
  province?: string | null;
  bio?: string | null;
  profile_visibility?: ProfileVisibility;
  discoverable?: boolean;
  looking_for_games?: boolean;
  show_stats_publicly?: boolean;
  show_match_history_publicly?: boolean;
  avatar_path?: string | null;
}): Promise<{ profile: PlayerProfile | null; error: string | null }> {
  if (!supabase) return { profile: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('upsert_my_player_profile', {
    p_display_name: input.display_name,
    p_full_name: input.full_name ?? null,
    p_username: input.username ?? null,
    p_city: input.city ?? null,
    p_province: input.province ?? null,
    p_bio: input.bio ?? null,
    p_profile_visibility: input.profile_visibility ?? 'members_or_connections',
    p_discoverable: input.discoverable ?? false,
    p_looking_for_games: input.looking_for_games ?? false,
    p_show_stats_publicly: input.show_stats_publicly ?? true,
    p_show_match_history_publicly: input.show_match_history_publicly ?? false,
    p_avatar_path: input.avatar_path ?? null,
  });
  if (error) return { profile: null, error: error.message };
  return { profile: (data as PlayerProfile) || null, error: null };
}

export async function upsertMyPlayerSport(input: {
  sport_type: string;
  self_skill_level: SelfSkillLevel;
  preferred_hand?: PreferredHand | null;
  play_style?: string | null;
  is_primary?: boolean;
}): Promise<{ profile: PlayerProfile | null; error: string | null }> {
  if (!supabase) return { profile: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('upsert_my_player_sport', {
    p_sport_type: input.sport_type,
    p_self_skill_level: input.self_skill_level,
    p_preferred_hand: input.preferred_hand ?? null,
    p_play_style: input.play_style ?? null,
    p_is_primary: input.is_primary ?? false,
  });
  if (error) return { profile: null, error: error.message };
  return { profile: (data as PlayerProfile) || null, error: null };
}

export async function removeMyPlayerSport(
  sportId: string
): Promise<{ profile: PlayerProfile | null; error: string | null }> {
  if (!supabase) return { profile: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('remove_my_player_sport', {
    p_sport_id: sportId,
  });
  if (error) return { profile: null, error: error.message };
  return { profile: (data as PlayerProfile) || null, error: null };
}

export async function issueMyPlayerIdentityQr(): Promise<{
  token: string | null;
  error: string | null;
}> {
  if (!supabase) return { token: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('issue_my_player_identity_qr');
  if (error) return { token: null, error: error.message };
  return { token: data?.identity_qr_token || null, error: null };
}

export async function fetchMyPlayerBookings(): Promise<{
  bookings: PlayerBookingSummary[];
  error: string | null;
}> {
  if (!supabase) return { bookings: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_my_player_bookings');
  if (error) return { bookings: [], error: error.message };
  return { bookings: (Array.isArray(data) ? data : []) as PlayerBookingSummary[], error: null };
}

export async function fetchMyPlayerStatsAndHistory(): Promise<{
  sportStats: PlayerSportStatSummary[];
  matchHistory: PlayerMatchHistoryEntry[];
  error: string | null;
}> {
  if (!supabase) return { sportStats: [], matchHistory: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_my_player_stats_and_history');
  if (error) return { sportStats: [], matchHistory: [], error: error.message };
  return {
    sportStats: (data?.sport_stats || []) as PlayerSportStatSummary[],
    matchHistory: (data?.match_history || []) as PlayerMatchHistoryEntry[],
    error: null,
  };
}

export async function uploadPlayerAvatar(
  userId: string,
  file: File
): Promise<{ path: string | null; error: string | null }> {
  if (!supabase) return { path: null, error: 'Storage client unavailable.' };
  const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
  const objectPath = `${userId}/avatar_${Date.now()}.${ext}`;
  const { error } = await supabase.storage
    .from('player-avatars')
    .upload(objectPath, file, { upsert: true, contentType: file.type });
  if (error) return { path: null, error: error.message };
  return { path: objectPath, error: null };
}

export async function getSignedAvatarUrl(avatarPath: string | null): Promise<string | null> {
  if (!supabase || !avatarPath) return null;
  const { data, error } = await supabase.storage
    .from('player-avatars')
    .createSignedUrl(avatarPath, 3600);
  if (error) return null;
  return data?.signedUrl || null;
}

export async function discoverPlayers(filters?: {
  sportType?: string;
  city?: string;
  skillLevel?: string;
  lookingOnly?: boolean;
}): Promise<{ players: PublicPlayerCard[]; error: string | null }> {
  if (!supabase) return { players: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('discover_players', {
    p_sport_type: filters?.sportType || null,
    p_city: filters?.city || null,
    p_skill_level: filters?.skillLevel || null,
    p_looking_only: filters?.lookingOnly ?? false,
  });
  if (error) return { players: [], error: error.message };
  return { players: (Array.isArray(data) ? data : []) as PublicPlayerCard[], error: null };
}

export async function fetchMyPlayerConnections(): Promise<{
  connections: PlayerConnectionSummary[];
  error: string | null;
}> {
  if (!supabase) return { connections: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_my_player_connections');
  if (error) return { connections: [], error: error.message };
  return { connections: (Array.isArray(data) ? data : []) as PlayerConnectionSummary[], error: null };
}

export async function sendPlayerConnectionRequest(
  targetUserId: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('send_player_connection_request', {
    p_target_user_id: targetUserId,
  });
  return { success: !error, error: error?.message || null };
}

export async function respondPlayerConnectionRequest(
  connectionId: string,
  decision: 'accepted' | 'declined'
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('respond_player_connection_request', {
    p_connection_id: connectionId,
    p_decision: decision,
  });
  return { success: !error, error: error?.message || null };
}

export async function blockPlayerAccount(
  targetUserId: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('block_player', {
    p_target_user_id: targetUserId,
  });
  return { success: !error, error: error?.message || null };
}

export async function fetchActiveActivityListings(filters?: {
  sportType?: string;
  city?: string;
}): Promise<{ listings: ActivityListingRecord[]; error: string | null }> {
  if (!supabase) return { listings: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_active_activity_listings', {
    p_sport_type: filters?.sportType || null,
    p_city: filters?.city || null,
  });
  if (error) return { listings: [], error: error.message };
  return { listings: (Array.isArray(data) ? data : []) as ActivityListingRecord[], error: null };
}

export async function createPlayerActivityListing(input: {
  sport_type: string;
  city: string;
  province?: string;
  desired_skill_level?: string;
  title: string;
  notes?: string;
  preferred_date?: string | null;
  visibility?: 'public' | 'connections_only';
  expires_in_days?: number;
}): Promise<{ success: boolean; id?: string; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('create_player_activity_listing', {
    p_sport_type: input.sport_type,
    p_city: input.city,
    p_province: input.province ?? null,
    p_desired_skill_level: input.desired_skill_level ?? 'all_levels',
    p_title: input.title,
    p_notes: input.notes ?? null,
    p_preferred_date: input.preferred_date ?? null,
    p_visibility: input.visibility ?? 'public',
    p_expires_in_days: input.expires_in_days ?? 7,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, id: data?.id, error: null };
}

export async function reportActivityListing(
  listingId: string,
  reason: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('report_activity_listing', {
    p_listing_id: listingId,
    p_reason: reason,
  });
  return { success: !error, error: error?.message || null };
}
