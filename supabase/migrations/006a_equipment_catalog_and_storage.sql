-- ==============================================================================
-- LockaCourt (AratReserve) — Database Migration 006A
-- File: supabase/migrations/006a_equipment_catalog_and_storage.sql
-- Description: Stage 4.2 — Equipment Catalog, Court Eligibility, Append-Only
--   Inventory Audit, Owner/Admin Management RPCs & Image Storage Policies
--
-- SAFETY & NON-DESTRUCTIVE POLICY:
--   - Migrations 001 through 005G remain 100% untouched.
--   - Does NOT create reservation_equipment_items or reservation fulfillment
--     tables (deferred to 006B–006D).
--   - Does NOT alter financial ledger functions, payments, or reservations.
--   - Direct client INSERT/UPDATE/DELETE on catalog, eligibility, and audit
--     tables is revoked; all mutations run through validated SECURITY DEFINER RPCs.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. Equipment Catalog Table (Per-Organization & Per-Facility)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.facility_equipment_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
    description TEXT CHECK (description IS NULL OR char_length(description) <= 600),
    image_path TEXT CHECK (
        image_path IS NULL
        OR (
            char_length(trim(image_path)) BETWEEN 5 AND 500
            AND image_path !~ '\.\.'
            AND image_path !~ '//'
            AND image_path !~ '^/'
            AND image_path !~ '\\'
            AND image_path LIKE (organization_id::text || '/' || facility_id::text || '/%')
            AND image_path ~* '\.(jpg|jpeg|png|webp)$'
        )
    ),
    item_type TEXT NOT NULL CHECK (item_type IN ('rental', 'consumable')),
    pricing_mode TEXT NOT NULL CHECK (pricing_mode IN ('per_hour', 'per_booking', 'per_unit')),
    unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price > 0.00),
    currency TEXT NOT NULL DEFAULT 'PHP' CHECK (currency = 'PHP'),

    -- Physical inventory accounting (conserved invariant):
    -- total_quantity = usable_quantity + maintenance_quantity + lost_or_retired_quantity
    total_quantity INT NOT NULL DEFAULT 0 CHECK (total_quantity >= 0),
    usable_quantity INT NOT NULL DEFAULT 0 CHECK (usable_quantity >= 0),
    maintenance_quantity INT NOT NULL DEFAULT 0 CHECK (maintenance_quantity >= 0),
    lost_or_retired_quantity INT NOT NULL DEFAULT 0 CHECK (lost_or_retired_quantity >= 0),

    max_per_booking INT NOT NULL DEFAULT 10 CHECK (max_per_booking >= 1 AND max_per_booking <= 100),
    sport_types TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[] CHECK (cardinality(sport_types) <= 20),
    restrict_to_courts BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    display_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    CONSTRAINT chk_equipment_type_pricing_mode CHECK (
        (item_type = 'rental' AND pricing_mode IN ('per_hour', 'per_booking'))
        OR (item_type = 'consumable' AND pricing_mode = 'per_unit')
    ),
    CONSTRAINT chk_equipment_consumable_no_maintenance CHECK (
        item_type = 'rental' OR maintenance_quantity = 0
    ),
    CONSTRAINT chk_equipment_inventory_conservation CHECK (
        total_quantity = usable_quantity + maintenance_quantity + lost_or_retired_quantity
    ),
    CONSTRAINT fk_equipment_facility_org FOREIGN KEY (facility_id, organization_id)
        REFERENCES public.facilities(id, organization_id) ON DELETE RESTRICT,
    CONSTRAINT uq_equipment_id_fac_org UNIQUE (id, facility_id, organization_id),
    CONSTRAINT uq_equipment_id_facility UNIQUE (id, facility_id)
);

COMMENT ON TABLE public.facility_equipment_items IS 'Facility-owned catalog of reusable equipment rentals and consumable add-ons with conserved inventory counters.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_equipment_name_per_facility_active
    ON public.facility_equipment_items (facility_id, lower(trim(name)))
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_equipment_facility_active
    ON public.facility_equipment_items (facility_id, is_active, display_order);

CREATE INDEX IF NOT EXISTS idx_equipment_org_id
    ON public.facility_equipment_items (organization_id);

-- Prevent changing tenant ownership or item_type after creation
CREATE OR REPLACE FUNCTION public.prevent_equipment_immutable_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.id != OLD.id THEN
        RAISE EXCEPTION 'Equipment item ID cannot be modified.';
    END IF;

    IF NEW.organization_id != OLD.organization_id OR NEW.facility_id != OLD.facility_id THEN
        RAISE EXCEPTION 'Transferring an equipment item to a different organization or facility is strictly prohibited.';
    END IF;

    IF NEW.item_type != OLD.item_type THEN
        RAISE EXCEPTION 'Equipment item_type ("%") cannot be changed after creation.', OLD.item_type;
    END IF;

    IF NEW.created_at != OLD.created_at THEN
        RAISE EXCEPTION 'Equipment created_at timestamp is immutable.';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_prevent_equipment_immutable_changes ON public.facility_equipment_items;
CREATE TRIGGER tr_prevent_equipment_immutable_changes
    BEFORE UPDATE ON public.facility_equipment_items
    FOR EACH ROW EXECUTE FUNCTION public.prevent_equipment_immutable_changes();


