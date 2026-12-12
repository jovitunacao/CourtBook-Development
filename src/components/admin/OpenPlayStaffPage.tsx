import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Trophy,
  Plus,
  Search,
  RefreshCw,
  Edit3,
  Send,
  Calendar,
  Clock,
  Users,
  Shield,
  AlertCircle,
  CheckCircle2,
  Database,
  Info,
} from 'lucide-react';
import type { FacilitySettings } from '../../types/booking';
import {
  OPEN_PLAY_STATUS_LABELS,
  getRotationModeLabel,
  getSkillLevelLabel,
  type OpenPlayDraftFormInput,
  type OpenPlayFacilitySnapshot,
  type OpenPlaySessionStatus,
  type OpenPlaySessionWithCourts,
} from '../../types/openPlay';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import {
  createOpenPlayDraftViaRpc,
  fetchFacilityOpenPlaySnapshot,
  formatManilaDate,
  formatManilaDateTime,
  formatManilaTime,
  formatPhpPrice,
  publishOpenPlaySessionViaRpc,
  updateOpenPlayDraftViaRpc,
} from '../../lib/openPlayService';
import { OpenPlayPublishReviewModal, OpenPlaySessionModal } from './OpenPlayModals';
import { OpenPlayLiveConsole } from './OpenPlayLiveConsole';
import { configureOpenPlaySessionAccess } from '../../lib/openPlayLiveService';
import { fetchOrgClubsSnapshot } from '../../lib/clubsService';
import { isClubsEnabled } from '../../lib/featureFlags';
import type { ClubMembershipTier, ClubRecord } from '../../types/ecosystem';

interface OpenPlayStaffPageProps {
  settings: FacilitySettings;
}

const STATUS_BADGE_STYLES: Record<OpenPlaySessionStatus, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200',
  published: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  in_progress: 'bg-blue-50 text-blue-800 border-blue-200',
  completed: 'bg-slate-100 text-slate-600 border-slate-200',
  cancelled: 'bg-red-50 text-red-700 border-red-200',
};

