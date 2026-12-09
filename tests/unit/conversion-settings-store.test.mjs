import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const _zReq = require(path.join(ROOT, 'js', 'vendor', 'zustand-vanilla.js'));
const Zustand = _zReq && _zReq.createStore ? _zReq : globalThis.ZustandVanilla;
const _sReq = require(path.join(ROOT, 'js', 'modules', 'conversion-settings-store.js'));
const StoreFactory = _sReq && _sReq.createConversionStore ? _sReq : globalThis.Elab2ArcStoreFactory;
const _syncReq = require(path.join(ROOT, 'js', 'modules', 'sync-state-20261130.js'));
const Sync = _syncReq && _syncReq.buildRecord ? _syncReq : globalThis.Elab2ArcSync;

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [String(k), String(v)]));
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    dump: () => Object.fromEntries(map.entries())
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
      ...(opts.llmModel !== undefined ? { llmModel: opts.llmModel } : {}),
      ...(opts.llmModelRequested !== undefined ? { llmModelRequested: opts.llmModelRequested } : {}),
      ...(opts.llmProvider !== undefined ? { llmProvider: opts.llmProvider } : {})
    } : null,
    changes: []
  };
}

test('vendored ZustandVanilla creates reactive stores with subscribeSelector offline', () => {
  const s = Zustand.createStore((set) => ({
    count: 0,
    label: 'a',
    inc: () => set((st) => ({ count: st.count + 1 }))
  }));
  const seen = [];
  const unsub = Zustand.subscribeSelector(s, (st) => st.count, (next, prev) => seen.push([prev, next]));
  s.setState({ label: 'b' }); // should not fire count selector
  s.getState().inc();
  s.getState().inc();
  unsub();
  s.getState().inc();
  assert.deepEqual(seen, [[0, 1], [1, 2]]);
  assert.equal(s.getState().count, 3);
});

test('ARC switch with 11 selected entries: radio never hides while unchecked, caches per ARC, rejects stale checkSeq across ARCs', () => {
  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  const elevenIds = Array.from({ length: 11 }, (_, i) => String(i + 1));

  store.getState().setSelection({ experiments: elevenIds, resources: [] });
  store.getState().setArcTarget({
    name: 'arc-alpha',
    gitUrl: 'https://user:pass@git.nfdi4plants.org/lab/arc-alpha.git',
    targetPath: 'arc-alpha/assays'
  });

  const arc1Key = store.getState().arc.key;
  // Defensive credential stripping in normalizeArcKey
  assert.equal(arc1Key, 'https://git.nfdi4plants.org/lab/arc-alpha');

  // Before sync finishes: radio MUST be visible so user is never trapped by hidden incrementalSyncSwitch
  let summary = store.getState().getSelectedSyncSummary();
  assert.equal(summary.cacheStatus, 'unchecked');
  assert.equal(summary.showRadio, true);
  assert.equal(summary.uncheckedCount, 11);

  const seq1 = store.getState().beginArcSyncCheck(arc1Key);
  assert.equal(store.getState().getSelectedSyncSummary().cacheStatus, 'checking');
  assert.equal(store.getState().getSelectedSyncSummary().showRadio, true);

  const seq2 = store.getState().beginArcSyncCheck(arc1Key);
  const rawRowsArc1 = elevenIds.map((id) => makeRawRow(Number(id), {
    llmModel: 'MiniMax-M3.1-Flash',
    llmModelRequested: 'MiniMax-M3.1-Flash',
    llmProvider: 'dataplan'
  }));

  // Stale seq1 rejected
  assert.equal(store.getState().setArcSyncCache(arc1Key, {
    checkSeq: seq1,
    arcName: 'arc-alpha',
    rawRows: []
  }), false);

  // Switch to ARC 2 while ARC 1 seq2 is still in flight; then deliver ARC 1 seq2
  store.getState().setArcTarget({
    name: 'arc-beta',
    gitUrl: 'https://git.nfdi4plants.org/lab/arc-beta.git',
    targetPath: 'arc-beta/assays'
  });
  const arc2Key = store.getState().arc.key;
  assert.notEqual(arc2Key, arc1Key);

  // ARC 1 seq2 lands cleanly into ARC 1's cache WITHOUT polluting ARC 2's summary
  assert.equal(store.getState().setArcSyncCache(arc1Key, {
    checkSeq: seq2,
    arcName: 'arc-alpha',
    targetPath: 'arc-alpha/assays',
    rawRows: rawRowsArc1,
    checkedEntryKeys: elevenIds.map((id) => `experiment:${id}`)
  }), true);

  summary = store.getState().getSelectedSyncSummary();
  assert.equal(summary.arcKey, arc2Key);
  assert.equal(summary.cacheStatus, 'unchecked');
  assert.equal(summary.unchangedCount, 0);
  assert.equal(summary.showRadio, true);

  // Complete ARC 2 check: all 11 genuinely 'new' -> radio hides cleanly because provenNoneInArc
  const seqBeta = store.getState().beginArcSyncCheck(arc2Key);
  store.getState().setArcSyncCache(arc2Key, {
    checkSeq: seqBeta,
    arcName: 'arc-beta',
    targetPath: 'arc-beta/assays',
    rawRows: elevenIds.map((id) => makeRawRow(Number(id), { hasRecord: false })),
    checkedEntryKeys: elevenIds.map((id) => `experiment:${id}`)
  });
  summary = store.getState().getSelectedSyncSummary();
  assert.equal(summary.provenNoneInArc, true);
  assert.equal(summary.showRadio, false);
  assert.equal(summary.newCount, 11);
  assert.equal(summary.willConvertCount, 11);

  // Switch BACK to ARC 1: instant cache hit, radio IMMEDIATELY visible with all 11 unchanged!
  store.getState().setArcTarget({
    name: 'arc-alpha',
    gitUrl: 'https://git.nfdi4plants.org/lab/arc-alpha.git',
    targetPath: 'arc-alpha/assays'
  });
  summary = store.getState().getSelectedSyncSummary();
  assert.equal(summary.cacheStatus, 'checked');
  assert.equal(summary.unchangedCount, 11);
  assert.equal(summary.showRadio, true);
  assert.equal(summary.willSkipCount, 11);
  assert.equal(summary.willConvertCount, 0);

  // User picks 'all' then retargets SAME ARC (assays -> studies): handling stays 'all', in-flight old-target check rejected!
  store.getState().setUnchangedHandling('all');
  const staleAssaySeq = store.getState().beginArcSyncCheck(arc1Key, { targetPath: 'arc-alpha/assays' });
  store.getState().setArcTarget({
    name: 'arc-alpha',
    gitUrl: 'https://git.nfdi4plants.org/lab/arc-alpha.git',
    targetPath: 'arc-alpha/studies',
    targetMode: 'studies'
  });
  assert.equal(store.getState().unchangedHandling, 'all');
  assert.equal(store.getState().setArcSyncCache(arc1Key, {
    checkSeq: staleAssaySeq,
    arcName: 'arc-alpha',
    targetPath: 'arc-alpha/assays',
    rawRows: rawRowsArc1
  }), false);
  assert.equal(store.getState().getSelectedSyncSummary().cacheStatus, 'unchecked');
});

