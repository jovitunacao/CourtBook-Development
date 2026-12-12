-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 011_player_accounts_profiles_and_rebook_readiness.sql
-- Stage A & E: Unified Account Capabilities, Player Profiles, Sport Ratings,
--              Social Privacy/Blocks, Activity Listings, & Rebook Readiness
--
-- SAFETY:
--   - Forward-only, additive, and idempotent.
--   - Never modifies 001..010b tables/ledger/commission/HitPay semantics.
--   - Never auto-claims historical guest bookings by email/phone.
--   - Uses SET search_path = public, extensions, pg_temp on pgcrypto RPCs.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 1. Helper: Public Check for Facility Staff / Org Membership (if not present)
-- ==============================================================================
-- Note: is_facility_staff(UUID) already exists in 001/002; verify presence safely.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = 'is_facility_staff'
    ) THEN
        RAISE EXCEPTION 'Migration 011 aborted: prerequisite function public.is_facility_staff is missing.';
    END IF;
END $$;

-- ==============================================================================
-- 2. Player Profiles Table (Strict PII Separation & Privacy Controls)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.player_profiles (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 2 AND 80),
    full_name TEXT NULL CHECK (full_name IS NULL OR char_length(trim(full_name)) BETWEEN 2 AND 120),
    username TEXT NULL CHECK (username IS NULL OR username ~ '^[a-z0-9_]{3,32}$'),
    avatar_path TEXT NULL CHECK (avatar_path IS NULL OR char_length(avatar_path) <= 400),
    city TEXT NULL CHECK (city IS NULL OR char_length(trim(city)) <= 80),
    province TEXT NULL CHECK (province IS NULL OR char_length(trim(province)) <= 80),
    bio TEXT NULL CHECK (bio IS NULL OR char_length(bio) <= 400),
    profile_visibility TEXT NOT NULL DEFAULT 'members_or_connections'
        CHECK (profile_visibility IN ('public', 'members_or_connections', 'private')),
    discoverable BOOLEAN NOT NULL DEFAULT FALSE,
    looking_for_games BOOLEAN NOT NULL DEFAULT FALSE,
    show_stats_publicly BOOLEAN NOT NULL DEFAULT TRUE,
    show_match_history_publicly BOOLEAN NOT NULL DEFAULT FALSE,
    identity_qr_token_hash VARCHAR(64) NULL UNIQUE
        CHECK (identity_qr_token_hash IS NULL OR identity_qr_token_hash ~ '^[0-9a-f]{64}$'),
    identity_qr_token TEXT NULL UNIQUE
        CHECK (identity_qr_token IS NULL OR identity_qr_token ~ '^LCPID_[A-Za-z0-9_-]{32,128}$'),
    rebook_ready_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_player_profiles_username_lower
    ON public.player_profiles (lower(username))
    WHERE username IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_player_profiles_discovery
    ON public.player_profiles (discoverable, profile_visibility, city)
    WHERE discoverable = TRUE;

DROP TRIGGER IF EXISTS tr_player_profiles_updated_at ON public.player_profiles;
CREATE TRIGGER tr_player_profiles_updated_at
    BEFORE UPDATE ON public.player_profiles
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.player_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.player_profiles TO authenticated;
GRANT ALL ON public.player_profiles TO service_role;

DROP POLICY IF EXISTS player_select_own_profile ON public.player_profiles;
CREATE POLICY player_select_own_profile
    ON public.player_profiles
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

-- ==============================================================================
-- 3. Player Sports & Ratings Table (Self Skill vs Verified Rating Separation)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.player_sports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.player_profiles(user_id) ON DELETE CASCADE,
    sport_type TEXT NOT NULL CHECK (char_length(trim(sport_type)) BETWEEN 2 AND 40),
    self_skill_level TEXT NOT NULL DEFAULT 'intermediate'
        CHECK (self_skill_level IN ('beginner', 'intermediate', 'advanced', 'competitive')),
    verified_rating NUMERIC(5, 2) NULL CHECK (verified_rating IS NULL OR (verified_rating >= 0 AND verified_rating <= 10.00)),
    rating_system TEXT NULL CHECK (rating_system IS NULL OR char_length(trim(rating_system)) <= 40),
    preferred_hand TEXT NULL CHECK (preferred_hand IS NULL OR preferred_hand IN ('right', 'left', 'ambidextrous')),
    play_style TEXT NULL CHECK (play_style IS NULL OR char_length(trim(play_style)) <= 80),
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_player_sports_user_sport_lower
    ON public.player_sports (user_id, lower(trim(sport_type)));

CREATE UNIQUE INDEX IF NOT EXISTS uq_player_sports_one_primary
    ON public.player_sports (user_id)
    WHERE is_primary = TRUE;

DROP TRIGGER IF EXISTS tr_player_sports_updated_at ON public.player_sports;
CREATE TRIGGER tr_player_sports_updated_at
    BEFORE UPDATE ON public.player_sports
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.player_sports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_sports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.player_sports TO authenticated;
GRANT ALL ON public.player_sports TO service_role;

