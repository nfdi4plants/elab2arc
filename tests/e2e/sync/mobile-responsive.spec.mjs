// Playwright E2E regression suite verifying full-app responsive layout across
// mobile (375x667, 390x844), tablet (768x1024), and desktop (1440x900) viewports:
// - 0px horizontal document overflow across all tabs, Agent Workspace, MEMfs explorer, and modals
// - Desktop 1440x900 layout invariants preserved
// - Mobile/tablet >=40px touch targets, >=16px input font-size (iOS Safari zoom prevention), no clipped controls
// - Interactive steering bar & Live ISA Table Preview sheet-tab switching
// - 0 pageerror and 0 console.error
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..', '..', '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mp4': 'video/mp4'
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
      title: 'Assay 43 Arabidopsis Stress Profiling & Sequencing Protocol',
      date: '2026-12-01',
      fullname: 'Alice Researcher',
      body: '<p>Grow <strong>Arabidopsis thaliana</strong> Col-0 seedlings for 14 days, treat with 150 mM NaCl, and sequence on Illumina NovaSeq.</p>',
      items_links: [{ entityid: 4, title: 'Res 4 Illumina NovaSeq 6000', category_title: 'Equipment', page: 'database.php' }],
      experiments_links: [{ entityid: 42, title: 'Exp 42 Seed Sterilization', page: 'experiments.php' }],
      uploads: []
    },
    {
      id: 42,
      title: 'Exp 42 Seed Sterilization',
      date: '2026-12-01',
      fullname: 'Bob Lab',
      body: '<p>Sterilize seeds with 70% ethanol.</p>',
      items_links: [],
      experiments_links: [],
      uploads: []
    }
  ];
  const resources = [
    {
      id: 4,
      title: 'Res 4 Illumina NovaSeq 6000',
      date: '2026-12-01',
      fullname: 'Alice Researcher',
      body: '<p>Sequencing instrument</p>',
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
        res.end(JSON.stringify([{ userid: 1, fullname: 'Alice Researcher' }]));
        return;
      }
      const expMatch = u.pathname.match(/\/experiments\/(\d+)$/);
      if (expMatch) {
        const found = experiments.find(e => e.id === Number(expMatch[1]));
        res.writeHead(found ? 200 : 404);
        res.end(JSON.stringify(found || { error: 'not found' }));
        return;
      }
      const resMatch = u.pathname.match(/\/items\/(\d+)$/);
      if (resMatch) {
        const found = resources.find(r => r.id === Number(resMatch[1]));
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

const VIEWPORTS = [
  { name: 'mobile-360', width: 360, height: 800, isCompact: true, isPhone: true },
  { name: 'mobile-375', width: 375, height: 667, isCompact: true, isPhone: true },
  { name: 'mobile-390', width: 390, height: 844, isCompact: true, isPhone: true },
  { name: 'tablet-768', width: 768, height: 1024, isCompact: true, isPhone: false },
  { name: 'landscape-844', width: 844, height: 390, isCompact: true, isPhone: false },
  { name: 'desktop-1440', width: 1440, height: 900, isCompact: false, isPhone: false }
];

async function assertNoInnerHorizontalScroll(page, selector, label) {
  const dims = await page.locator(selector).first().evaluate((el) => ({
    clientW: Math.round(el.clientWidth),
    scrollW: Math.round(el.scrollWidth)
  }));
  expect(dims.clientW, `${label}: ${selector} clientWidth is 0`).toBeGreaterThan(0);
  expect(dims.scrollW, `${label}: ${selector} scrollWidth (${dims.scrollW}) > clientWidth (${dims.clientW})`).toBeLessThanOrEqual(dims.clientW + 1);
}

async function assertNoDocOverflow(page, label) {
  const dims = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
    bodyScrollW: document.body.scrollWidth
  }));
  expect(dims.scrollW, `${label}: documentElement.scrollWidth (${dims.scrollW}) > innerWidth (${dims.innerW})`).toBeLessThanOrEqual(dims.innerW);
  expect(dims.bodyScrollW, `${label}: body.scrollWidth (${dims.bodyScrollW}) > innerWidth (${dims.innerW})`).toBeLessThanOrEqual(dims.innerW);
}

async function assertRectFitsViewport(page, selector, label) {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `${label}: ${selector} missing boundingBox`).not.toBeNull();
  const vw = page.viewportSize().width;
  expect(box.x, `${label}: ${selector} left (${box.x}) < 0`).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, `${label}: ${selector} right (${box.x + box.width}) > ${vw}`).toBeLessThanOrEqual(vw + 1);
}

