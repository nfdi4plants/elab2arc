// Hermetic end-to-end test of incremental sync in the real app (index.html served locally):
//   * eLabFTW is mocked with Playwright routes (an in-memory notebook the test edits),
//   * the ARC lives in a local bare git repo served by git_http_server.py (smart HTTP),
//   * every other non-CDN request is aborted, so nothing is written anywhere else.
// Run: cd tests/e2e && npx playwright test sync/incremental-sync.spec.mjs
import { test, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..', '..', '..');
const PYTHON = process.env.PYTHON || '/opt/homebrew/bin/python3.13';
const APP_PORT = Number(process.env.SYNC_E2E_APP_PORT || 8775);
const GIT_PORT = Number(process.env.SYNC_E2E_GIT_PORT || 8776);
const APP = `http://127.0.0.1:${APP_PORT}/index.html`;
const GIT = `http://127.0.0.1:${GIT_PORT}`;
const ELAB = 'https://elab.mock.test/api/v2/';
const ELAB_TOKEN = '1-' + 'ab'.repeat(32);
const DATAHUB_TOKEN = 'synctest_token_0123456789';
// A project name with a quote and markup in it: the ARC list must show it as
// text, and its buttons must not carry it inside a JavaScript string.
const EXTRA_PROJECT = `a'b"<i>c`;
const CDN_HOSTS = new Set(['cdn.jsdelivr.net', 'unpkg.com', 'nfdi4plants.github.io']);

const servers = [];
let tmp, bare;
const blocked = new Set();
// What the app's own web server saw: one JSON line per request (path, Referer, Cookie).
const appServerLog = [];

// ------------------------------------------------------------------ mocked notebook
const USERS = [{ userid: 1, fullname: 'Jane Doe', firstname: 'Jane', lastname: 'Doe', email: 'jane@example.test', orcid: null }];
const notebook = new Map();
const makeEntry = (id, title, body) => ({
  id, elabid: `20261130-${id}`, title, body, body_html: body, metadata: null,
  fullname: 'Jane Doe', firstname: 'Jane', lastname: 'Doe', orcid: null, team_name: 'Sync Lab',
  userid: 1, date: '2026-11-30', created_at: '2026-11-30 09:00:00', modified_at: '2026-11-30 09:00:00',
  uploads: [], tags: null, tags_decoded: [], category_title: null, status_title: null, type: 'experiments',
  page: 'experiments', sharelink: `https://elab.mock.test/experiments.php?mode=view&id=${id}`
});

function elabResponse(apiPath) {
  const [pathOnly] = apiPath.split('?');
  const segments = pathOnly.split('/').filter(Boolean);
  if (segments[0] === 'users') return [200, USERS];
  if (segments[0] === 'experiments' && segments.length === 1) return [200, [...notebook.values()]];
  if (segments[0] === 'experiments' && segments.length === 2) {
    const entry = notebook.get(Number(segments[1]));
    return entry ? [200, entry] : [404, { code: 404, message: 'Not Found', description: 'Nothing to show with this id' }];
  }
  if (segments[0] === 'items' && segments.length === 2) return [404, { code: 404, message: 'Not Found' }];
  return [200, []];
}

function sh(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
}

function waitForLine(child, text) {
  return new Promise((resolve, reject) => {
    let out = '';
    const onData = chunk => { out += chunk; if (out.includes(text)) resolve(); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', code => reject(new Error(`server exited (${code}): ${out}`)));
  });
}

test.beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-sync-e2e-'));
  fs.mkdirSync(path.join(tmp, 'root'));
  bare = path.join(tmp, 'root', 'syncarc.git');
  sh('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  sh('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
  const seed = path.join(tmp, 'seed');
  sh('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), '# syncarc\n');
  for (const dir of ['assays', 'studies', 'workflows', 'runs']) {
    fs.mkdirSync(path.join(seed, dir));
    fs.writeFileSync(path.join(seed, dir, '.gitkeep'), '');
  }
  sh('git', ['add', '-A'], seed);
  sh('git', ['-c', 'user.name=seed', '-c', 'user.email=s@s', 'commit', '-qm', 'Initial ARC'], seed);
  sh('git', ['push', '-q', bare, 'main'], seed);

  const gitServer = spawn(PYTHON, [path.join(HERE, 'git_http_server.py'), '--root', path.join(tmp, 'root'), '--port', String(GIT_PORT), '--extra-project', EXTRA_PROJECT]);
  // The app is served by static_server.py, which logs the path, the Referer and the
  // Cookie header of every request: that is how the test proves that no token ever
  // reaches the app's own web host.
  const appServer = spawn(PYTHON, [path.join(HERE, 'static_server.py'), '--root', APP_ROOT, '--port', String(APP_PORT)]);
  appServer.stdout.on('data', chunk => appServerLog.push(String(chunk)));
  servers.push(gitServer, appServer);
  await Promise.all([waitForLine(gitServer, 'git server ready'), waitForLine(appServer, 'static server ready')]);

  notebook.set(101, makeEntry(101, 'Growth curve A', '<p>Inoculate 5 mL LB, 37 °C, 200 rpm.</p>'));
  notebook.set(102, makeEntry(102, 'Plasmid prep B', '<p>Miniprep with kit, elute in 50 µL.</p>'));
  notebook.set(103, makeEntry(103, 'Western blot C', '<p>Transfer 1 h at 100 V.</p>'));
});

test.afterAll(() => {
  for (const s of servers) s.kill();
  fs.mkdirSync(path.join(HERE, '..', 'test-results'), { recursive: true });
  fs.writeFileSync(path.join(HERE, '..', 'test-results', 'sync-e2e-console.log'), consoleLog.join('\n'));
  if (blocked.size) console.log('Aborted (non-local, non-CDN) requests:', [...blocked]);
});

const consoleLog = [];
// Bootstrap ignores hide() while the modal's open transition is still running, so a Cancel
// click during the fade-in is silently lost. Click only once the modal is fully shown.
async function cancelConfirmModal(page) {
  await page.waitForFunction(() => {
    const el = document.getElementById('confirmConvertModal');
    const instance = window.bootstrap?.Modal.getInstance(el);
    return el.classList.contains('show') && instance && !instance._isTransitioning;
  }, null, { timeout: 60000 });
  await page.locator('#confirmConvertModal').getByRole('button', { name: 'Cancel' }).click();
}

// The same for the "this link wants another Git host" dialog.
async function answerDatahubHostModal(page, accept) {
  await page.waitForFunction(() => {
    const el = document.getElementById('datahubHostConfirmModal');
    const instance = window.bootstrap?.Modal.getInstance(el);
    return el.classList.contains('show') && instance && !instance._isTransitioning;
  }, null, { timeout: 60000 });
  await page.locator(accept ? '#datahubHostAcceptBtn' : '#datahubHostDeclineBtn').click();
}

async function preparePage(page) {
  page.on('dialog', dialog => dialog.dismiss());
  page.on('console', msg => consoleLog.push(`[${msg.type()}] ${msg.text()}`));
  page.on('pageerror', err => consoleLog.push(`[pageerror] ${err.stack || err}`));
  // The app asks the user to confirm a Git host that a one-click link wants to use,
  // before it stores that host and sends the DataHUB token there. The tests drive the
  // local git server, so the host is saved here up front: the link then names the
  // host that is already saved and no confirmation dialog appears (the MCP driver
  // does the same in its init script).
  await page.addInitScript(({ url, suffix }) => {
    try {
      window.localStorage.setItem('datahubURL', url);
      window.localStorage.setItem('datahubAPISuffix', suffix);
    } catch (error) {
      // about:blank and other opaque origins have no storage: nothing to seed there.
    }
  }, { url: GIT, suffix: '/api/v4' });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const href = url.href;
    // Direct call to the mock host, or the same call wrapped by a CORS proxy: the production
    // proxies, or the app's local-dev proxy path (http://127.0.0.1:<port>/_corsproxy/https://...).
    const viaProxy = url.pathname.includes('/https://elab.mock.test/');
    const elabIndex = (url.hostname === 'elab.mock.test' || viaProxy) ? href.indexOf(ELAB) : -1;
    if (elabIndex !== -1) {
      const [status, body] = elabResponse(href.slice(elabIndex + ELAB.length));
      return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body),
        headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    if (url.hostname === '127.0.0.1') return route.continue();
    if (CDN_HOSTS.has(url.hostname) && route.request().method() === 'GET') return route.continue();
    blocked.add(`${route.request().method()} ${url.origin}${url.pathname}`);
    return route.abort();
  });
}

