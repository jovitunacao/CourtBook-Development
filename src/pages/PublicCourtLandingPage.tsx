import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Calendar,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Mail,
  MapPin,
  Phone,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { useCustomerBooking } from '../context/CustomerBookingContext';
import { CourtSlotPicker } from '../components/booking/CourtSlotPicker';
import { getTodayStringInTimezone } from '../lib/supabaseClient';
import {
  canManageFacilityLanding,
  fetchPublicFacilityLanding,
  formatOperatingHoursLabel,
  getCourtLandingPublicUrl,
  isValidSafeHttpUrl,
  resolveLandingMediaUrl,
  type PublicFacilityLandingData,
} from '../lib/courtLandingService';
import { resolveLandingSlugFromRouteOrHost } from '../lib/venueSubdomain';

function updateLandingDocumentSeo(data: PublicFacilityLandingData) {
  if (typeof document === 'undefined') return;
  const { facility, landing, isDraftPreview } = data;
  const headlinePart = (landing.headline || facility.tagline || '').trim();
  const title = headlinePart
    ? `${facility.name} — ${headlinePart} | LockACourt`
    : `${facility.name} — Book Courts Online | LockACourt`;
  const description = (
    landing.about ||
    landing.headline ||
    facility.tagline ||
    `View courts, operating hours, and real-time availability at ${facility.name} on LockACourt.`
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  const canonicalUrl = getCourtLandingPublicUrl(facility.slug);

  document.title = title;
  const ensureMeta = (selector: string, attrName: string, attrVal: string, content: string) => {
    let el = document.querySelector<HTMLMetaElement>(selector);
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(attrName, attrVal);
      document.head.appendChild(el);
    }
    el.setAttribute('content', content);
  };

  ensureMeta('meta[name="description"]', 'name', 'description', description);
  ensureMeta('meta[property="og:title"]', 'property', 'og:title', title);
  ensureMeta('meta[property="og:description"]', 'property', 'og:description', description);
  ensureMeta('meta[property="og:url"]', 'property', 'og:url', canonicalUrl);
  ensureMeta('meta[name="twitter:title"]', 'name', 'twitter:title', title);
  ensureMeta('meta[name="twitter:description"]', 'name', 'twitter:description', description);

  if (isDraftPreview) {
    ensureMeta('meta[name="robots"]', 'name', 'robots', 'noindex,nofollow');
  } else {
    const robots = document.querySelector('meta[name="robots"]');
    if (robots) robots.remove();
  }

  let canonicalLink = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonicalLink) {
    canonicalLink = document.createElement('link');
    canonicalLink.setAttribute('rel', 'canonical');
    document.head.appendChild(canonicalLink);
  }
  canonicalLink.setAttribute('href', canonicalUrl);
}

