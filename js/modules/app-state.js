/**
 * Centralized ARC target state store for elab2ARC (Phase 2b).
 *
 * Replaces scattered DOM scraping of #gitlabInfo.textContent and #arcInfo.textContent
 * with a clean single store while keeping DOM elements as synchronized mirrors for
 * backward compatibility with MCP, autoConvert, and Playwright E2E tests.
 *
 * Never persists credentials/tokens to localStorage.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcState = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function extractGitRoot(arcInfoText) {
    const raw = String(arcInfoText || '').trim();
    if (!raw || raw.includes('Please select')) return '';
    const parts = raw.split('/').filter(Boolean);
    return parts.length > 0 ? parts[0] : '';
  }

  function createAppState(opts = {}) {
    const getDoc = () => opts.document || (typeof document !== 'undefined' ? document : null);

    const state = {
      gitUrl: '',
      arcInfo: '',
      targetPath: ''
    };

    function getUnifiedArc() {
      if (opts.document) return null;
      if (typeof globalThis !== 'undefined' && globalThis.Elab2ArcStore && typeof globalThis.Elab2ArcStore.getState === 'function') {
        const arc = globalThis.Elab2ArcStore.getState().arc;
        if (arc && arc.key) return arc;
      }
      return null;
    }

    function getGitUrl() {
      const unifiedArc = getUnifiedArc();
      if (unifiedArc && unifiedArc.gitUrl) return unifiedArc.gitUrl;
      const doc = getDoc();
      const domVal = doc && doc.getElementById('gitlabInfo')
        ? String(doc.getElementById('gitlabInfo').textContent || '').trim()
        : '';
      // Prefer live DOM if externally updated (e.g. legacy code/MCP), else stored state
      if (domVal && !domVal.includes('Please select')) {
        state.gitUrl = domVal;
        return domVal;
      }
      return state.gitUrl || domVal;
    }

    function getArcInfo() {
      const unifiedArc = getUnifiedArc();
      if (unifiedArc && (unifiedArc.targetPath || unifiedArc.name)) {
        return unifiedArc.targetPath || `${unifiedArc.name}/`;
      }
      const doc = getDoc();
      const domVal = doc && doc.getElementById('arcInfo')
        ? String(doc.getElementById('arcInfo').textContent || '').trim()
        : '';
      if (domVal && !domVal.includes('Please select')) {
        state.arcInfo = domVal;
        return domVal;
      }
      return state.arcInfo || domVal;
    }

    function getGitRoot() {
      const unifiedArc = getUnifiedArc();
      if (unifiedArc && unifiedArc.name) return unifiedArc.name;
      return extractGitRoot(getArcInfo());
    }

    function getTargetPath() {
      const unifiedArc = getUnifiedArc();
      if (unifiedArc && unifiedArc.targetPath) return unifiedArc.targetPath;
      return state.targetPath;
    }

    function setArcTarget({ gitUrl, arcInfo, targetPath } = {}) {
      const doc = getDoc();
      if (gitUrl !== undefined) {
        state.gitUrl = String(gitUrl || '');
        const el = doc && doc.getElementById('gitlabInfo');
        if (el) el.textContent = state.gitUrl;
      }
      if (arcInfo !== undefined) {
        state.arcInfo = String(arcInfo || '');
        const el = doc && doc.getElementById('arcInfo');
        if (el) el.textContent = state.arcInfo;
      }
      if (targetPath !== undefined) {
        state.targetPath = String(targetPath || '');
      }
      // Mirror into unified Zustand store when using default browser document
      if (!opts.document && typeof globalThis !== 'undefined' && globalThis.Elab2ArcStore && typeof globalThis.Elab2ArcStore.getState === 'function') {
        const unified = globalThis.Elab2ArcStore.getState();
        const cleanGit = String(state.gitUrl || '').trim();
        const validGit = cleanGit && !/please select/i.test(cleanGit) ? cleanGit : '';
        const cleanName = extractGitRoot(state.arcInfo);
        const nextKey = globalThis.Elab2ArcStoreFactory?.normalizeArcKey
          ? globalThis.Elab2ArcStoreFactory.normalizeArcKey(validGit, cleanName)
          : '';
        if (!nextKey) {
          if (unified.arc && unified.arc.key) unified.clearArcTarget();
        } else {
          const nextTargetPath = String(state.targetPath || '').trim() || (cleanName ? `${cleanName}/assays` : '');
          unified.setArcTarget({
            name: cleanName,
            gitUrl: validGit,
            targetPath: nextTargetPath
          });
        }
      }
      return snapshot();
    }

    function snapshot() {
      return {
        gitUrl: getGitUrl(),
        arcInfo: getArcInfo(),
        gitRoot: getGitRoot(),
        targetPath: state.targetPath
      };
    }

    function reset() {
      state.gitUrl = '';
      state.arcInfo = '';
      state.targetPath = '';
      if (!opts.document && typeof globalThis !== 'undefined' && globalThis.Elab2ArcStore && typeof globalThis.Elab2ArcStore.getState === 'function') {
        globalThis.Elab2ArcStore.getState().clearArcTarget();
      }
    }

    return {
      getGitUrl,
      getArcInfo,
      getGitRoot,
      getTargetPath,
      setArcTarget,
      get: snapshot,
      reset
    };
  }

  const defaultState = createAppState();

  return {
    createAppState,
    defaultState,
    extractGitRoot
  };
});
