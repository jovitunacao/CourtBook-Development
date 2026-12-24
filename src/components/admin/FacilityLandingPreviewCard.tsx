import React, { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  Clock,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Mail,
  MapPin,
  Monitor,
  Phone,
  Smartphone,
} from 'lucide-react';
import type { SupabaseCourt, SupabaseFacility } from '../../lib/supabaseClient';
import {
  filterPublicLandingCourts,
  formatOperatingHoursLabel,
  getCourtLandingPublicUrl,
  isValidSafeHttpUrl,
  resolveLandingMediaUrl,
  type FacilityLandingDraftInput,
} from '../../lib/courtLandingService';

interface FacilityLandingPreviewCardProps {
  facility: SupabaseFacility;
  courts: SupabaseCourt[];
  draft: FacilityLandingDraftInput;
  hasUnsavedChanges: boolean;
}

export const FacilityLandingPreviewCard: React.FC<FacilityLandingPreviewCardProps> = ({
  facility,
  courts,
  draft,
  hasUnsavedChanges,
}) => {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [coverFailed, setCoverFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setCoverFailed(false);
  }, [draft.cover_path]);

  useEffect(() => {
    setLogoFailed(false);
  }, [draft.logo_path]);

  const enabledCourts = filterPublicLandingCourts(courts, facility.id);
  const sportsSummary = Array.from(new Set(enabledCourts.map((c) => c.sport_type).filter(Boolean)));
  const minHourlyRate = enabledCourts.reduce<number | null>(
    (min, c) => (min === null || Number(c.hourly_rate) < min ? Number(c.hourly_rate) : min),
    null
  );
  const hoursLabel = formatOperatingHoursLabel(facility.open_hour, facility.close_hour);
  const displayHeadline = (draft.headline || facility.tagline || '').trim();
  const coverUrl = !coverFailed ? resolveLandingMediaUrl(draft.cover_path) : null;
  const logoUrl = !logoFailed ? resolveLandingMediaUrl(draft.logo_path) : null;
  const galleryUrls = (draft.gallery_paths || [])
    .map((p) => resolveLandingMediaUrl(p))
    .filter((u): u is string => Boolean(u));

  const validMapsUrl =
    draft.google_maps_url.trim() && isValidSafeHttpUrl(draft.google_maps_url)
      ? draft.google_maps_url.trim()
      : null;
  const validFacebookUrl =
    draft.facebook_url.trim() && isValidSafeHttpUrl(draft.facebook_url)
      ? draft.facebook_url.trim()
      : null;
  const validInstagramUrl =
    draft.instagram_url.trim() && isValidSafeHttpUrl(draft.instagram_url)
      ? draft.instagram_url.trim()
      : null;

  const hasContactOrLinks = Boolean(
    facility.address ||
      draft.contact_phone.trim() ||
      draft.contact_email.trim() ||
      validMapsUrl ||
      validFacebookUrl ||
      validInstagramUrl
  );

  const publicUrl = getCourtLandingPublicUrl(facility.slug);
  const isMobileFrame = viewport === 'mobile';

  return (
    <aside
      data-testid="landing-live-preview"
      className="bg-white rounded-2xl border border-slate-200 overflow-hidden"
    >
      {/* Preview Toolbar */}
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-extrabold text-[#051332]">Live Preview</span>
            <span aria-hidden="true" className="text-slate-300">
              ·
            </span>
            <span
              className={
                hasUnsavedChanges
                  ? 'font-semibold text-amber-700'
                  : 'font-medium text-slate-500'
              }
            >
              {hasUnsavedChanges ? 'Unsaved changes' : 'Matches saved'}
            </span>
          </div>
          {draft.is_published ? (
            <a
              href={publicUrl}
              className="block text-[11px] font-mono text-[#155DFB] hover:underline truncate mt-0.5"
            >
              {publicUrl}
            </a>
          ) : (
            <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5">{publicUrl}</p>
          )}
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 shrink-0">
          <button
            type="button"
            onClick={() => setViewport('desktop')}
            aria-pressed={viewport === 'desktop'}
            className={`px-2.5 py-1 rounded-md text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer ${
              viewport === 'desktop'
                ? 'bg-white text-[#051332] shadow-xs'
                : 'text-slate-600 hover:text-[#051332]'
            }`}
          >
            <Monitor className="w-3 h-3" />
            <span>Desktop</span>
          </button>
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            aria-pressed={viewport === 'mobile'}
            className={`px-2.5 py-1 rounded-md text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer ${
              viewport === 'mobile'
                ? 'bg-white text-[#051332] shadow-xs'
                : 'text-slate-600 hover:text-[#051332]'
            }`}
          >
            <Smartphone className="w-3 h-3" />
            <span>Mobile</span>
          </button>
        </div>
      </div>

      {/* Preview Canvas */}
      <div className="p-3 sm:p-4 bg-slate-100/80 max-h-[calc(100vh-140px)] overflow-y-auto">
        <div
          className={`mx-auto bg-[#F5F7FA] rounded-xl border border-slate-200 overflow-hidden transition-all duration-200 ${
            isMobileFrame ? 'max-w-[340px]' : 'w-full'
          }`}
        >
          {!draft.is_published && (
            <div className="bg-amber-50 border-b border-amber-200 px-3 py-1.5 text-[11px] font-semibold text-amber-900">
              Draft mode — hidden from public visitors until published.
            </div>
          )}

          {/* Hero Preview */}
          <div className="bg-[#051332] text-white overflow-hidden">
            {coverUrl ? (
              <div className={`relative w-full overflow-hidden border-b border-white/10 ${isMobileFrame ? 'h-28' : 'h-36'}`}>
                <img
                  src={coverUrl}
                  alt={`${facility.name} cover preview`}
                  referrerPolicy="no-referrer"
                  onError={() => setCoverFailed(true)}
                  className="w-full h-full object-cover opacity-85"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#051332]/85 via-[#051332]/25 to-transparent" />
              </div>
            ) : (
              <div className="px-4 py-2 bg-white/5 border-b border-white/10 text-[11px] text-slate-300">
                No cover photo uploaded yet
              </div>
            )}

            <div className="p-4 space-y-3">
              <div className="flex items-start gap-3 min-w-0">
                {logoUrl ? (
                  <img
                    src={logoUrl}
                    alt={`${facility.name} logo preview`}
                    referrerPolicy="no-referrer"
                    onError={() => setLogoFailed(true)}
                    className="w-11 h-11 rounded-xl object-cover border border-white/20 bg-white shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-xl bg-white/10 border border-white/15 text-white font-extrabold text-sm flex items-center justify-center shrink-0">
                    {facility.name.slice(0, 2).toUpperCase()}
                  </div>
                )}

                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#38BDF8]">
                    <span>{sportsSummary.join(' · ') || 'Sports Venue'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {enabledCourts.length} {enabledCourts.length === 1 ? 'Court' : 'Courts'}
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

                  <h3 className="text-base font-extrabold tracking-tight leading-snug break-words">
                    {facility.name}
                  </h3>

                  {displayHeadline && (
                    <p className="text-xs text-slate-300 leading-relaxed break-words">
                      {displayHeadline}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300">
                {facility.address && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-[#38BDF8] shrink-0" />
                    <span className="break-words">{facility.address}</span>
                  </span>
                )}
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Clock className="w-3 h-3 text-[#38BDF8] shrink-0" />
                  <span>{hoursLabel}</span>
                </span>
              </div>

              <div className="pt-1">
                <div className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#155DFB] text-white text-xs font-extrabold">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Book a Court</span>
                </div>
              </div>
            </div>
          </div>

          {/* Body Sections Preview */}
          <div className="p-3.5 space-y-3">
            {/* About & Amenities */}
            {(draft.about.trim() || draft.amenities.length > 0) && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                {draft.about.trim() && (
                  <div className="space-y-1">
                    <h4 className="text-xs font-extrabold text-[#051332]">About This Venue</h4>
                    <p className="text-[11px] text-slate-600 leading-relaxed whitespace-pre-line break-words">
                      {draft.about.trim()}
                    </p>
                  </div>
                )}

                {draft.amenities.length > 0 && (
                  <div className={draft.about.trim() ? 'pt-2.5 border-t border-slate-100 space-y-1.5' : 'space-y-1.5'}>
                    <h5 className="text-[11px] font-bold text-slate-500">Venue Amenities</h5>
                    <div className={`grid gap-1.5 ${isMobileFrame ? 'grid-cols-1' : 'grid-cols-2'}`}>
                      {draft.amenities.map((amenity) => (
                        <div
                          key={amenity}
                          className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700"
                        >
                          <Check className="w-3 h-3 text-[#155DFB] shrink-0" />
                          <span className="truncate">{amenity}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Location & Contact */}
            {hasContactOrLinks && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                <h4 className="text-xs font-extrabold text-[#051332]">Location &amp; Contact</h4>
                <div className="space-y-1.5 text-[11px] text-slate-600">
                  {draft.contact_phone.trim() && (
                    <div className="flex items-center gap-2">
                      <Phone className="w-3.5 h-3.5 text-[#155DFB] shrink-0" />
                      <span className="font-semibold text-[#051332]">{draft.contact_phone.trim()}</span>
                    </div>
                  )}
                  {draft.contact_email.trim() && (
                    <div className="flex items-center gap-2">
                      <Mail className="w-3.5 h-3.5 text-[#155DFB] shrink-0" />
                      <span className="font-semibold text-[#051332] break-all">
                        {draft.contact_email.trim()}
                      </span>
                    </div>
                  )}
                </div>

                {(validMapsUrl || validFacebookUrl || validInstagramUrl) && (
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-1.5">
                    {validMapsUrl && (
                      <span className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-[11px] font-semibold text-[#051332] inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-[#155DFB]" />
                        <span>Google Maps</span>
                        <ExternalLink className="w-2.5 h-2.5 text-slate-400" />
                      </span>
                    )}
                    {validFacebookUrl && (
                      <span className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-[11px] font-semibold text-[#051332] inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 text-[#155DFB]" />
                        <span>Facebook</span>
                        <ExternalLink className="w-2.5 h-2.5 text-slate-400" />
                      </span>
                    )}
                    {validInstagramUrl && (
                      <span className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-[11px] font-semibold text-[#051332] inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 text-[#155DFB]" />
                        <span>Instagram</span>
                        <ExternalLink className="w-2.5 h-2.5 text-slate-400" />
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Courts Preview */}
            <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold text-[#051332]">Courts &amp; Rates</h4>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  {enabledCourts.length} enabled
                </span>
              </div>
              {enabledCourts.length === 0 ? (
                <p className="text-[11px] text-slate-500">
                  No enabled courts found yet. Add courts in Facilities &amp; Courts to display live booking slots.
                </p>
              ) : (
                <div className="space-y-2">
                  {enabledCourts.slice(0, 4).map((court) => {
                    const meta = [court.sport_type, court.surface_type, court.tag]
                      .filter((v): v is string => Boolean(v && v.trim()))
                      .join(' · ');
                    return (
                      <div
                        key={court.id}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-slate-100 bg-slate-50"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#051332] truncate">{court.name}</p>
                          <p className="text-[11px] text-slate-500 truncate">{meta}</p>
                        </div>
                        <span className="text-xs font-extrabold text-[#051332] tabular-nums shrink-0">
                          {facility.currency || '₱'}
                          {Number(court.hourly_rate).toLocaleString('en-PH', {
                            minimumFractionDigits: 0,
                          })}
                          /hr
                        </span>
                      </div>
                    );
                  })}
                  {enabledCourts.length > 4 && (
                    <p className="text-[11px] text-slate-500">
                      + {enabledCourts.length - 4} more courts shown on the live page.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Gallery Preview */}
            {galleryUrls.length > 0 && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-[#051332]">
                  <ImageIcon className="w-3.5 h-3.5 text-[#155DFB]" />
                  <span>Venue Gallery</span>
                </div>
                <div className={`grid gap-2 ${isMobileFrame ? 'grid-cols-2' : 'grid-cols-3'}`}>
                  {galleryUrls.map((url, idx) => (
                    <div
                      key={url}
                      className="aspect-[4/3] rounded-lg overflow-hidden border border-slate-200 bg-slate-100"
                    >
                      <img
                        src={url}
                        alt={`${facility.name} gallery preview ${idx + 1}`}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};
