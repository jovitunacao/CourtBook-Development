import type { EquipmentCategoryKey } from '../data/equipmentImageLibrary';

export type EquipmentItemType = 'rental' | 'consumable';

export type EquipmentPricingMode = 'per_hour' | 'per_booking' | 'per_unit';

export type EquipmentInventoryAdjustmentType =
  | 'stock_addition'
  | 'maintenance_in'
  | 'maintenance_out'
  | 'damaged_writeoff'
  | 'lost_writeoff'
  | 'retired'
  | 'reconciliation_adjustment';

export type EquipmentAuditEventType =
  | 'initial_stock'
  | 'stock_addition'
  | 'maintenance_in'
  | 'maintenance_out'
  | 'damaged_writeoff'
  | 'lost_writeoff'
  | 'retired'
  | 'reconciliation_adjustment'
  | 'catalog_deactivated'
  | 'catalog_reactivated'
  | 'details_updated';

export interface FacilityEquipmentItem {
  id: string;
  organizationId: string;
  facilityId: string;
  name: string;
  description: string | null;
  itemType: EquipmentItemType;
  pricingMode: EquipmentPricingMode;
  unitPrice: number;
  currency: 'PHP';
  totalQuantity: number;
  usableQuantity: number;
  maintenanceQuantity: number;
  lostOrRetiredQuantity: number;
  maxPerBooking: number;
  sportTypes: string[];
  restrictToCourts: boolean;
  eligibleCourtIds: string[];
  imagePath: string | null;
  categoryKey?: EquipmentCategoryKey | null;
  isActive: boolean;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface EquipmentInventoryAuditEvent {
  id: string;
  equipmentItemId: string;
  organizationId: string;
  facilityId: string;
  eventType: EquipmentAuditEventType;
  usableDelta: number;
  maintenanceDelta: number;
  lostOrRetiredDelta: number;
  totalDelta: number;
  usableBefore: number;
  usableAfter: number;
  maintenanceBefore: number;
  maintenanceAfter: number;
  lostOrRetiredBefore: number;
  lostOrRetiredAfter: number;
  totalBefore: number;
  totalAfter: number;
  reason: string;
  createdByUserId: string | null;
  createdByLabel?: string;
  createdAt: string;
}

export type EquipmentModuleAvailabilityStatus =
  | 'available'
  | 'migration_missing'
  | 'error'
  | 'demo';

export interface EquipmentCatalogSnapshot {
  status: EquipmentModuleAvailabilityStatus;
  items: FacilityEquipmentItem[];
  auditEvents: EquipmentInventoryAuditEvent[];
  auditAccessible: boolean;
  errorMessage: string | null;
}

export interface CreateEquipmentItemInput {
  facilityId: string;
  name: string;
  description?: string;
  itemType: EquipmentItemType;
  pricingMode: EquipmentPricingMode;
  unitPrice: number;
  usableQuantity: number;
  maintenanceQuantity?: number;
  maxPerBooking: number;
  sportTypes: string[];
  restrictToCourts: boolean;
  eligibleCourtIds: string[];
  categoryKey: EquipmentCategoryKey;
  displayOrder?: number;
  reason?: string;
}

export interface UpdateEquipmentItemInput {
  equipmentItemId: string;
  name: string;
  description?: string;
  pricingMode: EquipmentPricingMode;
  unitPrice: number;
  maxPerBooking: number;
  sportTypes: string[];
  restrictToCourts: boolean;
  eligibleCourtIds: string[];
  categoryKey: EquipmentCategoryKey;
  displayOrder?: number;
  /** Preserve an existing tenant Storage object path if one already existed; null for shared library items. */
  existingImagePath?: string | null;
}

export interface AdjustEquipmentStockInput {
  equipmentItemId: string;
  adjustmentType: EquipmentInventoryAdjustmentType;
  quantity: number;
  reason: string;
  fromMaintenance?: boolean;
}
