import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  Plus,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Users,
  Gift,
  Megaphone,
  Calendar,
  ShieldCheck,
  FileText,
  UserPlus,
  Building2,
} from 'lucide-react';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import {
  assignClubOfficer,
  createClub,
  createClubAnnouncement,
  createClubBenefit,
  createClubEvent,
  createClubTier,
  fetchOrgClubsSnapshot,
  redeemClubBenefit,
  reviewClubMembershipRequest,
  updateClubMembershipStatus,
  type OrgClubsSnapshot,
} from '../../lib/clubsService';
import { formatManilaDate, formatManilaDateTime } from '../../lib/openPlayService';
import type {
  BenefitType,
  ClubJoinPolicy,
  ClubMembershipStatus,
  ClubOfficerRole,
  ClubVisibility,
} from '../../types/ecosystem';

type ClubsAdminTab = 'overview' | 'requests' | 'members' | 'tiers' | 'comms' | 'audit';

const SPORTS_LIST = ['Pickleball', 'Badminton', 'Tennis', 'Basketball', 'Volleyball', 'Padel'];

export const ClubsManagementPage: React.FC = () => {
  const { user, staffData, activePortalRole, isDemoSession } = useSupabaseAuth();

  const orgId = staffData?.activeOrganization?.id || '';
  const orgName = staffData?.activeOrganization?.name || 'Organization';
  const orgFacilities = useMemo(() => staffData?.availableFacilities || [], [staffData]);

  const isLiveAuthorized = Boolean(
    user && !isDemoSession && orgId && (activePortalRole === 'owner' || activePortalRole === 'admin')
  );

  const [tab, setTab] = useState<ClubsAdminTab>('overview');
  const [snapshot, setSnapshot] = useState<OrgClubsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedClubId, setSelectedClubId] = useState<string>('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Create Club Form
  const [clubName, setClubName] = useState('');
  const [clubSlug, setClubSlug] = useState('');
  const [clubDesc, setClubDesc] = useState('');
  const [clubVisibility, setClubVisibility] = useState<ClubVisibility>('public');
  const [clubJoinPolicy, setClubJoinPolicy] = useState<ClubJoinPolicy>('approval_required');
  const [clubCity, setClubCity] = useState('');
  const [clubSports, setClubSports] = useState<string[]>(['Pickleball']);
  const [selectedFacIds, setSelectedFacIds] = useState<string[]>([]);

  // Create Tier Form
  const [tierName, setTierName] = useState('');
  const [tierDesc, setTierDesc] = useState('');
  const [tierDurationDays, setTierDurationDays] = useState<string>('365');

  // Create Benefit Form
  const [benefitTierId, setBenefitTierId] = useState<string>('');
  const [benefitType, setBenefitType] = useState<BenefitType>('court_discount_percent');
  const [benefitTitle, setBenefitTitle] = useState('');
  const [benefitPercent, setBenefitPercent] = useState('10');
  const [benefitFixedPhp, setBenefitFixedPhp] = useState('100');
  const [benefitAllowanceQty, setBenefitAllowanceQty] = useState('1');
  const [benefitMerchName, setBenefitMerchName] = useState('');

  // Redeem benefit
  const [redeemBenefitId, setRedeemBenefitId] = useState('');
  const [redeemMembershipId, setRedeemMembershipId] = useState('');
  const [redeemNotes, setRedeemNotes] = useState('');

  // Officer Assignment
  const [officerUserId, setOfficerUserId] = useState('');
  const [officerRole, setOfficerRole] = useState<ClubOfficerRole>('club_admin');

  // Announcement & Event Forms
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annVisibility, setAnnVisibility] = useState<'public' | 'members' | 'tier'>('members');
  const [evTitle, setEvTitle] = useState('');
  const [evStartsAt, setEvStartsAt] = useState('');
  const [evLocation, setEvLocation] = useState('');
  const [evVisibility, setEvVisibility] = useState<'public' | 'members' | 'tier'>('members');

  const showMsg = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice((p) => (p?.text === text ? null : p)), 4500);
  }, []);

  const loadSnapshot = useCallback(async () => {
    if (!user || isDemoSession || !orgId) {
      setSnapshot(null);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchOrgClubsSnapshot(orgId);
      if (res.error) {
        showMsg('error', res.error);
      } else if (res.snapshot) {
        setSnapshot(res.snapshot);
        if (!selectedClubId && res.snapshot.clubs.length > 0) {
          setSelectedClubId(res.snapshot.clubs[0].id);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [user, isDemoSession, orgId, selectedClubId, showMsg]);

  useEffect(() => {
    if (orgFacilities.length > 0 && selectedFacIds.length === 0) {
      setSelectedFacIds([orgFacilities[0].id]);
    }
  }, [orgFacilities, selectedFacIds.length]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const activeClub = useMemo(
    () => snapshot?.clubs.find((c) => c.id === selectedClubId) || snapshot?.clubs[0] || null,
    [snapshot, selectedClubId]
  );

  const clubTiers = useMemo(
    () => (snapshot?.tiers || []).filter((t) => !activeClub || t.club_id === activeClub.id),
    [snapshot, activeClub]
  );
  const clubBenefits = useMemo(
    () => (snapshot?.benefits || []).filter((b) => !activeClub || b.club_id === activeClub.id),
    [snapshot, activeClub]
  );
  const clubRequests = useMemo(
    () => (snapshot?.requests || []).filter((r) => !activeClub || r.club_id === activeClub.id),
    [snapshot, activeClub]
  );
  const clubMemberships = useMemo(
    () => (snapshot?.memberships || []).filter((m) => !activeClub || m.club_id === activeClub.id),
    [snapshot, activeClub]
  );

  const handleCreateClub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isLiveAuthorized || !clubName.trim() || selectedFacIds.length === 0) {
      showMsg('error', 'Club name and at least one same-organization facility are required.');
      return;
    }
    const cleanSlug = (
      clubSlug.trim() ||
      clubName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
    ).slice(0, 60);

    const res = await createClub({
      organization_id: orgId,
      name: clubName.trim(),
      slug: cleanSlug,
      description: clubDesc.trim() || undefined,
      visibility: clubVisibility,
      join_policy: clubJoinPolicy,
      sport_focus: clubSports,
      city: clubCity.trim() || undefined,
      facility_ids: selectedFacIds,
    });
    if (!res.success) {
      showMsg('error', res.error || 'Could not create club.');
      return;
    }
    setClubName('');
    setClubSlug('');
    setClubDesc('');
    if (res.club_id) setSelectedClubId(res.club_id);
    showMsg('success', 'Club created and linked to your selected organization facilities.');
    await loadSnapshot();
  };

  const handleCreateTier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClub || !tierName.trim()) return;
    const dur = parseInt(tierDurationDays, 10);
    const res = await createClubTier({
      club_id: activeClub.id,
      name: tierName.trim(),
      description: tierDesc.trim() || undefined,
      display_price_label: 'Free / Facility Approved',
      duration_days: Number.isFinite(dur) && dur > 0 ? dur : null,
    });
    if (!res.success) showMsg('error', res.error || 'Could not create tier.');
    else {
      setTierName('');
      setTierDesc('');
      showMsg('success', 'Membership tier saved.');
      await loadSnapshot();
    }
  };

  const handleCreateBenefit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClub || !benefitTitle.trim()) return;
    const res = await createClubBenefit({
      club_id: activeClub.id,
      tier_id: benefitTierId || null,
      benefit_type: benefitType,
      title: benefitTitle.trim(),
      discount_percent: benefitType === 'court_discount_percent' ? Number(benefitPercent) : null,
      discount_fixed_php: benefitType === 'court_discount_fixed' ? Number(benefitFixedPhp) : null,
      allowance_quantity:
        benefitType === 'merchandise_entitlement' ? Math.max(1, parseInt(benefitAllowanceQty, 10) || 1) : null,
      merchandise_item_name: benefitType === 'merchandise_entitlement' ? benefitMerchName.trim() || benefitTitle.trim() : null,
    });
    if (!res.success) showMsg('error', res.error || 'Could not save benefit.');
    else {
      setBenefitTitle('');
      setBenefitMerchName('');
      showMsg('success', 'Club benefit configured.');
      await loadSnapshot();
    }
  };

  const handleRedeemBenefit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!redeemBenefitId || !redeemMembershipId) return;
    const res = await redeemClubBenefit(redeemBenefitId, redeemMembershipId, 1, redeemNotes.trim() || undefined);
    if (!res.success) showMsg('error', res.error || 'Redemption failed.');
    else {
      setRedeemNotes('');
      showMsg('success', 'Benefit redemption recorded atomically.');
      await loadSnapshot();
    }
  };

  if (!user || isDemoSession) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
        <Award className="w-8 h-8 text-[#155DFB] mx-auto" />
        <h1 className="text-lg font-extrabold text-[#051332]">Clubs Management</h1>
        <p className="text-xs text-slate-600 max-w-md mx-auto">
          Sign in with an active live organization owner or admin account to create facility-scoped clubs, review members, and configure benefits.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="clubs-management-page">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Clubs &amp; Memberships
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Create clubs across {orgName} facilities, approve members, assign officers, and configure member benefits.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {snapshot && snapshot.clubs.length > 0 && (
            <select
              aria-label="Select active club"
              value={activeClub?.id || ''}
              onChange={(e) => setSelectedClubId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-[#051332]"
            >
              {snapshot.clubs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.active_member_count} active)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2.5 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span className="font-semibold">{notice.text}</span>
        </div>
      )}

      {/* Sub-Navigation */}
      <div className="inline-flex flex-wrap rounded-xl border border-slate-200 p-1 bg-white text-xs font-bold gap-1">
        {(
          [
            { id: 'overview', label: 'Clubs & Setup', icon: Building2 },
            { id: 'requests', label: `Requests (${clubRequests.filter((r) => r.status === 'pending').length})`, icon: UserPlus },
            { id: 'members', label: `Members (${clubMemberships.length})`, icon: Users },
            { id: 'tiers', label: 'Tiers & Benefits', icon: Gift },
            { id: 'comms', label: 'Announcements & Events', icon: Megaphone },
            { id: 'audit', label: 'Audit Trail', icon: FileText },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                tab === item.id
                  ? 'bg-[#051332] text-white'
                  : 'text-slate-600 hover:text-[#051332] hover:bg-slate-50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* OVERVIEW / CREATE CLUB */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-6 space-y-3">
            <h2 className="text-sm font-extrabold text-[#051332]">Organization Clubs</h2>
            {(snapshot?.clubs || []).length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-6 text-xs text-slate-500">
                No clubs created yet. Use the form on the right to create your first club.
              </div>
            ) : (
              (snapshot?.clubs || []).map((c) => (
                <div
                  key={c.id}
                  onClick={() => setSelectedClubId(c.id)}
                  className={`bg-white rounded-2xl border p-4 cursor-pointer space-y-2 ${
                    activeClub?.id === c.id ? 'border-[#155DFB] ring-1 ring-[#155DFB]' : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="uppercase text-[#155DFB]">
                      {c.visibility} · {c.join_policy.replace('_', ' ')}
                    </span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {c.active_member_count} active · {c.pending_requests_count ?? 0} pending
                    </span>
                  </div>
                  <h3 className="text-base font-extrabold text-[#051332]">{c.name}</h3>
                  <p className="text-xs text-slate-600">
                    Facilities: {c.facility_names.join(', ') || 'None'}
                  </p>
                </div>
              ))
            )}
          </div>

          {isLiveAuthorized && (
            <form
              onSubmit={handleCreateClub}
              className="lg:col-span-6 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4"
            >
              <h2 className="text-base font-extrabold text-[#051332]">Create New Club</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Club Name *</label>
                  <input
                    type="text"
                    required
                    value={clubName}
                    onChange={(e) => setClubName(e.target.value)}
                    placeholder="e.g. Manila Smash Pickleball Club"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-bold text-[#051332] mb-1">URL Slug</label>
                  <input
                    type="text"
                    value={clubSlug}
                    onChange={(e) => setClubSlug(e.target.value)}
                    placeholder="manila-smash-club"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Visibility</label>
                  <select
                    value={clubVisibility}
                    onChange={(e) => setClubVisibility(e.target.value as ClubVisibility)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="public">Public (Listed in Directory)</option>
                    <option value="private">Private (Link/Members)</option>
                    <option value="invite_only">Invite Only</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Join Policy</label>
                  <select
                    value={clubJoinPolicy}
                    onChange={(e) => setClubJoinPolicy(e.target.value as ClubJoinPolicy)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="approval_required">Approval Required</option>
                    <option value="open">Open Auto-Join (Free)</option>
                    <option value="invite_only">Invite Only</option>
                  </select>
                </div>
              </div>

              <div className="text-xs">
                <label className="block font-bold text-[#051332] mb-1">City</label>
                <input
                  type="text"
                  value={clubCity}
                  onChange={(e) => setClubCity(e.target.value)}
                  placeholder="Makati"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>

              <div className="text-xs">
                <label className="block font-bold text-[#051332] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={clubDesc}
                  onChange={(e) => setClubDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>

              <div className="text-xs space-y-1.5">
                <p className="font-bold text-[#051332]">Sports Focus</p>
                <div className="flex flex-wrap gap-2">
                  {SPORTS_LIST.map((sp) => {
                    const checked = clubSports.includes(sp);
                    return (
                      <label key={sp} className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setClubSports((prev) =>
                              checked ? prev.filter((x) => x !== sp) : [...prev, sp]
                            )
                          }
                        />
                        <span>{sp}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="text-xs space-y-1.5 pt-2 border-t border-slate-100">
                <p className="font-bold text-[#051332]">
                  Participating Facilities (Strictly within {orgName}) *
                </p>
                <div className="space-y-1.5">
                  {orgFacilities.map((fac) => {
                    const checked = selectedFacIds.includes(fac.id);
                    return (
                      <label key={fac.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedFacIds((prev) =>
                              checked ? prev.filter((id) => id !== fac.id) : [...prev, fac.id]
                            )
                          }
                        />
                        <span className="font-semibold text-[#051332]">{fac.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Create Club</span>
              </button>
            </form>
          )}
        </div>
      )}

      {/* MEMBERSHIP REQUESTS */}
      {tab === 'requests' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
          <h2 className="text-sm font-extrabold text-[#051332]">Membership Applications</h2>
          {clubRequests.length === 0 ? (
            <p className="text-xs text-slate-500">No membership requests found for this club.</p>
          ) : (
            <div className="space-y-2.5">
              {clubRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-3.5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="font-extrabold text-[#051332]">
                      {req.requester_name || req.user_id.slice(0, 8)} ·{' '}
                      <span className="uppercase text-[#155DFB]">{req.status}</span>
                    </p>
                    <p className="text-slate-500">
                      Tier: {req.requested_tier_name || 'Standard'} · {formatManilaDate(req.created_at)}
                    </p>
                    {req.player_note && <p className="text-slate-700">&ldquo;{req.player_note}&rdquo;</p>}
                  </div>
                  {req.status === 'pending' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void reviewClubMembershipRequest({
                            request_id: req.id,
                            decision: 'approved',
                            initial_status: 'active',
                          }).then((r) => {
                            if (r.error) showMsg('error', r.error);
                            else {
                              showMsg('success', 'Member approved & activated.');
                              void loadSnapshot();
                            }
                          })
                        }
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white font-bold cursor-pointer"
                      >
                        Approve Active
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void reviewClubMembershipRequest({
                            request_id: req.id,
                            decision: 'rejected',
                          }).then((r) => {
                            if (r.error) showMsg('error', r.error);
                            else {
                              showMsg('success', 'Request declined.');
                              void loadSnapshot();
                            }
                          })
                        }
                        className="px-3.5 py-1.5 rounded-lg border border-red-200 text-red-700 font-bold cursor-pointer"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MEMBERS & OFFICERS */}
      {tab === 'members' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <h2 className="text-sm font-extrabold text-[#051332]">Club Roster</h2>
            {clubMemberships.length === 0 ? (
              <p className="text-xs text-slate-500">No members in roster yet.</p>
            ) : (
              <div className="space-y-2.5">
                {clubMemberships.map((m) => (
                  <div
                    key={m.id}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <p className="font-extrabold text-[#051332]">
                        {m.member_display_name || m.user_id.slice(0, 8)} ·{' '}
                        <span className="font-mono text-slate-600">{m.membership_code}</span>
                      </p>
                      <p className="text-slate-500">
                        {m.tier_name || 'Standard'} · Status: <strong>{m.status}</strong>
                      </p>
                    </div>
                    <select
                      aria-label="Change member status"
                      value={m.status}
                      onChange={(e) =>
                        void updateClubMembershipStatus(
                          m.id,
                          e.target.value as ClubMembershipStatus,
                          m.tier_id
                        ).then((r) => {
                          if (r.error) showMsg('error', r.error);
                          else {
                            showMsg('success', 'Membership status updated.');
                            void loadSnapshot();
                          }
                        })
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold"
                    >
                      <option value="active">active</option>
                      <option value="pending_activation">pending_activation</option>
                      <option value="suspended">suspended</option>
                      <option value="expired">expired</option>
                      <option value="cancelled">cancelled</option>
                    </select>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#155DFB]" />
              <h2 className="text-sm font-extrabold text-[#051332]">Assign Scoped Officer</h2>
            </div>
            <p className="text-slate-500">
              Officers only manage their assigned club, never financial ledger or facility payout settings.
            </p>
            <input
              type="text"
              value={officerUserId}
              onChange={(e) => setOfficerUserId(e.target.value)}
              placeholder="User UUID (from roster)"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
            />
            <select
              value={officerRole}
              onChange={(e) => setOfficerRole(e.target.value as ClubOfficerRole)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold"
            >
              <option value="club_admin">Club Admin</option>
              <option value="membership_officer">Membership Officer</option>
              <option value="event_organizer">Event Organizer</option>
              <option value="club_moderator">Club Moderator</option>
            </select>
            <button
              type="button"
              onClick={() => {
                if (!activeClub || !officerUserId.trim()) return;
                void assignClubOfficer(activeClub.id, officerUserId.trim(), officerRole).then((r) => {
                  if (r.error) showMsg('error', r.error);
                  else {
                    setOfficerUserId('');
                    showMsg('success', 'Club officer assigned.');
                    void loadSnapshot();
                  }
                });
              }}
              className="w-full py-2 rounded-xl bg-[#051332] text-white font-bold cursor-pointer"
            >
              Assign Club Role
            </button>
          </div>
        </div>
      )}

      {/* TIERS & BENEFITS */}
      {tab === 'tiers' && activeClub && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-6 space-y-5">
            <form onSubmit={handleCreateTier} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
              <h2 className="text-sm font-extrabold text-[#051332]">
                Membership Tiers · {activeClub.name}
              </h2>
              <p className="text-slate-500">
                Free or manually approved facility tiers (online recurring subscription billing is disabled).
              </p>
              <input
                type="text"
                required
                value={tierName}
                onChange={(e) => setTierName(e.target.value)}
                placeholder="Tier Name (e.g. Gold Member)"
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={tierDesc}
                  onChange={(e) => setTierDesc(e.target.value)}
                  placeholder="Description"
                  className="px-3 py-2 rounded-xl border border-slate-200"
                />
                <input
                  type="number"
                  value={tierDurationDays}
                  onChange={(e) => setTierDurationDays(e.target.value)}
                  placeholder="Duration days (365)"
                  className="px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
              <button type="submit" className="px-4 py-2 rounded-xl bg-[#051332] text-white font-bold cursor-pointer">
                Add Tier
              </button>

              {clubTiers.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-1.5">
                  {clubTiers.map((t) => (
                    <div key={t.id} className="p-2.5 rounded-lg bg-slate-50 flex justify-between">
                      <span className="font-bold text-[#051332]">{t.name}</span>
                      <span className="text-slate-500">{t.display_price_label || 'Manual'}</span>
                    </div>
                  ))}
                </div>
              )}
            </form>

            <form onSubmit={handleRedeemBenefit} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
              <h2 className="text-sm font-extrabold text-[#051332]">Record Merchandise / Perk Redemption</h2>
              <select
                value={redeemMembershipId}
                onChange={(e) => setRedeemMembershipId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="">Select Active Member...</option>
                {clubMemberships
                  .filter((m) => m.status === 'active')
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.member_display_name || m.membership_code} ({m.membership_code})
                    </option>
                  ))}
              </select>
              <select
                value={redeemBenefitId}
                onChange={(e) => setRedeemBenefitId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="">Select Merchandise / Perk Benefit...</option>
                {clubBenefits
                  .filter((b) => b.benefit_type === 'merchandise_entitlement' || b.benefit_type === 'custom_perk')
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
              </select>
              <input
                type="text"
                value={redeemNotes}
                onChange={(e) => setRedeemNotes(e.target.value)}
                placeholder="Handed over jersey size M / notes"
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
              <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold cursor-pointer">
                Record Claim
              </button>
            </form>
          </div>

          <form onSubmit={handleCreateBenefit} className="lg:col-span-6 bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
            <h2 className="text-sm font-extrabold text-[#051332]">Configure Member Benefits &amp; Perks</h2>
            <p className="text-slate-500">
              Highest eligible court discount previews cleanly in checkout without stacking or altering live HitPay capture settlement.
            </p>
            <select
              value={benefitTierId}
              onChange={(e) => setBenefitTierId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
            >
              <option value="">All Club Tiers</option>
              {clubTiers.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <select
              value={benefitType}
              onChange={(e) => setBenefitType(e.target.value as BenefitType)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
            >
              <option value="court_discount_percent">Court Discount (%)</option>
              <option value="court_discount_fixed">Court Discount (Fixed PHP)</option>
              <option value="merchandise_entitlement">Merchandise Entitlement</option>
              <option value="custom_perk">Custom Member Perk</option>
              <option value="guest_pass" disabled>Guest Pass (Coming Soon · Disabled)</option>
              <option value="hour_allowance" disabled>Hour Allowance (Coming Soon · Disabled)</option>
            </select>
            <input
              type="text"
              required
              value={benefitTitle}
              onChange={(e) => setBenefitTitle(e.target.value)}
              placeholder="Benefit Title (e.g. 15% Member Court Rate)"
              className="w-full px-3 py-2 rounded-xl border border-slate-200"
            />
            {benefitType === 'court_discount_percent' && (
              <input
                type="number"
                min={1}
                max={100}
                value={benefitPercent}
                onChange={(e) => setBenefitPercent(e.target.value)}
                placeholder="Percent (1-100)"
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            )}
            {benefitType === 'court_discount_fixed' && (
              <input
                type="number"
                min={1}
                value={benefitFixedPhp}
                onChange={(e) => setBenefitFixedPhp(e.target.value)}
                placeholder="Fixed PHP discount"
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            )}
            {benefitType === 'merchandise_entitlement' && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={benefitMerchName}
                  onChange={(e) => setBenefitMerchName(e.target.value)}
                  placeholder="Item Name (e.g. Club Dry-Fit)"
                  className="px-3 py-2 rounded-xl border border-slate-200"
                />
                <input
                  type="number"
                  min={1}
                  value={benefitAllowanceQty}
                  onChange={(e) => setBenefitAllowanceQty(e.target.value)}
                  placeholder="Max Qty"
                  className="px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
            )}
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#155DFB] text-white font-bold cursor-pointer">
              Save Benefit
            </button>

            {clubBenefits.length > 0 && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                {clubBenefits.map((b) => (
                  <div key={b.id} className="p-2.5 rounded-lg bg-slate-50 flex justify-between items-center">
                    <div>
                      <p className="font-bold text-[#051332]">{b.title}</p>
                      <p className="text-[11px] text-slate-500">
                        {b.tier_name || 'All Tiers'} · {b.benefit_type.replace(/_/g, ' ')}
                      </p>
                    </div>
                    {!b.is_implemented && (
                      <span className="text-[11px] font-bold text-amber-700">Coming Soon</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </form>
        </div>
      )}

      {/* ANNOUNCEMENTS & EVENTS */}
      {tab === 'comms' && activeClub && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start text-xs">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!annTitle.trim() || !annBody.trim()) return;
              void createClubAnnouncement({
                club_id: activeClub.id,
                title: annTitle.trim(),
                body: annBody.trim(),
                visibility: annVisibility,
              }).then((r) => {
                if (r.error) showMsg('error', r.error);
                else {
                  setAnnTitle('');
                  setAnnBody('');
                  showMsg('success', 'Club announcement published.');
                  void loadSnapshot();
                }
              });
            }}
            className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
          >
            <h2 className="text-sm font-extrabold text-[#051332]">Post Announcement</h2>
            <input
              type="text"
              required
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder="Announcement Title"
              className="w-full px-3 py-2 rounded-xl border border-slate-200"
            />
            <textarea
              rows={3}
              required
              value={annBody}
              onChange={(e) => setAnnBody(e.target.value)}
              placeholder="Write your club update..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200"
            />
            <select
              value={annVisibility}
              onChange={(e) => setAnnVisibility(e.target.value as 'public' | 'members' | 'tier')}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
            >
              <option value="members">Club Members Only</option>
              <option value="public">Public Club Showcase</option>
            </select>
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#155DFB] text-white font-bold cursor-pointer">
              Publish Announcement
            </button>
          </form>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!evTitle.trim() || !evStartsAt) return;
              void createClubEvent({
                club_id: activeClub.id,
                title: evTitle.trim(),
                starts_at: `${evStartsAt}:00+08:00`,
                location_label: evLocation.trim() || undefined,
                visibility: evVisibility,
              }).then((r) => {
                if (r.error) showMsg('error', r.error);
                else {
                  setEvTitle('');
                  setEvLocation('');
                  showMsg('success', 'Club event published.');
                  void loadSnapshot();
                }
              });
            }}
            className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
          >
            <h2 className="text-sm font-extrabold text-[#051332]">Schedule Club Event</h2>
            <input
              type="text"
              required
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              placeholder="Event Title (e.g. Monthly Club Ladder)"
              className="w-full px-3 py-2 rounded-xl border border-slate-200"
            />
            <input
              type="datetime-local"
              required
              value={evStartsAt}
              onChange={(e) => setEvStartsAt(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200"
            />
            <input
              type="text"
              value={evLocation}
              onChange={(e) => setEvLocation(e.target.value)}
              placeholder="Court / Venue Note"
              className="w-full px-3 py-2 rounded-xl border border-slate-200"
            />
            <select
              value={evVisibility}
              onChange={(e) => setEvVisibility(e.target.value as 'public' | 'members' | 'tier')}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
            >
              <option value="members">Club Members Only</option>
              <option value="public">Public Club Showcase</option>
            </select>
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#051332] text-white font-bold cursor-pointer">
              Publish Event
            </button>
          </form>
        </div>
      )}

      {/* AUDIT EVENTS */}
      {tab === 'audit' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
          <h2 className="text-sm font-extrabold text-[#051332]">Immutable Club Audit Events</h2>
          {(snapshot?.audit_events || []).length === 0 ? (
            <p className="text-slate-500">No audit events logged yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {(snapshot?.audit_events || []).map((ev) => (
                <div key={ev.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <p className="font-bold text-[#051332]">{ev.summary}</p>
                    <p className="text-[11px] font-mono text-slate-500">{ev.event_type}</p>
                  </div>
                  <span className="text-slate-400 shrink-0">{formatManilaDateTime(ev.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
