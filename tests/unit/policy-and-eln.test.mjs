import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const git = require('isomorphic-git');
const microdiffMod = require('microdiff');
const microdiff = microdiffMod.default || microdiffMod;
globalThis.microdiff = microdiff;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const _zReq = require(path.join(ROOT, 'js', 'vendor', 'zustand-vanilla.js'));
const _sReq = require(path.join(ROOT, 'js', 'modules', 'conversion-settings-store.js'));
const StoreFactory = _sReq && _sReq.createConversionStore ? _sReq : globalThis.Elab2ArcStoreFactory;
void _zReq;

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [String(k), String(v)]));
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); }
  };
}

function makeRawRow(id, opts = {}) {
  const hasRecord = opts.hasRecord !== false;
  return {
    type: opts.type || 'experiment',
    id,
    title: opts.title || `Experiment ${id}`,
    status: opts.status || (hasRecord ? 'unchanged' : 'new'),
    needsConversion: opts.needsConversion !== undefined ? opts.needsConversion : !hasRecord,
    record: hasRecord ? {
      schema: 'elab2arc-sync/2',
      source: { instance: 'https://elab.dataplan.top/', type: opts.type || 'experiment', id },
      entry: { id, title: opts.title || `Experiment ${id}`, body: 'Protocol text' },
      target: `assays/Experiment_${id}`,
      convertedAt: opts.convertedAt || '2026-12-01T10:00:00.000Z',
      llm: opts.llm !== undefined ? opts.llm : true,
      llmRequested: opts.llmRequested !== undefined ? opts.llmRequested : true,
      llmModel: opts.llmModel || 'MiniMax-M3.1-Flash',
      llmModelRequested: opts.llmModelRequested || 'MiniMax-M3.1-Flash',
      llmProvider: opts.llmProvider || 'dataplan'
    } : null,
    changes: []
  };
}

function makeFakeMemfs(initialFiles = {}) {
  const files = new Map();
  const dirs = new Set(['', '/', '.']);
  const norm = (p) => String(p || '').replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  const ensureParents = (filePath) => {
    const clean = norm(filePath);
    const parts = clean.split('/').filter(Boolean);
    let cur = clean.startsWith('/') ? '' : '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : (clean.startsWith('/') ? `/${parts[i]}` : parts[i]);
      dirs.add(cur);
    }
  };
  for (const [k, v] of Object.entries(initialFiles)) {
    const clean = norm(k);
    ensureParents(clean);
    files.set(clean, v);
  }
  const mkdirSync = (dirPath) => {
    const clean = norm(dirPath);
    const parts = clean.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : (clean.startsWith('/') ? `/${part}` : part);
      dirs.add(cur);
    }
  };
  const existsSync = (p) => {
    const clean = norm(p);
    return files.has(clean) || dirs.has(clean);
  };
  const readFileSync = (p) => {
    const clean = norm(p);
    if (!files.has(clean)) {
      const err = new Error(`ENOENT: ${clean}`);
      err.code = 'ENOENT';
      throw err;
    }
    return files.get(clean);
  };
  const writeFileSync = (p, data) => {
    const clean = norm(p);
    ensureParents(clean);
    files.set(clean, data);
  };
  const readdirSync = (dirPath) => {
    const clean = norm(dirPath);
    const prefix = clean === '/' ? '/' : `${clean}/`;
    const names = new Set();
    for (const k of files.keys()) {
      if (k.startsWith(prefix)) {
        const rest = k.slice(prefix.length);
        const first = rest.split('/')[0];
        if (first) names.add(first);
      }
    }
    for (const d of dirs) {
      if (d !== clean && d.startsWith(prefix)) {
        const rest = d.slice(prefix.length);
        const first = rest.split('/')[0];
        if (first) names.add(first);
      }
    }
    return Array.from(names).sort();
  };
  return {
    _files: files,
    existsSync,
    mkdirSync,
    readFileSync,
    writeFileSync,
    readdirSync,
    promises: {
      mkdir: async (p) => mkdirSync(p),
      writeFile: async (p, data) => writeFileSync(p, data),
      readFile: async (p) => readFileSync(p),
      readdir: async (p) => readdirSync(p),
      access: async (p) => { if (!existsSync(p)) throw new Error(`ENOENT: ${p}`); },
      stat: async (p) => {
        const clean = norm(p);
        if (dirs.has(clean)) return { isDirectory: () => true, isFile: () => false };
        if (files.has(clean)) return { isDirectory: () => false, isFile: () => true };
        const err = new Error(`ENOENT: ${clean}`);
        err.code = 'ENOENT';
        throw err;
      }
    }
  };
}

function loadModulesInVm(relPaths, globals = {}) {
  const ctx = {
    console: { log() {}, info() {}, debug() {}, warn() {}, error: console.error },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    URL,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    AbortController,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
    },
    Event: class Event {
      constructor(type) { this.type = type; }
    },
    dispatchEvent() {},
    addEventListener() {},
    microdiff,
    ...globals
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const rel of relPaths) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
  }
  return ctx;
}

