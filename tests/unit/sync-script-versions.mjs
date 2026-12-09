#!/usr/bin/env node
/**
 * Syncs all authored <script src="./js/..."> cache-busting `?v=` query strings
 * in index.html to the single canonical `assetVersion` declared in js/module-manifest.json.
 * Usage: node sync-script-versions.mjs [--bump 20261209h]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'js', 'module-manifest.json');
const INDEX_PATH = path.join(ROOT, 'index.html');

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const bumpIdx = process.argv.indexOf('--bump');
if (bumpIdx !== -1 && process.argv[bumpIdx + 1]) {
  manifest.assetVersion = String(process.argv[bumpIdx + 1]).trim();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

const version = manifest.assetVersion;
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
console.log(`Synced ${updated}/${allPaths.size} authored script tags in index.html to ?v=${version}`);
