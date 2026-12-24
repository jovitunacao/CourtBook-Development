-- Local QA only. Apply after the regular migrations to a disposable database.
CREATE TABLE public.qa_booking_discount_scope (
    user_id UUID NOT NULL REFERENCES auth.users(id),
    facility_id UUID NOT NULL REFERENCES public.facilities(id),
    PRIMARY KEY (user_id, facility_id)
);
REVOKE ALL ON public.qa_booking_discount_scope FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.qa_booking_discount_quote(
    p_facility_id UUID,
    p_court_id UUID,
    p_duration_minutes INT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_base NUMERIC(10, 2);
    v_benefit JSONB;
BEGIN
    IF p_duration_minutes IS NULL OR p_duration_minutes NOT BETWEEN 30 AND 480
       OR p_duration_minutes % 30 <> 0 THEN
        RAISE EXCEPTION 'Invalid booking duration.';
    END IF;

    SELECT ROUND(c.hourly_rate * p_duration_minutes / 60.0, 2)
    INTO STRICT v_base
    FROM public.courts c
    JOIN public.facilities f ON f.id = c.facility_id
    WHERE c.id = p_court_id AND c.facility_id = p_facility_id
      AND c.is_enabled AND f.is_active;

    v_benefit := public.preview_booking_membership_benefit(p_facility_id, p_court_id, v_base);
    IF (v_benefit->>'eligible')::BOOLEAN
       AND (v_benefit->>'preview_final_amount')::NUMERIC > 0
       AND EXISTS (
           SELECT 1 FROM public.qa_booking_discount_scope
           WHERE user_id = auth.uid() AND facility_id = p_facility_id
       ) THEN
        RETURN v_benefit || jsonb_build_object(
            'preview_only', false,
            'live_deduction_enabled', true,
            'court_amount_due', (v_benefit->>'preview_final_amount')::NUMERIC
        );
    END IF;

    RETURN v_benefit || jsonb_build_object('court_amount_due', v_base);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.qa_booking_discount_quote(UUID, UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.qa_booking_discount_quote(UUID, UUID, INT) TO authenticated;
