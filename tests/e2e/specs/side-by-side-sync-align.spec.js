// Playwright E2E suite verifying:
//   1. Zero "Check failed" spam in eLabFTW view (including ARCs containing .eln sync.json records)
//   2. Pixel-exact horizontal alignment of Select/Selected and Review controls across all eLabFTW accessions
//      (Experiments + Resources, checked + unchecked, short + very long titles, with + without cached graph)
//      on BOTH eLabFTW tab and Side-by-Side tab + Mobile 390x844
//   3. Side-by-Side ARC pane auto-expands ONLY assays/ & studies/, keeps runs/ & workflows/ collapsed,
//      puts New at the VERY TOP -> Modified -> Synced, hides unselected previously converted folders,
//      and auto-runs sync check when eLabFTW selection changes.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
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

let appSrv, appPort;

test.beforeAll(async () => {
  ({ server: appSrv, port: appPort } = await startStaticServer(APP_ROOT));
  if (SCREENSHOT_DIR) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
});

test.afterAll(async () => {
  if (appSrv) appSrv.close();
});

async function seedWorkbenchAndArc(page) {
  await page.evaluate(() => {
    const mfs = window.FS.fs;
    const ensureDir = (d) => { if (!mfs.existsSync(d)) mfs.mkdirSync(d, { recursive: true }); };
    const arcName = 'elab2arc_demo';
    const arcUrl = `https://git.nfdi4plants.org/demo/${arcName}.git`;

    // Build realistic ARC structure with .eln record + synced + modified + unselected old assay + study + runs/workflows/xlsx
    ensureDir(`./${arcName}/assays/2025-08-27-EXP_JaE_008-Glucose-and-CCCP/elab2arc-metadata`);
    ensureDir(`./${arcName}/assays/Experiment_5__Bioinformatic_Analysis/elab2arc-metadata`);
    ensureDir(`./${arcName}/assays/Old_Unselected_Cultivation/elab2arc-metadata`);
    ensureDir(`./${arcName}/assays/Amidation/elab2arc-metadata`);
    ensureDir(`./${arcName}/studies/Arabidopsis_Growth_Study/elab2arc-metadata`);
    ensureDir(`./${arcName}/runs/run-01`);
    ensureDir(`./${arcName}/workflows/wf-01`);
    mfs.writeFileSync(`./${arcName}/isa.investigation.xlsx`, 'PK-mock-xlsx');
    mfs.writeFileSync(`./${arcName}/README.md`, '# Demo ARC');

    const writeSync = (rel, obj) => {
      mfs.writeFileSync(`./${arcName}/${rel}/elab2arc-metadata/sync.json`, JSON.stringify(obj, null, 2));
    };
    writeSync('assays/2025-08-27-EXP_JaE_008-Glucose-and-CCCP', {
      schema: 'elab2arc-sync/2',
      source: { instance: 'https://elab.dataplan.top/', type: 'experiment', id: 70 },
      target: 'assays/2025-08-27-EXP_JaE_008-Glucose-and-CCCP',
      entry: { title: 'Glucose and CCCP treatment' },
      convertedAt: '2026-12-10T12:21:02.867Z',
      llmRequested: true,
      llmModelRequested: 'MiniMax-M3.1-Flash',
      llmProvider: 'dataplan'
    });
    writeSync('assays/Experiment_5__Bioinformatic_Analysis', {
      schema: 'elab2arc-sync/2',
      source: { instance: 'https://elab.dataplan.top/', type: 'experiment', id: 44 },
      target: 'assays/Experiment_5__Bioinformatic_Analysis',
      entry: { title: 'Experiment 5: Bioinformatic Analysis' },
      convertedAt: '2026-12-10T12:17:21.273Z',
      llmRequested: true,
      llmModelRequested: 'MiniMax-M3.1-Flash',
      llmProvider: 'dataplan'
    });
    writeSync('assays/Old_Unselected_Cultivation', {
      schema: 'elab2arc-sync/2',
      source: { instance: 'https://elab.dataplan.top/', type: 'experiment', id: 40 },
      target: 'assays/Old_Unselected_Cultivation',
      entry: { title: 'Experiment 1: Bacterial Cultivation' },
      convertedAt: '2026-12-10T09:43:27.543Z',
      llmRequested: true,
      llmModelRequested: 'MiniMax-M3.1-Flash',
      llmProvider: 'dataplan'
    });
    // Non-eLabFTW .eln sync.json (the exact record that previously caused "Unknown eLabFTW entry type: eln")
    writeSync('assays/Amidation', {
      schema: 'elab2arc-sync/2',
      source: { instance: 'alt-input:eln:Export.eln', type: 'eln', id: './AI4-001/', title: 'Amidation' },
      target: 'assays/Amidation',
      entry: { id: './AI4-001/', title: 'Amidation' },
      convertedAt: '2026-12-10T10:21:27.826Z',
      llmRequested: true
    });
    writeSync('studies/Arabidopsis_Growth_Study', {
      schema: 'elab2arc-sync/2',
      source: { instance: 'https://elab.dataplan.top/', type: 'resource', id: 59 },
      target: 'studies/Arabidopsis_Growth_Study',
      entry: { title: 'E. coli K-12 MG1655' },
      convertedAt: '2026-12-09T11:00:00.000Z',
      llmRequested: true,
      llmModelRequested: 'MiniMax-M3.1-Flash',
      llmProvider: 'dataplan'
    });

    // Render realistic eLabFTW rows: Experiments & Resources, short & very long titles, one with cached LLM graph
    window._previewLLMCache = { 70: { ok: true } };
    const expRows = window.Elab2ArcTables.renderElabWorkbenchRows([
      { id: 99, title: 'New Chlorophyll Fluorescence & Stress Response Protocol', date: '2026-12-10', fullname: 'Alice' },
      { id: 70, title: '2025-08-27-EXP_JaE_008-Glucose-and-CCCP-treatment-in-E-coli-Extended-Assay-Title', date: '2026-09-08', fullname: 'Bob' },
      { id: 44, title: 'Experiment 5: Bioinformatic Analysis', date: '2026-07-02', fullname: 'Alice' },
      { id: 40, title: 'Experiment 1: Bacterial Cultivation', date: '2026-07-02', fullname: 'Bob' }
    ], 'Experiment', window.typeConfig.Experiment, { previewCache: window._previewLLMCache });
    const resRows = window.Elab2ArcTables.renderElabWorkbenchRows([
      { id: 59, title: 'E. coli K-12 MG1655', date: '2026-08-17', fullname: 'Bob' },
      { id: 57, title: 'NucleoSpin Microbial DNA Kit (Macherey & Nagel) with Ultra-Long Reagent Description', date: '2026-07-02', fullname: 'Alice' }
    ], 'Resource', window.typeConfig.Resource, { previewCache: window._previewLLMCache });

    const tbody = document.getElementById('elabTable');
    tbody.innerHTML = expRows + resRows;
    window.userProjects = [{ name: arcName, http_url_to_repo: arcUrl, web_url: arcUrl.replace(/\.git$/, ''), visibility: 'private' }];

    // Track auto-triggered sync checks when selection changes
    window.__autoSyncTriggers = [];
    window.scheduleArcSyncCheck = (opts) => {
      window.__autoSyncTriggers.push({ opts: opts || {}, sel: window.Elab2ArcStore.getState().selection });
    };

    // Select ARC + select #99 (New), #44 (Modified), #70 (Synced), and Resource #59 (Study Synced)
    // Intentionally leave #40 (previously converted) and #57 UNSELECTED
    window.commitUnifiedArcSelection({ arcName, gitUrl: arcUrl, targetPath: `${arcName}/assays`, source: 'e2e' });
    const store = window.Elab2ArcStore;
    const arcKey = window.Elab2ArcStoreFactory.normalizeArcKey(arcUrl, arcName);
    store.getState().setArcSyncCache(arcKey, {
      arcName,
      gitUrl: arcUrl,
      instance: 'https://elab.dataplan.top/api/v2/',
      targetPath: `${arcName}/assays`,
      hasFullArcInventory: true,
      rawRows: [
        { type: 'experiment', id: 70, title: '2025-08-27-EXP_JaE_008-Glucose-and-CCCP-treatment-in-E-coli-Extended-Assay-Title', status: 'unchanged', needsConversion: false, record: { source: { type: 'experiment', id: 70 }, target: 'assays/2025-08-27-EXP_JaE_008-Glucose-and-CCCP', convertedAt: '2026-12-10T12:21:02Z', llmRequested: true, llmModelRequested: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' } },
        { type: 'experiment', id: 44, title: 'Experiment 5: Bioinformatic Analysis', status: 'changed', needsConversion: true, changes: [{ path: 'body', type: 'CHANGE' }], record: { source: { type: 'experiment', id: 44 }, target: 'assays/Experiment_5__Bioinformatic_Analysis', convertedAt: '2026-12-10T12:17:21Z', llmRequested: true, llmModelRequested: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' } },
        { type: 'experiment', id: 99, title: 'New Chlorophyll Fluorescence & Stress Response Protocol', status: 'new', needsConversion: true, record: null },
        { type: 'resource', id: 59, title: 'E. coli K-12 MG1655', status: 'unchanged', needsConversion: false, record: { source: { type: 'resource', id: 59 }, target: 'studies/Arabidopsis_Growth_Study', convertedAt: '2026-12-09T11:00:00Z', llmRequested: true, llmModelRequested: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' } }
      ],
      checkedEntryKeys: ['experiment:70', 'experiment:44', 'experiment:99', 'resource:59']
    });

    window.Elab2ArcSelection.defaultStore.set({ elabExperimentid: [99, 70, 44], elabResourceid: [59] });
    window.syncElabInlineSelectionStyles();
    if (window.Elab2ArcRedesign?.updateTableInArcStatuses) {
      window.Elab2ArcRedesign.updateTableInArcStatuses();
    }
  });
}

test('Desktop: aligned Select/Review across accessions, no Check failed spam, auto-expanded assays/studies with New on top & auto-check on selection change', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`http://127.0.0.1:${appPort}/index.html?tab=elabftw`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.Elab2ArcTables && window.Elab2ArcStore && window.renderSideBySideArcPane));
  await seedWorkbenchAndArc(page);

  // 1. Verify eLabFTW view has zero "Check failed" badges and pixel-exact Select & Review alignment across all rows
  const elabMetrics = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#elabTable tr.elab-entry-row')).map((tr) => {
      const sel = tr.querySelector('.elab-inline-select-pill').getBoundingClientRect();
      const rev = tr.querySelector('.elab-inline-review-btn').getBoundingClientRect();
      return {
        type: tr.dataset.entryType,
        id: tr.dataset.entryId,
        checked: tr.querySelector('input[type="checkbox"]').checked,
        badge: tr.querySelector('.elab-inline-sync-slot')?.textContent?.trim() || '',
        selX: Math.round(sel.left),
        selW: Math.round(sel.width),
        revX: Math.round(rev.left),
        revW: Math.round(rev.width)
      };
    });
    return { rows, hasCheckFailed: document.getElementById('elabTable').textContent.includes('Check failed') };
  });

  expect(elabMetrics.hasCheckFailed).toBe(false);
  const firstSelX = elabMetrics.rows[0].selX;
  const firstRevX = elabMetrics.rows[0].revX;
  for (const r of elabMetrics.rows) {
    expect(Math.abs(r.selX - firstSelX)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.revX - firstRevX)).toBeLessThanOrEqual(1);
    expect(r.selW).toBe(96);
    expect(r.revW).toBe(66);
  }

  // Even if ARC cache enters error state, eLabFTW rows must NEVER show "Check failed" spam
  const afterErrHasCheckFailed = await page.evaluate(() => {
    const st = window.Elab2ArcStore.getState();
    st.setArcSyncCache(st.arc.key, { arcName: st.arc.name, error: 'Simulated network timeout' });
    const has = document.getElementById('elabTable').textContent.includes('Check failed');
    // Restore checked cache for Side-by-Side verification
    const prevRows = st.getArcSyncCache(st.arc.key).allRows;
    st.setArcSyncCache(st.arc.key, {
      arcName: st.arc.name,
      gitUrl: st.arc.gitUrl,
      targetPath: st.arc.targetPath,
      hasFullArcInventory: true,
      rawRows: prevRows,
      checkedEntryKeys: ['experiment:70', 'experiment:44', 'experiment:99', 'resource:59']
    });
    return has;
  });
  expect(afterErrHasCheckFailed).toBe(false);

  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop-elabftw-aligned.png'), fullPage: false });
  }

  // 2. Switch to Side-by-Side view and open the ARC
  await page.evaluate(async () => {
    window.navigateToTab('sideBySideTab', { arc: 'elab2arc_demo', gitUrl: 'https://git.nfdi4plants.org/demo/elab2arc_demo.git', autoClone: false });
    await window.renderSideBySideArcPane({ arcName: 'elab2arc_demo', gitUrl: 'https://git.nfdi4plants.org/demo/elab2arc_demo.git', cloned: true });
  });
  await page.waitForSelector('.arc-explorer-section[data-arc-section="assays"] .arc-explorer-subrow');

  // Verify alignment STILL holds in narrower Side-by-Side left pane!
  const sbsMetrics = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#elabTable tr.elab-entry-row')).map((tr) => {
      const sel = tr.querySelector('.elab-inline-select-pill').getBoundingClientRect();
      const rev = tr.querySelector('.elab-inline-review-btn').getBoundingClientRect();
      return {
        id: tr.dataset.entryId,
        selX: Math.round(sel.left),
        selW: Math.round(sel.width),
        revX: Math.round(rev.left),
        revW: Math.round(rev.width)
      };
    });

    const body = document.getElementById('arcSidePaneBody');
    const assaysSec = body.querySelector('.arc-explorer-section[data-arc-section="assays"]');
    const studiesSec = body.querySelector('.arc-explorer-section[data-arc-section="studies"]');
    const assayRows = Array.from(assaysSec.querySelectorAll('.arc-explorer-subrow')).map((el) => el.textContent.replace(/\s+/g, ' ').trim());
    const studyRows = Array.from(studiesSec.querySelectorAll('.arc-explorer-subrow')).map((el) => el.textContent.replace(/\s+/g, ' ').trim());
    const runsExpanded = Boolean(body.querySelector('.arc-explorer-section[data-arc-section="runs"]'));
    const workflowsExpanded = Boolean(body.querySelector('.arc-explorer-section[data-arc-section="workflows"]'));

    return {
      rows,
      assayRows,
      studyRows,
      runsExpanded,
      workflowsExpanded,
      hasUnselectedOldAssay: body.textContent.includes('Old_Unselected_Cultivation'),
      hasElnAmidation: body.textContent.includes('Amidation'),
      stats: {
        newN: document.getElementById('arcStatNew').textContent,
        mod: document.getElementById('arcStatModified').textContent,
        sync: document.getElementById('arcStatSynced').textContent
      }
    };
  });

  const sbsSelX = sbsMetrics.rows[0].selX;
  const sbsRevX = sbsMetrics.rows[0].revX;
  for (const r of sbsMetrics.rows) {
    expect(Math.abs(r.selX - sbsSelX)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.revX - sbsRevX)).toBeLessThanOrEqual(1);
    expect(r.selW).toBe(96);
    expect(r.revW).toBe(66);
  }

  expect(sbsMetrics.runsExpanded).toBe(false);
  expect(sbsMetrics.workflowsExpanded).toBe(false);
  expect(sbsMetrics.hasUnselectedOldAssay).toBe(false);
  expect(sbsMetrics.hasElnAmidation).toBe(false);
  expect(sbsMetrics.assayRows.length).toBe(3);
  expect(sbsMetrics.assayRows[0]).toContain('New Chlorophyll Fluorescence');
  expect(sbsMetrics.assayRows[0]).toContain('New');
  expect(sbsMetrics.assayRows[1]).toContain('Experiment_5__Bioinformatic_Analysis');
  expect(sbsMetrics.assayRows[1]).toContain('Modified');
  expect(sbsMetrics.assayRows[2]).toContain('2025-08-27-EXP_JaE_008-Glucose-and-CCCP');
  expect(sbsMetrics.assayRows[2]).toContain('Synced');
  expect(sbsMetrics.studyRows.length).toBe(1);
  expect(sbsMetrics.studyRows[0]).toContain('Arabidopsis_Growth_Study');
  expect(sbsMetrics.stats).toEqual({ newN: '1', mod: '1', sync: '2' });

  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop-side-by-side-expanded.png'), fullPage: false });
  }

  // 3. Clicking an eLabFTW checkbox auto-triggers scheduleArcSyncCheck AND immediately updates the Side-by-Side ARC tree!
  const beforeTriggers = await page.evaluate(() => window.__autoSyncTriggers.length);
  await page.click('label[for="checkRes57"]');
  await page.waitForTimeout(150);
  const afterToggle = await page.evaluate(() => ({
    triggers: window.__autoSyncTriggers.length,
    newStat: document.getElementById('arcStatNew').textContent,
    firstAssayRow: document.querySelector('.arc-explorer-section[data-arc-section="assays"] .arc-explorer-subrow')?.textContent || '',
    assaySubrowCount: document.querySelectorAll('.arc-explorer-section[data-arc-section="assays"] .arc-explorer-subrow').length
  }));
  expect(afterToggle.triggers).toBeGreaterThan(beforeTriggers);
  expect(afterToggle.newStat).toBe('2');
  expect(afterToggle.assaySubrowCount).toBe(4);
  expect(afterToggle.firstAssayRow).toContain('New');

  expect(pageErrors).toEqual([]);
});

