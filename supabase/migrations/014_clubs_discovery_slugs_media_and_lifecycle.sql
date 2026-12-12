-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 014_clubs_discovery_slugs_media_and_lifecycle.sql
-- Purpose:   Fix club discovery & visibility filters, add collision-safe
--            automatic URL slug generation + permanent slug immutability,
--            provision club-media storage bucket RLS, add full club editing,
--            publish/unpublish lifecycle, soft-delete/archive + restore, and
--            harden archived/inactive checks across club, booking preview, QR,
--            and Open Play eligibility RPCs.
--
-- SAFETY:
--   - Forward-only, additive, and idempotent.
--   - Preserves migrations 001..013 contracts and existing payment/ledger paths.
--   - Booking benefit preview remains strictly read-only.
--   - Guards storage.* statements for PGlite test harness compatibility.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 1. Extend public.clubs Lifecycle Columns & Discovery Indexes
-- ==============================================================================

ALTER TABLE public.clubs
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS deleted_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS archived_reason TEXT NULL
        CHECK (archived_reason IS NULL OR char_length(archived_reason) <= 300),
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ NULL;

UPDATE public.clubs
SET published_at = COALESCE(created_at, now())
WHERE is_active = TRUE
  AND deleted_at IS NULL
  AND published_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_clubs_org_lifecycle
    ON public.clubs (organization_id, deleted_at, is_active);

CREATE INDEX IF NOT EXISTS idx_clubs_public_discovery_v2
    ON public.clubs (visibility, is_active, is_demo, deleted_at);

