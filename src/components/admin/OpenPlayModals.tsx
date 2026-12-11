import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  AlertCircle,
  Loader2,
  Calendar,
  Clock,
  Users,
  CheckCircle2,
  Send,
  Edit3,
  ShieldAlert,
  Lock,
} from 'lucide-react';
import type { Court } from '../../types/booking';
import {
  OPEN_PLAY_ROTATION_OPTIONS,
  OPEN_PLAY_SKILL_OPTIONS,
  getRotationModeLabel,
  getSkillLevelLabel,
  type OpenPlayDraftFormInput,
  type OpenPlayRotationMode,
  type OpenPlaySessionWithCourts,
  type OpenPlaySkillLevel,
} from '../../types/openPlay';
import {
  buildDefaultDraftInput,
  formatManilaDate,
  formatManilaDateTime,
  formatManilaTime,
  formatPhpPrice,
  getEligibleCourtsForOpenPlay,
  getIneligibleCourtsForOpenPlay,
  isSportCompatibleWithCourt,
  sessionToDraftFormInput,
  validateOpenPlayDraftInput,
  type OpenPlayMutationResult,
} from '../../lib/openPlayService';

import type {
  ClubMembershipTier,
  ClubRecord,
  OpenPlayAccessScope,
} from '../../types/ecosystem';

const STANDARD_SPORTS = ['Pickleball', 'Badminton', 'Tennis', 'Basketball', 'Volleyball', 'Mixed'];

interface OpenPlaySessionModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  facilityId: string;
  facilityName: string;
  openHour: number;
  closeHour: number;
  courts: Court[];
  defaultRotationMode?: OpenPlayRotationMode;
  defaultWinnersStayLimit?: number;
  editingSession?: OpenPlaySessionWithCourts | null;
  orgClubs?: ClubRecord[];
  orgTiers?: ClubMembershipTier[];
  onClose: () => void;
  onSubmit: (input: OpenPlayDraftFormInput) => Promise<OpenPlayMutationResult<any>>;
}

