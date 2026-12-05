// ==============================================================================
// LockaCourt (AratReserve) — Email OTP Booking Recovery Edge Function
// Endpoint: POST /recover-bookings
// ==============================================================================

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { corsHeaders, handleRecoverBookingsRequest } from './handler.ts';

serve(async (req: Request, connInfo: { remoteAddr?: { transport?: string; hostname?: string } }) => {
  const env = Deno.env.toObject();
  const supabaseUrl = env.SUPABASE_URL || '';
  const supabaseServiceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const trustedProxyIpHeader = env.TRUSTED_PROXY_IP_HEADER || '';
  const parsedHops = Number(env.TRUSTED_PROXY_HOPS || '');
  const trustedProxyHops = Number.isFinite(parsedHops) && parsedHops >= 1 ? parsedHops : undefined;
  const remoteAddr =
    connInfo?.remoteAddr && typeof connInfo.remoteAddr.hostname === 'string'
      ? connInfo.remoteAddr.hostname
      : undefined;

  if (!supabaseUrl || !supabaseServiceKey) {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: corsHeaders });
    }
    return new Response(
      JSON.stringify({ success: false, error: 'Booking recovery service is temporarily unavailable.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

  return handleRecoverBookingsRequest(req, {
    supabaseAdmin,
    env,
    remoteAddr,
    trustedProxyIpHeader,
    trustedProxyHops,
  });
});
