import React, { useState, useMemo, useEffect } from 'react';
import {
  Calendar,
  Clock,
  Shield,
  RotateCcw,
  Plus,
  Trash2,
  Search,
  CheckCircle2,
  XCircle,
  FileSpreadsheet,
  SlidersHorizontal,
  Database,
  Building,
  AlertCircle,
  Layers,
  ChevronDown,
  Info,
  Loader2,
  RefreshCw,
  LogOut,
  ArrowRight,
  BarChart3,
  LayoutGrid,
  Wallet,
  ListChecks,
  Lock,
} from 'lucide-react';
import { FacilitySettings, Reservation } from '../types/booking';
import { formatDatePretty } from '../utils/storage';
import { getTodayStringInTimezone } from '../lib/supabaseClient';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { SupabaseStatusBanner } from './SupabaseStatusBanner';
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
import {
  NotificationCenterPanel,
  NotificationCenterTrigger,
} from './admin/NotificationCenterDrawer';

export type AdminDashboardTab =
  | 'overview'
  | 'calendar'
  | 'analytics'
  | 'financials'
  | 'reservations';

interface AdminPageProps {
  settings: FacilitySettings;
  reservations: Reservation[];
  onCancelReservation: (id: string) => void;
  onRestoreReservation: (id: string) => void;
  onDeleteReservation: (id: string) => void;
  onResetDemoData: () => void;
  onClearAllData: () => void;
  onNavigateToBooking: () => void;
  onNavigateToSettings: () => void;
  onOpenAuthModal?: () => void;
  activeTab?: AdminDashboardTab;
  onTabChange?: (tab: AdminDashboardTab) => void;
}

