import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const _sReq = require(path.join(ROOT, 'js', 'modules', 'conversion-settings-store.js'));
const StoreFactory = _sReq && _sReq.createConversionStore ? _sReq : globalThis.Elab2ArcStoreFactory;

const _wsReq = require(path.join(ROOT, 'js', 'modules', 'arc-workspace-manager.js'));
const Workspace = _wsReq && _wsReq.createWorkspaceManager ? _wsReq : globalThis.Elab2ArcWorkspace;

const _syncReq = require(path.join(ROOT, 'js', 'modules', 'sync-state-20261130.js'));
const Sync = _syncReq && _syncReq.buildRecord ? _syncReq : globalThis.Elab2ArcSync;

const _runnerReq = require(path.join(ROOT, 'js', 'modules', 'arc-sync-runner.js'));
const SyncRunner = _runnerReq && _runnerReq.runSyncCheck ? _runnerReq : globalThis.Elab2ArcSyncRunner;

const _convReq = require(path.join(ROOT, 'js', 'modules', 'conversion-batch-runner.js'));
const ConvRunner = _convReq && _convReq.runConversionLifecycle ? _convReq : globalThis.Elab2ArcConversionRunner;

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); }
  };
}

test('Root store Conversion Job FSM & Sync Phase FSM enforce clean state transitions', () => {
  const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });
  const arcKey = StoreFactory.normalizeArcKey('https://git.nfdi4plants.org/u/fsm-arc.git', 'fsm-arc');
  store.getState().setArcTarget({ name: 'fsm-arc', gitUrl: 'https://git.nfdi4plants.org/u/fsm-arc.git' });

  // Initial state
  assert.equal(store.getState().conversionJob.phase, 'idle');
  assert.equal(store.getState().isConversionActive(), false);

  // Active transitions
  store.getState().beginConversionJob({ arcKey, arcName: 'fsm-arc', totalEntries: 5, phase: 'cloning' });
  assert.equal(store.getState().conversionJob.phase, 'cloning');
  assert.equal(store.getState().isConversionActive(), true);
  assert.equal(store.getState().conversionActive, true);

  store.getState().updateConversionJob({ phase: 'converting', completedEntries: 2, convertedCount: 2, currentEntryLabel: 'exp #2' });
  assert.equal(store.getState().conversionJob.phase, 'converting');
  assert.equal(store.getState().conversionJob.completedEntries, 2);

  store.getState().finishConversionJob({ phase: 'completed', completedEntries: 5, convertedCount: 4, skippedCount: 1, failedCount: 0 });
  assert.equal(store.getState().conversionJob.phase, 'completed');
  assert.equal(store.getState().isConversionActive(), false);
  assert.equal(store.getState().conversionActive, false);
  assert.ok(store.getState().conversionJob.finishedAt > 0);

  store.getState().resetConversionJob();
  assert.equal(store.getState().conversionJob.phase, 'idle');

  // Sync Phase FSM monotonic guard
  const seq1 = store.getState().beginArcSyncCheck(arcKey, { arcName: 'fsm-arc', syncPhase: 'probing' });
  assert.equal(store.getState().getArcSyncCache(arcKey).syncPhase, 'probing');
  store.getState().setArcSyncPhase(arcKey, seq1, 'cloning');
  assert.equal(store.getState().getArcSyncCache(arcKey).syncPhase, 'cloning');
  store.getState().setArcSyncPhase(arcKey, seq1, 'diffing');
  assert.equal(store.getState().getArcSyncCache(arcKey).syncPhase, 'diffing');

  const seq2 = store.getState().beginArcSyncCheck(arcKey, { arcName: 'fsm-arc', syncPhase: 'probing' });
  // Stale seq1 cannot overwrite seq2 phase
  store.getState().setArcSyncPhase(arcKey, seq1, 'diffing');
  assert.equal(store.getState().getArcSyncCache(arcKey).syncPhase, 'probing');

  store.getState().abortArcSyncCheck(arcKey, seq2);
  assert.equal(store.getState().getArcSyncCache(arcKey).status, 'unchecked');
  assert.equal(store.getState().getArcSyncCache(arcKey).syncPhase, 'idle');
});

