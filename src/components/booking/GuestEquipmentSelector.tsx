import { useEffect, useRef, useState } from 'react';
import { resolveEquipmentDisplayImage } from '../../data/equipmentImageLibrary';
import { isValidUuid, supabase, type SupabaseCourt } from '../../lib/supabaseClient';

export interface GuestRental {
  id: string;
  name: string;
  description?: string | null;
  unit_price: number;
  pricing_mode: 'per_hour' | 'per_booking';
  max_per_booking: number;
  sport_types: string[];
  restrict_to_courts: boolean;
  eligible_court_ids: string[];
  has_available_stock: boolean;
  item_type: string;
}

export function rentalLinePrice(item: GuestRental, quantity: number, minutes: number) {
  const cents = Math.round(Number(item.unit_price) * 100);
  return Math.round(cents * quantity * (item.pricing_mode === 'per_hour' ? minutes / 60 : 1)) / 100;
}

export function filterEligibleGuestRentals(
  rawItems: GuestRental[] | null | undefined,
  court: Pick<SupabaseCourt, 'id' | 'sport_type'>
): GuestRental[] {
  const courtSport = (court.sport_type || '').trim().toLowerCase();
  return (rawItems ?? []).filter((item) => {
    if (item.item_type !== 'rental' || !item.has_available_stock) return false;
    if (Number(item.max_per_booking) < 1) return false;

    const eligibleCourtIds = Array.isArray(item.eligible_court_ids) ? item.eligible_court_ids : [];
    if (item.restrict_to_courts && !eligibleCourtIds.includes(court.id)) return false;

    const cleanSports = (Array.isArray(item.sport_types) ? item.sport_types : [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean);

    if (cleanSports.length > 0) {
      if (!courtSport || !cleanSports.includes(courtSport)) return false;
    }

    return true;
  });
}

export function GuestEquipmentSelector({
  facilityId,
  court,
  currency = '₱',
  durationMinutes,
  quantities,
  onChange,
  onCatalog,
  onLoadingChange,
}: {
  facilityId: string;
  court: SupabaseCourt;
  currency?: string;
  durationMinutes?: number;
  quantities: Record<string, number>;
  onChange: (quantities: Record<string, number>) => void;
  onCatalog: (items: GuestRental[]) => void;
  onLoadingChange?: (loading: boolean) => void;
}) {
  const [items, setItems] = useState<GuestRental[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState(false);
  const onCatalogRef = useRef(onCatalog);
  const onLoadingChangeRef = useRef(onLoadingChange);
  onCatalogRef.current = onCatalog;
  onLoadingChangeRef.current = onLoadingChange;

  useEffect(() => {
    if (!supabase || !isValidUuid(facilityId)) {
      setItems([]);
      setIsLoading(false);
      onLoadingChangeRef.current?.(false);
      onCatalogRef.current([]);
      return;
    }

    let active = true;
    setIsLoading(true);
    setError(false);
    onLoadingChangeRef.current?.(true);

    void supabase
      .rpc('get_public_facility_equipment_catalog', { p_facility_id: facilityId })
      .then(
        ({ data, error: rpcError }) => {
          if (!active) return;
          const eligible = rpcError
            ? []
            : filterEligibleGuestRentals((data ?? []) as GuestRental[], court);
          setError(Boolean(rpcError));
          setItems(eligible);
          setIsLoading(false);
          onLoadingChangeRef.current?.(false);
          onCatalogRef.current(eligible);
        },
        () => {
          if (!active) return;
          setError(true);
          setItems([]);
          setIsLoading(false);
          onLoadingChangeRef.current?.(false);
          onCatalogRef.current([]);
        }
      );

    return () => {
      active = false;
      onLoadingChangeRef.current?.(false);
    };
  }, [facilityId, court.id, court.sport_type]);

  if (isLoading) {
    return (
      <section aria-label="Equipment rentals" className="rounded-2xl border border-slate-200 p-5 text-sm text-slate-500">
        Checking available equipment rentals...
      </section>
    );
  }
  if (error) return <p className="text-sm text-slate-600">Equipment could not be loaded. You can still book the court.</p>;
  if (!items.length) return null;

  return (
    <section aria-label="Equipment rentals" className="space-y-3 rounded-2xl border border-slate-200 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-bold text-slate-900">Add Equipment <span className="text-sm font-normal text-slate-500">(optional)</span></h3>
        <p className="text-xs sm:text-sm text-slate-600">Availability is confirmed at checkout.</p>
      </div>
      {items.map((item) => {
        const qty = quantities[item.id] ?? 0;
        const linePreview = qty > 0 && durationMinutes
          ? rentalLinePrice(item, qty, durationMinutes)
          : null;
        return (
          <label key={item.id} className="flex flex-wrap sm:flex-nowrap items-center gap-3 border-t border-slate-100 pt-3">
            <img
              alt=""
              className="h-12 w-12 shrink-0 rounded-lg bg-slate-50 p-2"
              src={resolveEquipmentDisplayImage({
                itemName: item.name,
                itemType: 'rental',
                sportTypes: item.sport_types ?? [],
              }).src}
            />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-slate-900">{item.name}</span>
              {item.description && (
                <span className="block text-xs text-slate-500 truncate">{item.description}</span>
              )}
              <span className="text-sm text-slate-600">
                {currency}{Number(item.unit_price).toFixed(2)} {item.pricing_mode === 'per_hour' ? 'per hour' : 'per booking'}
                {linePreview !== null && (
                  <span className="ml-2 font-semibold text-blue-700">
                    ({currency}{linePreview.toFixed(2)})
                  </span>
                )}
              </span>
            </span>
            <select
              aria-label={`Quantity for ${item.name}`}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-800 shrink-0"
              value={qty}
              disabled={!qty && Object.keys(quantities).length >= 16}
              onChange={(event) => {
                const next = { ...quantities };
                delete next[item.id];
                const quantity = Number(event.target.value);
                if (quantity > 0) next[item.id] = quantity;
                onChange(next);
              }}
            >
              {Array.from({ length: item.max_per_booking + 1 }, (_, i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
          </label>
        );
      })}
    </section>
  );
}

