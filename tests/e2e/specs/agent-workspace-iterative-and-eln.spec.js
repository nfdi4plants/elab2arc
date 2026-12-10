// Comprehensive Playwright E2E suite for the Iterative Agent Workspace & Unified ELN/Kadi4Mat Pipeline:
//   Test 1: 3-way conversion policy (No convert / Renew / Improve last) on ARCs tab
//   Test 2: Multi-entry switcher + select-and-quote (cell, row, stream) + post-conversion refine + learned memory persistence/deletion
//   Test 3: Unified .eln upload & Kadi4Mat -> ARCs tab summary, 3-way policy, #startConversionBtn, and unified #statusModal launch
//   Test 4: Mobile (390x844) layout & zero horizontal overflow across ARCs tab and #statusModal Agent Workspace
//
// Optional screenshot capture: set E2E_SCREENSHOT_DIR=/abs/path to save Desktop & Mobile QA screenshots.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const JSZip = require(path.join(APP_ROOT, 'js', 'node_modules', 'jszip'));

const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const filePath = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

function startMockElabServer() {
  const experiments = [
    {
      id: 43,
      title: 'Assay 43: Arabidopsis Salt Stress Profiling',
      date: '2026-12-08',
      modified_at: '2026-12-08 10:15:00',
      fullname: 'Alice Researcher',
      body: '<p>Grow <strong>Arabidopsis thaliana</strong> Col-0 seedlings for 14 days at 22 C, treat with 150 mM NaCl for 24 h, harvest leaf tissue.</p>',
      items_links: [],
      experiments_links: [],
      uploads: []
    },
    {
      id: 44,
      title: 'Assay 44: RNA-Seq Library Preparation',
      date: '2026-12-09',
      modified_at: '2026-12-09 14:20:00',
      fullname: 'Bob Lab',
      body: '<p>Extract total RNA using TRIzol, prepare stranded mRNA libraries, sequence on Illumina NovaSeq 6000.</p>',
      items_links: [],
      experiments_links: [],
      uploads: []
    }
  ];
  const resources = [
    {
      id: 7,
      title: 'Res 7: Illumina NovaSeq 6000',
      date: '2026-12-01',
      modified_at: '2026-12-01 09:00:00',
      fullname: 'Alice Researcher',
      body: '<p>High-throughput sequencer.</p>',
      items_links: [],
      experiments_links: [],
      uploads: []
    }
  ];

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
        res.end(JSON.stringify([{ userid: 1, fullname: 'Alice Researcher', email: 'alice@lab.test' }]));
        return;
      }
      const expMatch = u.pathname.match(/\/experiments\/(\d+)$/);
      if (expMatch) {
        const found = experiments.find((e) => e.id === Number(expMatch[1]));
        res.writeHead(found ? 200 : 404);
        res.end(JSON.stringify(found || { error: 'not found' }));
        return;
      }
      const resMatch = u.pathname.match(/\/items\/(\d+)$/);
      if (resMatch) {
        const found = resources.find((r) => r.id === Number(resMatch[1]));
        res.writeHead(found ? 200 : 404);
        res.end(JSON.stringify(found || { error: 'not found' }));
        return;
      }
      if (u.pathname.includes('/experiments')) {
        res.writeHead(200);
        res.end(JSON.stringify(experiments));
        return;
      }
      if (u.pathname.includes('/items')) {
        res.writeHead(200);
        res.end(JSON.stringify(resources));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'unknown' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

function startMockDatahubServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      const port = srv.address().port;
      const base = `http://127.0.0.1:${port}`;
      const u = new URL(req.url, base);
      res.setHeader('Content-Type', 'application/json');

      if (u.pathname === '/api/v4/user') {
        res.writeHead(200);
        res.end(JSON.stringify({ id: 1, username: 'alice', name: 'Alice Researcher', email: 'alice@lab.test' }));
        return;
      }
      if (u.pathname === '/api/v4/projects') {
        res.writeHead(200);
        res.end(JSON.stringify([
          {
            id: 101,
            name: 'arabidopsis-stress-arc',
            path_with_namespace: 'alice/arabidopsis-stress-arc',
            namespace: { full_path: 'alice', name: 'alice' },
            visibility: 'private',
            http_url_to_repo: `${base}/alice/arabidopsis-stress-arc.git`,
            web_url: `${base}/alice/arabidopsis-stress-arc`,
            default_branch: 'main'
          },
          {
            id: 102,
            name: 'catalysis-screen-arc',
            path_with_namespace: 'alice/catalysis-screen-arc',
            namespace: { full_path: 'alice', name: 'alice' },
            visibility: 'internal',
            http_url_to_repo: `${base}/alice/catalysis-screen-arc.git`,
            web_url: `${base}/alice/catalysis-screen-arc`,
            default_branch: 'main'
          }
        ]));
        return;
      }
      if (u.pathname.includes('/repository/branches')) {
        res.writeHead(200);
        res.end(JSON.stringify([{ name: 'main', commit: { id: 'abc1234567890def' } }]));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not found' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

function startMockKadiServer() {
  const records = [
    {
      id: 501,
      identifier: 'kadi-catalysis-501',
      title: 'Catalysis Screen Pd/C 60C',
      description: 'Stirred reactor test with Pd/C catalyst at 60 C for 4 hours.',
      license: 'CC-BY-4.0',
      tags: ['catalysis', 'reactor'],
      last_modified: '2026-12-09T09:30:00Z',
      creator: { id: 7, displayname: 'Clara Researcher', email: 'clara@kit.test', affiliation: 'KIT Lab' },
      extras: [{ key: 'Catalyst', type: 'str', value: 'Pd/C' }, { key: 'Temperature', type: 'float', value: 60, unit: 'C' }]
    },
    {
      id: 502,
      identifier: 'kadi-spectra-502',
      title: 'UV-Vis Kinetics Trace 405nm',
      description: 'Absorbance kinetics recorded at 405 nm.',
      license: 'CC-BY-4.0',
      tags: ['spectroscopy'],
      last_modified: '2026-12-09T11:10:00Z',
      creator: { id: 7, displayname: 'Clara Researcher', email: 'clara@kit.test', affiliation: 'KIT Lab' },
      extras: [{ key: 'Wavelength', type: 'float', value: 405, unit: 'nm' }]
    }
  ];

  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      const u = new URL(req.url, 'http://127.0.0.1');
      res.setHeader('Content-Type', 'application/json');
      if (u.pathname === '/api/v1/users/me') {
        res.writeHead(200);
        res.end(JSON.stringify({ id: 7, displayname: 'Clara Researcher', email: 'clara@kit.test' }));
        return;
      }
      const filesMatch = u.pathname.match(/^\/api\/v1\/records\/(\d+)\/files$/);
      if (filesMatch) {
        res.writeHead(200);
        res.end(JSON.stringify({ items: [], _pagination: { total_items: 0 } }));
        return;
      }
      const recMatch = u.pathname.match(/^\/api\/v1\/records\/(\d+)$/);
      if (recMatch) {
        const rec = records.find((r) => r.id === Number(recMatch[1]));
        res.writeHead(rec ? 200 : 404);
        res.end(JSON.stringify(rec || { error: 'not found' }));
        return;
      }
      if (u.pathname === '/api/v1/records') {
        res.writeHead(200);
        res.end(JSON.stringify({ items: records, _pagination: { total_items: records.length } }));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'unknown' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

async function createSampleElnFile(tmpDir) {
  const zip = new JSZip();
  zip.file('ro-crate-metadata.json', JSON.stringify({
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
      { '@id': './', '@type': 'Dataset', generator: { '@id': '#rspace' }, hasPart: [{ '@id': 'exp_101/' }, { '@id': 'exp_102/' }] },
      { '@id': '#rspace', '@type': 'SoftwareApplication', name: 'RSpace' },
      { '@id': '#p1', '@type': 'Person', givenName: 'Alan', familyName: 'Turing', email: 'alan@bletchley.test' },
      { '@id': 'exp_101/', '@type': ['Dataset', 'LabProtocol'], name: 'Enzyme Kinetics Assay', author: { '@id': '#p1' }, hasPart: [{ '@id': 'exp_101/body.html' }, { '@id': 'exp_101/trace.csv' }] },
      { '@id': 'exp_101/body.html', '@type': 'File', name: 'body.html' },
      { '@id': 'exp_101/trace.csv', '@type': 'File', name: 'trace.csv' },
      { '@id': 'exp_102/', '@type': ['Dataset', 'LabProtocol'], name: 'Buffer Calibration Curve', author: { '@id': '#p1' }, hasPart: [{ '@id': 'exp_102/body.html' }] },
      { '@id': 'exp_102/body.html', '@type': 'File', name: 'body.html' }
    ]
  }));
  zip.file('exp_101/body.html', '<p>Measure enzyme absorbance at 405 nm in 50 mM Tris buffer pH 7.5.</p>');
  zip.file('exp_101/trace.csv', 'time_s,abs405\n0,0.08\n60,0.92\n');
  zip.file('exp_102/body.html', '<p>Prepare 5-point pH calibration series from pH 6.0 to pH 8.0.</p>');
  const elnPath = path.join(tmpDir, 'rspace-enzyme-study.eln');
  fs.writeFileSync(elnPath, await zip.generateAsync({ type: 'nodebuffer' }));
  return elnPath;
}

function buildEntryASession() {
  return {
    key: 'elabftw:experiment:43',
    sourceType: 'elabftw',
    entryType: 'experiment',
    entryId: '43',
    title: 'Assay 43: Arabidopsis Salt Stress',
    assayId: 'Assay_43_Arabidopsis_Salt_Stress',
    status: 'done',
    model: 'MiniMax-M3.1-Flash',
    mode: 'hybrid_fast',
    protocolText: 'Grow Arabidopsis thaliana Col-0 seedlings for 14 days at 22 C. Apply 150 mM NaCl stress for 24 hours and harvest rosette leaves for RNA extraction.',
    streamText: 'Inspecting protocol steps...\nDetected organism: Arabidopsis thaliana (NCBITaxon:3702).\nMapped parameter NaCl Concentration = 150 mM and Temperature = 22 C.\nDraft validated with 0 ISA errors.',
    timeline: [
      { kind: 'turn', turn: 1, maxTurns: 2, elapsedSec: 1, ts: Date.now() - 4000 },
      { kind: 'tool', id: '1:ontology_search', turn: 1, name: 'ontology_search', argsPreview: 'Arabidopsis thaliana, NaCl', status: 'done', warnCount: 0, summaryLines: ['Resolved NCBITaxon:3702 and CHEBI:26710'] },
      { kind: 'tool', id: '2:isa_validate_draft', turn: 2, name: 'isa_validate_draft', argsPreview: '2 sheets, 4 rows', status: 'done', warnCount: 0, summaryLines: ['ISA draft valid (0 errors, 0 warnings)'] }
    ],
    draft: {
      samples: [
        { name: 'Col0_Ctrl_1', characteristics: [{ category: 'organism', value: 'Arabidopsis thaliana', termAccession: 'NCBITaxon:3702' }, { category: 'genotype', value: 'Col-0' }] },
        { name: 'Col0_Salt_1', characteristics: [{ category: 'organism', value: 'Arabidopsis thaliana', termAccession: 'NCBITaxon:3702' }, { category: 'genotype', value: 'Col-0' }] }
      ],
      protocols: [
        {
          name: 'Salt Stress Treatment',
          inputs: ['Col0_Ctrl_1', 'Col0_Salt_1'],
          outputs: ['Col0_Ctrl_1_leaf', 'Col0_Salt_1_leaf'],
          parameters: [{ name: 'Temperature', value: '22', unit: 'degree Celsius' }],
          factors: [{ name: 'NaCl Concentration', value: ['0', '150'], unit: 'mM' }]
        }
      ]
    },
    metadata: {
      conversionId: 'conv-entry-43-salt',
      source: { elabftw: { experimentId: '43', title: 'Assay 43: Arabidopsis Salt Stress', author: 'Alice Researcher', instance: 'https://elab.mock.test/api/v2/' } },
      timestamp: { start: '2026-12-10T09:00:00Z', duration: 3200 },
      llm: { enabled: true, provider: 'dataplan', mode: 'hybrid_fast', model: 'MiniMax-M3.1-Flash', modelUsed: 'MiniMax-M3.1-Flash', apiParams: { temperature: 0.2, max_tokens: 16000 }, prompt: { full: 'Extract ISA tables for Assay 43 Salt Stress' } },
      results: { status: 'success', samplesExtracted: 2, protocolsExtracted: 1 }
    },
    fileUrl: 'http://127.0.0.1/alice/arabidopsis-stress-arc/-/blob/main/assays/Assay_43/isa.assay.xlsx'
  };
}

function buildEntryBSession() {
  return {
    key: 'elabftw:experiment:44',
    sourceType: 'elabftw',
    entryType: 'experiment',
    entryId: '44',
    title: 'Assay 44: RNA-Seq Library Prep',
    assayId: 'Assay_44_RNASeq_Library_Prep',
    status: 'done',
    model: 'MiniMax-M3.1-Flash',
    mode: 'hybrid_fast',
    protocolText: 'Extract total RNA with TRIzol reagent. Prepare Illumina stranded mRNA libraries and sequence paired-end 150 bp on NovaSeq 6000.',
    streamText: 'Analyzing RNA-Seq library preparation...\nDetected instrument: Illumina NovaSeq 6000.\nGenerated RNA Extraction and Sequencing process sheets.',
    timeline: [
      { kind: 'turn', turn: 1, maxTurns: 2, elapsedSec: 1, ts: Date.now() - 2500 },
      { kind: 'tool', id: '1:submit_extraction', turn: 1, name: 'submit_extraction', argsPreview: 'RNA Extraction', status: 'done', warnCount: 0, summaryLines: ['Submitted 2 RNA libraries'] }
    ],
    draft: {
      samples: [
        { name: 'RNA_Lib_A1', characteristics: [{ category: 'molecule', value: 'total RNA' }, { category: 'organism', value: 'Arabidopsis thaliana' }] },
        { name: 'RNA_Lib_B2', characteristics: [{ category: 'molecule', value: 'total RNA' }, { category: 'organism', value: 'Arabidopsis thaliana' }] }
      ],
      protocols: [
        {
          name: 'RNA Extraction',
          inputs: ['RNA_Lib_A1', 'RNA_Lib_B2'],
          outputs: ['Seq_Reads_A1.fastq.gz', 'Seq_Reads_B2.fastq.gz'],
          parameters: [{ name: 'Instrument', value: 'Illumina NovaSeq 6000' }],
          factors: [{ name: 'Read Length', value: '150', unit: 'bp' }]
        }
      ]
    },
    metadata: {
      conversionId: 'conv-entry-44-rnaseq',
      source: { elabftw: { experimentId: '44', title: 'Assay 44: RNA-Seq Library Prep', author: 'Bob Lab', instance: 'https://elab.mock.test/api/v2/' } },
      timestamp: { start: '2026-12-10T09:05:00Z', duration: 2800 },
      llm: { enabled: true, provider: 'dataplan', mode: 'hybrid_fast', model: 'MiniMax-M3.1-Flash', modelUsed: 'MiniMax-M3.1-Flash', apiParams: { temperature: 0.2, max_tokens: 16000 }, prompt: { full: 'Extract ISA tables for Assay 44 RNA-Seq' } },
      results: { status: 'success', samplesExtracted: 2, protocolsExtracted: 1 }
    },
    fileUrl: 'http://127.0.0.1/alice/arabidopsis-stress-arc/-/blob/main/assays/Assay_44/isa.assay.xlsx'
  };
}

let appSrv, appPort, elabSrv, elabPort, datahubSrv, datahubPort, kadiSrv, kadiPort, tmpDir, sampleElnPath;

test.beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-iter-eln-'));
  ({ server: appSrv, port: appPort } = await startStaticServer(APP_ROOT));
  ({ server: elabSrv, port: elabPort } = await startMockElabServer());
  ({ server: datahubSrv, port: datahubPort } = await startMockDatahubServer());
  ({ server: kadiSrv, port: kadiPort } = await startMockKadiServer());
  sampleElnPath = await createSampleElnFile(tmpDir);
  if (SCREENSHOT_DIR) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  }
});

