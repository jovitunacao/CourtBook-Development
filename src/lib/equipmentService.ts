import { supabase } from './supabaseClient';
import {
  inferEquipmentCategoryKey,
  loadFacilityCategoryHints,
  saveItemCategoryHint,
} from '../data/equipmentImageLibrary';
import type {
  AdjustEquipmentStockInput,
  CreateEquipmentItemInput,
  EquipmentAuditEventType,
  EquipmentCatalogSnapshot,
  EquipmentInventoryAuditEvent,
  EquipmentItemType,
  EquipmentPricingMode,
  FacilityEquipmentItem,
  UpdateEquipmentItemInput,
} from '../types/equipment';

interface RawEquipmentRow {
  id: string;
  organization_id: string;
  facility_id: string;
  name: string;
  description: string | null;
  item_type: EquipmentItemType;
  pricing_mode: EquipmentPricingMode;
  unit_price: number | string;
  currency: string;
  total_quantity: number;
  usable_quantity: number;
  maintenance_quantity: number;
  lost_or_retired_quantity: number;
  max_per_booking: number;
  sport_types: string[] | null;
  restrict_to_courts: boolean;
  image_path: string | null;
  is_active: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

interface RawEligibilityRow {
  equipment_item_id: string;
  court_id: string;
}

interface RawAuditRow {
  id: string;
  equipment_item_id: string;
  organization_id: string;
  facility_id: string;
  event_type: EquipmentAuditEventType;
  delta_usable: number;
  delta_maintenance: number;
  delta_lost_or_retired: number;
  delta_total: number;
  before_usable: number;
  after_usable: number;
  before_maintenance: number;
  after_maintenance: number;
  before_lost_or_retired: number;
  after_lost_or_retired: number;
  before_total: number;
  after_total: number;
  reason: string;
  actor_user_id: string | null;
  created_at: string;
}

export function isMigration006AMissingError(err: { code?: string; message?: string; details?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = `${err.message || ''} ${err.details || ''}`.toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('facility_equipment_items') && (msg.includes('does not exist') || msg.includes('could not find')) ||
    msg.includes('could not find the table') ||
    msg.includes('could not find the function') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

export function formatEquipmentMutationError(raw: string | undefined | null, fallback: string): string {
  const msg = (raw || '').trim();
  if (!msg) return fallback;
  const lower = msg.toLowerCase();
  if (lower.includes('access denied')) {
    return 'Only facility owners or administrators can modify equipment catalog settings or inventory.';
  }
  if (lower.includes('consumables must use "per_unit"')) {
    return 'Consumable items must use Per Unit pricing.';
  }
  if (lower.includes('consumables do not support maintenance')) {
    return 'Consumable items cannot be moved into or out of maintenance stock.';
  }
  if (lower.includes('negative inventory')) {
    return 'This adjustment would reduce usable or maintenance stock below zero.';
  }
  if (lower.includes('descriptive reason')) {
    return 'Please enter a descriptive reason (at least 3 characters) for this inventory change.';
  }
  if (lower.includes('at least one valid eligible court')) {
    return 'When court restrictions are enabled, select at least one court belonging to this facility.';
  }
  if (lower.includes('cross-facility')) {
    return 'Selected courts must belong to the active facility.';
  }
  if (lower.includes('strictly positive')) {
    return 'Unit price must be greater than ₱0.00.';
  }
  if (lower.includes('item_type') && lower.includes('cannot be changed')) {
    return 'Item type (Rental vs Consumable) cannot be changed after creation.';
  }
  if (isMigration006AMissingError({ message: msg })) {
    return 'Equipment catalog database module (Migration 006A) is not yet installed on this database.';
  }
  return msg;
}

export async function fetchFacilityEquipmentSnapshot(
  facilityId: string,
  role: 'owner' | 'admin' | 'staff'
): Promise<EquipmentCatalogSnapshot> {
  if (!supabase || !facilityId) {
    return {
      status: 'error',
      items: [],
      auditEvents: [],
      auditAccessible: role === 'owner' || role === 'admin',
      errorMessage: 'Active database connection unavailable.',
    };
  }

  try {
    const itemsRes = await supabase
      .from('facility_equipment_items')
      .select(
        'id,organization_id,facility_id,name,description,item_type,pricing_mode,unit_price,currency,total_quantity,usable_quantity,maintenance_quantity,lost_or_retired_quantity,max_per_booking,sport_types,restrict_to_courts,image_path,is_active,display_order,created_at,updated_at'
      )
      .eq('facility_id', facilityId)
      .order('display_order', { ascending: true })
      .order('name', { ascending: true });

    if (itemsRes.error) {
      if (isMigration006AMissingError(itemsRes.error)) {
        return {
          status: 'migration_missing',
          items: [],
          auditEvents: [],
          auditAccessible: role === 'owner' || role === 'admin',
          errorMessage: 'Equipment catalog tables from Migration 006A are not yet available in this connected database.',
        };
      }
      return {
        status: 'error',
        items: [],
        auditEvents: [],
        auditAccessible: role === 'owner' || role === 'admin',
        errorMessage: formatEquipmentMutationError(itemsRes.error.message, 'Unable to load equipment catalog.'),
      };
    }

    const rawItems = (itemsRes.data || []) as RawEquipmentRow[];
    const categoryHints = loadFacilityCategoryHints(facilityId);

    const eligRes = await supabase
      .from('court_equipment_eligibility')
      .select('equipment_item_id,court_id')
      .eq('facility_id', facilityId);

    const eligMap = new Map<string, string[]>();
    if (!eligRes.error && Array.isArray(eligRes.data)) {
      for (const row of eligRes.data as RawEligibilityRow[]) {
        const list = eligMap.get(row.equipment_item_id) || [];
        list.push(row.court_id);
        eligMap.set(row.equipment_item_id, list);
      }
    }

    const mappedItems: FacilityEquipmentItem[] = rawItems.map((row) => {
      const sportTypes = Array.isArray(row.sport_types) ? row.sport_types : [];
      const explicitHint = categoryHints[row.id] || null;
      return {
        id: row.id,
        organizationId: row.organization_id,
        facilityId: row.facility_id,
        name: row.name,
        description: row.description,
        itemType: row.item_type,
        pricingMode: row.pricing_mode,
        unitPrice: Number(row.unit_price),
        currency: 'PHP',
        totalQuantity: Number(row.total_quantity),
        usableQuantity: Number(row.usable_quantity),
        maintenanceQuantity: Number(row.maintenance_quantity),
        lostOrRetiredQuantity: Number(row.lost_or_retired_quantity),
        maxPerBooking: Number(row.max_per_booking),
        sportTypes,
        restrictToCourts: Boolean(row.restrict_to_courts),
        eligibleCourtIds: eligMap.get(row.id) || [],
        imagePath: row.image_path,
        categoryKey: inferEquipmentCategoryKey({
          explicitCategoryKey: explicitHint,
          itemName: row.name,
          itemType: row.item_type,
          sportTypes,
        }),
        isActive: Boolean(row.is_active),
        displayOrder: Number(row.display_order || 0),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });

    // Enforce client-side role alignment with 006A RLS: staff must NOT read audit events
    const isAdminOrOwner = role === 'owner' || role === 'admin';
    let auditEvents: EquipmentInventoryAuditEvent[] = [];

    if (isAdminOrOwner) {
      const auditRes = await supabase
        .from('equipment_inventory_audit_events')
        .select(
          'id,equipment_item_id,organization_id,facility_id,event_type,delta_usable,delta_maintenance,delta_lost_or_retired,delta_total,before_usable,after_usable,before_maintenance,after_maintenance,before_lost_or_retired,after_lost_or_retired,before_total,after_total,reason,actor_user_id,created_at'
        )
        .eq('facility_id', facilityId)
        .order('created_at', { ascending: false })
        .limit(150);

      if (auditRes.error) {
        console.warn('[equipmentService] Unable to load equipment audit events:', auditRes.error.message);
      } else if (Array.isArray(auditRes.data)) {
        auditEvents = (auditRes.data as RawAuditRow[]).map((a) => ({
          id: a.id,
          equipmentItemId: a.equipment_item_id,
          organizationId: a.organization_id,
          facilityId: a.facility_id,
          eventType: a.event_type,
          usableDelta: Number(a.delta_usable),
          maintenanceDelta: Number(a.delta_maintenance),
          lostOrRetiredDelta: Number(a.delta_lost_or_retired),
          totalDelta: Number(a.delta_total),
          usableBefore: Number(a.before_usable),
          usableAfter: Number(a.after_usable),
          maintenanceBefore: Number(a.before_maintenance),
          maintenanceAfter: Number(a.after_maintenance),
          lostOrRetiredBefore: Number(a.before_lost_or_retired),
          lostOrRetiredAfter: Number(a.after_lost_or_retired),
          totalBefore: Number(a.before_total),
          totalAfter: Number(a.after_total),
          reason: a.reason,
          createdByUserId: a.actor_user_id,
          createdAt: a.created_at,
        }));
      }
    }

    return {
      status: 'available',
      items: mappedItems,
      auditEvents,
      auditAccessible: isAdminOrOwner,
      errorMessage: null,
    };
  } catch (err: any) {
    return {
      status: 'error',
      items: [],
      auditEvents: [],
      auditAccessible: role === 'owner' || role === 'admin',
      errorMessage: formatEquipmentMutationError(err?.message, 'Unexpected error loading equipment catalog.'),
    };
  }
}

export async function createFacilityEquipmentItemViaRpc(
  input: CreateEquipmentItemInput
): Promise<{ success: boolean; equipmentItemId?: string; error?: string }> {
  if (!supabase) {
    return { success: false, error: 'Database connection unavailable.' };
  }

  const normalizedPricingMode =
    input.itemType === 'consumable' ? 'per_unit' : input.pricingMode === 'per_unit' ? 'per_booking' : input.pricingMode;
  const normalizedMaintenance = input.itemType === 'consumable' ? 0 : Math.max(0, Math.floor(input.maintenanceQuantity || 0));

  const { data, error } = await supabase.rpc('create_facility_equipment_item', {
    p_facility_id: input.facilityId,
    p_name: input.name.trim(),
    p_item_type: input.itemType,
    p_pricing_mode: normalizedPricingMode,
    p_unit_price: Number(input.unitPrice),
    p_initial_usable_quantity: Math.max(0, Math.floor(input.usableQuantity)),
    p_initial_maintenance_quantity: normalizedMaintenance,
    p_max_per_booking: Math.max(1, Math.min(100, Math.floor(input.maxPerBooking))),
    p_sport_types: input.sportTypes,
    p_restrict_to_courts: Boolean(input.restrictToCourts),
    p_eligible_court_ids: input.restrictToCourts ? input.eligibleCourtIds : [],
    p_description: input.description?.trim() || null,
    // Always null for shared default static image library items to honor 006A image_path tenant constraint
    p_image_path: null,
    p_display_order: Math.max(0, Math.floor(input.displayOrder || 0)),
    p_currency: 'PHP',
    p_reason: input.reason?.trim() || 'Initial catalog entry via Owner Portal',
  });

  if (error) {
    return {
      success: false,
      error: formatEquipmentMutationError(error.message, 'Could not create equipment item.'),
    };
  }

  const payload = data as { success?: boolean; equipment_item_id?: string } | null;
  if (payload?.equipment_item_id) {
    saveItemCategoryHint(input.facilityId, payload.equipment_item_id, input.categoryKey);
  }

  return {
    success: true,
    equipmentItemId: payload?.equipment_item_id,
  };
}

export async function updateFacilityEquipmentItemViaRpc(
  facilityId: string,
  input: UpdateEquipmentItemInput
): Promise<{ success: boolean; error?: string }> {
  if (!supabase) {
    return { success: false, error: 'Database connection unavailable.' };
  }

  const updateRes = await supabase.rpc('update_facility_equipment_item', {
    p_equipment_item_id: input.equipmentItemId,
    p_name: input.name.trim(),
    p_description: input.description?.trim() || null,
    p_pricing_mode: input.pricingMode,
    p_unit_price: Number(input.unitPrice),
    p_max_per_booking: Math.max(1, Math.min(100, Math.floor(input.maxPerBooking))),
    p_sport_types: input.sportTypes,
    p_image_path: input.existingImagePath ?? null,
    p_display_order: input.displayOrder !== undefined ? Math.max(0, Math.floor(input.displayOrder)) : null,
  });

  if (updateRes.error) {
    return {
      success: false,
      error: formatEquipmentMutationError(updateRes.error.message, 'Could not update equipment details.'),
    };
  }

  const eligRes = await supabase.rpc('set_equipment_court_eligibility', {
    p_equipment_item_id: input.equipmentItemId,
    p_restrict_to_courts: Boolean(input.restrictToCourts),
    p_eligible_court_ids: input.restrictToCourts ? input.eligibleCourtIds : [],
  });

  if (eligRes.error) {
    return {
      success: false,
      error: formatEquipmentMutationError(eligRes.error.message, 'Item details saved, but court restrictions could not be updated.'),
    };
  }

  saveItemCategoryHint(facilityId, input.equipmentItemId, input.categoryKey);
  return { success: true };
}

export async function setFacilityEquipmentActiveViaRpc(
  equipmentItemId: string,
  isActive: boolean
): Promise<{ success: boolean; error?: string }> {
  if (!supabase) {
    return { success: false, error: 'Database connection unavailable.' };
  }

  const { error } = await supabase.rpc('set_facility_equipment_active', {
    p_equipment_item_id: equipmentItemId,
    p_is_active: isActive,
  });

  if (error) {
    return {
      success: false,
      error: formatEquipmentMutationError(error.message, 'Could not update equipment activation status.'),
    };
  }

  return { success: true };
}

export async function adjustFacilityEquipmentStockViaRpc(
  input: AdjustEquipmentStockInput
): Promise<{ success: boolean; error?: string }> {
  if (!supabase) {
    return { success: false, error: 'Database connection unavailable.' };
  }

  const { error } = await supabase.rpc('adjust_facility_equipment_stock', {
    p_equipment_item_id: input.equipmentItemId,
    p_adjustment_type: input.adjustmentType,
    p_quantity: Math.floor(input.quantity),
    p_reason: input.reason.trim(),
    p_from_maintenance: Boolean(input.fromMaintenance),
  });

  if (error) {
    return {
      success: false,
      error: formatEquipmentMutationError(error.message, 'Could not adjust equipment stock.'),
    };
  }

  return { success: true };
}