DROP POLICY IF EXISTS player_select_own_sports ON public.player_sports;
CREATE POLICY player_select_own_sports
    ON public.player_sports
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

-- ==============================================================================
-- 4. Player Connections & User Blocks (Symmetric Uniqueness + Isolation)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.player_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_user_id UUID NOT NULL REFERENCES public.player_profiles(user_id) ON DELETE CASCADE,
    recipient_user_id UUID NOT NULL REFERENCES public.player_profiles(user_id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined')),
    responded_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_player_connection_not_self CHECK (requester_user_id != recipient_user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_player_connections_pair
    ON public.player_connections (
        LEAST(requester_user_id, recipient_user_id),
        GREATEST(requester_user_id, recipient_user_id)
    );

CREATE INDEX IF NOT EXISTS idx_player_connections_recipient
    ON public.player_connections (recipient_user_id, status);

DROP TRIGGER IF EXISTS tr_player_connections_updated_at ON public.player_connections;
CREATE TRIGGER tr_player_connections_updated_at
    BEFORE UPDATE ON public.player_connections
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.player_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.player_connections TO authenticated;
GRANT ALL ON public.player_connections TO service_role;

DROP POLICY IF EXISTS player_select_own_connections ON public.player_connections;
CREATE POLICY player_select_own_connections
    ON public.player_connections
    FOR SELECT TO authenticated
    USING (requester_user_id = auth.uid() OR recipient_user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.player_blocks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    blocker_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    blocked_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_player_block_not_self CHECK (blocker_user_id != blocked_user_id),
    CONSTRAINT uq_player_block_pair UNIQUE (blocker_user_id, blocked_user_id)
);

ALTER TABLE public.player_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_blocks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.player_blocks TO authenticated;
GRANT ALL ON public.player_blocks TO service_role;

DROP POLICY IF EXISTS player_select_own_blocks ON public.player_blocks;
CREATE POLICY player_select_own_blocks
    ON public.player_blocks
    FOR SELECT TO authenticated
    USING (blocker_user_id = auth.uid());

-- Helper: True when either user has blocked the other
CREATE OR REPLACE FUNCTION public.are_players_blocked(p_user_a UUID, p_user_b UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.player_blocks b
        WHERE (b.blocker_user_id = p_user_a AND b.blocked_user_id = p_user_b)
           OR (b.blocker_user_id = p_user_b AND b.blocked_user_id = p_user_a)
    );
$$;

REVOKE ALL ON FUNCTION public.are_players_blocked(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ==============================================================================
-- 5. Looking-for-Players Activity Listings & Moderation Reports
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.player_activity_listings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.player_profiles(user_id) ON DELETE CASCADE,
    sport_type TEXT NOT NULL CHECK (char_length(trim(sport_type)) BETWEEN 2 AND 40),
    city TEXT NOT NULL CHECK (char_length(trim(city)) BETWEEN 2 AND 80),
    province TEXT NULL CHECK (province IS NULL OR char_length(trim(province)) <= 80),
    desired_skill_level TEXT NOT NULL DEFAULT 'all_levels'
        CHECK (desired_skill_level IN ('all_levels', 'beginner', 'intermediate', 'advanced', 'competitive')),
    title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 120),
    notes TEXT NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
    preferred_date DATE NULL,
    visibility TEXT NOT NULL DEFAULT 'public'
        CHECK (visibility IN ('public', 'connections_only')),
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'closed', 'removed')),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_activity_expiry CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_activity_listings_active
    ON public.player_activity_listings (status, sport_type, city, expires_at DESC);

DROP TRIGGER IF EXISTS tr_player_activity_listings_updated_at ON public.player_activity_listings;
CREATE TRIGGER tr_player_activity_listings_updated_at
    BEFORE UPDATE ON public.player_activity_listings
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.player_activity_listings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_activity_listings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.player_activity_listings TO authenticated;
GRANT ALL ON public.player_activity_listings TO service_role;

DROP POLICY IF EXISTS player_select_own_activity_listings ON public.player_activity_listings;
CREATE POLICY player_select_own_activity_listings
    ON public.player_activity_listings
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.player_activity_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID NOT NULL REFERENCES public.player_activity_listings(id) ON DELETE CASCADE,
    reporter_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 300),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_activity_report_per_user UNIQUE (listing_id, reporter_user_id)
);

ALTER TABLE public.player_activity_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_activity_reports FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.player_activity_reports TO service_role;

