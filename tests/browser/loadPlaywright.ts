import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

function tryImportCandidate(candidate: string): string | null {
  try {
    if (fs.existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
  } catch {
    // ignore unreadable candidate path
  }
  return null;
}

function getGlobalNodeModulesCandidates(): string[] {
  const candidates: string[] = [];

  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    candidates.push(process.env.PLAYWRIGHT_MODULE_PATH);
  }

  try {
    const resolved = require.resolve('playwright');
    candidates.push(resolved);
  } catch {
    // playwright not installed in local node_modules
  }

  // Probe npm/bun global roots dynamically without hardcoding environment-specific paths
  try {
    const npmRoot = execFileSync('npm', ['root', '-g'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (npmRoot) {
      candidates.push(path.join(npmRoot, 'playwright', 'index.mjs'));
      candidates.push(path.join(npmRoot, 'playwright', 'index.js'));
    }
  } catch {
    // npm unavailable
  }

  try {
    const bunPath = execFileSync('which', ['bun'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (bunPath) {
      const bunGlobalRoot = path.resolve(path.dirname(bunPath), '..', 'share', 'bun-global', 'node_modules');
      candidates.push(path.join(bunGlobalRoot, 'playwright', 'index.mjs'));
      candidates.push(path.join(bunGlobalRoot, 'playwright', 'index.js'));
    }
  } catch {
    // bun unavailable
  }

  if (process.env.BUN_INSTALL) {
    candidates.push(
      path.join(process.env.BUN_INSTALL, 'install', 'global', 'node_modules', 'playwright', 'index.mjs')
    );
  }

  return candidates;
}

/**
 * Portably loads Playwright from PLAYWRIGHT_MODULE_PATH, local node_modules,
 * npm global root, or Bun global root without hardcoded environment paths.
 */
export async function loadPlaywright(): Promise<any> {
  // Fast path: standard ESM import if installed as a dependency
  if (!process.env.PLAYWRIGHT_MODULE_PATH) {
    try {
      const pkgName = 'playwright';
      return await import(/* @vite-ignore */ pkgName);
    } catch {
      // fall through to global discovery
    }
  }

  for (const candidate of getGlobalNodeModulesCandidates()) {
    const href = tryImportCandidate(candidate);
    if (href) {
      return await import(/* @vite-ignore */ href);
    }
  }

  throw new Error(
    'Playwright could not be resolved. Install it (`npm i -D playwright`) or set PLAYWRIGHT_MODULE_PATH to its entry module.'
  );
}
