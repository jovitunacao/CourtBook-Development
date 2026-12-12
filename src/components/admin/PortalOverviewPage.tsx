import React, { useMemo } from 'react';
import {
  Calendar,
  Clock,
  CheckCircle2,
  XCircle,
  Bell,
  Package,
  BarChart3,
  Wallet,
  Building2,
  ArrowRight,
  Lock,
  Plus,
} from 'lucide-react';
import { FacilitySettings, Reservation } from '../../types/booking';
import {
  CourtOccupancyAnalytics,
  DashboardNotificationItem,
  FinancialBreakdownMetrics,
} from '../../lib/dashboardAnalytics';
import { getTodayStringInTimezone } from '../../lib/supabaseClient';
import { formatDatePretty } from '../../utils/storage';

interface PortalOverviewPageProps {
  settings: FacilitySettings;
  reservations: Reservation[];
  financialMetrics: FinancialBreakdownMetrics;
  occupancyAnalytics: CourtOccupancyAnalytics;
  notifications: DashboardNotificationItem[];
  readNotifIds: Record<string, boolean>;
  isProcessingAction: boolean;
  onMarkNotifRead: (id: string) => void;
  onApproveReservation: (id: string) => Promise<void>;
  onDeclineReservation: (id: string) => Promise<void>;
  onNavigateModule: (path: string) => void;
  onNavigateToBooking: () => void;
}