-- ==============================================================================
-- 2. Court-Specific Equipment Eligibility (Tenant-Safe Composite FKs)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.court_equipment_eligibility (
    equipment_item_id UUID NOT NULL,
    court_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    PRIMARY KEY (equipment_item_id, court_id),
    CONSTRAINT fk_eligibility_equipment_fac_org FOREIGN KEY (equipment_item_id, facility_id, organization_id)
        REFERENCES public.facility_equipment_items(id, facility_id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_eligibility_court_facility FOREIGN KEY (court_id, facility_id)
        REFERENCES public.courts(id, facility_id) ON DELETE CASCADE,
    CONSTRAINT fk_eligibility_facility_org FOREIGN KEY (facility_id, organization_id)
        REFERENCES public.facilities(id, organization_id) ON DELETE RESTRICT
);

COMMENT ON TABLE public.court_equipment_eligibility IS 'Restricts specific equipment items to designated courts within the same facility.';

CREATE INDEX IF NOT EXISTS idx_court_equip_elig_court
    ON public.court_equipment_eligibility (court_id, facility_id);


-- ==============================================================================
-- 3. Append-Only Catalog Inventory Audit Log
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.equipment_inventory_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    equipment_item_id UUID NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'initial_stock',
        'stock_addition',
        'maintenance_in',
        'maintenance_out',
        'damaged_writeoff',
        'lost_writeoff',
        'retired',
        'reconciliation_adjustment'
    )),
    delta_usable INT NOT NULL,
    delta_maintenance INT NOT NULL DEFAULT 0,
    delta_lost_or_retired INT NOT NULL DEFAULT 0,
    delta_total INT NOT NULL,

    before_usable INT NOT NULL CHECK (before_usable >= 0),
    before_maintenance INT NOT NULL CHECK (before_maintenance >= 0),
    before_lost_or_retired INT NOT NULL CHECK (before_lost_or_retired >= 0),
    before_total INT NOT NULL CHECK (before_total >= 0),

    after_usable INT NOT NULL CHECK (after_usable >= 0),
    after_maintenance INT NOT NULL CHECK (after_maintenance >= 0),
    after_lost_or_retired INT NOT NULL CHECK (after_lost_or_retired >= 0),
    after_total INT NOT NULL CHECK (after_total >= 0),

    reason TEXT NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 300),
    actor_type TEXT NOT NULL DEFAULT 'staff_member' CHECK (actor_type IN ('staff_member', 'system_service')),
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_audit_actor_required CHECK (
        actor_type = 'system_service' OR actor_user_id IS NOT NULL
    ),
    CONSTRAINT chk_audit_before_conservation CHECK (
        before_total = before_usable + before_maintenance + before_lost_or_retired
    ),
    CONSTRAINT chk_audit_after_conservation CHECK (
        after_total = after_usable + after_maintenance + after_lost_or_retired
    ),
    CONSTRAINT chk_audit_delta_math CHECK (
        after_usable = before_usable + delta_usable
        AND after_maintenance = before_maintenance + delta_maintenance
        AND after_lost_or_retired = before_lost_or_retired + delta_lost_or_retired
        AND after_total = before_total + delta_total
        AND delta_total = delta_usable + delta_maintenance + delta_lost_or_retired
    ),
    CONSTRAINT fk_audit_equipment_fac_org FOREIGN KEY (equipment_item_id, facility_id, organization_id)
        REFERENCES public.facility_equipment_items(id, facility_id, organization_id) ON DELETE RESTRICT
);

COMMENT ON TABLE public.equipment_inventory_audit_events IS 'Append-only audit trail for all catalog-level physical inventory adjustments.';

