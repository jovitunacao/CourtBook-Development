// ==============================================================================
// LockACourt (AratReserve) — Public Court Landing Pages & Media Service
// File: src/lib/courtLandingService.ts
// ==============================================================================

import { supabase, type SupabaseCourt, type SupabaseFacility } from './supabaseClient';
import { getVenueLandingUrl, normalizeFacilitySlug } from './venueSubdomain';

export { normalizeFacilitySlug };

export const FACILITY_LANDING_MEDIA_BUCKET = 'facility-landing-media';
export const ALLOWED_LANDING_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_LANDING_MEDIA_BYTES = 5 * 1024 * 1024;
export const MAX_LANDING_AMENITIES = 25;
export const MAX_LANDING_GALLERY_ITEMS = 12;

export interface FacilityLandingPage {
  facility_id: string;
  is_published: boolean;
  headline: string | null;
  about: string | null;
  amenities: string[];
  logo_path: string | null;
  cover_path: string | null;
  gallery_paths: string[];
  contact_phone: string | null;
  contact_email: string | null;
  facebook_url: string | null;
  instagram_url: string | null;
  google_maps_url: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface FacilityLandingDraftInput {
  is_published: boolean;
  headline: string;
  about: string;
  amenities: string[];
  logo_path: string | null;
  cover_path: string | null;
  gallery_paths: string[];
  contact_phone: string;
  contact_email: string;
  facebook_url: string;
  instagram_url: string;
  google_maps_url: string;
}

export interface PublicFacilityLandingData {
  facility: SupabaseFacility;
  courts: SupabaseCourt[];
  landing: FacilityLandingPage;
  isDraftPreview: boolean;
}

export function getCourtLandingPath(slug: string): string {
  const clean = normalizeFacilitySlug(slug);
  if (!clean) return '/courts';
  return `/courts/${encodeURIComponent(clean)}`;
}

export function getCourtLandingPublicUrl(slug: string, baseUrl?: string): string {
  return getVenueLandingUrl(slug, baseUrl);
}

export function isValidSafeHttpUrl(url: string | null | undefined): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return true;
  if (trimmed.length > 500 || /[<>]/.test(trimmed) || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidEmailAddress(email: string | null | undefined): boolean {
  const trimmed = (email || '').trim();
  if (!trimmed) return true;
  if (trimmed.length > 160) return false;
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(trimmed);
}

export function isValidLandingMediaPath(
  path: string | null | undefined,
  facilityId?: string
): boolean {
  if (!path) return false;
  const clean = path.trim();
  if (!clean || clean.length > 500 || clean.includes('..')) return false;
  if (!/^facilities\/[0-9a-fA-F-]{36}\/[A-Za-z0-9._-]+$/.test(clean)) {
    return false;
  }
  if (facilityId) {
    const expectedPrefix = `facilities/${facilityId.toLowerCase()}/`;
    if (!clean.toLowerCase().startsWith(expectedPrefix)) {
      return false;
    }
  }
  return true;
}

export function resolveLandingMediaUrl(path: string | null | undefined): string | null {
  if (!isValidLandingMediaPath(path)) return null;
  if (!supabase) return null;
  const clean = (path || '').trim();
  const { data } = supabase.storage.from(FACILITY_LANDING_MEDIA_BUCKET).getPublicUrl(clean);
  return data?.publicUrl || null;
}

export function isFacilityEligibleForLanding(
  facility: Pick<SupabaseFacility, 'is_active' | 'is_demo'> | null | undefined
): boolean {
  if (!facility) return false;
  return facility.is_active === true && facility.is_demo === false;
}

export function isLandingVisibleToPublic(
  facility: Pick<SupabaseFacility, 'is_active' | 'is_demo'> | null | undefined,
  landing: Pick<FacilityLandingPage, 'is_published'> | null | undefined
): boolean {
  if (!isFacilityEligibleForLanding(facility)) return false;
  return Boolean(landing?.is_published);
}

export function canManageFacilityLanding(
  role: string | null | undefined,
  facility: Pick<SupabaseFacility, 'is_active' | 'is_demo'> | null | undefined,
  isDemoSession: boolean = false
): boolean {
  if (isDemoSession) return false;
  if (!facility || facility.is_demo === true) return false;
  return role === 'owner' || role === 'admin';
}

export function canPublishFacilityLanding(
  role: string | null | undefined,
  facility: Pick<SupabaseFacility, 'is_active' | 'is_demo'> | null | undefined,
  isDemoSession: boolean = false
): boolean {
  if (!canManageFacilityLanding(role, facility, isDemoSession)) return false;
  return facility?.is_active === true;
}

export function filterPublicLandingCourts(
  courts: SupabaseCourt[],
  facilityId: string
): SupabaseCourt[] {
  return [...courts]
    .filter((c) => c.facility_id === facilityId && c.is_enabled === true)
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
}

export function formatOperatingHoursLabel(openHour: number, closeHour: number): string {
  const fmt = (hr: number): string => {
    const normalized = ((hr % 24) + 24) % 24;
    if (hr === 24) return '12:00 AM';
    const period = normalized >= 12 ? 'PM' : 'AM';
    const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
    return `${hour12}:00 ${period}`;
  };
  return `${fmt(openHour)} – ${fmt(closeHour)}`;
}

export function createEmptyLandingDraft(
  facility?: Pick<SupabaseFacility, 'tagline'> | null
): FacilityLandingDraftInput {
  return {
    is_published: false,
    headline: facility?.tagline || '',
    about: '',
    amenities: [],
    logo_path: null,
    cover_path: null,
    gallery_paths: [],
    contact_phone: '',
    contact_email: '',
    facebook_url: '',
    instagram_url: '',
    google_maps_url: '',
  };
}

export function mapLandingRecordToDraft(
  record: FacilityLandingPage | null | undefined,
  facility?: Pick<SupabaseFacility, 'tagline'> | null
): FacilityLandingDraftInput {
  if (!record) return createEmptyLandingDraft(facility);
  return {
    is_published: Boolean(record.is_published),
    headline: record.headline || '',
    about: record.about || '',
    amenities: Array.isArray(record.amenities) ? [...record.amenities] : [],
    logo_path: record.logo_path || null,
    cover_path: record.cover_path || null,
    gallery_paths: Array.isArray(record.gallery_paths) ? [...record.gallery_paths] : [],
    contact_phone: record.contact_phone || '',
    contact_email: record.contact_email || '',
    facebook_url: record.facebook_url || '',
    instagram_url: record.instagram_url || '',
    google_maps_url: record.google_maps_url || '',
  };
}

export function validateLandingDraftInput(
  input: FacilityLandingDraftInput,
  facilityId?: string
): { valid: boolean; errors: string[]; sanitized: FacilityLandingDraftInput } {
  const errors: string[] = [];

  const headline = (input.headline || '').trim();
  const about = (input.about || '').trim();
  const contactPhone = (input.contact_phone || '').trim();
  const contactEmail = (input.contact_email || '').trim();
  const facebookUrl = (input.facebook_url || '').trim();
  const instagramUrl = (input.instagram_url || '').trim();
  const googleMapsUrl = (input.google_maps_url || '').trim();

  if (headline.length > 160) errors.push('Headline must be 160 characters or fewer.');
  if (/[<>]/.test(headline)) errors.push('Headline contains invalid characters (< or >).');

  if (about.length > 3000) errors.push('About description must be 3,000 characters or fewer.');
  if (/[<>]/.test(about)) errors.push('About description contains invalid characters (< or >).');

  if (contactPhone.length > 40) errors.push('Contact phone must be 40 characters or fewer.');
  if (/[<>]/.test(contactPhone)) errors.push('Contact phone contains invalid characters (< or >).');

  if (!isValidEmailAddress(contactEmail)) {
    errors.push('Please enter a valid contact email address.');
  }

  if (!isValidSafeHttpUrl(facebookUrl)) {
    errors.push('Facebook link must start with http:// or https://.');
  }
  if (!isValidSafeHttpUrl(instagramUrl)) {
    errors.push('Instagram link must start with http:// or https://.');
  }
  if (!isValidSafeHttpUrl(googleMapsUrl)) {
    errors.push('Google Maps link must start with http:// or https://.');
  }

  const seenAmenities = new Set<string>();
  const cleanAmenities: string[] = [];
  for (const raw of input.amenities || []) {
    const label = (raw || '').trim();
    if (!label) continue;
    if (label.length > 60 || /[<>]/.test(label)) {
      errors.push(`Amenity "${label.slice(0, 24)}" is invalid or too long (max 60 characters).`);
      continue;
    }
    const key = label.toLowerCase();
    if (!seenAmenities.has(key)) {
      seenAmenities.add(key);
      cleanAmenities.push(label);
    }
  }
  if (cleanAmenities.length > MAX_LANDING_AMENITIES) {
    errors.push(`You can list up to ${MAX_LANDING_AMENITIES} amenities.`);
  }

  const logoPath = input.logo_path ? input.logo_path.trim() : null;
  if (logoPath && !isValidLandingMediaPath(logoPath, facilityId)) {
    errors.push('Logo media path is invalid for this facility.');
  }

  const coverPath = input.cover_path ? input.cover_path.trim() : null;
  if (coverPath && !isValidLandingMediaPath(coverPath, facilityId)) {
    errors.push('Cover image path is invalid for this facility.');
  }

  const cleanGallery: string[] = [];
  const seenGallery = new Set<string>();
  for (const rawPath of input.gallery_paths || []) {
    const cleanPath = (rawPath || '').trim();
    if (!cleanPath) continue;
    if (!isValidLandingMediaPath(cleanPath, facilityId)) {
      errors.push('One or more gallery image paths are invalid for this facility.');
      continue;
    }
    if (!seenGallery.has(cleanPath)) {
      seenGallery.add(cleanPath);
      cleanGallery.push(cleanPath);
    }
  }
  if (cleanGallery.length > MAX_LANDING_GALLERY_ITEMS) {
    errors.push(`Gallery supports up to ${MAX_LANDING_GALLERY_ITEMS} images.`);
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitized: {
      is_published: Boolean(input.is_published),
      headline,
      about,
      amenities: cleanAmenities.slice(0, MAX_LANDING_AMENITIES),
      logo_path: logoPath,
      cover_path: coverPath,
      gallery_paths: cleanGallery.slice(0, MAX_LANDING_GALLERY_ITEMS),
      contact_phone: contactPhone,
      contact_email: contactEmail,
      facebook_url: facebookUrl,
      instagram_url: instagramUrl,
      google_maps_url: googleMapsUrl,
    },
  };
}

export async function fetchPublicFacilityLanding(
  slug: string,
  options?: { allowOwnerDraftPreviewForFacilityId?: string | null }
): Promise<{ data: PublicFacilityLandingData | null; notFound: boolean; error: string | null }> {
  const cleanSlug = normalizeFacilitySlug(slug);
  if (!cleanSlug) {
    return { data: null, notFound: true, error: null };
  }

  if (!supabase) {
    return { data: null, notFound: true, error: 'Database connection unavailable.' };
  }

  const { data: facilityData, error: facilityErr } = await supabase
    .from('facilities')
    .select(
      'id, organization_id, app_type, name, slug, tagline, address, timezone, currency, open_hour, close_hour, default_hourly_rate, booking_confirmation_mode, hold_duration_minutes, is_active, is_demo'
    )
    .eq('slug', cleanSlug)
    .eq('is_active', true)
    .eq('is_demo', false)
    .maybeSingle();

  if (facilityErr) {
    return { data: null, notFound: false, error: facilityErr.message };
  }

  if (!facilityData) {
    return { data: null, notFound: true, error: null };
  }

  const facility = facilityData as SupabaseFacility;
  if (!isFacilityEligibleForLanding(facility)) {
    return { data: null, notFound: true, error: null };
  }

  const [landingRes, courtsRes] = await Promise.all([
    supabase
      .from('facility_landing_pages')
      .select(
        'facility_id, is_published, headline, about, amenities, logo_path, cover_path, gallery_paths, contact_phone, contact_email, facebook_url, instagram_url, google_maps_url, created_at, updated_at'
      )
      .eq('facility_id', facility.id)
      .maybeSingle(),
    supabase
      .from('courts')
      .select(
        'id, facility_id, name, sport_type, tag, surface_type, description, hourly_rate, is_enabled, display_order'
      )
      .eq('facility_id', facility.id)
      .eq('is_enabled', true)
      .order('display_order', { ascending: true }),
  ]);

  if (landingRes.error) {
    return { data: null, notFound: false, error: landingRes.error.message };
  }
  if (courtsRes.error) {
    return { data: null, notFound: false, error: courtsRes.error.message };
  }

  const landing = landingRes.data as FacilityLandingPage | null;
  if (!landing) {
    return { data: null, notFound: true, error: null };
  }

  const canPreviewOwnDraft =
    Boolean(options?.allowOwnerDraftPreviewForFacilityId) &&
    options?.allowOwnerDraftPreviewForFacilityId === facility.id;

  if (!landing.is_published && !canPreviewOwnDraft) {
    return { data: null, notFound: true, error: null };
  }

  const courts = filterPublicLandingCourts((courtsRes.data || []) as SupabaseCourt[], facility.id);

  return {
    data: {
      facility,
      courts,
      landing,
      isDraftPreview: !landing.is_published,
    },
    notFound: false,
    error: null,
  };
}

export async function fetchOwnerFacilityLanding(
  facilityId: string
): Promise<{ landing: FacilityLandingPage | null; error: string | null }> {
  if (!supabase) return { landing: null, error: 'Database connection unavailable.' };
  if (!facilityId) return { landing: null, error: 'Facility ID is required.' };

  const { data, error } = await supabase
    .from('facility_landing_pages')
    .select(
      'facility_id, is_published, headline, about, amenities, logo_path, cover_path, gallery_paths, contact_phone, contact_email, facebook_url, instagram_url, google_maps_url, created_at, updated_at'
    )
    .eq('facility_id', facilityId)
    .maybeSingle();

  if (error) {
    return { landing: null, error: error.message };
  }

  return { landing: (data as FacilityLandingPage) || null, error: null };
}

export async function saveFacilityLandingPage(
  facilityId: string,
  input: FacilityLandingDraftInput
): Promise<{ landing: FacilityLandingPage | null; error: string | null }> {
  if (!supabase) return { landing: null, error: 'Database connection unavailable.' };
  if (!facilityId) return { landing: null, error: 'Facility ID is required.' };

  const validation = validateLandingDraftInput(input, facilityId);
  if (!validation.valid) {
    return { landing: null, error: validation.errors[0] || 'Invalid landing page details.' };
  }

  const s = validation.sanitized;
  const payload = {
    facility_id: facilityId,
    is_published: s.is_published,
    headline: s.headline || null,
    about: s.about || null,
    amenities: s.amenities,
    logo_path: s.logo_path || null,
    cover_path: s.cover_path || null,
    gallery_paths: s.gallery_paths,
    contact_phone: s.contact_phone || null,
    contact_email: s.contact_email || null,
    facebook_url: s.facebook_url || null,
    instagram_url: s.instagram_url || null,
    google_maps_url: s.google_maps_url || null,
  };

  const { data, error } = await supabase
    .from('facility_landing_pages')
    .upsert(payload, { onConflict: 'facility_id' })
    .select(
      'facility_id, is_published, headline, about, amenities, logo_path, cover_path, gallery_paths, contact_phone, contact_email, facebook_url, instagram_url, google_maps_url, created_at, updated_at'
    )
    .single();

  if (error) {
    return { landing: null, error: error.message };
  }

  return { landing: data as FacilityLandingPage, error: null };
}

export async function uploadFacilityLandingMedia(
  facilityId: string,
  kind: 'logo' | 'cover' | 'gallery',
  file: File
): Promise<{ path?: string; error: string | null }> {
  if (!supabase) return { error: 'Storage client unavailable.' };
  if (!facilityId) return { error: 'Facility ID is required.' };
  if (!ALLOWED_LANDING_MEDIA_TYPES.has(file.type)) {
    return { error: 'Unsupported image format. Please upload JPEG, PNG, or WebP.' };
  }
  if (file.size > MAX_LANDING_MEDIA_BYTES) {
    return { error: 'Image must be 5 MB or smaller.' };
  }

  const ext =
    file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const nonce = Math.random().toString(36).slice(2, 8);
  const objectPath = `facilities/${facilityId}/${kind}-${Date.now()}-${nonce}.${ext}`;

  const { error } = await supabase.storage
    .from(FACILITY_LANDING_MEDIA_BUCKET)
    .upload(objectPath, file, {
      cacheControl: '3600',
      contentType: file.type,
      upsert: false,
    });

  if (error) {
    return { error: error.message };
  }

  return { path: objectPath, error: null };
}

export async function removeFacilityLandingMedia(
  paths: string[]
): Promise<{ error: string | null }> {
  if (!supabase) return { error: null };
  const validPaths = paths.filter((p) => isValidLandingMediaPath(p));
  if (validPaths.length === 0) return { error: null };
  const { error } = await supabase.storage
    .from(FACILITY_LANDING_MEDIA_BUCKET)
    .remove(validPaths);
  return { error: error?.message || null };
}

/**
 * Resolves the public `/courts/:slug` path for a venue directory card strictly when
 * the facility is active, non-demo, has a valid slug, and has a published landing page.
 */
export function resolveDirectoryLandingPath(
  facility: Pick<SupabaseFacility, 'id' | 'slug' | 'is_active' | 'is_demo'> | null | undefined,
  publishedLandingIds: ReadonlySet<string> | null | undefined
): string | null {
  if (!facility || !publishedLandingIds || !isFacilityEligibleForLanding(facility)) {
    return null;
  }
  if (!publishedLandingIds.has(facility.id)) {
    return null;
  }
  const cleanSlug = normalizeFacilitySlug(facility.slug);
  if (!cleanSlug) return null;
  return getCourtLandingPath(cleanSlug);
}

/**
 * Resolves the canonical public landing URL for a venue directory card strictly when
 * the facility is active, non-demo, has a valid slug, and has a published landing page.
 * Returns https://<slug>.lockacourt.com on production hosts, or <base>/courts/<slug>
 * on localhost / preview hosts.
 */
export function resolveDirectoryLandingUrl(
  facility: Pick<SupabaseFacility, 'id' | 'slug' | 'is_active' | 'is_demo'> | null | undefined,
  publishedLandingIds: ReadonlySet<string> | null | undefined,
  baseUrl?: string
): string | null {
  if (!facility || !publishedLandingIds || !isFacilityEligibleForLanding(facility)) {
    return null;
  }
  if (!publishedLandingIds.has(facility.id)) {
    return null;
  }
  const cleanSlug = normalizeFacilitySlug(facility.slug);
  if (!cleanSlug) return null;
  return getVenueLandingUrl(cleanSlug, baseUrl);
}

/**
 * Checks whether two landing page drafts contain identical user-editable content.
 */
export function areLandingDraftsEqual(
  a: FacilityLandingDraftInput,
  b: FacilityLandingDraftInput
): boolean {
  const normArr = (items: string[] | undefined) => (items || []).map((v) => v.trim());
  const aAmenities = normArr(a.amenities);
  const bAmenities = normArr(b.amenities);
  const aGallery = normArr(a.gallery_paths);
  const bGallery = normArr(b.gallery_paths);

  return (
    Boolean(a.is_published) === Boolean(b.is_published) &&
    (a.headline || '').trim() === (b.headline || '').trim() &&
    (a.about || '').trim() === (b.about || '').trim() &&
    (a.logo_path || null) === (b.logo_path || null) &&
    (a.cover_path || null) === (b.cover_path || null) &&
    (a.contact_phone || '').trim() === (b.contact_phone || '').trim() &&
    (a.contact_email || '').trim() === (b.contact_email || '').trim() &&
    (a.facebook_url || '').trim() === (b.facebook_url || '').trim() &&
    (a.instagram_url || '').trim() === (b.instagram_url || '').trim() &&
    (a.google_maps_url || '').trim() === (b.google_maps_url || '').trim() &&
    aAmenities.length === bAmenities.length &&
    aAmenities.every((v, i) => v === bAmenities[i]) &&
    aGallery.length === bGallery.length &&
    aGallery.every((v, i) => v === bGallery[i])
  );
}

/**
 * Batch-fetches the set of facility IDs that currently have a published public landing page.
 * Fails closed to an empty set on missing client, empty input, or network/RLS errors so
 * directory cards never display broken `/courts/:slug` links.
 */
export async function fetchPublishedLandingIds(
  facilityIds: string[]
): Promise<Set<string>> {
  const uniqueIds = Array.from(new Set(facilityIds.map((id) => id.trim()).filter(Boolean)));
  if (!supabase || uniqueIds.length === 0) {
    return new Set<string>();
  }

  try {
    const { data, error } = await supabase
      .from('facility_landing_pages')
      .select('facility_id')
      .eq('is_published', true)
      .in('facility_id', uniqueIds);

    if (error || !Array.isArray(data)) {
      return new Set<string>();
    }

    return new Set(
      data
        .map((row) => (row as { facility_id?: string }).facility_id)
        .filter((id): id is string => Boolean(id))
    );
  } catch {
    return new Set<string>();
  }
}