test.afterAll(async () => {
  if (appSrv) appSrv.close();
  if (elabSrv) elabSrv.close();
  if (datahubSrv) datahubSrv.close();
  if (kadiSrv) kadiSrv.close();
  if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function bootstrapPage(page, { dismissBanner = true } = {}) {
  const pageErrors = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.route('https://nfdi4plants.github.io/**', (route) => route.abort());
  await page.route('**/*.mp4', (route) => route.abort());
  await page.route('https://h.dataplan.top/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      status: 'ok',
      total_tokens_used: 15000,
      total_daily_limit: 500000,
      ip_tokens_used: 3000,
      ip_daily_limit: 100000,
      reset_utc: '00:00 UTC'
    })
  }));

  await page.addInitScript(({ elabPort, datahubPort, dismissBanner }) => {
    if (dismissBanner) {
      localStorage.setItem('elab2arcBannerDismissed_v20260819', 'true');
    } else {
      localStorage.removeItem('elab2arcBannerDismissed_v20260819');
    }
    localStorage.setItem('elab2arc_elabtoken', 'test-elab-token-123');
    localStorage.setItem('instance', `http://127.0.0.1:${elabPort}/api/v2/`);
    localStorage.setItem('datahubURL', `http://127.0.0.1:${datahubPort}`);
    localStorage.setItem('datahubAPISuffix', '/api/v4');
    localStorage.setItem('elab2arc_datahubtoken', 'test-datahub-token-456');
    localStorage.removeItem('elabid');
  }, { elabPort, datahubPort, dismissBanner });

  await page.goto(
    `http://127.0.0.1:${appPort}/index.html?elabURL=http://127.0.0.1:${elabPort}/api/v2/`,
    { waitUntil: 'domcontentloaded' }
  );
  await page.waitForFunction(() => (
    Boolean(window.showTab)
    && Boolean(window.Elab2ArcStore)
    && Boolean(window.Elab2ArcRedesign)
    && Boolean(window.Elab2ArcAgentUI)
    && Boolean(window.Elab2ArcAgentSessionStore)
    && Boolean(window.Elab2ArcConversionPipeline)
    && Boolean(window.Elab2ArcAltInputConvert)
  ));

  return pageErrors;
}

