-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 012_clubs_memberships_tiers_benefits_and_announcements.sql
-- Stage B, C & E: Facility-Managed Clubs, Custom Tiers, Membership Requests,
--                 Entitlements/Perks, Booking Discount Preview, Announcements,
--                 Scoped Club Officers & Immutable Club Audit Log
--
-- SAFETY:
--   - Forward-only, additive, and idempotent.
--   - Scopes every club strictly to authorized same-org facilities via
--     composite foreign keys.
--   - Zero live online recurring membership billing.
--   - Booking benefit preview is strictly read-only (never alters payments/ledger).
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 1. Clubs & Facility Assignments (Same-Org Constraint Enforced)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.clubs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 100),
    slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 2 AND 100),
    description TEXT NULL CHECK (description IS NULL OR char_length(description) <= 1000),
    logo_path TEXT NULL,
    cover_path TEXT NULL,
    visibility TEXT NOT NULL DEFAULT 'public'
        CHECK (visibility IN ('public', 'private', 'invite_only')),
    join_policy TEXT NOT NULL DEFAULT 'approval_required'
        CHECK (join_policy IN ('open', 'approval_required', 'invite_only')),
    sport_focus TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    city TEXT NULL CHECK (city IS NULL OR char_length(trim(city)) <= 80),
    province TEXT NULL CHECK (province IS NULL OR char_length(trim(province)) <= 80),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_demo BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_club_id_org UNIQUE (id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_clubs_org ON public.clubs (organization_id, is_active);
CREATE INDEX IF NOT EXISTS idx_clubs_public_discovery ON public.clubs (visibility, is_active, is_demo);

DROP TRIGGER IF EXISTS tr_clubs_updated_at ON public.clubs;
CREATE TRIGGER tr_clubs_updated_at
    BEFORE UPDATE ON public.clubs
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.club_facilities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_club_facility UNIQUE (club_id, facility_id),
    CONSTRAINT fk_cf_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_cf_facility_org FOREIGN KEY (facility_id, organization_id)
        REFERENCES public.facilities(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_club_facilities_facility ON public.club_facilities (facility_id);

-- ==============================================================================
-- 2. Scoped Club Officers & Audit Trail
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.club_officers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('club_admin', 'membership_officer', 'event_organizer', 'club_moderator')),
    granted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_club_officer UNIQUE (club_id, user_id),
    CONSTRAINT fk_co_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE
);

DROP TRIGGER IF EXISTS tr_club_officers_updated_at ON public.club_officers;
CREATE TRIGGER tr_club_officers_updated_at
    BEFORE UPDATE ON public.club_officers
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.club_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    target_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    summary TEXT NOT NULL CHECK (char_length(trim(summary)) BETWEEN 2 AND 300),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_club_audit_club_created ON public.club_audit_events (club_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_club_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Club audit events are append-only and strictly immutable.';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_club_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_prevent_club_audit_mutation ON public.club_audit_events;
CREATE TRIGGER tr_prevent_club_audit_mutation
    BEFORE UPDATE OR DELETE ON public.club_audit_events
    FOR EACH ROW EXECUTE FUNCTION public.prevent_club_audit_mutation();

-- ==============================================================================
-- 3. Membership Tiers, Benefits, Merchandise Redemptions, Requests & Memberships
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.club_membership_tiers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
    description TEXT NULL CHECK (description IS NULL OR char_length(description) <= 400),
    display_price_label TEXT NULL CHECK (display_price_label IS NULL OR char_length(display_price_label) <= 60),
    duration_days INT NULL CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 3650),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    display_order INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_club_tier_id_club UNIQUE (id, club_id),
    CONSTRAINT fk_cmt_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE
);

