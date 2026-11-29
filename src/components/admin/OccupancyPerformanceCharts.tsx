import React from 'react';
import { BarChart3, Clock, Layers, TrendingUp, Lock } from 'lucide-react';
import { FacilitySettings, Reservation } from '../../types/booking';
import {
  CourtPerformanceMetric,
  HourlyDemandMetric,
  StatusBreakdownItem,
} from '../../lib/dashboardAnalytics';

interface OccupancyPerformanceChartsProps {
  settings: FacilitySettings;
  overallOccupancyPercent: number;
  totalBookedHours: number;
  totalCapacityHours: number;
  hourlyDemand: HourlyDemandMetric[];
  courtMetrics: CourtPerformanceMetric[];
  statusBreakdown: StatusBreakdownItem[];
  isFinancialAuthorized: boolean;
  dateRangeLabel: string;
  onSelectStatusFilter?: (status: Reservation['status'] | 'all') => void;
}

export const OccupancyPerformanceCharts: React.FC<OccupancyPerformanceChartsProps> = ({
  settings,
  overallOccupancyPercent,
  totalBookedHours,
  totalCapacityHours,
  hourlyDemand,
  courtMetrics,
  statusBreakdown,
  isFinancialAuthorized,
  dateRangeLabel,
  onSelectStatusFilter,
}) => {
  const currency = settings.currency || '₱';
  const totalStatusCount = Math.max(
    1,
    statusBreakdown.reduce((sum, s) => sum + s.count, 0)
  );
  const peakHour = hourlyDemand.reduce<HourlyDemandMetric | null>(
    (best, cur) => (!best || cur.bookedCount > best.bookedCount ? cur : best),
    null
  );

  return (
    <div className="space-y-6">
      {/* Row 1: Occupancy Hourly Demand + Booking Status Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Hourly Court Occupancy */}
        <section
          data-testid="occupancy-analytics-card"
          className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
                Court Occupancy Analytics · {dateRangeLabel}
              </span>
              <h3 className="text-base font-extrabold text-[#101828] mt-0.5">
                Hourly Demand &amp; Utilization
              </h3>
            </div>
            <div className="text-left sm:text-right">
              <span
                data-testid="overall-occupancy-percent"
                className="text-xl font-black font-mono tabular-nums text-[#101828]"
              >
                {overallOccupancyPercent}%
              </span>
              <span className="block text-[11px] text-slate-500 font-mono tabular-nums">
                {totalBookedHours}h / {totalCapacityHours}h booked
              </span>
            </div>
          </div>

          {/* Bar Chart across Operating Hours */}
          <div className="space-y-2">
            <div className="h-40 flex items-end gap-1.5 pt-4 border-b border-slate-200 pb-2">
              {hourlyDemand.map((slot) => {
                const barHeight = Math.max(6, Math.round((slot.utilizationPercent / 100) * 124));
                const isPeak = peakHour && peakHour.hour === slot.hour && slot.bookedCount > 0;
                return (
                  <div
                    key={slot.hour}
                    title={`${slot.label}: ${slot.bookedCount} court-hours (${slot.utilizationPercent}% utilization)`}
                    className="flex-1 flex flex-col items-center justify-end gap-1.5 min-w-0"
                  >
                    <span className="text-[10px] font-mono tabular-nums text-slate-500">
                      {slot.bookedCount > 0 ? slot.bookedCount : ''}
                    </span>
                    <div
                      style={{ height: `${barHeight}px` }}
                      className={`w-full rounded-t-md transition-all ${
                        isPeak
                          ? 'bg-[#155DFB]'
                          : slot.bookedCount > 0
                          ? 'bg-blue-300'
                          : 'bg-slate-100'
                      }`}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex items-center gap-1.5">
              {hourlyDemand.map((slot) => (
                <div
                  key={slot.hour}
                  className="flex-1 text-center text-[10px] font-mono text-slate-500 truncate"
                >
                  {slot.shortLabel}
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-1">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[#155DFB]" />
              Peak Window:{' '}
              <strong className="text-[#101828]">
                {peakHour && peakHour.bookedCount > 0
                  ? `${peakHour.label} (${peakHour.utilizationPercent}% capacity)`
                  : 'No active bookings in range'}
              </strong>
            </span>
            <span className="text-[11px] text-slate-500">
              Calculated from active facility operating hours
            </span>
          </div>
        </section>

        {/* Booking Status Report */}
        <section
          data-testid="booking-status-report"
          className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Reservation Lifecycle
              </span>
              <h3 className="text-base font-extrabold text-[#101828] mt-0.5">
                Booking Status Report
              </h3>
            </div>
            <Layers className="w-4 h-4 text-[#155DFB]" />
          </div>

          <div className="space-y-3">
            {statusBreakdown.map((item) => {
              const pct = Math.round((item.count / totalStatusCount) * 100);
              const barColor =
                item.status === 'confirmed'
                  ? 'bg-emerald-600'
                  : item.status === 'pending'
                  ? 'bg-amber-500'
                  : item.status === 'completed'
                  ? 'bg-[#155DFB]'
                  : item.status === 'cancelled' || item.status === 'declined'
                  ? 'bg-slate-400'
                  : 'bg-slate-300';

              return (
                <button
                  key={item.status}
                  type="button"
                  onClick={() => onSelectStatusFilter?.(item.status)}
                  className="w-full text-left space-y-1.5 group cursor-pointer"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[#101828] group-hover:text-[#155DFB] transition-colors">
                      {item.label}
                    </span>
                    <span className="font-mono tabular-nums text-slate-600">
                      <strong className="text-[#101828]">{item.count}</strong> ({pct}%)
                      {isFinancialAuthorized && item.value > 0 && (
                        <span className="text-slate-500 ml-2">
                          · {currency}
                          {item.value.toLocaleString()}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      style={{ width: `${item.count > 0 ? Math.max(4, pct) : 0}%` }}
                      className={`h-full rounded-full ${barColor}`}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Row 2: Court Performance Analytics Table */}
      <section
        data-testid="court-performance-table"
        className="bg-white rounded-2xl border border-slate-200 overflow-hidden"
      >
        <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[#155DFB]" />
            <div>
              <h3 className="text-base font-extrabold text-[#101828]">
                Court Performance Analytics
              </h3>
              <p className="text-xs text-slate-500">
                Per-court utilization, hours booked, and booking activity across {settings.courts.length} configured court(s).
              </p>
            </div>
          </div>
          {!isFinancialAuthorized && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">
              <Lock className="w-3 h-3" /> Financial columns hidden for staff
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F5F7FA] text-slate-500 uppercase tracking-wider font-bold border-b border-slate-200 text-[10px]">
              <tr>
                <th className="px-5 py-3">Court</th>
                <th className="px-5 py-3">Sport</th>
                <th className="px-5 py-3 text-right">Hourly Rate</th>
                <th className="px-5 py-3 text-right">Bookings</th>
                <th className="px-5 py-3 text-right">Hours</th>
                <th className="px-5 py-3">Occupancy</th>
                {isFinancialAuthorized && (
                  <>
                    <th className="px-5 py-3 text-right">Confirmed Value</th>
                    <th className="px-5 py-3 text-right">Verified Paid</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {courtMetrics.map((c) => (
                <tr key={c.courtId} className="hover:bg-slate-50/70">
                  <td className="px-5 py-3.5 whitespace-nowrap">
                    <span className="font-bold text-[#101828]">{c.courtName}</span>
                    {!c.isEnabled && (
                      <span className="ml-2 text-[10px] font-semibold text-slate-500">
                        (Disabled)
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap text-slate-600">
                    {c.sportType}
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap text-right font-mono tabular-nums text-slate-700">
                    {isFinancialAuthorized ? `${currency}${c.hourlyRate.toLocaleString()}/hr` : 'Restricted'}
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap text-right font-mono tabular-nums font-bold text-[#101828]">
                    {c.activeBookings}
                    {c.pendingBookings > 0 && (
                      <span className="text-amber-700 font-normal ml-1">
                        (+{c.pendingBookings} hold)
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap text-right font-mono tabular-nums text-slate-700">
                    {c.bookedHours}h
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap min-w-[140px]">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          style={{ width: `${Math.max(c.occupancyPercent > 0 ? 4 : 0, c.occupancyPercent)}%` }}
                          className="h-full rounded-full bg-[#155DFB]"
                        />
                      </div>
                      <span className="font-mono tabular-nums font-bold text-[#101828] w-11 text-right">
                        {c.occupancyPercent}%
                      </span>
                    </div>
                  </td>
                  {isFinancialAuthorized && (
                    <>
                      <td className="px-5 py-3.5 whitespace-nowrap text-right font-mono tabular-nums font-bold text-[#101828]">
                        {currency}
                        {c.confirmedBookingValue.toLocaleString('en-PH', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-right font-mono tabular-nums font-bold text-emerald-700">
                        {currency}
                        {(c.verifiedPaidRevenue || 0).toLocaleString('en-PH', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
