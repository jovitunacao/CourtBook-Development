import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Award,
  Plus,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Users,
  Gift,
  Megaphone,
  FileText,
  UserPlus,
  Building2,
  Edit3,
  Copy,
  Check,
  ExternalLink,
  Archive,
  RotateCcw,
  Globe,
  EyeOff,
  Search,
  Image as ImageIcon,
  Trash2,
  ShieldCheck,
  X,
  Eye,
  MapPin,
  Calendar,
} from 'lucide-react';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import {
  archiveClub,
  assignClubOfficer,
  createClub,
  createClubAnnouncement,
  createClubBenefit,
  createClubEvent,
  createClubTier,
  fetchClubMembershipApplicationDetail,
  fetchOrgClubsSnapshot,
  getClubPublicUrl,
  redeemClubBenefit,
  resolveClubMediaUrl,
  restoreClub,
  reviewClubMembershipRequest,
  setClubPublishedStatus,
  slugifyClubName,
  updateClubDetails,
  updateClubMembershipStatus,
  uploadClubMedia,
  type OrgClubsSnapshot,
} from '../../lib/clubsService';
import { getSignedAvatarUrl } from '../../lib/playerService';
import { formatManilaDate, formatManilaDateTime } from '../../lib/openPlayService';
import type {
  BenefitType,
  ClubJoinPolicy,
  ClubMembershipApplicationDetail,
  ClubMembershipRequestRecord,
  ClubMembershipStatus,
  ClubOfficerRole,
  ClubRecord,
  ClubVisibility,
} from '../../types/ecosystem';

type ClubsAdminTab = 'overview' | 'requests' | 'members' | 'tiers' | 'comms' | 'audit';
type ClubStatusFilter = 'published' | 'unpublished' | 'archived' | 'all';
type RequestStatusFilter = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'all';

const SPORTS_LIST = ['Pickleball', 'Badminton', 'Tennis', 'Basketball', 'Volleyball', 'Padel'];

type ActiveModalState =
  | null
  | { type: 'edit'; club: ClubRecord }
  | { type: 'publish_toggle'; club: ClubRecord; nextPublished: boolean }
  | { type: 'archive'; club: ClubRecord }
  | { type: 'restore'; club: ClubRecord };

type ReviewDecisionModalState =
  | null
  | { type: 'approve'; req: ClubMembershipRequestRecord }
  | { type: 'decline'; req: ClubMembershipRequestRecord };

function getClubLifecycleStatus(club: ClubRecord): 'published' | 'unpublished' | 'archived' {
  if (club.deleted_at) return 'archived';
  return club.is_active ? 'published' : 'unpublished';
}

function getApplicantInitials(name?: string | null): string {
  const cleaned = (name || 'Player').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return cleaned.slice(0, 2).toUpperCase();
}

