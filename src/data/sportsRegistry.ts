// ==============================================================================
// LockaCourt (AratReserve) — Sports Category Registry & Taxonomy
// File: src/data/sportsRegistry.ts
// ==============================================================================

export interface SportDefinition {
  id: string;
  name: string;
  tagline: string;
  iconName: string;
  standardDurationMinutes: number;
  popularSurfaces: string[];
  bannerUrl: string;
}

export const SPORTS_REGISTRY: SportDefinition[] = [
  {
    id: 'pickleball',
    name: 'Pickleball',
    tagline: 'Fast-paced, dynamic racket sport for doubles and singles play',
    iconName: 'Activity',
    standardDurationMinutes: 60,
    popularSurfaces: ['Cushioned Acrylic', 'Pro Modular Tiles', 'Indoor Hardwood'],
    bannerUrl: '/images/sport_pickleball_card_1795782137680.jpg',
  },
  {
    id: 'badminton',
    name: 'Badminton',
    tagline: 'High-speed Olympic shuttlecock sport with professional vinyl matting',
    iconName: 'Zap',
    standardDurationMinutes: 60,
    popularSurfaces: ['BWF Standard Green Mat', 'Indoor Hardwood', 'PVC Cushion'],
    bannerUrl: '/images/sport_badminton_card_1795782137580.jpg',
  },
  {
    id: 'tennis',
    name: 'Tennis',
    tagline: 'Classic full-court lawn, clay, and hardcourt competition',
    iconName: 'Trophy',
    standardDurationMinutes: 60,
    popularSurfaces: ['DecoTurf Hard Court', 'Red Clay', 'Synthetic Grass'],
    bannerUrl: '/images/sport_tennis_arena_card_1795782137976.jpg',
  },
  {
    id: 'padel',
    name: 'Padel',
    tagline: 'Enclosed glass court racket sport combining tennis and squash tactics',
    iconName: 'Layers',
    standardDurationMinutes: 60,
    popularSurfaces: ['Monofilament Synthetic Turf', 'Sand-Dressed Turf'],
    bannerUrl: '/images/sport_tennis_arena_card_1795782137976.jpg',
  },
  {
    id: 'basketball',
    name: 'Basketball',
    tagline: 'FIBA full-court and 3x3 half-court with regulation breakaway rims',
    iconName: 'CircleDot',
    standardDurationMinutes: 60,
    popularSurfaces: ['Maple Hardwood', 'High-Impact Polypropylene', 'Asphalt Hardcourt'],
    bannerUrl: '/images/sport_indoor_court_card_1795782138574.jpg',
  },
  {
    id: 'volleyball',
    name: 'Volleyball',
    tagline: 'Indoor hardwood and beach sand volleyball courts',
    iconName: 'Flame',
    standardDurationMinutes: 60,
    popularSurfaces: ['Teraflex Sport Floor', 'Indoor Hardwood', 'Sand'],
    bannerUrl: '/images/sport_indoor_court_card_1795782138574.jpg',
  },
  {
    id: 'squash',
    name: 'Squash',
    tagline: 'High-intensity enclosed four-walled racket sport',
    iconName: 'Box',
    standardDurationMinutes: 45,
    popularSurfaces: ['Parquet Hardwood Floor', 'Plaster Backwall'],
    bannerUrl: '/images/sport_badminton_card_1795782137580.jpg',
  },
];

export function normalizeSportName(sport: string): string {
  const clean = sport.trim().toLowerCase();
  const found = SPORTS_REGISTRY.find((s) => s.id === clean || s.name.toLowerCase() === clean);
  return found ? found.name : sport;
}
