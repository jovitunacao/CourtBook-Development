import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import type {
  FacilityRebookAuditSnapshot,
  FacilityRebookPolicy,
} from '../../types/rebook';
import {
  adminBlockRebookListing,
  fetchFacilityRebookAudit,
  fetchFacilityRebookPolicy,
  formatRebookCurrency,
  formatRebookStatusLabel,
  saveFacilityRebookPolicy,
} from '../../lib/rebookService';

export const RebookManagementPage: React.FC = () => {
  const { staffData, activePortalRole, isDemoSession } = useSupabaseAuth();
  const facilityId = staffData?.activeFacility?.id || '';
  const facilityName = staffData?.activeFacility?.name || 'Active Venue';
  const canEdit = activePortalRole === 'owner' || activePortalRole === 'admin';

  const [policy, setPolicy] = useState<FacilityRebookPolicy | null>(null);
  const [audit, setAudit] = useState<FacilityRebookAuditSnapshot>({
    events: [],
    open_listings: [],
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    if (!facilityId || isDemoSession) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [pRes, aRes] = await Promise.all([
        fetchFacilityRebookPolicy(facilityId),
        fetchFacilityRebookAudit(facilityId),
      ]);
      if (pRes.policy) setPolicy(pRes.policy);
      setAudit(aRes.snapshot);
      if (pRes.error) setNotice({ kind: 'err', text: pRes.error });
    } finally {
      setLoading(false);
    }
  }, [facilityId, isDemoSession]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy || !canEdit) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await saveFacilityRebookPolicy({
        facility_id: policy.facility_id,
        rebook_enabled: policy.rebook_enabled,
        transfers_enabled: policy.transfers_enabled,
        resale_enabled: policy.resale_enabled,
        cutoff_minutes_before_start: policy.cutoff_minutes_before_start,
        max_resale_markup_percent: policy.max_resale_markup_percent,
        allow_retransfer: policy.allow_retransfer,
        require_verified_payment: policy.require_verified_payment,
      });
      if (res.error) {
        setNotice({ kind: 'err', text: res.error });
        return;
      }
      if (res.policy) setPolicy(res.policy);
      setNotice({ kind: 'ok', text: 'Rebook policy updated.' });
      await loadAll();
    } finally {
      setSaving(false);
    }
  };

  const handleBlockListing = async (listingId: string) => {
    if (!canEdit) return;
    setNotice(null);
    const res = await adminBlockRebookListing(listingId, 'Removed by venue management');
    if (res.error) {
      setNotice({ kind: 'err', text: res.error });
      return;
    }
    setNotice({ kind: 'ok', text: 'Listing removed and seller notified.' });
    await loadAll();
  };

  return (
    <div className="space-y-6" data-testid="admin-rebook-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Rebook Transfers &amp; Resale
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Control player-to-player transfers, cutoff windows, resale price caps, and QR rotation audit logs for {facilityName}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-semibold ${
            notice.kind === 'ok'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
              : 'bg-red-50 border border-red-200 text-red-800'
          }`}
        >
          {notice.text}
        </div>
      )}

      {isDemoSession || !facilityId ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-xs text-slate-600">
          Connect a live facility account to configure Rebook policies and view transfer audit events.
        </div>
      ) : loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-[#155DFB]" />
          Loading Rebook configuration...
        </div>
      ) : (
        <>
          {policy && (
            <form
              onSubmit={handleSavePolicy}
              className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5"
            >
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#155DFB]" />
                <h2 className="text-sm font-extrabold text-[#051332]">Venue Rebook Policy</h2>
                {!canEdit && (
                  <span className="text-[11px] font-semibold text-slate-500">
                    (Read-only for staff)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                <label className="flex items-center gap-2.5 font-semibold text-[#051332]">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={policy.rebook_enabled}
                    onChange={(e) =>
                      setPolicy({ ...policy, rebook_enabled: e.target.checked })
                    }
                  />
                  <span>Enable Rebook module</span>
                </label>
                <label className="flex items-center gap-2.5 font-semibold text-[#051332]">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={policy.transfers_enabled}
                    onChange={(e) =>
                      setPolicy({ ...policy, transfers_enabled: e.target.checked })
                    }
                  />
                  <span>Allow direct transfers</span>
                </label>
                <label className="flex items-center gap-2.5 font-semibold text-[#051332]">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={policy.resale_enabled}
                    onChange={(e) =>
                      setPolicy({ ...policy, resale_enabled: e.target.checked })
                    }
                  />
                  <span>Allow public resale listings</span>
                </label>
                <label className="flex items-center gap-2.5 font-semibold text-[#051332]">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={policy.allow_retransfer}
                    onChange={(e) =>
                      setPolicy({ ...policy, allow_retransfer: e.target.checked })
                    }
                  />
                  <span>Allow re-transferring transferred slots</span>
                </label>
                <label className="flex items-center gap-2.5 font-semibold text-[#051332]">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={policy.require_verified_payment}
                    onChange={(e) =>
                      setPolicy({ ...policy, require_verified_payment: e.target.checked })
                    }
                  />
                  <span>Require verified captured payment</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-[#051332]">
                    Cutoff before start time (minutes)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={10080}
                    disabled={!canEdit}
                    value={policy.cutoff_minutes_before_start}
                    onChange={(e) =>
                      setPolicy({
                        ...policy,
                        cutoff_minutes_before_start: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-bold text-[#051332]">
                    Max resale markup (%) — 0 caps at face value
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    disabled={!canEdit}
                    value={policy.max_resale_markup_percent}
                    onChange={(e) =>
                      setPolicy({
                        ...policy,
                        max_resale_markup_percent: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold tabular-nums"
                  />
                </div>
              </div>

              {canEdit && (
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Save Policy</span>
                  </button>
                </div>
              )}
            </form>
          )}

          {/* Active Resale Listings */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <h2 className="text-sm font-extrabold text-[#051332]">
                Open Resale Listings ({audit.open_listings.length})
              </h2>
            </div>
            {audit.open_listings.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">No open resale listings for this venue.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {audit.open_listings.map((item) => (
                  <div
                    key={item.listing_id}
                    className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <p className="font-bold text-[#051332]">
                        <span className="font-mono">{item.reference_code}</span> · {item.court_name} ·{' '}
                        {item.booking_date} {item.time_slot_label}
                      </p>
                      <p className="text-slate-500">
                        {formatRebookCurrency(item.asking_price, item.currency)} (paid{' '}
                        {formatRebookCurrency(item.original_price, item.currency)}) ·{' '}
                        {formatRebookStatusLabel(item.status)}
                      </p>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => void handleBlockListing(item.listing_id)}
                        className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 font-bold inline-flex items-center gap-1 hover:bg-red-50 cursor-pointer"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Immutable Audit Trail */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <h2 className="text-sm font-extrabold text-[#051332]">
                Immutable Transfer &amp; QR Rotation Log ({audit.events.length})
              </h2>
            </div>
            {audit.events.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">No Rebook events recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-2.5">Event</th>
                      <th className="px-4 py-2.5">Reference</th>
                      <th className="px-4 py-2.5">QR Hash Rotation</th>
                      <th className="px-4 py-2.5">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {audit.events.map((ev) => (
                      <tr key={ev.id}>
                        <td className="px-4 py-2.5 font-bold text-[#051332]">{ev.event_type}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">
                          {ev.reference_code || '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                          {ev.old_token_hash_prefix || ev.new_token_hash_prefix
                            ? `${ev.old_token_hash_prefix || 'new'} → ${ev.new_token_hash_prefix || '—'}`
                            : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-slate-500">
                          {new Date(ev.created_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