export const ClubsManagementPage: React.FC = () => {
  const location = useLocation();
  const {
    user,
    staffData,
    activePortalRole,
    accountCapabilities,
    isDemoSession,
    refreshDbNotifications,
  } = useSupabaseAuth();

  const orgId = staffData?.activeOrganization?.id || '';
  const orgName = staffData?.activeOrganization?.name || 'Organization';
  const isOrgDemo = Boolean(staffData?.activeOrganization?.is_demo);
  const orgFacilities = useMemo(() => staffData?.availableFacilities || [], [staffData]);

  const isOrgAdmin = Boolean(
    user && !isDemoSession && orgId && (activePortalRole === 'owner' || activePortalRole === 'admin')
  );
  const isClubOfficer = Boolean(user && !isDemoSession && accountCapabilities?.is_club_officer);
  const canLoadWorkspace = Boolean(user && !isDemoSession && (orgId || isClubOfficer));

  const [tab, setTab] = useState<ClubsAdminTab>('overview');
  const [statusFilter, setStatusFilter] = useState<ClubStatusFilter>('published');
  const [requestStatusFilter, setRequestStatusFilter] = useState<RequestStatusFilter>('pending');
  const [clubSearch, setClubSearch] = useState('');
  const [snapshot, setSnapshot] = useState<OrgClubsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedClubId, setSelectedClubId] = useState<string>('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedClubId, setCopiedClubId] = useState<string | null>(null);
  const [modal, setModal] = useState<ActiveModalState>(null);
  const [modalBusy, setModalBusy] = useState(false);

  // Applicant review / consent inspection & decision confirmation modals
  const [reviewRequest, setReviewRequest] = useState<ClubMembershipRequestRecord | null>(null);
  const [reviewDetail, setReviewDetail] = useState<ClubMembershipApplicationDetail | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [decisionModal, setDecisionModal] = useState<ReviewDecisionModalState>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [avatarUrlMap, setAvatarUrlMap] = useState<Record<string, string>>({});
  const handledSearchRef = useRef<string>('');

  // Create Club Form
  const [clubName, setClubName] = useState('');
  const [clubDesc, setClubDesc] = useState('');
  const [clubVisibility, setClubVisibility] = useState<ClubVisibility>('public');
  const [clubJoinPolicy, setClubJoinPolicy] = useState<ClubJoinPolicy>('approval_required');
  const [clubCity, setClubCity] = useState('');
  const [clubProvince, setClubProvince] = useState('');
  const [clubSports, setClubSports] = useState<string[]>(['Pickleball']);
  const [selectedFacIds, setSelectedFacIds] = useState<string[]>([]);
  const [createLogoFile, setCreateLogoFile] = useState<File | null>(null);
  const [createCoverFile, setCreateCoverFile] = useState<File | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Edit Modal Form
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editVisibility, setEditVisibility] = useState<ClubVisibility>('public');
  const [editJoinPolicy, setEditJoinPolicy] = useState<ClubJoinPolicy>('approval_required');
  const [editCity, setEditCity] = useState('');
  const [editProvince, setEditProvince] = useState('');
  const [editSports, setEditSports] = useState<string[]>([]);
  const [editFacIds, setEditFacIds] = useState<string[]>([]);
  const [editLogoFile, setEditLogoFile] = useState<File | null>(null);
  const [editCoverFile, setEditCoverFile] = useState<File | null>(null);
  const [editClearLogo, setEditClearLogo] = useState(false);
  const [editClearCover, setEditClearCover] = useState(false);

  // Archive & Restore Modal Inputs
  const [archiveReason, setArchiveReason] = useState('');
  const [restorePublishNow, setRestorePublishNow] = useState(false);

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
    setTimeout(() => setNotice((p) => (p?.text === text ? null : p)), 5000);
  }, []);

  const loadSnapshot = useCallback(async () => {
    if (!canLoadWorkspace) {
      setSnapshot(null);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchOrgClubsSnapshot(orgId || null);
      if (res.error) {
        showMsg('error', res.error);
      } else if (res.snapshot) {
        setSnapshot(res.snapshot);
        setSelectedClubId((prev) => {
          if (prev && res.snapshot?.clubs.some((c) => c.id === prev)) return prev;
          return res.snapshot?.clubs[0]?.id || '';
        });
      }
    } finally {
      setLoading(false);
    }
  }, [canLoadWorkspace, orgId, showMsg]);

  useEffect(() => {
    if (orgFacilities.length > 0 && selectedFacIds.length === 0) {
      setSelectedFacIds([orgFacilities[0].id]);
    }
  }, [orgFacilities, selectedFacIds.length]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  // Accessible Escape-key dismissal for open confirmation/edit/review modals
  useEffect(() => {
    if (!modal && !reviewRequest && !decisionModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (decisionModal && !decisionBusy) {
        setDecisionModal(null);
      } else if (reviewRequest && !decisionBusy) {
        setReviewRequest(null);
        setReviewDetail(null);
      } else if (modal && !modalBusy) {
        setModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal, modalBusy, reviewRequest, decisionModal, decisionBusy]);

  const openApplicationReviewModal = useCallback(async (req: ClubMembershipRequestRecord) => {
    setReviewRequest(req);
    setReviewDetail(null);
    setReviewError(null);
    setReviewLoading(true);
    try {
      const res = await fetchClubMembershipApplicationDetail(req.id);
      if (res.error || !res.detail) {
        setReviewError(res.error || 'Could not load detailed applicant profile.');
      } else {
        setReviewDetail(res.detail);
      }
    } finally {
      setReviewLoading(false);
    }
  }, []);

  // Deep-link synchronization (?club=<id>&tab=requests&request=<id>) from notification bell
  useEffect(() => {
    if (!snapshot || !location.search) return;
    if (handledSearchRef.current === location.search) return;
    const params = new URLSearchParams(location.search);
    const paramClub = params.get('club');
    const paramTab = params.get('tab') as ClubsAdminTab | null;
    const paramRequest = params.get('request');

    if (paramClub && snapshot.clubs.some((c) => c.id === paramClub)) {
      setSelectedClubId(paramClub);
    }
    if (
      paramTab &&
      (['overview', 'requests', 'members', 'tiers', 'comms', 'audit'] as const).includes(paramTab)
    ) {
      setTab(paramTab);
    }
    if (paramRequest) {
      const matchedReq = snapshot.requests.find((r) => r.id === paramRequest);
      if (matchedReq) {
        setTab('requests');
        if (matchedReq.status === 'pending') setRequestStatusFilter('pending');
        else setRequestStatusFilter('all');
        void openApplicationReviewModal(matchedReq);
      }
    }
    handledSearchRef.current = location.search;
  }, [snapshot, location.search, openApplicationReviewModal]);

  // Resolve signed avatar URLs for visible requests & roster members
  useEffect(() => {
    if (!snapshot) return;
    const paths = new Set<string>();
    for (const r of snapshot.requests || []) {
      if (r.requester_avatar_path && !avatarUrlMap[r.requester_avatar_path]) {
        paths.add(r.requester_avatar_path);
      }
    }
    for (const m of snapshot.memberships || []) {
      if (m.member_avatar_path && !avatarUrlMap[m.member_avatar_path]) {
        paths.add(m.member_avatar_path);
      }
    }
    if (paths.size === 0) return;
    let cancelled = false;
    void Promise.all(
      Array.from(paths).map(async (p) => [p, await getSignedAvatarUrl(p)] as const)
    ).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const [p, url] of pairs) {
        if (url) next[p] = url;
      }
      if (Object.keys(next).length > 0) {
        setAvatarUrlMap((prev) => ({ ...prev, ...next }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [snapshot, avatarUrlMap]);

  const allClubs = useMemo(() => snapshot?.clubs || [], [snapshot]);

  const kpiStats = useMemo(() => {
    const total = allClubs.length;
    const published = allClubs.filter((c) => !c.deleted_at && c.is_active).length;
    const unpublished = allClubs.filter((c) => !c.deleted_at && !c.is_active).length;
    const archived = allClubs.filter((c) => Boolean(c.deleted_at)).length;
    const activeMembers = allClubs
      .filter((c) => !c.deleted_at)
      .reduce((acc, c) => acc + (c.active_member_count || 0), 0);
    const pendingRequests = allClubs
      .filter((c) => !c.deleted_at)
      .reduce((acc, c) => acc + (c.pending_requests_count || 0), 0);
    return { total, published, unpublished, archived, activeMembers, pendingRequests };
  }, [allClubs]);

  const filteredClubs = useMemo(() => {
    const q = clubSearch.trim().toLowerCase();
    return allClubs.filter((c) => {
      const lifecycle = getClubLifecycleStatus(c);
      if (statusFilter !== 'all' && lifecycle !== statusFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        (c.city || '').toLowerCase().includes(q) ||
        c.facility_names.some((fn) => fn.toLowerCase().includes(q))
      );
    });
  }, [allClubs, statusFilter, clubSearch]);

  const activeClub = useMemo(
    () => allClubs.find((c) => c.id === selectedClubId) || filteredClubs[0] || allClubs[0] || null,
    [allClubs, filteredClubs, selectedClubId]
  );

  // Per-club scoped officer permissions
  const callerRole = activeClub?.caller_role || (isOrgAdmin ? 'org_admin' : null);
  const canAdminActiveClub =
    Boolean(activeClub) && (isOrgAdmin || callerRole === 'org_admin' || callerRole === 'club_admin');
  const canManageMembers =
    Boolean(activeClub) && (canAdminActiveClub || callerRole === 'membership_officer');
  const canPostAnnouncements =
    Boolean(activeClub) &&
    (canAdminActiveClub || callerRole === 'event_organizer' || callerRole === 'club_moderator');
  const canCreateEvents =
    Boolean(activeClub) && (canAdminActiveClub || callerRole === 'event_organizer');

  const isActiveClubArchived = Boolean(activeClub?.deleted_at);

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
  const requestCounts = useMemo(() => {
    const pending = clubRequests.filter((r) => r.status === 'pending').length;
    const approved = clubRequests.filter((r) => r.status === 'approved').length;
    const rejected = clubRequests.filter((r) => r.status === 'rejected').length;
    const withdrawn = clubRequests.filter((r) => r.status === 'withdrawn').length;
    return { pending, approved, rejected, withdrawn, all: clubRequests.length };
  }, [clubRequests]);
  const filteredClubRequests = useMemo(
    () =>
      clubRequests.filter((r) =>
        requestStatusFilter === 'all' ? true : r.status === requestStatusFilter
      ),
    [clubRequests, requestStatusFilter]
  );
  const clubMemberships = useMemo(
    () => (snapshot?.memberships || []).filter((m) => !activeClub || m.club_id === activeClub.id),
    [snapshot, activeClub]
  );

  const generatedSlugPreview = useMemo(() => slugifyClubName(clubName), [clubName]);
  const generatedUrlPreview = useMemo(
    () => getClubPublicUrl(generatedSlugPreview),
    [generatedSlugPreview]
  );

  const openEditModal = (club: ClubRecord) => {
    setEditName(club.name);
    setEditDesc(club.description || '');
    setEditVisibility(club.visibility);
    setEditJoinPolicy(club.join_policy);
    setEditCity(club.city || '');
    setEditProvince(club.province || '');
    setEditSports([...club.sport_focus]);
    setEditFacIds([...club.facility_ids]);
    setEditLogoFile(null);
    setEditCoverFile(null);
    setEditClearLogo(false);
    setEditClearCover(false);
    setModal({ type: 'edit', club });
  };

  const handleCopyPublicUrl = async (club: ClubRecord) => {
    const url = getClubPublicUrl(club.slug);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedClubId(club.id);
      setTimeout(() => setCopiedClubId((prev) => (prev === club.id ? null : prev)), 2500);
      showMsg('success', `Copied ${url}`);
    } catch {
      showMsg('error', 'Clipboard copy was blocked by your browser.');
    }
  };

  const handleCreateClub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOrgAdmin || !clubName.trim()) {
      showMsg('error', 'Club name is required.');
      return;
    }
    if (orgFacilities.length > 0 && selectedFacIds.length === 0) {
      showMsg('error', 'Select at least one participating facility from your organization.');
      return;
    }

    setCreateSubmitting(true);
    try {
      const res = await createClub({
        organization_id: orgId,
        name: clubName.trim(),
        description: clubDesc.trim() || undefined,
        visibility: clubVisibility,
        join_policy: clubJoinPolicy,
        sport_focus: clubSports,
        city: clubCity.trim() || undefined,
        province: clubProvince.trim() || undefined,
        facility_ids: selectedFacIds,
      });

      if (!res.success || !res.club_id) {
        showMsg('error', res.error || 'Could not create club.');
        return;
      }

      // Upload optional logo/cover after club_id exists
      let logoPath: string | null = null;
      let coverPath: string | null = null;
      const uploadErrors: string[] = [];

      if (createLogoFile) {
        const upLogo = await uploadClubMedia(orgId, res.club_id, 'logo', createLogoFile);
        if (upLogo.path) logoPath = upLogo.path;
        else if (upLogo.error) uploadErrors.push(`Logo: ${upLogo.error}`);
      }
      if (createCoverFile) {
        const upCover = await uploadClubMedia(orgId, res.club_id, 'cover', createCoverFile);
        if (upCover.path) coverPath = upCover.path;
        else if (upCover.error) uploadErrors.push(`Cover: ${upCover.error}`);
      }

      if (logoPath || coverPath) {
        const mediaSave = await updateClubDetails({
          club_id: res.club_id,
          logo_path: logoPath,
          cover_path: coverPath,
        });
        if (!mediaSave.success && mediaSave.error) {
          uploadErrors.push(mediaSave.error);
        }
      }

      setClubName('');
      setClubDesc('');
      setClubCity('');
      setClubProvince('');
      setCreateLogoFile(null);
      setCreateCoverFile(null);
      setStatusFilter('published');
      setSelectedClubId(res.club_id);

      if (uploadErrors.length > 0) {
        showMsg(
          'error',
          `Club created (${getClubPublicUrl(res.slug || generatedSlugPreview)}), but media upload failed: ${uploadErrors.join(' ')}`
        );
      } else if (res.is_demo) {
        showMsg(
          'success',
          'Demo club created. Demo organization clubs remain hidden from the live public player directory.'
        );
      } else {
        showMsg(
          'success',
          `Club published cleanly at ${getClubPublicUrl(res.slug || generatedSlugPreview)}`
        );
      }
      await loadSnapshot();
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleSaveEditModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (modal?.type !== 'edit') return;
    const targetClub = modal.club;
    if (!editName.trim()) {
      showMsg('error', 'Club name cannot be empty.');
      return;
    }

    setModalBusy(true);
    try {
      let nextLogoPath: string | null | undefined;
      let nextCoverPath: string | null | undefined;

      if (editLogoFile) {
        const up = await uploadClubMedia(targetClub.organization_id, targetClub.id, 'logo', editLogoFile);
        if (up.error) {
          showMsg('error', up.error);
          return;
        }
        nextLogoPath = up.path || null;
      }
      if (editCoverFile) {
        const up = await uploadClubMedia(targetClub.organization_id, targetClub.id, 'cover', editCoverFile);
        if (up.error) {
          showMsg('error', up.error);
          return;
        }
        nextCoverPath = up.path || null;
      }

      const res = await updateClubDetails({
        club_id: targetClub.id,
        name: editName.trim(),
        description: editDesc.trim(),
        visibility: editVisibility,
        join_policy: editJoinPolicy,
        sport_focus: editSports,
        city: editCity.trim(),
        province: editProvince.trim(),
        facility_ids: isOrgAdmin ? editFacIds : undefined,
        logo_path: nextLogoPath ?? null,
        cover_path: nextCoverPath ?? null,
        clear_logo: editClearLogo && !editLogoFile,
        clear_cover: editClearCover && !editCoverFile,
      });

      if (!res.success) {
        showMsg('error', res.error || 'Could not update club details.');
        return;
      }

      setModal(null);
      showMsg('success', `Club updated. Public URL /clubs/${targetClub.slug} preserved.`);
      await loadSnapshot();
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmPublishToggle = async () => {
    if (modal?.type !== 'publish_toggle') return;
    setModalBusy(true);
    try {
      const res = await setClubPublishedStatus(modal.club.id, modal.nextPublished);
      if (!res.success) {
        showMsg('error', res.error || 'Failed to update publication status.');
        return;
      }
      setModal(null);
      setStatusFilter(modal.nextPublished ? 'published' : 'unpublished');
      showMsg(
        'success',
        modal.nextPublished
          ? 'Club is now published and visible according to its visibility setting.'
          : 'Club unpublished. Existing member records remain intact.'
      );
      await loadSnapshot();
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (modal?.type !== 'archive') return;
    setModalBusy(true);
    try {
      const res = await archiveClub(modal.club.id, archiveReason.trim() || undefined);
      if (!res.success) {
        showMsg('error', res.error || 'Could not archive club.');
        return;
      }
      setArchiveReason('');
      setModal(null);
      setStatusFilter('archived');
      showMsg(
        'success',
        `Club archived safely. ${res.active_members_preserved ?? 0} member records and historical bookings/stats remain preserved.`
      );
      await loadSnapshot();
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (modal?.type !== 'restore') return;
    setModalBusy(true);
    try {
      const res = await restoreClub(modal.club.id, restorePublishNow);
      if (!res.success) {
        showMsg('error', res.error || 'Could not restore club.');
        return;
      }
      setModal(null);
      setStatusFilter(restorePublishNow ? 'published' : 'unpublished');
      showMsg(
        'success',
        restorePublishNow
          ? 'Club restored and republished.'
          : 'Club restored as unpublished. Review details and publish when ready.'
      );
      await loadSnapshot();
    } finally {
      setModalBusy(false);
    }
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
      merchandise_item_name:
        benefitType === 'merchandise_entitlement' ? benefitMerchName.trim() || benefitTitle.trim() : null,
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
    const res = await redeemClubBenefit(
      redeemBenefitId,
      redeemMembershipId,
      1,
      redeemNotes.trim() || undefined
    );
    if (!res.success) showMsg('error', res.error || 'Redemption failed.');
    else {
      setRedeemNotes('');
      showMsg('success', 'Benefit redemption recorded atomically.');
      await loadSnapshot();
    }
  };

  const handleConfirmApplicationDecision = async () => {
    if (!decisionModal || decisionBusy) return;
    setDecisionBusy(true);
    try {
      const isApprove = decisionModal.type === 'approve';
      const res = await reviewClubMembershipRequest({
        request_id: decisionModal.req.id,
        decision: isApprove ? 'approved' : 'rejected',
        review_note: decisionNote.trim() || undefined,
        initial_status: 'active',
      });
      if (res.error) {
        showMsg('error', res.error);
        return;
      }
      setDecisionModal(null);
      setReviewRequest(null);
      setReviewDetail(null);
      setDecisionNote('');
      showMsg(
        'success',
        isApprove
          ? `${decisionModal.req.requester_name || 'Member'} approved & activated.`
          : `Application from ${decisionModal.req.requester_name || 'applicant'} declined.`
      );
      await Promise.all([loadSnapshot(), refreshDbNotifications()]);
    } finally {
      setDecisionBusy(false);
    }
  };

  if (!canLoadWorkspace) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
        <Award className="w-8 h-8 text-[#155DFB] mx-auto" />
        <h1 className="text-lg font-extrabold text-[#051332]">Clubs Management</h1>
        <p className="text-xs text-slate-600 max-w-md mx-auto">
          Sign in with an active organization owner, admin, or assigned club officer account to manage clubs, members, and perks.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="clubs-management-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
            Clubs &amp; Memberships
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            {isOrgAdmin
              ? `Create and manage clubs across ${orgName} venues, review members, and configure benefits.`
              : 'Manage clubs assigned to your officer role.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {allClubs.length > 0 && (
            <select
              aria-label="Select active club"
              value={activeClub?.id || ''}
              onChange={(e) => setSelectedClubId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-[#051332]"
            >
              {allClubs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.active_member_count} active{c.deleted_at ? ' · Archived' : !c.is_active ? ' · Unpublished' : ''})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total Clubs', value: kpiStats.total },
          { label: 'Published', value: kpiStats.published },
          { label: 'Unpublished', value: kpiStats.unpublished },
          { label: 'Archived', value: kpiStats.archived },
          { label: 'Active Members', value: kpiStats.activeMembers },
          { label: 'Pending Requests', value: kpiStats.pendingRequests },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="bg-white rounded-2xl border border-slate-200 px-4 py-3.5 space-y-1"
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {kpi.label}
            </p>
            <p className="text-xl font-extrabold text-[#051332] tabular-nums">{kpi.value}</p>
          </div>
        ))}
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

      {/* Active Club Control Card */}
      {activeClub && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          {resolveClubMediaUrl(activeClub.cover_path) && (
            <div className="h-28 sm:h-36 w-full bg-slate-100 overflow-hidden border-b border-slate-200">
              <img
                src={resolveClubMediaUrl(activeClub.cover_path)!}
                alt={`${activeClub.name} cover`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
          )}
          <div className="p-5 flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              {resolveClubMediaUrl(activeClub.logo_path) ? (
                <img
                  src={resolveClubMediaUrl(activeClub.logo_path)!}
                  alt={`${activeClub.name} logo`}
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover border border-slate-200 shrink-0 bg-white"
                />
              ) : (
                <div className="w-12 h-12 rounded-xl bg-[#051332] text-white font-extrabold text-sm flex items-center justify-center shrink-0">
                  {activeClub.name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`font-bold ${
                      isActiveClubArchived
                        ? 'text-red-700'
                        : activeClub.is_active
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                    }`}
                  >
                    ●{' '}
                    {isActiveClubArchived
                      ? 'Archived'
                      : activeClub.is_active
                        ? 'Published'
                        : 'Unpublished'}
                  </span>
                  <span className="text-slate-300">·</span>
                  <span className="font-semibold text-slate-600 uppercase">
                    {activeClub.visibility.replace('_', ' ')} ·{' '}
                    {activeClub.join_policy.replace('_', ' ')}
                  </span>
                  {activeClub.is_demo && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="font-semibold text-amber-700">Demo Club (Internal Only)</span>
                    </>
                  )}
                </div>
                <h2 className="text-lg font-extrabold text-[#051332] truncate">{activeClub.name}</h2>
                <p className="text-xs font-mono text-slate-500 truncate">
                  {getClubPublicUrl(activeClub.slug)}
                </p>
                {activeClub.archived_reason && isActiveClubArchived && (
                  <p className="text-xs text-red-700">
                    Archive note: {activeClub.archived_reason}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyPublicUrl(activeClub)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedClubId === activeClub.id ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedClubId === activeClub.id ? 'Copied URL' : 'Copy Public URL'}</span>
              </button>

              {!isActiveClubArchived && activeClub.is_active && (
                <Link
                  to={`/clubs/${activeClub.slug}`}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#155DFB] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>View Public Page</span>
                </Link>
              )}

              {canAdminActiveClub && !isActiveClubArchived && (
                <>
                  <button
                    type="button"
                    onClick={() => openEditModal(activeClub)}
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit Club &amp; Media</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setModal({
                        type: 'publish_toggle',
                        club: activeClub,
                        nextPublished: !activeClub.is_active,
                      })
                    }
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {activeClub.is_active ? (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        <span>Unpublish</span>
                      </>
                    ) : (
                      <>
                        <Globe className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Publish</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setArchiveReason('');
                      setModal({ type: 'archive', club: activeClub });
                    }}
                    className="px-3 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-bold text-red-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>Archive Club</span>
                  </button>
                </>
              )}

              {canAdminActiveClub && isActiveClubArchived && (
                <button
                  type="button"
                  onClick={() => {
                    setRestorePublishNow(false);
                    setModal({ type: 'restore', club: activeClub });
                  }}
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restore Club</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sub-Navigation */}
      <div className="inline-flex flex-wrap rounded-xl border border-slate-200 p-1 bg-white text-xs font-bold gap-1">
        {(
          [
            { id: 'overview', label: 'Clubs & Setup', icon: Building2 },
            {
              id: 'requests',
              label: `Requests (${clubRequests.filter((r) => r.status === 'pending').length})`,
              icon: UserPlus,
            },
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

      {/* OVERVIEW / CLUB LIST + CREATE CLUB */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className={isOrgAdmin ? 'lg:col-span-6 space-y-3' : 'lg:col-span-12 space-y-3'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-extrabold text-[#051332]">Clubs Directory</h2>
              <div className="inline-flex rounded-xl border border-slate-200 p-0.5 bg-white text-[11px] font-bold">
                {(
                  [
                    { id: 'published', label: `Published (${kpiStats.published})` },
                    { id: 'unpublished', label: `Unpublished (${kpiStats.unpublished})` },
                    { id: 'archived', label: `Archived (${kpiStats.archived})` },
                    { id: 'all', label: `All (${kpiStats.total})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStatusFilter(f.id)}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                      statusFilter === f.id
                        ? 'bg-[#051332] text-white'
                        : 'text-slate-600 hover:text-[#051332]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={clubSearch}
                onChange={(e) => setClubSearch(e.target.value)}
                placeholder="Filter by club name, city, or venue..."
                className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
              />
            </div>

            {filteredClubs.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-6 text-xs text-slate-500">
                No clubs match the selected status filter and search.
              </div>
            ) : (
              filteredClubs.map((c) => {
                const lifecycle = getClubLifecycleStatus(c);
                return (
                  <div
                    key={c.id}
                    onClick={() => setSelectedClubId(c.id)}
                    className={`bg-white rounded-2xl border p-4 cursor-pointer space-y-2 transition-colors ${
                      activeClub?.id === c.id
                        ? 'border-[#155DFB] ring-1 ring-[#155DFB]'
                        : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-bold">
                      <span
                        className={
                          lifecycle === 'archived'
                            ? 'text-red-700'
                            : lifecycle === 'published'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                        }
                      >
                        ● {lifecycle.toUpperCase()} · {c.visibility.replace('_', ' ').toUpperCase()}
                      </span>
                      <span className="font-mono text-slate-500 tabular-nums">
                        {c.active_member_count} active · {c.pending_requests_count ?? 0} pending
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      {resolveClubMediaUrl(c.logo_path) ? (
                        <img
                          src={resolveClubMediaUrl(c.logo_path)!}
                          alt={c.name}
                          referrerPolicy="no-referrer"
                          className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-lg bg-slate-100 text-[#051332] font-extrabold text-xs flex items-center justify-center shrink-0">
                          {c.name.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <h3 className="text-base font-extrabold text-[#051332] truncate">
                          {c.name}
                        </h3>
                        <p className="text-[11px] font-mono text-slate-500 truncate">
                          /clubs/{c.slug}
                        </p>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600">
                      Venues: {c.facility_names.join(', ') || 'None'}
                      {c.city ? ` · ${c.city}` : ''}
                    </p>
                  </div>
                );
              })
            )}
          </div>

          {isOrgAdmin && (
            <form
              onSubmit={handleCreateClub}
              className="lg:col-span-6 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4"
            >
              <div className="space-y-1">
                <h2 className="text-base font-extrabold text-[#051332]">Create New Club</h2>
                <p className="text-xs text-slate-500">
                  Public URL slugs are automatically generated from the club name with collision protection.
                </p>
              </div>

              {isOrgDemo && (
                <div className="p-3 rounded-xl border border-amber-200 bg-amber-50 text-xs text-amber-900">
                  Demo organization active: newly created clubs are flagged internal demo clubs and will not appear in the live public player directory.
                </div>
              )}

              <div className="text-xs space-y-1.5">
                <label className="block font-bold text-[#051332]">Club Name *</label>
                <input
                  type="text"
                  required
                  value={clubName}
                  onChange={(e) => setClubName(e.target.value)}
                  placeholder="e.g. Manila Smash Pickleball Club"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
                <div className="px-3 py-2 rounded-xl bg-[#F5F7FA] border border-slate-200 text-[11px] flex items-center justify-between gap-2">
                  <span className="text-slate-500 font-semibold shrink-0">Public URL preview</span>
                  <span className="font-mono text-[#051332] truncate">{generatedUrlPreview}</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Visibility</label>
                  <select
                    value={clubVisibility}
                    onChange={(e) => setClubVisibility(e.target.value as ClubVisibility)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="public">Public (Listed in Directory)</option>
                    <option value="private">Private (Members Only)</option>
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
                <div>
                  <label className="block font-bold text-[#051332] mb-1">City</label>
                  <input
                    type="text"
                    value={clubCity}
                    onChange={(e) => setClubCity(e.target.value)}
                    placeholder="Makati"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Province / Metro</label>
                  <input
                    type="text"
                    value={clubProvince}
                    onChange={(e) => setClubProvince(e.target.value)}
                    placeholder="Metro Manila"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200"
                  />
                </div>
              </div>

              <div className="text-xs">
                <label className="block font-bold text-[#051332] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={clubDesc}
                  onChange={(e) => setClubDesc(e.target.value)}
                  placeholder="Weekly rallies, ladder nights, and venue perks..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Club Logo (Optional)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => setCreateLogoFile(e.target.files?.[0] || null)}
                    className="w-full text-[11px] text-slate-600 file:mr-2 file:py-1.5 file:px-2.5 file:rounded-lg file:border file:border-slate-200 file:bg-slate-50 file:font-bold file:text-[#051332]"
                  />
                  {createLogoFile && (
                    <p className="text-[11px] text-emerald-700 mt-1 truncate">
                      Selected: {createLogoFile.name}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block font-bold text-[#051332] mb-1">Cover Banner (Optional)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => setCreateCoverFile(e.target.files?.[0] || null)}
                    className="w-full text-[11px] text-slate-600 file:mr-2 file:py-1.5 file:px-2.5 file:rounded-lg file:border file:border-slate-200 file:bg-slate-50 file:font-bold file:text-[#051332]"
                  />
                  {createCoverFile && (
                    <p className="text-[11px] text-emerald-700 mt-1 truncate">
                      Selected: {createCoverFile.name}
                    </p>
                  )}
                </div>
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
                disabled={createSubmitting}
                className="w-full py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{createSubmitting ? 'Creating Club...' : 'Create Club'}</span>
              </button>
            </form>
          )}
        </div>
      )}

      {/* MEMBERSHIP REQUESTS */}
      {tab === 'requests' && (
        <div
          className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4"
          data-testid="club-requests-panel"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-extrabold text-[#051332]">Membership Applications</h2>
              <p className="text-xs text-slate-500">
                Inspect applicant profile, sports &amp; skill ratings, and shared-data consent before approving or declining.
              </p>
            </div>
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 p-0.5 bg-slate-50 text-[11px] font-bold">
              {(
                [
                  { id: 'pending', label: `Pending (${requestCounts.pending})` },
                  { id: 'approved', label: `Approved (${requestCounts.approved})` },
                  { id: 'rejected', label: `Declined (${requestCounts.rejected})` },
                  { id: 'withdrawn', label: `Withdrawn (${requestCounts.withdrawn})` },
                  { id: 'all', label: `All (${requestCounts.all})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setRequestStatusFilter(f.id)}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                    requestStatusFilter === f.id
                      ? 'bg-[#051332] text-white'
                      : 'text-slate-600 hover:text-[#051332]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {!canManageMembers ? (
            <p className="text-xs text-slate-500">
              Your club role does not include membership review permissions.
            </p>
          ) : filteredClubRequests.length === 0 ? (
            <div className="p-6 rounded-xl bg-slate-50 border border-slate-100 text-center text-xs text-slate-500">
              No {requestStatusFilter === 'rejected' ? 'declined' : requestStatusFilter} membership requests for this club.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredClubRequests.map((req) => {
                const avatarSrc = req.requester_avatar_path
                  ? avatarUrlMap[req.requester_avatar_path]
                  : null;
                const displayName = req.requester_name?.trim() || 'Player Profile';
                const fullName =
                  req.requester_full_name &&
                  req.requester_full_name.trim().toLowerCase() !== displayName.toLowerCase()
                    ? req.requester_full_name.trim()
                    : null;
                const primarySport = req.requester_sports?.[0];
                const statusLabel =
                  req.status === 'rejected'
                    ? 'Declined'
                    : req.status.charAt(0).toUpperCase() + req.status.slice(1);
                const statusClasses =
                  req.status === 'pending'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : req.status === 'approved'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : req.status === 'rejected'
                        ? 'bg-red-50 text-red-800 border-red-200'
                        : 'bg-slate-100 text-slate-600 border-slate-200';

                return (
                  <div
                    key={req.id}
                    data-testid={`membership-request-card-${req.id}`}
                    className="p-4 rounded-xl border border-slate-200 hover:border-slate-300 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs"
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      {avatarSrc ? (
                        <img
                          src={avatarSrc}
                          alt={displayName}
                          referrerPolicy="no-referrer"
                          className="w-11 h-11 rounded-xl object-cover border border-slate-200 shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-xl bg-[#051332] text-white font-extrabold text-xs flex items-center justify-center shrink-0">
                          {getApplicantInitials(displayName)}
                        </div>
                      )}
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-extrabold text-[#051332]">{displayName}</p>
                          {fullName && (
                            <span className="text-slate-500 font-semibold">({fullName})</span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold uppercase ${statusClasses}`}
                          >
                            {statusLabel}
                          </span>
                          {req.consent_recorded ? (
                            <span className="px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-[#155DFB] text-[10px] font-bold">
                              Consent Recorded
                            </span>
                          ) : req.is_legacy_without_consent ? (
                            <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold">
                              Legacy Application
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                          {req.requester_city && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="w-3 h-3 text-slate-400" />
                              {req.requester_city}
                              {req.requester_province ? `, ${req.requester_province}` : ''}
                            </span>
                          )}
                          {primarySport && (
                            <span className="font-semibold text-[#155DFB]">
                              {primarySport.sport_type} · {primarySport.self_skill_level}
                              {primarySport.verified_rating
                                ? ` (Verified ${primarySport.verified_rating})`
                                : ''}
                            </span>
                          )}
                          <span>
                            Tier: <strong>{req.requested_tier_name || 'Standard'}</strong>
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Calendar className="w-3 h-3" />
                            Applied {formatManilaDate(req.created_at)}
                          </span>
                        </div>

                        {req.player_note && (
                          <p className="text-slate-700 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1.5 line-clamp-2">
                            &ldquo;{req.player_note}&rdquo;
                          </p>
                        )}
                        {req.status === 'rejected' && req.review_note && (
                          <p className="text-[11px] text-red-700">
                            Decline note: {req.review_note}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid={`review-application-btn-${req.id}`}
                        onClick={() => void openApplicationReviewModal(req)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[#051332] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#155DFB]" />
                        <span>Review Application</span>
                      </button>

                      {req.status === 'pending' && (
                        <>
                          <button
                            type="button"
                            disabled={isActiveClubArchived || !activeClub?.is_active}
                            onClick={() => {
                              setDecisionNote('');
                              setDecisionModal({ type: 'approve', req });
                            }}
                            className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDecisionNote('');
                              setDecisionModal({ type: 'decline', req });
                            }}
                            className="px-3.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-bold cursor-pointer"
                          >
                            Decline
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* MEMBERS & OFFICERS */}
      {tab === 'members' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <h2 className="text-sm font-extrabold text-[#051332]">Club Roster</h2>
            {!canManageMembers ? (
              <p className="text-xs text-slate-500">
                Your club role does not include roster management permissions.
              </p>
            ) : clubMemberships.length === 0 ? (
              <p className="text-xs text-slate-500">No members in roster yet.</p>
            ) : (
              <div className="space-y-2.5">
                {clubMemberships.map((m) => {
                  const memberAvatar = m.member_avatar_path
                    ? avatarUrlMap[m.member_avatar_path]
                    : null;
                  const memberDisplay = m.member_display_name?.trim() || 'Club Member';
                  return (
                    <div
                      key={m.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {memberAvatar ? (
                          <img
                            src={memberAvatar}
                            alt={memberDisplay}
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-lg bg-[#051332] text-white font-extrabold text-[11px] flex items-center justify-center shrink-0">
                            {getApplicantInitials(memberDisplay)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="font-extrabold text-[#051332] truncate">
                            {memberDisplay}
                            {m.member_full_name &&
                            m.member_full_name.trim().toLowerCase() !== memberDisplay.toLowerCase()
                              ? ` (${m.member_full_name.trim()})`
                              : ''}{' '}
                            · <span className="font-mono text-slate-600">{m.membership_code}</span>
                          </p>
                          <p className="text-slate-500">
                            {m.tier_name || 'Standard'}
                            {m.member_city ? ` · ${m.member_city}` : ''} · Status:{' '}
                            <strong>{m.status}</strong>
                          </p>
                        </div>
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
                  );
                })}
              </div>
            )}
          </div>

          {canAdminActiveClub && !isActiveClubArchived && (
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
                  void assignClubOfficer(activeClub.id, officerUserId.trim(), officerRole).then(
                    (r) => {
                      if (r.error) showMsg('error', r.error);
                      else {
                        setOfficerUserId('');
                        showMsg('success', 'Club officer assigned.');
                        void loadSnapshot();
                      }
                    }
                  );
                }}
                className="w-full py-2 rounded-xl bg-[#051332] text-white font-bold cursor-pointer"
              >
                Assign Club Role
              </button>
            </div>
          )}
        </div>
      )}

      {/* TIERS & BENEFITS */}
      {tab === 'tiers' && activeClub && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-6 space-y-5">
            {canAdminActiveClub && !isActiveClubArchived && (
              <form
                onSubmit={handleCreateTier}
                className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs"
              >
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
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#051332] text-white font-bold cursor-pointer"
                >
                  Add Tier
                </button>
              </form>
            )}

            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2 text-xs">
              <h3 className="text-sm font-extrabold text-[#051332]">Configured Tiers</h3>
              {clubTiers.length === 0 ? (
                <p className="text-slate-500">No tiers created yet.</p>
              ) : (
                clubTiers.map((t) => (
                  <div key={t.id} className="p-2.5 rounded-lg bg-slate-50 flex justify-between">
                    <span className="font-bold text-[#051332]">{t.name}</span>
                    <span className="text-slate-500">{t.display_price_label || 'Manual'}</span>
                  </div>
                ))
              )}
            </div>

            {canManageMembers && (
              <form
                onSubmit={handleRedeemBenefit}
                className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs"
              >
                <h2 className="text-sm font-extrabold text-[#051332]">
                  Record Merchandise / Perk Redemption
                </h2>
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
                    .filter(
                      (b) =>
                        b.benefit_type === 'merchandise_entitlement' ||
                        b.benefit_type === 'custom_perk'
                    )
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
                <button
                  type="submit"
                  disabled={isActiveClubArchived || !activeClub.is_active}
                  className="px-4 py-2 rounded-xl bg-emerald-600 disabled:opacity-50 text-white font-bold cursor-pointer"
                >
                  Record Claim
                </button>
              </form>
            )}
          </div>

          <div className="lg:col-span-6 bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
            <h2 className="text-sm font-extrabold text-[#051332]">
              Member Benefits &amp; Perks
            </h2>
            <p className="text-slate-500">
              Highest eligible court discount previews cleanly in checkout without stacking or altering live HitPay capture settlement.
            </p>

            {canAdminActiveClub && !isActiveClubArchived && (
              <form onSubmit={handleCreateBenefit} className="space-y-3">
                <select
                  value={benefitTierId}
                  onChange={(e) => setBenefitTierId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">All Club Tiers</option>
                  {clubTiers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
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
                  <option value="guest_pass" disabled>
                    Guest Pass (Coming Soon · Disabled)
                  </option>
                  <option value="hour_allowance" disabled>
                    Hour Allowance (Coming Soon · Disabled)
                  </option>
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
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#155DFB] text-white font-bold cursor-pointer"
                >
                  Save Benefit
                </button>
              </form>
            )}

            {clubBenefits.length > 0 && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                {clubBenefits.map((b) => (
                  <div
                    key={b.id}
                    className="p-2.5 rounded-lg bg-slate-50 flex justify-between items-center"
                  >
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
          </div>
        </div>
      )}

      {/* ANNOUNCEMENTS & EVENTS */}
      {tab === 'comms' && activeClub && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start text-xs">
          {canPostAnnouncements ? (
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
              <button
                type="submit"
                disabled={isActiveClubArchived}
                className="px-4 py-2 rounded-xl bg-[#155DFB] disabled:opacity-50 text-white font-bold cursor-pointer"
              >
                Publish Announcement
              </button>
            </form>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 text-slate-500">
              Your club role does not include announcement posting permissions.
            </div>
          )}

          {canCreateEvents ? (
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
              <button
                type="submit"
                disabled={isActiveClubArchived}
                className="px-4 py-2 rounded-xl bg-[#051332] disabled:opacity-50 text-white font-bold cursor-pointer"
              >
                Publish Event
              </button>
            </form>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 text-slate-500">
              Your club role does not include event creation permissions.
            </div>
          )}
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
                  <span className="text-slate-400 shrink-0">
                    {formatManilaDateTime(ev.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* EDIT CLUB MODAL */}
      {modal?.type === 'edit' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-club-modal-title"
          className="fixed inset-0 z-50 bg-[#051332]/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !modalBusy) setModal(null);
          }}
        >
          <form
            onSubmit={handleSaveEditModal}
            className="bg-white rounded-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h2 id="edit-club-modal-title" className="text-base font-extrabold text-[#051332]">
                  Edit Club Details &amp; Media
                </h2>
                <p className="text-[11px] font-mono text-slate-500">
                  Preserved public URL: {getClubPublicUrl(modal.club.slug)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => !modalBusy && setModal(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block font-bold text-[#051332] mb-1">Club Name *</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Renaming updates display title only; <span className="font-mono">/clubs/{modal.club.slug}</span> remains permanently preserved.
                </p>
              </div>

              <div>
                <label className="block font-bold text-[#051332] mb-1">Visibility</label>
                <select
                  value={editVisibility}
                  onChange={(e) => setEditVisibility(e.target.value as ClubVisibility)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="public">Public (Directory)</option>
                  <option value="private">Private (Members Only)</option>
                  <option value="invite_only">Invite Only</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-[#051332] mb-1">Join Policy</label>
                <select
                  value={editJoinPolicy}
                  onChange={(e) => setEditJoinPolicy(e.target.value as ClubJoinPolicy)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="approval_required">Approval Required</option>
                  <option value="open">Open Auto-Join</option>
                  <option value="invite_only">Invite Only</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-[#051332] mb-1">City</label>
                <input
                  type="text"
                  value={editCity}
                  onChange={(e) => setEditCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
              <div>
                <label className="block font-bold text-[#051332] mb-1">Province</label>
                <input
                  type="text"
                  value={editProvince}
                  onChange={(e) => setEditProvince(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold text-[#051332] mb-1">Description</label>
              <textarea
                rows={3}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-[#F5F7FA] border border-slate-200">
              <div className="space-y-1.5">
                <p className="font-bold text-[#051332] flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Club Logo</span>
                </p>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    setEditLogoFile(e.target.files?.[0] || null);
                    setEditClearLogo(false);
                  }}
                  className="w-full text-[11px]"
                />
                {(modal.club.logo_path || editLogoFile) && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditLogoFile(null);
                      setEditClearLogo(true);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-red-700 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{editClearLogo ? 'Logo will be removed on save' : 'Remove logo'}</span>
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <p className="font-bold text-[#051332] flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Cover Banner</span>
                </p>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    setEditCoverFile(e.target.files?.[0] || null);
                    setEditClearCover(false);
                  }}
                  className="w-full text-[11px]"
                />
                {(modal.club.cover_path || editCoverFile) && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditCoverFile(null);
                      setEditClearCover(true);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-red-700 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{editClearCover ? 'Cover will be removed on save' : 'Remove cover'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="font-bold text-[#051332]">Sports Focus</p>
              <div className="flex flex-wrap gap-2">
                {SPORTS_LIST.map((sp) => {
                  const checked = editSports.includes(sp);
                  return (
                    <label key={sp} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setEditSports((prev) =>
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

            {isOrgAdmin && orgFacilities.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-slate-100">
                <p className="font-bold text-[#051332]">Associated Same-Organization Venues</p>
                <div className="space-y-1">
                  {orgFacilities.map((fac) => {
                    const checked = editFacIds.includes(fac.id);
                    return (
                      <label key={fac.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setEditFacIds((prev) =>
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
            )}

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => setModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={modalBusy}
                className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white font-bold cursor-pointer"
              >
                {modalBusy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* PUBLISH / UNPUBLISH CONFIRMATION MODAL */}
      {modal?.type === 'publish_toggle' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#051332]/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !modalBusy) setModal(null);
          }}
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 text-xs">
            <h2 className="text-base font-extrabold text-[#051332]">
              {modal.nextPublished ? 'Publish Club?' : 'Unpublish Club?'}
            </h2>
            <p className="text-slate-600 leading-relaxed">
              {modal.nextPublished
                ? `"${modal.club.name}" will immediately become active and visible according to its visibility setting (${modal.club.visibility.replace('_', ' ')}).`
                : `"${modal.club.name}" will be hidden from player discovery and public showcase views. Existing memberships, bookings, and club history remain intact.`}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => setModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => void handleConfirmPublishToggle()}
                className="px-4 py-2 rounded-xl bg-[#051332] text-white font-bold cursor-pointer"
              >
                {modalBusy
                  ? 'Updating...'
                  : modal.nextPublished
                    ? 'Confirm Publish'
                    : 'Confirm Unpublish'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ARCHIVE / SOFT DELETE CONFIRMATION MODAL */}
      {modal?.type === 'archive' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#051332]/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !modalBusy) setModal(null);
          }}
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 text-xs">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-200 text-red-700 flex items-center justify-center shrink-0">
                <Archive className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-extrabold text-[#051332]">
                  Archive &ldquo;{modal.club.name}&rdquo;?
                </h2>
                <p className="text-slate-600 mt-1 leading-relaxed">
                  Archiving hides the club from discovery, revokes active invite links, and disables new membership joins, perk redemptions, booking discount previews, QR passes, and club-gated Open Play entries.
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200 space-y-1.5">
              <p className="font-bold text-[#051332]">Impact &amp; Preserved Records</p>
              <p className="text-slate-700 tabular-nums">
                Active memberships preserved: <strong>{modal.club.active_member_count}</strong> · Upcoming scheduled club events:{' '}
                <strong>{modal.club.upcoming_events_count ?? 0}</strong>
              </p>
              <p className="text-slate-500">
                All existing member history, court reservations, payments, match stats, benefit redemptions, and audit logs stay intact. Paid bookings are never cancelled.
              </p>
            </div>

            <div>
              <label className="block font-bold text-[#051332] mb-1">
                Archive Reason (Optional, logged to audit trail)
              </label>
              <input
                type="text"
                maxLength={300}
                value={archiveReason}
                onChange={(e) => setArchiveReason(e.target.value)}
                placeholder="e.g. Seasonal consolidation"
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => setModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => void handleConfirmArchive()}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
              >
                {modalBusy ? 'Archiving...' : 'Archive Club'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RESTORE CONFIRMATION MODAL */}
      {modal?.type === 'restore' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#051332]/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !modalBusy) setModal(null);
          }}
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 text-xs">
            <h2 className="text-base font-extrabold text-[#051332]">
              Restore &ldquo;{modal.club.name}&rdquo;?
            </h2>
            <p className="text-slate-600 leading-relaxed">
              Restoring clears the archive status and preserves the permanent URL{' '}
              <span className="font-mono">/clubs/{modal.club.slug}</span>.
            </p>
            <label className="flex items-center gap-2 cursor-pointer p-3 rounded-xl bg-[#F5F7FA] border border-slate-200">
              <input
                type="checkbox"
                checked={restorePublishNow}
                onChange={(e) => setRestorePublishNow(e.target.checked)}
              />
              <span className="font-bold text-[#051332]">
                Publish immediately after restoring
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => setModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => void handleConfirmRestore()}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
              >
                {modalBusy ? 'Restoring...' : 'Confirm Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* APPLICANT REVIEW MODAL */}
      {reviewRequest && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="applicant-review-modal-title"
          data-testid="application-review-modal"
          className="fixed inset-0 z-50 bg-[#051332]/65 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget && !decisionBusy) {
              setReviewRequest(null);
              setReviewDetail(null);
            }
          }}
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl my-auto">
            <div className="px-6 py-4 bg-[#051332] text-white flex items-center justify-between gap-3 sticky top-0 z-10">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#38BDF8]">
                  Membership Application Review
                </p>
                <h2 id="applicant-review-modal-title" className="text-base font-extrabold">
                  {reviewDetail?.applicant.display_name ||
                    reviewRequest.requester_name ||
                    'Applicant Profile'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReviewRequest(null);
                  setReviewDetail(null);
                }}
                aria-label="Close review modal"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              {reviewLoading ? (
                <div className="py-10 text-center text-slate-500">
                  Loading verified applicant details...
                </div>
              ) : reviewError ? (
                <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900">
                  {reviewError}
                </div>
              ) : (
                (() => {
                  const applicant = reviewDetail?.applicant;
                  const reqData = reviewDetail?.request || reviewRequest;
                  const consentRec = reviewDetail?.consent_record;
                  const displayName = applicant?.display_name || reqData.requester_name || 'Player';
                  const fullName = applicant?.full_name || reqData.requester_full_name;
                  const avatarPath = applicant?.avatar_path || reqData.requester_avatar_path;
                  const avatarSrc = avatarPath ? avatarUrlMap[avatarPath] : null;
                  const sports = applicant?.sports || reqData.requester_sports || [];

                  return (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
                        <div className="flex items-center gap-3.5">
                          {avatarSrc ? (
                            <img
                              src={avatarSrc}
                              alt={displayName}
                              referrerPolicy="no-referrer"
                              className="w-14 h-14 rounded-2xl object-cover border border-slate-200"
                            />
                          ) : (
                            <div className="w-14 h-14 rounded-2xl bg-[#051332] text-white font-extrabold text-base flex items-center justify-center">
                              {getApplicantInitials(displayName)}
                            </div>
                          )}
                          <div className="space-y-1">
                            <p className="text-base font-extrabold text-[#051332]">{displayName}</p>
                            {fullName && (
                              <p className="text-slate-600 font-semibold">Full Name: {fullName}</p>
                            )}
                            <p className="text-slate-500">
                              {applicant?.city || reqData.requester_city || 'Location not provided'}
                              {(applicant?.province || reqData.requester_province)
                                ? `, ${applicant?.province || reqData.requester_province}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <div className="text-right space-y-1">
                          <span className="inline-block px-2.5 py-1 rounded-lg bg-slate-100 text-[#051332] font-bold uppercase text-[11px]">
                            {reqData.status === 'rejected' ? 'Declined' : reqData.status}
                          </span>
                          <p className="text-[11px] text-slate-500">
                            Requested Tier: <strong>{reqData.requested_tier_name || 'Standard'}</strong>
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Applied {formatManilaDateTime(reqData.created_at)}
                          </p>
                          {(applicant?.registered_at || reqData.requester_account_created_at) && (
                            <p className="text-[11px] text-slate-500">
                              Member Since{' '}
                              {formatManilaDate(
                                (applicant?.registered_at || reqData.requester_account_created_at)!
                              )}
                            </p>
                          )}
                        </div>
                      </div>

                      {(applicant?.bio || reqData.requester_bio) && (
                        <div className="space-y-1">
                          <p className="font-bold text-[#051332] uppercase tracking-wider text-[11px]">
                            Player Bio &amp; Experience
                          </p>
                          <p className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-slate-700 leading-relaxed">
                            {applicant?.bio || reqData.requester_bio}
                          </p>
                        </div>
                      )}

                      <div className="space-y-1">
                        <p className="font-bold text-[#051332] uppercase tracking-wider text-[11px]">
                          Reason for Joining / Application Note
                        </p>
                        <p className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-slate-700 leading-relaxed">
                          {reqData.player_note || 'No additional application message provided.'}
                        </p>
                      </div>

                      <div className="space-y-2">
                        <p className="font-bold text-[#051332] uppercase tracking-wider text-[11px]">
                          Sports &amp; Skill Ratings (Self-Reported vs Verified)
                        </p>
                        {sports.length === 0 ? (
                          <p className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-slate-500">
                            No sports listed on profile.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {sports.map((sp) => (
                              <div
                                key={sp.sport_type}
                                className="p-3 rounded-xl border border-slate-200 bg-white space-y-1"
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-extrabold text-[#051332]">{sp.sport_type}</span>
                                  {sp.is_primary && (
                                    <span className="text-[10px] font-bold text-[#155DFB]">Primary</span>
                                  )}
                                </div>
                                <p className="text-slate-600 capitalize">
                                  Self-Reported Skill: <strong>{sp.self_skill_level}</strong>
                                </p>
                                <p className="text-slate-600">
                                  Verified Rating:{' '}
                                  <strong>
                                    {sp.verified_rating !== null && sp.verified_rating !== undefined
                                      ? `${sp.verified_rating} (${sp.rating_system || 'LockACourt Verified'})`
                                      : 'Unverified'}
                                  </strong>
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="p-3.5 rounded-xl border border-slate-200 bg-[#F5F7FA] space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[#051332] flex items-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 text-[#155DFB]" />
                            Data-Sharing Consent Record
                          </span>
                          {consentRec && (
                            <span className="text-[11px] font-mono text-emerald-700 font-bold">
                              {consentRec.consent_version} ·{' '}
                              {formatManilaDateTime(consentRec.consented_at)}
                            </span>
                          )}
                        </div>
                        {consentRec ? (
                          <>
                            <p className="text-slate-700">{consentRec.consent_statement}</p>
                            <p className="text-[11px] text-slate-500">
                              Shared profile fields:{' '}
                              {consentRec.shared_fields.join(', ')}
                            </p>
                          </>
                        ) : (
                          <p className="text-amber-800">
                            {applicant?.legacy_notice ||
                              'Legacy application submitted before profile data-sharing consent tracking. Extended profile attributes are suppressed.'}
                          </p>
                        )}
                      </div>

                      {reqData.status === 'pending' && canManageMembers && (
                        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => {
                              setDecisionNote('');
                              setDecisionModal({ type: 'decline', req: reqData });
                            }}
                            className="px-4 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-bold cursor-pointer"
                          >
                            Decline Application
                          </button>
                          <button
                            type="button"
                            disabled={isActiveClubArchived || !activeClub?.is_active}
                            onClick={() => {
                              setDecisionNote('');
                              setDecisionModal({ type: 'approve', req: reqData });
                            }}
                            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold cursor-pointer"
                          >
                            Approve Active Membership
                          </button>
                        </div>
                      )}
                    </>
                  );
                })()
              )}
            </div>
          </div>
        </div>
      )}

      {/* APPROVE / DECLINE CONFIRMATION MODAL */}
      {decisionModal && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="application-decision-modal"
          className="fixed inset-0 z-[60] bg-[#051332]/65 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !decisionBusy) setDecisionModal(null);
          }}
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 text-xs shadow-2xl">
            <h2 className="text-base font-extrabold text-[#051332]">
              {decisionModal.type === 'approve'
                ? 'Approve Club Membership?'
                : 'Decline Membership Application?'}
            </h2>
            <p className="text-slate-600 leading-relaxed">
              {decisionModal.type === 'approve'
                ? `Activate ${decisionModal.req.requester_name || 'this player'} in ${activeClub?.name || 'this club'} (${decisionModal.req.requested_tier_name || 'Standard'})? The player will immediately receive an approval notification.`
                : `Decline ${decisionModal.req.requester_name || 'this player'}'s membership request? You may include a brief explanation that will be shared in their notification and club tracker.`}
            </p>
            <div>
              <label className="block font-bold text-[#051332] mb-1">
                {decisionModal.type === 'approve'
                  ? 'Welcome / Review Note (Optional)'
                  : 'Decline Reason (Optional, max 400 chars)'}
              </label>
              <textarea
                rows={3}
                maxLength={400}
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value.slice(0, 400))}
                placeholder={
                  decisionModal.type === 'approve'
                    ? 'Welcome to the club!'
                    : 'e.g. Roster for this division is currently at capacity.'
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 resize-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={decisionBusy}
                onClick={() => setDecisionModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-application-decision-btn"
                disabled={decisionBusy}
                onClick={() => void handleConfirmApplicationDecision()}
                className={`px-4 py-2 rounded-xl text-white font-bold cursor-pointer disabled:opacity-50 ${
                  decisionModal.type === 'approve'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {decisionBusy
                  ? 'Processing...'
                  : decisionModal.type === 'approve'
                    ? 'Confirm Approval'
                    : 'Confirm Decline'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