function conversionUrl(ids, { incremental = true, auto = true, targetPath = 'syncarc/assays', arcUrl = `${GIT}/syncarc.git` } = {}) { // incremental: the new switch
  const q = [
    `elabid=${ids.join(',')}`,
    `elabtoken=${ELAB_TOKEN}`,
    `datahubtoken=${DATAHUB_TOKEN}`,
    `elabURL=${ELAB}`,
    `targetPath=${encodeURIComponent(targetPath)}`,
    `arcURL=${encodeURIComponent(arcUrl)}`,
    `datahubURL=${encodeURIComponent(GIT)}`,
    `datahubAPISuffix=${encodeURIComponent('/api/v4')}`,
    `incrementalSync=${incremental}`
  ];
  q.push(auto ? 'autoConvert=true' : 'confirmConvert=true'); // confirmConvert: preset ARC + selection, no conversion
  return `${APP}?${q.join('&')}#elabftw`;
}

async function clickSyncCheck(page) {
  const btn = page.locator('#syncCheckBtn');
  if (!(await btn.isVisible())) {
    const toggle = page.locator('#arcToolsDropdownBtn');
    if (await toggle.count()) {
      await expect(toggle).toBeEnabled({ timeout: 30000 });
      await toggle.click();
    }
  }
  await btn.click({ timeout: 30000 });
}

