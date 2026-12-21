// @ts-check
/**
 * Pure DOM-free ARC Sync Check Runner (Phase 2 architectural rework).
 *
 * Orchestrates silent & explicit ARC change checks using:
 * - Remote HEAD-SHA fast paths (0-clone empty repo, 0-fetch cached HEAD hit,
 *   incremental subset-only live diffs)
 * - Isolated per-ARC Volumes via `Elab2ArcWorkspace`
 * - Explicit Sync FSM phases (`probing` -> `cloning` -> `diffing` -> `ready` | `error`)
 * - Guaranteed `abortArcSyncCheck` recovery in `finally`
 *
 * Strict invariants:
 * - Zero `document.*` / `localStorage` access
 * - Zero credential storage
 * - 100% Node-testable with mocked dependencies
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcSyncRunner = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const DEFAULT_FRESHNESS_TTL_MS = 15000;
  const ERROR_RETRY_COOLDOWN_MS = 10000;
  const DEFAULT_CONCURRENCY = 4;

  /**
   * @typedef {Object} EntryRef
   * @property {string} type
   * @property {string | number} id
   */

  /**
   * @param {string} rawType
   * @param {any} [storeFactory]
   * @returns {string}
   */
  function normalizeType(rawType, storeFactory) {
    if (storeFactory && typeof storeFactory.normalizeEntryType === 'function') {
      return storeFactory.normalizeEntryType(rawType);
    }
    const t = String(rawType || 'experiment').trim().toLowerCase();
    return (t === 'resource' || t === 'item' || t === 'items') ? 'resource' : 'experiment';
  }

  /**
   * @param {string} rawType
   * @param {string | number} id
   * @param {any} [storeFactory]
   * @returns {string}
   */
  function makeEntryKey(rawType, id, storeFactory) {
    if (storeFactory && typeof storeFactory.entryCacheKey === 'function') {
      return storeFactory.entryCacheKey(rawType, id);
    }
    return `${normalizeType(rawType, storeFactory)}:${String(id).trim()}`;
  }

  /**
   * Build synthetic `'new'` rows for a proven 0-commit empty ARC.
   * @param {EntryRef[]} entries
   * @param {any} [storeFactory]
   * @returns {Array<any>}
   */
  function buildEmptyRows(entries, storeFactory) {
    return (entries || []).map((e) => ({
      type: normalizeType(e.type, storeFactory),
      id: Number(e.id),
      title: /** @type {string | null} */ (null),
      record: /** @type {any} */ (null),
      changes: /** @type {Array<any>} */ ([]),
      status: 'new',
      needsConversion: true
    }));
  }

  /**
   * Decide whether a scheduled background check can be skipped cleanly because
   * the store cache is already fresh or recently errored (awaiting explicit Retry).
   * @param {Object} opts
   * @param {any} opts.storeState
   * @param {string} [opts.arcKey]
   * @param {boolean} [opts.force=false]
   * @param {number} [opts.freshnessTtlMs=15000]
   * @param {any} [opts.editedBodies]
   * @returns {boolean}
   */
  function shouldSkipScheduledCheck(opts) {
    const { storeState, arcKey, force = false, freshnessTtlMs = DEFAULT_FRESHNESS_TTL_MS, editedBodies } = opts || {};
    if (!storeState || force) return false;
    const key = arcKey || (storeState.arc && storeState.arc.key) || '';
    if (!key) return true;
    const cache = typeof storeState.getArcSyncCache === 'function' ? storeState.getArcSyncCache(key) : null;
    if (cache && cache.status === 'error' && cache.failedAt && (Date.now() - cache.failedAt) < ERROR_RETRY_COOLDOWN_MS) {
      return true;
    }
    if (typeof storeState.isArcSyncFresh === 'function') {
      return Boolean(storeState.isArcSyncFresh(key, freshnessTtlMs));
    }
    if (cache && cache.status === 'checked' && typeof storeState.getSelectedSyncSummary === 'function') {
      return storeState.getSelectedSyncSummary({ editedBodies }).uncheckedCount === 0;
    }
    return false;
  }

  /**
   * @param {any} ctx
   * @returns {Promise<any>}
   */
  async function trySilentGlobalOrCloneSource(ctx) {
    const {
      force, probe, cachedRepo, canonicalArcKey, clonedArcKey, globalFs, workspaceManager,
      arcName, existingStoreCache, missingSelectedBefore, datahubToken, cloneRepo, gitUrl,
      syncEngine, gitRoot, setPhase, settleEmptyRepo, store, checkSeq, extraEntries
    } = ctx;

    if (
      !force &&
      probe.ok &&
      !probe.empty &&
      existingStoreCache &&
      existingStoreCache.status === 'checked' &&
      existingStoreCache.headOid &&
      probe.headOid === existingStoreCache.headOid &&
      missingSelectedBefore.length === 0
    ) {
      let settled = false;
      if (store && canonicalArcKey) {
        store.getState().touchArcHeadFresh(canonicalArcKey, probe.headOid);
        store.getState().abortArcSyncCheck(canonicalArcKey, checkSeq);
        settled = true;
      }
      return { earlyReturn: { skipped: true, result: null, resolvedHeadOid: probe.headOid, checkSeq }, cacheSettled: settled };
    }

    const hasGlobalRepo = Boolean(
      !force &&
      (!probe.ok || !cachedRepo) &&
      canonicalArcKey &&
      clonedArcKey === canonicalArcKey &&
      globalFs &&
      workspaceManager &&
      workspaceManager.hasGitRepo(globalFs, arcName)
    );
    const localGlobalHead = (hasGlobalRepo && workspaceManager)
      ? await workspaceManager.readHeadOid(globalFs, arcName)
      : '';

    if (hasGlobalRepo && (!probe.ok || (localGlobalHead && localGlobalHead === probe.headOid))) {
      const resolvedHeadOid = localGlobalHead || (probe.ok && probe.headOid) || '';
      const preloadedRecords = await syncEngine.readAllRecords(globalFs, gitRoot);
      const useSubset = Boolean(
        probe.ok &&
        existingStoreCache &&
        existingStoreCache.status === 'checked' &&
        existingStoreCache.headOid === resolvedHeadOid &&
        existingStoreCache.hasFullArcInventory &&
        missingSelectedBefore.length > 0
      );
      return {
        checkFs: globalFs,
        preloadedRecords,
        resolvedHeadOid,
        entriesToCheck: useSubset ? missingSelectedBefore.map((/** @type {EntryRef} */ m) => ({ type: m.type, id: m.id })) : extraEntries,
        incrementalSubsetOnly: useSubset
      };
    }

    if (!datahubToken || !workspaceManager) {
      return { earlyReturn: { skipped: true, result: null, resolvedHeadOid: '', checkSeq }, cacheSettled: false };
    }
    setPhase('cloning');
    const checkFs = workspaceManager.createIsolatedVolume();
    const cloneOutcome = await cloneRepo({
      fs: checkFs, gitUrl, dir: arcName, token: datahubToken, silent: true, allowEmptyRepo: true
    });
    if (cloneOutcome && cloneOutcome.empty) {
      return { earlyReturn: settleEmptyRepo(), cacheSettled: Boolean(store && canonicalArcKey) };
    }
    const resolvedHeadOid = (probe.ok && probe.headOid) || (await workspaceManager.readHeadOid(checkFs, arcName)) || '';
    const preloadedRecords = await syncEngine.readAllRecords(checkFs, gitRoot);
    workspaceManager.setCached(canonicalArcKey, {
      arcKey: canonicalArcKey, arcName, gitUrl, vol: checkFs, headOid: resolvedHeadOid,
      records: preloadedRecords.records, invalid: preloadedRecords.invalid, clonedAt: Date.now()
    });
    return { checkFs, preloadedRecords, resolvedHeadOid, entriesToCheck: extraEntries, incrementalSubsetOnly: false };
  }

  /**
   * @param {any} ctx
   * @returns {Promise<any>}
   */
  async function resolveSilentSyncSource(ctx) {
    const {
      workspaceManager, canonicalArcKey, existingStoreCache, force, freshnessTtlMs,
      datahubToken, probeRemoteHead, gitUrl, setPhase, settleEmptyRepo, store,
      missingSelectedBefore, checkSeq, extraEntries
    } = ctx;

    const cachedRepo = (workspaceManager && canonicalArcKey) ? workspaceManager.getCached(canonicalArcKey) : null;
    const headAgeMs = existingStoreCache && existingStoreCache.headCheckedAt
      ? (Date.now() - existingStoreCache.headCheckedAt)
      : Infinity;
    const needHeadProbe = force || !cachedRepo || !existingStoreCache || headAgeMs >= freshnessTtlMs;
    /** @type {{ ok: boolean, empty?: boolean, headOid?: string }} */
    let probe = { ok: false };

    if (needHeadProbe && datahubToken && typeof probeRemoteHead === 'function') {
      setPhase('probing');
      probe = await probeRemoteHead(gitUrl, datahubToken);
    }

    if (probe.ok && probe.empty) {
      return { earlyReturn: settleEmptyRepo(), cacheSettled: Boolean(store && canonicalArcKey) };
    }

    const headMatchesCachedRepo = Boolean(
      !force &&
      cachedRepo &&
      ((!needHeadProbe) || (probe.ok && !probe.empty && cachedRepo.headOid && probe.headOid === cachedRepo.headOid))
    );

    if (headMatchesCachedRepo && cachedRepo) {
      const resolvedHeadOid = (probe.ok && probe.headOid) || cachedRepo.headOid || '';
      if (store && canonicalArcKey && probe.ok) {
        store.getState().touchArcHeadFresh(canonicalArcKey, resolvedHeadOid);
      }
      if (cachedRepo.headOid === 'EMPTY_REPO') {
        return { earlyReturn: settleEmptyRepo(), cacheSettled: Boolean(store && canonicalArcKey) };
      }
      if (existingStoreCache && existingStoreCache.status === 'checked' && missingSelectedBefore.length === 0) {
        let settled = false;
        if (store && canonicalArcKey) {
          store.getState().abortArcSyncCheck(canonicalArcKey, checkSeq);
          settled = true;
        }
        return { earlyReturn: { skipped: true, result: null, resolvedHeadOid, checkSeq }, cacheSettled: settled };
      }
      const useSubset = Boolean(missingSelectedBefore.length > 0 && existingStoreCache && existingStoreCache.hasFullArcInventory);
      return {
        checkFs: cachedRepo.vol,
        preloadedRecords: { records: cachedRepo.records, invalid: cachedRepo.invalid },
        resolvedHeadOid,
        entriesToCheck: useSubset ? missingSelectedBefore.map((/** @type {EntryRef} */ m) => ({ type: m.type, id: m.id })) : extraEntries,
        incrementalSubsetOnly: useSubset
      };
    }

    return trySilentGlobalOrCloneSource({ ...ctx, probe, cachedRepo });
  }

  /**
   * @param {any} ctx
   * @returns {Promise<any>}
   */
  async function resolveExplicitSyncSource(ctx) {
    const { workspaceManager, canonicalArcKey, globalFs, arcName, cloneRepo, gitUrl, datahubToken, onGlobalCloned, setPhase } = ctx;
    setPhase('cloning');
    if (workspaceManager) {
      workspaceManager.evict(canonicalArcKey);
      workspaceManager.cleanDirectory(globalFs, arcName);
    }
    const explicitClone = await cloneRepo({
      fs: globalFs, gitUrl, dir: arcName, token: datahubToken, silent: false, allowEmptyRepo: true
    });
    if (explicitClone && explicitClone.empty) {
      return { checkFs: globalFs, preloadedRecords: { records: /** @type {any[]} */ ([]), invalid: /** @type {any[]} */ ([]) }, resolvedHeadOid: 'EMPTY_REPO' };
    }
    const resolvedHeadOid = workspaceManager ? await workspaceManager.readHeadOid(globalFs, arcName) : '';
    if (typeof onGlobalCloned === 'function') onGlobalCloned();
    return { checkFs: globalFs, preloadedRecords: null, resolvedHeadOid };
  }

  /**
   * Execute a full or silent ARC sync check against remote HEAD + isolated workspace cache.
   * @param {Object} opts
   * @param {boolean} [opts.silent=false]
   * @param {boolean} [opts.force=false]
   * @param {boolean} [opts.onlySelected]
   * @param {boolean} [opts.inlineWorkbench=false]
   * @param {string} opts.canonicalArcKey
   * @param {string} opts.arcName
   * @param {string} opts.gitUrl
   * @param {string} opts.targetPath
   * @param {string} opts.instance
   * @param {string} opts.datahubToken
   * @param {EntryRef[]} opts.extraEntries
   * @param {any} opts.store
   * @param {any} opts.workspaceManager
   * @param {any} opts.syncEngine
   * @param {any} [opts.storeFactory]
   * @param {any} [opts.globalFs]
   * @param {string} [opts.clonedArcKey]
   * @param {() => void} [opts.onGlobalCloned]
   * @param {(gitUrl: string, token: string) => Promise<{ok: boolean, empty?: boolean, headOid?: string}>} opts.probeRemoteHead
   * @param {(cloneArgs: {fs: any, gitUrl: string, dir: string, token: string, silent: boolean, allowEmptyRepo: boolean}) => Promise<{empty?: boolean} | undefined>} opts.cloneRepo
   * @param {(type: string, id: string | number) => Promise<any>} opts.fetchEntry
   * @param {(type: string, entry: any) => string} opts.expectedTargetFor
   * @param {(rawRow: any, id: any) => any} [opts.applyPolicy]
   * @param {number} [opts.freshnessTtlMs=15000]
   * @param {number} [opts.concurrency=4]
   * @returns {Promise<{ skipped?: boolean, result: any, resolvedHeadOid: string, checkSeq: number }>}
   */
  async function runSyncCheck(opts) {
    const {
      silent = false,
      force = false,
      onlySelected,
      inlineWorkbench = false,
      canonicalArcKey,
      arcName,
      gitUrl,
      targetPath,
      instance,
      datahubToken,
      extraEntries = [],
      store,
      workspaceManager,
      syncEngine,
      storeFactory,
      globalFs,
      clonedArcKey = '',
      onGlobalCloned,
      probeRemoteHead,
      cloneRepo,
      fetchEntry,
      expectedTargetFor,
      applyPolicy,
      freshnessTtlMs = DEFAULT_FRESHNESS_TTL_MS,
      concurrency = DEFAULT_CONCURRENCY
    } = opts || {};

    const gitRoot = `${arcName}/`;
    const existingStoreCache = (store && canonicalArcKey)
      ? store.getState().getArcSyncCache(canonicalArcKey)
      : null;
    const missingSelectedBefore = (store && canonicalArcKey && typeof store.getState().getMissingSelectedEntries === 'function')
      ? store.getState().getMissingSelectedEntries(canonicalArcKey)
      : [];

    const checkSeq = (store && canonicalArcKey)
      ? store.getState().beginArcSyncCheck(canonicalArcKey, {
          arcName, gitUrl, targetPath, syncPhase: silent ? 'probing' : 'cloning'
        })
      : 0;

    let cacheSettled = false;

    /** @param {'probing' | 'cloning' | 'diffing'} phase */
    const setPhase = (phase) => {
      if (store && canonicalArcKey && typeof store.getState().setArcSyncPhase === 'function') {
        store.getState().setArcSyncPhase(canonicalArcKey, checkSeq, phase);
      }
    };

    const settleEmptyRepo = () => {
      if (workspaceManager && canonicalArcKey) {
        workspaceManager.setCached(canonicalArcKey, {
          arcKey: canonicalArcKey, arcName, gitUrl, vol: null,
          headOid: 'EMPTY_REPO', records: [], invalid: [], clonedAt: Date.now()
        });
      }
      const emptyRows = buildEmptyRows(extraEntries, storeFactory);
      const checkedEntryKeys = extraEntries.map((e) => makeEntryKey(e.type, e.id, storeFactory));
      if (store && canonicalArcKey) {
        store.getState().setArcSyncCache(canonicalArcKey, {
          checkSeq, arcName, gitUrl, instance, targetPath, headOid: 'EMPTY_REPO',
          rawRows: emptyRows, arcRecords: [], hasFullArcInventory: true,
          coversFullArc: true, checkedEntryKeys, invalid: []
        });
        cacheSettled = true;
      }
      return {
        result: {
          rows: emptyRows, rawRows: emptyRows,
          invalid: /** @type {Array<any>} */ ([]),
          arcRecords: /** @type {Array<any>} */ ([]),
          coversFullArc: true, checkedEntryKeys
        },
        resolvedHeadOid: 'EMPTY_REPO',
        checkSeq
      };
    };

    try {
      const source = silent
        ? await resolveSilentSyncSource({
            workspaceManager, canonicalArcKey, existingStoreCache, force, freshnessTtlMs,
            datahubToken, probeRemoteHead, gitUrl, setPhase, settleEmptyRepo, store,
            missingSelectedBefore, checkSeq, extraEntries, clonedArcKey, globalFs,
            arcName, cloneRepo, syncEngine, gitRoot
          })
        : await resolveExplicitSyncSource({
            workspaceManager, canonicalArcKey, globalFs, arcName, cloneRepo,
            gitUrl, datahubToken, onGlobalCloned, setPhase
          });

      if (source.earlyReturn) {
        if (source.cacheSettled) cacheSettled = true;
        return source.earlyReturn;
      }

      const checkFs = source.checkFs;
      const preloadedRecords = source.preloadedRecords;
      const resolvedHeadOid = source.resolvedHeadOid || '';
      const entriesToCheck = source.entriesToCheck || extraEntries;
      const incrementalSubsetOnly = Boolean(source.incrementalSubsetOnly);

      setPhase('diffing');
      const useOnlySelected = typeof onlySelected === 'boolean'
        ? onlySelected
        : (silent || inlineWorkbench || entriesToCheck.length > 0);

      const result = (silent && entriesToCheck.length === 0)
        ? {
            rows: [],
            invalid: preloadedRecords ? preloadedRecords.invalid : [],
            arcRecords: preloadedRecords
              ? preloadedRecords.records.filter((/** @type {any} */ r) => r && r.source && r.source.instance === syncEngine.instanceBaseUrl(instance))
              : []
          }
        : await syncEngine.collectStatuses({
            fs: checkFs, gitRoot, instance, fetchEntry, extraEntries: entriesToCheck,
            onlySelected: useOnlySelected, preloadedRecords, skipFetchForNew: silent,
            concurrency, expectedTargetFor
          });

      const rawRows = Array.isArray(result.rows) ? result.rows.slice() : [];
      const checkedEntryKeys = entriesToCheck.map((/** @type {EntryRef} */ e) => makeEntryKey(e.type, e.id, storeFactory));
      const coversFullArc = !useOnlySelected && !incrementalSubsetOnly;

      if (store && canonicalArcKey) {
        store.getState().setArcSyncCache(canonicalArcKey, {
          checkSeq, arcName, gitUrl, instance, targetPath, headOid: resolvedHeadOid,
          rawRows, arcRecords: Array.isArray(result.arcRecords) ? result.arcRecords : undefined,
          hasFullArcInventory: true, coversFullArc, checkedEntryKeys,
          invalid: Array.isArray(result.invalid) ? result.invalid : []
        });
        cacheSettled = true;
      }

      result.rawRows = rawRows;
      result.coversFullArc = coversFullArc;
      result.checkedEntryKeys = checkedEntryKeys;
      if (typeof applyPolicy === 'function') {
        result.rows = rawRows.map((/** @type {any} */ row) => (
          row.status === 'other-instance' || row.status === 'error' ||
          row.status === 'deleted' || row.status === 'not-found'
        ) ? row : applyPolicy(row, row.id));
      }

      return { result, resolvedHeadOid, checkSeq };
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      if (store && canonicalArcKey) {
        store.getState().setArcSyncCache(canonicalArcKey, { checkSeq, arcName, gitUrl, error: errMsg });
        cacheSettled = true;
      }
      throw error;
    } finally {
      if (!cacheSettled && store && canonicalArcKey && checkSeq > 0) {
        store.getState().abortArcSyncCheck(canonicalArcKey, checkSeq);
      }
    }
  }

  return {
    DEFAULT_FRESHNESS_TTL_MS,
    DEFAULT_CONCURRENCY,
    buildEmptyRows,
    shouldSkipScheduledCheck,
    runSyncCheck
  };
});
