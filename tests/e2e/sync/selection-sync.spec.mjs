// Real Chromium E2E test verifying all 6 selection-sync bugs & Elab2ArcSelection
// against the unmodified worktree index.html (with mocked eLabFTW HTTP endpoints).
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
  '.png': 'image/png'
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
    { id: 70, title: 'Exp 70 Glucose <img src=x onerror=window.__xss=1>', date: '2026-12-01', fullname: 'Alice', body: '<p>Body 70</p>', items_links: [{ entityid: 4, title: 'Res 4 Microscope', category_title: 'Equipment', page: 'database.php' }], experiments_links: [{ entityid: 4, title: 'Exp 4 Linked', page: 'experiments.php' }], uploads: [] },
    { id: 44, title: 'Exp 44 Bioinfo', date: '2026-12-01', fullname: 'Alice', body: '<p>Body 44</p>', items_links: [], experiments_links: [], uploads: [] },
    { id: 43, title: 'Exp 43 Seq', date: '2026-12-01', fullname: 'Alice', body: '<p>Body 43</p>', items_links: [], experiments_links: [], uploads: [] },
    { id: 42, title: 'Exp 42 LibPrep', date: '2026-12-01', fullname: 'Alice', body: '<p>Body 42</p>', items_links: [], experiments_links: [], uploads: [] },
    { id: 4, title: 'Exp 4 Linked', date: '2026-12-01', fullname: 'Alice', body: '<p>Body 4</p>', items_links: [], experiments_links: [], uploads: [] }
  ];
  const resources = [
    { id: 4, title: 'Res 4 Microscope', date: '2026-12-01', fullname: 'Alice', body: '<p>Res 4</p>', items_links: [], experiments_links: [], uploads: [] }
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
        res.end(JSON.stringify([{ userid: 1, fullname: 'Alice' }]));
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
        const q = u.searchParams.get('q') || '';
        const list = q ? experiments.filter(e => String(e.id).includes(q) || e.title.toLowerCase().includes(q.toLowerCase())) : experiments;
        res.writeHead(200);
        res.end(JSON.stringify(list));
        return;
      }
      if (u.pathname.includes('/items')) {
        const q = u.searchParams.get('q') || '';
        const list = q ? resources.filter(r => String(r.id).includes(q) || r.title.toLowerCase().includes(q.toLowerCase())) : resources;
        res.writeHead(200);
        res.end(JSON.stringify(list));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'unknown' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

test('Real Chromium E2E: SelectionStore fixes all 6 bugs with zero duplicate IDs and zero XSS', async ({ page }) => {
  test.setTimeout(30000);
  const { server: appSrv, port: appPort } = await startStaticServer(APP_ROOT);
  const { server: elabSrv, port: elabPort } = await startMockElabServer();
  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('PAGEERROR:', err.message); });
  page.on('console', msg => { if (msg.type() === 'error') console.error('CONSOLE_ERR:', msg.text()); });

  try {
    await page.addInitScript(({ elabPort }) => {
      localStorage.setItem('elab2arc_elabtoken', 'test-token-123');
      localStorage.setItem('instance', `http://127.0.0.1:${elabPort}/api/v2/`);
      localStorage.removeItem('elabid');
    }, { elabPort });

    await page.goto(`http://127.0.0.1:${appPort}/index.html?elabURL=http://127.0.0.1:${elabPort}/api/v2/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.Elab2ArcSelection && !!window.Elab2ArcElabClient && !!window.fillElabTable);

    // Seed TokenStore, switch to eLabFTW tab, and populate #elabTable from mock eLabFTW server
    await page.evaluate(async (elabPort) => {
      if (window.TokenStore && typeof window.TokenStore.set === 'function') {
        window.TokenStore.set('elabtoken', 'test-token-123');
      }
      const tokEl = document.getElementById('elabToken');
      if (tokEl) tokEl.value = 'test-token-123';
      const inp = document.getElementById('elabURLInput1');
      if (inp) inp.value = `http://127.0.0.1:${elabPort}/api/v2/`;
      if (typeof window.showTab === 'function') window.showTab('elabftwTab');
      await window.fillElabTable();
    }, elabPort);
    await page.waitForSelector('#checkExp70');

    // Verify XSS payload in Exp 70 title did NOT execute
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();

    // 1. Select 4 experiments -> deselect 2 -> leaves 70,43
    await page.check('#checkExp70');
    await page.check('#checkExp44');
    await page.check('#checkExp43');
    await page.check('#checkExp42');
    expect(await page.inputValue('#elabExperimentid')).toBe('70,44,43,42');

    await page.uncheck('#checkExp44');
    await page.uncheck('#checkExp42');
    expect(await page.inputValue('#elabExperimentid')).toBe('70,43');

    // 2. Bug #1: Searching/refreshing #elabTable ("update") MUST keep 70 visually checked
    await page.evaluate(async () => {
      await window.fillElabTable('?q=70&order=id&sort=des&limit=99&', 'elabTable', 'update');
    });
    expect(await page.isChecked('#checkExp70')).toBe(true);
    expect(await page.inputValue('#elabExperimentid')).toBe('70,43');

    // 3. Bug #1 & #6: Appending duplicate (70) + new (43) MUST preserve #checkExp70 checked & create 0 duplicate IDs
    await page.evaluate(async () => {
      await window.fillElabTable('?q=70&', 'elabTable', 'append', { Experiment: window.typeConfig.Experiment }, 70);
      await window.fillElabTable('?q=43&', 'elabTable', 'append', { Experiment: window.typeConfig.Experiment }, 43);
    });
    expect(await page.locator('#elabTable input[data-type="Experiment"][data-id="70"]').count()).toBe(1);
    expect(await page.isChecked('#checkExp70')).toBe(true);
    expect(await page.isChecked('#checkExp43')).toBe(true);

    // 4. Bug #3: selectEntriesNeedingSync() updates BOTH textarea AND #elabTable checkboxes
    await page.evaluate(() => {
      window._lastSyncCheck = {
        rows: [
          { type: 'experiment', id: 43, needsConversion: true },
          { type: 'experiment', id: 70, needsConversion: false }
        ]
      };
      window.selectEntriesNeedingSync();
    });
    expect(await page.inputValue('#elabExperimentid')).toBe('43');
    expect(await page.isChecked('#checkExp43')).toBe(true);
    expect(await page.isChecked('#checkExp70')).toBe(false);

    // 5. Live typing trailing comma in #elabExperimentid must NOT be eaten
    await page.fill('#elabExperimentid', '43, ');
    expect(await page.inputValue('#elabExperimentid')).toBe('43, ');

    // 6. Bug #5: Preview / Linked-Items modal uses distinct multiCheckExp4 / multiCheckRes4 & initializes checked state
    await page.evaluate(() => {
      window.Elab2ArcSelection.defaultStore.set({ elabExperimentid: [70, 4], elabResourceid: [] });
    });
    await page.evaluate(async () => {
      const link = document.querySelector('#elabTable a[data-id="70"]');
      await window.elabPreview(link);
    });
    await page.waitForSelector('#multiCheckExp4');
    await page.waitForSelector('#multiCheckRes4');
    expect(await page.isChecked('#multiCheckExp4')).toBe(true);
    expect(await page.isChecked('#multiCheckRes4')).toBe(false);

    // Toggle Res 4 via linkCheck -> updates Resource textarea without colliding with Exp 4
    await page.click('#multiCheckRes4');
    await expect.poll(async () => page.inputValue('#elabResourceid')).toBe('4');
    expect(await page.inputValue('#elabExperimentid')).toBe('70,4');

    // Zero duplicate IDs anywhere in #elabTable or linked-items checkboxes
    const dupIds = await page.evaluate(() => {
      const ids = Array.from(document.querySelectorAll('#elabTable [id], [name="multiElabCheckbox"][id]')).map(el => el.id);
      return ids.filter((id, i) => ids.indexOf(id) !== i);
    });
    expect(dupIds).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    appSrv.close();
    elabSrv.close();
  }
});
