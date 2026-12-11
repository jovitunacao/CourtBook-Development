import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Award, MapPin, Search, Users, ArrowRight, RefreshCw } from 'lucide-react';
import { fetchPublicClubsDirectory } from '../lib/clubsService';
import type { ClubRecord } from '../types/ecosystem';

export const ClubsDirectoryPage: React.FC = () => {
  const navigate = useNavigate();
  const [clubs, setClubs] = useState<ClubRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sportFilter, setSportFilter] = useState('all');

  const loadClubs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPublicClubsDirectory();
      if (res.error) setError(res.error);
      else setClubs(res.clubs);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadClubs();
  }, [loadClubs]);

  const sportOptions = useMemo(() => {
    const s = new Set<string>();
    for (const c of clubs) {
      for (const sp of c.sport_focus) {
        if (sp.trim()) s.add(sp.trim());
      }
    }
    return Array.from(s).sort();
  }, [clubs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return clubs.filter((c) => {
      if (
        sportFilter !== 'all' &&
        !c.sport_focus.some((s) => s.toLowerCase() === sportFilter.toLowerCase())
      ) {
        return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.city || '').toLowerCase().includes(q) ||
        c.facility_names.some((f) => f.toLowerCase().includes(q))
      );
    });
  }, [clubs, query, sportFilter]);

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA]">
      <section className="bg-[#051332] text-white border-b border-white/10 py-10 sm:py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#38BDF8]">
              LockACourt Clubs Directory
            </p>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              Find Your Sports Club &amp; Community
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              Join facility-managed sports clubs across the Philippines for member Open Play sessions, court benefit previews, and club events.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadClubs()}
            className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer self-start md:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Directory</span>
          </button>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-8 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search club name, city, or host venue..."
              className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm"
            />
          </div>
          <div className="md:col-span-4">
            <select
              value={sportFilter}
              onChange={(e) => setSportFilter(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm bg-white"
            >
              <option value="all">All Sports</option>
              {sportOptions.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-xs text-slate-500">
            Loading clubs directory...
          </div>
        ) : error ? (
          <div className="bg-white rounded-2xl border border-red-200 p-8 text-center text-xs text-red-700">
            {error}
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
            <Award className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-bold text-[#051332]">No public clubs listed yet</p>
            <p className="text-xs text-slate-500">
              Participating venue partners can publish public clubs from their Partner Portal.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((club) => (
              <article
                key={club.id}
                className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between gap-4 hover:border-slate-300 transition-colors"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="text-[#155DFB]">
                      {club.sport_focus.join(' · ') || 'Multi-Sport'}
                    </span>
                    <span className="text-slate-500 inline-flex items-center gap-1 tabular-nums">
                      <Users className="w-3.5 h-3.5" />
                      {club.active_member_count}
                    </span>
                  </div>
                  <h2 className="text-base font-extrabold text-[#051332]">{club.name}</h2>
                  {club.description && (
                    <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                      {club.description}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>
                      {club.facility_names.join(', ') || club.city || 'Participating Venue'}
                    </span>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => navigate(`/clubs/${club.slug}`)}
                  className="w-full py-2.5 rounded-xl bg-[#051332] hover:bg-[#0c2459] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>View Club Showcase</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
