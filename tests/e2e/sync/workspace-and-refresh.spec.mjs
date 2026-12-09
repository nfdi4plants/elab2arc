// Hermetic Phase 0+1 Chromium E2E test verifying:
// 1. Real GitLab HEAD-SHA probing on an empty 0-commit bare repo (0 clones, 0 eLab fetches)
// 2. Mixed ARC (existing + new entries) via isolated ArcWorkspaceManager Volume & full arcRecords inventory
// 3. Live eLabFTW table refresh (adding new Exp 99 + editing Exp 10) updating inline badges & incremental queue
// 4. Remote HEAD advancing on server detected via GitDatahubService.verifyLocalMatchesRemoteHead
// 5. Target-scoped directory cleanup preserving sibling ARCs in memfs
import { test, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..', '..', '..');
const _syncReq = require(path.join(APP_ROOT, 'js', 'modules', 'sync-state-20261130.js'));
const Sync = _syncReq && _syncReq.buildRecord ? _syncReq : globalThis.Elab2ArcSync;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const filePath = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache'
        });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

function startMutableElabServer(initialExperiments) {
  const state = {
    experiments: initialExperiments.map((e) => ({ ...e })),
    entryFetches: []
  };
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      const u = new URL(req.url, 'http://127.0.0.1');
      res.setHeader('Content-Type', 'application/json');
      if (u.pathname.endsWith('/users')) {
        res.writeHead(200);
        res.end(JSON.stringify([{ userid: 1, fullname: 'Alice', email: 'alice@example.org' }]));
        return;
      }
      const expMatch = u.pathname.match(/\/experiments\/(\d+)$/);
      if (expMatch) {
        const id = Number(expMatch[1]);
        state.entryFetches.push(`experiment:${id}`);
        const found = state.experiments.find((e) => e.id === id);
        res.writeHead(found ? 200 : 404);
        res.end(JSON.stringify(found || { code: 404, message: 'not found' }));
        return;
      }
      if (u.pathname.includes('/experiments')) {
        res.writeHead(200);
        res.end(JSON.stringify(state.experiments));
        return;
      }
      if (u.pathname.includes('/items')) {
        res.writeHead(200);
        res.end(JSON.stringify([]));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ code: 404 }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port, state }));
  });
}

async function startGitHttpServer(rootDir) {
  const port = await freePort();
  const proc = spawn('python3', [path.join(HERE, 'git_http_server.py'), '--root', rootDir, '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('git_http_server timed out')), 10000);
    proc.stdout.on('data', (chunk) => {
      if (String(chunk).includes('ready') || String(chunk).includes(String(port))) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`git_http_server exited early (${code})`));
    });
  });
  return { proc, port };
}

function gitRun(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Sync Tester',
      GIT_AUTHOR_EMAIL: 'sync@example.test',
      GIT_COMMITTER_NAME: 'Sync Tester',
      GIT_COMMITTER_EMAIL: 'sync@example.test'
    }
  }).trim();
}

