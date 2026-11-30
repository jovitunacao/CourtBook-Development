// =============================================================================
// LockACourt — Shared Default Equipment Image Library (Stage 4.2.7 Addendum)
// Static bundled assets under public/assets/equipment/
// Reused seamlessly across owner catalog management & future customer rental flows.
// Zero tenant Storage uploads or Base64 records required.
// =============================================================================

export type EquipmentCategoryKey =
  | 'badminton_racket'
  | 'badminton_shuttlecock'
  | 'pickleball_paddle'
  | 'pickleball_ball'
  | 'tennis_racket'
  | 'tennis_ball'
  | 'basketball'
  | 'volleyball'
  | 'table_tennis_paddle'
  | 'table_tennis_ball'
  | 'squash_racket'
  | 'squash_ball'
  | 'sports_net'
  | 'sports_towel'
  | 'other_equipment'
  | 'generic_consumable';

export interface EquipmentImageCategory {
  key: EquipmentCategoryKey;
  label: string;
  imagePath: string;
  alt: string;
  defaultItemType: 'rental' | 'consumable';
  suggestedPricingMode: 'per_hour' | 'per_booking' | 'per_unit';
  suggestedSportTypes: string[];
  keywords: string[];
}

export const EQUIPMENT_IMAGE_CATEGORIES: readonly EquipmentImageCategory[] = [
  {
    key: 'badminton_racket',
    label: 'Badminton Racket',
    imagePath: '/assets/equipment/badminton-racket.svg',
    alt: 'Badminton racket illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: ['Badminton'],
    keywords: ['badminton racket', 'badminton racquet', 'yonex', 'li-ning', 'victor racket'],
  },
  {
    key: 'badminton_shuttlecock',
    label: 'Badminton Shuttlecock',
    imagePath: '/assets/equipment/badminton-shuttlecock.svg',
    alt: 'Badminton shuttlecock illustration',
    defaultItemType: 'consumable',
    suggestedPricingMode: 'per_unit',
    suggestedSportTypes: ['Badminton'],
    keywords: ['shuttlecock', 'shuttle', 'birdie', 'feather tube', 'nylon shuttle'],
  },
  {
    key: 'pickleball_paddle',
    label: 'Pickleball Paddle',
    imagePath: '/assets/equipment/pickleball-paddle.svg',
    alt: 'Pickleball paddle illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: ['Pickleball'],
    keywords: ['pickleball paddle', 'carbon paddle', 'composite paddle', 'paddle'],
  },
  {
    key: 'pickleball_ball',
    label: 'Pickleball Ball',
    imagePath: '/assets/equipment/pickleball-ball.svg',
    alt: 'Pickleball ball illustration',
    defaultItemType: 'consumable',
    suggestedPricingMode: 'per_unit',
    suggestedSportTypes: ['Pickleball'],
    keywords: ['pickleball ball', 'outdoor pickleball', 'indoor pickleball', 'franklin x-40'],
  },
  {
    key: 'tennis_racket',
    label: 'Tennis Racket',
    imagePath: '/assets/equipment/tennis-racket.svg',
    alt: 'Tennis racket illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_hour',
    suggestedSportTypes: ['Tennis'],
    keywords: ['tennis racket', 'tennis racquet'],
  },
  {
    key: 'tennis_ball',
    label: 'Tennis Ball',
    imagePath: '/assets/equipment/tennis-ball.svg',
    alt: 'Tennis ball illustration',
    defaultItemType: 'consumable',
    suggestedPricingMode: 'per_unit',
    suggestedSportTypes: ['Tennis'],
    keywords: ['tennis ball', 'tennis can', 'pressurized ball'],
  },
  {
    key: 'basketball',
    label: 'Basketball',
    imagePath: '/assets/equipment/basketball.svg',
    alt: 'Basketball illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: ['Basketball'],
    keywords: ['basketball', 'spalding', 'molten basketball'],
  },
  {
    key: 'volleyball',
    label: 'Volleyball',
    imagePath: '/assets/equipment/volleyball.svg',
    alt: 'Volleyball illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: ['Volleyball'],
    keywords: ['volleyball', 'mikasa'],
  },
  {
    key: 'table_tennis_paddle',
    label: 'Table Tennis Paddle',
    imagePath: '/assets/equipment/table-tennis-paddle.svg',
    alt: 'Table tennis paddle illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: ['Table Tennis'],
    keywords: ['table tennis paddle', 'ping pong paddle', 'ping pong bat', 'table tennis bat'],
  },
  {
    key: 'table_tennis_ball',
    label: 'Table Tennis Ball',
    imagePath: '/assets/equipment/table-tennis-ball.svg',
    alt: 'Table tennis ball illustration',
    defaultItemType: 'consumable',
    suggestedPricingMode: 'per_unit',
    suggestedSportTypes: ['Table Tennis'],
    keywords: ['table tennis ball', 'ping pong ball', '3-star ball'],
  },
  {
    key: 'squash_racket',
    label: 'Squash Racket',
    imagePath: '/assets/equipment/squash-racket.svg',
    alt: 'Squash racket illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_hour',
    suggestedSportTypes: ['Squash'],
    keywords: ['squash racket', 'squash racquet'],
  },
  {
    key: 'squash_ball',
    label: 'Squash Ball',
    imagePath: '/assets/equipment/squash-ball.svg',
    alt: 'Squash ball illustration',
    defaultItemType: 'consumable',
    suggestedPricingMode: 'per_unit',
    suggestedSportTypes: ['Squash'],
    keywords: ['squash ball', 'double yellow dot'],
  },
  {
    key: 'sports_net',
    label: 'Sports Net',
    imagePath: '/assets/equipment/sports-net.svg',
    alt: 'Sports net illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: ['Pickleball', 'Badminton', 'Volleyball'],
    keywords: ['net', 'portable net', 'badminton net', 'pickleball net', 'volleyball net'],
  },
  {
    key: 'sports_towel',
    label: 'Sports Towel',
    imagePath: '/assets/equipment/sports-towel.svg',
    alt: 'Sports towel illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: [],
    keywords: ['towel', 'microfiber towel', 'court towel', 'cooling towel'],
  },
  {
    key: 'other_equipment',
    label: 'Other Sports Equipment',
    imagePath: '/assets/equipment/other-sports-equipment.svg',
    alt: 'Other sports equipment illustration',
    defaultItemType: 'rental',
    suggestedPricingMode: 'per_booking',
    suggestedSportTypes: [],
    keywords: ['cone', 'ball machine', 'agility', 'bag', 'gear', 'equipment', 'kit'],
  },
  {
    key: 'generic_consumable',
    label: 'Generic Consumable Item',
    imagePath: '/assets/equipment/generic-consumable.svg',
    alt: 'Generic consumable item illustration',
    defaultItemType: 'consumable',
    suggestedPricingMode: 'per_unit',
    suggestedSportTypes: [],
    keywords: ['overgrip', 'grip tape', 'water', 'electrolyte', 'wristband', 'tape', 'consumable', 'bottle'],
  },
] as const;

