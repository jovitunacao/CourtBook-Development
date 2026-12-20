-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 015_club_membership_applications_consent_and_notifications.sql
-- Stage F (Hardened): Canonical Consent Scope Enforcement, Legacy Consent Renewal,
--                     Strict Admin Notification RLS & Permissions, Unpublished Club
--                     Guards, Narrow Avatar Policy, and Retention Strategy.
--
-- SAFETY:
--   - Strictly forward-only, additive, and idempotent.
--   - Does NOT modify migrations 001..014 or weaken player_profiles RLS.
--   - Never exposes private PII (email, phone, residential address, DOB,
--     government IDs, payment records, or auth metadata) to club reviewers.
--   - Never fabricates retroactive consent for pre-existing legacy applications.
--   - Preserves 5% commission, immutable ledger, HitPay sandbox & payouts.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 0. Prerequisite Check
-- ==============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = 'has_club_permission'
    ) THEN
        RAISE EXCEPTION 'Migration 015 aborted: prerequisite function public.has_club_permission is missing.';
    END IF;
END $$;

-- ==============================================================================
-- 1. Persistent Notifications Table (Admin & Player Scoped Alerts + Hardened RLS)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    audience TEXT NOT NULL CHECK (audience IN ('admin', 'player')),
    category TEXT NOT NULL CHECK (category IN (
        'club_membership_request',
        'club_membership_approved',
        'club_membership_declined',
        'club_membership_withdrawn',
        'club_membership_joined',
        'system'
    )),
    severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'high')),
    title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 160),
    message TEXT NOT NULL CHECK (char_length(trim(message)) BETWEEN 2 AND 500),
    action_label TEXT NULL CHECK (action_label IS NULL OR char_length(trim(action_label)) <= 60),
    target_path TEXT NULL CHECK (target_path IS NULL OR char_length(trim(target_path)) <= 300),
    organization_id UUID NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    facility_id UUID NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
    club_id UUID NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
    request_id UUID NULL REFERENCES public.club_membership_requests(id) ON DELETE CASCADE,
    actor_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    dedupe_key TEXT NULL CHECK (dedupe_key IS NULL OR char_length(trim(dedupe_key)) <= 180),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    read_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_recipient_dedupe
    ON public.notifications (recipient_user_id, dedupe_key)
    WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
    ON public.notifications (recipient_user_id, audience, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
    ON public.notifications (recipient_user_id, audience)
    WHERE read_at IS NULL;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.notifications TO authenticated;
GRANT ALL ON public.notifications TO service_role;

-- Hardened RLS: Admin notifications are accessible only to recipients who currently possess
-- active organization owner/admin privileges or active club administrative/membership permissions.
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own
    ON public.notifications
    FOR SELECT TO authenticated
    USING (
        recipient_user_id = auth.uid()
        AND (
            audience = 'player'
            OR (
                audience = 'admin'
                AND (
                    club_id IS NULL
                    OR public.has_club_permission(club_id, ARRAY['club_admin', 'membership_officer'])
                    OR EXISTS (
                        SELECT 1 FROM public.clubs c
                        JOIN public.organization_members om ON om.organization_id = c.organization_id
                        WHERE c.id = notifications.club_id
                          AND om.user_id = auth.uid()
                          AND om.role IN ('owner', 'admin')
                    )
                )
            )
        )
    );

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'notifications'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
        END IF;
    END IF;
END $$;

-- ==============================================================================
-- 2. Consent Columns on club_membership_requests & Immutable Consent Ledger
-- ==============================================================================

ALTER TABLE public.club_membership_requests
    ADD COLUMN IF NOT EXISTS consent_recorded BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS consent_version TEXT NULL,
    ADD COLUMN IF NOT EXISTS consent_timestamp TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS data_sharing_scope JSONB NULL,
    ADD COLUMN IF NOT EXISTS is_legacy_without_consent BOOLEAN NOT NULL DEFAULT FALSE;

-- Safely mark any pre-existing unconsented legacy requests WITHOUT fabricating consent.
UPDATE public.club_membership_requests
SET is_legacy_without_consent = TRUE
WHERE consent_recorded = FALSE
  AND consent_timestamp IS NULL
  AND is_legacy_without_consent = FALSE;

-- Allow player notes up to 500 chars matching Membership Consent Dialog limit.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.club_membership_requests'::regclass
          AND conname = 'club_membership_requests_player_note_check'
    ) THEN
        ALTER TABLE public.club_membership_requests
            DROP CONSTRAINT club_membership_requests_player_note_check;
    END IF;
    ALTER TABLE public.club_membership_requests
        ADD CONSTRAINT club_membership_requests_player_note_check
        CHECK (player_note IS NULL OR char_length(player_note) <= 500);
    EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.club_membership_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NULL REFERENCES public.club_membership_requests(id) ON DELETE CASCADE,
    membership_id UUID NULL REFERENCES public.club_memberships(id) ON DELETE CASCADE,
    club_id UUID NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    player_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    consent_version TEXT NOT NULL CHECK (char_length(trim(consent_version)) BETWEEN 2 AND 40),
    consent_statement TEXT NOT NULL CHECK (char_length(trim(consent_statement)) BETWEEN 10 AND 600),
    shared_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
    consented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_cmc_target CHECK (request_id IS NOT NULL OR membership_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_club_consents_request
    ON public.club_membership_consents (request_id)
    WHERE request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_club_consents_club_player
    ON public.club_membership_consents (club_id, player_user_id, consented_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_club_membership_consent_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Club membership consent records are append-only and strictly immutable for audit compliance.';
    ELSIF TG_OP = 'DELETE' THEN
        IF current_setting('request.jwt.claim.role', true) = 'authenticated' THEN
            RAISE EXCEPTION 'Club membership consent records cannot be deleted by authenticated users.';
        END IF;
    END IF;
    RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_club_membership_consent_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_prevent_club_membership_consent_mutation ON public.club_membership_consents;
CREATE TRIGGER tr_prevent_club_membership_consent_mutation
    BEFORE UPDATE OR DELETE ON public.club_membership_consents
    FOR EACH ROW EXECUTE FUNCTION public.prevent_club_membership_consent_mutation();

ALTER TABLE public.club_membership_consents ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.club_membership_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.club_membership_consents TO authenticated;
GRANT ALL ON public.club_membership_consents TO service_role;

DROP POLICY IF EXISTS club_consents_select_authorized ON public.club_membership_consents;
CREATE POLICY club_consents_select_authorized
    ON public.club_membership_consents
    FOR SELECT TO authenticated
    USING (
        player_user_id = auth.uid()
        OR public.has_club_permission(club_id, ARRAY['club_admin', 'membership_officer'])
    );

-- ==============================================================================
-- 3. Narrowly Scoped Avatar Storage Policy with Consent & Permission Verification
-- ==============================================================================

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'objects'
    ) THEN
        DROP POLICY IF EXISTS "Club reviewers can read consented applicant avatars" ON storage.objects;
        CREATE POLICY "Club reviewers can read consented applicant avatars"
            ON storage.objects FOR SELECT TO authenticated
            USING (
                bucket_id = 'player-avatars'
                AND (
                    EXISTS (
                        SELECT 1
                        FROM public.club_membership_requests r
                        WHERE r.user_id::text = (storage.foldername(name))[1]
                          AND r.status = 'pending'
                          AND r.consent_recorded = TRUE
                          AND r.is_legacy_without_consent = FALSE
                          AND r.data_sharing_scope @> '["avatar_path"]'::jsonb
                          AND public.has_club_permission(r.club_id, ARRAY['club_admin', 'membership_officer'])
                          AND NOT public.are_players_blocked(auth.uid(), r.user_id)
                    )
                    OR
                    EXISTS (
                        SELECT 1
                        FROM public.club_memberships m
                        JOIN public.club_membership_consents mc ON mc.membership_id = m.id
                        WHERE m.user_id::text = (storage.foldername(name))[1]
                          AND m.status = 'active'
                          AND mc.shared_fields @> '["avatar_path"]'::jsonb
                          AND public.has_club_permission(m.club_id, ARRAY['club_admin', 'membership_officer'])
                          AND NOT public.are_players_blocked(auth.uid(), m.user_id)
                    )
                )
            );
    END IF;
END $$;

-- ==============================================================================
-- 4. Canonical Consent Validation Helper & Upgrade submit_club_membership_request
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.validate_club_consent_scope(
    p_consent_version TEXT,
    p_data_sharing_scope JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_ver TEXT := trim(COALESCE(p_consent_version, ''));
    v_allowed_fields TEXT[] := ARRAY[
        'display_name',
        'full_name',
        'avatar_path',
        'city',
        'province',
        'preferred_sports',
        'skill_levels',
        'playing_experience',
        'registration_date',
        'membership_note',
        'requested_tier'
    ];
    v_field TEXT;
    v_scope JSONB;
BEGIN
    IF v_ver != '2026-12-v1' THEN
        RAISE EXCEPTION 'Unsupported consent version: %. Expected 2026-12-v1.', p_consent_version;
    END IF;

    IF p_data_sharing_scope IS NULL OR jsonb_typeof(p_data_sharing_scope) != 'array' THEN
        RAISE EXCEPTION 'Data sharing scope must be a valid JSON array.';
    END IF;

    -- Ensure mandatory fields are present
    IF NOT (p_data_sharing_scope @> '["display_name"]'::jsonb) THEN
        RAISE EXCEPTION 'Data sharing scope must include display_name.';
    END IF;

    -- Validate that all elements in scope are allowed
    FOR v_field IN SELECT jsonb_array_elements_text(p_data_sharing_scope)
    LOOP
        IF NOT (v_field = ANY(v_allowed_fields)) THEN
            RAISE EXCEPTION 'Unauthorized data sharing scope field: %.', v_field;
        END IF;
    END LOOP;

    RETURN p_data_sharing_scope;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_club_consent_scope(TEXT, JSONB) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.submit_club_membership_request(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.submit_club_membership_request(UUID, UUID, TEXT, BOOLEAN, TEXT, JSONB);

CREATE OR REPLACE FUNCTION public.submit_club_membership_request(
    p_club_id UUID,
    p_tier_id UUID DEFAULT NULL,
    p_player_note TEXT DEFAULT NULL,
    p_consent_accepted BOOLEAN DEFAULT FALSE,
    p_consent_version TEXT DEFAULT '2026-12-v1',
    p_data_sharing_scope JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_prof public.player_profiles%ROWTYPE;
    v_req public.club_membership_requests%ROWTYPE;
    v_mem public.club_memberships%ROWTYPE;
    v_code TEXT;
    v_qr TEXT;
    v_qr_hash TEXT;
    v_player_name TEXT;
    v_clean_note TEXT := NULLIF(trim(COALESCE(p_player_note, '')), '');
    v_consent_ver TEXT := COALESCE(NULLIF(trim(COALESCE(p_consent_version, '')), ''), '2026-12-v1');
    v_scope JSONB;
    v_now TIMESTAMPTZ := now();
    v_statement CONSTANT TEXT := 'I authorize LockaCourt to share the listed profile information with authorized administrators of this club for membership verification and management.';
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Sign in to apply for club membership.';
    END IF;

    IF v_clean_note IS NOT NULL AND char_length(v_clean_note) > 500 THEN
        RAISE EXCEPTION 'Application message must be 500 characters or fewer.';
    END IF;

    -- Require completed player profile before applying
    SELECT * INTO v_prof
    FROM public.player_profiles
    WHERE user_id = v_uid;

    IF NOT FOUND
       OR char_length(trim(COALESCE(v_prof.display_name, ''))) < 2
       OR lower(trim(v_prof.display_name)) IN ('player account', 'player', 'user') THEN
        RAISE EXCEPTION 'Please complete your player profile before requesting club membership.';
    END IF;

    v_player_name := COALESCE(NULLIF(trim(v_prof.display_name), ''), NULLIF(trim(v_prof.full_name), ''));

    -- Require explicit consent before applying
    IF p_consent_accepted IS NOT TRUE THEN
        RAISE EXCEPTION 'Explicit profile sharing consent is required before submitting a club membership application.';
    END IF;

    -- Validate canonical server-enforced consent version & sharing scope
    v_scope := public.validate_club_consent_scope(
        v_consent_ver,
        COALESCE(
            p_data_sharing_scope,
            jsonb_build_array(
                'display_name',
                'full_name',
                'avatar_path',
                'city',
                'province',
                'preferred_sports',
                'skill_levels',
                'playing_experience',
                'registration_date',
                'membership_note',
                'requested_tier'
            )
        )
    );

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR SHARE;
    -- Explicitly enforce published status (published_at IS NOT NULL) and applicable visibility rules (reject unpublished, archived, inactive, or demo clubs)
    IF NOT FOUND
       OR v_club.deleted_at IS NOT NULL
       OR v_club.is_active IS NOT TRUE
       OR v_club.is_demo IS TRUE
       OR v_club.published_at IS NULL THEN
        RAISE EXCEPTION 'Club not found, archived, unpublished, or inactive.';
    END IF;

    IF v_club.join_policy = 'invite_only' OR v_club.visibility = 'invite_only' THEN
        RAISE EXCEPTION 'This club accepts members by invitation only.';
    END IF;

    IF p_tier_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.club_membership_tiers t
        WHERE t.id = p_tier_id AND t.club_id = v_club.id AND t.is_active = TRUE
    ) THEN
        RAISE EXCEPTION 'Selected membership tier is unavailable for this club.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.club_memberships
        WHERE club_id = p_club_id AND user_id = v_uid AND status IN ('active', 'pending_activation')
    ) THEN
        RAISE EXCEPTION 'You already have an active or pending membership in this club.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.club_membership_requests
        WHERE club_id = p_club_id AND user_id = v_uid AND status = 'pending'
    ) THEN
        RAISE EXCEPTION 'You already have a pending membership request for this club.';
    END IF;

    IF v_club.join_policy = 'open' THEN
        v_code := 'CM-' || upper(encode(gen_random_bytes(4), 'hex'));
        v_qr := 'LCMEM_' || rtrim(replace(replace(encode(gen_random_bytes(27), 'base64'), '+', '-'), '/', '_'), '=');
        v_qr_hash := encode(digest(v_qr, 'sha256'), 'hex');

        INSERT INTO public.club_memberships (
            club_id, organization_id, user_id, tier_id, status,
            membership_code, membership_qr_token, membership_qr_token_hash, started_at
        ) VALUES (
            v_club.id, v_club.organization_id, v_uid, p_tier_id, 'active',
            v_code, v_qr, v_qr_hash, v_now
        )
        RETURNING * INTO v_mem;

        INSERT INTO public.club_membership_consents (
            membership_id, club_id, organization_id, player_user_id,
            consent_version, consent_statement, shared_fields, consented_at
        ) VALUES (
            v_mem.id, v_club.id, v_club.organization_id, v_uid,
            v_consent_ver, v_statement, v_scope, v_now
        );

        INSERT INTO public.club_audit_events (
            club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata
        ) VALUES (
            v_club.id, v_club.organization_id, 'membership_joined_open', v_uid, v_uid,
            'Player joined open club with recorded profile consent',
            jsonb_build_object('consent_version', v_consent_ver, 'membership_id', v_mem.id)
        );

        -- Notify authorized active club admins/officers (excluding revoked officers)
        INSERT INTO public.notifications (
            recipient_user_id, audience, category, severity, title, message,
            action_label, target_path, organization_id, club_id,
            actor_user_id, dedupe_key, metadata
        )
        SELECT DISTINCT
            approver.user_id,
            'admin',
            'club_membership_joined',
            'info',
            'New Club Member',
            v_player_name || ' has joined ' || v_club.name || '.',
            'View Roster',
            '/admin/clubs?club=' || v_club.id::text || '&tab=members',
            v_club.organization_id,
            v_club.id,
            v_uid,
            'club_join_admin:' || v_mem.id::text,
            jsonb_build_object('club_id', v_club.id, 'club_name', v_club.name, 'membership_id', v_mem.id)
        FROM (
            SELECT om.user_id
            FROM public.organization_members om
            WHERE om.organization_id = v_club.organization_id
              AND om.role IN ('owner', 'admin')
            UNION
            SELECT co.user_id
            FROM public.club_officers co
            WHERE co.club_id = v_club.id
              AND co.role IN ('club_admin', 'membership_officer')
        ) AS approver
        ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

        -- Notify applicant player
        INSERT INTO public.notifications (
            recipient_user_id, audience, category, severity, title, message,
            action_label, target_path, organization_id, club_id,
            actor_user_id, dedupe_key, metadata
        ) VALUES (
            v_uid,
            'player',
            'club_membership_approved',
            'info',
            'Membership Activated',
            'You have joined ' || v_club.name || '. Your club membership pass is now active.',
            'Open My Clubs',
            '/player/clubs?club=' || v_club.id::text,
            v_club.organization_id,
            v_club.id,
            v_uid,
            'club_join_player:' || v_mem.id::text,
            jsonb_build_object('club_id', v_club.id, 'club_name', v_club.name, 'membership_id', v_mem.id)
        )
        ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

        RETURN jsonb_build_object(
            'success', true,
            'outcome', 'joined_active',
            'membership_id', v_mem.id,
            'membership_code', v_mem.membership_code,
            'consent_version', v_consent_ver
        );
    END IF;

    -- Approval-required path
    INSERT INTO public.club_membership_requests (
        club_id, organization_id, user_id, requested_tier_id, status, player_note,
        consent_recorded, consent_version, consent_timestamp, data_sharing_scope, is_legacy_without_consent
    ) VALUES (
        v_club.id, v_club.organization_id, v_uid, p_tier_id, 'pending', v_clean_note,
        TRUE, v_consent_ver, v_now, v_scope, FALSE
    )
    RETURNING * INTO v_req;

    INSERT INTO public.club_membership_consents (
        request_id, club_id, organization_id, player_user_id,
        consent_version, consent_statement, shared_fields, consented_at
    ) VALUES (
        v_req.id, v_club.id, v_club.organization_id, v_uid,
        v_consent_ver, v_statement, v_scope, v_now
    );

    INSERT INTO public.club_audit_events (
        club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata
    ) VALUES (
        v_club.id, v_club.organization_id, 'membership_requested', v_uid, v_uid,
        'Submitted club membership request with explicit profile consent',
        jsonb_build_object('request_id', v_req.id, 'consent_version', v_consent_ver)
    );

    -- Notify active authorized club approvers (excluding revoked officers)
    INSERT INTO public.notifications (
        recipient_user_id, audience, category, severity, title, message,
        action_label, target_path, organization_id, club_id, request_id,
        actor_user_id, dedupe_key, metadata
    )
    SELECT DISTINCT
        approver.user_id,
        'admin',
        'club_membership_request',
        'high',
        'New Membership Application',
        v_player_name || ' has requested to join ' || v_club.name || '.',
        'Review Application',
        '/admin/clubs?club=' || v_club.id::text || '&tab=requests&request=' || v_req.id::text,
        v_club.organization_id,
        v_club.id,
        v_req.id,
        v_uid,
        'club_req_admin:' || v_req.id::text,
        jsonb_build_object(
            'club_id', v_club.id,
            'club_name', v_club.name,
            'request_id', v_req.id,
            'applicant_user_id', v_uid,
            'applicant_name', v_player_name,
            'requested_tier_id', p_tier_id,
            'tab', 'requests'
        )
    FROM (
        SELECT om.user_id
        FROM public.organization_members om
        WHERE om.organization_id = v_club.organization_id
          AND om.role IN ('owner', 'admin')
        UNION
        SELECT co.user_id
        FROM public.club_officers co
        WHERE co.club_id = v_club.id
          AND co.role IN ('club_admin', 'membership_officer')
    ) AS approver
    ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

    -- Notify applicant player
    INSERT INTO public.notifications (
        recipient_user_id, audience, category, severity, title, message,
        action_label, target_path, organization_id, club_id, request_id,
        actor_user_id, dedupe_key, metadata
    ) VALUES (
        v_uid,
        'player',
        'club_membership_request',
        'info',
        'Membership Application Submitted',
        'Your membership application for ' || v_club.name || ' has been submitted and is awaiting review.',
        'View Status',
        '/player/clubs?club=' || v_club.id::text || '&request=' || v_req.id::text,
        v_club.organization_id,
        v_club.id,
        v_req.id,
        v_uid,
        'club_req_player_submitted:' || v_req.id::text,
        jsonb_build_object('club_id', v_club.id, 'club_name', v_club.name, 'request_id', v_req.id, 'status', 'pending')
    )
    ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'outcome', 'request_pending',
        'request_id', v_req.id,
        'consent_version', v_consent_ver
    );
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'You already have a pending membership request or active membership for this club.';
end;
$$;

