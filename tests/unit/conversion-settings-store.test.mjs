import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

  // Switch provider to dataplan-gemma (google/gemma-4-31B-it) WITHOUT re-selecting ARC
  store.getState().setProvider('dataplan-gemma', { userInitiated: true });
  let summary = store.getState().getSelectedSyncSummary();
  assert.equal(summary.unchangedCount, 0);
  assert.equal(summary.modelChangedCount, 4);
  assert.equal(summary.willConvertCount, 4);
  assert.equal(summary.showRadio, true);
  assert.match(summary.statusMessage, /MiniMax-M3\.1-Flash/);
  assert.match(summary.statusMessage, /google\/gemma-4-31B-it/);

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
  store.getState().setProvider('dataplan-gemma', { userInitiated: true });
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
    llmModel: 'google/gemma-4-31B-it',
    llmModelRequested: 'google/gemma-4-31B-it',
    llmProvider: 'dataplan-gemma'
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
      <option value="dataplan-gemma">DataPlan Gemma</option>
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
  provSel.value = 'dataplan-gemma';
  provSel.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'google/gemma-4-31B-it');
  assert.equal(provSel.value, 'dataplan-gemma');
  assert.equal(radioGroup.classList.contains('d-none'), false);
  assert.match(w.document.getElementById('alreadyConvertedStatusText').textContent, /google\/gemma-4-31B-it/);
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
