import React, { useMemo, useState } from 'react';
import {
  Bell,
  CheckCheck,
  Clock,
  CheckCircle2,
  XCircle,
  Wallet,
  Shield,
  ArrowRight,
  Lock,
  Users,
  Search,
  UserCheck,
  HelpCircle,
  Info,
  Mail,
  Award,
} from 'lucide-react';
import { FacilitySettings, Reservation } from '../../types/booking';
import {
  DashboardNotificationItem,
  FinancialBreakdownMetrics,
} from '../../lib/dashboardAnalytics';
import { formatDatePretty } from '../../utils/storage';

// -----------------------------------------------------------------------------
// 1. Notifications Page View
// -----------------------------------------------------------------------------
export const NotificationsPageView: React.FC<{
  notifications: DashboardNotificationItem[];
  readIds: Record<string, boolean>;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onNavigateModule: (path: string) => void;
}> = ({ notifications, readIds, onMarkRead, onMarkAllRead, onNavigateModule }) => {
  const unreadCount = notifications.filter((n) => !(n.isRead || readIds[n.id])).length;

  const targetToRoute = (item: DashboardNotificationItem) => {
    if (item.targetPath) return item.targetPath;
    if (item.targetTab === 'calendar') return '/admin/schedule';
    if (item.targetTab === 'analytics') return '/admin/analytics';
    if (item.targetTab === 'financials') return '/admin/financials';
    if (item.targetTab === 'reservations') return '/admin/reservations';
    return '/admin';
  };

  const getIcon = (category: DashboardNotificationItem['category']) => {
    if (category === 'club_membership_request' || category === 'club_membership_joined') return Award;
    if (category === 'action_required') return Clock;
    if (category === 'booking') return CheckCircle2;
    if (category === 'cancellation') return XCircle;
    if (category === 'finance') return Wallet;
    return Shield;
  };

  return (
    <div className="space-y-6" data-testid="notifications-page">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Notifications
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Actionable reservation alerts, hold expirations, and facility updates ({unreadCount} unread).
          </p>
        </div>

        {unreadCount > 0 && (
          <button
            type="button"
            onClick={onMarkAllRead}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
          >
            <CheckCheck className="w-4 h-4 text-[#155DFB]" />
            <span>Mark all read</span>
          </button>
        )}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {notifications.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Bell className="w-6 h-6 text-slate-400 mx-auto" />
            <p className="text-sm font-bold text-[#051332]">You&apos;re all caught up</p>
            <p className="text-xs text-slate-500">No facility notifications are pending review.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {notifications.map((item) => {
              const Icon = getIcon(item.category);
              const isRead = Boolean(item.isRead || readIds[item.id]);
              const hasTarget = Boolean(item.targetPath || item.targetTab);
              return (
                <div
                  key={item.id}
                  data-testid={`admin-notification-${item.id}`}
                  className={`p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                    isRead ? 'bg-white' : 'bg-blue-50/30'
                  }`}
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        item.severity === 'high'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-[#F5F7FA] text-[#155DFB]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-[#051332]">{item.title}</span>
                        {!isRead && (
                          <span className="w-2 h-2 rounded-full bg-[#155DFB] shrink-0" />
                        )}
                      </div>
                      <p className="text-xs text-slate-600">{item.message}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!isRead && (
                      <button
                        type="button"
                        onClick={() => onMarkRead(item.id)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        Mark read
                      </button>
                    )}
                    {hasTarget && (
                      <button
                        type="button"
                        onClick={() => {
                          onMarkRead(item.id);
                          onNavigateModule(targetToRoute(item));
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>{item.actionLabel || 'Open'}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

// -----------------------------------------------------------------------------
// 2. Payouts Page View (Honest Settlement Summary)
// -----------------------------------------------------------------------------
export const PayoutsPageView: React.FC<{
  settings: FacilitySettings;
  metrics: FinancialBreakdownMetrics;
  isDemoSession: boolean;
}> = ({ settings, metrics, isDemoSession }) => {
  const currency = settings.currency || '₱';
  const formatMoney = (val: number) =>
    `${currency}${val.toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  return (
    <div className="space-y-6" data-testid="payouts-page">
      <div>
        <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
          Payouts
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
          Settlement balances and disbursement status for {settings.name}.
        </p>
      </div>

      {!metrics.isFinancialAuthorized ? (
        <div
          data-testid="staff-financial-privacy-notice"
          className="bg-white rounded-xl border border-slate-200 p-6 sm:p-8 flex items-start gap-4"
        >
          <div className="w-10 h-10 rounded-xl bg-[#F5F7FA] border border-slate-200 flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5 text-slate-600" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-extrabold text-[#051332]">
              Owner or Administrator Access Required
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
              Payout accounts, settlement clearing balances, and commission disbursements are visible solely to authorized organization owners and administrators.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="rounded-xl bg-amber-50/70 border border-amber-200 p-4 flex items-start gap-3">
            <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-950 space-y-1">
              <p className="font-bold">
                {isDemoSession ? 'Preview Settlement Summary · ' : ''}Payout Disbursements Pending Merchant Onboarding
              </p>
              <p className="leading-relaxed">
                LockACourt charges a 5% platform commission strictly on verified paid bookings with zero monthly or setup fees. Applicable third-party payment processing fees, payout fees, and taxes are separate and excluded. Online payout transfers will activate once merchant bank settlement is enabled for your organization.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Pending Settlement / Clearing
              </span>
              <span className="text-2xl font-black font-mono tabular-nums text-[#051332] block">
                {formatMoney(metrics.unsettledClearing + metrics.pendingSettlement)}
              </span>
              <span className="text-xs text-slate-500 block">
                Awaiting clearing window completion
              </span>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Available Payout Balance
              </span>
              <span className="text-2xl font-black font-mono tabular-nums text-[#155DFB] block">
                {formatMoney(metrics.availablePayoutBalance)}
              </span>
              <span className="text-xs text-slate-500 block">
                Cleared owner entitlement ready upon activation
              </span>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Completed Payouts
              </span>
              <span className="text-2xl font-black font-mono tabular-nums text-emerald-700 block">
                {formatMoney(metrics.completedPayouts)}
              </span>
              <span className="text-xs text-slate-500 block">
                Total disbursed to verified merchant account
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

// -----------------------------------------------------------------------------
// 3. Customers Directory (Read-Only Derived from Facility Reservations)
// -----------------------------------------------------------------------------
export const CustomersPageView: React.FC<{
  reservations: Reservation[];
  currency: string;
  isFinancialAuthorized: boolean;
}> = ({ reservations, currency, isFinancialAuthorized }) => {
  const [query, setQuery] = useState('');

  const customers = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        phone: string;
        totalBookings: number;
        confirmedCount: number;
        lastDate: string;
        scheduledTotal: number;
      }
    >();

    for (const r of reservations) {
      const key = `${r.customerName.trim().toLowerCase()}__${(r.customerPhone || '').trim()}`;
      const existing = map.get(key);
      const isConfirmed = r.status === 'confirmed' || r.status === 'completed';
      if (!existing) {
        map.set(key, {
          key,
          name: r.customerName,
          phone: r.customerPhone || '—',
          totalBookings: 1,
          confirmedCount: isConfirmed ? 1 : 0,
          lastDate: r.date,
          scheduledTotal: isConfirmed ? Number(r.price) : 0,
        });
      } else {
        existing.totalBookings += 1;
        if (isConfirmed) {
          existing.confirmedCount += 1;
          existing.scheduledTotal += Number(r.price);
        }
        if (r.date > existing.lastDate) existing.lastDate = r.date;
      }
    }

    return Array.from(map.values())
      .filter((c) =>
        query.trim()
          ? c.name.toLowerCase().includes(query.toLowerCase()) ||
            c.phone.toLowerCase().includes(query.toLowerCase())
          : true
      )
      .sort((a, b) => b.lastDate.localeCompare(a.lastDate));
  }, [reservations, query]);

  return (
    <div className="space-y-6" data-testid="customers-page">
      <div>
        <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
          Customers
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
          Player reservation directory compiled from bookings recorded at this venue.
        </p>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter players by name or phone..."
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
          />
        </div>
        <span className="text-xs text-slate-500">
          {customers.length} player profile(s) from facility reservations
        </span>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {customers.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Users className="w-6 h-6 text-slate-400 mx-auto" />
            <p className="text-sm font-bold text-[#051332]">No player records yet</p>
            <p className="text-xs text-slate-500">
              Player summaries populate automatically from confirmed and pending court reservations.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-[#F5F7FA] text-slate-500 uppercase tracking-wider font-bold border-b border-slate-200 text-[10px]">
                <tr>
                  <th className="px-4 py-3">Player Name</th>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3 text-right">Bookings</th>
                  <th className="px-4 py-3 text-right">Confirmed / Done</th>
                  <th className="px-4 py-3">Most Recent Date</th>
                  {isFinancialAuthorized && <th className="px-4 py-3 text-right">Booking Value</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customers.map((c) => (
                  <tr key={c.key} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3.5 font-bold text-[#051332]">{c.name}</td>
                    <td className="px-4 py-3.5 font-mono text-slate-600">{c.phone}</td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums">{c.totalBookings}</td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums font-bold text-emerald-700">
                      {c.confirmedCount}
                    </td>
                    <td className="px-4 py-3.5">{formatDatePretty(c.lastDate)}</td>
                    {isFinancialAuthorized && (
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums font-bold text-[#051332]">
                        {currency}
                        {c.scheduledTotal.toLocaleString()}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

// -----------------------------------------------------------------------------
// 4. Staff Management View (Accurate Role Matrix & Scope Notice)
// -----------------------------------------------------------------------------
export const StaffManagementPageView: React.FC<{
  orgName: string;
  userEmail: string;
  activeRole: 'owner' | 'admin' | 'staff';
  isDemoSession: boolean;
}> = ({ orgName, userEmail, activeRole, isDemoSession }) => {
  const roleCapabilities = [
    { area: 'Reservations & Booking Approvals', owner: 'Full Access', staff: 'Approve / Decline / Cancel' },
    { area: 'Court Schedule Calendar', owner: 'Full Access', staff: 'Full Operational Access' },
    { area: 'Equipment & Rentals Catalog', owner: 'Add, Edit & Adjust Stock', staff: 'Read-Only View' },
    { area: 'Inventory Audit Trail', owner: 'Full History Access', staff: 'Restricted' },
    { area: 'Financial Reports & Payouts', owner: 'Full Ledger Access', staff: 'Restricted (Masked)' },
  ];

  return (
    <div className="space-y-6" data-testid="staff-management-page">
      <div>
        <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
          Staff Management
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
          Role permissions and team access governance for {orgName}.
        </p>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#051332] text-white flex items-center justify-center shrink-0">
            <UserCheck className="w-5 h-5 text-[#38BDF8]" />
          </div>
          <div>
            <span className="text-sm font-extrabold text-[#051332] block">{userEmail}</span>
            <span className="text-xs text-slate-600">
              Active Workspace Role:{' '}
              <strong className="uppercase text-[#155DFB]">{activeRole}</strong>
              {isDemoSession ? ' (Preview Mode)' : ''}
            </span>
          </div>
        </div>
        <span className="text-xs text-slate-500">Organization: {orgName}</span>
      </div>

      <div className="rounded-xl bg-[#F5F7FA] border border-slate-200 p-4 flex items-start gap-3 text-xs text-slate-600">
        <Info className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
        <span>
          Team member provisioning and role assignments are managed at the organization administration level. Self-service staff invitations inside the web portal are scheduled for a future release.
        </span>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h2 className="text-sm font-extrabold text-[#051332]">Role Permission Matrix</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-600">
            <thead className="bg-[#F5F7FA] text-slate-500 uppercase font-bold text-[10px] border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Portal Module</th>
                <th className="px-5 py-3">Owner / Admin</th>
                <th className="px-5 py-3">Staff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {roleCapabilities.map((row) => (
                <tr key={row.area}>
                  <td className="px-5 py-3 font-bold text-[#051332]">{row.area}</td>
                  <td className="px-5 py-3 text-emerald-700 font-semibold">{row.owner}</td>
                  <td className="px-5 py-3 text-slate-600">{row.staff}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

// -----------------------------------------------------------------------------
// 5. Help & Support Page View
// -----------------------------------------------------------------------------
export const HelpSupportPageView: React.FC = () => (
  <div className="space-y-6" data-testid="help-support-page">
    <div>
      <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
        Help &amp; Support
      </h1>
      <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
        Partner operations guide and AratReserve support channels for LockACourt.
      </p>
    </div>

    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5">
        <div className="flex items-center gap-2 text-sm font-extrabold text-[#051332]">
          <HelpCircle className="w-4 h-4 text-[#155DFB]" />
          <span>Operating Your Partner Workspace</span>
        </div>
        <ul className="text-xs text-slate-600 space-y-2 leading-relaxed">
          <li>
            <strong>Booking Approvals:</strong> Switch between Instant Confirmation and Owner Approval under Settings anytime.
          </li>
          <li>
            <strong>Equipment Catalog:</strong> Add rental gear and consumables in PHP. Physical usable counts do not trigger live player rentals until booking integration launches.
          </li>
          <li>
            <strong>Financial Accuracy:</strong> Confirmed Booking Value tracks scheduled court rates separately from verified gateway captures.
          </li>
        </ul>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5">
        <div className="flex items-center gap-2 text-sm font-extrabold text-[#051332]">
          <Mail className="w-4 h-4 text-[#155DFB]" />
          <span>AratReserve Partner Support</span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          LockACourt is operated by AratReserve. All standard management, analytics, and equipment catalog features are included with zero monthly platform fees.
        </p>
        <p className="text-xs font-semibold text-[#051332]">
          Partner Desk: support@lockacourt.com · https://aratreserve.com
        </p>
      </div>
    </div>
  </div>
);
