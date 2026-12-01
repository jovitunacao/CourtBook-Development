import React, { useEffect, useState } from 'react';
import {
  X,
  AlertCircle,
  Package,
  Shield,
  Check,
  Wrench,
  TrendingUp,
  TrendingDown,
  History,
  Info,
  Lock,
} from 'lucide-react';
import { AVAILABLE_SPORT_TYPES, Court } from '../../types/booking';
import {
  AdjustEquipmentStockInput,
  CreateEquipmentItemInput,
  EquipmentInventoryAdjustmentType,
  EquipmentInventoryAuditEvent,
  EquipmentItemType,
  EquipmentPricingMode,
  FacilityEquipmentItem,
  UpdateEquipmentItemInput,
} from '../../types/equipment';
import {
  EQUIPMENT_IMAGE_CATEGORIES,
  EquipmentCategoryKey,
  getEquipmentCategoryByKey,
  resolveEquipmentDisplayImage,
} from '../../data/equipmentImageLibrary';

interface EquipmentFormModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  initialItem: FacilityEquipmentItem | null;
  courts: Court[];
  onClose: () => void;
  onCreate: (input: Omit<CreateEquipmentItemInput, 'facilityId'>) => Promise<{ success: boolean; error?: string }>;
  onUpdate: (input: UpdateEquipmentItemInput) => Promise<{ success: boolean; error?: string }>;
}