test('Model or provider switch dynamically invalidates unchanged skip in BOTH UI summary and execution policy', () => {
  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  const ids = ['10', '11', '12'];
  store.getState().setSelection({ experiments: ids, resources: ['20'] });
  store.getState().setArcTarget({
    name: 'my-arc',
    gitUrl: 'https://git.nfdi4plants.org/lab/my-arc.git'
  });
  const arcKey = store.getState().arc.key;
  const rawRows = [
    ...ids.map((id) => makeRawRow(Number(id), {
      llmModel: 'MiniMax-M4', // fallback ran on server
      llmModelRequested: 'MiniMax-M3.1-Flash', // user requested MiniMax-M3.1-Flash
      llmProvider: 'dataplan'
    })),
    makeRawRow(20, {
      type: 'resource',
      llmModel: 'MiniMax-M3.1-Flash',
      llmModelRequested: 'MiniMax-M3.1-Flash',
      llmProvider: 'dataplan'
    })
  ];
  store.getState().setArcSyncCache(arcKey, {
    arcName: 'my-arc',
    rawRows,
    checkedEntryKeys: ['experiment:10', 'experiment:11', 'experiment:12', 'items:20']
  });

  // Fallback provenance (llmModel: MiniMax-M4) with same llmModelRequested MUST NOT cause an infinite re-conversion loop!
  assert.equal(store.getState().getSelectedSyncSummary().unchangedCount, 4);
  assert.equal(store.getState().evaluateEntryPolicy(rawRows[0], 10).needsConversion, false);

  // Switch provider to together (Qwen/Qwen3-235B-A22B-Instruct-2507-tput) WITHOUT re-selecting ARC
  store.getState().setConsent('together', true);
  store.getState().setProvider('together', { userInitiated: true });
  let summary = store.getState().getSelectedSyncSummary();
  assert.equal(summary.unchangedCount, 0);
  assert.equal(summary.modelChangedCount, 4);
  assert.equal(summary.willConvertCount, 4);
  assert.equal(summary.showRadio, true);
  assert.match(summary.statusMessage, /MiniMax-M3\.1-Flash/);
  assert.match(summary.statusMessage, /Qwen\/Qwen3-235B-A22B-Instruct-2507-tput/);

  for (const row of rawRows) {
    const decision = store.getState().evaluateEntryPolicy(row, row.id);
    assert.equal(decision.status, 'llm-model-changed');
    assert.equal(decision.needsConversion, true);
  }

  // Switch back to original provider -> cleanly back to unchanged
  store.getState().setProvider('dataplan', { userInitiated: true });
  summary = store.getState().getSelectedSyncSummary();
  assert.equal(summary.unchangedCount, 4);
  assert.equal(summary.modelChangedCount, 0);

  // Legacy removed 'dataplan-gemma' stored provider cleanly migrates to 'dataplan'
  const legacyGemmaStorage = makeMemoryStorage({ llmApiProvider: 'dataplan-gemma', llmCloudConsent_community: 'true' });
  const migratedStore = StoreFactory.createConversionStore({ storage: legacyGemmaStorage });
  assert.equal(migratedStore.getState().provider, 'dataplan');
  assert.equal(migratedStore.getState().getActiveModel(), 'MiniMax-M3.1-Flash');
  assert.equal(legacyGemmaStorage.getItem('llmApiProvider'), 'dataplan');
});

test('Legacy v2 sync.json (no llmModel): partial push & page reload never drop remaining legacy entries back to unchanged, and consent decline restores snapshot', () => {
  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  store.getState().setSelection({ experiments: ['41', '42'], resources: [] });
  store.getState().setArcTarget({ name: 'legacy-arc', gitUrl: 'https://git.nfdi4plants.org/lab/legacy-arc.git' });
  const arcKey = store.getState().arc.key;

  const legacy41 = makeRawRow(41, { llm: true, llmRequested: true, convertedAt: '2026-11-01T10:00:00.000Z' });
  const legacy42 = makeRawRow(42, { llm: true, llmRequested: true, convertedAt: '2026-11-01T10:00:00.000Z' });
  store.getState().setArcSyncCache(arcKey, {
    arcName: 'legacy-arc',
    rawRows: [legacy41, legacy42],
    checkedEntryKeys: ['experiment:41', 'experiment:42']
  });

  // No model switch yet -> backwards-compatible unchanged
  assert.equal(store.getState().evaluateEntryPolicy(legacy41, 41).needsConversion, false);

  // Declining consent after a provider switch restores modelChangedAt cleanly
  const snapBeforeDecline = store.getState().getModelChangeSnapshot();
  store.getState().setProvider('together', { userInitiated: true });
  store.getState().setProvider('dataplan', { userInitiated: false });
  store.getState().restoreModelChangeSnapshot(snapBeforeDecline);
  assert.equal(store.getState().modelChangedAt, null);
  assert.equal(store.getState().evaluateEntryPolicy(legacy41, 41).needsConversion, false);

  // Real model switch -> BOTH legacy entries flip to llm-model-changed
  store.getState().setConsent('together', true);
  store.getState().setProvider('together', { userInitiated: true });
  assert.equal(store.getState().evaluateEntryPolicy(legacy41, 41).status, 'llm-model-changed');
  assert.equal(store.getState().evaluateEntryPolicy(legacy42, 42).status, 'llm-model-changed');

  // Partial push: convert ONLY entry 41 -> entry 41 becomes unchanged, entry 42 MUST STAY llm-model-changed!
  const pushed41 = Sync.buildRecord({
    instance: 'https://elab.dataplan.top/api/v2/',
    entryType: 'experiment',
    entry: { id: 41, title: 'Exp 41', body: 'text' },
    targetPath: 'assays/Exp_41',
    llm: true,
    llmRequested: true,
    llmModel: 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
    llmModelRequested: 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
    llmProvider: 'together'
  });
  store.getState().recordConvertedEntries(arcKey, [{ record: pushed41, title: 'Exp 41' }]);

  const afterPartial = store.getState().getSelectedSyncSummary();
  assert.equal(afterPartial.unchangedCount, 1);
  assert.equal(afterPartial.modelChangedCount, 1);
  assert.equal(store.getState().evaluateEntryPolicy(legacy42, 42).status, 'llm-model-changed');

  // Simulate full page reload on same storage: modelChangedAt persists so legacy42 STILL triggers llm-model-changed!
  const reloaded = StoreFactory.createConversionStore({ storage });
  assert.ok(reloaded.getState().modelChangedAt > 0);
  assert.equal(reloaded.getState().evaluateEntryPolicy(legacy42, 42).status, 'llm-model-changed');
});

