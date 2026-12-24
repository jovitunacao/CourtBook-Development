-- The facility allowlist starts empty. Only a database operator can enable a facility.
BEGIN;
CREATE TABLE public.booking_discount_settlement_facilities (
    facility_id UUID PRIMARY KEY REFERENCES public.facilities(id) ON DELETE CASCADE
);
ALTER TABLE public.booking_discount_settlement_facilities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_discount_settlement_facilities FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.calculate_booking_membership_benefit(
    p_user_id UUID,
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
    v_uid UUID := p_user_id;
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

REVOKE ALL ON FUNCTION public.calculate_booking_membership_benefit(UUID, UUID, UUID, NUMERIC)
FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.preview_booking_membership_benefit(
    p_facility_id UUID,
    p_court_id UUID DEFAULT NULL,
    p_base_amount NUMERIC DEFAULT 0
)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
    SELECT public.calculate_booking_membership_benefit(auth.uid(), p_facility_id, p_court_id, p_base_amount);
$$;

CREATE FUNCTION public.calculate_booking_court_quote(
    p_user_id UUID, p_facility_id UUID, p_court_id UUID, p_duration_minutes INT
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
    v_base NUMERIC(10, 2);
    v_benefit JSONB;
    v_enabled BOOLEAN;
    v_final NUMERIC(10, 2);
BEGIN
    IF p_duration_minutes IS NULL OR p_duration_minutes NOT BETWEEN 30 AND 480
       OR p_duration_minutes % 30 <> 0 THEN
        RAISE EXCEPTION 'Invalid booking duration.';
    END IF;
    SELECT round(c.hourly_rate * p_duration_minutes / 60.0, 2) INTO STRICT v_base
      FROM public.courts c JOIN public.facilities f ON f.id = c.facility_id
      WHERE c.id = p_court_id AND c.facility_id = p_facility_id AND c.is_enabled AND f.is_active;

    v_benefit := public.calculate_booking_membership_benefit(p_user_id, p_facility_id, p_court_id, v_base);
    v_final := (v_benefit->>'preview_final_amount')::NUMERIC;
    -- Zero-value rates require the separate no-payment reservation workflow.
    v_enabled := p_user_id IS NOT NULL AND v_final > 0 AND v_final < v_base AND EXISTS (
        SELECT 1 FROM public.booking_discount_settlement_facilities WHERE facility_id = p_facility_id
    );
    RETURN v_benefit || jsonb_build_object(
        'preview_only', NOT v_enabled,
        'live_deduction_enabled', v_enabled,
        'court_amount_due', CASE WHEN v_enabled THEN v_final ELSE v_base END
    );
END;
$$;
REVOKE ALL ON FUNCTION public.calculate_booking_court_quote(UUID, UUID, UUID, INT)
FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.quote_booking_court_discount(
    p_facility_id UUID, p_court_id UUID, p_duration_minutes INT
)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
    SELECT public.calculate_booking_court_quote(auth.uid(), p_facility_id, p_court_id, p_duration_minutes);
$$;
REVOKE ALL ON FUNCTION public.quote_booking_court_discount(UUID, UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quote_booking_court_discount(UUID, UUID, INT) TO authenticated;

CREATE FUNCTION public.create_quoted_booking_checkout_session(
    p_idempotency_key TEXT,
    p_facility_id UUID,
    p_court_id UUID,
    p_customer_name TEXT,
    p_customer_phone TEXT,
    p_customer_email TEXT,
    p_booking_date DATE,
    p_start_time TIMESTAMPTZ,
    p_duration_minutes INT,
    p_provider_name TEXT,
    p_player_id UUID,
    p_accepted_amount NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_facility RECORD;
    v_court RECORD;
    v_end_time TIMESTAMPTZ;
    v_local_start TIMESTAMP;
    v_local_end TIMESTAMP;
    v_local_open TIMESTAMP;
    v_local_close TIMESTAMP;
    v_total_price NUMERIC(10, 2);
    v_quote JSONB;
    v_commission_rate NUMERIC(6, 4) := 0.0500;
    v_commission_amount NUMERIC(10, 2);
    v_owner_gross_share NUMERIC(10, 2);
    v_reference_code TEXT;
    v_reservation_id UUID;
    v_payment_id UUID;
    v_time_slot_label TEXT;
    v_hold_minutes INT;
    v_hold_expires_at TIMESTAMPTZ;
    v_existing_idemp RECORD;
    v_clean_provider VARCHAR(50);
    v_fingerprint TEXT;
    v_active_holds INT;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'p_idempotency_key is required and cannot be NULL or empty.';
    END IF;

    IF length(v_clean_key) < 16 OR length(v_clean_key) > 128 THEN
        RAISE EXCEPTION 'Invalid idempotency_key length. Must be between 16 and 128 characters.';
    END IF;

    IF p_facility_id IS NULL OR
       p_court_id IS NULL OR
       p_customer_name IS NULL OR
       p_booking_date IS NULL OR
       p_start_time IS NULL OR
       p_duration_minutes IS NULL THEN
        RAISE EXCEPTION 'Required booking parameters (facility_id, court_id, customer_name, booking_date, start_time, duration_minutes) cannot be NULL.';
    END IF;

    IF char_length(trim(p_customer_name)) < 2 OR char_length(trim(p_customer_name)) > 100 THEN
        RAISE EXCEPTION 'Customer name must be between 2 and 100 characters.';
    END IF;

    IF trim(p_customer_name) ~* '[\r\n\t<>]' THEN
        RAISE EXCEPTION 'Customer name contains invalid characters.';
    END IF;

    IF (p_customer_phone IS NULL OR trim(p_customer_phone) = '') AND
       (p_customer_email IS NULL OR trim(p_customer_email) = '') THEN
        RAISE EXCEPTION 'At least one contact method (phone or email) is required.';
    END IF;

    IF p_customer_email IS NOT NULL AND trim(p_customer_email) != '' THEN
        IF p_customer_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' OR char_length(p_customer_email) > 255 THEN
            RAISE EXCEPTION 'Invalid customer email address format.';
        END IF;
    END IF;

    IF p_duration_minutes < 30 OR p_duration_minutes > 480 OR (p_duration_minutes % 30 != 0) THEN
        RAISE EXCEPTION 'Booking duration must be between 30 minutes and 8 hours in 30-minute intervals.';
    END IF;

    IF p_start_time <= now() THEN
        RAISE EXCEPTION 'Cannot book reservations in the past.';
    END IF;

    v_clean_provider := lower(trim(COALESCE(p_provider_name, 'paymongo')));
    IF v_clean_provider NOT IN ('paymongo', 'hitpay', 'xendit', 'manual_test') THEN
        RAISE EXCEPTION 'Unsupported payment provider: "%". Must be paymongo, hitpay, xendit, or manual_test.', v_clean_provider;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(v_clean_key, 0));

    IF p_player_id IS NULL OR p_accepted_amount IS NULL OR p_accepted_amount <= 0
       OR p_accepted_amount > 99999999.99 OR p_accepted_amount <> round(p_accepted_amount, 2) THEN
        RAISE EXCEPTION 'A verified player and an accepted booking total are required.';
    END IF;

    v_fingerprint := md5(
        p_player_id::text || '|' || round(p_accepted_amount, 2)::text || '|' ||
        p_facility_id::text || '|' ||
        p_court_id::text || '|' ||
        p_booking_date::text || '|' ||
        p_start_time::text || '|' ||
        p_duration_minutes::text || '|' ||
        lower(trim(p_customer_name)) || '|' ||
        COALESCE(trim(p_customer_phone), '') || '|' ||
        COALESCE(lower(trim(p_customer_email)), '') || '|' || v_clean_provider
    );

    SELECT * INTO v_existing_idemp
    FROM public.booking_idempotency_keys
    WHERE idempotency_key = v_clean_key;

    IF FOUND THEN
        IF v_existing_idemp.request_fingerprint != v_fingerprint THEN
            RAISE EXCEPTION 'Idempotency conflict: Key % was previously used with different booking request parameters.', v_clean_key;
        END IF;

        IF v_existing_idemp.status = 'completed' AND v_existing_idemp.response_payload IS NOT NULL THEN
            IF EXISTS (
                SELECT FROM public.reservations r
                WHERE r.id = v_existing_idemp.reservation_id
                  AND (r.status = 'confirmed' OR (r.status = 'pending' AND r.hold_expires_at > now()))
            ) THEN
                RETURN v_existing_idemp.response_payload || jsonb_build_object('idempotent_replayed', true);
            END IF;
            RAISE EXCEPTION 'Checkout hold is no longer active.' USING ERRCODE = 'P0602';
        END IF;
    END IF;

    SELECT COUNT(*) INTO v_active_holds
    FROM public.reservations
    WHERE status = 'pending'
      AND hold_expires_at > now()
      AND (
          (p_customer_phone IS NOT NULL AND customer_phone = trim(p_customer_phone)) OR
          (p_customer_email IS NOT NULL AND lower(customer_email) = lower(trim(p_customer_email)))
      );

    IF v_active_holds >= 3 THEN
        RAISE EXCEPTION 'Anti-abuse limit exceeded: Too many active pending checkout holds for this contact. Please complete or wait for existing holds to expire.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.platform_checkout_controls
        WHERE id = 1 AND new_checkouts_enabled = false
    ) THEN
        RAISE EXCEPTION 'Checkout creation is currently paused by platform controls.';
    END IF;

    SELECT default_commission_rate INTO v_commission_rate
    FROM public.platform_billing_config
    WHERE id = 1;

    IF NOT FOUND OR v_commission_rate IS NULL THEN
        v_commission_rate := 0.0500;
    END IF;

    SELECT * INTO v_facility
    FROM public.facilities
    WHERE id = p_facility_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility is not active or does not exist.';
    END IF;

    SELECT * INTO v_court
    FROM public.courts
    WHERE id = p_court_id AND facility_id = p_facility_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Court % not found in facility %.', p_court_id, p_facility_id;
    END IF;

    IF NOT v_court.is_enabled THEN
        RAISE EXCEPTION 'Court % is not currently active for bookings.', v_court.name;
    END IF;

    -- Lock court FIRST (deterministic order: courts -> reservations -> court_allocations)
    -- before expiring stale holds. Never cancel expired pending payment rows so late
    -- verified webhooks can still post to Account 2030 Customer Refund Liability.
    PERFORM public.expire_court_stale_reservations(ARRAY[p_court_id]);

    v_end_time := p_start_time + (p_duration_minutes || ' minutes')::INTERVAL;
    v_local_start := p_start_time AT TIME ZONE v_facility.timezone;
    v_local_end   := v_end_time AT TIME ZONE v_facility.timezone;

    IF v_local_start::date != p_booking_date THEN
        RAISE EXCEPTION 'Booking date (%) does not match the facility local start date (%).',
            p_booking_date, v_local_start::date;
    END IF;

    v_local_open  := date_trunc('day', v_local_start) + (v_facility.open_hour || ' hours')::INTERVAL;
    v_local_close := date_trunc('day', v_local_start) + (v_facility.close_hour || ' hours')::INTERVAL;

    IF v_local_start < v_local_open OR v_local_end > v_local_close THEN
        RAISE EXCEPTION 'Selected booking time falls outside facility operating hours (%:00 – %:00 %)',
            v_facility.open_hour, v_facility.close_hour, v_facility.timezone;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.court_blocked_times
        WHERE court_id = p_court_id
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, v_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Court is blocked for maintenance or private club event during this time slot.';
    END IF;

    v_quote := public.calculate_booking_court_quote(
        p_player_id, p_facility_id, p_court_id, p_duration_minutes
    );
    v_total_price := (v_quote->>'court_amount_due')::NUMERIC;
    IF v_total_price <> p_accepted_amount THEN
        RAISE EXCEPTION 'The booking price changed. Review the current total before continuing.'
            USING ERRCODE = 'P0171';
    END IF;
    v_commission_amount := ROUND((v_total_price * v_commission_rate), 2);
    v_owner_gross_share := v_total_price - v_commission_amount;

    v_hold_minutes := LEAST(GREATEST(COALESCE(v_facility.hold_duration_minutes, 15), 5), 30);
    v_hold_expires_at := now() + (v_hold_minutes || ' minutes')::INTERVAL;

    v_reference_code := public.generate_booking_ref();
    v_time_slot_label := to_char(v_local_start, 'HH12:MI AM') || ' – ' || to_char(v_local_end, 'HH12:MI AM');
    v_reservation_id := gen_random_uuid();
    v_payment_id := gen_random_uuid();

    INSERT INTO public.reservations (
        id, facility_id, court_id, reference_code, customer_name, customer_phone, customer_email,
        booking_date, start_time, end_time, time_slot_label, duration_minutes, price, currency,
        status, hold_expires_at, created_at, updated_at
    ) VALUES (
        v_reservation_id, p_facility_id, p_court_id, v_reference_code, trim(p_customer_name),
        NULLIF(trim(p_customer_phone), ''), NULLIF(trim(p_customer_email), ''), p_booking_date,
        p_start_time, v_end_time, v_time_slot_label, p_duration_minutes, v_total_price,
        v_facility.currency, 'pending', v_hold_expires_at, now(), now()
    );

    INSERT INTO public.payments (
        id, organization_id, facility_id, reservation_id, expected_amount, currency,
        commission_rate, commission_amount, owner_gross_share, status, provider_name,
        checkout_session_id, expires_at, verified_capture_evidence
    ) VALUES (
        v_payment_id, v_facility.organization_id, p_facility_id, v_reservation_id, v_total_price, 'PHP',
        v_commission_rate, v_commission_amount, v_owner_gross_share, 'pending', v_clean_provider,
        NULL, v_hold_expires_at,
        jsonb_build_object(
            'checkout_idempotency_key', v_clean_key,
            'hold_duration_minutes', v_hold_minutes,
            'reference_code', v_reference_code,
            'provider_name', v_clean_provider,
            'booking_court_quote', v_quote
        )
    );

    INSERT INTO public.booking_idempotency_keys (
        idempotency_key, request_fingerprint, status, facility_id, court_id, booking_date,
        start_time, reservation_id, response_payload, created_at, expires_at
    ) VALUES (
        v_clean_key, v_fingerprint, 'completed', p_facility_id, p_court_id, p_booking_date,
        p_start_time, v_reservation_id,
        jsonb_build_object(
            'success', true,
            'reservation_id', v_reservation_id,
            'payment_id', v_payment_id,
            'reference_code', v_reference_code,
            'provider_name', v_clean_provider,
            'checkout_session_id', 'cs_pending_' || replace(v_payment_id::text, '-', ''),
            'expected_amount', v_total_price,
            'booking_court_quote', v_quote,
            'currency', 'PHP',
            'commission_rate', v_commission_rate,
            'commission_amount', v_commission_amount,
            'owner_gross_share', v_owner_gross_share,
            'hold_expires_at', v_hold_expires_at,
            'time_slot_label', v_time_slot_label,
            'court_name', v_court.name
        ),
        now(), now() + INTERVAL '24 hours'
    )
    ON CONFLICT (idempotency_key) DO UPDATE
    SET response_payload = EXCLUDED.response_payload,
        reservation_id = EXCLUDED.reservation_id,
        status = 'completed';

    RETURN jsonb_build_object(
        'success', true,
        'reservation_id', v_reservation_id,
        'payment_id', v_payment_id,
        'reference_code', v_reference_code,
        'provider_name', v_clean_provider,
        'checkout_session_id', 'cs_pending_' || replace(v_payment_id::text, '-', ''),
        'expected_amount', v_total_price,
            'booking_court_quote', v_quote,
        'currency', 'PHP',
        'commission_rate', v_commission_rate,
        'commission_amount', v_commission_amount,
        'owner_gross_share', v_owner_gross_share,
        'hold_expires_at', v_hold_expires_at,
        'time_slot_label', v_time_slot_label,
        'court_name', v_court.name
    );
EXCEPTION
    WHEN exclusion_violation THEN
        RAISE EXCEPTION 'Target court slot is already reserved or held for checkout by another customer.';
END;
$$;
REVOKE ALL ON FUNCTION public.create_quoted_booking_checkout_session(TEXT, UUID, UUID, TEXT, TEXT, TEXT, DATE, TIMESTAMPTZ, INT, TEXT, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_quoted_booking_checkout_session(TEXT, UUID, UUID, TEXT, TEXT, TEXT, DATE, TIMESTAMPTZ, INT, TEXT, UUID, NUMERIC) TO service_role;

CREATE FUNCTION public.create_quoted_rental_checkout_session(
    p_idempotency_key TEXT,
    p_facility_id UUID,
    p_court_id UUID,
    p_customer_name TEXT,
    p_customer_phone TEXT,
    p_customer_email TEXT,
    p_booking_date DATE,
    p_start_time TIMESTAMPTZ,
    p_duration_minutes INT,
    p_provider_name TEXT,
    p_rentals JSONB,
    p_player_id UUID,
    p_accepted_amount NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_facility RECORD;
    v_court RECORD;
    v_end_time TIMESTAMPTZ;
    v_local_start TIMESTAMP;
    v_local_end TIMESTAMP;
    v_local_open TIMESTAMP;
    v_local_close TIMESTAMP;
    v_total_price NUMERIC(10, 2);
    v_quote JSONB;
    v_commission_rate NUMERIC(6, 4) := 0.0500;
    v_commission_amount NUMERIC(10, 2);
    v_owner_gross_share NUMERIC(10, 2);
    v_reference_code TEXT;
    v_reservation_id UUID;
    v_payment_id UUID;
    v_time_slot_label TEXT;
    v_hold_minutes INT;
    v_hold_expires_at TIMESTAMPTZ;
    v_existing_idemp RECORD;
    v_clean_provider VARCHAR(50);
    v_fingerprint TEXT;
    v_active_holds INT;
    v_entry RECORD;
    v_item public.facility_equipment_items%ROWTYPE;
    v_peak INT;
    v_rental_total NUMERIC := 0;
    v_line_total NUMERIC;
    v_lines JSONB := '[]';
    v_response JSONB;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'p_idempotency_key is required and cannot be NULL or empty.';
    END IF;

    IF length(v_clean_key) < 16 OR length(v_clean_key) > 128 THEN
        RAISE EXCEPTION 'Invalid idempotency_key length. Must be between 16 and 128 characters.';
    END IF;

    IF p_facility_id IS NULL OR
       p_court_id IS NULL OR
       p_customer_name IS NULL OR
       p_booking_date IS NULL OR
       p_start_time IS NULL OR
       p_duration_minutes IS NULL THEN
        RAISE EXCEPTION 'Required booking parameters (facility_id, court_id, customer_name, booking_date, start_time, duration_minutes) cannot be NULL.';
    END IF;

    IF char_length(trim(p_customer_name)) < 2 OR char_length(trim(p_customer_name)) > 100 THEN
        RAISE EXCEPTION 'Customer name must be between 2 and 100 characters.';
    END IF;

    IF trim(p_customer_name) ~* '[\r\n\t<>]' THEN
        RAISE EXCEPTION 'Customer name contains invalid characters.';
    END IF;

    IF (p_customer_phone IS NULL OR trim(p_customer_phone) = '') AND
       (p_customer_email IS NULL OR trim(p_customer_email) = '') THEN
        RAISE EXCEPTION 'At least one contact method (phone or email) is required.';
    END IF;

    IF p_customer_email IS NOT NULL AND trim(p_customer_email) != '' THEN
        IF p_customer_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' OR char_length(p_customer_email) > 255 THEN
            RAISE EXCEPTION 'Invalid customer email address format.';
        END IF;
    END IF;

    IF p_duration_minutes < 30 OR p_duration_minutes > 480 OR (p_duration_minutes % 30 != 0) THEN
        RAISE EXCEPTION 'Booking duration must be between 30 minutes and 8 hours in 30-minute intervals.';
    END IF;

    IF p_start_time <= now() THEN
        RAISE EXCEPTION 'Cannot book reservations in the past.';
    END IF;

    v_clean_provider := lower(trim(COALESCE(p_provider_name, 'paymongo')));
    IF v_clean_provider NOT IN ('hitpay', 'manual_test') THEN
        RAISE EXCEPTION 'Rental checkout requires a sandbox provider; received "%".', v_clean_provider;
    END IF;

    IF jsonb_typeof(p_rentals) IS DISTINCT FROM 'object' OR p_rentals = '{}'::jsonb THEN
        RAISE EXCEPTION 'Invalid rental selection.' USING ERRCODE = 'P0601';
    END IF;
    IF (SELECT count(*) FROM jsonb_each(p_rentals)) > 16 OR EXISTS (
        SELECT FROM jsonb_each_text(p_rentals) entry
        WHERE entry.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           OR entry.value !~ '^[1-9][0-9]{0,2}$'
           OR jsonb_typeof(p_rentals -> entry.key) <> 'number'
    ) THEN
        RAISE EXCEPTION 'Invalid rental selection.' USING ERRCODE = 'P0601';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(v_clean_key, 0));

    IF p_player_id IS NULL OR p_accepted_amount IS NULL OR p_accepted_amount <= 0
       OR p_accepted_amount > 99999999.99 OR p_accepted_amount <> round(p_accepted_amount, 2) THEN
        RAISE EXCEPTION 'A verified player and an accepted booking total are required.';
    END IF;

    v_fingerprint := md5(
        p_player_id::text || '|' || round(p_accepted_amount, 2)::text || '|' ||
        p_facility_id::text || '|' ||
        p_court_id::text || '|' ||
        p_booking_date::text || '|' ||
        p_start_time::text || '|' ||
        p_duration_minutes::text || '|' ||
        lower(trim(p_customer_name)) || '|' ||
        COALESCE(trim(p_customer_phone), '') || '|' ||
        COALESCE(lower(trim(p_customer_email)), '') || '|' ||
        v_clean_provider || '|' || p_rentals::text
    );

    SELECT * INTO v_existing_idemp
    FROM public.booking_idempotency_keys
    WHERE idempotency_key = v_clean_key;

    IF FOUND THEN
        IF v_existing_idemp.request_fingerprint != v_fingerprint THEN
            RAISE EXCEPTION 'Idempotency conflict: Key % was previously used with different booking request parameters.', v_clean_key;
        END IF;

        IF v_existing_idemp.status = 'completed' AND v_existing_idemp.response_payload IS NOT NULL THEN
            IF EXISTS (
                SELECT FROM public.reservations r
                WHERE r.id = v_existing_idemp.reservation_id
                  AND (r.status = 'confirmed' OR (r.status = 'pending' AND r.hold_expires_at > now()))
            ) THEN
                RETURN v_existing_idemp.response_payload || jsonb_build_object('idempotent_replayed', true);
            END IF;
            RAISE EXCEPTION 'Rental checkout hold is no longer active.' USING ERRCODE = 'P0602';
        END IF;
    END IF;

    SELECT COUNT(*) INTO v_active_holds
    FROM public.reservations
    WHERE status = 'pending'
      AND hold_expires_at > now()
      AND (
          (p_customer_phone IS NOT NULL AND customer_phone = trim(p_customer_phone)) OR
          (p_customer_email IS NOT NULL AND lower(customer_email) = lower(trim(p_customer_email)))
      );

    IF v_active_holds >= 3 THEN
        RAISE EXCEPTION 'Anti-abuse limit exceeded: Too many active pending checkout holds for this contact. Please complete or wait for existing holds to expire.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.platform_checkout_controls
        WHERE id = 1 AND new_checkouts_enabled = false
    ) THEN
        RAISE EXCEPTION 'Checkout creation is currently paused by platform controls.';
    END IF;

    SELECT default_commission_rate INTO v_commission_rate
    FROM public.platform_billing_config
    WHERE id = 1;

    IF NOT FOUND OR v_commission_rate IS NULL THEN
        v_commission_rate := 0.0500;
    END IF;

    SELECT * INTO v_facility
    FROM public.facilities
    WHERE id = p_facility_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility is not active or does not exist.';
    END IF;

    SELECT * INTO v_court
    FROM public.courts
    WHERE id = p_court_id AND facility_id = p_facility_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Court % not found in facility %.', p_court_id, p_facility_id;
    END IF;

    IF NOT v_court.is_enabled THEN
        RAISE EXCEPTION 'Court % is not currently active for bookings.', v_court.name;
    END IF;

    PERFORM public.expire_court_stale_reservations(ARRAY[p_court_id]);

    v_end_time := p_start_time + (p_duration_minutes || ' minutes')::INTERVAL;
    v_local_start := p_start_time AT TIME ZONE v_facility.timezone;
    v_local_end   := v_end_time AT TIME ZONE v_facility.timezone;

    IF v_local_start::date != p_booking_date THEN
        RAISE EXCEPTION 'Booking date (%) does not match the facility local start date (%).',
            p_booking_date, v_local_start::date;
    END IF;

    v_local_open  := date_trunc('day', v_local_start) + (v_facility.open_hour || ' hours')::INTERVAL;
    v_local_close := date_trunc('day', v_local_start) + (v_facility.close_hour || ' hours')::INTERVAL;

    IF v_local_start < v_local_open OR v_local_end > v_local_close THEN
        RAISE EXCEPTION 'Selected booking time falls outside facility operating hours (%:00 – %:00 %)',
            v_facility.open_hour, v_facility.close_hour, v_facility.timezone;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.court_blocked_times
        WHERE court_id = p_court_id
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, v_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Court is blocked for maintenance or private club event during this time slot.';
    END IF;

    -- Inventory is shared across courts. Lock items in UUID order before checking
    -- peak concurrent use. Expired holds and cancelled reservations consume no stock.
    FOR v_entry IN SELECT key::uuid AS id, value::int AS quantity
                   FROM jsonb_each_text(p_rentals) ORDER BY key LOOP
        SELECT * INTO v_item FROM public.facility_equipment_items
        WHERE id = v_entry.id AND facility_id = p_facility_id AND is_active
        FOR UPDATE;
        IF NOT FOUND OR v_item.item_type <> 'rental'
           OR v_entry.quantity > v_item.max_per_booking
           OR (cardinality(v_item.sport_types) > 0 AND NOT EXISTS (
               SELECT FROM unnest(v_item.sport_types) AS sport
               WHERE lower(sport) = lower(v_court.sport_type)
           ))
           OR (v_item.restrict_to_courts AND NOT EXISTS (
               SELECT FROM public.court_equipment_eligibility e
               WHERE e.equipment_item_id = v_item.id AND e.court_id = p_court_id
           )) THEN
            RAISE EXCEPTION 'Selected equipment is unavailable.' USING ERRCODE = 'P0601';
        END IF;

        WITH overlapping_allocations AS (
            SELECT greatest(r.start_time, p_start_time) AS starts,
                   least(r.end_time, v_end_time) AS ends, line.quantity
            FROM public.reservation_equipment_items line
            JOIN public.reservations r ON r.id = line.reservation_id
            WHERE line.equipment_item_id = v_item.id
              AND r.start_time < v_end_time AND r.end_time > p_start_time
              AND (r.status IN ('confirmed', 'completed') OR (r.status = 'pending' AND r.hold_expires_at > now()))
        ), changes AS (
            SELECT starts AS instant, quantity AS delta FROM overlapping_allocations
            UNION ALL
            SELECT ends, -quantity FROM overlapping_allocations
        ), concurrent_use AS (
            SELECT sum(sum(delta)) OVER (ORDER BY instant) AS in_use
            FROM changes GROUP BY instant
        )
        SELECT coalesce(max(in_use), 0) INTO v_peak FROM concurrent_use;

        IF v_peak + v_entry.quantity > v_item.usable_quantity THEN
            RAISE EXCEPTION 'Selected equipment has insufficient stock.' USING ERRCODE = 'P0601';
        END IF;

        v_line_total := round(v_item.unit_price * v_entry.quantity *
            CASE WHEN v_item.pricing_mode = 'per_hour' THEN p_duration_minutes / 60.0 ELSE 1 END, 2);
        v_rental_total := v_rental_total + v_line_total;
        v_lines := v_lines || jsonb_build_object('equipment_item_id', v_item.id, 'name', v_item.name,
            'quantity', v_entry.quantity, 'pricing_mode', v_item.pricing_mode,
            'unit_price', v_item.unit_price, 'line_total', v_line_total);
    END LOOP;

    v_quote := public.calculate_booking_court_quote(
        p_player_id, p_facility_id, p_court_id, p_duration_minutes
    );
    v_total_price := (v_quote->>'court_amount_due')::NUMERIC + v_rental_total;
    IF v_total_price <> p_accepted_amount THEN
        RAISE EXCEPTION 'The booking price changed. Review the current total before continuing.'
            USING ERRCODE = 'P0171';
    END IF;
    v_commission_amount := ROUND((v_total_price * v_commission_rate), 2);
    v_owner_gross_share := v_total_price - v_commission_amount;

    v_hold_minutes := LEAST(GREATEST(COALESCE(v_facility.hold_duration_minutes, 15), 5), 30);
    v_hold_expires_at := now() + (v_hold_minutes || ' minutes')::INTERVAL;

    v_reference_code := public.generate_booking_ref();
    v_time_slot_label := to_char(v_local_start, 'HH12:MI AM') || ' – ' || to_char(v_local_end, 'HH12:MI AM');
    v_reservation_id := gen_random_uuid();
    v_payment_id := gen_random_uuid();

    INSERT INTO public.reservations (
        id,
        facility_id,
        court_id,
        reference_code,
        customer_name,
        customer_phone,
        customer_email,
        booking_date,
        start_time,
        end_time,
        time_slot_label,
        duration_minutes,
        price,
        currency,
        status,
        hold_expires_at,
        created_at,
        updated_at
    ) VALUES (
        v_reservation_id,
        p_facility_id,
        p_court_id,
        v_reference_code,
        trim(p_customer_name),
        NULLIF(trim(p_customer_phone), ''),
        NULLIF(trim(p_customer_email), ''),
        p_booking_date,
        p_start_time,
        v_end_time,
        v_time_slot_label,
        p_duration_minutes,
        v_total_price,
        v_facility.currency,
        'pending',
        v_hold_expires_at,
        now(),
        now()
    );

    INSERT INTO public.reservation_equipment_items (
        reservation_id, equipment_item_id, facility_id, name, quantity, pricing_mode, unit_price, line_total
    )
    SELECT v_reservation_id, x.equipment_item_id, p_facility_id, x.name, x.quantity,
           x.pricing_mode, x.unit_price, x.line_total
    FROM jsonb_to_recordset(v_lines) AS x(
        equipment_item_id uuid, name text, quantity int, pricing_mode text, unit_price numeric, line_total numeric
    );

    INSERT INTO public.payments (
        id,
        organization_id,
        facility_id,
        reservation_id,
        expected_amount,
        currency,
        commission_rate,
        commission_amount,
        owner_gross_share,
        status,
        provider_name,
        checkout_session_id,
        expires_at,
        verified_capture_evidence
    ) VALUES (
        v_payment_id,
        v_facility.organization_id,
        p_facility_id,
        v_reservation_id,
        v_total_price,
        'PHP',
        v_commission_rate,
        v_commission_amount,
        v_owner_gross_share,
        'pending',
        v_clean_provider,
        NULL,
        v_hold_expires_at,
        jsonb_build_object(
            'checkout_idempotency_key', v_clean_key,
            'hold_duration_minutes', v_hold_minutes,
            'reference_code', v_reference_code,
            'provider_name', v_clean_provider,
            'booking_court_quote', v_quote
        )
    );

    v_response := jsonb_build_object(
        'success', true,
        'reservation_id', v_reservation_id,
        'payment_id', v_payment_id,
        'reference_code', v_reference_code,
        'provider_name', v_clean_provider,
        'checkout_session_id', 'cs_pending_' || replace(v_payment_id::text, '-', ''),
        'expected_amount', v_total_price,
            'booking_court_quote', v_quote,
        'rental_total', v_rental_total,
        'rental_items', v_lines,
        'currency', 'PHP',
        'commission_rate', v_commission_rate,
        'commission_amount', v_commission_amount,
        'owner_gross_share', v_owner_gross_share,
        'hold_expires_at', v_hold_expires_at,
        'time_slot_label', v_time_slot_label,
        'court_name', v_court.name
    );

    INSERT INTO public.booking_idempotency_keys (
        idempotency_key,
        request_fingerprint,
        status,
        facility_id,
        court_id,
        booking_date,
        start_time,
        reservation_id,
        response_payload,
        created_at,
        expires_at
    ) VALUES (
        v_clean_key,
        v_fingerprint,
        'completed',
        p_facility_id,
        p_court_id,
        p_booking_date,
        p_start_time,
        v_reservation_id,
        v_response,
        now(),
        now() + INTERVAL '24 hours'
    )
    ON CONFLICT (idempotency_key) DO UPDATE
    SET response_payload = EXCLUDED.response_payload,
        reservation_id = EXCLUDED.reservation_id,
        status = 'completed';

    RETURN v_response;
EXCEPTION
    WHEN exclusion_violation THEN
        RAISE EXCEPTION 'Target court slot is already reserved or held for checkout by another customer.';
END;
$$;
REVOKE ALL ON FUNCTION public.create_quoted_rental_checkout_session(TEXT, UUID, UUID, TEXT, TEXT, TEXT, DATE, TIMESTAMPTZ, INT, TEXT, JSONB, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_quoted_rental_checkout_session(TEXT, UUID, UUID, TEXT, TEXT, TEXT, DATE, TIMESTAMPTZ, INT, TEXT, JSONB, UUID, NUMERIC) TO service_role;

COMMIT;