export const OpenPlayStaffPage: React.FC<OpenPlayStaffPageProps> = ({ settings }) => {
  const { user, staffData, activePortalRole, isDemoSession } = useSupabaseAuth();

  const facilityId = staffData?.activeFacility?.id || settings.id || '';
  const facilityName = staffData?.activeFacility?.name || settings.name;
  const isFacilityDemo = Boolean(staffData?.activeFacility?.is_demo);
  const isLiveAuthenticated = Boolean(user && staffData?.activeFacility?.id && !isDemoSession);
  const canManageOpenPlay =
    isLiveAuthenticated && (activePortalRole === 'owner' || activePortalRole === 'admin');

  const [snapshot, setSnapshot] = useState<OpenPlayFacilitySnapshot>({
    settings: null,
    sessions: [],
  });
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [statusFilter, setStatusFilter] = useState<'all' | OpenPlaySessionStatus>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  const [draftModalOpen, setDraftModalOpen] = useState<boolean>(false);
  const [draftModalMode, setDraftModalMode] = useState<'create' | 'edit'>('create');
  const [editingSession, setEditingSession] = useState<OpenPlaySessionWithCourts | null>(null);
  const [reviewingSession, setReviewingSession] = useState<OpenPlaySessionWithCourts | null>(null);
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const [orgClubs, setOrgClubs] = useState<ClubRecord[]>([]);
  const [orgTiers, setOrgTiers] = useState<ClubMembershipTier[]>([]);

  const showNotice = useCallback((type: 'success' | 'error', message: string) => {
    setFeedback({ type, message });
    setTimeout(() => {
      setFeedback((prev) => (prev?.message === message ? null : prev));
    }, 5000);
  }, []);

  const loadSnapshot = useCallback(async () => {
    if (!isLiveAuthenticated || !facilityId) {
      setSnapshot({ settings: null, sessions: [] });
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const next = await fetchFacilityOpenPlaySnapshot(facilityId);
      setSnapshot(next);
      if (isClubsEnabled() && staffData?.activeOrganization?.id) {
        const clubsRes = await fetchOrgClubsSnapshot(staffData.activeOrganization.id);
        if (clubsRes.snapshot) {
          setOrgClubs(clubsRes.snapshot.clubs);
          setOrgTiers(clubsRes.snapshot.tiers);
        }
      }
    } finally {
      setIsLoading(false);
    }
  }, [isLiveAuthenticated, facilityId, staffData?.activeOrganization?.id]);

  // Reload and reset any open modal when switching active facility
  useEffect(() => {
    setDraftModalOpen(false);
    setEditingSession(null);
    setReviewingSession(null);
    setLiveSessionId(null);
    setFeedback(null);
    void loadSnapshot();
  }, [facilityId, loadSnapshot]);

  const courtNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of settings.courts) {
      if (c.facilityId && facilityId && c.facilityId !== facilityId) continue;
      map.set(c.id, c.name);
    }
    return map;
  }, [settings.courts, facilityId]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return snapshot.sessions.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (q) {
        const matchesTitle = s.title.toLowerCase().includes(q);
        const matchesSport = s.sport_type.toLowerCase().includes(q);
        const matchesCourts = s.court_ids.some((cid) =>
          (courtNameMap.get(cid) || '').toLowerCase().includes(q)
        );
        if (!matchesTitle && !matchesSport && !matchesCourts) return false;
      }
      return true;
    });
  }, [snapshot.sessions, statusFilter, searchQuery, courtNameMap]);

  const summary = useMemo(() => {
    const total = snapshot.sessions.length;
    const drafts = snapshot.sessions.filter((s) => s.status === 'draft').length;
    const published = snapshot.sessions.filter(
      (s) => s.status === 'published' || s.status === 'in_progress'
    ).length;
    const completed = snapshot.sessions.filter((s) => s.status === 'completed').length;
    return { total, drafts, published, completed };
  }, [snapshot.sessions]);

  const isFacilityOpenPlayEnabled = Boolean(snapshot.settings?.is_enabled);

  const handleOpenCreate = () => {
    if (!canManageOpenPlay) return;
    setEditingSession(null);
    setDraftModalMode('create');
    setDraftModalOpen(true);
  };

  const handleOpenEdit = (session: OpenPlaySessionWithCourts) => {
    if (!canManageOpenPlay || session.status !== 'draft') return;
    setReviewingSession(null);
    setEditingSession(session);
    setDraftModalMode('edit');
    setDraftModalOpen(true);
  };

  const handleSaveDraft = async (input: OpenPlayDraftFormInput) => {
    if (!canManageOpenPlay || !facilityId) {
      return {
        success: false,
        error:
          'Access denied: Only authorized owners and admins for this facility can manage Open Play sessions.',
        isUnauthorized: true,
      };
    }

    const shouldConfigureAccess =
      (input.accessScope && input.accessScope !== 'public') ||
      Boolean(input.minSkillLevel || input.maxSkillLevel) ||
      input.autoMatchmakingEnabled === false ||
      Boolean(input.clubId) ||
      (draftModalMode === 'edit' && editingSession?.access_scope !== 'public');

    if (draftModalMode === 'edit' && editingSession) {
      const res = await updateOpenPlayDraftViaRpc(editingSession.id, input);
      if (res.success) {
        if (shouldConfigureAccess) {
          const accessRes = await configureOpenPlaySessionAccess({
            sessionId: editingSession.id,
            accessScope: input.accessScope ?? 'public',
            clubId: input.clubId ?? null,
            allowedTierIds: input.allowedTierIds ?? [],
            minSkillLevel: input.minSkillLevel ?? null,
            maxSkillLevel: input.maxSkillLevel ?? null,
            autoMatchmakingEnabled: input.autoMatchmakingEnabled ?? true,
          });
          if (!accessRes.success) {
            return {
              success: false,
              error: accessRes.error || 'Could not update session access eligibility.',
            };
          }
        }
        showNotice('success', `Draft "${input.title.trim()}" updated.`);
        await loadSnapshot();
      }
      return res;
    }

    const res = await createOpenPlayDraftViaRpc(facilityId, input, {
      isDemo: isFacilityDemo,
    });
    if (res.success && res.data?.session_id) {
      if (shouldConfigureAccess) {
        const accessRes = await configureOpenPlaySessionAccess({
          sessionId: res.data.session_id,
          accessScope: input.accessScope ?? 'public',
          clubId: input.clubId ?? null,
          allowedTierIds: input.allowedTierIds ?? [],
          minSkillLevel: input.minSkillLevel ?? null,
          maxSkillLevel: input.maxSkillLevel ?? null,
          autoMatchmakingEnabled: input.autoMatchmakingEnabled ?? true,
        });
        if (!accessRes.success) {
          return {
            success: false,
            error: accessRes.error || 'Draft saved, but club/skill restriction settings failed to apply.',
          };
        }
      }
      showNotice(
        'success',
        `Draft "${input.title.trim()}" created. Review and publish when ready to allocate courts.`
      );
      await loadSnapshot();
    }
    return res;
  };

  const handleConfirmPublish = async (sessionId: string) => {
    if (!canManageOpenPlay) {
      return {
        success: false,
        error:
          'Access denied: Only authorized owners and admins for this facility can publish Open Play sessions.',
        isUnauthorized: true,
      };
    }

    const res = await publishOpenPlaySessionViaRpc(sessionId);
    if (res.success) {
      showNotice(
        'success',
        'Open Play session published and courts allocated in the unified schedule.'
      );
      await loadSnapshot();
    }
    return res;
  };

  if (liveSessionId && isLiveAuthenticated) {
    return (
      <OpenPlayLiveConsole
        sessionId={liveSessionId}
        facilityId={facilityId}
        onBack={() => {
          setLiveSessionId(null);
          void loadSnapshot();
        }}
      />
    );
  }

  return (
    <div className="space-y-6" data-testid="open-play-staff-page">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
              Open Play
            </h1>
            {isLiveAuthenticated && snapshot.settings && (
              <span
                data-testid="open-play-facility-toggle-badge"
                className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                  isFacilityOpenPlayEnabled
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {isFacilityOpenPlayEnabled ? 'Facility Enabled' : 'Facility Disabled'}
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Draft, assign courts, and publish Open Play sessions for {facilityName} (Asia/Manila).
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isLiveAuthenticated && (
            <button
              type="button"
              onClick={() => void loadSnapshot()}
              disabled={isLoading}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
          {canManageOpenPlay && !snapshot.migrationMissing && (
            <button
              type="button"
              data-testid="open-play-new-draft-btn"
              onClick={handleOpenCreate}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New Draft Session</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2.5 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span className="font-semibold">{feedback.message}</span>
        </div>
      )}

      {/* Offline Demo Preview Guard */}
      {!isLiveAuthenticated && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
            <Info className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm font-bold text-[#051332]">
              Live Authenticated Facility Required
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Open Play draft creation, court allocation checks, and publishing are enforced by the
              Supabase database engine. Sign in with an authorized facility owner or admin account
              to manage Open Play sessions.
            </p>
          </div>
        </div>
      )}

      {/* Migration Missing Notice */}
      {isLiveAuthenticated && snapshot.migrationMissing && (
        <div className="bg-white rounded-2xl border border-amber-200 p-6 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm font-bold text-[#051332]">
              Open Play Database Schema Unavailable
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">{snapshot.error}</p>
          </div>
        </div>
      )}

      {/* Load Error Notice */}
      {isLiveAuthenticated && snapshot.error && !snapshot.migrationMissing && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span className="font-medium">{snapshot.error}</span>
        </div>
      )}

      {/* Read-Only Staff Role Notice */}
      {isLiveAuthenticated && !canManageOpenPlay && !snapshot.migrationMissing && (
        <div
          data-testid="open-play-readonly-notice"
          className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 text-xs flex items-start gap-2.5"
        >
          <Shield className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
          <span>
            You are signed in with the <strong className="capitalize">{activePortalRole}</strong>{' '}
            role. You can view Open Play sessions for {facilityName}, but only authorized facility{' '}
            <strong>owners</strong> and <strong>admins</strong> can create, edit, or publish
            sessions.
          </span>
        </div>
      )}

      {/* Facility Disabled Notice (from open_play_settings) */}
      {isLiveAuthenticated &&
        snapshot.settings &&
        !isFacilityOpenPlayEnabled &&
        !snapshot.migrationMissing && (
          <div
            data-testid="open-play-facility-disabled-banner"
            className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-start gap-2.5"
          >
            <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              <strong>Open Play is currently disabled for {facilityName}.</strong> Existing
              sessions are listed below for review. The database will block creating or publishing
              new sessions until this facility&apos;s <code>open_play_settings.is_enabled</code>{' '}
              toggle is enabled for rollout.
            </span>
          </div>
        )}

      {/* Main Live Content */}
      {isLiveAuthenticated && !snapshot.migrationMissing && (
        <>
          {/* Summary KPI Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Total Sessions
              </p>
              <p className="text-2xl font-extrabold text-[#051332] mt-1 tabular-nums">
                {summary.total}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Drafts
              </p>
              <p className="text-2xl font-extrabold text-[#051332] mt-1 tabular-nums">
                {summary.drafts}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Published / Live
              </p>
              <p className="text-2xl font-extrabold text-emerald-700 mt-1 tabular-nums">
                {summary.published}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Completed
              </p>
              <p className="text-2xl font-extrabold text-slate-600 mt-1 tabular-nums">
                {summary.completed}
              </p>
            </div>
          </div>

          {/* Filter Toolbar */}
          <div className="bg-white rounded-xl border border-slate-200 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 p-0.5 bg-[#F5F7FA] text-xs font-semibold">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'draft', label: 'Draft' },
                  { id: 'published', label: 'Published' },
                  { id: 'in_progress', label: 'In Progress' },
                  { id: 'completed', label: 'Completed' },
                  { id: 'cancelled', label: 'Cancelled' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-white text-[#051332] shadow-xs font-bold'
                      : 'text-slate-600 hover:text-[#051332]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative w-full md:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title, sport, or court..."
                aria-label="Search Open Play sessions"
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-white text-[#051332] focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
              />
            </div>
          </div>

          {/* Session List */}
          {isLoading && snapshot.sessions.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
              Loading Open Play sessions for {facilityName}...
            </div>
          ) : filteredSessions.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
              <div className="w-11 h-11 rounded-xl bg-blue-50 text-[#155DFB] flex items-center justify-center mx-auto">
                <Trophy className="w-5 h-5" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h2 className="text-sm font-bold text-[#051332]">
                  {snapshot.sessions.length === 0
                    ? 'No Open Play sessions yet'
                    : 'No matching Open Play sessions'}
                </h2>
                <p className="text-xs text-slate-500">
                  {snapshot.sessions.length === 0
                    ? 'Create a draft session to configure sport, skill level, rotation format, courts, and schedule before publishing.'
                    : 'Try clearing your search or choosing another status filter.'}
                </p>
              </div>
              {snapshot.sessions.length === 0 && canManageOpenPlay && (
                <button
                  type="button"
                  onClick={handleOpenCreate}
                  className="mt-1 min-h-[38px] px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create First Draft</span>
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSessions.map((session) => {
                const courtLabels = session.court_ids.map(
                  (cid) => courtNameMap.get(cid) || `Court (${cid.slice(0, 8)})`
                );
                const isDraft = session.status === 'draft';
                return (
                  <article
                    key={session.id}
                    data-testid={`open-play-session-${session.id}`}
                    className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:border-slate-300 transition-colors"
                  >
                    <div className="space-y-2.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                            STATUS_BADGE_STYLES[session.status]
                          }`}
                        >
                          {OPEN_PLAY_STATUS_LABELS[session.status]}
                        </span>
                        <span className="text-xs font-bold text-[#155DFB]">
                          {session.sport_type}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-xs font-medium text-slate-600">
                          {getSkillLevelLabel(session.skill_level)}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-xs font-medium text-slate-600">
                          {getRotationModeLabel(session.rotation_mode)}
                          {session.rotation_mode === 'winners_stay' &&
                          session.winners_stay_consecutive_limit
                            ? ` (${session.winners_stay_consecutive_limit} max)`
                            : ''}
                        </span>
                      </div>

                      <div>
                        <h3 className="text-base font-extrabold text-[#051332] tracking-tight">
                          {session.title}
                        </h3>
                        {session.description && (
                          <p className="text-xs text-slate-600 mt-0.5 line-clamp-2">
                            {session.description}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#051332]">
                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                          {formatManilaDate(session.session_date)}
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#051332]">
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                          {formatManilaTime(session.start_time)} –{' '}
                          {formatManilaTime(session.end_time)} PHT
                        </span>
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          <Users className="w-3.5 h-3.5 text-slate-400" />
                          {session.confirmed_participants_count}/{session.max_participants} players
                          (min {session.min_participants})
                        </span>
                        <span className="font-bold text-[#051332] tabular-nums">
                          {formatPhpPrice(session.price_per_participant)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        <span className="font-semibold text-slate-600">Courts:</span>
                        {courtLabels.length > 0 ? (
                          courtLabels.map((name, idx) => (
                            <span
                              key={`${session.court_ids[idx] || idx}`}
                              className="px-2 py-0.5 rounded-md bg-[#F5F7FA] border border-slate-200 text-[#051332] font-semibold"
                            >
                              {name}
                            </span>
                          ))
                        ) : (
                          <span className="text-amber-700 font-semibold">None assigned</span>
                        )}
                        <span className="text-slate-300 hidden sm:inline">|</span>
                        <span>
                          Reg window: {formatManilaDateTime(session.registration_opens_at)} –{' '}
                          {formatManilaDateTime(session.registration_closes_at)}
                        </span>
                      </div>
                    </div>

                    {isDraft && canManageOpenPlay ? (
                      <div className="flex flex-wrap items-center gap-2 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-slate-100">
                        <button
                          type="button"
                          data-testid={`open-play-edit-${session.id}`}
                          onClick={() => handleOpenEdit(session)}
                          className="min-h-[38px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit Draft</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`open-play-review-${session.id}`}
                          onClick={() => setReviewingSession(session)}
                          className="min-h-[38px] px-4 py-2 rounded-xl bg-[#051332] hover:bg-[#0c2459] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5 text-[#38BDF8]" />
                          <span>Review &amp; Publish</span>
                        </button>
                      </div>
                    ) : (
                      (session.status === 'published' || session.status === 'in_progress') &&
                      isLiveAuthenticated && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-slate-100">
                          <button
                            type="button"
                            data-testid={`open-play-live-console-${session.id}`}
                            onClick={() => setLiveSessionId(session.id)}
                            className="min-h-[38px] px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Trophy className="w-3.5 h-3.5" />
                            <span>Live Queue &amp; Matchmaking</span>
                          </button>
                        </div>
                      )
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Create / Edit Draft Modal */}
      <OpenPlaySessionModal
        isOpen={draftModalOpen}
        mode={draftModalMode}
        facilityId={facilityId}
        facilityName={facilityName}
        openHour={settings.openHour}
        closeHour={settings.closeHour}
        courts={settings.courts}
        defaultRotationMode={snapshot.settings?.default_rotation_mode}
        defaultWinnersStayLimit={snapshot.settings?.winners_stay_consecutive_limit}
        editingSession={editingSession}
        orgClubs={orgClubs}
        orgTiers={orgTiers}
        onClose={() => setDraftModalOpen(false)}
        onSubmit={handleSaveDraft}
      />

      {/* Explicit Review & Publish Modal */}
      <OpenPlayPublishReviewModal
        session={reviewingSession}
        facilityName={facilityName}
        courtNameMap={courtNameMap}
        isFacilityOpenPlayEnabled={isFacilityOpenPlayEnabled}
        onClose={() => setReviewingSession(null)}
        onEditDraft={handleOpenEdit}
        onConfirmPublish={handleConfirmPublish}
      />
    </div>
  );
};