async function convert(page, ids, options = {}) {
  await page.goto('about:blank'); // same URL twice would be a no-op navigation, not a fresh app
  await page.goto(conversionUrl(ids, options));
  await page.waitForFunction(
    () => /\bDone\b|All conversions complete|An unexpected error/.test(document.getElementById('pbarLabel')?.textContent || '') ||
      /All .* entries processed/.test(document.getElementById('detailedStatus')?.textContent || ''),
    null, { timeout: 180000 });
  await expect(page.locator('#pbarLabel')).toContainText(/\bDone\b|All conversions complete/);
  return page.locator('#detailedStatus').innerText();
}

const gitLog = (...args) => sh('git', ['-C', bare, 'log', ...args]);
const syncPathAt = (rev, id) => {
  const files = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', rev]).split('\n')
    .filter(p => p.endsWith('/elab2arc-metadata/sync.json'));
  for (const p of files) {
    try {
      const rec = JSON.parse(sh('git', ['-C', bare, 'show', `${rev}:${p}`]));
      if (rec?.source?.id === id) return p;
    } catch (_) {}
  }
  throw new Error(`No elab2arc-metadata/sync.json for id ${id} at ${rev}`);
};
const recordAt = (rev, id) => JSON.parse(sh('git', ['-C', bare, 'show', `${rev}:${syncPathAt(rev, id)}`]));
const trailer = (key, rev = 'main') => gitLog('-1', `--format=%(trailers:key=${key},valueonly)`, rev).trim();

// Every request the app's own web server has seen.
function appRequests() {
  return appServerLog.join('').split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch (error) { return null; }
  }).filter(Boolean);
}

