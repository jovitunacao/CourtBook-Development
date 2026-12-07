#!/usr/bin/env node
// ==============================================================================
// LockaCourt — Edge Function Bundle SHA-256 Verification Utility
// File: scripts/verify-edge-bundles.mjs
//
// Computes deterministic SHA-256 checksums for every Supabase Edge Function
// (including its transitively imported `supabase/functions/_shared/*` modules)
// and compares against an optional manifest file or outputs a fresh manifest.
//
// Usage:
//   node scripts/verify-edge-bundles.mjs                    # print manifest JSON
//   node scripts/verify-edge-bundles.mjs --write manifest.json
//   node scripts/verify-edge-bundles.mjs --verify manifest.json
// ==============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = process.cwd();
const FUNCTIONS_DIR = path.join(ROOT, 'supabase', 'functions');

function getGitSha() {
  try {
    return execSync('git rev-parse HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return 'unavailable (not a git checkout)';
  }
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else if (entry.isFile() && /\.(ts|js|json|toml)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

function collectTransitiveLocalImports(entryFiles) {
  const visited = new Set();
  const queue = [...entryFiles];
  const importRe = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;

  while (queue.length > 0) {
    const file = queue.shift();
    const resolved = path.resolve(file);
    if (visited.has(resolved) || !fs.existsSync(resolved)) continue;
    visited.add(resolved);

    const src = fs.readFileSync(resolved, 'utf8');
    let match;
    while ((match = importRe.exec(src)) !== null) {
      const rel = match[1];
      const base = path.resolve(path.dirname(resolved), rel);
      const candidates = [base, `${base}.ts`, `${base}.js`, path.join(base, 'index.ts')];
      for (const c of candidates) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) {
          if (!visited.has(c)) queue.push(c);
          break;
        }
      }
    }
  }

  return Array.from(visited).sort();
}

function buildManifest() {
  const entries = fs
    .readdirSync(FUNCTIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => d.name)
    .sort();

  const functions = {};
  for (const fnName of entries) {
    const fnDir = path.join(FUNCTIONS_DIR, fnName);
    const localFiles = listFilesRecursive(fnDir);
    const allFiles = collectTransitiveLocalImports(localFiles);

    const fileHashes = {};
    const bundleHasher = crypto.createHash('sha256');
    for (const absPath of allFiles) {
      const relPath = path.relative(ROOT, absPath).replace(/\\/g, '/');
      const content = fs.readFileSync(absPath);
      const hash = sha256Buffer(content);
      fileHashes[relPath] = hash;
      bundleHasher.update(`${relPath}:${hash}\n`);
    }

    functions[fnName] = {
      bundleSha256: bundleHasher.digest('hex'),
      fileCount: allFiles.length,
      files: fileHashes,
    };
  }

  const configPath = path.join(ROOT, 'supabase', 'config.toml');
  const configSha256 = fs.existsSync(configPath) ? sha256Buffer(fs.readFileSync(configPath)) : null;

  return {
    gitCommitSha: getGitSha(),
    generatedAt: new Date().toISOString(),
    configTomlSha256: configSha256,
    functions,
  };
}

const args = process.argv.slice(2);
const modeIdx = args.findIndex((a) => a === '--write' || a === '--verify');
const manifest = buildManifest();

if (modeIdx !== -1 && args[modeIdx] === '--write') {
  const outPath = args[modeIdx + 1];
  if (!outPath) {
    console.error('Missing path argument for --write');
    process.exit(2);
  }
  fs.writeFileSync(path.resolve(ROOT, outPath), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Wrote Edge Function bundle manifest to ${outPath}`);
  process.exit(0);
}

if (modeIdx !== -1 && args[modeIdx] === '--verify') {
  const inPath = args[modeIdx + 1];
  if (!inPath) {
    console.error('Missing path argument for --verify');
    process.exit(2);
  }
  const expected = JSON.parse(fs.readFileSync(path.resolve(ROOT, inPath), 'utf8'));
  const mismatches = [];

  if (expected.configTomlSha256 && expected.configTomlSha256 !== manifest.configTomlSha256) {
    mismatches.push(`supabase/config.toml hash mismatch`);
  }

  const allFnNames = new Set([
    ...Object.keys(expected.functions || {}),
    ...Object.keys(manifest.functions || {}),
  ]);
  for (const fnName of allFnNames) {
    const exp = expected.functions?.[fnName];
    const act = manifest.functions?.[fnName];
    if (!exp) {
      mismatches.push(`Unexpected function: ${fnName}`);
    } else if (!act) {
      mismatches.push(`Missing function: ${fnName}`);
    } else if (exp.bundleSha256 !== act.bundleSha256) {
      mismatches.push(
        `Bundle drift in ${fnName}: expected ${exp.bundleSha256}, actual ${act.bundleSha256}`
      );
    }
  }

  if (mismatches.length > 0) {
    console.error('Edge Function bundle verification FAILED:');
    for (const m of mismatches) console.error(`  - ${m}`);
    process.exit(1);
  }
  console.log(
    `Edge Function bundle verification PASSED (${Object.keys(manifest.functions).length} functions match manifest).`
  );
  process.exit(0);
}

// Default: print compact summary of SHA-256 digests
console.log(
  JSON.stringify(
    {
      gitCommitSha: manifest.gitCommitSha,
      configTomlSha256: manifest.configTomlSha256,
      bundles: Object.fromEntries(
        Object.entries(manifest.functions).map(([name, info]) => [
          name,
          { bundleSha256: info.bundleSha256, fileCount: info.fileCount },
        ])
      ),
    },
    null,
    2
  )
);