test('Consent enforcement & revocation: isLlmActive gates policy and execution; unknown provider fails closed', () => {
  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  assert.equal(store.getState().isLlmActive(), true);

  // Revoking community consent immediately disables LLM
  store.getState().setConsent('community', false);
  assert.equal(store.getState().llmEnabled, false);
  assert.equal(store.getState().isLlmActive(), false);
  assert.equal(store.getState().getLlmExecutionConfig().enabled, false);

  // Attempting to turn LLM on without consent fails closed
  store.getState().setLlmEnabled(true);
  assert.equal(store.getState().isLlmActive(), false);

  // Entry converted without LLM stays unchanged while LLM is inactive, then becomes llm-requested once consented & enabled
  const noLlmRow = makeRawRow(5, { llm: false, llmRequested: false });
  assert.equal(store.getState().evaluateEntryPolicy(noLlmRow, 5).status, 'unchanged');

  store.getState().setConsent('community', true);
  store.getState().setLlmEnabled(true);
  assert.equal(store.getState().evaluateEntryPolicy(noLlmRow, 5).status, 'llm-requested');

  // Unknown provider never silently falls back to cloud with LLM enabled
  const badStore = StoreFactory.createConversionStore({
    storage: makeMemoryStorage({
      llmApiProvider: 'evil-unknown-provider',
      llmCloudConsent_community: 'true',
      elab2arc_enable_llm_table: 'true'
    })
  });
  assert.equal(badStore.getState().isLlmActive(), false);
});

test('Partial merge deletes stale rows for checked entries absent from ARC; AI mode persistence never writes oneshot for auto', () => {
  const storage = makeMemoryStorage();
  const store = StoreFactory.createConversionStore({ storage });

  store.getState().setArcTarget({ name: 'arc-x', gitUrl: 'https://git.nfdi4plants.org/u/arc-x.git' });
  store.getState().setSelection({ experiments: ['1', '2'], resources: [] });
  const k = store.getState().arc.key;
  store.getState().setArcSyncCache(k, {
    arcName: 'arc-x',
    rawRows: [makeRawRow(1), makeRawRow(2)],
    checkedEntryKeys: ['experiment:1', 'experiment:2']
  });
  assert.equal(store.getState().getSelectedSyncSummary().unchangedCount, 2);

  // Re-check entry 2: now absent from rawRows -> stale row must be deleted so entry 2 is 'new'
  store.getState().setArcSyncCache(k, {
    arcName: 'arc-x',
    rawRows: [],
    checkedEntryKeys: ['experiment:2']
  });
  const afterDel = store.getState().getSelectedSyncSummary();
  assert.equal(afterDel.unchangedCount, 1);
  assert.equal(afterDel.newCount, 1);

  store.getState().setAiMode('auto');
  assert.equal(storage.getItem('elab2arc_ai_mode'), 'auto');
  assert.equal(storage.getItem('llmAgenticMode'), 'auto');
  assert.deepEqual(store.getState().getAiExecutionFlags(), { aiMode: 'auto', explicitAgentOn: false, explicitOneShotOff: false });

  store.getState().setAiMode('fast');
  assert.equal(storage.getItem('llmAgenticMode'), 'oneshot');
  assert.deepEqual(store.getState().getAiExecutionFlags(), { aiMode: 'fast', explicitAgentOn: false, explicitOneShotOff: true });

  store.getState().setAiMode('thorough');
  assert.equal(storage.getItem('llmAgenticMode'), 'agentic');
  assert.deepEqual(store.getState().getAiExecutionFlags(), { aiMode: 'thorough', explicitAgentOn: true, explicitOneShotOff: false });
});

test('Sync.buildRecord omits optional LLM fields by default and round-trips llmModel/llmModelRequested/llmProvider', () => {
  const entry = { id: 7, title: 'T', body: 'b' };
  const legacy = Sync.buildRecord({
    instance: 'https://elab.dataplan.top/api/v2/',
    entryType: 'experiment',
    entry,
    targetPath: 'assays/T'
  });
  assert.equal('llmModel' in legacy, false);
  assert.equal('llmModelRequested' in legacy, false);
  assert.equal('llmProvider' in legacy, false);

  const enriched = Sync.buildRecord({
    instance: 'https://elab.dataplan.top/api/v2/',
    entryType: 'experiment',
    entry,
    targetPath: 'assays/T',
    llm: true,
    llmRequested: true,
    llmModel: 'MiniMax-M4',
    llmModelRequested: 'MiniMax-M3.1-Flash',
    llmProvider: 'dataplan'
  });
  const parsed = Sync.parseRecord(Sync.serializeRecord(enriched));
  assert.equal(parsed.llmModel, 'MiniMax-M4');
  assert.equal(parsed.llmModelRequested, 'MiniMax-M3.1-Flash');
  assert.equal(parsed.llmProvider, 'dataplan');
});

