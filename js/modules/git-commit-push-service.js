// @ts-check
/**
 * Pure DOM-free Git Staging, Commit, Safe-Push & ZIP Archive Service (Phase 2b).
 *
 * Centralizes:
 * - `stageAllChanges` (statusMatrix sweep, Git LFS routing with safe plain-git fallback)
 * - `buildSourceAwareCommitMessage` (structured commit messages + git trailers)
 * - `commitAndPush` (commit + safePushWithoutForce, direct->proxy fallback, 401/403/master handling)
 * - `buildZipArchive` (pure JSZip ARC exporter excluding `.git` & `.DS_Store`)
 * - `formatBytes` & `getRepoName`
 *
 * Strict invariants:
 * - Zero `document.*` / `localStorage` access
 * - Never force-pushes
 * - Never logs or persists credentials
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcGitCommitPush = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  /**
   * Format byte count to human-readable string (e.g. "2.4 MB").
   * @param {number} bytes
   * @returns {string}
   */
  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(Math.abs(n)) / Math.log(k)));
    return Math.round((n / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
  }

  /**
   * Extract display `owner/repo` from an HTTP(S) git URL.
   * @param {string} url
   * @returns {string}
   */
  function getRepoName(url) {
    try {
      const cleanUrl = String(url || '').replace(/^https?:\/\//, '').replace(/\.git$/, '');
      const parts = cleanUrl.split('/').filter(Boolean);
      if (parts.length >= 2) {
        return parts.slice(-2).join('/');
      }
      return cleanUrl;
    } catch (_) {
      return String(url || '');
    }
  }

  /**
   * Stage all additions, modifications, and deletions in `gitRoot`, routing `dataset/`
   * files through Git LFS when `lfsCtx` + `lfsService` are provided and falling back
   * cleanly to plain `git.add` if LFS upload fails.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.git
   * @param {string} opts.gitRoot
   * @param {{ url: string, auth: string, corsProxy?: string } | null} [opts.lfsCtx]
   * @param {any} [opts.lfsService]
   * @param {(msg: string) => void} [opts.onWarning]
   * @returns {Promise<{ added: string[], deleted: string[], lfsFallbackFiles: Array<{ filepath: string, error: string }> }>}
   */
  async function stageAllChanges(opts) {
    const { fs, git, gitRoot, lfsCtx = null, lfsService = null, onWarning } = opts || {};
    console.log('[Git Add All] Analyzing file changes...');

    const statusMatrix = await git.statusMatrix({
      fs,
      dir: gitRoot,
      filter: (/** @type {string} */ f) => !f.startsWith('.git/')
    });

    /** @type {string[]} */
    const stagedFiles = [];
    /** @type {string[]} */
    const deletedFiles = [];
    /** @type {Array<{ filepath: string, error: string }>} */
    const lfsFallbackFiles = [];

    for (const [filepath, HEAD, WORKDIR, STAGE] of statusMatrix) {
      if (HEAD === WORKDIR && WORKDIR === STAGE) continue;

      if (HEAD === 1 && WORKDIR === 0) {
        try {
          await git.remove({ fs, dir: gitRoot, filepath });
          deletedFiles.push(filepath);
          console.log(`[Git Add All] Removed: ${filepath}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[Git Add All] Could not remove ${filepath}:`, msg);
        }
      } else if (WORKDIR === 2 || (HEAD === 0 && WORKDIR === 1)) {
        const viaLFS = Boolean(lfsCtx && lfsService && lfsService.isInDatasetDirectory(filepath));
        try {
          if (viaLFS && lfsCtx) {
            await lfsService.addFileWithLFS(fs, git, gitRoot, filepath, lfsCtx.url, lfsCtx.auth, lfsCtx.corsProxy);
          } else {
            await git.add({ fs, dir: gitRoot, filepath });
          }
          stagedFiles.push(filepath);
          console.log(`[Git Add All] Added: ${filepath}`);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          console.warn(`[Git Add All] Could not add ${filepath}:`, errMsg);
          if (viaLFS) {
            try {
              await git.add({ fs, dir: gitRoot, filepath });
              stagedFiles.push(filepath);
              lfsFallbackFiles.push({ filepath, error: errMsg });
              console.log(`[Git Add All] Added ${filepath} without LFS (fallback after LFS failure)`);
            } catch (fallbackError) {
              const fbMsg = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
              console.warn(`[Git Add All] Could not add ${filepath} without LFS either:`, fbMsg);
            }
          }
        }
      }
    }

    if (lfsFallbackFiles.length > 0 && typeof onWarning === 'function') {
      const names = lfsFallbackFiles.map((f) => `"${f.filepath}"`).join(', ');
      const reasons = Array.from(new Set(lfsFallbackFiles.map((f) => f.error).filter(Boolean))).join('; ');
      const one = lfsFallbackFiles.length === 1;
      onWarning(
        `${names} ${one ? 'was' : 'were'} committed without Git LFS (LFS upload failed${reasons ? ': ' + reasons : ''}). ` +
        `${one ? "It's a regular file in the repo, not an LFS pointer." : "They're regular files in the repo, not LFS pointers."}`
      );
    }

    console.log(`[Git Add All] Staged ${stagedFiles.length} file(s), removed ${deletedFiles.length} file(s)`);
    return { added: stagedFiles, deleted: deletedFiles, lfsFallbackFiles };
  }

  /**
   * Build a conventional, source-aware commit message for eLabFTW, .eln, Kadi4Mat,
   * README updates, or initial ARC setup.
   * @param {Object} opts
   * @param {string | number} [opts.elabid]
   * @param {string} [opts.experimentTitle]
   * @param {string} [opts.assayId]
   * @param {boolean} [opts.isStudy]
   * @param {number} [opts.fileCount]
   * @param {string} [opts.targetPath]
   * @param {string} [opts.protocolFilename]
   * @param {string} [opts.fullname]
   * @param {string} [opts.teamName]
   * @param {string} [opts.sourceInstance]
   * @param {string} [opts.entryType]
   * @param {string} [opts.versionStr]
   * @param {string} [opts.timestamp]
   * @param {string} [opts.convertedBy]
   * @returns {string}
   */
  function buildSourceAwareCommitMessage(opts) {
    const {
      elabid, experimentTitle, assayId, isStudy, fileCount = 0, targetPath = '',
      protocolFilename = '', fullname = '', teamName = '', sourceInstance = '', entryType = '',
      versionStr = '', timestamp = '', convertedBy = 'unknown'
    } = opts || {};

    const commitType = isStudy ? 'study' : 'assay';
    const title = String(experimentTitle || assayId || 'Untitled').trim();
    const src = String(sourceInstance || '').trim();
    const et = String(entryType || '').toLowerCase();

    if (title === 'Initial ARC setup') {
      return `chore: Initialize ARC structure

Created investigation file: ${protocolFilename}
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
    }
    if (elabid === 'N/A' && title.toLowerCase().includes('readme')) {
      return `docs: ${title}

Updated README files for the ARC repository.
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
    }

    const isEln = et === 'eln' || /^alt-input:eln:/i.test(src) || /\.eln\b/i.test(src);
    const isKadi = et === 'kadi4mat' || /^alt-input:kadi4mat:/i.test(src) || /kadi4mat|kadi\./i.test(src);
    const isLocalFile = !isEln && !isKadi && (et === 'local-file' || et === 'vault' || et === 'single-file' || et === 'elabftw-zip' || /^alt-input:/i.test(src));

    if (isEln || isKadi || isLocalFile) {
      const subject = isEln
        ? `feat: Import .eln archive: ${title}`
        : isKadi
          ? `feat: Import Kadi4Mat record: ${title}`
          : `feat: Import local file: ${title}`;
      const cleanSource = src
        .replace(/^alt-input:(?:eln|kadi4mat|single-file|vault|elabftw-zip):/i, '')
        .replace(/^alt-input:/i, '') || (isEln ? '.eln archive' : isKadi ? 'Kadi4Mat' : 'local file');
      return `${subject}

Entry: ${title}
Target: ${assayId}
Type: ${isStudy ? 'Study' : 'Assay'}
Path: ${targetPath}
Files: ${fileCount} uploaded file${fileCount !== 1 ? 's' : ''}
Protocol: ${protocolFilename}

Source: ${cleanSource}
Author: ${fullname || 'unknown'}${teamName ? ' (' + teamName + ')' : ''}
Imported by: ${convertedBy || 'unknown'}
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
    }

    const entryLabel = et === 'resource' ? 'resource' : 'experiment';
    const elabUrlPath = et === 'resource' ? 'database.php' : 'experiments.php';
    const elabEntryUrl = `${src}${elabUrlPath}?mode=view&id=${elabid}`;

    return `feat: Convert eLabFTW ${entryLabel} #${elabid} to ARC ${commitType}

Experiment: ${title}
Target: ${assayId}
Type: ${isStudy ? 'Study' : 'Assay'}
Path: ${targetPath}
Files: ${fileCount} uploaded file${fileCount !== 1 ? 's' : ''}
Protocol: ${protocolFilename}

Converted from eLabFTW ${entryLabel} #${elabid}
Source URL: ${elabEntryUrl}
eLabFTW Author: ${fullname}${teamName ? ' (' + teamName + ')' : ''}
Converted by: ${convertedBy || 'unknown'}
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
  }

  /**
   * Stage, commit, and safely push changes to the remote ARC (never force-pushing).
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.git
   * @param {any} opts.http
   * @param {any} [opts.safePushService]
   * @param {any} [opts.lfsService]
   * @param {any} [opts.syncEngine]
   * @param {string} opts.datahubToken
   * @param {string} opts.datahubUrl
   * @param {string} opts.dir
   * @param {string} opts.gitRoot
   * @param {string} opts.commitMessage
   * @param {any} [opts.syncRecord]
   * @param {string} [opts.lfsProxy]
   * @param {{ useProxy: boolean, cacheKey: string }} opts.proxyStrategy
   * @param {() => string | undefined} opts.getGitProxy
   * @param {(cacheKey: string, mode: 'direct' | 'proxy') => void} [opts.onProxyResolved]
   * @param {() => void} [opts.onUnauthorized]
   * @param {() => void} [opts.onReset401]
   * @param {(status: number, context: string) => string} [opts.describePermissionError]
   * @param {(msg: string) => void} [opts.onWarning]
   * @param {(msg: string) => void} [opts.onErrorToast]
   * @param {(msg: string, progress?: number, links?: Array<{ label: string, url: string }>) => void} [opts.onInfo]
   * @param {string} [opts.hostLabel='DataHUB']
   * @param {string | null} [opts.specificFileUrl]
   * @param {number} [opts.pushProgressStart=90]
   * @param {number} [opts.pushProgressEnd=99]
   * @returns {Promise<{ sha: string, branch: 'main' | 'master', via: string }>}
   */
  async function commitAndPush(opts) {
    const {
      fs,
      git,
      http,
      safePushService,
      lfsService,
      syncEngine,
      datahubToken,
      datahubUrl,
      dir,
      gitRoot,
      syncRecord = null,
      lfsProxy = '',
      proxyStrategy,
      getGitProxy,
      onProxyResolved,
      onUnauthorized,
      onReset401,
      describePermissionError,
      onWarning,
      onErrorToast,
      onInfo,
      hostLabel = 'DataHUB',
      specificFileUrl = null,
      pushProgressStart = 90,
      pushProgressEnd = 99
    } = opts || {};

    let commitMessage = String(opts.commitMessage || '');
    if (syncRecord && syncEngine && typeof syncEngine.appendTrailers === 'function') {
      try {
        commitMessage = syncEngine.appendTrailers(commitMessage, syncRecord);
      } catch (_) {}
    }

    try {
      const lfsAuth = `Basic ${btoa('oauth2:' + datahubToken)}`;
      await stageAllChanges({
        fs,
        git,
        gitRoot,
        lfsCtx: { url: datahubUrl, auth: lfsAuth, corsProxy: lfsProxy },
        lfsService,
        onWarning
      });
    } catch (stagingError) {
      console.warn('[Commit] Git staging failed, continuing with individual adds:', stagingError);
    }

    const author = { name: 'elab2arc', email: 'elab@dataplan.top' };
    const sha = await git.commit({ fs, dir: gitRoot, author, message: commitMessage });

    /** @param {{ targetDir: string, ref: 'main' | 'master', corsProxy: string | undefined }} p */
    const safePush = ({ targetDir, ref, corsProxy }) => {
      const onAuth = () => ({ username: 'oauth2', password: datahubToken });
      if (!safePushService || !ref) {
        return git.push({ fs, http, dir: targetDir, remote: 'origin', ref, corsProxy, onAuth });
      }
      return safePushService.pushWithoutForce({ git, fs, http, dir: targetDir, ref, corsProxy, onAuth, author });
    };

    const arcWebUrl = String(datahubUrl || '').replace(/\.git$/i, '');
    const pushLinkUrl = specificFileUrl || arcWebUrl;
    const emitUpdated = (suffix = '') => {
      if (typeof onInfo === 'function') {
        onInfo(
          `${hostLabel} has been updated${suffix}.  <br>`,
          pushProgressEnd,
          pushLinkUrl ? [{ label: '🔗 View ARC', url: pushLinkUrl }] : undefined
        );
      }
    };

    const pushProxy = proxyStrategy && proxyStrategy.useProxy ? getGitProxy() : undefined;
    try {
      if (typeof onInfo === 'function') {
        onInfo(`Pushing to ${hostLabel} (main branch)...`, pushProgressStart);
      }
      await safePush({ targetDir: gitRoot, ref: 'main', corsProxy: pushProxy });
      if (typeof onProxyResolved === 'function' && proxyStrategy) {
        onProxyResolved(proxyStrategy.cacheKey, pushProxy ? 'proxy' : 'direct');
      }
      emitUpdated('');
      if (typeof onReset401 === 'function') onReset401();
      return { sha, branch: 'main', via: pushProxy ? 'proxy' : 'direct' };
    } catch (error) {
      const errObj = /** @type {any} */ (error);
      const errMsg = error instanceof Error ? error.message : String(error);

      if (errObj && errObj.code === 'Elab2ArcPushConflict') {
        if (typeof onErrorToast === 'function') onErrorToast(errMsg);
        throw error;
      }

      if (!pushProxy && /fetch|network|CORS/i.test(errMsg)) {
        if (typeof onProxyResolved === 'function' && proxyStrategy) {
          onProxyResolved(proxyStrategy.cacheKey, 'proxy');
        }
        try {
          await safePush({ targetDir: gitRoot, ref: 'main', corsProxy: getGitProxy() });
          emitUpdated(' (via proxy)');
          return { sha, branch: 'main', via: 'proxy' };
        } catch (_) {}
      }

      if (errMsg.includes('401')) {
        if (typeof onUnauthorized === 'function') onUnauthorized();
        throw new Error('DataHub token expired - please refresh your token');
      }

      if (errMsg.includes('403')) {
        const permMsg = typeof describePermissionError === 'function'
          ? describePermissionError(403, 'push to this ARC')
          : '403 Forbidden: DataHUB token lacks push permission for this ARC.';
        if (typeof onErrorToast === 'function') onErrorToast(permMsg);
        throw new Error(permMsg);
      }

      if (!errObj || errObj.name !== 'NotFoundError') {
        throw error;
      }

      if (typeof onInfo === 'function') {
        onInfo(`Pushing to ${hostLabel} (master branch)...`, pushProgressStart);
      }
      try {
        await safePush({
          targetDir: dir || gitRoot,
          ref: 'master',
          corsProxy: proxyStrategy && proxyStrategy.useProxy ? getGitProxy() : undefined
        });
        emitUpdated(' (master branch)');
        return { sha, branch: 'master', via: pushProxy ? 'proxy' : 'direct' };
      } catch (masterError) {
        const masterMsg = masterError instanceof Error ? masterError.message : String(masterError);
        const masterPermMsg = masterMsg.includes('403') && typeof describePermissionError === 'function'
          ? describePermissionError(403, 'push to this ARC')
          : `Push failed on both main and master branches: ${masterMsg}`;
        if (typeof onErrorToast === 'function') onErrorToast(masterPermMsg);
        throw new Error(masterPermMsg);
      }
    }
  }

  /**
   * Build a compressed ZIP Blob of an ARC directory (excluding `.git` and `.DS_Store`).
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.JSZip
   * @param {string} opts.gitRoot
   * @param {string} opts.repoName
   * @param {() => Promise<void>} [opts.yieldAsync]
   * @param {(msg: string, progress: number) => void} [opts.onProgress]
   * @returns {Promise<{ blob: any, filename: string, fileCount: number, totalSize: number }>}
   */
  async function buildZipArchive(opts) {
    const { fs, JSZip, gitRoot, repoName, yieldAsync, onProgress } = opts || {};
    const zip = new JSZip();
    let totalSize = 0;
    /** @type {Array<{ path: string, size: number }>} */
    const filesToProcess = [];

    /**
     * @param {string} dir
     * @param {number} [maxDepth=20]
     * @param {number} [currentDepth=0]
     */
    async function collectFiles(dir, maxDepth = 20, currentDepth = 0) {
      if (currentDepth >= maxDepth) return;
      try {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === '.git' || entry.name === '.DS_Store') continue;
          const fullPath = `${dir}/${entry.name}`;
          if (entry.isDirectory()) {
            await collectFiles(fullPath, maxDepth, currentDepth + 1);
          } else if (entry.isFile()) {
            try {
              const stats = await fs.promises.stat(fullPath);
              totalSize += stats.size;
              filesToProcess.push({ path: fullPath, size: stats.size });
            } catch (_) {}
          }
        }
      } catch (_) {}
    }

    await collectFiles(gitRoot);
    const fileCount = filesToProcess.length;
    const totalSizeMB = (totalSize / 1024 / 1024).toFixed(2);
    let processedFiles = 0;
    let processedBytes = 0;

    for (const file of filesToProcess) {
      try {
        const content = fs.readFileSync(file.path);
        let relativePath = file.path.substring(gitRoot.length);
        if (relativePath.startsWith('/')) relativePath = relativePath.substring(1);
        zip.file(relativePath, content);
        processedFiles++;
        processedBytes += file.size;

        if (typeof onProgress === 'function' && (processedFiles % 50 === 0 || processedFiles === fileCount)) {
          const progress = Math.min(90, 5 + (processedFiles / Math.max(1, fileCount)) * 80);
          const processedSizeMB = (processedBytes / 1024 / 1024).toFixed(2);
          onProgress(`Adding files... (${processedFiles}/${fileCount}, ${processedSizeMB} MB / ${totalSizeMB} MB)`, progress);
        }
        if (processedFiles % 100 === 0 && typeof yieldAsync === 'function') {
          await yieldAsync();
        }
      } catch (_) {}
    }

    if (typeof onProgress === 'function') onProgress('Generating ZIP file...', 95);
    const blob = await zip.generateAsync(
      { type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } },
      (/** @type {{ percent?: number }} */ meta) => {
        if (meta && meta.percent && typeof onProgress === 'function') {
          onProgress('Generating ZIP file...', 95 + (meta.percent / 100) * 4);
        }
      }
    );

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
    const filename = `${String(repoName || 'arc').replace(/[/\\]/g, '-')}-${timestamp}.zip`;
    return { blob, filename, fileCount, totalSize };
  }

  return {
    formatBytes,
    getRepoName,
    stageAllChanges,
    buildSourceAwareCommitMessage,
    commitAndPush,
    buildZipArchive
  };
});