const CATEGORY_MAP: Record<EquipmentCategoryKey, EquipmentImageCategory> = EQUIPMENT_IMAGE_CATEGORIES.reduce(
  (acc, item) => {
    acc[item.key] = item;
    return acc;
  },
  {} as Record<EquipmentCategoryKey, EquipmentImageCategory>
);

export function getEquipmentCategoryByKey(key?: string | null): EquipmentImageCategory {
  if (key && key in CATEGORY_MAP) {
    return CATEGORY_MAP[key as EquipmentCategoryKey];
  }
  return CATEGORY_MAP.other_equipment;
}

/**
 * Deterministically infers an equipment category when no explicit database category column exists yet.
 */
export function inferEquipmentCategoryKey(params: {
  explicitCategoryKey?: EquipmentCategoryKey | null;
  itemName?: string;
  itemType?: 'rental' | 'consumable';
  sportTypes?: string[];
}): EquipmentCategoryKey {
  if (params.explicitCategoryKey && params.explicitCategoryKey in CATEGORY_MAP) {
    return params.explicitCategoryKey;
  }

  const nameLower = (params.itemName || '').toLowerCase();
  const sportsLower = (params.sportTypes || []).map((s) => s.toLowerCase());

  // 1. Direct exact / multi-word keyword match first (specific before generic)
  for (const cat of EQUIPMENT_IMAGE_CATEGORIES) {
    if (cat.key === 'other_equipment' || cat.key === 'generic_consumable') continue;
    if (cat.keywords.some((kw) => nameLower.includes(kw))) {
      return cat.key;
    }
  }

  // Check explicit consumable keywords (e.g. overgrip, grip tape, water bottle, wristband)
  if (CATEGORY_MAP.generic_consumable.keywords.some((kw) => nameLower.includes(kw))) {
    return 'generic_consumable';
  }

  // 2. Sport-contextual heuristics
  if (nameLower.includes('racket') || nameLower.includes('racquet')) {
    if (sportsLower.includes('tennis') || nameLower.includes('tennis')) return 'tennis_racket';
    if (sportsLower.includes('squash') || nameLower.includes('squash')) return 'squash_racket';
    return 'badminton_racket';
  }
  if (nameLower.includes('paddle') || nameLower.includes('bat')) {
    if (sportsLower.includes('table tennis') || nameLower.includes('table tennis') || nameLower.includes('ping pong')) {
      return 'table_tennis_paddle';
    }
    return 'pickleball_paddle';
  }
  if (nameLower.includes('ball')) {
    if (sportsLower.includes('pickleball')) return 'pickleball_ball';
    if (sportsLower.includes('tennis')) return 'tennis_ball';
    if (sportsLower.includes('table tennis')) return 'table_tennis_ball';
    if (sportsLower.includes('squash')) return 'squash_ball';
    if (sportsLower.includes('basketball')) return 'basketball';
    if (sportsLower.includes('volleyball')) return 'volleyball';
  }
  if (nameLower.includes('shuttle')) return 'badminton_shuttlecock';
  if (nameLower.includes('net')) return 'sports_net';
  if (nameLower.includes('towel')) return 'sports_towel';

  // 3. Fallback by sport type if item is consumable vs rental
  if (sportsLower.includes('basketball')) return 'basketball';
  if (sportsLower.includes('volleyball')) return 'volleyball';
  if (sportsLower.includes('pickleball')) {
    return params.itemType === 'consumable' ? 'pickleball_ball' : 'pickleball_paddle';
  }
  if (sportsLower.includes('badminton')) {
    return params.itemType === 'consumable' ? 'badminton_shuttlecock' : 'badminton_racket';
  }
  if (sportsLower.includes('tennis')) {
    return params.itemType === 'consumable' ? 'tennis_ball' : 'tennis_racket';
  }
  if (sportsLower.includes('table tennis')) {
    return params.itemType === 'consumable' ? 'table_tennis_ball' : 'table_tennis_paddle';
  }
  if (sportsLower.includes('squash')) {
    return params.itemType === 'consumable' ? 'squash_ball' : 'squash_racket';
  }

  return params.itemType === 'consumable' ? 'generic_consumable' : 'other_equipment';
}