async function assertTouchInputMetrics(page, selector, label) {
  const metrics = await page.locator(selector).first().evaluate((el) => {
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      fontSize: parseFloat(cs.fontSize),
      height: rect.height,
      width: rect.width,
      right: rect.right,
      vw: window.innerWidth
    };
  });
  expect(metrics.fontSize, `${label}: ${selector} fontSize ${metrics.fontSize} < 16`).toBeGreaterThanOrEqual(16);
  expect(metrics.height, `${label}: ${selector} height ${metrics.height} < 40`).toBeGreaterThanOrEqual(40);
  expect(metrics.width, `${label}: ${selector} width ${metrics.width} < 60`).toBeGreaterThanOrEqual(60);
  expect(metrics.right, `${label}: ${selector} right ${metrics.right} > ${metrics.vw}`).toBeLessThanOrEqual(metrics.vw + 1);
}

async function assertMinTapHeight(page, selector, label, minH = 40) {
  const rect = await page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { height: r.height, width: r.width, right: r.right, vw: window.innerWidth };
  });
  expect(rect.height, `${label}: ${selector} height ${rect.height} < ${minH}`).toBeGreaterThanOrEqual(minH);
  expect(rect.width, `${label}: ${selector} width ${rect.width} < 20`).toBeGreaterThanOrEqual(20);
  expect(rect.right, `${label}: ${selector} right ${rect.right} > ${rect.vw}`).toBeLessThanOrEqual(rect.vw + 1);
}

let appSrv, appPort, elabSrv, elabPort;

test.beforeAll(async () => {
  ({ server: appSrv, port: appPort } = await startStaticServer(APP_ROOT));
  ({ server: elabSrv, port: elabPort } = await startMockElabServer());
});

test.afterAll(async () => {
  if (appSrv) appSrv.close();
  if (elabSrv) elabSrv.close();
});

