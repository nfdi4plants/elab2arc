// Playwright E2E suite for ARC File Explorer rich previews:
//   - Enhanced Image preview (zoom/pan/rotate/backdrop/dimensions/SVG->PNG) in docked & expanded offcanvas
//   - Sandboxed HTML preview (.graph.html allow-scripts without allow-same-origin; strict sandbox for generic HTML)
//   - Markdown & .docx document previews with raw HTML <table> + Markdown pipe tables + Word <w:tbl> + relative images
//   - Rich Agentic JSON visualizations (.elab2arc.json Workflow/ISA Tables/Samples&Ontologies/Raw, latest.json Telemetry/Trace, project-memory.json, generic JSON Tree)
//   - Mobile 390x844 zero horizontal overflow
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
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

async function buildSampleDocxBase64() {
  const zip = new JSZip();
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chlorophyll Fluorescence SOP</w:t></w:r></w:p>
        <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Instrument:</w:t></w:r><w:r><w:t> Dual-PAM-100 at 22 C.</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:trPr><w:tblHeader/></w:trPr>
            <w:tc><w:p><w:r><w:t>Sample</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Fv/Fm</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>PAR (umol/m2/s)</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Col0_Ctrl</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>0.82</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>120</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`);
  return zip.generateAsync({ type: 'base64' });
}

let appSrv, appPort, sampleDocxB64;

test.beforeAll(async () => {
  ({ server: appSrv, port: appPort } = await startStaticServer(APP_ROOT));
  sampleDocxB64 = await buildSampleDocxBase64();
  if (SCREENSHOT_DIR) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
});

test.afterAll(async () => {
  if (appSrv) appSrv.close();
});

async function seedExplorerArc(page, docxBase64) {
  await page.evaluate((docxB64) => {
    const mfs = window.FS.fs;
    const ensureDir = (d) => { if (!mfs.existsSync(d)) mfs.mkdirSync(d, { recursive: true }); };
    ensureDir('demo-arc/assays/SaltStress/protocols');
    ensureDir('demo-arc/assays/SaltStress/elab2arc-metadata');
    ensureDir('demo-arc/elab2arc-metadata');

    // 1. Real 1x1 PNG + crisp SVG diagram
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAHklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const pngBin = Uint8Array.from(atob(pngB64), (c) => c.charCodeAt(0));
    mfs.writeFileSync('demo-arc/assays/SaltStress/protocols/workflow.png', pngBin);

    const svgStr = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="#ecfeff" rx="10"/><text x="20" y="65" font-size="18" fill="#0e7490">Salt Stress Workflow</text></svg>';
    mfs.writeFileSync('demo-arc/assays/SaltStress/protocols/diagram.svg', svgStr);

    // 2. HTML files (.graph.html + untrusted report.html)
    mfs.writeFileSync('demo-arc/assays/SaltStress/protocols/exp.graph.html', '<!doctype html><html><body><h2>Interactive Graph HTML</h2><div id="g">Graph Ready</div></body></html>');
    mfs.writeFileSync('demo-arc/assays/SaltStress/protocols/report.html', '<!doctype html><html><body><h2>QC Report</h2><script>window.__xssRan=true;</script><table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody><tr><td>RIN</td><td>9.4</td></tr></tbody></table></body></html>');

    // 3. Markdown protocol containing BOTH raw HTML <table> and pipe table + relative image
    const mdText = [
      '# Salt Stress Profiling Protocol',
      '',
      '<table><thead><tr><th>Sample</th><th>Genotype</th><th>NaCl</th></tr></thead><tbody><tr><td>Col0_Ctrl<script>window.__mdXss=1</script></td><td>Col-0</td><td>0 mM</td></tr><tr><td>Col0_Salt</td><td>Col-0</td><td>150 mM</td></tr></tbody></table>',
      '',
      '## Step Summary',
      '',
      '| Step | Temperature | Duration |',
      '| --- | :---: | ---: |',
      '| Growth | 22 °C | 14 days |',
      '| Salt Exposure | 22 °C | 24 h |',
      '',
      '![Workflow Diagram](workflow.png)'
    ].join('\n');
    mfs.writeFileSync('demo-arc/assays/SaltStress/protocols/protocol.elab2arc.md', mdText);

    // 4. Real .docx with Word table
    const docxBin = Uint8Array.from(atob(docxB64), (c) => c.charCodeAt(0));
    mfs.writeFileSync('demo-arc/assays/SaltStress/protocols/SOP_Table.docx', docxBin);

    // 5. Agentic ISA JSON (.elab2arc.json)
    const isaJson = {
      samples: [
        { name: 'Col0_Ctrl_1', characteristics: [{ category: 'Organism', value: 'Arabidopsis thaliana', termAccession: 'NCBITaxon:3702' }, { category: 'Genotype', value: 'Col-0' }] },
        { name: 'Col0_Salt_1', characteristics: [{ category: 'Organism', value: 'Arabidopsis thaliana', termAccession: 'NCBITaxon:3702' }, { category: 'Genotype', value: 'Col-0' }] }
      ],
      protocols: [
        {
          name: 'Seedling Growth',
          inputs: ['Col0_Ctrl_1', 'Col0_Salt_1'],
          outputs: ['Col0_Ctrl_1_seedling', 'Col0_Salt_1_seedling'],
          parameters: [{ name: 'Temperature', value: '22', unit: '°C', termAccession: 'PATO:0000146' }, { name: 'Duration', value: '14', unit: 'd' }],
          factors: []
        },
        {
          name: 'Salt Stress Exposure',
          inputs: ['Col0_Ctrl_1_seedling', 'Col0_Salt_1_seedling'],
          outputs: ['Col0_Ctrl_1_leaf', 'Col0_Salt_1_leaf'],
          parameters: [{ name: 'Duration', value: '24', unit: 'h' }],
          factors: [{ name: 'NaCl Concentration', value: ['0', '150'], unit: 'mM', termAccession: 'CHEBI:26710' }],
          dataFiles: ['ctrl_leaf.csv', 'salt_leaf.csv']
        }
      ]
    };
    mfs.writeFileSync('demo-arc/assays/SaltStress/protocols/protocol.elab2arc.json', JSON.stringify(isaJson, null, 2));

    // 6. Conversion metadata JSON (latest.json)
    const metaJson = {
      schema: 'elab2arc-metadata/1',
      conversionId: 'conv-e2e-salt',
      timestamp: { duration: 3800 },
      llm: { enabled: true, provider: 'dataplan', mode: 'hybrid_fast', modelUsed: 'MiniMax-M3.1-Flash', tokens: { prompt: 4100, completion: 1100, total: 5200 } },
      results: { status: 'refined', samplesExtracted: 2, protocolsExtracted: 2, warnings: ['LOW_COVERAGE: Optional QC step'], errors: [] },
      agentTrace: { events: [{ turn: 1, tool: 'ontology_batch_search', summary: 'Grounded NCBITaxon:3702 & CHEBI:26710' }, { turn: 2, tool: 'isa_validate_draft', summary: '0 errors, 1 warning' }] },
      userInstructions: [{ text: 'Keep NaCl Concentration as a Factor with unit mM' }]
    };
    mfs.writeFileSync('demo-arc/assays/SaltStress/elab2arc-metadata/latest.json', JSON.stringify(metaJson, null, 2));

    // 7. Project memory JSON
    const memJson = {
      schema: 'elab2arc-project-memory/1',
      rules: [{ id: 'pm_1', instruction: 'Always keep NaCl Concentration as a Factor column with unit mM', warningNote: 'Reduced warnings 3→0 (-3)', entryTitle: 'SaltStress' }]
    };
    mfs.writeFileSync('demo-arc/elab2arc-metadata/project-memory.json', JSON.stringify(memJson, null, 2));

    // Open ARC File Explorer modal
    window.bootstrap.Modal.getOrCreateInstance(document.getElementById('folderModal')).show();
    if (typeof window.navigateTo === 'function') window.navigateTo('demo-arc/assays/SaltStress/protocols');
  }, docxBase64);
  await page.waitForSelector('#folderModal.show');
}

test('ARC File Explorer renders enhanced Image, HTML, Markdown/DOCX HTML tables, and Agentic JSON visualizations (Desktop + Expanded Offcanvas)', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.route('https://nfdi4plants.github.io/**', (r) => r.abort());
  await page.route('**/*.mp4', (r) => r.abort());
  await page.route('https://h.dataplan.top/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok"}' }));

  await page.addInitScript(() => {
    if (window === window.top) {
      localStorage.setItem('elab2arcBannerDismissed_v20260819', 'true');
    }
  });

  await page.goto(`http://127.0.0.1:${appPort}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.Elab2ArcExplorerPreview) && Boolean(window.FS?.fs));
  await seedExplorerArc(page, sampleDocxB64);

  // 1. Agentic ISA JSON visualization
  await page.evaluate(() => window.showFilePreview('demo-arc/assays/SaltStress/protocols/protocol.elab2arc.json'));
  await expect(page.locator('#preview-content .explorer-agent-title')).toContainText('Agentic ISA Extraction');
  await expect(page.locator('#preview-content .explorer-flow-step-card')).toHaveCount(2);
  await page.locator('#preview-content .explorer-flow-step-card').nth(1).click();
  await expect(page.locator('#preview-content .explorer-step-detail')).toBeVisible();
  await expect(page.locator('#preview-content .explorer-step-detail')).toContainText('CHEBI:26710');

  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'explorer-agentic-json-workflow.png') });
  }

  // Switch to ISA Tables tab + Samples & Ontologies tab
  await page.locator('#preview-content .explorer-json-tab-btn[data-json-tab="isa"]').click();
  await expect(page.locator('#preview-content .explorer-json-isa-pane table.excel-table')).toBeVisible();
  await page.locator('#preview-content .explorer-json-tab-btn[data-json-tab="onto"]').click();
  await expect(page.locator('#preview-content .explorer-json-onto-pane')).toContainText('NCBITaxon:3702');

  // Expand to 72vw Offcanvas -> verify interactive tabs work live inside #offcanvas-content!
  await page.locator('#fullscreen-preview').click();
  await page.waitForSelector('#preview-offcanvas.show');
  await page.locator('#offcanvas-content .explorer-json-tab-btn[data-json-tab="isa"]').click();
  await expect(page.locator('#offcanvas-content .explorer-json-isa-pane table.excel-table')).toBeVisible();
  await page.locator('#compact-preview').click();
  await page.waitForSelector('#preview-offcanvas.show', { state: 'hidden' });

  // 2. Markdown protocol with BOTH raw HTML <table> and pipe table + relative image
  await page.evaluate(() => window.showFilePreview('demo-arc/assays/SaltStress/protocols/protocol.elab2arc.md'));
  await expect(page.locator('#preview-content table.explorer-doc-table')).toHaveCount(2);
  await expect(page.locator('#preview-content .explorer-doc-body')).toContainText('Col0_Salt');
  await expect(page.locator('#preview-content .explorer-doc-body')).toContainText('14 days');
  await expect(page.locator('#preview-content img.explorer-doc-inline-img')).toBeVisible();
  expect(await page.evaluate(() => Boolean(window.__mdXss))).toBe(false);

  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'explorer-md-html-tables.png') });
  }

  // 3. Real .docx with Word table
  await page.evaluate(() => window.showFilePreview('demo-arc/assays/SaltStress/protocols/SOP_Table.docx'));
  await expect(page.locator('#preview-content .explorer-doc-body')).toContainText('Chlorophyll Fluorescence SOP');
  await expect(page.locator('#preview-content table.explorer-doc-table')).toHaveCount(1);
  await expect(page.locator('#preview-content table.explorer-doc-table')).toContainText('0.82');

  // 4. Sandboxed HTML preview (generic strict sandbox + .graph.html isolated allow-scripts)
  await page.evaluate(() => window.showFilePreview('demo-arc/assays/SaltStress/protocols/report.html'));
  const reportFrame = page.locator('#preview-content iframe.explorer-html-iframe');
  await expect(reportFrame).toBeVisible();
  await expect(reportFrame).toHaveAttribute('sandbox', '');
  expect(await page.evaluate(() => Boolean(window.__xssRan))).toBe(false);

  await page.evaluate(() => window.showFilePreview('demo-arc/assays/SaltStress/protocols/exp.graph.html'));
  const graphFrame = page.locator('#preview-content iframe.explorer-html-iframe');
  await expect(graphFrame).toHaveAttribute('sandbox', 'allow-scripts');

  // 5. Image preview (SVG with zoom/rotate/backdrop + Export PNG button)
  await page.evaluate(() => window.showFilePreview('demo-arc/assays/SaltStress/protocols/diagram.svg'));
  await expect(page.locator('#preview-content .explorer-zoom-label')).toHaveText('Fit');
  await page.locator('#preview-content button', { hasText: '+' }).click();
  await expect(page.locator('#preview-content .explorer-zoom-label')).toHaveText('125%');
  await expect(page.locator('#preview-content button', { hasText: 'Export PNG' })).toBeVisible();

  // 6. Conversion Metadata Telemetry (latest.json) & Project Memory JSON
  await page.evaluate(() => window.showFilePreview('demo-arc/assays/SaltStress/elab2arc-metadata/latest.json'));
  await expect(page.locator('#preview-content .explorer-meta-dashboard')).toContainText('MiniMax-M3.1-Flash');
  await expect(page.locator('#preview-content .explorer-trace-row')).toHaveCount(2);

  await page.evaluate(() => window.showFilePreview('demo-arc/elab2arc-metadata/project-memory.json'));
  await expect(page.locator('#preview-content .explorer-memory-dashboard')).toContainText('Reduced warnings 3→0 (-3)');

  expect(pageErrors, 'Unexpected pageerror(s)').toEqual([]);
  await context.close();
});

test('ARC File Explorer rich previews stay overflow-free on mobile 390x844', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.route('https://nfdi4plants.github.io/**', (r) => r.abort());
  await page.route('**/*.mp4', (r) => r.abort());
  await page.route('https://h.dataplan.top/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok"}' }));
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem('elab2arcBannerDismissed_v20260819', 'true');
  });

  await page.goto(`http://127.0.0.1:${appPort}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.Elab2ArcExplorerPreview) && Boolean(window.FS?.fs));
  await seedExplorerArc(page, sampleDocxB64);

  for (const p of [
    'demo-arc/assays/SaltStress/protocols/protocol.elab2arc.json',
    'demo-arc/assays/SaltStress/protocols/protocol.elab2arc.md',
    'demo-arc/assays/SaltStress/protocols/diagram.svg'
  ]) {
    await page.evaluate((fp) => window.showFilePreview(fp), p);
    const dims = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth
    }));
    expect(dims.scrollW, `${p}: horizontal overflow ${dims.scrollW} > ${dims.innerW}`).toBeLessThanOrEqual(dims.innerW + 2);
  }

  expect(pageErrors, 'Unexpected mobile pageerror(s)').toEqual([]);
  await context.close();
});
