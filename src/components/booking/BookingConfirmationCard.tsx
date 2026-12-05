import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Calendar,
  MapPin,
  Download,
  ExternalLink,
  ArrowRight,
  ShieldCheck,
  User,
  Copy,
  Check,
  Printer,
  ImageDown,
  QrCode,
} from 'lucide-react';
import { CustomerConfirmationDetails } from '../../types/customerBooking';
import { getLocalDateTimeUtcMs } from '../../lib/supabaseClient';
import { BrandLogo } from '../BrandLogo';

interface BookingConfirmationCardProps {
  details: CustomerConfirmationDetails;
  onBookAnother: () => void;
  onDone: () => void;
  hideFooterActions?: boolean;
}

function toIcsUtcTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function parseStartTime12h(label: string): { hour: number; minute: number } | null {
  const match = label.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!match) return null;
  let hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  const period = match[3].toUpperCase();
  if (period === 'AM' && hour === 12) hour = 0;
  if (period === 'PM' && hour < 12) hour += 12;
  return { hour, minute };
}

function formatCheckedInTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-PH', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [text];
}

export const BookingConfirmationCard: React.FC<BookingConfirmationCardProps> = ({
  details,
  onBookAnother,
  onDone,
  hideFooterActions = false,
}) => {
  const [copiedRef, setCopiedRef] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [downloadingPng, setDownloadingPng] = useState(false);

  const hasVerifiedQrPass =
    !details.isDemo &&
    typeof details.qrPassToken === 'string' &&
    details.qrPassToken.trim().length > 0 &&
    details.passStatus !== 'revoked';

  const isCheckedIn = Boolean(details.checkedInAt) || details.passStatus === 'checked_in';
  const cur = details.currency === 'PHP' ? '₱' : details.currency || '₱';

  useEffect(() => {
    let active = true;
    if (!hasVerifiedQrPass || !details.qrPassToken) {
      setQrDataUrl(null);
      return;
    }

    QRCode.toDataURL(details.qrPassToken.trim(), {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#051332',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });

    return () => {
      active = false;
    };
  }, [hasVerifiedQrPass, details.qrPassToken]);

  const handleCopyReference = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(details.referenceCode);
      } else if (typeof document !== 'undefined') {
        const input = document.createElement('textarea');
        input.value = details.referenceCode;
        input.setAttribute('readonly', '');
        input.style.position = 'absolute';
        input.style.left = '-9999px';
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setCopiedRef(true);
      setTimeout(() => setCopiedRef(false), 2200);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  // Generate downloadable .ics calendar file
  const handleDownloadCalendar = () => {
    const title = `Court Booking: ${details.courtName} at ${details.facilityName}`;
    const desc = `Reference Code: ${details.referenceCode}\\nSport: ${details.sportType}\\nDuration: ${details.durationMinutes} mins`;
    const loc = `${details.facilityName}, ${details.facilityAddress}`;

    const cleanDate = details.bookingDate.replace(/-/g, '');
    const parsedStart = parseStartTime12h(details.timeSlotLabel || '');
    const durationMins = details.durationMinutes > 0 ? details.durationMinutes : 60;

    let dtStart = `${cleanDate}T000000Z`;
    let dtEnd = `${cleanDate}T010000Z`;
    if (parsedStart && /^\d{4}-\d{2}-\d{2}$/.test(details.bookingDate)) {
      const startMs = getLocalDateTimeUtcMs(
        details.bookingDate,
        parsedStart.hour,
        parsedStart.minute,
        'Asia/Manila'
      );
      const endMs = startMs + durationMins * 60000;
      dtStart = toIcsUtcTimestamp(startMs);
      dtEnd = toIcsUtcTimestamp(endMs);
    }

    const dtStamp = toIcsUtcTimestamp(Date.now());
    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//LockACourt//Customer Booking//EN',
      'BEGIN:VEVENT',
      `UID:${details.referenceCode}-${Date.now()}@lockacourt.com`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${title}`,
      `DESCRIPTION:${desc}`,
      `LOCATION:${loc}`,
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `LockACourt-${details.referenceCode}.ics`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Generate downloadable PNG digital booking pass using offscreen <canvas>
  const handleDownloadPassPng = async () => {
    if (typeof document === 'undefined' || downloadingPng) return;
    setDownloadingPng(true);
    try {
      const width = 900;
      const rentals = details.rentalItems || [];
      const extraRentalHeight = rentals.length > 0 ? 74 + rentals.length * 28 : 0;
      const qrSectionHeight = hasVerifiedQrPass ? 310 : 0;
      const height = 700 + extraRentalHeight + qrSectionHeight;

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Background
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);

      // Header band
      ctx.fillStyle = '#051332';
      ctx.fillRect(0, 0, width, 196);

      ctx.fillStyle = '#38BDF8';
      ctx.font = '700 18px system-ui, -apple-system, sans-serif';
      ctx.fillText('LOCKACOURT  ·  DIGITAL BOOKING PASS', 48, 56);

      ctx.fillStyle = details.isDemo ? '#FBBF24' : '#A3E635';
      ctx.font = '700 16px system-ui, -apple-system, sans-serif';
      const badgeLabel = details.isDemo
        ? 'DEMO / SIMULATED'
        : isCheckedIn
        ? 'CHECKED IN'
        : 'PAID & VERIFIED';
      const badgeWidth = ctx.measureText(badgeLabel).width + 32;
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(width - 48 - badgeWidth, 32, badgeWidth, 36);
      ctx.fillStyle = details.isDemo ? '#FBBF24' : '#A3E635';
      ctx.fillText(badgeLabel, width - 48 - badgeWidth + 16, 56);

      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(48, 86);
      ctx.lineTo(width - 48, 86);
      ctx.stroke();

      ctx.fillStyle = '#CBD5E1';
      ctx.font = '700 14px system-ui, -apple-system, sans-serif';
      ctx.fillText(details.isDemo ? 'DEMO REFERENCE CODE' : 'BOOKING REFERENCE', 48, 124);

      ctx.fillStyle = details.isDemo ? '#FBBF24' : '#38BDF8';
      ctx.font = '900 44px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(details.referenceCode, 48, 172);

      // Dashed tear line
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.moveTo(32, 214);
      ctx.lineTo(width - 32, 214);
      ctx.stroke();
      ctx.setLineDash([]);

      let y = 264;
      ctx.fillStyle = '#155DFB';
      ctx.font = '700 16px system-ui, -apple-system, sans-serif';
      ctx.fillText((details.sportType || 'Court Sport').toUpperCase(), 48, y);
      y += 38;

      ctx.fillStyle = '#0F172A';
      ctx.font = '800 32px system-ui, -apple-system, sans-serif';
      for (const line of wrapCanvasText(ctx, details.facilityName, width - 96)) {
        ctx.fillText(line, 48, y);
        y += 38;
      }

      ctx.fillStyle = '#475569';
      ctx.font = '600 20px system-ui, -apple-system, sans-serif';
      ctx.fillText(details.courtName, 48, y);
      y += 38;

      // Info cards row
      const boxY = y;
      const boxW = (width - 120) / 2;
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(48, boxY, boxW, 112);
      ctx.fillRect(48 + boxW + 24, boxY, boxW, 112);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.strokeRect(48, boxY, boxW, 112);
      ctx.strokeRect(48 + boxW + 24, boxY, boxW, 112);

      ctx.fillStyle = '#64748B';
      ctx.font = '700 13px system-ui, -apple-system, sans-serif';
      ctx.fillText('DATE & SCHEDULE', 68, boxY + 30);
      ctx.fillText('GUEST PLAYER', 68 + boxW + 24, boxY + 30);

      ctx.fillStyle = '#0F172A';
      ctx.font = '800 22px system-ui, -apple-system, sans-serif';
      ctx.fillText(details.bookingDate, 68, boxY + 62);
      ctx.fillText(details.customerName, 68 + boxW + 24, boxY + 62);

      ctx.fillStyle = '#475569';
      ctx.font = '500 16px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        `${details.timeSlotLabel} (${details.durationMinutes} mins)`,
        68,
        boxY + 90
      );
      ctx.fillText(
        details.customerPhone || details.customerEmail || 'Verified Guest',
        68 + boxW + 24,
        boxY + 90
      );

      y = boxY + 144;

      if (details.facilityAddress) {
        ctx.fillStyle = '#475569';
        ctx.font = '500 16px system-ui, -apple-system, sans-serif';
        for (const line of wrapCanvasText(ctx, `Address: ${details.facilityAddress}`, width - 96)) {
          ctx.fillText(line, 48, y);
          y += 24;
        }
        y += 12;
      }

      // Payment breakdown
      ctx.strokeStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(48, y);
      ctx.lineTo(width - 48, y);
      ctx.stroke();
      y += 32;

      if (rentals.length > 0) {
        const rentalTotal =
          details.rentalTotal !== undefined
            ? Number(details.rentalTotal)
            : rentals.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
        const courtTotal =
          details.courtTotal !== undefined
            ? Number(details.courtTotal)
            : Math.max(0, Math.round((Number(details.totalPrice) - rentalTotal) * 100) / 100);

        ctx.fillStyle = '#475569';
        ctx.font = '600 18px system-ui, -apple-system, sans-serif';
        ctx.fillText('Court Rental', 48, y);
        const ctStr = `${cur}${courtTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
        ctx.fillText(ctStr, width - 48 - ctx.measureText(ctStr).width, y);
        y += 28;

        ctx.fillText('Equipment Rental', 48, y);
        const rtStr = `${cur}${rentalTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
        ctx.fillText(rtStr, width - 48 - ctx.measureText(rtStr).width, y);
        y += 26;

        ctx.fillStyle = '#64748B';
        ctx.font = '500 16px system-ui, -apple-system, sans-serif';
        for (const item of rentals) {
          ctx.fillText(`• ${item.quantity} × ${item.name}`, 64, y);
          const ltStr = `${cur}${Number(item.line_total).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
          ctx.fillText(ltStr, width - 48 - ctx.measureText(ltStr).width, y);
          y += 26;
        }
        y += 10;
      }

      ctx.fillStyle = '#64748B';
      ctx.font = '700 20px system-ui, -apple-system, sans-serif';
      ctx.fillText('Amount Paid', 48, y + 6);

      const totalStr = `${cur}${details.totalPrice.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
      ctx.fillStyle = '#0F172A';
      ctx.font = '900 30px system-ui, -apple-system, sans-serif';
      ctx.fillText(totalStr, width - 48 - ctx.measureText(totalStr).width, y + 8);
      y += 44;

      // QR Pass section (only for verified real bookings)
      if (hasVerifiedQrPass && details.qrPassToken) {
        ctx.strokeStyle = '#E2E8F0';
        ctx.beginPath();
        ctx.moveTo(48, y);
        ctx.lineTo(width - 48, y);
        ctx.stroke();
        y += 28;

        const qrCanvas = document.createElement('canvas');
        await QRCode.toCanvas(qrCanvas, details.qrPassToken.trim(), {
          width: 210,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: { dark: '#051332', light: '#FFFFFF' },
        });

        const qrX = (width - 210) / 2;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(qrX - 10, y, 230, 230);
        ctx.strokeStyle = '#CBD5E1';
        ctx.strokeRect(qrX - 10, y, 230, 230);
        ctx.drawImage(qrCanvas, qrX, y + 10);

        ctx.fillStyle = '#475569';
        ctx.font = '600 15px system-ui, -apple-system, sans-serif';
        const caption = 'Present this QR pass at venue reception for fast check-in';
        ctx.fillText(caption, (width - ctx.measureText(caption).width) / 2, y + 260);
      }

      // Footer note
      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 14px system-ui, -apple-system, sans-serif';
      const footer = 'lockacourt.com  ·  Sports Court Reservation Platform by AratReserve';
      ctx.fillText(footer, (width - ctx.measureText(footer).width) / 2, height - 24);

      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = dataUrl;
      link.setAttribute('download', `LockACourt-Pass-${details.referenceCode}.png`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch {
      // Canvas export unavailable
    } finally {
      setDownloadingPng(false);
    }
  };

  const handlePrintPass = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    `${details.facilityName} ${details.facilityAddress}`
  )}`;

  return (
    <div className="space-y-6 max-w-xl mx-auto">
      {/* Top Success Banner */}
      <div
        className={`no-print ${
          details.isDemo ? 'bg-amber-600 shadow-amber-600/20' : 'bg-emerald-500 shadow-emerald-500/20'
        } text-white rounded-3xl p-6 sm:p-8 text-center space-y-3 shadow-lg`}
      >
        <div className="w-16 h-16 rounded-2xl bg-white/20 backdrop-blur-md flex items-center justify-center mx-auto shadow-inner">
          <CheckCircle2 className="w-10 h-10 text-white" />
        </div>
        <div>
          <span
            className={`inline-block px-3 py-1 rounded-full ${
              details.isDemo ? 'bg-amber-700/80 text-amber-100' : 'bg-emerald-600/80 text-emerald-100'
            } text-[11px] font-extrabold uppercase tracking-wider mb-1`}
          >
            {details.isDemo
              ? 'DEMO SIMULATION ONLY • NOT A PAID RESERVATION'
              : isCheckedIn
              ? 'Confirmed & Checked In'
              : 'Confirmed & Reserved'}
          </span>
          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            {details.isDemo ? 'Demo Booking Simulated' : 'Booking Confirmed!'}
          </h2>
          <p className="text-xs sm:text-sm text-white/90 mt-1 max-w-sm mx-auto">
            {details.isDemo
              ? 'This is a fictional demonstration booking pass. No real transaction occurred and no court was reserved.'
              : 'Your court is officially booked. Present this digital pass or your reference code upon arrival.'}
          </p>
        </div>
      </div>

      {/* Official Booking Pass Ticket */}
      <div className="printable-booking-pass bg-white border border-slate-200 rounded-3xl overflow-hidden shadow-sm">
        {/* Ticket Header */}
        <div className="p-6 bg-[#051332] text-white space-y-4">
          <div className="flex items-center justify-between gap-3">
            <BrandLogo variant="confirmation" surface="dark" />
            <div className="px-3 py-1.5 rounded-xl bg-white/10 backdrop-blur-md text-xs font-bold flex items-center gap-1.5">
              <ShieldCheck
                className={`w-4 h-4 ${details.isDemo ? 'text-amber-400' : 'text-[#A3E635]'}`}
              />
              <span>{details.isDemo ? 'DEMO / SIMULATED' : 'Paid & Verified'}</span>
            </div>
          </div>
          <div className="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-widest text-slate-300">
                {details.isDemo ? 'Demo Reference Code' : 'Booking Reference'}
              </div>
              <div
                className={`text-xl sm:text-2xl font-black font-mono tracking-wider ${
                  details.isDemo ? 'text-amber-400' : 'text-[#38BDF8]'
                }`}
              >
                {details.referenceCode}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyReference}
              data-testid="copy-booking-ref-btn"
              className="no-print px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copiedRef ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#A3E635]" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Ref</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Perforated Divider Simulation */}
        <div className="relative h-4 bg-slate-100 flex items-center justify-between px-2">
          <div className="w-4 h-4 rounded-full bg-white -ml-4" />
          <div className="flex-1 border-b-2 border-dashed border-slate-300 mx-2" />
          <div className="w-4 h-4 rounded-full bg-white -mr-4" />
        </div>

        {/* Ticket Content */}
        <div className="p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 bg-blue-50 px-2 py-0.5 rounded-md">
                {details.sportType}
              </span>
              <h3 className="text-lg font-extrabold text-slate-900 mt-1">
                {details.facilityName}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">{details.courtName}</p>
            </div>
            {isCheckedIn && (
              <span className="shrink-0 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">
                Checked In
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-blue-600" />
                <span>Date & Schedule</span>
              </div>
              <div className="font-extrabold text-slate-900">{details.bookingDate}</div>
              <div className="text-slate-600 font-medium">
                {details.timeSlotLabel} ({details.durationMinutes} mins)
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                <User className="w-3.5 h-3.5 text-blue-600" />
                <span>Guest Player</span>
              </div>
              <div className="font-extrabold text-slate-900">{details.customerName}</div>
              <div className="text-slate-600 font-medium truncate">
                {details.customerPhone || details.customerEmail || 'Guest'}
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-start gap-2 text-xs text-slate-600">
            <MapPin className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <span>{details.facilityAddress || 'Location details available on Google Maps'}</span>
          </div>

          {details.rentalItems && details.rentalItems.length > 0 && (() => {
            const rentalTotal =
              details.rentalTotal !== undefined
                ? Number(details.rentalTotal)
                : details.rentalItems.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
            const courtTotal =
              details.courtTotal !== undefined
                ? Number(details.courtTotal)
                : Math.max(0, Math.round((Number(details.totalPrice) - rentalTotal) * 100) / 100);
            return (
              <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-slate-600 font-semibold">
                  <span>Court Rental</span>
                  <span>{cur}{courtTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex items-center justify-between text-slate-600 font-semibold">
                  <span>Equipment Rental</span>
                  <span>{cur}{rentalTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="pl-2 border-l-2 border-slate-200 space-y-1">
                  {details.rentalItems.map((item) => (
                    <div
                      key={item.equipment_item_id || item.name}
                      className="flex items-center justify-between text-[11px] text-slate-500"
                    >
                      <span>{item.quantity} × {item.name}</span>
                      <span>{cur}{Number(item.line_total).toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500">Amount Paid</span>
            <span className="text-lg font-black text-slate-900">
              {cur}
              {details.totalPrice.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
            </span>
          </div>

          {/* Scannable Digital QR Check-In Pass (ONLY for authoritatively verified real bookings) */}
          {hasVerifiedQrPass && (
            <div
              data-testid="booking-qr-pass-section"
              className="pt-4 border-t border-dashed border-slate-200 flex flex-col items-center text-center space-y-2.5"
            >
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <QrCode className="w-3.5 h-3.5 text-[#155DFB]" />
                <span>Venue Check-In QR Pass</span>
              </div>
              <div className="p-3 bg-white border border-slate-200 rounded-2xl shadow-xs">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`Check-in QR code for booking ${details.referenceCode}`}
                    className="w-44 h-44 block"
                  />
                ) : (
                  <div className="w-44 h-44 bg-slate-50 rounded-xl flex items-center justify-center text-[11px] text-slate-400 font-semibold">
                    Preparing QR Pass...
                  </div>
                )}
              </div>
              {isCheckedIn && details.checkedInAt ? (
                <p className="text-[11px] font-semibold text-emerald-700">
                  Checked in on {formatCheckedInTime(details.checkedInAt)}
                </p>
              ) : (
                <p className="text-[11px] text-slate-500 max-w-xs">
                  Show this QR code to facility staff upon arrival for quick check-in verification.
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pass Export & Print Actions */}
      <div className="no-print grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={handleDownloadPassPng}
          disabled={downloadingPng}
          data-testid="download-pass-png-btn"
          className="py-3 px-4 rounded-2xl bg-[#051332] hover:bg-[#0a2152] disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
        >
          <ImageDown className="w-4 h-4 text-[#38BDF8]" />
          <span>{downloadingPng ? 'Preparing PNG...' : 'Download Pass (PNG)'}</span>
        </button>

        <button
          type="button"
          onClick={handlePrintPass}
          data-testid="print-pass-btn"
          className="py-3 px-4 rounded-2xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
        >
          <Printer className="w-4 h-4 text-slate-700" />
          <span>Print Pass</span>
        </button>
      </div>

      {/* Helpful Actions (Calendar Export, Map Directions) */}
      <div className="no-print grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={handleDownloadCalendar}
          className="py-3 px-4 rounded-2xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
        >
          <Download className="w-4 h-4 text-blue-600" />
          <span>Add to Calendar (.ics)</span>
        </button>

        <a
          href={googleMapsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="py-3 px-4 rounded-2xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-bold flex items-center justify-center gap-2 transition-colors shadow-xs"
        >
          <ExternalLink className="w-4 h-4 text-emerald-600" />
          <span>Directions in Google Maps</span>
        </a>
      </div>

      {/* Footer Return Buttons */}
      {!hideFooterActions && (
        <div className="no-print pt-2 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBookAnother}
            className="px-5 py-3 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            Book Another Court
          </button>
          <button
            type="button"
            onClick={onDone}
            className="px-6 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-extrabold flex items-center gap-2 transition-colors cursor-pointer"
          >
            <span>Return to Directory</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
