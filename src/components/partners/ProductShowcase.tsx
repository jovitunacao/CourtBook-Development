import React, { useState } from 'react';
import {
  Calendar,
  Clock,
  SlidersHorizontal,
  UserCheck,
  Wallet,
  Package,
  CheckCircle2,
} from 'lucide-react';

type ShowcaseTab =
  | 'dashboard'
  | 'calendar'
  | 'courts'
  | 'customer'
  | 'financial'
  | 'equipment';

const SAMPLE_RESERVATIONS = [
  {
    ref: 'LC-9042',
    guest: 'Sample Guest A',
    court: 'Court 1 · Pickleball',
    time: '08:00 AM – 09:00 AM',
    amount: '₱350.00',
    status: 'Confirmed',
  },
  {
    ref: 'LC-9043',
    guest: 'Sample Guest B',
    court: 'Court 2 · Pickleball',
    time: '09:00 AM – 11:00 AM',
    amount: '₱700.00',
    status: 'Pending Review',
  },
  {
    ref: 'LC-9044',
    guest: 'Sample Guest C',
    court: 'Court 4 · Badminton',
    time: '06:00 PM – 07:00 PM',
    amount: '₱450.00',
    status: 'Confirmed',
  },
];

export const ProductShowcase: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ShowcaseTab>('dashboard');

  const tabs: Array<{
    id: ShowcaseTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    stageNote?: string;
  }> = [
    { id: 'dashboard', label: 'Owner Dashboard', icon: Calendar },
    { id: 'calendar', label: 'Court Schedule', icon: Clock },
    { id: 'courts', label: 'Courts & Hours', icon: SlidersHorizontal },
    { id: 'customer', label: 'Customer Flow', icon: UserCheck },
    { id: 'financial', label: 'Financial View', icon: Wallet, stageNote: 'Merchant Onboarding' },
    { id: 'equipment', label: 'Equipment Catalog', icon: Package, stageNote: 'In Development' },
  ];

  return (
    <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
      {/* Interactive Tab Selector */}
      <div className="border-b border-slate-200 bg-[#F5F7FA] px-4 sm:px-6 py-3 flex items-center justify-between flex-wrap gap-3">
        <div
          role="tablist"
          aria-label="Platform capabilities preview"
          className="flex flex-wrap items-center gap-1.5"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selected
                    ? 'bg-[#101828] text-white'
                    : 'text-slate-600 hover:text-[#101828] hover:bg-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <span className="text-xs font-medium text-slate-500 whitespace-nowrap">
          Illustrative sample workspace data
        </span>
      </div>

      {/* Preview Canvas */}
      <div className="p-6 sm:p-8 lg:p-10">
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-extrabold text-[#101828]">
                  Reservations Management Console
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Search bookings, review pending hold requests, filter by court, and manage cancellations in one place.
                </p>
              </div>
              <span className="text-xs font-semibold text-[#155DFB]">Live Feature · Sample Data</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200/80">
                <span className="text-xs text-slate-500 font-semibold">Sample Active Bookings</span>
                <p className="text-2xl font-extrabold text-[#101828] font-mono tabular-nums mt-1">18</p>
              </div>
              <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200/80">
                <span className="text-xs text-slate-500 font-semibold">Pending Approval Holds</span>
                <p className="text-2xl font-extrabold text-amber-700 font-mono tabular-nums mt-1">3</p>
              </div>
              <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200/80">
                <span className="text-xs text-slate-500 font-semibold">Active Courts</span>
                <p className="text-2xl font-extrabold text-[#155DFB] font-mono tabular-nums mt-1">6</p>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F5F7FA] text-slate-500 font-bold border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">Reference</th>
                    <th className="px-4 py-3">Guest</th>
                    <th className="px-4 py-3">Court</th>
                    <th className="px-4 py-3">Schedule</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {SAMPLE_RESERVATIONS.map((row) => (
                    <tr key={row.ref} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono font-bold text-[#155DFB]">{row.ref}</td>
                      <td className="px-4 py-3 font-semibold text-[#101828]">{row.guest}</td>
                      <td className="px-4 py-3 text-slate-700">{row.court}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-600">{row.time}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-bold text-[#101828]">
                        {row.amount}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-700">{row.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'calendar' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-extrabold text-[#101828]">
                  Timezone-Aware Court Availability Grid
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Operating hours, existing reservations, and temporary holds are synchronized in Asia/Manila local time to prevent overlapping bookings.
                </p>
              </div>
              <span className="text-xs font-semibold text-[#155DFB]">Live Feature · Sample Data</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                { time: '07:00 AM', state: 'Open · ₱350', open: true },
                { time: '08:00 AM', state: 'Reserved', open: false },
                { time: '09:00 AM', state: 'Pending Hold', open: false },
                { time: '10:00 AM', state: 'Open · ₱350', open: true },
                { time: '04:00 PM', state: 'Open · ₱350', open: true },
                { time: '05:00 PM', state: 'Reserved', open: false },
                { time: '06:00 PM', state: 'Reserved', open: false },
                { time: '07:00 PM', state: 'Open · ₱350', open: true },
              ].map((slot) => (
                <div
                  key={slot.time}
                  className={`p-3.5 rounded-xl border text-xs ${
                    slot.open
                      ? 'bg-white border-slate-200 text-[#101828]'
                      : 'bg-slate-100 border-slate-200 text-slate-500'
                  }`}
                >
                  <p className="font-mono tabular-nums font-bold">{slot.time}</p>
                  <p className={`mt-1 font-semibold ${slot.open ? 'text-[#155DFB]' : 'text-slate-500'}`}>
                    {slot.state}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'courts' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-extrabold text-[#101828]">
                  Court Catalog, Pricing &amp; Confirmation Policy
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Configure individual court hourly rates, sport categories, facility operating hours, and instant vs. manual staff approval workflows.
                </p>
              </div>
              <span className="text-xs font-semibold text-[#155DFB]">Live Feature · Sample Data</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                { name: 'Court 1', sport: 'Pickleball', rate: '₱350 / hr', surface: 'Cushioned Acrylic' },
                { name: 'Court 2', sport: 'Badminton', rate: '₱450 / hr', surface: 'Tournament Vinyl Mat' },
                { name: 'Center Court', sport: 'Tennis', rate: '₱650 / hr', surface: 'Hardcourt Acrylic' },
              ].map((c) => (
                <div key={c.name} className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-extrabold text-[#101828]">{c.name}</span>
                    <span className="text-xs font-mono tabular-nums font-bold text-[#155DFB]">
                      {c.rate}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    {c.sport} · {c.surface}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'customer' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-extrabold text-[#101828]">
                  Guided Guest Booking Flow
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Players move seamlessly from choosing a sport and city to selecting open slots and receiving a digital pass — without creating an account.
                </p>
              </div>
              <span className="text-xs font-semibold text-[#155DFB]">Live Feature · Sample Data</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
              {[
                '1. Select Sport',
                '2. Filter Location',
                '3. Pick Venue',
                '4. Pick Date & Slot',
                '5. Guest Pass',
              ].map((step) => (
                <div
                  key={step}
                  className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200 flex items-center gap-2 font-bold text-[#101828]"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#155DFB] shrink-0" />
                  <span>{step}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'financial' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-extrabold text-[#101828]">
                  Owner Financial Breakdown &amp; Settlement View
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Planned settlement dashboard separating gross booking totals, platform commission, processing fees, refunds, owner net proceeds, and available payout balance.
                </p>
              </div>
              <span className="text-xs font-semibold text-amber-700">
                Merchant Onboarding Required · Sample Layout
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              {[
                { label: 'Gross booking revenue', value: '₱350.00', note: 'Sample single booking total' },
                { label: 'LockaCourt platform commission (5%)', value: '-₱17.50', note: 'Deducted from owner share' },
                { label: 'Applicable payment processing fees', value: 'Pending processor schedule', note: 'Subject to payment partner' },
                { label: 'Refund adjustments', value: '₱0.00', note: 'Tracked per settled refund' },
                { label: 'Owner net proceeds', value: '₱332.50', note: 'Excludes gateway fees & taxes' },
                { label: 'Available payout balance', value: 'Disabled (Pre-launch)', note: 'Manual payouts pending activation' },
              ].map((item) => (
                <div key={item.label} className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200 space-y-1">
                  <p className="font-semibold text-slate-600">{item.label}</p>
                  <p className="text-sm font-extrabold font-mono tabular-nums text-[#101828]">
                    {item.value}
                  </p>
                  <p className="text-[11px] text-slate-500">{item.note}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'equipment' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-extrabold text-[#101828]">
                  Equipment Rentals &amp; Facility Add-Ons
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Database catalog foundation is in progress so venues will be able to offer paddles, rackets, shuttlecocks, and gear alongside court bookings in a future release.
                </p>
              </div>
              <span className="text-xs font-semibold text-slate-600">
                In Development · Coming Soon
              </span>
            </div>

            <div className="p-5 rounded-xl bg-[#F5F7FA] border border-slate-200 text-xs text-slate-700 leading-relaxed space-y-2">
              <p className="font-bold text-[#101828]">Current Development Status</p>
              <p>
                Equipment catalog schema foundations have been prepared, while owner inventory management and unified customer add-on checkout remain under active development and are not yet enabled in live bookings.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
