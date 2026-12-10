// Hermetic browser end-to-end tests for multi-ELN and alternative-input workflows:
//   1. Uploading an ELN Consortium .eln RO-Crate archive (RSpace-style with external HTML + CSV)
//   2. Uploading a standalone Markdown protocol file (.md with YAML front matter)
//   3. Connecting to a local Kadi4Mat REST API v1 mock, escaping untrusted record titles,
//      converting a record with typed extras + file attachment, and committing sync records
//      + isa.investigation.xlsx cleanly without cookies or force-push.
// Run: cd tests/e2e && npx playwright test sync/multi-eln.spec.mjs --reporter=line
import { test, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..', '..', '..');
const require = createRequire(import.meta.url);
const JSZip = require(path.join(APP_ROOT, 'js', 'node_modules', 'jszip'));

const PYTHON = process.env.PYTHON || '/opt/homebrew/bin/python3.13';
const APP_PORT = Number(process.env.MULTI_ELN_APP_PORT || 8785);
const GIT_PORT = Number(process.env.MULTI_ELN_GIT_PORT || 8786);
const KADI_PORT = Number(process.env.MULTI_ELN_KADI_PORT || 8787);
const APP = `http://127.0.0.1:${APP_PORT}/index.html`;
const GIT = `http://127.0.0.1:${GIT_PORT}`;
const KADI = `http://127.0.0.1:${KADI_PORT}`;
const DATAHUB_TOKEN = 'multieln_datahub_token_012345';
const KADI_TOKEN = 'multieln_kadi_pat_67890';
const CDN_HOSTS = new Set(['cdn.jsdelivr.net', 'unpkg.com', 'nfdi4plants.github.io']);

const servers = [];
let tmp, bare, kadiDataPath;
const blocked = new Set();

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

const gitTree = () => sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n').filter(Boolean);
const gitShow = (revPath) => sh('git', ['-C', bare, 'show', `main:${revPath}`]);

test.beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-multieln-e2e-'));
  fs.mkdirSync(path.join(tmp, 'root'));
  bare = path.join(tmp, 'root', 'multiarc.git');
  sh('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  sh('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
  const seed = path.join(tmp, 'seed');
  sh('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), '# multiarc\n');
  for (const dir of ['assays', 'studies', 'workflows', 'runs']) {
    fs.mkdirSync(path.join(seed, dir));
    fs.writeFileSync(path.join(seed, dir, '.gitkeep'), '');
  }
  sh('git', ['add', '-A'], seed);
  sh('git', ['-c', 'user.name=seed', '-c', 'user.email=s@s', 'commit', '-qm', 'Initial ARC'], seed);
  sh('git', ['push', '-q', bare, 'main'], seed);

  kadiDataPath = path.join(tmp, 'kadi4mat.json');
  fs.writeFileSync(kadiDataPath, JSON.stringify({
    user: { id: 7, displayname: 'Clara Researcher', email: 'clara@kit.test' },
    records: {
      '501': {
        id: 501,
        identifier: 'kadi-catalysis-501',
        title: 'Catalysis Screen',
        description: 'Stirred reactor test at 60 C.',
        license: 'CC-BY-4.0',
        tags: ['catalysis'],
        last_modified: '2026-12-01T08:00:00Z',
        creator: { id: 7, displayname: 'Clara Researcher', email: 'clara@kit.test', orcid: '0000-0002-1825-0097', affiliation: 'KIT Lab' },
        extras: [{ key: 'Catalyst', type: 'str', value: 'Pd/C' }, { key: 'Temperature', type: 'float', value: 60, unit: '°C' }]
      },
      '502': {
        id: 502,
        identifier: 'xss-probe',
        title: '<img src=x onerror="window.__xss=1"> Untrusted Title',
        description: 'XSS title safety test.',
        last_modified: '2026-12-01T08:05:00Z',
        creator: { id: 7, displayname: 'Clara Researcher' },
        extras: []
      }
    },
    files: {
      '501': [{ id: 'kf1', name: 'kinetics.csv', size: 18, checksum: 'deadbeef', mimetype: 'text/csv', content: 'time,yield\n0,0\n10,92\n' }],
      '502': []
    }
  }));

  const gitServer = spawn(PYTHON, [path.join(HERE, 'git_http_server.py'), '--root', path.join(tmp, 'root'), '--port', String(GIT_PORT)]);
  const appServer = spawn(PYTHON, [path.join(HERE, 'static_server.py'), '--root', APP_ROOT, '--port', String(APP_PORT)]);
  const kadiServer = spawn(PYTHON, [path.join(HERE, 'kadi4mat_mock_server.py'), '--data', kadiDataPath, '--port', String(KADI_PORT), '--token', KADI_TOKEN]);
  servers.push(gitServer, appServer, kadiServer);
  await Promise.all([
    waitForLine(gitServer, 'git server ready'),
    waitForLine(appServer, 'static server ready'),
    waitForLine(kadiServer, 'kadi4mat mock ready')
  ]);
});

test.afterAll(() => {
  for (const s of servers) s.kill();
  if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  if (blocked.size) console.log('Aborted requests:', [...blocked]);
});

async function openExtensionWithTargetArc(page, source = 'file') {
  await page.addInitScript(({ gitUrl, datahubToken }) => {
    try {
      window.localStorage.setItem('datahubURL', gitUrl);
      window.localStorage.setItem('datahubAPISuffix', '/api/v4');
      window.localStorage.setItem('elab2arc_datahubtoken', datahubToken);
    } catch (_) {
      // about:blank
    }
  }, { gitUrl: GIT, datahubToken: DATAHUB_TOKEN });

  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    if (CDN_HOSTS.has(url.hostname) && route.request().method() === 'GET') return route.continue();
    blocked.add(`${route.request().method()} ${url.origin}${url.pathname}`);
    return route.abort();
  });

  await page.goto(`${APP}#arc`, { waitUntil: 'domcontentloaded' });
  const arcRow = page.locator('#userProjectsTable tr.arc-project-row[data-arc-name="multiarc"]');
  await arcRow.waitFor({ state: 'visible', timeout: 30000 });
  await arcRow.click();
  await expect(page.locator('#gitlabInfo')).toContainText(`${GIT}/multiarc.git`);

  // Navigate to #extension via the Advanced dropdown (redirects seamlessly to eLabFTW tab source cards)
  await page.locator('#advancedDropdownBtn').click();
  await page.locator('button.dropdown-item', { hasText: 'Other ELNs' }).click();
  await expect(page.locator('#elabftwTab')).toBeVisible();
  if (source === 'kadi4mat') {
    await page.locator('#sourceCardOtherEln').click();
    await expect(page.locator('#sourcePanelOtherEln')).toBeVisible();
  } else {
    await page.locator('#sourceCardFile').click();
    await expect(page.locator('#sourcePanelFile')).toBeVisible();
  }
}

