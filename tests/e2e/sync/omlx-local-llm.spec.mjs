// Browser E2E test of local LLM integration (oMLX OpenAI-compatible Custom API + LM Studio local path)
// across ALL available entries (experiments + resources) on the live demo eLabFTW instance.
//
// Properties:
//   * Uses Playwright's real Chromium running the unmodified local app served from static_server.py.
//   * Obtains live eLabFTW demo credentials strictly in memory via e2a.dataplan.top (never written/logged).
//   * Routes all Git pushes exclusively to a local bare repo (git_http_server.py) - never touches live DataHUB.
//   * Blocks all cloud LLM hosts (h.dataplan.top, api.together.xyz) and third-party hosts except required CDNs.
//   * Verifies every converted entry in Git (<target>/elab2arc-metadata/sync.json v2 snapshots, ISA spreadsheets, trailers, LLM JSON),
//     verifies incremental skip on re-run, and validates generated ISA-JSON with official isatools.isajson.validate.
//
// Run: cd tests/e2e && npx playwright test sync/omlx-local-llm.spec.mjs --reporter=line
import { test, expect, chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..', '..', '..');
const REPO_PARENT = path.resolve(APP_ROOT, '..');
const PYTHON = process.env.PYTHON || '/opt/homebrew/bin/python3.13';
const ISA_PYTHON = process.env.ISA_PYTHON || path.join(REPO_PARENT, 'isa-api', '.venv', 'bin', 'python3');
const APP_PORT = Number(process.env.OMLX_E2E_APP_PORT || 8785);
const GIT_PORT = Number(process.env.OMLX_E2E_GIT_PORT || 8786);
const APP = `http://127.0.0.1:${APP_PORT}/index.html`;
const GIT = `http://127.0.0.1:${GIT_PORT}`;
const OMLX_BASE = (process.env.OMLX_URL || 'http://127.0.0.1:8082').replace(/\/+$/, '');
const OMLX_URL = new URL(OMLX_BASE);
const LOCAL_DATAHUB_TOKEN = 'omlx_local_e2e_token_0123456789';
const CDN_HOSTS = new Set(['cdn.jsdelivr.net', 'unpkg.com', 'nfdi4plants.github.io']);
const RESULTS_DIR = path.join(HERE, '..', 'test-results');

const servers = [];
let tmp;
let creds;
let elabHost;
let experiments = [];
let items = [];
let omlxModels = [];
const appServerLog = [];
const consoleLog = [];
const reportData = {
  generatedAt: new Date().toISOString(),
  omlxBase: OMLX_BASE,
  omlxModels: [],
  entriesDiscovered: { experiments: [], items: [] },
  runs: [],
  lmstudioLocalTest: null,
  tracingVerification: null,
};

function scrub(text) {
  let out = String(text ?? '');
  if (creds?.elabtoken) out = out.split(creds.elabtoken).join('<elabtoken>');
  if (creds?.datahubtoken) out = out.split(creds.datahubtoken).join('<datahubtoken>');
  out = out.split(LOCAL_DATAHUB_TOKEN).join('<local_datahubtoken>');
  return out;
}

function sh(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
}

function shBuf(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd });
}

function findSyncRecordInRepo(bare, tree, elabHost, type, id) {
  const candidates = tree.filter((f) => f.endsWith('/elab2arc-metadata/sync.json'));
  const matches = [];
  for (const p of candidates) {
    const rec = JSON.parse(sh('git', ['-C', bare, 'show', `main:${p}`]));
    if (rec?.source?.type === type && Number(rec?.source?.id) === Number(id)) {
      matches.push({ syncPath: p, record: rec });
    }
  }
  if (matches.length > 0) {
    matches.sort((a, b) => String(b.record?.convertedAt || '').localeCompare(String(a.record?.convertedAt || '')));
    return matches[0];
  }
  return null;
}