DROP TRIGGER IF EXISTS tr_club_membership_tiers_updated_at ON public.club_membership_tiers;
CREATE TRIGGER tr_club_membership_tiers_updated_at
    BEFORE UPDATE ON public.club_membership_tiers
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.club_membership_benefits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    tier_id UUID NULL,
    benefit_type TEXT NOT NULL CHECK (benefit_type IN (
        'court_discount_percent',
        'court_discount_fixed',
        'merchandise_entitlement',
        'custom_perk',
        'guest_pass',
        'hour_allowance'
    )),
    title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 100),
    description TEXT NULL CHECK (description IS NULL OR char_length(description) <= 400),
    discount_percent NUMERIC(5, 2) NULL CHECK (discount_percent IS NULL OR (discount_percent > 0 AND discount_percent <= 100)),
    discount_fixed_php NUMERIC(10, 2) NULL CHECK (discount_fixed_php IS NULL OR discount_fixed_php > 0),
    allowance_quantity INT NULL CHECK (allowance_quantity IS NULL OR allowance_quantity >= 1),
    merchandise_item_name TEXT NULL CHECK (merchandise_item_name IS NULL OR char_length(trim(merchandise_item_name)) <= 120),
    is_implemented BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_cmb_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_cmb_tier_club FOREIGN KEY (tier_id, club_id)
        REFERENCES public.club_membership_tiers(id, club_id) ON DELETE CASCADE,
    CONSTRAINT chk_cmb_implemented_types CHECK (
        (benefit_type IN ('guest_pass', 'hour_allowance') AND is_implemented = FALSE)
        OR (benefit_type IN ('court_discount_percent', 'court_discount_fixed', 'merchandise_entitlement', 'custom_perk'))
    )
);

DROP TRIGGER IF EXISTS tr_club_membership_benefits_updated_at ON public.club_membership_benefits;
CREATE TRIGGER tr_club_membership_benefits_updated_at
    BEFORE UPDATE ON public.club_membership_benefits
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.club_membership_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    requested_tier_id UUID NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn', 'expired')),
    player_note TEXT NULL CHECK (player_note IS NULL OR char_length(player_note) <= 400),
    review_note TEXT NULL CHECK (review_note IS NULL OR char_length(review_note) <= 400),
    reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_cmr_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_cmr_tier_club FOREIGN KEY (requested_tier_id, club_id)
        REFERENCES public.club_membership_tiers(id, club_id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_club_one_pending_request_per_user
    ON public.club_membership_requests (club_id, user_id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_club_requests_club_status
    ON public.club_membership_requests (club_id, status, created_at DESC);

DROP TRIGGER IF EXISTS tr_club_membership_requests_updated_at ON public.club_membership_requests;
CREATE TRIGGER tr_club_membership_requests_updated_at
    BEFORE UPDATE ON public.club_membership_requests
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.club_memberships (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    tier_id UUID NULL,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'pending_activation', 'suspended', 'expired', 'cancelled')),
    membership_code TEXT NOT NULL UNIQUE CHECK (char_length(trim(membership_code)) BETWEEN 6 AND 28),
    membership_qr_token_hash VARCHAR(64) NULL UNIQUE
        CHECK (membership_qr_token_hash IS NULL OR membership_qr_token_hash ~ '^[0-9a-f]{64}$'),
    membership_qr_token TEXT NULL UNIQUE
        CHECK (membership_qr_token IS NULL OR membership_qr_token ~ '^LCMEM_[A-Za-z0-9_-]{32,128}$'),
    started_at TIMESTAMPTZ NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NULL,
    activated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    notes TEXT NULL CHECK (notes IS NULL OR char_length(notes) <= 400),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_cm_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_cm_tier_club FOREIGN KEY (tier_id, club_id)
        REFERENCES public.club_membership_tiers(id, club_id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_club_one_active_membership_per_user
    ON public.club_memberships (club_id, user_id)
    WHERE status IN ('active', 'pending_activation');

CREATE INDEX IF NOT EXISTS idx_club_memberships_user_status
    ON public.club_memberships (user_id, status);

DROP TRIGGER IF EXISTS tr_club_memberships_updated_at ON public.club_memberships;
CREATE TRIGGER tr_club_memberships_updated_at
    BEFORE UPDATE ON public.club_memberships
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.club_benefit_redemptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    benefit_id UUID NOT NULL REFERENCES public.club_membership_benefits(id) ON DELETE CASCADE,
    membership_id UUID NOT NULL REFERENCES public.club_memberships(id) ON DELETE CASCADE,
    club_id UUID NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    redeemed_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    quantity INT NOT NULL DEFAULT 1 CHECK (quantity >= 1),
    notes TEXT NULL CHECK (notes IS NULL OR char_length(notes) <= 300),
    redeemed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_club_benefit_redemptions_lookup
    ON public.club_benefit_redemptions (benefit_id, membership_id);

CREATE TABLE IF NOT EXISTS public.club_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    tier_id UUID NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    max_uses INT NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 500),
    uses_count INT NOT NULL DEFAULT 0 CHECK (uses_count >= 0 AND uses_count <= max_uses),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exhausted', 'revoked', 'expired')),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '14 days'),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_ci_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_ci_tier_club FOREIGN KEY (tier_id, club_id)
        REFERENCES public.club_membership_tiers(id, club_id) ON DELETE SET NULL
);

