import React, { useState } from 'react';
import {
  ArrowRight,
  Building2,
  Calendar,
  Clock,
  ShieldCheck,
  Users,
  SlidersHorizontal,
  CheckCircle2,
  BarChart3,
  CreditCard,
  Package,
  ChevronDown,
  MessageSquareOff,
  AlertTriangle,
  Smartphone,
  Server,
  Wrench,
  Sparkles,
  Check,
  Minus,
} from 'lucide-react';
import { ProductShowcase } from '../components/partners/ProductShowcase';
import { UtilizationCalculator } from '../components/partners/UtilizationCalculator';

interface PartnersPageProps {
  onOpenPartnerRegister: () => void;
}

interface FaqItem {
  question: string;
  answer: string;
}

const PARTNER_FAQS: FaqItem[] = [
  {
    question: 'What is LockACourt?',
    answer:
      'LockACourt is an online sports court reservation and facility management platform operated by AratReserve. It helps players discover venues and book available court slots online while giving facility owners and staff a central portal to manage courts, operating hours, and bookings without building or maintaining their own booking website.',
  },
  {
    question: 'Are there setup fees, monthly subscriptions, or hosting charges?',
    answer:
      'No. LockACourt charges zero setup fees, zero monthly subscription fees, zero platform hosting fees, and zero software maintenance charges. Every partner receives access to all available standard platform features without subscription tiers or paywalls.',
  },
  {
    question: 'How does LockACourt earn?',
    answer:
      'LockACourt operates on a transparent commission-based business model tied to each successful paid booking. The exact platform commission rate, illustrative deduction breakdown, and acknowledgment terms are presented clearly during partner registration before you create an account. Applicable third-party payment processing fees, payout fees, taxes, and external operating expenses are separate.',
  },
  {
    question: 'Who can become a LockACourt partner?',
    answer:
      'Commercial sports facilities, pickleball and padel clubs, badminton halls, tennis centers, indoor multi-sport gyms, and community sports complexes can apply to register a business account and onboard their courts.',
  },
  {
    question: 'Can I manage multiple courts and set my own prices?',
    answer:
      'Yes. During onboarding and inside your facility settings, you can configure multiple courts across supported sports such as Pickleball, Badminton, Tennis, Padel, Basketball, Volleyball, and Squash—each with your own per-hour rental rates and operating hours.',
  },
  {
    question: 'Can my staff manage reservations?',
    answer:
      'Yes. LockACourt supports role-scoped access for owners, administrators, and staff members inside the protected management portal so teams can review, approve, decline, or cancel reservations per facility.',
  },
  {
    question: 'Do customers need an account?',
    answer:
      'No. Players can browse venues, select a court and schedule, and complete a guest reservation with their name and contact details without creating a player password.',
  },
  {
    question: 'Can I offer equipment rentals?',
    answer:
      'Equipment rentals and booking add-ons are currently in development. The database catalog foundation is in place, while owner inventory tools and unified customer add-on checkout are scheduled for an upcoming release and will be included without additional platform subscription fees when available.',
  },
  {
    question: 'How will online payments work?',
    answer:
      'Online payment checkout architecture is prepared for supported local payment gateways, subject to merchant onboarding, regulatory verification, and live gateway credential activation. Creating a partner account does not automatically activate live payment processing.',
  },
  {
    question: 'How will owner payouts work?',
    answer:
      'Owner payouts remain disabled until merchant onboarding and payment processing activation are completed. Applicable third-party payment processing fees, payout schedules, and tax requirements will be confirmed prior to live payment enablement.',
  },
];

const VALUE_HIGHLIGHTS = [
  'No website development costs.',
  'No monthly subscription fees.',
  'No platform hosting fees.',
  'No software maintenance fees.',
  'No premium feature charges.',
  'No upfront platform investment.',
];

