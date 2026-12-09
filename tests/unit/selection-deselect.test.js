// Regression tests for selection / deselection of eLabFTW IDs and sync comparison filtering:
// "I only selected 2 but 4 are shown in the comparison. The other 2 I have deselected before."
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const CORE_SRC = fs.readFileSync(path.resolve(__dirname, '..', '..', 'js', 'elab2arc-core20260504.js'), 'utf8');

function extractFunction(src, marker, endMarker) {
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `Could not find ${marker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `Could not find ${endMarker} after ${marker}`);
  return src.slice(start, end);
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function makeSelectionDom() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <textarea id="elabExperimentid"></textarea>
    <textarea id="elabResourceid"></textarea>
    <div id="elabExpInfo"></div>
    <div id="elabResInfo"></div>
    <table><tbody id="elabTable">
      <tr><td><input type="checkbox" id="checkExp101" data-type="Experiment" data-id="101"></td></tr>
      <tr><td><input type="checkbox" id="checkExp102" data-type="Experiment" data-id="102"></td></tr>
      <tr><td><input type="checkbox" id="checkExp103" data-type="Experiment" data-id="103"></td></tr>
      <tr><td><input type="checkbox" id="checkExp104" data-type="Experiment" data-id="104"></td></tr>
      <!-- Simulate duplicate appended row for 102 -->
      <tr><td><input type="checkbox" data-type="Experiment" data-id="102"></td></tr>
    </tbody></table>
    <div id="syncCheckBody"></div>
    <button id="syncCheckSelectBtn"></button>
  </body></html>`, { runScripts: 'outside-only', url: 'http://localhost/' });
  const w = dom.window;
  w.typeConfig = {
    Experiment: { short: 'Exp' },
    Resource: { short: 'Res' }
  };
  w.escapeSyncHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.SYNC_STATUS_STYLE = { new: ['bg-primary', 'New'], changed: ['bg-warning', 'Changed'], unchanged: ['bg-success', 'Unchanged'] };
  w.formatSyncEntryChanges = () => '';
  w.elabCheckSync = () => {};
  w.fillElabTable = async () => {};

  const storeSrc = fs.readFileSync(path.resolve(__dirname, '..', '..', 'js', 'modules', 'selection-store.js'), 'utf8');
  const tablesSrc = fs.readFileSync(path.resolve(__dirname, '..', '..', 'js', 'modules', 'ui-tables.js'), 'utf8');
  const listSyncCode = extractFunction(CORE_SRC, 'function elabListSync(newList)', 'window.updateelabList =');
  const helpersCode = extractFunction(CORE_SRC, 'const textToElabid = (text) =>', 'window.elabPreview =');
  const addIdCode = extractFunction(CORE_SRC, 'function addidToText(ele)', 'window.fillElabTable =');
  const renderSyncCode = extractFunction(CORE_SRC, 'function renderSyncCheck({ rows, invalid }', 'window.selectEntriesNeedingSync =');

  w.eval(`
    ${storeSrc}
    ${tablesSrc}
    ${helpersCode}
    ${listSyncCode}
    ${addIdCode}
    ${renderSyncCode}
    window._test = { elabListSync, addidToText, linkCheck, renderSyncCheck };
  `);
  return w;
}

test('selecting 4 entries then deselecting 2 (even with duplicate DOM rows) leaves only 2 IDs', () => {
  const w = makeSelectionDom();
  const cbs = [101, 102, 103, 104].map(id => w.document.getElementById('checkExp' + id));
  // Select all 4
  cbs.forEach(cb => { cb.checked = true; w._test.addidToText(cb); });
  assert.strictEqual(w.document.getElementById('elabExperimentid').value, '101,102,103,104');

  // Deselect 102 and 104 (note: 102 has a duplicate row in the table)
  cbs[1].checked = false; w._test.addidToText(cbs[1]);
  cbs[3].checked = false; w._test.addidToText(cbs[3]);

  assert.strictEqual(w.document.getElementById('elabExperimentid').value, '101,103');
  assert.deepStrictEqual(JSON.parse(w.localStorage.getItem('elabid')).elabExperimentid, [101, 103]);
  // Duplicate checkbox for 102 must also be unchecked
  const dup102 = w.document.querySelectorAll('input[data-type="Experiment"][data-id="102"]');
  assert.strictEqual(dup102.length, 2);
  dup102.forEach(el => assert.strictEqual(el.checked, false));
});

