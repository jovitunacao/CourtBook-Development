import React, { useState } from 'react';
import {
  Calendar,
  Clock,
  Search,
  CheckCircle2,
  XCircle,
  FileSpreadsheet,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { FacilitySettings, Reservation } from '../../types/booking';
import { DashboardDatePreset } from '../../lib/dashboardAnalytics';
import { formatDatePretty } from '../../utils/storage';

interface ReservationsManagementViewProps {
  settings: FacilitySettings;
  filteredReservations: Reservation[];
  pendingTotalCount: number;
  today: string;
  searchQuery: string;
  onSearchQueryChange: (val: string) => void;
  dateFilter: DashboardDatePreset;
  onDateFilterChange: (val: DashboardDatePreset) => void;
  customDate: string;
  onCustomDateChange: (val: string) => void;
  customEndDate: string;
  onCustomEndDateChange: (val: string) => void;
  courtFilter: string;
  onCourtFilterChange: (val: string) => void;
  statusFilter: string;
  onStatusFilterChange: (val: string) => void;
  isFinancialAuthorized: boolean;
  isLiveFacility: boolean;
  isDemoSession: boolean;
  isProcessingAction: boolean;
  isCancelling: boolean;
  onApproveReservation: (id: string, notes?: string) => Promise<void>;
  onDeclineReservation: (id: string, reason?: string) => Promise<void>;
  onCancelReservation: (id: string) => Promise<void>;
  onRestoreReservation: (id: string) => void;
  onDeleteReservation: (id: string) => void;
  onExportCsv: () => void;
  onNavigateToBooking: () => void;
  onResetDemoData?: () => void;
  onClearAllData?: () => void;
}

export const ReservationsManagementView: React.FC<ReservationsManagementViewProps> = ({
  settings,
  filteredReservations,
  pendingTotalCount,
  today,
  searchQuery,
  onSearchQueryChange,
  dateFilter,
  onDateFilterChange,
  customDate,
  onCustomDateChange,
  customEndDate,
  onCustomEndDateChange,
  courtFilter,
  onCourtFilterChange,
  statusFilter,
  onStatusFilterChange,
  isFinancialAuthorized,
  isLiveFacility,
  isDemoSession,
  isProcessingAction,
  isCancelling,
  onApproveReservation,
  onDeclineReservation,
  onCancelReservation,
  onRestoreReservation,
  onDeleteReservation,
  onExportCsv,
  onNavigateToBooking,
  onResetDemoData,
  onClearAllData,
}) => {
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [confirmApproveId, setConfirmApproveId] = useState<string | null>(null);
  const [confirmDeclineId, setConfirmDeclineId] = useState<string | null>(null);
  const [actionNotes, setActionNotes] = useState<string>('');

  return (
    <div className="space-y-6" data-testid="reservations-management-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Reservations
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Search, filter, approve, decline, or cancel court reservations across {settings.name}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            data-testid="export-csv-btn"
            onClick={onExportCsv}
            className="min-h-[40px] px-3.5 py-2 bg-white hover:bg-slate-50 text-[#051332] border border-slate-200 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={onNavigateToBooking}
            className="min-h-[40px] px-4 py-2 bg-[#155DFB] hover:bg-[#104ad6] text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Reservation</span>
          </button>

          {isDemoSession && !isLiveFacility && onResetDemoData && onClearAllData && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onResetDemoData}
                title="Reset preview bookings"
                className="min-h-[40px] px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
                <span className="hidden md:inline">Reset Preview</span>
              </button>
              <button
                type="button"
                onClick={onClearAllData}
                title="Clear local demo bookings"
                className="min-h-[40px] px-3 py-2 bg-white hover:bg-red-50 text-red-600 border border-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 text-red-500" />
                <span className="hidden md:inline">Clear</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              placeholder="Search customer, ref #, court, phone..."
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl focus:ring-2 focus:ring-[#155DFB] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 p-0.5 bg-[#F5F7FA] text-xs font-semibold">
              {(
                [
                  { id: 'today', label: 'Today' },
                  { id: 'last7', label: 'Last 7 Days' },
                  { id: 'month', label: 'This Month' },
                  { id: 'all', label: 'All Dates' },
                  { id: 'custom', label: 'Range' },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`date-filter-${preset.id}`}
                  onClick={() => onDateFilterChange(preset.id)}
                  className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                    dateFilter === preset.id
                      ? 'bg-white text-[#051332] shadow-xs font-bold'
                      : 'text-slate-600 hover:text-[#051332]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {dateFilter === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  aria-label="Filter start date"
                  value={customDate}
                  onChange={(e) => onCustomDateChange(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-xl bg-white font-semibold cursor-pointer"
                />
                <span className="text-xs text-slate-400">to</span>
                <input
                  type="date"
                  aria-label="Filter end date"
                  value={customEndDate}
                  onChange={(e) => onCustomEndDateChange(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-xl bg-white font-semibold cursor-pointer"
                />
              </div>
            )}

            <select
              aria-label="Filter by court"
              value={courtFilter}
              onChange={(e) => onCourtFilterChange(e.target.value)}
              className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white cursor-pointer"
            >
              <option value="all">All Courts</option>
              {settings.courts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => onStatusFilterChange(e.target.value)}
              className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white cursor-pointer"
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending Approval ({pendingTotalCount})</option>
              <option value="confirmed">Confirmed</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
              <option value="declined">Declined</option>
              <option value="expired">Expired Hold</option>
              <option value="no_show">No-Show</option>
            </select>
          </div>
        </div>
      </div>

      {/* Reservations Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
          <h2 className="text-sm font-extrabold text-[#051332]">
            {isLiveFacility ? 'Facility Reservations' : 'Reservations Directory'} ({filteredReservations.length})
          </h2>
          {isLiveFacility && (
            <span className="text-[11px] font-semibold text-[#155DFB]">
              Server-verified status updates
            </span>
          )}
        </div>

        {filteredReservations.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <div className="w-11 h-11 rounded-xl bg-[#F5F7FA] text-slate-400 mx-auto flex items-center justify-center">
              <Calendar className="w-5 h-5" />
            </div>
            <h3 className="text-base font-bold text-[#051332]">
              {isLiveFacility ? 'No Live Reservations Found' : 'No Reservations Match Current Filters'}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {isLiveFacility
                ? `There are currently 0 reservations matching this view for ${settings.name}.`
                : 'Try switching your date range or clearing status filters.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-[#F5F7FA] text-slate-500 uppercase tracking-wider font-bold border-b border-slate-200 text-[10px]">
                <tr>
                  <th className="px-4 py-3">Reference</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Court</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Time Slot</th>
                  {isFinancialAuthorized && <th className="px-4 py-3">Scheduled Rate</th>}
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredReservations.map((item) => {
                  const isCancelled = item.status === 'cancelled';
                  const isTodayRow = item.date === today;
                  return (
                    <tr
                      key={item.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isCancelled ? 'bg-slate-50/50 text-slate-400' : ''
                      }`}
                    >
                      <td className="px-4 py-3.5 whitespace-nowrap font-mono font-bold text-[#155DFB]">
                        {item.referenceCode}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="font-bold text-[#051332]">{item.customerName}</div>
                        {item.customerPhone && (
                          <div className="text-[11px] text-slate-500 font-mono">
                            {item.customerPhone}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap font-semibold text-slate-800">
                        {item.courtName}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span>{formatDatePretty(item.date)}</span>
                        {isTodayRow && (
                          <span className="ml-1.5 text-[10px] font-bold text-[#155DFB]">Today</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-slate-800">
                          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          {item.timeSlotLabel}
                        </span>
                      </td>
                      {isFinancialAuthorized && (
                        <td className="px-4 py-3.5 whitespace-nowrap font-bold text-[#051332] font-mono tabular-nums">
                          {settings.currency}
                          {Number(item.price).toLocaleString()}
                        </td>
                      )}
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        {item.status === 'confirmed' && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Confirmed
                          </span>
                        )}
                        {item.status === 'completed' && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#155DFB]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Completed
                          </span>
                        )}
                        {item.status === 'pending' && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-amber-800">
                            <Clock className="w-3.5 h-3.5" />
                            Pending Approval
                          </span>
                        )}
                        {item.status === 'declined' && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-700">
                            <XCircle className="w-3.5 h-3.5" />
                            Declined
                          </span>
                        )}
                        {item.status === 'expired' && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500">
                            <Clock className="w-3.5 h-3.5" />
                            Hold Expired
                          </span>
                        )}
                        {item.status === 'cancelled' && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500">
                            <XCircle className="w-3.5 h-3.5" />
                            Cancelled
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {item.status === 'pending' && (
                            <>
                              {confirmApproveId === item.id ? (
                                <div className="inline-flex items-center gap-1 bg-emerald-50 p-1 rounded-lg border border-emerald-300">
                                  <input
                                    type="text"
                                    placeholder="Notes..."
                                    value={actionNotes}
                                    onChange={(e) => setActionNotes(e.target.value)}
                                    className="px-2 py-0.5 text-[10px] bg-white border border-emerald-200 rounded w-24"
                                  />
                                  <button
                                    type="button"
                                    disabled={isProcessingAction}
                                    onClick={async () => {
                                      await onApproveReservation(item.id, actionNotes.trim() || undefined);
                                      setConfirmApproveId(null);
                                      setActionNotes('');
                                    }}
                                    className="px-2 py-0.5 bg-emerald-600 text-white rounded text-[10px] font-bold cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmApproveId(null);
                                      setActionNotes('');
                                    }}
                                    className="px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded text-[10px] cursor-pointer"
                                  >
                                    X
                                  </button>
                                </div>
                              ) : confirmDeclineId === item.id ? (
                                <div className="inline-flex items-center gap-1 bg-red-50 p-1 rounded-lg border border-red-300">
                                  <input
                                    type="text"
                                    placeholder="Reason..."
                                    value={actionNotes}
                                    onChange={(e) => setActionNotes(e.target.value)}
                                    className="px-2 py-0.5 text-[10px] bg-white border border-red-200 rounded w-24"
                                  />
                                  <button
                                    type="button"
                                    disabled={isProcessingAction}
                                    onClick={async () => {
                                      await onDeclineReservation(item.id, actionNotes.trim() || undefined);
                                      setConfirmDeclineId(null);
                                      setActionNotes('');
                                    }}
                                    className="px-2 py-0.5 bg-red-600 text-white rounded text-[10px] font-bold cursor-pointer"
                                  >
                                    Decline
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeclineId(null);
                                      setActionNotes('');
                                    }}
                                    className="px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded text-[10px] cursor-pointer"
                                  >
                                    X
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmApproveId(item.id);
                                      setConfirmDeclineId(null);
                                    }}
                                    className="px-2.5 py-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg border border-emerald-200 cursor-pointer"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeclineId(item.id);
                                      setConfirmApproveId(null);
                                    }}
                                    className="px-2.5 py-1 text-[11px] font-bold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg border border-red-200 cursor-pointer"
                                  >
                                    Decline
                                  </button>
                                </>
                              )}
                            </>
                          )}

                          {item.status === 'confirmed' &&
                            (confirmCancelId === item.id ? (
                              <div className="inline-flex items-center gap-1 bg-red-50 p-1 rounded-lg border border-red-200">
                                <span className="text-[11px] text-red-700 font-semibold px-1">
                                  Cancel?
                                </span>
                                <button
                                  type="button"
                                  disabled={isCancelling}
                                  onClick={async () => {
                                    await onCancelReservation(item.id);
                                    setConfirmCancelId(null);
                                  }}
                                  className="px-2 py-0.5 bg-red-600 text-white rounded text-[10px] font-bold cursor-pointer"
                                >
                                  Yes
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmCancelId(null)}
                                  className="px-2 py-0.5 bg-slate-200 text-slate-700 rounded text-[10px] font-semibold cursor-pointer"
                                >
                                  No
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmCancelId(item.id)}
                                className="px-2.5 py-1 text-[11px] font-bold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg border border-red-200 cursor-pointer"
                              >
                                Cancel
                              </button>
                            ))}

                          {item.status === 'cancelled' && !isLiveFacility && (
                            <button
                              type="button"
                              onClick={() => onRestoreReservation(item.id)}
                              className="px-2.5 py-1 text-[11px] font-semibold text-[#155DFB] bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
                            >
                              Reopen
                            </button>
                          )}

                          {!isLiveFacility && !isDemoSession && (
                            <button
                              type="button"
                              onClick={() => onDeleteReservation(item.id)}
                              title="Remove demo booking"
                              className="p-1 text-slate-500 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
