import React from 'react';
import {
  ShieldCheck,
  Lock,
  CheckCircle2,
  Clock,
  Receipt,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import {
  FacilityFinancialSnapshot,
  FacilitySettings,
} from '../../types/booking';
import { FinancialBreakdownMetrics } from '../../lib/dashboardAnalytics';

interface FinancialIntelligenceSectionProps {
  settings: FacilitySettings;
  metrics: FinancialBreakdownMetrics;
  snapshot: FacilityFinancialSnapshot | null;
  isLoading?: boolean;
  isDemoSession?: boolean;
  dateRangeLabel: string;
  showDetailedLedger?: boolean;
  onRefresh?: () => void;
}

function formatMoney(currency: string, amount: number): string {
  return `${currency}${amount.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const FinancialIntelligenceSection: React.FC<FinancialIntelligenceSectionProps> = ({
  settings,
  metrics,
  snapshot,
  isLoading = false,
  isDemoSession = false,
  dateRangeLabel,
  showDetailedLedger = false,
  onRefresh,
}) => {
  const currency = settings.currency || '₱';

  if (!metrics.isFinancialAuthorized) {
    return (
      <section
        aria-label="Financial Summary and Payout Breakdown"
        data-testid="staff-financial-privacy-notice"
        className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="space-y-1">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Role-Scoped Access Control
            </span>
            <h2 className="text-base sm:text-lg font-extrabold text-[#101828]">
              Financial Summary &amp; Payout Breakdown
            </h2>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 bg-slate-100 border border-slate-200 px-3 py-1.5 rounded-lg self-start">
            <Lock className="w-3.5 h-3.5 text-slate-500" />
            <span>Staff Financial Privacy Enforced</span>
          </span>
        </div>

        <div className="rounded-xl bg-[#F5F7FA] border border-slate-200 p-5 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 text-slate-700 flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-sm font-extrabold text-[#101828]">
              Owner &amp; Administrator Access Required for Financial Statements
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
              To protect facility financial privacy, revenue ledgers, 5% platform commission settlements,
              refund adjustments, and payout balances are hidden for ordinary staff accounts. You can still
              manage the scheduling calendar, court occupancy, and reservation approvals or cancellations.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Financial Summary and Payout Breakdown"
      data-testid="financial-intelligence-section"
      className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-6"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-4 border-b border-slate-100">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
              Ledger-Backed Financial Reporting · {dateRangeLabel}
            </span>
            {metrics.isReconciled === true && (
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Ledger Reconciled</span>
              </span>
            )}
          </div>
          <h2 className="text-base sm:text-lg font-extrabold text-[#101828] mt-0.5">
            Financial Summary &amp; Payout Breakdown
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Schedule values are separated strictly from verified captured payments. Commission applies only to verified paid bookings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
          <span className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg">
            {isDemoSession ? 'Preview Sample · ' : ''}Payouts disabled pending merchant onboarding
          </span>
          {onRefresh && !isDemoSession && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh Ledger</span>
            </button>
          )}
        </div>
      </div>

      {snapshot?.error && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            Financial ledger query notice: {snapshot.error}. Unverified booking face values are not substituted for captured revenue.
          </span>
        </div>
      )}

      {/* Group 1: Booking Schedule Values (Unpaid / Schedule Value — NOT Cash) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
            1. Reservation Schedule Value (Booking Face Value)
          </h3>
          <span className="text-[11px] text-slate-500">
            Does not count as captured cash until payment settles
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 text-xs">
          <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200/90 space-y-1">
            <span className="text-slate-600 font-semibold block">Scheduled booking value</span>
            <span
              data-testid="metric-scheduled-value"
              className="text-lg font-extrabold text-[#101828] font-mono tabular-nums block"
            >
              {formatMoney(currency, metrics.scheduledBookingValue)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              Pending holds + confirmed + completed slots
            </span>
          </div>

          <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200/90 space-y-1">
            <span className="text-slate-600 font-semibold block">Confirmed booking value</span>
            <span
              data-testid="metric-confirmed-value"
              className="text-lg font-extrabold text-[#101828] font-mono tabular-nums block"
            >
              {formatMoney(currency, metrics.confirmedBookingValue)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              Active confirmed &amp; completed schedule face value
            </span>
          </div>

          <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200/90 space-y-1">
            <span className="text-slate-600 font-semibold block">Pending approval hold value</span>
            <span
              data-testid="metric-pending-hold-value"
              className="text-lg font-extrabold text-amber-800 font-mono tabular-nums block"
            >
              {formatMoney(currency, metrics.pendingHoldValue)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              Awaiting staff confirmation or expiration
            </span>
          </div>
        </div>
      </div>

      {/* Group 2: Authoritative Verified Payments & Settlement Balances */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#155DFB]">
            2. Verified Paid Revenue, Commission &amp; Owner Entitlement (Ledger-Backed)
          </h3>
          <span className="text-[11px] text-slate-500">
            Zero monthly fees · 5% commission strictly on verified paid bookings
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
          <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-1">
            <span className="text-slate-600 font-semibold block">Verified paid booking revenue</span>
            <span
              data-testid="metric-verified-paid-revenue"
              className="text-lg font-extrabold text-emerald-700 font-mono tabular-nums block"
            >
              {formatMoney(currency, metrics.verifiedPaidRevenue)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              {metrics.capturedPaymentsCount > 0
                ? `From ${metrics.capturedPaymentsCount} verified captured payment(s)`
                : 'No captured gateway payments in filter'}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-1">
            <span className="text-slate-600 font-semibold block">Actual platform commission (5%)</span>
            <span
              data-testid="metric-actual-commission"
              className="text-lg font-extrabold text-[#101828] font-mono tabular-nums block"
            >
              {metrics.actualPlatformCommission > 0 ? '−' : ''}
              {formatMoney(currency, metrics.actualPlatformCommission)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              Deducted solely from verified paid revenue
            </span>
          </div>

          <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-1">
            <span className="text-slate-600 font-semibold block">Refund adjustments</span>
            <span
              data-testid="metric-refund-adjustments"
              className="text-lg font-extrabold text-slate-800 font-mono tabular-nums block"
            >
              {metrics.refundAdjustments > 0 ? '−' : ''}
              {formatMoney(currency, metrics.refundAdjustments)}
            </span>
            <span className="text-[11px] text-slate-500 block">
              {metrics.refundedPaymentsCount > 0
                ? `${metrics.refundedPaymentsCount} refunded settlement(s)`
                : 'Tracked per verified refund settlement'}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 space-y-1">
            <span className="text-[#101828] font-semibold block">Owner entitlement</span>
            <span
              data-testid="metric-owner-entitlement"
              className="text-lg font-extrabold text-[#155DFB] font-mono tabular-nums block"
            >
              {formatMoney(currency, metrics.ownerEntitlement)}
            </span>
            <span className="text-[11px] text-slate-600 block">
              Verified paid less commission &amp; refunds
            </span>
          </div>
        </div>
      </div>

      {/* Group 3: Settlement & Payout Lifecycle Balances */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 text-xs pt-1 border-t border-slate-100">
        <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200/80 space-y-1">
          <span className="text-slate-500 font-semibold block">Pending settlement / clearing</span>
          <span
            data-testid="metric-pending-settlement"
            className="text-base font-extrabold text-[#101828] font-mono tabular-nums block"
          >
            {formatMoney(currency, metrics.unsettledClearing + metrics.pendingSettlement)}
          </span>
          <span className="text-[11px] text-slate-500 block">
            Clearing ({formatMoney(currency, metrics.unsettledClearing)}) + payout queue ({formatMoney(currency, metrics.pendingSettlement)})
          </span>
        </div>

        <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200/80 space-y-1">
          <span className="text-slate-500 font-semibold block">Available payout balance</span>
          <span
            data-testid="metric-available-payout"
            className="text-base font-extrabold text-slate-800 font-mono tabular-nums block"
          >
            {formatMoney(currency, metrics.availablePayoutBalance)}
          </span>
          <span className="text-[11px] text-slate-500 block">
            Payout disbursements disabled until merchant activation
          </span>
        </div>

        <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200/80 space-y-1">
          <span className="text-slate-500 font-semibold block">Completed payouts</span>
          <span
            data-testid="metric-completed-payouts"
            className="text-base font-extrabold text-slate-800 font-mono tabular-nums block"
          >
            {formatMoney(currency, metrics.completedPayouts)}
          </span>
          <span className="text-[11px] text-slate-500 block">
            Third-party gateway fees &amp; taxes tracked separately
          </span>
        </div>
      </div>

      {/* Detailed Ledger & Payment Audit Tables (visible in Financials tab) */}
      {showDetailedLedger && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-3 border-t border-slate-200">
          {/* Verified Facility Payments Audit */}
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 bg-[#F5F7FA] border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-[#155DFB]" />
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#101828]">
                  Verified Facility Payments ({snapshot?.payments?.length || 0})
                </h4>
              </div>
              <span className="text-[11px] text-slate-500">payments table</span>
            </div>

            {!snapshot?.payments || snapshot.payments.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 space-y-1">
                <p className="font-semibold text-slate-700">No gateway payment captures recorded yet.</p>
                <p>
                  Reservations in booking schedule reflect guest commitments until online checkout is activated.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-3.5 py-2.5">Provider</th>
                      <th className="px-3.5 py-2.5">Status</th>
                      <th className="px-3.5 py-2.5 text-right">Captured</th>
                      <th className="px-3.5 py-2.5 text-right">5% Fee</th>
                      <th className="px-3.5 py-2.5 text-right">Refund</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {snapshot.payments.slice(0, 10).map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-3.5 py-2.5 font-semibold text-slate-800 uppercase">
                          {p.provider_name}
                        </td>
                        <td className="px-3.5 py-2.5 capitalize font-semibold text-slate-700">
                          {p.status.replace('_', ' ')}
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-bold text-emerald-700">
                          {formatMoney(currency, p.captured_amount)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-700">
                          {formatMoney(currency, p.commission_amount)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-600">
                          {formatMoney(currency, p.refunded_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Immutable Double-Entry Ledger Transactions */}
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 bg-[#F5F7FA] border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#101828]">
                  Organization Ledger Journal ({snapshot?.transactions?.length || 0})
                </h4>
              </div>
              <span className="text-[11px] text-slate-500">financial_transactions</span>
            </div>

            {!snapshot?.transactions || snapshot.transactions.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 space-y-1">
                <p className="font-semibold text-slate-700">No ledger journal entries posted yet.</p>
                <p>
                  Double-entry settlement, clearing, and refund postings appear automatically when gateway captures reconcile.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {snapshot.transactions.slice(0, 10).map((tx) => (
                  <div key={tx.id} className="px-4 py-3 flex items-start justify-between gap-3 text-xs">
                    <div className="space-y-0.5 min-w-0">
                      <span className="font-bold text-[#101828] capitalize block">
                        {tx.transaction_type.replace(/_/g, ' ')}
                      </span>
                      <p className="text-slate-600 truncate">{tx.description}</p>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 whitespace-nowrap shrink-0">
                      <Clock className="w-3 h-3 inline mr-1 -mt-0.5" />
                      {new Date(tx.created_at).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