-- ==============================================================================
-- 6. Player Avatars Storage Bucket (Clean Path Isolation; Safe in PGlite)
-- ==============================================================================

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'buckets'
    ) THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES (
            'player-avatars',
            'player-avatars',
            FALSE,
            2097152,
            ARRAY['image/jpeg', 'image/png', 'image/webp']
        )
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'objects'
    ) THEN
        DROP POLICY IF EXISTS "Player can upload own avatar" ON storage.objects;
        CREATE POLICY "Player can upload own avatar"
            ON storage.objects FOR INSERT TO authenticated
            WITH CHECK (
                bucket_id = 'player-avatars'
                AND auth.uid()::text = (storage.foldername(name))[1]
            );

        DROP POLICY IF EXISTS "Player can update own avatar" ON storage.objects;
        CREATE POLICY "Player can update own avatar"
            ON storage.objects FOR UPDATE TO authenticated
            USING (
                bucket_id = 'player-avatars'
                AND auth.uid()::text = (storage.foldername(name))[1]
            );

        DROP POLICY IF EXISTS "Player can delete own avatar" ON storage.objects;
        CREATE POLICY "Player can delete own avatar"
            ON storage.objects FOR DELETE TO authenticated
            USING (
                bucket_id = 'player-avatars'
                AND auth.uid()::text = (storage.foldername(name))[1]
            );

        DROP POLICY IF EXISTS "Authenticated users can read non-private avatars" ON storage.objects;
        CREATE POLICY "Authenticated users can read non-private avatars"
            ON storage.objects FOR SELECT TO authenticated
            USING (
                bucket_id = 'player-avatars'
                AND (
                    auth.uid()::text = (storage.foldername(name))[1]
                    OR EXISTS (
                        SELECT 1 FROM public.player_profiles pp
                        WHERE pp.user_id::text = (storage.foldername(name))[1]
                          AND NOT public.are_players_blocked(auth.uid(), pp.user_id)
                          AND (
                              pp.profile_visibility = 'public'
                              OR (
                                  pp.profile_visibility = 'members_or_connections'
                                  AND EXISTS (
                                      SELECT 1 FROM public.player_connections pc
                                      WHERE pc.status = 'accepted'
                                        AND ((pc.requester_user_id = auth.uid() AND pc.recipient_user_id = pp.user_id)
                                          OR (pc.recipient_user_id = auth.uid() AND pc.requester_user_id = pp.user_id))
                                  )
                              )
                          )
                    )
                )
            );
    END IF;
END $$;

-- ==============================================================================
-- 7. Additive Rebook-Ready Ownership Columns on public.reservations
--    (Zero breaking changes to guest checkout; never auto-claims historical rows)
-- ==============================================================================

ALTER TABLE public.reservations
    ADD COLUMN IF NOT EXISTS user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS entitlement_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_user_id_start
    ON public.reservations (user_id, start_time DESC)
    WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_entitlement_user_start
    ON public.reservations (entitlement_user_id, start_time DESC)
    WHERE entitlement_user_id IS NOT NULL;

