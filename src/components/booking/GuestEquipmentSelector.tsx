import { useEffect, useState } from 'react';
import { resolveEquipmentDisplayImage } from '../../data/equipmentImageLibrary';
import { supabase, type SupabaseCourt } from '../../lib/supabaseClient';

export interface GuestRental {
  id: string;
  name: string;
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

export function GuestEquipmentSelector({ facilityId, court, quantities, onChange, onCatalog }: {
  facilityId: string;
  court: SupabaseCourt;
  quantities: Record<string, number>;
  onChange: (quantities: Record<string, number>) => void;
  onCatalog: (items: GuestRental[]) => void;
}) {
  const [items, setItems] = useState<GuestRental[]>([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    void supabase.rpc('get_public_facility_equipment_catalog', { p_facility_id: facilityId }).then(({ data, error }) => {
      if (!active) return;
      const eligible = error ? [] : ((data ?? []) as GuestRental[]).filter(item =>
        item.item_type === 'rental' && item.has_available_stock &&
        (!item.restrict_to_courts || item.eligible_court_ids.includes(court.id)) &&
        (!item.sport_types.length || item.sport_types.some(sport => sport.toLowerCase() === court.sport_type.toLowerCase()))
      );
      setError(Boolean(error));
      setItems(eligible);
      onCatalog(eligible);
    });
    return () => { active = false; };
  }, [facilityId, court.id, court.sport_type, onCatalog]);

  if (error) return <p className="text-sm text-slate-600">Equipment could not be loaded. You can still book the court.</p>;
  if (!items.length) return null;

  return (
    <section aria-label="Equipment rentals" className="space-y-3 rounded-2xl border border-slate-200 p-5">
      <h3 className="font-bold text-slate-900">Add Equipment <span className="text-sm font-normal text-slate-500">(optional)</span></h3>
      <p className="text-sm text-slate-600">Availability is confirmed at checkout.</p>
      {items.map(item => (
        <label key={item.id} className="flex items-center gap-3 border-t border-slate-100 pt-3">
          <img alt="" className="h-12 w-12 rounded-lg bg-slate-50 p-2" src={resolveEquipmentDisplayImage({
            itemName: item.name, itemType: 'rental', sportTypes: item.sport_types,
          }).src} />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-slate-900">{item.name}</span>
            <span className="text-sm text-slate-600">₱{Number(item.unit_price).toFixed(2)} {item.pricing_mode === 'per_hour' ? 'per hour' : 'per booking'}</span>
          </span>
          <select
            aria-label={`Quantity for ${item.name}`}
            className="rounded-lg border border-slate-300 px-2 py-1"
            value={quantities[item.id] ?? 0}
            disabled={!quantities[item.id] && Object.keys(quantities).length >= 16}
            onChange={event => {
              const next = { ...quantities };
              delete next[item.id];
              const quantity = Number(event.target.value);
              if (quantity) next[item.id] = quantity;
              onChange(next);
            }}
          >
            {Array.from({ length: item.max_per_booking + 1 }, (_, i) => <option key={i} value={i}>{i}</option>)}
          </select>
        </label>
      ))}
    </section>
  );
}
