import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  Image as ImageIcon,
  Loader2,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import {
  ALLOWED_LANDING_MEDIA_TYPES,
  MAX_LANDING_AMENITIES,
  MAX_LANDING_GALLERY_ITEMS,
  MAX_LANDING_MEDIA_BYTES,
  areLandingDraftsEqual,
  canManageFacilityLanding,
  canPublishFacilityLanding,
  createEmptyLandingDraft,
  fetchOwnerFacilityLanding,
  getCourtLandingPath,
  getCourtLandingPublicUrl,
  mapLandingRecordToDraft,
  removeFacilityLandingMedia,
  resolveLandingMediaUrl,
  saveFacilityLandingPage,
  uploadFacilityLandingMedia,
  validateLandingDraftInput,
  type FacilityLandingDraftInput,
  type FacilityLandingPage,
} from '../../lib/courtLandingService';
import { FacilityLandingPreviewCard } from './FacilityLandingPreviewCard';

const QUICK_AMENITIES = [
  'Free Parking',
  'Air-Conditioned',
  'Locker & Showers',
  'Equipment Rental',
  'Water Station',
  'Player Lounge',
  'Pro Shop',
  'Night Lighting',
];

export const FacilityLandingEditorPage: React.FC = () => {
  const navigate = useNavigate();
  const { isConfigured, user, staffData, activePortalRole, isDemoSession } = useSupabaseAuth();

  const activeFacility = staffData?.activeFacility || null;
  const isOwnerOrAdmin = canManageFacilityLanding(activePortalRole, activeFacility, isDemoSession);
  const canPublish = canPublishFacilityLanding(activePortalRole, activeFacility, isDemoSession);

  const [savedRecord, setSavedRecord] = useState<FacilityLandingPage | null>(null);
  const [draft, setDraft] = useState<FacilityLandingDraftInput>(() =>
    createEmptyLandingDraft(activeFacility)
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [uploadingTarget, setUploadingTarget] = useState<'logo' | 'cover' | 'gallery' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [amenityInput, setAmenityInput] = useState<string>('');
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [showPreview, setShowPreview] = useState<boolean>(true);

  const loadExisting = useCallback(async () => {
    if (!isConfigured || !user || isDemoSession || !activeFacility || !isOwnerOrAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setAmenityInput('');
    const res = await fetchOwnerFacilityLanding(activeFacility.id);
    if (res.error) {
      setErrorMsg(res.error);
    } else {
      setSavedRecord(res.landing);
      setDraft(mapLandingRecordToDraft(res.landing, activeFacility));
    }
    setLoading(false);
  }, [isConfigured, user, isDemoSession, activeFacility, isOwnerOrAdmin]);

  useEffect(() => {
    void loadExisting();
  }, [loadExisting]);

  const persistDraft = async (nextPublishedState?: boolean): Promise<FacilityLandingPage | null> => {
    if (!activeFacility || !isOwnerOrAdmin) return null;
    const payload: FacilityLandingDraftInput = {
      ...draft,
      is_published:
        typeof nextPublishedState === 'boolean' ? nextPublishedState : draft.is_published,
    };

    if (payload.is_published && !canPublish) {
      setErrorMsg('Only active, non-demo facilities can publish a public landing page.');
      return null;
    }

    const validation = validateLandingDraftInput(payload, activeFacility.id);
    if (!validation.valid) {
      setErrorMsg(validation.errors[0] || 'Please fix the highlighted fields before saving.');
      return null;
    }

    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await saveFacilityLandingPage(activeFacility.id, payload);
    setSaving(false);

    if (res.error || !res.landing) {
      setErrorMsg(res.error || 'Could not save landing page changes.');
      return null;
    }

    setSavedRecord(res.landing);
    setDraft(mapLandingRecordToDraft(res.landing, activeFacility));
    if (nextPublishedState === true) {
      setStatusMsg('Landing page published and live for public bookings.');
    } else if (nextPublishedState === false) {
      setStatusMsg('Landing page unpublished and hidden from public visitors.');
    } else {
      setStatusMsg(
        res.landing.is_published
          ? 'Published landing page updated.'
          : 'Draft saved securely.'
      );
    }
    return res.landing;
  };

  const handlePreviewPublicPage = async () => {
    if (!activeFacility) return;
    if (!savedRecord) {
      const created = await persistDraft(false);
      if (!created) return;
    }
    navigate(getCourtLandingPath(activeFacility.slug));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCopyPublicUrl = async () => {
    if (!activeFacility) return;
    try {
      await navigator.clipboard.writeText(getCourtLandingPublicUrl(activeFacility.slug));
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      // Clipboard blocked in restricted browser contexts
    }
  };

  const handleAddAmenity = (labelRaw?: string) => {
    const label = (labelRaw ?? amenityInput).trim();
    if (!label) return;
    if (label.length > 60 || /[<>]/.test(label)) {
      setErrorMsg('Amenity labels must be 1–60 characters without < or >.');
      return;
    }
    const alreadyExists = draft.amenities.some(
      (a) => a.toLowerCase() === label.toLowerCase()
    );
    if (alreadyExists) {
      setAmenityInput('');
      return;
    }
    if (draft.amenities.length >= MAX_LANDING_AMENITIES) {
      setErrorMsg(`You can add up to ${MAX_LANDING_AMENITIES} amenities.`);
      return;
    }
    setErrorMsg(null);
    setDraft((prev) => ({ ...prev, amenities: [...prev.amenities, label] }));
    if (labelRaw === undefined) setAmenityInput('');
  };

  const handleRemoveAmenity = (label: string) => {
    setDraft((prev) => ({
      ...prev,
      amenities: prev.amenities.filter((item) => item !== label),
    }));
  };

  const handleUploadFile = async (
    kind: 'logo' | 'cover' | 'gallery',
    file: File | undefined | null
  ) => {
    if (!file || !activeFacility || !isOwnerOrAdmin) return;
    if (!ALLOWED_LANDING_MEDIA_TYPES.has(file.type)) {
      setErrorMsg('Unsupported image type. Upload a JPEG, PNG, or WebP image.');
      return;
    }
    if (file.size > MAX_LANDING_MEDIA_BYTES) {
      setErrorMsg('Image exceeds the 5 MB upload limit.');
      return;
    }
    if (kind === 'gallery' && draft.gallery_paths.length >= MAX_LANDING_GALLERY_ITEMS) {
      setErrorMsg(`Gallery is limited to ${MAX_LANDING_GALLERY_ITEMS} images.`);
      return;
    }

    setUploadingTarget(kind);
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await uploadFacilityLandingMedia(activeFacility.id, kind, file);
    setUploadingTarget(null);

    if (res.error || !res.path) {
      setErrorMsg(res.error || 'Image upload failed.');
      return;
    }

    if (kind === 'logo') {
      setDraft((prev) => ({ ...prev, logo_path: res.path! }));
    } else if (kind === 'cover') {
      setDraft((prev) => ({ ...prev, cover_path: res.path! }));
    } else {
      setDraft((prev) => ({
        ...prev,
        gallery_paths: [...prev.gallery_paths, res.path!].slice(0, MAX_LANDING_GALLERY_ITEMS),
      }));
    }
    setStatusMsg('Image uploaded. Save or publish to update your venue page.');
  };

  const handleRemoveMedia = async (kind: 'logo' | 'cover' | 'gallery', pathToRemove: string) => {
    if (!pathToRemove) return;
    if (kind === 'logo') {
      setDraft((prev) => ({ ...prev, logo_path: null }));
    } else if (kind === 'cover') {
      setDraft((prev) => ({ ...prev, cover_path: null }));
    } else {
      setDraft((prev) => ({
        ...prev,
        gallery_paths: prev.gallery_paths.filter((p) => p !== pathToRemove),
      }));
    }
    // Best-effort remove unused file if it wasn't the persisted saved path
    const persistedInSaved =
      savedRecord?.logo_path === pathToRemove ||
      savedRecord?.cover_path === pathToRemove ||
      (savedRecord?.gallery_paths || []).includes(pathToRemove);
    if (!persistedInSaved) {
      await removeFacilityLandingMedia([pathToRemove]);
    }
  };

  const handleMoveGalleryItem = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= draft.gallery_paths.length) return;
    setDraft((prev) => {
      const next = [...prev.gallery_paths];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return { ...prev, gallery_paths: next };
    });
  };

  // Offline / Demo Mode Guard
  if (!isConfigured || !user || isDemoSession || !activeFacility) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 max-w-2xl space-y-4">
        <div className="flex items-start gap-3">
          <Lock className="w-5 h-5 text-slate-500 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h1 className="text-lg font-extrabold text-[#051332]">
              Public Landing Pages Unavailable in Demo Mode
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sign in with a live registered business account managing an active, non-demo facility to customize and publish your venue&apos;s public booking page.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Demo Facility Guard
  if (activeFacility.is_demo) {
    return (
      <div className="bg-white rounded-2xl border border-amber-200 p-8 max-w-2xl space-y-3">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h1 className="text-lg font-extrabold text-[#051332]">
              Demo Venues Cannot Publish Public Landing Pages
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Demo facilities are strictly excluded from public venue landing pages. Select an active live venue from the sidebar switcher to continue.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Role Permission Guard (Owner & Admin Only)
  if (!isOwnerOrAdmin) {
    return (
      <div
        data-testid="landing-editor-restricted"
        className="bg-white rounded-2xl border border-slate-200 p-8 max-w-2xl space-y-3"
      >
        <div className="flex items-start gap-3">
          <Lock className="w-5 h-5 text-slate-500 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h1 className="text-lg font-extrabold text-[#051332]">
              Owner or Administrator Access Required
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Your current role ({activePortalRole || 'staff'}) cannot edit or publish {activeFacility.name}&apos;s public landing page. Ask an organization owner or administrator to manage landing page settings.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const publicUrl = getCourtLandingPublicUrl(activeFacility.slug);
  const publicPath = getCourtLandingPath(activeFacility.slug);
  const isCrossOriginPublicUrl =
    /^https?:\/\//i.test(publicUrl) &&
    typeof window !== 'undefined' &&
    !publicUrl.startsWith(window.location.origin);
  const coverUrl = resolveLandingMediaUrl(draft.cover_path);
  const logoUrl = resolveLandingMediaUrl(draft.logo_path);
  const baselineDraft = savedRecord
    ? mapLandingRecordToDraft(savedRecord, activeFacility)
    : createEmptyLandingDraft(activeFacility);
  const hasUnsavedChanges = !areLandingDraftsEqual(draft, baselineDraft);

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Public Venue Landing Page
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Share a dedicated booking page for {activeFacility.name} directly under LockACourt.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            aria-pressed={showPreview}
            onClick={() => setShowPreview((prev) => !prev)}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
          >
            {showPreview ? (
              <PanelRightClose className="w-3.5 h-3.5" />
            ) : (
              <PanelRightOpen className="w-3.5 h-3.5" />
            )}
            <span>{showPreview ? 'Hide Preview' : 'Show Preview'}</span>
          </button>

          {draft.is_published && savedRecord && isCrossOriginPublicUrl && !saving && !loading ? (
            <a
              href={publicUrl}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>View Public Page</span>
              <ExternalLink className="w-3 h-3 text-slate-400" />
            </a>
          ) : (
            <button
              type="button"
              disabled={saving || loading}
              onClick={() => void handlePreviewPublicPage()}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>{draft.is_published ? 'View Public Page' : 'Preview Draft'}</span>
              <ExternalLink className="w-3 h-3 text-slate-400" />
            </button>
          )}

          <button
            type="button"
            disabled={saving || loading}
            onClick={() => void persistDraft(draft.is_published)}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>{draft.is_published ? 'Save Changes' : 'Save Draft'}</span>
          </button>

          {draft.is_published ? (
            <button
              type="button"
              disabled={saving || loading}
              onClick={() => void persistDraft(false)}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <span>Unpublish</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={saving || loading || !canPublish}
              onClick={() => void persistDraft(true)}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Publish Landing Page</span>
            </button>
          )}
        </div>
      </div>

      {/* Status & Public URL Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <span className="text-slate-500">Status:</span>
            <span className={draft.is_published ? 'text-emerald-700' : 'text-amber-700'}>
              {draft.is_published ? 'Published (Live to Visitors)' : 'Draft (Hidden from Public)'}
            </span>
            {hasUnsavedChanges && (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span className="text-amber-700">Unsaved changes</span>
              </>
            )}
          </div>
          <p className="text-xs sm:text-sm font-mono text-[#051332] truncate">{publicUrl}</p>
          {!activeFacility.is_active && (
            <p className="text-xs text-amber-700 font-semibold">
              This facility is currently inactive. Activate the facility in Facilities &amp; Courts before publishing.
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {publicUrl !== `${typeof window !== 'undefined' ? window.location.origin : ''}${publicPath}` && (
            <span className="text-[11px] text-slate-400 hidden sm:inline font-mono">
              Also at {publicPath}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleCopyPublicUrl()}
            className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#051332] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {copiedUrl ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedUrl ? 'Copied' : 'Copy Link'}</span>
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800 flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-800 flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>{statusMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
          Loading venue landing page configuration...
        </div>
      ) : (
        <div
          className={
            showPreview
              ? 'grid grid-cols-1 xl:grid-cols-12 gap-6 items-start'
              : 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start'
          }
        >
          <div
            className={
              showPreview
                ? 'xl:col-span-7 space-y-6'
                : 'lg:col-span-12 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start'
            }
          >
            {/* Left Column: Details, About, Amenities, Contact */}
            <div className={showPreview ? 'space-y-6' : 'lg:col-span-7 space-y-6'}>
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
              <h2 className="text-sm font-extrabold text-[#051332]">Venue Story &amp; Details</h2>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700" htmlFor="landing-headline">
                  Headline
                </label>
                <input
                  id="landing-headline"
                  type="text"
                  maxLength={160}
                  value={draft.headline}
                  onChange={(e) => setDraft((prev) => ({ ...prev, headline: e.target.value }))}
                  placeholder={activeFacility.tagline || 'Indoor championship courts open daily'}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#155DFB]"
                />
                <p className="text-[11px] text-slate-400">
                  Shown directly under {activeFacility.name} in the hero section (max 160 characters).
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700" htmlFor="landing-about">
                  About the Venue
                </label>
                <textarea
                  id="landing-about"
                  rows={5}
                  maxLength={3000}
                  value={draft.about}
                  onChange={(e) => setDraft((prev) => ({ ...prev, about: e.target.value }))}
                  placeholder="Describe your court surfaces, lighting, parking access, coaching availability, and house rules..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#155DFB]"
                />
              </div>

              {/* Amenities */}
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700" htmlFor="landing-amenity-input">
                    Amenities ({draft.amenities.length}/{MAX_LANDING_AMENITIES})
                  </label>
                </div>

                <div className="flex gap-2">
                  <input
                    id="landing-amenity-input"
                    type="text"
                    maxLength={60}
                    value={amenityInput}
                    onChange={(e) => setAmenityInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddAmenity();
                      }
                    }}
                    placeholder="Add an amenity (e.g. Shower Rooms)"
                    className="flex-1 px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-[#155DFB]"
                  />
                  <button
                    type="button"
                    onClick={() => handleAddAmenity()}
                    className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {QUICK_AMENITIES.filter(
                    (preset) => !draft.amenities.some((a) => a.toLowerCase() === preset.toLowerCase())
                  ).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleAddAmenity(preset)}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
                    >
                      + {preset}
                    </button>
                  ))}
                </div>

                {draft.amenities.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {draft.amenities.map((item) => (
                      <span
                        key={item}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-semibold text-[#051332]"
                      >
                        <span>{item}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${item}`}
                          onClick={() => handleRemoveAmenity(item)}
                          className="text-slate-500 hover:text-red-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Contact & External Links */}
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
              <h2 className="text-sm font-extrabold text-[#051332]">Contact &amp; Links</h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700" htmlFor="landing-phone">
                    Contact Phone
                  </label>
                  <input
                    id="landing-phone"
                    type="tel"
                    maxLength={40}
                    value={draft.contact_phone}
                    onChange={(e) => setDraft((prev) => ({ ...prev, contact_phone: e.target.value }))}
                    placeholder="+63 917 123 4567"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#155DFB]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700" htmlFor="landing-email">
                    Contact Email
                  </label>
                  <input
                    id="landing-email"
                    type="email"
                    maxLength={160}
                    value={draft.contact_email}
                    onChange={(e) => setDraft((prev) => ({ ...prev, contact_email: e.target.value }))}
                    placeholder="bookings@yourvenue.com"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#155DFB]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700" htmlFor="landing-maps">
                  Google Maps URL
                </label>
                <input
                  id="landing-maps"
                  type="url"
                  maxLength={500}
                  value={draft.google_maps_url}
                  onChange={(e) => setDraft((prev) => ({ ...prev, google_maps_url: e.target.value }))}
                  placeholder="https://maps.google.com/..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#155DFB]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700" htmlFor="landing-facebook">
                    Facebook URL
                  </label>
                  <input
                    id="landing-facebook"
                    type="url"
                    maxLength={500}
                    value={draft.facebook_url}
                    onChange={(e) => setDraft((prev) => ({ ...prev, facebook_url: e.target.value }))}
                    placeholder="https://facebook.com/yourvenue"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#155DFB]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700" htmlFor="landing-instagram">
                    Instagram URL
                  </label>
                  <input
                    id="landing-instagram"
                    type="url"
                    maxLength={500}
                    value={draft.instagram_url}
                    onChange={(e) => setDraft((prev) => ({ ...prev, instagram_url: e.target.value }))}
                    placeholder="https://instagram.com/yourvenue"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#155DFB]"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Logo, Cover & Photo Gallery */}
          <div className={showPreview ? 'space-y-6' : 'lg:col-span-5 space-y-6'}>
            {/* Logo & Cover */}
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
              <div>
                <h2 className="text-sm font-extrabold text-[#051332]">Branding &amp; Cover Photo</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  JPEG, PNG, or WebP up to 5 MB each.
                </p>
              </div>

              {/* Cover Upload */}
              <div className="space-y-2">
                <span className="block text-xs font-bold text-slate-700">Cover Image</span>
                {coverUrl ? (
                  <div className="relative rounded-xl overflow-hidden border border-slate-200 aspect-[16/9] bg-slate-100">
                    <img
                      src={coverUrl}
                      alt="Venue cover preview"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 py-8 text-center text-xs text-slate-500">
                    No cover image uploaded
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <label className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                    {uploadingTarget === 'cover' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{draft.cover_path ? 'Replace Cover' : 'Upload Cover'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="sr-only"
                      disabled={uploadingTarget !== null}
                      onChange={(e) => {
                        void handleUploadFile('cover', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>

                  {draft.cover_path && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveMedia('cover', draft.cover_path!)}
                      className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-red-50 hover:text-red-700 text-xs font-semibold text-slate-600 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Logo Upload */}
              <div className="space-y-2 pt-3 border-t border-slate-100">
                <span className="block text-xs font-bold text-slate-700">Venue Logo</span>
                <div className="flex items-center gap-4">
                  {logoUrl ? (
                    <img
                      src={logoUrl}
                      alt="Venue logo preview"
                      referrerPolicy="no-referrer"
                      className="w-16 h-16 rounded-2xl object-cover border border-slate-200 bg-white shrink-0"
                    />
                  ) : (
                    <div className="w-16 h-16 rounded-2xl bg-[#051332] text-white font-extrabold text-lg flex items-center justify-center shrink-0">
                      {activeFacility.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <label className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                      {uploadingTarget === 'logo' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>{draft.logo_path ? 'Replace Logo' : 'Upload Logo'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="sr-only"
                        disabled={uploadingTarget !== null}
                        onChange={(e) => {
                          void handleUploadFile('logo', e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>

                    {draft.logo_path && (
                      <button
                        type="button"
                        onClick={() => void handleRemoveMedia('logo', draft.logo_path!)}
                        className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-red-50 hover:text-red-700 text-xs font-semibold text-slate-600 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Gallery Photos */}
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-extrabold text-[#051332]">
                    Photo Gallery ({draft.gallery_paths.length}/{MAX_LANDING_GALLERY_ITEMS})
                  </h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Showcase your courts, lighting, and seating areas.
                  </p>
                </div>

                {draft.gallery_paths.length < MAX_LANDING_GALLERY_ITEMS && (
                  <label className="px-3 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                    {uploadingTarget === 'gallery' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>Add Photo</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="sr-only"
                      disabled={uploadingTarget !== null}
                      onChange={(e) => {
                        void handleUploadFile('gallery', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                )}
              </div>

              {draft.gallery_paths.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 py-8 px-4 text-center space-y-1.5">
                  <ImageIcon className="w-5 h-5 text-slate-400 mx-auto" />
                  <p className="text-xs text-slate-500">
                    No gallery photos added yet.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {draft.gallery_paths.map((path, index) => {
                    const url = resolveLandingMediaUrl(path);
                    return (
                      <div
                        key={path}
                        className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-slate-200 bg-slate-50"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {url ? (
                            <img
                              src={url}
                              alt={`Gallery item ${index + 1}`}
                              referrerPolicy="no-referrer"
                              className="w-16 h-12 rounded-lg object-cover border border-slate-200 bg-white shrink-0"
                            />
                          ) : (
                            <div className="w-16 h-12 rounded-lg bg-slate-200 shrink-0" />
                          )}
                          <span className="text-xs font-semibold text-slate-700 truncate">
                            Photo {index + 1}
                          </span>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label="Move photo earlier"
                            disabled={index === 0}
                            onClick={() => handleMoveGalleryItem(index, -1)}
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 disabled:opacity-40 cursor-pointer"
                          >
                            <ArrowLeft className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Move photo later"
                            disabled={index === draft.gallery_paths.length - 1}
                            onClick={() => handleMoveGalleryItem(index, 1)}
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 disabled:opacity-40 cursor-pointer"
                          >
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Remove gallery photo"
                            onClick={() => void handleRemoveMedia('gallery', path)}
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-red-50 hover:text-red-600 text-slate-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          </div>

          {showPreview && (
            <div className="xl:col-span-5 xl:sticky xl:top-6">
              <FacilityLandingPreviewCard
                facility={activeFacility}
                courts={staffData?.courts || []}
                draft={draft}
                hasUnsavedChanges={hasUnsavedChanges}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