-- ==============================================================================
-- 2. Automatic URL-Safe Slug Normalization, Collision Resolution & Immutability
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.normalize_club_slug(p_input TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean TEXT;
BEGIN
    v_clean := translate(
        trim(COALESCE(p_input, '')),
        'ÁÀÂÄÃÅáàâäãåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÖÕØóòôöõøÚÙÛÜúùûüÑñÇçÝýÿŽžŠš',
        'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuNnCcYyyZzSs'
    );
    v_clean := lower(v_clean);
    v_clean := regexp_replace(v_clean, '[^a-z0-9]+', '-', 'g');
    v_clean := regexp_replace(v_clean, '^-+|-+$', '', 'g');
    v_clean := left(v_clean, 80);
    v_clean := regexp_replace(v_clean, '-+$', '', 'g');

    IF char_length(v_clean) = 0 THEN
        v_clean := 'club';
    ELSIF char_length(v_clean) = 1 THEN
        v_clean := v_clean || '-club';
    END IF;

    RETURN v_clean;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_club_slug(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_club_slug(TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.generate_unique_club_slug(
    p_name TEXT,
    p_requested_slug TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_seed TEXT := COALESCE(NULLIF(trim(COALESCE(p_requested_slug, '')), ''), NULLIF(trim(COALESCE(p_name, '')), ''), 'club');
    v_base TEXT := public.normalize_club_slug(v_seed);
    v_candidate TEXT;
    v_suffix INT := 1;
    v_stem TEXT;
BEGIN
    -- Serialize concurrent slug generation for the same base slug
    PERFORM pg_advisory_xact_lock(hashtext('club_slug:' || v_base));

    v_candidate := v_base;
    LOOP
        EXIT WHEN NOT EXISTS (
            SELECT 1 FROM public.clubs c WHERE c.slug = v_candidate
        );
        v_suffix := v_suffix + 1;
        v_stem := regexp_replace(left(v_base, 85), '-+$', '', 'g');
        IF char_length(v_stem) = 0 THEN
            v_stem := 'club';
        END IF;
        v_candidate := v_stem || '-' || v_suffix::text;
    END LOOP;

    RETURN v_candidate;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_unique_club_slug(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_unique_club_slug(TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_clubs_slug_and_org_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
        RAISE EXCEPTION 'Club slug cannot be modified after creation.';
    END IF;
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
        RAISE EXCEPTION 'Club organization_id cannot be modified.';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_clubs_slug_and_org_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_prevent_clubs_slug_and_org_mutation ON public.clubs;
CREATE TRIGGER tr_prevent_clubs_slug_and_org_mutation
    BEFORE UPDATE ON public.clubs
    FOR EACH ROW EXECUTE FUNCTION public.prevent_clubs_slug_and_org_mutation();

-- ==============================================================================
-- 3. Club Media Storage Bucket & RLS Helpers (club-media)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.is_valid_club_media_path(
    p_path TEXT,
    p_org_id UUID,
    p_club_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean TEXT := trim(COALESCE(p_path, ''));
    v_prefix TEXT;
BEGIN
    IF v_clean = '' OR p_org_id IS NULL OR p_club_id IS NULL THEN
        RETURN FALSE;
    END IF;
    IF position('..' IN v_clean) > 0 OR position('?' IN v_clean) > 0 THEN
        RETURN FALSE;
    END IF;
    v_prefix := 'clubs/' || lower(p_org_id::text) || '/' || lower(p_club_id::text) || '/';
    IF left(lower(v_clean), char_length(v_prefix)) != v_prefix THEN
        RETURN FALSE;
    END IF;
    RETURN v_clean ~ '^clubs/[0-9a-fA-F-]{36}/[0-9a-fA-F-]{36}/[A-Za-z0-9._-]+$';
END;
$$;

REVOKE ALL ON FUNCTION public.is_valid_club_media_path(TEXT, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_valid_club_media_path(TEXT, UUID, UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_club_media_manageable(p_object_path TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_parts TEXT[];
    v_org_id UUID;
    v_club_id UUID;
    v_club public.clubs%ROWTYPE;
BEGIN
    IF v_uid IS NULL OR p_object_path IS NULL OR position('..' IN p_object_path) > 0 THEN
        RETURN FALSE;
    END IF;

    v_parts := string_to_array(p_object_path, '/');
    IF array_length(v_parts, 1) != 4 OR v_parts[1] != 'clubs' THEN
        RETURN FALSE;
    END IF;

    IF NOT (v_parts[2] ~ '^[0-9a-fA-F-]{36}$' AND v_parts[3] ~ '^[0-9a-fA-F-]{36}$') THEN
        RETURN FALSE;
    END IF;

    v_org_id := v_parts[2]::uuid;
    v_club_id := v_parts[3]::uuid;

    SELECT * INTO v_club FROM public.clubs WHERE id = v_club_id;
    IF NOT FOUND OR v_club.organization_id != v_org_id OR v_club.deleted_at IS NOT NULL THEN
        RETURN FALSE;
    END IF;

    RETURN public.has_club_permission(v_club.id, ARRAY['club_admin']);
END;
$$;

REVOKE ALL ON FUNCTION public.is_club_media_manageable(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_club_media_manageable(TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_club_media_readable(p_object_path TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_parts TEXT[];
    v_org_id UUID;
    v_club_id UUID;
    v_club public.clubs%ROWTYPE;
BEGIN
    IF p_object_path IS NULL OR position('..' IN p_object_path) > 0 THEN
        RETURN FALSE;
    END IF;

    v_parts := string_to_array(p_object_path, '/');
    IF array_length(v_parts, 1) != 4 OR v_parts[1] != 'clubs' THEN
        RETURN FALSE;
    END IF;

    IF NOT (v_parts[2] ~ '^[0-9a-fA-F-]{36}$' AND v_parts[3] ~ '^[0-9a-fA-F-]{36}$') THEN
        RETURN FALSE;
    END IF;

    v_org_id := v_parts[2]::uuid;
    v_club_id := v_parts[3]::uuid;

    SELECT * INTO v_club FROM public.clubs WHERE id = v_club_id;
    IF NOT FOUND OR v_club.organization_id != v_org_id OR v_club.deleted_at IS NOT NULL THEN
        RETURN FALSE;
    END IF;

    IF v_club.visibility = 'public' AND v_club.is_active = TRUE AND v_club.is_demo = FALSE THEN
        RETURN TRUE;
    END IF;

    IF v_uid IS NULL THEN
        RETURN FALSE;
    END IF;

    IF public.has_club_permission(v_club.id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator']) THEN
        RETURN TRUE;
    END IF;

    RETURN EXISTS (
        SELECT 1 FROM public.club_memberships cm
        WHERE cm.club_id = v_club.id
          AND cm.user_id = v_uid
          AND cm.status IN ('active', 'pending_activation')
    );
END;
$$;

REVOKE ALL ON FUNCTION public.is_club_media_readable(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_club_media_readable(TEXT) TO anon, authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'buckets'
    ) THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES (
            'club-media',
            'club-media',
            TRUE,
            5242880,
            ARRAY['image/jpeg', 'image/png', 'image/webp']
        )
        ON CONFLICT (id) DO UPDATE
        SET public = EXCLUDED.public,
            file_size_limit = EXCLUDED.file_size_limit,
            allowed_mime_types = EXCLUDED.allowed_mime_types;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'objects'
    ) THEN
        EXECUTE 'DROP POLICY IF EXISTS club_media_read_visible ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY club_media_read_visible
                ON storage.objects FOR SELECT TO anon, authenticated
                USING (
                    bucket_id = 'club-media'
                    AND public.is_club_media_readable(name)
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS club_media_insert_admin ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY club_media_insert_admin
                ON storage.objects FOR INSERT TO authenticated
                WITH CHECK (
                    bucket_id = 'club-media'
                    AND public.is_club_media_manageable(name)
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS club_media_update_admin ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY club_media_update_admin
                ON storage.objects FOR UPDATE TO authenticated
                USING (
                    bucket_id = 'club-media'
                    AND public.is_club_media_manageable(name)
                )
                WITH CHECK (
                    bucket_id = 'club-media'
                    AND public.is_club_media_manageable(name)
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS club_media_delete_admin ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY club_media_delete_admin
                ON storage.objects FOR DELETE TO authenticated
                USING (
                    bucket_id = 'club-media'
                    AND public.is_club_media_manageable(name)
                )
        $pol$;
    END IF;
END $$;

-- ==============================================================================
-- 4. Upgrade RLS Policies for Soft-Deleted / Archived Clubs
-- ==============================================================================

DROP POLICY IF EXISTS clubs_select_visible ON public.clubs;
CREATE POLICY clubs_select_visible ON public.clubs
    FOR SELECT TO authenticated
    USING (
        (visibility = 'public' AND is_active = TRUE AND deleted_at IS NULL AND is_demo = FALSE)
        OR public.has_club_permission(public.clubs.id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (
            SELECT 1 FROM public.club_memberships cm
            WHERE cm.club_id = public.clubs.id
              AND cm.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS club_facilities_select ON public.club_facilities;
CREATE POLICY club_facilities_select ON public.club_facilities
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_facilities.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (
            SELECT 1 FROM public.clubs c
            WHERE c.id = public.club_facilities.club_id
              AND c.visibility = 'public'
              AND c.is_active = TRUE
              AND c.deleted_at IS NULL
        )
    );

DROP POLICY IF EXISTS club_tiers_select ON public.club_membership_tiers;
CREATE POLICY club_tiers_select ON public.club_membership_tiers
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_membership_tiers.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (
            SELECT 1 FROM public.clubs c
            WHERE c.id = public.club_membership_tiers.club_id
              AND c.visibility = 'public'
              AND c.is_active = TRUE
              AND c.deleted_at IS NULL
        )
        OR EXISTS (
            SELECT 1 FROM public.club_memberships cm
            JOIN public.clubs c ON c.id = cm.club_id
            WHERE cm.club_id = public.club_membership_tiers.club_id
              AND cm.user_id = auth.uid()
              AND c.deleted_at IS NULL
        )
    );

DROP POLICY IF EXISTS club_benefits_select ON public.club_membership_benefits;
CREATE POLICY club_benefits_select ON public.club_membership_benefits
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_membership_benefits.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (
            SELECT 1 FROM public.clubs c
            WHERE c.id = public.club_membership_benefits.club_id
              AND c.visibility = 'public'
              AND c.is_active = TRUE
              AND c.deleted_at IS NULL
        )
        OR EXISTS (
            SELECT 1 FROM public.club_memberships cm
            JOIN public.clubs c ON c.id = cm.club_id
            WHERE cm.club_id = public.club_membership_benefits.club_id
              AND cm.user_id = auth.uid()
              AND c.deleted_at IS NULL
        )
    );

DROP POLICY IF EXISTS club_announcements_select ON public.club_announcements;
CREATE POLICY club_announcements_select ON public.club_announcements
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_announcements.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR (
            EXISTS (
                SELECT 1 FROM public.clubs c
                WHERE c.id = public.club_announcements.club_id
                  AND c.is_active = TRUE
                  AND c.deleted_at IS NULL
            )
            AND (
                (
                    visibility = 'public'
                    AND EXISTS (
                        SELECT 1 FROM public.clubs c
                        WHERE c.id = public.club_announcements.club_id
                          AND c.visibility = 'public'
                    )
                )
                OR (
                    visibility = 'members'
                    AND EXISTS (
                        SELECT 1 FROM public.club_memberships cm
                        WHERE cm.club_id = public.club_announcements.club_id
                          AND cm.user_id = auth.uid()
                          AND cm.status = 'active'
                          AND (cm.expires_at IS NULL OR cm.expires_at > now())
                    )
                )
                OR (
                    visibility = 'tier'
                    AND EXISTS (
                        SELECT 1 FROM public.club_memberships cm
                        WHERE cm.club_id = public.club_announcements.club_id
                          AND cm.user_id = auth.uid()
                          AND cm.status = 'active'
                          AND cm.tier_id = public.club_announcements.target_tier_id
                          AND (cm.expires_at IS NULL OR cm.expires_at > now())
                    )
                )
            )
        )
    );

DROP POLICY IF EXISTS club_events_select ON public.club_events;
CREATE POLICY club_events_select ON public.club_events
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_events.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR (
            EXISTS (
                SELECT 1 FROM public.clubs c
                WHERE c.id = public.club_events.club_id
                  AND c.is_active = TRUE
                  AND c.deleted_at IS NULL
            )
            AND (
                (
                    visibility = 'public'
                    AND EXISTS (
                        SELECT 1 FROM public.clubs c
                        WHERE c.id = public.club_events.club_id
                          AND c.visibility = 'public'
                    )
                )
                OR (
                    visibility = 'members'
                    AND EXISTS (
                        SELECT 1 FROM public.club_memberships cm
                        WHERE cm.club_id = public.club_events.club_id
                          AND cm.user_id = auth.uid()
                          AND cm.status = 'active'
                          AND (cm.expires_at IS NULL OR cm.expires_at > now())
                    )
                )
                OR (
                    visibility = 'tier'
                    AND EXISTS (
                        SELECT 1 FROM public.club_memberships cm
                        WHERE cm.club_id = public.club_events.club_id
                          AND cm.user_id = auth.uid()
                          AND cm.status = 'active'
                          AND cm.tier_id = public.club_events.target_tier_id
                          AND (cm.expires_at IS NULL OR cm.expires_at > now())
                    )
                )
            )
        )
    );

-- ==============================================================================
-- 5. Upgraded Club Creation, Management & Safe Soft-Delete / Restore RPCs
-- ==============================================================================

DROP FUNCTION IF EXISTS public.create_club(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, UUID[]);

CREATE OR REPLACE FUNCTION public.create_club(
    p_organization_id UUID,
    p_name TEXT,
    p_slug TEXT DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_visibility TEXT DEFAULT 'public',
    p_join_policy TEXT DEFAULT 'approval_required',
    p_sport_focus TEXT[] DEFAULT ARRAY[]::TEXT[],
    p_city TEXT DEFAULT NULL,
    p_province TEXT DEFAULT NULL,
    p_facility_ids UUID[] DEFAULT ARRAY[]::UUID[],
    p_logo_path TEXT DEFAULT NULL,
    p_cover_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_new_id UUID := gen_random_uuid();
    v_unique_slug TEXT;
    v_club public.clubs%ROWTYPE;
    v_org_is_demo BOOLEAN := FALSE;
    v_fid UUID;
    v_clean_logo TEXT := NULLIF(trim(COALESCE(p_logo_path, '')), '');
    v_clean_cover TEXT := NULLIF(trim(COALESCE(p_cover_path, '')), '');
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.organization_members
        WHERE organization_id = p_organization_id
          AND user_id = v_uid
          AND role IN ('owner', 'admin')
    ) THEN
        RAISE EXCEPTION 'Only organization owners or administrators can create clubs.';
    END IF;

    IF char_length(trim(COALESCE(p_name, ''))) < 2 OR char_length(trim(COALESCE(p_name, ''))) > 100 THEN
        RAISE EXCEPTION 'Club name must be between 2 and 100 characters.';
    END IF;

    SELECT is_demo INTO v_org_is_demo FROM public.organizations WHERE id = p_organization_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Organization not found.';
    END IF;

    IF p_facility_ids IS NOT NULL THEN
        FOREACH v_fid IN ARRAY p_facility_ids LOOP
            IF NOT EXISTS (
                SELECT 1 FROM public.facilities
                WHERE id = v_fid AND organization_id = p_organization_id
            ) THEN
                RAISE EXCEPTION 'Cross-tenant facility assignment rejected.';
            END IF;
        END LOOP;
    END IF;

    IF v_clean_logo IS NOT NULL AND NOT public.is_valid_club_media_path(v_clean_logo, p_organization_id, v_new_id) THEN
        RAISE EXCEPTION 'Invalid club logo storage path.';
    END IF;
    IF v_clean_cover IS NOT NULL AND NOT public.is_valid_club_media_path(v_clean_cover, p_organization_id, v_new_id) THEN
        RAISE EXCEPTION 'Invalid club cover storage path.';
    END IF;

    v_unique_slug := public.generate_unique_club_slug(p_name, p_slug);

    INSERT INTO public.clubs (
        id, organization_id, name, slug, description, logo_path, cover_path,
        visibility, join_policy, sport_focus, city, province,
        is_active, is_demo, published_at, created_by
    ) VALUES (
        v_new_id,
        p_organization_id,
        trim(p_name),
        v_unique_slug,
        NULLIF(trim(COALESCE(p_description, '')), ''),
        v_clean_logo,
        v_clean_cover,
        COALESCE(p_visibility, 'public'),
        COALESCE(p_join_policy, 'approval_required'),
        COALESCE(p_sport_focus, ARRAY[]::TEXT[]),
        NULLIF(trim(COALESCE(p_city, '')), ''),
        NULLIF(trim(COALESCE(p_province, '')), ''),
        TRUE,
        COALESCE(v_org_is_demo, FALSE),
        now(),
        v_uid
    )
    RETURNING * INTO v_club;

    IF p_facility_ids IS NOT NULL THEN
        FOREACH v_fid IN ARRAY p_facility_ids LOOP
            INSERT INTO public.club_facilities (club_id, organization_id, facility_id)
            VALUES (v_club.id, p_organization_id, v_fid)
            ON CONFLICT (club_id, facility_id) DO NOTHING;
        END LOOP;
    END IF;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
    VALUES (
        v_club.id,
        p_organization_id,
        'club_created',
        v_uid,
        'Created club ' || v_club.name,
        jsonb_build_object(
            'slug', v_club.slug,
            'visibility', v_club.visibility,
            'join_policy', v_club.join_policy,
            'is_demo', v_club.is_demo
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'club_id', v_club.id,
        'slug', v_club.slug,
        'is_demo', v_club.is_demo
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_club(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, UUID[], TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_club(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, UUID[], TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_club_details(
    p_club_id UUID,
    p_name TEXT DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_visibility TEXT DEFAULT NULL,
    p_join_policy TEXT DEFAULT NULL,
    p_sport_focus TEXT[] DEFAULT NULL,
    p_city TEXT DEFAULT NULL,
    p_province TEXT DEFAULT NULL,
    p_facility_ids UUID[] DEFAULT NULL,
    p_logo_path TEXT DEFAULT NULL,
    p_cover_path TEXT DEFAULT NULL,
    p_clear_logo BOOLEAN DEFAULT FALSE,
    p_clear_cover BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_fid UUID;
    v_next_logo TEXT;
    v_next_cover TEXT;
    v_clean_logo TEXT := NULLIF(trim(COALESCE(p_logo_path, '')), '');
    v_clean_cover TEXT := NULLIF(trim(COALESCE(p_cover_path, '')), '');
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Club not found.';
    END IF;

    IF NOT public.has_club_permission(p_club_id, ARRAY['club_admin']) THEN
        RAISE EXCEPTION 'Only organization owners/admins or club admins can edit club details.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot edit an archived club. Restore the club first.';
    END IF;

    IF p_name IS NOT NULL AND (char_length(trim(p_name)) < 2 OR char_length(trim(p_name)) > 100) THEN
        RAISE EXCEPTION 'Club name must be between 2 and 100 characters.';
    END IF;

    IF p_facility_ids IS NOT NULL THEN
        FOREACH v_fid IN ARRAY p_facility_ids LOOP
            IF NOT EXISTS (
                SELECT 1 FROM public.facilities
                WHERE id = v_fid AND organization_id = v_club.organization_id
            ) THEN
                RAISE EXCEPTION 'Cross-tenant facility assignment rejected.';
            END IF;
        END LOOP;
    END IF;

    IF v_clean_logo IS NOT NULL AND NOT public.is_valid_club_media_path(v_clean_logo, v_club.organization_id, v_club.id) THEN
        RAISE EXCEPTION 'Invalid club logo storage path.';
    END IF;
    IF v_clean_cover IS NOT NULL AND NOT public.is_valid_club_media_path(v_clean_cover, v_club.organization_id, v_club.id) THEN
        RAISE EXCEPTION 'Invalid club cover storage path.';
    END IF;

    v_next_logo := CASE
        WHEN COALESCE(p_clear_logo, FALSE) THEN NULL
        WHEN v_clean_logo IS NOT NULL THEN v_clean_logo
        ELSE v_club.logo_path
    END;

    v_next_cover := CASE
        WHEN COALESCE(p_clear_cover, FALSE) THEN NULL
        WHEN v_clean_cover IS NOT NULL THEN v_clean_cover
        ELSE v_club.cover_path
    END;

    UPDATE public.clubs
    SET name = COALESCE(NULLIF(trim(COALESCE(p_name, '')), ''), name),
        description = CASE
            WHEN p_description IS NULL THEN description
            ELSE NULLIF(trim(p_description), '')
        END,
        visibility = COALESCE(NULLIF(trim(COALESCE(p_visibility, '')), ''), visibility),
        join_policy = COALESCE(NULLIF(trim(COALESCE(p_join_policy, '')), ''), join_policy),
        sport_focus = COALESCE(p_sport_focus, sport_focus),
        city = CASE
            WHEN p_city IS NULL THEN city
            ELSE NULLIF(trim(p_city), '')
        END,
        province = CASE
            WHEN p_province IS NULL THEN province
            ELSE NULLIF(trim(p_province), '')
        END,
        logo_path = v_next_logo,
        cover_path = v_next_cover,
        updated_at = now()
    WHERE id = v_club.id
    RETURNING * INTO v_club;

    IF p_facility_ids IS NOT NULL THEN
        DELETE FROM public.club_facilities WHERE club_id = v_club.id;
        FOREACH v_fid IN ARRAY p_facility_ids LOOP
            INSERT INTO public.club_facilities (club_id, organization_id, facility_id)
            VALUES (v_club.id, v_club.organization_id, v_fid)
            ON CONFLICT (club_id, facility_id) DO NOTHING;
        END LOOP;
    END IF;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
    VALUES (
        v_club.id,
        v_club.organization_id,
        'club_updated',
        v_uid,
        'Updated club details for ' || v_club.name,
        jsonb_build_object(
            'visibility', v_club.visibility,
            'join_policy', v_club.join_policy,
            'slug_preserved', v_club.slug
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'club_id', v_club.id,
        'slug', v_club.slug
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_club_details(UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, UUID[], TEXT, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_club_details(UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, UUID[], TEXT, TEXT, BOOLEAN, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_club_published_status(
    p_club_id UUID,
    p_is_published BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_target BOOLEAN := COALESCE(p_is_published, TRUE);
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Club not found.';
    END IF;

    IF NOT public.has_club_permission(p_club_id, ARRAY['club_admin']) THEN
        RAISE EXCEPTION 'Only organization owners/admins or club admins can change club publication status.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Archived clubs cannot be published until restored.';
    END IF;

    UPDATE public.clubs
    SET is_active = v_target,
        published_at = CASE WHEN v_target THEN COALESCE(published_at, now()) ELSE published_at END,
        updated_at = now()
    WHERE id = v_club.id
    RETURNING * INTO v_club;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
    VALUES (
        v_club.id,
        v_club.organization_id,
        CASE WHEN v_target THEN 'club_published' ELSE 'club_unpublished' END,
        v_uid,
        CASE WHEN v_target THEN 'Published club ' || v_club.name ELSE 'Unpublished club ' || v_club.name END,
        jsonb_build_object('is_active', v_target)
    );

    RETURN jsonb_build_object(
        'success', true,
        'club_id', v_club.id,
        'is_active', v_club.is_active,
        'published_at', v_club.published_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.set_club_published_status(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_club_published_status(UUID, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.archive_club(
    p_club_id UUID,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_active_members INT := 0;
    v_upcoming_events INT := 0;
    v_revoked_invites INT := 0;
    v_clean_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Club not found.';
    END IF;

    IF NOT public.has_club_permission(p_club_id, ARRAY['club_admin']) THEN
        RAISE EXCEPTION 'Only organization owners/admins or club admins can archive a club.';
    END IF;

    SELECT COUNT(*)::INT INTO v_active_members
    FROM public.club_memberships cm
    WHERE cm.club_id = v_club.id
      AND cm.status IN ('active', 'pending_activation');

    SELECT COUNT(*)::INT INTO v_upcoming_events
    FROM public.club_events e
    WHERE e.club_id = v_club.id
      AND e.starts_at >= now();

    IF v_club.deleted_at IS NULL THEN
        UPDATE public.clubs
        SET deleted_at = now(),
            deleted_by = v_uid,
            archived_reason = v_clean_reason,
            is_active = FALSE,
            updated_at = now()
        WHERE id = v_club.id
        RETURNING * INTO v_club;

        UPDATE public.club_invitations
        SET status = 'revoked'
        WHERE club_id = v_club.id
          AND status = 'active';
        GET DIAGNOSTICS v_revoked_invites = ROW_COUNT;

        INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
        VALUES (
            v_club.id,
            v_club.organization_id,
            'club_archived',
            v_uid,
            'Archived club ' || v_club.name,
            jsonb_build_object(
                'reason', v_clean_reason,
                'active_members_preserved', v_active_members,
                'upcoming_events_count', v_upcoming_events,
                'revoked_invitations_count', v_revoked_invites
            )
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'club_id', v_club.id,
        'deleted_at', v_club.deleted_at,
        'active_members_preserved', v_active_members,
        'upcoming_events_count', v_upcoming_events,
        'revoked_invitations_count', v_revoked_invites
    );
END;
$$;

REVOKE ALL ON FUNCTION public.archive_club(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archive_club(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_club(
    p_club_id UUID,
    p_publish_immediately BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_pub BOOLEAN := COALESCE(p_publish_immediately, FALSE);
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Club not found.';
    END IF;

    IF NOT public.has_club_permission(p_club_id, ARRAY['club_admin']) THEN
        RAISE EXCEPTION 'Only organization owners/admins or club admins can restore a club.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        UPDATE public.clubs
        SET deleted_at = NULL,
            deleted_by = NULL,
            archived_reason = NULL,
            is_active = v_pub,
            published_at = CASE WHEN v_pub THEN COALESCE(published_at, now()) ELSE published_at END,
            updated_at = now()
        WHERE id = v_club.id
        RETURNING * INTO v_club;

        INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
        VALUES (
            v_club.id,
            v_club.organization_id,
            'club_restored',
            v_uid,
            'Restored club ' || v_club.name,
            jsonb_build_object('published', v_pub)
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'club_id', v_club.id,
        'is_active', v_club.is_active,
        'deleted_at', v_club.deleted_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_club(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_club(UUID, BOOLEAN) TO authenticated;

-- ==============================================================================
-- 6. Harden Existing Club, Benefit, Officer, Comms, Directory & Snapshot RPCs
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.assign_club_officer(
    p_club_id UUID,
    p_user_id UUID,
    p_role TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Club not found.';
    END IF;

    IF NOT public.has_club_permission(p_club_id, ARRAY['club_admin']) THEN
        RAISE EXCEPTION 'Only organization owners/admins or club admins can assign club officers.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'This club is archived. Restore the club before assigning officers.';
    END IF;

    INSERT INTO public.club_officers (club_id, organization_id, user_id, role, granted_by)
    VALUES (p_club_id, v_club.organization_id, p_user_id, p_role, v_uid)
    ON CONFLICT (club_id, user_id) DO UPDATE
    SET role = EXCLUDED.role,
        granted_by = EXCLUDED.granted_by,
        updated_at = now();

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata)
    VALUES (
        p_club_id, v_club.organization_id, 'officer_assigned', v_uid, p_user_id,
        'Assigned officer role ' || p_role,
        jsonb_build_object('role', p_role)
    );

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.assign_club_officer(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_club_officer(UUID, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_club_tier(
    p_club_id UUID,
    p_name TEXT,
    p_description TEXT DEFAULT NULL,
    p_display_price_label TEXT DEFAULT NULL,
    p_duration_days INT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_tier public.club_membership_tiers%ROWTYPE;
BEGIN
    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
    IF NOT FOUND OR NOT public.has_club_permission(p_club_id, ARRAY['club_admin']) THEN
        RAISE EXCEPTION 'Club tier management requires organization or club admin permission.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'This club is archived. Restore the club before creating tiers.';
    END IF;

    INSERT INTO public.club_membership_tiers (
        club_id, organization_id, name, description, display_price_label, duration_days
    ) VALUES (
        p_club_id, v_club.organization_id, trim(p_name),
        NULLIF(trim(COALESCE(p_description, '')), ''),
        NULLIF(trim(COALESCE(p_display_price_label, '')), ''),
        p_duration_days
    )
    RETURNING * INTO v_tier;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
    VALUES (p_club_id, v_club.organization_id, 'tier_created', v_uid, 'Created tier ' || v_tier.name, jsonb_build_object('tier_id', v_tier.id));

    RETURN jsonb_build_object('success', true, 'tier_id', v_tier.id);
END;
$$;

REVOKE ALL ON FUNCTION public.create_club_tier(UUID, TEXT, TEXT, TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_club_tier(UUID, TEXT, TEXT, TEXT, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_club_benefit(
    p_club_id UUID,
    p_tier_id UUID,
    p_benefit_type TEXT,
    p_title TEXT,
    p_description TEXT DEFAULT NULL,
    p_discount_percent NUMERIC DEFAULT NULL,
    p_discount_fixed_php NUMERIC DEFAULT NULL,
    p_allowance_quantity INT DEFAULT NULL,
    p_merchandise_item_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_implemented BOOLEAN := (p_benefit_type IN ('court_discount_percent', 'court_discount_fixed', 'merchandise_entitlement', 'custom_perk'));
    v_ben public.club_membership_benefits%ROWTYPE;
BEGIN
    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
    IF NOT FOUND OR NOT public.has_club_permission(p_club_id, ARRAY['club_admin']) THEN
        RAISE EXCEPTION 'Permission denied to configure club benefits.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'This club is archived. Restore the club before configuring benefits.';
    END IF;

    INSERT INTO public.club_membership_benefits (
        club_id, organization_id, tier_id, benefit_type, title, description,
        discount_percent, discount_fixed_php, allowance_quantity, merchandise_item_name, is_implemented
    ) VALUES (
        p_club_id, v_club.organization_id, p_tier_id, p_benefit_type, trim(p_title),
        NULLIF(trim(COALESCE(p_description, '')), ''),
        p_discount_percent, p_discount_fixed_php, p_allowance_quantity,
        NULLIF(trim(COALESCE(p_merchandise_item_name, '')), ''), v_implemented
    )
    RETURNING * INTO v_ben;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
    VALUES (p_club_id, v_club.organization_id, 'benefit_created', v_uid, 'Added benefit ' || v_ben.title, jsonb_build_object('benefit_id', v_ben.id, 'benefit_type', v_ben.benefit_type));

    RETURN jsonb_build_object('success', true, 'benefit_id', v_ben.id, 'is_implemented', v_implemented);
END;
$$;

REVOKE ALL ON FUNCTION public.create_club_benefit(UUID, UUID, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_club_benefit(UUID, UUID, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, INT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.redeem_club_benefit(
    p_benefit_id UUID,
    p_membership_id UUID,
    p_quantity INT DEFAULT 1,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_ben public.club_membership_benefits%ROWTYPE;
    v_club public.clubs%ROWTYPE;
    v_mem public.club_memberships%ROWTYPE;
    v_used INT := 0;
BEGIN
    SELECT * INTO v_ben FROM public.club_membership_benefits WHERE id = p_benefit_id FOR UPDATE;
    IF NOT FOUND OR NOT v_ben.is_active OR NOT v_ben.is_implemented THEN
        RAISE EXCEPTION 'Benefit is unavailable or not implemented.';
    END IF;

    IF NOT public.has_club_permission(v_ben.club_id, ARRAY['club_admin', 'membership_officer']) THEN
        RAISE EXCEPTION 'Only club admins or membership officers can record perk redemptions.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = v_ben.club_id;
    IF NOT FOUND OR v_club.deleted_at IS NOT NULL OR NOT v_club.is_active THEN
        RAISE EXCEPTION 'Benefit redemptions are unavailable while this club is archived or unpublished.';
    END IF;

    SELECT * INTO v_mem FROM public.club_memberships WHERE id = p_membership_id FOR UPDATE;
    IF NOT FOUND OR v_mem.club_id != v_ben.club_id OR v_mem.status != 'active' THEN
        RAISE EXCEPTION 'Active club membership not found for this club.';
    END IF;
    IF v_ben.tier_id IS NOT NULL AND v_mem.tier_id IS DISTINCT FROM v_ben.tier_id THEN
        RAISE EXCEPTION 'Member tier does not qualify for this perk.';
    END IF;

    IF v_ben.allowance_quantity IS NOT NULL THEN
        SELECT COALESCE(SUM(quantity), 0)::INT INTO v_used
        FROM public.club_benefit_redemptions
        WHERE benefit_id = v_ben.id AND membership_id = v_mem.id;

        IF v_used + GREATEST(1, COALESCE(p_quantity, 1)) > v_ben.allowance_quantity THEN
            RAISE EXCEPTION 'Entitlement allowance already fully redeemed.';
        END IF;
    END IF;

    INSERT INTO public.club_benefit_redemptions (
        benefit_id, membership_id, club_id, user_id, redeemed_by_user_id, quantity, notes
    ) VALUES (
        v_ben.id, v_mem.id, v_ben.club_id, v_mem.user_id, v_uid, GREATEST(1, COALESCE(p_quantity, 1)), NULLIF(trim(COALESCE(p_notes, '')), '')
    );

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, target_user_id, summary)
    VALUES (v_ben.club_id, v_ben.organization_id, 'benefit_redeemed', v_uid, v_mem.user_id, 'Redeemed benefit ' || v_ben.title);

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_club_benefit(UUID, UUID, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_club_benefit(UUID, UUID, INT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_club_membership_request(
    p_club_id UUID,
    p_tier_id UUID DEFAULT NULL,
    p_player_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_req public.club_membership_requests%ROWTYPE;
    v_mem public.club_memberships%ROWTYPE;
    v_code TEXT;
    v_qr TEXT;
    v_qr_hash TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Sign in to apply for club membership.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR SHARE;
    IF NOT FOUND OR v_club.deleted_at IS NOT NULL OR NOT v_club.is_active OR v_club.is_demo THEN
        RAISE EXCEPTION 'Club not found or inactive.';
    END IF;

    IF v_club.join_policy = 'invite_only' OR v_club.visibility = 'invite_only' THEN
        RAISE EXCEPTION 'This club accepts members by invitation only.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.club_memberships
        WHERE club_id = p_club_id AND user_id = v_uid AND status IN ('active', 'pending_activation')
    ) THEN
        RAISE EXCEPTION 'You already have an active or pending membership in this club.';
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
            v_code, v_qr, v_qr_hash, now()
        )
        RETURNING * INTO v_mem;

        INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, target_user_id, summary)
        VALUES (v_club.id, v_club.organization_id, 'membership_joined_open', v_uid, v_uid, 'Player joined open club');

        RETURN jsonb_build_object('success', true, 'outcome', 'joined_active', 'membership_id', v_mem.id, 'membership_code', v_mem.membership_code);
    END IF;

    INSERT INTO public.club_membership_requests (
        club_id, organization_id, user_id, requested_tier_id, status, player_note
    ) VALUES (
        v_club.id, v_club.organization_id, v_uid, p_tier_id, 'pending', NULLIF(trim(COALESCE(p_player_note, '')), '')
    )
    RETURNING * INTO v_req;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, target_user_id, summary)
    VALUES (v_club.id, v_club.organization_id, 'membership_requested', v_uid, v_uid, 'Submitted club membership request');

    RETURN jsonb_build_object('success', true, 'outcome', 'request_pending', 'request_id', v_req.id);
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'You already have a pending membership request or active membership for this club.';
END;
$$;

REVOKE ALL ON FUNCTION public.submit_club_membership_request(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_club_membership_request(UUID, UUID, TEXT) TO authenticated;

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
    v_req public.club_membership_requests%ROWTYPE;
    v_club public.clubs%ROWTYPE;
    v_tier_id UUID;
    v_tier_days INT;
    v_code TEXT;
    v_qr TEXT;
    v_qr_hash TEXT;
    v_mem public.club_memberships%ROWTYPE;
BEGIN
    IF p_decision NOT IN ('approved', 'rejected') THEN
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
        RAISE EXCEPTION 'Request has already been reviewed (%).', v_req.status;
    END IF;

    UPDATE public.club_membership_requests
    SET status = p_decision,
        review_note = NULLIF(trim(COALESCE(p_review_note, '')), ''),
        reviewed_by = v_uid,
        reviewed_at = now(),
        updated_at = now()
    WHERE id = v_req.id;

    IF p_decision = 'approved' THEN
        v_tier_id := COALESCE(p_tier_id_override, v_req.requested_tier_id);
        IF v_tier_id IS NOT NULL THEN
            SELECT duration_days INTO v_tier_days FROM public.club_membership_tiers WHERE id = v_tier_id AND club_id = v_req.club_id;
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

        INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata)
        VALUES (v_req.club_id, v_req.organization_id, 'request_approved', v_uid, v_req.user_id, 'Approved club membership request', jsonb_build_object('membership_id', v_mem.id, 'tier_id', v_tier_id));

        RETURN jsonb_build_object('success', true, 'decision', 'approved', 'membership_id', v_mem.id, 'membership_code', v_mem.membership_code);
    END IF;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, target_user_id, summary)
    VALUES (v_req.club_id, v_req.organization_id, 'request_rejected', v_uid, v_req.user_id, 'Rejected club membership request');

    RETURN jsonb_build_object('success', true, 'decision', 'rejected');
END;
$$;

REVOKE ALL ON FUNCTION public.review_club_membership_request(UUID, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_club_membership_request(UUID, TEXT, TEXT, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_club_membership_status(
    p_membership_id UUID,
    p_new_status TEXT,
    p_tier_id UUID DEFAULT NULL,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_mem public.club_memberships%ROWTYPE;
    v_club public.clubs%ROWTYPE;
BEGIN
    SELECT * INTO v_mem FROM public.club_memberships WHERE id = p_membership_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Membership not found.';
    END IF;

    IF NOT public.has_club_permission(v_mem.club_id, ARRAY['club_admin', 'membership_officer']) THEN
        RAISE EXCEPTION 'Permission denied.';
    END IF;

    SELECT * INTO v_club FROM public.clubs WHERE id = v_mem.club_id;
    IF p_new_status IN ('active', 'pending_activation') AND (NOT FOUND OR v_club.deleted_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot activate memberships on an archived club.';
    END IF;

    UPDATE public.club_memberships
    SET status = p_new_status,
        tier_id = COALESCE(p_tier_id, tier_id),
        started_at = CASE WHEN p_new_status = 'active' AND started_at IS NULL THEN now() ELSE started_at END,
        notes = COALESCE(NULLIF(trim(COALESCE(p_notes, '')), ''), notes),
        updated_at = now()
    WHERE id = v_mem.id;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, target_user_id, summary, metadata)
    VALUES (v_mem.club_id, v_mem.organization_id, 'membership_status_updated', v_uid, v_mem.user_id, 'Updated membership status to ' || p_new_status, jsonb_build_object('status', p_new_status));

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.update_club_membership_status(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_club_membership_status(UUID, TEXT, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_club_announcement(
    p_club_id UUID,
    p_title TEXT,
    p_body TEXT,
    p_visibility TEXT DEFAULT 'members',
    p_target_tier_id UUID DEFAULT NULL,
    p_is_pinned BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_row public.club_announcements%ROWTYPE;
BEGIN
    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
    IF NOT FOUND OR NOT public.has_club_permission(p_club_id, ARRAY['club_admin', 'event_organizer', 'club_moderator']) THEN
        RAISE EXCEPTION 'Permission denied to post club announcements.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'This club is archived. Restore the club before posting announcements.';
    END IF;

    INSERT INTO public.club_announcements (
        club_id, organization_id, title, body, visibility, target_tier_id, is_pinned, created_by
    ) VALUES (
        p_club_id, v_club.organization_id, trim(p_title), trim(p_body), p_visibility, p_target_tier_id, COALESCE(p_is_pinned, FALSE), v_uid
    )
    RETURNING * INTO v_row;

    RETURN jsonb_build_object('success', true, 'announcement_id', v_row.id);
END;
$$;

REVOKE ALL ON FUNCTION public.create_club_announcement(UUID, TEXT, TEXT, TEXT, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_club_announcement(UUID, TEXT, TEXT, TEXT, UUID, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_club_event(
    p_club_id UUID,
    p_title TEXT,
    p_description TEXT DEFAULT NULL,
    p_sport_type TEXT DEFAULT NULL,
    p_location_label TEXT DEFAULT NULL,
    p_starts_at TIMESTAMPTZ DEFAULT now(),
    p_ends_at TIMESTAMPTZ DEFAULT NULL,
    p_visibility TEXT DEFAULT 'members',
    p_target_tier_id UUID DEFAULT NULL,
    p_linked_open_play_session_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_row public.club_events%ROWTYPE;
BEGIN
    SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
    IF NOT FOUND OR NOT public.has_club_permission(p_club_id, ARRAY['club_admin', 'event_organizer']) THEN
        RAISE EXCEPTION 'Permission denied to create club events.';
    END IF;

    IF v_club.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'This club is archived. Restore the club before creating events.';
    END IF;

    IF p_linked_open_play_session_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.open_play_sessions s
        WHERE s.id = p_linked_open_play_session_id
          AND s.organization_id = v_club.organization_id
    ) THEN
        RAISE EXCEPTION 'Linked Open Play session must belong to the same organization.';
    END IF;

    INSERT INTO public.club_events (
        club_id, organization_id, title, description, sport_type, location_label,
        starts_at, ends_at, visibility, target_tier_id, linked_open_play_session_id, created_by
    ) VALUES (
        p_club_id, v_club.organization_id, trim(p_title),
        NULLIF(trim(COALESCE(p_description, '')), ''),
        NULLIF(trim(COALESCE(p_sport_type, '')), ''),
        NULLIF(trim(COALESCE(p_location_label, '')), ''),
        p_starts_at, p_ends_at, p_visibility, p_target_tier_id, p_linked_open_play_session_id, v_uid
    )
    RETURNING * INTO v_row;

    RETURN jsonb_build_object('success', true, 'event_id', v_row.id);
END;
$$;

REVOKE ALL ON FUNCTION public.create_club_event(UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_club_event(UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, UUID) TO authenticated;

-- ==============================================================================
-- 7. Upgraded Public Discovery, Showcase, Account Capabilities & Portal Snapshot
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_public_clubs_directory(
    p_city TEXT DEFAULT NULL,
    p_sport TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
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
        'facility_ids', COALESCE((SELECT array_agg(cf.facility_id) FROM public.club_facilities cf WHERE cf.club_id = c.id), ARRAY[]::UUID[]),
        'facility_names', COALESCE((SELECT array_agg(f.name ORDER BY f.name) FROM public.club_facilities cf JOIN public.facilities f ON f.id = cf.facility_id WHERE cf.club_id = c.id), ARRAY[]::TEXT[]),
        'active_member_count', (SELECT COUNT(*)::INT FROM public.club_memberships cm WHERE cm.club_id = c.id AND cm.status = 'active' AND (cm.expires_at IS NULL OR cm.expires_at > now())),
        'public_benefits', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', b.id,
                'title', b.title,
                'description', b.description,
                'benefit_type', b.benefit_type
            ) ORDER BY b.created_at ASC)
            FROM public.club_membership_benefits b
            WHERE b.club_id = c.id AND b.is_active = TRUE
        ), '[]'::jsonb)
    ) ORDER BY c.name ASC), '[]'::jsonb)
    FROM public.clubs c
    WHERE c.visibility = 'public'
      AND c.is_active = TRUE
      AND c.deleted_at IS NULL
      AND c.is_demo = FALSE
      AND (NULLIF(trim(COALESCE(p_city, '')), '') IS NULL OR lower(COALESCE(c.city, '')) LIKE '%' || lower(trim(p_city)) || '%')
      AND (
          NULLIF(trim(COALESCE(p_sport, '')), '') IS NULL
          OR EXISTS (
              SELECT 1 FROM unnest(c.sport_focus) AS sp
              WHERE lower(trim(sp)) = lower(trim(p_sport))
          )
      );
$$;

REVOKE ALL ON FUNCTION public.get_public_clubs_directory(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_clubs_directory(TEXT, TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_public_club_detail(p_slug TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_club public.clubs%ROWTYPE;
    v_is_member BOOLEAN := FALSE;
    v_member_tier_id UUID := NULL;
BEGIN
    SELECT * INTO v_club
    FROM public.clubs
    WHERE slug = lower(trim(COALESCE(p_slug, '')))
      AND is_active = TRUE
      AND deleted_at IS NULL
      AND is_demo = FALSE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT TRUE, cm.tier_id INTO v_is_member, v_member_tier_id
        FROM public.club_memberships cm
        WHERE cm.club_id = v_club.id
          AND cm.user_id = v_uid
          AND cm.status = 'active'
          AND (cm.expires_at IS NULL OR cm.expires_at > now())
        LIMIT 1;
        v_is_member := COALESCE(v_is_member, FALSE);
    END IF;

    IF v_club.visibility != 'public'
       AND NOT v_is_member
       AND NOT public.has_club_permission(v_club.id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator']) THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
        'club', jsonb_build_object(
            'id', v_club.id,
            'organization_id', v_club.organization_id,
            'name', v_club.name,
            'slug', v_club.slug,
            'description', v_club.description,
            'logo_path', v_club.logo_path,
            'cover_path', v_club.cover_path,
            'visibility', v_club.visibility,
            'join_policy', v_club.join_policy,
            'sport_focus', v_club.sport_focus,
            'city', v_club.city,
            'province', v_club.province,
            'is_active', v_club.is_active,
            'published_at', v_club.published_at,
            'facility_ids', COALESCE((SELECT array_agg(cf.facility_id) FROM public.club_facilities cf WHERE cf.club_id = v_club.id), ARRAY[]::UUID[]),
            'facility_names', COALESCE((SELECT array_agg(f.name ORDER BY f.name) FROM public.club_facilities cf JOIN public.facilities f ON f.id = cf.facility_id WHERE cf.club_id = v_club.id), ARRAY[]::TEXT[]),
            'active_member_count', (SELECT COUNT(*)::INT FROM public.club_memberships cm WHERE cm.club_id = v_club.id AND cm.status = 'active' AND (cm.expires_at IS NULL OR cm.expires_at > now()))
        ),
        'tiers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', t.id, 'club_id', t.club_id, 'name', t.name, 'description', t.description,
                'display_price_label', t.display_price_label, 'duration_days', t.duration_days, 'is_active', t.is_active, 'display_order', t.display_order
            ) ORDER BY t.display_order ASC, t.name ASC)
            FROM public.club_membership_tiers t WHERE t.club_id = v_club.id AND t.is_active = TRUE
        ), '[]'::jsonb),
        'benefits', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', b.id, 'club_id', b.club_id, 'tier_id', b.tier_id, 'benefit_type', b.benefit_type,
                'title', b.title, 'description', b.description, 'discount_percent', b.discount_percent,
                'discount_fixed_php', b.discount_fixed_php, 'allowance_quantity', b.allowance_quantity,
                'merchandise_item_name', b.merchandise_item_name, 'is_implemented', b.is_implemented, 'is_active', b.is_active
            ))
            FROM public.club_membership_benefits b WHERE b.club_id = v_club.id AND b.is_active = TRUE
        ), '[]'::jsonb),
        'announcements', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', a.id, 'club_id', a.club_id, 'title', a.title, 'body', a.body,
                'visibility', a.visibility, 'target_tier_id', a.target_tier_id, 'is_pinned', a.is_pinned, 'published_at', a.published_at
            ) ORDER BY a.is_pinned DESC, a.published_at DESC)
            FROM public.club_announcements a
            WHERE a.club_id = v_club.id
              AND (a.visibility = 'public' OR (a.visibility = 'members' AND v_is_member) OR (a.visibility = 'tier' AND v_is_member AND v_member_tier_id = a.target_tier_id))
        ), '[]'::jsonb),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', e.id, 'club_id', e.club_id, 'title', e.title, 'description', e.description,
                'sport_type', e.sport_type, 'location_label', e.location_label, 'starts_at', e.starts_at,
                'ends_at', e.ends_at, 'visibility', e.visibility, 'target_tier_id', e.target_tier_id,
                'linked_open_play_session_id', e.linked_open_play_session_id
            ) ORDER BY e.starts_at ASC)
            FROM public.club_events e
            WHERE e.club_id = v_club.id
              AND (e.visibility = 'public' OR (e.visibility = 'members' AND v_is_member) OR (e.visibility = 'tier' AND v_is_member AND v_member_tier_id = e.target_tier_id))
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_club_detail(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_club_detail(TEXT) TO anon, authenticated, service_role;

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
    v_club_roles JSONB;
    v_active_memberships_cnt INT := 0;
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

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'club_id', co.club_id,
        'club_name', c.name,
        'role', co.role
    )), '[]'::jsonb)
    INTO v_club_roles
    FROM public.club_officers co
    JOIN public.clubs c ON c.id = co.club_id
    WHERE co.user_id = v_uid
      AND c.deleted_at IS NULL;

    SELECT COUNT(*)::INT
    INTO v_active_memberships_cnt
    FROM public.club_memberships cm
    JOIN public.clubs c ON c.id = cm.club_id
    WHERE cm.user_id = v_uid
      AND cm.status = 'active'
      AND (cm.expires_at IS NULL OR cm.expires_at > now())
      AND c.is_active = TRUE
      AND c.deleted_at IS NULL;

    RETURN jsonb_build_object(
        'authenticated', true,
        'user_id', v_uid,
        'email', v_email,
        'has_player_profile', v_has_profile,
        'has_org_membership', v_has_org,
        'is_club_officer', jsonb_array_length(v_club_roles) > 0,
        'active_club_memberships_count', v_active_memberships_cnt,
        'org_roles', to_jsonb(COALESCE(v_org_roles, ARRAY[]::TEXT[])),
        'club_roles', v_club_roles
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_account_capabilities() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_account_capabilities() TO anon, authenticated, service_role;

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
                'id', r.id, 'club_id', r.club_id, 'club_name', c.name, 'club_is_active', c.is_active,
                'club_deleted_at', c.deleted_at, 'user_id', r.user_id,
                'requested_tier_id', r.requested_tier_id, 'requested_tier_name', t.name,
                'status', r.status, 'player_note', r.player_note, 'review_note', r.review_note,
                'reviewed_at', r.reviewed_at, 'created_at', r.created_at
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
                    WHEN v_is_org_admin OR public.has_club_permission(c.id, ARRAY['club_admin','membership_officer'])
                        THEN (SELECT COUNT(*)::INT FROM public.club_membership_requests r WHERE r.club_id = c.id AND r.status = 'pending')
                    ELSE 0
                END,
                'created_at', c.created_at
            ) ORDER BY (c.deleted_at IS NOT NULL) ASC, c.created_at DESC)
            FROM public.clubs c
            WHERE (p_organization_id IS NULL OR c.organization_id = p_organization_id)
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(c.id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
              )
        ), '[]'::jsonb),
        'requests', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', r.id, 'club_id', r.club_id, 'club_name', c.name, 'user_id', r.user_id,
                'requester_name', COALESCE(pp.display_name, 'Player Account'),
                'requester_city', pp.city,
                'requested_tier_id', r.requested_tier_id, 'requested_tier_name', t.name,
                'status', r.status, 'player_note', r.player_note, 'review_note', r.review_note,
                'reviewed_at', r.reviewed_at, 'created_at', r.created_at
            ) ORDER BY r.created_at DESC)
            FROM public.club_membership_requests r
            JOIN public.clubs c ON c.id = r.club_id
            LEFT JOIN public.player_profiles pp ON pp.user_id = r.user_id
            LEFT JOIN public.club_membership_tiers t ON t.id = r.requested_tier_id
            WHERE (p_organization_id IS NULL OR r.organization_id = p_organization_id)
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(r.club_id, ARRAY['club_admin','membership_officer'])
              )
        ), '[]'::jsonb),
        'memberships', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', cm.id, 'club_id', cm.club_id, 'club_name', c.name, 'user_id', cm.user_id,
                'member_display_name', COALESCE(pp.display_name, 'Member'),
                'tier_id', cm.tier_id, 'tier_name', t.name, 'status', cm.status,
                'membership_code', cm.membership_code, 'started_at', cm.started_at, 'expires_at', cm.expires_at
            ) ORDER BY cm.created_at DESC)
            FROM public.club_memberships cm
            JOIN public.clubs c ON c.id = cm.club_id
            LEFT JOIN public.player_profiles pp ON pp.user_id = cm.user_id
            LEFT JOIN public.club_membership_tiers t ON t.id = cm.tier_id
            WHERE (p_organization_id IS NULL OR cm.organization_id = p_organization_id)
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(cm.club_id, ARRAY['club_admin','membership_officer'])
              )
        ), '[]'::jsonb),
        'tiers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', t.id, 'club_id', t.club_id, 'name', t.name, 'description', t.description,
                'display_price_label', t.display_price_label, 'duration_days', t.duration_days, 'is_active', t.is_active, 'display_order', t.display_order
            ) ORDER BY t.display_order ASC)
            FROM public.club_membership_tiers t
            WHERE (p_organization_id IS NULL OR t.organization_id = p_organization_id)
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(t.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
              )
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
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(b.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
              )
        ), '[]'::jsonb),
        'officers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', co.id, 'club_id', co.club_id, 'club_name', c.name, 'user_id', co.user_id,
                'display_name', CASE
                    WHEN v_is_org_admin OR public.has_club_permission(co.club_id, ARRAY['club_admin'])
                        THEN COALESCE(pp.display_name, u.email, 'Club Officer')
                    ELSE COALESCE(pp.display_name, 'Club Officer')
                END,
                'role', co.role, 'created_at', co.created_at
            ) ORDER BY co.created_at DESC)
            FROM public.club_officers co
            JOIN public.clubs c ON c.id = co.club_id
            LEFT JOIN public.player_profiles pp ON pp.user_id = co.user_id
            LEFT JOIN auth.users u ON u.id = co.user_id
            WHERE (p_organization_id IS NULL OR co.organization_id = p_organization_id)
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(co.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
              )
        ), '[]'::jsonb),
        'announcements', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', a.id, 'club_id', a.club_id, 'club_name', c.name, 'title', a.title, 'body', a.body,
                'visibility', a.visibility, 'target_tier_id', a.target_tier_id, 'is_pinned', a.is_pinned, 'published_at', a.published_at
            ) ORDER BY a.is_pinned DESC, a.published_at DESC)
            FROM public.club_announcements a
            JOIN public.clubs c ON c.id = a.club_id
            WHERE (p_organization_id IS NULL OR a.organization_id = p_organization_id)
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(a.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
              )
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
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(e.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
              )
        ), '[]'::jsonb),
        'audit_events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', ae.id, 'club_id', ae.club_id, 'event_type', ae.event_type,
                'actor_user_id', ae.actor_user_id, 'target_user_id', ae.target_user_id,
                'summary', ae.summary, 'metadata', ae.metadata, 'created_at', ae.created_at
            ) ORDER BY ae.created_at DESC)
            FROM public.club_audit_events ae
            WHERE (p_organization_id IS NULL OR ae.organization_id = p_organization_id)
              AND (
                  v_is_org_admin
                  OR public.has_club_permission(ae.club_id, ARRAY['club_admin','membership_officer'])
              )
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_org_clubs_snapshot(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_clubs_snapshot(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_clubs_feed()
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
        'announcements', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', a.id, 'club_id', a.club_id, 'club_name', c.name, 'title', a.title, 'body', a.body,
                'visibility', a.visibility, 'target_tier_id', a.target_tier_id, 'is_pinned', a.is_pinned, 'published_at', a.published_at
            ) ORDER BY a.is_pinned DESC, a.published_at DESC)
            FROM public.club_announcements a
            JOIN public.clubs c ON c.id = a.club_id
            JOIN public.club_memberships cm ON cm.club_id = a.club_id AND cm.user_id = v_uid
            WHERE cm.status = 'active'
              AND c.is_active = TRUE
              AND c.deleted_at IS NULL
              AND (cm.expires_at IS NULL OR cm.expires_at > now())
              AND (
                  a.visibility IN ('public', 'members')
                  OR (a.visibility = 'tier' AND cm.tier_id = a.target_tier_id)
              )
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
            JOIN public.club_memberships cm ON cm.club_id = e.club_id AND cm.user_id = v_uid
            WHERE cm.status = 'active'
              AND c.is_active = TRUE
              AND c.deleted_at IS NULL
              AND (cm.expires_at IS NULL OR cm.expires_at > now())
              AND (
                  e.visibility IN ('public', 'members')
                  OR (e.visibility = 'tier' AND cm.tier_id = e.target_tier_id)
              )
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_clubs_feed() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_clubs_feed() TO authenticated;

CREATE OR REPLACE FUNCTION public.preview_booking_membership_benefit(
    p_facility_id UUID,
    p_court_id UUID DEFAULT NULL,
    p_base_amount NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_base NUMERIC(10, 2) := GREATEST(0, ROUND(COALESCE(p_base_amount, 0), 2));
    v_best RECORD;
    v_best_discount NUMERIC(10, 2) := 0.00;
BEGIN
    IF v_uid IS NULL OR p_facility_id IS NULL OR v_base <= 0 THEN
        RETURN jsonb_build_object(
            'eligible', false,
            'preview_only', true,
            'live_deduction_enabled', false,
            'base_amount', v_base,
            'discount_amount', 0.00,
            'preview_final_amount', v_base,
            'reason', CASE WHEN v_uid IS NULL THEN 'Sign in to check club benefits.' ELSE 'No qualifying active membership for this venue.' END
        );
    END IF;

    SELECT
        c.id AS club_id,
        c.name AS club_name,
        t.name AS tier_name,
        b.id AS benefit_id,
        b.title AS benefit_title,
        b.benefit_type,
        LEAST(
            v_base,
            ROUND(
                CASE
                    WHEN b.benefit_type = 'court_discount_percent'
                        THEN v_base * (COALESCE(b.discount_percent, 0) / 100.0)
                    WHEN b.benefit_type = 'court_discount_fixed'
                        THEN COALESCE(b.discount_fixed_php, 0)
                    ELSE 0
                END,
                2
            )
        ) AS computed_discount
    INTO v_best
    FROM public.club_memberships cm
    JOIN public.clubs c ON c.id = cm.club_id
    JOIN public.club_facilities cf ON cf.club_id = c.id AND cf.facility_id = p_facility_id
    JOIN public.club_membership_benefits b ON b.club_id = c.id
    LEFT JOIN public.club_membership_tiers t ON t.id = cm.tier_id
    WHERE cm.user_id = v_uid
      AND cm.status = 'active'
      AND (cm.expires_at IS NULL OR cm.expires_at > now())
      AND c.is_active = TRUE
      AND c.deleted_at IS NULL
      AND b.is_active = TRUE
      AND b.is_implemented = TRUE
      AND b.benefit_type IN ('court_discount_percent', 'court_discount_fixed')
      AND (b.tier_id IS NULL OR b.tier_id = cm.tier_id)
    ORDER BY computed_discount DESC, b.created_at ASC
    LIMIT 1;

    IF NOT FOUND OR COALESCE(v_best.computed_discount, 0) <= 0 THEN
        RETURN jsonb_build_object(
            'eligible', false,
            'preview_only', true,
            'live_deduction_enabled', false,
            'base_amount', v_base,
            'discount_amount', 0.00,
            'preview_final_amount', v_base,
            'reason', 'No active club court discount applies at this venue.'
        );
    END IF;

    v_best_discount := LEAST(v_base, GREATEST(0, v_best.computed_discount));

    RETURN jsonb_build_object(
        'eligible', true,
        'preview_only', true,
        'live_deduction_enabled', false,
        'club_id', v_best.club_id,
        'club_name', v_best.club_name,
        'tier_name', v_best.tier_name,
        'benefit_id', v_best.benefit_id,
        'benefit_title', v_best.benefit_title,
        'benefit_type', v_best.benefit_type,
        'base_amount', v_base,
        'discount_amount', v_best_discount,
        'preview_final_amount', GREATEST(0, v_base - v_best_discount)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.preview_booking_membership_benefit(UUID, UUID, NUMERIC) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.preview_booking_membership_benefit(UUID, UUID, NUMERIC) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.verify_ecosystem_qr_pass(
    p_facility_id UUID,
    p_qr_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean TEXT := trim(COALESCE(p_qr_token, ''));
    v_hash TEXT;
    v_prof public.player_profiles%ROWTYPE;
    v_mem RECORD;
BEGIN
    IF v_uid IS NULL OR NOT public.is_facility_staff(p_facility_id) THEN
        RAISE EXCEPTION 'Unauthorized: facility staff access required to verify QR passes.';
    END IF;

    v_hash := encode(digest(v_clean, 'sha256'), 'hex');

    IF v_clean LIKE 'LCPID_%' THEN
        SELECT * INTO v_prof FROM public.player_profiles WHERE identity_qr_token_hash = v_hash;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('valid', false, 'qr_type', 'player_identity', 'error', 'Unrecognized player identity pass.');
        END IF;
        RETURN jsonb_build_object(
            'valid', true,
            'qr_type', 'player_identity',
            'user_id', v_prof.user_id,
            'display_name', v_prof.display_name,
            'username', v_prof.username,
            'city', v_prof.city
        );
    ELSIF v_clean LIKE 'LCMEM_%' THEN
        SELECT cm.*, c.name AS club_name, c.is_active AS club_is_active, c.deleted_at AS club_deleted_at,
               t.name AS tier_name, pp.display_name AS member_name
        INTO v_mem
        FROM public.club_memberships cm
        JOIN public.clubs c ON c.id = cm.club_id
        JOIN public.club_facilities cf ON cf.club_id = c.id AND cf.facility_id = p_facility_id
        LEFT JOIN public.club_membership_tiers t ON t.id = cm.tier_id
        LEFT JOIN public.player_profiles pp ON pp.user_id = cm.user_id
        WHERE cm.membership_qr_token_hash = v_hash;

        IF NOT FOUND THEN
            RETURN jsonb_build_object('valid', false, 'qr_type', 'club_membership', 'error', 'Membership pass is not valid for this facility.');
        END IF;

        IF v_mem.club_deleted_at IS NOT NULL OR NOT v_mem.club_is_active THEN
            RETURN jsonb_build_object(
                'valid', false,
                'qr_type', 'club_membership',
                'membership_id', v_mem.id,
                'membership_code', v_mem.membership_code,
                'status', v_mem.status,
                'club_name', v_mem.club_name,
                'error', 'This club is currently inactive or archived.'
            );
        END IF;

        RETURN jsonb_build_object(
            'valid', (v_mem.status = 'active' AND (v_mem.expires_at IS NULL OR v_mem.expires_at > now())),
            'qr_type', 'club_membership',
            'membership_id', v_mem.id,
            'membership_code', v_mem.membership_code,
            'status', v_mem.status,
            'club_name', v_mem.club_name,
            'tier_name', v_mem.tier_name,
            'member_name', COALESCE(v_mem.member_name, 'Club Member'),
            'expires_at', v_mem.expires_at
        );
    END IF;

    RETURN jsonb_build_object('valid', false, 'qr_type', 'unknown', 'error', 'Unsupported QR credential prefix.');
END;
$$;

REVOKE ALL ON FUNCTION public.verify_ecosystem_qr_pass(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_ecosystem_qr_pass(UUID, TEXT) TO authenticated;

-- ==============================================================================
-- 8. Enforce Active Non-Archived Club Checks in Open Play Eligibility & Config
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.verify_open_play_entry_eligibility(
    p_session_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session public.open_play_sessions%ROWTYPE;
    v_club public.clubs%ROWTYPE;
    v_user_skill TEXT;
    v_rank_user INT;
    v_rank_min INT;
    v_rank_max INT;
    v_tier_id UUID;
BEGIN
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'Open Play session not found.');
    END IF;

    IF v_session.access_scope IN ('members_only', 'tier_restricted') AND v_session.club_id IS NOT NULL THEN
        SELECT * INTO v_club FROM public.clubs WHERE id = v_session.club_id;
        IF NOT FOUND OR v_club.deleted_at IS NOT NULL OR NOT v_club.is_active THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'The host club for this Open Play session is currently inactive or archived.');
        END IF;

        IF p_user_id IS NULL THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Club membership required to join this session.');
        END IF;

        SELECT cm.tier_id INTO v_tier_id
        FROM public.club_memberships cm
        WHERE cm.club_id = v_session.club_id
          AND cm.user_id = p_user_id
          AND cm.status = 'active'
          AND (cm.expires_at IS NULL OR cm.expires_at > now())
        LIMIT 1;

        IF NOT FOUND THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'This Open Play session is restricted to active club members.');
        END IF;

        IF v_session.access_scope = 'tier_restricted'
           AND v_session.allowed_tier_ids IS NOT NULL
           AND array_length(v_session.allowed_tier_ids, 1) > 0
           AND (v_tier_id IS NULL OR NOT (v_tier_id = ANY(v_session.allowed_tier_ids))) THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Your membership tier does not qualify for this Open Play session.');
        END IF;
    END IF;

    IF v_session.min_skill_level IS NOT NULL OR v_session.max_skill_level IS NOT NULL THEN
        IF p_user_id IS NULL THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Player profile skill level is required for this session.');
        END IF;

        SELECT ps.self_skill_level INTO v_user_skill
        FROM public.player_sports ps
        WHERE ps.user_id = p_user_id
          AND lower(trim(ps.sport_type)) = lower(trim(v_session.sport_type))
        LIMIT 1;

        IF v_user_skill IS NULL THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Add ' || v_session.sport_type || ' to your player profile to verify skill eligibility.');
        END IF;

        v_rank_user := CASE v_user_skill WHEN 'beginner' THEN 1 WHEN 'intermediate' THEN 2 WHEN 'advanced' THEN 3 WHEN 'competitive' THEN 4 ELSE 0 END;
        v_rank_min := CASE v_session.min_skill_level WHEN 'beginner' THEN 1 WHEN 'intermediate' THEN 2 WHEN 'advanced' THEN 3 WHEN 'competitive' THEN 4 ELSE 1 END;
        v_rank_max := CASE v_session.max_skill_level WHEN 'beginner' THEN 1 WHEN 'intermediate' THEN 2 WHEN 'advanced' THEN 3 WHEN 'competitive' THEN 4 ELSE 4 END;

        IF v_rank_user < v_rank_min OR v_rank_user > v_rank_max THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Your listed skill level falls outside this session''s skill range.');
        END IF;
    END IF;

    RETURN jsonb_build_object('eligible', true, 'reason', NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.verify_open_play_entry_eligibility(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_open_play_entry_eligibility(UUID, UUID) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.configure_open_play_session_access(
    p_session_id UUID,
    p_access_scope TEXT DEFAULT 'public',
    p_club_id UUID DEFAULT NULL,
    p_allowed_tier_ids UUID[] DEFAULT NULL,
    p_min_skill_level TEXT DEFAULT NULL,
    p_max_skill_level TEXT DEFAULT NULL,
    p_auto_matchmaking_enabled BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session public.open_play_sessions%ROWTYPE;
    v_clean_scope TEXT := COALESCE(NULLIF(trim(p_access_scope), ''), 'public');
    v_tier_id UUID;
BEGIN
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND OR NOT public.is_facility_staff(v_session.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or Open Play session not found.';
    END IF;

    IF v_clean_scope NOT IN ('public', 'members_only', 'tier_restricted') THEN
        RAISE EXCEPTION 'Invalid Open Play access_scope.';
    END IF;

    IF v_clean_scope IN ('members_only', 'tier_restricted') AND p_club_id IS NULL THEN
        RAISE EXCEPTION 'Select a club assigned to this facility when restricting Open Play access.';
    END IF;

    IF p_club_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.club_facilities cf
            JOIN public.clubs c ON c.id = cf.club_id
            WHERE cf.club_id = p_club_id
              AND cf.facility_id = v_session.facility_id
              AND c.deleted_at IS NULL
        ) THEN
            RAISE EXCEPTION 'Selected club is archived or not assigned to this facility.';
        END IF;
    END IF;

    IF p_allowed_tier_ids IS NOT NULL AND array_length(p_allowed_tier_ids, 1) > 0 THEN
        IF p_club_id IS NULL THEN
            RAISE EXCEPTION 'Club is required when restricting by membership tier.';
        END IF;
        FOREACH v_tier_id IN ARRAY p_allowed_tier_ids LOOP
            IF NOT EXISTS (
                SELECT 1 FROM public.club_membership_tiers t
                WHERE t.id = v_tier_id AND t.club_id = p_club_id
            ) THEN
                RAISE EXCEPTION 'All allowed tiers must belong to the selected club.';
            END IF;
        END LOOP;
    END IF;

    UPDATE public.open_play_sessions
    SET access_scope = v_clean_scope,
        club_id = CASE WHEN v_clean_scope = 'public' THEN NULL ELSE p_club_id END,
        allowed_tier_ids = CASE WHEN v_clean_scope = 'tier_restricted' THEN p_allowed_tier_ids ELSE NULL END,
        min_skill_level = NULLIF(trim(COALESCE(p_min_skill_level, '')), ''),
        max_skill_level = NULLIF(trim(COALESCE(p_max_skill_level, '')), ''),
        auto_matchmaking_enabled = COALESCE(p_auto_matchmaking_enabled, TRUE),
        updated_at = now()
    WHERE id = v_session.id;

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.configure_open_play_session_access(UUID, TEXT, UUID, UUID[], TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.configure_open_play_session_access(UUID, TEXT, UUID, UUID[], TEXT, TEXT, BOOLEAN) TO authenticated;

COMMIT;
