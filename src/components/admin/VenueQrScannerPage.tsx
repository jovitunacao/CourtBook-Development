import React, { useEffect, useRef, useState, useCallback } from 'react';
import jsQR from 'jsqr';
import {
  QrCode,
  Camera,
  CameraOff,
  RefreshCw,
  Search,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Calendar,
  User,
  Package,
  Loader2,
  RotateCcw,
  Award,
  Trophy,
} from 'lucide-react';
import {
  verifyVenueCheckinPass,
  confirmVenueCheckin,
  type VerifyVenueCheckinResult,
} from '../../lib/supabaseClient';
import { checkinOpenPlayParticipant } from '../../lib/openPlayLiveService';
import {
  verifyEcosystemQrPass,
  type EcosystemQrVerificationResult,
} from '../../lib/clubsService';

interface VenueQrScannerPageProps {
  facilityId: string;
  facilityName: string;
  isLiveFacility: boolean;
}

interface RecentScanEntry {
  id: string;
  referenceCode: string;
  customerName: string;
  outcome: 'checked_in' | 'verified' | 'rejected';
  label: string;
  timestamp: string;
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-PH', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const VenueQrScannerPage: React.FC<VenueQrScannerPageProps> = ({
  facilityId,
  facilityName,
  isLiveFacility,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scanSummaryRef = useRef<HTMLDialogElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDecodedRef = useRef<{ value: string; at: number } | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  const [manualRef, setManualRef] = useState('');
  const [activeCredential, setActiveCredential] = useState<{
    qr_token?: string;
    reference_code?: string;
  } | null>(null);

  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyVenueCheckinResult | null>(null);
  const [ecosystemResult, setEcosystemResult] = useState<EcosystemQrVerificationResult | null>(null);
  const [openPlayResult, setOpenPlayResult] = useState<{
    success: boolean;
    codeLabel: string;
    attendance_status?: string;
    checked_in_at?: string;
    error?: string;
  } | null>(null);

  useEffect(() => {
    const dialog = scanSummaryRef.current;
    if (verifyResult?.valid_for_checkin && verifyResult.booking?.payment_verified && dialog && !dialog.open) {
      dialog.showModal();
    }
  }, [verifyResult]);