// ============================================================================
// 1. 3-way conversion policy ('skip' | 'all' | 'improve') in conversion-settings-store.js
// ============================================================================
test('conversion-settings-store supports 3-way unchangedHandling (skip / all / improve)', () => {
  assert.equal(StoreFactory.normalizeUnchangedHandling('skip'), 'skip');
  assert.equal(StoreFactory.normalizeUnchangedHandling('all'), 'all');
  assert.equal(StoreFactory.normalizeUnchangedHandling('renew'), 'all');
  assert.equal(StoreFactory.normalizeUnchangedHandling('improve'), 'improve');
  assert.equal(StoreFactory.normalizeUnchangedHandling('IMPROVE'), 'improve');
  assert.equal(StoreFactory.normalizeUnchangedHandling('unknown'), 'skip');

  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  store.getState().setSelection({ experiments: ['10', '11', '12'], resources: [] });
  store.getState().setArcTarget({
    name: 'policy-arc',
    gitUrl: 'https://git.nfdi4plants.org/lab/policy-arc.git',
    targetPath: 'policy-arc/assays'
  });
  const arcKey = store.getState().arc.key;
  store.getState().setArcSyncCache(arcKey, {
    arcName: 'policy-arc',
    rawRows: [
      makeRawRow(10),
      makeRawRow(11),
      makeRawRow(12, { hasRecord: false })
    ],
    checkedEntryKeys: ['experiment:10', 'experiment:11', 'experiment:12']
  });

  // Default: 'skip'
  assert.equal(store.getState().unchangedHandling, 'skip');
  assert.equal(store.getState().shouldUseIncrementalSync(), true);
  assert.equal(store.getState().shouldImproveLastConversion(), false);
  let sum = store.getState().getSelectedSyncSummary();
  assert.equal(sum.effectiveSource, 'elabftw');
  assert.equal(sum.effectiveTotalSelected, 3);
  assert.equal(sum.willSkipCount, 2);
  assert.equal(sum.willConvertCount, 1);
  assert.equal(sum.willImproveCount, 0);

  // 'all' (Renew conversion from scratch)
  store.getState().setUnchangedHandling('all');
  assert.equal(store.getState().shouldUseIncrementalSync(), false);
  assert.equal(store.getState().shouldImproveLastConversion(), false);
  sum = store.getState().getSelectedSyncSummary();
  assert.equal(sum.willSkipCount, 0);
  assert.equal(sum.willConvertCount, 3);
  assert.equal(sum.willImproveCount, 0);

  // 'improve' (Improve last conversion on top of existing ARC draft)
  store.getState().setUnchangedHandling('improve');
  assert.equal(store.getState().unchangedHandling, 'improve');
  assert.equal(store.getState().shouldUseIncrementalSync(), false);
  assert.equal(store.getState().shouldImproveLastConversion(), true);
  sum = store.getState().getSelectedSyncSummary();
  assert.equal(sum.unchangedHandling, 'improve');
  assert.equal(sum.willSkipCount, 0);
  assert.equal(sum.willConvertCount, 3);
  assert.equal(sum.willImproveCount, 2);

  // Retargeting SAME ARC preserves 'improve'; switching to a DIFFERENT ARC resets to 'skip'
  store.getState().setArcTarget({
    name: 'policy-arc',
    gitUrl: 'https://git.nfdi4plants.org/lab/policy-arc.git',
    targetPath: 'policy-arc/studies',
    targetMode: 'studies'
  });
  assert.equal(store.getState().unchangedHandling, 'improve');

  store.getState().setArcTarget({
    name: 'other-arc',
    gitUrl: 'https://git.nfdi4plants.org/lab/other-arc.git',
    targetPath: 'other-arc/assays'
  });
  assert.equal(store.getState().unchangedHandling, 'skip');
});

// ============================================================================
// 2. Unified ELN/File & Kadi4Mat selection & sync summary in conversion-settings-store.js
// ============================================================================
test('conversion-settings-store setAltSelection / getEffectiveSelection / computeSelectedSyncSummary handle .eln & Kadi4Mat', () => {
  const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });

  // Initially empty -> elabftw with 0
  assert.equal(store.getState().getEffectiveSelection().source, 'elabftw');
  assert.equal(store.getState().getEffectiveSelection().total, 0);

  // Load .eln file items while activeSource is still 'elabftw' and eLabFTW selection is empty:
  // immediately populates effective selection with 'file'!
  store.getState().setAltSelection({
    source: 'file',
    label: 'export.eln',
    items: [
      { id: 'exp-1', title: 'PCR Run', type: 'experiment' },
      { id: 'exp-2', title: 'Gel Analysis', type: 'experiment' }
    ]
  });
  let eff = store.getState().getEffectiveSelection();
  assert.equal(eff.source, 'file');
  assert.equal(eff.label, 'export.eln');
  assert.equal(eff.total, 2);
  assert.equal(eff.items.length, 2);

  // Select an ARC -> summary shows radio and clear .eln / File message
  store.getState().setArcTarget({ name: 'eln-arc', gitUrl: 'https://git.nfdi4plants.org/u/eln-arc.git' });
  store.getState().setUnchangedHandling('improve');
  let sum = store.getState().getSelectedSyncSummary();
  assert.equal(sum.effectiveSource, 'file');
  assert.equal(sum.effectiveTotalSelected, 2);
  assert.equal(sum.totalSelected, 2);
  assert.equal(sum.showRadio, true);
  assert.equal(sum.willConvertCount, 2);
  assert.equal(sum.willImproveCount, 2);
  assert.match(sum.statusMessage, /\.eln \/ File/);
  assert.match(sum.statusMessage, /Improve last conversion/);

  // Selecting eLabFTW entries while activeSource === 'elabftw' prioritizes eLabFTW
  store.getState().setSelection({ experiments: ['70'], resources: [] });
  assert.equal(store.getState().getEffectiveSelection().source, 'elabftw');

  // Switching activeSource to 'file' prioritizes .eln file selection again
  store.getState().setActiveSource('file');
  assert.equal(store.getState().getEffectiveSelection().source, 'file');

  // Switch to Kadi4Mat records & activeSource = 'other-eln'
  store.getState().setAltSelection({
    source: 'kadi4mat',
    label: 'https://kadi.example.org',
    items: [{ id: '501', title: 'Catalysis Screen', type: 'kadi4mat' }]
  });
  store.getState().setActiveSource('other-eln');
  eff = store.getState().getEffectiveSelection();
  assert.equal(eff.source, 'kadi4mat');
  assert.equal(eff.total, 1);
  sum = store.getState().getSelectedSyncSummary();
  assert.equal(sum.effectiveSource, 'kadi4mat');
  assert.equal(sum.showRadio, true);
  assert.match(sum.statusMessage, /Kadi4Mat/);

  // Empty file update or clearAltSelection('file') MUST NOT wipe Kadi4Mat selection
  store.getState().setAltSelection({ source: 'file', label: '', items: [] });
  store.getState().clearAltSelection('file');
  assert.equal(store.getState().altSelection.source, 'kadi4mat');
  assert.equal(store.getState().altSelection.items.length, 1);

  store.getState().clearAltSelection('kadi4mat');
  assert.equal(store.getState().altSelection.items.length, 0);
});