test('incremental sync: records in git, skip unchanged, convert changed, check for changes', async ({ page }) => {
  test.setTimeout(10 * 60 * 1000);
  await preparePage(page);
  const appRequestsBefore = appRequests().length;

  // ---------------------------------------------------------------- run 1: two new entries
  const status1 = await convert(page, [101, 102]);
  // The link's tokens were moved into the token store and taken out of the address bar.
  expect(page.url()).not.toContain(ELAB_TOKEN);
  expect(page.url()).not.toContain(DATAHUB_TOKEN);
  expect(page.url()).toContain('elabURL=');
  expect(status1).not.toContain('Skipped experiment');
  const subjects1 = gitLog('--format=%s', 'main').split('\n');
  expect(subjects1.filter(s => s.startsWith('feat: Convert eLabFTW experiment'))).toHaveLength(2);
  for (const id of [101, 102]) {
    const record = recordAt('main', id);
    expect(record.schema).toBe('elab2arc-sync/2');
    expect(record.source).toMatchObject({ instance: 'https://elab.mock.test/', type: 'experiment', id });
    expect(record.entry).toBeTruthy();
    expect(typeof record.entry.body).toBe('string');
    expect(record.isa).toBeTruthy();
    expect(record.isa.sheets && Object.keys(record.isa.sheets).length).toBeGreaterThan(0);
    expect(record.target).toMatch(/^assays\//);
    expect(sh('git', ['-C', bare, 'ls-tree', '--name-only', 'main', record.target + '/'])).toContain('protocols');
    const sha = gitLog('-1', '--format=%H', 'main', '--', `${record.target}/elab2arc-metadata/sync.json`).trim();
    expect(trailer('eLabFTW-Entry', sha)).toBe(`experiment/${id}`);
    expect(trailer('eLabFTW-Target', sha)).toBe(record.target);
    expect(trailer('eLabFTW-Fingerprint', sha)).toBe('');
  }
  const body102v1 = recordAt('main', 102).entry.body;
  const head1 = gitLog('-1', '--format=%H', 'main').trim();

  // The dataset/ README is written per experiment and staged through Git LFS. The local
  // git server answers LFS with 501, so this also proves the LFS fallback keeps the file
  // in the commit instead of dropping it.
  const tree1 = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n');
  for (const id of [101, 102]) {
    const datasetReadme = `${recordAt('main', id).target}/dataset/README.elab2arc.md`;
    expect(tree1).toContain(datasetReadme);
    // the real README, not an LFS pointer
    expect(sh('git', ['-C', bare, 'show', `main:${datasetReadme}`])).toContain('elab2ARC');
  }

  // The tokens must not be in a cookie: the browser sends a cookie to the app's
  // own web host with every request, so a token in a cookie leaves the page.
  const browserCookies = await page.evaluate(() => document.cookie);
  expect(browserCookies).not.toContain('elabtoken');
  expect(browserCookies).not.toContain('datahubtoken');
  expect(browserCookies).not.toContain(ELAB_TOKEN);
  expect(browserCookies).not.toContain(DATAHUB_TOKEN);
  const cookies = appRequests().slice(appRequestsBefore).map(entry => entry.cookie || '').filter(Boolean);
  expect(cookies.filter(cookie => /elabtoken|datahubtoken/.test(cookie))).toEqual([]);
  expect(cookies.filter(cookie => cookie.includes(ELAB_TOKEN) || cookie.includes(DATAHUB_TOKEN))).toEqual([]);

  // ---------------------------------------------------------------- run 2: 102 edited, 101 untouched
  notebook.get(102).body = '<p>Miniprep with kit, elute in 30 µL (changed).</p>';
  notebook.get(102).modified_at = '2026-11-30 11:00:00';
  const status2 = await convert(page, [101, 102]);
  expect(status2).toContain('Skipped experiment 101');
  expect(status2).not.toContain('Skipped experiment 102');
  const newSubjects = gitLog('--format=%s', `${head1}..main`).split('\n').filter(Boolean);
  expect(newSubjects.filter(s => s.startsWith('feat: Convert eLabFTW experiment'))).toEqual(['feat: Convert eLabFTW experiment #102 to ARC assay']);
  expect(recordAt('main', 102).entry.body).not.toBe(body102v1);
  expect(recordAt('main', 102).entry.body).toContain('30 µL (changed)');
  expect(sh('git', ['-C', bare, 'diff', '--name-only', head1, 'main'])).not.toContain('experiment-101.json');
  const protocol102 = sh('git', ['-C', bare, 'show', `main:${recordAt('main', 102).target}/protocols/` +
    sh('git', ['-C', bare, 'ls-tree', '--name-only', 'main', recordAt('main', 102).target + '/protocols/']).split('\n')
      .map(p => p.split('/').pop()).find(n => n.endsWith('.md'))]);
  expect(protocol102).toContain('30 µL (changed)');

  // ---------------------------------------------------------------- run 2b: nothing changed -> no commit at all
  const head2a = gitLog('-1', '--format=%H', 'main').trim();
  const status2b = await convert(page, [101, 102]);
  expect(status2b).toContain('Skipped experiment 101');
  expect(status2b).toContain('Skipped experiment 102');
  expect(gitLog('-1', '--format=%H', 'main').trim()).toBe(head2a); // not even an investigation commit
  expect(await page.evaluate(() => window._lastConversionResult))
    .toMatchObject({ converted: [], skippedUnchanged: ['experiment 101', 'experiment 102'], failed: [] });

  // ---------------------------------------------------------------- run 2c: switch off -> previous behaviour
  const status2c = await convert(page, [101], { incremental: false });
  expect(status2c).not.toContain('Skipped');
  expect(gitLog('--format=%s', `${head2a}..main`).split('\n'))
    .toContain('feat: Convert eLabFTW experiment #101 to ARC assay');

  // ---------------------------------------------------------------- run 3: Check for changes (read-only)
  const head2 = gitLog('-1', '--format=%H', 'main').trim();
  notebook.get(101).title = 'Growth curve A (repeat)';
  notebook.delete(102);
  await page.goto('about:blank');
  await page.goto(conversionUrl([103], { auto: false }));
  // confirmConvert presets ARC + selection and asks before converting: decline, then check.
  const confirmModal = page.locator('#confirmConvertModal');
  await expect(confirmModal).toBeVisible({ timeout: 60000 });
  await expect(page.locator('#gitlabInfo')).toContainText('syncarc.git');
  await cancelConfirmModal(page);
  await expect(confirmModal).toBeHidden();
  await page.locator('#arcBtn').click(); // the button lives on the ARCs tab
  // With only [103] selected, unselected ARC entries (101, 102) are NOT shown
  await clickSyncCheck(page);
  await expect(page.locator('#syncCheckTable')).toBeVisible({ timeout: 120000 });
  const selectedOnlyRows = await page.locator('#syncCheckTable tbody tr').evaluateAll(trs =>
    trs.map(tr => [tr.cells[0].innerText.trim(), tr.dataset.syncStatus]));
  expect(Object.fromEntries(selectedOnlyRows)).toEqual({ 'experiment 103': 'new' });
  await page.locator('#syncCheckModal .btn-close').click();
  await expect(page.locator('#syncCheckModal')).toBeHidden();

  // Selecting [101, 102, 103] compares all three against the ARC
  await page.evaluate(() => {
    document.getElementById('elabExperimentid').value = '101,102,103';
    document.getElementById('elabExperimentid').dispatchEvent(new Event('input'));
  });
  await clickSyncCheck(page);
  await expect(page.locator('#syncCheckTable tbody tr')).toHaveCount(3, { timeout: 120000 });
  const rows = await page.locator('#syncCheckTable tbody tr').evaluateAll(trs =>
    trs.map(tr => [tr.cells[0].innerText.trim(), tr.dataset.syncStatus]));
  expect(Object.fromEntries(rows)).toEqual({ 'experiment 101': 'changed', 'experiment 102': 'deleted', 'experiment 103': 'new' });
  await expect(page.locator('#syncCheckTable tbody tr[data-sync-status="changed"]')).toContainText('title');
  await expect(page.locator('#syncCheckSelectBtn')).toBeEnabled();
  await page.locator('#syncCheckSelectBtn').click();
  await expect(page.locator('#elabExperimentid')).toHaveValue('101,103');
  expect(gitLog('-1', '--format=%H', 'main').trim()).toBe(head2); // the check wrote nothing
  // ---------------------------------------------------------------- run 4: crafted links cannot inject markup
  const payload = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
  await page.goto('about:blank');
  await page.goto(conversionUrl([101], { auto: false, arcUrl: `${GIT}/${payload}.git` }));
  await expect(page.locator('#confirmConvertModal')).toBeVisible({ timeout: 60000 });
  await expect(page.locator('#confirmConvertBody')).toContainText('onerror'); // shown as text
  await cancelConfirmModal(page);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await page.goto('about:blank');
  await page.goto(conversionUrl([101], { targetPath: `syncarc/assays/${payload}`, incremental: false }));
  await page.waitForFunction(() => window._lastConversionResult || !window._conversionRunning && window._conversionAttempts, null, { timeout: 120000 });
  await page.waitForTimeout(500);
  const sinks = await page.evaluate(() => [...document.querySelectorAll('img[onerror]')].map(img => {
    const path = []; let n = img.parentElement;
    while (n && path.length < 6) { path.push(n.id ? '#' + n.id : n.tagName.toLowerCase() + (n.className ? '.' + String(n.className).split(' ')[0] : '')); n = n.parentElement; }
    return path.join(' < ');
  }));
  expect(sinks).toEqual([]); // the payload stayed text everywhere (status log, tables, modal)
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();

  // ---------------------------------------------------------------- run 4b: an entry whose title carries markup
  // The title and the author of an eLabFTW entry are written by the user in the ELN:
  // they must be shown as text in the entry list, in the status log and in the
  // "Check for changes" table, never as markup.
  const titlePayload = '<img src=x onerror="window.__xss=1">';
  const authorPayload = '<img src=y onerror="window.__xss=2">';
  notebook.set(104, { ...makeEntry(104, titlePayload, '<p>Harmless protocol body.</p>'), fullname: authorPayload });

  await page.goto('about:blank');
  await page.goto(conversionUrl([104], { auto: true }));
  await page.waitForFunction(
    () => /\bDone\b|All conversions complete/.test(document.getElementById('pbarLabel')?.textContent || ''),
    null, { timeout: 180000 });
  // the entry list shows the title as text
  await expect(page.locator('#elabTable')).toContainText('onerror="window.__xss=1"');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.evaluate(() => document.querySelectorAll('img[onerror]').length)).toBe(0);

  // "Check for changes" shows the title as text too
  await page.goto('about:blank');
  await page.goto(conversionUrl([104], { auto: false }));
  await expect(page.locator('#confirmConvertModal')).toBeVisible({ timeout: 60000 });
  await cancelConfirmModal(page);
  await page.locator('#arcBtn').click();
  await clickSyncCheck(page);
  await expect(page.locator('#syncCheckTable')).toBeVisible({ timeout: 120000 });
  await expect(page.locator('#syncCheckTable')).toContainText('onerror="window.__xss=1"');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.evaluate(() => document.querySelectorAll('img[onerror]').length)).toBe(0);

  // ---------------------------------------------------------------- run 4c: the protocol body is sanitised
  // The body of an eLabFTW entry is HTML written by the user in the notebook. It is
  // rendered in the status table and in the preview, both in the app's own origin,
  // where the eLabFTW and DataHUB tokens live: a script, an event handler or a
  // javascript: link in a body would run here. Ordinary content (tables, images)
  // must still be rendered.
  const bodyPayload = '<p>Inoculate 5 mL LB.</p>' +
    '<img src=x onerror="window.__xss=2">' +
    '<a href="javascript:window.__xss=3">x</a>' +
    '<script>window.__xss=4</script>' +
    '<table><tr><td>37 degC</td></tr></table>' +
    '<img src="https://cdn.jsdelivr.net/gh/nfdi4plants/elab2arc@main/favicon.png" alt="logo">';
  notebook.set(105, makeEntry(105, 'Payload body', bodyPayload));

  await page.goto('about:blank');
  await page.goto(conversionUrl([105], { auto: true }));
  await page.waitForFunction(
    () => /\bDone\b|All conversions complete/.test(document.getElementById('pbarLabel')?.textContent || ''),
    null, { timeout: 180000 });

  // the sanitiser itself must be there: without DOMPurify the body would be shown
  // as plain text, and the assertions below would pass for the wrong reason.
  expect(await page.evaluate(() => typeof window.DOMPurify?.sanitize)).toBe('function');

  // Legacy #filesChanged / #protocolHTML raw HTML dump is deprecated & removed from #statusModal;
  // changes are shown concisely in #agentChangesContainer without rendering untrusted HTML.
  const modalSecurityCheck = await page.evaluate(() => ({
    hasLegacyFilesChanged: Boolean(document.getElementById('filesChanged')),
    hasLegacyStream: Boolean(document.getElementById('llmStreamInfo')),
    hasLegacyProtocolHtml: Boolean(document.getElementById('protocolHTML')),
    changesHtml: document.getElementById('agentChangesContainer')?.innerHTML || ''
  }));
  expect(modalSecurityCheck.hasLegacyFilesChanged).toBe(false);
  expect(modalSecurityCheck.hasLegacyStream).toBe(false);
  expect(modalSecurityCheck.hasLegacyProtocolHtml).toBe(false);
  expect(modalSecurityCheck.changesHtml).not.toContain('<script');
  expect(modalSecurityCheck.changesHtml).not.toContain('onerror');
  expect(modalSecurityCheck.changesHtml).not.toContain('javascript:');
  expect(modalSecurityCheck.changesHtml).toContain('Payload body');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();

  // the preview shows the same sanitised body
  await page.goto('about:blank');
  await page.goto(conversionUrl([105], { auto: false }));
  await expect(page.locator('#confirmConvertModal')).toBeVisible({ timeout: 60000 });
  await cancelConfirmModal(page);
  await page.locator('#previewExp105').click({ timeout: 30000 });
  await expect(page.locator('#expContent')).toContainText('37 degC', { timeout: 60000 });
  const previewHtml = await page.evaluate(() => document.getElementById('expContent').innerHTML);
  expect(previewHtml).not.toContain('<script');
  expect(previewHtml).not.toContain('onerror');
  expect(previewHtml).not.toContain('javascript:');
  expect(previewHtml).toContain('<table');
  expect(previewHtml).toContain('cdn.jsdelivr.net');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();

  expect([...blocked]).toEqual([]); // no request left the machine except static CDN GETs
  expect(consoleLog.filter(line => line.startsWith('[pageerror]'))).toEqual([]);
});