  const [confirming, setConfirming] = useState(false);
  const [checkinMessage, setCheckinMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>([]);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const runVerification = useCallback(
    async (credential: { qr_token?: string; reference_code?: string }) => {
      if (!facilityId || !isLiveFacility) return;
      setVerifying(true);
      setCheckinMessage(null);
      setVerifyResult(null);
      setEcosystemResult(null);
      setOpenPlayResult(null);
      setActiveCredential(credential);

      try {
        const raw = (credential.qr_token || credential.reference_code || '').trim();

        // 1. Unified Player Identity (LCPID_) or Club Membership (LCMEM_) verification
        if (raw.startsWith('LCPID_') || raw.startsWith('LCMEM_')) {
          const ecoRes = await verifyEcosystemQrPass(facilityId, raw);
          setEcosystemResult(ecoRes);
          setRecentScans((prev) => [
            {
              id: `${Date.now()}-eco`,
              referenceCode: ecoRes.membership_code || (raw.startsWith('LCPID_') ? 'Player ID' : 'Club Pass'),
              customerName: ecoRes.display_name || ecoRes.member_name || 'Member',
              outcome: ecoRes.valid ? 'verified' : 'rejected',
              label: ecoRes.valid
                ? ecoRes.qr_type === 'club_membership'
                  ? `Club: ${ecoRes.club_name}`
                  : 'Verified Player ID'
                : ecoRes.error || 'Invalid Pass',
              timestamp: new Date().toLocaleTimeString('en-PH', {
                hour: 'numeric',
                minute: '2-digit',
              }),
            },
            ...prev.slice(0, 9),
          ]);
          return;
        }

        // 2. Open Play Attendance Check-In (LCOP_ or OP-XXXXXX)
        if (raw.startsWith('LCOP_') || raw.startsWith('OP-')) {
          const isToken = raw.startsWith('LCOP_');
          const opRes = await checkinOpenPlayParticipant({
            facilityId,
            qrToken: isToken ? raw : null,
            confirmationCode: !isToken ? raw : null,
          });
          setOpenPlayResult({
            success: opRes.success,
            codeLabel: isToken ? 'Open Play QR Pass' : raw,
            attendance_status: opRes.attendance_status,
            checked_in_at: opRes.checked_in_at,
            error: opRes.error,
          });
          setRecentScans((prev) => [
            {
              id: `${Date.now()}-op`,
              referenceCode: isToken ? 'LCOP QR' : raw,
              customerName: 'Open Play Player',
              outcome: opRes.success ? 'checked_in' : 'rejected',
              label: opRes.success ? 'Open Play Waiting' : opRes.error || 'Not found',
              timestamp: new Date().toLocaleTimeString('en-PH', {
                hour: 'numeric',
                minute: '2-digit',
              }),
            },
            ...prev.slice(0, 9),
          ]);
          return;
        }

        // 3. Private Court Reservation Check-In (LCQ1_ or CB-XXXXX)
        const res = await verifyVenueCheckinPass({
          facility_id: facilityId,
          qr_token: credential.qr_token,
          reference_code: credential.reference_code,
        });
        setVerifyResult(res);

        const refDisplay =
          res.booking?.reference_code || credential.reference_code || 'QR Scan';
        const guestDisplay = res.booking?.customer_name || 'Unknown';
        setRecentScans((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            referenceCode: refDisplay,
            customerName: guestDisplay,
            outcome: res.valid_for_checkin ? 'verified' : 'rejected',
            label: res.valid_for_checkin
              ? 'Ready to check in'
              : res.code === 'already_checked_in'
              ? 'Already checked in'
              : res.code === 'wrong_facility'
              ? 'Wrong facility'
              : res.error || res.message || 'Rejected',
            timestamp: new Date().toLocaleTimeString('en-PH', {
              hour: 'numeric',
              minute: '2-digit',
            }),
          },
          ...prev.slice(0, 9),
        ]);
      } finally {
        setVerifying(false);
      }
    },
    [facilityId, isLiveFacility]
  );

  const handleDecodedPayload = useCallback(
    (rawValue: string) => {
      const trimmed = rawValue.trim();
      if (!trimmed) return;

      const now = Date.now();
      if (
        lastDecodedRef.current &&
        lastDecodedRef.current.value === trimmed &&
        now - lastDecodedRef.current.at < 3500
      ) {
        return;
      }
      lastDecodedRef.current = { value: trimmed, at: now };

      // Pause camera once a code is captured so staff can inspect & confirm
      stopCamera();

      if (
        trimmed.startsWith('LCQ1_') ||
        trimmed.startsWith('LCOP_') ||
        trimmed.startsWith('LCPID_') ||
        trimmed.startsWith('LCMEM_')
      ) {
        void runVerification({ qr_token: trimmed });
      } else {
        void runVerification({ reference_code: trimmed.toUpperCase() });
      }
    },
    [runVerification, stopCamera]
  );