export const EquipmentFormModal: React.FC<EquipmentFormModalProps> = ({
  isOpen,
  mode,
  initialItem,
  courts,
  onClose,
  onCreate,
  onUpdate,
}) => {
  const [categoryKey, setCategoryKey] = useState<EquipmentCategoryKey>('pickleball_paddle');
  const [name, setName] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [itemType, setItemType] = useState<EquipmentItemType>('rental');
  const [pricingMode, setPricingMode] = useState<EquipmentPricingMode>('per_booking');
  const [unitPrice, setUnitPrice] = useState<string>('100');
  const [usableQuantity, setUsableQuantity] = useState<string>('10');
  const [maintenanceQuantity, setMaintenanceQuantity] = useState<string>('0');
  const [maxPerBooking, setMaxPerBooking] = useState<string>('4');
  const [sportTypes, setSportTypes] = useState<string[]>(['Pickleball']);
  const [restrictToCourts, setRestrictToCourts] = useState<boolean>(false);
  const [eligibleCourtIds, setEligibleCourtIds] = useState<string[]>([]);
  const [reason, setReason] = useState<string>('Initial catalog entry via Owner Portal');
  const [hasEditedNameManually, setHasEditedNameManually] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    if (mode === 'edit' && initialItem) {
      const cat = initialItem.categoryKey || 'other_equipment';
      setCategoryKey(cat);
      setName(initialItem.name);
      setDescription(initialItem.description || '');
      setItemType(initialItem.itemType);
      setPricingMode(initialItem.pricingMode);
      setUnitPrice(String(initialItem.unitPrice));
      setUsableQuantity(String(initialItem.usableQuantity));
      setMaintenanceQuantity(String(initialItem.maintenanceQuantity));
      setMaxPerBooking(String(initialItem.maxPerBooking));
      setSportTypes(initialItem.sportTypes || []);
      setRestrictToCourts(Boolean(initialItem.restrictToCourts));
      setEligibleCourtIds(initialItem.eligibleCourtIds || []);
      setHasEditedNameManually(true);
    } else {
      const defaultCat = getEquipmentCategoryByKey('pickleball_paddle');
      setCategoryKey(defaultCat.key);
      setName('');
      setDescription('');
      setItemType(defaultCat.defaultItemType);
      setPricingMode(defaultCat.suggestedPricingMode);
      setUnitPrice('120');
      setUsableQuantity('8');
      setMaintenanceQuantity('0');
      setMaxPerBooking('4');
      setSportTypes(defaultCat.suggestedSportTypes);
      setRestrictToCourts(false);
      setEligibleCourtIds([]);
      setReason('Initial catalog entry via Owner Portal');
      setHasEditedNameManually(false);
    }
  }, [isOpen, mode, initialItem]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const selectedCategory = getEquipmentCategoryByKey(categoryKey);

  const handleSelectCategory = (nextKey: EquipmentCategoryKey) => {
    const cat = getEquipmentCategoryByKey(nextKey);
    setCategoryKey(nextKey);
    if (mode === 'create') {
      setItemType(cat.defaultItemType);
      setPricingMode(cat.suggestedPricingMode);
      if (cat.defaultItemType === 'consumable') {
        setMaintenanceQuantity('0');
      }
      if (cat.suggestedSportTypes.length > 0) {
        setSportTypes(cat.suggestedSportTypes);
      }
      if (!hasEditedNameManually || name.trim() === '') {
        setName(cat.label);
      }
    }
  };

  const handleSelectItemType = (nextType: EquipmentItemType) => {
    if (mode === 'edit') return;
    setItemType(nextType);
    if (nextType === 'consumable') {
      setPricingMode('per_unit');
      setMaintenanceQuantity('0');
    } else if (pricingMode === 'per_unit') {
      setPricingMode('per_booking');
    }
  };

  const toggleSport = (sport: string) => {
    setSportTypes((prev) =>
      prev.includes(sport) ? prev.filter((s) => s !== sport) : [...prev, sport]
    );
  };

  const toggleCourt = (courtId: string) => {
    setEligibleCourtIds((prev) =>
      prev.includes(courtId) ? prev.filter((id) => id !== courtId) : [...prev, courtId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const parsedPrice = Number(unitPrice);
    const parsedMax = Number(maxPerBooking);
    if (!name.trim()) {
      setErrorMsg('Please enter an equipment or consumable name.');
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setErrorMsg('Unit price must be greater than ₱0.00.');
      return;
    }
    if (!Number.isFinite(parsedMax) || parsedMax < 1 || parsedMax > 100) {
      setErrorMsg('Max per booking must be between 1 and 100.');
      return;
    }
    if (restrictToCourts && eligibleCourtIds.length === 0) {
      setErrorMsg('Select at least one court or disable court restrictions.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (mode === 'create') {
        const parsedUsable = Number(usableQuantity);
        const parsedMaint = itemType === 'consumable' ? 0 : Number(maintenanceQuantity || 0);
        if (!Number.isFinite(parsedUsable) || parsedUsable < 0) {
          setErrorMsg('Initial usable stock cannot be negative.');
          setIsSubmitting(false);
          return;
        }
        if (!Number.isFinite(parsedMaint) || parsedMaint < 0) {
          setErrorMsg('Initial maintenance stock cannot be negative.');
          setIsSubmitting(false);
          return;
        }

        const res = await onCreate({
          name: name.trim(),
          description: description.trim() || undefined,
          itemType,
          pricingMode,
          unitPrice: parsedPrice,
          usableQuantity: Math.floor(parsedUsable),
          maintenanceQuantity: Math.floor(parsedMaint),
          maxPerBooking: Math.floor(parsedMax),
          sportTypes,
          restrictToCourts,
          eligibleCourtIds: restrictToCourts ? eligibleCourtIds : [],
          categoryKey,
          reason: reason.trim() || 'Initial catalog entry via Owner Portal',
        });

        if (!res.success) {
          setErrorMsg(res.error || 'Could not create equipment item.');
        } else {
          onClose();
        }
      } else if (initialItem) {
        const res = await onUpdate({
          equipmentItemId: initialItem.id,
          name: name.trim(),
          description: description.trim() || undefined,
          pricingMode,
          unitPrice: parsedPrice,
          maxPerBooking: Math.floor(parsedMax),
          sportTypes,
          restrictToCourts,
          eligibleCourtIds: restrictToCourts ? eligibleCourtIds : [],
          categoryKey,
          existingImagePath: initialItem.imagePath,
        });

        if (!res.success) {
          setErrorMsg(res.error || 'Could not update equipment item.');
        } else {
          onClose();
        }
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#051332]/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="equipment-form-title"
      data-testid="equipment-form-modal"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-[#051332] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#155DFB] flex items-center justify-center shrink-0">
              <Package className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 id="equipment-form-title" className="text-base font-extrabold">
                {mode === 'create' ? 'Add Equipment or Consumable Item' : `Edit ${initialItem?.name}`}
              </h2>
              <p className="text-xs text-slate-300">
                Uses the LockACourt shared equipment image library · Currency fixed to PHP (₱)
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close equipment dialog"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 sm:p-6 space-y-6">
          {errorMsg && (
            <div
              data-testid="equipment-form-error"
              className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span className="font-semibold">{errorMsg}</span>
            </div>
          )}

          {/* 1. Category & Default Library Artwork Picker */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332]">
                  1. Equipment Category &amp; Default Library Visual
                </h3>
                <p className="text-xs text-slate-500">
                  Selecting a category automatically assigns a clean default image — no manual photo upload needed.
                </p>
              </div>
              <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-[#F5F7FA] border border-slate-200 self-start">
                <img
                  src={selectedCategory.imagePath}
                  alt={selectedCategory.alt}
                  className="w-9 h-9 rounded-lg object-contain shrink-0"
                />
                <div className="text-xs">
                  <span className="font-bold text-[#051332] block">{selectedCategory.label}</span>
                  <span className="text-[11px] text-slate-500">Auto-assigned image</span>
                </div>
              </div>
            </div>

            <div
              data-testid="equipment-category-grid"
              className="grid grid-cols-2 sm:grid-cols-4 gap-2"
            >
              {EQUIPMENT_IMAGE_CATEGORIES.map((cat) => {
                const selected = categoryKey === cat.key;
                return (
                  <button
                    key={cat.key}
                    type="button"
                    data-testid={`equip-cat-${cat.key}`}
                    onClick={() => handleSelectCategory(cat.key)}
                    className={`p-2 rounded-xl border text-left transition-all cursor-pointer flex items-center gap-2 ${
                      selected
                        ? 'border-[#155DFB] bg-blue-50/70 ring-1 ring-[#155DFB]'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <img
                      src={cat.imagePath}
                      alt={cat.alt}
                      loading="lazy"
                      className="w-9 h-9 rounded-lg object-contain shrink-0 bg-[#F5F7FA]"
                    />
                    <span className="text-[11px] font-bold text-[#051332] leading-tight line-clamp-2">
                      {cat.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Custom Name & Description */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label
                htmlFor="equipment-name-input"
                className="block text-xs font-bold text-[#051332] mb-1.5"
              >
                Item Name <span className="text-red-500">*</span>
              </label>
              <input
                id="equipment-name-input"
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setHasEditedNameManually(true);
                }}
                placeholder="e.g. Yonex Astrox Pro Racket or Overgrip Pack"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
              />
            </div>

            <div>
              <label
                htmlFor="equipment-desc-input"
                className="block text-xs font-bold text-[#051332] mb-1.5"
              >
                Description
              </label>
              <input
                id="equipment-desc-input"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Specs, weight, grip size, or player notes"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
              />
            </div>
          </div>

          {/* 3. Item Type & Pricing Rules */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
            <div>
              <span className="block text-xs font-bold text-[#051332] mb-1.5">
                Item Type
              </span>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F5F7FA] border border-slate-200 text-xs font-bold">
                <button
                  type="button"
                  disabled={mode === 'edit'}
                  onClick={() => handleSelectItemType('rental')}
                  className={`py-2 rounded-lg transition-colors ${
                    itemType === 'rental'
                      ? 'bg-[#051332] text-white'
                      : 'text-slate-600 hover:text-[#051332]'
                  } ${mode === 'edit' ? 'opacity-75 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  Rental
                </button>
                <button
                  type="button"
                  disabled={mode === 'edit'}
                  onClick={() => handleSelectItemType('consumable')}
                  className={`py-2 rounded-lg transition-colors ${
                    itemType === 'consumable'
                      ? 'bg-[#051332] text-white'
                      : 'text-slate-600 hover:text-[#051332]'
                  } ${mode === 'edit' ? 'opacity-75 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  Consumable
                </button>
              </div>
              {mode === 'edit' && (
                <span className="text-[11px] text-slate-500 mt-1 inline-flex items-center gap-1">
                  <Lock className="w-3 h-3" /> Item type is locked after creation
                </span>
              )}
            </div>

            <div>
              <label
                htmlFor="equipment-pricing-mode"
                className="block text-xs font-bold text-[#051332] mb-1.5"
              >
                Pricing Method
              </label>
              <select
                id="equipment-pricing-mode"
                value={pricingMode}
                disabled={itemType === 'consumable'}
                onChange={(e) => setPricingMode(e.target.value as EquipmentPricingMode)}
                className="w-full px-3.5 py-2.5 text-sm font-semibold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB] disabled:bg-slate-100 disabled:text-slate-600"
              >
                {itemType === 'rental' ? (
                  <>
                    <option value="per_booking">Per Booking (Flat)</option>
                    <option value="per_hour">Per Hour</option>
                  </>
                ) : (
                  <option value="per_unit">Per Unit (Consumable)</option>
                )}
              </select>
            </div>

            <div>
              <label
                htmlFor="equipment-unit-price"
                className="block text-xs font-bold text-[#051332] mb-1.5"
              >
                Unit Price (PHP) <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-2.5 text-sm font-bold text-slate-500">₱</span>
                <input
                  id="equipment-unit-price"
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={unitPrice}
                  onChange={(e) => setUnitPrice(e.target.value)}
                  className="w-full pl-8 pr-3.5 py-2.5 text-sm font-mono font-bold border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                />
              </div>
            </div>
          </div>

          {/* 4. Stock & Booking Limits */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label
                htmlFor="equipment-max-per-booking"
                className="block text-xs font-bold text-[#051332] mb-1.5"
              >
                Max Per Booking (1–100)
              </label>
              <input
                id="equipment-max-per-booking"
                type="number"
                min="1"
                max="100"
                required
                value={maxPerBooking}
                onChange={(e) => setMaxPerBooking(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono font-bold border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
              />
            </div>

            {mode === 'create' ? (
              <>
                <div>
                  <label
                    htmlFor="equipment-usable-qty"
                    className="block text-xs font-bold text-[#051332] mb-1.5"
                  >
                    Initial Usable Stock
                  </label>
                  <input
                    id="equipment-usable-qty"
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={usableQuantity}
                    onChange={(e) => setUsableQuantity(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm font-mono font-bold border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="equipment-maint-qty"
                    className="block text-xs font-bold text-[#051332] mb-1.5"
                  >
                    Initial Maintenance Stock
                  </label>
                  <input
                    id="equipment-maint-qty"
                    type="number"
                    min="0"
                    step="1"
                    disabled={itemType === 'consumable'}
                    value={itemType === 'consumable' ? '0' : maintenanceQuantity}
                    onChange={(e) => setMaintenanceQuantity(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm font-mono font-bold border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB] disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>
              </>
            ) : (
              <div className="sm:col-span-2 p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200 flex items-center gap-2.5 text-xs text-slate-600">
                <Info className="w-4 h-4 text-[#155DFB] shrink-0" />
                <span>
                  Physical stock levels are adjusted solely through the audited <strong>Manage Inventory</strong> workflow to preserve stock ledger integrity.
                </span>
              </div>
            )}
          </div>

          {/* 5. Supported Sports & Eligible Courts */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2 border-t border-slate-100">
            <div className="space-y-2">
              <span className="block text-xs font-bold text-[#051332]">
                Applicable Sports
              </span>
              <p className="text-[11px] text-slate-500">
                Leave unselected to allow all sports, or choose specific sports matching your court types.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {AVAILABLE_SPORT_TYPES.map((st) => {
                  const active = sportTypes.includes(st);
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => toggleSport(st)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#051332] text-white border-[#051332]'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {st}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#051332]">
                  Court Eligibility Scope
                </span>
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={restrictToCourts}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setRestrictToCourts(next);
                      if (!next) setEligibleCourtIds([]);
                    }}
                    className="h-4 w-4 rounded border-slate-300 text-[#155DFB] focus:ring-[#155DFB]"
                  />
                  <span>Restrict to specific courts</span>
                </label>
              </div>

              {restrictToCourts ? (
                <div className="space-y-1.5 max-h-36 overflow-y-auto p-2.5 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  {courts.map((c) => {
                    const checked = eligibleCourtIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs cursor-pointer hover:border-[#155DFB]/40"
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCourt(c.id)}
                            className="h-3.5 w-3.5 rounded text-[#155DFB]"
                          />
                          <span className="font-bold text-[#051332]">{c.name}</span>
                        </div>
                        <span className="text-[11px] text-slate-500">{c.sportType}</span>
                      </label>
                    );
                  })}
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-[#F5F7FA] border border-slate-200 text-xs text-slate-600 flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Available for all {courts.length} courts in this facility.</span>
                </div>
              )}
            </div>
          </div>

          {/* Actions Footer */}
          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              data-testid="equipment-form-submit"
              className="min-h-[42px] px-5 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {isSubmitting
                ? 'Saving...'
                : mode === 'create'
                ? 'Create Equipment Item'
                : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface EquipmentInventoryModalProps {
  isOpen: boolean;
  item: FacilityEquipmentItem | null;
  auditEvents: EquipmentInventoryAuditEvent[];
  canManage: boolean;
  onClose: () => void;
  onAdjustStock: (input: AdjustEquipmentStockInput) => Promise<{ success: boolean; error?: string }>;
}

const ADJUSTMENT_OPTIONS: Array<{
  value: EquipmentInventoryAdjustmentType;
  label: string;
  description: string;
  rentalOnly?: boolean;
}> = [
  {
    value: 'stock_addition',
    label: 'Add New Stock (+Usable, +Total)',
    description: 'Newly purchased or added units ready for use.',
  },
  {
    value: 'maintenance_in',
    label: 'Move to Maintenance (-Usable, +Maintenance)',
    description: 'Set aside items for grip replacement, stringing, or cleaning.',
    rentalOnly: true,
  },
  {
    value: 'maintenance_out',
    label: 'Return from Maintenance (+Usable, -Maintenance)',
    description: 'Restore repaired or cleaned rental items back to usable stock.',
    rentalOnly: true,
  },
  {
    value: 'damaged_writeoff',
    label: 'Damaged Write-Off (-Stock, +Retired)',
    description: 'Permanently retire broken equipment from circulation.',
  },
  {
    value: 'lost_writeoff',
    label: 'Lost Write-Off (-Stock, +Retired)',
    description: 'Record missing or unreturned equipment units.',
  },
  {
    value: 'retired',
    label: 'Retire Aged Equipment (-Stock, +Retired)',
    description: 'Remove worn equipment from active inventory.',
  },
  {
    value: 'reconciliation_adjustment',
    label: 'Physical Count Reconciliation (-Stock, +Retired)',
    description: 'Adjust stock buckets after a manual physical count.',
  },
];

export const EquipmentInventoryModal: React.FC<EquipmentInventoryModalProps> = ({
  isOpen,
  item,
  auditEvents,
  canManage,
  onClose,
  onAdjustStock,
}) => {
  const [adjustmentType, setAdjustmentType] =
    useState<EquipmentInventoryAdjustmentType>('stock_addition');
  const [quantity, setQuantity] = useState<string>('1');
  const [reason, setReason] = useState<string>('');
  const [fromMaintenance, setFromMaintenance] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setAdjustmentType('stock_addition');
    setQuantity('1');
    setReason('');
    setFromMaintenance(false);
    setErrorMsg(null);
    setSuccessMsg(null);
  }, [isOpen, item?.id]);

  if (!isOpen || !item) return null;

  const itemAuditEvents = auditEvents.filter((ev) => ev.equipmentItemId === item.id);
  const displayImage = resolveEquipmentDisplayImage({
    explicitCategoryKey: item.categoryKey,
    itemName: item.name,
    itemType: item.itemType,
    sportTypes: item.sportTypes,
  });

  const qtyNum = Math.max(0, Math.floor(Number(quantity) || 0));
  let uDelta = 0;
  let mDelta = 0;
  let lrDelta = 0;
  let tDelta = 0;

  switch (adjustmentType) {
    case 'stock_addition':
      uDelta = qtyNum;
      tDelta = qtyNum;
      break;
    case 'maintenance_in':
      uDelta = -qtyNum;
      mDelta = qtyNum;
      break;
    case 'maintenance_out':
      uDelta = qtyNum;
      mDelta = -qtyNum;
      break;
    default:
      if (fromMaintenance) mDelta = -qtyNum;
      else uDelta = -qtyNum;
      lrDelta = qtyNum;
      break;
  }

  const nextUsable = item.usableQuantity + uDelta;
  const nextMaint = item.maintenanceQuantity + mDelta;
  const nextRetired = item.lostOrRetiredQuantity + lrDelta;
  const nextTotal = item.totalQuantity + tDelta;
  const wouldGoNegative = nextUsable < 0 || nextMaint < 0 || nextRetired < 0 || nextTotal < 0;

  const supportsFromMaintenance =
    item.itemType === 'rental' &&
    ['damaged_writeoff', 'lost_writeoff', 'retired', 'reconciliation_adjustment'].includes(
      adjustmentType
    );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!canManage) {
      setErrorMsg('Owner or Administrator role required to adjust inventory.');
      return;
    }
    if (qtyNum <= 0) {
      setErrorMsg('Quantity must be at least 1.');
      return;
    }
    if (wouldGoNegative) {
      setErrorMsg('This adjustment would drop usable or maintenance stock below zero.');
      return;
    }
    if (reason.trim().length < 3) {
      setErrorMsg('Please enter a descriptive reason (at least 3 characters).');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await onAdjustStock({
        equipmentItemId: item.id,
        adjustmentType,
        quantity: qtyNum,
        reason: reason.trim(),
        fromMaintenance: supportsFromMaintenance ? fromMaintenance : false,
      });
      if (!res.success) {
        setErrorMsg(res.error || 'Inventory adjustment failed.');
      } else {
        setSuccessMsg('Physical stock adjusted and logged to immutable audit trail.');
        setReason('');
        setQuantity('1');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#051332]/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="inventory-modal-title"
      data-testid="equipment-inventory-modal"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 bg-[#051332] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={displayImage.src}
              alt={displayImage.alt}
              className="w-10 h-10 rounded-lg bg-white p-1 object-contain shrink-0"
            />
            <div className="min-w-0">
              <h2 id="inventory-modal-title" className="text-base font-extrabold truncate">
                Inventory Control · {item.name}
              </h2>
              <p className="text-xs text-slate-300">
                Tracks physical usable inventory separately from future booking availability
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close inventory dialog"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 sm:p-6 space-y-6">
          {/* Physical Stock Buckets Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
              <span className="text-emerald-800 font-semibold block">Usable Stock</span>
              <span
                data-testid="inv-usable-count"
                className="text-xl font-black font-mono tabular-nums text-emerald-900"
              >
                {item.usableQuantity}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200">
              <span className="text-amber-800 font-semibold block">In Maintenance</span>
              <span
                data-testid="inv-maint-count"
                className="text-xl font-black font-mono tabular-nums text-amber-900"
              >
                {item.maintenanceQuantity}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-100 border border-slate-200">
              <span className="text-slate-600 font-semibold block">Lost / Retired</span>
              <span
                data-testid="inv-retired-count"
                className="text-xl font-black font-mono tabular-nums text-slate-800"
              >
                {item.lostOrRetiredQuantity}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200">
              <span className="text-slate-600 font-semibold block">Total Lifetime Units</span>
              <span
                data-testid="inv-total-count"
                className="text-xl font-black font-mono tabular-nums text-[#051332]"
              >
                {item.totalQuantity}
              </span>
            </div>
          </div>

          {canManage ? (
            <form
              onSubmit={handleSubmit}
              className="rounded-xl border border-slate-200 bg-[#F5F7FA] p-4 sm:p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332] flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-[#155DFB]" />
                  <span>Record Physical Stock Adjustment</span>
                </h3>
                <span className="text-[11px] text-slate-500">
                  Conservation check: Usable + Maint + Retired = Total
                </span>
              </div>

              {errorMsg && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {successMsg && (
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{successMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="inv-adj-type"
                    className="block text-xs font-bold text-[#051332] mb-1"
                  >
                    Adjustment Action
                  </label>
                  <select
                    id="inv-adj-type"
                    value={adjustmentType}
                    onChange={(e) => {
                      setAdjustmentType(e.target.value as EquipmentInventoryAdjustmentType);
                      setFromMaintenance(false);
                    }}
                    className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                  >
                    {ADJUSTMENT_OPTIONS.filter(
                      (opt) => item.itemType === 'rental' || !opt.rentalOnly
                    ).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="inv-adj-qty"
                    className="block text-xs font-bold text-[#051332] mb-1"
                  >
                    Units
                  </label>
                  <input
                    id="inv-adj-qty"
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono font-bold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                  />
                </div>
              </div>

              {supportsFromMaintenance && (
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fromMaintenance}
                    onChange={(e) => setFromMaintenance(e.target.checked)}
                    className="h-4 w-4 rounded text-[#155DFB]"
                  />
                  <span>Deduct these units from the Maintenance bin instead of Usable stock</span>
                </label>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 items-end">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="inv-adj-reason"
                    className="block text-xs font-bold text-[#051332] mb-1"
                  >
                    Audit Reason (Required)
                  </label>
                  <input
                    id="inv-adj-reason"
                    type="text"
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Purchased 4 new paddles or grip replacement batch"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting || wouldGoNegative || qtyNum <= 0}
                  data-testid="inv-submit-btn"
                  className="min-h-[38px] px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Applying...' : 'Apply Adjustment'}
                </button>
              </div>

              {/* Before -> After Stock Preview */}
              <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-200 text-xs">
                <span className="font-bold text-slate-600">Preview Result:</span>
                <span
                  className={`font-mono font-bold ${
                    nextUsable < 0 ? 'text-red-600' : 'text-[#051332]'
                  }`}
                >
                  Usable: {item.usableQuantity} → {nextUsable}
                </span>
                <span
                  className={`font-mono font-bold ${
                    nextMaint < 0 ? 'text-red-600' : 'text-amber-800'
                  }`}
                >
                  Maint: {item.maintenanceQuantity} → {nextMaint}
                </span>
                <span className="font-mono font-bold text-slate-700">
                  Retired: {item.lostOrRetiredQuantity} → {nextRetired}
                </span>
                <span className="font-mono font-bold text-slate-900">
                  Total: {item.totalQuantity} → {nextTotal}
                </span>
              </div>
            </form>
          ) : (
            <div className="p-4 rounded-xl bg-[#F5F7FA] border border-slate-200 flex items-center gap-3 text-xs text-slate-600">
              <Shield className="w-4 h-4 text-slate-500 shrink-0" />
              <span>
                Inventory adjustments and audit logs are restricted to facility owners and administrators.
              </span>
            </div>
          )}

          {/* Append-Only Inventory Audit Log */}
          {canManage && (
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 bg-[#F5F7FA] border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-[#155DFB]" />
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#051332]">
                    Inventory Audit Log ({itemAuditEvents.length})
                  </h3>
                </div>
                <span className="text-[11px] text-slate-500">Append-only history</span>
              </div>

              {itemAuditEvents.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No stock movement records recorded for this item yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                  {itemAuditEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-[#051332] capitalize">
                            {ev.eventType.replace(/_/g, ' ')}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {new Date(ev.createdAt).toLocaleString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <p className="text-slate-600">{ev.reason}</p>
                      </div>

                      <div className="flex items-center gap-2 font-mono tabular-nums text-[11px] shrink-0">
                        {ev.usableDelta !== 0 && (
                          <span
                            className={`inline-flex items-center gap-0.5 font-bold ${
                              ev.usableDelta > 0 ? 'text-emerald-700' : 'text-red-600'
                            }`}
                          >
                            {ev.usableDelta > 0 ? (
                              <TrendingUp className="w-3 h-3" />
                            ) : (
                              <TrendingDown className="w-3 h-3" />
                            )}
                            {ev.usableDelta > 0 ? `+${ev.usableDelta}` : ev.usableDelta} usable
                          </span>
                        )}
                        {ev.maintenanceDelta !== 0 && (
                          <span className="font-bold text-amber-800">
                            {ev.maintenanceDelta > 0 ? `+${ev.maintenanceDelta}` : ev.maintenanceDelta} maint
                          </span>
                        )}
                        {ev.lostOrRetiredDelta !== 0 && (
                          <span className="font-bold text-slate-600">
                            +{ev.lostOrRetiredDelta} retired
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
