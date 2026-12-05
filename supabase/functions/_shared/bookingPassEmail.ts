// ==============================================================================
// LockaCourt (AratReserve) — Booking Pass & OTP Transactional Email Helper
// File: supabase/functions/_shared/bookingPassEmail.ts
//
// Runtime: Compatible with both Supabase Edge Functions (Deno) and Node.js (tsx).
// Uses Resend HTTP API when RESEND_API_KEY is configured.
// - All dynamic strings are strictly HTML-escaped before template insertion.
// - Confirmation emails are idempotent via public.booking_email_deliveries.
// - Email failures NEVER throw or invalidate a confirmed reservation.
// ==============================================================================

export interface EmailFetchLike {
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export interface SupabaseEmailAdminLike {
  from: (table: string) => any;
}

export interface RentalEmailItem {
  name: string;
  quantity: number;
  line_total: number;
}

export interface BookingConfirmationEmailData {
  reservationId: string;
  referenceCode: string;
  recipientEmail: string;
  customerName: string;
  facilityName: string;
  facilityAddress?: string;
  courtName: string;
  sportType?: string;
  bookingDate: string;
  timeSlotLabel: string;
  durationMinutes: number;
  currency?: string;
  totalPrice: number;
  courtTotal?: number;
  rentalTotal?: number;
  rentalItems?: RentalEmailItem[];
  qrPassToken: string;
  qrPngBase64?: string;
  appBaseUrl?: string;
}

export function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeBaseUrl(raw?: string): string {
  const fallback = 'https://lockacourt.com';
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return fallback;
    }
    return parsed.origin;
  } catch {
    return fallback;
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const enc = new TextEncoder();
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length || aBytes.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

export function buildBookingRecoveryUrl(referenceCode: string, appBaseUrl?: string): string {
  const origin = sanitizeBaseUrl(appBaseUrl);
  return `${origin}/find-booking?ref=${encodeURIComponent(referenceCode.trim().toUpperCase())}`;
}

function formatMoney(amount: number, currency?: string): string {
  const symbol = currency === 'PHP' || !currency ? '₱' : currency;
  const safeAmt = Number.isFinite(amount) ? amount : 0;
  return `${symbol}${safeAmt.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function buildBookingConfirmationEmailHtml(data: BookingConfirmationEmailData): string {
  const recoveryUrl = buildBookingRecoveryUrl(data.referenceCode, data.appBaseUrl);
  const rentals = Array.isArray(data.rentalItems) ? data.rentalItems : [];
  const rentalTotal =
    data.rentalTotal !== undefined
      ? Number(data.rentalTotal)
      : rentals.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
  const courtTotal =
    data.courtTotal !== undefined
      ? Number(data.courtTotal)
      : Math.max(0, Math.round((Number(data.totalPrice) - rentalTotal) * 100) / 100);

  const rentalRowsHtml =
    rentals.length > 0
      ? `
        <tr>
          <td colspan="2" style="padding:12px 0 4px 0;border-top:1px solid #e2e8f0;font-size:12px;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:0.05em;">
            Equipment Rentals
          </td>
        </tr>
        ${rentals
          .map(
            (item) => `
          <tr>
            <td style="padding:4px 0;font-size:13px;color:#334155;">${escapeHtml(item.quantity)} &times; ${escapeHtml(item.name)}</td>
            <td align="right" style="padding:4px 0;font-size:13px;color:#0f172a;font-weight:600;">${escapeHtml(formatMoney(item.line_total, data.currency))}</td>
          </tr>`
          )
          .join('')}
        <tr>
          <td style="padding:8px 0 2px 0;border-top:1px dashed #cbd5e1;font-size:13px;color:#475569;">Court Rental</td>
          <td align="right" style="padding:8px 0 2px 0;border-top:1px dashed #cbd5e1;font-size:13px;color:#0f172a;font-weight:600;">${escapeHtml(formatMoney(courtTotal, data.currency))}</td>
        </tr>
        <tr>
          <td style="padding:2px 0 6px 0;font-size:13px;color:#475569;">Equipment Subtotal</td>
          <td align="right" style="padding:2px 0 6px 0;font-size:13px;color:#0f172a;font-weight:600;">${escapeHtml(formatMoney(rentalTotal, data.currency))}</td>
        </tr>`
      : '';

  const qrBlockHtml = data.qrPngBase64
    ? `
      <div style="margin:20px 0;padding:18px;border:1px solid #e2e8f0;border-radius:14px;background:#f8fafc;text-align:center;">
        <p style="margin:0 0 10px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#475569;">
          Venue Check-In QR Pass
        </p>
        <img src="cid:lockacourt-qr-pass" alt="LockACourt QR Booking Pass" width="180" height="180" style="display:block;margin:0 auto;border-radius:8px;background:#ffffff;padding:8px;border:1px solid #e2e8f0;" />
        <p style="margin:10px 0 0 0;font-size:11px;color:#64748b;">
          Present this QR code or reference <strong>${escapeHtml(data.referenceCode)}</strong> at the venue front desk.
        </p>
      </div>`
    : `
      <div style="margin:20px 0;padding:16px;border:1px solid #dbeafe;border-radius:14px;background:#eff6ff;text-align:center;">
        <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#1d4ed8;">
          Digital QR Pass Ready
        </p>
        <p style="margin:0;font-size:12px;color:#1e3a8a;line-height:1.5;">
          Open your live scannable QR pass anytime using the button below and verifying your booking email or phone.
        </p>
      </div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>LockACourt Booking Confirmed - ${escapeHtml(data.referenceCode)}</title>
</head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e2e8f0;">
    <tr>
      <td style="background:#051332;padding:24px 28px;color:#ffffff;">
        <p style="margin:0;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#38bdf8;">
          LockACourt &middot; Paid &amp; Verified
        </p>
        <h1 style="margin:6px 0 0 0;font-size:22px;font-weight:800;line-height:1.25;">
          Booking Confirmed!
        </h1>
        <p style="margin:12px 0 0 0;font-size:12px;color:#cbd5e1;">
          Booking Reference:
          <strong style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:16px;color:#38bdf8;letter-spacing:0.06em;">
            ${escapeHtml(data.referenceCode)}
          </strong>
        </p>
      </td>
    </tr>
    <tr>
      <td style="padding:24px 28px;">
        <p style="margin:0 0 16px 0;font-size:14px;line-height:1.5;color:#334155;">
          Hi ${escapeHtml(data.customerName || 'Player')}, your payment has been verified and your court reservation is officially confirmed.
        </p>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;">
          <tr>
            <td style="padding:4px 0;font-size:12px;color:#64748b;">Venue</td>
            <td align="right" style="padding:4px 0;font-size:13px;font-weight:700;color:#0f172a;">${escapeHtml(data.facilityName)}</td>
          </tr>
          ${
            data.facilityAddress
              ? `<tr>
            <td style="padding:4px 0;font-size:12px;color:#64748b;">Address</td>
            <td align="right" style="padding:4px 0;font-size:12px;color:#334155;">${escapeHtml(data.facilityAddress)}</td>
          </tr>`
              : ''
          }
          <tr>
            <td style="padding:4px 0;font-size:12px;color:#64748b;">Court</td>
            <td align="right" style="padding:4px 0;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(data.courtName)}${data.sportType ? ` (${escapeHtml(data.sportType)})` : ''}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;font-size:12px;color:#64748b;">Date</td>
            <td align="right" style="padding:4px 0;font-size:13px;font-weight:700;color:#0f172a;">${escapeHtml(data.bookingDate)}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;font-size:12px;color:#64748b;">Schedule</td>
            <td align="right" style="padding:4px 0;font-size:13px;color:#0f172a;">${escapeHtml(data.timeSlotLabel)} (${escapeHtml(data.durationMinutes)} mins)</td>
          </tr>
          ${rentalRowsHtml}
          <tr>
            <td style="padding:10px 0 2px 0;border-top:1px solid #cbd5e1;font-size:13px;font-weight:700;color:#0f172a;">Total Paid</td>
            <td align="right" style="padding:10px 0 2px 0;border-top:1px solid #cbd5e1;font-size:16px;font-weight:800;color:#059669;">${escapeHtml(formatMoney(data.totalPrice, data.currency))}</td>
          </tr>
        </table>

        ${qrBlockHtml}

        <div style="text-align:center;margin:22px 0 8px 0;">
          <a href="${escapeHtml(recoveryUrl)}" style="display:inline-block;padding:12px 24px;background:#155dfb;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;border-radius:10px;">
            View &amp; Download Digital QR Pass
          </a>
        </div>
        <p style="margin:12px 0 0 0;font-size:11px;text-align:center;color:#64748b;line-height:1.45;">
          Need to pull up your booking later? Visit LockACourt &rarr; <strong>Find My Booking</strong> with reference
          <strong>${escapeHtml(data.referenceCode)}</strong> and your booking contact.
        </p>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;text-align:center;font-size:11px;color:#94a3b8;">
        LockACourt by AratReserve &middot; Automated booking confirmation
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildBookingConfirmationEmailText(data: BookingConfirmationEmailData): string {
  const recoveryUrl = buildBookingRecoveryUrl(data.referenceCode, data.appBaseUrl);
  const rentals = Array.isArray(data.rentalItems) ? data.rentalItems : [];
  const rentalLines =
    rentals.length > 0
      ? [
          '',
          'Equipment Rentals:',
          ...rentals.map(
            (r) => `- ${r.quantity} x ${r.name}: ${formatMoney(r.line_total, data.currency)}`
          ),
        ]
      : [];

  return [
    'LockACourt - Booking Confirmed!',
    '',
    `Hi ${data.customerName || 'Player'},`,
    'Your payment has been verified and your court reservation is confirmed.',
    '',
    `Booking Reference: ${data.referenceCode}`,
    `Venue: ${data.facilityName}`,
    data.facilityAddress ? `Address: ${data.facilityAddress}` : '',
    `Court: ${data.courtName}${data.sportType ? ` (${data.sportType})` : ''}`,
    `Date: ${data.bookingDate}`,
    `Schedule: ${data.timeSlotLabel} (${data.durationMinutes} mins)`,
    ...rentalLines,
    `Total Paid: ${formatMoney(data.totalPrice, data.currency)}`,
    '',
    'Retrieve your scannable QR pass anytime:',
    recoveryUrl,
    '',
    'Present your QR pass or booking reference at the venue upon arrival.',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

export interface SendConfirmationEmailResult {
  status: 'sent' | 'already_sent' | 'already_sending' | 'skipped_unconfigured' | 'failed' | 'skipped_no_email';
  duplicate: boolean;
  providerMessageId?: string;
  error?: string;
}

/**
 * Sends a booking confirmation email strictly once per (reservation_id, 'booking_confirmation').
 * Never throws; email delivery failure will never invalidate a confirmed reservation.
 */
export async function sendBookingConfirmationEmailIdempotent(params: {
  supabaseAdmin: SupabaseEmailAdminLike;
  env: Record<string, string | undefined>;
  data: BookingConfirmationEmailData;
  fetchFn?: EmailFetchLike;
}): Promise<SendConfirmationEmailResult> {
  const cleanEmail = (params.data.recipientEmail || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    return { status: 'skipped_no_email', duplicate: false };
  }

  const fetchFn = params.fetchFn || globalThis.fetch;
  const recipientHash = await sha256Hex(cleanEmail);
  const resendApiKey = (params.env.RESEND_API_KEY || '').trim();
  const fromAddress = (
    params.env.BOOKING_EMAIL_FROM || 'LockACourt <bookings@lockacourt.com>'
  ).trim();
  const nowIso = new Date().toISOString();

  let deliveryId: string | null = null;

  try {
    // 1. Attempt atomic claim via UNIQUE (reservation_id, email_type)
    const { data: inserted, error: insertErr } = await params.supabaseAdmin
      .from('booking_email_deliveries')
      .insert({
        reservation_id: params.data.reservationId,
        email_type: 'booking_confirmation',
        recipient_hash: recipientHash,
        provider_name: 'resend',
        status: resendApiKey ? 'sending' : 'skipped_unconfigured',
        attempt_count: 1,
        last_error: resendApiKey ? null : 'RESEND_API_KEY not configured',
        updated_at: nowIso,
      })
      .select('id')
      .single();

    if (insertErr) {
      if (insertErr.code !== '23505') {
        console.error('[bookingPassEmail] Unable to insert delivery row:', insertErr.message);
        return {
          status: 'failed',
          duplicate: false,
          error: 'Unable to record email delivery state.',
        };
      }

      // Row already exists — inspect status for strict idempotency
      const { data: existing, error: fetchErr } = await params.supabaseAdmin
        .from('booking_email_deliveries')
        .select('id, status, attempt_count, provider_message_id, updated_at')
        .eq('reservation_id', params.data.reservationId)
        .eq('email_type', 'booking_confirmation')
        .maybeSingle();

      if (fetchErr || !existing) {
        return { status: 'failed', duplicate: false, error: 'Failed to read delivery record.' };
      }

      if (existing.status === 'sent') {
        return {
          status: 'already_sent',
          duplicate: true,
          providerMessageId: existing.provider_message_id || undefined,
        };
      }

      if (existing.status === 'sending') {
        const ageMs = Date.now() - Date.parse(existing.updated_at || nowIso);
        if (Number.isFinite(ageMs) && ageMs < 60_000) {
          return { status: 'already_sending', duplicate: true };
        }
      }

      if (!resendApiKey) {
        return { status: 'skipped_unconfigured', duplicate: true };
      }

      // Re-claim failed or stale sending row atomically
      const { data: reclaimed, error: reclaimErr } = await params.supabaseAdmin
        .from('booking_email_deliveries')
        .update({
          status: 'sending',
          attempt_count: Number(existing.attempt_count || 1) + 1,
          last_error: null,
          updated_at: nowIso,
        })
        .eq('id', existing.id)
        .eq('status', existing.status)
        .select('id')
        .maybeSingle();

      if (reclaimErr || !reclaimed) {
        return { status: 'already_sending', duplicate: true };
      }
      deliveryId = reclaimed.id;
    } else {
      deliveryId = inserted?.id || null;
      if (!resendApiKey) {
        return { status: 'skipped_unconfigured', duplicate: false };
      }
    }

    // 2. Dispatch email via Resend REST API with timeout
    const html = buildBookingConfirmationEmailHtml({
      ...params.data,
      appBaseUrl: params.data.appBaseUrl || params.env.APP_BASE_URL,
    });
    const text = buildBookingConfirmationEmailText({
      ...params.data,
      appBaseUrl: params.data.appBaseUrl || params.env.APP_BASE_URL,
    });

    const payload: Record<string, unknown> = {
      from: fromAddress,
      to: [cleanEmail],
      subject: `Booking Confirmed: ${params.data.referenceCode} — ${params.data.facilityName}`,
      html,
      text,
      headers: {
        'X-Entity-Ref-ID': `lockacourt-booking-${params.data.reservationId}`,
      },
    };

    if (params.data.qrPngBase64) {
      payload.attachments = [
        {
          filename: `LockACourt-QR-${params.data.referenceCode}.png`,
          content: params.data.qrPngBase64,
          content_id: 'lockacourt-qr-pass',
        },
      ];
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    let res: Response;
    try {
      res = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `booking-confirm-${params.data.reservationId}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const resJson = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const errMsg = `Email provider returned status ${res.status}.`;
      if (deliveryId) {
        await params.supabaseAdmin
          .from('booking_email_deliveries')
          .update({
            status: 'failed',
            last_error: errMsg,
            updated_at: new Date().toISOString(),
          })
          .eq('id', deliveryId);
      }
      return { status: 'failed', duplicate: false, error: errMsg };
    }

    const messageId = String(resJson?.id || '').trim() || undefined;
    if (deliveryId) {
      await params.supabaseAdmin
        .from('booking_email_deliveries')
        .update({
          status: 'sent',
          provider_message_id: messageId || null,
          sent_at: new Date().toISOString(),
          last_error: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', deliveryId);
    }

    return { status: 'sent', duplicate: false, providerMessageId: messageId };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message.slice(0, 240) : 'Email delivery exception';
    console.error('[bookingPassEmail] Non-fatal confirmation email error:', errMsg);
    if (deliveryId) {
      try {
        await params.supabaseAdmin
          .from('booking_email_deliveries')
          .update({
            status: 'failed',
            last_error: errMsg,
            updated_at: new Date().toISOString(),
          })
          .eq('id', deliveryId);
      } catch {
        // Never allow secondary log errors to throw
      }
    }
    return { status: 'failed', duplicate: false, error: errMsg };
  }
}

export async function sendRecoveryOtpEmail(params: {
  env: Record<string, string | undefined>;
  recipientEmail: string;
  otpCode: string;
  expiresMinutes?: number;
  fetchFn?: EmailFetchLike;
}): Promise<{ sent: boolean; skipped?: boolean; error?: string }> {
  const resendApiKey = (params.env.RESEND_API_KEY || '').trim();
  if (!resendApiKey) {
    return { sent: false, skipped: true, error: 'RESEND_API_KEY not configured.' };
  }

  const fromAddress = (
    params.env.BOOKING_EMAIL_FROM || 'LockACourt <bookings@lockacourt.com>'
  ).trim();
  const expiresMins = params.expiresMinutes ?? 10;
  const safeCode = escapeHtml(params.otpCode);
  const fetchFn = params.fetchFn || globalThis.fetch;

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>LockACourt Verification Code</title></head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;">
    <tr>
      <td style="background:#051332;padding:20px 24px;color:#ffffff;">
        <p style="margin:0;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#38bdf8;">LockACourt Booking Recovery</p>
        <h1 style="margin:6px 0 0 0;font-size:19px;font-weight:800;">Your Verification Code</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;text-align:center;">
        <p style="margin:0 0 16px 0;font-size:13px;color:#334155;line-height:1.5;">
          Enter this one-time code on LockACourt to view your court bookings and digital QR passes:
        </p>
        <div style="display:inline-block;padding:14px 28px;border-radius:12px;background:#f8fafc;border:1px solid #cbd5e1;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;font-weight:900;letter-spacing:0.25em;color:#051332;">
          ${safeCode}
        </div>
        <p style="margin:16px 0 0 0;font-size:12px;color:#64748b;">
          This code expires in <strong>${escapeHtml(expiresMins)} minutes</strong> and can only be used once. If you did not request this, you can safely ignore this email.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = `Your LockACourt booking recovery code is: ${params.otpCode}\n\nThis code expires in ${expiresMins} minutes and can only be used once. If you did not request this code, you can ignore this email.`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    let res: Response;
    try {
      res = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [params.recipientEmail.trim().toLowerCase()],
          subject: 'Your LockACourt Booking Recovery Code',
          html,
          text,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      return { sent: false, error: `Email provider returned status ${res.status}.` };
    }
    return { sent: true };
  } catch (err: unknown) {
    return {
      sent: false,
      error: err instanceof Error ? err.message.slice(0, 200) : 'OTP email delivery failed.',
    };
  }
}