test('a token of an older version is moved out of the cookie into the token store', async ({ page }) => {
  test.setTimeout(5 * 60 * 1000);
  await preparePage(page);

  // A token of an older version is still in a cookie. The app has to move it into
  // its token store (localStorage) and delete the cookie, so that the browser
  // stops sending it to the app's own web host.
  await page.context().addCookies([
    { name: 'elabtoken', value: '1-legacy%20token', url: APP },
    { name: 'datahubtoken', value: 'legacy-datahub-token', url: APP }
  ]);
  // The mocked eLabFTW is used, so the app does not fall back to its demo key
  // (which would overwrite the migrated token).
  await page.goto(`${APP}?elabURL=${ELAB}#token`);

  await page.waitForFunction(() => window.localStorage.getItem('elab2arc_elabtoken') !== null, null, { timeout: 60000 });
  expect(await page.evaluate(() => window.localStorage.getItem('elab2arc_elabtoken'))).toBe('1-legacy token');
  expect(await page.evaluate(() => window.localStorage.getItem('elab2arc_datahubtoken'))).toBe('legacy-datahub-token');
  expect(await page.evaluate(() => document.cookie)).not.toContain('elabtoken');
  expect(await page.evaluate(() => document.cookie)).not.toContain('datahubtoken');

  // The visit that loads the page still sends the old cookie with the request
  // (the browser sends the cookies of the page with it); the next one does not.
  const before = appRequests().length;
  await page.goto('about:blank');
  await page.goto(`${APP}?elabURL=${ELAB}#token`);
  await page.waitForFunction(() => window.localStorage.getItem('elab2arc_elabtoken') !== null, null, { timeout: 60000 });
  const cookies = appRequests().slice(before).map(entry => entry.cookie || '').filter(Boolean);
  expect(cookies.filter(cookie => /elabtoken|datahubtoken/.test(cookie))).toEqual([]);
  expect(cookies.filter(cookie => cookie.includes('1-legacy') || cookie.includes('legacy-datahub-token'))).toEqual([]);

  expect([...blocked]).toEqual([]);
  expect(consoleLog.filter(line => line.startsWith('[pageerror]'))).toEqual([]);
});

