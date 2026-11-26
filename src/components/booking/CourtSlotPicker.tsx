import React, { useState, useEffect, useMemo } from 'react';
import {
  Calendar as CalendarIcon,
  Clock,
  Check,
  AlertCircle,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Tag,
  ArrowRight,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import {
  SupabaseFacility,
  SupabaseCourt,
  BusySlotRow,
  isSupabaseConfigured,
  fetchCourtBusySlotsStrict,
  getTodayStringInTimezone,
  addDaysToDateString,
  getLocalDateTimeUtcMs,
  formatTimeRangeInTimezone,
} from '../../lib/supabaseClient';

interface CourtSlotPickerProps {
  facility: SupabaseFacility;
  courts: SupabaseCourt[];
  selectedCourtId: string | null;
  onSelectCourt: (courtId: string) => void;
  selectedDate: string; // YYYY-MM-DD in facility timezone
  onSelectDate: (date: string) => void;
  selectedStartTime: string | null; // ISO UTC string
  onSelectStartTime: (isoStartTime: string | null) => void;
  durationMinutes: number;
  onSelectDuration: (duration: number) => void;
  isFrontendDemo?: boolean;
  onProceed: () => void;
  onBack: () => void;
}

const WEEKDAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

function parseYmd(dateStr: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) {
    return { year: 2026, month: 1, day: 1 };
  }
  return { year: y, month: m, day: d };
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatUtcDateParts(dateStr: string): { weekdayShort: string; monthDay: string; fullReadable: string } {
  const { year, month, day } = parseYmd(dateStr);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  return {
    weekdayShort: utcDate.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
    monthDay: utcDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    fullReadable: utcDate.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }),
  };
}