test('Hermetic Phase 0+1 E2E: empty ARC 0-clone fast path, mixed ARC full inventory, live eLab refresh, remote HEAD move, and sibling ARC preservation', async ({ page }) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-e2e-phase1-'));
  const reposRoot = path.join(tmpDir, 'repos');
  fs.mkdirSync(reposRoot, { recursive: true });

  const staticSrv = await startStaticServer(APP_ROOT);
  const elabInit = [
    { id: 10, title: 'Exp 10 PCR', date: '2026-12-01', modified_at: '2026-12-01 10:00:00', fullname: 'Alice', body: '<p>Protocol 10</p>', uploads: [] },
    { id: 20, title: 'Exp 20 Gel', date: '2026-12-01', modified_at: '2026-12-01 10:00:00', fullname: 'Alice', body: '<p>Protocol 20</p>', uploads: [] },
    { id: 30, title: 'Exp 30 New', date: '2026-12-09', modified_at: '2026-12-09 09:00:00', fullname: 'Alice', body: '<p>Protocol 30</p>', uploads: [] }
  ];
  const elabSrv = await startMutableElabServer(elabInit);
  const elabInstance = `http://127.0.0.1:${elabSrv.port}/api/v2/`;

  // 1. Create a brand-new 0-commit bare repo: empty-arc.git
  gitRun(reposRoot, ['init', '--bare', '-b', 'main', 'empty-arc.git']);

  // 2. Create a populated bare repo: mixed-arc.git containing sync.json for Exp 10 & Exp 20
  gitRun(reposRoot, ['init', '--bare', '-b', 'main', 'mixed-arc.git']);
  const workDir = path.join(tmpDir, 'work-mixed');
  fs.mkdirSync(workDir, { recursive: true });
  gitRun(workDir, ['init', '-b', 'main']);
  gitRun(workDir, ['remote', 'add', 'origin', path.join(reposRoot, 'mixed-arc.git')]);
  fs.mkdirSync(path.join(workDir, 'assays', 'Exp_10_PCR'), { recursive: true });
  fs.mkdirSync(path.join(workDir, 'assays', 'Exp_20_Gel'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'assays', 'Exp_10_PCR', 'README.md'), '# Exp 10');
  fs.writeFileSync(path.join(workDir, 'assays', 'Exp_20_Gel', 'README.md'), '# Exp 20');
  const rec10 = Sync.buildRecord({
    instance: elabInstance,
    entryType: 'experiment',
    entry: { ...elabInit[0], owner_email: 'alice@example.org' },
    targetPath: 'assays/Exp_10_PCR',
    llm: false,
    llmRequested: false
  });
  const rec20 = Sync.buildRecord({
    instance: elabInstance,
    entryType: 'experiment',
    entry: { ...elabInit[1], owner_email: 'alice@example.org' },
    targetPath: 'assays/Exp_20_Gel',
    llm: false,
    llmRequested: false
  });
  await Sync.writeRecord(fs, workDir + '/', rec10);
  await Sync.writeRecord(fs, workDir + '/', rec20);
  gitRun(workDir, ['add', '.']);
  gitRun(workDir, ['commit', '-m', 'Initial mixed ARC with Exp 10 and 20']);
  gitRun(workDir, ['push', 'origin', 'main']);

  const gitSrv = await startGitHttpServer(reposRoot);
  const gitBase = `http://127.0.0.1:${gitSrv.port}`;
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  try {
    // Configure localStorage before page scripts run so app points directly to local mock servers
    await page.addInitScript(({ gitBaseUrl, elabUrl }) => {
      localStorage.setItem('datahubURL', gitBaseUrl);
      localStorage.setItem('datahubAPISuffix', '/api/v4');
      localStorage.setItem('instance', elabUrl);
      localStorage.setItem('elab2arc_enable_llm_table', 'false');
      // Cache direct access for local mock GitLab so isomorphic-git talks directly to 127.0.0.1
      const cacheKey = 'gitDirect_' + gitBaseUrl.replace(/[^a-zA-Z0-9]/g, '_');
      localStorage.setItem(cacheKey, 'direct');
    }, { gitBaseUrl: gitBase, elabUrl: elabInstance });

    await page.goto(`http://127.0.0.1:${staticSrv.port}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(
      window.Elab2ArcWorkspace &&
      window.Elab2ArcGitService &&
      window.Elab2ArcStore &&
      window.Elab2ArcSelection &&
      typeof window.fillElabTable === 'function' &&
      typeof window.checkArcForChanges === 'function'
    ), { timeout: 20000 });

    // Set mock tokens via TokenStore & DOM inputs, then load #elabTable via real fillElabTable()
    await page.evaluate(async ({ elabUrl }) => {
      window.TokenStore.set('elabtoken', 'mock-elab-token');
      window.TokenStore.set('datahubtoken', 'mock-git-token');
      document.getElementById('elabToken').value = 'mock-elab-token';
      document.getElementById('datahubToken').value = 'mock-git-token';
      const urlInput = document.getElementById('elabURLInput');
      if (urlInput) urlInput.value = elabUrl;
      await window.fillElabTable();
      // Select Exp 10 (existing in mixed-arc) and Exp 30 (new)
      window.Elab2ArcSelection.defaultStore.set({ elabExperimentid: [10, 30], elabResourceid: [] });
    }, { elabUrl: elabInstance });

    // --- 1. Empty 0-commit ARC fast path ---
    const emptyUrl = `${gitBase}/empty-arc.git`;
    elabSrv.state.entryFetches.length = 0;
    const emptyCheck = await page.evaluate(async (url) => {
      window.Elab2ArcStore.getState().setArcTarget({ name: 'empty-arc', gitUrl: url, targetPath: 'empty-arc/assays' });
      await window.checkArcForChanges({ silent: true, forceRefresh: true });
      const sum = window.Elab2ArcStore.getState().getSelectedSyncSummary();
      const cache = window.Elab2ArcStore.getState().getArcSyncCache();
      const badge10 = document.querySelector('.elab-inline-sync-slot[data-sync-key="experiment:10"]')?.textContent?.trim();
      const radioHidden = document.getElementById('alreadyConvertedRadioGroup')?.classList.contains('d-none');
      return { headOid: cache?.headOid, provenNone: sum.provenNoneInArc, radioHidden, badge10 };
    }, emptyUrl);

    expect(emptyCheck.headOid).toBe('EMPTY_REPO');
    expect(emptyCheck.provenNone).toBe(true);
    expect(emptyCheck.radioHidden).toBe(true);
    expect(emptyCheck.badge10).toBe('New');
    expect(elabSrv.state.entryFetches).toEqual([]); // 0 eLabFTW entry GETs for empty repo!

    // --- 2. Mixed ARC: full arcRecords inventory + skipFetchForNew ---
    const mixedUrl = `${gitBase}/mixed-arc.git`;
    elabSrv.state.entryFetches.length = 0;
    const mixedCheck = await page.evaluate(async (url) => {
      window.Elab2ArcStore.getState().setArcTarget({ name: 'mixed-arc', gitUrl: url, targetPath: 'mixed-arc/assays' });
      await window.checkArcForChanges({ silent: true, forceRefresh: true });
      const sum = window.Elab2ArcStore.getState().getSelectedSyncSummary();
      const badge = (id) => document.querySelector(`.elab-inline-sync-slot[data-sync-key="experiment:${id}"]`)?.textContent?.trim();
      return {
        unchangedCount: sum.unchangedCount,
        newCount: sum.newCount,
        showRadio: sum.showRadio,
        badge10: badge(10),
        badge20Unselected: badge(20),
        badge30New: badge(30),
        cachedInWorkspaceMgr: window.Elab2ArcWorkspace.defaultManager.has(window.Elab2ArcStore.getState().arc.key)
      };
    }, mixedUrl);

    expect(mixedCheck.unchangedCount).toBe(1);
    expect(mixedCheck.newCount).toBe(1);
    expect(mixedCheck.showRadio).toBe(true);
    expect(mixedCheck.badge10).toBe('Synced');
    expect(mixedCheck.badge20Unselected).toBe('Synced'); // Unselected existing row colored via full arcRecords!
    expect(mixedCheck.badge30New).toBe('New');
    expect(mixedCheck.cachedInWorkspaceMgr).toBe(true);
    // Crucial efficiency invariant: Exp 30 was NOT fetched over HTTP because it's absent from arcRecords!
    expect(elabSrv.state.entryFetches).toEqual(['experiment:10']);

    // --- 3. Live eLabFTW mutations (add Exp 99 + edit Exp 10) refresh badges & incremental queue ---
    elabSrv.state.experiments[0].modified_at = '2026-12-09 12:00:00';
    elabSrv.state.experiments.push({
      id: 99,
      title: 'Exp 99 Fresh',
      date: '2026-12-09',
      modified_at: '2026-12-09 12:01:00',
      fullname: 'Alice',
      body: '<p>Brand new</p>',
      uploads: []
    });

    const afterElabRefresh = await page.evaluate(async () => {
      await window.fillElabTable();
      const badge = (id) => document.querySelector(`.elab-inline-sync-slot[data-sync-key="experiment:${id}"]`)?.textContent?.trim();
      return {
        badge10: badge(10),
        badge99: badge(99),
        missing: window.Elab2ArcStore.getState().getMissingSelectedEntries().map((m) => m.key)
      };
    });
    expect(afterElabRefresh.badge10).toBe('Modified');
    expect(afterElabRefresh.badge99).toBe('New');
    expect(afterElabRefresh.missing).toEqual(['experiment:10']);

    // --- 4. Remote HEAD advances on bare repo -> detected via verifyLocalMatchesRemoteHead & preserves sibling ARC ---
    const beforeHead = gitRun(workDir, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(workDir, 'README.md'), 'remote update v2');
    gitRun(workDir, ['add', 'README.md']);
    gitRun(workDir, ['commit', '-m', 'Remote update']);
    gitRun(workDir, ['push', 'origin', 'main']);
    const afterHead = gitRun(workDir, ['rev-parse', 'HEAD']);
    expect(afterHead).not.toBe(beforeHead);

    const headAndSibling = await page.evaluate(async ({ url, expectedNewHead }) => {
      const mfs = window.FS.fs;
      // Plant a sibling ARC directory in global memfs to verify cleanDirectory NEVER wipes it
      mfs.mkdirSync('./sibling-arc/assays', { recursive: true });
      mfs.writeFileSync('./sibling-arc/assays/keep.txt', 'preserved');

      const cachedVol = window.Elab2ArcWorkspace.defaultManager.getCached(window.Elab2ArcStore.getState().arc.key)?.vol;
      const check = await window.Elab2ArcGitService.verifyLocalMatchesRemoteHead({
        fs: cachedVol,
        git: window.git,
        dir: 'mixed-arc',
        gitUrl: url,
        accessToken: 'mock-git-token',
        apiBase: window.getDatahubAPIURL(),
        isGitHub: false,
        fetchFn: (u, init) => fetch(u, init)
      });

      // Now run explicit checkArcForChanges on mixed-arc (clones into global memfs)
      await window.checkArcForChanges({ silent: true, forceRefresh: true });
      const newCachedHead = window.Elab2ArcStore.getState().getArcSyncCache()?.headOid;
      const siblingSurvived = mfs.existsSync('./sibling-arc/assays/keep.txt');
      return {
        detectedBehind: check.behind,
        probedHead: check.probe?.headOid,
        newCachedHead,
        expectedNewHead,
        siblingSurvived
      };
    }, { url: mixedUrl, expectedNewHead: afterHead });

    expect(headAndSibling.detectedBehind).toBe(true);
    expect(headAndSibling.probedHead).toBe(afterHead);
    expect(headAndSibling.newCachedHead).toBe(afterHead);
    expect(headAndSibling.siblingSurvived).toBe(true);
    expect(pageErrors).toEqual([]);
  } finally {
    gitSrv.proc.kill('SIGTERM');
    await new Promise((r) => staticSrv.server.close(r));
    await new Promise((r) => elabSrv.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