test('Elab2ArcSyncRunner: pure Node test of empty-repo 0-clone fast path, isolated clone + LRU cache hit, incremental 1-entry diff, and fast path 2b', async () => {
  const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });
  const emptyUrl = 'https://git.nfdi4plants.org/u/brand-new.git';
  const emptyKey = StoreFactory.normalizeArcKey(emptyUrl, 'brand-new');
  const mixedUrl = 'https://git.nfdi4plants.org/u/mixed.git';
  const mixedKey = StoreFactory.normalizeArcKey(mixedUrl, 'mixed');
  const instance = 'https://elab.dataplan.top/api/v2/';

  // Create a real temp dir acting as our isolated workspace volume for mixed-arc
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-p2-runner-'));
  const repoDir = path.join(tmpDir, 'mixed');
  fs.mkdirSync(path.join(repoDir, 'assays', 'Exp_1'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'assays', 'Exp_2'), { recursive: true });

  const entry1 = { id: 1, title: 'Exp 1', body: '<p>One</p>', modified_at: '2026-12-01 10:00:00' };
  const entry2 = { id: 2, title: 'Exp 2', body: '<p>Two</p>', modified_at: '2026-12-01 10:00:00' };
  const rec1 = Sync.buildRecord({ instance, entryType: 'experiment', entry: entry1, targetPath: 'assays/Exp_1', llm: false, llmRequested: false });
  const rec2 = Sync.buildRecord({ instance, entryType: 'experiment', entry: entry2, targetPath: 'assays/Exp_2', llm: false, llmRequested: false });
  await Sync.writeRecord(fs, repoDir + '/', rec1);
  await Sync.writeRecord(fs, repoDir + '/', rec2);

  const prevCwd = process.cwd();
  process.chdir(tmpDir);

  try {
    const wsMgr = Workspace.createWorkspaceManager({
      maxEntries: 5,
      createVolume: () => fs
    });

    // --- 1. Fast path 1: Empty 0-commit repo ---
    store.getState().setArcTarget({ name: 'brand-new', gitUrl: emptyUrl, targetPath: 'brand-new/assays' });
    store.getState().setSelection({ experiments: ['1', '3'] });
    let cloneCalls = 0;
    let fetchCalls = [];
    const emptyOut = await SyncRunner.runSyncCheck({
      silent: true,
      force: false,
      canonicalArcKey: emptyKey,
      arcName: 'brand-new',
      gitUrl: emptyUrl,
      targetPath: 'brand-new/assays',
      instance,
      datahubToken: 'tok',
      extraEntries: [{ type: 'experiment', id: '1' }, { type: 'experiment', id: '3' }],
      store,
      workspaceManager: wsMgr,
      syncEngine: Sync,
      storeFactory: StoreFactory,
      probeRemoteHead: async () => ({ ok: true, empty: true, headOid: 'EMPTY_REPO' }),
      cloneRepo: async () => { cloneCalls++; return { empty: false }; },
      fetchEntry: async (t, id) => { fetchCalls.push(`${t}:${id}`); return null; },
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });
    assert.equal(cloneCalls, 0, 'Empty repo fast path must perform 0 clones');
    assert.deepEqual(fetchCalls, [], 'Empty repo fast path must perform 0 eLab fetches');
    assert.equal(emptyOut.resolvedHeadOid, 'EMPTY_REPO');
    assert.equal(store.getState().getArcSyncCache(emptyKey).syncPhase, 'ready');
    assert.equal(store.getState().getSelectedSyncSummary().provenNoneInArc, true);

    // --- 2. Fresh isolated clone on mixed repo (select 1 existing + 3 new; repo has 1 & 2) ---
    store.getState().setArcTarget({ name: 'mixed', gitUrl: mixedUrl, targetPath: 'mixed/assays' });
    store.getState().setSelection({ experiments: ['1', '3'] });
    cloneCalls = 0;
    fetchCalls = [];
    const mixedOut1 = await SyncRunner.runSyncCheck({
      silent: true,
      force: false,
      canonicalArcKey: mixedKey,
      arcName: 'mixed',
      gitUrl: mixedUrl,
      targetPath: 'mixed/assays',
      instance,
      datahubToken: 'tok',
      extraEntries: [{ type: 'experiment', id: '1' }, { type: 'experiment', id: '3' }],
      store,
      workspaceManager: wsMgr,
      syncEngine: Sync,
      storeFactory: StoreFactory,
      probeRemoteHead: async () => ({ ok: true, empty: false, headOid: 'sha-1' }),
      cloneRepo: async () => { cloneCalls++; return { empty: false }; },
      fetchEntry: async (t, id) => {
        fetchCalls.push(`${t}:${id}`);
        return Number(id) === 1 ? entry1 : entry2;
      },
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });
    assert.equal(cloneCalls, 1);
    assert.deepEqual(fetchCalls, ['experiment:1'], 'skipFetchForNew skips fetching new entry #3');
    assert.equal(mixedOut1.resolvedHeadOid, 'sha-1');
    assert.equal(wsMgr.has(mixedKey), true);

    // --- 3. Fast path 2: Cache hit with 0 missing entries -> 0 clones, 0 fetches ---
    cloneCalls = 0;
    fetchCalls = [];
    const mixedOut2 = await SyncRunner.runSyncCheck({
      silent: true,
      force: false,
      canonicalArcKey: mixedKey,
      arcName: 'mixed',
      gitUrl: mixedUrl,
      targetPath: 'mixed/assays',
      instance,
      datahubToken: 'tok',
      extraEntries: [{ type: 'experiment', id: '1' }, { type: 'experiment', id: '3' }],
      store,
      workspaceManager: wsMgr,
      syncEngine: Sync,
      storeFactory: StoreFactory,
      probeRemoteHead: async () => ({ ok: true, empty: false, headOid: 'sha-1' }),
      cloneRepo: async () => { cloneCalls++; return { empty: false }; },
      fetchEntry: async (t, id) => { fetchCalls.push(`${t}:${id}`); return entry1; },
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });
    assert.equal(mixedOut2.skipped, true);
    assert.equal(cloneCalls, 0);
    assert.deepEqual(fetchCalls, []);
    assert.equal(store.getState().getArcSyncCache(mixedKey).status, 'checked');

    // --- 4. Fast path 2 incremental: User ticks existing #2 -> 0 clones, fetches ONLY #2 ---
    store.getState().setSelection({ experiments: ['1', '2', '3'] });
    cloneCalls = 0;
    fetchCalls = [];
    await SyncRunner.runSyncCheck({
      silent: true,
      force: false,
      canonicalArcKey: mixedKey,
      arcName: 'mixed',
      gitUrl: mixedUrl,
      targetPath: 'mixed/assays',
      instance,
      datahubToken: 'tok',
      extraEntries: [{ type: 'experiment', id: '1' }, { type: 'experiment', id: '2' }, { type: 'experiment', id: '3' }],
      store,
      workspaceManager: wsMgr,
      syncEngine: Sync,
      storeFactory: StoreFactory,
      probeRemoteHead: async () => ({ ok: true, empty: false, headOid: 'sha-1' }),
      cloneRepo: async () => { cloneCalls++; return { empty: false }; },
      fetchEntry: async (t, id) => { fetchCalls.push(`${t}:${id}`); return Number(id) === 2 ? entry2 : entry1; },
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });
    assert.equal(cloneCalls, 0);
    assert.deepEqual(fetchCalls, ['experiment:2']);
    assert.equal(store.getState().getSelectedSyncSummary().unchangedCount, 2);
    assert.equal(store.getState().getSelectedSyncSummary().newCount, 1);

    // --- 5. Fast path 2b: Workspace evicted (e.g. after push), remote HEAD matches store headOid -> 0 work ---
    wsMgr.evict(mixedKey);
    cloneCalls = 0;
    fetchCalls = [];
    const mixedOut2b = await SyncRunner.runSyncCheck({
      silent: true,
      force: false,
      canonicalArcKey: mixedKey,
      arcName: 'mixed',
      gitUrl: mixedUrl,
      targetPath: 'mixed/assays',
      instance,
      datahubToken: 'tok',
      extraEntries: [{ type: 'experiment', id: '1' }, { type: 'experiment', id: '2' }, { type: 'experiment', id: '3' }],
      store,
      workspaceManager: wsMgr,
      syncEngine: Sync,
      storeFactory: StoreFactory,
      probeRemoteHead: async () => ({ ok: true, empty: false, headOid: 'sha-1' }),
      cloneRepo: async () => { cloneCalls++; return { empty: false }; },
      fetchEntry: async (t, id) => { fetchCalls.push(`${t}:${id}`); return entry1; },
      expectedTargetFor: (_t, e) => `assays/${e.title.replace(/\s+/g, '_')}`
    });
    assert.equal(mixedOut2b.skipped, true);
    assert.equal(cloneCalls, 0);
    assert.deepEqual(fetchCalls, []);
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Elab2ArcConversionRunner: manages FSM lifecycle, write-lock isolation, user abort, failure cleanup, and post-push cache reconciliation', async () => {
  const store = StoreFactory.createConversionStore({ storage: makeMemoryStorage() });
  const wsMgr = Workspace.createWorkspaceManager();
  const arcKey = StoreFactory.normalizeArcKey('https://git.nfdi4plants.org/u/conv-arc.git', 'conv-arc');
  store.getState().setArcTarget({ name: 'conv-arc', gitUrl: 'https://git.nfdi4plants.org/u/conv-arc.git' });

  // 1. Happy path with exclusive lock
  const okRes = await ConvRunner.runConversionLifecycle({
    store,
    workspaceManager: wsMgr,
    arcKey,
    arcName: 'conv-arc',
    totalEntries: 2,
    initialPhase: 'cloning',
    execute: async (ctx) => {
      assert.equal(wsMgr.isWriteLocked(arcKey), true);
      assert.equal(store.getState().conversionJob.phase, 'cloning');
      ctx.setPhase('converting');
      ctx.updateProgress({ completedEntries: 1, convertedCount: 1, currentEntryLabel: 'exp #1' });
      ctx.setPhase('pushing');
      ctx.updateProgress({ completedEntries: 2, convertedCount: 2, currentEntryLabel: '' });
      return 'pushed-ok';
    }
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.phase, 'completed');
  assert.equal(okRes.value, 'pushed-ok');
  assert.equal(wsMgr.isWriteLocked(arcKey), false);
  assert.equal(store.getState().conversionJob.phase, 'completed');
  assert.equal(store.getState().conversionJob.convertedCount, 2);

  // 2. User abort transitions cleanly to 'aborted' and releases lock
  const abortRes = await ConvRunner.runConversionLifecycle({
    store,
    workspaceManager: wsMgr,
    arcKey,
    arcName: 'conv-arc',
    totalEntries: 3,
    execute: async (ctx) => {
      ctx.abort('Stopped by researcher');
      ctx.assertNotAborted();
    }
  });
  assert.equal(abortRes.ok, false);
  assert.equal(abortRes.phase, 'aborted');
  assert.equal(wsMgr.isWriteLocked(arcKey), false);
  assert.equal(store.getState().conversionJob.phase, 'aborted');
  assert.equal(store.getState().conversionJob.abortReason, 'Stopped by researcher');

  // 3. Unexpected error transitions cleanly to 'failed' and releases lock
  const failRes = await ConvRunner.runConversionLifecycle({
    store,
    workspaceManager: wsMgr,
    arcKey,
    arcName: 'conv-arc',
    totalEntries: 1,
    execute: async () => {
      throw new Error('Git push rejected');
    }
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.phase, 'failed');
  assert.equal(wsMgr.isWriteLocked(arcKey), false);
  assert.equal(store.getState().conversionJob.phase, 'failed');
  assert.equal(store.getState().conversionJob.error, 'Git push rejected');

  // 4. Completion message & summary helpers
  assert.equal(
    ConvRunner.formatCompletionMessage({ convertedCount: 0, skippedCount: 4, failedCount: 0, totalEntries: 4 }),
    'Done. 0 entries converted, 4 unchanged entries skipped.'
  );
  const summary = ConvRunner.buildBatchSummary({
    arcName: 'conv-arc',
    requestedEntries: ['experiment 1', 'experiment 2', 'experiment 3'],
    convertedEntries: ['experiment 1'],
    skippedUnchanged: ['experiment 2']
  });
  assert.deepEqual(summary.failed, ['experiment 3']);
  assert.match(summary.message, /Done with warnings/);

  // 5. Post-push cache reconciliation evicts private Volume and records new headOid
  wsMgr.setCached(arcKey, { arcKey, arcName: 'conv-arc', gitUrl: 'https://git.nfdi4plants.org/u/conv-arc.git', vol: {}, headOid: 'old-sha', records: [], invalid: [], clonedAt: 1 });
  const fakeRec = {
    schema: 'elab2arc-sync/2',
    source: { instance: 'https://elab.dataplan.top/', type: 'experiment', id: 1 },
    entry: { id: 1, title: 'Exp 1' },
    sourceModifiedAt: '2026-12-09 12:00:00',
    target: 'assays/Exp_1',
    convertedAt: '2026-12-09T12:00:00.000Z'
  };
  const recOut = await ConvRunner.reconcilePostPushCache({
    store,
    workspaceManager: {
      evict: (k) => wsMgr.evict(k),
      readHeadOid: async () => 'new-pushed-sha'
    },
    arcKey,
    arcName: 'conv-arc',
    fs: {},
    convertedSyncRecords: [{ record: fakeRec }],
    convertedCount: 1
  });
  assert.equal(wsMgr.has(arcKey), false);
  assert.equal(recOut.recorded, true);
  assert.equal(recOut.pushedHeadOid, 'new-pushed-sha');
  assert.equal(store.getState().getArcSyncCache(arcKey).headOid, 'new-pushed-sha');
});