test('JSDOM integration: UI controller, workbench, consent facade, llm-service, XSS safety, error retry, edited bodies, and bounded renders', () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <textarea id="elabExperimentid">1,2,3,4,5,6,7,8,9,10,11</textarea>
    <textarea id="elabResourceid"></textarea>
    <span id="gitlabInfo"></span>
    <span id="arcInfo">Please select an ARC</span>
    <input id="targetPath" value="">
    <table><tbody id="elabTable">
      <tr class="elab-entry-row" data-entry-type="Experiment" data-entry-id="1">
        <td class="elab-col-inarc" data-inarc-key="experiment:1"></td>
      </tr>
    </tbody></table>
    <table><tbody id="userProjectsTable">
      <tr class="arc-project-row" data-arc-name="arc-one" data-arc-url="https://git.nfdi4plants.org/u/arc-one.git" data-arc-web-url="https://git.nfdi4plants.org/u/arc-one">
        <td><input type="radio" class="arc-select-radio"></td><td class="arc-col-name">arc-one</td>
      </tr>
      <tr class="arc-project-row" data-arc-name="arc-two" data-arc-url="https://git.nfdi4plants.org/u/arc-two.git" data-arc-web-url="https://git.nfdi4plants.org/u/arc-two">
        <td><input type="radio" class="arc-select-radio"></td><td class="arc-col-name">arc-two</td>
      </tr>
    </tbody></table>
    <select id="llmApiProvider">
      <option value="dataplan">DataPlan</option>
      <option value="together">Together.AI</option>
      <option value="custom">Custom</option>
    </select>
    <input id="llmCustomModel" value="">
    <input type="checkbox" id="enableDatamapSwitch">
    <input type="checkbox" id="enableAgenticModeSwitch">
    <input type="radio" name="aiExtractionMode" id="aiModeAuto" value="auto" checked>
    <input type="radio" name="aiExtractionMode" id="aiModeFast" value="fast">
    <input type="radio" name="aiExtractionMode" id="aiModeThorough" value="thorough">
    <span id="llmServerSummary"></span>
    <span id="llmModelStatusBadge"></span>
    <div id="alreadyConvertedCheckState"></div>
    <div id="alreadyConvertedStatusText"></div>
    <div id="alreadyConvertedRadioGroup" class="d-none">
      <input type="radio" name="unchangedHandling" id="skipUnchangedRadio" value="skip" checked>
      <label id="skipUnchangedLabel" for="skipUnchangedRadio"></label>
      <input type="radio" name="unchangedHandling" id="reconvertAllRadio" value="all">
      <label id="reconvertAllLabel" for="reconvertAllRadio"></label>
    </div>
    <input type="checkbox" id="incrementalSyncSwitch" class="d-none" checked>
    <button id="startConversionBtn"></button>
    <div id="startConversionReason"></div>
  </body></html>`, { runScripts: 'outside-only', url: 'http://127.0.0.1:8000/elab2arc/' });

  const w = dom.window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  w.localStorage.setItem('llmApiProvider', 'dataplan');
  w.localStorage.setItem('llmCloudConsent_community', 'true');
  w.localStorage.setItem('elab2arc_enable_llm_table', 'true');
  w.elabEditedBodies = {};

  const syncScheduleCalls = [];
  w.scheduleArcSyncCheck = (opts) => { syncScheduleCalls.push(opts || {}); };

  for (const rel of [
    'js/vendor/zustand-vanilla.js',
    'js/modules/conversion-settings-store.js',
    'js/modules/llm-consent-store.js',
    'js/modules/llm-service20260504.js',
    'js/modules/app-state.js',
    'js/modules/ui-tables.js',
    'js/modules/ui-redesign-controller.js'
  ]) {
    w.eval(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  }
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));

  assert.equal(typeof w.Elab2ArcRedesign.refreshAll, 'function');
  assert.equal(w.Elab2ArcLLM.getSelectedProvider(), 'dataplan');
  assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'MiniMax-M3.1-Flash');

  // Consent store facade syncs bidirectionally and passes (next, prev)
  let consentEvents = 0;
  w.Elab2ArcConsentStore.subscribe((next, prev) => {
    consentEvents++;
    assert.ok(next && prev);
  });
  w.Elab2ArcConsentStore.getState().setConsent('together', true);
  assert.equal(w.Elab2ArcStore.getState().consent.together, true);
  assert.equal(consentEvents, 1);

  // Selecting ARC 1 triggers EXACTLY 1 sync check and immediately shows radio
  const rows = w.document.querySelectorAll('#userProjectsTable tr.arc-project-row');
  w.Elab2ArcRedesign.selectArcFromRow(rows[0]);
  assert.equal(syncScheduleCalls.length, 1);
  const radioGroup = w.document.getElementById('alreadyConvertedRadioGroup');
  assert.equal(radioGroup.classList.contains('d-none'), false);

  // Error state keeps radio visible, shows check failed badge, and clicking Retry triggers forced immediate check
  const arc1Key = w.Elab2ArcStore.getState().arc.key;
  w.Elab2ArcStore.getState().setArcSyncCache(arc1Key, { arcName: 'arc-one', error: 'HTTP 503' });
  assert.equal(radioGroup.classList.contains('d-none'), false);
  const retryBtn = w.document.querySelector('#alreadyConvertedCheckState button[data-action="recheck-arc-sync"]');
  assert.ok(retryBtn);
  retryBtn.click();
  assert.deepEqual({ ...syncScheduleCalls.at(-1) }, { force: true, immediate: true });

  // Populate ARC 1 cache with all 11 entries converted earlier with MiniMax-M3.1-Flash
  const raw11 = Array.from({ length: 11 }, (_, i) => makeRawRow(i + 1, {
    llmModel: 'MiniMax-M3.1-Flash',
    llmModelRequested: 'MiniMax-M3.1-Flash',
    llmProvider: 'dataplan'
  }));
  w.Elab2ArcStore.getState().setArcSyncCache(arc1Key, {
    arcName: 'arc-one',
    rawRows: raw11,
    checkedEntryKeys: raw11.map((r) => `experiment:${r.id}`)
  });
  assert.equal(w.document.getElementById('incrementalSyncSwitch').checked, true);
  assert.equal(w.Elab2ArcStore.getState().shouldUseIncrementalSync(), true);

  // Editing an entry body and notifying store reactively flips entry 1 to 'edited'
  w.elabEditedBodies['1'] = '<p>Updated protocol</p>';
  w.Elab2ArcStore.getState().markEditedBodiesChanged();
  assert.equal(w.Elab2ArcStore.getState().getSelectedSyncSummary({ editedBodies: w.elabEditedBodies }).changedCount, 1);
  assert.match(w.document.querySelector('td[data-inarc-key="experiment:1"]').textContent, /changed/);
  delete w.elabEditedBodies['1'];
  w.Elab2ArcStore.getState().markEditedBodiesChanged();

  // Clicking "Convert & overwrite all 11 again" updates store + hidden switch together
  const allRadio = w.document.getElementById('reconvertAllRadio');
  allRadio.checked = true;
  allRadio.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(w.Elab2ArcStore.getState().shouldUseIncrementalSync(), false);
  assert.equal(w.document.getElementById('incrementalSyncSwitch').checked, false);

  // Real DOM provider change syncs dropdown + store + UI synchronously
  w.Elab2ArcStore.getState().setUnchangedHandling('skip');
  const provSel = w.document.getElementById('llmApiProvider');
  provSel.value = 'together';
  provSel.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput');
  assert.equal(provSel.value, 'together');
  assert.equal(radioGroup.classList.contains('d-none'), false);
  assert.match(w.document.getElementById('alreadyConvertedStatusText').textContent, /Qwen\/Qwen3-235B-A22B-Instruct-2507-tput/);
  assert.match(w.document.getElementById('startConversionReason').textContent, /11 entries will convert/);
  // Legacy raw statusMap argument is ignored when unified store exists
  w.Elab2ArcRedesign.updateTableInArcStatuses({ 'experiment:1': 'unchanged' }, true);
  assert.match(w.document.querySelector('td[data-inarc-key="experiment:1"]').textContent, /model changed/);

  // XSS safety: adversarial model id renders strictly as plain text (zero injected elements)
  w.Elab2ArcStore.getState().setProvider('custom', { userInitiated: true });
  w.Elab2ArcStore.getState().setModel('custom', '<img src=x onerror=alert(1)>', { userInitiated: true });
  const statusEl = w.document.getElementById('alreadyConvertedStatusText');
  assert.equal(statusEl.querySelectorAll('img').length, 0);
  assert.ok(statusEl.textContent.includes('<img src=x onerror=alert(1)>'));

  // app-state.js placeholder mirror clears unified store cleanly
  w.Elab2ArcState.defaultState.setArcTarget({ gitUrl: '', arcInfo: 'Please select your ARC', targetPath: '' });
  assert.equal(w.Elab2ArcStore.getState().arc.key, '');

  // Security invariant: store state never exposes any token or API key keys
  for (const k of Object.keys(w.Elab2ArcStore.getState())) {
    assert.ok(!/token|apikey|secret|password/i.test(k), `Unexpected credential key in store: ${k}`);
  }
});

test('brand-new empty ARC (EMPTY_REPO) marks all selected and newly added entries as new with 0 fetches', () => {
  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  const arcKey = StoreFactory.normalizeArcKey('https://git.nfdi4plants.org/user/brand-new-arc.git', 'brand-new-arc');

  store.getState().setArcTarget({
    name: 'brand-new-arc',
    gitUrl: 'https://git.nfdi4plants.org/user/brand-new-arc.git',
    targetPath: 'brand-new-arc/assays'
  });
  store.getState().setSelection({ experiments: ['1', '2', '3'] });

  // Simulate empty-repo fast path result
  const seq = store.getState().beginArcSyncCheck(arcKey, { arcName: 'brand-new-arc' });
  store.getState().setArcSyncCache(arcKey, {
    checkSeq: seq,
    arcName: 'brand-new-arc',
    headOid: 'EMPTY_REPO',
    rawRows: [
      makeRawRow(1, { hasRecord: false }),
      makeRawRow(2, { hasRecord: false }),
      makeRawRow(3, { hasRecord: false })
    ],
    arcRecords: [],
    hasFullArcInventory: true,
    coversFullArc: true,
    checkedEntryKeys: ['experiment:1', 'experiment:2', 'experiment:3']
  });

  const s1 = store.getState().getSelectedSyncSummary();
  assert.equal(s1.provenNoneInArc, true);
  assert.equal(s1.showRadio, false);
  assert.equal(s1.newCount, 3);
  assert.equal(s1.uncheckedCount, 0);
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 1), 'new');
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 99), 'new');

  // Adding a brand-new entry #99 to selection stays proven 'new' immediately with 0 missing fetches
  store.getState().setSelection({ experiments: ['1', '2', '3', '99'] });
  const s2 = store.getState().getSelectedSyncSummary();
  assert.equal(s2.provenNoneInArc, true);
  assert.equal(s2.showRadio, false);
  assert.equal(s2.newCount, 4);
  assert.equal(s2.uncheckedCount, 0);
  assert.deepEqual(store.getState().getMissingSelectedEntries(), []);
  assert.equal(store.getState().isArcSyncFresh(), true);
});

test('mixed ARC preserves full arcRecordsByKey inventory and fetches ONLY missing existing entries', () => {
  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  const arcKey = StoreFactory.normalizeArcKey('https://git.nfdi4plants.org/user/mixed-arc.git', 'mixed-arc');

  store.getState().setArcTarget({
    name: 'mixed-arc',
    gitUrl: 'https://git.nfdi4plants.org/user/mixed-arc.git',
    targetPath: 'mixed-arc/assays'
  });
  // Select 3 existing (1..3) + 3 new (6..8); ARC actually contains 1..5
  store.getState().setSelection({ experiments: ['1', '2', '3', '6', '7', '8'] });

  const makeRec = (id, modifiedAt = '2026-12-01 10:00:00') => ({
    schema: 'elab2arc-sync/2',
    source: { instance: 'https://elab.dataplan.top/', type: 'experiment', id },
    entry: { id, title: `Experiment ${id}`, body: 'Protocol' },
    sourceModifiedAt: modifiedAt,
    target: `assays/Experiment_${id}`,
    convertedAt: '2026-12-01T10:00:00.000Z',
    llm: true,
    llmRequested: true,
    llmModel: 'MiniMax-M3.1-Flash',
    llmModelRequested: 'MiniMax-M3.1-Flash',
    llmProvider: 'dataplan'
  });
  const allArcRecords = [1, 2, 3, 4, 5].map((id) => makeRec(id));
  const initialRows = [
    makeRawRow(1, { llmModel: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' }),
    makeRawRow(2, { llmModel: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' }),
    makeRawRow(3, { llmModel: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' }),
    makeRawRow(6, { hasRecord: false }),
    makeRawRow(7, { hasRecord: false }),
    makeRawRow(8, { hasRecord: false })
  ];
  initialRows.slice(0, 3).forEach((r, idx) => { r.record = allArcRecords[idx]; r.sourceModifiedAt = '2026-12-01 10:00:00'; });

  const seq1 = store.getState().beginArcSyncCheck(arcKey, { arcName: 'mixed-arc' });
  store.getState().setArcSyncCache(arcKey, {
    checkSeq: seq1,
    arcName: 'mixed-arc',
    headOid: 'sha-mixed-1',
    rawRows: initialRows,
    arcRecords: allArcRecords,
    hasFullArcInventory: true,
    coversFullArc: false,
    checkedEntryKeys: ['experiment:1', 'experiment:2', 'experiment:3', 'experiment:6', 'experiment:7', 'experiment:8']
  });

  // Selected summary: 3 unchanged + 3 new, radio visible
  const sum1 = store.getState().getSelectedSyncSummary();
  assert.equal(sum1.unchangedCount, 3);
  assert.equal(sum1.newCount, 3);
  assert.equal(sum1.uncheckedCount, 0);
  assert.equal(sum1.showRadio, true);

  // Unselected rows in #elabTable STILL get exact badges from full arcRecordsByKey!
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 4), 'unchanged');
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 5), 'unchanged');
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 9), 'new');
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 10), 'new');

  // Now user adds existing #4 AND brand-new #12 to selection:
  // #12 is immediately proven 'new'; ONLY #4 needs a live fetch!
  store.getState().setSelection({ experiments: ['1', '2', '3', '4', '6', '7', '8', '12'] });
  const missing = store.getState().getMissingSelectedEntries();
  assert.deepEqual(missing, [{ type: 'experiment', id: '4', key: 'experiment:4' }]);
  const sum2 = store.getState().getSelectedSyncSummary();
  assert.equal(sum2.unchangedCount, 3);
  assert.equal(sum2.newCount, 4);
  assert.equal(sum2.uncheckedCount, 1);
  assert.equal(sum2.alreadyInArcCount, 4);
  assert.equal(sum2.showRadio, true);
  assert.equal(store.getState().isArcSyncFresh(), false);

  // Incremental check fetches ONLY #4 and merges cleanly without losing 1..3 or 6..8 or arcRecords
  const seq2 = store.getState().beginArcSyncCheck(arcKey, { arcName: 'mixed-arc' });
  const row4 = makeRawRow(4, { llmModel: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' });
  row4.record = allArcRecords[3];
  row4.sourceModifiedAt = '2026-12-01 10:00:00';
  store.getState().setArcSyncCache(arcKey, {
    checkSeq: seq2,
    arcName: 'mixed-arc',
    headOid: 'sha-mixed-1',
    rawRows: [row4],
    arcRecords: allArcRecords,
    hasFullArcInventory: true,
    coversFullArc: false,
    checkedEntryKeys: ['experiment:4']
  });

  const sum3 = store.getState().getSelectedSyncSummary();
  assert.equal(sum3.unchangedCount, 4);
  assert.equal(sum3.newCount, 4);
  assert.equal(sum3.uncheckedCount, 0);
  assert.deepEqual(store.getState().getMissingSelectedEntries(), []);
  assert.equal(store.getState().isArcSyncFresh(), true);
});

test('reconcileElabLiveEntries detects newly added & modified eLabFTW entries accurately', () => {
  const storage = makeMemoryStorage({
    llmApiProvider: 'dataplan',
    llmCloudConsent_community: 'true',
    elab2arc_enable_llm_table: 'true'
  });
  const store = StoreFactory.createConversionStore({ storage });
  const arcKey = StoreFactory.normalizeArcKey('https://git.nfdi4plants.org/user/live-arc.git', 'live-arc');

  store.getState().setArcTarget({
    name: 'live-arc',
    gitUrl: 'https://git.nfdi4plants.org/user/live-arc.git',
    targetPath: 'live-arc/assays'
  });
  store.getState().setSelection({ experiments: ['1', '2'] });

  const mkRec = (id) => ({
    schema: 'elab2arc-sync/2',
    source: { instance: 'https://elab.dataplan.top/', type: 'experiment', id },
    entry: { id, title: `Exp ${id}`, body: 'Old' },
    sourceModifiedAt: '2026-12-01 10:00:00',
    target: `assays/Exp_${id}`,
    convertedAt: '2026-12-01T10:00:00.000Z',
    llm: true,
    llmRequested: true,
    llmModel: 'MiniMax-M3.1-Flash',
    llmModelRequested: 'MiniMax-M3.1-Flash',
    llmProvider: 'dataplan'
  });
  const recs = [mkRec(1), mkRec(2), mkRec(5)];
  const rows = [1, 2].map((id, i) => ({
    ...makeRawRow(id, { llmModel: 'MiniMax-M3.1-Flash', llmProvider: 'dataplan' }),
    record: recs[i],
    sourceModifiedAt: '2026-12-01 10:00:00'
  }));
  store.getState().setArcSyncCache(arcKey, {
    arcName: 'live-arc',
    headOid: 'sha-live-1',
    rawRows: rows,
    arcRecords: recs,
    hasFullArcInventory: true,
    coversFullArc: false,
    checkedEntryKeys: ['experiment:1', 'experiment:2']
  });
  assert.equal(store.getState().isArcSyncFresh(), true);

  // 1. User creates brand-new entry #99 and edits UNSELECTED entry #5 in eLabFTW
  const r1 = store.getState().reconcileElabLiveEntries([
    { type: 'Experiment', id: 1, title: 'Exp 1', modified_at: '2026-12-01 10:00:00' },
    { type: 'Experiment', id: 2, title: 'Exp 2', modified_at: '2026-12-01 10:00:00' },
    { type: 'Experiment', id: 5, title: 'Exp 5', modified_at: '2026-12-09 11:15:00' },
    { type: 'Experiment', id: 99, title: 'Brand New', modified_at: '2026-12-09 11:20:00' }
  ]);
  assert.ok(r1.addedKeys.includes('experiment:99'));
  assert.deepEqual(r1.changedKeys, ['experiment:5']);
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 99), 'new');
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 5), 'changed');
  // Because #5 is NOT selected, active ARC stays fresh (no pointless background loop)
  assert.equal(store.getState().isArcSyncFresh(), true);

  // Once user selects #5, active ARC immediately becomes stale and queues ONLY #5!
  store.getState().setSelection({ experiments: ['1', '2', '5'] });
  assert.equal(store.getState().isArcSyncFresh(), false);
  assert.deepEqual(store.getState().getMissingSelectedEntries(), [{ type: 'experiment', id: '5', key: 'experiment:5' }]);

  // 2. User edits SELECTED entry #2 in eLabFTW -> immediately marked stale & changed
  store.getState().setSelection({ experiments: ['1', '2'] });
  const r2 = store.getState().reconcileElabLiveEntries([
    { type: 'Experiment', id: 2, title: 'Exp 2', modified_at: '2026-12-09 11:25:00' }
  ]);
  assert.deepEqual(r2.changedKeys, ['experiment:2']);
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 2), 'changed');
  assert.equal(store.getState().isArcSyncFresh(), false);
  assert.deepEqual(store.getState().getMissingSelectedEntries(), [{ type: 'experiment', id: '2', key: 'experiment:2' }]);

  // 3. If modified_at reverts back to known timestamp, stale flag clears cleanly
  store.getState().reconcileElabLiveEntries([
    { type: 'Experiment', id: 2, title: 'Exp 2', modified_at: '2026-12-01 10:00:00' }
  ]);
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 2), 'unchanged');
  assert.equal(store.getState().isArcSyncFresh(), true);
});

test('HEAD-SHA freshness TTL, touchArcHeadFresh, HEAD change reset, and abortArcSyncCheck safety', () => {
  const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });
  const arcKey = StoreFactory.normalizeArcKey('https://git.nfdi4plants.org/user/head-arc.git', 'head-arc');

  store.getState().setArcTarget({
    name: 'head-arc',
    gitUrl: 'https://git.nfdi4plants.org/user/head-arc.git',
    targetPath: 'head-arc/assays'
  });
  store.getState().setSelection({ experiments: ['1'] });

  // Simulate an already-checked ARC whose headCheckedAt is older than 15s
  const oldTs = Date.now() - 30000;
  store.getState().setArcSyncCache(arcKey, {
    arcName: 'head-arc',
    headOid: 'sha-1',
    headCheckedAt: oldTs,
    rawRows: [makeRawRow(1)],
    arcRecords: [makeRawRow(1).record],
    hasFullArcInventory: true,
    checkedEntryKeys: ['experiment:1']
  });
  // Force checkedAt old too so freshness TTL genuinely expires
  store.setState((s) => ({
    syncCacheByArc: {
      ...s.syncCacheByArc,
      [arcKey]: { ...s.syncCacheByArc[arcKey], checkedAt: oldTs, headCheckedAt: oldTs }
    }
  }));
  assert.equal(store.getState().isArcSyncFresh(arcKey, 15000), false);

  // Silent check starts -> remote HEAD matches 'sha-1' -> touchArcHeadFresh + abortArcSyncCheck restores 'checked'
  const seq1 = store.getState().beginArcSyncCheck(arcKey, { arcName: 'head-arc' });
  assert.equal(store.getState().getArcSyncCache(arcKey).status, 'checking');
  store.getState().touchArcHeadFresh(arcKey, 'sha-1');
  store.getState().abortArcSyncCheck(arcKey, seq1);
  assert.equal(store.getState().getArcSyncCache(arcKey).status, 'checked');
  assert.equal(store.getState().isArcSyncFresh(arcKey, 15000), true);

  // Stale checkSeq cannot abort a newer in-flight check
  const seq2 = store.getState().beginArcSyncCheck(arcKey, { arcName: 'head-arc' });
  store.getState().abortArcSyncCheck(arcKey, seq1);
  assert.equal(store.getState().getArcSyncCache(arcKey).status, 'checking');
  store.getState().abortArcSyncCheck(arcKey, seq2);
  assert.equal(store.getState().getArcSyncCache(arcKey).status, 'checked');

  // Remote HEAD moving to 'sha-2' resets stale rowsByEntryKey even on partial setArcSyncCache
  store.getState().setArcSyncCache(arcKey, {
    arcName: 'head-arc',
    headOid: 'sha-2',
    rawRows: [makeRawRow(2)],
    arcRecords: [makeRawRow(2).record],
    hasFullArcInventory: true,
    coversFullArc: false,
    checkedEntryKeys: ['experiment:2']
  });
  const afterHeadMove = store.getState().getArcSyncCache(arcKey);
  assert.equal(afterHeadMove.headOid, 'sha-2');
  assert.equal(afterHeadMove.rowsByEntryKey['experiment:1'], undefined);
  assert.ok(afterHeadMove.rowsByEntryKey['experiment:2']);
  assert.equal(store.getState().getTableInArcStatusForEntry('experiment', 1), 'new');
});

test('Elab2ArcSync.collectStatuses supports skipFetchForNew, preloadedRecords, concurrency, and returns full arcRecords', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-sync-mixed-'));
  const gitRoot = tmpDir + path.sep;
  const instance = 'https://elab.dataplan.top/api/v2/';

  try {
    fs.mkdirSync(path.join(tmpDir, 'assays', 'Exp_10'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'assays', 'Exp_20'), { recursive: true });
    const entry10 = { id: 10, title: 'Exp 10', body: '<p>Protocol 10</p>', modified_at: '2026-12-01 10:00:00' };
    const entry20 = { id: 20, title: 'Exp 20', body: '<p>Protocol 20</p>', modified_at: '2026-12-01 10:00:00' };
    const rec10 = Sync.buildRecord({ instance, entryType: 'experiment', entry: entry10, targetPath: 'assays/Exp_10', llm: true });
    const rec20 = Sync.buildRecord({ instance, entryType: 'experiment', entry: entry20, targetPath: 'assays/Exp_20', llm: true });
    await Sync.writeRecord(fs, gitRoot, rec10);
    await Sync.writeRecord(fs, gitRoot, rec20);

    const fetched = [];
    const res1 = await Sync.collectStatuses({
      fs,
      gitRoot,
      instance,
      onlySelected: true,
      skipFetchForNew: true,
      concurrency: 2,
      extraEntries: [
        { type: 'experiment', id: 10 },
        { type: 'experiment', id: 99 },
        { type: 'experiment', id: 100 }
      ],
      fetchEntry: async (type, id) => {
        fetched.push(`${type}:${id}`);
        if (id === 10) return entry10;
        throw new Error(`Should not have fetched new entry ${type}:${id}`);
      },
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });

    // Zero fetches for new entries 99 & 100; ONLY existing entry 10 fetched!
    assert.deepEqual(fetched, ['experiment:10']);
    assert.equal(res1.rows.length, 3);
    assert.equal(res1.rows.find((r) => r.id === 10).status, 'unchanged');
    assert.equal(res1.rows.find((r) => r.id === 99).status, 'new');
    assert.equal(res1.rows.find((r) => r.id === 100).status, 'new');
    // Full ARC inventory preserved (both 10 AND unselected 20!)
    assert.equal(res1.arcRecords.length, 2);
    assert.deepEqual(res1.arcRecords.map((r) => r.source.id).sort((a, b) => a - b), [10, 20]);

    // Preloaded records path skips walking .arc/sync directory completely (only O(1) stat on target)
    let readdirCalls = 0;
    const noWalkFs = {
      promises: {
        stat: (...args) => fs.promises.stat(...args),
        readdir: () => { readdirCalls++; throw new Error('Should not readdir when preloadedRecords is given'); }
      }
    };
    const res2 = await Sync.collectStatuses({
      fs: noWalkFs,
      gitRoot,
      instance,
      onlySelected: true,
      skipFetchForNew: true,
      preloadedRecords: { records: res1.arcRecords, invalid: [] },
      extraEntries: [{ type: 'experiment', id: 20 }, { type: 'experiment', id: 101 }],
      fetchEntry: async (_type, id) => (id === 20 ? entry20 : null),
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });
    assert.equal(readdirCalls, 0);
    assert.equal(res2.rows.find((r) => r.id === 20).status, 'unchanged');
    assert.equal(res2.rows.find((r) => r.id === 101).status, 'new');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('selection-store writes DOM textareas BEFORE notifying Elab2ArcStore so UI sees added entries immediately', () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <textarea id="elabExperimentid">1</textarea>
    <textarea id="elabResourceid"></textarea>
    <div id="elabExpInfo"></div>
    <div id="elabResInfo"></div>
    <span id="elabSelectionCount"></span>
    <span id="elabSelectionSubHint"></span>
    <a id="elabClearSelectionLink"></a>
    <button id="confirmElabSelectionBtn"></button>
    <div id="arcSelectedEntriesSummary"></div>
    <table><tbody id="elabTable">
      <tr class="elab-entry-row" data-entry-type="Experiment" data-entry-id="1">
        <td><input type="checkbox" data-type="Experiment" data-id="1" checked></td>
        <td class="elab-col-name"><a>Exp 1</a><span class="elab-inline-sync-slot" data-sync-key="experiment:1"></span></td>
        <td class="elab-col-inarc" data-inarc-key="experiment:1"></td>
      </tr>
      <tr class="elab-entry-row" data-entry-type="Experiment" data-entry-id="99">
        <td><input type="checkbox" data-type="Experiment" data-id="99"></td>
        <td class="elab-col-name"><a>Exp 99</a><span class="elab-inline-sync-slot" data-sync-key="experiment:99"></span></td>
        <td class="elab-col-inarc" data-inarc-key="experiment:99"></td>
      </tr>
    </tbody></table>
    <div id="alreadyConvertedRadioGroup"></div>
    <div id="alreadyConvertedStatusText"></div>
    <div id="alreadyConvertedCheckState"></div>
    <button id="startConversionBtn"></button>
    <div id="startConversionReason"></div>
  </body></html>`, { runScripts: 'outside-only', url: 'http://127.0.0.1:8000/elab2arc/' });

  const w = dom.window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  const scheduled = [];
  w.scheduleArcSyncCheck = (opts) => scheduled.push(opts || {});

  for (const rel of [
    'js/vendor/zustand-vanilla.js',
    'js/modules/conversion-settings-store.js',
    'js/modules/selection-store.js',
    'js/modules/ui-tables.js',
    'js/modules/ui-redesign-controller.js'
  ]) {
    w.eval(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  }
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));

  w.Elab2ArcStore.getState().setArcTarget({
    name: 'arc-sel',
    gitUrl: 'https://git.nfdi4plants.org/user/arc-sel.git',
    targetPath: 'arc-sel/assays'
  });
  scheduled.length = 0;

  // Toggle entry #99 via selection-store (same path as checkbox / linked-items modal / elabListSync)
  w.Elab2ArcSelection.defaultStore.readFromTextareas();
  w.Elab2ArcSelection.defaultStore.toggle('Experiment', 99, true);

  // Immediately after toggle: textarea, store, count text, AND scheduled ARC check all reflect BOTH 1 and 99!
  assert.equal(w.document.getElementById('elabExperimentid').value, '1,99');
  assert.deepEqual([...w.Elab2ArcStore.getState().selection.experiments], ['1', '99']);
  assert.equal(w.document.getElementById('elabSelectionCount').textContent, '2 entries selected');
  assert.ok(scheduled.length >= 1, 'Adding entry #99 should trigger scheduleArcSyncCheck');

  // Verify BOTH td.elab-col-inarc AND .elab-inline-sync-slot update live when ARC sync completes
  const arcSelKey = w.Elab2ArcStore.getState().arc.key;
  w.Elab2ArcStore.getState().setArcSyncCache(arcSelKey, {
    arcName: 'arc-sel',
    headOid: 'sha-sel-1',
    rawRows: [makeRawRow(1)],
    arcRecords: [makeRawRow(1).record],
    hasFullArcInventory: true,
    checkedEntryKeys: ['experiment:1']
  });
  assert.match(w.document.querySelector('td.elab-col-inarc[data-inarc-key="experiment:1"]').textContent, /already converted|needs AI/);
  assert.match(w.document.querySelector('td.elab-col-inarc[data-inarc-key="experiment:99"]').textContent, /new/);
  assert.match(w.document.querySelector('.elab-inline-sync-slot[data-sync-key="experiment:99"]').textContent, /new/i);
});
