-- ==============================================================================
-- LockaCourt (AratReserve) — Migration 016
-- Facility Public Landing Pages & Media Storage
-- ==============================================================================
-- Forward-only, additive, idempotent migration introducing:
--   1. public.facility_landing_pages (1:1 per facility, opt-in publishing)
--   2. Strict length, email, http(s) URL, and media-path validation
--   3. Trigger preventing publishing inactive or demo facilities
--   4. Hardened RLS: public reads only published active non-demo venues;
--      only facility owners/admins can read drafts & write landing content
--   5. Public storage bucket `facility-landing-media` with owner/admin-scoped
--      write policies (guarded cleanly for environments without storage schema)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.facility_landing_pages (
    facility_id UUID PRIMARY KEY REFERENCES public.facilities(id) ON DELETE CASCADE,
    is_published BOOLEAN NOT NULL DEFAULT false,
    headline TEXT CHECK (headline IS NULL OR (char_length(trim(headline)) <= 160 AND headline !~ '[<>]')),
    about TEXT CHECK (about IS NULL OR (char_length(about) <= 3000 AND about !~ '[<>]')),
    amenities TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(amenities) <= 25),
    logo_path TEXT CHECK (
        logo_path IS NULL OR (
            char_length(logo_path) <= 500
            AND position('..' IN logo_path) = 0
            AND logo_path ~ '^facilities/[0-9a-fA-F-]{36}/[A-Za-z0-9._-]+$'
        )
    ),
    cover_path TEXT CHECK (
        cover_path IS NULL OR (
            char_length(cover_path) <= 500
            AND position('..' IN cover_path) = 0
            AND cover_path ~ '^facilities/[0-9a-fA-F-]{36}/[A-Za-z0-9._-]+$'
        )
    ),
    gallery_paths TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(gallery_paths) <= 12),
    contact_phone TEXT CHECK (contact_phone IS NULL OR (char_length(trim(contact_phone)) <= 40 AND contact_phone !~ '[<>]')),
    contact_email TEXT CHECK (
        contact_email IS NULL OR (
            char_length(trim(contact_email)) <= 160
            AND trim(contact_email) ~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
        )
    ),
    facebook_url TEXT CHECK (
        facebook_url IS NULL OR (
            char_length(facebook_url) <= 500
            AND facebook_url ~* '^https?://[^\s<>"]+$'
        )
    ),
    instagram_url TEXT CHECK (
        instagram_url IS NULL OR (
            char_length(instagram_url) <= 500
            AND instagram_url ~* '^https?://[^\s<>"]+$'
        )
    ),
    google_maps_url TEXT CHECK (
        google_maps_url IS NULL OR (
            char_length(google_maps_url) <= 500
            AND google_maps_url ~* '^https?://[^\s<>"]+$'
        )
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.facility_landing_pages IS 'Opt-in public landing page content and media paths for active non-demo facilities.';

CREATE INDEX IF NOT EXISTS idx_facility_landing_pages_published
    ON public.facility_landing_pages (facility_id)
    WHERE is_published = true;

-- Validate media paths and publish eligibility before write
CREATE OR REPLACE FUNCTION public.validate_facility_landing_page_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_facility public.facilities%ROWTYPE;
    v_path TEXT;
    v_amenity TEXT;
BEGIN
    SELECT * INTO v_facility
    FROM public.facilities
    WHERE id = NEW.facility_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility not found for landing page.';
    END IF;

    IF v_facility.is_demo = true THEN
        RAISE EXCEPTION 'Demo facilities cannot have or publish public landing pages.';
    END IF;

    IF NEW.is_published = true AND v_facility.is_active = false THEN
        RAISE EXCEPTION 'Only active, non-demo facilities can publish a public landing page.';
    END IF;

    IF NEW.logo_path IS NOT NULL THEN
        IF split_part(NEW.logo_path, '/', 2)::uuid != NEW.facility_id THEN
            RAISE EXCEPTION 'logo_path must belong to the target facility.';
        END IF;
    END IF;

    IF NEW.cover_path IS NOT NULL THEN
        IF split_part(NEW.cover_path, '/', 2)::uuid != NEW.facility_id THEN
            RAISE EXCEPTION 'cover_path must belong to the target facility.';
        END IF;
    END IF;

    IF NEW.gallery_paths IS NOT NULL THEN
        FOREACH v_path IN ARRAY NEW.gallery_paths LOOP
            IF v_path IS NULL
               OR char_length(v_path) > 500
               OR position('..' IN v_path) > 0
               OR v_path !~ '^facilities/[0-9a-fA-F-]{36}/[A-Za-z0-9._-]+$'
               OR split_part(v_path, '/', 2)::uuid != NEW.facility_id THEN
                RAISE EXCEPTION 'Invalid gallery media path for target facility.';
            END IF;
        END LOOP;
    END IF;

    IF NEW.amenities IS NOT NULL THEN
        FOREACH v_amenity IN ARRAY NEW.amenities LOOP
            IF v_amenity IS NULL OR char_length(trim(v_amenity)) = 0 OR char_length(v_amenity) > 60 OR v_amenity ~ '[<>]' THEN
                RAISE EXCEPTION 'Invalid amenity label.';
            END IF;
        END LOOP;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_validate_facility_landing_page_write ON public.facility_landing_pages;
CREATE TRIGGER tr_validate_facility_landing_page_write
    BEFORE INSERT OR UPDATE ON public.facility_landing_pages
    FOR EACH ROW EXECUTE FUNCTION public.validate_facility_landing_page_write();

DROP TRIGGER IF EXISTS tr_facility_landing_pages_updated_at ON public.facility_landing_pages;
CREATE TRIGGER tr_facility_landing_pages_updated_at
    BEFORE UPDATE ON public.facility_landing_pages
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ==============================================================================
-- Row Level Security & Explicit Grants
-- ==============================================================================

ALTER TABLE public.facility_landing_pages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.facility_landing_pages FROM PUBLIC;
GRANT SELECT ON TABLE public.facility_landing_pages TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.facility_landing_pages TO authenticated;
GRANT ALL ON TABLE public.facility_landing_pages TO service_role;

DROP POLICY IF EXISTS public_can_view_published_facility_landing_pages ON public.facility_landing_pages;
CREATE POLICY public_can_view_published_facility_landing_pages
    ON public.facility_landing_pages
    FOR SELECT
    TO anon, authenticated
    USING (
        is_published = true
        AND EXISTS (
            SELECT 1
            FROM public.facilities f
            WHERE f.id = facility_landing_pages.facility_id
              AND f.is_active = true
              AND f.is_demo = false
        )
    );

DROP POLICY IF EXISTS facility_admins_can_view_landing_pages ON public.facility_landing_pages;
CREATE POLICY facility_admins_can_view_landing_pages
    ON public.facility_landing_pages
    FOR SELECT
    TO authenticated
    USING (public.is_facility_staff(facility_id, ARRAY['owner', 'admin']));

DROP POLICY IF EXISTS facility_admins_can_insert_landing_pages ON public.facility_landing_pages;
CREATE POLICY facility_admins_can_insert_landing_pages
    ON public.facility_landing_pages
    FOR INSERT
    TO authenticated
    WITH CHECK (public.is_facility_staff(facility_id, ARRAY['owner', 'admin']));

DROP POLICY IF EXISTS facility_admins_can_update_landing_pages ON public.facility_landing_pages;
CREATE POLICY facility_admins_can_update_landing_pages
    ON public.facility_landing_pages
    FOR UPDATE
    TO authenticated
    USING (public.is_facility_staff(facility_id, ARRAY['owner', 'admin']))
    WITH CHECK (public.is_facility_staff(facility_id, ARRAY['owner', 'admin']));

DROP POLICY IF EXISTS facility_admins_can_delete_landing_pages ON public.facility_landing_pages;
CREATE POLICY facility_admins_can_delete_landing_pages
    ON public.facility_landing_pages
    FOR DELETE
    TO authenticated
    USING (public.is_facility_staff(facility_id, ARRAY['owner', 'admin']));

-- ==============================================================================
-- Storage Media Helpers & Bucket (`facility-landing-media`)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.is_facility_landing_media_manageable(p_object_path TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_parts TEXT[];
    v_facility_id UUID;
    v_facility public.facilities%ROWTYPE;
BEGIN
    IF v_uid IS NULL OR p_object_path IS NULL OR position('..' IN p_object_path) > 0 THEN
        RETURN FALSE;
    END IF;

    v_parts := string_to_array(p_object_path, '/');
    IF array_length(v_parts, 1) != 3 OR v_parts[1] != 'facilities' THEN
        RETURN FALSE;
    END IF;

    IF NOT (v_parts[2] ~ '^[0-9a-fA-F-]{36}$' AND v_parts[3] ~ '^[A-Za-z0-9._-]+$') THEN
        RETURN FALSE;
    END IF;

    v_facility_id := v_parts[2]::uuid;

    SELECT * INTO v_facility
    FROM public.facilities
    WHERE id = v_facility_id;

    IF NOT FOUND OR v_facility.is_demo = true THEN
        RETURN FALSE;
    END IF;

    RETURN public.is_facility_staff(v_facility.id, ARRAY['owner', 'admin']);
END;
$$;

REVOKE ALL ON FUNCTION public.is_facility_landing_media_manageable(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_facility_landing_media_manageable(TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_facility_landing_media_readable(p_object_path TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_parts TEXT[];
    v_facility_id UUID;
    v_facility public.facilities%ROWTYPE;
BEGIN
    IF p_object_path IS NULL OR position('..' IN p_object_path) > 0 THEN
        RETURN FALSE;
    END IF;

    v_parts := string_to_array(p_object_path, '/');
    IF array_length(v_parts, 1) != 3 OR v_parts[1] != 'facilities' THEN
        RETURN FALSE;
    END IF;

    IF NOT (v_parts[2] ~ '^[0-9a-fA-F-]{36}$' AND v_parts[3] ~ '^[A-Za-z0-9._-]+$') THEN
        RETURN FALSE;
    END IF;

    v_facility_id := v_parts[2]::uuid;

    SELECT * INTO v_facility
    FROM public.facilities
    WHERE id = v_facility_id;

    IF NOT FOUND OR v_facility.is_demo = true THEN
        RETURN FALSE;
    END IF;

    IF v_facility.is_active = true AND EXISTS (
        SELECT 1
        FROM public.facility_landing_pages flp
        WHERE flp.facility_id = v_facility.id
          AND flp.is_published = true
    ) THEN
        RETURN TRUE;
    END IF;

    IF v_uid IS NULL THEN
        RETURN FALSE;
    END IF;

    RETURN public.is_facility_staff(v_facility.id, ARRAY['owner', 'admin']);
END;
$$;

REVOKE ALL ON FUNCTION public.is_facility_landing_media_readable(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_facility_landing_media_readable(TEXT) TO anon, authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'buckets'
    ) THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES (
            'facility-landing-media',
            'facility-landing-media',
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
        EXECUTE 'DROP POLICY IF EXISTS facility_landing_media_read_visible ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY facility_landing_media_read_visible
                ON storage.objects FOR SELECT TO anon, authenticated
                USING (
                    bucket_id = 'facility-landing-media'
                    AND public.is_facility_landing_media_readable(name)
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS facility_landing_media_insert_admin ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY facility_landing_media_insert_admin
                ON storage.objects FOR INSERT TO authenticated
                WITH CHECK (
                    bucket_id = 'facility-landing-media'
                    AND public.is_facility_landing_media_manageable(name)
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS facility_landing_media_update_admin ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY facility_landing_media_update_admin
                ON storage.objects FOR UPDATE TO authenticated
                USING (
                    bucket_id = 'facility-landing-media'
                    AND public.is_facility_landing_media_manageable(name)
                )
                WITH CHECK (
                    bucket_id = 'facility-landing-media'
                    AND public.is_facility_landing_media_manageable(name)
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS facility_landing_media_delete_admin ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY facility_landing_media_delete_admin
                ON storage.objects FOR DELETE TO authenticated
                USING (
                    bucket_id = 'facility-landing-media'
                    AND public.is_facility_landing_media_manageable(name)
                )
        $pol$;
    END IF;
END $$;