-- ==============================================================================
-- 8. Unified Account Capability Resolver & Player RPCs
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_my_account_capabilities()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT;
    v_has_profile BOOLEAN := FALSE;
    v_has_org BOOLEAN := FALSE;
    v_org_roles TEXT[];
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object(
            'authenticated', false,
            'user_id', NULL,
            'has_player_profile', false,
            'has_org_membership', false,
            'is_club_officer', false,
            'active_club_memberships_count', 0,
            'org_roles', '[]'::jsonb,
            'club_roles', '[]'::jsonb
        );
    END IF;

    SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

    SELECT EXISTS (
        SELECT 1 FROM public.player_profiles WHERE user_id = v_uid
    ) INTO v_has_profile;

    SELECT COALESCE(ARRAY_AGG(DISTINCT role), ARRAY[]::TEXT[])
    INTO v_org_roles
    FROM public.organization_members
    WHERE user_id = v_uid;

    v_has_org := COALESCE(array_length(v_org_roles, 1), 0) > 0;

    RETURN jsonb_build_object(
        'authenticated', true,
        'user_id', v_uid,
        'email', v_email,
        'has_player_profile', v_has_profile,
        'has_org_membership', v_has_org,
        'is_club_officer', false,
        'active_club_memberships_count', 0,
        'org_roles', to_jsonb(COALESCE(v_org_roles, ARRAY[]::TEXT[])),
        'club_roles', '[]'::jsonb
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_account_capabilities() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_account_capabilities() TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.issue_my_player_identity_qr()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_profile public.player_profiles%ROWTYPE;
    v_raw_token TEXT;
    v_hash TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required to generate a player identity QR pass.';
    END IF;

    SELECT * INTO v_profile FROM public.player_profiles WHERE user_id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Please create your player profile before generating a Player ID pass.';
    END IF;

    IF v_profile.identity_qr_token IS NOT NULL AND v_profile.identity_qr_token_hash IS NOT NULL THEN
        RETURN jsonb_build_object(
            'success', true,
            'identity_qr_token', v_profile.identity_qr_token
        );
    END IF;

    v_raw_token := 'LCPID_' || replace(replace(encode(gen_random_bytes(27), 'base64'), '+', '-'), '/', '_');
    v_raw_token := rtrim(v_raw_token, '=');
    v_hash := encode(digest(v_raw_token, 'sha256'), 'hex');

    UPDATE public.player_profiles
    SET identity_qr_token = v_raw_token,
        identity_qr_token_hash = v_hash,
        updated_at = now()
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
        'success', true,
        'identity_qr_token', v_raw_token
    );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_my_player_identity_qr() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_my_player_identity_qr() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_player_profile()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_profile public.player_profiles%ROWTYPE;
    v_sports JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_profile FROM public.player_profiles WHERE user_id = v_uid;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', ps.id,
        'user_id', ps.user_id,
        'sport_type', ps.sport_type,
        'self_skill_level', ps.self_skill_level,
        'verified_rating', ps.verified_rating,
        'rating_system', ps.rating_system,
        'preferred_hand', ps.preferred_hand,
        'play_style', ps.play_style,
        'is_primary', ps.is_primary,
        'updated_at', ps.updated_at
    ) ORDER BY ps.is_primary DESC, ps.sport_type ASC), '[]'::jsonb)
    INTO v_sports
    FROM public.player_sports ps
    WHERE ps.user_id = v_uid;

    RETURN jsonb_build_object(
        'user_id', v_profile.user_id,
        'display_name', v_profile.display_name,
        'full_name', v_profile.full_name,
        'username', v_profile.username,
        'avatar_path', v_profile.avatar_path,
        'city', v_profile.city,
        'province', v_profile.province,
        'bio', v_profile.bio,
        'profile_visibility', v_profile.profile_visibility,
        'discoverable', v_profile.discoverable,
        'looking_for_games', v_profile.looking_for_games,
        'show_stats_publicly', v_profile.show_stats_publicly,
        'show_match_history_publicly', v_profile.show_match_history_publicly,
        'identity_qr_token', v_profile.identity_qr_token,
        'sports', v_sports,
        'updated_at', v_profile.updated_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_player_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_player_profile() TO authenticated;

CREATE OR REPLACE FUNCTION public.upsert_my_player_profile(
    p_display_name TEXT,
    p_full_name TEXT DEFAULT NULL,
    p_username TEXT DEFAULT NULL,
    p_city TEXT DEFAULT NULL,
    p_province TEXT DEFAULT NULL,
    p_bio TEXT DEFAULT NULL,
    p_profile_visibility TEXT DEFAULT 'members_or_connections',
    p_discoverable BOOLEAN DEFAULT FALSE,
    p_looking_for_games BOOLEAN DEFAULT FALSE,
    p_show_stats_publicly BOOLEAN DEFAULT TRUE,
    p_show_match_history_publicly BOOLEAN DEFAULT FALSE,
    p_avatar_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_display TEXT := NULLIF(trim(COALESCE(p_display_name, '')), '');
    v_clean_username TEXT := NULLIF(lower(trim(COALESCE(p_username, ''))), '');
    v_clean_vis TEXT := COALESCE(NULLIF(trim(p_profile_visibility), ''), 'members_or_connections');
    v_raw_token TEXT;
    v_hash TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required to update player profile.';
    END IF;

    IF v_clean_display IS NULL OR char_length(v_clean_display) < 2 OR char_length(v_clean_display) > 80 THEN
        RAISE EXCEPTION 'Display name must be between 2 and 80 characters.';
    END IF;

    IF v_clean_username IS NOT NULL AND v_clean_username !~ '^[a-z0-9_]{3,32}$' THEN
        RAISE EXCEPTION 'Username must be 3–32 lowercase letters, numbers, or underscores.';
    END IF;

    IF v_clean_vis NOT IN ('public', 'members_or_connections', 'private') THEN
        RAISE EXCEPTION 'Invalid profile visibility.';
    END IF;

    INSERT INTO public.player_profiles (
        user_id, display_name, full_name, username, city, province, bio,
        profile_visibility, discoverable, looking_for_games,
        show_stats_publicly, show_match_history_publicly, avatar_path
    ) VALUES (
        v_uid,
        v_clean_display,
        NULLIF(trim(COALESCE(p_full_name, '')), ''),
        v_clean_username,
        NULLIF(trim(COALESCE(p_city, '')), ''),
        NULLIF(trim(COALESCE(p_province, '')), ''),
        NULLIF(trim(COALESCE(p_bio, '')), ''),
        v_clean_vis,
        COALESCE(p_discoverable, FALSE) AND v_clean_vis != 'private',
        COALESCE(p_looking_for_games, FALSE) AND v_clean_vis != 'private',
        COALESCE(p_show_stats_publicly, TRUE),
        COALESCE(p_show_match_history_publicly, FALSE),
        NULLIF(trim(COALESCE(p_avatar_path, '')), '')
    )
    ON CONFLICT (user_id) DO UPDATE
    SET display_name = EXCLUDED.display_name,
        full_name = COALESCE(EXCLUDED.full_name, public.player_profiles.full_name),
        username = COALESCE(EXCLUDED.username, public.player_profiles.username),
        city = EXCLUDED.city,
        province = EXCLUDED.province,
        bio = EXCLUDED.bio,
        profile_visibility = EXCLUDED.profile_visibility,
        discoverable = CASE WHEN EXCLUDED.profile_visibility = 'private' THEN FALSE ELSE COALESCE(p_discoverable, FALSE) END,
        looking_for_games = CASE WHEN EXCLUDED.profile_visibility = 'private' THEN FALSE ELSE COALESCE(p_looking_for_games, FALSE) END,
        show_stats_publicly = EXCLUDED.show_stats_publicly,
        show_match_history_publicly = EXCLUDED.show_match_history_publicly,
        avatar_path = COALESCE(EXCLUDED.avatar_path, public.player_profiles.avatar_path),
        updated_at = now();

    -- Automatically issue identity QR if not yet issued
    IF EXISTS (SELECT 1 FROM public.player_profiles WHERE user_id = v_uid AND identity_qr_token IS NULL) THEN
        v_raw_token := 'LCPID_' || replace(replace(encode(gen_random_bytes(27), 'base64'), '+', '-'), '/', '_');
        v_raw_token := rtrim(v_raw_token, '=');
        v_hash := encode(digest(v_raw_token, 'sha256'), 'hex');
        UPDATE public.player_profiles
        SET identity_qr_token = v_raw_token,
            identity_qr_token_hash = v_hash
        WHERE user_id = v_uid;
    END IF;

    RETURN public.get_my_player_profile();
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'That username is already taken. Please choose another handle.';
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_my_player_profile(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_my_player_profile(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.upsert_my_player_sport(
    p_sport_type TEXT,
    p_self_skill_level TEXT DEFAULT 'intermediate',
    p_preferred_hand TEXT DEFAULT NULL,
    p_play_style TEXT DEFAULT NULL,
    p_is_primary BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_sport TEXT := NULLIF(trim(COALESCE(p_sport_type, '')), '');
    v_clean_hand TEXT := NULLIF(trim(COALESCE(p_preferred_hand, '')), '');
    v_existing_id UUID;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF v_clean_sport IS NULL OR char_length(v_clean_sport) < 2 THEN
        RAISE EXCEPTION 'Sport name is required.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.player_profiles WHERE user_id = v_uid) THEN
        RAISE EXCEPTION 'Please create your player profile first.';
    END IF;

    IF p_self_skill_level NOT IN ('beginner', 'intermediate', 'advanced', 'competitive') THEN
        RAISE EXCEPTION 'Invalid skill level.';
    END IF;

    IF v_clean_hand IS NOT NULL AND v_clean_hand NOT IN ('right', 'left', 'ambidextrous') THEN
        RAISE EXCEPTION 'Invalid preferred hand.';
    END IF;

    IF COALESCE(p_is_primary, FALSE) THEN
        UPDATE public.player_sports
        SET is_primary = FALSE, updated_at = now()
        WHERE user_id = v_uid AND is_primary = TRUE;
    END IF;

    SELECT id INTO v_existing_id
    FROM public.player_sports
    WHERE user_id = v_uid AND lower(trim(sport_type)) = lower(v_clean_sport);

    IF v_existing_id IS NULL THEN
        INSERT INTO public.player_sports (
            user_id, sport_type, self_skill_level, preferred_hand, play_style, is_primary
        ) VALUES (
            v_uid, v_clean_sport, p_self_skill_level, v_clean_hand,
            NULLIF(trim(COALESCE(p_play_style, '')), ''),
            COALESCE(p_is_primary, FALSE)
        );
    ELSE
        UPDATE public.player_sports
        SET sport_type = v_clean_sport,
            self_skill_level = p_self_skill_level,
            preferred_hand = v_clean_hand,
            play_style = NULLIF(trim(COALESCE(p_play_style, '')), ''),
            is_primary = COALESCE(p_is_primary, FALSE),
            updated_at = now()
        WHERE id = v_existing_id;
    END IF;

    RETURN public.get_my_player_profile();
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_my_player_sport(TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_my_player_sport(TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.remove_my_player_sport(p_sport_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;
    DELETE FROM public.player_sports WHERE id = p_sport_id AND user_id = v_uid;
    RETURN public.get_my_player_profile();
END;
$$;

REVOKE ALL ON FUNCTION public.remove_my_player_sport(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_my_player_sport(UUID) TO authenticated;

-- Player bookings RPC (explicit user_id or entitlement_user_id ONLY; never claims by email/phone)
CREATE OR REPLACE FUNCTION public.get_my_player_bookings()
RETURNS TABLE (
    reservation_id UUID,
    reference_code VARCHAR,
    facility_id UUID,
    facility_name TEXT,
    facility_address TEXT,
    court_id UUID,
    court_name TEXT,
    sport_type TEXT,
    booking_date DATE,
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    time_slot_label TEXT,
    duration_minutes INT,
    price NUMERIC,
    currency TEXT,
    status TEXT,
    checked_in_at TIMESTAMPTZ,
    qr_pass_token TEXT,
    pass_status TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    RETURN QUERY
    SELECT
        r.id AS reservation_id,
        r.reference_code,
        r.facility_id,
        f.name AS facility_name,
        f.address AS facility_address,
        r.court_id,
        c.name AS court_name,
        c.sport_type,
        r.booking_date,
        r.start_time,
        r.end_time,
        r.time_slot_label,
        r.duration_minutes,
        r.price,
        f.currency,
        r.status,
        r.checked_in_at,
        bp.pass_token AS qr_pass_token,
        bp.status::text AS pass_status
    FROM public.reservations r
    JOIN public.facilities f ON f.id = r.facility_id
    JOIN public.courts c ON c.id = r.court_id
    LEFT JOIN public.booking_passes bp ON bp.reservation_id = r.id
    WHERE (r.user_id = v_uid OR r.entitlement_user_id = v_uid)
    ORDER BY r.start_time DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_player_bookings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_player_bookings() TO authenticated;

-- ==============================================================================
-- 9. Privacy-Aware Player Discovery, Connections, Blocks & Activity Listings
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.discover_players(
    p_sport_type TEXT DEFAULT NULL,
    p_city TEXT DEFAULT NULL,
    p_skill_level TEXT DEFAULT NULL,
    p_looking_only BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_rows JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Sign in to discover players.';
    END IF;

    SELECT COALESCE(jsonb_agg(row_obj ORDER BY looking_for_games DESC, display_name ASC), '[]'::jsonb)
    INTO v_rows
    FROM (
        SELECT
            pp.looking_for_games,
            pp.display_name,
            jsonb_build_object(
                'user_id', pp.user_id,
                'display_name', pp.display_name,
                'username', pp.username,
                'avatar_path', pp.avatar_path,
                'city', pp.city,
                'province', pp.province,
                'bio', pp.bio,
                'looking_for_games', pp.looking_for_games,
                'primary_sport', (
                    SELECT ps.sport_type FROM public.player_sports ps
                    WHERE ps.user_id = pp.user_id ORDER BY ps.is_primary DESC, ps.created_at ASC LIMIT 1
                ),
                'primary_skill_level', (
                    SELECT ps.self_skill_level FROM public.player_sports ps
                    WHERE ps.user_id = pp.user_id ORDER BY ps.is_primary DESC, ps.created_at ASC LIMIT 1
                ),
                'verified_rating', (
                    SELECT ps.verified_rating FROM public.player_sports ps
                    WHERE ps.user_id = pp.user_id ORDER BY ps.is_primary DESC, ps.created_at ASC LIMIT 1
                ),
                'connection_status', COALESCE((
                    SELECT CASE
                        WHEN pc.status = 'accepted' THEN 'accepted'
                        WHEN pc.status = 'pending' AND pc.requester_user_id = v_uid THEN 'pending_outgoing'
                        WHEN pc.status = 'pending' AND pc.recipient_user_id = v_uid THEN 'pending_incoming'
                        ELSE 'none'
                    END
                    FROM public.player_connections pc
                    WHERE (pc.requester_user_id = v_uid AND pc.recipient_user_id = pp.user_id)
                       OR (pc.recipient_user_id = v_uid AND pc.requester_user_id = pp.user_id)
                    LIMIT 1
                ), 'none'),
                'sports', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'id', s.id,
                        'user_id', s.user_id,
                        'sport_type', s.sport_type,
                        'self_skill_level', s.self_skill_level,
                        'verified_rating', s.verified_rating,
                        'rating_system', s.rating_system,
                        'preferred_hand', s.preferred_hand,
                        'play_style', s.play_style,
                        'is_primary', s.is_primary
                    ) ORDER BY s.is_primary DESC)
                    FROM public.player_sports s WHERE s.user_id = pp.user_id
                ), '[]'::jsonb)
            ) AS row_obj
        FROM public.player_profiles pp
        WHERE pp.user_id != v_uid
          AND pp.discoverable = TRUE
          AND pp.profile_visibility IN ('public', 'members_or_connections')
          AND NOT public.are_players_blocked(v_uid, pp.user_id)
          AND (
              pp.profile_visibility = 'public'
              OR EXISTS (
                  SELECT 1 FROM public.player_connections pc
                  WHERE pc.status = 'accepted'
                    AND ((pc.requester_user_id = v_uid AND pc.recipient_user_id = pp.user_id)
                      OR (pc.recipient_user_id = v_uid AND pc.requester_user_id = pp.user_id))
              )
          )
          AND (NOT COALESCE(p_looking_only, FALSE) OR pp.looking_for_games = TRUE)
          AND (NULLIF(trim(COALESCE(p_city, '')), '') IS NULL OR lower(COALESCE(pp.city, '')) LIKE '%' || lower(trim(p_city)) || '%')
          AND (
              NULLIF(trim(COALESCE(p_sport_type, '')), '') IS NULL
              OR EXISTS (
                  SELECT 1 FROM public.player_sports ps
                  WHERE ps.user_id = pp.user_id
                    AND lower(trim(ps.sport_type)) = lower(trim(p_sport_type))
                    AND (NULLIF(trim(COALESCE(p_skill_level, '')), '') IS NULL OR ps.self_skill_level = p_skill_level)
              )
          )
    ) sub;

    RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.discover_players(TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discover_players(TEXT, TEXT, TEXT, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.send_player_connection_request(p_target_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_target public.player_profiles%ROWTYPE;
    v_conn public.player_connections%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;
    IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
        RAISE EXCEPTION 'Valid target player is required.';
    END IF;
    IF public.are_players_blocked(v_uid, p_target_user_id) THEN
        RAISE EXCEPTION 'Cannot connect with this player.';
    END IF;

    -- Ensure sender has a profile
    IF NOT EXISTS (SELECT 1 FROM public.player_profiles WHERE user_id = v_uid) THEN
        RAISE EXCEPTION 'Please complete your player profile before sending connection requests.';
    END IF;

    SELECT * INTO v_target FROM public.player_profiles WHERE user_id = p_target_user_id;
    IF NOT FOUND OR v_target.profile_visibility = 'private' THEN
        RAISE EXCEPTION 'Player profile is unavailable.';
    END IF;

    SELECT * INTO v_conn
    FROM public.player_connections
    WHERE LEAST(requester_user_id, recipient_user_id) = LEAST(v_uid, p_target_user_id)
      AND GREATEST(requester_user_id, recipient_user_id) = GREATEST(v_uid, p_target_user_id);

    IF FOUND THEN
        IF v_conn.status = 'accepted' THEN
            RETURN jsonb_build_object('success', true, 'status', 'accepted', 'id', v_conn.id);
        ELSIF v_conn.status = 'pending' THEN
            RETURN jsonb_build_object('success', true, 'status', 'pending', 'id', v_conn.id);
        ELSE
            UPDATE public.player_connections
            SET requester_user_id = v_uid,
                recipient_user_id = p_target_user_id,
                status = 'pending',
                responded_at = NULL,
                updated_at = now()
            WHERE id = v_conn.id
            RETURNING * INTO v_conn;
            RETURN jsonb_build_object('success', true, 'status', v_conn.status, 'id', v_conn.id);
        END IF;
    END IF;

    INSERT INTO public.player_connections (requester_user_id, recipient_user_id, status)
    VALUES (v_uid, p_target_user_id, 'pending')
    RETURNING * INTO v_conn;

    RETURN jsonb_build_object('success', true, 'status', v_conn.status, 'id', v_conn.id);
END;
$$;

REVOKE ALL ON FUNCTION public.send_player_connection_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_player_connection_request(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.respond_player_connection_request(
    p_connection_id UUID,
    p_decision TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_conn public.player_connections%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;
    IF p_decision NOT IN ('accepted', 'declined') THEN
        RAISE EXCEPTION 'Invalid connection decision.';
    END IF;

    SELECT * INTO v_conn FROM public.player_connections WHERE id = p_connection_id FOR UPDATE;
    IF NOT FOUND OR v_conn.recipient_user_id != v_uid THEN
        RAISE EXCEPTION 'Connection request not found.';
    END IF;
    IF v_conn.status != 'pending' THEN
        RAISE EXCEPTION 'Connection request has already been handled.';
    END IF;

    UPDATE public.player_connections
    SET status = p_decision,
        responded_at = now(),
        updated_at = now()
    WHERE id = v_conn.id;

    RETURN jsonb_build_object('success', true, 'id', v_conn.id, 'status', p_decision);
END;
$$;

REVOKE ALL ON FUNCTION public.respond_player_connection_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_player_connection_request(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.block_player(p_target_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;
    IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
        RAISE EXCEPTION 'Invalid user to block.';
    END IF;

    INSERT INTO public.player_blocks (blocker_user_id, blocked_user_id)
    VALUES (v_uid, p_target_user_id)
    ON CONFLICT (blocker_user_id, blocked_user_id) DO NOTHING;

    DELETE FROM public.player_connections
    WHERE (requester_user_id = v_uid AND recipient_user_id = p_target_user_id)
       OR (recipient_user_id = v_uid AND requester_user_id = p_target_user_id);

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.block_player(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.block_player(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_player_activity_listing(
    p_sport_type TEXT,
    p_city TEXT,
    p_province TEXT DEFAULT NULL,
    p_desired_skill_level TEXT DEFAULT 'all_levels',
    p_title TEXT DEFAULT NULL,
    p_notes TEXT DEFAULT NULL,
    p_preferred_date DATE DEFAULT NULL,
    p_visibility TEXT DEFAULT 'public',
    p_expires_in_days INT DEFAULT 7
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_row public.player_activity_listings%ROWTYPE;
    v_days INT := GREATEST(1, LEAST(14, COALESCE(p_expires_in_days, 7)));
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.player_profiles WHERE user_id = v_uid) THEN
        RAISE EXCEPTION 'Please create your player profile first.';
    END IF;

    INSERT INTO public.player_activity_listings (
        user_id, sport_type, city, province, desired_skill_level,
        title, notes, preferred_date, visibility, expires_at
    ) VALUES (
        v_uid,
        trim(p_sport_type),
        trim(p_city),
        NULLIF(trim(COALESCE(p_province, '')), ''),
        COALESCE(NULLIF(trim(p_desired_skill_level), ''), 'all_levels'),
        trim(p_title),
        NULLIF(trim(COALESCE(p_notes, '')), ''),
        p_preferred_date,
        COALESCE(NULLIF(trim(p_visibility), ''), 'public'),
        now() + make_interval(days => v_days)
    )
    RETURNING * INTO v_row;

    RETURN jsonb_build_object('success', true, 'id', v_row.id, 'expires_at', v_row.expires_at);
END;
$$;

REVOKE ALL ON FUNCTION public.create_player_activity_listing(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE, TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_player_activity_listing(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE, TEXT, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_active_activity_listings(
    p_sport_type TEXT DEFAULT NULL,
    p_city TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_rows JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Sign in to browse Looking for Players listings.';
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', al.id,
        'user_id', al.user_id,
        'author_display_name', pp.display_name,
        'sport_type', al.sport_type,
        'city', al.city,
        'province', al.province,
        'desired_skill_level', al.desired_skill_level,
        'title', al.title,
        'notes', al.notes,
        'preferred_date', al.preferred_date,
        'visibility', al.visibility,
        'expires_at', al.expires_at,
        'created_at', al.created_at
    ) ORDER BY al.created_at DESC), '[]'::jsonb)
    INTO v_rows
    FROM public.player_activity_listings al
    JOIN public.player_profiles pp ON pp.user_id = al.user_id
    WHERE al.status = 'active'
      AND al.expires_at > now()
      AND pp.profile_visibility != 'private'
      AND NOT public.are_players_blocked(v_uid, al.user_id)
      AND (
          al.user_id = v_uid
          OR al.visibility = 'public'
          OR (
              al.visibility = 'connections_only'
              AND EXISTS (
                  SELECT 1 FROM public.player_connections pc
                  WHERE pc.status = 'accepted'
                    AND ((pc.requester_user_id = v_uid AND pc.recipient_user_id = al.user_id)
                      OR (pc.recipient_user_id = v_uid AND pc.requester_user_id = al.user_id))
              )
          )
      )
      AND (NULLIF(trim(COALESCE(p_sport_type, '')), '') IS NULL OR lower(trim(al.sport_type)) = lower(trim(p_sport_type)))
      AND (NULLIF(trim(COALESCE(p_city, '')), '') IS NULL OR lower(al.city) LIKE '%' || lower(trim(p_city)) || '%');

    RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.get_active_activity_listings(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_activity_listings(TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.report_activity_listing(
    p_listing_id UUID,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;
    INSERT INTO public.player_activity_reports (listing_id, reporter_user_id, reason)
    VALUES (p_listing_id, v_uid, trim(p_reason))
    ON CONFLICT (listing_id, reporter_user_id) DO UPDATE SET reason = EXCLUDED.reason;
    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.report_activity_listing(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_activity_listing(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_player_connections()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_rows JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'connection_id', pc.id,
        'status', pc.status,
        'direction', CASE WHEN pc.requester_user_id = v_uid THEN 'outgoing' ELSE 'incoming' END,
        'other_user_id', CASE WHEN pc.requester_user_id = v_uid THEN pc.recipient_user_id ELSE pc.requester_user_id END,
        'display_name', COALESCE(pp.display_name, 'LockaCourt Player'),
        'username', pp.username,
        'city', pp.city,
        'province', pp.province,
        'looking_for_games', COALESCE(pp.looking_for_games, FALSE),
        'created_at', pc.created_at
    ) ORDER BY pc.updated_at DESC), '[]'::jsonb)
    INTO v_rows
    FROM public.player_connections pc
    LEFT JOIN public.player_profiles pp
      ON pp.user_id = CASE WHEN pc.requester_user_id = v_uid THEN pc.recipient_user_id ELSE pc.requester_user_id END
    WHERE (pc.requester_user_id = v_uid OR pc.recipient_user_id = v_uid)
      AND NOT public.are_players_blocked(pc.requester_user_id, pc.recipient_user_id);

    RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_player_connections() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_player_connections() TO authenticated;

COMMIT;
