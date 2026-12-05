// ==============================================================================
// LockaCourt (AratReserve) — Authenticated Venue QR Verification & Check-In
// Endpoint: POST /verify-checkin
// ==============================================================================

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { buildAuthenticatedCorsHeaders, handleVerifyCheckinRequest } from './handler.ts';

serve(async (req: Request) => {
  const env = Deno.env.toObject();
  const corsHeaders = buildAuthenticatedCorsHeaders(req, env);
  const supabaseUrl = env.SUPABASE_URL || '';
  const supabaseServiceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!supabaseUrl || !supabaseServiceKey) {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: corsHeaders });
    }
    return new Response(
      JSON.stringify({ success: false, error: 'Check-in service is temporarily unavailable.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

  return handleVerifyCheckinRequest(req, {
    supabaseAdmin,
    env,
  });
});