async function seedProjectsAndSelectArc(page, arcName = 'arabidopsis-stress-arc') {
  await page.evaluate(({ datahubPort, arcName }) => {
    const base = `http://127.0.0.1:${datahubPort}`;
    const projects = [
      {
        id: 101,
        name: 'arabidopsis-stress-arc',
        namespace: { full_path: 'alice', name: 'alice' },
        visibility: 'private',
        http_url_to_repo: `${base}/alice/arabidopsis-stress-arc.git`,
        web_url: `${base}/alice/arabidopsis-stress-arc`,
        default_branch: 'main'
      },
      {
        id: 102,
        name: 'catalysis-screen-arc',
        namespace: { full_path: 'alice', name: 'alice' },
        visibility: 'internal',
        http_url_to_repo: `${base}/alice/catalysis-screen-arc.git`,
        web_url: `${base}/alice/catalysis-screen-arc`,
        default_branch: 'main'
      }
    ];
    window.userProjects = projects;
    const tbody = document.getElementById('userProjectsTable');
    if (tbody && window.Elab2ArcTables && typeof window.Elab2ArcTables.renderProjectRows === 'function') {
      tbody.innerHTML = window.Elab2ArcTables.renderProjectRows(projects);
      window.dispatchEvent(new CustomEvent('elab2arc:projects-rendered'));
    }
    const chosen = projects.find((p) => p.name === arcName) || projects[0];
    const row = document.querySelector(`#userProjectsTable tr.arc-project-row[data-arc-name="${chosen.name}"]`);
    if (row && window.Elab2ArcRedesign && typeof window.Elab2ArcRedesign.selectArcFromRow === 'function') {
      window.Elab2ArcRedesign.selectArcFromRow(row);
    } else {
      window.Elab2ArcStore.getState().setArcTarget({
        name: chosen.name,
        gitUrl: chosen.http_url_to_repo,
        webUrl: chosen.web_url,
        targetPath: `${chosen.name}/assays`,
        targetMode: 'assays'
      });
    }
  }, { datahubPort, arcName });
}

