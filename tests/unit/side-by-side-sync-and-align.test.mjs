import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

// Load microdiff + daff + sync engine
const microdiffMod = require('microdiff');
globalThis.microdiff = typeof microdiffMod === 'function' ? microdiffMod : microdiffMod.default;
globalThis.daff = require('daff');

const _syncReq = require(path.join(ROOT, 'js', 'modules', 'sync-state-20261130.js'));
const Sync = _syncReq && _syncReq.collectStatuses ? _syncReq : globalThis.Elab2ArcSync;
const _storeReq = require(path.join(ROOT, 'js', 'modules', 'conversion-settings-store.js'));
const StoreFactory = _storeReq && _storeReq.createConversionStore ? _storeReq : globalThis.Elab2ArcStoreFactory;
const _runnerReq = require(path.join(ROOT, 'js', 'modules', 'arc-sync-runner.js'));
const SyncRunner = _runnerReq && _runnerReq.runSyncCheck ? _runnerReq : globalThis.Elab2ArcSyncRunner;
const _wsReq = require(path.join(ROOT, 'js', 'modules', 'arc-workspace-manager.js'));
const Workspace = _wsReq && _wsReq.createWorkspaceManager ? _wsReq : globalThis.Elab2ArcWorkspace;
const _tablesReq = require(path.join(ROOT, 'js', 'modules', 'ui-tables.js'));
const Tables = _tablesReq && _tablesReq.renderElabWorkbenchRows ? _tablesReq : globalThis.Elab2ArcTables;

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); }
  };
}

test('Elab2ArcSync.collectStatuses ignores .eln / non-eLabFTW sync.json records without throwing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-eln-sync-'));
  const repoDir = path.join(tmpDir, 'demo-arc');
  const instance = 'https://elab.dataplan.top/api/v2/';

  try {
    fs.mkdirSync(path.join(repoDir, 'assays', 'Exp_70', 'elab2arc-metadata'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'assays', 'Amidation', 'elab2arc-metadata'), { recursive: true });

    const exp70 = { id: 70, title: 'Exp 70', body: '<p>Protocol</p>', modified_at: '2026-12-10 10:00:00' };
    const rec70 = Sync.buildRecord({
      instance,
      entryType: 'experiment',
      entry: exp70,
      targetPath: 'assays/Exp_70',
      llm: true,
      llmRequested: true,
      llmModel: 'MiniMax-M3.1-Flash',
      llmModelRequested: 'MiniMax-M3.1-Flash',
      llmProvider: 'dataplan'
    });
    await Sync.writeRecord(fs, repoDir + '/', rec70);

    // Write a realistic .eln sync.json with source.type = "eln" and non-numeric id = "./AI4-001/"
    const elnSync = {
      schema: 'elab2arc-sync/2',
      source: {
        instance: 'alt-input:eln:Export workbook.eln',
        type: 'eln',
        id: './AI4-001/',
        title: 'Amidation',
        sourceEln: 'AI4Green'
      },
      target: 'assays/Amidation',
      entry: { id: './AI4-001/', title: 'Amidation', protocolDigest: 'abc123' },
      convertedAt: '2026-12-10T10:21:27.826Z',
      tool: 'elab2ARC (eln)',
      llm: true,
      llmRequested: true
    };
    fs.writeFileSync(
      path.join(repoDir, 'assays', 'Amidation', 'elab2arc-metadata', 'sync.json'),
      JSON.stringify(elnSync, null, 2)
    );

    // 1. Full scan (onlySelected: false) MUST NOT throw "Unknown eLabFTW entry type: eln"
    const full = await Sync.collectStatuses({
      fs,
      gitRoot: repoDir + '/',
      instance,
      fetchEntry: async (_t, id) => (Number(id) === 70 ? exp70 : null),
      extraEntries: [{ type: 'experiment', id: 99 }],
      onlySelected: false
    });
    assert.equal(full.arcRecords.length, 1);
    assert.equal(full.arcRecords[0].source.id, 70);
    const otherRow = full.rows.find((r) => r.status === 'other-instance');
    assert.ok(otherRow, 'non-eLabFTW .eln record should be classified as other-instance');
    assert.equal(otherRow.type, 'eln');
    const expRow = full.rows.find((r) => r.type === 'experiment' && r.id === 70);
    assert.equal(expRow.status, 'unchanged');

    // 2. Selected-only scan with 0 selected entries returns empty rows + full eLabFTW arcRecords
    let fetchCalls = 0;
    const emptySel = await Sync.collectStatuses({
      fs,
      gitRoot: repoDir + '/',
      instance,
      fetchEntry: async () => { fetchCalls++; return null; },
      extraEntries: [],
      onlySelected: true
    });
    assert.equal(fetchCalls, 0);
    assert.deepEqual(emptySel.rows, []);
    assert.equal(emptySel.arcRecords.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getTableInArcStatusForEntry does not broadcast Check failed onto eLabFTW rows on ARC-level error', () => {
  const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });
  const arcUrl = 'https://git.nfdi4plants.org/u/test-arc.git';
  const arcKey = StoreFactory.normalizeArcKey(arcUrl, 'test-arc');
  store.getState().setArcTarget({ name: 'test-arc', gitUrl: arcUrl, targetPath: 'test-arc/assays' });
  store.getState().setSelection({ experiments: ['70', '99'] });

  // First: cache errors before any check completed -> table rows return 'unchecked', NOT 'error'
  store.getState().setArcSyncCache(arcKey, { arcName: 'test-arc', error: 'Transient 503' });
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 70), 'unchecked');
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 99), 'unchecked');
  // Meanwhile Step 3 summary still surfaces the ARC-level error for the Retry banner
  assert.equal(store.getState().getSelectedSyncSummary().cacheStatus, 'error');

  // Second: after a successful check, a subsequent error preserves known status instead of 'error'
  store.getState().setArcSyncCache(arcKey, {
    arcName: 'test-arc',
    rawRows: [{
      type: 'experiment',
      id: 70,
      status: 'unchanged',
      needsConversion: false,
      record: {
        source: { type: 'experiment', id: 70, instance: 'https://elab.dataplan.top/' },
        target: 'assays/Exp_70',
        llmRequested: true,
        llmModelRequested: 'MiniMax-M3.1-Flash',
        llmProvider: 'dataplan'
      }
    }],
    arcRecords: [{
      source: { type: 'experiment', id: 70, instance: 'https://elab.dataplan.top/' },
      target: 'assays/Exp_70',
      llmRequested: true,
      llmModelRequested: 'MiniMax-M3.1-Flash',
      llmProvider: 'dataplan'
    }],
    checkedEntryKeys: ['experiment:70', 'experiment:99']
  });
  store.getState().setArcSyncCache(arcKey, { arcName: 'test-arc', error: 'Temporary offline' });
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 70), 'unchanged');
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 99), 'unchecked');
});