function formatMoney(currency: string, amount: number): string {
  return `${currency}${amount.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const PortalOverviewPage: React.FC<PortalOverviewPageProps> = ({
  settings,
  reservations,
  financialMetrics,
  occupancyAnalytics,
  notifications,
  readNotifIds,
  isProcessingAction,
  onMarkNotifRead,
  onApproveReservation,
  onDeclineReservation,
  onNavigateModule,
  onNavigateToBooking,
}) => {
  const currency = settings.currency || '₱';
  const timeZone = settings.timezone || 'Asia/Manila';
  const today = getTodayStringInTimezone(timeZone);

  const todayStats = useMemo(() => {
    const todayRows = reservations.filter((r) => r.date === today);
    const confirmedToday = todayRows.filter(
      (r) => r.status === 'confirmed' || r.status === 'completed'
    ).length;
    const pendingAll = reservations.filter((r) => r.status === 'pending');
    const totalActive = reservations.filter(
      (r) => r.status === 'confirmed' || r.status === 'completed'
    ).length;

    return {
      todayCount: todayRows.length,
      confirmedToday,
      pendingAll,
      totalActive,
    };
  }, [reservations, today]);

  const upcomingReservations = useMemo(() => {
    return reservations
      .filter(
        (r) =>
          r.date >= today &&
          (r.status === 'pending' || r.status === 'confirmed')
      )
      .sort((a, b) => {
        if (a.status === 'pending' && b.status !== 'pending') return -1;
        if (a.status !== 'pending' && b.status === 'pending') return 1;
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return (a.startTime || '').localeCompare(b.startTime || '');
      })
      .slice(0, 6);
  }, [reservations, today]);

  const recentNotifications = notifications.slice(0, 4);

  return (
    <div className="space-y-6" data-testid="portal-overview-page">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Overview
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Daily court activity, booking requests, and revenue performance for {settings.name}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => onNavigateModule('/admin/schedule')}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Calendar className="w-3.5 h-3.5 text-[#155DFB]" />
            <span>Court Schedule</span>
          </button>
          <button
            type="button"
            onClick={onNavigateToBooking}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Reservation</span>
          </button>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Verified Paid Revenue (Owner/Admin) or Today's Sessions (Staff) */}
        {financialMetrics.isFinancialAuthorized ? (
          <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-1">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
              Verified Paid Revenue
            </span>
            <span
              data-testid="overview-verified-paid"
              className="text-2xl font-black font-mono tabular-nums text-emerald-700 block"
            >
              {formatMoney(currency, financialMetrics.verifiedPaidRevenue)}
            </span>
            <span className="text-xs text-slate-500 block font-mono tabular-nums">
              Owner proceeds: {formatMoney(currency, financialMetrics.ownerEntitlement)}
            </span>
          </div>
        ) : (
          <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-1">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
              Today&apos;s Sessions
            </span>
            <span className="text-2xl font-black font-mono tabular-nums text-[#051332] block">
              {todayStats.confirmedToday}
            </span>
            <span className="text-xs text-slate-500 block">
              {todayStats.todayCount} total reservations today
            </span>
          </div>
        )}

        {/* Card 2: Total & Confirmed Reservations */}
        <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-1">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
            Confirmed Bookings
          </span>
          <span className="text-2xl font-black font-mono tabular-nums text-[#051332] block">
            {todayStats.totalActive}
          </span>
          <span className="text-xs text-slate-500 block">
            {reservations.length} total recorded in workspace
          </span>
        </div>

        {/* Card 3: Bookings Requiring Attention */}
        <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-1">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
            Needs Attention
          </span>
          <span className="text-2xl font-black font-mono tabular-nums text-amber-700 block">
            {todayStats.pendingAll.length}
          </span>
          <span className="text-xs text-slate-500 block">
            {todayStats.pendingAll.length > 0
              ? 'Pending approval hold(s) waiting'
              : 'All booking requests reviewed'}
          </span>
        </div>

        {/* Card 4: Court Occupancy */}
        <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-1">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
            Court Occupancy
          </span>
          <span className="text-2xl font-black font-mono tabular-nums text-[#155DFB] block">
            {occupancyAnalytics.overallOccupancyPercent}%
          </span>
          <span className="text-xs text-slate-500 block font-mono tabular-nums">
            {occupancyAnalytics.totalBookedHours}h / {occupancyAnalytics.totalCapacityHours}h booked
          </span>
        </div>
      </div>

      {/* Main 2-Column Operational Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Upcoming Reservations */}
        <section className="lg:col-span-7 bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold text-[#051332]">
                Upcoming Reservations
              </h2>
              <p className="text-xs text-slate-500">
                Today and upcoming court sessions requiring review or arrival tracking.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateModule('/admin/reservations')}
              className="text-xs font-bold text-[#155DFB] hover:text-[#104ad6] inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <span>All Reservations</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {upcomingReservations.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 space-y-2">
              <p className="font-bold text-[#051332]">No upcoming reservations scheduled.</p>
              <p>New player reservations and pending holds will appear here automatically.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {upcomingReservations.map((res) => (
                <div
                  key={res.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/60"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-[#155DFB]">
                        {res.referenceCode}
                      </span>
                      <span className="font-bold text-xs text-[#051332] truncate">
                        {res.customerName}
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase ${
                          res.status === 'pending' ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {res.status === 'pending' ? 'Pending Approval' : 'Confirmed'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      {res.courtName} · {formatDatePretty(res.date)} · {res.timeSlotLabel}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {financialMetrics.isFinancialAuthorized && (
                      <span className="text-xs font-mono font-bold text-[#051332] tabular-nums mr-1">
                        {currency}
                        {Number(res.price).toLocaleString()}
                      </span>
                    )}
                    {res.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          disabled={isProcessingAction}
                          onClick={() => onApproveReservation(res.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          disabled={isProcessingAction}
                          onClick={() => onDeclineReservation(res.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-red-50 border border-red-200 text-red-600 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-3 h-3" />
                          <span>Decline</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right: Financial Summary (Owner/Admin) OR Privacy-Scoped Utilization (Staff) */}
        <section className="lg:col-span-5 bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          {financialMetrics.isFinancialAuthorized ? (
            <>
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h2 className="text-sm font-extrabold text-[#051332]">
                    Revenue Snapshot
                  </h2>
                  <p className="text-xs text-slate-500">
                    Schedule commitments vs. verified captured payments
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateModule('/admin/financials')}
                  className="text-xs font-bold text-[#155DFB] hover:text-[#104ad6] inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Full Report</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between py-2 border-b border-slate-100">
                  <span className="text-slate-600 font-medium">Confirmed booking value (unsettled)</span>
                  <span
                    data-testid="overview-confirmed-value"
                    className="font-mono font-bold text-[#051332] tabular-nums"
                  >
                    {formatMoney(currency, financialMetrics.confirmedBookingValue)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 border-b border-slate-100">
                  <span className="text-slate-600 font-medium">Verified paid booking revenue</span>
                  <span className="font-mono font-bold text-emerald-700 tabular-nums">
                    {formatMoney(currency, financialMetrics.verifiedPaidRevenue)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 border-b border-slate-100">
                  <span className="text-slate-600 font-medium">Platform commission (5% of paid)</span>
                  <span className="font-mono font-semibold text-slate-700 tabular-nums">
                    {financialMetrics.actualPlatformCommission > 0 ? '−' : ''}
                    {formatMoney(currency, financialMetrics.actualPlatformCommission)}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="font-bold text-[#051332]">Owner entitlement</span>
                  <span className="font-mono font-extrabold text-[#155DFB] tabular-nums">
                    {formatMoney(currency, financialMetrics.ownerEntitlement)}
                  </span>
                </div>
              </div>

              <p className="text-[11px] text-slate-500 bg-[#F5F7FA] border border-slate-200 rounded-lg p-3 leading-relaxed">
                Online payout disbursements remain disabled until merchant onboarding. Standard platform fees apply solely to verified paid bookings.
              </p>
            </>
          ) : (
            <div data-testid="staff-financial-privacy-notice" className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <h2 className="text-sm font-extrabold text-[#051332]">
                    Court Activity Snapshot
                  </h2>
                  <p className="text-xs text-slate-500">
                    Hourly utilization across facility courts
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                  <Lock className="w-3.5 h-3.5" /> Financials hidden
                </span>
              </div>
              <div className="space-y-2.5 text-xs">
                {occupancyAnalytics.courtMetrics.slice(0, 4).map((c) => (
                  <div key={c.courtId} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#051332]">{c.courtName}</span>
                      <span className="font-mono tabular-nums text-slate-600">
                        {c.bookedHours}h ({c.occupancyPercent}%)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        style={{ width: `${Math.max(c.occupancyPercent > 0 ? 5 : 0, c.occupancyPercent)}%` }}
                        className="h-full rounded-full bg-[#155DFB]"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Bottom Row: Recent Notifications + Quick Module Shortcuts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#155DFB]" />
              <h2 className="text-sm font-extrabold text-[#051332]">Recent Notifications</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigateModule('/admin/notifications')}
              className="text-xs font-bold text-[#155DFB] hover:text-[#104ad6] inline-flex items-center gap-1 cursor-pointer"
            >
              <span>View all</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {recentNotifications.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No recent alerts for this venue.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {recentNotifications.map((n) => {
                const isRead = Boolean(n.isRead || readNotifIds[n.id]);
                return (
                  <div
                    key={n.id}
                    className={`px-5 py-3 flex items-start justify-between gap-3 text-xs ${
                      isRead ? 'bg-white' : 'bg-blue-50/30'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <span className="font-bold text-[#051332] block truncate">{n.title}</span>
                      <p className="text-slate-600 line-clamp-1">{n.message}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {n.targetPath && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!isRead) onMarkNotifRead(n.id);
                            onNavigateModule(n.targetPath!);
                          }}
                          className="text-[11px] font-bold text-[#155DFB] hover:underline shrink-0 cursor-pointer"
                        >
                          {n.actionLabel || 'Review'}
                        </button>
                      )}
                      {!isRead && (
                        <button
                          type="button"
                          onClick={() => onMarkNotifRead(n.id)}
                          className="text-[11px] font-semibold text-slate-500 hover:text-[#051332] shrink-0 cursor-pointer"
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="lg:col-span-6 bg-white rounded-xl border border-slate-200 p-5 space-y-3">
          <h2 className="text-sm font-extrabold text-[#051332]">Quick Shortcuts</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => onNavigateModule('/admin/equipment')}
              className="p-3 rounded-xl border border-slate-200 bg-[#F5F7FA] hover:border-[#155DFB]/50 hover:bg-blue-50/40 text-left transition-colors cursor-pointer space-y-1"
            >
              <Package className="w-4 h-4 text-[#155DFB]" />
              <span className="block text-xs font-bold text-[#051332]">Equipment &amp; Rentals</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigateModule('/admin/schedule')}
              className="p-3 rounded-xl border border-slate-200 bg-[#F5F7FA] hover:border-[#155DFB]/50 hover:bg-blue-50/40 text-left transition-colors cursor-pointer space-y-1"
            >
              <Clock className="w-4 h-4 text-[#155DFB]" />
              <span className="block text-xs font-bold text-[#051332]">Court Schedule</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigateModule('/admin/analytics')}
              className="p-3 rounded-xl border border-slate-200 bg-[#F5F7FA] hover:border-[#155DFB]/50 hover:bg-blue-50/40 text-left transition-colors cursor-pointer space-y-1"
            >
              <BarChart3 className="w-4 h-4 text-[#155DFB]" />
              <span className="block text-xs font-bold text-[#051332]">Business Analytics</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigateModule('/admin/facilities')}
              className="p-3 rounded-xl border border-slate-200 bg-[#F5F7FA] hover:border-[#155DFB]/50 hover:bg-blue-50/40 text-left transition-colors cursor-pointer space-y-1"
            >
              <Building2 className="w-4 h-4 text-[#155DFB]" />
              <span className="block text-xs font-bold text-[#051332]">Facilities &amp; Courts</span>
            </button>

            {financialMetrics.isFinancialAuthorized && (
              <button
                type="button"
                onClick={() => onNavigateModule('/admin/financials')}
                className="p-3 rounded-xl border border-slate-200 bg-[#F5F7FA] hover:border-[#155DFB]/50 hover:bg-blue-50/40 text-left transition-colors cursor-pointer space-y-1"
              >
                <Wallet className="w-4 h-4 text-[#155DFB]" />
                <span className="block text-xs font-bold text-[#051332]">Financial Reports</span>
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
