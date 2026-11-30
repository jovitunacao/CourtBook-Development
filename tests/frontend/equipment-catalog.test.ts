import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  EQUIPMENT_IMAGE_CATEGORIES,
  EquipmentCategoryKey,
  getEquipmentCategoryByKey,
  inferEquipmentCategoryKey,
  resolveEquipmentDisplayImage,
} from '../../src/data/equipmentImageLibrary';
import {
  formatEquipmentMutationError,
  isMigration006AMissingError,
} from '../../src/lib/equipmentService';

const REQUIRED_CATEGORY_KEYS: EquipmentCategoryKey[] = [
  'badminton_racket',
  'badminton_shuttlecock',
  'pickleball_paddle',
  'pickleball_ball',
  'tennis_racket',
  'tennis_ball',
  'basketball',
  'volleyball',
  'table_tennis_paddle',
  'table_tennis_ball',
  'squash_racket',
  'squash_ball',
  'sports_net',
  'sports_towel',
  'other_equipment',
  'generic_consumable',
];

function run() {
  console.log('Running Stage 4.2.7 Equipment Image Library & Catalog Unit Tests...');

  // 1. Validate exact 16 required categories and non-duplicate keys/paths
  assert.equal(EQUIPMENT_IMAGE_CATEGORIES.length, 16, 'Must define exactly 16 equipment categories');
  const seenKeys = new Set<string>();
  const seenPaths = new Set<string>();

  for (const requiredKey of REQUIRED_CATEGORY_KEYS) {
    const found = EQUIPMENT_IMAGE_CATEGORIES.find((c) => c.key === requiredKey);
    assert.ok(found, `Missing required category: ${requiredKey}`);
  }

  let totalSvgBytes = 0;
  for (const cat of EQUIPMENT_IMAGE_CATEGORIES) {
    assert.ok(!seenKeys.has(cat.key), `Duplicate category key: ${cat.key}`);
    assert.ok(!seenPaths.has(cat.imagePath), `Duplicate category imagePath: ${cat.imagePath}`);
    seenKeys.add(cat.key);
    seenPaths.add(cat.imagePath);

    assert.ok(cat.imagePath.startsWith('/assets/equipment/'), `Asset path must be under /assets/equipment/: ${cat.imagePath}`);
    assert.ok(cat.imagePath.endsWith('.svg'), `Asset must be SVG: ${cat.imagePath}`);
    const diskPath = path.resolve(process.cwd(), 'public', cat.imagePath.replace(/^\//, ''));
    assert.ok(fs.existsSync(diskPath), `Missing SVG file on disk: ${diskPath}`);

    const svgBytes = fs.readFileSync(diskPath);
    totalSvgBytes += svgBytes.byteLength;
    const svgText = svgBytes.toString('utf8');
    assert.ok(svgText.includes('<svg'), `Invalid SVG markup in ${cat.imagePath}`);
    assert.ok(svgBytes.byteLength > 200 && svgBytes.byteLength < 15000, `Unexpected SVG byte size in ${cat.imagePath}: ${svgBytes.byteLength}`);
  }
  console.log(`  [PASS] All 16 category SVG assets verified on disk (${totalSvgBytes} bytes total)`);

  // 2. Deterministic category inference & custom owner names
  assert.equal(
    inferEquipmentCategoryKey({ itemName: 'Yonex Astrox 99 Tour', itemType: 'rental', sportTypes: ['Badminton'] }),
    'badminton_racket'
  );
  assert.equal(
    inferEquipmentCategoryKey({ itemName: 'Franklin X-40 Outdoor Tub', itemType: 'consumable', sportTypes: ['Pickleball'] }),
    'pickleball_ball'
  );
  assert.equal(
    inferEquipmentCategoryKey({ itemName: 'Joola Perseus 16mm Paddle', itemType: 'rental', sportTypes: ['Pickleball'] }),
    'pickleball_paddle'
  );
  assert.equal(
    inferEquipmentCategoryKey({ itemName: 'Victor Overgrip Pack', itemType: 'consumable', sportTypes: ['Badminton'] }),
    'generic_consumable'
  );
  assert.equal(
    inferEquipmentCategoryKey({
      explicitCategoryKey: 'sports_towel',
      itemName: 'Yonex Astrox Tour',
      itemType: 'rental',
      sportTypes: ['Badminton'],
    }),
    'sports_towel',
    'Explicit category key must override heuristic keyword matching'
  );
  assert.equal(
    inferEquipmentCategoryKey({ itemName: 'Unlabeled Mystery Gear', itemType: 'rental', sportTypes: [] }),
    'other_equipment'
  );
  assert.equal(
    inferEquipmentCategoryKey({ itemName: 'Electrolyte Refill', itemType: 'consumable', sportTypes: [] }),
    'generic_consumable'
  );

  // 3. Safe image resolution & fallback integrity
  const resolved = resolveEquipmentDisplayImage({
    explicitCategoryKey: 'tennis_racket',
    itemName: 'Wilson Blade 98',
    itemType: 'rental',
    sportTypes: ['Tennis'],
    legacyImageUrl: 'invalid-local-path',
  });
  assert.equal(resolved.src, '/assets/equipment/tennis-racket.svg');
  assert.equal(resolved.fallbackSrc, '/assets/equipment/tennis-racket.svg');
  assert.ok(resolved.alt.includes('Wilson Blade 98'));

  const unknownCat = getEquipmentCategoryByKey('non_existent_key');
  assert.equal(unknownCat.key, 'other_equipment');
  console.log('  [PASS] Category inference, explicit hints & safe fallback paths verified');

  // 4. Migration 006A error classification & friendly SQL error mapping
  assert.equal(isMigration006AMissingError({ code: '42P01', message: 'relation "facility_equipment_items" does not exist' }), true);
  assert.equal(isMigration006AMissingError({ code: 'PGRST205', message: 'Could not find the table public.facility_equipment_items' }), true);
  assert.equal(isMigration006AMissingError({ code: 'PGRST202', message: 'Could not find the function create_facility_equipment_item' }), true);
  assert.equal(isMigration006AMissingError({ code: '42883', message: 'function create_facility_equipment_item does not exist' }), true);
  assert.equal(isMigration006AMissingError({ code: 'P0001', message: 'Access denied' }), false);

  assert.ok(
    formatEquipmentMutationError('Consumables must use "per_unit" pricing mode', 'fallback')
      .toLowerCase()
      .includes('per unit')
  );
  assert.ok(
    formatEquipmentMutationError('Cannot apply adjustment causing negative inventory', 'fallback')
      .toLowerCase()
      .includes('below zero')
  );
  assert.ok(
    formatEquipmentMutationError('Access denied: owner or admin required', 'fallback')
      .toLowerCase()
      .includes('owners or administrators')
  );
  console.log('  [PASS] Migration 006A error classification & RPC error mapping verified');
  console.log('\nALL EQUIPMENT CATALOG UNIT TESTS PASSED!');
}

run();