test('inlineWorkbench sync check only fetches selected entries and skips unselected ARC records', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-inline-sel-'));
  const repoDir = path.join(tmpDir, 'inline-arc');
  const instance = 'https://elab.dataplan.top/api/v2/';
  const arcUrl = 'https://git.nfdi4plants.org/u/inline-arc.git';
  const arcKey = StoreFactory.normalizeArcKey(arcUrl, 'inline-arc');

  const e1 = { id: 1, title: 'Exp 1', body: '<p>A</p>', modified_at: '2026-12-01 10:00:00' };
  const e2 = { id: 2, title: 'Exp 2', body: '<p>B</p>', modified_at: '2026-12-01 10:00:00' };
  const seedClonedRepo = async () => {
    fs.mkdirSync(path.join(repoDir, 'assays', 'Exp_1', 'elab2arc-metadata'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'assays', 'Exp_2', 'elab2arc-metadata'), { recursive: true });
    await Sync.writeRecord(fs, repoDir + '/', Sync.buildRecord({ instance, entryType: 'experiment', entry: e1, targetPath: 'assays/Exp_1', llm: false, llmRequested: false }));
    await Sync.writeRecord(fs, repoDir + '/', Sync.buildRecord({ instance, entryType: 'experiment', entry: e2, targetPath: 'assays/Exp_2', llm: false, llmRequested: false }));
  };

  const prevCwd = process.cwd();
  process.chdir(tmpDir);
  try {
    const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });
    const wsMgr = Workspace.createWorkspaceManager({ createVolume: () => fs });
    store.getState().setArcTarget({ name: 'inline-arc', gitUrl: arcUrl, targetPath: 'inline-arc/assays' });
    store.getState().setSelection({ experiments: ['1'] });

    const fetched = [];
    const out = await SyncRunner.runSyncCheck({
      silent: false,
      force: true,
      inlineWorkbench: true,
      canonicalArcKey: arcKey,
      arcName: 'inline-arc',
      gitUrl: arcUrl,
      targetPath: 'inline-arc/assays',
      instance,
      datahubToken: 'tok',
      extraEntries: [{ type: 'experiment', id: '1' }],
      store,
      workspaceManager: wsMgr,
      syncEngine: Sync,
      storeFactory: StoreFactory,
      globalFs: fs,
      probeRemoteHead: async () => ({ ok: true, empty: false, headOid: 'sha-inline' }),
      cloneRepo: async () => { await seedClonedRepo(); return { empty: false }; },
      fetchEntry: async (t, id) => {
        fetched.push(`${t}:${id}`);
        return Number(id) === 1 ? e1 : e2;
      },
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });

    assert.deepEqual(fetched, ['experiment:1'], 'must NOT fetch unselected experiment #2');
    assert.equal(out.result.rows.length, 1);
    assert.equal(out.result.arcRecords.length, 2, 'still indexes full ARC inventory');
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Side-by-Side ARC pane auto-expands ONLY assays & studies, sorts New at top -> Modified -> Synced, hides unselected, and reacts to selection changes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-sbs-pane-'));
  const arcName = 'sbs-demo-arc';
  const arcDir = path.join(tmpDir, arcName);
  const arcUrl = `https://git.nfdi4plants.org/u/${arcName}.git`;
  const arcKey = StoreFactory.normalizeArcKey(arcUrl, arcName);
  const instance = 'https://elab.dataplan.top/api/v2/';

  fs.mkdirSync(path.join(arcDir, 'assays', 'Assay_Synced_70', 'elab2arc-metadata'), { recursive: true });
  fs.mkdirSync(path.join(arcDir, 'assays', 'Assay_Modified_44', 'elab2arc-metadata'), { recursive: true });
  fs.mkdirSync(path.join(arcDir, 'assays', 'Assay_Old_Unselected_40', 'elab2arc-metadata'), { recursive: true });
  fs.mkdirSync(path.join(arcDir, 'studies', 'Study_Synced_10', 'elab2arc-metadata'), { recursive: true });
  fs.mkdirSync(path.join(arcDir, 'runs', 'Run_1'), { recursive: true });
  fs.mkdirSync(path.join(arcDir, 'workflows', 'Wf_1'), { recursive: true });
  fs.writeFileSync(path.join(arcDir, 'isa.investigation.xlsx'), 'xlsx-bytes');
  fs.writeFileSync(path.join(arcDir, 'README.md'), '# Demo ARC');

  const writeSync = (relDir, id, title, target) => {
    fs.writeFileSync(
      path.join(arcDir, relDir, 'elab2arc-metadata', 'sync.json'),
      JSON.stringify({
        schema: 'elab2arc-sync/2',
        source: { instance: 'https://elab.dataplan.top/', type: 'experiment', id },
        target,
        entry: { title },
        convertedAt: '2026-12-10T10:00:00.000Z',
        llmRequested: true,
        llmModelRequested: 'MiniMax-M3.1-Flash',
        llmProvider: 'dataplan'
      })
    );
  };
  writeSync('assays/Assay_Synced_70', 70, 'Glucose Treatment', 'assays/Assay_Synced_70');
  writeSync('assays/Assay_Modified_44', 44, 'Bioinformatic Analysis', 'assays/Assay_Modified_44');
  writeSync('assays/Assay_Old_Unselected_40', 40, 'Old Unselected Cultivation', 'assays/Assay_Old_Unselected_40');
  writeSync('studies/Study_Synced_10', 10, 'Plant Growth Study', 'studies/Study_Synced_10');

  const prevCwd = process.cwd();
  process.chdir(tmpDir);

  const dom = new JSDOM(`<!doctype html><html><body>
    <input id="targetPath" value="${arcName}/assays" />
    <span id="arcSidePaneTitle"></span>
    <span id="arcSidePaneStatusBadge"></span>
    <span id="arcSideCommitMeta"></span>
    <button id="arcSideBrowseFilesBtn"></button>
    <button id="arcSideOpenWebBtn"></button>
    <button id="arcSideFairBtn"></button>
    <button id="arcSideSelectChangedBtn" class="d-none"></button>
    <span id="arcStatModified">0</span>
    <span id="arcStatSynced">0</span>
    <span id="arcStatNew">0</span>
    <div id="arcSideListView"></div>
    <div id="arcSideExplorerView"></div>
    <nav id="arcExplorerBreadcrumb"></nav>
    <button id="arcExplorerUpBtn" class="d-none"></button>
    <div id="arcSidePaneBody"></div>
    <div id="arcExplorerFilePreview" class="d-none"><span id="arcExplorerPreviewTitle"></span><pre id="arcExplorerPreviewCode"></pre></div>
    <table><tbody id="elabTable">
      <tr class="elab-entry-row" data-entry-type="Experiment" data-entry-id="99"><td><a class="elab-title-link">Brand New Assay 99</a></td></tr>
      <tr class="elab-entry-row" data-entry-type="Experiment" data-entry-id="44"><td><a class="elab-title-link">Bioinformatic Analysis</a></td></tr>
      <tr class="elab-entry-row" data-entry-type="Experiment" data-entry-id="70"><td><a class="elab-title-link">Glucose Treatment</a></td></tr>
      <tr class="elab-entry-row" data-entry-type="Experiment" data-entry-id="10"><td><a class="elab-title-link">Plant Growth Study</a></td></tr>
    </tbody></table>
  </body></html>`, { url: 'http://localhost/' });

  try {
    const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });
    const wsMgr = Workspace.createWorkspaceManager({ createVolume: () => fs });
    // Put ARC ONLY in isolated workspace volume (not global FS) to verify volume fallback!
    wsMgr.setCached(arcKey, { arcKey, arcName, gitUrl: arcUrl, vol: fs, headOid: 'abc1234', records: [], invalid: [], clonedAt: Date.now() });

    store.getState().setArcTarget({ name: arcName, gitUrl: arcUrl, targetPath: `${arcName}/assays` });
    store.getState().setSelection({ experiments: ['70', '44', '99', '10'] });
    store.getState().setArcSyncCache(arcKey, {
      arcName,
      gitUrl: arcUrl,
      instance,
      targetPath: `${arcName}/assays`,
      hasFullArcInventory: true,
      rawRows: [
        { type: 'experiment', id: 70, title: 'Glucose Treatment', status: 'unchanged', needsConversion: false, record: { source: { type: 'experiment', id: 70 }, target: 'assays/Assay_Synced_70', convertedAt: '2026-12-10T10:00:00Z', llmRequested: true, llmModelRequested: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' } },
        { type: 'experiment', id: 44, title: 'Bioinformatic Analysis', status: 'changed', needsConversion: true, changes: [{ path: 'body', type: 'CHANGE' }], record: { source: { type: 'experiment', id: 44 }, target: 'assays/Assay_Modified_44', convertedAt: '2026-12-10T10:00:00Z', llmRequested: true, llmModelRequested: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' } },
        { type: 'experiment', id: 99, title: 'Brand New Assay 99', status: 'new', needsConversion: true, record: null },
        { type: 'experiment', id: 10, title: 'Plant Growth Study', status: 'unchanged', needsConversion: false, record: { source: { type: 'experiment', id: 10 }, target: 'studies/Study_Synced_10', convertedAt: '2026-12-10T10:00:00Z', llmRequested: true, llmModelRequested: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' } }
      ],
      checkedEntryKeys: ['experiment:70', 'experiment:44', 'experiment:99', 'experiment:10']
    });

    const w = dom.window;
    w.Elab2ArcStore = store;
    w.Elab2ArcStoreFactory = StoreFactory;
    w.Elab2ArcWorkspace = { defaultManager: wsMgr };
    w.Elab2ArcTables = Tables;
    w.FS = { fs: { existsSync: () => false } }; // global FS intentionally empty!
    w.elabEditedBodies = {};

    const code = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'side-by-side-workbench.js'), 'utf8');
    const ctx = vm.createContext({
      window: w,
      globalThis: w,
      document: w.document,
      localStorage: makeMemoryStorage(),
      URL: w.URL,
      Event: w.Event,
      setTimeout,
      clearTimeout,
      console
    });
    vm.runInContext(code, ctx);

    w._sideBySideState.view = 'explorer';
    w._sideBySideState.arcName = arcName;
    w._sideBySideState.gitUrl = arcUrl;
    await w.renderSideBySideArcPane({ arcName, gitUrl: arcUrl });

    const body = w.document.getElementById('arcSidePaneBody');
    const assaysSec = body.querySelector('.arc-explorer-section[data-arc-section="assays"]');
    const studiesSec = body.querySelector('.arc-explorer-section[data-arc-section="studies"]');
    assert.ok(assaysSec && assaysSec.querySelector('.arc-explorer-section-children'), 'assays/ must auto-expand');
    assert.ok(studiesSec && studiesSec.querySelector('.arc-explorer-section-children'), 'studies/ must auto-expand');

    // runs/ and workflows/ must stay collapsed (not .arc-explorer-section)
    assert.equal(body.querySelector('.arc-explorer-section[data-arc-section="runs"]'), null);
    assert.equal(body.querySelector('.arc-explorer-section[data-arc-section="workflows"]'), null);
    assert.ok(body.querySelector('.arc-explorer-row-compact[data-explorer-path="runs"]'), 'runs/ stays compact collapsed row');
    assert.ok(body.querySelector('.arc-explorer-row-compact[data-explorer-path="workflows"]'), 'workflows/ stays compact collapsed row');
    assert.ok(body.querySelector('.arc-explorer-row-compact[data-explorer-path="isa.investigation.xlsx"]'), 'xlsx stays compact row');

    // Order inside assays/: New (#99) FIRST at top -> Modified (#44) SECOND -> Synced (#70) THIRD
    const assayRows = Array.from(assaysSec.querySelectorAll('.arc-explorer-subrow'));
    assert.equal(assayRows.length, 3, 'ONLY the 3 selected assay entries should appear');
    assert.match(assayRows[0].textContent, /Brand New Assay 99.*New/s);
    assert.match(assayRows[1].textContent, /Assay_Modified_44.*Modified/s);
    assert.match(assayRows[2].textContent, /Assay_Synced_70.*Synced/s);

    // Previously converted UNSELECTED assay (#40) MUST NOT be shown!
    assert.ok(!body.textContent.includes('Assay_Old_Unselected_40'), 'unselected previously converted assay must not be shown');
    assert.match(assaysSec.textContent, /1 unselected folder not shown/);

    // Studies section shows Study_Synced_10
    const studyRows = Array.from(studiesSec.querySelectorAll('.arc-explorer-subrow'));
    assert.equal(studyRows.length, 1);
    assert.match(studyRows[0].textContent, /Study_Synced_10.*Synced/s);

    // Stats reflect ONLY selected entries (1 New, 1 Modified, 2 Synced)
    assert.equal(w.document.getElementById('arcStatNew').textContent, '1');
    assert.equal(w.document.getElementById('arcStatModified').textContent, '1');
    assert.equal(w.document.getElementById('arcStatSynced').textContent, '2');

    // Unselecting #99 in the store automatically re-renders the Side-by-Side pane immediately
    store.getState().setSelection({ experiments: ['70', '44', '10'] });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.document.getElementById('arcStatNew').textContent, '0');
    assert.ok(!body.textContent.includes('Brand New Assay 99'), 'deselected new item disappears immediately');
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    dom.window.close();
  }
});

