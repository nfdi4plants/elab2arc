// @ts-check
/**
 * Pure DOM-free Conversion Batch Runner (Phase 2 architectural rework).
 *
 * Encapsulates batch conversion lifecycle orchestration:
 * - Exclusive per-ARC workspace write locking (`Elab2ArcWorkspace.withWriteLock`)
 * - Explicit Conversion Job FSM transitions (`cloning` -> `converting` -> `pushing` -> `completed` | `aborted` | `failed`)
 * - AbortController cancellation & structured abort detection
 * - Deterministic completion summaries & post-push sync cache reconciliation
 *
 * Strict invariants:
 * - Zero `document.*` / `localStorage` access
 * - Zero credential storage
 * - 100% Node-testable without a browser
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcConversionRunner = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  /**
   * Create a structured user-initiated abort Error.
   * @param {string} [reason='Stopped by user']
   * @returns {Error & { isUserAbort: boolean, code: string }}
   */
  function createUserAbortError(reason) {
    const err = /** @type {Error & { isUserAbort: boolean, code: string }} */ (
      new Error(String(reason || 'Stopped by user'))
    );
    err.name = 'AbortError';
    err.isUserAbort = true;
    err.code = 'USER_ABORT';
    return err;
  }

  /**
   * Detect whether an error represents user-initiated cancellation.
   * @param {any} error
   * @returns {boolean}
   */
  function isUserAbortError(error) {
    return Boolean(
      error && (
        error.isUserAbort === true ||
        error.code === 'USER_ABORT' ||
        error.name === 'AbortError'
      )
    );
  }

  /**
   * Format a crisp human-readable completion message for any conversion outcome.
   * @param {Object} [counts]
   * @param {number} [counts.convertedCount=0]
   * @param {number} [counts.skippedCount=0]
   * @param {number} [counts.failedCount=0]
   * @param {number} [counts.totalEntries=0]
   * @returns {string}
   */
  function formatCompletionMessage(counts) {
    const {
      convertedCount = 0,
      skippedCount = 0,
      failedCount = 0,
      totalEntries = 0
    } = counts || {};
    /** @param {number} n */
    const entryWord = (n) => (n === 1 ? 'entry' : 'entries');
    if (convertedCount === 0 && skippedCount > 0 && failedCount === 0) {
      return `Done. 0 entries converted, ${skippedCount} unchanged ${entryWord(skippedCount)} skipped.`;
    }
    if (convertedCount > 0 && skippedCount > 0 && failedCount === 0) {
      return `Done. ${convertedCount} ${entryWord(convertedCount)} converted, ${skippedCount} unchanged ${entryWord(skippedCount)} skipped.`;
    }
    if (failedCount > 0) {
      return `Done with warnings. ${convertedCount} converted, ${skippedCount} unchanged skipped, ${failedCount} failed.`;
    }
    if (totalEntries === 0) {
      return 'Done. 0 entries converted.';
    }
    return `Done. ${convertedCount} ${entryWord(convertedCount)} converted.`;
  }

  /**
   * Build the structured batch conversion summary payload.
   * @param {Object} opts
   * @param {string} opts.arcName
   * @param {string[]} opts.requestedEntries
   * @param {string[]} opts.convertedEntries
   * @param {string[]} opts.skippedUnchanged
   * @param {Array<any>} [opts.agentReports]
   */
  function buildBatchSummary(opts) {
    const {
      arcName = '',
      requestedEntries = [],
      convertedEntries = [],
      skippedUnchanged = [],
      agentReports = []
    } = opts || {};
    const failed = requestedEntries.filter(
      (e) => !convertedEntries.includes(e) && !skippedUnchanged.includes(e)
    );
    const message = formatCompletionMessage({
      convertedCount: convertedEntries.length,
      skippedCount: skippedUnchanged.length,
      failedCount: failed.length,
      totalEntries: requestedEntries.length
    });
    return {
      arcName,
      converted: convertedEntries.slice(),
      skippedUnchanged: skippedUnchanged.slice(),
      failed,
      message,
      ...(Array.isArray(agentReports) && agentReports.length ? { agentReports: agentReports.slice() } : {})
    };
  }

  /**
   * Reconcile the private workspace cache and unified Zustand sync cache right after
   * a batch conversion finishes pushing commits to the remote ARC.
   * @param {Object} opts
   * @param {any} opts.store
   * @param {any} opts.workspaceManager
   * @param {string} opts.arcKey
   * @param {string} opts.arcName
   * @param {any} opts.fs
   * @param {any} [opts.git]
   * @param {Array<any>} opts.convertedSyncRecords
   * @param {number} opts.convertedCount
   * @returns {Promise<{ pushedHeadOid: string, recorded: boolean, invalidated: boolean }>}
   */
  async function reconcilePostPushCache(opts) {
    const {
      store,
      workspaceManager,
      arcKey,
      arcName,
      fs,
      git,
      convertedSyncRecords = [],
      convertedCount = 0
    } = opts || {};
    if (!arcKey) return { pushedHeadOid: '', recorded: false, invalidated: false };

    if (workspaceManager && typeof workspaceManager.evict === 'function') {
      workspaceManager.evict(arcKey);
    }

    let pushedHeadOid = '';
    if (workspaceManager && typeof workspaceManager.readHeadOid === 'function') {
      pushedHeadOid = await workspaceManager.readHeadOid(fs, arcName, git);
    }

    if (store && typeof store.getState === 'function') {
      const st = store.getState();
      if (convertedSyncRecords.length > 0 && convertedSyncRecords.length === convertedCount) {
        st.recordConvertedEntries(arcKey, convertedSyncRecords, { headOid: pushedHeadOid });
        return { pushedHeadOid, recorded: true, invalidated: false };
      }
      if (convertedCount > 0) {
        st.invalidateArcSyncCache(arcKey);
        return { pushedHeadOid, recorded: false, invalidated: true };
      }
    }
    return { pushedHeadOid, recorded: false, invalidated: false };
  }

  /**
   * Run a conversion batch under a managed FSM + AbortController + exclusive workspace lock.
   * Guarantees the store FSM reaches a terminal state (`completed` | `aborted` | `failed`)
   * and the workspace lock is always released.
   * @template T
   * @param {Object} opts
   * @param {any} [opts.store]
   * @param {any} [opts.workspaceManager]
   * @param {string} [opts.arcKey]
   * @param {string} [opts.arcName]
   * @param {number} [opts.totalEntries=0]
   * @param {'cloning' | 'converting' | 'pushing'} [opts.initialPhase='converting']
   * @param {(ctx: {
   *   controller: AbortController | null,
   *   signal: AbortSignal | null,
   *   isAborted: () => boolean,
   *   abort: (reason?: string) => void,
   *   assertNotAborted: () => void,
   *   setPhase: (phase: 'cloning' | 'converting' | 'pushing') => void,
   *   updateProgress: (patch: { completedEntries?: number, convertedCount?: number, skippedCount?: number, failedCount?: number, currentEntryLabel?: string, totalEntries?: number }) => void
   * }) => Promise<T>} opts.execute
   * @returns {Promise<{ ok: boolean, phase: 'completed' | 'aborted' | 'failed', value?: T, error?: any }>}
   */
  async function runConversionLifecycle(opts) {
    const {
      store,
      workspaceManager,
      arcKey = '',
      arcName = '',
      totalEntries = 0,
      initialPhase = 'converting',
      execute
    } = opts || {};

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const signal = controller ? controller.signal : null;
    let aborted = false;
    let abortReason = '';
    const counts = {
      completedEntries: 0,
      convertedCount: 0,
      skippedCount: 0,
      failedCount: 0
    };

    const st = () => (store && typeof store.getState === 'function' ? store.getState() : null);

    const ctx = {
      controller,
      signal,
      isAborted: () => Boolean(aborted || (signal && signal.aborted)),
      /** @param {string} [reason] */
      abort(reason) {
        aborted = true;
        abortReason = String(reason || 'Stopped by user');
        if (controller && !controller.signal.aborted) {
          controller.abort(abortReason);
        }
      },
      assertNotAborted() {
        if (aborted || (signal && signal.aborted)) {
          throw createUserAbortError(abortReason || 'Stopped by user');
        }
      },
      /** @param {'cloning' | 'converting' | 'pushing'} phase */
      setPhase(phase) {
        const s = st();
        if (s && typeof s.updateConversionJob === 'function') {
          s.updateConversionJob({ phase });
        }
      },
      /** @param {{ completedEntries?: number, convertedCount?: number, skippedCount?: number, failedCount?: number, currentEntryLabel?: string, totalEntries?: number }} patch */
      updateProgress(patch) {
        const p = patch || {};
        if (p.completedEntries !== undefined) counts.completedEntries = p.completedEntries;
        if (p.convertedCount !== undefined) counts.convertedCount = p.convertedCount;
        if (p.skippedCount !== undefined) counts.skippedCount = p.skippedCount;
        if (p.failedCount !== undefined) counts.failedCount = p.failedCount;
        const s = st();
        if (s && typeof s.updateConversionJob === 'function') {
          s.updateConversionJob(p);
        }
      }
    };

    const runBody = async () => {
      const sStart = st();
      if (sStart && typeof sStart.beginConversionJob === 'function') {
        sStart.beginConversionJob({ arcKey, arcName, totalEntries, phase: initialPhase });
      } else if (sStart && typeof sStart.setConversionActive === 'function') {
        sStart.setConversionActive(true);
      }

      try {
        const value = await execute(ctx);
        const sDone = st();
        if (sDone && typeof sDone.finishConversionJob === 'function') {
          sDone.finishConversionJob({
            phase: 'completed',
            ...counts
          });
        } else if (sDone && typeof sDone.setConversionActive === 'function') {
          sDone.setConversionActive(false);
        }
        return { ok: true, phase: /** @type {'completed'} */ ('completed'), value };
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        const wasAbort = isUserAbortError(error) || ctx.isAborted();
        const terminalPhase = /** @type {'aborted' | 'failed'} */ (wasAbort ? 'aborted' : 'failed');
        const sEnd = st();
        if (sEnd && typeof sEnd.finishConversionJob === 'function') {
          sEnd.finishConversionJob({
            phase: terminalPhase,
            ...counts,
            error: wasAbort ? null : errMsg,
            abortReason: wasAbort ? (abortReason || errMsg || 'Stopped by user') : ''
          });
        } else if (sEnd && typeof sEnd.setConversionActive === 'function') {
          sEnd.setConversionActive(false);
        }
        return { ok: false, phase: terminalPhase, error };
      }
    };

    if (workspaceManager && arcKey && typeof workspaceManager.withWriteLock === 'function') {
      return workspaceManager.withWriteLock(arcKey, 'conversion', runBody);
    }
    return runBody();
  }

  return {
    createUserAbortError,
    isUserAbortError,
    formatCompletionMessage,
    buildBatchSummary,
    reconcilePostPushCache,
    runConversionLifecycle
  };
});
