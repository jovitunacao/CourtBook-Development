import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Tv, Users, Trophy, RefreshCw, AlertCircle } from 'lucide-react';
import {
  fetchSanitizedOpenPlayTvDisplay,
  subscribeToOpenPlaySessionRealtime,
  type SanitizedTvDisplaySnapshot,
} from '../lib/openPlayLiveService';
import { getRotationModeLabel } from '../types/openPlay';

export const OpenPlayTvDisplayPage: React.FC = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  const [searchParams] = useSearchParams();
  const tvToken = searchParams.get('token')?.trim() || '';

  const [snapshot, setSnapshot] = useState<SanitizedTvDisplaySnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const loadDisplay = useCallback(async () => {
    if (!sessionId || !tvToken) {
      setSnapshot({ valid: false, error: 'Missing venue TV display session token.' });
      setLoading(false);
      return;
    }
    const res = await fetchSanitizedOpenPlayTvDisplay(sessionId, tvToken);
    setSnapshot(res);
    setLoading(false);
  }, [sessionId, tvToken]);

  useEffect(() => {
    void loadDisplay();
    if (!sessionId) return;
    const unsub = subscribeToOpenPlaySessionRealtime(sessionId, () => {
      void loadDisplay();
    });
    const timer = setInterval(() => void loadDisplay(), 15000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, [sessionId, loadDisplay]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#051332] text-white flex items-center justify-center p-8">
        <p className="text-sm font-semibold text-slate-300">Loading Live Venue Scoreboard...</p>
      </div>
    );
  }

  if (!snapshot?.valid || !snapshot.session) {
    return (
      <div className="min-h-screen bg-[#051332] text-white flex items-center justify-center p-8">
        <div className="max-w-md w-full bg-white/5 border border-white/15 rounded-2xl p-8 text-center space-y-3">
          <AlertCircle className="w-9 h-9 text-amber-400 mx-auto" />
          <h1 className="text-lg font-extrabold">TV Board Unavailable</h1>
          <p className="text-xs text-slate-300">
            {snapshot?.error || 'This Open Play TV link is invalid or expired.'}
          </p>
        </div>
      </div>
    );
  }

  const { session, active_matches = [], waiting_queue = [], recent_completed = [] } = snapshot;

  return (
    <div
      data-testid="open-play-tv-display"
      className="min-h-screen bg-[#051332] text-white p-6 sm:p-8 flex flex-col justify-between gap-6"
    >
      <header className="border-b border-white/15 pb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-[#38BDF8]">
            <Tv className="w-4 h-4" />
            <span>LockACourt Live Court Board · {session.facility_name}</span>
          </div>
          <h1 className="text-2xl sm:text-4xl font-black tracking-tight">{session.title}</h1>
          <p className="text-sm text-slate-300">
            {session.sport_type} · {getRotationModeLabel(session.rotation_mode)} · Status:{' '}
            {session.status.replace('_', ' ')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadDisplay()}
          className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh Board</span>
        </button>
      </header>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-8 space-y-6">
          <div className="space-y-4">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-[#38BDF8] flex items-center gap-2">
              <Trophy className="w-4 h-4" />
              <span>On Court Now ({active_matches.length})</span>
            </h2>
            {active_matches.length === 0 ? (
              <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-10 text-center text-slate-300">
                Next matches are being queued by the court organizer.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {active_matches.map((m) => (
                  <div
                    key={`${m.court_name}-${m.match_number}`}
                    className="rounded-2xl bg-white/[0.06] border border-white/15 p-5 space-y-4"
                  >
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span className="text-[#38BDF8] text-sm">{m.court_name}</span>
                      <span className="text-slate-300">
                        Round {m.round_number} · Match #{m.match_number}
                      </span>
                    </div>
                    <div className="grid grid-cols-11 gap-2 items-center text-center">
                      <div className="col-span-5 bg-white/5 rounded-xl p-3 space-y-1 text-left">
                        {m.team_a_names.map((name, idx) => (
                          <p key={idx} className="text-sm font-extrabold truncate">
                            {name}
                          </p>
                        ))}
                      </div>
                      <div className="col-span-1 text-xs font-black text-[#38BDF8]">VS</div>
                      <div className="col-span-5 bg-white/5 rounded-xl p-3 space-y-1 text-right">
                        {m.team_b_names.map((name, idx) => (
                          <p key={idx} className="text-sm font-extrabold truncate">
                            {name}
                          </p>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {recent_completed.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-400">
                Recent Completed Scores
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {recent_completed.map((rc) => (
                  <div
                    key={rc.match_number}
                    className="rounded-xl bg-white/[0.04] border border-white/10 px-4 py-3 flex items-center justify-between text-xs"
                  >
                    <span className="font-semibold text-slate-300">
                      {rc.court_name} · #{rc.match_number}
                    </span>
                    <span className="font-mono font-black text-white tabular-nums">
                      {rc.team_a_score}–{rc.team_b_score}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <aside className="lg:col-span-4 space-y-4">
          <h2 className="text-sm font-extrabold uppercase tracking-wider text-[#38BDF8] flex items-center gap-2">
            <Users className="w-4 h-4" />
            <span>Up Next / Waiting Queue ({waiting_queue.length})</span>
          </h2>
          <div className="rounded-2xl bg-white/[0.05] border border-white/15 divide-y divide-white/10">
            {waiting_queue.length === 0 ? (
              <p className="p-6 text-xs text-slate-400 text-center">Queue is empty.</p>
            ) : (
              waiting_queue.map((q, idx) => (
                <div
                  key={`${q.display_name}-${idx}`}
                  className="px-4 py-3 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono font-black text-[#38BDF8] w-5">
                      {idx + 1}.
                    </span>
                    <span className="font-bold text-white truncate">{q.display_name}</span>
                  </div>
                  <span className="text-slate-300 font-mono tabular-nums shrink-0">
                    {q.games_played}G
                  </span>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>

      <footer className="text-[11px] text-slate-400 flex justify-between border-t border-white/10 pt-3">
        <span>LockACourt Venue Scoreboard · Sanitized Non-PII View</span>
        <span>Asia/Manila (PHT)</span>
      </footer>
    </div>
  );
};
