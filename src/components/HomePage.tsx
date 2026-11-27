import React, { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CalendarCheck,
  Clock,
  CheckCircle2,
  Receipt,
  UserCheck,
  Building2,
} from 'lucide-react';
import { FacilitySettings } from '../types/booking';
import { SPORTS_REGISTRY, SportDefinition } from '../data/sportsRegistry';
import { useCustomerBooking } from '../context/CustomerBookingContext';

interface HomePageProps {
  settings?: FacilitySettings;
  onStartBooking?: (courtId?: string) => void;
  onStartPartnerOnboarding?: () => void;
  onOpenAdmin?: () => void;
  activeReservationsCount?: number;
}

interface DisplaySportCard {
  id: string;
  name: string;
  tagline: string;
  surface: string;
  standardDurationMinutes: number;
  count: number;
  venueCount: number;
}

export const HomePage: React.FC<HomePageProps> = ({
  onStartBooking,
  onStartPartnerOnboarding,
}) => {
  const navigate = useNavigate();
  const {
    facilities,
    courts,
    sportCounts,
    isLoadingFacilities,
    setSelectedSport,
    setSelectedLocation,
  } = useCustomerBooking();

  const [heroImageError, setHeroImageError] = useState(false);
  const [ownerImageError, setOwnerImageError] = useState(false);

  // Derive available sports strictly from supported platform registry + active public inventory
  const availableSports = useMemo<DisplaySportCard[]>(() => {
    const activeFacilityIds = new Set(facilities.map((f) => f.id));
    const venuesBySport = new Map<string, Set<string>>();

    for (const c of courts) {
      if (!c.is_enabled || !c.sport_type || !activeFacilityIds.has(c.facility_id)) continue;
      const key = c.sport_type.trim().toLowerCase();
      if (!venuesBySport.has(key)) venuesBySport.set(key, new Set());
      venuesBySport.get(key)!.add(c.facility_id);
    }

    const cards: DisplaySportCard[] = [];
    const seen = new Set<string>();

    for (const reg of SPORTS_REGISTRY) {
      const key = reg.name.toLowerCase();
      const count = sportCounts[reg.id] ?? sportCounts[key] ?? 0;
      if (count > 0) {
        seen.add(key);
        cards.push({
          id: reg.id,
          name: reg.name,
          tagline: reg.tagline,
          surface: reg.popularSurfaces[0] || 'Regulation court surface',
          standardDurationMinutes: reg.standardDurationMinutes,
          count,
          venueCount: venuesBySport.get(key)?.size || 1,
        });
      }
    }

    // Include any additional active sport present in public inventory outside primary list
    for (const [key, venueSet] of venuesBySport.entries()) {
      if (seen.has(key)) continue;
      const count = sportCounts[key] || 0;
      if (count <= 0) continue;
      const sampleCourt = courts.find(
        (c) =>
          c.is_enabled &&
          c.sport_type &&
          c.sport_type.trim().toLowerCase() === key &&
          activeFacilityIds.has(c.facility_id)
      );
      const displayName = sampleCourt?.sport_type?.trim() || key;
      cards.push({
        id: key,
        name: displayName,
        tagline: `Active ${displayName.toLowerCase()} courts available for online reservation`,
        surface: sampleCourt?.surface_type || 'Standard Court Surface',
        standardDurationMinutes: 60,
        count,
        venueCount: venueSet.size,
      });
    }

    return cards;
  }, [facilities, courts, sportCounts]);

  const handleGetStarted = () => {
    if (onStartBooking) {
      onStartBooking();
      return;
    }
    navigate('/book/sport');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectSportCard = (sportName: string) => {
    setSelectedLocation(null);
    setSelectedSport(sportName);
    navigate('/book/venues');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePartnerCta = () => {
    if (onStartPartnerOnboarding) {
      onStartPartnerOnboarding();
      return;
    }
    navigate('/admin');
  };

  const benefits = [
    {
      icon: Clock,
      title: 'Real-time court availability',
      description:
        'Check open time slots against live venue operating hours and current bookings before locking in your match.',
    },
    {
      icon: CalendarCheck,
      title: 'Convenient online reservations',
      description:
        'Move seamlessly from choosing your sport and location to picking your court and session length on desktop or mobile.',
    },
    {
      icon: Receipt,
      title: 'Transparent court pricing',
      description:
        'View hourly court rates and calculated session totals upfront before you enter guest details.',
    },
    {
      icon: UserCheck,
      title: 'Guest booking without mandatory account registration',
      description:
        'Reserve courts directly with your name and contact details without creating a player password.',
    },
    {
      icon: CheckCircle2,
      title: 'Digital booking confirmation',
      description:
        'Receive a clear booking reference code along with venue directions and calendar export support.',
    },
  ];

  const steps = [
    {
      num: '01.',
      title: 'Find your court.',
      description:
        'Start with the sport you want to play, narrow down by city or region, and choose an active venue.',
    },
    {
      num: '02.',
      title: 'Choose your schedule.',
      description:
        'Pick your court, select any available date and session duration, and claim an open time slot.',
    },
    {
      num: '03.',
      title: 'Reserve and play.',
      description:
        'Complete guest booking details, confirm your reservation pass, and head straight to the court.',
    },
  ];

  return (
    <div className="bg-white text-slate-900">
      {/* 1. Hero Section */}
      <section className="border-b border-slate-200/80 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Copy & Single Primary Action */}
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-semibold tracking-wider uppercase text-blue-700">
                  LockaCourt · Sports Court Reservations
                </p>

                <h1 className="text-[clamp(2.25rem,4.2vw,3.75rem)] font-extrabold tracking-tight text-slate-900 leading-[1.08] text-balance">
                  Less Waiting. More Playing.
                </h1>

                <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                  Find your favorite sports courts, check real-time availability and reserve your next game — all in one place.
                </p>
              </div>

              <div className="space-y-2.5 pt-1">
                <div>
                  <button
                    type="button"
                    data-testid="hero-get-started-cta"
                    onClick={handleGetStarted}
                    className="min-h-[48px] px-7 py-3.5 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-base rounded-xl shadow-sm transition-colors inline-flex items-center justify-center gap-2.5 cursor-pointer"
                  >
                    <span>Let's Get Started</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
                <p className="text-sm text-slate-600 font-medium">
                  No account required to book.
                </p>
              </div>
            </div>

            {/* Right Dominant Architectural Court Visual */}
            <div className="lg:col-span-6">
              <div className="relative h-64 sm:h-80 lg:h-full min-h-[280px] lg:min-h-[400px] rounded-2xl overflow-hidden border border-slate-200 bg-slate-100">
                {!heroImageError ? (
                  <img
                    src="/images/hero_lockacourt_venue_1795779882920.jpg"
                    alt="Outdoor and covered multi-sport pickleball and tennis courts ready for play on LockaCourt"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImageError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-slate-900 via-blue-950 to-slate-800 flex flex-col items-center justify-center p-8 text-center text-white">
                    <CalendarCheck className="w-10 h-10 text-blue-300 mb-3" />
                    <p className="font-bold text-lg">LockaCourt Venues</p>
                    <p className="text-sm text-slate-300 max-w-xs mt-1">
                      Real-time court schedules across active sports facilities.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Available Sports Section */}
      <section id="available-sports" className="py-16 sm:py-20 bg-slate-50 border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
                Available Sports
              </p>
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 text-balance">
                Supported sports open for booking
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                Select a sport below to browse venues with active courts, or start from Step 1 to filter by city or region.
              </p>
            </div>
          </div>

          {isLoadingFacilities ? (
            <div
              data-testid="homepage-sports-loading"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5"
            >
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3 animate-pulse"
                >
                  <div className="h-4 w-24 bg-slate-200 rounded" />
                  <div className="h-6 w-40 bg-slate-200 rounded" />
                  <div className="h-10 w-full bg-slate-100 rounded" />
                </div>
              ))}
            </div>
          ) : availableSports.length === 0 ? (
            <div
              data-testid="homepage-sports-empty"
              className="bg-white rounded-2xl border border-slate-200 p-8 text-center max-w-xl mx-auto space-y-4"
            >
              <h3 className="text-lg font-bold text-slate-900">
                No public sports inventory currently listed
              </h3>
              <p className="text-sm text-slate-600">
                No active public venues have published enabled courts yet. You can still start the guided booking flow or check back soon.
              </p>
              <button
                type="button"
                onClick={handleGetStarted}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer"
              >
                <span>Open Booking Workflow</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div
              data-testid="homepage-available-sports-grid"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5"
            >
              {availableSports.map((sport) => (
                <button
                  key={sport.id}
                  type="button"
                  data-testid={`homepage-sport-card-${sport.id}`}
                  onClick={() => handleSelectSportCard(sport.name)}
                  className="text-left bg-white rounded-2xl border border-slate-200 hover:border-blue-400 p-6 transition-colors flex flex-col justify-between gap-5 group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <div className="space-y-2.5">
                    <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5 tabular-nums">
                      <span>
                        {sport.count} {sport.count === 1 ? 'court' : 'courts'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {sport.venueCount} {sport.venueCount === 1 ? 'venue' : 'venues'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{sport.standardDurationMinutes} min base</span>
                    </div>

                    <h3 className="text-xl font-extrabold text-slate-900 group-hover:text-blue-700 transition-colors">
                      {sport.name}
                    </h3>

                    <p className="text-sm text-slate-600 leading-relaxed line-clamp-2">
                      {sport.tagline}
                    </p>
                  </div>

                  <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs font-bold">
                    <span className="text-slate-500 font-medium truncate max-w-[180px]">
                      {sport.surface}
                    </span>
                    <span className="text-blue-600 group-hover:text-blue-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                      <span>Browse venues</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 3. How It Works Section */}
      <section className="py-16 sm:py-20 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
              How It Works
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 text-balance">
              From open search to confirmed court time in three steps
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {steps.map((step) => (
              <div
                key={step.num}
                className="pt-6 border-t border-slate-200 space-y-2.5"
              >
                <span className="block text-sm font-mono font-bold text-blue-700 tabular-nums">
                  {step.num}
                </span>
                <h3 className="text-lg font-extrabold text-slate-900">
                  {step.title}
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {step.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 4. Customer Benefits Section */}
      <section className="py-16 sm:py-20 bg-slate-50 border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
              Built for Players
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 text-balance">
              Clear scheduling without unnecessary steps
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {benefits.map((benefit, index) => {
              const Icon = benefit.icon;
              return (
                <div
                  key={benefit.title}
                  className={`bg-white rounded-2xl border border-slate-200 p-6 space-y-3 ${
                    index === 0 ? 'lg:col-span-2' : ''
                  }`}
                >
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-extrabold text-slate-900">
                    {benefit.title}
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {benefit.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 5. Court Owner Section */}
      <section id="for-owners" className="py-16 sm:py-20 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl border border-slate-200 bg-slate-900 text-white overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-7 p-8 sm:p-12 flex flex-col justify-center space-y-6">
              <div className="space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                  For Court Owners · Operated by{' '}
                  <a
                    href="https://aratreserve.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-2 hover:text-white"
                  >
                    AratReserve
                  </a>
                </p>
                <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white text-balance">
                  Own a Sports Facility?
                </h2>
                <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-xl">
                  Simplify your reservations, manage your courts and grow your business with LockaCourt.
                </p>
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  data-testid="become-partner-cta"
                  onClick={handlePartnerCta}
                  className="min-h-[48px] px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Building2 className="w-4 h-4" />
                  <span>Become a LockaCourt Partner</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="lg:col-span-5 relative min-h-[240px] lg:min-h-[320px] bg-slate-800">
              {!ownerImageError ? (
                <img
                  src="/images/owner_facility_showcase_1795779882897.jpg"
                  alt="Indoor multi-court badminton and sports facility managed with LockaCourt"
                  referrerPolicy="no-referrer"
                  onError={() => setOwnerImageError(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center text-slate-300">
                  <Building2 className="w-10 h-10 text-blue-400 mb-3" />
                  <p className="text-sm font-bold text-white">LockaCourt Partner Portal</p>
                  <p className="text-xs text-slate-400 mt-1">
                    Facility onboarding, court schedules, and staff management.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