test('ARC list: project names are text, the buttons work without inline handlers', async ({ page }) => {
  test.setTimeout(5 * 60 * 1000);
  await preparePage(page);

  // The ARC list is filled from the git host's project listing. The local git
  // server returns "syncarc" next to a project whose name carries a quote and
  // markup: it must be shown as text, never parsed as code.
  await page.goto('about:blank');
  await page.goto(`${APP}?datahubtoken=${DATAHUB_TOKEN}` +
    `&datahubURL=${encodeURIComponent(GIT)}&datahubAPISuffix=${encodeURIComponent('/api/v4')}#arc`);

  const table = page.locator('#userProjectsTable');
  await expect(table).toContainText('syncarc', { timeout: 60000 });
  await expect(table).toContainText(EXTRA_PROJECT, { timeout: 60000 });

  // the name is text, not markup
  expect(await page.evaluate(() => document.querySelectorAll('#userProjectsTable i').length)).toBe(0);
  expect(await page.evaluate(() => document.querySelectorAll('#userProjectsTable img').length)).toBe(0);
  const nameCell = await page.evaluate(() => {
    const cell = [...document.querySelectorAll('#userProjectsTable td')]
      .find(td => td.textContent.includes('a\'b"<i>c'));
    if (!cell) return null;
    const titleEl = cell.querySelector('.fw-semibold, a');
    return (titleEl || cell).textContent.trim();
  });
  expect(nameCell).toBe(EXTRA_PROJECT);

  // the rows carry their data in data-* attributes, not in an inline handler
  // (only the static "Create a new ARC" button still has one)
  expect(await page.evaluate(() => document.querySelectorAll('#userProjectsTable [data-action][onclick]').length)).toBe(0);
  expect(await page.evaluate(() => document.querySelectorAll('#userProjectsTable [data-name][onclick]').length)).toBe(0);
  expect(await page.evaluate(() => document.querySelectorAll('#userProjectsTable [data-action]').length)).toBeGreaterThan(0);

  // clicking "Select assay" (or selecting the row in the redesigned ARC table) fills the ARC fields
  const syncarcRow = table.locator('tr', { hasText: 'syncarc' }).first();
  const assayBtn = syncarcRow.locator('button[data-action="select-assay"]');
  if (await assayBtn.isVisible()) {
    await assayBtn.click();
  } else {
    await assayBtn.dispatchEvent('click');
  }
  await expect(page.locator('#gitlabInfo')).toHaveText(`${GIT}/syncarc.git`);
  await expect(page.locator('#arcInfo')).toHaveText('syncarc');
  await expect(page.locator('#targetPath')).toHaveValue('syncarc/assays');

  // ... and "Select study" puts the studies folder into the ARC info
  const studyBtn = syncarcRow.locator('button[data-action="select-study"]');
  if (await studyBtn.isVisible()) {
    await studyBtn.click();
  } else {
    await studyBtn.dispatchEvent('click');
  }
  await expect(page.locator('#arcInfo')).toHaveText('syncarc/studies');
  await expect(page.locator('#targetPath')).toHaveValue('syncarc/studies');

  expect([...blocked]).toEqual([]);
  expect(consoleLog.filter(line => line.startsWith('[pageerror]'))).toEqual([]);
});