function waitForLine(child, text) {
  return new Promise((resolve, reject) => {
    let out = '';
    const onData = (chunk) => {
      out += chunk;
      if (out.includes(text)) resolve();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${out}`)));
  });
}

async function fetchDemoCredentialsInMemory() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('https://nfdi4plants.org/**', (route) => route.abort());
    let target = null;
    page.on('request', (req) => {
      if (req.isNavigationRequest() && req.url().startsWith('https://nfdi4plants.org/')) {
        target = req.url();
      }
    });
    await page.goto('https://e2a.dataplan.top', { waitUntil: 'commit', timeout: 60000 }).catch(() => {});
    for (let i = 0; i < 60 && !target; i++) {
      await page.waitForTimeout(200);
    }
    if (!target) {
      throw new Error('e2a.dataplan.top did not redirect to nfdi4plants.org');
    }
    const u = new URL(target);
    return {
      elabtoken: u.searchParams.get('elabtoken'),
      datahubtoken: u.searchParams.get('datahubtoken'),
      elabURL: u.searchParams.get('elabURL'),
    };
  } finally {
    await browser.close();
  }
}

async function discoverElabEntries(elabBase, token) {
  const fetchKind = async (kind) => {
    const listRes = await fetch(`${elabBase}/${kind}?limit=100`, {
      headers: { Authorization: token },
    });
    if (!listRes.ok) {
      throw new Error(`Failed to fetch ${kind}: HTTP ${listRes.status}`);
    }
    const list = await listRes.json();
    const detailed = [];
    for (const entry of list) {
      const fullRes = await fetch(`${elabBase}/${kind}/${entry.id}`, {
        headers: { Authorization: token },
      });
      const full = fullRes.ok ? await fullRes.json() : entry;
      detailed.push({
        id: Number(full.id),
        type: kind === 'experiments' ? 'experiment' : 'resource',
        title: String(full.title || ''),
        bodyBytes: Buffer.byteLength(String(full.body || ''), 'utf8'),
        uploadsCount: Array.isArray(full.uploads) ? full.uploads.length : 0,
      });
    }
    return detailed;
  };
  const filterIds = (arr, envName) => {
    const raw = process.env[envName];
    if (raw === undefined) return arr;
    if (raw.trim().toLowerCase() === 'none' || raw.trim() === '') return [];
    const wanted = new Set(raw.split(',').map((s) => Number(s.trim())).filter(Number.isFinite));
    return arr.filter((e) => wanted.has(e.id));
  };
  return {
    experiments: filterIds(await fetchKind('experiments'), 'OMLX_EXP_IDS'),
    items: filterIds(await fetchKind('items'), 'OMLX_RES_IDS'),
  };
}

async function discoverOmlxModels() {
  const res = await fetch(`${OMLX_BASE}/v1/models`, {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`oMLX /v1/models returned HTTP ${res.status}`);
  }
  const data = await res.json();
  const all = (Array.isArray(data?.data) ? data.data : [])
    .filter((m) => m && m.id && m.model_type !== 'embedding' && !/embed/i.test(m.id))
    .map((m) => m.id);
  const filter = process.env.OMLX_MODELS
    ? process.env.OMLX_MODELS.split(',').map((s) => s.trim()).filter(Boolean)
    : null;
  const selected = filter ? all.filter((id) => filter.includes(id)) : all;
  if (selected.length === 0) {
    throw new Error(`No usable chat/VLM models found on oMLX (${OMLX_BASE}/v1/models). Raw: ${JSON.stringify(data)}`);
  }
  return selected;
}

function createFreshBareArc(repoName) {
  const bare = path.join(tmp, 'root', `${repoName}.git`);
  sh('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  sh('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
  const seed = path.join(tmp, `seed_${repoName}`);
  sh('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), `# ${repoName}\n`);
  for (const dir of ['assays', 'studies', 'workflows', 'runs']) {
    fs.mkdirSync(path.join(seed, dir));
    fs.writeFileSync(path.join(seed, dir, '.gitkeep'), '');
  }
  sh('git', ['add', '-A'], seed);
  sh('git', ['-c', 'user.name=seed', '-c', 'user.email=seed@example.test', 'commit', '-qm', 'Initial ARC'], seed);
  sh('git', ['push', '-q', bare, 'main'], seed);
  fs.rmSync(seed, { recursive: true, force: true });
  return { bare, arcUrl: `${GIT}/${repoName}.git` };
}

function appRequests() {
  return appServerLog
    .join('')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

async function attachRoutes(page, { allowLocalhost1234ToOmlx = false, entryOverrides = null } = {}) {
  page.on('dialog', (dialog) => dialog.dismiss());
  page.on('console', (msg) => consoleLog.push(`[${msg.type()}] ${scrub(msg.text())}`));
  page.on('pageerror', (err) => consoleLog.push(`[pageerror] ${scrub(err.stack || err)}`));

  await page.addInitScript(({ gitUrl, suffix }) => {
    try {
      window.localStorage.setItem('datahubURL', gitUrl);
      window.localStorage.setItem('datahubAPISuffix', suffix);
      window.localStorage.setItem('llm-refreshed', 'true');
    } catch {
      // ignore opaque origins like about:blank
    }
  }, { gitUrl: GIT, suffix: '/api/v4' });

  const llmCalls = [];
  const forbiddenRequests = [];
  const pendingByReq = new WeakMap();

  page.on('response', (res) => {
    const req = res.request();
    const rec = pendingByReq.get(req);
    if (rec) {
      rec.status = res.status();
    }
  });
  page.on('requestfinished', (req) => {
    const rec = pendingByReq.get(req);
    if (rec) {
      rec.durationMs = Date.now() - rec.startedAt;
    }
  });
  page.on('requestfailed', (req) => {
    const rec = pendingByReq.get(req);
    if (rec) {
      rec.status = rec.status ?? 'failed';
      rec.durationMs = Date.now() - rec.startedAt;
    }
  });

  const stripReqHeaders = (rawHeaders) => {
    const headers = { ...rawHeaders };
    for (const h of ['origin', 'referer', 'host', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-dest']) {
      delete headers[h];
    }
    return headers;
  };
  const cleanRespHeaders = (rawHeaders) => {
    const out = { ...rawHeaders };
    for (const h of ['content-encoding', 'content-length', 'transfer-encoding']) {
      delete out[h];
    }
    return out;
  };

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const href = url.href;

    // 1. Same-origin /_corsproxy/ forwarding ONLY to allowed eLabFTW host or local Git server
    if (url.pathname.includes('/_corsproxy/')) {
      const idx = href.indexOf('/_corsproxy/');
      const rawTarget = href.slice(idx + '/_corsproxy/'.length);
      let target = rawTarget;
      if (/^https?%3A/i.test(rawTarget)) {
        const qIdx = rawTarget.indexOf('?');
        target = qIdx === -1
          ? decodeURIComponent(rawTarget)
          : decodeURIComponent(rawTarget.slice(0, qIdx)) + rawTarget.slice(qIdx);
      }
      let targetUrl;
      try {
        targetUrl = new URL(target);
      } catch {
        forbiddenRequests.push(`${req.method()} ${scrub(href)}`);
        return route.abort();
      }
      const allowedTarget =
        targetUrl.hostname === elabHost ||
        (targetUrl.hostname === '127.0.0.1' && targetUrl.port === String(GIT_PORT));
      if (!allowedTarget) {
        forbiddenRequests.push(`${req.method()} ${scrub(targetUrl.origin + targetUrl.pathname)}`);
        return route.abort();
      }
      try {
        const resp = await route.fetch({
          url: target,
          method: req.method(),
          headers: stripReqHeaders(req.headers()),
          postData: req.postDataBuffer() || undefined,
          timeout: 0,
        });
        let bodyBuf = await resp.body();
        const respHeaders = cleanRespHeaders(resp.headers());
        if (entryOverrides && req.method() === 'GET' && resp.ok()) {
          const m = targetUrl.pathname.match(/\/(experiments|items)\/(\d+)\/?$/);
          if (m) {
            const key = `${m[1]}/${m[2]}`;
            const mutator = entryOverrides.get(key);
            if (typeof mutator === 'function') {
              const orig = JSON.parse(bodyBuf.toString('utf8'));
              bodyBuf = Buffer.from(JSON.stringify(mutator(orig)), 'utf8');
            }
          }
        }
        return route.fulfill({
          status: resp.status(),
          headers: respHeaders,
          body: bodyBuf,
        });
      } catch (err) {
        return route.fulfill({ status: 502, body: `corsproxy forward error: ${err.message}` });
      }
    }

    // 2. Optional localhost:1234 -> live oMLX bridge for LM Studio provider E2E (never wakes LM Studio)
    if (allowLocalhost1234ToOmlx && url.origin === 'http://localhost:1234' && url.pathname.startsWith('/v1/')) {
      const target = `${OMLX_BASE}${url.pathname}${url.search}`;
      let rec = null;
      if (url.pathname === '/v1/chat/completions' && req.method() === 'POST') {
        let model = '';
        try {
          model = JSON.parse(req.postData() || '{}').model || '';
        } catch {}
        rec = {
          url: href,
          forwardedTo: target,
          model,
          status: null,
          durationMs: null,
          requestBytes: Buffer.byteLength(req.postData() || '', 'utf8'),
          startedAt: Date.now(),
        };
        llmCalls.push(rec);
      }
      try {
        const resp = await route.fetch({
          url: target,
          method: req.method(),
          headers: stripReqHeaders(req.headers()),
          postData: req.postDataBuffer() || undefined,
          timeout: 0,
        });
        const body = await resp.body();
        if (rec) {
          rec.status = resp.status();
          rec.durationMs = Date.now() - rec.startedAt;
        }
        return route.fulfill({
          status: resp.status(),
          headers: cleanRespHeaders(resp.headers()),
          body,
        });
      } catch (err) {
        if (rec) {
          rec.status = 502;
          rec.durationMs = Date.now() - rec.startedAt;
        }
        return route.fulfill({ status: 502, body: `lmstudio-omlx bridge error: ${err.message}` });
      }
    }

    // 3. Direct oMLX traffic (use route.continue() so SSE streaming is never buffered)
    if (url.origin === OMLX_URL.origin) {
      if (url.pathname === '/v1/chat/completions' && req.method() === 'POST') {
        let model = '';
        try {
          model = JSON.parse(req.postData() || '{}').model || '';
        } catch {}
        const rec = {
          url: href,
          model,
          status: null,
          durationMs: null,
          requestBytes: Buffer.byteLength(req.postData() || '', 'utf8'),
          startedAt: Date.now(),
        };
        llmCalls.push(rec);
        pendingByReq.set(req, rec);
      }
      return route.continue();
    }

    // 4. Direct local app & local git server
    if (url.hostname === '127.0.0.1' && (url.port === String(APP_PORT) || url.port === String(GIT_PORT))) {
      return route.continue();
    }

    // 5. Direct CORS attempt to live demo eLabFTW (may fail CORS and fall back to /_corsproxy/)
    // Force overridden entries through /_corsproxy/ so Test 4's overlay always wins.
    if (url.hostname === elabHost) {
      if (entryOverrides && req.method() === 'GET') {
        const m = url.pathname.match(/\/(experiments|items)\/(\d+)\/?$/);
        if (m && entryOverrides.has(`${m[1]}/${m[2]}`)) {
          return route.abort();
        }
      }
      return route.continue();
    }

    // 6. Required static CDNs (GET only)
    if (CDN_HOSTS.has(url.hostname) && req.method() === 'GET') {
      return route.continue();
    }

    // 6b. Public ontology lookup endpoints used by agentic/auto grounding (never cloud LLMs)
    if (
      (url.hostname === 'swate.nfdi4plants.org' && url.pathname.startsWith('/api/IOntologyAPIv2/')) ||
      (url.hostname === 'www.ebi.ac.uk' && url.pathname.startsWith('/ols4/api/'))
    ) {
      return route.continue();
    }

    // 7. Block everything else (cloud LLM providers, live DataHUB, trackers, etc.)
    forbiddenRequests.push(`${req.method()} ${scrub(url.origin + url.pathname)}`);
    return route.abort();
  });

  return { llmCalls, forbiddenRequests };
}

function buildConversionUrl({ expIds, resIds, repoName, arcUrl, llmDatamap = true, incremental = true }) {
  const params = [
    `elabid=${expIds.join(',')}`,
    `elabResourceid=${resIds.join(',')}`,
    `elabtoken=${encodeURIComponent(creds.elabtoken)}`,
    `datahubtoken=${encodeURIComponent(LOCAL_DATAHUB_TOKEN)}`,
    `elabURL=${creds.elabURL}`,
    `targetPath=${encodeURIComponent(`${repoName}/assays`)}`,
    `arcURL=${encodeURIComponent(arcUrl)}`,
    `datahubURL=${encodeURIComponent(GIT)}`,
    `datahubAPISuffix=${encodeURIComponent('/api/v4')}`,
    `llmDatamap=${llmDatamap}`,
    `incrementalSync=${incremental}`,
    'autoConvert=true',
  ];
  return `${APP}?${params.join('&')}#elabftw`;
}

async function waitForConversionDone(page, timeoutMs = 15 * 60 * 1000) {
  const startedAt = Date.now();
  let lastLogged = '';
  for (;;) {
    const state = await page.evaluate(() => ({
      pbar: (document.getElementById('pbarLabel')?.textContent || '').trim(),
      detailed: (document.getElementById('detailedStatus')?.innerText || '').trim(),
    })).catch(() => ({ pbar: '', detailed: '' }));
    if (/\bDone\b|All conversions complete|An unexpected error/.test(state.pbar)) {
      return state;
    }
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for conversion completion after ${Math.round(timeoutMs / 1000)}s; last pbar="${state.pbar}"`);
    }
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    const brief = scrub(state.pbar).replace(/\s+/g, ' ').slice(0, 100);
    if (brief !== lastLogged || elapsed % 15 === 0) {
      console.log(`  [${elapsed}s] ${brief}`);
      lastLogged = brief;
    }
    await page.waitForTimeout(5000);
  }
}

async function validateArcWithIsatools(page, bare, arcIdentifier) {
  const treeFiles = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main'])
    .split('\n')
    .filter(Boolean);
  expect(treeFiles).toContain('isa.investigation.xlsx');

  const invB64 = shBuf('git', ['-C', bare, 'show', 'main:isa.investigation.xlsx']).toString('base64');
  const assayPaths = treeFiles.filter((f) => /^assays\/[^/]+\/isa\.assay\.xlsx$/.test(f)).sort();
  const assays = assayPaths.map((p) => ({
    assayName: p.split('/')[1],
    xlsxB64: shBuf('git', ['-C', bare, 'show', `main:${p}`]).toString('base64'),
  }));

  const isaJson = await page.evaluate(async ({ invB64In, assaysIn, arcId }) => {
    const b64ToBytes = (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    };
    const invWb = await window.Xlsx.fromXlsxBytes(b64ToBytes(invB64In));
    const isa = window.arctrl.XlsxController.Investigation.fromFsWorkbook(invWb);
    const hasStudy = Array.from(isa.Studies || []).some((s) => s.Identifier === arcId);
    if (!hasStudy) {
      isa.AddStudy(window.arctrl.ArcStudy.init(arcId));
    }
    const assayIds = [];
    for (const item of assaysIn) {
      const awb = await window.Xlsx.fromXlsxBytes(b64ToBytes(item.xlsxB64));
      const assay = window.arctrl.XlsxController.Assay.fromFsWorkbook(awb);
      isa.AddAssay(assay);
      assayIds.push(assay.Identifier || item.assayName);
    }
    for (const aid of assayIds) {
      isa.RegisterAssay(arcId, aid);
    }
    const rawStr = window.arctrl.JsonController.Investigation.toISAJsonString(isa, void 0, true);
    return window.Elab2ArcEnrich.enrichIsaJson(JSON.parse(rawStr));
  }, { invB64In: invB64, assaysIn: assays, arcId: arcIdentifier });

  const jsonPath = path.join(tmp, `isa_${arcIdentifier}.json`);
  const asciiJson = JSON.stringify(isaJson, null, 2)
    .replace(/[^\x00-\x7F]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  fs.writeFileSync(jsonPath, asciiJson, 'utf8');

  const pyOut = execFileSync(
    ISA_PYTHON,
    [
      '-c',
      'import json, sys; from isatools import isajson; r = isajson.validate(open(sys.argv[1], encoding="utf-8"), log_level=None); print(json.dumps({"errors": len(r.get("errors", [])), "warnings": len(r.get("warnings", [])), "first_errors": r.get("errors", [])[:5]}))',
      jsonPath,
    ],
    { encoding: 'utf8' }
  ).trim();
  const validation = JSON.parse(pyOut);
  return {
    assaySpreadsheets: assays.length,
    ...validation,
  };
}

test.beforeAll(async () => {
  creds = await fetchDemoCredentialsInMemory();
  const elabBase = creds.elabURL.replace(/\/+$/, '');
  elabHost = new URL(elabBase).hostname;

  const discovered = await discoverElabEntries(elabBase, creds.elabtoken);
  experiments = discovered.experiments;
  items = discovered.items;
  if (process.env.OMLX_EXP_IDS === undefined) expect(experiments.length).toBeGreaterThan(0);
  if (process.env.OMLX_RES_IDS === undefined) expect(items.length).toBeGreaterThan(0);
  expect(experiments.length + items.length).toBeGreaterThan(0);

  omlxModels = await discoverOmlxModels();

  reportData.entriesDiscovered = { experiments, items };
  reportData.omlxModels = omlxModels;

  console.log(`[oMLX E2E] Discovered ${experiments.length} experiments (${experiments.map((e) => e.id).join(',')}) and ${items.length} resources (${items.map((i) => i.id).join(',')})`);
  console.log(`[oMLX E2E] Discovered oMLX model(s): ${omlxModels.join(', ')}`);

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-omlx-e2e-'));
  fs.mkdirSync(path.join(tmp, 'root'));

  const gitServer = spawn(PYTHON, [path.join(HERE, 'git_http_server.py'), '--root', path.join(tmp, 'root'), '--port', String(GIT_PORT)]);
  const appServer = spawn(PYTHON, [path.join(HERE, 'static_server.py'), '--root', APP_ROOT, '--port', String(APP_PORT)]);
  appServer.stdout.on('data', (chunk) => appServerLog.push(String(chunk)));
  servers.push(gitServer, appServer);
  await Promise.all([
    waitForLine(gitServer, 'git server ready'),
    waitForLine(appServer, 'static server ready'),
  ]);
});

function writeReportArtifacts() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  if (consoleLog.length > 0) {
    fs.writeFileSync(path.join(RESULTS_DIR, 'omlx-local-llm-console.log'), scrub(consoleLog.join('\n')));
  }
  const reportPath = path.join(RESULTS_DIR, 'omlx-local-llm-report.json');
  let merged = { ...reportData };
  if (fs.existsSync(reportPath) && reportData.runs.length === 0 && !reportData.lmstudioLocalTest && !reportData.tracingVerification) {
    return;
  }
  if (fs.existsSync(reportPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      if (reportData.runs.length === 0 && Array.isArray(prev.runs) && prev.runs.length > 0) {
        merged.runs = prev.runs;
      }
      if (!reportData.lmstudioLocalTest && prev.lmstudioLocalTest) {
        merged.lmstudioLocalTest = prev.lmstudioLocalTest;
      }
      if (!reportData.tracingVerification && prev.tracingVerification) {
        merged.tracingVerification = prev.tracingVerification;
      }
    } catch {}
  }
  fs.writeFileSync(reportPath, scrub(JSON.stringify(merged, null, 2)));
}

test.afterAll(() => {
  for (const s of servers) s.kill();
  writeReportArtifacts();
  if (tmp && fs.existsSync(tmp)) {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('UI local provider config: Custom API discovers live oMLX models with no cloud consent', async ({ page }) => {
  test.setTimeout(3 * 60 * 1000);
  const { forbiddenRequests } = await attachRoutes(page, { allowLocalhost1234ToOmlx: true });

  await page.goto(`${APP}#token`, { waitUntil: 'domcontentloaded' });
  await page.locator('#llmApiProvider').waitFor({ state: 'visible', timeout: 60000 });

  await page.locator('#llmApiProvider').selectOption('custom');
  await expect(page.locator('#llmConsentModal')).toBeHidden();
  await expect(page.locator('#llmConsentStatusRow')).toHaveClass(/d-none/);
  await expect(page.locator('#customEndpointContainer')).toBeVisible();

  await page.locator('#llmCustomEndpoint').fill(`${OMLX_BASE}/v1/chat/completions`);
  await page.locator('#llmCustomEndpoint').dispatchEvent('change');
  await page.locator('#refreshCustomModelsBtn').click();

  await page.waitForFunction(
    (expectedCount) => document.querySelectorAll('#llmCustomModelList option').length >= expectedCount,
    omlxModels.length,
    { timeout: 30000 }
  );

  const listedModels = await page.locator('#llmCustomModelList option').evaluateAll((opts) => opts.map((o) => o.value));
  for (const modelId of omlxModels) {
    expect(listedModels).toContain(modelId);
  }
  const chosenModel = await page.locator('#llmCustomModel').inputValue();
  expect(omlxModels).toContain(chosenModel);
  expect(await page.evaluate(() => window.localStorage.getItem('llmCustomModel'))).toBe(chosenModel);

  // Switching to lmstudio remains consent-free and opens LM Studio container
  await page.locator('#llmApiProvider').selectOption('lmstudio');
  await expect(page.locator('#llmConsentStatusRow')).toHaveClass(/d-none/);
  await expect(page.locator('#lmstudioContainer')).toBeVisible();

  expect(forbiddenRequests).toEqual([]);
});

test('oMLX local LLM E2E: convert all available eLabFTW entries, verify Git/sync/ISA-API, and verify incremental skip', async ({ browser }) => {
  test.setTimeout(30 * 60 * 1000);

  const expIds = experiments.map((e) => e.id);
  const resIds = items.map((i) => i.id);
  const allEntries = [...experiments, ...items];

  for (let idx = 0; idx < omlxModels.length; idx++) {
    const modelId = omlxModels[idx];
    const repoName = `omlx_m${idx}`;
    const { bare, arcUrl } = createFreshBareArc(repoName);

    const context = await browser.newContext();
    await context.addInitScript(({ endpoint, model }) => {
      try {
        window.localStorage.setItem('llm-refreshed', 'true');
        window.localStorage.setItem('llmApiProvider', 'custom');
        window.localStorage.setItem('llmCustomEndpoint', endpoint);
        window.localStorage.setItem('llmCustomModel', model);
      } catch {}
    }, { endpoint: `${OMLX_BASE}/v1/chat/completions`, model: modelId });

    const page = await context.newPage();
    try {
      const { llmCalls, forbiddenRequests } = await attachRoutes(page);
      const appRequestsBefore = appRequests().length;
      const url = buildConversionUrl({ expIds, resIds, repoName, arcUrl, llmDatamap: true, incremental: true });

      console.log(`[oMLX E2E] Starting full conversion (${allEntries.length} entries) with model=${modelId} -> ${repoName}`);
      await page.goto(url);
      const run1 = await waitForConversionDone(page);
      expect(run1.pbar).toMatch(/\bDone\b|All conversions complete/);
      const run1Result = await page.evaluate(() => window._lastConversionResult);
      console.log('[oMLX E2E] Run 1 result:', JSON.stringify(run1Result));

      // Security checks: no cloud LLM calls, no tokens in URL/cookies/server logs
      expect(forbiddenRequests).toEqual([]);
      expect(page.url()).not.toContain(creds.elabtoken);
      expect(page.url()).not.toContain(LOCAL_DATAHUB_TOKEN);
      const cookies = await page.evaluate(() => document.cookie);
      expect(cookies).not.toContain(creds.elabtoken);
      expect(cookies).not.toContain(LOCAL_DATAHUB_TOKEN);
      const sentHeaders = appRequests().slice(appRequestsBefore);
      expect(sentHeaders.some((r) => String(r.cookie || '').includes(creds.elabtoken) || String(r.cookie || '').includes(LOCAL_DATAHUB_TOKEN))).toBe(false);

      // Verify local oMLX/LM Studio LLM calls (allow 400 response_format probe that auto-falls back to 200)
      const chatCalls = llmCalls.filter((c) => c.url === `${OMLX_BASE}/v1/chat/completions`);
      expect(chatCalls.length).toBeGreaterThan(0);
      expect(chatCalls.some((c) => c.status === 200)).toBe(true);
      for (const c of chatCalls) {
        expect(c.model).toBe(modelId);
        expect([200, 400]).toContain(c.status);
      }

      // Per-entry Git + Sync + Artifact verification
      const tree1 = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n').filter(Boolean);
      expect(tree1).toContain('isa.investigation.xlsx');

      const trailer = (key, rev) => sh('git', ['-C', bare, 'log', '-1', `--format=%(trailers:key=${key},valueonly)`, rev]).trim();
      const entryReports = [];

      for (const entry of allEntries) {
        const found = findSyncRecordInRepo(bare, tree1, elabHost, entry.type, entry.id);
        expect(found, `sync.json missing for ${entry.type}-${entry.id}`).toBeTruthy();
        const { syncPath, record } = found;

        expect(record.schema).toBe('elab2arc-sync/2');
        expect(record.source).toMatchObject({ type: entry.type, id: entry.id });
        expect(record.llmRequested).toBe(true);
        expect(record.target).toMatch(/^assays\//);
        expect(record.entry).toBeTruthy();
        expect(record.isa?.sheets && Object.keys(record.isa.sheets).length).toBeGreaterThan(0);

        const entryCommit = sh('git', ['-C', bare, 'log', '-1', '--format=%H', 'main', '--', syncPath]);
        expect(trailer('eLabFTW-Entry', entryCommit)).toBe(`${entry.type}/${entry.id}`);
        expect(trailer('eLabFTW-Target', entryCommit)).toBe(record.target);
        expect(trailer('eLabFTW-Fingerprint', entryCommit)).toBe('');

        const targetFiles = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main', `${record.target}/`])
          .split('\n')
          .filter(Boolean);
        expect(targetFiles).toContain(`${record.target}/isa.assay.xlsx`);
        expect(targetFiles.some((f) => f.startsWith(`${record.target}/protocols/`) && f.endsWith('.md'))).toBe(true);
        expect(targetFiles).toContain(`${record.target}/dataset/README.elab2arc.md`);

        const llmJsonFile = targetFiles.find((f) => f.startsWith(`${record.target}/protocols/`) && f.endsWith('.elab2arc.json'));
        let llmSummary = { present: false, samplesCount: 0, protocolsCount: 0, paramsCount: 0 };
        if (llmJsonFile) {
          const parsed = JSON.parse(sh('git', ['-C', bare, 'show', `main:${llmJsonFile}`]));
          const samplesCount = Array.isArray(parsed.samples) ? parsed.samples.length : 0;
          const protocolsCount = Array.isArray(parsed.protocols) ? parsed.protocols.length : 0;
          const paramsCount = Array.isArray(parsed.protocols)
            ? parsed.protocols.reduce((acc, p) => acc + (Array.isArray(p.parameters) ? p.parameters.length : 0), 0)
            : 0;
          llmSummary = { present: true, samplesCount, protocolsCount, paramsCount };
        }

        const latestMetaPath = `${record.target}/elab2arc-metadata/latest.json`;
        let metaStatus = null;
        if (targetFiles.includes(latestMetaPath)) {
          const latestMeta = JSON.parse(sh('git', ['-C', bare, 'show', `main:${latestMetaPath}`]));
          metaStatus = {
            llmModel: latestMeta.llm?.model ?? null,
            status: latestMeta.results?.status ?? null,
          };
        }

        // Verify Resource #57 uploaded PDF is real binary PDF (items/<id>/uploads endpoint fix)
        if (entry.type === 'resource' && entry.id === 57) {
          const pdfRel = targetFiles.find((f) => f.startsWith(`${record.target}/dataset/`) && f.endsWith('.pdf'));
          expect(pdfRel).toBeTruthy();
          const pdfBytes = shBuf('git', ['-C', bare, 'show', `main:${pdfRel}`]);
          expect(pdfBytes.byteLength).toBe(952098);
          expect(pdfBytes.slice(0, 5).toString('latin1')).toBe('%PDF-');
        }

        // Verify Resource #58 empty body skips LLM cleanly with skipped_empty (not 'failed')
        if (entry.type === 'resource' && entry.id === 58) {
          expect(metaStatus?.status).toBe('skipped_empty');
        }

        entryReports.push({
          ...entry,
          target: record.target,
          isaSheets: Object.keys(record.isa.sheets).length,
          llmJson: llmSummary,
          metaStatus,
        });
      }

      // Run 2: Incremental sync check on exact same 11 entries -> 0 new commits & 0 extra LLM calls
      const headBeforeRerun = sh('git', ['-C', bare, 'rev-parse', 'main']);
      const llmCountBeforeRerun = llmCalls.length;
      await page.goto('about:blank');
      await page.goto(url);
      const run2 = await waitForConversionDone(page);
      expect(run2.pbar).toMatch(/\bDone\b|All conversions complete/);
      expect(sh('git', ['-C', bare, 'rev-parse', 'main'])).toBe(headBeforeRerun);
      expect(llmCalls.length).toBe(llmCountBeforeRerun);
      const lastRes = await page.evaluate(() => window._lastConversionResult);
      expect(lastRes.converted).toEqual([]);
      expect(lastRes.skippedUnchanged.length).toBe(allEntries.length);

      // Official ISA-API validation
      const isaValidation = await validateArcWithIsatools(page, bare, repoName);
      expect(isaValidation.errors, JSON.stringify(isaValidation.first_errors)).toBe(0);

      const nonEmptyReports = entryReports.filter((e) => e.bodyBytes > 0);
      const llmSuccessCount = nonEmptyReports.filter((e) => e.metaStatus?.status === 'success').length;
      console.log(`[oMLX E2E] Model ${modelId}: ${llmSuccessCount}/${nonEmptyReports.length} non-empty entries succeeded with LLM extraction, ${isaValidation.errors} ISA-API errors`);

      reportData.runs.push({
        model: modelId,
        repoName,
        totalEntries: allEntries.length,
        llmSuccessCount,
        nonEmptyCount: nonEmptyReports.length,
        llmCallsCount: chatCalls.length,
        llmCallDetails: chatCalls.map(({ model, status, durationMs, requestBytes }) => ({
          model,
          status,
          durationMs,
          requestBytes,
        })),
        incrementalSkipCount: lastRes.skippedUnchanged.length,
        isaValidation,
        entries: entryReports,
      });
      writeReportArtifacts();
    } finally {
      await context.close();
    }
  }
});

test('LM Studio local provider path E2E (routed to local oMLX model)', async ({ page }) => {
  test.setTimeout(5 * 60 * 1000);
  const repoName = 'lmstudio_local';
  const { bare, arcUrl } = createFreshBareArc(repoName);
  const modelId = omlxModels[0];
  const { llmCalls, forbiddenRequests } = await attachRoutes(page, { allowLocalhost1234ToOmlx: true });

  // Configure LM Studio provider via real UI (populates #lmstudioModel via /v1/models)
  await page.goto(`${APP}#token`, { waitUntil: 'domcontentloaded' });
  await page.locator('#llmApiProvider').waitFor({ state: 'visible', timeout: 60000 });
  await page.locator('#llmApiProvider').selectOption('lmstudio');

  await page.waitForFunction(
    (expected) => Array.from(document.querySelectorAll('#lmstudioModel option')).some((o) => o.value === expected),
    modelId,
    { timeout: 30000 }
  );
  await page.locator('#lmstudioModel').selectOption(modelId);
  expect(await page.evaluate(() => window.localStorage.getItem('lmstudioModel'))).toBe(modelId);

  // Convert Experiment 43 (Sequencing Run) via lmstudio local provider
  const url = buildConversionUrl({
    expIds: [43],
    resIds: [],
    repoName,
    arcUrl,
    llmDatamap: true,
    incremental: true,
  });
  await page.goto('about:blank');
  await page.goto(url);
  const done = await waitForConversionDone(page, 4 * 60 * 1000);
  expect(done.pbar).toMatch(/\bDone\b|All conversions complete/);
  expect(forbiddenRequests).toEqual([]);

  const lmCalls = llmCalls.filter((c) => c.url === 'http://localhost:1234/v1/chat/completions');
  expect(lmCalls.length).toBeGreaterThan(0);
  expect(lmCalls.every((c) => c.status === 200 && c.model === modelId)).toBe(true);

  const tree = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n').filter(Boolean);
  const found43 = findSyncRecordInRepo(bare, tree, elabHost, 'experiment', 43);
  expect(found43, 'sync.json missing for experiment-43').toBeTruthy();
  const { record } = found43;
  expect(tree).toContain(`${record.target}/isa.assay.xlsx`);
  expect(tree.some((f) => f.startsWith(`${record.target}/protocols/`) && f.endsWith('.elab2arc.json'))).toBe(true);

  const latestMetaPath = `${record.target}/elab2arc-metadata/latest.json`;
  expect(tree).toContain(latestMetaPath);
  const latestMeta = JSON.parse(sh('git', ['-C', bare, 'show', `main:${latestMetaPath}`]));
  expect(latestMeta.llm?.model).toBe(modelId);
  expect(latestMeta.results?.status).toBe('success');

  reportData.lmstudioLocalTest = {
    model: modelId,
    entryId: 43,
    calls: lmCalls.map(({ url: callUrl, model, status, durationMs }) => ({ url: callUrl, model, status, durationMs })),
    target: record.target,
  };
  writeReportArtifacts();
});

test('Change tracing E2E: Check for changes, incremental re-sync, ISA Excel cell Diff vs. HEAD + Save, and JSON Diff vs. HEAD', async ({ browser }) => {
  test.setTimeout(15 * 60 * 1000);
  const repoName = 'omlx_trace';
  const { bare, arcUrl } = createFreshBareArc(repoName);
  const modelId = omlxModels[0];
  const entryOverrides = new Map();

  const context = await browser.newContext();
  await context.addInitScript(({ endpoint, model }) => {
    try {
      window.localStorage.setItem('llm-refreshed', 'true');
      window.localStorage.setItem('llmApiProvider', 'custom');
      window.localStorage.setItem('llmCustomEndpoint', endpoint);
      window.localStorage.setItem('llmCustomModel', model);
    } catch {}
  }, { endpoint: `${OMLX_BASE}/v1/chat/completions`, model: modelId });

  const page = await context.newPage();
  try {
    const { llmCalls, forbiddenRequests } = await attachRoutes(page, { entryOverrides });

    // 1. Initial conversion of Experiments [41, 42, 43] with live oMLX
    const batchUrl = buildConversionUrl({
      expIds: [41, 42, 43],
      resIds: [],
      repoName,
      arcUrl,
      llmDatamap: true,
      incremental: true,
    });
    await page.goto(batchUrl);
    const run1 = await waitForConversionDone(page);
    expect(run1.pbar).toMatch(/\bDone\b|All conversions complete/);
    const res1 = await page.evaluate(() => window._lastConversionResult);
    expect(res1.converted).toEqual(['experiment 41', 'experiment 42', 'experiment 43']);

    const treeTrace = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n').filter(Boolean);
    const foundTrace43 = findSyncRecordInRepo(bare, treeTrace, elabHost, 'experiment', 43);
    expect(foundTrace43, 'sync.json missing for experiment-43 in trace repo').toBeTruthy();
    const syncRel43 = foundTrace43.syncPath;
    const record43v1 = foundTrace43.record;

    // 2. Apply mutable route overlay on Experiment #43 (title + body parameter value) while #41 & #42 stay untouched
    entryOverrides.set('experiments/43', (orig) => ({
      ...orig,
      title: `${orig.title} (Retest)`,
      body: `${String(orig.body || '').replace('200 pM', '350 pM')}<p><strong>Loading update:</strong> 350 pM re-run.</p>`,
      modified_at: '2026-12-01 18:00:00',
    }));

    // 3. UI "Check for changes" on the ARCs tab (close statusModal first if shown)
    await page.evaluate(() => {
      const el = document.getElementById('statusModal');
      if (el) window.bootstrap?.Modal.getInstance(el)?.hide();
    });
    await expect(page.locator('#statusModal')).toBeHidden({ timeout: 30000 });
    await page.locator('#arcBtn').click();
    const syncBtn = page.locator('#syncCheckBtn');
    if (!(await syncBtn.isVisible())) {
      const toggle = page.locator('#arcToolsDropdownBtn');
      await expect(toggle).toBeEnabled({ timeout: 30000 });
      await toggle.click();
    }
    await syncBtn.click({ timeout: 30000 });
    await expect(page.locator('#syncCheckTable')).toBeVisible({ timeout: 120000 });
    const statusRows = await page.locator('#syncCheckTable tbody tr').evaluateAll((trs) =>
      trs.map((tr) => [tr.cells[0].innerText.trim(), tr.dataset.syncStatus, tr.cells[2].innerText.trim()])
    );
    const statusMap = Object.fromEntries(statusRows.map(([k, st]) => [k, st]));
    expect(statusMap).toMatchObject({
      'experiment 41': 'unchanged',
      'experiment 42': 'unchanged',
      'experiment 43': 'changed',
    });
    const changedText43 = statusRows.find(([k]) => k === 'experiment 43')[2];
    expect(changedText43).toContain('title');
    expect(changedText43).toContain('body');

    await expect(page.locator('#syncCheckSelectBtn')).toBeEnabled();
    await page.locator('#syncCheckSelectBtn').click();
    await expect(page.locator('#elabExperimentid')).toHaveValue('43');

    // 4. Incremental re-sync of [41, 42, 43] -> converts ONLY #43, skips #41 & #42
    const llmCountBeforeResync = llmCalls.length;
    await page.goto('about:blank');
    await page.goto(batchUrl);
    const run2 = await waitForConversionDone(page);
    expect(run2.pbar).toMatch(/\bDone\b|All conversions complete/);
    const res2 = await page.evaluate(() => window._lastConversionResult);
    expect(res2.converted).toEqual(['experiment 43']);
    expect(res2.skippedUnchanged).toEqual(['experiment 41', 'experiment 42']);
    expect(llmCalls.length).toBeGreaterThan(llmCountBeforeResync);

    const treeTrace2 = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n').filter(Boolean);
    const foundTrace43v2 = findSyncRecordInRepo(bare, treeTrace2, elabHost, 'experiment', 43);
    expect(foundTrace43v2, 'updated sync.json missing for experiment-43').toBeTruthy();
    const syncRel43v2 = foundTrace43v2.syncPath;
    const record43v2 = foundTrace43v2.record;
    expect(record43v2.target).toContain('Retest');
    const isaBetweenVersions = await page.evaluate(
      ({ prevIsa, nextIsa }) => window.Elab2ArcSync.diffIsa(prevIsa, nextIsa),
      { prevIsa: record43v1.isa, nextIsa: record43v2.isa }
    );
    expect(isaBetweenVersions.changed).toBe(true);

    // 5. File Explorer ISA Excel cell edit -> Diff vs. HEAD -> Save ISA File -> Diff vs. HEAD still tracks saved cell
    await page.evaluate(() => {
      const el = document.getElementById('statusModal');
      if (el) window.bootstrap?.Modal.getInstance(el)?.hide();
    });
    await expect(page.locator('#statusModal')).toBeHidden({ timeout: 30000 });
    await page.evaluate((p) => {
      window.refreshTree('.');
      window.bootstrap.Modal.getOrCreateInstance(document.getElementById('folderModal')).show();
      window.showFilePreview(p);
    }, `./${repoName}/${record43v2.target}/isa.assay.xlsx`);

    await page.locator('#preview-content #excel-table-editable').waitFor({ state: 'visible', timeout: 60000 });
    const secondSheetTab = page.locator('#preview-content .sheet-tab[data-sheet-index="1"]');
    if ((await secondSheetTab.count()) > 0) {
      await secondSheetTab.click();
    }
    const targetCell = page.locator('#preview-content #excel-table-editable td[data-row="2"][data-col="2"]');
    await targetCell.waitFor({ state: 'visible', timeout: 30000 });
    await targetCell.evaluate((td) => {
      td.textContent = 'TRACED_CELL_VALUE_999';
      td.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      if (typeof window.handleCellEdit === 'function') {
        window.handleCellEdit(td, 2, 2);
      }
    });

    const diffPanel = page.locator('#preview-content #head-diff-panel');
    await page.locator('#preview-content button:has-text("Diff vs. HEAD")').click({ timeout: 30000 });
    await expect(diffPanel).toBeVisible({ timeout: 30000 });
    await expect(diffPanel).not.toContainText('Comparing with last committed version', { timeout: 30000 });
    const unsavedExcelDiff = await diffPanel.innerText();
    expect(unsavedExcelDiff).toContain('TRACED_CELL_VALUE_999');
    expect(unsavedExcelDiff).toContain('cell(s)');

    await page.locator('#preview-content button:has-text("Save ISA")').click({ timeout: 30000 });
    await expect(diffPanel).toBeHidden({ timeout: 30000 });
    await page.locator('#preview-content #excel-table-editable td[data-row="2"][data-col="2"]').waitFor({ state: 'visible', timeout: 30000 });
    await page.locator('#preview-content button:has-text("Diff vs. HEAD")').click({ timeout: 30000 });
    await expect(diffPanel).toBeVisible({ timeout: 30000 });
    await expect(diffPanel).not.toContainText('Comparing with last committed version', { timeout: 30000 });
    const savedExcelDiff = await diffPanel.innerText();
    expect(savedExcelDiff).toContain('TRACED_CELL_VALUE_999');
    expect(savedExcelDiff).toContain('cell(s)');

    // 6. Immediately open sync JSON in File Explorer -> edit field -> Diff vs. HEAD diffs the JSON (not stale Excel!)
    await page.evaluate((p) => window.showFilePreview(p), `./${repoName}/${syncRel43v2}`);
    const textEditor = page.locator('#preview-content #text-editor');
    const rawJsonTab = page.locator('#preview-content button:has-text("Raw JSON")');
    if ((await rawJsonTab.count()) > 0 && await rawJsonTab.first().isVisible() && !(await textEditor.isVisible())) {
      await rawJsonTab.first().click({ timeout: 30000 });
    }
    await textEditor.waitFor({ state: 'visible', timeout: 30000 });
    await textEditor.evaluate((ta) => {
      const next = ta.value.includes('"tool": "elab2ARC"')
        ? ta.value.replace('"tool": "elab2ARC"', '"tool": "elab2ARC-traced"')
        : ta.value.replace(/"tool":\s*"[^"]*"/, '"tool": "elab2ARC-traced"');
      ta.value = next;
    });
    await page.locator('#preview-content button:has-text("Diff vs. HEAD")').click({ timeout: 30000 });
    await expect(diffPanel).toBeVisible({ timeout: 30000 });
    await expect(diffPanel).not.toContainText('Comparing with last committed version', { timeout: 30000 });
    const jsonDiffText = await diffPanel.innerText();
    expect(jsonDiffText).toContain('tool');
    expect(jsonDiffText).toContain('elab2ARC-traced');
    expect(jsonDiffText).not.toContain('TRACED_CELL_VALUE_999');

    expect(forbiddenRequests).toEqual([]);
    reportData.tracingVerification = {
      model: modelId,
      initialConverted: res1.converted,
      syncCheckStatuses: statusMap,
      changedFieldsDetected: changedText43,
      resyncConverted: res2.converted,
      resyncSkipped: res2.skippedUnchanged,
      isaDiffSummaryBetweenRevs: isaBetweenVersions.summary,
      excelUnsavedDiffMatched: unsavedExcelDiff.includes('TRACED_CELL_VALUE_999'),
      excelSavedDiffMatched: savedExcelDiff.includes('TRACED_CELL_VALUE_999'),
      jsonDiffMatched: jsonDiffText.includes('elab2ARC-traced') && !jsonDiffText.includes('TRACED_CELL_VALUE_999'),
    };
    writeReportArtifacts();
  } finally {
    await context.close();
  }
});
