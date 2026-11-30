import React, { useMemo, useState } from 'react';
import {
  Package,
  Plus,
  Search,
  Edit3,
  Wrench,
  Power,
  Shield,
  AlertCircle,
  Info,
  RefreshCw,
  CheckCircle2,
  Database,
} from 'lucide-react';
import { FacilitySettings } from '../../types/booking';
import { FacilityEquipmentItem } from '../../types/equipment';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import {
  EQUIPMENT_IMAGE_CATEGORIES,
  resolveEquipmentDisplayImage,
} from '../../data/equipmentImageLibrary';
import { EquipmentFormModal, EquipmentInventoryModal } from './EquipmentModals';

interface EquipmentCatalogPageProps {
  settings: FacilitySettings;
}

export const EquipmentCatalogPage: React.FC<EquipmentCatalogPageProps> = ({ settings }) => {
  const {
    activePortalRole,
    isDemoSession,
    equipmentSnapshot,
    equipmentLoading,
    refreshEquipmentCatalog,
    createEquipmentItem,
    updateEquipmentItem,
    toggleEquipmentActive,
    adjustEquipmentStock,
  } = useSupabaseAuth();

  const canManageEquipment = activePortalRole === 'owner' || activePortalRole === 'admin';

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'rental' | 'consumable'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const [formOpen, setFormOpen] = useState<boolean>(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [editingItem, setEditingItem] = useState<FacilityEquipmentItem | null>(null);

  const [inventoryItemId, setInventoryItemId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const items = equipmentSnapshot.items;
  const activeInventoryItem = useMemo(
    () => items.find((i) => i.id === inventoryItemId) || null,
    [items, inventoryItemId]
  );

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (typeFilter !== 'all' && item.itemType !== typeFilter) return false;
      if (statusFilter === 'active' && !item.isActive) return false;
      if (statusFilter === 'inactive' && item.isActive) return false;
      if (categoryFilter !== 'all' && item.categoryKey !== categoryFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = item.name.toLowerCase().includes(q);
        const matchesDesc = (item.description || '').toLowerCase().includes(q);
        const matchesSports = item.sportTypes.some((s) => s.toLowerCase().includes(q));
        if (!matchesName && !matchesDesc && !matchesSports) return false;
      }
      return true;
    });
  }, [items, typeFilter, statusFilter, categoryFilter, searchQuery]);

  const summary = useMemo(() => {
    const activeItems = items.filter((i) => i.isActive).length;
    const totalUsable = items.reduce((s, i) => s + i.usableQuantity, 0);
    const totalMaint = items.reduce((s, i) => s + i.maintenanceQuantity, 0);
    const rentalCount = items.filter((i) => i.itemType === 'rental').length;
    return {
      totalItems: items.length,
      activeItems,
      totalUsable,
      totalMaint,
      rentalCount,
      consumableCount: items.length - rentalCount,
    };
  }, [items]);

  const showNotice = (type: 'success' | 'error', message: string) => {
    setFeedback({ type, message });
    setTimeout(() => {
      setFeedback((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  };

  const handleToggleActive = async (item: FacilityEquipmentItem) => {
    if (!canManageEquipment) return;
    const res = await toggleEquipmentActive(item.id, !item.isActive);
    if (res.success) {
      showNotice(
        'success',
        `"${item.name}" is now ${!item.isActive ? 'active in catalog' : 'inactive'}.`
      );
    } else {
      showNotice('error', res.error || 'Could not update activation status.');
    }
  };

  const formatPricingLabel = (mode: FacilityEquipmentItem['pricingMode']) => {
    if (mode === 'per_hour') return 'Per Hour';
    if (mode === 'per_booking') return 'Per Booking';
    return 'Per Unit';
  };

  const courtNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of settings.courts) map.set(c.id, c.name);
    return map;
  }, [settings.courts]);

  if (equipmentSnapshot.status === 'migration_missing') {
    return (
      <div className="space-y-6" data-testid="equipment-migration-missing">
        <div className="bg-white rounded-xl border border-slate-200 p-6 sm:p-8 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
              <Database className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-extrabold text-[#051332]">
                Equipment Catalog Module Pending Database Setup
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
                The Migration 006A equipment catalog schema is not yet applied to this connected database.
                Once Migration 006A is installed cleanly by your administrator, your facility can configure
                equipment rentals, consumables, and physical inventory here.
              </p>
            </div>
          </div>
          {!isDemoSession && (
            <div className="pt-2">
              <button
                type="button"
                onClick={refreshEquipmentCatalog}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${equipmentLoading ? 'animate-spin' : ''}`} />
                <span>Check Availability Again</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="equipment-catalog-page">
      {/* Page Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Equipment &amp; Rentals Catalog
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Manage facility rental gear, consumables, PHP pricing, court eligibility, and physical stock quantities.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {!isDemoSession && (
            <button
              type="button"
              onClick={refreshEquipmentCatalog}
              disabled={equipmentLoading}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${equipmentLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
          {canManageEquipment && (
            <button
              type="button"
              data-testid="add-equipment-btn"
              onClick={() => {
                setFormMode('create');
                setEditingItem(null);
                setFormOpen(true);
              }}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Equipment Item</span>
            </button>
          )}
        </div>
      </div>

      {/* Explicit Scope Notice: Physical Usable Stock vs Customer Booking Availability */}
      <div className="rounded-xl bg-white border border-slate-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <Info className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
          <p className="text-xs text-slate-600 leading-relaxed">
            <strong className="text-[#051332]">Catalog &amp; Physical Inventory Scope:</strong>{' '}
            Stock counters track <strong>physical usable inventory</strong> versus units in maintenance or retired.
            Customer booking checkout and reservation-time rental allocation are scheduled for the next stage and are not active on the public booking flow yet.
          </p>
        </div>
        {!canManageEquipment && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 bg-[#F5F7FA] border border-slate-200 px-3 py-1.5 rounded-lg shrink-0 self-start">
            <Shield className="w-3.5 h-3.5 text-slate-500" />
            <span>Staff Read-Only View</span>
          </span>
        )}
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {equipmentSnapshot.errorMessage && equipmentSnapshot.status === 'error' && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{equipmentSnapshot.errorMessage}</span>
        </div>
      )}

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
            Catalog Items
          </span>
          <span className="text-2xl font-black font-mono tabular-nums text-[#051332] mt-1 block">
            {summary.totalItems}
          </span>
          <span className="text-xs text-slate-500">
            {summary.activeItems} active · {summary.rentalCount} rental / {summary.consumableCount} consumable
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
            Physical Usable Units
          </span>
          <span className="text-2xl font-black font-mono tabular-nums text-emerald-700 mt-1 block">
            {summary.totalUsable}
          </span>
          <span className="text-xs text-slate-500">Ready on hand (physical count)</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
            Units in Maintenance
          </span>
          <span className="text-2xl font-black font-mono tabular-nums text-amber-800 mt-1 block">
            {summary.totalMaint}
          </span>
          <span className="text-xs text-slate-500">Restricted to rental items</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
            Image Library
          </span>
          <span className="text-2xl font-black font-mono tabular-nums text-[#155DFB] mt-1 block">
            {EQUIPMENT_IMAGE_CATEGORIES.length}
          </span>
          <span className="text-xs text-slate-500">Shared default gear categories</span>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
          <input
            type="text"
            placeholder="Search equipment name, description, or sport..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by item type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | 'rental' | 'consumable')}
            className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white cursor-pointer"
          >
            <option value="all">All Types</option>
            <option value="rental">Rentals Only</option>
            <option value="consumable">Consumables Only</option>
          </select>

          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white cursor-pointer"
          >
            <option value="all">All Categories</option>
            {EQUIPMENT_IMAGE_CATEGORIES.map((cat) => (
              <option key={cat.key} value={cat.key}>
                {cat.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by activation status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
            className="px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white cursor-pointer"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active Only</option>
            <option value="inactive">Inactive Only</option>
          </select>
        </div>
      </div>

      {/* Equipment Catalog List */}
      {equipmentLoading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500">
          Loading equipment catalog...
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-3">
          <div className="w-11 h-11 rounded-xl bg-[#F5F7FA] border border-slate-200 text-slate-400 mx-auto flex items-center justify-center">
            <Package className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-extrabold text-[#051332]">
              {items.length === 0 ? 'No Equipment Items Configured Yet' : 'No Items Match Current Filters'}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {items.length === 0
                ? 'Create rental rackets, paddles, nets, towels, or consumables to build your facility equipment catalog.'
                : 'Clear search or filter selections to view other equipment items.'}
            </p>
          </div>
          {items.length === 0 && canManageEquipment && (
            <button
              type="button"
              onClick={() => {
                setFormMode('create');
                setEditingItem(null);
                setFormOpen(true);
              }}
              className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add First Equipment Item</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredItems.map((item) => {
            const img = resolveEquipmentDisplayImage({
              explicitCategoryKey: item.categoryKey,
              itemName: item.name,
              itemType: item.itemType,
              sportTypes: item.sportTypes,
            });
            const eligibleNames = item.restrictToCourts
              ? item.eligibleCourtIds.map((id) => courtNameMap.get(id) || 'Court').join(', ')
              : 'All facility courts';

            return (
              <article
                key={item.id}
                data-testid={`equipment-card-${item.id}`}
                className={`bg-white rounded-xl border p-4 flex flex-col justify-between gap-4 transition-colors ${
                  item.isActive ? 'border-slate-200' : 'border-slate-200 bg-slate-50/70 opacity-80'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start gap-3">
                    <img
                      src={img.src}
                      alt={img.alt}
                      loading="lazy"
                      onError={(e) => {
                        const target = e.currentTarget;
                        if (target.src !== window.location.origin + img.fallbackSrc) {
                          target.src = img.fallbackSrc;
                        }
                      }}
                      className="w-16 h-16 rounded-xl bg-[#F5F7FA] border border-slate-200/80 object-contain shrink-0 p-1"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-extrabold text-[#051332] leading-snug">
                          {item.name}
                        </h3>
                        <span
                          className={`text-[10px] font-bold uppercase shrink-0 ${
                            item.isActive ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {item.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                      <p className="text-[11px] font-semibold text-slate-500">
                        {img.category.label} · {item.itemType === 'rental' ? 'Rental' : 'Consumable'}
                      </p>
                      {item.description && (
                        <p className="text-xs text-slate-600 line-clamp-2">{item.description}</p>
                      )}
                    </div>
                  </div>

                  {/* Pricing & Physical Stock */}
                  <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 text-xs">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">
                        Price
                      </span>
                      <span className="font-mono font-extrabold text-[#051332] tabular-nums">
                        ₱{item.unitPrice.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                      </span>
                      <span className="block text-[10px] text-slate-500">
                        {formatPricingLabel(item.pricingMode)}
                      </span>
                    </div>

                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">
                        Physical Stock
                      </span>
                      <span className="font-mono font-extrabold text-emerald-700 tabular-nums">
                        {item.usableQuantity} usable
                      </span>
                      <span className="block text-[10px] text-slate-500 font-mono tabular-nums">
                        {item.maintenanceQuantity} maint · {item.totalQuantity} total
                      </span>
                    </div>

                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">
                        Limit
                      </span>
                      <span className="font-mono font-bold text-[#051332] tabular-nums">
                        Max {item.maxPerBooking}
                      </span>
                      <span className="block text-[10px] text-slate-500">per booking</span>
                    </div>
                  </div>

                  <div className="text-[11px] text-slate-600 pt-1">
                    <span className="font-semibold text-slate-500">Courts:</span> {eligibleNames}
                  </div>
                </div>

                {/* Owner Actions (Hidden for Staff) */}
                {canManageEquipment && (
                  <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      data-testid={`edit-equipment-${item.id}`}
                      onClick={() => {
                        setFormMode('edit');
                        setEditingItem(item);
                        setFormOpen(true);
                      }}
                      className="flex-1 min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-[#155DFB]" />
                      <span>Edit</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`inventory-equipment-${item.id}`}
                      onClick={() => setInventoryItemId(item.id)}
                      className="flex-1 min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-[#F5F7FA] hover:bg-slate-100 text-xs font-bold text-[#051332] inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Wrench className="w-3.5 h-3.5 text-slate-600" />
                      <span>Inventory</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`toggle-equipment-${item.id}`}
                      onClick={() => handleToggleActive(item)}
                      title={item.isActive ? 'Deactivate item' : 'Activate item'}
                      className={`min-h-[36px] px-2.5 py-1.5 rounded-lg border text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer ${
                        item.isActive
                          ? 'border-slate-200 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700'
                          : 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                      <span>{item.isActive ? 'Deactivate' : 'Activate'}</span>
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Add / Edit Equipment Modal */}
      <EquipmentFormModal
        isOpen={formOpen}
        mode={formMode}
        initialItem={editingItem}
        courts={settings.courts}
        onClose={() => setFormOpen(false)}
        onCreate={async (input) => {
          const res = await createEquipmentItem(input);
          if (res.success) showNotice('success', `Added "${input.name}" to equipment catalog.`);
          return res;
        }}
        onUpdate={async (input) => {
          const res = await updateEquipmentItem(input);
          if (res.success) showNotice('success', `Updated "${input.name}".`);
          return res;
        }}
      />

      {/* Audited Inventory & History Modal */}
      <EquipmentInventoryModal
        isOpen={Boolean(activeInventoryItem)}
        item={activeInventoryItem}
        auditEvents={equipmentSnapshot.auditEvents}
        canManage={canManageEquipment && equipmentSnapshot.auditAccessible}
        onClose={() => setInventoryItemId(null)}
        onAdjustStock={adjustEquipmentStock}
      />
    </div>
  );
};
