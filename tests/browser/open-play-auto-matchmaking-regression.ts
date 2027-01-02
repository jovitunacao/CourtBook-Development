import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

async function loadPlaywright(): Promise<any> {
  const pwPath = '/usr/local/share/bun-global/node_modules/playwright/index.mjs';
  return await import(/* @vite-ignore */ pwPath);
}

async function buildConsoleHarnessBundle(): Promise<string> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-play-auto-'));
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

export async function updateOpenPlayAttendanceStatus() {
  return { success: true, error: null };
}

export async function issueOpenPlayTvToken() {
  return { tvToken: null, error: 'Not used in regression harness' };
}

export function subscribeToOpenPlaySessionRealtime(_sessionId, onChange) {
  return getMock().subscribe(onChange);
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
  console.log('\n=== Open Play Auto-Matchmaking Rendered Component Regression ===\n');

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

        const boards = {
          's-initial': {
            session: {
              id: 's-initial',
              facility_id: 'f1',
              facility_name: 'QA Arena',
              title: 'Auto Match Initial',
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
            },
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
            session: {
              id: 's-disabled',
              facility_id: 'f1',
              facility_name: 'QA Arena',
              title: 'Auto Off',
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
              auto_matchmaking_enabled: false,
            },
            courts: [{ id: 'c1', name: 'Court 1' }],
            participants: [
              makeP('u1', 'Alex'),
              makeP('u2', 'Bea'),
              makeP('u3', 'Carl'),
              makeP('u4', 'Dana'),
            ],
            matches: [],
          },
          's-completed-session': {
            session: {
              id: 's-completed-session',
              facility_id: 'f1',
              facility_name: 'QA Arena',
              title: 'Ended Session',
              sport_type: 'Pickleball',
              status: 'completed',
              rotation_mode: 'smart_balanced',
              winners_stay_consecutive_limit: 2,
              start_time: '2026-12-10T09:00:00Z',
              end_time: '2026-12-10T12:00:00Z',
              access_scope: 'public',
              club_id: null,
              min_skill_level: null,
              max_skill_level: null,
              auto_matchmaking_enabled: true,
            },
            courts: [{ id: 'c1', name: 'Court 1' }],
            participants: [
              makeP('u1', 'Alex'),
              makeP('u2', 'Bea'),
              makeP('u3', 'Carl'),
              makeP('u4', 'Dana'),
            ],
            matches: [],
          },
          's-resting': {
            session: {
              id: 's-resting',
              facility_id: 'f1',
              facility_name: 'QA Arena',
              title: 'Resting Exclusion',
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
            },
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
            session: {
              id: 's-post-complete',
              facility_id: 'f1',
              facility_name: 'QA Arena',
              title: 'Post Match Rotate',
              sport_type: 'Pickleball',
              status: 'in_progress',
              rotation_mode: 'winners_stay',
              winners_stay_consecutive_limit: 2,
              start_time: '2026-12-10T09:00:00Z',
              end_time: '2026-12-10T12:00:00Z',
              access_scope: 'public',
              club_id: null,
              min_skill_level: null,
              max_skill_level: null,
              auto_matchmaking_enabled: true,
            },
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
            session: {
              id: 's-manual-override',
              facility_id: 'f1',
              facility_name: 'QA Arena',
              title: 'Manual Override Guard',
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
            },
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
        };

        const clone = (v) => JSON.parse(JSON.stringify(v));

        window.__mockOpenPlay = {
          listeners: [],
          fetchBoard: async (sessionId) => ({
            board: boards[sessionId] ? clone(boards[sessionId]) : null,
            error: boards[sessionId] ? null : 'Board not found',
          }),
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
          createMatch: async () => ({ success: true, matchId: 'm-new', error: null }),
          subscribe: (onChange) => {
            window.__mockOpenPlay.listeners.push(onChange);
            return () => {};
          },
        };
      })();
    `,
    });

    const getSelectValues = async () =>
      page.evaluate(() => ({
        court: (document.querySelector('select[aria-label="Target Court"]') as HTMLSelectElement)?.value,
        a0: (document.querySelector('[data-testid="team-a-player-0"]') as HTMLSelectElement)?.value,
        a1: (document.querySelector('[data-testid="team-a-player-1"]') as HTMLSelectElement)?.value,
        b0: (document.querySelector('[data-testid="team-b-player-0"]') as HTMLSelectElement)?.value,
        b1: (document.querySelector('[data-testid="team-b-player-1"]') as HTMLSelectElement)?.value,
      }));

    // 1. Initial load auto-populates both teams on open Court 2 WITHOUT clicking Suggest Next Doubles
    await page.evaluate(() => (window as any).__mountConsole('s-initial'));
    await page.waitForSelector('[data-testid="open-play-live-console"]');
    await page.waitForFunction(() => {
      const a0 = (document.querySelector('[data-testid="team-a-player-0"]') as HTMLSelectElement)?.value;
      return Boolean(a0);
    });
    const initial = await getSelectValues();
    assert.equal(initial.court, 'c2', 'Should select open Court 2 instead of busy Court 1');
    const initialPlayers = [initial.a0, initial.a1, initial.b0, initial.b1];
    assert.equal(new Set(initialPlayers).size, 4, 'Should auto-populate 4 distinct waiting players');
    assert.equal(initialPlayers.includes('u5'), false, 'Should not draft playing player u5');
    console.log('  PASS  1. Initial load auto-populates both teams on open court without clicking Suggest Next Doubles');

    // 2. Disabled auto-matchmaking leaves both teams blank
    await page.evaluate(() => (window as any).__mountConsole('s-disabled'));
    await page.waitForFunction(() => document.body.textContent?.includes('Auto Off'));
    const disabled = await getSelectValues();
    assert.deepEqual([disabled.a0, disabled.a1, disabled.b0, disabled.b1], ['', '', '', '']);
    console.log('  PASS  2. auto_matchmaking_enabled=false keeps teams blank');

    // 3. Completed session leaves both teams blank
    await page.evaluate(() => (window as any).__mountConsole('s-completed-session'));
    await page.waitForFunction(() => document.body.textContent?.includes('Ended Session'));
    const ended = await getSelectValues();
    assert.deepEqual([ended.a0, ended.a1, ended.b0, ended.b1], ['', '', '', '']);
    console.log('  PASS  3. Completed session keeps teams blank');

    // 4. Resting players are NOT auto-drafted (3 waiting + 1 resting stays blank)
    await page.evaluate(() => (window as any).__mountConsole('s-resting'));
    await page.waitForFunction(() => document.body.textContent?.includes('Resting Exclusion'));
    const resting = await getSelectValues();
    assert.deepEqual([resting.a0, resting.a1, resting.b0, resting.b1], ['', '', '', '']);
    console.log('  PASS  4. Resting player is excluded from auto-suggestion');

    // 5. Post-match completion auto-populates newly freed Court 1 with winners staying vs challengers
    await page.evaluate(() => (window as any).__mountConsole('s-post-complete'));
    await page.waitForFunction(() => document.body.textContent?.includes('Post Match Rotate'));
    const beforeComplete = await getSelectValues();
    assert.deepEqual(
      [beforeComplete.a0, beforeComplete.a1, beforeComplete.b0, beforeComplete.b1],
      ['', '', '', ''],
      'Teams should start blank while only court is busy'
    );
    await page.getByRole('button', { name: 'Record Final Score & Rotate Players' }).click();
    await page.waitForFunction(() => {
      const a0 = (document.querySelector('[data-testid="team-a-player-0"]') as HTMLSelectElement)?.value;
      return Boolean(a0);
    });
    const afterComplete = await getSelectValues();
    assert.equal(afterComplete.court, 'c1');
    assert.deepEqual([afterComplete.a0, afterComplete.a1].sort(), ['u1', 'u2']);
    assert.deepEqual([afterComplete.b0, afterComplete.b1].sort(), ['u5', 'u6']);
    const completeNotice = await page.locator('[role="status"]').textContent();
    assert.match(completeNotice || '', /Next matchup suggested on Court 1\./);
    console.log('  PASS  5. Post-match completion auto-populates winners vs challengers on newly freed court');

    // 6. Manual lineup override is preserved across post-match completion
    await page.evaluate(() => (window as any).__mountConsole('s-manual-override'));
    await page.waitForFunction(() => document.body.textContent?.includes('Manual Override Guard'));
    await page.selectOption('[data-testid="team-a-player-0"]', 'u7');
    await page.selectOption('[data-testid="team-a-player-1"]', 'u8');
    await page.waitForSelector('[data-testid="manual-override-indicator"]');
    await page.getByRole('button', { name: 'Record Final Score & Rotate Players' }).click();
    await page.waitForFunction(() =>
      document.querySelector('[role="status"]')?.textContent?.includes('Manual lineup override preserved.')
    );
    const afterManual = await getSelectValues();
    assert.deepEqual([afterManual.a0, afterManual.a1, afterManual.b0, afterManual.b1], ['u7', 'u8', '', '']);
    console.log('  PASS  6. Post-match completion preserves manual lineup override');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('\nALL RENDERED AUTO-MATCHMAKING REGRESSION TESTS PASSED\n');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
