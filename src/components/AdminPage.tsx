import React, { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { FacilitySettings, Reservation } from '../types/booking';
import { getTodayStringInTimezone } from '../lib/supabaseClient';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import {
  DashboardDatePreset,
  buildDashboardNotifications,
  buildReservationsCsv,
  computeBookingStatusBreakdown,
  computeCourtPerformanceAndOccupancy,
  computeFinancialBreakdown,
  isDateWithinBounds,
  resolveDateRangeBounds,
} from '../lib/dashboardAnalytics';
import { FinancialIntelligenceSection } from './admin/FinancialIntelligenceSection';
import { CourtScheduleCalendar } from './admin/CourtScheduleCalendar';
import { OccupancyPerformanceCharts } from './admin/OccupancyPerformanceCharts';
import { PortalOverviewPage } from './admin/PortalOverviewPage';
import { ReservationsManagementView } from './admin/ReservationsManagementView';
import { VenueQrScannerPage } from './admin/VenueQrScannerPage';
import { EquipmentCatalogPage } from './admin/EquipmentCatalogPage';
import { OpenPlayStaffPage } from './admin/OpenPlayStaffPage';
import { isOpenPlayBuildFlagEnabled } from '../types/openPlay';
import { isClubsEnabled, isRebookEnabled } from '../lib/featureFlags';

const ClubsManagementPage = React.lazy(() =>
  import('./admin/ClubsManagementPage').then((m) => ({ default: m.ClubsManagementPage }))
);
const RebookManagementPage = React.lazy(() =>
  import('./admin/RebookManagementPage').then((m) => ({ default: m.RebookManagementPage }))
);
const FacilityLandingEditorPage = React.lazy(() =>
  import('./admin/FacilityLandingEditorPage').then((m) => ({
    default: m.FacilityLandingEditorPage,
  }))
);
import {
  CustomersPageView,
  HelpSupportPageView,
  NotificationsPageView,
  PayoutsPageView,
  StaffManagementPageView,
} from './admin/BusinessDirectoryModules';
import { FacilitySettingsPage } from './FacilitySettingsPage';
import { NOTIF_READ_EVENT, PortalModuleId } from './ManagementPortalShell';

export type AdminDashboardTab =
  | 'overview'
  | 'calendar'
  | 'analytics'
  | 'financials'
  | 'reservations';

interface AdminPageProps {
  section?: PortalModuleId;
  settings: FacilitySettings;
  reservations: Reservation[];
  onCancelReservation: (id: string) => void;
  onRestoreReservation: (id: string) => void;
  onDeleteReservation: (id: string) => void;
  onResetDemoData: () => void;
  onClearAllData: () => void;
  onSaveSettings: (newSettings: FacilitySettings) => void;
  onResetSettings: () => void;
  onNavigateToBooking: () => void;
  onNavigateToSettings: () => void;
}

export const AdminPage: React.FC<AdminPageProps> = ({
  section = 'overview',
  settings,
  reservations: localReservations,
  onCancelReservation,
  onRestoreReservation,
  onDeleteReservation,
  onResetDemoData,
  onClearAllData,
  onSaveSettings,
  onResetSettings,
  onNavigateToBooking,
}) => {
  const navigate = useNavigate();
  const {
    user,
    staffData,
    demoProfile,
    refreshFinancialData,
    financialSnapshot,
    financialLoading,
    activePortalRole,
    isUsingSupabaseData,
    isDemoSession,
    supabaseReservations,
    cancelStaffReservation,
    approveStaffReservation,
    declineStaffReservation,
    adminDbNotifications,
    markDbNotifRead,
    markAllDbNotifsRead,
  } = useSupabaseAuth();

  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState<boolean>(false);
  const [isProcessingAction, setIsProcessingAction] = useState<boolean>(false);

  const isLiveFacility = Boolean(staffData?.activeFacility) && !isDemoSession;
  const isDisplayingSupabase = isUsingSupabaseData;

  const reservations = useMemo(() => {
    if (isDisplayingSupabase) {
      return supabaseReservations;
    }
    return localReservations;
  }, [isDisplayingSupabase, supabaseReservations, localReservations]);

  const timeZone = settings.timezone || 'Asia/Manila';
  const today = getTodayStringInTimezone(timeZone);

  const [dateFilter, setDateFilter] = useState<DashboardDatePreset>('all');
  const [customDate, setCustomDate] = useState<string>(today);
  const [customEndDate, setCustomEndDate] = useState<string>(today);
  const [courtFilter, setCourtFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [readNotifIds, setReadNotifIds] = useState<Record<string, boolean>>({});

  const notifStorageKey = `lockacourt_notif_read_${settings.id || settings.name}_${activePortalRole}`;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(notifStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          setReadNotifIds(parsed);
          return;
        }
      }
      setReadNotifIds({});
    } catch {
      setReadNotifIds({});
    }
  }, [notifStorageKey]);

  const persistReadNotifs = (next: Record<string, boolean>) => {
    setReadNotifIds(next);
    try {
      localStorage.setItem(notifStorageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(NOTIF_READ_EVENT));
    } catch {
      // ignore storage quota errors
    }
  };

  const dateBounds = useMemo(
    () => resolveDateRangeBounds(dateFilter, customDate, timeZone, customEndDate),
    [dateFilter, customDate, timeZone, customEndDate]
  );

  const dateAndCourtReservations = useMemo(() => {
    return reservations.filter((item) => {
      if (!isDateWithinBounds(item.date, dateBounds)) return false;
      if (courtFilter !== 'all' && item.courtId !== courtFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = item.customerName.toLowerCase().includes(q);
        const matchesRef = item.referenceCode.toLowerCase().includes(q);
        const matchesCourt = item.courtName.toLowerCase().includes(q);
        const matchesPhone = item.customerPhone
          ? item.customerPhone.toLowerCase().includes(q)
          : false;
        if (!matchesName && !matchesRef && !matchesCourt && !matchesPhone) {
          return false;
        }
      }
      return true;
    });
  }, [reservations, dateBounds, courtFilter, searchQuery]);

  const filteredReservations = useMemo(() => {
    if (statusFilter === 'all') return dateAndCourtReservations;
    return dateAndCourtReservations.filter((item) => item.status === statusFilter);
  }, [dateAndCourtReservations, statusFilter]);

  const financialMetrics = useMemo(
    () =>
      computeFinancialBreakdown(
        dateAndCourtReservations,
        financialSnapshot,
        activePortalRole,
        dateBounds
      ),
    [dateAndCourtReservations, financialSnapshot, activePortalRole, dateBounds]
  );

  const occupancyAnalytics = useMemo(
    () =>
      computeCourtPerformanceAndOccupancy(
        settings,
        dateAndCourtReservations,
        dateBounds,
        financialSnapshot?.payments || [],
        financialMetrics.isFinancialAuthorized
      ),
    [
      settings,
      dateAndCourtReservations,
      dateBounds,
      financialSnapshot?.payments,
      financialMetrics.isFinancialAuthorized,
    ]
  );

  const statusBreakdown = useMemo(
    () => computeBookingStatusBreakdown(dateAndCourtReservations),
    [dateAndCourtReservations]
  );

  const pendingTotalCount = useMemo(
    () => reservations.filter((r) => r.status === 'pending').length,
    [reservations]
  );

  const notifications = useMemo(() => {
    const dbMapped = (adminDbNotifications || []).map((n) => ({
      id: n.id,
      source: 'db' as const,
      category: (n.category === 'club_membership_joined'
        ? 'club_membership_joined'
        : n.category === 'club_membership_request'
          ? 'club_membership_request'
          : 'system') as
        | 'club_membership_request'
        | 'club_membership_joined'
        | 'system',
      severity: (n.severity === 'high' ? 'high' : 'info') as 'high' | 'info',
      title: n.title,
      message: n.message,
      timestamp: n.created_at,
      actionLabel: n.action_label,
      targetPath: n.target_path,
      isRead: Boolean(n.read_at),
    }));

    const localItems = buildDashboardNotifications(
      reservations,
      financialMetrics,
      activePortalRole,
      staffData?.activeFacility?.name || settings.name
    ).map((item) => ({
      ...item,
      source: 'local' as const,
      isRead: Boolean(readNotifIds[item.id]),
    }));

    return [...dbMapped, ...localItems];
  }, [
    adminDbNotifications,
    reservations,
    financialMetrics,
    activePortalRole,
    staffData?.activeFacility?.name,
    settings.name,
    readNotifIds,
  ]);

  const handleMarkSingleNotifRead = (id: string) => {
    const target = notifications.find((n) => n.id === id);
    if (target?.source === 'db') {
      void markDbNotifRead(id);
      return;
    }
    persistReadNotifs({ ...readNotifIds, [id]: true });
  };

  const handleMarkAllNotifsRead = () => {
    const allRead: Record<string, boolean> = { ...readNotifIds };
    for (const n of notifications) {
      if (n.source !== 'db') allRead[n.id] = true;
    }
    persistReadNotifs(allRead);
    if (adminDbNotifications.some((n) => !n.read_at)) {
      void markAllDbNotifsRead('admin');
    }
  };

  const showActionBanner = (msg: string) => {
    setActionFeedback(msg);
    setTimeout(() => {
      setActionFeedback((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  const handleCancelClick = async (reservationId: string) => {
    if (isDisplayingSupabase) {
      setIsCancelling(true);
      const res = await cancelStaffReservation(
        reservationId,
        'Cancelled via Partner Portal'
      );
      setIsCancelling(false);
      if (res.success) {
        showActionBanner('Reservation cancelled successfully.');
      } else {
        showActionBanner(`Cancellation failed: ${res.error || 'Permission denied'}`);
      }
    } else {
      onCancelReservation(reservationId);
    }
  };

  const handleApproveClick = async (reservationId: string, notes?: string) => {
    setIsProcessingAction(true);
    const res = await approveStaffReservation(reservationId, notes);
    setIsProcessingAction(false);
    if (res.success) {
      showActionBanner('Booking request approved and confirmed.');
    } else {
      showActionBanner(`Approval failed: ${res.error || 'Permission denied'}`);
    }
  };

  const handleDeclineClick = async (reservationId: string, reason?: string) => {
    setIsProcessingAction(true);
    const res = await declineStaffReservation(reservationId, reason);
    setIsProcessingAction(false);
    if (res.success) {
      showActionBanner('Booking request declined and hold released.');
    } else {
      showActionBanner(`Decline failed: ${res.error || 'Permission denied'}`);
    }
  };

  const handleExportCsv = () => {
    const csvContent = buildReservationsCsv(
      filteredReservations,
      financialSnapshot?.payments || [],
      financialMetrics.isFinancialAuthorized,
      settings.currency || '₱'
    );
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const slug = (settings.slug || settings.name || 'lockacourt')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-');
    const a = document.createElement('a');
    a.href = url;
    a.download = `lockacourt-${slug}-${today}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const navigateModule = (path: string) => {
    navigate(path);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const renderDateAndCourtToolbar = () => (
    <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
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
            onClick={() => setDateFilter(preset.id)}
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

      <div className="flex flex-wrap items-center gap-2">
        {dateFilter === 'custom' && (
          <div className="flex items-center gap-1.5">
            <input
              type="date"
              aria-label="Filter start date"
              value={customDate}
              onChange={(e) => setCustomDate(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-xl bg-white font-semibold cursor-pointer"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date"
              aria-label="Filter end date"
              value={customEndDate}
              onChange={(e) => setCustomEndDate(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-xl bg-white font-semibold cursor-pointer"
            />
          </div>
        )}

        <select
          aria-label="Filter by court"
          value={courtFilter}
          onChange={(e) => setCourtFilter(e.target.value)}
          className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white cursor-pointer"
        >
          <option value="all">All Courts</option>
          {settings.courts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {actionFeedback && (
        <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-xs flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-[#155DFB] shrink-0" />
          <span className="font-semibold">{actionFeedback}</span>
        </div>
      )}

      {section === 'overview' && (
        <PortalOverviewPage
          settings={settings}
          reservations={reservations}
          financialMetrics={financialMetrics}
          occupancyAnalytics={occupancyAnalytics}
          notifications={notifications}
          readNotifIds={readNotifIds}
          isProcessingAction={isProcessingAction}
          onMarkNotifRead={handleMarkSingleNotifRead}
          onApproveReservation={(id) => handleApproveClick(id)}
          onDeclineReservation={(id) => handleDeclineClick(id)}
          onNavigateModule={navigateModule}
          onNavigateToBooking={onNavigateToBooking}
        />
      )}

      {section === 'reservations' && (
        <ReservationsManagementView
          settings={settings}
          filteredReservations={filteredReservations}
          pendingTotalCount={pendingTotalCount}
          today={today}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          dateFilter={dateFilter}
          onDateFilterChange={setDateFilter}
          customDate={customDate}
          onCustomDateChange={setCustomDate}
          customEndDate={customEndDate}
          onCustomEndDateChange={setCustomEndDate}
          courtFilter={courtFilter}
          onCourtFilterChange={setCourtFilter}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          isFinancialAuthorized={financialMetrics.isFinancialAuthorized}
          isLiveFacility={isLiveFacility}
          isDemoSession={isDemoSession}
          isProcessingAction={isProcessingAction}
          isCancelling={isCancelling}
          onApproveReservation={handleApproveClick}
          onDeclineReservation={handleDeclineClick}
          onCancelReservation={handleCancelClick}
          onRestoreReservation={onRestoreReservation}
          onDeleteReservation={onDeleteReservation}
          onExportCsv={handleExportCsv}
          onNavigateToBooking={onNavigateToBooking}
          onResetDemoData={onResetDemoData}
          onClearAllData={onClearAllData}
        />
      )}

      {section === 'scan' && (
        <VenueQrScannerPage
          facilityId={staffData?.activeFacility?.id || settings.id || ''}
          facilityName={settings.name}
          isLiveFacility={isLiveFacility}
        />
      )}

      {section === 'schedule' && (
        <div className="space-y-6">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
              Court Schedule
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
              Interactive daily and weekly booking calendar across {settings.name}.
            </p>
          </div>
          <CourtScheduleCalendar
            settings={settings}
            reservations={reservations}
            isFinancialAuthorized={financialMetrics.isFinancialAuthorized}
            isProcessingAction={isProcessingAction || isCancelling}
            onApproveReservation={handleApproveClick}
            onDeclineReservation={handleDeclineClick}
            onCancelReservation={handleCancelClick}
            onNavigateToBooking={onNavigateToBooking}
          />
        </div>
      )}

      {section === 'open-play' && isOpenPlayBuildFlagEnabled() && (
        <OpenPlayStaffPage settings={settings} />
      )}

      {section === 'rebook' && isRebookEnabled() && (
        <React.Suspense
          fallback={
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-xs text-slate-500">
              Loading Rebook transfers...
            </div>
          }
        >
          <RebookManagementPage />
        </React.Suspense>
      )}

      {section === 'clubs' && isClubsEnabled() && (
        <React.Suspense
          fallback={
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-xs text-slate-500">
              Loading Clubs workspace...
            </div>
          }
        >
          <ClubsManagementPage />
        </React.Suspense>
      )}

      {section === 'notifications' && (
        <NotificationsPageView
          notifications={notifications}
          readIds={readNotifIds}
          onMarkRead={handleMarkSingleNotifRead}
          onMarkAllRead={handleMarkAllNotifsRead}
          onNavigateModule={navigateModule}
        />
      )}

      {section === 'facilities' && (
        <FacilitySettingsPage
          embeddedInPortal={true}
          settings={settings}
          onSaveSettings={onSaveSettings}
          onResetSettings={onResetSettings}
          onNavigateToBooking={onNavigateToBooking}
          onNavigateToReservations={() => navigateModule('/admin/reservations')}
        />
      )}

      {section === 'landing-page' && (
        <React.Suspense
          fallback={
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-xs text-slate-500">
              Loading Landing Page editor...
            </div>
          }
        >
          <FacilityLandingEditorPage />
        </React.Suspense>
      )}

      {section === 'equipment' && <EquipmentCatalogPage settings={settings} />}

      {section === 'customers' && (
        <CustomersPageView
          reservations={reservations}
          currency={settings.currency || '₱'}
          isFinancialAuthorized={financialMetrics.isFinancialAuthorized}
        />
      )}

      {section === 'staff' && (
        <StaffManagementPageView
          orgName={staffData?.activeOrganization?.name || demoProfile?.orgName || settings.name}
          userEmail={user?.email || demoProfile?.email || 'Partner Account'}
          activeRole={activePortalRole}
          isDemoSession={isDemoSession}
        />
      )}

      {section === 'financials' && (
        <div className="space-y-6">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
              Financial Reports
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
              Scheduled booking values separated strictly from verified captured payments and settlements.
            </p>
          </div>
          {renderDateAndCourtToolbar()}
          <FinancialIntelligenceSection
            settings={settings}
            metrics={financialMetrics}
            snapshot={financialSnapshot}
            isLoading={financialLoading}
            isDemoSession={isDemoSession}
            dateRangeLabel={dateBounds.label}
            showDetailedLedger={true}
            onRefresh={() => refreshFinancialData()}
          />
        </div>
      )}

      {section === 'analytics' && (
        <div className="space-y-6">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
              Business Analytics
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
              Court occupancy rates, peak booking hours, and reservation status mix for {settings.name}.
            </p>
          </div>
          {renderDateAndCourtToolbar()}
          <OccupancyPerformanceCharts
            settings={settings}
            overallOccupancyPercent={occupancyAnalytics.overallOccupancyPercent}
            totalBookedHours={occupancyAnalytics.totalBookedHours}
            totalCapacityHours={occupancyAnalytics.totalCapacityHours}
            hourlyDemand={occupancyAnalytics.hourlyDemand}
            courtMetrics={occupancyAnalytics.courtMetrics}
            statusBreakdown={statusBreakdown}
            isFinancialAuthorized={financialMetrics.isFinancialAuthorized}
            dateRangeLabel={dateBounds.label}
            onSelectStatusFilter={(status) => {
              setStatusFilter(status);
              navigateModule('/admin/reservations');
            }}
          />
        </div>
      )}

      {section === 'payouts' && (
        <PayoutsPageView
          settings={settings}
          metrics={financialMetrics}
          isDemoSession={isDemoSession}
        />
      )}

      {section === 'support' && <HelpSupportPageView />}
    </div>
  );
};