for (const vp of VIEWPORTS) {
  test(`Responsive layout & interactions at ${vp.name} (${vp.width}x${vp.height})`, async ({ browser }) => {
    test.setTimeout(45000);
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      hasTouch: vp.isCompact
    });
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const txt = msg.text();
        // Ignore external CDN network failures if offline, while catching all JS/app console errors
        if (!txt.includes('ERR_NAME_NOT_RESOLVED') && !txt.includes('Failed to load resource')) {
          consoleErrors.push(txt);
        }
      }
    });

    // Block slow/unneeded external video/images so tests run fast & deterministically
    await page.route('https://nfdi4plants.github.io/**', route => route.abort());
    await page.route('**/*.mp4', route => route.abort());

    await page.addInitScript(({ elabPort }) => {
      localStorage.removeItem('elab2arcBannerDismissed_v20260819');
      localStorage.setItem('elab2arc_elabtoken', 'test-token-123');
      localStorage.setItem('instance', `http://127.0.0.1:${elabPort}/api/v2/`);
    }, { elabPort });

    try {
      await page.goto(`http://127.0.0.1:${appPort}/index.html?elabURL=http://127.0.0.1:${elabPort}/api/v2/`, {
        waitUntil: 'domcontentloaded'
      });
      await page.waitForFunction(() => !!window.showTab && !!window.Elab2ArcTables && !!window.Elab2ArcAgentUI);

      // 1. Revision Banner + Top Navbar
      await assertNoDocOverflow(page, `${vp.name} initial`);
      const navBox = await page.locator('#mainNavbar').boundingBox();
      expect(navBox.height).toBeLessThanOrEqual(56);
      await assertRectFitsViewport(page, '#revisionBanner', `${vp.name} revisionBanner`);

      if (vp.isCompact) {
        await assertMinTapHeight(page, '#revisionBanner .btn-close', `${vp.name} banner close`);
        await assertMinTapHeight(page, '#mainNavbarToggler', `${vp.name} navbar toggler`);
        await page.click('#mainNavbarToggler');
        await page.waitForSelector('#mainNavbarCollapse.show');
        await assertRectFitsViewport(page, '#mainNavbarCollapse', `${vp.name} navbar collapse`);
        await assertNoDocOverflow(page, `${vp.name} navbar open`);
        await page.click('#mainNavbarToggler');
      }

      // 2. Home tab
      await page.evaluate(() => window.showTab('homeTab'));
      await assertNoDocOverflow(page, `${vp.name} homeTab`);
      await assertRectFitsViewport(page, '#homeTab table', `${vp.name} publications table`);
      const tdBreak = await page.locator('#homeTab table td').first().evaluate(el => getComputedStyle(el).wordBreak);
      expect(tdBreak).not.toBe('break-all');
      if (vp.isCompact) {
        await assertMinTapHeight(page, '#homeTab table td a', `${vp.name} home pub link`);
      }

      // 3. Tokens tab (Local Models + Custom DataHub expanded)
      await page.evaluate(() => window.showTab('tokenTab'));
      await page.selectOption('#llmApiProvider', 'lmstudio');
      await page.check('#customDatahubCheck');
      await page.waitForSelector('#customDatahubSettings', { state: 'visible' });
      await assertNoDocOverflow(page, `${vp.name} tokenTab`);
      await assertRectFitsViewport(page, '#elabURLInput1', `${vp.name} elabURLInput1`);
      if (vp.isCompact) {
        for (const sel of [
          '#elabToken',
          '#datahubToken',
          '#llmApiProvider',
          '#lmstudioModel',
          '#datahubURLInput',
          '#datahubAPISuffixInput',
          '#datahubSSOInput',
          '#gitProxyInput'
        ]) {
          await assertTouchInputMetrics(page, sel, `${vp.name} tokenTab`);
        }
      }

      // 4. eLabFTW tab + #elabPreviewCanvas (Linked Items offcanvas)
      await page.evaluate(() => window.showTab('elabftwTab'));
      await page.evaluate(async () => { await window.fillElabTable(); });
      await page.waitForSelector('#checkExp43');
      await assertNoDocOverflow(page, `${vp.name} elabftwTab`);
      await assertRectFitsViewport(page, '#elabftwTab .table-scroll-x', `${vp.name} elab table wrapper`);
      await assertNoInnerHorizontalScroll(page, '#elabftwTab .table-scroll-x', `${vp.name} elab selection table`);
      await assertRectFitsViewport(page, '#elabTable .elab-inline-review-btn', `${vp.name} review button visible without scrolling`);
      const elabRowInfo = await page.locator('#elabTable tr').first().evaluate((tr) => ({
        display: getComputedStyle(tr).display,
        titleW: Math.round(tr.querySelector('td:nth-child(3)').getBoundingClientRect().width)
      }));
      if (vp.isCompact) {
        expect(elabRowInfo.display, `${vp.name} elab row should render as card grid`).toBe('grid');
        expect(elabRowInfo.titleW, `${vp.name} elab title column too narrow (${elabRowInfo.titleW}px)`).toBeGreaterThanOrEqual(vp.width * 0.7);
      } else {
        expect(elabRowInfo.display, `${vp.name} desktop elab row must remain table-row`).toBe('table-row');
      }
      if (vp.isCompact) {
        await assertTouchInputMetrics(page, '#elabSearch', `${vp.name} elabSearch`);
        await assertMinTapHeight(page, '#elabSearchBtn', `${vp.name} elabSearchBtn`);
        await assertMinTapHeight(page, '#elabSearchResetBtn', `${vp.name} elabSearchResetBtn`);
        await assertTouchInputMetrics(page, '#elabExperimentid', `${vp.name} elabExperimentid`);
        await assertTouchInputMetrics(page, '#elabResourceid', `${vp.name} elabResourceid`);
      }

      // Open eLabFTW Preview + Linked Items offcanvas
      await page.locator('#elabTable tr:has(#checkExp43) .elab-inline-review-btn').click();
      await page.waitForSelector('#elabPreviewCanvas.show');
      await page.waitForFunction(() => document.getElementById('expTitle')?.textContent?.includes('Arabidopsis'));
      await assertNoDocOverflow(page, `${vp.name} elabPreviewCanvas`);
      const canvasBox = await page.locator('#elabPreviewCanvas').boundingBox();
      if (vp.isCompact) {
        expect(canvasBox.width).toBeGreaterThanOrEqual(vp.width - 2);
      }
      await page.locator('#elabPreviewCanvas .btn-close').click();
      await page.waitForSelector('#elabPreviewCanvas.show', { state: 'hidden' });

      // 4b. Side-by-Side Workbench tab: top/bottom stack (eLabFTW on top, ARC on bottom) on mobile/tablet; 2-column on desktop
      await page.evaluate(() => {
        const projects = [
          { id: 101, name: 'stress-profiling-arc', visibility: 'public', namespace: { name: 'test' }, http_url_to_repo: 'https://git.nfdi4plants.org/test/stress-profiling-arc.git', web_url: 'https://git.nfdi4plants.org/test/stress-profiling-arc' }
        ];
        window._lastLoadedProjects = projects;
        const tbody = document.getElementById('userProjectsTable');
        if (tbody && window.projectListRowHtml) {
          tbody.innerHTML = projects.map((p, i) => window.projectListRowHtml(p, i + 1)).join('');
          window.initProjectListButtons();
          window.dispatchEvent(new CustomEvent('elab2arc:projects-rendered'));
        }
        if (typeof window.navigateToTab === 'function') window.navigateToTab('sideBySideTab');
        else window.showTab('sideBySideTab');
        if (typeof window.renderSideBySideArcRepoList === 'function') window.renderSideBySideArcRepoList();
      });
      await page.waitForSelector('#sideBySideTab:not(.d-none)');
      await assertNoDocOverflow(page, `${vp.name} sideBySideTab repo list`);
      const sbsGeo = await page.evaluate(() => {
        const e = document.getElementById('sideBySideElabColumn').getBoundingClientRect();
        const a = document.getElementById('arcSidePane').getBoundingClientRect();
        return {
          elab: { x: e.x, y: e.y, w: e.width, h: e.height, right: e.right, bottom: e.bottom },
          arc: { x: a.x, y: a.y, w: a.width, h: a.height, right: a.right, bottom: a.bottom }
        };
      });
      if (vp.isCompact) {
        expect(sbsGeo.elab.w, `${vp.name}: Side-by-Side eLabFTW pane must span mobile width`).toBeGreaterThanOrEqual(vp.width - 40);
        expect(sbsGeo.arc.w, `${vp.name}: Side-by-Side ARC pane must span mobile width`).toBeGreaterThanOrEqual(vp.width - 40);
        expect(sbsGeo.arc.y, `${vp.name}: Side-by-Side must stack with eLabFTW on TOP and ARC on BOTTOM`).toBeGreaterThanOrEqual(sbsGeo.elab.bottom - 2);
        await assertTouchInputMetrics(page, '#arcSideRepoSearch', `${vp.name} arcSideRepoSearch`);
      } else {
        expect(Math.abs(sbsGeo.arc.y - sbsGeo.elab.y), `${vp.name}: Desktop Side-by-Side panes must align side by side`).toBeLessThanOrEqual(20);
        expect(sbsGeo.arc.x, `${vp.name}: Desktop ARC pane must sit to the right of eLabFTW pane`).toBeGreaterThanOrEqual(sbsGeo.elab.right - 2);
      }
      // Also verify Side-by-Side View 2 (ARC File Explorer) has 0 overflow and stays stacked on mobile
      await page.evaluate(() => {
        document.getElementById('arcSideListView')?.classList.add('d-none');
        const exp = document.getElementById('arcSideExplorerView');
        if (exp) { exp.classList.remove('d-none'); exp.classList.add('d-flex'); }
        const body = document.getElementById('arcSidePaneBody');
        if (body) body.innerHTML = '<div class="arc-explorer-row"><span class="text-truncate">📁 assays/</span><span class="badge bg-light text-secondary border">2</span></div>';
      });
      await assertNoDocOverflow(page, `${vp.name} sideBySideTab explorer`);

      // 5. ARCs tab + redesigned step cards + target path box + start conversion button
      await page.evaluate(() => {
        if (typeof window.navigateToTab === 'function') window.navigateToTab('arcTab');
        else window.showTab('arcTab');
        const radio = document.querySelector('#userProjectsTable input.arc-select-radio');
        if (radio) radio.click();
      });
      await page.waitForSelector('#arcTab:not(.d-none)');
      await assertNoDocOverflow(page, `${vp.name} arcTab`);
      await assertRectFitsViewport(page, '#arcTab .table-scroll-x', `${vp.name} arc table wrapper`);
      await assertNoInnerHorizontalScroll(page, '#arcTab .table-scroll-x', `${vp.name} arc selection table`);
      await assertRectFitsViewport(page, '#targetPath', `${vp.name} targetPath`);
      await assertRectFitsViewport(page, '#statusModalBtn', `${vp.name} statusModalBtn`);
      await assertRectFitsViewport(page, '#startConversionBtn', `${vp.name} startConversionBtn`);

      const targetBox = await page.locator('#targetPath').boundingBox();
      expect(targetBox.width, `${vp.name}: #targetPath squished (${targetBox.width}px)`).toBeGreaterThanOrEqual(200);

      if (vp.isCompact) {
        await assertTouchInputMetrics(page, '#arcSearch', `${vp.name} arcSearch`);
        await assertTouchInputMetrics(page, '#targetPath', `${vp.name} targetPath`);
        await assertMinTapHeight(page, '#startConversionBtn', `${vp.name} startConversionBtn`);
      }

      // 6. Other ELNs panel (#sourceCardOtherEln -> Kadi4Mat records table)
      await page.evaluate(() => {
        window.showTab('elabftwTab');
        document.getElementById('sourceCardOtherEln')?.click();
        const c = document.getElementById('kadiRecordsContainer');
        const tb = document.getElementById('kadiRecordsTable');
        if (c && tb) {
          c.classList.remove('d-none');
          tb.innerHTML = `<tr class="kadi-record-row">
            <td class="kadi-col-select" data-label="Select"><input type="checkbox" class="form-check-input kadi-record-checkbox" data-record-id="9021" aria-label="Select Kadi4Mat record 9021"></td>
            <td class="kadi-col-id" data-label="ID"><code>9021</code></td>
            <td class="kadi-col-title" data-label="Title">Arabidopsis Drought Growth Protocol</td>
            <td class="kadi-col-identifier" data-label="Identifier"><code>arabidopsis-drought-protocol-v2</code></td>
            <td class="kadi-col-creator" data-label="Creator">Alice Researcher</td>
          </tr>`;
        }
      });
      await assertNoDocOverflow(page, `${vp.name} other-eln kadi4mat`);
      await assertNoInnerHorizontalScroll(page, '#kadiRecordsContainer', `${vp.name} kadiRecordsContainer`);
      if (vp.isCompact) {
        await assertTouchInputMetrics(page, '#kadiInstanceUrl', `${vp.name} kadiInstanceUrl`);
        await assertTouchInputMetrics(page, '#kadiTokenInput', `${vp.name} kadiTokenInput`);
        await assertMinTapHeight(page, '#kadiConnectBtn', `${vp.name} kadiConnectBtn`);
      }

      // 7. #statusModal: Agent Workspace + Interactive Steering Bar + Live ISA Table + Files Changed Diff + History
      await page.evaluate(() => {
        const modalEl = document.getElementById('statusModal');
        const accItem = document.getElementById('agentActivityAccordionItem');
        accItem.classList.remove('d-none');

        const ctrl = window.Elab2ArcAgentUI.createAgentPanelController(document.getElementById('agentActivityPanel'));
        ctrl.attachRun({
          steering: {
            queueInstruction: (msg) => { window.__queuedSteer = msg; },
            interruptAndSteer: (msg) => { window.__interruptSteer = msg; },
            stop: () => { window.__stoppedAgent = true; }
          }
        });
        ctrl.handleEvent({ type: 'run_start', title: 'Assay 43: Arabidopsis Stress Profiling', maxTurns: 8 });
        ctrl.handleEvent({ type: 'turn_start', turn: 1, maxTurns: 8 });
        ctrl.handleEvent({ type: 'tool_start', id: 'c1', turn: 1, name: 'ols4_search', argsPreview: 'Illumina NovaSeq' });
        ctrl.handleEvent({
          type: 'tool_end',
          id: 'c1',
          turn: 1,
          name: 'ols4_search',
          ok: true,
          summary: 'Found OBI:0002630',
          draft: {
            samples: [
              { name: 'Col0_Control_1', characteristics: [{ category: 'organism', value: 'Arabidopsis thaliana' }, { category: 'treatment', value: 'control' }] },
              { name: 'Col0_Salt_1', characteristics: [{ category: 'organism', value: 'Arabidopsis thaliana' }, { category: 'treatment', value: '150 mM NaCl' }] }
            ],
            protocols: [
              {
                name: 'Salt Stress Treatment',
                inputs: ['Col0_Control_1', 'Col0_Salt_1'],
                parameters: [{ name: 'NaCl Concentration', value: '150', unit: 'mM' }, { name: 'Duration', value: '24', unit: 'h' }],
                outputs: ['Col0_Control_1_treated', 'Col0_Salt_1_treated']
              },
              {
                name: 'Illumina NovaSeq Sequencing',
                inputs: ['Col0_Control_1_treated', 'Col0_Salt_1_treated'],
                parameters: [{ name: 'Instrument Model', value: 'Illumina NovaSeq 6000', unit: '' }],
                outputs: ['Col0_Control_1_reads', 'Col0_Salt_1_reads']
              }
            ]
          }
        });

        // Verify legacy debug stream & filesChanged accordions are deprecated/removed
        if (document.getElementById('llmStreamInfo') || document.getElementById('filesChanged')) {
          throw new Error('Legacy #llmStreamInfo and #filesChanged accordions must be removed');
        }

        // Populate concise Changes vs. HEAD inside Agent Workspace with realistic ISA/JSON diffs
        const diffHtml = window.Elab2ArcTables.renderChangedEntryDiffHtml({
          mdStatus: 'modified',
          isaStatus: 'modified',
          isaRelPath: 'assays/assay43/isa.assay.xlsx',
          isaDiff: {
            changed: true,
            summary: 'Salt Stress Treatment: ~1 cell(s)',
            metadataChanges: [{ path: 'protocols[0].name', type: 'CHANGE', oldValue: 'Salt Treatment', newValue: 'Salt Stress Treatment' }],
            sheetDiffs: [{
              sheet: 'Salt Stress Treatment',
              status: 'modified',
              diffRows: [
                ['@@', 'Input [Sample Name]', 'Parameter [NaCl Concentration]', 'Characteristic [organism]', 'Factor [Treatment]', 'Output [Sample Name]'],
                ['->', 'Col0_Salt_1', '100 mM->150 mM', 'Arabidopsis thaliana', '150 mM NaCl', 'Col0_Salt_1_treated']
              ]
            }]
          },
          jsonStatus: 'modified',
          jsonRelPath: 'assays/assay43/protocols/assay43.elab2arc.json',
          jsonDiff: [
            { path: 'protocols[0].parameters[0].value', type: 'CHANGE', oldValue: '100', newValue: '150' }
          ]
        });
        ctrl.recordEntryChanges({
          title: 'Assay 43: Arabidopsis Stress Profiling',
          entryLabel: 'Experiment #43',
          fileUrl: 'https://git.nfdi4plants.org/test/arc/-/blob/main/assays/assay43/protocols/assay43.elab2arc.json',
          diffHtml
        });

        // Populate #detailedStatus with realistic status-log-entry rows (including long paths & link badges)
        const ds = document.getElementById('detailedStatus');
        if (ds) {
          ds.innerHTML = `<div class="status-log-entry" style="--status-color: #28a745; border-left: 3px solid #28a745;">
            <span class="status-log-icon" style="color: #28a745;">✓</span>
            <span class="status-log-time">[05/12/2026, 12:01:18]</span>
            <span class="status-log-msg">Agentic extraction completed for assays/Arabidopsis_Drought_Time_Course/isa.assay.xlsx with 9 SwateDB/OLS4 ontology terms<a href="https://git.nfdi4plants.org/test/arc" target="_blank" rel="noopener noreferrer" class="badge bg-light text-dark border ms-1" style="text-decoration:none;font-size:0.75em;">Inspect isa.assay.xlsx</a></span>
            <span class="status-log-pct" style="color: #28a745;">85%</span>
          </div>`;
        }

        window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
      });
      await page.waitForSelector('#statusModal.show');
      await assertNoDocOverflow(page, `${vp.name} statusModal Agent Workspace`);
      await assertNoInnerHorizontalScroll(page, '#detailedStatus', `${vp.name} detailedStatus`);
      const statusMsgMetrics = await page.evaluate(() => {
        const ds = document.getElementById('detailedStatus');
        const msg = ds.querySelector('.status-log-msg');
        return {
          containerW: Math.round(ds.clientWidth),
          msgW: Math.round(msg.getBoundingClientRect().width),
          msgH: Math.round(msg.getBoundingClientRect().height)
        };
      });
      expect(statusMsgMetrics.msgW, `${vp.name}: status message column crushed (${statusMsgMetrics.msgW}px in ${statusMsgMetrics.containerW}px)`).toBeGreaterThanOrEqual(Math.round(statusMsgMetrics.containerW * 0.55));
      expect(statusMsgMetrics.msgH, `${vp.name}: status message wrapped vertically into single-char column (${statusMsgMetrics.msgH}px)`).toBeLessThanOrEqual(220);

      // Verify modal-backdrop z-index sits above revisionBanner (1035) and mainNavbar (1030)
      const backdropZ = await page.evaluate(() => {
        const bd = document.querySelector('.modal-backdrop');
        return bd ? Number(getComputedStyle(bd).zIndex) : 0;
      });
      expect(backdropZ).toBeGreaterThanOrEqual(1050);

      // Interactive sheet-tab switching
      const sheetTabs = page.locator('#agentDraftTablesContainer .sheet-tab');
      expect(await sheetTabs.count()).toBeGreaterThanOrEqual(2);
      if (vp.isCompact) {
        await assertMinTapHeight(page, '#agentDraftTablesContainer .sheet-tab', `${vp.name} sheet-tab`);
      }
      await sheetTabs.nth(1).click();
      await expect(sheetTabs.nth(1)).toHaveClass(/active/);
      const firstHeaderText = await page.locator('#agentDraftTablesContainer .excel-table thead th').nth(1).textContent();
      expect(firstHeaderText).toContain('Input');
      const headerBox = await page.locator('#agentDraftTablesContainer .excel-table thead th').nth(1).boundingBox();
      expect(headerBox.width, `${vp.name}: ISA column header crushed to ${headerBox.width}px`).toBeGreaterThanOrEqual(80);

      // Interactive Steering Bar
      await assertRectFitsViewport(page, '#agentSteerInput', `${vp.name} steer input`);
      await assertRectFitsViewport(page, '#agentSteerQueueBtn', `${vp.name} steer queue btn`);
      await assertRectFitsViewport(page, '#agentSteerInterruptBtn', `${vp.name} steer interrupt btn`);
      await assertRectFitsViewport(page, '#agentStopBtn', `${vp.name} steer stop btn`);
      if (vp.isCompact) {
        await assertTouchInputMetrics(page, '#agentSteerInput', `${vp.name} agentSteerInput`);
        await assertMinTapHeight(page, '#agentSteerQueueBtn', `${vp.name} agentSteerQueueBtn`);
        await assertMinTapHeight(page, '#agentSteerInterruptBtn', `${vp.name} agentSteerInterruptBtn`);
        await assertMinTapHeight(page, '#agentStopBtn', `${vp.name} agentStopBtn`);
      }
      await page.fill('#agentSteerInput', 'Keep CCCP as Factor');
      await page.click('#agentSteerQueueBtn');
      expect(await page.evaluate(() => window.__queuedSteer)).toBe('Keep CCCP as Factor');
      expect(await page.inputValue('#agentSteerInput')).toBe('');

      await page.fill('#agentSteerInput', 'Split Washing into 2 steps');
      await page.click('#agentSteerInterruptBtn');
      expect(await page.evaluate(() => window.__interruptSteer)).toBe('Split Washing into 2 steps');
      expect(await page.inputValue('#agentSteerInput')).toBe('');

      // Expand concise Changes vs. HEAD section inside Agent Workspace + open diff drawers
      await page.evaluate(() => {
        const changesDetails = document.getElementById('agentChangesDetails');
        if (changesDetails) changesDetails.open = true;
        document.querySelectorAll('#agentChangesContainer details').forEach(d => { d.open = true; });
      });
      const diffTableCells = await page.locator('#agentChangesContainer details .table-responsive table td').count();
      expect(diffTableCells, `${vp.name}: ISA/JSON diff tables missing cells`).toBeGreaterThan(0);
      await assertNoDocOverflow(page, `${vp.name} statusModal Agent Changes vs HEAD`);

      // Switch to History tab
      await page.click('#history-tab');
      await page.waitForSelector('#history-conversion.show');
      await assertNoDocOverflow(page, `${vp.name} statusModal History`);

      await page.locator('#statusModal .btn-close').click();
      await page.waitForSelector('#statusModal.show', { state: 'hidden' });

      // 8. MEMfs File Explorer (#folderModal) + Preview panel
      await page.evaluate(() => {
        if (window.fs) {
          try { window.fs.mkdirSync('test-arc'); } catch (_) {}
          try { window.fs.mkdirSync('test-arc/assays'); } catch (_) {}
          window.fs.writeFileSync('test-arc/README.md', '# Test ARC\nSample protocol markdown');
          window.fs.writeFileSync('test-arc/assays/assay.csv', 'Source Name,Characteristic [organism],Parameter [Temp]\nS1,Arabidopsis thaliana,22 C\nS2,Arabidopsis thaliana,25 C\n');
        }
        if (typeof window.refreshTree === 'function') window.refreshTree();
        if (typeof window.refreshMainArea === 'function') window.refreshMainArea();
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('folderModal')).show();
      });
      await page.waitForSelector('#folderModal.show');
      await assertNoDocOverflow(page, `${vp.name} folderModal`);
      await assertRectFitsViewport(page, '#address-bar', `${vp.name} address-bar`);
      await assertRectFitsViewport(page, '#current-path', `${vp.name} current-path`);
      await assertRectFitsViewport(page, '#folderModal .modal-footer', `${vp.name} folderModal footer`);
      if (vp.isCompact) {
        await assertTouchInputMetrics(page, '#current-path', `${vp.name} current-path`);
        await assertMinTapHeight(page, '#back-button', `${vp.name} back-button`);
        await assertMinTapHeight(page, '#new-folder-button', `${vp.name} new-folder-button`);
        await assertMinTapHeight(page, '#recloneArcBtn', `${vp.name} recloneArcBtn`);
      }

      // Open file preview in MEMfs and verify #preview-panel stays inside viewport and closes cleanly
      await page.evaluate(() => {
        if (typeof window.showFilePreview === 'function') {
          window.showFilePreview('test-arc/assays/assay.csv');
        }
      });
      await page.waitForSelector('#preview-panel', { state: 'visible' });
      await assertNoDocOverflow(page, `${vp.name} folderModal with preview`);
      await assertRectFitsViewport(page, '#preview-panel', `${vp.name} preview-panel`);
      if (vp.isCompact) {
        await assertMinTapHeight(page, '#close-preview', `${vp.name} close-preview`);
      }
      await page.click('#close-preview');
      await page.waitForSelector('#preview-panel', { state: 'hidden' });

      await page.locator('#folderModal .btn-close[data-bs-dismiss="modal"]').click();
      await page.waitForSelector('#folderModal.show', { state: 'hidden' });

      // 9. Sync Check Modal (#syncCheckModal) & Cloud Consent Modal (#llmConsentModal)
      await page.evaluate(() => {
        const rendered = window.Elab2ArcTables.renderSyncCheckHtml({
          rows: [
            {
              type: 'experiment',
              id: 43,
              title: 'Assay 43 Arabidopsis Stress Profiling & Mitochondrial Respiration',
              status: 'changed',
              needsConversion: true,
              record: { target: 'test-arc/assays/assay43', convertedAt: '2026-12-01T10:00:00Z' },
              sourceModifiedAt: '2026-12-04T12:00:00Z'
            }
          ],
          invalid: [],
          statusStyle: { changed: ['bg-warning text-dark', 'Changed'] }
        });
        document.getElementById('syncCheckBody').innerHTML = rendered.bodyHtml;
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('syncCheckModal')).show();
      });
      await page.waitForSelector('#syncCheckModal.show');
      await assertNoDocOverflow(page, `${vp.name} syncCheckModal`);
      await assertRectFitsViewport(page, '#syncCheckModal .table-responsive', `${vp.name} syncCheck table wrapper`);
      await assertNoInnerHorizontalScroll(page, '#syncCheckModal .table-responsive', `${vp.name} syncCheckTable`);
      const syncMetrics = await page.evaluate(() => {
        const tr = document.querySelector('#syncCheckTable tbody tr');
        return {
          cell0: tr.cells[0].innerText.trim(),
          folderW: Math.round(tr.cells[3].getBoundingClientRect().width)
        };
      });
      expect(syncMetrics.cell0, `${vp.name}: syncCheck tr.cells[0].innerText must stay intact`).toBe('experiment 43');
      expect(syncMetrics.folderW, `${vp.name}: syncCheck ARC folder column crushed (${syncMetrics.folderW}px)`).toBeGreaterThanOrEqual(120);
      await page.locator('#syncCheckModal .btn-close').click();
      await page.waitForSelector('#syncCheckModal.show', { state: 'hidden' });

      // DMP & FAIR Audit Modal suggested-fixes table
      await page.evaluate(() => {
        const body = document.getElementById('dmpAuditBody');
        if (body) {
          body.innerHTML = `<div class="table-responsive"><table class="table table-sm table-bordered small mb-2 mobile-card-table dmp-fixes-table">
            <thead><tr><th>Location</th><th>Current Term</th><th>Suggested Ontology Term</th><th>Resolver</th></tr></thead>
            <tbody><tr>
              <td class="font-monospace dmp-col-loc" data-label="Location">assays/Arabidopsis_Seed_Germination/isa.assay.xlsx!Growth:G2</td>
              <td class="dmp-col-cur" data-label="Current Term">drought stress</td>
              <td class="dmp-col-sug" data-label="Suggested Term">drought (ENVO:1000745)</td>
              <td class="dmp-col-res" data-label="Resolver">swatedb</td>
            </tr></tbody>
          </table></div>`;
        }
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('dmpAuditModal')).show();
      });
      await page.waitForSelector('#dmpAuditModal.show');
      await assertNoDocOverflow(page, `${vp.name} dmpAuditModal`);
      await assertNoInnerHorizontalScroll(page, '#dmpAuditModal .modal-body', `${vp.name} dmpAuditModal body`);
      await assertRectFitsViewport(page, '#dmpAuditBody .dmp-col-res', `${vp.name} dmp resolver cell visible`);
      await page.locator('#dmpAuditModal .btn-close').click();
      await page.waitForSelector('#dmpAuditModal.show', { state: 'hidden' });

      await page.evaluate(() => {
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('llmConsentModal')).show();
      });
      await page.waitForSelector('#llmConsentModal.show');
      await assertNoDocOverflow(page, `${vp.name} llmConsentModal`);
      if (vp.isCompact) {
        await assertMinTapHeight(page, '#llmConsentCancelBtn', `${vp.name} llmConsentCancelBtn`);
        await assertMinTapHeight(page, '#llmConsentAcceptBtn', `${vp.name} llmConsentAcceptBtn`);
      }
      await page.click('#llmConsentCancelBtn');

      expect(pageErrors, `${vp.name} pageerrors`).toEqual([]);
      expect(consoleErrors, `${vp.name} console errors`).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