export const PublicCourtLandingPage: React.FC = () => {
  const { slug: routeSlug } = useParams<{ slug: string }>();
  const { slug, mismatch: hostSlugMismatch } = useMemo(
    () => resolveLandingSlugFromRouteOrHost(routeSlug),
    [routeSlug]
  );
  const navigate = useNavigate();
  const { user, staffData, activePortalRole, isDemoSession } = useSupabaseAuth();
  const { startDirectBooking, startDirectVenueSchedule } = useCustomerBooking();

  const [data, setData] = useState<PublicFacilityLandingData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [notFound, setNotFound] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedCourtId, setSelectedCourtId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    getTodayStringInTimezone('Asia/Manila')
  );
  const [selectedStartTime, setSelectedStartTime] = useState<string | null>(null);
  const [durationMinutes, setDurationMinutes] = useState<number>(60);

  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [coverImgFailed, setCoverImgFailed] = useState<boolean>(false);
  const [logoImgFailed, setLogoImgFailed] = useState<boolean>(false);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);
  const [bookingGuardError, setBookingGuardError] = useState<string | null>(null);

  const previewableFacilityId = useMemo(() => {
    if (!user || isDemoSession) return null;
    const fac = staffData?.activeFacility;
    if (fac && canManageFacilityLanding(activePortalRole, fac, isDemoSession)) {
      return fac.id;
    }
    return null;
  }, [user, isDemoSession, staffData?.activeFacility, activePortalRole]);

  const loadLanding = useCallback(async () => {
    if (hostSlugMismatch || !slug) {
      setData(null);
      setError(null);
      setNotFound(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setNotFound(false);
    setCoverImgFailed(false);
    setLogoImgFailed(false);
    try {
      const res = await fetchPublicFacilityLanding(slug, {
        allowOwnerDraftPreviewForFacilityId: previewableFacilityId,
      });
      if (res.error) {
        setError(res.error);
        setData(null);
      } else if (res.notFound || !res.data) {
        setNotFound(true);
        setData(null);
      } else {
        setData(res.data);
        const tz = res.data.facility.timezone || 'Asia/Manila';
        setSelectedDate(getTodayStringInTimezone(tz));
        setSelectedCourtId(res.data.courts[0]?.id || null);
        setSelectedStartTime(null);
        setDurationMinutes(60);
        updateLandingDocumentSeo(res.data);
      }
    } finally {
      setLoading(false);
    }
  }, [slug, hostSlugMismatch, previewableFacilityId]);

  useEffect(() => {
    void loadLanding();
  }, [loadLanding]);

  const scrollToBookingSection = useCallback(() => {
    const el = document.getElementById('book-this-venue');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const handleSelectCourtAndScroll = (courtId: string) => {
    setSelectedCourtId(courtId);
    setSelectedStartTime(null);
    setBookingGuardError(null);
    scrollToBookingSection();
  };

  const handleProceedDirectBooking = () => {
    if (!data) return;
    const chosenCourt =
      data.courts.find((c) => c.id === selectedCourtId && c.is_enabled) || null;
    if (!chosenCourt || !selectedStartTime) {
      setBookingGuardError('Please select a court and available time slot before continuing.');
      return;
    }
    setBookingGuardError(null);
    startDirectBooking({
      facilityId: data.facility.id,
      courtId: chosenCourt.id,
      date: selectedDate,
      startTimeIso: selectedStartTime,
      durationMinutes,
      facility: data.facility,
      courts: data.courts,
    });
    navigate('/book/details');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenFullScheduler = () => {
    if (!data) return;
    startDirectVenueSchedule({
      facilityId: data.facility.id,
      facility: data.facility,
      courts: data.courts,
    });
    navigate('/book/schedule');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCopyVenueLink = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(getCourtLandingPublicUrl(data.facility.slug));
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // Clipboard blocked in strict iframe
    }
  };

  if (loading) {
    return (
      <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-16 px-4">
        <div className="max-w-5xl mx-auto space-y-6 animate-pulse">
          <div className="h-56 rounded-2xl bg-slate-200" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 h-64 rounded-2xl bg-white border border-slate-200" />
            <div className="lg:col-span-4 h-64 rounded-2xl bg-white border border-slate-200" />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-16 px-4 flex items-center justify-center">
        <div className="max-w-md w-full bg-white rounded-2xl border border-red-200 p-8 text-center space-y-4">
          <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
          <div className="space-y-1">
            <h1 className="text-lg font-extrabold text-[#051332]">Unable to Load Venue Page</h1>
            <p className="text-xs text-slate-600">{error}</p>
          </div>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void loadLanding()}
              className="px-4 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => navigate('/book/venues')}
              className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
            >
              Browse Venues
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (notFound || !data) {
    return (
      <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-16 px-4 flex items-center justify-center">
        <div
          data-testid="court-landing-not-found"
          className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-4"
        >
          <Building2 className="w-9 h-9 text-slate-400 mx-auto" />
          <div className="space-y-1.5">
            <h1 className="text-lg font-extrabold text-[#051332]">Court Page Not Available</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              This venue page is unpublished, inactive, or does not exist. You can still browse active venues on LockACourt.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => navigate('/book/venues')}
              className="px-4 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer"
            >
              Find Open Courts
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              Go Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { facility, courts, landing, isDraftPreview } = data;
  const coverUrl = !coverImgFailed ? resolveLandingMediaUrl(landing.cover_path) : null;
  const logoUrl = !logoImgFailed ? resolveLandingMediaUrl(landing.logo_path) : null;
  const galleryUrls = (landing.gallery_paths || [])
    .map((path) => resolveLandingMediaUrl(path))
    .filter((url): url is string => Boolean(url));

  const sportsSummary = Array.from(
    new Set(courts.map((c) => c.sport_type).filter(Boolean))
  );
  const hoursLabel = formatOperatingHoursLabel(facility.open_hour, facility.close_hour);
  const displayHeadline = (landing.headline || facility.tagline || '').trim();
  const minHourlyRate = courts.reduce<number | null>(
    (min, c) => (min === null || c.hourly_rate < min ? c.hourly_rate : min),
    null
  );

  const hasContactOrLinks = Boolean(
    facility.address ||
      landing.contact_phone ||
      landing.contact_email ||
      (landing.google_maps_url && isValidSafeHttpUrl(landing.google_maps_url)) ||
      (landing.facebook_url && isValidSafeHttpUrl(landing.facebook_url)) ||
      (landing.instagram_url && isValidSafeHttpUrl(landing.instagram_url))
  );

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA]">
      {isDraftPreview && (
        <div
          data-testid="court-landing-draft-banner"
          className="bg-amber-50 border-b border-amber-200 text-amber-950 px-4 py-3"
        >
          <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Draft Preview — Only facility owners and admins can view this page while unpublished.
              </span>
            </div>
            <button
              type="button"
              onClick={() => navigate('/admin/landing-page')}
              className="px-3 py-1.5 rounded-lg bg-amber-900 hover:bg-amber-950 text-white font-bold cursor-pointer whitespace-nowrap"
            >
              Back to Landing Page Editor
            </button>
          </div>
        </div>
      )}

      {/* Hero Section */}
      <section className="relative bg-[#051332] text-white border-b border-white/10 overflow-hidden">
        {coverUrl && (
          <div className="relative h-52 sm:h-72 w-full overflow-hidden border-b border-white/10">
            <img
              src={coverUrl}
              alt={`${facility.name} courts cover`}
              referrerPolicy="no-referrer"
              onError={() => setCoverImgFailed(true)}
              className="w-full h-full object-cover opacity-85"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#051332]/85 via-[#051332]/25 to-transparent" />
          </div>
        )}

        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="flex items-start gap-4 min-w-0">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt={`${facility.name} logo`}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoImgFailed(true)}
                  className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border border-white/20 bg-white shrink-0"
                />
              ) : (
                <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-white/10 border border-white/15 text-white font-extrabold text-xl sm:text-2xl flex items-center justify-center shrink-0">
                  {facility.name.slice(0, 2).toUpperCase()}
                </div>
              )}

              <div className="space-y-2.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#38BDF8]">
                  <span>{sportsSummary.join(' · ') || 'Sports Venue'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {courts.length} {courts.length === 1 ? 'Court' : 'Courts'}
                  </span>
                  {minHourlyRate !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        From {facility.currency || '₱'}
                        {minHourlyRate.toLocaleString('en-PH', { minimumFractionDigits: 0 })}/hr
                      </span>
                    </>
                  )}
                </div>

                <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-balance">
                  {facility.name}
                </h1>

                {displayHeadline && (
                  <p className="text-sm sm:text-base text-slate-300 max-w-2xl leading-relaxed">
                    {displayHeadline}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-300 pt-1">
                  {facility.address && (
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                      <span>{facility.address}</span>
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1.5 tabular-nums">
                    <Clock className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                    <span>
                      {hoursLabel} ({facility.timezone || 'Asia/Manila'})
                    </span>
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={scrollToBookingSection}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs sm:text-sm font-extrabold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Calendar className="w-4 h-4" />
                <span>Book a Court</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyVenueLink()}
                className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                {copiedLink ? (
                  <Check className="w-3.5 h-3.5 text-[#38BDF8]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedLink ? 'Link Copied' : 'Copy Link'}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Main Content */}
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-8">
        {/* About, Amenities & Venue Details */}
        {(landing.about || landing.amenities.length > 0 || hasContactOrLinks) && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {(landing.about || landing.amenities.length > 0) && (
              <div
                className={`${
                  hasContactOrLinks ? 'lg:col-span-7' : 'lg:col-span-12'
                } bg-white rounded-2xl border border-slate-200 p-6 space-y-5`}
              >
                {landing.about && (
                  <div className="space-y-2">
                    <h2 className="text-base font-extrabold text-[#051332]">About This Venue</h2>
                    <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">
                      {landing.about}
                    </p>
                  </div>
                )}

                {landing.amenities.length > 0 && (
                  <div className="space-y-2.5 pt-1 border-t border-slate-100 first:border-t-0 first:pt-0">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Venue Amenities
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {landing.amenities.map((amenity) => (
                        <div
                          key={amenity}
                          className="flex items-center gap-2 text-xs font-semibold text-slate-700 py-1"
                        >
                          <Check className="w-3.5 h-3.5 text-[#155DFB] shrink-0" />
                          <span>{amenity}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {hasContactOrLinks && (
              <div
                className={`${
                  landing.about || landing.amenities.length > 0
                    ? 'lg:col-span-5'
                    : 'lg:col-span-12'
                } bg-white rounded-2xl border border-slate-200 p-6 space-y-4`}
              >
                <h2 className="text-base font-extrabold text-[#051332]">
                  Location &amp; Contact
                </h2>

                <div className="space-y-3 text-xs text-slate-600">
                  {facility.address && (
                    <div className="flex items-start gap-2.5">
                      <MapPin className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
                      <span>{facility.address}</span>
                    </div>
                  )}

                  <div className="flex items-start gap-2.5 tabular-nums">
                    <Clock className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
                    <span>
                      Daily {hoursLabel} ({facility.timezone || 'Asia/Manila'})
                    </span>
                  </div>

                  {landing.contact_phone && (
                    <div className="flex items-center gap-2.5">
                      <Phone className="w-4 h-4 text-[#155DFB] shrink-0" />
                      <a
                        href={`tel:${landing.contact_phone}`}
                        className="font-semibold text-[#051332] hover:text-[#155DFB]"
                      >
                        {landing.contact_phone}
                      </a>
                    </div>
                  )}

                  {landing.contact_email && (
                    <div className="flex items-center gap-2.5">
                      <Mail className="w-4 h-4 text-[#155DFB] shrink-0" />
                      <a
                        href={`mailto:${landing.contact_email}`}
                        className="font-semibold text-[#051332] hover:text-[#155DFB] break-all"
                      >
                        {landing.contact_email}
                      </a>
                    </div>
                  )}
                </div>

                {(landing.google_maps_url || landing.facebook_url || landing.instagram_url) && (
                  <div className="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
                    {landing.google_maps_url && isValidSafeHttpUrl(landing.google_maps_url) && (
                      <a
                        href={landing.google_maps_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5"
                      >
                        <MapPin className="w-3.5 h-3.5 text-[#155DFB]" />
                        <span>Google Maps</span>
                        <ExternalLink className="w-3 h-3 text-slate-400" />
                      </a>
                    )}

                    {landing.facebook_url && isValidSafeHttpUrl(landing.facebook_url) && (
                      <a
                        href={landing.facebook_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5"
                      >
                        <Globe className="w-3.5 h-3.5 text-[#155DFB]" />
                        <span>Facebook</span>
                        <ExternalLink className="w-3 h-3 text-slate-400" />
                      </a>
                    )}

                    {landing.instagram_url && isValidSafeHttpUrl(landing.instagram_url) && (
                      <a
                        href={landing.instagram_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5"
                      >
                        <Globe className="w-3.5 h-3.5 text-[#155DFB]" />
                        <span>Instagram</span>
                        <ExternalLink className="w-3 h-3 text-slate-400" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Available Courts */}
        {courts.length > 0 && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-extrabold text-[#051332]">Courts &amp; Rates</h2>
                <p className="text-xs text-slate-500">
                  Choose a court below to check live hourly availability.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {courts.map((court) => {
                const detailMeta = [court.sport_type, court.surface_type, court.tag]
                  .filter((v): v is string => Boolean(v && v.trim()))
                  .join(' · ');
                const isSelected = selectedCourtId === court.id;
                return (
                  <div
                    key={court.id}
                    className={`bg-white rounded-2xl border p-5 flex flex-col justify-between gap-4 transition-colors ${
                      isSelected ? 'border-[#155DFB]' : 'border-slate-200'
                    }`}
                  >
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-slate-500">{detailMeta}</p>
                      <h3 className="text-base font-extrabold text-[#051332]">{court.name}</h3>
                      {court.description && (
                        <p className="text-xs text-slate-600 leading-relaxed">
                          {court.description}
                        </p>
                      )}
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                      <div className="tabular-nums">
                        <span className="text-lg font-extrabold text-[#051332]">
                          {facility.currency || '₱'}
                          {Number(court.hourly_rate).toLocaleString('en-PH', {
                            minimumFractionDigits: 0,
                          })}
                        </span>
                        <span className="text-xs text-slate-500 ml-1">/ hour</span>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSelectCourtAndScroll(court.id)}
                        className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-[#155DFB] text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Check Times
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Direct Live Booking Section */}
        <section
          id="book-this-venue"
          className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-8 space-y-5 scroll-mt-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#051332]">
                Book This Venue
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Pick a court, date, duration, and open slot to proceed straight to guest details and checkout.
              </p>
            </div>
            <button
              type="button"
              onClick={handleOpenFullScheduler}
              className="text-xs font-bold text-[#155DFB] hover:text-[#104ad6] inline-flex items-center gap-1 cursor-pointer self-start sm:self-center whitespace-nowrap"
            >
              <span>Open Full Schedule View</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {bookingGuardError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-semibold"
            >
              {bookingGuardError}
            </div>
          )}

          {courts.length === 0 ? (
            <div className="p-6 rounded-xl bg-slate-50 border border-slate-200 text-center space-y-2">
              <p className="text-sm font-bold text-[#051332]">No Bookable Courts Enabled</p>
              <p className="text-xs text-slate-500">
                This venue does not currently have any enabled courts open for online reservations.
              </p>
            </div>
          ) : (
            <CourtSlotPicker
              facility={facility}
              courts={courts}
              selectedCourtId={selectedCourtId}
              onSelectCourt={(id) => {
                setSelectedCourtId(id);
                setSelectedStartTime(null);
                setBookingGuardError(null);
              }}
              selectedDate={selectedDate}
              onSelectDate={(date) => {
                setSelectedDate(date);
                setSelectedStartTime(null);
                setBookingGuardError(null);
              }}
              selectedStartTime={selectedStartTime}
              onSelectStartTime={(iso) => {
                setSelectedStartTime(iso);
                setBookingGuardError(null);
              }}
              durationMinutes={durationMinutes}
              onSelectDuration={(dur) => {
                setDurationMinutes(dur);
                setSelectedStartTime(null);
                setBookingGuardError(null);
              }}
              isFrontendDemo={false}
              onProceed={handleProceedDirectBooking}
              onBack={() => {
                setSelectedStartTime(null);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
          )}
        </section>

        {/* Photo Gallery */}
        {galleryUrls.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-[#155DFB]" />
              <h2 className="text-lg font-extrabold text-[#051332]">Venue Gallery</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {galleryUrls.map((url, idx) => (
                <button
                  key={url}
                  type="button"
                  onClick={() => setLightboxImageUrl(url)}
                  className="group relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 cursor-pointer text-left"
                >
                  <img
                    src={url}
                    alt={`${facility.name} photo ${idx + 1}`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                  />
                </button>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Simple Lightbox Modal */}
      {lightboxImageUrl && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setLightboxImageUrl(null)}
        >
          <button
            type="button"
            aria-label="Close photo preview"
            onClick={() => setLightboxImageUrl(null)}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxImageUrl}
            alt={`${facility.name} enlarged gallery view`}
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[85vh] rounded-2xl object-contain"
          />
        </div>
      )}
    </div>
  );
};