test('deselecting via linkCheck when row is filtered out of DOM still removes the ID', async () => {
  const w = makeSelectionDom();
  w._test.elabListSync({ elabExperimentid: [101, 102, 205, 206], elabResourceid: [] });
  // 205 and 206 are NOT in the DOM table; uncheck them via linkCheck
  await w._test.linkCheck({ checked: false, dataset: { type1: 'Experiment', id: '205' } });
  await w._test.linkCheck({ checked: false, dataset: { type1: 'Experiment', id: '206' } });
  assert.strictEqual(w.document.getElementById('elabExperimentid').value, '101,102');
});

test('renderSyncCheck uses plain-language footer with Details hover tooltip and onlySelected collectStatuses skips unselected ARC entries', async () => {
  const w = makeSelectionDom();
  const data = {
    rows: [
      { type: 'experiment', id: 103, title: 'C', status: 'new', needsConversion: true },
      { type: 'experiment', id: 104, title: 'D', status: 'changed', needsConversion: true }
    ],
    invalid: []
  };
  w._lastSyncCheck = data;
  w._test.renderSyncCheck(data);
  const trs = w.document.querySelectorAll('#syncCheckTable tbody tr');
  assert.strictEqual(trs.length, 2);
  assert.strictEqual(trs[0].cells[0].textContent.trim(), 'experiment 103');
  const bodyHtml = w.document.getElementById('syncCheckBody').innerHTML;
  assert.ok(bodyHtml.includes('Compared with the last conversion stored in the ARC.'), bodyHtml);
  assert.ok(bodyHtml.includes('Details') && bodyHtml.includes('elab2arc-metadata/sync.json'), bodyHtml);

  // Verify Elab2ArcSync.collectStatuses({ onlySelected: true }) never fetches or returns unselected ARC entries
  const vm = require('vm');
  vm.runInThisContext(fs.readFileSync(path.resolve(__dirname, '..', '..', 'js', 'modules', 'sync-state-20261130.js'), 'utf8'));
  const Sync = globalThis.Elab2ArcSync;
  const files = {
    '/arc/assays/exp101/elab2arc-metadata/sync.json': JSON.stringify({
      schema: 'elab2arc-sync/2',
      source: { instance: 'https://elab.test', type: 'experiment', id: 101 },
      target: 'assays/exp101',
      entry: { id: 101, title: 'Old 101', body: '' },
      isa: { sheets: {} }
    }),
    '/arc/assays/exp102/elab2arc-metadata/sync.json': JSON.stringify({
      schema: 'elab2arc-sync/2',
      source: { instance: 'https://elab.test', type: 'experiment', id: 102 },
      target: 'assays/exp102',
      entry: { id: 102, title: 'Old 102', body: '' },
      isa: { sheets: {} }
    })
  };
  const mockFs = {
    existsSync: p => Boolean(files[p]) || p === '/arc/assays' || p === '/arc/assays/exp101' || p === '/arc/assays/exp102' || p === '/arc/assays/exp101/elab2arc-metadata' || p === '/arc/assays/exp102/elab2arc-metadata',
    readdirSync: p => p === '/arc/assays' ? ['exp101', 'exp102'] : [],
    statSync: p => ({ isDirectory: () => !files[p] }),
    readFileSync: p => files[p],
    promises: {
      readdir: async p => {
        if (p === '/arc/assays') return ['exp101', 'exp102'];
        const err = new Error('ENOENT'); err.code = 'ENOENT'; throw err;
      },
      stat: async p => {
        if (files[p] || p === '/arc/assays' || p === '/arc/assays/exp101' || p === '/arc/assays/exp102') {
          return { isDirectory: () => !files[p] };
        }
        const err = new Error('ENOENT'); err.code = 'ENOENT'; throw err;
      },
      readFile: async p => {
        if (files[p]) return files[p];
        const err = new Error('ENOENT'); err.code = 'ENOENT'; throw err;
      }
    }
  };
  const fetchedIds = [];
  const res = await Sync.collectStatuses({
    fs: mockFs,
    gitRoot: '/arc',
    instance: 'https://elab.test/api/v2/',
    extraEntries: [{ type: 'experiment', id: 103 }, { type: 'experiment', id: 104 }],
    onlySelected: true,
    fetchEntry: async (_type, id) => { fetchedIds.push(id); return { id, title: `Exp ${id}`, body: '' }; }
  });
  assert.deepStrictEqual(fetchedIds, [103, 104]);
  assert.deepStrictEqual(res.rows.map(r => r.id), [103, 104]);
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL ${name}\n`, err);
      process.exitCode = 1;
    }
  }
  console.log(`\n${passed}/${tests.length} passed`);
})();