-- ==============================================================================
-- 4. Club Announcements & Club Events
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.club_announcements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 140),
    body TEXT NOT NULL CHECK (char_length(trim(body)) BETWEEN 2 AND 2000),
    visibility TEXT NOT NULL DEFAULT 'members' CHECK (visibility IN ('public', 'members', 'tier')),
    target_tier_id UUID NULL,
    is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
    published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_ca_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_ca_tier_club FOREIGN KEY (target_tier_id, club_id)
        REFERENCES public.club_membership_tiers(id, club_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.club_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    club_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 140),
    description TEXT NULL CHECK (description IS NULL OR char_length(description) <= 1000),
    sport_type TEXT NULL CHECK (sport_type IS NULL OR char_length(trim(sport_type)) <= 40),
    location_label TEXT NULL CHECK (location_label IS NULL OR char_length(trim(location_label)) <= 140),
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NULL,
    visibility TEXT NOT NULL DEFAULT 'members' CHECK (visibility IN ('public', 'members', 'tier')),
    target_tier_id UUID NULL,
    linked_open_play_session_id UUID NULL REFERENCES public.open_play_sessions(id) ON DELETE SET NULL,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_ce_club_org FOREIGN KEY (club_id, organization_id)
        REFERENCES public.clubs(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_ce_tier_club FOREIGN KEY (target_tier_id, club_id)
        REFERENCES public.club_membership_tiers(id, club_id) ON DELETE SET NULL
);

-- ==============================================================================
-- 5. RLS & Strict Least-Privilege ACLs
-- ==============================================================================

ALTER TABLE public.clubs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_officers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_membership_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_membership_benefits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_benefit_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_membership_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.clubs, public.club_facilities, public.club_officers,
    public.club_audit_events, public.club_membership_tiers,
    public.club_membership_benefits, public.club_benefit_redemptions,
    public.club_membership_requests, public.club_memberships,
    public.club_invitations, public.club_announcements, public.club_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.clubs, public.club_facilities, public.club_membership_tiers,
    public.club_membership_benefits, public.club_membership_requests,
    public.club_memberships, public.club_announcements, public.club_events,
    public.club_officers, public.club_audit_events
TO authenticated;

GRANT ALL ON public.clubs, public.club_facilities, public.club_officers,
    public.club_audit_events, public.club_membership_tiers,
    public.club_membership_benefits, public.club_benefit_redemptions,
    public.club_membership_requests, public.club_memberships,
    public.club_invitations, public.club_announcements, public.club_events
TO service_role;

-- Permission helper checking Org Owner/Admin OR scoped Club Officer
CREATE OR REPLACE FUNCTION public.has_club_permission(
    p_club_id UUID,
    p_allowed_club_roles TEXT[] DEFAULT ARRAY['club_admin']::TEXT[]
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_org_id UUID;
BEGIN
    IF v_uid IS NULL OR p_club_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT organization_id INTO v_org_id FROM public.clubs WHERE id = p_club_id;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.organization_members om
        WHERE om.organization_id = v_org_id
          AND om.user_id = v_uid
          AND om.role IN ('owner', 'admin')
    ) THEN
        RETURN TRUE;
    END IF;

    RETURN EXISTS (
        SELECT 1 FROM public.club_officers co
        WHERE co.club_id = p_club_id
          AND co.user_id = v_uid
          AND co.role = ANY(p_allowed_club_roles)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.has_club_permission(UUID, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_club_permission(UUID, TEXT[]) TO authenticated, service_role;

DROP POLICY IF EXISTS clubs_select_visible ON public.clubs;
CREATE POLICY clubs_select_visible ON public.clubs
    FOR SELECT TO authenticated
    USING (
        (visibility = 'public' AND is_active = TRUE AND is_demo = FALSE)
        OR public.has_club_permission(public.clubs.id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (
            SELECT 1 FROM public.club_memberships cm
            WHERE cm.club_id = public.clubs.id AND cm.user_id = auth.uid() AND cm.status IN ('active', 'pending_activation')
        )
    );

DROP POLICY IF EXISTS club_facilities_select ON public.club_facilities;
CREATE POLICY club_facilities_select ON public.club_facilities
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_facilities.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = public.club_facilities.club_id AND c.visibility = 'public' AND c.is_active = TRUE)
    );

DROP POLICY IF EXISTS club_tiers_select ON public.club_membership_tiers;
CREATE POLICY club_tiers_select ON public.club_membership_tiers
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_membership_tiers.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = public.club_membership_tiers.club_id AND c.visibility = 'public' AND c.is_active = TRUE)
        OR EXISTS (SELECT 1 FROM public.club_memberships cm WHERE cm.club_id = public.club_membership_tiers.club_id AND cm.user_id = auth.uid())
    );

