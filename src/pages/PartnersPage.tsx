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
    question: 'What is LockaCourt?',
    answer:
      'LockaCourt is an online sports court reservation and facility management platform operated by AratReserve. It helps players discover venues and book available court slots online while giving facility owners and staff a central portal to manage courts, operating hours, and bookings.',
  },
  {
    question: 'Who can become a LockaCourt partner?',
    answer:
      'Commercial sports facilities, pickleball and padel clubs, badminton halls, tennis centers, indoor multi-sport gyms, and community sports complexes can apply to register a business account and onboard their courts.',
  },
  {
    question: 'Can I manage multiple courts?',
    answer:
      'Yes. During onboarding and inside your facility settings, you can configure multiple courts across supported sports such as Pickleball, Badminton, Tennis, Padel, Basketball, Volleyball, and Squash, each with its own surface details and hourly rate.',
  },
  {
    question: 'Can I set my own court prices?',
    answer:
      'Yes. Court owners set their own per-hour rental rates and facility operating hours. Customers see your exact configured hourly rates and session totals before submitting a booking.',
  },
  {
    question: 'Can my staff manage reservations?',
    answer:
      'Yes. LockaCourt supports role-scoped access for owners, administrators, and staff members inside the protected management portal so teams can review, approve, decline, or cancel reservations per facility.',
  },
  {
    question: 'How does LockaCourt earn?',
    answer:
      'LockaCourt uses a success-based platform commission model on completed paid bookings. The exact commission rate, illustrative deduction breakdown, and acknowledgment terms are presented transparently inside the partner registration flow before you create an account.',
  },
  {
    question: 'Do customers need an account?',
    answer:
      'No. Players can browse venues, select a court and schedule, and complete a guest reservation with their name and contact details without creating a player password.',
  },
  {
    question: 'Can I offer equipment rentals?',
    answer:
      'Equipment rentals and booking add-ons are currently in development. The database catalog foundation is in place, while owner inventory tools and unified customer add-on checkout are scheduled for an upcoming release.',
  },
  {
    question: 'How will online payments work?',
    answer:
      'Online payment checkout architecture is built for supported local payment gateways, subject to merchant onboarding, regulatory verification, and live gateway credential activation. Creating a partner account does not automatically activate live payment processing.',
  },
  {
    question: 'How will owner payouts work?',
    answer:
      'Owner payouts remain disabled until merchant onboarding and payment processing activation are completed. Applicable payment processing fees, payout schedules, and fee allocations will be confirmed prior to live payment enablement.',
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
        'Accept structured court reservations from desktop and mobile devices through a guided guest booking journey with idempotent submission handling.',
      icon: Calendar,
      spanTwo: true,
    },
    {
      title: 'Real-time court availability',
      status: 'Live',
      description:
        'Check open time slots against facility operating hours in local Asia/Manila time before any slot is claimed.',
      icon: Clock,
      spanTwo: false,
    },
    {
      title: 'Centralized facility management',
      status: 'Live',
      description:
        'Switch cleanly across organizations and venues from one protected management portal.',
      icon: Building2,
      spanTwo: false,
    },
    {
      title: 'Staff roles and permissions',
      status: 'Live',
      description:
        'Enforce tenant isolation and role boundaries across owners, administrators, and venue staff.',
      icon: Users,
      spanTwo: false,
    },
    {
      title: 'Court pricing and operating hours',
      status: 'Live',
      description:
        'Configure per-court hourly rates, sport types, opening and closing hours, and instant vs. manual approval rules.',
      icon: SlidersHorizontal,
      spanTwo: false,
    },
    {
      title: 'Booking conflict prevention',
      status: 'Live',
      description:
        'Prevent double-bookings with database overlap constraints and automatic pending hold expiration.',
      icon: ShieldCheck,
      spanTwo: false,
    },
    {
      title: 'Digital booking confirmations',
      status: 'Live',
      description:
        'Issue reference-coded booking passes with schedule summaries and one-tap calendar exports.',
      icon: CheckCircle2,
      spanTwo: false,
    },
    {
      title: 'Business reporting',
      status: 'Live · Expanding',
      description:
        'View today’s confirmed bookings, daily gross totals, and filterable booking logs, with deeper financial settlement statements expanding.',
      icon: BarChart3,
      spanTwo: false,
    },
    {
      title: 'Integrated payment processing',
      status: 'Merchant Onboarding',
      description:
        'Checkout and webhook settlement infrastructure is prepared and remains subject to merchant onboarding, gateway credentials, and activation. Automatic payouts are disabled.',
      icon: CreditCard,
      spanTwo: true,
    },
    {
      title: 'Equipment rentals and add-ons',
      status: 'In Development',
      description:
        'Database catalog foundation is in place; owner equipment management and unified customer add-on checkout are under active development.',
      icon: Package,
      spanTwo: false,
    },
  ];

  const onboardingSteps = [
    {
      step: '01',
      title: 'Create your business account',
      description:
        'Review our partner terms, accept the commission agreement, and verify your business email address.',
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
        'Publish active courts to LockaCourt’s venue discovery workflow and manage reservations in your portal.',
    },
  ];

  return (
    <div className="bg-white text-[#101828]">
      {/* 1. Business Hero */}
      <section className="bg-[#101828] text-white border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20 lg:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                  LockaCourt for Business · Operated by AratReserve
                </p>

                <h1 className="text-[clamp(2.25rem,4.1vw,3.6rem)] font-extrabold tracking-tight text-white leading-[1.06] text-balance">
                  You Manage the Courts. We Simplify the Bookings.
                </h1>

                <p className="text-base sm:text-lg text-slate-300 leading-relaxed max-w-xl">
                  A smarter reservation and facility management platform built for sports businesses.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                <button
                  type="button"
                  data-testid="partners-register-cta"
                  onClick={onOpenPartnerRegister}
                  className="min-h-[48px] px-7 py-3.5 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Building2 className="w-4 h-4" />
                  <span>Become a LockaCourt Partner</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={scrollToFeatures}
                  className="min-h-[48px] px-6 py-3.5 rounded-xl bg-slate-800/80 hover:bg-slate-800 text-slate-100 border border-slate-700 font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>Explore Platform Features</span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-64 sm:h-80 lg:h-full min-h-[290px] lg:min-h-[410px] rounded-2xl overflow-hidden border border-slate-700/80 bg-slate-900">
                {!heroImgFailed ? (
                  <img
                    src="/images/partners_facility_command_1795782137229.jpg"
                    alt="Modern commercial multi-sport complex managed using LockaCourt for Business"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center">
                    <Building2 className="w-10 h-10 text-blue-400 mb-3" />
                    <p className="text-lg font-bold text-white">LockaCourt for Business</p>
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

      {/* 2. Business Pain Points */}
      <section className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Operational Clarity
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#101828] text-balance">
              Built to replace manual court scheduling friction
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Sports clubs spend hours answering repetitive availability messages and reconciling manual booking logs. LockaCourt organizes court scheduling into a single dependable workflow.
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
                  <h3 className="text-base font-extrabold text-[#101828]">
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

      {/* 3. Interactive Product Showcase */}
      <section className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Interactive Product Preview
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#101828] text-balance">
              Inspect the portal workflows before you onboard
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Explore sample views of live management tools alongside upcoming financial settlement and equipment modules clearly marked by development status.
            </p>
          </div>

          <ProductShowcase />
        </div>
      </section>

      {/* 4. Feature Bento Grid */}
      <section id="platform-features" className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Platform Capabilities
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#101828] text-balance">
              Everything your facility needs today, and what is coming next
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Each capability below reflects its verified production readiness status so you know exactly what is active upon onboarding.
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
                            : feat.status === 'Merchant Onboarding'
                            ? 'text-amber-700'
                            : 'text-slate-600'
                        }`}
                      >
                        {feat.status}
                      </span>
                    </div>

                    <h3 className="text-lg font-extrabold text-[#101828]">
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

      {/* 5. Court Utilization & Gross Revenue Potential Calculator */}
      <section className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Capacity Planning
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#101828] text-balance">
              Model your court utilization potential
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Estimate monthly gross court rental potential across your courts and daily operating hours.
            </p>
          </div>

          <UtilizationCalculator />
        </div>
      </section>

      {/* 6. Partner Onboarding Roadmap */}
      <section className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div className="space-y-2.5 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
                Partner Onboarding Roadmap
              </p>
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#101828] text-balance">
                How to become a LockaCourt partner
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                Set up your business profile, venue, and courts cleanly in minutes. Payment processing remains separate from initial registration and requires merchant verification.
              </p>
            </div>

            <button
              type="button"
              onClick={onOpenPartnerRegister}
              className="min-h-[44px] px-6 py-3 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap self-start md:self-auto"
            >
              <span>Become a LockaCourt Partner</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-6">
            {onboardingSteps.map((s) => (
              <div key={s.step} className="pt-5 border-t border-slate-200 space-y-2">
                <span className="block text-sm font-mono font-bold text-[#155DFB] tabular-nums">
                  {s.step}.
                </span>
                <h3 className="text-base font-extrabold text-[#101828]">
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

      {/* 7. Expandable Partner FAQ */}
      <section className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
              Frequently Asked Questions
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#101828] text-balance">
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
                    <span className="text-sm sm:text-base font-bold text-[#101828]">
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

      {/* 8. Final Conversion Banner */}
      <section className="py-16 sm:py-20 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl bg-[#101828] text-white p-8 sm:p-12 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-balance">
                Ready to simplify bookings for your courts?
              </h2>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                Create your LockaCourt partner account to configure your facility, publish active courts, and manage reservations from one portal.
              </p>
            </div>

            <button
              type="button"
              onClick={onOpenPartnerRegister}
              className="min-h-[48px] px-7 py-3.5 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap self-start lg:self-auto"
            >
              <span>Become a LockaCourt Partner</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