CREATE INDEX IF NOT EXISTS idx_equip_inv_audit_item_created
    ON public.equipment_inventory_audit_events (equipment_item_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_equip_inv_audit_fac_created
    ON public.equipment_inventory_audit_events (facility_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_equipment_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Catalog inventory audit events are append-only and strictly immutable. Direct UPDATE or DELETE is prohibited.';
END;
$$;

DROP TRIGGER IF EXISTS tr_prevent_equipment_audit_mutation ON public.equipment_inventory_audit_events;
CREATE TRIGGER tr_prevent_equipment_audit_mutation
    BEFORE UPDATE OR DELETE ON public.equipment_inventory_audit_events
    FOR EACH ROW EXECUTE FUNCTION public.prevent_equipment_audit_mutation();


-- ==============================================================================
-- 4. Row-Level Security, Column Privacy View & Strict Table Grants
-- ==============================================================================

ALTER TABLE public.facility_equipment_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.court_equipment_eligibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipment_inventory_audit_events ENABLE ROW LEVEL SECURITY;

-- Revoke all direct writes from client roles; only SELECT is granted to authenticated staff
REVOKE ALL ON TABLE public.facility_equipment_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.court_equipment_eligibility FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.equipment_inventory_audit_events FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.facility_equipment_items TO authenticated;
GRANT SELECT ON public.court_equipment_eligibility TO authenticated;
GRANT SELECT ON public.equipment_inventory_audit_events TO authenticated;

GRANT ALL ON TABLE public.facility_equipment_items TO service_role;
GRANT ALL ON TABLE public.court_equipment_eligibility TO service_role;
GRANT ALL ON TABLE public.equipment_inventory_audit_events TO service_role;

-- Staff / Owner / Admin SELECT policies (strictly tenant-isolated)
DROP POLICY IF EXISTS "staff_can_view_facility_equipment" ON public.facility_equipment_items;
CREATE POLICY "staff_can_view_facility_equipment"
    ON public.facility_equipment_items
    FOR SELECT
    TO authenticated
    USING (public.is_facility_staff(facility_id, ARRAY['owner', 'admin', 'staff']));

DROP POLICY IF EXISTS "staff_can_view_court_eligibility" ON public.court_equipment_eligibility;
CREATE POLICY "staff_can_view_court_eligibility"
    ON public.court_equipment_eligibility
    FOR SELECT
    TO authenticated
    USING (public.is_facility_staff(facility_id, ARRAY['owner', 'admin', 'staff']));

DROP POLICY IF EXISTS "admins_can_view_equipment_inventory_audit" ON public.equipment_inventory_audit_events;
CREATE POLICY "admins_can_view_equipment_inventory_audit"
    ON public.equipment_inventory_audit_events
    FOR SELECT
    TO authenticated
    USING (public.is_facility_staff(facility_id, ARRAY['owner', 'admin']));

-- Column-private public catalog view: exposes ONLY safe active catalog fields.
-- Excludes total_quantity, maintenance_quantity, lost_or_retired_quantity,
-- organization_id, created_by, updated_by, and all audit internals.
CREATE OR REPLACE VIEW public.public_facility_equipment_catalog AS
SELECT
    e.id,
    e.facility_id,
    e.name,
    e.description,
    e.image_path,
    e.item_type,
    e.pricing_mode,
    e.unit_price,
    e.currency,
    e.max_per_booking,
    e.sport_types,
    e.restrict_to_courts,
    (e.usable_quantity > 0) AS has_available_stock,
    e.display_order,
    COALESCE(
        (
            SELECT array_agg(cee.court_id ORDER BY cee.court_id)
            FROM public.court_equipment_eligibility cee
            WHERE cee.equipment_item_id = e.id
              AND cee.facility_id = e.facility_id
        ),
        ARRAY[]::UUID[]
    ) AS eligible_court_ids
FROM public.facility_equipment_items e
JOIN public.facilities f ON f.id = e.facility_id
WHERE e.is_active = true
  AND f.is_active = true;

COMMENT ON VIEW public.public_facility_equipment_catalog IS 'Public column-restricted catalog view of active facility equipment without internal inventory counts or audit fields.';

REVOKE ALL ON public.public_facility_equipment_catalog FROM PUBLIC;
GRANT SELECT ON public.public_facility_equipment_catalog TO anon, authenticated, service_role;


-- ==============================================================================
-- 5. Public Catalog RPC (Column-Restricted Read Helper)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_public_facility_equipment_catalog(
    p_facility_id UUID
)
RETURNS TABLE (
    id UUID,
    facility_id UUID,
    name TEXT,
    description TEXT,
    image_path TEXT,
    item_type TEXT,
    pricing_mode TEXT,
    unit_price NUMERIC(10, 2),
    currency TEXT,
    max_per_booking INT,
    sport_types TEXT[],
    restrict_to_courts BOOLEAN,
    has_available_stock BOOLEAN,
    display_order INT,
    eligible_court_ids UUID[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF p_facility_id IS NULL THEN
        RAISE EXCEPTION 'Facility ID is required.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.facilities f
        WHERE f.id = p_facility_id AND f.is_active = true
    ) THEN
        RAISE EXCEPTION 'Facility % is inactive or does not exist.', p_facility_id;
    END IF;

    RETURN QUERY
    SELECT
        v.id,
        v.facility_id,
        v.name,
        v.description,
        v.image_path,
        v.item_type,
        v.pricing_mode,
        v.unit_price,
        v.currency,
        v.max_per_booking,
        v.sport_types,
        v.restrict_to_courts,
        v.has_available_stock,
        v.display_order,
        v.eligible_court_ids
    FROM public.public_facility_equipment_catalog v
    WHERE v.facility_id = p_facility_id
    ORDER BY v.display_order ASC, v.name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_facility_equipment_catalog(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_facility_equipment_catalog(UUID) TO anon, authenticated, service_role;


-- ==============================================================================
-- 6. Owner/Admin Catalog Management & Inventory Audit RPCs
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.create_facility_equipment_item(
    p_facility_id UUID,
    p_name TEXT,
    p_item_type TEXT,
    p_pricing_mode TEXT,
    p_unit_price NUMERIC(10, 2),
    p_initial_usable_quantity INT DEFAULT 0,
    p_initial_maintenance_quantity INT DEFAULT 0,
    p_max_per_booking INT DEFAULT 10,
    p_sport_types TEXT[] DEFAULT ARRAY[]::TEXT[],
    p_restrict_to_courts BOOLEAN DEFAULT false,
    p_eligible_court_ids UUID[] DEFAULT ARRAY[]::UUID[],
    p_description TEXT DEFAULT NULL,
    p_image_path TEXT DEFAULT NULL,
    p_display_order INT DEFAULT 0,
    p_currency TEXT DEFAULT 'PHP',
    p_reason TEXT DEFAULT 'Initial equipment catalog setup'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_facility RECORD;
    v_clean_name TEXT;
    v_clean_desc TEXT;
    v_clean_type TEXT;
    v_clean_mode TEXT;
    v_clean_currency TEXT;
    v_clean_image TEXT;
    v_clean_reason TEXT;
    v_clean_sports TEXT[];
    v_clean_courts UUID[];
    v_valid_court_count INT;
    v_item_id UUID;
    v_total_qty INT;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required: Only signed-in owners or admins can create equipment items.';
    END IF;

    IF p_facility_id IS NULL THEN
        RAISE EXCEPTION 'Facility ID is required.';
    END IF;

    SELECT id, organization_id INTO v_facility
    FROM public.facilities
    WHERE id = p_facility_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility % not found.', p_facility_id;
    END IF;

    IF NOT public.is_facility_staff(p_facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only organization owners and admins can manage equipment catalog.';
    END IF;

    v_clean_name := trim(COALESCE(p_name, ''));
    IF char_length(v_clean_name) < 2 OR char_length(v_clean_name) > 120 THEN
        RAISE EXCEPTION 'Equipment name must be between 2 and 120 characters.';
    END IF;

    v_clean_desc := NULLIF(trim(COALESCE(p_description, '')), '');
    IF v_clean_desc IS NOT NULL AND char_length(v_clean_desc) > 600 THEN
        RAISE EXCEPTION 'Equipment description must not exceed 600 characters.';
    END IF;

    v_clean_type := lower(trim(COALESCE(p_item_type, '')));
    IF v_clean_type NOT IN ('rental', 'consumable') THEN
        RAISE EXCEPTION 'Invalid equipment item_type "%". Must be "rental" or "consumable".', p_item_type;
    END IF;

    v_clean_mode := lower(trim(COALESCE(p_pricing_mode, '')));
    IF v_clean_type = 'rental' AND v_clean_mode NOT IN ('per_hour', 'per_booking') THEN
        RAISE EXCEPTION 'Invalid pricing_mode "%" for rental item. Must be "per_hour" or "per_booking".', p_pricing_mode;
    END IF;
    IF v_clean_type = 'consumable' AND v_clean_mode != 'per_unit' THEN
        RAISE EXCEPTION 'Invalid pricing_mode "%" for consumable item. Consumables must use "per_unit".', p_pricing_mode;
    END IF;

    v_clean_currency := upper(trim(COALESCE(p_currency, 'PHP')));
    IF v_clean_currency != 'PHP' THEN
        RAISE EXCEPTION 'Invalid currency "%". LockaCourt equipment pricing requires canonical currency PHP.', p_currency;
    END IF;

    IF p_unit_price IS NULL OR p_unit_price <= 0.00 THEN
        RAISE EXCEPTION 'Equipment unit_price must be strictly positive (> 0.00 PHP).';
    END IF;

    IF p_initial_usable_quantity IS NULL OR p_initial_usable_quantity < 0 THEN
        RAISE EXCEPTION 'Initial usable quantity cannot be negative.';
    END IF;

    IF p_initial_maintenance_quantity IS NULL OR p_initial_maintenance_quantity < 0 THEN
        RAISE EXCEPTION 'Initial maintenance quantity cannot be negative.';
    END IF;

    IF v_clean_type = 'consumable' AND p_initial_maintenance_quantity != 0 THEN
        RAISE EXCEPTION 'Consumable items cannot have maintenance_quantity > 0.';
    END IF;

    IF p_max_per_booking IS NULL OR p_max_per_booking < 1 OR p_max_per_booking > 100 THEN
        RAISE EXCEPTION 'max_per_booking must be between 1 and 100.';
    END IF;

    v_clean_image := NULLIF(trim(COALESCE(p_image_path, '')), '');
    IF v_clean_image IS NOT NULL THEN
        IF v_clean_image ~ '\.\.' OR v_clean_image ~ '//' OR v_clean_image ~ '^/' OR v_clean_image ~ '\\'
           OR v_clean_image NOT LIKE (v_facility.organization_id::text || '/' || p_facility_id::text || '/%') THEN
            RAISE EXCEPTION 'Invalid image_path: must reside cleanly under tenant folder "%/%/".', v_facility.organization_id, p_facility_id;
        END IF;
        IF v_clean_image !~* '\.(jpg|jpeg|png|webp)$' THEN
            RAISE EXCEPTION 'Invalid image_path extension: only .jpg, .jpeg, .png, and .webp are supported.';
        END IF;
    END IF;

    v_clean_reason := trim(COALESCE(p_reason, 'Initial equipment catalog setup'));
    IF char_length(v_clean_reason) < 3 OR char_length(v_clean_reason) > 300 THEN
        RAISE EXCEPTION 'Audit reason must be between 3 and 300 characters.';
    END IF;

    SELECT COALESCE(array_agg(DISTINCT trim(s)), ARRAY[]::TEXT[])
    INTO v_clean_sports
    FROM unnest(COALESCE(p_sport_types, ARRAY[]::TEXT[])) AS s
    WHERE trim(s) != '';

    IF cardinality(v_clean_sports) > 20 THEN
        RAISE EXCEPTION 'Cannot assign more than 20 sport_types to a single equipment item.';
    END IF;

    SELECT COALESCE(array_agg(DISTINCT c_id), ARRAY[]::UUID[])
    INTO v_clean_courts
    FROM unnest(COALESCE(p_eligible_court_ids, ARRAY[]::UUID[])) AS c_id
    WHERE c_id IS NOT NULL;

    IF COALESCE(p_restrict_to_courts, false) = false AND cardinality(v_clean_courts) > 0 THEN
        RAISE EXCEPTION 'Cannot supply eligible_court_ids when restrict_to_courts is false.';
    END IF;

    IF COALESCE(p_restrict_to_courts, false) = true AND cardinality(v_clean_courts) = 0 THEN
        RAISE EXCEPTION 'At least one eligible court ID is required when restrict_to_courts is true.';
    END IF;

    IF cardinality(v_clean_courts) > 0 THEN
        SELECT COUNT(*) INTO v_valid_court_count
        FROM public.courts c
        WHERE c.facility_id = p_facility_id
          AND c.id = ANY(v_clean_courts);

        IF v_valid_court_count != cardinality(v_clean_courts) THEN
            RAISE EXCEPTION 'Cross-facility or invalid court assignment rejected: All eligible courts must belong to facility %.', p_facility_id;
        END IF;
    END IF;

    v_total_qty := p_initial_usable_quantity + p_initial_maintenance_quantity;

    INSERT INTO public.facility_equipment_items (
        organization_id,
        facility_id,
        name,
        description,
        image_path,
        item_type,
        pricing_mode,
        unit_price,
        currency,
        total_quantity,
        usable_quantity,
        maintenance_quantity,
        lost_or_retired_quantity,
        max_per_booking,
        sport_types,
        restrict_to_courts,
        is_active,
        display_order,
        created_by,
        updated_by
    ) VALUES (
        v_facility.organization_id,
        p_facility_id,
        v_clean_name,
        v_clean_desc,
        v_clean_image,
        v_clean_type,
        v_clean_mode,
        ROUND(p_unit_price, 2),
        'PHP',
        v_total_qty,
        p_initial_usable_quantity,
        p_initial_maintenance_quantity,
        0,
        p_max_per_booking,
        v_clean_sports,
        COALESCE(p_restrict_to_courts, false),
        true,
        COALESCE(p_display_order, 0),
        v_caller_id,
        v_caller_id
    )
    RETURNING id INTO v_item_id;

    IF COALESCE(p_restrict_to_courts, false) = true AND cardinality(v_clean_courts) > 0 THEN
        INSERT INTO public.court_equipment_eligibility (
            equipment_item_id,
            court_id,
            facility_id,
            organization_id,
            created_by
        )
        SELECT
            v_item_id,
            c_id,
            p_facility_id,
            v_facility.organization_id,
            v_caller_id
        FROM unnest(v_clean_courts) AS c_id;
    END IF;

    INSERT INTO public.equipment_inventory_audit_events (
        organization_id,
        facility_id,
        equipment_item_id,
        event_type,
        delta_usable,
        delta_maintenance,
        delta_lost_or_retired,
        delta_total,
        before_usable,
        before_maintenance,
        before_lost_or_retired,
        before_total,
        after_usable,
        after_maintenance,
        after_lost_or_retired,
        after_total,
        reason,
        actor_type,
        actor_user_id,
        metadata
    ) VALUES (
        v_facility.organization_id,
        p_facility_id,
        v_item_id,
        'initial_stock',
        p_initial_usable_quantity,
        p_initial_maintenance_quantity,
        0,
        v_total_qty,
        0,
        0,
        0,
        0,
        p_initial_usable_quantity,
        p_initial_maintenance_quantity,
        0,
        v_total_qty,
        v_clean_reason,
        'staff_member',
        v_caller_id,
        jsonb_build_object('item_type', v_clean_type, 'pricing_mode', v_clean_mode)
    );

    RETURN jsonb_build_object(
        'success', true,
        'equipment_item_id', v_item_id,
        'facility_id', p_facility_id,
        'organization_id', v_facility.organization_id,
        'name', v_clean_name,
        'item_type', v_clean_type,
        'pricing_mode', v_clean_mode,
        'unit_price', ROUND(p_unit_price, 2),
        'currency', 'PHP',
        'total_quantity', v_total_qty,
        'usable_quantity', p_initial_usable_quantity,
        'maintenance_quantity', p_initial_maintenance_quantity,
        'lost_or_retired_quantity', 0
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_facility_equipment_item(UUID, TEXT, TEXT, TEXT, NUMERIC, INT, INT, INT, TEXT[], BOOLEAN, UUID[], TEXT, TEXT, INT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_facility_equipment_item(UUID, TEXT, TEXT, TEXT, NUMERIC, INT, INT, INT, TEXT[], BOOLEAN, UUID[], TEXT, TEXT, INT, TEXT, TEXT) TO authenticated;


CREATE OR REPLACE FUNCTION public.update_facility_equipment_item(
    p_equipment_item_id UUID,
    p_name TEXT DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_pricing_mode TEXT DEFAULT NULL,
    p_unit_price NUMERIC(10, 2) DEFAULT NULL,
    p_max_per_booking INT DEFAULT NULL,
    p_sport_types TEXT[] DEFAULT NULL,
    p_image_path TEXT DEFAULT NULL,
    p_clear_image_path BOOLEAN DEFAULT false,
    p_display_order INT DEFAULT NULL,
    p_currency TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_item RECORD;
    v_next_name TEXT;
    v_next_desc TEXT;
    v_next_mode TEXT;
    v_next_price NUMERIC(10, 2);
    v_next_max INT;
    v_next_sports TEXT[];
    v_next_image TEXT;
    v_next_order INT;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_equipment_item_id IS NULL THEN
        RAISE EXCEPTION 'Equipment item ID is required.';
    END IF;

    SELECT * INTO v_item
    FROM public.facility_equipment_items
    WHERE id = p_equipment_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Equipment item % not found.', p_equipment_item_id;
    END IF;

    IF NOT public.is_facility_staff(v_item.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only organization owners and admins can edit equipment catalog details or pricing.';
    END IF;

    IF p_currency IS NOT NULL AND upper(trim(p_currency)) != 'PHP' THEN
        RAISE EXCEPTION 'Invalid currency "%". LockaCourt requires canonical currency PHP.', p_currency;
    END IF;

    v_next_name := CASE WHEN p_name IS NOT NULL THEN trim(p_name) ELSE v_item.name END;
    IF char_length(v_next_name) < 2 OR char_length(v_next_name) > 120 THEN
        RAISE EXCEPTION 'Equipment name must be between 2 and 120 characters.';
    END IF;

    v_next_desc := CASE WHEN p_description IS NOT NULL THEN NULLIF(trim(p_description), '') ELSE v_item.description END;
    IF v_next_desc IS NOT NULL AND char_length(v_next_desc) > 600 THEN
        RAISE EXCEPTION 'Equipment description must not exceed 600 characters.';
    END IF;

    v_next_mode := CASE WHEN p_pricing_mode IS NOT NULL THEN lower(trim(p_pricing_mode)) ELSE v_item.pricing_mode END;
    IF v_item.item_type = 'rental' AND v_next_mode NOT IN ('per_hour', 'per_booking') THEN
        RAISE EXCEPTION 'Invalid pricing_mode "%" for rental item. Must be "per_hour" or "per_booking".', v_next_mode;
    END IF;
    IF v_item.item_type = 'consumable' AND v_next_mode != 'per_unit' THEN
        RAISE EXCEPTION 'Invalid pricing_mode "%" for consumable item. Consumables must use "per_unit".', v_next_mode;
    END IF;

    v_next_price := CASE WHEN p_unit_price IS NOT NULL THEN ROUND(p_unit_price, 2) ELSE v_item.unit_price END;
    IF v_next_price <= 0.00 THEN
        RAISE EXCEPTION 'Equipment unit_price must be strictly positive (> 0.00 PHP).';
    END IF;

    v_next_max := COALESCE(p_max_per_booking, v_item.max_per_booking);
    IF v_next_max < 1 OR v_next_max > 100 THEN
        RAISE EXCEPTION 'max_per_booking must be between 1 and 100.';
    END IF;

    IF p_sport_types IS NOT NULL THEN
        SELECT COALESCE(array_agg(DISTINCT trim(s)), ARRAY[]::TEXT[])
        INTO v_next_sports
        FROM unnest(p_sport_types) AS s
        WHERE trim(s) != '';
        IF cardinality(v_next_sports) > 20 THEN
            RAISE EXCEPTION 'Cannot assign more than 20 sport_types.';
        END IF;
    ELSE
        v_next_sports := v_item.sport_types;
    END IF;

    IF COALESCE(p_clear_image_path, false) THEN
        v_next_image := NULL;
    ELSIF p_image_path IS NOT NULL THEN
        v_next_image := NULLIF(trim(p_image_path), '');
        IF v_next_image IS NOT NULL THEN
            IF v_next_image ~ '\.\.' OR v_next_image ~ '//' OR v_next_image ~ '^/' OR v_next_image ~ '\\'
               OR v_next_image NOT LIKE (v_item.organization_id::text || '/' || v_item.facility_id::text || '/%') THEN
                RAISE EXCEPTION 'Invalid image_path: must reside cleanly under tenant folder "%/%/".', v_item.organization_id, v_item.facility_id;
            END IF;
            IF v_next_image !~* '\.(jpg|jpeg|png|webp)$' THEN
                RAISE EXCEPTION 'Invalid image_path extension: only .jpg, .jpeg, .png, and .webp are supported.';
            END IF;
        END IF;
    ELSE
        v_next_image := v_item.image_path;
    END IF;

    v_next_order := COALESCE(p_display_order, v_item.display_order);

    UPDATE public.facility_equipment_items
    SET name = v_next_name,
        description = v_next_desc,
        pricing_mode = v_next_mode,
        unit_price = v_next_price,
        max_per_booking = v_next_max,
        sport_types = v_next_sports,
        image_path = v_next_image,
        display_order = v_next_order,
        updated_at = now(),
        updated_by = v_caller_id
    WHERE id = p_equipment_item_id;

    RETURN jsonb_build_object(
        'success', true,
        'equipment_item_id', p_equipment_item_id,
        'name', v_next_name,
        'pricing_mode', v_next_mode,
        'unit_price', v_next_price,
        'currency', 'PHP',
        'max_per_booking', v_next_max
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_facility_equipment_item(UUID, TEXT, TEXT, TEXT, NUMERIC, INT, TEXT[], TEXT, BOOLEAN, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_facility_equipment_item(UUID, TEXT, TEXT, TEXT, NUMERIC, INT, TEXT[], TEXT, BOOLEAN, INT, TEXT) TO authenticated;


CREATE OR REPLACE FUNCTION public.set_equipment_court_eligibility(
    p_equipment_item_id UUID,
    p_restrict_to_courts BOOLEAN,
    p_eligible_court_ids UUID[] DEFAULT ARRAY[]::UUID[],
    p_sport_types TEXT[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_item RECORD;
    v_clean_courts UUID[];
    v_valid_court_count INT;
    v_next_sports TEXT[];
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_equipment_item_id IS NULL THEN
        RAISE EXCEPTION 'Equipment item ID is required.';
    END IF;

    SELECT * INTO v_item
    FROM public.facility_equipment_items
    WHERE id = p_equipment_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Equipment item % not found.', p_equipment_item_id;
    END IF;

    IF NOT public.is_facility_staff(v_item.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only organization owners and admins can configure equipment eligibility.';
    END IF;

    SELECT COALESCE(array_agg(DISTINCT c_id), ARRAY[]::UUID[])
    INTO v_clean_courts
    FROM unnest(COALESCE(p_eligible_court_ids, ARRAY[]::UUID[])) AS c_id
    WHERE c_id IS NOT NULL;

    IF COALESCE(p_restrict_to_courts, false) = false AND cardinality(v_clean_courts) > 0 THEN
        RAISE EXCEPTION 'Cannot supply eligible_court_ids when restrict_to_courts is false.';
    END IF;

    IF COALESCE(p_restrict_to_courts, false) = true AND cardinality(v_clean_courts) = 0 THEN
        RAISE EXCEPTION 'At least one eligible court ID is required when restrict_to_courts is true.';
    END IF;

    IF cardinality(v_clean_courts) > 0 THEN
        SELECT COUNT(*) INTO v_valid_court_count
        FROM public.courts c
        WHERE c.facility_id = v_item.facility_id
          AND c.id = ANY(v_clean_courts);

        IF v_valid_court_count != cardinality(v_clean_courts) THEN
            RAISE EXCEPTION 'Cross-facility or invalid court assignment rejected: All eligible courts must belong to facility %.', v_item.facility_id;
        END IF;
    END IF;

    IF p_sport_types IS NOT NULL THEN
        SELECT COALESCE(array_agg(DISTINCT trim(s)), ARRAY[]::TEXT[])
        INTO v_next_sports
        FROM unnest(p_sport_types) AS s
        WHERE trim(s) != '';
        IF cardinality(v_next_sports) > 20 THEN
            RAISE EXCEPTION 'Cannot assign more than 20 sport_types.';
        END IF;
    ELSE
        v_next_sports := v_item.sport_types;
    END IF;

    DELETE FROM public.court_equipment_eligibility
    WHERE equipment_item_id = p_equipment_item_id;

    IF COALESCE(p_restrict_to_courts, false) = true AND cardinality(v_clean_courts) > 0 THEN
        INSERT INTO public.court_equipment_eligibility (
            equipment_item_id,
            court_id,
            facility_id,
            organization_id,
            created_by
        )
        SELECT
            p_equipment_item_id,
            c_id,
            v_item.facility_id,
            v_item.organization_id,
            v_caller_id
        FROM unnest(v_clean_courts) AS c_id;
    END IF;

    UPDATE public.facility_equipment_items
    SET restrict_to_courts = COALESCE(p_restrict_to_courts, false),
        sport_types = v_next_sports,
        updated_at = now(),
        updated_by = v_caller_id
    WHERE id = p_equipment_item_id;

    RETURN jsonb_build_object(
        'success', true,
        'equipment_item_id', p_equipment_item_id,
        'restrict_to_courts', COALESCE(p_restrict_to_courts, false),
        'eligible_court_ids', v_clean_courts,
        'sport_types', v_next_sports
    );
END;
$$;

REVOKE ALL ON FUNCTION public.set_equipment_court_eligibility(UUID, BOOLEAN, UUID[], TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_equipment_court_eligibility(UUID, BOOLEAN, UUID[], TEXT[]) TO authenticated;


CREATE OR REPLACE FUNCTION public.set_facility_equipment_active(
    p_equipment_item_id UUID,
    p_is_active BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_item RECORD;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_equipment_item_id IS NULL OR p_is_active IS NULL THEN
        RAISE EXCEPTION 'equipment_item_id and is_active are required.';
    END IF;

    SELECT * INTO v_item
    FROM public.facility_equipment_items
    WHERE id = p_equipment_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Equipment item % not found.', p_equipment_item_id;
    END IF;

    IF NOT public.is_facility_staff(v_item.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only organization owners and admins can activate or deactivate equipment items.';
    END IF;

    UPDATE public.facility_equipment_items
    SET is_active = p_is_active,
        updated_at = now(),
        updated_by = v_caller_id
    WHERE id = p_equipment_item_id;

    RETURN jsonb_build_object(
        'success', true,
        'equipment_item_id', p_equipment_item_id,
        'is_active', p_is_active
    );
END;
$$;

REVOKE ALL ON FUNCTION public.set_facility_equipment_active(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_facility_equipment_active(UUID, BOOLEAN) TO authenticated;


CREATE OR REPLACE FUNCTION public.adjust_facility_equipment_stock(
    p_equipment_item_id UUID,
    p_adjustment_type TEXT,
    p_quantity INT,
    p_reason TEXT,
    p_from_maintenance BOOLEAN DEFAULT false,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_item RECORD;
    v_clean_type TEXT;
    v_clean_reason TEXT;
    v_d_usable INT := 0;
    v_d_maint INT := 0;
    v_d_lost INT := 0;
    v_d_total INT := 0;
    v_after_usable INT;
    v_after_maint INT;
    v_after_lost INT;
    v_after_total INT;
    v_audit_id UUID;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required: Stock adjustments require an authenticated owner or admin.';
    END IF;

    IF p_equipment_item_id IS NULL THEN
        RAISE EXCEPTION 'Equipment item ID is required.';
    END IF;

    v_clean_type := lower(trim(COALESCE(p_adjustment_type, '')));
    IF v_clean_type NOT IN (
        'stock_addition',
        'maintenance_in',
        'maintenance_out',
        'damaged_writeoff',
        'lost_writeoff',
        'retired',
        'reconciliation_adjustment'
    ) THEN
        RAISE EXCEPTION 'Invalid adjustment_type "%".', p_adjustment_type;
    END IF;

    v_clean_reason := trim(COALESCE(p_reason, ''));
    IF char_length(v_clean_reason) < 3 OR char_length(v_clean_reason) > 300 THEN
        RAISE EXCEPTION 'A descriptive reason (3-300 characters) is required for inventory adjustments.';
    END IF;

    IF p_quantity IS NULL OR p_quantity = 0 THEN
        RAISE EXCEPTION 'Adjustment quantity must be non-zero.';
    END IF;

    IF v_clean_type != 'reconciliation_adjustment' AND p_quantity < 1 THEN
        RAISE EXCEPTION 'Adjustment quantity must be strictly positive (>= 1) for "%".', v_clean_type;
    END IF;

    SELECT * INTO v_item
    FROM public.facility_equipment_items
    WHERE id = p_equipment_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Equipment item % not found.', p_equipment_item_id;
    END IF;

    IF NOT public.is_facility_staff(v_item.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only organization owners and admins can adjust catalog inventory.';
    END IF;

    IF v_item.item_type = 'consumable' AND (v_clean_type IN ('maintenance_in', 'maintenance_out') OR COALESCE(p_from_maintenance, false)) THEN
        RAISE EXCEPTION 'Consumable items do not support maintenance bucket transitions.';
    END IF;

    IF v_clean_type = 'stock_addition' THEN
        v_d_usable := p_quantity;
        v_d_total := p_quantity;
    ELSIF v_clean_type = 'maintenance_in' THEN
        v_d_usable := -p_quantity;
        v_d_maint := p_quantity;
    ELSIF v_clean_type = 'maintenance_out' THEN
        v_d_maint := -p_quantity;
        v_d_usable := p_quantity;
    ELSIF v_clean_type IN ('damaged_writeoff', 'lost_writeoff', 'retired') THEN
        IF COALESCE(p_from_maintenance, false) THEN
            v_d_maint := -p_quantity;
        ELSE
            v_d_usable := -p_quantity;
        END IF;
        v_d_lost := p_quantity;
    ELSIF v_clean_type = 'reconciliation_adjustment' THEN
        v_d_usable := p_quantity;
        v_d_total := p_quantity;
    END IF;

    v_after_usable := v_item.usable_quantity + v_d_usable;
    v_after_maint := v_item.maintenance_quantity + v_d_maint;
    v_after_lost := v_item.lost_or_retired_quantity + v_d_lost;
    v_after_total := v_item.total_quantity + v_d_total;

    IF v_after_usable < 0 OR v_after_maint < 0 OR v_after_lost < 0 OR v_after_total < 0 THEN
        RAISE EXCEPTION 'Inventory violation: Adjustment "%" of % would produce negative inventory (after usable=%, maintenance=%, lost_or_retired=%).',
            v_clean_type, p_quantity, v_after_usable, v_after_maint, v_after_lost;
    END IF;

    UPDATE public.facility_equipment_items
    SET usable_quantity = v_after_usable,
        maintenance_quantity = v_after_maint,
        lost_or_retired_quantity = v_after_lost,
        total_quantity = v_after_total,
        updated_at = now(),
        updated_by = v_caller_id
    WHERE id = p_equipment_item_id;

    INSERT INTO public.equipment_inventory_audit_events (
        organization_id,
        facility_id,
        equipment_item_id,
        event_type,
        delta_usable,
        delta_maintenance,
        delta_lost_or_retired,
        delta_total,
        before_usable,
        before_maintenance,
        before_lost_or_retired,
        before_total,
        after_usable,
        after_maintenance,
        after_lost_or_retired,
        after_total,
        reason,
        actor_type,
        actor_user_id,
        metadata
    ) VALUES (
        v_item.organization_id,
        v_item.facility_id,
        v_item.id,
        v_clean_type,
        v_d_usable,
        v_d_maint,
        v_d_lost,
        v_d_total,
        v_item.usable_quantity,
        v_item.maintenance_quantity,
        v_item.lost_or_retired_quantity,
        v_item.total_quantity,
        v_after_usable,
        v_after_maint,
        v_after_lost,
        v_after_total,
        v_clean_reason,
        'staff_member',
        v_caller_id,
        COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('from_maintenance', COALESCE(p_from_maintenance, false))
    )
    RETURNING id INTO v_audit_id;

    RETURN jsonb_build_object(
        'success', true,
        'audit_event_id', v_audit_id,
        'equipment_item_id', p_equipment_item_id,
        'adjustment_type', v_clean_type,
        'total_quantity', v_after_total,
        'usable_quantity', v_after_usable,
        'maintenance_quantity', v_after_maint,
        'lost_or_retired_quantity', v_after_lost
    );
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_facility_equipment_stock(UUID, TEXT, INT, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_facility_equipment_stock(UUID, TEXT, INT, TEXT, BOOLEAN, JSONB) TO authenticated;


-- ==============================================================================
-- 7. Supabase Storage Bucket & Tenant-Scoped Policies (equipment-images)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.is_equipment_image_path_authorized(
    p_object_name TEXT,
    p_roles TEXT[] DEFAULT ARRAY['owner', 'admin']
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_parts TEXT[];
    v_seg TEXT;
    v_org_text TEXT;
    v_fac_text TEXT;
    v_filename TEXT;
BEGIN
    IF auth.uid() IS NULL
       OR p_object_name IS NULL
       OR char_length(p_object_name) > 500
       OR p_object_name ~ '\.\.'
       OR p_object_name ~ '//'
       OR p_object_name ~ '^/'
       OR p_object_name ~ '/$'
       OR p_object_name ~ '\\' THEN
        RETURN false;
    END IF;

    v_parts := string_to_array(p_object_name, '/');
    IF array_length(v_parts, 1) IS NULL OR array_length(v_parts, 1) < 3 THEN
        RETURN false;
    END IF;

    FOREACH v_seg IN ARRAY v_parts LOOP
        IF v_seg IS NULL OR trim(v_seg) = '' THEN
            RETURN false;
        END IF;
    END LOOP;

    v_org_text := v_parts[1];
    v_fac_text := v_parts[2];
    v_filename := v_parts[array_length(v_parts, 1)];

    IF v_org_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR v_fac_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN false;
    END IF;

    IF v_filename !~* '^[a-z0-9][a-z0-9._-]*\.(jpg|jpeg|png|webp)$' THEN
        RETURN false;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.facilities f
        JOIN public.organization_members om ON om.organization_id = f.organization_id
        WHERE f.id = v_fac_text::uuid
          AND f.organization_id = v_org_text::uuid
          AND om.user_id = auth.uid()
          AND om.role = ANY(p_roles)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.is_equipment_image_path_authorized(TEXT, TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_equipment_image_path_authorized(TEXT, TEXT[]) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.is_public_equipment_image_path(
    p_object_name TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_parts TEXT[];
    v_seg TEXT;
    v_org_text TEXT;
    v_fac_text TEXT;
BEGIN
    IF p_object_name IS NULL
       OR char_length(p_object_name) > 500
       OR p_object_name ~ '\.\.'
       OR p_object_name ~ '//'
       OR p_object_name ~ '^/'
       OR p_object_name ~ '/$'
       OR p_object_name ~ '\\' THEN
        RETURN false;
    END IF;

    v_parts := string_to_array(p_object_name, '/');
    IF array_length(v_parts, 1) IS NULL OR array_length(v_parts, 1) < 3 THEN
        RETURN false;
    END IF;

    FOREACH v_seg IN ARRAY v_parts LOOP
        IF v_seg IS NULL OR trim(v_seg) = '' THEN
            RETURN false;
        END IF;
    END LOOP;

    v_org_text := v_parts[1];
    v_fac_text := v_parts[2];

    IF v_org_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR v_fac_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN false;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.facilities f
        JOIN public.facility_equipment_items e
          ON e.facility_id = f.id
         AND e.organization_id = f.organization_id
        WHERE f.id = v_fac_text::uuid
          AND f.organization_id = v_org_text::uuid
          AND f.is_active = true
          AND e.is_active = true
          AND e.image_path = p_object_name
    );
END;
$$;

REVOKE ALL ON FUNCTION public.is_public_equipment_image_path(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_public_equipment_image_path(TEXT) TO service_role;


DO $$
BEGIN
    IF to_regclass('storage.buckets') IS NOT NULL
       AND to_regclass('storage.objects') IS NOT NULL THEN

        -- Private bucket (public = false): blocks direct /storage/v1/object/public/ URL bypass.
        -- Public catalog views require short-lived signed URLs issued server-side strictly for active items.
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES (
            'equipment-images',
            'equipment-images',
            false,
            5242880,
            ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
        )
        ON CONFLICT (id) DO UPDATE
        SET public = EXCLUDED.public,
            file_size_limit = EXCLUDED.file_size_limit,
            allowed_mime_types = EXCLUDED.allowed_mime_types;

        EXECUTE 'DROP POLICY IF EXISTS "public_can_view_active_equipment_images" ON storage.objects';
        EXECUTE 'DROP POLICY IF EXISTS "facility_staff_can_view_equipment_images" ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY "facility_staff_can_view_equipment_images"
                ON storage.objects
                FOR SELECT
                TO authenticated
                USING (
                    bucket_id = 'equipment-images'
                    AND public.is_equipment_image_path_authorized(name, ARRAY['owner', 'admin', 'staff'])
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS "facility_admins_can_upload_equipment_images" ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY "facility_admins_can_upload_equipment_images"
                ON storage.objects
                FOR INSERT
                TO authenticated
                WITH CHECK (
                    bucket_id = 'equipment-images'
                    AND public.is_equipment_image_path_authorized(name, ARRAY['owner', 'admin'])
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS "facility_admins_can_update_equipment_images" ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY "facility_admins_can_update_equipment_images"
                ON storage.objects
                FOR UPDATE
                TO authenticated
                USING (
                    bucket_id = 'equipment-images'
                    AND public.is_equipment_image_path_authorized(name, ARRAY['owner', 'admin'])
                )
                WITH CHECK (
                    bucket_id = 'equipment-images'
                    AND public.is_equipment_image_path_authorized(name, ARRAY['owner', 'admin'])
                )
        $pol$;

        EXECUTE 'DROP POLICY IF EXISTS "facility_admins_can_delete_equipment_images" ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY "facility_admins_can_delete_equipment_images"
                ON storage.objects
                FOR DELETE
                TO authenticated
                USING (
                    bucket_id = 'equipment-images'
                    AND public.is_equipment_image_path_authorized(name, ARRAY['owner', 'admin'])
                )
        $pol$;
    END IF;
END $$;

COMMIT;