test('imports ELN Consortium .eln archive (RSpace dialect) with attachment and commits isa.investigation.xlsx', async ({ page }) => {
  await openExtensionWithTargetArc(page);

  const zip = new JSZip();
  zip.file('ro-crate-metadata.json', JSON.stringify({
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
      { '@id': './', '@type': 'Dataset', generator: { '@id': '#rspace' }, hasPart: [{ '@id': 'exp_9/' }] },
      { '@id': '#rspace', '@type': 'SoftwareApplication', name: 'RSpace' },
      { '@id': '#p1', '@type': 'Person', givenName: 'Alan', familyName: 'Turing', email: 'alan@bletchley.test' },
      { '@id': 'exp_9/', '@type': ['Dataset', 'LabProtocol'], name: 'Enzyme Assay', author: { '@id': '#p1' }, hasPart: [{ '@id': 'exp_9/body.html' }, { '@id': 'exp_9/trace.csv' }] },
      { '@id': 'exp_9/body.html', '@type': 'File', name: 'body.html' },
      { '@id': 'exp_9/trace.csv', '@type': 'File', name: 'trace.csv' }
    ]
  }));
  zip.file('exp_9/body.html', '<p>Measure absorbance at 405 nm.</p>');
  zip.file('exp_9/trace.csv', 't,abs\n0,0.1\n60,0.9\n');
  const elnPath = path.join(tmp, 'rspace-sample.eln');
  fs.writeFileSync(elnPath, await zip.generateAsync({ type: 'nodebuffer' }));

  await page.setInputFiles('#extFileInput', elnPath);
  await expect(page.locator('#extFormatSummary')).toContainText('ELN Consortium .eln archive');
  await expect(page.locator('#extFormatSummary')).toContainText('RSpace');
  await expect(page.locator('#extConvertBtn')).toBeEnabled();

  await page.locator('#extConvertBtn').click();
  await expect(page.locator('#extLogPanel')).toContainText('Committed and pushed isa.investigation.xlsx', { timeout: 60000 });

  const tree = gitTree();
  expect(tree).toContain('isa.investigation.xlsx');
  expect(tree.some(p => p.startsWith('assays/') && p.endsWith('/isa.assay.xlsx'))).toBe(true);
  expect(tree.some(p => p.startsWith('assays/') && p.endsWith('.altinput.md'))).toBe(true);
  expect(tree.some(p => p.startsWith('assays/') && p.endsWith('/dataset/trace.csv'))).toBe(true);
});