DROP POLICY IF EXISTS club_benefits_select ON public.club_membership_benefits;
CREATE POLICY club_benefits_select ON public.club_membership_benefits
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_membership_benefits.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = public.club_membership_benefits.club_id AND c.visibility = 'public' AND c.is_active = TRUE)
        OR EXISTS (SELECT 1 FROM public.club_memberships cm WHERE cm.club_id = public.club_membership_benefits.club_id AND cm.user_id = auth.uid())
    );

DROP POLICY IF EXISTS club_requests_select_own_or_officer ON public.club_membership_requests;
CREATE POLICY club_requests_select_own_or_officer ON public.club_membership_requests
    FOR SELECT TO authenticated
    USING (
        user_id = auth.uid()
        OR public.has_club_permission(public.club_membership_requests.club_id, ARRAY['club_admin','membership_officer'])
    );

DROP POLICY IF EXISTS club_memberships_select_own_or_officer ON public.club_memberships;
CREATE POLICY club_memberships_select_own_or_officer ON public.club_memberships
    FOR SELECT TO authenticated
    USING (
        user_id = auth.uid()
        OR public.has_club_permission(public.club_memberships.club_id, ARRAY['club_admin','membership_officer'])
    );

DROP POLICY IF EXISTS club_officers_select ON public.club_officers;
CREATE POLICY club_officers_select ON public.club_officers
    FOR SELECT TO authenticated
    USING (
        user_id = auth.uid()
        OR public.has_club_permission(public.club_officers.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
    );

DROP POLICY IF EXISTS club_audit_select_officer ON public.club_audit_events;
CREATE POLICY club_audit_select_officer ON public.club_audit_events
    FOR SELECT TO authenticated
    USING (public.has_club_permission(public.club_audit_events.club_id, ARRAY['club_admin','membership_officer']));

DROP POLICY IF EXISTS club_announcements_select ON public.club_announcements;
CREATE POLICY club_announcements_select ON public.club_announcements
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_announcements.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR visibility = 'public'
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
    );