// ============================================================================
// 3. ui-redesign-controller.js: ELN/Kadi4Mat summary, 3-way radios, Start button & dispatch
// ============================================================================
test('ui-redesign-controller renders ELN & Kadi4Mat in ARCs tab, toggles all 3 policy radios, and dispatches startUnifiedConversion', () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <textarea id="elabExperimentid"></textarea>
    <textarea id="elabResourceid"></textarea>
    <span id="gitlabInfo"></span>
    <span id="arcInfo">Please select an ARC</span>
    <input id="targetPath" value="">
    <div id="sourceCardElabftw" data-source="elabftw"></div>
    <div id="sourceCardFile" data-source="file"></div>
    <div id="sourceCardOtherEln" data-source="other-eln"></div>
    <div id="sourcePanelElabftw"></div>
    <div id="sourcePanelFile" class="d-none"></div>
    <div id="sourcePanelOtherEln" class="d-none"></div>
    <div id="filePreviewPanel" class="d-none">
      <strong id="filePreviewTitle"></strong>
      <input type="checkbox" id="filePreviewSelectAll" checked>
      <div id="filePreviewWarnings"></div>
      <table><tbody id="filePreviewEntriesTable"></tbody></table>
    </div>
    <button id="extConvertBtn" disabled></button>
    <button id="extContinueToArcBtn" disabled></button>
    <div id="kadiRecordsContainer" class="d-none">
      <table><tbody id="kadiRecordsTable"></tbody></table>
    </div>
    <button id="kadiConvertBtn" disabled></button>
    <button id="kadiContinueToArcBtn" disabled></button>
    <div id="arcSelectedEntriesSummary"></div>
    <div id="alreadyConvertedCheckState"></div>
    <div id="alreadyConvertedStatusText"></div>
    <div id="alreadyConvertedRadioGroup" class="d-none">
      <input type="radio" name="unchangedHandling" id="skipUnchangedRadio" value="skip" checked>
      <label id="skipUnchangedLabel" for="skipUnchangedRadio"></label>
      <input type="radio" name="unchangedHandling" id="reconvertAllRadio" value="all">
      <label id="reconvertAllLabel" for="reconvertAllRadio"></label>
      <input type="radio" name="unchangedHandling" id="improveLastRadio" value="improve">
      <label id="improveLastLabel" for="improveLastRadio"></label>
    </div>
    <input type="checkbox" id="incrementalSyncSwitch" class="d-none" checked>
    <button id="startConversionBtn" disabled></button>
    <div id="startConversionReason"></div>
  </body></html>`, { runScripts: 'outside-only', url: 'http://127.0.0.1:8000/elab2arc/' });

  const w = dom.window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  const dispatched = [];
  w.multiConvert = () => { dispatched.push('elabftw'); return 'elabftw-ok'; };
  const shownTabs = [];
  w.showTab = (tab) => { shownTabs.push(tab); };

  for (const rel of [
    'js/vendor/zustand-vanilla.js',
    'js/modules/conversion-settings-store.js',
    'js/modules/ui-tables.js',
    'js/modules/alt-input-convert-20260730.js',
    'js/modules/ui-redesign-controller.js'
  ]) {
    w.eval(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  }
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));

  // Mock alt-input conversion runners so startUnifiedConversion dispatch can be verified
  w.Elab2ArcAltInputConvert.runConversion = () => { dispatched.push('file'); return 'file-ok'; };
  w.Elab2ArcAltInputConvert.convertSelectedKadiRecords = () => { dispatched.push('kadi4mat'); return 'kadi-ok'; };

  // Select target ARC
  w.Elab2ArcStore.getState().setArcTarget({
    name: 'demo-arc',
    gitUrl: 'https://git.nfdi4plants.org/lab/demo-arc.git',
    targetPath: 'demo-arc/assays'
  });

  // 1. Render .eln preview (including XSS title test)
  w.Elab2ArcRedesign.renderFilePreview({
    fileName: 'lab-export.eln',
    format: 'eln',
    entries: [
      { id: 'e1', title: 'PCR Amplification', type: 'experiment', selected: true },
      { id: 'e2', title: '<img src=x onerror=alert(1)> Assay', type: 'experiment', selected: true }
    ],
    warnings: []
  });

  const summaryEl = w.document.getElementById('arcSelectedEntriesSummary');
  const startBtn = w.document.getElementById('startConversionBtn');
  assert.match(summaryEl.textContent, /\.eln \/ File Import — 2 entries:/);
  assert.match(summaryEl.textContent, /PCR Amplification/);
  assert.equal(summaryEl.querySelectorAll('img').length, 0, 'XSS in file title must be escaped');
  assert.equal(startBtn.disabled, false, '#startConversionBtn must be enabled for .eln entries');
  assert.equal(w.document.getElementById('extContinueToArcBtn').disabled, false);
  assert.equal(w.document.getElementById('alreadyConvertedRadioGroup').classList.contains('d-none'), false);

  // Uncheck second entry -> count drops to 1
  const checks = w.document.querySelectorAll('#filePreviewEntriesTable .file-preview-entry-check');
  checks[1].checked = false;
  checks[1].dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.match(summaryEl.textContent, /\.eln \/ File Import — 1 entry:/);

  // Toggle 3-way policy radios: skip -> all -> improve
  const allRadio = w.document.getElementById('reconvertAllRadio');
  const improveRadio = w.document.getElementById('improveLastRadio');
  const skipRadio = w.document.getElementById('skipUnchangedRadio');
  const incSwitch = w.document.getElementById('incrementalSyncSwitch');

  allRadio.checked = true;
  allRadio.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(w.Elab2ArcStore.getState().unchangedHandling, 'all');
  assert.equal(incSwitch.checked, false);
  assert.match(w.document.getElementById('startConversionReason').textContent, /renew conversion/i);

  improveRadio.checked = true;
  improveRadio.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(w.Elab2ArcStore.getState().unchangedHandling, 'improve');
  assert.equal(incSwitch.checked, false);
  assert.match(w.document.getElementById('startConversionReason').textContent, /improve last conversion/i);

  skipRadio.checked = true;
  skipRadio.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(w.Elab2ArcStore.getState().unchangedHandling, 'skip');
  assert.equal(incSwitch.checked, true);

  // Clicking Start Conversion dispatches to file runConversion()
  w.Elab2ArcRedesign.startUnifiedConversion();
  assert.deepEqual(dispatched, ['file']);

  // 2. Render Kadi4Mat records & select a record
  w.Elab2ArcAltInputConvert._internal.renderKadiRecords([
    { id: '501', title: 'Catalysis Screen', identifier: 'cat-501', fullname: 'Ada' },
    { id: '502', title: 'NMR Scan', identifier: 'nmr-502', fullname: 'Max' }
  ]);
  const kadiChecks = w.document.querySelectorAll('#kadiRecordsTable .kadi-record-checkbox');
  kadiChecks[0].checked = true;
  kadiChecks[0].dispatchEvent(new w.Event('change', { bubbles: true }));
  w.Elab2ArcRedesign.continueAltSourceToArcTab('kadi4mat');
  assert.equal(shownTabs.at(-1), 'arcTab');
  assert.equal(w.document.getElementById('kadiContinueToArcBtn').disabled, false);
  assert.match(summaryEl.textContent, /Kadi4Mat — 1 record:/);
  assert.match(summaryEl.textContent, /Catalysis Screen/);
  assert.equal(startBtn.disabled, false);

  w.Elab2ArcRedesign.startUnifiedConversion();
  assert.deepEqual(dispatched, ['file', 'kadi4mat']);

  // 3. Switch back to eLabFTW with selected experiment -> dispatches to multiConvert()
  w.Elab2ArcRedesign.setActiveSource('elabftw');
  w.document.getElementById('elabExperimentid').value = '70';
  w.Elab2ArcRedesign.updateSelectionUI();
  w.Elab2ArcRedesign.startUnifiedConversion();
  assert.deepEqual(dispatched, ['file', 'kadi4mat', 'elabftw']);
});

// ============================================================================
// 4. readExistingDraftFromArc (memfs + real Git HEAD fallback) & refineConvertedEntry
// ============================================================================
test('readExistingDraftFromArc reads memfs drafts and falls back to real Git HEAD baseline', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-draft-read-'));
  try {
    await git.init({ fs, dir: tmpDir, defaultBranch: 'main' });
    const assayRel = 'assays/Growth_Assay';
    const protoDir = path.join(tmpDir, assayRel, 'protocols');
    fs.mkdirSync(protoDir, { recursive: true });

    const headDraft = { samples: [{ name: 'WT_1' }], protocols: [{ name: 'Incubation' }] };
    const jsonRel = `${assayRel}/protocols/eLabFTW_protocol_70_Growth_Assay.elab2arc.json`;
    fs.writeFileSync(path.join(tmpDir, jsonRel), JSON.stringify(headDraft, null, 2), 'utf8');
    await git.add({ fs, dir: tmpDir, filepath: jsonRel });
    await git.commit({
      fs,
      dir: tmpDir,
      author: { name: 'test', email: 'test@example.org' },
      message: 'initial draft'
    });

    const w = loadModulesInVm(
      ['js/modules/arc-fs-export-service.js', 'js/modules/conversion-pipeline.js'],
      { FS: { fs }, git }
    );
    w.Elab2ArcConversionPipeline.init({ getFs: () => fs, getGit: () => git });

    // Case 1: Reads directly from memfs/disk
    const memDraft = await w.Elab2ArcConversionPipeline.readExistingDraftFromArc({
      fs,
      git,
      gitRoot: tmpDir,
      baseAssayPath: path.join(tmpDir, assayRel),
      protocolFilename: 'eLabFTW_protocol_70_Growth_Assay.elab2arc.md'
    });
    assert.deepEqual(memDraft, headDraft);

    // Case 2: Working tree JSON deleted & folder renamed -> resolves from Git HEAD via prevSyncRecord!
    fs.unlinkSync(path.join(tmpDir, jsonRel));
    const headFallback = await w.Elab2ArcConversionPipeline.readExistingDraftFromArc({
      fs,
      git,
      gitRoot: tmpDir,
      baseAssayPath: path.join(tmpDir, 'assays/Renamed_Growth_Assay'),
      protocolFilename: 'eLabFTW_protocol_70_Renamed_Growth_Assay.elab2arc.md',
      prevSyncRecord: { target: assayRel }
    });
    assert.deepEqual(headFallback, headDraft);

    // Case 3: Non-existent assay returns null safely
    const missing = await w.Elab2ArcConversionPipeline.readExistingDraftFromArc({
      fs,
      git,
      gitRoot: tmpDir,
      baseAssayPath: path.join(tmpDir, 'assays/Does_Not_Exist'),
      protocolFilename: 'none.elab2arc.md'
    });
    assert.equal(missing, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('refineConvertedEntry refines existing draft, persists JSON/ISA/metadata with userInstructions, commits, and re-enters post-conversion mode', async () => {
  const initialDraft = {
    samples: [{ name: 'Sample_A' }],
    protocols: [{ name: 'Washing', parameters: [{ name: 'buffer', value: 'PBS' }] }]
  };
  const refinedDraft = {
    samples: [{ name: 'Sample_A' }],
    protocols: [
      { name: 'Washing Step 1', parameters: [{ name: 'buffer', value: 'PBS' }] },
      { name: 'Washing Step 2', parameters: [{ name: 'buffer', value: 'Tris' }] }
    ]
  };
  const fakeFs = makeFakeMemfs({
    'myarc/assays/Growth/protocols/proto_1.altinput.md': '# Growth Protocol\nWash twice with PBS and Tris.',
    'myarc/assays/Growth/protocols/proto_1.elab2arc.json': JSON.stringify(initialDraft, null, 2),
    'myarc/assays/Growth/elab2arc-metadata/sync.json': JSON.stringify({
      schema: 'elab2arc-sync/2',
      source: { instance: 'alt-input:eln', type: 'eln', id: 'entry-1' },
      target: 'assays/Growth',
      entry: { id: 'entry-1', title: 'Growth' },
      llm: true,
      llmRequested: true
    }, null, 2)
  });

  const gitAdded = [];
  const gitCommits = [];
  const pushCalls = [];
  const extractionCalls = [];
  const uiEvents = [];
  let postModeKey = null;
  let isaCalled = 0;

  const fakeAgentUiCtrl = {
    setCallbacks() {},
    attachRun(opts) { uiEvents.push(['attachRun', opts.sessionKey, opts.sourceType]); },
    handleEvent(ev) { uiEvents.push(['event', ev.type]); },
    recordEntryChanges(card) { uiEvents.push(['changes', card.sessionKey]); },
    renderEntrySwitcher() { uiEvents.push(['switcher']); },
    enterPostConversionMode(key) { postModeKey = key; },
    clearChanges() {},
    reset() {}
  };

  const w = loadModulesInVm(
    [
      'js/vendor/zustand-vanilla.js',
      'js/modules/conversion-settings-store.js',
      'js/modules/agent-session-store.js',
      'js/modules/arc-fs-export-service.js',
      'js/modules/conversion-metadata.js',
      'js/modules/conversion-pipeline.js'
    ],
    {
      FS: { fs: fakeFs },
      git: {
        add: async ({ filepath }) => { gitAdded.push(filepath); },
        commit: async ({ message }) => { gitCommits.push(message); }
      },
      _elab2arcAgentUiCtrl: fakeAgentUiCtrl,
      Elab2ArcAgentUI: { createAgentPanelController: () => fakeAgentUiCtrl },
      generateLLMGraphHTML: (d, t) => `<html>${t}:${d.protocols.length}</html>`,
      Elab2ArcISA: {
        extractProtocolInfo: () => ({ protocols: ['proto_1.altinput.md'] }),
        extractDatasetInfo: () => ({ files: [] }),
        generateIsaAssayElab2arcWithDatamap: async (basePath) => {
          isaCalled++;
          const isaPath = `${basePath}/isa.assay.xlsx`;
          fakeFs.writeFileSync(isaPath, new Uint8Array([80, 75, 3, 4]));
          return isaPath;
        }
      },
      Elab2ArcTables: {
        renderChangedEntryDiffHtml: () => '<div class="diff-ok">Refined diff</div>'
      },
      Elab2ArcEntryExtraction: {
        runEntryExtraction: async (opts) => {
          extractionCalls.push(opts);
          opts.onAgentStart?.({ steering: null, onStopLlm: () => {} });
          opts.onAgentEvent?.({ type: 'run_start', mode: 'hybrid_fast' });
          opts.onAgentEvent?.({ type: 'run_end', ok: true, draft: refinedDraft });
          opts.onAgentEnd?.();
          return { status: 'extracted', mode: 'agentic', llmData: refinedDraft, agentReport: { mode: 'hybrid_fast' } };
        }
      }
    }
  );

  // Enable LLM in store
  w.Elab2ArcStore.getState().setConsent('community', true);
  w.Elab2ArcStore.getState().setLlmEnabled(true);

  w.Elab2ArcConversionPipeline.init({
    getFs: () => fakeFs,
    getGit: () => w.git,
    getBranch: () => 'main',
    buildRepoFileUrl: (g, b, p) => `${g}/-/blob/${b}/${p}`,
    extractIsaSnapshotSafe: async () => ({ sheets: { Washing: [['Sample_A']] } }),
    commitPush: async (...args) => { pushCalls.push(args); }
  });

  // Record a learned preference and create a file-source session
  const key = w.Elab2ArcAgentSessionStore.makeSessionKey({ sourceType: 'file', entryId: 'entry-1' });
  w.Elab2ArcAgentSessionStore.upsertSession(key, {
    sourceType: 'file',
    entryType: 'eln',
    entryId: 'entry-1',
    title: 'Growth',
    assayId: 'Growth',
    status: 'done',
    protocolText: '# Growth Protocol\nWash twice with PBS and Tris.',
    draft: initialDraft,
    arcContext: {
      arcName: 'myarc',
      gitRoot: 'myarc/',
      gitlabURL: 'https://git.nfdi4plants.org/lab/myarc.git',
      datahubtoken: 'tok-test',
      baseAssayPath: 'myarc/assays/Growth',
      protocolFilename: 'proto_1.altinput.md',
      assayId: 'Growth',
      isStudy: false,
      sourceType: 'file',
      entryType: 'eln',
      entryId: 'entry-1',
      title: 'Growth'
    }
  });
  const recordedMsg = w.Elab2ArcAgentSessionStore.recordUserMessage(key, {
    text: 'Split Washing into 2 steps',
    quotes: [{ kind: 'cell', sheet: 'Washing', row: 1, col: 'Parameter [buffer]', value: 'PBS' }],
    phase: 'post_convert'
  });
  // Opt-in memory: recording a user message goes to Prompt History, NOT automatically to Learned Memory!
  assert.equal(w.Elab2ArcAgentSessionStore.getLearnedInstructions().length, 0);
  assert.equal(w.Elab2ArcAgentSessionStore.getPromptHistory().length, 1);
  // Explicitly save a rule to memory and confirm it is injected into learnedPreferences
  w.Elab2ArcAgentSessionStore.recordLearnedInstruction({
    instruction: 'Always preserve buffer composition as Parameter',
    scope: 'personal',
    phase: 'prompt_editor'
  });

  const res = await w.Elab2ArcConversionPipeline.refineConvertedEntry({
    entryKey: key,
    instruction: 'Split Washing into 2 steps',
    quotes: [{ kind: 'cell', sheet: 'Washing', row: 1, col: 'Parameter [buffer]', value: 'PBS' }],
    formattedInstruction: '[Referenced context]\n- Washing · Row 1 · Parameter [buffer] = "PBS"\n\n[User instruction]\nSplit Washing into 2 steps',
    historyId: recordedMsg.historyId
  });

  assert.equal(res.ok, true);
  assert.equal(extractionCalls.length, 1);
  assert.deepEqual(extractionCalls[0].existingDraft, initialDraft);
  assert.match(extractionCalls[0].refinementInstruction, /Split Washing into 2 steps/);
  assert.match(extractionCalls[0].learnedPreferences, /Always preserve buffer composition as Parameter/);
  assert.ok(!extractionCalls[0].learnedPreferences.includes('Split Washing into 2 steps'), 'unpromoted user prompt must not be auto-injected as memory');
  assert.equal(extractionCalls[0].bypassPreviewCache, true);
  assert.equal(isaCalled, 1);
  assert.equal(pushCalls.length, 1, 'refineConvertedEntry must commit & push updated ARC');
  assert.equal(postModeKey, key, 'must re-enter post-conversion mode on same entry');

  // Verify persisted .elab2arc.json, .graph.html, and metadata userInstructions
  const savedJson = JSON.parse(fakeFs.readFileSync('myarc/assays/Growth/protocols/proto_1.elab2arc.json'));
  assert.equal(savedJson.protocols.length, 2);
  assert.ok(fakeFs.existsSync('myarc/assays/Growth/protocols/proto_1.altinput.graph.html'));
  const latestMeta = JSON.parse(fakeFs.readFileSync('myarc/assays/Growth/elab2arc-metadata/latest.json'));
  assert.ok(Array.isArray(latestMeta.userInstructions) && latestMeta.userInstructions.length === 1);
  assert.equal(latestMeta.userInstructions[0].text, 'Split Washing into 2 steps');

  // Verify session updated in Elab2ArcAgentSessionStore
  const updatedSession = w.Elab2ArcAgentSessionStore.getSession(key);
  assert.equal(updatedSession.status, 'refined');
  assert.equal(updatedSession.draft.protocols.length, 2);
  assert.match(updatedSession.diffHtml, /Refined diff/);
  assert.ok(gitAdded.some((f) => f.endsWith('proto_1.elab2arc.json')));
  void gitCommits;
});

// ============================================================================
// 5. Unified .eln / Kadi4Mat pipeline: #statusModal, 3-way policy (skip/improve/all), session store
// ============================================================================
test('alt-input runExperimentsToArc uses unified #statusModal, honors skip/improve/all, and populates AgentSessionStore', async () => {
  const fakeFs = makeFakeMemfs({ 'arc1/.git/HEAD': 'ref: refs/heads/main\n' });
  const domNodes = new Map();
  const makeNode = (id, text = '') => {
    const cls = new Set();
    const n = {
      id,
      textContent: text,
      innerHTML: '',
      value: '',
      disabled: false,
      dataset: {},
      style: {},
      children: [],
      classList: {
        add: (...c) => c.forEach(x => cls.add(x)),
        remove: (...c) => c.forEach(x => cls.delete(x)),
        toggle: (x, f) => { if (f === undefined ? !cls.has(x) : f) cls.add(x); else cls.delete(x); },
        contains: (x) => cls.has(x)
      },
      setAttribute() {},
      appendChild(ch) { this.children.push(ch); return ch; }
    };
    domNodes.set(id, n);
    return n;
  };
  makeNode('gitlabInfo', 'https://git.nfdi4plants.org/lab/arc1.git');
  makeNode('datahubToken').value = 'dh-token-test';
  makeNode('pbarModal');
  makeNode('pbarLabel');
  makeNode('statusModalLabel');
  makeNode('statusModalHeaderBadge');
  makeNode('detailedStatus');
  makeNode('extLogPanel');
  makeNode('statusModal');
  makeNode('agentActivityPanel');
  makeNode('agentActivityAccordionItem');

  const extractionCalls = [];
  const pushCalls = [];
  let postModeCalls = 0;
  let modalShowCalls = 0;
  const fakeAgentUiCtrl = {
    setCallbacks() {},
    attachRun() {},
    handleEvent() {},
    recordEntryChanges() {},
    renderEntrySwitcher() {},
    enterPostConversionMode() { postModeCalls++; },
    clearChanges() {},
    reset() {}
  };

  const w = loadModulesInVm(
    [
      'js/vendor/zustand-vanilla.js',
      'js/modules/conversion-settings-store.js',
      'js/modules/agent-session-store.js',
      'js/modules/arc-fs-export-service.js',
      'js/modules/conversion-metadata.js',
      'js/modules/conversion-pipeline.js',
      'js/modules/alt-input-convert-20260730.js'
    ],
    {
      document: {
        getElementById: (id) => domNodes.get(id) || null,
        createElement: () => makeNode('tmp')
      },
      bootstrap: {
        Modal: { getOrCreateInstance: () => ({ show: () => { modalShowCalls++; } }) },
        Collapse: { getOrCreateInstance: () => ({ show: () => {} }) },
        Tab: { getOrCreateInstance: () => ({ show: () => {} }) }
      },
      FS: { fs: fakeFs },
      git: {
        add: async () => {},
        status: async () => 'unmodified',
        commit: async () => {}
      },
      _elab2arcAgentUiCtrl: fakeAgentUiCtrl,
      Elab2ArcAgentUI: { createAgentPanelController: () => fakeAgentUiCtrl },
      Elab2ArcISA: {
        readOrCreateInvestigation: async () => ({ Title: 'arc1' }),
        addInvestigationContact: () => {},
        extractProtocolInfo: () => ({}),
        extractDatasetInfo: () => ({}),
        generateIsaAssayElab2arcWithDatamap: async (base) => {
          fakeFs.writeFileSync(`${base}/isa.assay.xlsx`, new Uint8Array([80, 75, 3, 4]));
        },
        registerAssayToInvestigation: async () => {},
        saveInvestigation: async () => null
      },
      Elab2ArcEntryExtraction: {
        runEntryExtraction: async (opts) => {
          extractionCalls.push(opts);
          const draft = {
            samples: [{ name: 'Sample_1' }],
            protocols: [{ name: opts.existingDraft ? 'Improved Step' : 'Initial Step' }]
          };
          opts.onAgentStart?.({ steering: null, onStopLlm: () => {} });
          opts.onAgentEvent?.({ type: 'run_end', ok: true, draft });
          opts.onAgentEnd?.();
          return { status: 'extracted', mode: 'agentic', llmData: draft };
        }
      },
      commitPush: async (...args) => { pushCalls.push(args); }
    }
  );

  w.Elab2ArcStore.getState().setConsent('community', true);
  w.Elab2ArcStore.getState().setLlmEnabled(true);
  w.Elab2ArcConversionPipeline.init({ getFs: () => fakeFs, getGit: () => w.git });

  const exp = {
    sourceFormat: 'eln',
    sourceEln: 'RSpace',
    elabid: 'eln-42',
    title: 'Cell Lysis',
    fullname: 'Ada Lovelace',
    email: 'ada@example.org',
    protocolEntries: [{
      title: 'Cell Lysis',
      markdownOrHtml: 'Incubate cells on ice for 15 minutes with lysis buffer containing 50 mM Tris-HCl pH 7.5.',
      isHtml: false,
      attachments: []
    }],
    datasetFiles: []
  };

  // Run 1 (skip mode, brand new entry): opens #statusModal, extracts via EntryExtraction, saves session
  await w.Elab2ArcAltInputConvert._internal.runExperimentsToArc([exp], 'rspace.eln', 'alt-input:eln:rspace.eln');
  assert.equal(modalShowCalls, 1, '.eln conversion must open unified #statusModal');
  assert.equal(extractionCalls.length, 1);
  assert.equal(extractionCalls[0].existingDraft, null);
  assert.equal(pushCalls.length, 1);
  assert.equal(postModeCalls, 1);
  assert.equal(domNodes.get('statusModalHeaderBadge').textContent, '✓ Done');

  const session = w.Elab2ArcAgentSessionStore.getSession('file:eln-42');
  assert.ok(session, '.eln entry must be recorded in Elab2ArcAgentSessionStore');
  assert.equal(session.arcContext.assayId, 'Cell_Lysis');
  assert.equal(session.draft.protocols[0].name, 'Initial Step');

  // Run 2 (skip mode, identical .eln entry): skipped as unchanged without calling LLM or commitPush again!
  w.Elab2ArcStore.getState().setUnchangedHandling('skip');
  await w.Elab2ArcAltInputConvert._internal.runExperimentsToArc([exp], 'rspace.eln', 'alt-input:eln:rspace.eln');
  assert.equal(extractionCalls.length, 1, 'skip mode must skip unchanged .eln entry');
  assert.equal(pushCalls.length, 1);

  // Run 3 (improve mode): reads existingDraft from ARC memfs and passes it to runEntryExtraction!
  w.Elab2ArcStore.getState().setUnchangedHandling('improve');
  await w.Elab2ArcAltInputConvert._internal.runExperimentsToArc([exp], 'rspace.eln', 'alt-input:eln:rspace.eln');
  assert.equal(extractionCalls.length, 2, 'improve mode must run extraction');
  assert.ok(extractionCalls[1].existingDraft, 'improve mode must pass existingDraft from ARC');
  assert.equal(extractionCalls[1].existingDraft.protocols[0].name, 'Initial Step');
  assert.equal(extractionCalls[1].bypassPreviewCache, true);
  assert.equal(w.Elab2ArcAgentSessionStore.getSession('file:eln-42').draft.protocols[0].name, 'Improved Step');

  // Run 4 (all mode): converts fresh WITHOUT existingDraft!
  w.Elab2ArcStore.getState().setUnchangedHandling('all');
  await w.Elab2ArcAltInputConvert._internal.runExperimentsToArc([exp], 'rspace.eln', 'alt-input:eln:rspace.eln');
  assert.equal(extractionCalls.length, 3, 'all mode must convert fresh');
  assert.equal(extractionCalls[2].existingDraft, null, 'all mode must not inject existingDraft');

  // Run 5 (Kadi4Mat + mid-run abort via abortActiveConversion): stops cleanly and marks modal Stopped
  const kadiExp = {
    sourceFormat: 'kadi4mat',
    sourceEln: 'Kadi4Mat',
    elabid: '501',
    numericId: 501,
    title: 'Catalysis Screen',
    fullname: 'Max Planck',
    email: 'max@example.org',
    protocolEntries: [{
      title: 'Catalysis Screen',
      markdownOrHtml: 'Heat catalyst sample to 450 K under nitrogen flow for 2 hours and record XRD spectrum.',
      isHtml: false,
      attachments: []
    }],
    datasetFiles: []
  };
  let abortedObserved = false;
  w.Elab2ArcEntryExtraction.runEntryExtraction = async (opts) => {
    w.Elab2ArcConversionPipeline.abortActiveConversion('User clicked Stop');
    if (opts.signal && opts.signal.aborted) {
      abortedObserved = true;
      throw w.Elab2ArcConversionPipeline.createUserAbortError('User clicked Stop');
    }
    return { status: 'stopped', mode: 'agentic', llmData: null };
  };
  const abortOk = await w.Elab2ArcAltInputConvert._internal.runExperimentsToArc(
    [kadiExp],
    'Kadi4Mat (https://kadi.example.org)',
    'alt-input:kadi4mat:https://kadi.example.org'
  );
  assert.equal(abortOk, false);
  assert.equal(abortedObserved, true, 'abortActiveConversion must abort alt-input extraction signal');
  assert.equal(domNodes.get('statusModalHeaderBadge').textContent, '⏹ Stopped');
  assert.equal(w._conversionRunning, false, '_conversionRunning must reset cleanly after abort');
});

test('processExperiment in improve mode injects existingDraft, passes session metadata to attachRun, and records session in Elab2ArcAgentSessionStore', async () => {
  const existingDraft = {
    samples: [{ name: 'WT_Ctrl' }],
    protocols: [{ name: 'Old Step' }]
  };
  const improvedDraft = {
    samples: [{ name: 'WT_Ctrl' }],
    protocols: [{ name: 'Improved Step' }]
  };
  const fakeFs = makeFakeMemfs({
    'arc2/assays/Glucose_Test/protocols/eLabFTW_protocol_70_Glucose_Test.elab2arc.json': JSON.stringify(existingDraft, null, 2)
  });

  const extractionCalls = [];
  const attachCalls = [];
  const domNodes = new Map();
  const makeNode = (id, value = '') => {
    const cls = new Set();
    const n = {
      id,
      value,
      textContent: '',
      innerHTML: '',
      classList: {
        add: (...c) => c.forEach(x => cls.add(x)),
        remove: (...c) => c.forEach(x => cls.delete(x)),
        contains: (x) => cls.has(x)
      }
    };
    domNodes.set(id, n);
    return n;
  };
  makeNode('targetPath', 'arc2/assays');
  makeNode('agentActivityPanel');
  makeNode('agentActivityAccordionItem');

  const fakeAgentUiCtrl = {
    setCallbacks() {},
    attachRun(opts) { attachCalls.push(opts); },
    handleEvent() {},
    recordEntryChanges() {},
    renderEntrySwitcher() {},
    enterPostConversionMode() {},
    clearChanges() {},
    reset() {}
  };

  const w = loadModulesInVm(
    [
      'js/vendor/zustand-vanilla.js',
      'js/modules/conversion-settings-store.js',
      'js/modules/agent-session-store.js',
      'js/modules/arc-fs-export-service.js',
      'js/modules/conversion-metadata.js',
      'js/modules/conversion-pipeline.js'
    ],
    {
      document: { getElementById: (id) => domNodes.get(id) || null },
      FS: { fs: fakeFs },
      git: { add: async () => {} },
      _elab2arcAgentUiCtrl: fakeAgentUiCtrl,
      Elab2ArcAgentUI: { createAgentPanelController: () => fakeAgentUiCtrl },
      Elab2ArcExtraFields: { formatAsMarkdown: async () => '' },
      renderLLMGraphAndCapturePNG: async () => {},
      generateLLMGraphHTML: () => '<html>graph</html>',
      Elab2ArcISA: {
        extractProtocolInfo: () => ({}),
        extractDatasetInfo: () => ({}),
        generateIsaAssayElab2arcWithDatamap: async (base) => {
          const p = `${base}/isa.assay.xlsx`;
          fakeFs.writeFileSync(p, new Uint8Array([80, 75, 3, 4]));
          return p;
        }
      },
      Elab2ArcEntryExtraction: {
        computeEntryContentHash: () => 'hash-70',
        makePreviewCacheKey: ({ id, entryType }) => `inst|${entryType}|${id}`,
        findPreviewCacheEntry: () => null,
        runEntryExtraction: async (opts) => {
          extractionCalls.push(opts);
          opts.onAgentStart?.({ steering: null, onStopLlm: () => {} });
          opts.onAgentEvent?.({ type: 'run_end', ok: true, draft: improvedDraft });
          opts.onAgentEnd?.();
          return { status: 'extracted', mode: 'agentic', llmData: improvedDraft };
        }
      }
    }
  );

  w.Elab2ArcStore.getState().setConsent('community', true);
  w.Elab2ArcStore.getState().setLlmEnabled(true);
  w.Elab2ArcStore.getState().setUnchangedHandling('improve');
  w.Elab2ArcAgentSessionStore.recordLearnedInstruction({
    instruction: 'Always keep temperature in Celsius',
    sourceType: 'elabftw'
  });

  w.Elab2ArcConversionPipeline.init({
    getFs: () => fakeFs,
    getGit: () => w.git,
    getBranch: () => 'main',
    getTurndownService: () => ({ turndown: (h) => h }),
    stripDownloadPhp: (h) => h,
    toRepoRelPath: (r, p) => p.replace(new RegExp(`^${r}/?`), ''),
    buildRepoFileUrl: (g, b, p) => `${g}/-/blob/${b}/${p}`,
    normalizeAndCacheLLMData: (d) => d,
    extractIsaSnapshotSafe: async () => ({ sheets: {} }),
    withOwnerEmail: (r) => r,
    commitPush: async () => {}
  });

  await w.Elab2ArcConversionPipeline.processExperiment(
    0, 1, 70,
    { elabtoken: 't1', datahubtoken: 't2', instance: 'https://elab.dataplan.top/api/v2/' },
    { id: 70, title: 'Glucose Test', body: 'Incubate at 37 C for 2 hours.', fullname: 'Ada Lovelace', firstname: 'Ada', lastname: 'Lovelace', uploads: [] },
    [{ fullname: 'Ada Lovelace', email: 'ada@example.org' }],
    'https://git.nfdi4plants.org/lab/arc2.git',
    'arc2',
    'https://elab.dataplan.top/api/v2/',
    'experiment',
    null
  );

  assert.equal(extractionCalls.length, 1);
  assert.deepEqual(extractionCalls[0].existingDraft, existingDraft);
  assert.equal(extractionCalls[0].bypassPreviewCache, true);
  assert.match(extractionCalls[0].learnedPreferences, /Always keep temperature in Celsius/);

  assert.equal(attachCalls.length, 1);
  assert.equal(attachCalls[0].sessionKey, 'elabftw:experiment:70');
  assert.equal(attachCalls[0].title, 'Glucose Test');
  assert.equal(attachCalls[0].sourceType, 'elabftw');
  assert.match(attachCalls[0].protocolText, /Incubate at 37 C/);

  const savedSession = w.Elab2ArcAgentSessionStore.getSession('elabftw:experiment:70');
  assert.ok(savedSession);
  assert.equal(savedSession.status, 'done');
  assert.equal(savedSession.draft.protocols[0].name, 'Improved Step');
  assert.equal(savedSession.arcContext.assayId, 'Glucose_Test');
});