export const CourtSlotPicker: React.FC<CourtSlotPickerProps> = ({
  facility,
  courts,
  selectedCourtId,
  onSelectCourt,
  selectedDate,
  onSelectDate,
  selectedStartTime,
  onSelectStartTime,
  durationMinutes,
  onSelectDuration,
  isFrontendDemo,
  onProceed,
  onBack,
}) => {
  const [busySlots, setBusySlots] = useState<BusySlotRow[]>([]);
  const [isLoadingSlots, setIsLoadingSlots] = useState<boolean>(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState<number>(0);

  const timezone = facility.timezone || 'Asia/Manila';
  const todayInTimezone = useMemo(() => getTodayStringInTimezone(timezone), [timezone]);
  const effectiveDate = useMemo(() => {
    if (!selectedDate || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) || selectedDate < todayInTimezone) {
      return todayInTimezone;
    }
    return selectedDate;
  }, [selectedDate, todayInTimezone]);

  // Ensure parent state catches up if effectiveDate clamped a stale/past selectedDate
  useEffect(() => {
    if (effectiveDate !== selectedDate) {
      onSelectDate(effectiveDate);
    }
  }, [effectiveDate, selectedDate, onSelectDate]);

  // Visible calendar month state (1-indexed month)
  const [calendarMonth, setCalendarMonth] = useState<{ year: number; month: number }>(() => {
    const p = parseYmd(effectiveDate);
    return { year: p.year, month: p.month };
  });

  // Sync calendar month when selectedDate jumps to a different month
  useEffect(() => {
    const p = parseYmd(effectiveDate);
    setCalendarMonth((prev) =>
      prev.year === p.year && prev.month === p.month ? prev : { year: p.year, month: p.month }
    );
  }, [effectiveDate]);

  // Filter courts for this venue
  const enabledCourts = useMemo(() => {
    return courts.filter((c) => c.facility_id === facility.id && c.is_enabled);
  }, [courts, facility.id]);

  // Active selected court object
  const activeCourt = useMemo(() => {
    return enabledCourts.find((c) => c.id === selectedCourtId) || enabledCourts[0] || null;
  }, [enabledCourts, selectedCourtId]);

  // Keep court selection synchronized
  useEffect(() => {
    if (activeCourt && activeCourt.id !== selectedCourtId) {
      onSelectCourt(activeCourt.id);
    }
  }, [activeCourt, selectedCourtId, onSelectCourt]);

  // Determine whether live Supabase availability RPC should run
  const shouldUseRemoteAvailability = useMemo(() => {
    if (isFrontendDemo === true) return false;
    if (isFrontendDemo === false) return isSupabaseConfigured;
    // Fallback when caller omitted isFrontendDemo: only call RPC when Supabase is configured
    return isSupabaseConfigured;
  }, [isFrontendDemo]);

  // Fetch busy slots whenever court, date, or retryNonce changes
  useEffect(() => {
    let isCancelled = false;

    async function fetchAvailability() {
      if (!activeCourt?.id || !effectiveDate) {
        setBusySlots([]);
        setIsLoadingSlots(false);
        setSlotsError(null);
        return;
      }

      if (!shouldUseRemoteAvailability) {
        setBusySlots([]);
        setIsLoadingSlots(false);
        setSlotsError(null);
        return;
      }

      setIsLoadingSlots(true);
      setSlotsError(null);

      const res = await fetchCourtBusySlotsStrict(activeCourt.id, effectiveDate);
      if (isCancelled) return;

      if (res.error) {
        setBusySlots([]);
        setSlotsError(res.error);
        setIsLoadingSlots(false);
      } else {
        setBusySlots(res.data || []);
        setSlotsError(null);
        setIsLoadingSlots(false);
      }
    }

    fetchAvailability();
    return () => {
      isCancelled = true;
    };
  }, [activeCourt?.id, effectiveDate, shouldUseRemoteAvailability, retryNonce]);

  // Compute 7-day quick strip anchored strictly on facility's timezone today
  const next7Days = useMemo(() => {
    const days: { dateStr: string; dayLabel: string; monthDay: string; isToday: boolean }[] = [];

    for (let i = 0; i < 7; i++) {
      const dateStr = addDaysToDateString(todayInTimezone, i);
      const { weekdayShort, monthDay } = formatUtcDateParts(dateStr);
      const dayLabel = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : weekdayShort;

      days.push({
        dateStr,
        dayLabel,
        monthDay,
        isToday: i === 0,
      });
    }
    return days;
  }, [todayInTimezone]);

  // Monthly calendar grid computation
  const todayParts = useMemo(() => parseYmd(todayInTimezone), [todayInTimezone]);
  const canGoPrevMonth = useMemo(() => {
    return (
      calendarMonth.year > todayParts.year ||
      (calendarMonth.year === todayParts.year && calendarMonth.month > todayParts.month)
    );
  }, [calendarMonth, todayParts]);

  const calendarMonthLabel = useMemo(() => {
    const utcDate = new Date(Date.UTC(calendarMonth.year, calendarMonth.month - 1, 1));
    return utcDate.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }, [calendarMonth]);

  const calendarCells = useMemo(() => {
    const firstDayOfWeek = new Date(Date.UTC(calendarMonth.year, calendarMonth.month - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(calendarMonth.year, calendarMonth.month, 0)).getUTCDate();

    const cells: Array<{
      dateStr: string | null;
      dayNumber: number | null;
      isPast: boolean;
      isToday: boolean;
      isSelected: boolean;
    }> = [];

    for (let i = 0; i < firstDayOfWeek; i++) {
      cells.push({ dateStr: null, dayNumber: null, isPast: true, isToday: false, isSelected: false });
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = formatYmd(calendarMonth.year, calendarMonth.month, day);
      cells.push({
        dateStr,
        dayNumber: day,
        isPast: dateStr < todayInTimezone,
        isToday: dateStr === todayInTimezone,
        isSelected: dateStr === effectiveDate,
      });
    }

    return cells;
  }, [calendarMonth, todayInTimezone, effectiveDate]);

  const handlePrevMonth = () => {
    if (!canGoPrevMonth) return;
    setCalendarMonth((prev) =>
      prev.month === 1 ? { year: prev.year - 1, month: 12 } : { year: prev.year, month: prev.month - 1 }
    );
  };

  const handleNextMonth = () => {
    setCalendarMonth((prev) =>
      prev.month === 12 ? { year: prev.year + 1, month: 1 } : { year: prev.year, month: prev.month + 1 }
    );
  };

  // Generate available time slots based on facility open and close hours in exact facility IANA timezone
  const timeSlots = useMemo(() => {
    const openH = Number.isFinite(facility.open_hour) ? facility.open_hour : 8;
    const closeH = Number.isFinite(facility.close_hour) ? facility.close_hour : 22;
    const slots: {
      label: string;
      hour: number;
      minute: number;
      isoUtc: string;
      startMs: number;
      isBusy: boolean;
      busyReason?: 'reserved' | 'blocked' | 'held';
      isPast: boolean;
    }[] = [];

    const nowMs = Date.now();

    for (let h = openH; h < closeH; h++) {
      for (const m of [0, 30]) {
        const slotEndMinutes = h * 60 + m + durationMinutes;
        if (slotEndMinutes > closeH * 60) continue;

        const h12 = h % 12 === 0 ? 12 : h % 12;
        const ampm = h < 12 ? 'AM' : 'PM';
        const label = `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;

        const slotStartMs = getLocalDateTimeUtcMs(effectiveDate, h, m, timezone);
        const slotEndMs = slotStartMs + durationMinutes * 60 * 1000;
        const isoUtc = new Date(slotStartMs).toISOString();
        const isPast = slotStartMs <= nowMs;

        const matchingBusy = busySlots.find((busy) => {
          const busyStartMs = new Date(busy.start_time).getTime();
          const busyEndMs = new Date(busy.end_time).getTime();
          return slotStartMs < busyEndMs && slotEndMs > busyStartMs;
        });

        slots.push({
          label,
          hour: h,
          minute: m,
          isoUtc,
          startMs: slotStartMs,
          isBusy: Boolean(matchingBusy),
          busyReason: matchingBusy?.slot_type,
          isPast,
        });
      }
    }

    return slots;
  }, [facility.open_hour, facility.close_hour, effectiveDate, durationMinutes, busySlots, timezone]);

  // If availability finished loading cleanly and the selected start time is no longer valid
  // (e.g., exceeds closing hour for new duration, overlaps newly loaded busy slot, or passed), clear it.
  useEffect(() => {
    if (!selectedStartTime) return;
    if (isLoadingSlots) return;

    if (slotsError) {
      onSelectStartTime(null);
      return;
    }

    const matchedSlot = timeSlots.find((s) => s.isoUtc === selectedStartTime);
    if (!matchedSlot || matchedSlot.isBusy || matchedSlot.isPast) {
      onSelectStartTime(null);
    }
  }, [selectedStartTime, isLoadingSlots, slotsError, timeSlots, onSelectStartTime]);

  const selectedStartMs = useMemo(() => {
    if (!selectedStartTime) return null;
    const ms = new Date(selectedStartTime).getTime();
    return Number.isNaN(ms) ? null : ms;
  }, [selectedStartTime]);

  const selectedEndMs = useMemo(() => {
    if (selectedStartMs === null) return null;
    return selectedStartMs + durationMinutes * 60 * 1000;
  }, [selectedStartMs, durationMinutes]);

  const selectedTimeRangeLabel = useMemo(() => {
    if (!selectedStartTime) return null;
    return formatTimeRangeInTimezone(selectedStartTime, durationMinutes, timezone);
  }, [selectedStartTime, durationMinutes, timezone]);

  const selectedDateReadable = useMemo(() => {
    return formatUtcDateParts(effectiveDate).fullReadable;
  }, [effectiveDate]);

  // Price calculation
  const hourlyRate = activeCourt?.hourly_rate ? Number(activeCourt.hourly_rate) : 350;
  const totalPrice = Math.round(hourlyRate * (durationMinutes / 60) * 100) / 100;
  const canProceed = Boolean(activeCourt && selectedStartTime && !isLoadingSlots && !slotsError);

  return (
    <div className="space-y-6">
      {/* 1. Court Selector */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <label className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <Tag className="w-4 h-4 text-blue-600" />
            <span>1. Select Court</span>
          </label>
          <span className="text-xs text-slate-500 font-medium">
            {enabledCourts.length} {enabledCourts.length === 1 ? 'Court' : 'Courts'} Available
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {enabledCourts.map((court) => {
            const isSelected = court.id === activeCourt?.id;
            return (
              <button
                key={court.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelectCourt(court.id)}
                className={`text-left p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between ${
                  isSelected
                    ? 'border-blue-600 bg-blue-50/60 ring-2 ring-blue-500/20 shadow-xs'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-sm text-slate-900">{court.name}</span>
                    <span className="text-xs font-bold text-blue-700 bg-blue-100/70 px-2 py-0.5 rounded-md">
                      {court.sport_type}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-1">
                    {court.surface_type || court.tag || 'Standard surface'}
                  </p>
                </div>

                <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="font-extrabold text-slate-900">
                    {facility.currency || '₱'}{Number(court.hourly_rate).toFixed(0)}/hr
                  </span>
                  {isSelected && (
                    <span className="flex items-center gap-1 text-[11px] font-bold text-blue-600">
                      <Check className="w-3.5 h-3.5" />
                      <span>Selected</span>
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Date Picker (7-Day Quick Strip + Full Monthly Calendar) */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
          <label className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <CalendarIcon className="w-4 h-4 text-blue-600" />
            <span>2. Select Date ({timezone})</span>
          </label>
          <span className="text-xs font-semibold text-blue-700" data-testid="selected-date-display">
            Selected: {selectedDateReadable} ({effectiveDate})
          </span>
        </div>

        {/* Quick 7-Day Strip */}
        <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
          {next7Days.map((d) => {
            const isSelected = d.dateStr === effectiveDate;
            return (
              <button
                key={d.dateStr}
                type="button"
                aria-pressed={isSelected}
                data-date={d.dateStr}
                onClick={() => onSelectDate(d.dateStr)}
                className={`py-3 px-2 rounded-2xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center ${
                  isSelected
                    ? 'border-blue-600 bg-blue-600 text-white shadow-sm ring-2 ring-blue-500/20'
                    : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className={`text-[11px] font-bold ${isSelected ? 'text-blue-100' : 'text-slate-500'}`}>
                  {d.dayLabel}
                </span>
                <span className="text-sm font-extrabold mt-0.5">{d.monthDay}</span>
              </button>
            );
          })}
        </div>

        {/* Full Monthly Calendar with Month Navigation */}
        <div className="bg-slate-50/80 border border-slate-200 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-label="Previous month"
              disabled={!canGoPrevMonth}
              onClick={handlePrevMonth}
              className="p-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="text-sm font-extrabold text-slate-900" data-testid="calendar-month-label">
              {calendarMonthLabel}
            </div>

            <button
              type="button"
              aria-label="Next month"
              onClick={handleNextMonth}
              className="p-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center">
            {WEEKDAY_HEADERS.map((wd) => (
              <div key={wd} className="text-[10px] font-bold uppercase tracking-wider text-slate-400 py-1">
                {wd}
              </div>
            ))}

            {calendarCells.map((cell, idx) => {
              if (!cell.dateStr || cell.dayNumber === null) {
                return <div key={`empty-${idx}`} className="h-9" aria-hidden="true" />;
              }

              return (
                <button
                  key={cell.dateStr}
                  type="button"
                  disabled={cell.isPast}
                  aria-label={`Select ${cell.dateStr}`}
                  aria-pressed={cell.isSelected}
                  data-calendar-date={cell.dateStr}
                  onClick={() => onSelectDate(cell.dateStr!)}
                  className={`h-9 rounded-xl text-xs font-bold transition-all flex items-center justify-center relative ${
                    cell.isSelected
                      ? 'bg-blue-600 text-white shadow-xs ring-2 ring-blue-500/20 cursor-pointer'
                      : cell.isPast
                      ? 'text-slate-300 cursor-not-allowed'
                      : cell.isToday
                      ? 'bg-white text-blue-700 border border-blue-300 hover:bg-blue-50 cursor-pointer'
                      : 'bg-white text-slate-700 border border-slate-200/80 hover:border-blue-400 hover:bg-blue-50/40 cursor-pointer'
                  }`}
                >
                  <span>{cell.dayNumber}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 3. Duration Selector */}
      <div className="space-y-2">
        <label className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
          <Clock className="w-4 h-4 text-blue-600" />
          <span>3. Select Duration</span>
        </label>
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none no-scrollbar">
          {[30, 60, 90, 120, 180].map((dur) => (
            <button
              key={dur}
              type="button"
              aria-pressed={durationMinutes === dur}
              onClick={() => onSelectDuration(dur)}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer shrink-0 ${
                durationMinutes === dur
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 hover:border-slate-300'
              }`}
            >
              {dur >= 60 ? `${dur / 60} ${dur === 60 ? 'Hour' : 'Hours'}` : `${dur} Mins`}
            </button>
          ))}
        </div>
      </div>

      {/* 4. Time Slot Grid */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <label className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-blue-600" />
            <span>4. Select Available Time Slot</span>
          </label>
          <div className="flex items-center gap-3 text-[11px] font-medium text-slate-500">
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span> Open
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-blue-600"></span> Selected
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-300"></span> Booked / Held
            </span>
          </div>
        </div>

        {isLoadingSlots ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 bg-slate-50 rounded-2xl border border-slate-200 text-slate-500 text-xs font-semibold">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
            <span>Checking live court schedule...</span>
          </div>
        ) : slotsError ? (
          <div
            role="alert"
            className="p-5 bg-red-50 border border-red-200 rounded-2xl text-xs text-red-700 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <div className="space-y-1">
                <p className="font-bold text-red-900">Unable to load live court availability</p>
                <p className="text-red-700">{slotsError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Availability Check</span>
            </button>
          </div>
        ) : timeSlots.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-2xl border border-slate-200">
            No operating hours configured for this day or selected duration exceeds closing time.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
            {timeSlots.map((slot) => {
              const isSelectedStart = selectedStartTime === slot.isoUtc;
              const isWithinSelectedWindow =
                !slot.isBusy &&
                !slot.isPast &&
                selectedStartMs !== null &&
                selectedEndMs !== null &&
                slot.startMs > selectedStartMs &&
                slot.startMs < selectedEndMs;
              const isDisabled = slot.isBusy || slot.isPast;

              const statusText = slot.isPast
                ? 'Passed'
                : slot.isBusy
                ? slot.busyReason === 'held'
                  ? 'Held'
                  : slot.busyReason === 'blocked'
                  ? 'Blocked'
                  : 'Booked'
                : isSelectedStart
                ? 'Selected'
                : isWithinSelectedWindow
                ? 'Included'
                : 'Available';

              return (
                <button
                  key={slot.isoUtc}
                  type="button"
                  disabled={isDisabled}
                  aria-pressed={isSelectedStart || isWithinSelectedWindow}
                  data-slot-iso={slot.isoUtc}
                  onClick={() => onSelectStartTime(slot.isoUtc)}
                  className={`py-3 px-2 rounded-xl text-xs font-extrabold transition-all flex flex-col items-center justify-center gap-0.5 ${
                    isSelectedStart
                      ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-500/20 cursor-pointer'
                      : isWithinSelectedWindow
                      ? 'bg-blue-50 text-blue-700 border-2 border-blue-400 cursor-pointer'
                      : isDisabled
                      ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-60 line-through'
                      : 'bg-white text-slate-800 border border-slate-200 hover:border-blue-400 hover:bg-blue-50/50 cursor-pointer'
                  }`}
                >
                  <span>{slot.label}</span>
                  <span
                    className={`text-[10px] font-normal ${
                      isSelectedStart
                        ? 'text-blue-100'
                        : isWithinSelectedWindow
                        ? 'text-blue-600 font-semibold'
                        : 'text-slate-400'
                    }`}
                  >
                    {statusText}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 5. Pricing Preview Bar & Proceed CTA */}
      <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Booking Total (All Inclusive)
          </div>
          <div className="text-xl sm:text-2xl font-extrabold text-slate-900">
            {facility.currency || '₱'}{totalPrice.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
            <span className="text-xs font-medium text-slate-500 ml-1.5">
              ({durationMinutes} mins on {activeCourt?.name})
            </span>
          </div>
          <div className="text-xs font-semibold text-slate-600" data-testid="schedule-selection-summary">
            {selectedTimeRangeLabel
              ? `${selectedDateReadable} • ${selectedTimeRangeLabel} (${timezone})`
              : `${selectedDateReadable} • Select a start time above`}
          </div>
        </div>

        <div className="flex items-center gap-2.5 w-full sm:w-auto">
          <button
            type="button"
            onClick={onBack}
            className="w-1/3 sm:w-auto px-4 py-3 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            Back
          </button>
          <button
            type="button"
            disabled={!canProceed}
            onClick={onProceed}
            className="w-2/3 sm:w-auto px-6 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 disabled:opacity-50 transition-all cursor-pointer shadow-sm shadow-blue-500/20"
          >
            <span>Continue to Guest Details</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