test('Test 1: 3-Way Conversion Policy toggles skip / all / improve and updates store + #startConversionReason', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = await bootstrapPage(page);

  try {
    // Prevent background sync check from hitting mock DataHUB git clone endpoint (404)
    // while we test the 3-way policy transitions against a deterministic checked snapshot.
    await page.evaluate(() => {
      window.scheduleArcSyncCheck = () => {};
      window.checkArcForChanges = async () => null;
      window.showTab('arcTab');
    });
    await seedProjectsAndSelectArc(page, 'arabidopsis-stress-arc');

    // Select two eLabFTW entries and seed a checked sync snapshot so both are already in ARC
    await page.evaluate(() => {
      const expInput = document.getElementById('elabExperimentid');
      if (expInput) expInput.value = '43,44';
      const store = window.Elab2ArcStore;
      store.getState().setSelection({ experiments: ['43', '44'], resources: [] });
      const arcKey = store.getState().arc.key;
      const activeModel = store.getState().getActiveModel();
      const llmEnabled = store.getState().isLlmActive();
      store.getState().setArcSyncCache(arcKey, {
        coversFullArc: true,
        checkedEntryKeys: ['experiment:43', 'experiment:44'],
        rows: [
          {
            id: '43',
            type: 'experiment',
            status: 'unchanged',
            record: {
              source: { type: 'experiment', id: '43' },
              conversion: { llmUsed: llmEnabled, llmModel: activeModel }
            }
          },
          {
            id: '44',
            type: 'experiment',
            status: 'unchanged',
            record: {
              source: { type: 'experiment', id: '44' },
              conversion: { llmUsed: llmEnabled, llmModel: activeModel }
            }
          }
        ]
      });
      window.Elab2ArcRedesign.refreshAll();
    });

    await expect(page.locator('#alreadyConvertedRadioGroup')).toBeVisible();
    await expect(page.locator('#skipUnchangedRadio')).toBeVisible();
    await expect(page.locator('#reconvertAllRadio')).toBeVisible();
    await expect(page.locator('#improveLastRadio')).toBeVisible();

    // Default: skip
    await expect(page.locator('#skipUnchangedRadio')).toBeChecked();
    expect(await page.evaluate(() => window.Elab2ArcStore.getState().unchangedHandling)).toBe('skip');
    await expect(page.locator('#startConversionReason')).toContainText(/up to date|skip/i);

    // Toggle to Renew ('all')
    await page.locator('#reconvertAllRadio').check();
    expect(await page.evaluate(() => window.Elab2ArcStore.getState().unchangedHandling)).toBe('all');
    expect(await page.evaluate(() => document.getElementById('incrementalSyncSwitch').checked)).toBe(false);
    await expect(page.locator('#startConversionReason')).toContainText(/2 entries will convert|renew conversion/i);

    // Toggle to Improve last ('improve')
    await page.locator('#improveLastRadio').check();
    expect(await page.evaluate(() => window.Elab2ArcStore.getState().unchangedHandling)).toBe('improve');
    expect(await page.evaluate(() => document.getElementById('incrementalSyncSwitch').checked)).toBe(false);
    await expect(page.locator('#startConversionReason')).toContainText(/improve last conversion/i);

    // Toggle back to No convert ('skip')
    await page.locator('#skipUnchangedRadio').check();
    expect(await page.evaluate(() => window.Elab2ArcStore.getState().unchangedHandling)).toBe('skip');
    expect(await page.evaluate(() => document.getElementById('incrementalSyncSwitch').checked)).toBe(true);
    await expect(page.locator('#startConversionReason')).toContainText(/up to date|skip/i);

    expect(pageErrors, 'Unexpected pageerror(s) in Test 1').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Test 2: Multi-Entry Switcher + Select-and-Quote + Post-Conversion Refine + Learned Memory persistence', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = await bootstrapPage(page);

  const entryA = buildEntryASession();
  const entryB = buildEntryBSession();

  try {
    // Clear learned memory before starting
    await page.evaluate(() => {
      localStorage.removeItem('elab2arc_user_feedback_memory_v1');
      window.Elab2ArcAgentSessionStore.clearSessions();
      window.Elab2ArcAgentSessionStore.clearLearnedInstructions();
    });

    // Seed Entry A & Entry B into Elab2ArcAgentSessionStore and open #statusModal via real ensureAgentPanelController(true)
    await page.evaluate(({ entryA, entryB }) => {
      const diffA = window.Elab2ArcTables.renderChangedEntryDiffHtml({
        mdStatus: 'modified',
        isaStatus: 'modified',
        isaRelPath: 'assays/Assay_43/isa.assay.xlsx',
        isaDiff: {
          changed: true,
          summary: 'Salt Stress Treatment: ~1 cell(s)',
          sheetDiffs: [{
            sheet: 'Salt Stress Treatment',
            status: 'modified',
            diffRows: [
              ['@@', 'Input [Sample Name]', 'Factor [NaCl Concentration]', 'Output [Sample Name]'],
              ['->', 'Col0_Salt_1', '100 mM->150 mM', 'Col0_Salt_1_leaf']
            ]
          }]
        }
      });
      const diffB = window.Elab2ArcTables.renderChangedEntryDiffHtml({
        mdStatus: 'new',
        isaStatus: 'new',
        isaRelPath: 'assays/Assay_44/isa.assay.xlsx',
        isaDiff: {
          changed: true,
          summary: 'RNA Extraction: +2 row(s)',
          sheetDiffs: [{
            sheet: 'RNA Extraction',
            status: 'new',
            diffRows: [
              ['@@', 'Input [Sample Name]', 'Parameter [Instrument]', 'Output [Sample Name]'],
              ['+', 'RNA_Lib_A1', 'Illumina NovaSeq 6000', 'Seq_Reads_A1.fastq.gz']
            ]
          }]
        }
      });

      const store = window.Elab2ArcAgentSessionStore;
      store.upsertSession(entryA.key, { ...entryA, diffHtml: diffA });
      store.upsertSession(entryB.key, { ...entryB, diffHtml: diffB });

      const ctrl = window.Elab2ArcConversionPipeline.ensureAgentPanelController(true);
      ctrl.renderEntrySwitcher();
      ctrl.enterPostConversionMode(entryA.key);

      window.bootstrap.Modal.getOrCreateInstance(document.getElementById('statusModal')).show();
    }, { entryA, entryB });

    await page.waitForSelector('#statusModal.show');
    await expect(page.locator('#agentEntrySwitcherWrap')).toBeVisible();
    await expect(page.locator('#agentEntrySwitcher button.agent-entry-pill')).toHaveCount(2);

    // Click Entry B -> verify stream, timeline, ISA table, changes, and metadata all restore Entry B
    await page.locator(`#agentEntrySwitcher button.agent-entry-pill[data-session-key="${entryB.key}"]`).click();
    await expect(page.locator('#agentRunTitle')).toContainText('Assay 44: RNA-Seq Library Prep');
    await expect(page.locator('#agentLiveStreamPre')).toContainText('Illumina NovaSeq 6000');
    await expect(page.locator('#agentTimelineFeed')).toContainText('Submitted 2 RNA libraries');
    await expect(page.locator('#agentDraftTablesContainer')).toContainText('RNA_Lib_A1');
    await expect(page.locator('#agentChangesContainer')).toContainText('Assay 44: RNA-Seq Library Prep');
    await expect(page.locator('#metadataContent')).toContainText('conv-entry-44-rnaseq');

    // Click Entry A -> verify stream, timeline, ISA table, changes, and metadata all restore Entry A
    await page.locator(`#agentEntrySwitcher button.agent-entry-pill[data-session-key="${entryA.key}"]`).click();
    await expect(page.locator('#agentRunTitle')).toContainText('Assay 43: Arabidopsis Salt Stress');
    await expect(page.locator('#agentLiveStreamPre')).toContainText('NCBITaxon:3702');
    await expect(page.locator('#agentTimelineFeed')).toContainText('Resolved NCBITaxon:3702');
    await expect(page.locator('#agentDraftTablesContainer')).toContainText('Col0_Salt_1');
    await expect(page.locator('#agentChangesContainer')).toContainText('Assay 43: Arabidopsis Salt Stress');
    await expect(page.locator('#metadataContent')).toContainText('conv-entry-43-salt');

    // Switch to the second sheet ("Salt Stress Treatment") so we can quote a rich parameter/factor cell & row
    await page.locator('#agentDraftTablesContainer .sheet-tab').nth(1).click();
    await expect(page.locator('#agentDraftTablesContainer .excel-table')).toContainText('150 mM');

    // Verify no robot emoji in Agent Workspace header
    await expect(page.locator('#agentActivityHeading')).not.toContainText('🤖');

    // Verify #statusModal opens full-screen and toggles to compact + back
    await expect(page.locator('#statusModalDialog')).toHaveClass(/(^|\s)modal-fullscreen(\s|$)/);
    const fsBox = await page.locator('#statusModalDialog').boundingBox();
    expect(fsBox.width).toBeGreaterThanOrEqual(1420);
    await page.locator('#statusModalFullscreenBtn').click();
    await expect(page.locator('#statusModalDialog')).not.toHaveClass(/(^|\s)modal-fullscreen(\s|$)/);
    await expect(page.locator('#statusModalDialog')).toHaveClass(/(^|\s)modal-xl(\s|$)/);
    await page.locator('#statusModalFullscreenBtn').click();
    await expect(page.locator('#statusModalDialog')).toHaveClass(/(^|\s)modal-fullscreen(\s|$)/);

    // Clicking Quote stream / Quote prompt with NO mouse selection must NOT add any chips
    await page.evaluate(() => { window.getSelection()?.removeAllRanges?.(); });
    await page.locator('#agentQuoteStreamBtn').click();
    await page.locator('#agentQuotePromptBtn').click();
    await expect(page.locator('#agentQuoteChips .agent-quote-chip')).toHaveCount(0);

    // Select-and-quote: click a column header, a table cell, a row header, and highlight exact text in #agentLiveStreamPre -> 4 removable chips
    await page.locator('#agentDraftTablesContainer th.agent-quotable-col .agent-th-label').nth(2).click();
    await page.locator('#agentDraftTablesContainer td.agent-quotable-cell').nth(2).click();
    await page.locator('#agentDraftTablesContainer td.agent-quotable-row').nth(1).click();
    await page.evaluate(() => {
      const pre = document.getElementById('agentLiveStreamPre');
      const txtNode = pre?.firstChild;
      const needle = 'NaCl Concentration = 150 mM';
      const idx = txtNode ? txtNode.textContent.indexOf(needle) : -1;
      if (txtNode && idx >= 0) {
        const range = document.createRange();
        range.setStart(txtNode, idx);
        range.setEnd(txtNode, idx + needle.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });
    await page.locator('#agentQuoteStreamBtn').click();

    const chips = page.locator('#agentQuoteChips .agent-quote-chip');
    await expect(chips).toHaveCount(4);
    await expect(page.locator('#agentQuoteChips .agent-quote-chip-remove')).toHaveCount(4);
    await expect(chips.nth(0)).toContainText('Col "Parameter [Temperature]"');
    await expect(chips.nth(3)).toContainText('NaCl Concentration = 150 mM');

    // Post-conversion refine bar must be ENABLED and read "✨ Refine & Update ARC"
    await expect(page.locator('#agentSteerInput')).toBeEnabled();
    await expect(page.locator('#agentSteerQueueBtn')).toBeEnabled();
    await expect(page.locator('#agentSteerQueueBtn')).toHaveText('✨ Refine & Update ARC');

    // Spy on onPostConvertRefine while keeping onSwitchEntry intact
    await page.evaluate(() => {
      window.__refinePayloads = [];
      const ctrl = window.Elab2ArcConversionPipeline.ensureAgentPanelController(true);
      ctrl.setCallbacks({
        onPostConvertRefine: async (payload) => {
          window.__refinePayloads.push(payload);
          return true;
        }
      });
    });

    const refineText = 'Split Salt Stress into Acclimation and 150 mM NaCl Exposure steps';
    await page.fill('#agentSteerInput', refineText);
    await page.click('#agentSteerQueueBtn');

    // Wait for async spy to resolve & controls to re-enable
    await page.waitForFunction(() => Array.isArray(window.__refinePayloads) && window.__refinePayloads.length === 1);
    const payload = await page.evaluate(() => window.__refinePayloads[0]);
    expect(payload.entryKey).toBe(entryA.key);
    expect(payload.instruction).toBe(refineText);
    expect(payload.quotes).toHaveLength(4);
    expect(payload.quotes.map((q) => q.kind)).toEqual(['column', 'cell', 'row', 'stream']);
    expect(payload.formattedInstruction).toContain('Table column (');
    expect(payload.formattedInstruction).toContain('Table cell (');
    expect(payload.formattedInstruction).toContain('Table row (');
    expect(payload.formattedInstruction).toContain('Agent stream:');
    expect(payload.formattedInstruction).toContain(refineText);

    // Opt-in memory: submitting refinement must NOT auto-save to memory; instead it goes into Recent Prompt History
    // until user explicitly clicks "+ Personal" on the timeline bubble!
    await expect(page.locator('#agentLearnedCountBadge')).toHaveText('0');
    await expect(page.locator('#agentLearnedMemoryDetails')).toHaveClass(/d-none/);
    const optInPersonalBtn = page.locator('#agentTimelineFeed .agent-save-memory-btn[data-memory-scope="personal"]').last();
    await expect(optInPersonalBtn).toBeVisible();
    await optInPersonalBtn.click();

    // After explicit opt-in, learned memory drawer updates with count = 1 and persists in localStorage
    await expect(page.locator('#agentLearnedMemoryDetails')).toBeVisible();
    await expect(page.locator('#agentLearnedCountBadge')).toHaveText('1');
    const storedRaw = await page.evaluate(() => localStorage.getItem('elab2arc_user_feedback_memory_v1'));
    expect(storedRaw).toContain(refineText);

    // Open learned drawer + add 2 quote chips so Desktop Screenshot #2 showcases ALL workspace features simultaneously
    if (SCREENSHOT_DIR) {
      await page.evaluate(({ key }) => {
        window.Elab2ArcAgentSessionStore.upsertSession(key, { status: 'refined' });
        const ctrl = window.Elab2ArcConversionPipeline.ensureAgentPanelController(true);
        ctrl.loadSession(key);
        ctrl.enterPostConversionMode(key);
        const learned = document.getElementById('agentLearnedMemoryDetails');
        if (learned) learned.open = true;
      }, { key: entryA.key });
      await page.locator('#agentDraftTablesContainer .sheet-tab').nth(1).click();
      await page.locator('#agentDraftTablesContainer td.agent-quotable-cell').nth(2).click();
      await page.evaluate(() => {
        const pre = document.getElementById('agentLiveStreamPre');
        const txtNode = pre?.firstChild;
        const needle = 'NaCl Concentration = 150 mM';
        const idx = txtNode ? txtNode.textContent.indexOf(needle) : -1;
        if (txtNode && idx >= 0) {
          const range = document.createRange();
          range.setStart(txtNode, idx);
          range.setEnd(txtNode, idx + needle.length);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      });
      await page.locator('#agentQuoteStreamBtn').click();
      await expect(page.locator('#agentQuoteChips .agent-quote-chip')).toHaveCount(2);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop-agent-workspace-refine.png') });
    }

    // Verify wide 6-sheet, 20-column ISA table scrolls horizontally and supports real mouse drag column resize
    await page.evaluate(() => {
      const wideDraft = {
        samples: Array.from({ length: 5 }, (_, i) => ({
          name: `Sample_${i + 1}`,
          characteristics: Array.from({ length: 18 }, (_, c) => ({
            category: `Characteristic_${c + 1}`,
            value: `Val_${i + 1}_${c + 1}`
          }))
        })),
        protocols: Array.from({ length: 5 }, (_, p) => ({
          name: `Step_${p + 1}`,
          inputs: ['Sample_1', 'Sample_2', 'Sample_3', 'Sample_4', 'Sample_5'],
          outputs: [`Out_${p}_1`, `Out_${p}_2`, `Out_${p}_3`, `Out_${p}_4`, `Out_${p}_5`],
          parameters: Array.from({ length: 16 }, (_, k) => ({ name: `Param_${k + 1}`, value: `${k + 1}`, unit: 'mM' }))
        }))
      };
      window.Elab2ArcAgentSessionStore.upsertSession('elabftw:experiment:70', {
        title: 'Wide 6-Sheet Assay',
        status: 'done',
        draft: wideDraft
      });
      const ctrl = window.Elab2ArcConversionPipeline.ensureAgentPanelController(true);
      ctrl.loadSession('elabftw:experiment:70');
    });

    const scrollMetrics = await page.evaluate(() => {
      const sc = document.querySelector('#agentDraftTablesContainer .excel-sheet-container');
      const ths = Array.from(document.querySelectorAll('#agentDraftTablesContainer thead th'));
      return {
        scrollWidth: sc ? sc.scrollWidth : 0,
        clientWidth: sc ? sc.clientWidth : 0,
        thCount: ths.length,
        firstDataThWidth: ths[1] ? ths[1].getBoundingClientRect().width : 0
      };
    });
    expect(scrollMetrics.thCount).toBeGreaterThanOrEqual(20);
    expect(scrollMetrics.scrollWidth).toBeGreaterThan(scrollMetrics.clientWidth + 400);
    expect(scrollMetrics.firstDataThWidth).toBeGreaterThanOrEqual(115);

    // Drag first column resizer right by +90px in real Chromium
    const resizerBox = await page.locator('#agentDraftTablesContainer .agent-col-resizer').first().boundingBox();
    expect(resizerBox).not.toBeNull();
    const beforeW = scrollMetrics.firstDataThWidth;
    await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + resizerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(resizerBox.x + resizerBox.width / 2 + 90, resizerBox.y + resizerBox.height / 2, { steps: 6 });
    await page.mouse.up();
    const afterW = await page.evaluate(() => {
      const th = document.querySelectorAll('#agentDraftTablesContainer thead th')[1];
      return th ? th.getBoundingClientRect().width : 0;
    });
    expect(afterW).toBeGreaterThanOrEqual(beforeW + 70);
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop-wide-isa-fullscreen.png') });
    }

    // Verify learned memory persists across full page reload and supports item deletion
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.Elab2ArcConversionPipeline) && Boolean(window.Elab2ArcAgentSessionStore));
    await page.evaluate(({ entryA }) => {
      window.Elab2ArcAgentSessionStore.upsertSession(entryA.key, entryA);
      const ctrl = window.Elab2ArcConversionPipeline.ensureAgentPanelController(true);
      ctrl.enterPostConversionMode(entryA.key);
      window.bootstrap.Modal.getOrCreateInstance(document.getElementById('statusModal')).show();
      const learned = document.getElementById('agentLearnedMemoryDetails');
      if (learned) learned.open = true;
    }, { entryA });

    await page.waitForSelector('#statusModal.show');
    await expect(page.locator('#agentLearnedCountBadge')).toHaveText('1');
    await expect(page.locator('#agentLearnedList .agent-learned-item')).toHaveCount(1);
    await expect(page.locator('#agentLearnedList')).toContainText(refineText);

    // Delete the learned item and verify both DOM and localStorage update cleanly
    await page.locator('#agentLearnedList .agent-learned-delete-btn').first().click();
    await expect(page.locator('#agentLearnedCountBadge')).toHaveText('0');
    await expect(page.locator('#agentLearnedMemoryDetails')).toHaveClass(/d-none/);
    const afterDelete = await page.evaluate(() => JSON.parse(localStorage.getItem('elab2arc_user_feedback_memory_v1') || '[]'));
    expect(afterDelete).toHaveLength(0);

    expect(pageErrors, 'Unexpected pageerror(s) in Test 2').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Test 3: Unified .eln upload & Kadi4Mat -> ARCs tab summary, 3-way policy, and unified #statusModal launch', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = await bootstrapPage(page);

  try {
    // 3A. Upload sample .eln archive via #extFileInput
    await page.evaluate(() => window.showTab('elabftwTab'));
    await page.locator('#sourceCardFile').click();
    await expect(page.locator('#sourcePanelFile')).toBeVisible();

    await page.setInputFiles('#extFileInput', sampleElnPath);
    await expect(page.locator('#filePreviewPanel')).toBeVisible();
    await expect(page.locator('#filePreviewEntriesTable tr')).toHaveCount(2);
    await expect(page.locator('#filePreviewEntriesTable')).toContainText('Enzyme Kinetics Assay');
    await expect(page.locator('#filePreviewEntriesTable')).toContainText('Buffer Calibration Curve');
    await expect(page.locator('#extContinueToArcBtn')).toBeEnabled();

    // Switch to ARCs tab via Continue to ARCs tab button
    await page.locator('#extContinueToArcBtn').click();
    await expect(page.locator('#arcTab')).toBeVisible();
    await expect(page.locator('#arcSelectedEntriesSummary')).toContainText('.eln / File Import');
    await expect(page.locator('#arcSelectedEntriesSummary')).toContainText('Enzyme Kinetics Assay');

    // Select an ARC -> Step 3 3-way options appear & #startConversionBtn enables
    await seedProjectsAndSelectArc(page, 'arabidopsis-stress-arc');
    await expect(page.locator('#alreadyConvertedRadioGroup')).toBeVisible();
    await expect(page.locator('#skipUnchangedRadio')).toBeVisible();
    await expect(page.locator('#reconvertAllRadio')).toBeVisible();
    await expect(page.locator('#improveLastRadio')).toBeVisible();
    await expect(page.locator('#startConversionBtn')).toBeEnabled();
    await expect(page.locator('#startConversionReason')).toContainText('.eln / File');

    // Capture Desktop Screenshot #1: ARCs tab with .eln loaded + 3-way policy radios
    if (SCREENSHOT_DIR) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop-arcs-eln-3way-policy.png'), fullPage: true });
    }

    // Click #startConversionBtn on .eln input -> verify unified #statusModal opens (not just #extLogPanel)
    await page.evaluate(() => {
      // Run real Elab2ArcAltInputConvert.runConversion() with local memfs git init & stubbed remote push + fast mock LLM
      window.Elab2ArcStore.getState().setLlmEnabled(false);
      window.datahubClone = async (url, gitRoot) => {
        const mfs = window.FS.fs;
        if (!mfs.existsSync(gitRoot)) mfs.mkdirSync(gitRoot, { recursive: true });
        for (const d of ['assays', 'studies', 'workflows', 'runs']) {
          const p = `${gitRoot}/${d}`;
          if (!mfs.existsSync(p)) mfs.mkdirSync(p, { recursive: true });
        }
        await window.git.init({ fs: mfs, dir: gitRoot, defaultBranch: 'main' });
        await window.git.addRemote({ fs: mfs, dir: gitRoot, remote: 'origin', url });
        await mfs.promises.writeFile(`${gitRoot}/README.md`, '# arabidopsis-stress-arc\n');
        await window.git.add({ fs: mfs, dir: gitRoot, filepath: 'README.md' });
        await window.git.commit({
          fs: mfs,
          dir: gitRoot,
          message: 'Initial ARC',
          author: { name: 'Tester', email: 'test@local' }
        });
      };
      window.safePushToRemote = async () => ({ ok: true, attempts: 1 });
      if (window.Elab2ArcGitPush && typeof window.Elab2ArcGitPush.pushWithoutForce === 'function') {
        window.Elab2ArcGitPush.pushWithoutForce = async () => ({ ok: true, attempts: 1 });
      }
      if (window.Elab2ArcGitSafePush && typeof window.Elab2ArcGitSafePush.safePush === 'function') {
        window.Elab2ArcGitSafePush.safePush = async () => ({ ok: true, attempts: 1 });
      }
    });

    await page.locator('#startConversionBtn').click();
    await page.waitForSelector('#statusModal.show', { timeout: 20000 });
    await expect(page.locator('#statusModalLabel')).toContainText('Conversion Status');
    await page.waitForFunction(
      () => /Done\. Converted 2 entry\(s\)/.test(document.getElementById('pbarLabel')?.textContent || ''),
      null,
      { timeout: 30000 }
    );
    await expect(page.locator('#extLogPanel')).toContainText('Committed and pushed isa.investigation.xlsx');

    // Close #statusModal cleanly
    await page.locator('#statusModal .btn-close').click();
    await page.waitForSelector('#statusModal.show', { state: 'hidden' });

    // 3B. Test Kadi4Mat connect + select -> ARCs tab displays Kadi4Mat records, #kadiContinueToArcBtn & #startConversionBtn enable & dispatch
    await page.evaluate(() => window.showTab('elabftwTab'));
    await page.locator('#sourceCardOtherEln').click();
    await expect(page.locator('#sourcePanelOtherEln')).toBeVisible();

    await page.fill('#kadiInstanceUrl', `http://127.0.0.1:${kadiPort}`);
    await page.fill('#kadiTokenInput', 'kadi-test-pat-999');
    await page.click('#kadiConnectBtn');
    await expect(page.locator('#kadiStatusMsg')).toContainText('2 record(s) loaded', { timeout: 15000 });

    const kadiCb = page.locator('#kadiRecordsTable input.kadi-record-checkbox[data-record-id="501"]');
    await kadiCb.check();
    await expect(page.locator('#kadiContinueToArcBtn')).toBeEnabled();

    await page.locator('#kadiContinueToArcBtn').click();
    await expect(page.locator('#arcTab')).toBeVisible();
    await expect(page.locator('#arcSelectedEntriesSummary')).toContainText('Kadi4Mat');
    await expect(page.locator('#arcSelectedEntriesSummary')).toContainText('Catalysis Screen Pd/C 60C');
    await expect(page.locator('#startConversionBtn')).toBeEnabled();
    await expect(page.locator('#startConversionReason')).toContainText('Kadi4Mat');

    // Verify #startConversionBtn dispatches cleanly to convertSelectedKadiRecords()
    await page.evaluate(() => {
      window.__kadiDispatchCount = 0;
      const orig = window.Elab2ArcAltInputConvert.convertSelectedKadiRecords;
      window.Elab2ArcAltInputConvert.convertSelectedKadiRecords = async () => {
        window.__kadiDispatchCount += 1;
        return orig ? true : false;
      };
    });
    await page.locator('#startConversionBtn').click();
    expect(await page.evaluate(() => window.__kadiDispatchCount)).toBe(1);

    expect(pageErrors, 'Unexpected pageerror(s) in Test 3').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Test 4: Mobile (390x844) layout & zero horizontal overflow on ARCs tab (.eln + 3-way radios) and #statusModal Agent Workspace', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true
  });
  const page = await context.newPage();
  const pageErrors = await bootstrapPage(page, { dismissBanner: false });

  const assertZeroHorizontalOverflow = async (label) => {
    const dims = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      bodyScrollW: document.body.scrollWidth
    }));
    expect(dims.scrollW, `${label}: scrollWidth ${dims.scrollW} > innerWidth ${dims.innerW} + 2`).toBeLessThanOrEqual(dims.innerW + 2);
    expect(dims.bodyScrollW, `${label}: body.scrollWidth ${dims.bodyScrollW} > innerWidth ${dims.innerW} + 2`).toBeLessThanOrEqual(dims.innerW + 2);
  };

  try {
    // Load .eln file on mobile & go to ARCs tab with an ARC selected
    await page.evaluate(() => window.showTab('elabftwTab'));
    await page.locator('#sourceCardFile').click();
    await page.setInputFiles('#extFileInput', sampleElnPath);
    await expect(page.locator('#extContinueToArcBtn')).toBeEnabled();
    await page.locator('#extContinueToArcBtn').click();
    await seedProjectsAndSelectArc(page, 'arabidopsis-stress-arc');

    await expect(page.locator('#alreadyConvertedRadioGroup')).toBeVisible();
    await expect(page.locator('#improveLastRadio')).toBeVisible();
    await assertZeroHorizontalOverflow('Mobile 390x844 ARCs tab (.eln + 3-way radios)');

    // Open #statusModal Agent Workspace with 2 entries, quotable table, quote chips, refine bar & learned drawer
    const entryA = buildEntryASession();
    const entryB = buildEntryBSession();
    await page.evaluate(({ entryA, entryB }) => {
      const store = window.Elab2ArcAgentSessionStore;
      store.clearSessions();
      store.clearLearnedInstructions();
      store.upsertSession(entryA.key, entryA);
      store.upsertSession(entryB.key, entryB);
      store.recordLearnedInstruction({
        instruction: 'Always keep NaCl Concentration as a Factor column with unit mM',
        quotesSummary: 'Table cell [Salt Stress Treatment · Row 2 · Factor [NaCl Concentration]]: 150 mM',
        entryTitle: entryA.title,
        sourceType: 'elabftw',
        phase: 'post_convert'
      });

      const ctrl = window.Elab2ArcConversionPipeline.ensureAgentPanelController(true);
      ctrl.renderEntrySwitcher();
      ctrl.enterPostConversionMode(entryA.key);
      window.bootstrap.Modal.getOrCreateInstance(document.getElementById('statusModal')).show();
    }, { entryA, entryB });

    await page.waitForSelector('#statusModal.show');
    await expect(page.locator('#agentEntrySwitcher button.agent-entry-pill')).toHaveCount(2);

    // Click a table cell + select text in stream & quote so chips render, and expand learned drawer
    await page.locator('#agentDraftTablesContainer td.agent-quotable-cell').first().click();
    await page.evaluate(() => {
      const pre = document.getElementById('agentLiveStreamPre');
      const txtNode = pre?.firstChild;
      const needle = 'Arabidopsis thaliana';
      const idx = txtNode ? txtNode.textContent.indexOf(needle) : -1;
      if (txtNode && idx >= 0) {
        const range = document.createRange();
        range.setStart(txtNode, idx);
        range.setEnd(txtNode, idx + needle.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });
    await page.locator('#agentQuoteStreamBtn').click();
    await expect(page.locator('#agentQuoteChips .agent-quote-chip')).toHaveCount(2);

    await page.evaluate(() => {
      const learned = document.getElementById('agentLearnedMemoryDetails');
      if (learned) learned.open = true;
    });
    await expect(page.locator('#agentLearnedList .agent-learned-item')).toHaveCount(1);
    await expect(page.locator('#agentSteerInput')).toBeEnabled();
    await expect(page.locator('#agentSteerQueueBtn')).toHaveText('✨ Refine & Update ARC');

    await assertZeroHorizontalOverflow('Mobile 390x844 #statusModal Agent Workspace');

    // Verify key interactive controls stay within 390px viewport width
    for (const selector of [
      '#agentEntrySwitcherWrap',
      '#agentQuoteChips',
      '#agentSteerInput',
      '#agentSteerQueueBtn',
      '#agentLearnedMemoryDetails'
    ]) {
      const box = await page.locator(selector).first().boundingBox();
      expect(box, `${selector} missing boundingBox`).not.toBeNull();
      expect(box.x, `${selector} left ${box.x} < 0`).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, `${selector} right ${box.x + box.width} > 392`).toBeLessThanOrEqual(392);
    }

    if (SCREENSHOT_DIR) {
      await page.evaluate(() => {
        const statusCollapse = document.getElementById('submitStatus');
        if (statusCollapse && statusCollapse.classList.contains('show')) {
          statusCollapse.classList.remove('show');
        }
        const streamDetails = document.getElementById('agentLiveStreamDetails');
        if (streamDetails) streamDetails.open = false;
        const modal = document.getElementById('statusModal');
        const body = modal ? modal.querySelector('.modal-body') : null;
        const target = document.getElementById('agentEntrySwitcherWrap');
        if (modal && target) {
          target.scrollIntoView({ block: 'start', behavior: 'instant' });
        }
        if (body && body.scrollHeight > body.clientHeight) {
          body.scrollTop = Math.min(body.scrollHeight - body.clientHeight, 330);
        } else if (modal && modal.scrollHeight > modal.clientHeight) {
          modal.scrollTop = Math.min(modal.scrollHeight - modal.clientHeight, 330);
        }
      });
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-agent-workspace.png') });
    }

    expect(pageErrors, 'Unexpected pageerror(s) in Test 4').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Test 5: Opt-in Memory & Warning Feedback, Prompt History popover, Prompt Editor Memory tab, and callable /mcp-tool-name live monitor', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = await bootstrapPage(page);

  // Mock https://mcp.dataplan.top/mcp for live tools/list and tools/call
  await page.route('https://mcp.dataplan.top/mcp', async (route) => {
    const body = route.request().postDataJSON() || {};
    if (body.method === 'tools/list') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: body.id || 1,
          result: {
            tools: [
              { name: 'get_ontology_term_suggestions', description: 'Suggest ontology terms for a query' },
              { name: 'link_and_validate_arc_workflow', description: 'Link and validate active ARC draft' }
            ]
          }
        })
      });
      return;
    }
    if (body.method === 'tools/call') {
      const toolName = body.params?.name || '';
      const args = body.params?.arguments || {};
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: body.id || 2,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                tool: toolName,
                query: args.query || '',
                suggestions: [
                  { label: 'drought stress', accession: 'PECO:0007404', ontology: 'PECO' },
                  { label: 'water deprivation', accession: 'GO:0009414', ontology: 'GO' }
                ]
              })
            }]
          }
        })
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  try {
    const entryA = buildEntryASession();
    await page.evaluate(({ entryA }) => {
      const store = window.Elab2ArcAgentSessionStore;
      store.clearSessions();
      store.clearLearnedInstructions();
      store.clearPromptHistory();
      store.upsertSession(entryA.key, entryA);

      const ctrl = window.Elab2ArcConversionPipeline.ensureAgentPanelController(true);
      ctrl.renderEntrySwitcher();
      ctrl.enterPostConversionMode(entryA.key);
      window.bootstrap.Modal.getOrCreateInstance(document.getElementById('statusModal')).show();

      // Record a prompt into recent prompt history and attach warning-reduction feedback
      const msg = store.recordUserMessage(entryA.key, {
        text: 'Split NaCl concentration and incubation duration into separate unitized columns',
        phase: 'post_convert',
        warningsBefore: 4
      });
      ctrl.recordWarningFeedback({
        sessionKey: entryA.key,
        historyId: msg.historyId,
        instruction: msg.text,
        warningsBefore: 4,
        warningsAfter: 1,
        resolvedCodes: ['MISSING_UNIT', 'MERGED_PARAM'],
        remainingCodes: ['LOW_COVERAGE']
      });
    }, { entryA });

    await page.waitForSelector('#statusModal.show');

    // 1. Warning-reduction feedback card visible & memory count STILL 0 (opt-in!)
    const warnCard = page.locator('#agentTimelineFeed .agent-warning-feedback');
    await expect(warnCard).toBeVisible();
    await expect(warnCard).toContainText('Warnings reduced: 4 → 1 (-3)');
    await expect(warnCard).toContainText('MISSING_UNIT');
    await expect(page.locator('#agentLearnedCountBadge')).toHaveText('0');

    // 2. Open Short Prompt History popover from input bar -> check impact badge, click Use, then promote to Personal memory
    await page.locator('#agentPromptHistoryBtn').click();
    const pop = page.locator('#agentPromptHistoryPopover');
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('4→1 warnings (-3)');
    await pop.locator('.agent-history-use-btn').first().click();
    await expect(page.locator('#agentSteerInput')).toHaveValue('Split NaCl concentration and incubation duration into separate unitized columns');

    await page.locator('#agentPromptHistoryBtn').click();
    await pop.locator('.agent-history-promote-btn').first().click();
    await expect(page.locator('#agentLearnedCountBadge')).toHaveText('1');
    await page.locator('#agentPromptHistoryCloseBtn').click();

    // 3. Open Memory tab inside #promptEditorModal right from #agentEditMemoryBtn
    await page.evaluate(() => {
      const details = document.getElementById('agentLearnedMemoryDetails');
      if (details) details.open = true;
    });
    await page.locator('#agentEditMemoryBtn').click();
    await page.waitForSelector('#promptEditorModal.show');
    await expect(page.locator('#promptMemory')).toHaveClass(/active/);
    await expect(page.locator('#promptMemoryTabBadge')).toHaveText('1');
    await expect(page.locator('#promptMemoryList .prompt-memory-item')).toHaveCount(1);

    // Add a new rule & edit it inline inside Prompt Editor Memory tab
    await page.fill('#promptMemoryNewInput', 'Prefer OBI accessions for assay protocols');
    await page.click('#promptMemoryAddBtn');
    await expect(page.locator('#promptMemoryTabBadge')).toHaveText('2');
    const firstEdit = page.locator('#promptMemoryList .prompt-memory-edit-input').first();
    await firstEdit.fill('Prefer OBI and NCIT accessions for assay protocols');
    await page.locator('#promptMemoryList .prompt-memory-save-btn').first().click();

    // Verify Full Prompt Preview includes active memory block
    await page.locator('#fullPrompt-tab').click();
    await expect(page.locator('#fullPromptPreview')).toHaveValue(/Prefer OBI and NCIT accessions for assay protocols/);

    // Close Prompt Editor modal to return to #statusModal
    await page.locator('#promptEditorModal .btn-close').click();
    await page.waitForSelector('#promptEditorModal.show', { state: 'hidden' });

    // 4. Invoke callable /mcp-tool-name with autocomplete and real-time monitor card
    await page.fill('#agentSteerInput', '');
    await page.locator('#agentMcpPaletteBtn').click();
    await expect(page.locator('#agentSlashSuggestMenu')).toBeVisible();
    await page.fill('#agentSteerInput', '/get_ontology');
    await expect(page.locator('#agentSlashSuggestMenu .agent-slash-item')).toHaveCount(1);
    await expect(page.locator('#agentSteerQueueBtn')).toContainText('Run MCP');

    await page.fill('#agentSteerInput', '/get_ontology_term_suggestions drought stress');
    await page.locator('#agentSteerQueueBtn').click();

    const mcpCard = page.locator('#agentTimelineFeed .agent-mcp-card');
    await expect(mcpCard).toBeVisible();
    await expect(mcpCard).toHaveAttribute('data-mcp-status', 'completed', { timeout: 10000 });
    await expect(mcpCard).toContainText('PECO:0007404');
    await expect(page.locator('#agentLiveStreamPre')).toContainText('[MCP] ✓ /get_ontology_term_suggestions');

    // Quote MCP result into prompt input chips
    await mcpCard.locator('.agent-mcp-quote-btn').click();
    await expect(page.locator('#agentQuoteChips .agent-quote-chip')).toHaveCount(1);
    await expect(page.locator('#agentQuoteChips')).toContainText('PECO:0007404');

    expect(pageErrors, 'Unexpected pageerror(s) in Test 5').toEqual([]);
  } finally {
    await context.close();
  }
});
