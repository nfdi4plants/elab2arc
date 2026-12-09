// @ts-check
/**
 * Pure DOM-free ARC Workspace Manager (Phase 1 architectural rework).
 *
 * Eliminates global `window.fs` / `deleteAll()` collisions by giving each ARC
 * its own isolated memfs Volume cache (bounded LRU), per-ARC write leases,
 * safe single-directory cleanup (preserving sibling ARCs), and HEAD OID reads.
 *
 * Strict invariants:
 * - Zero `document.*` / DOM access
 * - Zero credential/token storage
 * - 100% testable in Node without a browser
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcWorkspace = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  /**
   * @typedef {Object} CachedRepoEntry
   * @property {string} arcKey
   * @property {string} arcName
   * @property {string} gitUrl
   * @property {any} vol
   * @property {string} headOid
   * @property {Array<any>} records
   * @property {Array<any>} invalid
   * @property {number} clonedAt
   */

  /**
   * @typedef {Object} WriteLease
   * @property {string} arcKey
   * @property {string} owner
   * @property {number} acquiredAt
   * @property {() => void} release
   */

  /**
   * Normalize an ARC directory path into a clean relative path without trailing slashes.
   * Rejects path-traversal segments (`..`).
   * @param {string} dir
   * @returns {string}
   */
  function normalizeDirName(dir) {
    const clean = String(dir || '').trim().replace(/^\.\/+/, '').replace(/\/+$/, '');
    if (!clean || clean === '.' || clean.split('/').some((seg) => seg === '..')) {
      return '';
    }
    return clean;
  }

  /**
   * Safely check whether `dir/.git` exists in the provided fs implementation.
   * @param {any} fsImpl
   * @param {string} dir
   * @returns {boolean}
   */
  function hasGitRepo(fsImpl, dir) {
    const clean = normalizeDirName(dir);
    if (!fsImpl || !clean || typeof fsImpl.existsSync !== 'function') return false;
    return Boolean(
      fsImpl.existsSync(`./${clean}/.git`) ||
      fsImpl.existsSync(`/${clean}/.git`) ||
      fsImpl.existsSync(`${clean}/.git`)
    );
  }

  /**
   * Recursively remove ONLY the target directory inside `fsImpl` without touching
   * sibling directories or wiping the entire Volume.
   * @param {any} fsImpl
   * @param {string} dir
   * @returns {boolean} true if target was absent or cleanly removed
   */
  function cleanDirectory(fsImpl, dir) {
    const clean = normalizeDirName(dir);
    if (!fsImpl || !clean || typeof fsImpl.existsSync !== 'function') return false;

    const candidates = [`./${clean}`, `/${clean}`, clean];
    let targetPath = '';
    for (const c of candidates) {
      try {
        if (fsImpl.existsSync(c)) {
          targetPath = c;
          break;
        }
      } catch (_) {}
    }
    if (!targetPath) return true;

    // Fast path: recursive rmSync if supported by the fs/memfs implementation
    if (typeof fsImpl.rmSync === 'function') {
      try {
        fsImpl.rmSync(targetPath, { recursive: true });
        if (!fsImpl.existsSync(targetPath)) return true;
      } catch (_) {
        // Fall through to manual recursive unlink/rmdir
      }
    }

    // Fallback recursive removal (works across all memfs 3.x and node:fs versions)
    /** @param {string} current */
    const removeRec = (current) => {
      const stat = typeof fsImpl.lstatSync === 'function'
        ? fsImpl.lstatSync(current)
        : fsImpl.statSync(current);
      if (stat && typeof stat.isDirectory === 'function' && stat.isDirectory()) {
        const entries = fsImpl.readdirSync(current);
        for (const name of entries) {
          removeRec(`${current}/${name}`);
        }
        fsImpl.rmdirSync(current);
      } else {
        fsImpl.unlinkSync(current);
      }
    };

    try {
      removeRec(targetPath);
      return !fsImpl.existsSync(targetPath);
    } catch (_) {
      return false;
    }
  }

  /**
   * Resolve the local HEAD commit SHA inside `fsImpl` at `dir`.
   * Returns '' cleanly when the repo is empty, uninitialized, or lacks HEAD.
   * @param {any} fsImpl
   * @param {string} dir
   * @param {any} [gitImpl]
   * @returns {Promise<string>}
   */
  async function readHeadOid(fsImpl, dir, gitImpl) {
    const g = gitImpl || (typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis).git : null);
    const clean = normalizeDirName(dir);
    if (!fsImpl || !clean || !g || typeof g.resolveRef !== 'function') return '';
    try {
      const oid = await g.resolveRef({ fs: fsImpl, dir: clean, ref: 'HEAD' });
      return oid ? String(oid).trim() : '';
    } catch (_) {
      return '';
    }
  }

  /**
   * Create an isolated ARC Workspace Manager instance.
   * @param {Object} [opts]
   * @param {number} [opts.maxEntries=5]
   * @param {() => any} [opts.createVolume]
   * @param {any} [opts.git]
   */
  function createWorkspaceManager(opts) {
    const options = opts || {};
    const maxEntries = Math.max(1, Number(options.maxEntries) || 5);
    /** @type {Map<string, CachedRepoEntry>} */
    const repoCache = new Map();
    /** @type {Map<string, { owner: string, acquiredAt: number }>} */
    const writeLocks = new Map();

    function createIsolatedVolume() {
      if (typeof options.createVolume === 'function') {
        return options.createVolume();
      }
      const gFS = typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis).FS : null;
      if (gFS && typeof gFS.Volume === 'function' && typeof gFS.Volume.fromJSON === 'function') {
        return gFS.Volume.fromJSON({ '/': null });
      }
      throw new Error('memfs Volume factory is not available');
    }

    /**
     * @param {string} arcKey
     * @returns {CachedRepoEntry | null}
     */
    function getCached(arcKey) {
      const key = String(arcKey || '').trim();
      if (!key || !repoCache.has(key)) return null;
      const entry = repoCache.get(key) || null;
      if (entry) {
        // LRU touch
        repoCache.delete(key);
        repoCache.set(key, entry);
      }
      return entry;
    }

    /**
     * @param {string} arcKey
     * @param {CachedRepoEntry} entry
     */
    function setCached(arcKey, entry) {
      const key = String(arcKey || '').trim();
      if (!key || !entry) return;
      if (repoCache.has(key)) repoCache.delete(key);
      repoCache.set(key, Object.assign({}, entry, {
        arcKey: key,
        clonedAt: entry.clonedAt || Date.now()
      }));
      while (repoCache.size > maxEntries) {
        // Evict the oldest unlocked entry
        let evicted = false;
        for (const candidateKey of repoCache.keys()) {
          if (candidateKey === key) continue;
          if (!writeLocks.has(candidateKey)) {
            repoCache.delete(candidateKey);
            evicted = true;
            break;
          }
        }
        if (!evicted) break;
      }
    }

    /**
     * @param {string} arcKey
     */
    function evict(arcKey) {
      if (arcKey === '*') {
        for (const k of Array.from(repoCache.keys())) {
          if (!writeLocks.has(k)) repoCache.delete(k);
        }
        return;
      }
      const key = String(arcKey || '').trim();
      if (key) repoCache.delete(key);
    }

    /**
     * @param {string} arcKey
     * @returns {boolean}
     */
    function has(arcKey) {
      const key = String(arcKey || '').trim();
      return Boolean(key && repoCache.has(key));
    }

    /**
     * @returns {string[]}
     */
    function listKeys() {
      return Array.from(repoCache.keys());
    }

    /**
     * @returns {number}
     */
    function size() {
      return repoCache.size;
    }

    /**
     * Acquire an exclusive write lease for `arcKey`.
     * @param {string} arcKey
     * @param {string} [owner='anonymous']
     * @returns {WriteLease}
     */
    function acquireWriteLock(arcKey, owner) {
      const key = String(arcKey || '').trim();
      const label = String(owner || 'anonymous');
      if (!key) {
        return { arcKey: '', owner: label, acquiredAt: Date.now(), release() {} };
      }
      const current = writeLocks.get(key);
      if (current) {
        const err = /** @type {Error & { code?: string, lockOwner?: string }} */ (
          new Error(`ARC workspace "${key}" is currently locked by "${current.owner}"`)
        );
        err.code = 'WORKSPACE_LOCKED';
        err.lockOwner = current.owner;
        throw err;
      }
      const acquiredAt = Date.now();
      writeLocks.set(key, { owner: label, acquiredAt });
      let released = false;
      return {
        arcKey: key,
        owner: label,
        acquiredAt,
        release() {
          if (released) return;
          released = true;
          const active = writeLocks.get(key);
          if (active && active.acquiredAt === acquiredAt && active.owner === label) {
            writeLocks.delete(key);
          }
        }
      };
    }

    /**
     * Execute `fn` under an exclusive write lock for `arcKey`, always releasing in `finally`.
     * @template T
     * @param {string} arcKey
     * @param {string} owner
     * @param {(lease: WriteLease) => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async function withWriteLock(arcKey, owner, fn) {
      const lease = acquireWriteLock(arcKey, owner);
      try {
        return await fn(lease);
      } finally {
        lease.release();
      }
    }

    /**
     * @param {string} arcKey
     * @returns {boolean}
     */
    function isWriteLocked(arcKey) {
      const key = String(arcKey || '').trim();
      return Boolean(key && writeLocks.has(key));
    }

    /**
     * @param {string} arcKey
     * @returns {string}
     */
    function getWriteLockOwner(arcKey) {
      const key = String(arcKey || '').trim();
      const lock = key ? writeLocks.get(key) : null;
      return lock ? lock.owner : '';
    }

    return {
      createIsolatedVolume,
      getCached,
      setCached,
      evict,
      has,
      listKeys,
      size,
      acquireWriteLock,
      withWriteLock,
      isWriteLocked,
      getWriteLockOwner,
      cleanDirectory,
      hasGitRepo,
      normalizeDirName,
      /**
       * @param {any} fsImpl
       * @param {string} dir
       * @param {any} [gitImpl]
       */
      readHeadOid: (fsImpl, dir, gitImpl) => readHeadOid(fsImpl, dir, gitImpl || options.git)
    };
  }

  const defaultManager = createWorkspaceManager();

  return {
    createWorkspaceManager,
    defaultManager,
    cleanDirectory,
    hasGitRepo,
    normalizeDirName,
    readHeadOid
  };
});