const COMPARISON_ROWS = [
  {
    dimension: 'Website development',
    diy: 'Requires custom UI design, booking workflow engineering, and mobile testing.',
    lockacourt: 'Customer-ready venue discovery, sport filtering, and booking pages included.',
  },
  {
    dimension: 'Hosting infrastructure',
    diy: 'You provision, configure, monitor, and pay separately for servers and CDN.',
    lockacourt: 'Managed platform hosting included with zero separate platform hosting fees.',
  },
  {
    dimension: 'Database infrastructure',
    diy: 'Self-managed database administration, backups, availability logic, and scaling.',
    lockacourt: 'Managed multi-tenant database with slot conflict rules included.',
  },
  {
    dimension: 'Booking software',
    diy: 'Custom schedule grid, timezone conversion, hold timers, and calendar generation.',
    lockacourt: 'Complete 5-step guest reservation flow ready upon onboarding.',
  },
  {
    dimension: 'Software maintenance',
    diy: 'Ongoing bug fixes, browser compatibility patches, and developer retainers.',
    lockacourt: 'Handled at the platform level with zero software maintenance fees.',
  },
  {
    dimension: 'Security updates',
    diy: 'Manual security patching, access-control audits, and dependency updates.',
    lockacourt: 'Ongoing platform security updates and tenant-isolated portal controls.',
  },
  {
    dimension: 'Feature development',
    diy: 'Additional budget and engineering cycles required for every new capability.',
    lockacourt: 'Standard platform updates delivered across partners with no extra paywalls.',
  },
  {
    dimension: 'Staff management',
    diy: 'Custom role-based portal authentication and per-facility permission logic.',
    lockacourt: 'Built-in owner, administrator, and staff portal roles ready out of the box.',
  },
  {
    dimension: 'Technical complexity',
    diy: 'Ongoing responsibility for deployments, uptime troubleshooting, and releases.',
    lockacourt: 'Self-service facility setup and daily operations without an IT team.',
  },
  {
    dimension: 'Upfront investment',
    diy: 'Requires substantial initial time and capital before taking the first booking.',
    lockacourt: 'Zero setup fees and zero upfront website development investment.',
  },
  {
    dimension: 'Recurring software expenses',
    diy: 'Fixed monthly hosting, database, tool, and maintenance bills regardless of volume.',
    lockacourt: 'Zero monthly subscriptions—commission-based model on successful paid bookings.',
  },
];

