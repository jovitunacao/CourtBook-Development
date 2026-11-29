import React, { useState, useMemo } from 'react';
import { Info } from 'lucide-react';

function formatPhp(amount: number): string {
  return new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    maximumFractionDigits: 0,
  }).format(amount);
}

export const UtilizationCalculator: React.FC = () => {
  const [courtsCount, setCourtsCount] = useState<number>(14);
  const [hourlyRate, setHourlyRate] = useState<number>(350);
  const [currentBookedHours, setCurrentBookedHours] = useState<number>(6);
  const [additionalHours, setAdditionalHours] = useState<number>(1);
  const [operatingDays, setOperatingDays] = useState<number>(30);
  const [operatingHoursPerDay, setOperatingHoursPerDay] = useState<number>(14);

  const metrics = useMemo(() => {
    const safeCourts = Math.max(1, Math.min(100, courtsCount));
    const safeRate = Math.max(50, Math.min(10000, hourlyRate));
    const safeCapHours = Math.max(4, Math.min(24, operatingHoursPerDay));
    const safeDays = Math.max(1, Math.min(31, operatingDays));

    const clampedCurrentHours = Math.max(0, Math.min(safeCapHours, currentBookedHours));
    const maxAdditionalAllowed = Math.max(0, safeCapHours - clampedCurrentHours);
    const clampedAdditionalHours = Math.max(0, Math.min(maxAdditionalAllowed, additionalHours));
    const projectedHoursPerCourt = clampedCurrentHours + clampedAdditionalHours;

    const currentMonthlyGross = safeCourts * safeRate * clampedCurrentHours * safeDays;
    const projectedMonthlyGross = safeCourts * safeRate * projectedHoursPerCourt * safeDays;
    const maxCapacityMonthlyGross = safeCourts * safeRate * safeCapHours * safeDays;
    const monthlyLift = projectedMonthlyGross - currentMonthlyGross;

    const currentUtilPct = Math.round((clampedCurrentHours / safeCapHours) * 100);
    const projectedUtilPct = Math.round((projectedHoursPerCourt / safeCapHours) * 100);
    const liftPct =
      currentMonthlyGross > 0
        ? Math.round((monthlyLift / currentMonthlyGross) * 100)
        : 0;

    return {
      safeCourts,
      safeRate,
      safeCapHours,
      safeDays,
      clampedCurrentHours,
      clampedAdditionalHours,
      maxAdditionalAllowed,
      projectedHoursPerCourt,
      currentMonthlyGross,
      projectedMonthlyGross,
      maxCapacityMonthlyGross,
      monthlyLift,
      currentUtilPct,
      projectedUtilPct,
      liftPct,
    };
  }, [
    courtsCount,
    hourlyRate,
    currentBookedHours,
    additionalHours,
    operatingDays,
    operatingHoursPerDay,
  ]);

  const barScaleBase = Math.max(metrics.maxCapacityMonthlyGross, metrics.projectedMonthlyGross, 1);
  const currentBarPct = Math.min(100, Math.round((metrics.currentMonthlyGross / barScaleBase) * 100));
  const projectedBarPct = Math.min(100, Math.round((metrics.projectedMonthlyGross / barScaleBase) * 100));

  return (
    <div
      data-testid="utilization-calculator"
      className="bg-white rounded-2xl border border-slate-200 overflow-hidden"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* Left Inputs Panel */}
        <div className="lg:col-span-6 p-6 sm:p-8 lg:p-10 space-y-6 border-b lg:border-b-0 lg:border-r border-slate-200">
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Court Utilization Estimator
            </p>
            <h3 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
              Explore facility capacity &amp; gross revenue potential
            </h3>
            <p className="text-sm text-slate-600">
              Adjust your court count, hourly rate, and daily booked hours to model how improved schedule visibility affects gross court revenue before fees and taxes.
            </p>
          </div>

          <div className="space-y-5">
            {/* Number of courts */}
            <div>
              <div className="flex items-center justify-between text-xs font-bold text-[#051332] mb-1.5">
                <label htmlFor="calc-courts">Number of courts</label>
                <span className="font-mono tabular-nums text-[#155DFB]" data-testid="calc-courts-val">
                  {metrics.safeCourts} courts
                </span>
              </div>
              <div className="flex items-center gap-3">
                <input
                  id="calc-courts"
                  type="range"
                  min={1}
                  max={50}
                  value={metrics.safeCourts}
                  onChange={(e) => setCourtsCount(Number(e.target.value))}
                  className="flex-1 accent-[#155DFB] cursor-pointer"
                />
                <input
                  type="number"
                  aria-label="Number of courts numeric input"
                  min={1}
                  max={100}
                  value={courtsCount}
                  onChange={(e) => setCourtsCount(Number(e.target.value) || 1)}
                  className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-mono tabular-nums text-right text-[#051332]"
                />
              </div>
            </div>

            {/* Hourly rate */}
            <div>
              <div className="flex items-center justify-between text-xs font-bold text-[#051332] mb-1.5">
                <label htmlFor="calc-rate">Hourly court rental rate (PHP)</label>
                <span className="font-mono tabular-nums text-[#155DFB]">
                  {formatPhp(metrics.safeRate)} / hr
                </span>
              </div>
              <div className="flex items-center gap-3">
                <input
                  id="calc-rate"
                  type="range"
                  min={100}
                  max={2500}
                  step={50}
                  value={Math.min(2500, metrics.safeRate)}
                  onChange={(e) => setHourlyRate(Number(e.target.value))}
                  className="flex-1 accent-[#155DFB] cursor-pointer"
                />
                <input
                  type="number"
                  aria-label="Hourly court rental rate numeric input"
                  min={50}
                  max={10000}
                  step={50}
                  value={hourlyRate}
                  onChange={(e) => setHourlyRate(Number(e.target.value) || 50)}
                  className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-mono tabular-nums text-right text-[#051332]"
                />
              </div>
            </div>

            {/* Daily operating hours cap & current booked hours */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between text-xs font-bold text-[#051332] mb-1.5">
                  <label htmlFor="calc-current-hours">Current booked hrs/court/day</label>
                  <span className="font-mono tabular-nums text-[#155DFB]">
                    {metrics.clampedCurrentHours} hrs
                  </span>
                </div>
                <input
                  id="calc-current-hours"
                  type="range"
                  min={0}
                  max={metrics.safeCapHours}
                  step={0.5}
                  value={metrics.clampedCurrentHours}
                  onChange={(e) => setCurrentBookedHours(Number(e.target.value))}
                  className="w-full accent-[#155DFB] cursor-pointer"
                />
              </div>

              <div>
                <div className="flex items-center justify-between text-xs font-bold text-[#051332] mb-1.5">
                  <label htmlFor="calc-extra-hours">Hypothetical extra hrs/day</label>
                  <span className="font-mono tabular-nums text-[#155DFB]">
                    +{metrics.clampedAdditionalHours} hrs
                  </span>
                </div>
                <input
                  id="calc-extra-hours"
                  type="range"
                  min={0}
                  max={Math.max(0, metrics.maxAdditionalAllowed)}
                  step={0.5}
                  value={metrics.clampedAdditionalHours}
                  onChange={(e) => setAdditionalHours(Number(e.target.value))}
                  className="w-full accent-[#155DFB] cursor-pointer"
                />
              </div>
            </div>

            {/* Operating days & daily operating hour capacity */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between text-xs font-bold text-[#051332] mb-1.5">
                  <label htmlFor="calc-days">Operating days / month</label>
                  <span className="font-mono tabular-nums text-[#155DFB]">
                    {metrics.safeDays} days
                  </span>
                </div>
                <input
                  id="calc-days"
                  type="range"
                  min={1}
                  max={31}
                  value={metrics.safeDays}
                  onChange={(e) => setOperatingDays(Number(e.target.value))}
                  className="w-full accent-[#155DFB] cursor-pointer"
                />
              </div>

              <div>
                <div className="flex items-center justify-between text-xs font-bold text-[#051332] mb-1.5">
                  <label htmlFor="calc-op-hours">Daily operating capacity</label>
                  <span className="font-mono tabular-nums text-slate-700">
                    {metrics.safeCapHours} hrs/day
                  </span>
                </div>
                <input
                  id="calc-op-hours"
                  type="range"
                  min={8}
                  max={24}
                  value={metrics.safeCapHours}
                  onChange={(e) => setOperatingHoursPerDay(Number(e.target.value))}
                  className="w-full accent-slate-700 cursor-pointer"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right Output & Comparative Chart Panel */}
        <div className="lg:col-span-6 p-6 sm:p-8 lg:p-10 bg-[#F5F7FA] flex flex-col justify-between space-y-6">
          <div className="space-y-5">
            {/* Top summary figures */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-1">
                <p className="text-xs font-semibold text-slate-500">Current Est. Monthly Gross</p>
                <p
                  data-testid="calc-current-gross"
                  className="text-2xl font-extrabold text-[#051332] font-mono tabular-nums"
                >
                  {formatPhp(metrics.currentMonthlyGross)}
                </p>
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  {metrics.currentUtilPct}% capacity ({metrics.clampedCurrentHours}/{metrics.safeCapHours} hrs/day)
                </p>
              </div>

              <div className="bg-[#051332] rounded-xl p-4 space-y-1 text-white">
                <p className="text-xs font-semibold text-blue-300">Projected Monthly Gross Potential</p>
                <p
                  data-testid="calc-projected-gross"
                  className="text-2xl font-extrabold text-white font-mono tabular-nums"
                >
                  {formatPhp(metrics.projectedMonthlyGross)}
                </p>
                <p className="text-xs text-slate-300 font-mono tabular-nums">
                  {metrics.projectedUtilPct}% capacity ({metrics.projectedHoursPerCourt}/{metrics.safeCapHours} hrs/day)
                </p>
              </div>
            </div>

            {/* Incremental Difference */}
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-500">
                  Hypothetical Monthly Gross Difference
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Before applicable platform commission, payment processing fees, and taxes
                </p>
              </div>
              <div className="text-right">
                <span
                  data-testid="calc-gross-diff"
                  className="text-xl font-extrabold text-[#155DFB] font-mono tabular-nums"
                >
                  +{formatPhp(metrics.monthlyLift)}
                </span>
                <span className="block text-xs font-mono tabular-nums text-slate-600">
                  +{metrics.liftPct}% utilization scenario
                </span>
              </div>
            </div>

            {/* Comparative Visual Chart */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
              <div className="flex items-center justify-between text-xs font-bold text-[#051332]">
                <span>Monthly Gross Court Potential vs. Operating Capacity</span>
                <span className="font-mono tabular-nums text-slate-500">
                  Max Capacity: {formatPhp(metrics.maxCapacityMonthlyGross)}
                </span>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700">Current Estimate</span>
                    <span className="font-mono tabular-nums font-bold text-[#051332]">
                      {formatPhp(metrics.currentMonthlyGross)}
                    </span>
                  </div>
                  <div className="h-3 w-full bg-slate-100 rounded-md overflow-hidden">
                    <div
                      className="h-full bg-slate-500 rounded-md transition-all duration-200"
                      style={{ width: `${currentBarPct}%` }}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#155DFB]">Projected Gross Potential</span>
                    <span className="font-mono tabular-nums font-bold text-[#155DFB]">
                      {formatPhp(metrics.projectedMonthlyGross)}
                    </span>
                  </div>
                  <div className="h-3 w-full bg-slate-100 rounded-md overflow-hidden">
                    <div
                      className="h-full bg-[#155DFB] rounded-md transition-all duration-200"
                      style={{ width: `${projectedBarPct}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Mandatory Illustrative Disclaimers */}
          <div className="pt-2 border-t border-slate-200/80 flex items-start gap-2.5 text-xs text-slate-600 leading-relaxed">
            <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
            <p>
              <strong>Illustrative estimator only:</strong> Additional bookings are not guaranteed, and daily booked hours cannot exceed configured operating capacity. Calculations assume all projected court hours are fulfilled and exclude applicable LockACourt commission (disclosed during partner registration), payment processing fees, taxes, and operating expenses. This tool is not a financial ledger.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