test('Elab2ArcTables renders Select and Review inside .elab-inline-actions without graphBtn shifting alignment', () => {
  const html = Tables.renderElabWorkbenchRows(
    [
      { id: 70, title: 'Very long experiment title with cached graph', date: '2026-12-10', fullname: 'Alice' },
      { id: 59, title: 'E. coli K-12', date: '2026-12-09', fullname: 'Bob' }
    ],
    'Experiment',
    { short: 'Exp', displayName: 'Experiment', hasPreview: true },
    { previewCache: { 70: { ok: true } }, syncStatusMap: { 'experiment:70': 'unchanged', 'experiment:59': 'new' } }
  );

  const dom = new JSDOM(`<table><tbody>${html}</tbody></table>`);
  const rows = Array.from(dom.window.document.querySelectorAll('tr.elab-entry-row'));
  assert.equal(rows.length, 2);

  for (const row of rows) {
    const actions = row.querySelector('.elab-inline-actions');
    assert.ok(actions.querySelector('.elab-inline-select-pill'));
    assert.ok(actions.querySelector('.elab-inline-review-btn'));
    assert.equal(actions.querySelector('button[id^="graph"]'), null, 'graph button must NOT sit inside .elab-inline-actions');
  }
  assert.ok(rows[0].querySelector('.elab-title-main #graphExp70'), 'graph button lives inside .elab-title-main');
  dom.window.close();
});