export const PartnersPage: React.FC<PartnersPageProps> = ({ onOpenPartnerRegister }) => {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);

  const scrollToFeatures = () => {
    const el = document.getElementById('platform-features');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const painPoints = [
    {
      icon: MessageSquareOff,
      problem: 'Repeated availability inquiries',
      solution:
        'Publish real-time court slots online so players can inspect open hours themselves without messaging your front desk first.',
    },
    {
      icon: Clock,
      problem: 'Messenger and telephone reservations',
      solution:
        'Give players a structured booking link where guest details, duration, and selected court are captured cleanly every time.',
    },
    {
      icon: Calendar,
      problem: 'Manual schedule tracking',
      solution:
        'Replace scattered spreadsheets and whiteboards with a central reservation table organized by date, court, and approval state.',
    },
    {
      icon: AlertTriangle,
      problem: 'Conflicting reservations',
      solution:
        'Server-side availability checks and active hold expirations keep overlapping time slots blocked while a booking is held or confirmed.',
    },
    {
      icon: Users,
      problem: 'Difficulty monitoring staff and booking activities',
      solution:
        'Separate owner, administrator, and staff actions inside one protected portal with clear booking approval and cancellation records.',
    },
    {
      icon: BarChart3,
      problem: 'Limited visibility into facility performance',
      solution:
        'Track confirmed, pending, and cancelled bookings alongside daily court totals from your owner portal as activity grows.',
    },
  ];

  const bentoFeatures = [
    {
      title: 'Online reservations',
      status: 'Live',
      description:
        'Accept structured court reservations from desktop and mobile browsers through a guided guest booking journey with idempotent submission handling.',
      icon: Calendar,
      spanTwo: true,
    },
    {
      title: 'Court scheduling',
      status: 'Live',
      description:
        'Configure flexible hourly sessions across individual courts with instant confirmation or manual staff review holds.',
      icon: Calendar,
      spanTwo: false,
    },
    {
      title: 'Real-time availability',
      status: 'Live',
      description:
        'Synchronize open slots against facility operating hours in Asia/Manila local time before any slot is claimed.',
      icon: Clock,
      spanTwo: false,
    },
    {
      title: 'Facility management',
      status: 'Live',
      description:
        'Manage venue details, operating schedules, and multi-facility switching from one protected portal.',
      icon: Building2,
      spanTwo: false,
    },
    {
      title: 'Court pricing management',
      status: 'Live',
      description:
        'Set individual per-hour rental rates and sport categories per court with clear upfront pricing shown to players.',
      icon: SlidersHorizontal,
      spanTwo: false,
    },
    {
      title: 'Staff roles and permissions',
      status: 'Live',
      description:
        'Enforce tenant isolation and clear role boundaries across facility owners, administrators, and staff.',
      icon: Users,
      spanTwo: false,
    },
    {
      title: 'Booking conflict prevention',
      status: 'Live',
      description:
        'Prevent double-bookings using database-backed overlap constraints and automatic pending hold expiration.',
      icon: ShieldCheck,
      spanTwo: false,
    },
    {
      title: 'Digital booking confirmations',
      status: 'Live',
      description:
        'Issue reference-coded digital confirmation passes with schedule breakdowns and calendar downloads.',
      icon: CheckCircle2,
      spanTwo: false,
    },
    {
      title: 'Mobile-friendly booking',
      status: 'Live',
      description:
        'Responsive guest booking and management workflows engineered for mobile phones and desktop screens alike.',
      icon: Smartphone,
      spanTwo: false,
    },
    {
      title: 'Platform hosting',
      status: 'Live',
      description:
        'Managed web application and database infrastructure included in the platform with zero separate hosting fees.',
      icon: Server,
      spanTwo: false,
    },
    {
      title: 'Software maintenance',
      status: 'Live',
      description:
        'Ongoing platform maintenance, reliability fixes, and security updates handled for you without maintenance retainers.',
      icon: Wrench,
      spanTwo: false,
    },
    {
      title: 'Standard platform updates',
      status: 'Live',
      description:
        'All standard available features and updates roll out to every partner with no upgrade tiers or feature paywalls.',
      icon: Sparkles,
      spanTwo: false,
    },
    {
      title: 'Business reporting and analytics',
      status: 'Live · Expanding',
      description:
        'Daily confirmed counts, gross totals, and filterable booking logs are live today, with deeper multi-period analytics expanding.',
      icon: BarChart3,
      spanTwo: false,
    },
    {
      title: 'Integrated payments',
      status: 'Coming Soon · Merchant Onboarding',
      description:
        'Online gateway checkout and settlement tracking architecture is prepared and activates after merchant onboarding and gateway approval. Third-party gateway fees remain separate.',
      icon: CreditCard,
      spanTwo: true,
    },
    {
      title: 'Equipment rentals and add-ons',
      status: 'In Development',
      description:
        'Database catalog foundation is in place; owner gear management and unified customer add-on checkout are in development and will be included without subscription fees when released.',
      icon: Package,
      spanTwo: false,
    },
  ];

  const onboardingSteps = [
    {
      step: '01',
      title: 'Create your business account',
      description:
        'Review our partner terms, acknowledge the commission arrangement, and verify your business email address.',
    },
    {
      step: '02',
      title: 'Set up your facility',
      description:
        'Add your club name, public booking link, address, and operating schedule in the onboarding wizard.',
    },
    {
      step: '03',
      title: 'Configure courts, schedules and pricing',
      description:
        'Define each court’s sport category, hourly rental rate, and instant or manual approval workflow.',
    },
    {
      step: '04',
      title: 'Complete applicable verification and payment setup',
      description:
        'Online payment processing is not automatically enabled on registration and activates only after merchant onboarding.',
    },
    {
      step: '05',
      title: 'Start accepting eligible reservations',
      description:
        'Publish active courts to LockACourt’s venue discovery workflow and manage reservations in your portal.',
    },
  ];

  return (
    <div className="bg-white text-[#051332]">
      {/* 1. Business Hero */}
      <section className="bg-[#051332] text-white border-b border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20 lg:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-bold uppercase tracking-wider text-[#38BDF8]">
                  LockACourt for Business · Operated by AratReserve
                </p>

                <h1 className="text-[clamp(2.25rem,4.1vw,3.6rem)] font-extrabold tracking-tight text-white leading-[1.06] text-balance">
                  You Manage the Courts. We Simplify the Bookings.
                </h1>

                <p className="text-base sm:text-lg text-slate-300 leading-relaxed max-w-xl">
                  A smarter reservation and facility management platform built for sports businesses—with zero setup fees, zero monthly subscriptions, and all standard features included.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                <button
                  type="button"
                  data-testid="partners-register-cta"
                  onClick={onOpenPartnerRegister}
                  className="min-h-[48px] px-5 sm:px-7 py-3.5 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors cursor-pointer sm:whitespace-nowrap text-center w-full sm:w-auto max-w-full"
                >
                  <Building2 className="w-4 h-4 shrink-0" />
                  <span>Become a LockACourt Partner</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={scrollToFeatures}
                  className="min-h-[48px] px-5 sm:px-6 py-3.5 rounded-xl bg-white/10 hover:bg-white/15 text-slate-100 border border-white/20 font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors cursor-pointer sm:whitespace-nowrap text-center w-full sm:w-auto max-w-full"
                >
                  <span>Explore Platform Features</span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-64 sm:h-80 lg:h-full min-h-[290px] lg:min-h-[410px] rounded-2xl overflow-hidden border border-white/15 bg-[#081b47]">
                {!heroImgFailed ? (
                  <img
                    src="/images/partners_facility_command_1795782137229.jpg"
                    alt="Modern commercial multi-sport complex managed using LockACourt for Business"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center">
                    <Building2 className="w-10 h-10 text-[#38BDF8] mb-3" />
                    <p className="text-lg font-bold text-white">LockACourt for Business</p>
                    <p className="text-sm text-slate-300 mt-1 max-w-xs">
                      Reservations, court catalog, and staff controls in one facility portal.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Prominent Value Proposition Section */}
      <section
        data-testid="value-proposition-section"
        className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-white rounded-2xl border border-slate-200 p-8 sm:p-12 lg:p-14 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
            <div className="lg:col-span-6 space-y-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
                Accessible Platform Model
              </p>
              <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#051332] leading-[1.1] text-balance">
                Run Your Courts. Not Your IT Department.
              </h2>
              <p className="text-base text-slate-600 leading-relaxed">
                Everything you need to manage your sports facility, without the expense and complexity of building your own booking system.
              </p>
              <p className="text-sm text-slate-700 leading-relaxed">
                LockACourt operates on a straightforward commission-based business model tied to successful paid bookings rather than recurring software bills. Complete commission terms are disclosed openly before you create your business account.
              </p>
              <p className="text-sm font-bold text-[#051332]">
                We take care of the technology so you can focus on growing your business.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={onOpenPartnerRegister}
                  className="min-h-[48px] px-5 sm:px-7 py-3.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors cursor-pointer sm:whitespace-nowrap text-center w-full sm:w-auto max-w-full"
                >
                  <span>Become a LockACourt Partner</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              </div>
            </div>

            <div className="lg:col-span-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {VALUE_HIGHLIGHTS.map((item) => (
                  <div
                    key={item}
                    className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200/90 flex items-start gap-3"
                  >
                    <span className="w-5 h-5 rounded-md bg-blue-50 text-[#155DFB] flex items-center justify-center shrink-0 mt-0.5">
                      <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                    </span>
                    <span className="text-sm font-bold text-[#051332] leading-snug">{item}</span>
                  </div>
                ))}
              </div>

              <div className="p-4 rounded-xl bg-[#051332] text-slate-200 text-xs leading-relaxed space-y-1">
                <p className="font-bold text-white">Clear financial boundaries</p>
                <p>
                  Standard platform tools, hosting, and maintenance carry zero subscription charges. Third-party payment processing fees, payout fees, taxes, and external venue expenses remain separate and are never misrepresented as waived.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Business Pain Points */}
      <section className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Operational Clarity
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
              Built to replace manual court scheduling friction
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Sports clubs spend hours answering repetitive availability messages and reconciling manual booking logs. LockACourt organizes court scheduling into a single dependable workflow.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {painPoints.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.problem}
                  className="bg-[#F5F7FA] rounded-2xl border border-slate-200/90 p-6 space-y-3"
                >
                  <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 text-[#155DFB] flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-extrabold text-[#051332]">
                    {item.problem}
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {item.solution}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 4. Interactive Product Showcase */}
      <section className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Interactive Product Preview
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
              Inspect the portal workflows before you onboard
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Explore sample views of live management tools alongside upcoming financial settlement and equipment modules clearly marked by development status.
            </p>
          </div>

          <ProductShowcase />
        </div>
      </section>

      {/* 5. All Features Included Section (15 Audited Capabilities) */}
      <section id="platform-features" className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              All Standard Features Included
            </p>
            <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-[#051332] text-balance">
              Every Partner Gets the Full Experience.
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              No complicated subscription plans. No premium feature paywalls. Just one complete platform for your sports business.
            </p>
            <p className="text-xs sm:text-sm font-semibold text-slate-700">
              All standard features will be included without additional platform subscription charges when available.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {bentoFeatures.map((feat) => {
              const Icon = feat.icon;
              return (
                <div
                  key={feat.title}
                  className={`rounded-2xl border border-slate-200 bg-white p-6 sm:p-7 flex flex-col justify-between gap-4 ${
                    feat.spanTwo ? 'lg:col-span-2 bg-[#F5F7FA]/60' : ''
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#155DFB] flex items-center justify-center shrink-0">
                        <Icon className="w-5 h-5" />
                      </div>
                      <span
                        className={`text-xs font-bold whitespace-nowrap ${
                          feat.status.startsWith('Live')
                            ? 'text-emerald-700'
                            : feat.status.startsWith('Coming Soon')
                            ? 'text-amber-700'
                            : 'text-slate-600'
                        }`}
                      >
                        {feat.status}
                      </span>
                    </div>

                    <h3 className="text-lg font-extrabold text-[#051332]">
                      {feat.title}
                    </h3>

                    <p className="text-sm text-slate-600 leading-relaxed">
                      {feat.description}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6. Building Your Own System vs. LockACourt Comparison */}
      <section
        data-testid="build-vs-lockacourt-section"
        className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Infrastructure &amp; Operations Comparison
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
              Building your own system vs. running on LockACourt
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Compare managing custom software infrastructure in-house against operating on a managed SaaS reservation platform with zero upfront software charges.
            </p>
          </div>

          {/* Mobile Stacked Comparison Cards */}
          <div className="md:hidden space-y-3.5">
            {COMPARISON_ROWS.map((row) => (
              <div
                key={row.dimension}
                className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3"
              >
                <h3 className="text-sm font-extrabold text-[#051332] pb-2 border-b border-slate-100">
                  {row.dimension}
                </h3>
                <div className="space-y-1">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Building Your Own System
                  </p>
                  <div className="flex items-start gap-2 text-xs text-slate-600 leading-relaxed">
                    <Minus className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span>{row.diy}</span>
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-blue-50/40 border border-blue-100 space-y-1">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
                    LockACourt Managed Platform
                  </p>
                  <div className="flex items-start gap-2 text-xs font-medium text-[#051332] leading-relaxed">
                    <Check className="w-3.5 h-3.5 text-[#155DFB] shrink-0 mt-0.5" />
                    <span>{row.lockacourt}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop 3-Column Comparison Table */}
          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#051332] text-white text-xs sm:text-sm">
                    <th className="py-4 px-5 sm:px-6 font-bold w-1/4">Capability Area</th>
                    <th className="py-4 px-5 sm:px-6 font-bold w-[37.5%] text-slate-300">
                      Building &amp; Maintaining Your Own System
                    </th>
                    <th className="py-4 px-5 sm:px-6 font-bold w-[37.5%] text-blue-300">
                      LockACourt Managed Platform
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs sm:text-sm">
                  {COMPARISON_ROWS.map((row) => (
                    <tr key={row.dimension} className="hover:bg-slate-50/70">
                      <td className="py-4 px-5 sm:px-6 font-extrabold text-[#051332] align-top">
                        {row.dimension}
                      </td>
                      <td className="py-4 px-5 sm:px-6 text-slate-600 align-top">
                        <div className="flex items-start gap-2.5">
                          <Minus className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                          <span>{row.diy}</span>
                        </div>
                      </td>
                      <td className="py-4 px-5 sm:px-6 text-[#051332] font-medium align-top bg-blue-50/25">
                        <div className="flex items-start gap-2.5">
                          <Check className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
                          <span>{row.lockacourt}</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* 7. Court Utilization & Gross Revenue Potential Calculator */}
      <section className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Capacity Planning
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
              Model your court utilization potential
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Estimate monthly gross court rental potential across your courts and daily operating hours.
            </p>
          </div>

          <UtilizationCalculator />
        </div>
      </section>

      {/* 8. Partner Onboarding Roadmap */}
      <section className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div className="space-y-2.5 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
                Partner Onboarding Roadmap
              </p>
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
                How to become a LockACourt partner
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                Set up your business profile, venue, and courts cleanly in minutes. Payment processing remains separate from initial registration and requires merchant verification.
              </p>
            </div>

            <button
              type="button"
              onClick={onOpenPartnerRegister}
              className="min-h-[44px] px-5 sm:px-6 py-3 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer sm:whitespace-nowrap text-center w-full sm:w-auto max-w-full self-start md:self-auto"
            >
              <span>Become a LockACourt Partner</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-6">
            {onboardingSteps.map((s) => (
              <div key={s.step} className="pt-5 border-t border-slate-300/80 space-y-2">
                <span className="block text-sm font-mono font-bold text-[#155DFB] tabular-nums">
                  {s.step}.
                </span>
                <h3 className="text-base font-extrabold text-[#051332]">
                  {s.title}
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {s.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 9. Expandable Partner FAQ */}
      <section className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Frequently Asked Questions
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
              Answers for prospective facility partners
            </h2>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-200">
            {PARTNER_FAQS.map((faq, idx) => {
              const isOpen = openFaqIndex === idx;
              return (
                <div key={faq.question}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                    className="w-full px-6 py-5 text-left flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors cursor-pointer"
                  >
                    <span className="text-sm sm:text-base font-bold text-[#051332]">
                      {faq.question}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-500 shrink-0 transition-transform duration-200 ${
                        isOpen ? 'rotate-180 text-[#155DFB]' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-6 pb-5 text-sm text-slate-600 leading-relaxed">
                      {faq.answer}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 10. Final Conversion Banner */}
      <section className="py-16 sm:py-20 bg-[#F5F7FA]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl bg-[#051332] text-white p-8 sm:p-12 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-balance">
                Ready to simplify bookings for your courts?
              </h2>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                Create your LockACourt partner account to configure your facility, publish active courts, and manage reservations without setup fees or monthly subscriptions.
              </p>
            </div>

            <button
              type="button"
              onClick={onOpenPartnerRegister}
              className="min-h-[48px] px-5 sm:px-7 py-3.5 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors cursor-pointer sm:whitespace-nowrap text-center w-full sm:w-auto max-w-full self-start lg:self-auto"
            >
              <span>Become a LockACourt Partner</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