DROP POLICY IF EXISTS club_events_select ON public.club_events;
CREATE POLICY club_events_select ON public.club_events
    FOR SELECT TO authenticated
    USING (
        public.has_club_permission(public.club_events.club_id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator'])
        OR visibility = 'public'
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
    );

-- ==============================================================================
-- 6. Upgrade get_my_account_capabilities() to Reflect Club Roles & Memberships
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
    WHERE co.user_id = v_uid AND c.is_active = TRUE;

    SELECT COUNT(*)::INT
    INTO v_active_memberships_cnt
    FROM public.club_memberships cm
    WHERE cm.user_id = v_uid
      AND cm.status = 'active'
      AND (cm.expires_at IS NULL OR cm.expires_at > now());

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

-- ==============================================================================
-- 7. Club Management RPCs (Org Owner/Admin + Scoped Officers)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.create_club(
    p_organization_id UUID,
    p_name TEXT,
    p_slug TEXT,
    p_description TEXT DEFAULT NULL,
    p_visibility TEXT DEFAULT 'public',
    p_join_policy TEXT DEFAULT 'approval_required',
    p_sport_focus TEXT[] DEFAULT ARRAY[]::TEXT[],
    p_city TEXT DEFAULT NULL,
    p_province TEXT DEFAULT NULL,
    p_facility_ids UUID[] DEFAULT ARRAY[]::UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_slug TEXT := lower(trim(COALESCE(p_slug, '')));
    v_club public.clubs%ROWTYPE;
    v_org_is_demo BOOLEAN := FALSE;
    v_fid UUID;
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

    SELECT is_demo INTO v_org_is_demo FROM public.organizations WHERE id = p_organization_id;

    INSERT INTO public.clubs (
        organization_id, name, slug, description, visibility, join_policy,
        sport_focus, city, province, is_demo, created_by
    ) VALUES (
        p_organization_id,
        trim(p_name),
        v_clean_slug,
        NULLIF(trim(COALESCE(p_description, '')), ''),
        COALESCE(p_visibility, 'public'),
        COALESCE(p_join_policy, 'approval_required'),
        COALESCE(p_sport_focus, ARRAY[]::TEXT[]),
        NULLIF(trim(COALESCE(p_city, '')), ''),
        NULLIF(trim(COALESCE(p_province, '')), ''),
        COALESCE(v_org_is_demo, FALSE),
        v_uid
    )
    RETURNING * INTO v_club;

    IF p_facility_ids IS NOT NULL THEN
        FOREACH v_fid IN ARRAY p_facility_ids LOOP
            IF NOT EXISTS (
                SELECT 1 FROM public.facilities
                WHERE id = v_fid AND organization_id = p_organization_id
            ) THEN
                RAISE EXCEPTION 'Cross-tenant facility assignment rejected.';
            END IF;
            INSERT INTO public.club_facilities (club_id, organization_id, facility_id)
            VALUES (v_club.id, p_organization_id, v_fid)
            ON CONFLICT (club_id, facility_id) DO NOTHING;
        END LOOP;
    END IF;

    INSERT INTO public.club_audit_events (club_id, organization_id, event_type, actor_user_id, summary, metadata)
    VALUES (
        v_club.id, p_organization_id, 'club_created', v_uid,
        'Created club ' || v_club.name,
        jsonb_build_object('visibility', v_club.visibility, 'join_policy', v_club.join_policy)
    );

    RETURN jsonb_build_object('success', true, 'club_id', v_club.id, 'slug', v_club.slug);
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'A club with that slug already exists.';
END;
$$;

REVOKE ALL ON FUNCTION public.create_club(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_club(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, UUID[]) TO authenticated;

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

-- Atomic merchandise/custom entitlement redemption with allowance lock check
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

-- ==============================================================================
-- 8. Membership Request, Approval, Status Lifecycle & Showcase RPCs
-- ==============================================================================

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
    IF NOT FOUND OR NOT v_club.is_active OR v_club.is_demo THEN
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

CREATE OR REPLACE FUNCTION public.withdraw_club_membership_request(p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_req public.club_membership_requests%ROWTYPE;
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

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.withdraw_club_membership_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_club_membership_request(UUID) TO authenticated;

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
BEGIN
    SELECT * INTO v_mem FROM public.club_memberships WHERE id = p_membership_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Membership not found.';
    END IF;

    IF NOT public.has_club_permission(v_mem.club_id, ARRAY['club_admin', 'membership_officer']) THEN
        RAISE EXCEPTION 'Permission denied.';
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

-- Public directory & showcase RPCs (strictly excludes private clubs and PII)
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
        'facility_ids', COALESCE((SELECT array_agg(cf.facility_id) FROM public.club_facilities cf WHERE cf.club_id = c.id), ARRAY[]::UUID[]),
        'facility_names', COALESCE((SELECT array_agg(f.name ORDER BY f.name) FROM public.club_facilities cf JOIN public.facilities f ON f.id = cf.facility_id WHERE cf.club_id = c.id), ARRAY[]::TEXT[]),
        'active_member_count', (SELECT COUNT(*)::INT FROM public.club_memberships cm WHERE cm.club_id = c.id AND cm.status = 'active' AND (cm.expires_at IS NULL OR cm.expires_at > now()))
    ) ORDER BY c.name ASC), '[]'::jsonb)
    FROM public.clubs c
    WHERE c.visibility = 'public'
      AND c.is_active = TRUE
      AND c.is_demo = FALSE
      AND (NULLIF(trim(COALESCE(p_city, '')), '') IS NULL OR lower(COALESCE(c.city, '')) LIKE '%' || lower(trim(p_city)) || '%')
      AND (NULLIF(trim(COALESCE(p_sport, '')), '') IS NULL OR p_sport = ANY(c.sport_focus));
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
    SELECT * INTO v_club FROM public.clubs WHERE slug = lower(trim(COALESCE(p_slug, ''))) AND is_active = TRUE AND is_demo = FALSE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT TRUE, cm.tier_id INTO v_is_member, v_member_tier_id
        FROM public.club_memberships cm
        WHERE cm.club_id = v_club.id AND cm.user_id = v_uid AND cm.status = 'active'
          AND (cm.expires_at IS NULL OR cm.expires_at > now())
        LIMIT 1;
        v_is_member := COALESCE(v_is_member, FALSE);
    END IF;

    IF v_club.visibility != 'public' AND NOT v_is_member AND NOT public.has_club_permission(v_club.id, ARRAY['club_admin','membership_officer','event_organizer','club_moderator']) THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
        'club', jsonb_build_object(
            'id', v_club.id,
            'organization_id', v_club.organization_id,
            'name', v_club.name,
            'slug', v_club.slug,
            'description', v_club.description,
            'visibility', v_club.visibility,
            'join_policy', v_club.join_policy,
            'sport_focus', v_club.sport_focus,
            'city', v_club.city,
            'province', v_club.province,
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
                'id', r.id, 'club_id', r.club_id, 'club_name', c.name, 'user_id', r.user_id,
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

CREATE OR REPLACE FUNCTION public.get_org_clubs_snapshot(p_organization_id UUID)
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

    RETURN jsonb_build_object(
        'clubs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', c.id, 'organization_id', c.organization_id, 'name', c.name, 'slug', c.slug,
                'description', c.description, 'visibility', c.visibility, 'join_policy', c.join_policy,
                'sport_focus', c.sport_focus, 'city', c.city, 'province', c.province,
                'is_active', c.is_active, 'is_demo', c.is_demo,
                'facility_ids', COALESCE((SELECT array_agg(cf.facility_id) FROM public.club_facilities cf WHERE cf.club_id = c.id), ARRAY[]::UUID[]),
                'facility_names', COALESCE((SELECT array_agg(f.name ORDER BY f.name) FROM public.club_facilities cf JOIN public.facilities f ON f.id = cf.facility_id WHERE cf.club_id = c.id), ARRAY[]::TEXT[]),
                'active_member_count', (SELECT COUNT(*)::INT FROM public.club_memberships cm WHERE cm.club_id = c.id AND cm.status = 'active'),
                'pending_requests_count', CASE
                    WHEN v_is_org_admin OR public.has_club_permission(c.id, ARRAY['club_admin','membership_officer'])
                        THEN (SELECT COUNT(*)::INT FROM public.club_membership_requests r WHERE r.club_id = c.id AND r.status = 'pending')
                    ELSE 0
                END,
                'created_at', c.created_at
            ) ORDER BY c.created_at DESC)
            FROM public.clubs c
            WHERE c.organization_id = p_organization_id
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
            WHERE r.organization_id = p_organization_id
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
            WHERE cm.organization_id = p_organization_id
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
            WHERE t.organization_id = p_organization_id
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
            WHERE b.organization_id = p_organization_id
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
            WHERE co.organization_id = p_organization_id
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
            WHERE a.organization_id = p_organization_id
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
            WHERE e.organization_id = p_organization_id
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
            WHERE ae.organization_id = p_organization_id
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

-- ==============================================================================
-- 9. Safe, Non-Stackable Booking Discount Preview RPC & QR Identity Verifier
-- ==============================================================================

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

    -- Non-stackable: pick the single highest implemented active court discount benefit
    -- across active memberships belonging to a club assigned to p_facility_id.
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

-- Server-side QR credential verification for Player ID (LCPID_) & Club Membership (LCMEM_)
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
        SELECT cm.*, c.name AS club_name, t.name AS tier_name, pp.display_name AS member_name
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

-- Upgrade discover_players now that club_memberships exists so 'members_or_connections'
-- includes shared active club members as well as accepted player connections.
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
              OR EXISTS (
                  SELECT 1
                  FROM public.club_memberships cm_me
                  JOIN public.club_memberships cm_other ON cm_other.club_id = cm_me.club_id
                  WHERE cm_me.user_id = v_uid
                    AND cm_other.user_id = pp.user_id
                    AND cm_me.status = 'active'
                    AND cm_other.status = 'active'
                    AND (cm_me.expires_at IS NULL OR cm_me.expires_at > now())
                    AND (cm_other.expires_at IS NULL OR cm_other.expires_at > now())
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

COMMIT;
