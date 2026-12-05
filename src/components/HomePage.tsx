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
import { SPORTS_REGISTRY } from '../data/sportsRegistry';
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
  bannerUrl: string;
}

export const HomePage: React.FC<HomePageProps> = ({
  onStartBooking,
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
  const [failedSportIds, setFailedSportIds] = useState<Record<string, boolean>>({});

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
          bannerUrl: reg.bannerUrl,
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
        bannerUrl: '/images/sport_indoor_court_card_1795782138574.jpg',
      });
    }

    return cards;
  }, [facilities, courts, sportCounts]);

  const handleFindCourt = () => {
    if (onStartBooking) {
      onStartBooking();
      return;
    }
    navigate('/book/sport');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleExploreBusiness = () => {
    navigate('/partners');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectSportCard = (sportName: string) => {
    setSelectedLocation(null);
    setSelectedSport(sportName);
    navigate('/book/venues');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const benefits = [
    {
      icon: CalendarCheck,
      title: 'Convenient online reservations',
      description:
        'Browse open court hours from any phone or desktop without waiting for chat replies or manual schedule checks.',
      spanTwo: true,
    },
    {
      icon: Clock,
      title: 'Court and schedule discovery',
      description:
        'Filter active sports venues by sport category, city, court surface, and real-time hourly slot availability.',
      spanTwo: false,
    },
    {
      icon: Receipt,
      title: 'Transparent hourly pricing',
      description:
        'Review exact per-hour court rates and total session costs upfront before entering your guest contact details.',
      spanTwo: false,
    },
    {
      icon: UserCheck,
      title: 'Guest reservations without sign-up',
      description:
        'Players can reserve courts using just their name and contact information — no mandatory account creation required.',
      spanTwo: false,
    },
    {
      icon: CheckCircle2,
      title: 'Digital booking confirmation',
      description:
        'Receive a clear reservation reference code, schedule breakdown, and downloadable calendar event immediately.',
      spanTwo: false,
    },
  ];

  const steps = [
    {
      num: '01.',
      title: 'Discover your venue.',
      description:
        'Choose your sport, filter by city or region, and compare active courts and hourly pricing across verified venues.',
    },
    {
      num: '02.',
      title: 'Choose your schedule.',
      description:
        'Pick your preferred court, select any available date and session length, and claim an open time slot.',
    },
    {
      num: '03.',
      title: 'Reserve and play.',
      description:
        'Submit your guest booking details, save your digital confirmation pass, and arrive ready to play.',
    },
  ];

  return (
    <div className="bg-white text-[#051332]">
      {/* 1. Customer Hero Section — Strategic Midnight Navy Brand Stage */}
      <section className="relative bg-[#051332] text-white border-b border-white/10 overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 right-0 w-[540px] h-[540px] rounded-full bg-[#155DFB]/15 blur-3xl"
        />
        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16 lg:py-22">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Proposition & Actions */}
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-bold tracking-wider uppercase text-[#38BDF8]">
                  LockACourt · Less Waiting. More Playing.
                </p>

                <h1 className="text-[clamp(2.25rem,4.2vw,3.75rem)] font-extrabold tracking-tight text-white leading-[1.06] text-balance">
                  Your Next Game. Just a Few Taps Away.
                </h1>

                <p className="text-base sm:text-lg text-slate-300 leading-relaxed max-w-xl">
                  Discover sports venues, find your perfect schedule and spend more time doing what you love.
                </p>
              </div>

              <div className="space-y-3 pt-1">
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <button
                    type="button"
                    data-testid="hero-get-started-cta"
                    onClick={handleFindCourt}
                    className="min-h-[48px] px-7 py-3.5 bg-[#155DFB] hover:bg-[#2a6eff] active:bg-[#104ad6] text-white font-bold text-base rounded-xl shadow-md transition-colors inline-flex items-center justify-center gap-2.5 cursor-pointer whitespace-nowrap"
                  >
                    <span>Find Your Court</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    data-testid="hero-for-owners-cta"
                    onClick={handleExploreBusiness}
                    className="min-h-[48px] px-6 py-3.5 bg-white/10 hover:bg-white/15 text-white border border-white/20 font-semibold text-sm rounded-xl transition-colors inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <span>For Sports Facility Owners</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  <p className="text-sm text-[#A3E635] font-semibold">
                    No account required to book.
                  </p>
                  <button
                    type="button"
                    data-testid="hero-find-booking-cta"
                    onClick={() => {
                      navigate('/find-booking');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="text-sm font-semibold text-[#38BDF8] hover:text-white underline underline-offset-4 transition-colors cursor-pointer"
                  >
                    Already booked? Find My Booking
                  </button>
                </div>
              </div>
            </div>

            {/* Right Dominant Architectural Court Visual */}
            <div className="lg:col-span-6">
              <div className="relative h-64 sm:h-80 lg:h-full min-h-[290px] lg:min-h-[420px] rounded-2xl overflow-hidden border border-white/15 bg-[#081b47] shadow-2xl">
                {!heroImageError ? (
                  <img
                    src="/images/hero_lockacourt_premier_1795782137344.jpg"
                    alt="Premier sunlit multi-sport pickleball and tennis courts available to reserve on LockACourt"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImageError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-[#051332] via-[#081b47] to-[#155DFB]/40 flex flex-col items-center justify-center p-8 text-center text-white">
                    <CalendarCheck className="w-10 h-10 text-[#38BDF8] mb-3" />
                    <p className="font-bold text-lg">LockACourt Venues</p>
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

      {/* 2. Sports Discovery Section */}
      <section id="available-sports" className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2.5 max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#155DFB]">
                Sports Discovery
              </p>
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
                Active sports open for reservation
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                Choose a sport below to browse venues with active courts, or start from Step 1 to filter by city or region.
              </p>
            </div>
          </div>

          {isLoadingFacilities ? (
            <div
              data-testid="homepage-sports-loading"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6"
            >
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="bg-white rounded-2xl border border-slate-200 overflow-hidden animate-pulse"
                >
                  <div className="aspect-[4/3] bg-slate-200" />
                  <div className="p-6 space-y-3">
                    <div className="h-3.5 w-28 bg-slate-200 rounded" />
                    <div className="h-6 w-40 bg-slate-200 rounded" />
                    <div className="h-10 w-full bg-slate-100 rounded" />
                  </div>
                </div>
              ))}
            </div>
          ) : availableSports.length === 0 ? (
            <div
              data-testid="homepage-sports-empty"
              className="bg-white rounded-2xl border border-slate-200 p-8 text-center max-w-xl mx-auto space-y-4"
            >
              <h3 className="text-lg font-bold text-[#051332]">
                No public sports inventory currently listed
              </h3>
              <p className="text-sm text-slate-600">
                No active public venues have published enabled courts yet. You can still start the guided booking flow or check back soon.
              </p>
              <button
                type="button"
                onClick={handleFindCourt}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer"
              >
                <span>Open Booking Workflow</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div
              data-testid="homepage-available-sports-grid"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6"
            >
              {availableSports.map((sport) => {
                const imgFailed = Boolean(failedSportIds[sport.id]);
                return (
                  <button
                    key={sport.id}
                    type="button"
                    data-testid={`homepage-sport-card-${sport.id}`}
                    onClick={() => handleSelectSportCard(sport.name)}
                    className="text-left bg-white rounded-2xl border border-slate-200 hover:border-[#155DFB] overflow-hidden transition-colors flex flex-col justify-between group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155DFB]"
                  >
                    <div>
                      <div className="aspect-[4/3] w-full overflow-hidden bg-[#051332] relative">
                        {!imgFailed ? (
                          <img
                            src={sport.bannerUrl}
                            alt={`${sport.name} court surface available to book on LockACourt`}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setFailedSportIds((prev) => ({ ...prev, [sport.id]: true }))
                            }
                            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-br from-[#051332] to-slate-800 flex items-center justify-center p-6 text-white font-bold text-lg">
                            {sport.name}
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-[#051332]/65 via-transparent to-transparent" />
                      </div>

                      <div className="p-6 space-y-2.5">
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

                        <h3 className="text-xl font-extrabold text-[#051332] group-hover:text-[#155DFB] transition-colors">
                          {sport.name}
                        </h3>

                        <p className="text-sm text-slate-600 leading-relaxed line-clamp-2">
                          {sport.tagline}
                        </p>
                      </div>
                    </div>

                    <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-between text-xs font-bold">
                      <span className="text-slate-500 font-medium truncate max-w-[180px]">
                        {sport.surface}
                      </span>
                      <span className="text-[#155DFB] group-hover:text-[#104ad6] inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                        <span>Browse venues</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 3. How It Works Section */}
      <section className="py-16 sm:py-22 bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#155DFB]">
              How It Works
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
              From venue discovery to confirmed court time in three steps
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {steps.map((step) => (
              <div
                key={step.num}
                className="pt-6 border-t-2 border-slate-200 space-y-2.5"
              >
                <span className="block text-sm font-mono font-bold text-[#155DFB] tabular-nums">
                  {step.num}
                </span>
                <h3 className="text-lg font-extrabold text-[#051332]">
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

      {/* 4. Customer Benefits Bento Section */}
      <section className="py-16 sm:py-22 bg-[#F5F7FA] border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-2.5 max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#155DFB]">
              Built for Players
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#051332] text-balance">
              Simple scheduling built around how you play
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {benefits.map((benefit) => {
              const Icon = benefit.icon;
              return (
                <div
                  key={benefit.title}
                  className={`bg-white rounded-2xl border border-slate-200 p-6 sm:p-7 space-y-3 ${
                    benefit.spanTwo ? 'lg:col-span-2' : ''
                  }`}
                >
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#155DFB] flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-extrabold text-[#051332]">
                    {benefit.title}
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed max-w-xl">
                    {benefit.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 5. Business Teaser Section */}
      <section id="for-owners" className="py-16 sm:py-22 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl border border-slate-200 bg-[#051332] text-white overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-7 p-8 sm:p-12 lg:p-14 flex flex-col justify-center space-y-6">
              <div className="space-y-3">
                <p className="text-xs font-bold uppercase tracking-wider text-[#38BDF8]">
                  LockACourt for Business · Operated by{' '}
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
                  Your Courts Deserve Smarter Management.
                </h2>
                <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-xl">
                  Centralize your court schedules, replace manual Messenger booking threads with real-time availability, and run your facility with zero setup or monthly subscription fees.
                </p>
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  data-testid="explore-business-cta"
                  onClick={handleExploreBusiness}
                  className="min-h-[48px] px-6 py-3 rounded-xl bg-[#155DFB] hover:bg-[#2a6eff] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Building2 className="w-4 h-4" />
                  <span>Explore LockACourt for Business</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="lg:col-span-5 relative min-h-[260px] lg:min-h-[340px] bg-[#081b47]">
              {!ownerImageError ? (
                <img
                  src="/images/partners_facility_command_1795782137229.jpg"
                  alt="Modern multi-court indoor sports arena managed with LockACourt for Business"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() => setOwnerImageError(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center text-slate-300">
                  <Building2 className="w-10 h-10 text-[#38BDF8] mb-3" />
                  <p className="text-sm font-bold text-white">LockACourt for Business</p>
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