test('one-click links: another Git host has to be confirmed before it is used', async ({ page }) => {
  test.setTimeout(5 * 60 * 1000);
  await preparePage(page);
  const modal = page.locator('#datahubHostConfirmModal');

  // A link that points the app at another Git host would send the DataHUB token
  // to that host from now on: the app has to ask first.
  await page.goto('about:blank');
  await page.goto(`${APP}?datahubtoken=${DATAHUB_TOKEN}&elabURL=${ELAB}` +
    `&datahubURL=${encodeURIComponent('https://evil.example')}#token`);
  await expect(modal).toBeVisible({ timeout: 60000 });
  await expect(page.locator('#datahubHostConfirmBody')).toContainText('evil.example');
  await expect(page.locator('#datahubHostConfirmBody')).toContainText('DataHUB token');

  // Declining keeps the saved host, and nothing is sent to the other host.
  await answerDatahubHostModal(page, false);
  await expect(modal).toBeHidden();
  expect(await page.evaluate(() => window.localStorage.getItem('datahubURL'))).toBe(GIT);
  expect([...blocked].filter(entry => entry.includes('evil.example'))).toEqual([]);

  // A javascript: SSO URL in a link is ignored: no modal (the Git host is the
  // saved one) and nothing is stored.
  await page.goto('about:blank');
  await page.goto(`${APP}?datahubtoken=${DATAHUB_TOKEN}&elabURL=${ELAB}` +
    `&datahubURL=${encodeURIComponent(GIT)}&datahubAPISuffix=${encodeURIComponent('/api/v4')}` +
    `&datahubSSOURL=${encodeURIComponent('javascript:alert(1)')}#token`);
  // the Token tab shows the saved host: the route was processed
  await expect(page.locator('#datahubURLInput')).toHaveValue(GIT, { timeout: 60000 });
  await expect(modal).toBeHidden();
  expect(await page.evaluate(() => window.localStorage.getItem('datahubSSOURL'))).toBeNull();
  await expect(page.locator('#datahubSSOInput')).toHaveValue('');

  // The token button does not follow an unsafe SSO URL either.
  await page.evaluate(() => window.localStorage.setItem('datahubSSOURL', 'javascript:window.__xss=1'));
  await page.evaluate(() => window.handleGetTokenClick());
  await expect(page.locator('#toastContainer')).toContainText('not a valid https address');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();

  expect([...blocked]).toEqual([]);
  expect(consoleLog.filter(line => line.startsWith('[pageerror]'))).toEqual([]);
});