test('Mobile 390x844: aligned Select/Review pills and Side-by-Side expanded assays/studies with zero horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://127.0.0.1:${appPort}/index.html?tab=elabftw`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.Elab2ArcTables && window.Elab2ArcStore && window.renderSideBySideArcPane));
  await seedWorkbenchAndArc(page);

  await page.evaluate(async () => {
    window.navigateToTab('sideBySideTab', { arc: 'elab2arc_demo', gitUrl: 'https://git.nfdi4plants.org/demo/elab2arc_demo.git', autoClone: false });
    await window.renderSideBySideArcPane({ arcName: 'elab2arc_demo', gitUrl: 'https://git.nfdi4plants.org/demo/elab2arc_demo.git', cloned: true });
  });
  await page.waitForSelector('.arc-explorer-section[data-arc-section="assays"] .arc-explorer-subrow');

  const mobile = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#elabTable tr.elab-entry-row')).map((tr) => {
      const sel = tr.querySelector('.elab-inline-select-pill').getBoundingClientRect();
      const rev = tr.querySelector('.elab-inline-review-btn').getBoundingClientRect();
      return {
        selX: Math.round(sel.left),
        selW: Math.round(sel.width),
        revX: Math.round(rev.left),
        revW: Math.round(rev.width)
      };
    });
    return {
      rows,
      overflow: document.documentElement.scrollWidth - window.innerWidth
    };
  });

  expect(mobile.overflow).toBeLessThanOrEqual(2);
  for (const r of mobile.rows) {
    expect(Math.abs(r.selX - mobile.rows[0].selX)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.revX - mobile.rows[0].revX)).toBeLessThanOrEqual(1);
    expect(r.selW).toBe(108);
    expect(r.revW).toBe(80);
  }

  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-side-by-side.png'), fullPage: true });
  }
});