export interface ResolvedEquipmentDisplayImage {
  category: EquipmentImageCategory;
  src: string;
  alt: string;
  fallbackSrc: string;
}

export function resolveEquipmentDisplayImage(params: {
  explicitCategoryKey?: EquipmentCategoryKey | null;
  itemName: string;
  itemType: 'rental' | 'consumable';
  sportTypes?: string[];
  legacyImageUrl?: string | null;
}): ResolvedEquipmentDisplayImage {
  const categoryKey = inferEquipmentCategoryKey(params);
  const category = getEquipmentCategoryByKey(categoryKey);
  const safeLegacy =
    params.legacyImageUrl &&
    (params.legacyImageUrl.startsWith('https://') || params.legacyImageUrl.startsWith('/assets/'))
      ? params.legacyImageUrl
      : null;

  return {
    category,
    src: safeLegacy || category.imagePath,
    alt: params.itemName ? `${params.itemName} (${category.label})` : category.alt,
    fallbackSrc: category.imagePath,
  };
}

// Client-side category preference map keyed by facilityId + itemId (non-authoritative UI hint)
const CATEGORY_STORAGE_PREFIX = 'lockacourt_equip_cat_v1_';

export function loadFacilityCategoryHints(facilityKey: string): Record<string, EquipmentCategoryKey> {
  if (typeof window === 'undefined' || !facilityKey) return {};
  try {
    const raw = window.localStorage.getItem(`${CATEGORY_STORAGE_PREFIX}${facilityKey}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, EquipmentCategoryKey>;
    }
    return {};
  } catch {
    return {};
  }
}

export function saveItemCategoryHint(
  facilityKey: string,
  itemId: string,
  categoryKey: EquipmentCategoryKey
): void {
  if (typeof window === 'undefined' || !facilityKey || !itemId) return;
  try {
    const existing = loadFacilityCategoryHints(facilityKey);
    existing[itemId] = categoryKey;
    window.localStorage.setItem(`${CATEGORY_STORAGE_PREFIX}${facilityKey}`, JSON.stringify(existing));
  } catch {
    // Ignore localStorage quota or private-mode restrictions
  }
}