export const OpenPlaySessionModal: React.FC<OpenPlaySessionModalProps> = ({
  isOpen,
  mode,
  facilityId,
  facilityName,
  openHour,
  closeHour,
  courts,
  defaultRotationMode,
  defaultWinnersStayLimit,
  editingSession,
  orgClubs = [],
  orgTiers = [],
  onClose,
  onSubmit,
}) => {
  const [form, setForm] = useState<OpenPlayDraftFormInput>(() =>
    buildDefaultDraftInput({
      courts,
      facilityId,
      defaultRotationMode,
      winnersStayLimit: defaultWinnersStayLimit,
      openHour,
      closeHour,
    })
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    setFieldErrors({});
    setServerError(null);
    setIsSubmitting(false);
    submitLockRef.current = false;

    if (mode === 'edit' && editingSession) {
      setForm({
        ...sessionToDraftFormInput(editingSession),
        accessScope: editingSession.access_scope || 'public',
        clubId: editingSession.club_id ?? null,
        allowedTierIds: editingSession.allowed_tier_ids || [],
        minSkillLevel: editingSession.min_skill_level ?? null,
        maxSkillLevel: editingSession.max_skill_level ?? null,
        autoMatchmakingEnabled: editingSession.auto_matchmaking_enabled ?? true,
      });
    } else {
      setForm({
        ...buildDefaultDraftInput({
          courts,
          facilityId,
          defaultRotationMode,
          winnersStayLimit: defaultWinnersStayLimit,
          openHour,
          closeHour,
        }),
        accessScope: 'public',
        clubId: null,
        allowedTierIds: [],
        minSkillLevel: null,
        maxSkillLevel: null,
        autoMatchmakingEnabled: true,
      });
    }
  }, [
    isOpen,
    mode,
    editingSession,
    facilityId,
    courts,
    defaultRotationMode,
    defaultWinnersStayLimit,
    openHour,
    closeHour,
  ]);

  const sportOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of courts) {
      if (c.facilityId && c.facilityId !== facilityId) continue;
      const trimmed = (c.sportType || '').trim();
      if (trimmed && !seen.has(trimmed.toLowerCase())) {
        seen.set(trimmed.toLowerCase(), trimmed);
      }
    }
    for (const s of STANDARD_SPORTS) {
      if (!seen.has(s.toLowerCase())) {
        seen.set(s.toLowerCase(), s);
      }
    }
    if (form.sportType.trim() && !seen.has(form.sportType.trim().toLowerCase())) {
      seen.set(form.sportType.trim().toLowerCase(), form.sportType.trim());
    }
    return Array.from(seen.values());
  }, [courts, facilityId, form.sportType]);

  const eligibleCourts = useMemo(
    () => getEligibleCourtsForOpenPlay(courts, facilityId, form.sportType),
    [courts, facilityId, form.sportType]
  );

  const ineligibleCourts = useMemo(
    () =>
      getIneligibleCourtsForOpenPlay(courts, facilityId, form.sportType).filter(
        (item) => item.reason !== 'other_facility'
      ),
    [courts, facilityId, form.sportType]
  );

  if (!isOpen) return null;

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleSportChange = (nextSport: string) => {
    clearFieldError('sportType');
    clearFieldError('courtIds');
    setForm((prev) => {
      const stillEligible = prev.courtIds.filter((cid) => {
        const c = courts.find((item) => item.id === cid);
        return (
          c &&
          c.isEnabled &&
          (!c.facilityId || c.facilityId === facilityId) &&
          isSportCompatibleWithCourt(nextSport, c.sportType)
        );
      });
      return {
        ...prev,
        sportType: nextSport,
        courtIds: stillEligible,
      };
    });
  };

  const toggleCourt = (courtId: string) => {
    clearFieldError('courtIds');
    setForm((prev) => {
      const exists = prev.courtIds.includes(courtId);
      return {
        ...prev,
        courtIds: exists
          ? prev.courtIds.filter((id) => id !== courtId)
          : [...prev.courtIds, courtId],
      };
    });
  };

  const handleSelectAllEligible = () => {
    clearFieldError('courtIds');
    setForm((prev) => ({
      ...prev,
      courtIds: eligibleCourts.map((c) => c.id),
    }));
  };

  const handleMatchRegCloseToStart = () => {
    if (!form.sessionDate || !form.startTimeLocal) return;
    clearFieldError('registrationClosesLocal');
    setForm((prev) => ({
      ...prev,
      registrationClosesLocal: `${prev.sessionDate}T${prev.startTimeLocal}`,
    }));
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isSubmitting) return;

    setServerError(null);
    const validationErrors = validateOpenPlayDraftInput(form, {
      facilityId,
      courts,
      openHour,
      closeHour,
    });
    if (validationErrors.length > 0) {
      const map: Record<string, string> = {};
      for (const err of validationErrors) {
        if (!map[err.field]) map[err.field] = err.message;
      }
      setFieldErrors(map);
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await onSubmit(form);
      if (res.success) {
        onClose();
      } else {
        setServerError(res.error || 'Could not save Open Play draft.');
      }
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const hoursLabel = `${String(openHour).padStart(2, '0')}:00–${String(closeHour).padStart(2, '0')}:00 Asia/Manila`;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#051332]/60 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="open-play-modal-title"
      data-testid="open-play-draft-modal"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl my-auto max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
              {facilityName} · Draft Session
            </p>
            <h2
              id="open-play-modal-title"
              className="text-lg sm:text-xl font-extrabold text-[#051332] tracking-tight mt-0.5"
            >
              {mode === 'edit' ? 'Edit Open Play Draft' : 'Create Open Play Draft'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Drafts do not block court slots until you explicitly review and publish them.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close draft modal"
            className="p-2 rounded-xl text-slate-400 hover:text-[#051332] hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Form */}
        <form onSubmit={handleFormSubmit} className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-5">
          {serverError && (
            <div
              role="alert"
              data-testid="open-play-draft-server-error"
              className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span className="leading-relaxed font-medium">{serverError}</span>
            </div>
          )}

          {/* Basics */}
          <div className="space-y-3.5">
            <div>
              <label
                htmlFor="op-title"
                className="block text-xs font-bold text-[#051332] mb-1.5"
              >
                Session Title <span className="text-red-500">*</span>
              </label>
              <input
                id="op-title"
                type="text"
                maxLength={120}
                value={form.title}
                onChange={(e) => {
                  clearFieldError('title');
                  setForm((p) => ({ ...p, title: e.target.value }));
                }}
                placeholder="e.g. Friday Night Pickleball Open Play"
                className={`w-full px-3.5 py-2.5 text-sm rounded-xl border bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] ${
                  fieldErrors.title ? 'border-red-400' : 'border-slate-200'
                }`}
              />
              {fieldErrors.title && (
                <p className="text-[11px] text-red-600 font-medium mt-1">{fieldErrors.title}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="op-description"
                className="block text-xs font-bold text-[#051332] mb-1.5"
              >
                Description <span className="text-slate-400 font-normal">(optional)</span>
              </label>
              <textarea
                id="op-description"
                rows={2}
                maxLength={1000}
                value={form.description}
                onChange={(e) => {
                  clearFieldError('description');
                  setForm((p) => ({ ...p, description: e.target.value }));
                }}
                placeholder="Notes for staff or players (balls provided, arrival instructions, format notes)"
                className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] resize-y"
              />
              {fieldErrors.description && (
                <p className="text-[11px] text-red-600 font-medium mt-1">{fieldErrors.description}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="op-sport"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Sport <span className="text-red-500">*</span>
                </label>
                <select
                  id="op-sport"
                  value={form.sportType}
                  onChange={(e) => handleSportChange(e.target.value)}
                  className="w-full px-3 py-2.5 text-xs sm:text-sm font-semibold rounded-xl border border-slate-200 bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
                >
                  {sportOptions.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                {fieldErrors.sportType && (
                  <p className="text-[11px] text-red-600 font-medium mt-1">{fieldErrors.sportType}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="op-skill"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Skill Level <span className="text-red-500">*</span>
                </label>
                <select
                  id="op-skill"
                  value={form.skillLevel}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, skillLevel: e.target.value as OpenPlaySkillLevel }))
                  }
                  className="w-full px-3 py-2.5 text-xs sm:text-sm font-semibold rounded-xl border border-slate-200 bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
                >
                  {OPEN_PLAY_SKILL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="op-rotation"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Rotation Mode <span className="text-red-500">*</span>
                </label>
                <select
                  id="op-rotation"
                  value={form.rotationMode}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      rotationMode: e.target.value as OpenPlayRotationMode,
                    }))
                  }
                  className="w-full px-3 py-2.5 text-xs sm:text-sm font-semibold rounded-xl border border-slate-200 bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
                >
                  {OPEN_PLAY_ROTATION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {form.rotationMode === 'winners_stay' && (
              <div className="bg-[#F5F7FA] border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <label
                    htmlFor="op-winners-limit"
                    className="block text-xs font-bold text-[#051332]"
                  >
                    Winners-Stay Consecutive Game Limit
                  </label>
                  <p className="text-[11px] text-slate-500">
                    Maximum consecutive games a winning pair stays before rotating off (1–10).
                  </p>
                </div>
                <input
                  id="op-winners-limit"
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={form.winnersStayConsecutiveLimit ?? 2}
                  onChange={(e) => {
                    clearFieldError('winnersStayConsecutiveLimit');
                    const n = parseInt(e.target.value, 10);
                    setForm((p) => ({
                      ...p,
                      winnersStayConsecutiveLimit: Number.isNaN(n) ? null : n,
                    }));
                  }}
                  className="w-20 px-3 py-1.5 text-sm font-bold text-center rounded-lg border border-slate-200 bg-white text-[#051332]"
                />
                {fieldErrors.winnersStayConsecutiveLimit && (
                  <p className="w-full text-[11px] text-red-600 font-medium">
                    {fieldErrors.winnersStayConsecutiveLimit}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Schedule in Asia/Manila */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332] flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#155DFB]" />
                <span>Schedule (Asia/Manila · GMT+8)</span>
              </h3>
              <span className="text-[11px] font-medium text-slate-500">
                Operating hours: {hoursLabel}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="op-date"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Session Date <span className="text-red-500">*</span>
                </label>
                <input
                  id="op-date"
                  type="date"
                  value={form.sessionDate}
                  onChange={(e) => {
                    clearFieldError('startTimeLocal');
                    setForm((p) => ({ ...p, sessionDate: e.target.value }));
                  }}
                  className="w-full px-3 py-2 text-xs sm:text-sm font-semibold rounded-xl border border-slate-200 bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                />
              </div>

              <div>
                <label
                  htmlFor="op-start"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Start Time <span className="text-red-500">*</span>
                </label>
                <input
                  id="op-start"
                  type="time"
                  value={form.startTimeLocal}
                  onChange={(e) => {
                    clearFieldError('startTimeLocal');
                    setForm((p) => ({ ...p, startTimeLocal: e.target.value }));
                  }}
                  className={`w-full px-3 py-2 text-xs sm:text-sm font-semibold rounded-xl border bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] ${
                    fieldErrors.startTimeLocal ? 'border-red-400' : 'border-slate-200'
                  }`}
                />
              </div>

              <div>
                <label
                  htmlFor="op-end"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  End Time <span className="text-red-500">*</span>
                </label>
                <input
                  id="op-end"
                  type="time"
                  value={form.endTimeLocal}
                  onChange={(e) => {
                    clearFieldError('endTimeLocal');
                    setForm((p) => ({ ...p, endTimeLocal: e.target.value }));
                  }}
                  className={`w-full px-3 py-2 text-xs sm:text-sm font-semibold rounded-xl border bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] ${
                    fieldErrors.endTimeLocal ? 'border-red-400' : 'border-slate-200'
                  }`}
                />
              </div>
            </div>
            {(fieldErrors.startTimeLocal || fieldErrors.endTimeLocal) && (
              <p className="text-[11px] text-red-600 font-medium">
                {fieldErrors.startTimeLocal || fieldErrors.endTimeLocal}
              </p>
            )}
          </div>

          {/* Registration Window */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#155DFB]" />
                <span>Registration Window (Asia/Manila)</span>
              </h3>
              <button
                type="button"
                onClick={handleMatchRegCloseToStart}
                className="text-[11px] font-bold text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
              >
                Close at session start
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="op-reg-open"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Registration Opens <span className="text-red-500">*</span>
                </label>
                <input
                  id="op-reg-open"
                  type="datetime-local"
                  value={form.registrationOpensLocal}
                  onChange={(e) => {
                    clearFieldError('registrationOpensLocal');
                    setForm((p) => ({ ...p, registrationOpensLocal: e.target.value }));
                  }}
                  className={`w-full px-3 py-2 text-xs font-semibold rounded-xl border bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] ${
                    fieldErrors.registrationOpensLocal ? 'border-red-400' : 'border-slate-200'
                  }`}
                />
                {fieldErrors.registrationOpensLocal && (
                  <p className="text-[11px] text-red-600 font-medium mt-1">
                    {fieldErrors.registrationOpensLocal}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="op-reg-close"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Registration Closes <span className="text-red-500">*</span>
                </label>
                <input
                  id="op-reg-close"
                  type="datetime-local"
                  value={form.registrationClosesLocal}
                  onChange={(e) => {
                    clearFieldError('registrationClosesLocal');
                    setForm((p) => ({ ...p, registrationClosesLocal: e.target.value }));
                  }}
                  className={`w-full px-3 py-2 text-xs font-semibold rounded-xl border bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] ${
                    fieldErrors.registrationClosesLocal ? 'border-red-400' : 'border-slate-200'
                  }`}
                />
                {fieldErrors.registrationClosesLocal && (
                  <p className="text-[11px] text-red-600 font-medium mt-1">
                    {fieldErrors.registrationClosesLocal}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Capacity & Price */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332] flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-[#155DFB]" />
              <span>Capacity &amp; Pricing (PHP)</span>
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="op-min"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Min Players <span className="text-red-500">*</span>
                </label>
                <input
                  id="op-min"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={form.minParticipants}
                  onChange={(e) => {
                    clearFieldError('minParticipants');
                    setForm((p) => ({
                      ...p,
                      minParticipants: Math.max(0, parseInt(e.target.value || '0', 10)),
                    }));
                  }}
                  className={`w-full px-3 py-2 text-sm font-semibold rounded-xl border bg-white text-[#051332] ${
                    fieldErrors.minParticipants ? 'border-red-400' : 'border-slate-200'
                  }`}
                />
                {fieldErrors.minParticipants && (
                  <p className="text-[11px] text-red-600 font-medium mt-1">
                    {fieldErrors.minParticipants}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="op-max"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Max Players <span className="text-red-500">*</span>
                </label>
                <input
                  id="op-max"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={form.maxParticipants}
                  onChange={(e) => {
                    clearFieldError('maxParticipants');
                    setForm((p) => ({
                      ...p,
                      maxParticipants: Math.max(0, parseInt(e.target.value || '0', 10)),
                    }));
                  }}
                  className={`w-full px-3 py-2 text-sm font-semibold rounded-xl border bg-white text-[#051332] ${
                    fieldErrors.maxParticipants ? 'border-red-400' : 'border-slate-200'
                  }`}
                />
                {fieldErrors.maxParticipants && (
                  <p className="text-[11px] text-red-600 font-medium mt-1">
                    {fieldErrors.maxParticipants}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="op-price"
                  className="block text-xs font-bold text-[#051332] mb-1.5"
                >
                  Price / Player (PHP) <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-xs font-bold text-slate-400">
                    ₱
                  </span>
                  <input
                    id="op-price"
                    type="number"
                    min={0}
                    step="0.01"
                    value={form.pricePerParticipant}
                    onChange={(e) => {
                      clearFieldError('pricePerParticipant');
                      const val = parseFloat(e.target.value);
                      setForm((p) => ({
                        ...p,
                        pricePerParticipant: Number.isNaN(val) ? 0 : val,
                      }));
                    }}
                    className={`w-full pl-7 pr-3 py-2 text-sm font-semibold rounded-xl border bg-white text-[#051332] tabular-nums ${
                      fieldErrors.pricePerParticipant ? 'border-red-400' : 'border-slate-200'
                    }`}
                  />
                </div>
                {fieldErrors.pricePerParticipant && (
                  <p className="text-[11px] text-red-600 font-medium mt-1">
                    {fieldErrors.pricePerParticipant}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Club & Skill Access Restrictions */}
          {(orgClubs.length > 0 || form.accessScope !== 'public') && (
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332] flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#155DFB]" />
                <span>Club Access &amp; Skill Eligibility</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Access Scope</label>
                  <select
                    value={form.accessScope || 'public'}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        accessScope: e.target.value as OpenPlayAccessScope,
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold"
                  >
                    <option value="public">Public (Anyone can register)</option>
                    <option value="members_only">Active Club Members Only</option>
                    <option value="tier_restricted">Specific Club Membership Tiers</option>
                  </select>
                </div>

                {form.accessScope !== 'public' && (
                  <div>
                    <label className="block font-bold text-[#051332] mb-1">Host Club *</label>
                    <select
                      value={form.clubId || ''}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          clubId: e.target.value || null,
                          allowedTierIds: [],
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold"
                    >
                      <option value="">Select Club...</option>
                      {orgClubs.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {form.accessScope === 'tier_restricted' && form.clubId && (
                  <div className="sm:col-span-2 space-y-1.5">
                    <p className="font-bold text-[#051332]">Allowed Membership Tiers</p>
                    <div className="flex flex-wrap gap-2">
                      {orgTiers
                        .filter((t) => t.club_id === form.clubId)
                        .map((t) => {
                          const checked = (form.allowedTierIds || []).includes(t.id);
                          return (
                            <label key={t.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setForm((p) => ({
                                    ...p,
                                    allowedTierIds: checked
                                      ? (p.allowedTierIds || []).filter((x) => x !== t.id)
                                      : [...(p.allowedTierIds || []), t.id],
                                  }))
                                }
                              />
                              <span>{t.name}</span>
                            </label>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Same-Facility Eligible Court Selection */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332]">
                  Assigned Courts ({form.courtIds.length} selected) <span className="text-red-500">*</span>
                </h3>
                <p className="text-[11px] text-slate-500">
                  Showing enabled courts in {facilityName} compatible with {form.sportType}.
                </p>
              </div>
              {eligibleCourts.length > 1 && (
                <button
                  type="button"
                  onClick={handleSelectAllEligible}
                  className="text-[11px] font-bold text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
                >
                  Select all eligible
                </button>
              )}
            </div>

            {eligibleCourts.length === 0 ? (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                No enabled courts in {facilityName} match <strong>{form.sportType}</strong>. Choose
                another sport (or <strong>Mixed</strong>) or enable a court in Facilities &amp; Courts.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {eligibleCourts.map((court) => {
                  const selected = form.courtIds.includes(court.id);
                  return (
                    <label
                      key={court.id}
                      data-testid={`court-option-${court.id}`}
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                        selected
                          ? 'border-[#155DFB] bg-blue-50/60'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => toggleCourt(court.id)}
                        className="mt-0.5 rounded border-slate-300 text-[#155DFB] focus:ring-[#155DFB] cursor-pointer"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#051332] truncate">{court.name}</p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {court.sportType}
                          {court.tag ? ` · ${court.tag}` : ''}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {ineligibleCourts.length > 0 && (
              <div className="text-[11px] text-slate-500 space-y-1 pt-1">
                <p className="font-semibold text-slate-600">Unavailable for this sport:</p>
                <div className="flex flex-wrap gap-1.5">
                  {ineligibleCourts.map(({ court, reason }) => (
                    <span
                      key={court.id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 border border-slate-200"
                    >
                      <Lock className="w-3 h-3" />
                      <span>{court.name}</span>
                      <span>({reason === 'disabled' ? 'Disabled' : court.sportType})</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {fieldErrors.courtIds && (
              <p className="text-[11px] text-red-600 font-medium">{fieldErrors.courtIds}</p>
            )}
          </div>

          {/* Footer Actions */}
          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="open-play-save-draft-btn"
              disabled={isSubmitting || eligibleCourts.length === 0}
              className="min-h-[40px] px-5 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving Draft...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{mode === 'edit' ? 'Save Draft Changes' : 'Save Draft'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface OpenPlayPublishReviewModalProps {
  session: OpenPlaySessionWithCourts | null;
  facilityName: string;
  courtNameMap: Map<string, string>;
  isFacilityOpenPlayEnabled: boolean;
  onClose: () => void;
  onEditDraft: (session: OpenPlaySessionWithCourts) => void;
  onConfirmPublish: (sessionId: string) => Promise<OpenPlayMutationResult<any>>;
}

export const OpenPlayPublishReviewModal: React.FC<OpenPlayPublishReviewModalProps> = ({
  session,
  facilityName,
  courtNameMap,
  isFacilityOpenPlayEnabled,
  onClose,
  onEditDraft,
  onConfirmPublish,
}) => {
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [isConflictError, setIsConflictError] = useState(false);
  const publishLockRef = useRef(false);

  useEffect(() => {
    setIsPublishing(false);
    setPublishError(null);
    setIsConflictError(false);
    publishLockRef.current = false;
  }, [session?.id]);

  if (!session) return null;

  const assignedCourtLabels = session.court_ids.map(
    (id) => courtNameMap.get(id) || `Court (${id.slice(0, 8)})`
  );

  const handlePublish = async () => {
    if (publishLockRef.current || isPublishing) return;
    publishLockRef.current = true;
    setIsPublishing(true);
    setPublishError(null);
    setIsConflictError(false);

    try {
      const res = await onConfirmPublish(session.id);
      if (res.success) {
        onClose();
      } else {
        setPublishError(res.error || 'Unable to publish Open Play session.');
        setIsConflictError(Boolean(res.isConflict));
      }
    } finally {
      publishLockRef.current = false;
      setIsPublishing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#051332]/60 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="open-play-publish-title"
      data-testid="open-play-publish-modal"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl my-auto overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
              Review Before Publishing
            </p>
            <h2
              id="open-play-publish-title"
              className="text-lg sm:text-xl font-extrabold text-[#051332] tracking-tight mt-0.5"
            >
              {session.title}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">{facilityName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isPublishing}
            aria-label="Close publish review modal"
            className="p-2 rounded-xl text-slate-400 hover:text-[#051332] hover:bg-slate-100 cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 sm:px-6 py-5 space-y-4">
          {!isFacilityOpenPlayEnabled && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Open Play is currently disabled for this facility in database settings. The server
                will reject publishing until Open Play is enabled for {facilityName}.
              </span>
            </div>
          )}

          {publishError && (
            <div
              role="alert"
              data-testid="open-play-publish-error"
              className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                isConflictError
                  ? 'bg-red-50 border-red-300 text-red-950'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">
                  {isConflictError ? 'Court Allocation Conflict Detected' : 'Publish Failed'}
                </p>
                <p className="leading-relaxed">{publishError}</p>
              </div>
            </div>
          )}

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#F5F7FA] border border-slate-200 rounded-xl p-4 text-xs">
            <div>
              <dt className="text-slate-500 font-medium">Sport &amp; Skill Level</dt>
              <dd className="font-bold text-[#051332] mt-0.5">
                {session.sport_type} · {getSkillLevelLabel(session.skill_level)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-medium">Rotation Mode</dt>
              <dd className="font-bold text-[#051332] mt-0.5">
                {getRotationModeLabel(session.rotation_mode)}
                {session.rotation_mode === 'winners_stay' && session.winners_stay_consecutive_limit
                  ? ` (max ${session.winners_stay_consecutive_limit} games)`
                  : ''}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-medium">Date (Asia/Manila)</dt>
              <dd className="font-bold text-[#051332] mt-0.5">
                {formatManilaDate(session.session_date)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-medium">Time (Asia/Manila)</dt>
              <dd className="font-bold text-[#051332] mt-0.5">
                {formatManilaTime(session.start_time)} – {formatManilaTime(session.end_time)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-medium">Registration Opens</dt>
              <dd className="font-semibold text-[#051332] mt-0.5">
                {formatManilaDateTime(session.registration_opens_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-medium">Registration Closes</dt>
              <dd className="font-semibold text-[#051332] mt-0.5">
                {formatManilaDateTime(session.registration_closes_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-medium">Participant Limits</dt>
              <dd className="font-bold text-[#051332] mt-0.5 tabular-nums">
                {session.min_participants} – {session.max_participants} players
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-medium">Price per Player</dt>
              <dd className="font-bold text-[#051332] mt-0.5 tabular-nums">
                {formatPhpPrice(session.price_per_participant)} (PHP)
              </dd>
            </div>
            <div className="sm:col-span-2 pt-2 border-t border-slate-200/80">
              <dt className="text-slate-500 font-medium">
                Assigned Courts ({assignedCourtLabels.length})
              </dt>
              <dd className="mt-1 flex flex-wrap gap-1.5">
                {assignedCourtLabels.map((name, idx) => (
                  <span
                    key={`${session.court_ids[idx] || idx}`}
                    className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[#051332] font-bold text-[11px]"
                  >
                    {name}
                  </span>
                ))}
              </dd>
            </div>
            {session.description && (
              <div className="sm:col-span-2 pt-2 border-t border-slate-200/80">
                <dt className="text-slate-500 font-medium">Description</dt>
                <dd className="text-slate-700 mt-0.5 leading-relaxed">{session.description}</dd>
              </div>
            )}
          </dl>

          <p className="text-[11px] text-slate-600 leading-relaxed">
            Publishing runs an authoritative database check and reserves the selected court(s) in
            the unified conflict engine. If any court overlaps a private reservation, maintenance
            block, or another Open Play session, publishing will be aborted and this draft will stay
            saved.
          </p>
        </div>

        <div className="px-5 sm:px-6 py-4 bg-[#F5F7FA] border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={() => onEditDraft(session)}
            disabled={isPublishing}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>Edit Draft</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isPublishing}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="open-play-confirm-publish-btn"
              onClick={handlePublish}
              disabled={isPublishing || session.court_ids.length === 0}
              className="min-h-[40px] px-5 py-2 rounded-xl bg-[#051332] hover:bg-[#0c2459] text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isPublishing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Publishing...</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Confirm &amp; Publish Session</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
