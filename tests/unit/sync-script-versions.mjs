#!/usr/bin/env node
/**
 * Syncs all authored <script src="./js/..."> cache-busting `?v=` query strings
 * in index.html AND core/module fallback tool versions to `js/module-manifest.json`.
 *
 * Usage:
 *   node sync-script-versions.mjs --from-git         # set assetVersion = YYYY-MM-DD-<shortHEAD> (Berlin date)
 *   node sync-script-versions.mjs [--bump 20261209h]
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'js', 'module-manifest.json');
const INDEX_PATH = path.join(ROOT, 'index.html');

function readGitShortHead() {
  return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
}

function readBerlinDate() {
  return execFileSync('date', ['+%Y-%m-%d'], { env: { ...process.env, TZ: 'Europe/Berlin' }, encoding: 'utf8' }).trim();
}

function updateFileText(relPath, replacer) {
  const fullPath = path.join(ROOT, relPath);
  const before = fs.readFileSync(fullPath, 'utf8');
  const after = replacer(before);
  if (after !== before) {
    fs.writeFileSync(fullPath, after, 'utf8');
    return true;
  }
  return false;
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const fromGit = process.argv.includes('--from-git');
const bumpIdx = process.argv.indexOf('--bump');

if (fromGit) {
  const gitCommit = readGitShortHead();
  const dateStr = readBerlinDate();
  manifest.assetVersion = `${dateStr}-${gitCommit}`;
  manifest.gitCommit = gitCommit;
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
} else if (bumpIdx !== -1 && process.argv[bumpIdx + 1]) {
  manifest.assetVersion = String(process.argv[bumpIdx + 1]).trim();
  if (!manifest.gitCommit) manifest.gitCommit = readGitShortHead();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

const version = manifest.assetVersion;
const gitCommit = manifest.gitCommit || readGitShortHead();
const allPaths = new Set(Object.values(manifest.layers).flat());
let html = fs.readFileSync(INDEX_PATH, 'utf8');
let updated = 0;

for (const rel of allPaths) {
  const escaped = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(src="\\.\\/${escaped})(\\?v=[^"]*)?(")`, 'g');
  html = html.replace(re, (_m, p1, _oldV, p3) => {
    updated++;
    return `${p1}?v=${version}${p3}`;
  });
}

fs.writeFileSync(INDEX_PATH, html, 'utf8');

const syncedModules = [];
if (updateFileText('js/elab2arc-core20260504.js', s =>
  s.replace(/const version = "[^"]*";/, `const version = "${version}";`)
    .replace(/const gitCommit = "[^"]*";/, `const gitCommit = "${gitCommit}";`)
)) syncedModules.push('js/elab2arc-core20260504.js');

for (const modPath of ['js/modules/conversion-metadata.js', 'js/modules/conversion-pipeline.js']) {
  if (updateFileText(modPath, s =>
    s.replace(/const DEFAULT_TOOL_VERSION = '[^']*';/, `const DEFAULT_TOOL_VERSION = '${version}';`)
      .replace(/const DEFAULT_GIT_COMMIT = '[^']*';/, `const DEFAULT_GIT_COMMIT = '${gitCommit}';`)
  )) syncedModules.push(modPath);
}

if (updateFileText('js/modules/isa-generation-20260422-1145.js', s =>
  s.replace(
    /const version = window\.ELAB2ARC_VERSION \|\| window\.version \|\| '[^']*';/,
    `const version = window.ELAB2ARC_VERSION || window.version || '${version}';`
  )
)) syncedModules.push('js/modules/isa-generation-20260422-1145.js');

console.log(
  `Synced ${updated}/${allPaths.size} authored script tags in index.html to ?v=${version} (commit=${gitCommit})` +
  (syncedModules.length ? `; updated version constants in ${syncedModules.join(', ')}` : '')
);