export const AdminPage: React.FC<AdminPageProps> = ({
  settings,
  reservations: localReservations,
  onCancelReservation,
  onRestoreReservation,
  onDeleteReservation,
  onResetDemoData,
  onClearAllData,
  onNavigateToBooking,
  onNavigateToSettings,
  onOpenAuthModal,
  activeTab: controlledActiveTab,
  onTabChange,
}) => {
  const {
    user,
    staffData,
    onboardingState,
    membershipLookupError,
    signOut,
    refreshStaffData,
    refreshFinancialData,
    financialSnapshot,
    financialLoading,
    activePortalRole,
    setDemoRolePreview,
    isUsingSupabaseData,
    isDemoSession,
    supabaseReservations,
    cancelStaffReservation,
    approveStaffReservation,
    declineStaffReservation,
    switchOrganization,
    switchFacility,
  } = useSupabaseAuth();

  const [dataSource, setDataSource] = useState<'supabase' | 'local'>('supabase');
  const [internalActiveTab, setInternalActiveTab] = useState<AdminDashboardTab>('overview');
  const activeTab = controlledActiveTab ?? internalActiveTab;
  const setActiveTab = (tab: AdminDashboardTab) => {
    setInternalActiveTab(tab);
    onTabChange?.(tab);
  };
  const [cancelFeedback, setCancelFeedback] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState<boolean>(false);

  // Requirement: Empty Supabase reservation list MUST remain an empty live result (never fall back to local demo records)
  const isDisplayingSupabase = isUsingSupabaseData && dataSource === 'supabase';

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

  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [confirmApproveId, setConfirmApproveId] = useState<string | null>(null);
  const [confirmDeclineId, setConfirmDeclineId] = useState<string | null>(null);
  const [actionNotes, setActionNotes] = useState<string>('');
  const [isProcessingAction, setIsProcessingAction] = useState<boolean>(false);

  const [notificationsOpen, setNotificationsOpen] = useState<boolean>(false);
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
    } catch {
      // ignore storage quota errors
    }
  };

  const dateBounds = useMemo(
    () => resolveDateRangeBounds(dateFilter, customDate, timeZone, customEndDate),
    [dateFilter, customDate, timeZone, customEndDate]
  );

  // Scope reservations by date & court & search first for summary analytics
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

  // Apply explicit status filter for the reservations table
  const filteredReservations = useMemo(() => {
    if (statusFilter === 'all') return dateAndCourtReservations;
    return dateAndCourtReservations.filter((item) => item.status === statusFilter);
  }, [dateAndCourtReservations, statusFilter]);

  const isFinancialAuthorized =
    activePortalRole === 'owner' || activePortalRole === 'admin';

  // Authoritative ledger-separated financial metrics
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

  // Court occupancy & performance analytics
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

  // Booking status breakdown
  const statusBreakdown = useMemo(
    () => computeBookingStatusBreakdown(dateAndCourtReservations),
    [dateAndCourtReservations]
  );

  const pendingTotalCount = useMemo(
    () => reservations.filter((r) => r.status === 'pending').length,
    [reservations]
  );

  const activeBookingsInView = useMemo(
    () =>
      dateAndCourtReservations.filter(
        (r) => r.status === 'confirmed' || r.status === 'completed'
      ).length,
    [dateAndCourtReservations]
  );

  const notifications = useMemo(
    () =>
      buildDashboardNotifications(
        reservations,
        financialMetrics,
        activePortalRole,
        staffData?.activeFacility?.name || settings.name
      ),
    [reservations, financialMetrics, activePortalRole, staffData?.activeFacility?.name, settings.name]
  );

  const unreadNotificationCount = useMemo(
    () => notifications.filter((n) => !readNotifIds[n.id]).length,
    [notifications, readNotifIds]
  );

  const handleCancelClick = async (reservationId: string) => {
    if (isDisplayingSupabase) {
      setIsCancelling(true);
      setCancelFeedback(null);
      const res = await cancelStaffReservation(
        reservationId,
        'Cancelled via Management Portal'
      );
      setIsCancelling(false);
      setConfirmCancelId(null);
      if (res.success) {
        setCancelFeedback('Reservation cancelled successfully.');
        setTimeout(() => setCancelFeedback(null), 3500);
      } else {
        setCancelFeedback(`Cancellation failed: ${res.error || 'Permission denied'}`);
        setTimeout(() => setCancelFeedback(null), 4500);
      }
    } else {
      onCancelReservation(reservationId);
      setConfirmCancelId(null);
    }
  };

  const handleApproveClick = async (reservationId: string, notes?: string) => {
    setIsProcessingAction(true);
    setCancelFeedback(null);
    const res = await approveStaffReservation(
      reservationId,
      notes !== undefined ? notes : actionNotes.trim() || undefined
    );
    setIsProcessingAction(false);
    setConfirmApproveId(null);
    setActionNotes('');
    if (res.success) {
      setCancelFeedback('Booking request approved and confirmed successfully!');
      setTimeout(() => setCancelFeedback(null), 3500);
    } else {
      setCancelFeedback(`Approval failed: ${res.error || 'Permission denied'}`);
      setTimeout(() => setCancelFeedback(null), 4500);
    }
  };

  const handleDeclineClick = async (reservationId: string, reason?: string) => {
    setIsProcessingAction(true);
    setCancelFeedback(null);
    const res = await declineStaffReservation(
      reservationId,
      reason !== undefined ? reason : actionNotes.trim() || undefined
    );
    setIsProcessingAction(false);
    setConfirmDeclineId(null);
    setActionNotes('');
    if (res.success) {
      setCancelFeedback('Booking request declined. Court slot hold released.');
      setTimeout(() => setCancelFeedback(null), 3500);
    } else {
      setCancelFeedback(`Decline failed: ${res.error || 'Permission denied'}`);
      setTimeout(() => setCancelFeedback(null), 4500);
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

  const formatMoney = (amount: number) =>
    `${settings.currency || '₱'}${amount.toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  return (
    <div className="bg-[#F5F7FA] min-h-[calc(100vh-64px)] py-8 sm:py-10">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        {/* Supabase Status Banner */}
        <SupabaseStatusBanner onOpenAuthModal={onOpenAuthModal} />

        {/* Loading State during Membership Lookup */}
        {user && onboardingState === 'loading' && (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 sm:p-12 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-[#155DFB] flex items-center justify-center mx-auto">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#051332]">
                Verifying Organization Membership
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Checking organization access and roles for{' '}
                <strong className="text-[#051332]">{user.email}</strong>...
              </p>
            </div>
          </div>
        )}

        {/* Error State if Membership Lookup Failed */}
        {user && onboardingState === 'error' && (
          <div className="bg-white rounded-2xl border border-red-200 p-6 sm:p-8 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-red-900">Membership Lookup Failed</h3>
                <p className="text-xs text-red-700 leading-relaxed">
                  {membershipLookupError ||
                    'An unexpected error occurred while communicating with the database.'}
                </p>
                <p className="text-[11px] text-slate-500">
                  Please verify your network connection or try refreshing your credentials.
                </p>
              </div>
            </div>
            <div className="pt-3 border-t border-red-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => signOut()}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
              >
                Sign Out
              </button>
              <button
                type="button"
                onClick={() => refreshStaffData()}
                className="px-3.5 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Verification</span>
              </button>
            </div>
          </div>
        )}

        {/* Organization Setup Required Placeholder */}
        {user && onboardingState === 'needs_onboarding' && (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-10 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 pb-6 border-b border-slate-100">
              <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0">
                <Building className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] uppercase font-extrabold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800">
                    Authenticated Owner Account
                  </span>
                  <span className="text-xs text-slate-400 font-mono">
                    ID: {user.id.slice(0, 8)}...
                  </span>
                </div>
                <h2 className="text-xl font-extrabold text-[#051332] tracking-tight">
                  Organization Setup Required
                </h2>
                <p className="text-xs text-slate-600">
                  Signed in as <strong className="text-[#051332]">{user.email}</strong>
                </p>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200 space-y-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#051332]">
                <Info className="w-4 h-4 text-[#155DFB] shrink-0" />
                <span>Welcome to LockACourt!</span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Your owner account has been registered and verified. However, you do not have an active
                sports organization or facility associated with your account yet.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={() => onNavigateToBooking()}
                className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer"
              >
                <span>View Public Booking Directory</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-500" />
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => refreshStaffData()}
                  className="px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Check Status</span>
                </button>
                <button
                  type="button"
                  onClick={() => signOut()}
                  className="px-3.5 py-2.5 rounded-xl bg-[#051332] hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Ready Dashboard View */}
        {(!user || onboardingState === 'ready') && (
          <>
            {/* Multi-Tenant Organization & Facility Switcher */}
            {staffData && (
              <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-4">
                    {/* Organization Selector */}
                    <div>
                      <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Organization
                      </span>
                      {staffData.userOrganizations.length > 1 ? (
                        <div className="relative inline-block">
                          <select
                            aria-label="Switch organization"
                            value={staffData.activeOrganization?.id || ''}
                            onChange={(e) => switchOrganization(e.target.value)}
                            className="appearance-none bg-[#F5F7FA] border border-slate-200 rounded-xl px-3 py-1.5 pr-8 text-xs font-bold text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
                          >
                            {staffData.userOrganizations.map((uo) => (
                              <option key={uo.organization.id} value={uo.organization.id}>
                                {uo.organization.name} ({uo.role})
                              </option>
                            ))}
                          </select>
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-extrabold text-[#051332]">
                            {staffData.activeOrganization?.name || 'Authorized Organization'}
                          </span>
                          <span className="text-[11px] uppercase font-bold px-2 py-0.5 rounded-md bg-blue-50 text-[#155DFB] border border-blue-200">
                            {staffData.activeRole}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="hidden sm:block h-8 w-px bg-slate-200" />

                    {/* Facility Selector */}
                    <div>
                      <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Active Facility
                      </span>
                      {staffData.availableFacilities.length > 1 ? (
                        <div className="relative inline-block">
                          <select
                            aria-label="Switch facility"
                            data-testid="facility-switcher"
                            value={staffData.activeFacility?.id || ''}
                            onChange={(e) => switchFacility(e.target.value)}
                            className="appearance-none bg-[#F5F7FA] border border-slate-200 rounded-xl px-3 py-1.5 pr-8 text-xs font-bold text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
                          >
                            {staffData.availableFacilities.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name} ({f.slug})
                              </option>
                            ))}
                          </select>
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <Building className="w-4 h-4 text-slate-400" />
                          <span className="text-sm font-bold text-slate-800">
                            {staffData.activeFacility?.name || 'Facility'}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Role Scope Indicator */}
                  <div className="text-xs text-slate-600 bg-[#F5F7FA] px-3 py-1.5 rounded-xl border border-slate-200 flex items-center gap-2 self-start md:self-auto">
                    <Shield className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>
                      Tenant Isolation Active &bull;{' '}
                      <strong className="text-[#051332] uppercase">{staffData.activeRole}</strong> Scope
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Preview-Only Role Privacy Switcher + Data Source Bar */}
            {(isUsingSupabaseData || isDemoSession) && (
              <div className="bg-white rounded-xl border border-slate-200 p-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-slate-600 px-2">View Source:</span>
                  <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-[#F5F7FA] text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setDataSource('supabase')}
                      className={`px-3 py-1 rounded-md transition-all cursor-pointer flex items-center gap-1.5 ${
                        isDisplayingSupabase
                          ? 'bg-[#051332] text-white font-bold'
                          : 'text-slate-600 hover:text-[#051332]'
                      }`}
                    >
                      <Database className="w-3.5 h-3.5" />
                      <span>
                        {isDemoSession
                          ? `Preview Venue (${supabaseReservations.length})`
                          : `Live Facility (${supabaseReservations.length})`}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDataSource('local')}
                      className={`px-3 py-1 rounded-md transition-all cursor-pointer flex items-center gap-1.5 ${
                        !isDisplayingSupabase
                          ? 'bg-[#155DFB] text-white font-bold'
                          : 'text-slate-600 hover:text-[#051332]'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Local Browser ({localReservations.length})</span>
                    </button>
                  </div>
                </div>

                {/* In Preview Session ONLY (no live Supabase user), allow testing Owner vs Staff privacy UI */}
                {isDemoSession && !user && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold text-slate-500">
                      Preview Role:
                    </span>
                    <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-[#F5F7FA] text-xs font-semibold">
                      <button
                        type="button"
                        data-testid="preview-role-owner-btn"
                        onClick={() => setDemoRolePreview('owner')}
                        className={`px-2.5 py-1 rounded-md cursor-pointer ${
                          activePortalRole === 'owner'
                            ? 'bg-white text-[#051332] font-bold shadow-xs'
                            : 'text-slate-600 hover:text-[#051332]'
                        }`}
                      >
                        Owner
                      </button>
                      <button
                        type="button"
                        data-testid="preview-role-staff-btn"
                        onClick={() => setDemoRolePreview('staff')}
                        className={`px-2.5 py-1 rounded-md cursor-pointer ${
                          activePortalRole === 'staff'
                            ? 'bg-white text-[#051332] font-bold shadow-xs'
                            : 'text-slate-600 hover:text-[#051332]'
                        }`}
                      >
                        Staff (Masked Finance)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Action Feedback Notification */}
            {cancelFeedback && (
              <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-xs flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-[#155DFB] shrink-0" />
                <span className="font-semibold">{cancelFeedback}</span>
              </div>
            )}

            {/* Header */}
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[#155DFB]">
                  {isFinancialAuthorized
                    ? 'Owner Business Dashboard & Intelligence Center'
                    : 'Staff Operations & Scheduling Console'}
                </p>
                <h1 className="text-2xl sm:text-3xl font-extrabold text-[#051332] tracking-tight mt-0.5">
                  {settings.name}
                </h1>
                <p className="text-slate-600 text-xs sm:text-sm mt-1">
                  All standard dashboard &amp; analytics tools included &bull; 5% commission applies strictly to verified paid bookings.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <NotificationCenterTrigger
                  unreadCount={unreadNotificationCount}
                  isOpen={notificationsOpen}
                  onClick={() => setNotificationsOpen((v) => !v)}
                />

                <button
                  type="button"
                  data-testid="export-csv-btn"
                  onClick={handleExportCsv}
                  className="px-3.5 py-2 bg-white hover:bg-slate-50 text-[#051332] border border-slate-200 rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Export CSV</span>
                </button>

                <button
                  type="button"
                  onClick={onNavigateToBooking}
                  className="px-4 py-2 bg-[#155DFB] hover:bg-[#104ad6] text-white rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>New Reservation</span>
                </button>

                <button
                  type="button"
                  onClick={onNavigateToSettings}
                  className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                  <span>Facility Settings</span>
                </button>

                {!isDisplayingSupabase && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onResetDemoData}
                      title="Reset sample demo bookings"
                      className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
                      <span className="hidden sm:inline">Reset Demo</span>
                    </button>
                    <button
                      type="button"
                      onClick={onClearAllData}
                      title="Clear all local demo bookings"
                      className="px-3 py-2 bg-white hover:bg-red-50 text-red-600 border border-slate-200 hover:border-red-200 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-red-500" />
                      <span className="hidden sm:inline">Clear Demo</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Expandable Notification Center Panel */}
            <NotificationCenterPanel
              isOpen={notificationsOpen}
              onToggle={() => setNotificationsOpen((v) => !v)}
              onClose={() => setNotificationsOpen(false)}
              notifications={notifications}
              readIds={readNotifIds}
              onMarkRead={(id) => persistReadNotifs({ ...readNotifIds, [id]: true })}
              onMarkAllRead={() => {
                const allRead: Record<string, boolean> = { ...readNotifIds };
                for (const n of notifications) allRead[n.id] = true;
                persistReadNotifs(allRead);
              }}
              onNavigateTab={(tab) => setActiveTab(tab)}
            />

            {/* Global Workspace Filters & View Tabs */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
              {/* Sub-Navigation Tabs */}
              <div
                role="tablist"
                aria-label="Dashboard sections"
                className="flex flex-wrap items-center gap-1.5 pb-3 border-b border-slate-100"
              >
                {[
                  { id: 'overview' as const, label: 'Executive Overview', icon: LayoutGrid },
                  { id: 'calendar' as const, label: 'Schedule Calendar', icon: Calendar },
                  { id: 'analytics' as const, label: 'Occupancy & Courts', icon: BarChart3 },
                  {
                    id: 'financials' as const,
                    label: isFinancialAuthorized ? 'Financial Intelligence' : 'Financial Access',
                    icon: isFinancialAuthorized ? Wallet : Lock,
                  },
                  {
                    id: 'reservations' as const,
                    label: `Reservations (${filteredReservations.length})`,
                    icon: ListChecks,
                  },
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`dashboard-tab-${tab.id}`}
                      onClick={() => setActiveTab(tab.id)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#051332] text-white'
                          : 'bg-[#F5F7FA] text-slate-600 hover:text-[#051332] hover:bg-slate-200/60'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Filter Controls */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Search customer, ref #, court, phone..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl focus:ring-2 focus:ring-[#155DFB] focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Date Presets */}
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

                  {dateFilter === 'custom' && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="date"
                        aria-label="Filter start date"
                        value={customDate}
                        onChange={(e) => setCustomDate(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB] font-semibold cursor-pointer"
                      />
                      <span className="text-xs text-slate-400">to</span>
                      <input
                        type="date"
                        aria-label="Filter end date"
                        value={customEndDate}
                        onChange={(e) => setCustomEndDate(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB] font-semibold cursor-pointer"
                      />
                    </div>
                  )}

                  {/* Court Dropdown */}
                  <select
                    aria-label="Filter by court"
                    value={courtFilter}
                    onChange={(e) => setCourtFilter(e.target.value)}
                    className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
                  >
                    <option value="all">All Courts</option>
                    {settings.courts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>

                  {/* Status Dropdown */}
                  <select
                    aria-label="Filter by status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB] cursor-pointer"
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

            {/* Executive KPI Strip (Always visible in Overview & Financials/Analytics) */}
            {activeTab !== 'calendar' && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white p-5 rounded-2xl border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                    Active Bookings ({dateBounds.label})
                  </span>
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-black text-[#051332] font-mono tabular-nums">
                      {activeBookingsInView}
                    </span>
                    <span className="text-xs text-slate-500 font-medium tabular-nums">
                      {pendingTotalCount > 0 ? `+ ${pendingTotalCount} pending` : 'confirmed'}
                    </span>
                  </div>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                    Court Occupancy
                  </span>
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-black text-[#155DFB] font-mono tabular-nums">
                      {occupancyAnalytics.overallOccupancyPercent}%
                    </span>
                    <span className="text-xs text-slate-500 font-mono tabular-nums">
                      {occupancyAnalytics.totalBookedHours}h booked
                    </span>
                  </div>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                    Confirmed Schedule Value
                  </span>
                  {financialMetrics.isFinancialAuthorized ? (
                    <div>
                      <span className="text-2xl font-black text-[#051332] font-mono tabular-nums block">
                        {formatMoney(financialMetrics.confirmedBookingValue)}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Face value (not cash settled)
                      </span>
                    </div>
                  ) : (
                    <span className="text-sm font-bold text-slate-500 inline-flex items-center gap-1 mt-1">
                      <Lock className="w-3.5 h-3.5" /> Owner/Admin only
                    </span>
                  )}
                </div>

                <div className="bg-white p-5 rounded-2xl border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                    Verified Paid Revenue
                  </span>
                  {financialMetrics.isFinancialAuthorized ? (
                    <div>
                      <span
                        data-testid="kpi-verified-paid"
                        className="text-2xl font-black text-emerald-700 font-mono tabular-nums block"
                      >
                        {formatMoney(financialMetrics.verifiedPaidRevenue)}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {financialMetrics.capturedPaymentsCount > 0
                          ? `Net entitlement ${formatMoney(financialMetrics.ownerEntitlement)}`
                          : 'Ledger-captured payments'}
                      </span>
                    </div>
                  ) : (
                    <span className="text-sm font-bold text-slate-500 inline-flex items-center gap-1 mt-1">
                      <Lock className="w-3.5 h-3.5" /> Owner/Admin only
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* TAB CONTENT: FINANCIAL INTELLIGENCE */}
            {(activeTab === 'overview' || activeTab === 'financials') && (
              <FinancialIntelligenceSection
                settings={settings}
                metrics={financialMetrics}
                snapshot={financialSnapshot}
                isLoading={financialLoading}
                isDemoSession={isDemoSession}
                dateRangeLabel={dateBounds.label}
                showDetailedLedger={activeTab === 'financials'}
                onRefresh={() => refreshFinancialData()}
              />
            )}

            {/* TAB CONTENT: INTERACTIVE COURT SCHEDULING CALENDAR */}
            {activeTab === 'calendar' && (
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
            )}

            {/* TAB CONTENT: OCCUPANCY & COURT PERFORMANCE ANALYTICS */}
            {(activeTab === 'overview' || activeTab === 'analytics') && (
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
                  setActiveTab('reservations');
                }}
              />
            )}

            {/* TAB CONTENT: RESERVATIONS TABLE */}
            {(activeTab === 'overview' || activeTab === 'reservations') && (
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold text-[#051332]">
                      {isDisplayingSupabase
                        ? isDemoSession
                          ? 'Preview Facility Reservations'
                          : 'Live Facility Reservations'
                        : 'Local Browser Reservations'}
                    </h2>
                    <span className="text-xs font-bold bg-slate-100 text-slate-700 px-2.5 py-0.5 rounded-md font-mono">
                      {filteredReservations.length}
                    </span>
                  </div>

                  {isDisplayingSupabase && !isDemoSession && (
                    <span className="text-[11px] font-semibold text-[#155DFB] bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-200">
                      Server-verified approval &amp; cancellation enabled
                    </span>
                  )}
                </div>

                {filteredReservations.length === 0 ? (
                  <div className="p-14 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 mx-auto flex items-center justify-center mb-3">
                      <Calendar className="w-6 h-6" />
                    </div>
                    <h3 className="text-base font-bold text-[#051332] mb-1">
                      {isDisplayingSupabase && !isDemoSession
                        ? 'No Live Reservations Found'
                        : 'No Reservations Match Current Filters'}
                    </h3>
                    <p className="text-xs text-slate-500 max-w-md mx-auto mb-5">
                      {isDisplayingSupabase && !isDemoSession ? (
                        <>
                          There are currently 0 live reservations matching this view for{' '}
                          <strong>{staffData?.activeFacility?.name || settings.name}</strong>.
                        </>
                      ) : (
                        <>Try switching your date range or clearing status filters.</>
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={onNavigateToBooking}
                      className="px-5 py-2.5 bg-[#155DFB] hover:bg-[#104ad6] text-white rounded-xl text-xs font-bold transition-colors cursor-pointer"
                    >
                      Create New Reservation
                    </button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs text-slate-600">
                      <thead className="bg-[#F5F7FA] text-slate-500 uppercase tracking-wider font-bold border-b border-slate-200 text-[10px]">
                        <tr>
                          <th className="px-3 py-3">Reference</th>
                          <th className="px-3 py-3">Customer</th>
                          <th className="px-3 py-3">Court</th>
                          <th className="px-3 py-3">Date</th>
                          <th className="px-3 py-3">Time Slot</th>
                          {financialMetrics.isFinancialAuthorized && (
                            <th className="px-3 py-3">Scheduled Rate</th>
                          )}
                          <th className="px-3 py-3">Status</th>
                          <th className="px-3 py-3 text-right">Actions</th>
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
                              <td className="px-3 py-3.5 whitespace-nowrap">
                                <span className="font-mono font-bold text-[#155DFB] bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                                  {item.referenceCode}
                                </span>
                              </td>

                              <td className="px-3 py-3.5 whitespace-nowrap">
                                <div className="flex items-center gap-2">
                                  <div className="w-6 h-6 rounded-full bg-slate-200 text-slate-700 font-bold flex items-center justify-center text-[10px] shrink-0">
                                    {item.customerName.charAt(0).toUpperCase()}
                                  </div>
                                  <div>
                                    <div className="font-bold text-[#051332]">
                                      {item.customerName}
                                    </div>
                                    {item.customerPhone && (
                                      <div className="text-[10px] text-slate-500 font-mono">
                                        {item.customerPhone}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>

                              <td className="px-3 py-3.5 whitespace-nowrap">
                                <span className="font-semibold text-slate-800">
                                  {item.courtName}
                                </span>
                              </td>

                              <td className="px-3 py-3.5 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span>{formatDatePretty(item.date)}</span>
                                  {isTodayRow && (
                                    <span className="text-[10px] font-bold bg-blue-100 text-[#155DFB] px-1.5 py-0.5 rounded">
                                      Today
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td className="px-3 py-3.5 whitespace-nowrap">
                                <div className="flex items-center gap-1 text-slate-800">
                                  <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                  <span>{item.timeSlotLabel}</span>
                                </div>
                              </td>

                              {financialMetrics.isFinancialAuthorized && (
                                <td className="px-3 py-3.5 whitespace-nowrap font-bold text-[#051332] font-mono tabular-nums">
                                  {settings.currency}
                                  {item.price}
                                </td>
                              )}

                              <td className="px-3 py-3.5 whitespace-nowrap">
                                {item.status === 'confirmed' && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                    Confirmed
                                  </span>
                                )}
                                {item.status === 'completed' && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#155DFB] bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
                                    <CheckCircle2 className="w-3 h-3 text-[#155DFB]" />
                                    Completed
                                  </span>
                                )}
                                {item.status === 'pending' && (
                                  <div className="space-y-0.5">
                                    <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-amber-800 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-300">
                                      <Clock className="w-3 h-3 text-amber-600" />
                                      Pending Approval
                                    </span>
                                    {item.holdExpiresAt && (
                                      <div className="text-[10px] text-amber-700 font-mono">
                                        Hold until{' '}
                                        {new Date(item.holdExpiresAt).toLocaleTimeString([], {
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}
                                      </div>
                                    )}
                                  </div>
                                )}
                                {item.status === 'declined' && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-700 bg-red-50 px-2 py-0.5 rounded-md border border-red-200">
                                    <XCircle className="w-3 h-3 text-red-500" />
                                    Declined
                                  </span>
                                )}
                                {item.status === 'expired' && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                                    <Clock className="w-3 h-3 text-slate-400" />
                                    Hold Expired
                                  </span>
                                )}
                                {item.status === 'cancelled' && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                                    <XCircle className="w-3 h-3 text-slate-400" />
                                    Cancelled
                                  </span>
                                )}
                              </td>

                              <td className="px-3 py-3.5 whitespace-nowrap text-right">
                                <div className="flex items-center justify-end gap-1.5">
                                  {item.status === 'pending' && (
                                    <div className="inline-flex items-center gap-1.5">
                                      {confirmApproveId === item.id ? (
                                        <div className="inline-flex items-center gap-1 bg-emerald-50 p-1 rounded-lg border border-emerald-300">
                                          <input
                                            type="text"
                                            placeholder="Notes..."
                                            value={actionNotes}
                                            onChange={(e) => setActionNotes(e.target.value)}
                                            className="px-2 py-0.5 text-[10px] bg-white border border-emerald-200 rounded w-24 focus:outline-none"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => handleApproveClick(item.id)}
                                            disabled={isProcessingAction}
                                            className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                          >
                                            {isProcessingAction ? '...' : 'Confirm'}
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
                                            className="px-2 py-0.5 text-[10px] bg-white border border-red-200 rounded w-24 focus:outline-none"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => handleDeclineClick(item.id)}
                                            disabled={isProcessingAction}
                                            className="px-2 py-0.5 bg-red-600 hover:bg-red-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                          >
                                            {isProcessingAction ? '...' : 'Decline'}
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
                                            className="px-2.5 py-1 text-[11px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors cursor-pointer border border-emerald-300"
                                          >
                                            Approve
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setConfirmDeclineId(item.id);
                                              setConfirmApproveId(null);
                                            }}
                                            className="px-2.5 py-1 text-[11px] font-bold text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors cursor-pointer border border-red-200"
                                          >
                                            Decline
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  )}

                                  {item.status === 'confirmed' &&
                                    (confirmCancelId === item.id ? (
                                      <div className="inline-flex items-center gap-1 bg-red-50 p-1 rounded-lg border border-red-200">
                                        <span className="text-[11px] text-red-700 font-semibold px-1">
                                          Cancel?
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => handleCancelClick(item.id)}
                                          disabled={isCancelling}
                                          className="px-2 py-0.5 bg-red-600 hover:bg-red-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                        >
                                          {isCancelling ? '...' : 'Yes'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmCancelId(null)}
                                          className="px-2 py-0.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded text-[10px] font-semibold cursor-pointer"
                                        >
                                          No
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmCancelId(item.id)}
                                        className="px-2.5 py-1 text-[11px] font-bold text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors cursor-pointer border border-red-200/50"
                                      >
                                        Cancel Reservation
                                      </button>
                                    ))}

                                  {(item.status === 'declined' || item.status === 'expired') && (
                                    <span className="px-2 py-1 text-[10px] font-semibold text-slate-400 bg-slate-100 rounded-lg border border-slate-200/60">
                                      Slot Released
                                    </span>
                                  )}

                                  {item.status === 'cancelled' &&
                                    (isDisplayingSupabase ? (
                                      <span className="px-2 py-1 text-[10px] font-semibold text-slate-400 bg-slate-100 rounded-lg cursor-not-allowed border border-slate-200/60">
                                        Cancelled
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => onRestoreReservation(item.id)}
                                        className="px-2.5 py-1 text-[11px] font-semibold text-[#155DFB] hover:text-[#104ad6] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer"
                                      >
                                        Reopen Slot
                                      </button>
                                    ))}

                                  {!isDisplayingSupabase && (
                                    <button
                                      type="button"
                                      onClick={() => onDeleteReservation(item.id)}
                                      title="Delete from local demo storage"
                                      className="p-1 text-slate-500 hover:text-red-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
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
            )}
          </>
        )}
      </div>
    </div>
  );
};