test('one-click links: accepting the confirmation installs the host of the link', async ({ page }) => {
  test.setTimeout(5 * 60 * 1000);
  await preparePage(page);
  // Another host is saved, so the host of the link has to be confirmed. (This
  // init script runs after the one of preparePage, so it wins.)
  await page.addInitScript(host => {
    try { window.localStorage.setItem('datahubURL', host); } catch (error) { /* no storage */ }
  }, `http://127.0.0.1:${APP_PORT}`);

  await page.goto('about:blank');
  await page.goto(`${APP}?datahubtoken=${DATAHUB_TOKEN}&elabURL=${ELAB}` +
    `&datahubURL=${encodeURIComponent(GIT)}&datahubAPISuffix=${encodeURIComponent('/api/v4')}#token`);
  await expect(page.locator('#datahubHostConfirmModal')).toBeVisible({ timeout: 60000 });
  await answerDatahubHostModal(page, true);
  await expect(page.locator('#datahubHostConfirmModal')).toBeHidden();
  expect(await page.evaluate(() => window.localStorage.getItem('datahubURL'))).toBe(GIT);
  await expect(page.locator('#datahubURLInput')).toHaveValue(GIT, { timeout: 60000 });

  expect([...blocked]).toEqual([]);
  expect(consoleLog.filter(line => line.startsWith('[pageerror]'))).toEqual([]);
});

test('one-click links: an ARC on another host has to be confirmed before it is used', async ({ page }) => {
  test.setTimeout(5 * 60 * 1000);
  await preparePage(page);
  const modal = page.locator('#datahubHostConfirmModal');
  const headBefore = gitLog('-1', '--format=%H', 'main').trim();

  // The ARC of a link is cloned and pushed with the DataHUB token, so a link
  // must not be able to send that token to a host of its own choosing: the app
  // has to ask first.
  await page.goto('about:blank');
  await page.goto(conversionUrl([101], { arcUrl: 'https://evil.example/x.git' }));
  await expect(modal).toBeVisible({ timeout: 60000 });
  await expect(page.locator('#datahubHostConfirmBody')).toContainText('evil.example');
  await expect(page.locator('#datahubHostConfirmBody')).toContainText('DataHUB token');

  // Declining: no conversion starts, nothing is sent to the other host, the ARC
  // is untouched and the saved host is unchanged.
  await answerDatahubHostModal(page, false);
  await expect(modal).toBeHidden();
  await page.waitForTimeout(3000);
  expect(await page.evaluate(() => window._lastConversionResult)).toBeUndefined();
  expect(await page.evaluate(() => window._conversionAttempts || 0)).toBe(0);
  expect(await page.evaluate(() => window._conversionRunning || false)).toBe(false);
  expect(await page.locator('#gitlabInfo').textContent()).not.toContain('evil.example');
  expect([...blocked].filter(entry => entry.includes('evil.example'))).toEqual([]);
  expect(gitLog('-1', '--format=%H', 'main').trim()).toBe(headBefore);
  expect(await page.evaluate(() => window.localStorage.getItem('datahubURL'))).toBe(GIT);

  // An ARC URL that is not even an https address is ignored outright: no
  // dialog, a warning and no conversion.
  await page.goto('about:blank');
  await page.goto(conversionUrl([101], { arcUrl: 'javascript:alert(1)' }));
  await expect(page.locator('#toastContainer')).toContainText('not a valid https address', { timeout: 60000 });
  await expect(modal).toBeHidden();
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await page.waitForTimeout(3000);
  expect(await page.evaluate(() => window._conversionAttempts || 0)).toBe(0);
  expect(gitLog('-1', '--format=%H', 'main').trim()).toBe(headBefore);

  expect([...blocked]).toEqual([]);
  expect(consoleLog.filter(line => line.startsWith('[pageerror]'))).toEqual([]);
});