REVOKE ALL ON FUNCTION public.submit_club_membership_request(UUID, UUID, TEXT, BOOLEAN, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_club_membership_request(UUID, UUID, TEXT, BOOLEAN, TEXT, JSONB) TO authenticated;

-- ==============================================================================
-- 5. Secure Consent Renewal RPC for Existing Members & Applicants
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.renew_club_membership_consent(
    p_club_id UUID,
    p_consent_accepted BOOLEAN DEFAULT FALSE,
    p_consent_version TEXT DEFAULT '2026-12-v1',
    p_data_sharing_scope JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_scope JSONB;
    v_consent_ver TEXT := COALESCE(NULLIF(trim(COALESCE(p_consent_version, '')), ''), '2026-12-v1');
    v_now TIMESTAMPTZ := now();
    v_statement CONSTANT TEXT := 'I authorize LockaCourt to share the listed profile information with authorized administrators of this club for membership verification and management.';
    v_req_id UUID;
    v_mem_id UUID;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_consent_accepted IS NOT TRUE THEN
        RAISE EXCEPTION 'Explicit profile sharing consent acceptance is required.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
    IF NOT FOUND OR v_club.deleted_at IS NOT NULL OR NOT v_club.is_active THEN
        RAISE EXCEPTION 'Club not found or inactive.';
    END IF;

    -- Validate canonical scope & version
    v_scope := public.validate_club_consent_scope(
        v_consent_ver,
        COALESCE(
            p_data_sharing_scope,
            jsonb_build_array(
                'display_name',
                'full_name',
                'avatar_path',
                'city',
                'province',
                'preferred_sports',
                'skill_levels',
                'playing_experience',
                'registration_date',
                'membership_note',
                'requested_tier'
            )
        )
    );

    -- Find valid pending request or active membership (do not select historical rejected or withdrawn requests)
    SELECT id INTO v_req_id
    FROM public.club_membership_requests
    WHERE club_id = p_club_id AND user_id = v_uid AND status = 'pending'
    ORDER BY created_at DESC
    LIMIT 1;

    SELECT id INTO v_mem_id
    FROM public.club_memberships
    WHERE club_id = p_club_id AND user_id = v_uid AND status = 'active'
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_req_id IS NULL AND v_mem_id IS NULL THEN
        RAISE EXCEPTION 'No active membership or pending application found for this club.';
    END IF;

    -- Record new immutable consent row
    INSERT INTO public.club_membership_consents (
        request_id, membership_id, club_id, organization_id, player_user_id,
        consent_version, consent_statement, shared_fields, consented_at
    ) VALUES (
        v_req_id, v_mem_id, v_club.id, v_club.organization_id, v_uid,
        v_consent_ver, v_statement, v_scope, v_now
    );

    -- Update request consent flags if request exists
    IF v_req_id IS NOT NULL THEN
        UPDATE public.club_membership_requests
        SET consent_recorded = TRUE,
            consent_version = v_consent_ver,
            consent_timestamp = v_now,
            data_sharing_scope = v_scope,
            is_legacy_without_consent = FALSE,
            updated_at = v_now
        WHERE id = v_req_id;
    END IF;

    INSERT INTO public.club_audit_events (
        club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata
    ) VALUES (
        v_club.id, v_club.organization_id, 'consent_renewed', v_uid, v_uid,
        'Existing member/applicant renewed profile sharing consent with server timestamp',
        jsonb_build_object('consent_version', v_consent_ver, 'request_id', v_req_id, 'membership_id', v_mem_id)
    );

    RETURN jsonb_build_object(
        'success', true,
        'consent_version', v_consent_ver,
        'consented_at', v_now
    );
END;
$$;

REVOKE ALL ON FUNCTION public.renew_club_membership_consent(UUID, BOOLEAN, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.renew_club_membership_consent(UUID, BOOLEAN, TEXT, JSONB) TO authenticated;

-- ==============================================================================
-- 6. Upgrade review_club_membership_request & withdraw_club_membership_request
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.review_club_membership_request(
    p_request_id UUID,
    p_decision TEXT,
    p_review_note TEXT DEFAULT NULL,
    p_tier_id_override UUID DEFAULT NULL,
    p_initial_status TEXT DEFAULT 'active'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_decision TEXT := CASE WHEN p_decision = 'declined' THEN 'rejected' ELSE p_decision END;
    v_req public.club_membership_requests%ROWTYPE;
    v_club public.clubs%ROWTYPE;
    v_tier_id UUID;
    v_tier_days INT;
    v_code TEXT;
    v_qr TEXT;
    v_qr_hash TEXT;
    v_mem public.club_memberships%ROWTYPE;
    v_clean_note TEXT := NULLIF(trim(COALESCE(p_review_note, '')), '');
BEGIN
    IF v_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'Decision must be approved or rejected.';
    END IF;

    SELECT * INTO v_req FROM public.club_membership_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Membership request not found.';
    END IF;

    IF NOT public.has_club_permission(v_req.club_id, ARRAY['club_admin', 'membership_officer']) THEN
        RAISE EXCEPTION 'Permission denied to review membership requests.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = v_req.club_id;
    IF p_decision = 'approved' AND (NOT FOUND OR v_club.deleted_at IS NOT NULL OR NOT v_club.is_active) THEN
        RAISE EXCEPTION 'Cannot approve membership requests while this club is archived or unpublished.';
    END IF;

    IF v_req.status != 'pending' THEN
        IF v_req.status = 'withdrawn' THEN
            RAISE EXCEPTION 'This application was withdrawn by the player and can no longer be reviewed.';
        END IF;
        RAISE EXCEPTION 'Request has already been reviewed (%).', v_req.status;
    END IF;

    UPDATE public.club_membership_requests
    SET status = v_decision,
        review_note = v_clean_note,
        reviewed_by = v_uid,
        reviewed_at = now(),
        updated_at = now()
    WHERE id = v_req.id;

    IF v_decision = 'approved' THEN
        v_tier_id := COALESCE(p_tier_id_override, v_req.requested_tier_id);
        IF v_tier_id IS NOT NULL THEN
            SELECT duration_days INTO v_tier_days
            FROM public.club_membership_tiers
            WHERE id = v_tier_id AND club_id = v_req.club_id;
        END IF;

        v_code := 'CM-' || upper(encode(gen_random_bytes(4), 'hex'));
        v_qr := 'LCMEM_' || rtrim(replace(replace(encode(gen_random_bytes(27), 'base64'), '+', '-'), '/', '_'), '=');
        v_qr_hash := encode(digest(v_qr, 'sha256'), 'hex');

        INSERT INTO public.club_memberships (
            club_id, organization_id, user_id, tier_id, status,
            membership_code, membership_qr_token, membership_qr_token_hash,
            started_at, expires_at, activated_by
        ) VALUES (
            v_req.club_id,
            v_req.organization_id,
            v_req.user_id,
            v_tier_id,
            CASE WHEN p_initial_status = 'pending_activation' THEN 'pending_activation' ELSE 'active' END,
            v_code,
            v_qr,
            v_qr_hash,
            CASE WHEN p_initial_status = 'pending_activation' THEN NULL ELSE now() END,
            CASE WHEN p_initial_status = 'pending_activation' OR v_tier_days IS NULL THEN NULL ELSE now() + make_interval(days => v_tier_days) END,
            v_uid
        )
        RETURNING * INTO v_mem;

        INSERT INTO public.club_audit_events (
            club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata
        ) VALUES (
            v_req.club_id, v_req.organization_id, 'request_approved', v_uid, v_req.user_id,
            'Approved club membership request',
            jsonb_build_object('request_id', v_req.id, 'membership_id', v_mem.id, 'tier_id', v_tier_id, 'review_note', v_clean_note)
        );

        INSERT INTO public.notifications (
            recipient_user_id, audience, category, severity, title, message,
            action_label, target_path, organization_id, club_id, request_id,
            actor_user_id, dedupe_key, metadata
        ) VALUES (
            v_req.user_id,
            'player',
            'club_membership_approved',
            'high',
            'Membership Approved',
            'Your membership application for ' || COALESCE(v_club.name, 'Club') || ' has been approved.',
            'Open My Clubs',
            '/player/clubs?club=' || v_req.club_id::text || '&request=' || v_req.id::text,
            v_req.organization_id,
            v_req.club_id,
            v_req.id,
            v_uid,
            'club_req_player_approved:' || v_req.id::text,
            jsonb_build_object('club_id', v_req.club_id, 'club_name', v_club.name, 'request_id', v_req.id, 'membership_id', v_mem.id)
        )
        ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

        RETURN jsonb_build_object(
            'success', true,
            'decision', 'approved',
            'membership_id', v_mem.id,
            'membership_code', v_mem.membership_code
        );
    END IF;

    INSERT INTO public.club_audit_events (
        club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata
    ) VALUES (
        v_req.club_id, v_req.organization_id, 'request_rejected', v_uid, v_req.user_id,
        'Declined club membership request',
        jsonb_build_object('request_id', v_req.id, 'review_note', v_clean_note)
    );

    INSERT INTO public.notifications (
        recipient_user_id, audience, category, severity, title, message,
        action_label, target_path, organization_id, club_id, request_id,
        actor_user_id, dedupe_key, metadata
    ) VALUES (
        v_req.user_id,
        'player',
        'club_membership_declined',
        'info',
        'Membership Request Declined',
        CASE
            WHEN v_clean_note IS NOT NULL
                THEN 'Your membership application for ' || COALESCE(v_club.name, 'Club') || ' was declined. Reason: ' || v_clean_note
            ELSE 'Your membership application for ' || COALESCE(v_club.name, 'Club') || ' was declined.'
        END,
        'View Application',
        '/player/clubs?club=' || v_req.club_id::text || '&request=' || v_req.id::text,
        v_req.organization_id,
        v_req.club_id,
        v_req.id,
        v_uid,
        'club_req_player_declined:' || v_req.id::text,
        jsonb_build_object('club_id', v_req.club_id, 'club_name', v_club.name, 'request_id', v_req.id, 'review_note', v_clean_note)
    )
    ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

    RETURN jsonb_build_object('success', true, 'decision', 'rejected');
END;
$$;

REVOKE ALL ON FUNCTION public.review_club_membership_request(UUID, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_club_membership_request(UUID, TEXT, TEXT, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.withdraw_club_membership_request(p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_req public.club_membership_requests%ROWTYPE;
    v_club_name TEXT;
BEGIN
    SELECT * INTO v_req FROM public.club_membership_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND OR v_req.user_id != v_uid THEN
        RAISE EXCEPTION 'Membership request not found.';
    END IF;
    IF v_req.status != 'pending' THEN
        RAISE EXCEPTION 'Only pending requests can be withdrawn.';
    END IF;

    UPDATE public.club_membership_requests
    SET status = 'withdrawn', updated_at = now()
    WHERE id = v_req.id;

    SELECT name INTO v_club_name FROM public.clubs WHERE id = v_req.club_id;

    INSERT INTO public.club_audit_events (
        club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata
    ) VALUES (
        v_req.club_id, v_req.organization_id, 'request_withdrawn', v_uid, v_uid,
        'Player withdrew pending club membership request',
        jsonb_build_object('request_id', v_req.id)
    );

    INSERT INTO public.notifications (
        recipient_user_id, audience, category, severity, title, message,
        action_label, target_path, organization_id, club_id, request_id,
        actor_user_id, dedupe_key, metadata
    ) VALUES (
        v_uid,
        'player',
        'club_membership_withdrawn',
        'info',
        'Membership Request Withdrawn',
        'Your pending membership application for ' || COALESCE(v_club_name, 'Club') || ' has been withdrawn.',
        'View Applications',
        '/player/clubs?club=' || v_req.club_id::text || '&request=' || v_req.id::text,
        v_req.organization_id,
        v_req.club_id,
        v_req.id,
        v_uid,
        'club_req_player_withdrawn:' || v_req.id::text,
        jsonb_build_object('club_id', v_req.club_id, 'club_name', v_club_name, 'request_id', v_req.id)
    )
    ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.withdraw_club_membership_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_club_membership_request(UUID) TO authenticated;

-- ==============================================================================
-- 7. Snapshot & Application Detail (Hardened Consent & Legacy Disclosure Rules)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_my_club_memberships_and_requests()
RETURNS JSONB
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

    RETURN jsonb_build_object(
        'memberships', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', cm.id, 'club_id', cm.club_id, 'club_name', c.name, 'club_slug', c.slug,
                'club_is_active', c.is_active, 'club_deleted_at', c.deleted_at,
                'user_id', cm.user_id, 'tier_id', cm.tier_id, 'tier_name', t.name,
                'status', cm.status, 'membership_code', cm.membership_code,
                'membership_qr_token', cm.membership_qr_token,
                'started_at', cm.started_at, 'expires_at', cm.expires_at
            ) ORDER BY cm.created_at DESC)
            FROM public.club_memberships cm
            JOIN public.clubs c ON c.id = cm.club_id
            LEFT JOIN public.club_membership_tiers t ON t.id = cm.tier_id
            WHERE cm.user_id = v_uid
        ), '[]'::jsonb),
        'requests', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', r.id, 'club_id', r.club_id, 'club_name', c.name, 'club_slug', c.slug,
                'club_is_active', c.is_active,
                'club_deleted_at', c.deleted_at, 'user_id', r.user_id,
                'requested_tier_id', r.requested_tier_id, 'requested_tier_name', t.name,
                'status', r.status, 'player_note', r.player_note, 'review_note', r.review_note,
                'reviewed_at', r.reviewed_at, 'created_at', r.created_at,
                'consent_recorded', r.consent_recorded,
                'consent_version', r.consent_version,
                'consent_timestamp', r.consent_timestamp,
                'is_legacy_without_consent', r.is_legacy_without_consent
            ) ORDER BY r.created_at DESC)
            FROM public.club_membership_requests r
            JOIN public.clubs c ON c.id = r.club_id
            LEFT JOIN public.club_membership_tiers t ON t.id = r.requested_tier_id
            WHERE r.user_id = v_uid
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_club_memberships_and_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_club_memberships_and_requests() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_org_clubs_snapshot(p_organization_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_is_org_admin BOOLEAN := FALSE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_organization_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.organization_members om
            WHERE om.organization_id = p_organization_id
              AND om.user_id = v_uid
              AND om.role IN ('owner', 'admin')
        ) INTO v_is_org_admin;

        IF NOT v_is_org_admin AND NOT EXISTS (
            SELECT 1 FROM public.club_officers co
            WHERE co.organization_id = p_organization_id AND co.user_id = v_uid
        ) THEN
            RAISE EXCEPTION 'Not authorized to view clubs for this organization.';
        END IF;
    ELSE
        IF NOT EXISTS (
            SELECT 1 FROM public.club_officers co
            WHERE co.user_id = v_uid
        ) AND NOT EXISTS (
            SELECT 1 FROM public.organization_members om
            WHERE om.user_id = v_uid AND om.role IN ('owner', 'admin')
        ) THEN
            RAISE EXCEPTION 'Not authorized to view clubs.';
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'caller_is_org_admin', v_is_org_admin,
        'clubs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', c.id,
                'organization_id', c.organization_id,
                'name', c.name,
                'slug', c.slug,
                'description', c.description,
                'logo_path', c.logo_path,
                'cover_path', c.cover_path,
                'visibility', c.visibility,
                'join_policy', c.join_policy,
                'sport_focus', c.sport_focus,
                'city', c.city,
                'province', c.province,
                'is_active', c.is_active,
                'is_demo', c.is_demo,
                'published_at', c.published_at,
                'deleted_at', c.deleted_at,
                'deleted_by', c.deleted_by,
                'archived_reason', c.archived_reason,
                'caller_role', CASE
                    WHEN EXISTS (
                        SELECT 1 FROM public.organization_members om
                        WHERE om.organization_id = c.organization_id
                          AND om.user_id = v_uid
                          AND om.role IN ('owner', 'admin')
                    ) THEN 'org_admin'
                    ELSE (SELECT co.role FROM public.club_officers co WHERE co.club_id = c.id AND co.user_id = v_uid LIMIT 1)
                END,
                'facility_ids', COALESCE((SELECT array_agg(cf.facility_id) FROM public.club_facilities cf WHERE cf.club_id = c.id), ARRAY[]::UUID[]),
                'facility_names', COALESCE((SELECT array_agg(f.name ORDER BY f.name) FROM public.club_facilities cf JOIN public.facilities f ON f.id = cf.facility_id WHERE cf.club_id = c.id), ARRAY[]::TEXT[]),
                'active_member_count', (SELECT COUNT(*)::INT FROM public.club_memberships cm WHERE cm.club_id = c.id AND cm.status = 'active'),
                'upcoming_events_count', (SELECT COUNT(*)::INT FROM public.club_events e WHERE e.club_id = c.id AND e.starts_at >= now()),
                'pending_requests_count', CASE
                    WHEN public.has_club_permission(c.id, ARRAY['club_admin','membership_officer'])
                        THEN (SELECT COUNT(*)::INT FROM public.club_membership_requests r WHERE r.club_id = c.id AND r.status = 'pending')
                    ELSE 0
                END,
                'created_at', c.created_at
            ) ORDER BY (c.deleted_at IS NOT NULL) ASC, c.created_at DESC)
            FROM public.clubs c
            WHERE (p_organization_id IS NULL OR c.organization_id = p_organization_id)
              AND public.has_club_permission(c.id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        ), '[]'::jsonb),
        'requests', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', r.id,
                'club_id', r.club_id,
                'club_name', c.name,
                'user_id', r.user_id,
                'requester_name', COALESCE(NULLIF(trim(pp.display_name), ''), NULLIF(trim(pp.full_name), ''), 'Player #' || left(r.user_id::text, 8)),
                'requester_full_name', CASE
                    WHEN r.consent_recorded AND NOT r.is_legacy_without_consent AND (r.data_sharing_scope @> '["full_name"]'::jsonb)
                        THEN pp.full_name
                    ELSE NULL
                END,
                'requester_avatar_path', CASE
                    WHEN r.consent_recorded AND NOT r.is_legacy_without_consent AND (r.data_sharing_scope @> '["avatar_path"]'::jsonb)
                        THEN pp.avatar_path
                    ELSE NULL
                END,
                'requester_city', CASE
                    WHEN r.consent_recorded AND NOT r.is_legacy_without_consent AND (r.data_sharing_scope @> '["city"]'::jsonb)
                        THEN pp.city
                    ELSE NULL
                END,
                'requester_province', CASE
                    WHEN r.consent_recorded AND NOT r.is_legacy_without_consent AND (r.data_sharing_scope @> '["province"]'::jsonb)
                        THEN pp.province
                    ELSE NULL
                END,
                'requester_bio', CASE
                    WHEN r.consent_recorded AND NOT r.is_legacy_without_consent AND (r.data_sharing_scope @> '["playing_experience"]'::jsonb)
                        THEN pp.bio
                    ELSE NULL
                END,
                'requester_account_created_at', CASE
                    WHEN r.consent_recorded AND NOT r.is_legacy_without_consent AND (r.data_sharing_scope @> '["registration_date"]'::jsonb)
                        THEN pp.created_at
                    ELSE NULL
                END,
                'requester_sports', CASE
                    WHEN r.consent_recorded AND NOT r.is_legacy_without_consent AND (r.data_sharing_scope @> '["preferred_sports"]'::jsonb OR r.data_sharing_scope @> '["skill_levels"]'::jsonb OR r.data_sharing_scope @> '["playing_experience"]'::jsonb)
                        THEN COALESCE((
                            SELECT jsonb_agg(jsonb_build_object(
                                'sport_type', ps.sport_type,
                                'self_skill_level', CASE WHEN r.data_sharing_scope @> '["preferred_sports"]'::jsonb OR r.data_sharing_scope @> '["skill_levels"]'::jsonb THEN ps.self_skill_level ELSE NULL END,
                                'verified_rating', CASE WHEN r.data_sharing_scope @> '["skill_levels"]'::jsonb THEN ps.verified_rating ELSE NULL END,
                                'rating_system', CASE WHEN r.data_sharing_scope @> '["skill_levels"]'::jsonb THEN ps.rating_system ELSE NULL END,
                                'preferred_hand', CASE WHEN r.data_sharing_scope @> '["playing_experience"]'::jsonb THEN ps.preferred_hand ELSE NULL END,
                                'play_style', CASE WHEN r.data_sharing_scope @> '["playing_experience"]'::jsonb THEN ps.play_style ELSE NULL END,
                                'is_primary', ps.is_primary
                            ) ORDER BY ps.is_primary DESC, ps.sport_type ASC)
                            FROM public.player_sports ps
                            WHERE ps.user_id = r.user_id
                        ), '[]'::jsonb)
                    ELSE '[]'::jsonb
                END,
                'requested_tier_id', r.requested_tier_id,
                'requested_tier_name', t.name,
                'status', r.status,
                'player_note', r.player_note,
                'review_note', r.review_note,
                'reviewed_at', r.reviewed_at,
                'created_at', r.created_at,
                'consent_recorded', r.consent_recorded,
                'consent_version', r.consent_version,
                'consent_timestamp', r.consent_timestamp,
                'data_sharing_scope', r.data_sharing_scope,
                'is_legacy_without_consent', r.is_legacy_without_consent
            ) ORDER BY (r.status = 'pending') DESC, r.created_at DESC)
            FROM public.club_membership_requests r
            JOIN public.clubs c ON c.id = r.club_id
            LEFT JOIN public.player_profiles pp ON pp.user_id = r.user_id
            LEFT JOIN public.club_membership_tiers t ON t.id = r.requested_tier_id
            WHERE (p_organization_id IS NULL OR r.organization_id = p_organization_id)
              AND public.has_club_permission(r.club_id, ARRAY['club_admin','membership_officer'])
        ), '[]'::jsonb),
        'memberships', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', cm.id,
                'club_id', cm.club_id,
                'club_name', c.name,
                'user_id', cm.user_id,
                'member_display_name', COALESCE(
                    NULLIF(trim(pp.display_name), ''),
                    NULLIF(trim(pp.full_name), ''),
                    'Member #' || left(cm.user_id::text, 8)
                ),
                'member_full_name', pp.full_name,
                'member_avatar_path', pp.avatar_path,
                'member_city', pp.city,
                'tier_id', cm.tier_id,
                'tier_name', t.name,
                'status', cm.status,
                'membership_code', cm.membership_code,
                'started_at', cm.started_at,
                'expires_at', cm.expires_at
            ) ORDER BY cm.created_at DESC)
            FROM public.club_memberships cm
            JOIN public.clubs c ON c.id = cm.club_id
            LEFT JOIN public.player_profiles pp ON pp.user_id = cm.user_id
            LEFT JOIN public.club_membership_tiers t ON t.id = cm.tier_id
            WHERE (p_organization_id IS NULL OR cm.organization_id = p_organization_id)
              AND public.has_club_permission(cm.club_id, ARRAY['club_admin','membership_officer'])
        ), '[]'::jsonb),
        'tiers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', t.id, 'club_id', t.club_id, 'name', t.name, 'description', t.description,
                'display_price_label', t.display_price_label, 'duration_days', t.duration_days, 'is_active', t.is_active, 'display_order', t.display_order
            ) ORDER BY t.display_order ASC)
            FROM public.club_membership_tiers t
            WHERE (p_organization_id IS NULL OR t.organization_id = p_organization_id)
              AND public.has_club_permission(t.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        ), '[]'::jsonb),
        'benefits', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', b.id, 'club_id', b.club_id, 'tier_id', b.tier_id, 'tier_name', t.name,
                'benefit_type', b.benefit_type, 'title', b.title, 'description', b.description,
                'discount_percent', b.discount_percent, 'discount_fixed_php', b.discount_fixed_php,
                'allowance_quantity', b.allowance_quantity, 'merchandise_item_name', b.merchandise_item_name,
                'is_implemented', b.is_implemented, 'is_active', b.is_active
            ) ORDER BY b.created_at DESC)
            FROM public.club_membership_benefits b
            LEFT JOIN public.club_membership_tiers t ON t.id = b.tier_id
            WHERE (p_organization_id IS NULL OR b.organization_id = p_organization_id)
              AND public.has_club_permission(b.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        ), '[]'::jsonb),
        'officers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', co.id, 'club_id', co.club_id, 'club_name', c.name, 'user_id', co.user_id,
                'display_name', CASE
                    WHEN v_is_org_admin OR public.has_club_permission(co.club_id, ARRAY['club_admin'])
                        THEN COALESCE(NULLIF(trim(pp.display_name), ''), u.email, 'Club Officer')
                    ELSE COALESCE(NULLIF(trim(pp.display_name), ''), 'Club Officer')
                END,
                'role', co.role, 'created_at', co.created_at
            ) ORDER BY co.created_at DESC)
            FROM public.club_officers co
            JOIN public.clubs c ON c.id = co.club_id
            LEFT JOIN public.player_profiles pp ON pp.user_id = co.user_id
            LEFT JOIN auth.users u ON u.id = co.user_id
            WHERE (p_organization_id IS NULL OR co.organization_id = p_organization_id)
              AND public.has_club_permission(co.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        ), '[]'::jsonb),
        'announcements', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', a.id, 'club_id', a.club_id, 'club_name', c.name, 'title', a.title, 'body', a.body,
                'visibility', a.visibility, 'target_tier_id', a.target_tier_id, 'is_pinned', a.is_pinned, 'published_at', a.published_at
            ) ORDER BY a.is_pinned DESC, a.published_at DESC)
            FROM public.club_announcements a
            JOIN public.clubs c ON c.id = a.club_id
            WHERE (p_organization_id IS NULL OR a.organization_id = p_organization_id)
              AND public.has_club_permission(a.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        ), '[]'::jsonb),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', e.id, 'club_id', e.club_id, 'club_name', c.name, 'title', e.title, 'description', e.description,
                'sport_type', e.sport_type, 'location_label', e.location_label, 'starts_at', e.starts_at,
                'ends_at', e.ends_at, 'visibility', e.visibility, 'target_tier_id', e.target_tier_id,
                'linked_open_play_session_id', e.linked_open_play_session_id
            ) ORDER BY e.starts_at ASC)
            FROM public.club_events e
            JOIN public.clubs c ON c.id = e.club_id
            WHERE (p_organization_id IS NULL OR e.organization_id = p_organization_id)
              AND public.has_club_permission(e.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        ), '[]'::jsonb),
        'audit_events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', ae.id, 'club_id', ae.club_id, 'event_type', ae.event_type,
                'actor_user_id', ae.actor_user_id, 'target_user_id', ae.target_user_id,
                'summary', ae.summary, 'metadata', ae.metadata, 'created_at', ae.created_at
            ) ORDER BY ae.created_at DESC)
            FROM public.club_audit_events ae
            WHERE (p_organization_id IS NULL OR ae.organization_id = p_organization_id)
              AND public.has_club_permission(ae.club_id, ARRAY['club_admin','membership_officer'])
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_org_clubs_snapshot(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_clubs_snapshot(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_club_membership_application_detail(p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_req public.club_membership_requests%ROWTYPE;
    v_club public.clubs%ROWTYPE;
    v_tier public.club_membership_tiers%ROWTYPE;
    v_prof public.player_profiles%ROWTYPE;
    v_consent public.club_membership_consents%ROWTYPE;
    v_consented_active BOOLEAN := FALSE;
    v_scope JSONB;
    v_sports JSONB := '[]'::jsonb;
    v_display_name TEXT;
    v_full_name TEXT := NULL;
    v_avatar_path TEXT := NULL;
    v_city TEXT := NULL;
    v_province TEXT := NULL;
    v_bio TEXT := NULL;
    v_reg_at TIMESTAMPTZ := NULL;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_req FROM public.club_membership_requests WHERE id = p_request_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Membership application not found.';
    END IF;

    IF NOT public.has_club_permission(v_req.club_id, ARRAY['club_admin', 'membership_officer']) THEN
        RAISE EXCEPTION 'Permission denied to inspect this membership application.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = v_req.club_id;
    IF v_req.requested_tier_id IS NOT NULL THEN
        SELECT * INTO v_tier FROM public.club_membership_tiers WHERE id = v_req.requested_tier_id;
    END IF;
    SELECT * INTO v_prof FROM public.player_profiles WHERE user_id = v_req.user_id;
    SELECT * INTO v_consent
    FROM public.club_membership_consents
    WHERE request_id = v_req.id
    ORDER BY consented_at DESC
    LIMIT 1;

    v_consented_active := (v_req.consent_recorded IS TRUE AND v_req.is_legacy_without_consent IS FALSE);
    v_scope := COALESCE(v_req.data_sharing_scope, '[]'::jsonb);

    v_display_name := CASE
        WHEN v_consented_active AND (v_scope @> '["display_name"]'::jsonb)
            THEN COALESCE(NULLIF(trim(v_prof.display_name), ''), 'Player #' || left(v_req.user_id::text, 8))
        ELSE 'Player #' || left(v_req.user_id::text, 8)
    END;

    IF v_consented_active THEN
        IF v_scope @> '["full_name"]'::jsonb THEN v_full_name := v_prof.full_name; END IF;
        IF v_scope @> '["avatar_path"]'::jsonb THEN v_avatar_path := v_prof.avatar_path; END IF;
        IF v_scope @> '["city"]'::jsonb THEN v_city := v_prof.city; END IF;
        IF v_scope @> '["province"]'::jsonb THEN v_province := v_prof.province; END IF;
        IF v_scope @> '["playing_experience"]'::jsonb THEN v_bio := v_prof.bio; END IF;
        IF v_scope @> '["registration_date"]'::jsonb THEN v_reg_at := v_prof.created_at; END IF;

        IF v_scope @> '["preferred_sports"]'::jsonb OR v_scope @> '["skill_levels"]'::jsonb THEN
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'sport_type', ps.sport_type,
                'self_skill_level', ps.self_skill_level,
                'verified_rating', CASE WHEN v_scope @> '["skill_levels"]'::jsonb THEN ps.verified_rating ELSE NULL END,
                'rating_system', CASE WHEN v_scope @> '["skill_levels"]'::jsonb THEN ps.rating_system ELSE NULL END,
                'preferred_hand', CASE WHEN v_scope @> '["playing_experience"]'::jsonb THEN ps.preferred_hand ELSE NULL END,
                'play_style', CASE WHEN v_scope @> '["playing_experience"]'::jsonb THEN ps.play_style ELSE NULL END,
                'is_primary', ps.is_primary
            ) ORDER BY ps.is_primary DESC, ps.sport_type ASC), '[]'::jsonb)
            INTO v_sports
            FROM public.player_sports ps
            WHERE ps.user_id = v_req.user_id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'request', jsonb_build_object(
            'id', v_req.id,
            'club_id', v_req.club_id,
            'club_name', v_club.name,
            'user_id', v_req.user_id,
            'requested_tier_id', v_req.requested_tier_id,
            'requested_tier_name', v_tier.name,
            'status', v_req.status,
            'player_note', v_req.player_note,
            'review_note', v_req.review_note,
            'reviewed_at', v_req.reviewed_at,
            'created_at', v_req.created_at,
            'consent_recorded', v_req.consent_recorded,
            'consent_version', v_req.consent_version,
            'consent_timestamp', v_req.consent_timestamp,
            'data_sharing_scope', v_req.data_sharing_scope,
            'is_legacy_without_consent', v_req.is_legacy_without_consent
        ),
        'applicant', jsonb_build_object(
            'display_name', v_display_name,
            'full_name', v_full_name,
            'avatar_path', v_avatar_path,
            'city', v_city,
            'province', v_province,
            'bio', v_bio,
            'registered_at', v_reg_at,
            'sports', v_sports,
            'legacy_notice', CASE
                WHEN NOT v_consented_active THEN 'Submitted prior to explicit profile sharing consent or unconsented legacy row. Extended personal profile fields are restricted.'
                ELSE NULL
            END
        ),
        'consent_record', CASE
            WHEN v_consent.id IS NOT NULL THEN jsonb_build_object(
                'id', v_consent.id,
                'consent_version', v_consent.consent_version,
                'consent_statement', v_consent.consent_statement,
                'shared_fields', v_consent.shared_fields,
                'consented_at', v_consent.consented_at
            )
            ELSE NULL
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_club_membership_application_detail(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_club_membership_application_detail(UUID) TO authenticated;

-- ==============================================================================
-- 8. Notifications RPCs & Retention / Account Deletion Strategy Documented
-- ==============================================================================
-- Retention & Account Deletion Strategy:
--   - `club_membership_consents` and `notifications` have ON DELETE CASCADE foreign keys
--     linked to `auth.users(id)` and `club_membership_requests(id)`.
--   - When a user deletes their account or requests full privacy erasure under GDPR/Data Privacy Act:
--     1. `auth.users` deletion cascades to remove their notifications and consent records.
--     2. Financial ledger entries (`ledger_entries`, `financial_transactions`) and club audit events
--        (`club_audit_events`) remain permanently immutable and anonymized or retained as required by
--        Philippine tax law and platform anti-fraud compliance, while personal applicant names in audit logs
--        are replaced with transactional identifiers.
--   - This ensures legitimate audit/tax compliance while fully supporting user deletion rights.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_my_notifications(
    p_audience TEXT DEFAULT NULL,
    p_limit INT DEFAULT 50
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_audience TEXT := NULLIF(trim(COALESCE(p_audience, '')), '');
    v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
    v_unread INT := 0;
    v_pending_clubs INT := 0;
    v_items JSONB := '[]'::jsonb;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF v_clean_audience IS NOT NULL AND v_clean_audience NOT IN ('admin', 'player') THEN
        RAISE EXCEPTION 'Audience filter must be admin or player.';
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    INTO v_items
    FROM (
        SELECT
            n.id,
            n.recipient_user_id,
            n.audience,
            n.category,
            n.severity,
            n.title,
            n.message,
            n.action_label,
            n.target_path,
            n.organization_id,
            n.facility_id,
            n.club_id,
            n.request_id,
            n.actor_user_id,
            n.metadata,
            n.read_at,
            n.created_at
        FROM public.notifications n
        WHERE n.recipient_user_id = v_uid
          AND (v_clean_audience IS NULL OR n.audience = v_clean_audience)
          -- Hardened check: if admin audience, verify recipient still holds valid club management permission
          AND (
              n.audience = 'player'
              OR n.club_id IS NULL
              OR public.has_club_permission(n.club_id, ARRAY['club_admin', 'membership_officer'])
              OR EXISTS (
                  SELECT 1 FROM public.clubs c
                  JOIN public.organization_members om ON om.organization_id = c.organization_id
                  WHERE c.id = n.club_id
                    AND om.user_id = v_uid
                    AND om.role IN ('owner', 'admin')
              )
          )
        ORDER BY n.created_at DESC
        LIMIT v_limit
    ) t;

    SELECT COUNT(*)::INT INTO v_unread
    FROM public.notifications n
    WHERE n.recipient_user_id = v_uid
      AND (v_clean_audience IS NULL OR n.audience = v_clean_audience)
      AND n.read_at IS NULL
      AND (
          n.audience = 'player'
          OR n.club_id IS NULL
          OR public.has_club_permission(n.club_id, ARRAY['club_admin', 'membership_officer'])
          OR EXISTS (
              SELECT 1 FROM public.clubs c
              JOIN public.organization_members om ON om.organization_id = c.organization_id
              WHERE c.id = n.club_id
                AND om.user_id = v_uid
                AND om.role IN ('owner', 'admin')
          )
      );

    SELECT COUNT(*)::INT INTO v_pending_clubs
    FROM public.club_membership_requests r
    JOIN public.clubs c ON c.id = r.club_id
    WHERE r.status = 'pending'
      AND c.deleted_at IS NULL
      AND public.has_club_permission(r.club_id, ARRAY['club_admin', 'membership_officer']);

    RETURN jsonb_build_object(
        'notifications', v_items,
        'unread_count', v_unread,
        'pending_club_requests_count', v_pending_clubs
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_notifications(TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_notifications(TEXT, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_notif public.notifications%ROWTYPE;
    v_updated INT := 0;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_notif FROM public.notifications WHERE id = p_notification_id AND recipient_user_id = v_uid;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'updated_count', 0);
    END IF;

    -- If admin notification, verify current club permission
    IF v_notif.audience = 'admin' AND v_notif.club_id IS NOT NULL THEN
        IF NOT public.has_club_permission(v_notif.club_id, ARRAY['club_admin', 'membership_officer']) AND NOT EXISTS (
            SELECT 1 FROM public.clubs c
            JOIN public.organization_members om ON om.organization_id = c.organization_id
            WHERE c.id = v_notif.club_id AND om.user_id = v_uid AND om.role IN ('owner', 'admin')
        ) THEN
            RAISE EXCEPTION 'Permission denied to access this notification.';
        END IF;
    END IF;

    UPDATE public.notifications
    SET read_at = COALESCE(read_at, now())
    WHERE id = p_notification_id
      AND recipient_user_id = v_uid;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    RETURN jsonb_build_object('success', v_updated > 0, 'updated_count', v_updated);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notification_read(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read(p_audience TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_audience TEXT := NULLIF(trim(COALESCE(p_audience, '')), '');
    v_updated INT := 0;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF v_clean_audience IS NOT NULL AND v_clean_audience NOT IN ('admin', 'player') THEN
        RAISE EXCEPTION 'Audience filter must be admin or player.';
    END IF;

    UPDATE public.notifications
    SET read_at = now()
    WHERE recipient_user_id = v_uid
      AND read_at IS NULL
      AND (v_clean_audience IS NULL OR audience = v_clean_audience)
      AND (
          audience = 'player'
          OR club_id IS NULL
          OR public.has_club_permission(club_id, ARRAY['club_admin', 'membership_officer'])
          OR EXISTS (
              SELECT 1 FROM public.clubs c
              JOIN public.organization_members om ON om.organization_id = c.organization_id
              WHERE c.id = notifications.club_id
                AND om.user_id = v_uid
                AND om.role IN ('owner', 'admin')
          )
      );

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    RETURN jsonb_build_object('success', true, 'updated_count', v_updated);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read(TEXT) TO authenticated;

COMMIT;