  const startCamera = useCallback(
    async (deviceIdOverride?: string) => {
      setCameraError(null);
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        setCameraError(
          'Camera scanning is not supported in this browser. Use manual booking reference entry instead.'
        );
        return;
      }

      stopCamera();

      try {
        const chosenId = deviceIdOverride ?? selectedDeviceId;
        const videoConstraints: MediaTrackConstraints = chosenId
          ? { deviceId: { exact: chosenId } }
          : { facingMode: { ideal: 'environment' } };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = stream;

        if (navigator.mediaDevices.enumerateDevices) {
          const allDevices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
          setCameras(videoInputs);
          if (!chosenId && videoInputs.length > 0) {
            const activeTrack = stream.getVideoTracks()[0];
            const activeId = activeTrack?.getSettings?.().deviceId || videoInputs[0].deviceId;
            setSelectedDeviceId(activeId);
          }
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        setCameraActive(true);

        // Prefer native BarcodeDetector when available; fall back cleanly to jsQR
        const NativeBarcodeDetector = (window as any).BarcodeDetector;
        let detector: any = null;
        if (typeof NativeBarcodeDetector === 'function') {
          try {
            detector = new NativeBarcodeDetector({ formats: ['qr_code'] });
          } catch {
            detector = null;
          }
        }

        const tick = async () => {
          if (!streamRef.current || !videoRef.current) return;
          const v = videoRef.current;
          if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            if (detector) {
              try {
                const results = await detector.detect(v);
                if (Array.isArray(results) && results.length > 0 && results[0]?.rawValue) {
                  handleDecodedPayload(String(results[0].rawValue));
                  return;
                }
              } catch {
                detector = null;
              }
            } else if (canvasRef.current) {
              const c = canvasRef.current;
              c.width = v.videoWidth;
              c.height = v.videoHeight;
              const ctx = c.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(v, 0, 0, c.width, c.height);
                const imgData = ctx.getImageData(0, 0, c.width, c.height);
                const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
                  inversionAttempts: 'dontInvert',
                });
                if (decoded?.data) {
                  handleDecodedPayload(decoded.data);
                  return;
                }
              }
            }
          }
          rafRef.current = requestAnimationFrame(() => {
            void tick();
          });
        };

        rafRef.current = requestAnimationFrame(() => {
          void tick();
        });
      } catch (err: any) {
        const name = String(err?.name || '');
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Camera permission was denied. Allow camera access in your browser settings or enter the booking reference manually.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError(
            'No camera was detected on this device. Use manual booking reference entry below.'
          );
        } else {
          setCameraError(
            'Unable to start camera preview. You can still verify bookings using manual reference entry.'
          );
        }
        stopCamera();
      }
    },
    [handleDecodedPayload, selectedDeviceId, stopCamera]
  );

  const handleManualLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualRef.trim();
    if (!cleaned) return;
    if (
      cleaned.startsWith('LCQ1_') ||
      cleaned.startsWith('LCOP_') ||
      cleaned.startsWith('LCPID_') ||
      cleaned.startsWith('LCMEM_')
    ) {
      void runVerification({ qr_token: cleaned });
    } else {
      void runVerification({ reference_code: cleaned.toUpperCase() });
    }
  };

  const handleConfirmCheckin = async () => {
    if (!activeCredential || !verifyResult?.valid_for_checkin || confirming) return;
    setConfirming(true);
    setCheckinMessage(null);
    try {
      const res = await confirmVenueCheckin({
        facility_id: facilityId,
        qr_token: activeCredential.qr_token,
        reference_code: activeCredential.reference_code,
      });

      if (res.success) {
        const checkedAt = res.checked_in_at || new Date().toISOString();
        setCheckinMessage({
          type: 'success',
          text: res.message || 'Guest check-in confirmed and logged.',
        });
        setVerifyResult((prev) =>
          prev && prev.booking
            ? {
                ...prev,
                valid_for_checkin: false,
                code: 'already_checked_in',
                message: 'Guest has been checked in.',
                booking: {
                  ...prev.booking,
                  pass_status: 'checked_in',
                  checked_in_at: checkedAt,
                  checked_in_by: res.checked_in_by || prev.booking.checked_in_by,
                },
              }
            : prev
        );
        setRecentScans((prev) => [
          {
            id: `${Date.now()}-ci`,
            referenceCode: res.reference_code || verifyResult.booking?.reference_code || 'Booking',
            customerName: verifyResult.booking?.customer_name || 'Guest',
            outcome: 'checked_in',
            label: 'Checked in',
            timestamp: new Date().toLocaleTimeString('en-PH', {
              hour: 'numeric',
              minute: '2-digit',
            }),
          },
          ...prev.slice(0, 9),
        ]);
      } else {
        setCheckinMessage({
          type: 'error',
          text: res.error || 'Check-in was rejected.',
        });
        if (res.code === 'already_checked_in') {
          setVerifyResult((prev) =>
            prev && prev.booking
              ? {
                  ...prev,
                  valid_for_checkin: false,
                  code: 'already_checked_in',
                  message: res.error || 'This booking has already been checked in.',
                  booking: {
                    ...prev.booking,
                    pass_status: 'checked_in',
                    checked_in_at: res.checked_in_at || prev.booking.checked_in_at,
                  },
                }
              : prev
          );
        }
      }
    } finally {
      setConfirming(false);
    }
  };

  const handleResetScan = () => {
    setVerifyResult(null);
    setEcosystemResult(null);
    setOpenPlayResult(null);
    setActiveCredential(null);
    setCheckinMessage(null);
    setManualRef('');
  };

  if (!isLiveFacility) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Scan Booking QR
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Verify customer booking passes and confirm venue arrivals for {facilityName}.
          </p>
        </div>
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-amber-900 space-y-2">
          <div className="flex items-center gap-2 font-bold text-sm">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <span>Live Facility Session Required</span>
          </div>
          <p className="text-xs leading-relaxed">
            Server-side QR credential verification and check-in logging are disabled in offline demo preview mode. Sign in with an authorized Supabase facility owner, admin, or staff account to scan and check in live bookings.
          </p>
        </div>
      </div>
    );
  }

  const booking = verifyResult?.booking;
  const cur = booking?.currency === 'PHP' ? '₱' : booking?.currency || '₱';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Scan Booking QR
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Scan a customer&apos;s digital pass or enter a booking reference to verify payment and confirm check-in at {facilityName}.
          </p>
        </div>
        {(verifyResult || ecosystemResult || openPlayResult) && (
          <button
            type="button"
            onClick={handleResetScan}
            className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Clear Result</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left column: Camera Scanner + Manual Reference Fallback */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-[#155DFB]" />
                <h2 className="text-sm font-extrabold text-[#051332]">Camera QR Scanner</h2>
              </div>
              {cameras.length > 1 && (
                <select
                  aria-label="Select camera"
                  value={selectedDeviceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedDeviceId(nextId);
                    if (cameraActive) void startCamera(nextId);
                  }}
                  className="text-[11px] font-semibold border border-slate-200 rounded-lg px-2 py-1 bg-slate-50 text-slate-700 max-w-[150px]"
                >
                  {cameras.map((cam, idx) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label || `Camera ${idx + 1}`}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="relative aspect-square w-full bg-[#051332] rounded-2xl overflow-hidden flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
              />
              <canvas ref={canvasRef} className="hidden" />

              {cameraActive ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-52 h-52 rounded-2xl border-2 border-[#38BDF8] shadow-[0_0_0_9999px_rgba(5,19,50,0.45)]" />
                </div>
              ) : (
                <div className="p-6 text-center text-slate-300 space-y-3">
                  <Camera className="w-10 h-10 text-[#38BDF8] mx-auto" />
                  <p className="text-xs font-medium max-w-[220px] mx-auto">
                    Start the camera to scan a player&apos;s LockACourt QR booking pass.
                  </p>
                </div>
              )}
            </div>

            {cameraError && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-relaxed">
                {cameraError}
              </div>
            )}

            <div className="flex items-center gap-2">
              {cameraActive ? (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <CameraOff className="w-4 h-4" />
                  <span>Stop Camera</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>Start Camera Scan</span>
                </button>
              )}
            </div>
          </div>

          {/* Manual Reference Fallback */}
          <form
            onSubmit={handleManualLookup}
            className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3"
          >
            <div className="flex items-center gap-2">
              <Search className="w-4 h-4 text-slate-600" />
              <h2 className="text-sm font-extrabold text-[#051332]">Manual Reference Lookup</h2>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualRef}
                onChange={(e) => setManualRef(e.target.value)}
                placeholder="CB-12345"
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-mono font-bold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#155DFB]/30 focus:border-[#155DFB]"
              />
              <button
                type="submit"
                disabled={verifying || !manualRef.trim()}
                data-testid="manual-verify-btn"
                className="px-4 py-2.5 rounded-xl bg-[#051332] hover:bg-[#0a2152] disabled:opacity-50 text-white text-xs font-bold cursor-pointer shrink-0"
              >
                Verify
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              Fallback when a guest&apos;s screen is damaged or camera access is unavailable.
            </p>
          </form>
        </div>

        {/* Right column: Verification Preview & Explicit Check-In Action */}
        <div className="lg:col-span-7 space-y-4">
          {verifying && (
            <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-3 shadow-xs">
              <Loader2 className="w-8 h-8 text-[#155DFB] animate-spin mx-auto" />
              <p className="text-sm font-bold text-[#051332]">Verifying booking pass...</p>
              <p className="text-xs text-slate-500">
                Checking payment settlement, reservation status, and facility authorization.
              </p>
            </div>
          )}

          {!verifying && !verifyResult && !ecosystemResult && !openPlayResult && (
            <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center space-y-2">
              <ShieldCheck className="w-9 h-9 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-700">Ready for next guest</p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Scan a Booking QR (`LCQ1_`), Open Play Pass (`LCOP_` / `OP-`), Club Membership (`LCMEM_`), or Player ID (`LCPID_`).
              </p>
            </div>
          )}

          {!verifying && ecosystemResult && (
            <div
              className={`bg-white rounded-2xl border p-6 shadow-xs space-y-4 ${
                ecosystemResult.valid ? 'border-emerald-200' : 'border-red-200'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    ecosystemResult.valid
                      ? 'bg-emerald-50 text-emerald-600'
                      : 'bg-red-50 text-red-600'
                  }`}
                >
                  {ecosystemResult.valid ? (
                    <Award className="w-5 h-5" />
                  ) : (
                    <XCircle className="w-5 h-5" />
                  )}
                </div>
                <div className="space-y-1 text-xs">
                  <h3 className="text-base font-extrabold text-[#051332]">
                    {ecosystemResult.valid
                      ? ecosystemResult.qr_type === 'club_membership'
                        ? 'Verified Club Membership'
                        : 'Verified LockACourt Player ID'
                      : 'Pass Verification Failed'}
                  </h3>
                  {ecosystemResult.valid ? (
                    <div className="space-y-1 text-slate-700">
                      <p className="font-bold text-sm text-[#051332]">
                        {ecosystemResult.display_name || ecosystemResult.member_name}
                        {ecosystemResult.username ? ` (@${ecosystemResult.username})` : ''}
                      </p>
                      {ecosystemResult.club_name && (
                        <p>
                          Club: <strong>{ecosystemResult.club_name}</strong>
                          {ecosystemResult.tier_name ? ` · ${ecosystemResult.tier_name}` : ''}
                        </p>
                      )}
                      {ecosystemResult.membership_code && (
                        <p className="font-mono text-[11px] text-slate-500">
                          {ecosystemResult.membership_code} · Status: {ecosystemResult.status}
                        </p>
                      )}
                      {ecosystemResult.city && <p>City: {ecosystemResult.city}</p>}
                    </div>
                  ) : (
                    <p className="text-red-700">{ecosystemResult.error}</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {!verifying && openPlayResult && (
            <div
              className={`bg-white rounded-2xl border p-6 shadow-xs space-y-3 ${
                openPlayResult.success ? 'border-emerald-200' : 'border-red-200'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    openPlayResult.success
                      ? 'bg-emerald-50 text-emerald-600'
                      : 'bg-red-50 text-red-600'
                  }`}
                >
                  {openPlayResult.success ? (
                    <Trophy className="w-5 h-5" />
                  ) : (
                    <XCircle className="w-5 h-5" />
                  )}
                </div>
                <div className="space-y-1 text-xs">
                  <h3 className="text-base font-extrabold text-[#051332]">
                    {openPlayResult.success
                      ? 'Open Play Check-In Recorded'
                      : 'Open Play Check-In Rejected'}
                  </h3>
                  <p className="text-slate-600">
                    {openPlayResult.success
                      ? `${openPlayResult.codeLabel} checked in and added to active rotation queue (${openPlayResult.attendance_status}).`
                      : openPlayResult.error || 'Open Play pass could not be verified.'}
                  </p>
                </div>
              </div>
            </div>
          )}

          {!verifying && verifyResult && !booking && (
            <div className="bg-white border border-red-200 rounded-2xl p-6 shadow-xs space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                  <XCircle className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-extrabold text-red-900">
                    {verifyResult.code === 'wrong_facility'
                      ? 'Wrong Facility'
                      : verifyResult.code === 'unauthorized'
                      ? 'Unauthorized Access'
                      : 'Invalid or Unrecognized Pass'}
                  </h3>
                  <p className="text-xs text-red-700 leading-relaxed">
                    {verifyResult.error || 'This booking pass could not be verified.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void startCamera()}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Scan Another Pass</span>
              </button>
            </div>
          )}

          {!verifying && verifyResult && booking && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
              <dialog
                ref={scanSummaryRef}
                aria-labelledby="qr-scan-summary-heading"
                className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/60 sm:p-6"
              >
                <div className="space-y-4">
                  <div>
                    <h2 id="qr-scan-summary-heading" className="text-lg font-extrabold text-emerald-800">
                      Reservation confirmed and paid
                    </h2>
                    <p className="mt-1 text-sm text-slate-600">
                      {booking.reference_code} · {booking.court_name} · {booking.time_slot_label}
                    </p>
                  </div>
                  <ul className="space-y-2 border-y border-slate-200 py-3 text-sm">
                    <li className="flex justify-between gap-3">
                      <span>Court booking</span>
                      <span>{cur}{Number(booking.court_total).toFixed(2)}</span>
                    </li>
                    {booking.rental_items.map((item) => (
                      <li key={item.equipment_item_id || item.name} className="flex justify-between gap-3">
                        <span>{item.quantity} × {item.name}</span>
                        <span className="shrink-0">{cur}{Number(item.line_total).toFixed(2)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="flex justify-between gap-3 text-sm font-bold">
                    <span>Total paid</span>
                    <span>{cur}{Number(booking.total_price).toFixed(2)}</span>
                  </p>
                  <form method="dialog">
                    <button type="submit" className="w-full rounded-xl bg-emerald-700 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-800">
                      Continue to check-in
                    </button>
                  </form>
                </div>
              </dialog>
              {/* Status Banner */}
              <div
                className={`p-4 sm:p-5 flex items-start justify-between gap-3 ${
                  checkinMessage?.type === 'success'
                    ? 'bg-emerald-600 text-white'
                    : verifyResult.valid_for_checkin
                    ? 'bg-emerald-50 border-b border-emerald-200 text-emerald-900'
                    : verifyResult.code === 'already_checked_in'
                    ? 'bg-amber-50 border-b border-amber-200 text-amber-900'
                    : 'bg-red-50 border-b border-red-200 text-red-900'
                }`}
              >
                <div className="flex items-start gap-3">
                  {checkinMessage?.type === 'success' || verifyResult.valid_for_checkin ? (
                    <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
                  ) : verifyResult.code === 'already_checked_in' ? (
                    <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-5 h-5 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-0.5">
                    <p className="text-sm font-extrabold">
                      {checkinMessage?.type === 'success'
                        ? 'Check-In Confirmed'
                        : verifyResult.valid_for_checkin
                        ? 'Verified & Ready for Check-In'
                        : verifyResult.code === 'already_checked_in'
                        ? 'Already Checked In'
                        : 'Check-In Not Allowed'}
                    </p>
                    <p className="text-xs opacity-90">
                      {checkinMessage?.text || verifyResult.message || verifyResult.error}
                    </p>
                    {booking.checked_in_at && (
                      <p className="text-[11px] font-semibold opacity-90">
                        Checked in at {formatTimestamp(booking.checked_in_at)}
                      </p>
                    )}
                  </div>
                </div>
                <span className="font-mono font-black text-sm shrink-0">
                  {booking.reference_code}
                </span>
              </div>

              {/* Details Body */}
              <div className="p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2.5 py-1 rounded-lg font-bold border ${
                      booking.payment_verified
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                    }`}
                  >
                    Payment: {booking.payment_verified ? 'Verified & Settled' : booking.payment_status.toUpperCase()}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg font-bold bg-slate-100 text-slate-700 border border-slate-200">
                    Reservation: {booking.reservation_status.toUpperCase()}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <User className="w-3.5 h-3.5 text-[#155DFB]" />
                      <span>Guest Player</span>
                    </div>
                    <p className="font-extrabold text-slate-900 text-sm">{booking.customer_name}</p>
                    <p className="text-slate-600">{booking.sport_type} · {booking.court_name}</p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-[#155DFB]" />
                      <span>Schedule</span>
                    </div>
                    <p className="font-extrabold text-slate-900 text-sm">{booking.booking_date}</p>
                    <p className="text-slate-600">
                      {booking.time_slot_label} ({booking.duration_minutes} mins)
                    </p>
                  </div>
                </div>

                {/* Equipment Rentals */}
                {booking.rental_items.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-blue-50/60 border border-blue-200/80 space-y-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-blue-800">
                      <Package className="w-3.5 h-3.5" />
                      <span>Equipment Rentals to Prepare</span>
                    </div>
                    <div className="space-y-1">
                      {booking.rental_items.map((item) => (
                        <div
                          key={item.equipment_item_id || item.name}
                          className="flex items-center justify-between text-xs text-slate-800 font-semibold"
                        >
                          <span>{item.quantity} × {item.name}</span>
                          <span>
                            {cur}
                            {Number(item.line_total).toLocaleString('en-PH', {
                              minimumFractionDigits: 2,
                            })}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                  <span className="font-bold text-slate-500">Total Paid</span>
                  <span className="text-base font-black text-[#051332]">
                    {cur}
                    {Number(booking.total_price).toLocaleString('en-PH', {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>

                {checkinMessage?.type === 'error' && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                    {checkinMessage.text}
                  </div>
                )}

                {/* Explicit Staff Confirmation Action */}
                <div className="pt-1 flex flex-col sm:flex-row gap-2.5">
                  {verifyResult.valid_for_checkin && (
                    <button
                      type="button"
                      onClick={() => void handleConfirmCheckin()}
                      disabled={confirming}
                      data-testid="confirm-checkin-btn"
                      className="flex-1 py-3 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      {confirming ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Confirming Check-In...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Confirm Guest Check-In</span>
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      handleResetScan();
                      void startCamera();
                    }}
                    className="py-3 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Scan Next Guest</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Recent Session Scans */}
          {recentScans.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                Recent Scans (This Session)
              </h3>
              <div className="divide-y divide-slate-100">
                {recentScans.map((entry) => (
                  <div
                    key={entry.id}
                    className="py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-[#051332]">
                        {entry.referenceCode}
                      </span>
                      <span className="mx-1.5 text-slate-300">·</span>
                      <span className="text-slate-600 truncate">{entry.customerName}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                          entry.outcome === 'checked_in'
                            ? 'bg-emerald-50 text-emerald-700'
                            : entry.outcome === 'verified'
                            ? 'bg-blue-50 text-blue-700'
                            : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {entry.label}
                      </span>
                      <span className="text-[11px] text-slate-400">{entry.timestamp}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
