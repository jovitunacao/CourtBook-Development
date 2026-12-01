import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  CheckCircle2,
  XCircle,
  User,
  Phone,
  Plus,
  X,
} from 'lucide-react';
import { FacilitySettings, Reservation, formatHour12 } from '../../types/booking';
import { addDaysToDateString, getTodayStringInTimezone, supabase } from '../../lib/supabaseClient';
import { parseReservationTimeSpan } from '../../lib/dashboardAnalytics';
import { formatDatePretty } from '../../utils/storage';

interface CourtScheduleCalendarProps {
  settings: FacilitySettings;
  reservations: Reservation[];
  isFinancialAuthorized: boolean;
  isProcessingAction?: boolean;
  onApproveReservation: (id: string, notes?: string) => Promise<void> | void;
  onDeclineReservation: (id: string, reason?: string) => Promise<void> | void;
  onCancelReservation: (id: string) => Promise<void> | void;
  onNavigateToBooking: () => void;
}

export const CourtScheduleCalendar: React.FC<CourtScheduleCalendarProps> = ({
  settings,
  reservations,
  isFinancialAuthorized,
  isProcessingAction = false,
  onApproveReservation,
  onDeclineReservation,
  onCancelReservation,
  onNavigateToBooking,
}) => {
  const timeZone = settings.timezone || 'Asia/Manila';
  const todayManila = getTodayStringInTimezone(timeZone);

  const [viewMode, setViewMode] = useState<'day' | 'week'>('day');
  const [selectedDate, setSelectedDate] = useState<string>(todayManila);
  const [selectedReservationId, setSelectedReservationId] = useState<string | null>(null);
  const [actionNotes, setActionNotes] = useState<string>('');

  const openHour = Math.max(0, Math.min(23, settings.openHour || 8));
  const closeHour = Math.max(openHour + 1, Math.min(24, settings.closeHour || 22));
  const hours = useMemo(() => {
    const arr: number[] = [];
    for (let h = openHour; h < closeHour; h++) arr.push(h);
    return arr;
  }, [openHour, closeHour]);

  const weekDates = useMemo(() => {
    const arr: string[] = [];
    for (let i = 0; i < 7; i++) {
      arr.push(addDaysToDateString(selectedDate, i));
    }
    return arr;
  }, [selectedDate]);

  const activeDayReservations = useMemo(() => {
    return reservations.filter(
      (r) =>
        r.date === selectedDate &&
        r.status !== 'cancelled' &&
        r.status !== 'declined' &&
        r.status !== 'expired'
    );
  }, [reservations, selectedDate]);

  const selectedReservation = useMemo(
    () => reservations.find((r) => r.id === selectedReservationId) || null,
    [reservations, selectedReservationId]
  );

  const [rentalDetails, setRentalDetails] = useState<{
    reservationId: string;
    items: { equipment_item_id: string; name: string; quantity: number }[];
  } | null>(null);
  useEffect(() => {
    const rentalsEnabled =
      String(import.meta.env.VITE_GUEST_RENTALS_ENABLED ?? '').trim().toLowerCase() === 'true';
    if (!supabase || !selectedReservationId || !rentalsEnabled) return;
    let active = true;
    void supabase.from('reservation_equipment_items')
      .select('equipment_item_id, name, quantity')
      .eq('reservation_id', selectedReservationId)
      .then(({ data }) => {
        if (active) setRentalDetails({ reservationId: selectedReservationId, items: data ?? [] });
      });
    return () => { active = false; };
  }, [selectedReservationId]);

  // Build quick lookup: courtId -> hour -> reservation covering that hour
  const dayOccupancyMap = useMemo(() => {
    const map = new Map<string, Reservation>();
    for (const r of activeDayReservations) {
      const span = parseReservationTimeSpan(r, timeZone);
      const spanHours = Math.max(1, Math.round(span.durationHours));
      for (let offset = 0; offset < spanHours; offset++) {
        const key = `${r.courtId}__${span.startHour + offset}`;
        if (!map.has(key)) {
          map.set(key, r);
        }
      }
    }
    return map;
  }, [activeDayReservations, timeZone]);

  const getStatusChipStyle = (status: Reservation['status']) => {
    if (status === 'pending') {
      return 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100/80';
    }
    if (status === 'completed') {
      return 'bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200/70';
    }
    return 'bg-blue-50 border-blue-200 text-[#101828] hover:bg-blue-100/80';
  };

  return (
    <section
      data-testid="court-schedule-calendar"
      aria-label="Interactive Court Scheduling Calendar"
      className="bg-white rounded-2xl border border-slate-200 overflow-hidden"
    >
      {/* Top Bar */}
      <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#155DFB]" />
            <h2 className="text-base font-extrabold text-[#101828]">
              Interactive Court Schedule
            </h2>
            <span className="text-[11px] font-mono text-slate-500">
              {timeZone}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Operating window {formatHour12(openHour)} – {formatHour12(closeHour)}. Click any booking slot to inspect or update confirmation status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Day / Week View Switcher */}
          <div className="inline-flex rounded-xl border border-slate-200 p-0.5 bg-[#F5F7FA] text-xs font-semibold">
            <button
              type="button"
              onClick={() => setViewMode('day')}
              className={`px-3 py-1.5 rounded-lg cursor-pointer transition-colors ${
                viewMode === 'day'
                  ? 'bg-white text-[#101828] font-bold shadow-xs'
                  : 'text-slate-600 hover:text-[#101828]'
              }`}
            >
              Day Grid
            </button>
            <button
              type="button"
              onClick={() => setViewMode('week')}
              className={`px-3 py-1.5 rounded-lg cursor-pointer transition-colors ${
                viewMode === 'week'
                  ? 'bg-white text-[#101828] font-bold shadow-xs'
                  : 'text-slate-600 hover:text-[#101828]'
              }`}
            >
              7-Day Week
            </button>
          </div>

          {/* Date Navigation */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous day"
              onClick={() =>
                setSelectedDate(addDaysToDateString(selectedDate, viewMode === 'week' ? -7 : -1))
              }
              className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setSelectedDate(todayManila)}
              className={`px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer ${
                selectedDate === todayManila
                  ? 'border-[#155DFB] bg-blue-50 text-[#155DFB]'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Today
            </button>

            <input
              type="date"
              aria-label="Calendar date picker"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
              }}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-[#101828] bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
            />

            <button
              type="button"
              aria-label="Next day"
              onClick={() =>
                setSelectedDate(addDaysToDateString(selectedDate, viewMode === 'week' ? 7 : 1))
              }
              className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Legend Bar */}
      <div className="px-4 sm:px-5 py-2.5 bg-[#F5F7FA] border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <span className="font-bold text-[#101828]">{formatDatePretty(selectedDate)}</span>
          <span className="inline-flex items-center gap-1.5 text-slate-700">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-100 border border-[#155DFB]" />
            Confirmed
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-700">
            <span className="w-2.5 h-2.5 rounded-xs bg-amber-100 border border-amber-500" />
            Pending Hold
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-700">
            <span className="w-2.5 h-2.5 rounded-xs bg-slate-200 border border-slate-400" />
            Completed
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-600">
            <span className="w-2.5 h-2.5 rounded-xs bg-white border border-slate-300" />
            Open
          </span>
        </div>

        <button
          type="button"
          onClick={onNavigateToBooking}
          className="text-xs font-bold text-[#155DFB] hover:text-[#104ad6] inline-flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Book Open Slot</span>
        </button>
      </div>

      {/* Main Content Area: Grid + Optional Inspection Drawer */}
      <div className="grid grid-cols-1 xl:grid-cols-12">
        <div className={selectedReservation ? 'xl:col-span-8' : 'xl:col-span-12'}>
          {viewMode === 'day' ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-3 px-4 font-extrabold uppercase tracking-wider text-[10px] w-44 sticky left-0 bg-slate-50 border-r border-slate-200 z-10">
                      Court
                    </th>
                    {hours.map((h) => (
                      <th
                        key={h}
                        className="py-3 px-2 font-mono font-bold text-[10px] text-center border-r border-slate-100 min-w-[76px]"
                      >
                        {formatHour12(h).replace(':00 ', '')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {settings.courts.map((court) => (
                    <tr key={court.id} className="hover:bg-slate-50/40">
                      <td className="py-3 px-4 sticky left-0 bg-white border-r border-slate-200 z-10">
                        <div className="font-bold text-[#101828] truncate max-w-[150px]">
                          {court.name}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {court.sportType} · {court.isEnabled ? 'Active' : 'Disabled'}
                        </div>
                      </td>

                      {hours.map((h) => {
                        const res = dayOccupancyMap.get(`${court.id}__${h}`);
                        if (!res) {
                          return (
                            <td
                              key={h}
                              className="p-1.5 border-r border-slate-100 text-center align-middle"
                            >
                              <button
                                type="button"
                                onClick={onNavigateToBooking}
                                title={`Open slot at ${formatHour12(h)} on ${court.name}`}
                                className="w-full h-11 rounded-lg border border-dashed border-slate-200/80 hover:border-[#155DFB]/60 hover:bg-blue-50/30 text-[10px] text-slate-400 hover:text-[#155DFB] transition-colors cursor-pointer"
                              >
                                Open
                              </button>
                            </td>
                          );
                        }

                        const isSelected = selectedReservationId === res.id;
                        return (
                          <td
                            key={h}
                            className="p-1 border-r border-slate-100 align-middle"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedReservationId(res.id);
                                setActionNotes('');
                              }}
                              data-testid={`calendar-slot-${res.referenceCode}`}
                              className={`w-full h-11 px-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col justify-center ${getStatusChipStyle(
                                res.status
                              )} ${isSelected ? 'ring-2 ring-[#155DFB]' : ''}`}
                            >
                              <span className="font-bold text-[10px] truncate block">
                                {res.customerName}
                              </span>
                              <span className="font-mono text-[9px] opacity-80 truncate block">
                                {res.referenceCode}
                              </span>
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-3 px-4 font-extrabold uppercase tracking-wider text-[10px] w-44 sticky left-0 bg-slate-50 border-r border-slate-200 z-10">
                      Court
                    </th>
                    {weekDates.map((d) => {
                      const isTodayCol = d === todayManila;
                      return (
                        <th
                          key={d}
                          className={`py-2.5 px-3 text-center border-r border-slate-100 min-w-[120px] ${
                            isTodayCol ? 'bg-blue-50/60 text-[#155DFB]' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDate(d);
                              setViewMode('day');
                            }}
                            className="font-bold hover:underline cursor-pointer"
                          >
                            {new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', {
                              weekday: 'short',
                              month: 'short',
                              day: 'numeric',
                              timeZone: 'UTC',
                            })}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {settings.courts.map((court) => (
                    <tr key={court.id}>
                      <td className="py-3 px-4 sticky left-0 bg-white border-r border-slate-200 z-10 align-top">
                        <div className="font-bold text-[#101828]">{court.name}</div>
                        <div className="text-[11px] text-slate-500">{court.sportType}</div>
                      </td>
                      {weekDates.map((d) => {
                        const dayItems = reservations
                          .filter(
                            (r) =>
                              r.courtId === court.id &&
                              r.date === d &&
                              r.status !== 'cancelled' &&
                              r.status !== 'declined' &&
                              r.status !== 'expired'
                          )
                          .sort((a, b) => a.timeSlotLabel.localeCompare(b.timeSlotLabel));

                        return (
                          <td
                            key={d}
                            className="p-2 border-r border-slate-100 align-top space-y-1.5"
                          >
                            {dayItems.length === 0 ? (
                              <span className="text-[11px] text-slate-400 block py-2 text-center">
                                Open
                              </span>
                            ) : (
                              dayItems.map((res) => (
                                <button
                                  key={res.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedReservationId(res.id);
                                    setActionNotes('');
                                  }}
                                  className={`w-full p-1.5 rounded-lg border text-left cursor-pointer ${getStatusChipStyle(
                                    res.status
                                  )}`}
                                >
                                  <span className="font-bold text-[11px] block truncate">
                                    {res.customerName}
                                  </span>
                                  <span className="font-mono text-[10px] opacity-80 block truncate">
                                    {res.timeSlotLabel}
                                  </span>
                                </button>
                              ))
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Reservation Detail Inspector Panel */}
        {selectedReservation && (
          <aside
            data-testid="calendar-reservation-inspector"
            className="xl:col-span-4 border-t xl:border-t-0 xl:border-l border-slate-200 bg-[#F5F7FA] p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="font-mono text-xs font-bold text-[#155DFB]">
                  {selectedReservation.referenceCode}
                </span>
                <h3 className="text-base font-extrabold text-[#101828] mt-0.5">
                  {selectedReservation.customerName}
                </h3>
                <p className="text-xs text-slate-600">{selectedReservation.courtName}</p>
              </div>
              <button
                type="button"
                aria-label="Close booking details"
                onClick={() => setSelectedReservationId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Status</span>
                <span className="font-bold uppercase text-[#101828]">
                  {selectedReservation.status}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5" /> Date
                </span>
                <span className="font-semibold text-[#101828]">
                  {formatDatePretty(selectedReservation.date)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" /> Time
                </span>
                <span className="font-semibold text-[#101828]">
                  {selectedReservation.timeSlotLabel}
                </span>
              </div>
              {selectedReservation.customerPhone && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5" /> Contact
                  </span>
                  <span className="font-mono text-[#101828]">
                    {selectedReservation.customerPhone}
                  </span>
                </div>
              )}
              {isFinancialAuthorized && (
                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <span className="text-slate-500">Scheduled Rate</span>
                  <span className="font-mono font-extrabold text-[#101828]">
                    {settings.currency}
                    {Number(selectedReservation.price).toLocaleString()}
                  </span>
                </div>
              )}
              {!isFinancialAuthorized && (
                <div className="flex items-center gap-1.5 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                  <User className="w-3.5 h-3.5" />
                  <span>Financial pricing masked for staff role</span>
                </div>
              )}
            </div>

            {rentalDetails?.reservationId === selectedReservation.id && rentalDetails.items.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                <h4 className="mb-2 font-semibold">Equipment rentals</h4>
                <ul className="space-y-1">
                  {rentalDetails.items.map(item => (
                    <li key={item.equipment_item_id}>{item.quantity} × {item.name}</li>
                  ))}
                </ul>
              </div>
            )}

            {selectedReservation.status === 'pending' && (
              <div className="space-y-2.5">
                <input
                  type="text"
                  placeholder="Optional staff note / reason..."
                  value={actionNotes}
                  onChange={(e) => setActionNotes(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={isProcessingAction}
                    onClick={async () => {
                      await onApproveReservation(selectedReservation.id, actionNotes.trim() || undefined);
                      setActionNotes('');
                    }}
                    className="min-h-[40px] px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Approve Hold</span>
                  </button>
                  <button
                    type="button"
                    disabled={isProcessingAction}
                    onClick={async () => {
                      await onDeclineReservation(selectedReservation.id, actionNotes.trim() || undefined);
                      setActionNotes('');
                    }}
                    className="min-h-[40px] px-3 py-2 rounded-xl bg-white hover:bg-red-50 border border-red-200 text-red-600 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Decline Hold</span>
                  </button>
                </div>
              </div>
            )}

            {selectedReservation.status === 'confirmed' && (
              <button
                type="button"
                disabled={isProcessingAction}
                onClick={async () => {
                  await onCancelReservation(selectedReservation.id);
                }}
                className="w-full min-h-[40px] px-4 py-2 rounded-xl bg-white hover:bg-red-50 border border-red-200 text-red-600 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Cancel Confirmed Reservation</span>
              </button>
            )}
          </aside>
        )}
      </div>
    </section>
  );
};
