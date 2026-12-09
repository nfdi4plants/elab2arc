/**
 * README Generator UI Controller (Local Preview -> Explicit Confirm to Commit & Push).
 * Extracted from elab2arc-core20260504.js to keep core modular and eliminate duplicate preview plumbing.
 *
 * Exposes `window.Elab2ArcReadmeUI` and binds the global handlers:
 *   isAdvancedReadmeEnabled, syncAdvancedReadmeUI, previewARCReadmes,
 *   confirmAndPushReadmePreview, commitPushARCReadmes,
 *   generateARCReadmesFromModal, commitPushReadmesFromModal.
 */
(function (root) {
  'use strict';

  /** @type {Record<string, any>} */
  let deps = {};

  function getFs() {
    return deps.getFs ? deps.getFs() : root.FS?.fs;
  }

  function getReadmeModule() {
    return root.Elab2ArcReadme || root.Elab2ArcReadmeGen || null;
  }

  function isAdvancedReadmeEnabled() {
    return Boolean(root.Elab2ArcReadme && root.Elab2ArcReadme.isEnabled());
  }

  function resolveGitRootFromArcInfo() {
    if (root.Elab2ArcState && root.Elab2ArcState.defaultState) {
      return root.Elab2ArcState.defaultState.getGitRoot();
    }
    const arcInfo = document.getElementById('arcInfo')?.textContent || '';
    if (arcInfo && !arcInfo.includes('Please select')) {
      const pathParts = arcInfo.split('/').filter(Boolean);
      return pathParts.length > 0 ? pathParts[0] : '';
    }
    return '';
  }

  function syncAdvancedReadmeUI() {
    const enabled = isAdvancedReadmeEnabled();
    const gatedIds = [
      'arcToolsGenerateReadmesBtn',
      'postConvUpdateReadmesBtn',
      'generateReadmesModalBtn',
      'commitPushReadmesModalBtn',
      'readmeRegenerateBtn'
    ];
    gatedIds.forEach(id => {
      const el = /** @type {HTMLButtonElement | null} */ (document.getElementById(id));
      if (!el) return;
      el.disabled = !enabled;
      el.setAttribute('aria-disabled', enabled ? 'false' : 'true');
      el.classList.toggle('disabled', !enabled);
    });
    const disabledNotice = document.getElementById('readmeAdvancedDisabledNotice');
    if (disabledNotice) disabledNotice.classList.toggle('d-none', enabled);
    const modalBadge = document.getElementById('readmeModalFeatureBadge');
    if (modalBadge) {
      modalBadge.textContent = enabled
        ? 'Advanced (Experimental) — enabled'
        : 'Advanced (Experimental) — currently disabled';
    }
    const postBadge = document.getElementById('postConvReadmeBadge');
    if (postBadge) postBadge.textContent = enabled ? 'Advanced · Enabled' : 'Advanced — disabled';
    const postBtn = document.getElementById('postConvUpdateReadmesBtn');
    if (postBtn) postBtn.textContent = enabled ? 'Preview READMEs' : 'Preview READMEs (Disabled)';
    const toolsBadge = document.getElementById('arcToolsReadmeBadge');
    if (toolsBadge) toolsBadge.textContent = enabled ? 'Advanced · Enabled' : 'Advanced — currently disabled';
  }

  function presentReadmePreview(preview) {
    root._pendingReadmePreview = preview;
    try {
      root.dispatchEvent(new CustomEvent('elab2arc:readme-preview-ready', { detail: preview }));
    } catch (_) {}

    if (typeof root.openReadmePreviewModal === 'function') {
      root.openReadmePreviewModal(preview);
      return;
    }

    const modalEl = document.getElementById('readmePreviewModal');
    if (modalEl && root.bootstrap && root.bootstrap.Modal) {
      const rootEl = modalEl.querySelector('#readmePreviewRootContent, [data-readme-root]');
      if (rootEl) {
        if (rootEl.tagName === 'TEXTAREA') /** @type {HTMLTextAreaElement} */ (rootEl).value = preview.rootReadme || '';
        else rootEl.textContent = preview.rootReadme || '';
      }
      root.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
  }

  /**
   * Shared streaming preview runner used by both previewARCReadmes() and runReadmePreviewFlow().
   */
  async function generateStreamingPreview(gitRoot, opts = {}) {
    const mod = getReadmeModule();
    if (!mod || typeof mod.generateARCReadmesPreview !== 'function') {
      throw new Error('README generator module not loaded.');
    }
    const streamPanel = document.getElementById('readmeStreamPanel');
    const streamStepEl = document.getElementById('readmeStreamStep');
    const streamOutEl = document.getElementById('readmeStreamOutput');
    if (streamPanel) streamPanel.classList.remove('d-none');
    if (streamStepEl) streamStepEl.textContent = 'Building compact ARC index…';
    if (streamOutEl) streamOutEl.textContent = '';

    const preview = await mod.generateARCReadmesPreview(gitRoot, {
      forceEnable: Boolean(opts.forceEnable),
      streamContainerId: 'readmeStreamOutput',
      onStep: (stepInfo) => {
        if (streamStepEl && stepInfo) {
          const label = stepInfo.title || stepInfo.step || 'Working…';
          streamStepEl.textContent = stepInfo.detail ? `${label}: ${stepInfo.detail}` : label;
        }
      },
      onStreamDelta: (evt) => {
        if (streamStepEl && evt && evt.phase) {
          streamStepEl.textContent = `Streaming ${evt.phase} (${evt.accumulatedChars || 0} chars)…`;
        }
      },
      onProgress: (msg, pct) => {
        if (typeof deps.updateInfo === 'function') deps.updateInfo(msg, typeof pct === 'number' ? pct : 50);
      }
    });
    return { preview, streamStepEl };
  }

  async function runReadmePreviewFlow(gitRoot, extraOpts = {}) {
    const mod = getReadmeModule();
    if (!mod || typeof mod.generateARCReadmesPreview !== 'function') {
      if (typeof deps.showErrorToast === 'function') deps.showErrorToast('README generator module not loaded. Please refresh the page.');
      return null;
    }
    if (!isAdvancedReadmeEnabled() && !extraOpts.forceEnable) {
      if (typeof deps.showWarningToast === 'function') deps.showWarningToast('README generation is an Advanced (Experimental) feature and is currently disabled by default.');
      return { disabled: true, reason: 'Advanced README generation is disabled by default.' };
    }

    if (typeof deps.updateInfo === 'function') {
      deps.updateInfo('📝 Generating local README preview (streaming compact ARC index)...', 10);
    }
    const { preview, streamStepEl } = await generateStreamingPreview(gitRoot, extraOpts);

    if (preview && preview.disabled) {
      if (typeof deps.showWarningToast === 'function') deps.showWarningToast(preview.reason || 'Advanced README generation is currently disabled.');
      return preview;
    }

    const studyList = preview.studyReadmes.length > 0 ? preview.studyReadmes.map(s => s.name).join(', ') : 'none';
    const assayList = preview.assayReadmes.length > 0 ? preview.assayReadmes.map(a => a.name).join(', ') : 'none';
    const totalFiles = 1 + preview.studyReadmes.length + preview.assayReadmes.length;
    if (streamStepEl) streamStepEl.textContent = `Done (${totalFiles} README file${totalFiles === 1 ? '' : 's'})`;
    if (typeof deps.updateInfo === 'function') {
      deps.updateInfo(`✓ Local README preview ready (${totalFiles} files: Root + Studies: ${studyList} | Assays: ${assayList}). Review and confirm before pushing.`, 100);
    }
    if (typeof deps.showToast === 'function') {
      deps.showToast(`Preview ready for ${totalFiles} README.md file(s). Nothing pushed yet.`, 'info', 5000);
    }

    presentReadmePreview(preview);
    return preview;
  }

  async function previewARCReadmes(gitRootOverride, opts = {}) {
    if (!isAdvancedReadmeEnabled() && !opts.forceEnable) {
      throw new Error('README generation is an Advanced (Experimental) feature and is currently disabled by default.');
    }
    const gitRoot = gitRootOverride || resolveGitRootFromArcInfo();
    if (!gitRoot || gitRoot.includes('Please select')) {
      throw new Error('Please select or clone an ARC first.');
    }
    const { preview } = await generateStreamingPreview(gitRoot, opts);
    if (preview && preview.disabled) {
      throw new Error(preview.reason || 'README generation is disabled by default.');
    }
    root._pendingReadmePreview = preview;
    try {
      root.dispatchEvent(new CustomEvent('elab2arc:readme-preview-ready', { detail: preview }));
    } catch (_) {}
    return preview;
  }

  async function confirmAndPushReadmePreview(previewOverride) {
    const preview = previewOverride || root._pendingReadmePreview;
    if (!preview || !preview.gitRoot) {
      if (typeof deps.showWarningToast === 'function') deps.showWarningToast('No README preview available to push.');
      return { pushed: false, error: 'No README preview available' };
    }
    if (!root.Elab2ArcReadmeGen || typeof root.Elab2ArcReadmeGen.applyARCReadmesPreview !== 'function') {
      if (typeof deps.showErrorToast === 'function') deps.showErrorToast('README generator module not loaded.');
      return { pushed: false, error: 'README generator module not loaded' };
    }

    const gitRoot = preview.gitRoot;
    const summary = await root.Elab2ArcReadmeGen.applyARCReadmesPreview(gitRoot, preview, {
      stageGit: true,
      onProgress: (msg) => { if (typeof deps.updateInfo === 'function') deps.updateInfo(msg, 85); }
    });

    if (typeof deps.refreshTree === 'function') deps.refreshTree(gitRoot);

    if (summary.writtenPaths.length > 0) {
      if (typeof deps.updateInfo === 'function') deps.updateInfo('⬆️ Committing and pushing README files...', 95);
      const gitlabURL = document.getElementById('gitlabInfo')?.textContent || '';
      const datahubtoken = /** @type {HTMLInputElement | null} */ (document.getElementById('datahubToken'))?.value || '';
      if (gitlabURL && datahubtoken && gitlabURL !== 'GitLab URL' && !gitlabURL.includes('Please select')) {
        const branch = typeof deps.getBranch === 'function' ? deps.getBranch() : 'main';
        await deps.commitPush(
          datahubtoken,
          gitlabURL.endsWith('.git') ? gitlabURL : gitlabURL + '.git',
          root.userId?.name || 'elab2arc',
          root.userId?.commit_email || '',
          gitRoot,
          gitRoot + '/',
          'N/A',
          'README Generation',
          gitRoot,
          false,
          summary.writtenPaths.length,
          '',
          'README.md',
          '',
          '',
          0,
          1,
          null,
          deps.buildRepoFileUrl(gitlabURL, branch, 'README.md')
        );
        if (typeof deps.updateInfo === 'function') deps.updateInfo('✓ README files committed and pushed!', 100);
        if (typeof deps.showToast === 'function') {
          deps.showToast(`Committed and pushed ${summary.writtenPaths.length} README.md file(s)`, 'success', 5000);
        }

        if (summary.abstract && typeof deps.updateGitLabProjectDescription === 'function') {
          try {
            const projectPath = gitlabURL.replace(/^https?:\/\//, '').replace(/\.git$/, '').replace(/^.*?\//, '');
            await deps.updateGitLabProjectDescription(projectPath, summary.abstract, datahubtoken);
          } catch (descError) {
            console.warn('[ReadmeGen] Could not update GitLab description:', descError);
          }
        }
        root._pendingReadmePreview = null;
        try {
          root.dispatchEvent(new CustomEvent('elab2arc:readme-pushed', { detail: summary }));
        } catch (_) {}
        return { pushed: true, summary };
      }
      if (typeof deps.showWarningToast === 'function') {
        deps.showWarningToast('READMEs written locally but not pushed: ARC URL or token missing.');
      }
      return { pushed: false, summary };
    }
    return { pushed: false, summary };
  }

  async function generateARCReadmesFromModal() {
    try {
      if (!isAdvancedReadmeEnabled()) {
        if (typeof deps.showWarningToast === 'function') {
          deps.showWarningToast('README generation is an Advanced (Experimental) feature and is currently disabled by default.');
        }
        return null;
      }
      const gitRoot = resolveGitRootFromArcInfo();
      if (!gitRoot || gitRoot.includes('Please select')) {
        if (typeof deps.showWarningToast === 'function') deps.showWarningToast('Please select or clone an ARC first.');
        return null;
      }
      const fs = getFs();
      if (!fs || !fs.existsSync(`./${gitRoot}`)) {
        if (typeof deps.showWarningToast === 'function') deps.showWarningToast('ARC not found in workspace. Please clone it first.');
        return null;
      }

      const folderModalEl = document.getElementById('folderModal');
      const folderModal = folderModalEl && root.bootstrap?.Modal ? root.bootstrap.Modal.getInstance(folderModalEl) : null;
      if (folderModal) folderModal.hide();

      if (typeof deps.resetStatusInfo === 'function') deps.resetStatusInfo();
      const detailedInfo = document.getElementById('detailedStatus');
      if (detailedInfo) detailedInfo.innerHTML = '';

      return await runReadmePreviewFlow(gitRoot);
    } catch (error) {
      console.error('[ReadmeGen Modal] Error:', error);
      if (typeof deps.showErrorToast === 'function') deps.showErrorToast('README preview failed: ' + (error.message || error));
      if (typeof deps.updateInfo === 'function') deps.updateInfo('❌ README preview failed: ' + (error.message || error), 0);
      return null;
    }
  }

  async function commitPushReadmesFromModal() {
    try {
      const gitRoot = resolveGitRootFromArcInfo();
      if (!gitRoot || gitRoot.includes('Please select')) {
        if (typeof deps.showWarningToast === 'function') deps.showWarningToast('Please select or clone an ARC first.');
        return;
      }
      const fs = getFs();
      if (!fs || !fs.existsSync(`./${gitRoot}`)) {
        if (typeof deps.showWarningToast === 'function') deps.showWarningToast('ARC not found in workspace. Please clone it first.');
        return;
      }

      const gitlabURL = document.getElementById('gitlabInfo')?.textContent || '';
      const datahubtoken = /** @type {HTMLInputElement | null} */ (document.getElementById('datahubToken'))?.value || '';
      if (!gitlabURL || !datahubtoken || gitlabURL === 'GitLab URL') {
        if (typeof deps.showWarningToast === 'function') deps.showWarningToast('Please ensure ARC URL and token are set before pushing.');
        return;
      }

      const folderModalEl = document.getElementById('folderModal');
      const folderModal = folderModalEl && root.bootstrap?.Modal ? root.bootstrap.Modal.getInstance(folderModalEl) : null;
      if (folderModal) folderModal.hide();
      const statusModalEl = document.getElementById('statusModal');
      if (statusModalEl && root.bootstrap?.Modal) root.bootstrap.Modal.getOrCreateInstance(statusModalEl).show();

      if (typeof deps.resetStatusInfo === 'function') deps.resetStatusInfo();
      const detailedInfo = document.getElementById('detailedStatus');
      if (detailedInfo) detailedInfo.innerHTML = '';
      if (typeof deps.updateInfo === 'function') deps.updateInfo('⬆️ Committing and pushing README files...', 1);

      const branch = typeof deps.getBranch === 'function' ? deps.getBranch() : 'main';
      await deps.commitPush(
        datahubtoken,
        gitlabURL.endsWith('.git') ? gitlabURL : gitlabURL + '.git',
        root.userId?.name || 'elab2arc',
        root.userId?.commit_email || '',
        gitRoot,
        gitRoot + '/',
        'N/A',
        'Update README files',
        gitRoot,
        false,
        0,
        '',
        'README.md',
        '',
        '',
        0,
        1,
        null,
        deps.buildRepoFileUrl(gitlabURL, branch, 'README.md')
      );

      if (typeof deps.updateInfo === 'function') deps.updateInfo('✓ README files committed and pushed!', 100);
      if (typeof deps.showToast === 'function') deps.showToast('README files committed and pushed successfully!', 'success', 5000);
    } catch (error) {
      console.error('[ReadmeGen Commit] Error:', error);
      if (typeof deps.showErrorToast === 'function') deps.showErrorToast('Commit failed: ' + (error.message || error));
      if (typeof deps.updateInfo === 'function') deps.updateInfo('❌ Commit failed: ' + (error.message || error), 0);
    }
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
    root._pendingReadmePreview = root._pendingReadmePreview ?? null;
    root.isAdvancedReadmeEnabled = isAdvancedReadmeEnabled;
    root.syncAdvancedReadmeUI = syncAdvancedReadmeUI;
    root.previewARCReadmes = previewARCReadmes;
    root.confirmAndPushReadmePreview = confirmAndPushReadmePreview;
    root.commitPushARCReadmes = (previewOverride) => confirmAndPushReadmePreview(previewOverride);
    root.generateARCReadmesFromModal = generateARCReadmesFromModal;
    root.commitPushReadmesFromModal = commitPushReadmesFromModal;
  }

  const api = {
    init,
    isAdvancedReadmeEnabled,
    syncAdvancedReadmeUI,
    resolveGitRootFromArcInfo,
    presentReadmePreview,
    runReadmePreviewFlow,
    previewARCReadmes,
    confirmAndPushReadmePreview,
    generateARCReadmesFromModal,
    commitPushReadmesFromModal
  };

  root.Elab2ArcReadmeUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
