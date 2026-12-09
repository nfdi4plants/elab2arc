// @ts-check
/**
 * Pure DOM-free Git & DataHUB Service (Phase 1 architectural rework).
 *
 * Owns remote HEAD SHA probing, local-vs-remote HEAD verification, and
 * resilient shallow cloning (`main` -> `master`, network-only proxy fallback,
 * and verified 0-commit empty ARC initialization).
 *
 * Strict invariants:
 * - Zero `document.*` / `localStorage` access
 * - Never embeds credentials in URLs or logs
 * - 100% unit-testable in Node against mock HTTP / git servers
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcGitService = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  /**
   * @typedef {Object} HeadProbeResult
   * @property {boolean} ok
   * @property {boolean} [empty]
   * @property {string} [headOid]
   */

  /**
   * @typedef {Object} CloneResult
   * @property {boolean} empty
   * @property {'main' | 'master'} branch
   * @property {boolean} [initialized]
   * @property {string} [via]
   * @property {any} [gitFs]
   */

  /**
   * Create a fresh per-clone filesystem handle wrapping the same underlying memfs Volume.
   * Bypasses `isomorphic-git` 1.0.0-beta.36's `GitIndexManager` stale-cache bug where
   * deleting & re-cloning the same `dir` on the same `fs` leaves `lstat(index) === null`,
   * causing `isIndexStale()` to return `false` and skip checking out all working-tree files.
   * @param {any} fsImpl
   * @returns {any}
   */
  function createFreshGitFsHandle(fsImpl) {
    if (!fsImpl || typeof fsImpl !== 'object') return fsImpl;
    if (fsImpl.promises && typeof fsImpl.promises === 'object') {
      return { promises: fsImpl.promises };
    }
    return fsImpl;
  }

  /**
   * Extract `owner/repo` (or GitLab group/subgroup/repo) path from an HTTP(S) git URL.
   * @param {string} gitUrl
   * @returns {string}
   */
  function extractRepoPathFromGitUrl(gitUrl) {
    try {
      const u = new URL(String(gitUrl || '').trim());
      return u.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    } catch (_) {
      return '';
    }
  }

  /**
   * Extract clean repository basename (without `.git`).
   * @param {string} gitUrl
   * @returns {string}
   */
  function extractRepoName(gitUrl) {
    const repoPath = extractRepoPathFromGitUrl(gitUrl);
    if (!repoPath) return '';
    const parts = repoPath.split('/').filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : '';
  }

  /**
   * Detect whether a git clone error indicates an empty repository or missing branch ref.
   * @param {any} error
   * @returns {boolean}
   */
  function isEmptyRepoError(error) {
    const msg = String((error && error.message) || error || '');
    return /empty|Could not find (?:main|master)|NotFoundError|no refs/i.test(msg);
  }

  /**
   * Detect whether an error indicates a network, fetch, CORS, or proxy parse failure
   * (where falling back to a proxy / backup proxy makes sense).
   * @param {any} error
   * @returns {boolean}
   */
  function isNetworkOrCorsError(error) {
    const name = String((error && error.name) || '');
    const msg = String((error && error.message) || error || '');
    return name === 'ParseError' || /fetch|network|CORS|Expected|ParseError/i.test(msg);
  }

  /**
   * Detect HTTP 401 unauthorized clone errors.
   * @param {any} error
   * @returns {boolean}
   */
  function isUnauthorizedError(error) {
    const msg = String((error && error.message) || error || '');
    return msg.includes('401');
  }

  /**
   * Lightweight remote HEAD commit SHA probe (1 tiny JSON GET vs full Git clone).
   * Detects empty 0-commit repos on both GitLab and GitHub and returns HEAD SHA otherwise.
   * @param {Object} opts
   * @param {string} opts.gitUrl
   * @param {string} opts.accessToken
   * @param {string} opts.apiBase
   * @param {boolean} [opts.isGitHub=false]
   * @param {(url: string, init?: RequestInit) => Promise<Response>} opts.fetchFn
   * @returns {Promise<HeadProbeResult>}
   */
  async function probeRemoteArcHead(opts) {
    const { gitUrl, accessToken, apiBase, isGitHub = false, fetchFn } = opts || {};
    const repoPath = extractRepoPathFromGitUrl(gitUrl);
    const cleanApi = String(apiBase || '').replace(/\/+$/, '');
    if (!repoPath || !accessToken || !cleanApi || typeof fetchFn !== 'function') {
      return { ok: false };
    }
    try {
      const commitsUrl = isGitHub
        ? `${cleanApi}/repos/${repoPath}/commits?per_page=1`
        : `${cleanApi}/projects/${encodeURIComponent(repoPath)}/repository/commits?per_page=1`;
      const resp = await fetchFn(commitsUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      if (isGitHub && resp.status === 409) {
        return { ok: true, empty: true, headOid: 'EMPTY_REPO' };
      }

      if (resp.status === 404 && !isGitHub) {
        try {
          const projResp = await fetchFn(`${cleanApi}/projects/${encodeURIComponent(repoPath)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` }
          });
          if (projResp.ok) {
            const proj = await projResp.json();
            if (proj && proj.empty_repo) {
              return { ok: true, empty: true, headOid: 'EMPTY_REPO' };
            }
          }
        } catch (_) {}
        return { ok: false };
      }

      if (!resp.ok) return { ok: false };
      const data = await resp.json();
      if (!Array.isArray(data) || data.length === 0) {
        return { ok: true, empty: true, headOid: 'EMPTY_REPO' };
      }
      const sha = String(isGitHub ? (data[0] && data[0].sha) || '' : (data[0] && data[0].id) || '').trim();
      if (!sha) return { ok: false };
      return { ok: true, empty: false, headOid: sha };
    } catch (_) {
      return { ok: false };
    }
  }

  /**
   * Check whether a locally cloned ARC in `fs` matches the remote repository's HEAD SHA.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.git
   * @param {string} opts.dir
   * @param {string} opts.gitUrl
   * @param {string} opts.accessToken
   * @param {string} opts.apiBase
   * @param {boolean} [opts.isGitHub=false]
   * @param {(url: string, init?: RequestInit) => Promise<Response>} opts.fetchFn
   * @returns {Promise<{ probe: HeadProbeResult, localHead: string, matches: boolean, behind: boolean, empty: boolean }>}
   */
  async function verifyLocalMatchesRemoteHead(opts) {
    const { fs, git, dir, gitUrl, accessToken, apiBase, isGitHub = false, fetchFn } = opts || {};
    let localHead = '';
    const cleanDir = String(dir || '').trim().replace(/^\.\/+/, '').replace(/\/+$/, '');
    if (fs && cleanDir && git && typeof git.resolveRef === 'function') {
      try {
        const oid = await git.resolveRef({ fs, dir: cleanDir, ref: 'HEAD' });
        localHead = oid ? String(oid).trim() : '';
      } catch (_) {
        localHead = '';
      }
    }
    const probe = accessToken
      ? await probeRemoteArcHead({ gitUrl, accessToken, apiBase, isGitHub, fetchFn })
      : { ok: false };
    const empty = Boolean(probe.ok && probe.empty);
    const matches = Boolean(probe.ok && !probe.empty && localHead && probe.headOid === localHead);
    const behind = Boolean(probe.ok && !probe.empty && localHead && probe.headOid !== localHead);
    return { probe, localHead, matches, behind, empty };
  }

  /**
   * Resilient shallow repository clone (`main` -> `master`, network-only proxy fallback,
   * and verified 0-commit empty ARC handling).
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.git
   * @param {any} opts.http
   * @param {string} opts.gitUrl
   * @param {string} opts.dir
   * @param {string} opts.accessToken
   * @param {string | undefined} [opts.initialProxy]
   * @param {boolean} [opts.useProxy=true]
   * @param {() => string | undefined} [opts.getProxy]
   * @param {() => boolean} [opts.switchToBackupProxy]
   * @param {(mode: 'direct' | 'proxy') => void} [opts.onProxyResolved]
   * @param {() => void} [opts.onUnauthorized]
   * @param {() => void} [opts.onReset401]
   * @param {(event: any) => void} [opts.onProgress]
   * @param {(message: string, progress?: number, links?: Array<{label: string, url: string}>) => void} [opts.onInfo]
   * @param {boolean} [opts.allowEmptyRepo=false]
   * @param {boolean} [opts.silent=false]
   * @param {boolean} [opts.isGitHub=false]
   * @param {string} [opts.apiBase]
   * @param {(url: string, init?: RequestInit) => Promise<Response>} [opts.fetchFn]
   * @returns {Promise<CloneResult>}
   */
  async function cloneRepository(opts) {
    const {
      fs,
      git,
      http,
      gitUrl,
      dir,
      accessToken,
      initialProxy,
      useProxy = true,
      getProxy,
      switchToBackupProxy,
      onProxyResolved,
      onUnauthorized,
      onReset401,
      onProgress,
      onInfo,
      allowEmptyRepo = false,
      silent = false,
      isGitHub = false,
      apiBase = '',
      fetchFn
    } = opts || {};

    const repoName = extractRepoName(gitUrl) || String(dir || '');
    const arcWebUrl = String(gitUrl || '').replace(/\.git$/i, '');

    /** @param {string} msg */
    const emitInfo = (msg) => {
      if (!silent && typeof onInfo === 'function') {
        onInfo(msg, 1, arcWebUrl ? [{ label: '🔗 View ARC', url: arcWebUrl }] : undefined);
      }
    };

    const cloneFs = createFreshGitFsHandle(fs);

    /**
     * @param {string | undefined} proxy
     * @param {'main' | 'master'} branch
     */
    const runClone = (proxy, branch) => git.clone({
      fs: cloneFs,
      http,
      dir,
      corsProxy: proxy,
      url: gitUrl,
      ref: branch,
      singleBranch: true,
      depth: 1,
      noCheckout: false,
      onAuth: () => ({ username: 'oauth2', password: accessToken }),
      onProgress: silent ? undefined : onProgress
    });

    const resolveProxy = () => (typeof getProxy === 'function' ? getProxy() : initialProxy);

    try {
      await runClone(initialProxy, 'main');
      if (typeof onProxyResolved === 'function') {
        onProxyResolved(initialProxy ? 'proxy' : 'direct');
      }
      if (typeof onReset401 === 'function') onReset401();
      emitInfo(`✓ Clone complete: ${repoName} (main branch${initialProxy ? '' : ', direct'})`);
      return { empty: false, branch: 'main', via: initialProxy ? 'proxy' : 'direct', gitFs: cloneFs };
    } catch (error) {
      if (isUnauthorizedError(error)) {
        if (!silent && typeof onUnauthorized === 'function') onUnauthorized();
        throw new Error('DataHub token expired - please refresh your token');
      }

      const networkErr = isNetworkOrCorsError(error);
      let workingProxy = initialProxy;

      // Custom DataHub direct -> proxy fallback on real network/CORS failure
      if (!useProxy && networkErr) {
        if (typeof onProxyResolved === 'function') onProxyResolved('proxy');
        workingProxy = resolveProxy();
        try {
          await runClone(workingProxy, 'main');
          emitInfo(`✓ Clone complete: ${repoName} (main branch via proxy)`);
          return { empty: false, branch: 'main', via: 'proxy', gitFs: cloneFs };
        } catch (_) {
          // Fall through to master attempt
        }
      }

      // Backup proxy fallback ONLY on real network/CORS failure
      if (networkErr && typeof switchToBackupProxy === 'function' && switchToBackupProxy()) {
        workingProxy = resolveProxy();
        try {
          await runClone(workingProxy, 'main');
          emitInfo(`✓ Clone complete: ${repoName} (main branch via backup proxy)`);
          return { empty: false, branch: 'main', via: 'backup-proxy', gitFs: cloneFs };
        } catch (_) {
          // Fall through to master attempt
        }
      }

      // Try legacy `master` branch using the currently working proxy (or direct if direct worked)
      const masterProxy = (!useProxy && !networkErr) ? undefined : (workingProxy || resolveProxy());
      try {
        await runClone(masterProxy, 'master');
        emitInfo(`✓ Clone complete: ${repoName} (master branch)`);
        return { empty: false, branch: 'master', via: masterProxy ? 'proxy' : 'direct', gitFs: cloneFs };
      } catch (masterError) {
        const looksEmpty = isEmptyRepoError(masterError) || isEmptyRepoError(error);
        if (looksEmpty) {
          if (allowEmptyRepo) {
            return { empty: true, branch: 'main', via: 'empty', gitFs: cloneFs };
          }
          // Verify via REST API before initializing an empty local git repository
          if (!silent && accessToken && apiBase && typeof fetchFn === 'function') {
            const emptyProbe = await probeRemoteArcHead({
              gitUrl,
              accessToken,
              apiBase,
              isGitHub,
              fetchFn
            });
            if (emptyProbe.ok && emptyProbe.empty) {
              await git.init({ fs: cloneFs, dir, defaultBranch: 'main' });
              await git.addRemote({ fs: cloneFs, dir, remote: 'origin', url: gitUrl });
              emitInfo(`✓ Initialized empty ARC repository: ${repoName} (main branch)`);
              return { empty: true, branch: 'main', initialized: true, via: 'empty-init', gitFs: cloneFs };
            }
          }
        }

        const masterNetErr = isNetworkOrCorsError(masterError) || networkErr;
        if (masterNetErr && typeof switchToBackupProxy === 'function' && switchToBackupProxy()) {
          await runClone(resolveProxy(), 'master');
          emitInfo(`✓ Clone complete: ${repoName} (master branch via backup proxy)`);
          return { empty: false, branch: 'master', via: 'backup-proxy', gitFs: cloneFs };
        }

        throw masterError;
      }
    }
  }

  return {
    createFreshGitFsHandle,
    extractRepoPathFromGitUrl,
    extractRepoName,
    isEmptyRepoError,
    isNetworkOrCorsError,
    isUnauthorizedError,
    probeRemoteArcHead,
    verifyLocalMatchesRemoteHead,
    cloneRepository
  };
});