test('imports standalone Markdown file with YAML front matter directly', async ({ page }) => {
  await openExtensionWithTargetArc(page);

  const mdPath = path.join(tmp, 'standalone_protocol.md');
  fs.writeFileSync(mdPath, '---\ntitle: Standalone Buffer Prep\ntags: [buffer]\nauthor: Marie Curie\n---\nDissolve 1 M Tris at pH 7.5.\n');

  await page.setInputFiles('#extFileInput', mdPath);
  await expect(page.locator('#extFormatSummary')).toContainText('Standalone Markdown / HTML file');
  await expect(page.locator('#extConvertBtn')).toBeEnabled();

  await page.locator('#extConvertBtn').click();
  await expect(page.locator('#extLogPanel')).toContainText('Done: "Standalone Buffer Prep"', { timeout: 60000 });

  const tree = gitTree();
  const mdFile = tree.find(p => p.includes('Standalone_Buffer_Prep') && p.endsWith('.altinput.md'));
  expect(mdFile).toBeTruthy();
  expect(gitShow(mdFile)).toContain('Dissolve 1 M Tris at pH 7.5.');
});

test('connects to Kadi4Mat REST API, escapes titles safely, converts record with extras/attachment & sync record, and writes no token cookies', async ({ page }) => {
  await openExtensionWithTargetArc(page, 'kadi4mat');

  await page.fill('#kadiInstanceUrl', KADI);
  await page.fill('#kadiTokenInput', KADI_TOKEN);
  await page.click('#kadiConnectBtn');
  await expect(page.locator('#kadiStatusMsg')).toContainText('2 record(s) loaded', { timeout: 15000 });

  // XSS check: untrusted title must render as text, never execute
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await expect(page.locator('#kadiRecordsTable')).toContainText('<img src=x onerror="window.__xss=1">');

  // Select record 501 and convert
  const cb = page.locator('#kadiRecordsTable input.kadi-record-checkbox[data-record-id="501"]');
  await cb.check();
  await expect(page.locator('#kadiConvertBtn')).toBeEnabled();
  await page.click('#kadiConvertBtn');
  await expect(page.locator('#extLogPanel')).toContainText('Committed and pushed isa.investigation.xlsx', { timeout: 60000 });

  const tree = gitTree();
  const kadiMd = tree.find(p => p.includes('Catalysis_Screen') && p.endsWith('.altinput.md'));
  expect(kadiMd).toBeTruthy();
  const mdText = gitShow(kadiMd);
  expect(mdText).toContain('Stirred reactor test at 60 C.');
  expect(mdText).toContain('**Catalyst**: Pd/C');
  expect(mdText).toContain('**Temperature**: 60 °C');
  expect(tree.some(p => p.includes('Catalysis_Screen/dataset/kinetics.csv'))).toBe(true);
  expect(tree.some(p => p.includes('Catalysis_Screen/isa.assay.xlsx'))).toBe(true);
  expect(tree.some(p => p.includes('Catalysis_Screen/elab2arc-metadata/sync.json'))).toBe(true);

  const cookies = await page.evaluate(() => document.cookie);
  expect(cookies).not.toContain(DATAHUB_TOKEN);
  expect(cookies).not.toContain(KADI_TOKEN);
});
