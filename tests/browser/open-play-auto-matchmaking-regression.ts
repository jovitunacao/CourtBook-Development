import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { loadPlaywright } from './loadPlaywright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

async function buildConsoleHarnessBundle(): Promise<string> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-play-multi-'));
  const entryPath = path.join(tmpDir, 'entry.tsx');
  const mockServicePath = path.join(tmpDir, 'mockOpenPlayLiveService.ts');
  const realServicePath = path.resolve(ROOT_DIR, 'src/lib/openPlayLiveService.ts');

  fs.writeFileSync(
    mockServicePath,
    `
const getMock = () => (window).__mockOpenPlay;

export async function fetchOpenPlayLiveBoard(sessionId) {
  return getMock().fetchBoard(sessionId);
}

export async function completeOpenPlayMatch(input) {
  return getMock().completeMatch(input);
}

export async function createOpenPlayMatch(input) {
  return getMock().createMatch(input);
}

export async function correctOpenPlayMatchScore() {
  return { success: true, error: null };
}

export async function checkinOpenPlayParticipant() {
  return { success: true, confirmation_code: 'OP-TEST' };
}

export async function updateOpenPlayAttendanceStatus(sessionId, userId, newStatus) {
  return getMock().updateAttendance(sessionId, userId, newStatus);
}

export async function issueOpenPlayTvToken() {
  return { tvToken: null, error: 'Not used in regression harness' };
}

export function subscribeToOpenPlaySessionRealtime(sessionId, onChange) {
  return getMock().subscribe(sessionId, onChange);
}
`
  );

  fs.writeFileSync(
    entryPath,
    `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { OpenPlayLiveConsole } from ${JSON.stringify(
      path.resolve(ROOT_DIR, 'src/components/admin/OpenPlayLiveConsole.tsx')
    )};

const root = createRoot(document.getElementById('root'));
window.__mountConsole = (sessionId, facilityId = 'f1') => {
  root.render(
    React.createElement(OpenPlayLiveConsole, {
      sessionId,
      facilityId,
      onBack: () => {},
    })
  );
};
`
  );

  try {
    const result = await esbuild.build({
      absWorkingDir: ROOT_DIR,
      nodePaths: [path.join(ROOT_DIR, 'node_modules')],
      entryPoints: [entryPath],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      target: 'es2022',
      define: {
        'process.env.NODE_ENV': '"development"',
        'import.meta.env': '{}',
      },
      plugins: [
        {
          name: 'mock-open-play-live-service',
          setup(build) {
            build.onResolve({ filter: /openPlayLiveService$/ }, (args) => {
              const resolved = path.resolve(args.resolveDir, args.path + '.ts');
              if (resolved === realServicePath) {
                return { path: mockServicePath };
              }
              return null;
            });
          },
        },
      ],
    });
    return result.outputFiles[0].text;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  console.log('\n=== Open Play Multi-Court Matchmaking Rendered Component Regression ===\n');

  const bundleJs = await buildConsoleHarnessBundle();
  const server = http.createServer((req, res) => {
    if (req.url === '/bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>OpenPlayLiveConsole Regression</title></head>
  <body><div id="root"></div><script type="module" src="/bundle.js"></script></body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/`;

  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  try {
    const page = await browser.newPage();
    page.on('pageerror', (err: Error) => pageErrors.push(err.message));
    page.on('console', (msg: any) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).__mountConsole === 'function');

    await page.addScriptTag({
      content: `
      (() => {
        const makeP = (id, name, overrides = {}) => ({
          registration_id: 'reg-' + id,
          user_id: id,
          display_name: name,
          confirmation_code: 'OP-' + id.toUpperCase(),
          attendance_status: 'waiting',
          skill_level: 'intermediate',
          verified_rating: 2,
          games_played: 0,
          wins_count: 0,
          losses_count: 0,
          consecutive_wins: 0,
          last_played_at: null,
          queue_position: 1,
          fixed_partner_user_id: null,
          checked_in_at: '2026-12-10T09:00:00Z',
          ...overrides,
        });

        const makeSession = (id, title, overrides = {}) => ({
          id,
          facility_id: 'f1',
          facility_name: 'QA Arena',
          title,
          sport_type: 'Pickleball',
          status: 'in_progress',
          rotation_mode: 'smart_balanced',
          winners_stay_consecutive_limit: 2,
          start_time: '2026-12-10T09:00:00Z',
          end_time: '2026-12-10T12:00:00Z',
          access_scope: 'public',
          club_id: null,
          min_skill_level: null,
          max_skill_level: null,
          auto_matchmaking_enabled: true,
          ...overrides,
        });

        const boards = {
          's-initial': {
            session: makeSession('s-initial', 'Auto Match Initial'),
            courts: [
              { id: 'c1', name: 'Court 1' },
              { id: 'c2', name: 'Court 2' },
            ],
            participants: [
              makeP('u1', 'Alex', { skill_level: 'advanced', verified_rating: 3, queue_position: 1 }),
              makeP('u2', 'Bea', { skill_level: 'beginner', verified_rating: 1, queue_position: 2 }),
              makeP('u3', 'Carl', { skill_level: 'advanced', verified_rating: 3, queue_position: 3 }),
              makeP('u4', 'Dana', { skill_level: 'beginner', verified_rating: 1, queue_position: 4 }),
              makeP('u5', 'Eli', { attendance_status: 'playing', queue_position: 5 }),
            ],
            matches: [
              {
                id: 'm-busy-1',
                session_id: 's-initial',
                court_id: 'c1',
                court_name: 'Court 1',
                round_number: 1,
                match_number: 1,
                rotation_mode: 'smart_balanced',
                status: 'in_progress',
                team_a_score: null,
                team_b_score: null,
                winning_side: null,
                version: 1,
                started_at: '2026-12-10T09:10:00Z',
                completed_at: null,
                corrected_at: null,
                participants: [
                  { user_id: 'u5', display_name: 'Eli', team_side: 'team_a', skill_level: 'intermediate' },
                ],
              },
            ],
          },
          's-disabled': {
            session: makeSession('s-disabled', 'Auto Off', { auto_matchmaking_enabled: false }),
            courts: [{ id: 'c1', name: 'Court 1' }],
            participants: ['u1', 'u2', 'u3', 'u4'].map((id, i) => makeP(id, 'P' + (i + 1))),
            matches: [],
          },
          's-completed-session': {
            session: makeSession('s-completed-session', 'Ended Session', { status: 'completed' }),
            courts: [{ id: 'c1', name: 'Court 1' }],
            participants: ['u1', 'u2', 'u3', 'u4'].map((id, i) => makeP(id, 'P' + (i + 1))),
            matches: [],
          },
          's-resting': {
            session: makeSession('s-resting', 'Resting Exclusion'),
            courts: [{ id: 'c1', name: 'Court 1' }],
            participants: [
              makeP('u1', 'Alex', { attendance_status: 'waiting' }),
              makeP('u2', 'Bea', { attendance_status: 'checked_in' }),
              makeP('u3', 'Carl', { attendance_status: 'waiting' }),
              makeP('u4', 'Dana', { attendance_status: 'resting' }),
            ],
            matches: [],
          },
          's-post-complete': {
            session: makeSession('s-post-complete', 'Post Match Rotate', { rotation_mode: 'winners_stay' }),
            courts: [{ id: 'c1', name: 'Court 1' }],
            participants: [
              makeP('u1', 'Alex', { attendance_status: 'playing', queue_position: 1 }),
              makeP('u2', 'Bea', { attendance_status: 'playing', queue_position: 2 }),
              makeP('u3', 'Carl', { attendance_status: 'playing', queue_position: 3 }),
              makeP('u4', 'Dana', { attendance_status: 'playing', queue_position: 4 }),
              makeP('u5', 'Eli', { attendance_status: 'checked_in', queue_position: 5 }),
              makeP('u6', 'Faye', { attendance_status: 'waiting', queue_position: 6 }),
            ],
            matches: [
              {
                id: 'm1',
                session_id: 's-post-complete',
                court_id: 'c1',
                court_name: 'Court 1',
                round_number: 1,
                match_number: 1,
                rotation_mode: 'winners_stay',
                status: 'in_progress',
                team_a_score: null,
                team_b_score: null,
                winning_side: null,
                version: 1,
                started_at: '2026-12-10T09:10:00Z',
                completed_at: null,
                corrected_at: null,
                participants: [
                  { user_id: 'u1', display_name: 'Alex', team_side: 'team_a', skill_level: 'intermediate' },
                  { user_id: 'u2', display_name: 'Bea', team_side: 'team_a', skill_level: 'intermediate' },
                  { user_id: 'u3', display_name: 'Carl', team_side: 'team_b', skill_level: 'intermediate' },
                  { user_id: 'u4', display_name: 'Dana', team_side: 'team_b', skill_level: 'intermediate' },
                ],
              },
            ],
          },
          's-manual-override': {
            session: makeSession('s-manual-override', 'Manual Override Guard'),
            courts: [{ id: 'c1', name: 'Court 1' }],
            participants: [
              makeP('u1', 'Alex', { attendance_status: 'playing', queue_position: 1 }),
              makeP('u2', 'Bea', { attendance_status: 'playing', queue_position: 2 }),
              makeP('u3', 'Carl', { attendance_status: 'playing', queue_position: 3 }),
              makeP('u4', 'Dana', { attendance_status: 'playing', queue_position: 4 }),
              makeP('u5', 'Eli', { attendance_status: 'waiting', queue_position: 5 }),
              makeP('u6', 'Faye', { attendance_status: 'waiting', queue_position: 6 }),
              makeP('u7', 'Gio', { attendance_status: 'waiting', queue_position: 7 }),
              makeP('u8', 'Hana', { attendance_status: 'waiting', queue_position: 8 }),
            ],
            matches: [
              {
                id: 'm2',
                session_id: 's-manual-override',
                court_id: 'c1',
                court_name: 'Court 1',
                round_number: 1,
                match_number: 1,
                rotation_mode: 'smart_balanced',
                status: 'in_progress',
                team_a_score: null,
                team_b_score: null,
                winning_side: null,
                version: 1,
                started_at: '2026-12-10T09:10:00Z',
                completed_at: null,
                corrected_at: null,
                participants: [
                  { user_id: 'u1', display_name: 'Alex', team_side: 'team_a', skill_level: 'intermediate' },
                  { user_id: 'u2', display_name: 'Bea', team_side: 'team_a', skill_level: 'intermediate' },
                  { user_id: 'u3', display_name: 'Carl', team_side: 'team_b', skill_level: 'intermediate' },
                  { user_id: 'u4', display_name: 'Dana', team_side: 'team_b', skill_level: 'intermediate' },
                ],
              },
            ],
          },
          's-two-courts': {
            session: makeSession('s-two-courts', 'Two Courts Eight Players'),
            courts: [
              { id: 'c1', name: 'Court 1' },
              { id: 'c2', name: 'Court 2' },
            ],
            participants: Array.from({ length: 8 }, (_, i) =>
              makeP('u' + (i + 1), 'Player ' + (i + 1), { queue_position: i + 1 })
            ),
            matches: [],
          },
          's-three-courts-14': {
            session: makeSession('s-three-courts-14', 'Three Courts Fourteen Players'),
            courts: [
              { id: 'c1', name: 'Court 1' },
              { id: 'c2', name: 'Court 2' },
              { id: 'c3', name: 'Court 3' },
            ],
            participants: Array.from({ length: 14 }, (_, i) =>
              makeP('p' + (i + 1), 'P' + (i + 1), {
                queue_position: i + 1,
                games_played: i < 12 ? 0 : 2,
              })
            ),
            matches: [],
          },
          's-race-realtime': {
            session: makeSession('s-race-realtime', 'Race Condition Guard', { rotation_mode: 'winners_stay' }),
            courts: [
              { id: 'c1', name: 'Court 1' },
              { id: 'c2', name: 'Court 2' },
            ],
            participants: [
              makeP('w1', 'Win1', { attendance_status: 'playing', queue_position: 1 }),
              makeP('w2', 'Win2', { attendance_status: 'playing', queue_position: 2 }),
              makeP('l1', 'Lose1', { attendance_status: 'playing', queue_position: 3 }),
              makeP('l2', 'Lose2', { attendance_status: 'playing', queue_position: 4 }),
              makeP('q1', 'Q1', { attendance_status: 'waiting', queue_position: 5 }),
              makeP('q2', 'Q2', { attendance_status: 'waiting', queue_position: 6 }),
              makeP('q3', 'Q3', { attendance_status: 'waiting', queue_position: 7 }),
              makeP('q4', 'Q4', { attendance_status: 'waiting', queue_position: 8 }),
              makeP('q5', 'Q5', { attendance_status: 'waiting', queue_position: 9 }),
              makeP('q6', 'Q6', { attendance_status: 'waiting', queue_position: 10 }),
            ],
            matches: [
              {
                id: 'm-race-1',
                session_id: 's-race-realtime',
                court_id: 'c1',
                court_name: 'Court 1',
                round_number: 1,
                match_number: 1,
                rotation_mode: 'winners_stay',
                status: 'in_progress',
                team_a_score: null,
                team_b_score: null,
                winning_side: null,
                version: 1,
                started_at: '2026-12-10T09:10:00Z',
                completed_at: null,
                corrected_at: null,
                participants: [
                  { user_id: 'w1', display_name: 'Win1', team_side: 'team_a', skill_level: 'intermediate' },
                  { user_id: 'w2', display_name: 'Win2', team_side: 'team_a', skill_level: 'intermediate' },
                  { user_id: 'l1', display_name: 'Lose1', team_side: 'team_b', skill_level: 'intermediate' },
                  { user_id: 'l2', display_name: 'Lose2', team_side: 'team_b', skill_level: 'intermediate' },
                ],
              },
            ],
          },
          's-concurrent-conflict': {
            session: makeSession('s-concurrent-conflict', 'Concurrent Conflict Test'),
            courts: [
              { id: 'c1', name: 'Court 1' },
              { id: 'c2', name: 'Court 2' },
            ],
            participants: Array.from({ length: 8 }, (_, i) =>
              makeP('k' + (i + 1), 'K' + (i + 1), { queue_position: i + 1 })
            ),
            matches: [],
          },
        };

        const clone = (v) => JSON.parse(JSON.stringify(v));
        const listeners = {};
        let fetchDelayOnce = 0;
        let conflictOnNextCreate = false;

        window.__mockOpenPlay = {
          triggerRealtime: (sessionId) => {
            (listeners[sessionId] || []).forEach((fn) => fn());
          },
          delayNextFetchMs: (ms) => {
            fetchDelayOnce = ms;
          },
          failNextCreateWithConflict: () => {
            conflictOnNextCreate = true;
          },
          fetchBoard: async (sessionId) => {
            const snapshot = boards[sessionId] ? clone(boards[sessionId]) : null;
            if (fetchDelayOnce > 0) {
              const delay = fetchDelayOnce;
              fetchDelayOnce = 0;
              await new Promise((r) => setTimeout(r, delay));
            }
            return {
              board: snapshot,
              error: snapshot ? null : 'Board not found',
            };
          },
          completeMatch: async ({ matchId, teamAScore, teamBScore }) => {
            for (const board of Object.values(boards)) {
              const match = board.matches.find((m) => m.id === matchId);
              if (!match) continue;
              const winningSide =
                teamAScore > teamBScore ? 'team_a' : teamBScore > teamAScore ? 'team_b' : 'draw';
              match.status = 'completed';
              match.team_a_score = teamAScore;
              match.team_b_score = teamBScore;
              match.winning_side = winningSide;
              match.version += 1;
              match.completed_at = '2026-12-10T09:25:00Z';
              for (const mp of match.participants) {
                const p = board.participants.find((row) => row.user_id === mp.user_id);
                if (!p) continue;
                const didWin = mp.team_side === winningSide;
                p.attendance_status = 'waiting';
                p.games_played += 1;
                if (didWin) {
                  p.wins_count += 1;
                  p.consecutive_wins += 1;
                } else {
                  p.losses_count += 1;
                  p.consecutive_wins = 0;
                }
                p.last_played_at = '2026-12-10T09:25:00Z';
              }
            }
            return { success: true, error: null };
          },
          createMatch: async ({ sessionId, courtId, teamAUserIds, teamBUserIds }) => {
            if (conflictOnNextCreate) {
              conflictOnNextCreate = false;
              // Simulate another staff member having already started a match on courtId
              const b = boards[sessionId];
              const court = b.courts.find((c) => c.id === courtId);
              const allIds = [...teamAUserIds, ...teamBUserIds];
              b.matches.push({
                id: 'm-other-' + Date.now(),
                session_id: sessionId,
                court_id: courtId,
                court_name: court ? court.name : courtId,
                round_number: 1,
                match_number: b.matches.length + 1,
                rotation_mode: b.session.rotation_mode,
                status: 'in_progress',
                team_a_score: null,
                team_b_score: null,
                winning_side: null,
                version: 1,
                started_at: '2026-12-10T09:26:00Z',
                completed_at: null,
                corrected_at: null,
                participants: allIds.map((uid, idx) => ({
                  user_id: uid,
                  display_name: uid,
                  team_side: idx < 2 ? 'team_a' : 'team_b',
                  skill_level: 'intermediate',
                })),
              });
              for (const uid of allIds) {
                const p = b.participants.find((row) => row.user_id === uid);
                if (p) p.attendance_status = 'playing';
              }
              return {
                success: false,
                error: 'Court or player is already assigned to another active match.',
              };
            }
            const b = boards[sessionId];
            if (!b) return { success: false, error: 'Session missing' };
            const court = b.courts.find((c) => c.id === courtId);
            const allIds = [...teamAUserIds, ...teamBUserIds];
            b.matches.push({
              id: 'm-new-' + Date.now() + '-' + courtId,
              session_id: sessionId,
              court_id: courtId,
              court_name: court ? court.name : courtId,
              round_number: 1,
              match_number: b.matches.length + 1,
              rotation_mode: b.session.rotation_mode,
              status: 'in_progress',
              team_a_score: null,
              team_b_score: null,
              winning_side: null,
              version: 1,
              started_at: '2026-12-10T09:26:00Z',
              completed_at: null,
              corrected_at: null,
              participants: allIds.map((uid, idx) => ({
                user_id: uid,
                display_name: uid,
                team_side: idx < 2 ? 'team_a' : 'team_b',
                skill_level: 'intermediate',
              })),
            });
            for (const uid of allIds) {
              const p = b.participants.find((row) => row.user_id === uid);
              if (p) p.attendance_status = 'playing';
            }
            return { success: true, matchId: 'm-new', error: null };
          },
          updateAttendance: async (sessionId, userId, newStatus) => {
            const b = boards[sessionId];
            const p = b?.participants.find((row) => row.user_id === userId);
            if (p) p.attendance_status = newStatus;
            return { success: true, error: null };
          },
          subscribe: (sessionId, onChange) => {
            if (!listeners[sessionId]) listeners[sessionId] = [];
            listeners[sessionId].push(onChange);
            return () => {
              listeners[sessionId] = (listeners[sessionId] || []).filter((fn) => fn !== onChange);
            };
          },
        };
      })();
    `,
    });

    const getSingleSelectValues = async () =>
      page.evaluate(() => ({
        court: (document.querySelector('select[aria-label="Target Court"]') as HTMLSelectElement)?.value,
        a0: (document.querySelector('[data-testid="team-a-player-0"]') as HTMLSelectElement)?.value,
        a1: (document.querySelector('[data-testid="team-a-player-1"]') as HTMLSelectElement)?.value,
        b0: (document.querySelector('[data-testid="team-b-player-0"]') as HTMLSelectElement)?.value,
        b1: (document.querySelector('[data-testid="team-b-player-1"]') as HTMLSelectElement)?.value,
      }));

    const getCourtValues = async (courtId: string) =>
      page.evaluate((cid: string) => ({
        a0: (document.querySelector(`[data-testid="court-${cid}-team-a-0"]`) as HTMLSelectElement)?.value,
        a1: (document.querySelector(`[data-testid="court-${cid}-team-a-1"]`) as HTMLSelectElement)?.value,
        b0: (document.querySelector(`[data-testid="court-${cid}-team-b-0"]`) as HTMLSelectElement)?.value,
        b1: (document.querySelector(`[data-testid="court-${cid}-team-b-1"]`) as HTMLSelectElement)?.value,
      }), courtId);

    // 1. Existing single-court auto-population on open Court 2
    await page.evaluate(() => (window as any).__mountConsole('s-initial'));
    await page.waitForSelector('[data-testid="open-play-live-console"]');
    await page.waitForFunction(() => Boolean((document.querySelector('[data-testid="team-a-player-0"]') as HTMLSelectElement)?.value));
    const initial = await getSingleSelectValues();
    assert.equal(initial.court, 'c2');
    assert.equal(new Set([initial.a0, initial.a1, initial.b0, initial.b1]).size, 4);
    assert.equal([initial.a0, initial.a1, initial.b0, initial.b1].includes('u5'), false);
    console.log('  PASS  1. Single-court initial load auto-populates open court without clicking Suggest');

    // 2. Disabled auto-matchmaking leaves teams blank
    await page.evaluate(() => (window as any).__mountConsole('s-disabled'));
    await page.waitForFunction(() => document.body.textContent?.includes('Auto Off'));
    const disabled = await getSingleSelectValues();
    assert.deepEqual([disabled.a0, disabled.a1, disabled.b0, disabled.b1], ['', '', '', '']);
    console.log('  PASS  2. auto_matchmaking_enabled=false keeps teams blank');

    // 3. Completed session leaves teams blank
    await page.evaluate(() => (window as any).__mountConsole('s-completed-session'));
    await page.waitForFunction(() => document.body.textContent?.includes('Ended Session'));
    const ended = await getSingleSelectValues();
    assert.deepEqual([ended.a0, ended.a1, ended.b0, ended.b1], ['', '', '', '']);
    console.log('  PASS  3. Completed session keeps teams blank');

    // 4. Resting players are excluded
    await page.evaluate(() => (window as any).__mountConsole('s-resting'));
    await page.waitForFunction(() => document.body.textContent?.includes('Resting Exclusion'));
    const resting = await getSingleSelectValues();
    assert.deepEqual([resting.a0, resting.a1, resting.b0, resting.b1], ['', '', '', '']);
    console.log('  PASS  4. Resting player is excluded from auto-suggestion');

    // 5. Post-match completion Winners Stay on single court
    await page.evaluate(() => (window as any).__mountConsole('s-post-complete'));
    await page.waitForFunction(() => document.body.textContent?.includes('Post Match Rotate'));
    const beforeComplete = await getSingleSelectValues();
    assert.deepEqual([beforeComplete.a0, beforeComplete.a1, beforeComplete.b0, beforeComplete.b1], ['', '', '', '']);
    await page.getByRole('button', { name: 'Record Final Score & Rotate Players' }).click();
    await page.waitForFunction(() => Boolean((document.querySelector('[data-testid="team-a-player-0"]') as HTMLSelectElement)?.value));
    const afterComplete = await getSingleSelectValues();
    assert.equal(afterComplete.court, 'c1');
    assert.deepEqual([afterComplete.a0, afterComplete.a1].sort(), ['u1', 'u2']);
    assert.deepEqual([afterComplete.b0, afterComplete.b1].sort(), ['u5', 'u6']);
    console.log('  PASS  5. Single-court post-match completion populates winners vs challengers');

    // 6. Single-court manual override preservation
    await page.evaluate(() => (window as any).__mountConsole('s-manual-override'));
    await page.waitForFunction(() => document.body.textContent?.includes('Manual Override Guard'));
    await page.selectOption('[data-testid="team-a-player-0"]', 'u7');
    await page.selectOption('[data-testid="team-a-player-1"]', 'u8');
    await page.waitForSelector('[data-testid="manual-override-indicator"]');
    await page.getByRole('button', { name: 'Record Final Score & Rotate Players' }).click();
    await page.waitForFunction(() =>
      document.querySelector('[role="status"]')?.textContent?.includes('Manual lineup override preserved.')
    );
    const afterManual = await getSingleSelectValues();
    assert.deepEqual([afterManual.a0, afterManual.a1, afterManual.b0, afterManual.b1], ['u7', 'u8', '', '']);
    console.log('  PASS  6. Single-court manual override preserved after match completion');

    // 7. Two courts with 8 eligible players auto-populate independently with zero duplicates
    await page.evaluate(() => (window as any).__mountConsole('s-two-courts'));
    await page.waitForSelector('[data-testid="multi-court-suggestions"]');
    await page.waitForFunction(() =>
      Boolean((document.querySelector('[data-testid="court-c2-team-b-1"]') as HTMLSelectElement)?.value)
    );
    const c1Two = await getCourtValues('c1');
    const c2Two = await getCourtValues('c2');
    const allTwo = [c1Two.a0, c1Two.a1, c1Two.b0, c1Two.b1, c2Two.a0, c2Two.a1, c2Two.b0, c2Two.b1];
    assert.equal(new Set(allTwo).size, 8);
    // Per-court manual override on Court 1 survives Regenerate on Court 2
    await page.selectOption('[data-testid="court-c1-team-a-0"]', 'u7');
    await page.waitForSelector('[data-testid="manual-override-c1"]');
    await page.click('[data-testid="regenerate-court-c2"]');
    const c1AfterRegen = await getCourtValues('c1');
    assert.equal(c1AfterRegen.a0, 'u7', 'Court 1 manual override must survive Court 2 regenerate');
    console.log('  PASS  7. Two courts / 8 players populate uniquely and isolate per-court overrides');

    // 8. Three courts with 14 eligible players -> 3 cards (12 unique) + 2 waiting queue players shown
    await page.evaluate(() => (window as any).__mountConsole('s-three-courts-14'));
    await page.waitForSelector('[data-testid="court-suggestion-card-c3"]');
    const tc1 = await getCourtValues('c1');
    const tc2 = await getCourtValues('c2');
    const tc3 = await getCourtValues('c3');
    const allThree = [
      tc1.a0, tc1.a1, tc1.b0, tc1.b1,
      tc2.a0, tc2.a1, tc2.b0, tc2.b1,
      tc3.a0, tc3.a1, tc3.b0, tc3.b1,
    ];
    assert.equal(new Set(allThree).size, 12);
    const queueText = await page.locator('[data-testid="remaining-waiting-queue"]').textContent();
    assert.match(queueText || '', /Waiting Queue \(2\)/);
    assert.match(queueText || '', /P13/);
    assert.match(queueText || '', /P14/);
    console.log('  PASS  8. Three courts / 14 players show 12 unique assignments and 2 remaining in queue');

    // 9. Simultaneous stale real-time refresh & match completion: newer post-completion board wins
    await page.evaluate(() => (window as any).__mountConsole('s-race-realtime'));
    await page.waitForFunction(() => document.body.textContent?.includes('Race Condition Guard'));
    await page.waitForFunction(() => Boolean((document.querySelector('[data-testid="team-a-player-0"]') as HTMLSelectElement)?.value));
    const c2BeforeRace = await getSingleSelectValues();
    assert.equal(c2BeforeRace.court, 'c2');
    // Fire a delayed stale realtime refresh right before completing Match #1
    await page.evaluate(() => {
      (window as any).__mockOpenPlay.delayNextFetchMs(250);
      (window as any).__mockOpenPlay.triggerRealtime('s-race-realtime');
    });
    await page.getByRole('button', { name: 'Record Final Score & Rotate Players' }).click();
    await page.waitForSelector('[data-testid="court-suggestion-card-c1"]');
    await page.waitForTimeout(350);
    const raceC1 = await getCourtValues('c1');
    const raceC2 = await getCourtValues('c2');
    assert.deepEqual([raceC1.a0, raceC1.a1].sort(), ['w1', 'w2'], 'Completed court winners stay after race');
    const raceC2Ids = [raceC2.a0, raceC2.a1, raceC2.b0, raceC2.b1];
    assert.deepEqual(
      raceC2Ids.sort(),
      [c2BeforeRace.a0, c2BeforeRace.a1, c2BeforeRace.b0, c2BeforeRace.b1].sort(),
      'Unrelated Court 2 suggestion stays steady without churn'
    );
    console.log('  PASS  9. Simultaneous stale real-time refresh and match completion stay consistent');

    // 10. Concurrent match creation conflict shows error and reconciles board cleanly
    await page.evaluate(() => (window as any).__mountConsole('s-concurrent-conflict'));
    await page.waitForSelector('[data-testid="court-suggestion-card-c2"]');
    await page.evaluate(() => (window as any).__mockOpenPlay.failNextCreateWithConflict());
    await page.click('[data-testid="start-court-c1"]');
    await page.waitForSelector('[role="alert"]');
    const conflictMsg = await page.locator('[role="alert"]').textContent();
    assert.match(conflictMsg || '', /already assigned to another active match/);
    // Court 1 is now busy on reconciled board, so only single-court view for Court 2 remains
    await page.waitForSelector('[data-testid="active-match-card-c1"]');
    const remainingCourt = await getSingleSelectValues();
    assert.equal(remainingCourt.court, 'c2');
    console.log('  PASS  10. Concurrent match creation conflict alerts staff and reconciles board');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('\nALL MULTI-COURT RENDERED REGRESSION TESTS PASSED\n');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
