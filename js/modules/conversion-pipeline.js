/**
 * eLabFTW -> ARC Conversion Pipeline & Batch Orchestrator.
 * Extracted from elab2arc-core20260504.js: owns entry-level conversion stages
 * (protocol/files, uploads, LLM artifacts, ISA-Tab, metadata + sync.json),
 * batch processing (`processElabEntries`), abort/restart UI, and `multiConvert`.
 *
 * Exposes `window.Elab2ArcConversionPipeline` and binds:
 *   multiConvert, updateAll, abortActiveConversion, restartCurrentBatch.
 */
(function (root) {
  'use strict';

  let deps = {};

  function getFs() { return deps.getFs ? deps.getFs() : root.FS?.fs; }
  function getGit() { return deps.getGit ? deps.getGit() : root.git; }
  function getBranch() { return deps.getBranch ? deps.getBranch() : 'main'; }
  function bgSetTimeout(fn, ms) {
    const g = root.Elab2ArcBackgroundGuard;
    return (g && typeof g.setTimeout === 'function') ? g.setTimeout(fn, ms) : setTimeout(fn, ms);
  }
  function bgSleep(ms, signal) {
    const g = root.Elab2ArcBackgroundGuard;
    if (g && typeof g.sleep === 'function') return g.sleep(ms, signal);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  function runGuarded(taskName, fn, options) {
    const g = root.Elab2ArcBackgroundGuard;
    if (g && typeof g.runWithBackgroundGuard === 'function') {
      return g.runWithBackgroundGuard(taskName, fn, options);
    }
    return fn();
  }
  function escapeHtml(s) {
    if (root && root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(s);
    }
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function memfsPathJoin(...segments) {
    if (root.Elab2ArcFsService && typeof root.Elab2ArcFsService.memfsPathJoin === 'function') {
      return root.Elab2ArcFsService.memfsPathJoin(...segments);
    }
    return segments
      .filter((s) => s !== null && s !== undefined && s !== '')
      .map((s) => String(s))
      .join('/')
      .replace(/\/+/g, '/');
  }
  function toRepoRelPathSafe(gitRoot, filePath) {
    if (deps.toRepoRelPath) return deps.toRepoRelPath(gitRoot, filePath);
    if (root.Elab2ArcFsService && typeof root.Elab2ArcFsService.toRepoRelPath === 'function') {
      return root.Elab2ArcFsService.toRepoRelPath(gitRoot, filePath);
    }
    const cleanRoot = String(gitRoot || '').replace(/\/+$/, '');
    let rel = String(filePath || '');
    if (cleanRoot && rel.startsWith(cleanRoot)) rel = rel.slice(cleanRoot.length);
    return rel.replace(/^\/+/, '');
  }
  function formatAssayId(title) {
    return root.Elab2ArcFsService?.formatAssayId
      ? root.Elab2ArcFsService.formatAssayId(title)
      : String(title || '').replace(/\//g, '|').replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  function createUserAbortError(message = 'Conversion stopped by user') {
    const err = new Error(message);
    err.name = 'AbortError';
    err.isUserAbort = true;
    return err;
  }

  function setBatchRunningControls(running) {
    if (typeof document === 'undefined') return;
    const stopArcBtn = document.getElementById('stopConversionBtn');
    const stopModalBtn = document.getElementById('statusModalStopBtn');
    const retryModalBtn = document.getElementById('statusModalRetryBtn');
    const startBtn = document.getElementById('startConversionBtn');
    [stopArcBtn, stopModalBtn].forEach(btn => {
      if (!btn) return;
      btn.classList.toggle('d-none', !running);
      btn.disabled = !running;
      btn.textContent = '⏹ Stop Conversion';
    });
    if (retryModalBtn && running) {
      retryModalBtn.classList.add('d-none');
      retryModalBtn.disabled = true;
    }
    ['statusBannerRetryLlmBtn', 'arcRetryFailedLlmBtn'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = Boolean(running);
    });
    if (startBtn && running) startBtn.disabled = true;
    if (!running && root.Elab2ArcRedesign?.updateStartConversionState) {
      root.Elab2ArcRedesign.updateStartConversionState();
    }
  }

  function setStatusModalHeaderBadge(text = '', variant = '') {
    if (typeof document === 'undefined') return;
    const badge = document.getElementById('statusModalHeaderBadge');
    if (!badge) return;
    if (!text) {
      badge.className = 'badge d-none';
      badge.textContent = '';
      return;
    }
    badge.className = `badge bg-${variant || 'secondary'}`;
    badge.textContent = text;
  }

  function hideLlmFailureUI() {
    if (typeof document === 'undefined') return;
    ['statusLlmFailureBanner', 'conversionLlmFailureBanner'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.add('d-none');
    });
    const retryModalBtn = document.getElementById('statusModalRetryBtn');
    if (retryModalBtn) {
      retryModalBtn.classList.add('d-none');
      retryModalBtn.disabled = false;
    }
    setStatusModalHeaderBadge('', '');
    ['pbarModal', 'arcInlineProgressBar'].forEach(id => {
      const bar = document.getElementById(id);
      if (bar) bar.classList.remove('bg-danger');
    });
  }

  function showLlmFailureUI(failedEntries = [], totalEntries = 0) {
    if (typeof document === 'undefined') return;
    const list = Array.isArray(failedEntries) ? failedEntries : [];
    if (list.length === 0) return;
    const countLabel = totalEntries > 0 ? `${list.length}/${totalEntries}` : String(list.length);
    const title = `⚠ LLM conversion failed for ${list.length} ${list.length === 1 ? 'entry' : 'entries'} (${countLabel})`;
    const firstItem = list[0];
    const firstSummary = `${firstItem.entryType === 'resource' ? 'Resource' : 'Experiment'} #${firstItem.id}: ${String(firstItem.reason || 'LLM returned no valid extraction').slice(0, 120)}`;

    setStatusModalHeaderBadge(`⚠ LLM Failed (${countLabel})`, 'danger');
    const retryModalBtn = document.getElementById('statusModalRetryBtn');
    if (retryModalBtn) {
      retryModalBtn.classList.remove('d-none');
      retryModalBtn.disabled = false;
    }

    const maxShown = 5;
    const rowsHtml = list.slice(0, maxShown).map(item => {
      const who = `${item.entryType === 'resource' ? 'Resource' : 'Experiment'} #${escapeHtml(item.id)}${item.title ? ` (${escapeHtml(item.title)})` : ''}`;
      const why = escapeHtml(String(item.reason || 'Model returned empty or unparseable JSON').slice(0, 220));
      return `<div><strong>${who}</strong>: ${why} <span class="text-muted">(pushed with default structure)</span></div>`;
    }).join('') + (list.length > maxShown ? `<div class="text-muted">… and ${list.length - maxShown} more failed entry(ies).</div>` : '');

    [
      ['statusLlmFailureBanner', 'statusLlmFailureTitle', 'statusLlmFailureDetails'],
      ['conversionLlmFailureBanner', 'conversionLlmFailureTitle', 'conversionLlmFailureDetails']
    ].forEach(([bannerId, titleId, detailId]) => {
      const banner = document.getElementById(bannerId);
      const tEl = document.getElementById(titleId);
      const dEl = document.getElementById(detailId);
      if (tEl) tEl.textContent = title;
      if (dEl) dEl.innerHTML = rowsHtml;
      if (banner) banner.classList.remove('d-none');
    });

    const pbarLabel = document.getElementById('pbarLabel');
    if (pbarLabel) {
      pbarLabel.innerHTML = `<strong style="color: #b91c1c;">⚠ LLM failed (${escapeHtml(countLabel)}): ${escapeHtml(firstSummary)} — click "↻ Retry LLM"</strong>`;
    }
    ['pbarModal', 'arcInlineProgressBar'].forEach(id => {
      const bar = document.getElementById(id);
      if (bar) {
        bar.classList.remove('progress-bar-animated', 'bg-success', 'bg-warning');
        bar.classList.add('bg-danger');
      }
    });
    const inlineLbl = document.getElementById('arcInlineProgressLabel');
    if (inlineLbl) inlineLbl.textContent = `⚠ LLM failed (${countLabel}) — click "Retry Failed LLM"`;
  }

  function recordBatchLlmFailure(info) {
    const ctx = root._activeBatchContext;
    if (!ctx || !info) return;
    if (!Array.isArray(ctx.llmFailedEntries)) ctx.llmFailedEntries = [];
    const key = `${info.entryType || 'experiment'}:${info.id}`;
    if (!ctx.llmFailedEntries.some(x => `${x.entryType}:${x.id}` === key)) {
      ctx.llmFailedEntries.push({
        entryType: info.entryType || 'experiment',
        id: info.id,
        assayId: info.assayId || '',
        title: info.title || info.assayId || '',
        reason: String(info.reason || 'Model returned empty or unparseable JSON'),
        previewCacheKey: info.previewCacheKey || ''
      });
    }
    const n = ctx.llmFailedEntries.length;
    setStatusModalHeaderBadge(`⚠ LLM Failed (${n})`, 'danger');
  }

  function hideConversionInterruptedUI() {
    if (typeof document === 'undefined') return;
    ['conversionInterruptedBanner', 'statusInterruptedBanner'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.add('d-none');
    });
    ['pbarModal', 'arcInlineProgressBar'].forEach(id => {
      const bar = document.getElementById(id);
      if (bar) {
        bar.classList.remove('bg-warning');
        bar.classList.add('progress-bar-animated');
      }
    });
  }

  function showConversionInterruptedUI({ completedCount = 0, totalEntries = 0, currentEntryLabel = '', reason = '' } = {}) {
    if (typeof document === 'undefined') return;
    const title = '⏹ Conversion stopped immediately';
    const detailParts = [];
    if (currentEntryLabel) detailParts.push(`Interrupted during ${currentEntryLabel}.`);
    detailParts.push(`${completedCount} of ${totalEntries || '?'} entry(ies) completed before stopping.`);
    if (reason && !/stopped/i.test(reason)) detailParts.push(`Reason: ${reason}.`);
    const details = detailParts.join(' ');

    [
      ['conversionInterruptedBanner', 'conversionInterruptedTitle', 'conversionInterruptedDetails'],
      ['statusInterruptedBanner', 'statusInterruptedTitle', 'statusInterruptedDetails']
    ].forEach(([bannerId, titleId, detailId]) => {
      const banner = document.getElementById(bannerId);
      const tEl = document.getElementById(titleId);
      const dEl = document.getElementById(detailId);
      if (tEl) tEl.textContent = title;
      if (dEl) dEl.textContent = details;
      if (banner) banner.classList.remove('d-none');
    });

    const pbarLabel = document.getElementById('pbarLabel');
    if (pbarLabel) {
      pbarLabel.innerHTML = `<strong style="color: #b45309;">${escapeHtml(title)} — click "Restart Current Batch" to resume</strong>`;
    }
    ['pbarModal', 'arcInlineProgressBar'].forEach(id => {
      const bar = document.getElementById(id);
      if (bar) {
        bar.classList.remove('progress-bar-animated', 'bg-success');
        bar.classList.add('bg-warning');
      }
    });
    const inlineLbl = document.getElementById('arcInlineProgressLabel');
    if (inlineLbl) inlineLbl.textContent = 'Stopped by user — ready to restart batch';
  }

  function abortActiveConversion(reason = 'Stopped by user') {
    const ctx = root._activeBatchContext;
    if (ctx) {
      ctx.aborted = true;
      ctx.abortReason = reason;
    }
    ['stopConversionBtn', 'statusModalStopBtn'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.disabled = true;
        btn.textContent = '⏹ Stopping…';
      }
    });
    if (root._elab2arcActiveSteering && typeof root._elab2arcActiveSteering.stop === 'function') {
      try { root._elab2arcActiveSteering.stop(); } catch (_) {}
    }
    if (root._activeBatchAbortController && !root._activeBatchAbortController.signal.aborted) {
      try { root._activeBatchAbortController.abort(); } catch (_) {}
    }
    deps.updateInfo?.(`⏹ Stopping conversion immediately (${escapeHtml(reason)})…`);
  }

  function restartCurrentBatch() {
    if (root._conversionRunning) {
      deps.showWarningToast?.('Wait a moment for the previous run to finish stopping, then click Restart Current Batch again.');
      return;
    }
    hideConversionInterruptedUI();
    hideLlmFailureUI();
    if (root._lastConversionSource === 'file' && root.Elab2ArcAltInputConvert?.runConversion) {
      return root.Elab2ArcAltInputConvert.runConversion();
    }
    if (root._lastConversionSource === 'kadi4mat' && root.Elab2ArcAltInputConvert?.convertSelectedKadiRecords) {
      return root.Elab2ArcAltInputConvert.convertSelectedKadiRecords();
    }
    return multiConvert();
  }

  function retryFailedLlmConversions() {
    const syncRunning = deps.getSyncCheckRunning ? deps.getSyncCheckRunning() : false;
    if (root._conversionRunning || syncRunning) {
      deps.showWarningToast?.('Please wait until the current conversion or check has finished before retrying.');
      return;
    }
    const failedList = Array.isArray(root._lastLlmFailedEntries) ? root._lastLlmFailedEntries : [];
    if (failedList.length === 0) {
      return restartCurrentBatch();
    }
    const forceEntries = new Set();
    for (const item of failedList) {
      if (!item || item.id == null) continue;
      const type = item.entryType === 'resource' ? 'resource' : 'experiment';
      forceEntries.add(`${type}:${item.id}`);
      if (root._previewLLMCache) {
        if (item.previewCacheKey) delete root._previewLLMCache[item.previewCacheKey];
        delete root._previewLLMCache[String(item.id)];
      }
    }
    hideConversionInterruptedUI();
    hideLlmFailureUI();
    if (root._lastConversionSource === 'file' && root.Elab2ArcAltInputConvert?.runConversion) {
      return root.Elab2ArcAltInputConvert.runConversion();
    }
    if (root._lastConversionSource === 'kadi4mat' && root.Elab2ArcAltInputConvert?.convertSelectedKadiRecords) {
      return root.Elab2ArcAltInputConvert.convertSelectedKadiRecords();
    }
    return multiConvert({ forceEntries });
  }

  function recordBatchHistoryEntry({ statusHTML, entryCount, success, arcName }) {
    const history = deps.getConversionHistory ? deps.getConversionHistory() : [];
    const endTime = Date.now();
    const startTime = deps.getConversionStartTime ? deps.getConversionStartTime() : endTime;
    history.push({
      timestamp: endTime,
      statusHTML,
      entryCount,
      duration: endTime - startTime,
      success,
      arcName: arcName || 'Unknown'
    });
    if (history.length > 5) history.shift();
    deps.renderConversionHistory?.();
  }

  async function createAssay(assayId, targetPath, useExistingStructure, subDirs) {
    const fs = getFs();
    console.log(`createAssay called with: assayId=${assayId}, targetPath=${targetPath}, useExisting=${useExistingStructure}`);
    if (!fs.existsSync(targetPath)) fs.mkdirSync(targetPath, { recursive: true });
    Object.values(subDirs).forEach(sub => {
      const fullPath = memfsPathJoin(targetPath, sub);
      if (!fs.existsSync(fullPath)) fs.mkdirSync(fullPath, { recursive: true });
    });
    const datasetPath = memfsPathJoin(targetPath, subDirs.datasets || subDirs.resources);
    if (fs.existsSync(datasetPath)) {
      const { deleted, preserved } = await root.Elab2ArcFsService.cleanElab2ArcFiles(fs, datasetPath);
      console.log(`Summary: Removed ${deleted} previous file(s), preserved ${preserved} file(s)`);
    } else {
      fs.mkdirSync(datasetPath, { recursive: true });
    }
  }

  function buildEntryDatasetReadme({ isStudy, elabid, res, params, assayId, datahubURL, dataFolderName, experimentFolderName, protocolFilename }) {
    const folderTitle = isStudy ? 'Resources' : 'Dataset';
    const folderLower = isStudy ? 'resources' : 'dataset';
    const filesDesc = res.uploads && res.uploads.length > 0
      ? `This folder contains ${res.uploads.length} file(s) uploaded in the original eLabFTW experiment.`
      : 'No files were uploaded in the original eLabFTW experiment.';
    return `# ${folderTitle}

## Overview
This ${folderLower} folder contains files converted from eLabFTW experiment.

## Source Information
- **eLabFTW Experiment ID**: ${elabid}
- **Experiment Title**: ${res.title}
- **Author**: ${res.fullname}
- **Team**: ${res.team_name || 'N/A'}
- **Source Instance**: ${params.instance.replace('api/v2/', '')}

## Conversion Details
- **Conversion Tool**: elab2ARC
- **Conversion Date**: ${new Date().toISOString().split('T')[0]}
- **Target ${isStudy ? 'Study' : 'Assay'}**: ${assayId}
- **DataHub Repository**: ${datahubURL}

## Folder Structure
- **protocols/**: Contains the experiment protocol converted to markdown format
- **${dataFolderName}/**: Contains all data files and resources from the eLabFTW experiment

## File Organization
Files are organized in subfolders named after the eLabFTW experiment:
\`${experimentFolderName}/\`

Each file maintains its original filename from eLabFTW for traceability.

## Protocol Reference
The experimental protocol can be found in:
\`protocols/${protocolFilename}\`

## Data Files
${filesDesc}

## Notes
- All file references in the protocol markdown have been updated to point to their new locations in this ARC
- Original eLabFTW links are preserved for reference and traceability
- This conversion was performed automatically by the elab2ARC tool

---
*Generated by [elab2ARC](https://github.com/nfdi4plants/elab2arc)*
`;
  }

  async function processUploadsAndReplaceUrls(
    uploads, baseAssayPath, gitRoot, assayId, datahubURL, params,
    baseProgress, totalEntries, statusHTML, markdown, elabid, res, entryType = 'experiment'
  ) {
    const fs = getFs();
    const git = getGit();
    const uploadList = Array.isArray(uploads) ? uploads : Object.values(uploads || {});
    const gitName = datahubURL.slice(0, -4);
    const isStudy = baseAssayPath.toLowerCase().includes('/studies/');
    const containerFolder = isStudy ? 'resources' : 'dataset';
    const experimentFolderName = root.Elab2ArcFsService.generateExperimentFolderName(elabid, res.title);
    const containerPath = memfsPathJoin(baseAssayPath, containerFolder);
    const experimentPath = memfsPathJoin(containerPath, experimentFolderName);

    if (fs.existsSync(experimentPath)) {
      await root.Elab2ArcFsService.cleanElab2ArcFiles(fs, experimentPath);
      const migrated = root.Elab2ArcFsService.migrateOldFilenames(fs, experimentPath, uploadList);
      if (migrated.length > 0) console.log(`Migrated ${migrated.length} file(s) to new naming scheme`);
    } else {
      fs.mkdirSync(experimentPath, { recursive: true });
    }

    if (uploadList.length === 0) return [statusHTML, markdown];

    await fs.promises.mkdir(experimentPath, { recursive: true });
    const uploadScope = entryType === 'resource' ? 'items' : 'experiments';
    const datahubToken = deps.getDatahubToken();
    const lfsProxy = deps.getCorsProxyNoTrailingSlash();
    const lfsAuth = root.GitLFSService ? `Basic ${btoa('oauth2:' + datahubToken)}` : '';
    const baseRelDir = `${baseAssayPath.replace(gitRoot, '')}/${containerFolder}/${experimentFolderName}`;

    // Fetch attachment binaries with bounded concurrency (4x faster on multi-file entries)
    const fetchedBlobs = Array.from({ length: uploadList.length });
    const concurrency = Math.min(4, uploadList.length);
    let nextIdx = 0;
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (nextIdx < uploadList.length) {
        const i = nextIdx++;
        const upload = uploadList[i];
        fetchedBlobs[i] = await deps.fetchElabFiles(
          params.elabtoken,
          `${uploadScope}/${res.id}/uploads/${upload.id}?format=binary`,
          params.instance
        );
      }
    }));

    for (let i = 0; i < uploadList.length; i++) {
      const upload = uploadList[i];
      const blob = fetchedBlobs[i];
      const realname = upload.real_name.replace(/[^a-zA-Z0-9_,.\-+%$|(){}[\]*=#?&$!^°<>;]/g, '_');
      const longname = upload.long_name;
      const longnameEncoded = encodeURIComponent(longname);
      const fileName = root.Elab2ArcFsService.generateUploadFileName(realname, upload.id);
      const fullPath = memfsPathJoin(experimentPath, fileName);
      const relativeFilePath = `${baseRelDir}/${fileName}`;

      const mdTarget = `../${containerFolder}/${experimentFolderName}/${fileName}`;
      markdown = markdown
        .replaceAll(longname, mdTarget)
        .replaceAll(longnameEncoded, mdTarget)
        .replace(/&storage=./g, '');

      await fs.promises.writeFile(fullPath, new Uint8Array(await blob.arrayBuffer()));

      if (root.GitLFSService) {
        try {
          const lfsResult = await root.GitLFSService.addFileWithLFS(
            fs, git, gitRoot, relativeFilePath, datahubURL, lfsAuth, lfsProxy
          );
          if (lfsResult.usedLFS) {
            console.log(`[LFS] File ${fileName} (${root.GitLFSService.formatBytes(lfsResult.size)}) stored via LFS`);
          }
        } catch (lfsError) {
          console.warn(`[LFS] Upload failed for ${fileName}, falling back to plain git.add:`, lfsError.message || lfsError);
          deps.showWarningToast?.(`"${fileName}" was committed without Git LFS (LFS upload failed: ${lfsError.message || lfsError}). It's a regular file in the repo, not an LFS pointer.`);
          await git.add({ fs, dir: gitRoot, filepath: relativeFilePath });
        }
      } else {
        await git.add({ fs, dir: gitRoot, filepath: relativeFilePath });
      }

      const progressStep2 = baseProgress + (1 / totalEntries) * 90 * (0.4 + ((i + 1) / uploadList.length) * 0.3);
      deps.updateInfo?.(`Added file ${i + 1}/${uploadList.length}: ${realname}`, progressStep2);
    }

    return [statusHTML, markdown];
  }

  /**
   * Stage 1 of processExperiment: prepare protocol HTML/Markdown, create ARC folders,
   * download/rewrite uploads, render status card, and write protocol .md + README.elab2arc.md.
   */
  async function prepareExperimentProtocolAndFiles({ totalEntries, elabid, params, res, datahubURL, arcDir, instance, entryType, assayId, baseProgress }) {
    const fs = getFs();
    const git = getGit();
    let protocol = root.elabEditedBodies?.[elabid] || res.body || '';
    const elabBase = instance.replace('api/v2/', '');
    protocol = deps.stripDownloadPhp(protocol);
    const cleanedRawProtocolBody = protocol;
    protocol = protocol.replaceAll('<a href="experiments.php?', `<a target="_blank" href="${elabBase}experiments.php?`);
    protocol = protocol.replaceAll('<a href="database.php?', `<a target="_blank" href="${elabBase}database.php?`);

    let markdown = deps.getTurndownService().turndown(protocol);
    const extraFieldsMarkdown = await root.Elab2ArcExtraFields.formatAsMarkdown(res.metadata_decoded, instance, params.elabtoken);
    if (extraFieldsMarkdown) markdown += extraFieldsMarkdown;

    const targetPathInput = document.getElementById('targetPath');
    let targetPath = targetPathInput ? targetPathInput.value.trim() : '';
    if (!targetPath && arcDir) {
      targetPath = `${arcDir}/assays`;
      if (targetPathInput) {
        targetPathInput.value = targetPath;
        targetPathInput.classList.add('is-valid');
      }
    }

    const gitName = datahubURL.slice(0, -4);
    const gitRoot = root.Elab2ArcFsService.gitRootForTarget(targetPath, arcDir);
    const { baseAssayPath, useExistingStructure } = root.Elab2ArcFsService.resolveEntryBasePath(targetPath, arcDir, assayId);
    const isStudy = baseAssayPath.toLowerCase().includes('/studies/');
    const dataFolderName = isStudy ? 'resources' : 'dataset';
    const protocolPath = memfsPathJoin(baseAssayPath, 'protocols');
    const datasetPath = memfsPathJoin(baseAssayPath, dataFolderName);

    await createAssay(assayId, baseAssayPath, useExistingStructure, { protocols: 'protocols', datasets: dataFolderName });

    const progressStep1 = baseProgress + (1 / totalEntries) * 90 * 0.3;
    if (!useExistingStructure) {
      const isaFileName = isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx';
      deps.updateInfo?.(`${isaFileName} has been updated at <b>${assayId}</b>`, progressStep1);
      const isaPath = `${baseAssayPath.replace(gitRoot, '')}/${isaFileName}`;
      try { await git.add({ fs, dir: gitRoot, filepath: isaPath }); } catch (error) {
        console.warn(`Could not add ISA file to git: ${isaPath}`, error);
      }
    } else {
      const targetName = baseAssayPath.split('/').pop();
      const structureType = targetPath && targetPath.includes('/studies/') ? 'study' : 'assay';
      deps.updateInfo?.(`No isa.assay.xlsx generated - adding to existing ${structureType}: <b>${targetName}</b>`, progressStep1);
    }

    const protocolFilename = root.Elab2ArcFsService.generateProtocolFilename(elabid, res.title);
    let prevSyncRecord = null;
    if (root.Elab2ArcSync && typeof root.Elab2ArcSync.readRecord === 'function') {
      try {
        prevSyncRecord = await root.Elab2ArcSync.readRecord(fs, gitRoot, params.instance, entryType, elabid, deps.toRepoRelPath(gitRoot, baseAssayPath));
      } catch (_) {}
    }

    let statusHTML = '';
    [statusHTML, markdown] = await processUploadsAndReplaceUrls(
      res.uploads, baseAssayPath, gitRoot, assayId, datahubURL, params,
      baseProgress, totalEntries, statusHTML, markdown, elabid, res, entryType
    );

    const protocolMdPath = memfsPathJoin(protocolPath, protocolFilename);
    const relativeProtocolPath = deps.toRepoRelPath(gitRoot, protocolMdPath);
    const mdBaseline = await root.Elab2ArcFsService.resolveHeadBaseline({
      fs, git, gitRoot, targetRelPath: relativeProtocolPath, prevSyncRecord,
      fallbackSubdir: 'protocols', fallbackPattern: new RegExp(`_${elabid}_.*\\.elab2arc\\.md$`)
    });
    const mdStatus = root.Elab2ArcFsService.classifyTextAgainstHead({ baseline: mdBaseline, nextText: markdown }).status;

    await fs.promises.writeFile(protocolMdPath, markdown);
    await git.add({ fs, dir: gitRoot, filepath: relativeProtocolPath });

    // Left unstaged here so commitPush's gitAddAll(gitRoot, lfsCtx) routes dataset/ via GitLFSService
    const experimentFolderName = root.Elab2ArcFsService.generateExperimentFolderName(elabid, res.title);
    const readmeContent = buildEntryDatasetReadme({ isStudy, elabid, res, params, assayId, datahubURL, dataFolderName, experimentFolderName, protocolFilename });
    await fs.promises.writeFile(memfsPathJoin(datasetPath, 'README.elab2arc.md'), readmeContent);

    return {
      markdown, cleanedRawProtocolBody, gitName, gitRoot, baseAssayPath, useExistingStructure,
      isStudy, dataFolderName, protocolPath, datasetPath, protocolFilename, prevSyncRecord, mdStatus
    };
  }

  /**
   * Stage 2b of processExperiment: cache normalized LLM data, capture & save graph PNG
   * (immediately releasing base64 RAM), save .elab2arc.json (classified vs HEAD), and save .graph.html.
   */
  async function persistExperimentLlmArtifacts({
    llmData, previewCacheKey, baseAssayPath, gitRoot, protocolFilename, prevSyncRecord,
    elabid, assayId, res, baseProgress, entryType, entryInstance, entryContentHash
  }) {
    const fs = getFs();
    const git = getGit();
    const normalizedData = deps.normalizeAndCacheLLMData(llmData, previewCacheKey, assayId, res.title, {
      entryType, instance: entryInstance, contentHash: entryContentHash
    });

    const hasCachedPng = Boolean(root._previewLLMCache?.[previewCacheKey]?.pngDataUrl);
    if (!hasCachedPng) {
      deps.updateInfo?.(`📸 Capturing protocol graph for: <b>${assayId}</b>`, baseProgress + 0.45);
      await root.renderLLMGraphAndCapturePNG(normalizedData, previewCacheKey, 'llmGraphCaptureContainer', false);
    } else {
      console.log('[ISA Gen] Using pre-captured graph PNG from cache for', previewCacheKey);
    }
    deps.updateInfo?.(`✓ Extracted ${normalizedData.protocols?.length || 0} protocol step(s) for: <b>${assayId}</b>`, baseProgress + 0.5);

    let jsonStatus = 'none';
    let jsonDiff = null;
    let jsonRelPath = '';
    let jsonBaselinePath = '';
    const protoFolderPath = memfsPathJoin(baseAssayPath, 'protocols');
    const jsonFilename = protocolFilename.replace('.md', '.json');

    try {
      if (!fs.existsSync(protoFolderPath)) fs.mkdirSync(protoFolderPath, { recursive: true });
      const elab2arcJsonPath = memfsPathJoin(protoFolderPath, jsonFilename);
      jsonRelPath = deps.toRepoRelPath(gitRoot, elab2arcJsonPath);

      const jsonBaseline = await root.Elab2ArcFsService.resolveHeadBaseline({
        fs, git, gitRoot, targetRelPath: jsonRelPath, prevSyncRecord,
        fallbackSubdir: 'protocols', fallbackPattern: new RegExp(`_${elabid}_.*\\.elab2arc\\.json$`)
      });
      const jsonClassified = root.Elab2ArcFsService.classifyJsonAgainstHead({
        baseline: jsonBaseline, nextJson: normalizedData, diffJson: root.Elab2ArcSync?.diffJson
      });
      jsonStatus = jsonClassified.status;
      jsonDiff = jsonClassified.diff;
      jsonBaselinePath = jsonClassified.baselinePath;

      await fs.promises.writeFile(elab2arcJsonPath, JSON.stringify(normalizedData, null, 2));
      try {
        await fs.promises.access(elab2arcJsonPath);
        await git.add({ fs, dir: gitRoot, filepath: jsonRelPath });
      } catch (gitError) {
        console.error(`[ISA Gen] Error adding ${jsonFilename} to git:`, gitError);
      }

      const cacheEntry = root._previewLLMCache?.[previewCacheKey];
      if (cacheEntry && cacheEntry.pngDataUrl) {
        try {
          const pngPath = memfsPathJoin(protoFolderPath, protocolFilename.replace('.md', '.png'));
          const binaryString = atob(cacheEntry.pngDataUrl.replace(/^data:image\/png;base64,/, ''));
          const pngBytes = new Uint8Array(binaryString.length);
          for (let i = 0; i < binaryString.length; i++) pngBytes[i] = binaryString.charCodeAt(i);
          await fs.promises.writeFile(pngPath, pngBytes);
          await git.add({ fs, dir: gitRoot, filepath: deps.toRepoRelPath(gitRoot, pngPath) });
        } catch (pngError) {
          console.warn('[ISA Gen] Error saving LLM graph PNG:', pngError);
        } finally {
          // Release multi-MB PNG base64 after writing to memfs so 70+ entry batches stay lean
          cacheEntry.pngDataUrl = null;
        }
      }

      try {
        const htmlPath = memfsPathJoin(protoFolderPath, protocolFilename.replace('.md', '.graph.html'));
        await fs.promises.writeFile(htmlPath, root.generateLLMGraphHTML(normalizedData, res.title || assayId));
        await git.add({ fs, dir: gitRoot, filepath: deps.toRepoRelPath(gitRoot, htmlPath) });
      } catch (htmlError) {
        console.warn('[ISA Gen] Error saving interactive graph HTML:', htmlError);
      }
    } catch (jsonError) {
      console.error(`[ISA Gen] Error saving ${jsonFilename}:`, jsonError);
    }

    return { llmData: normalizedData, jsonStatus, jsonDiff, jsonRelPath, jsonBaselinePath };
  }

  /**
   * Stage 3 of processExperiment: generate isa.study.xlsx or isa.assay.xlsx, reconcile unchanged
   * bytes against HEAD, stage to git, and register to the investigation workbook if provided.
   */
  async function generateAndReconcileExperimentIsa({
    baseAssayPath, gitRoot, assayId, useExistingStructure, isStudy, entryType, res, email,
    protocolInfo, datasetInfo, llmData, prevSyncRecord, investigation, baseProgress
  }) {
    const fs = getFs();
    const git = getGit();
    const isaMetadata = {
      measurementType: 'eLabFTW experiment',
      technologyType: entryType === 'resource' ? 'database resource' : 'experiment',
      platform: 'eLabFTW',
      lastName: res.lastname || '',
      firstName: res.firstname || '',
      familyName: res.lastname || '',
      email,
      affiliation: res.team_name || ''
    };
    const isaType = isStudy ? 'study' : 'assay';
    const assayIdentifier = useExistingStructure ? baseAssayPath.split('/').filter(Boolean).pop() : assayId;
    deps.updateInfo?.(`📝 Generating ISA ${isaType} file for: <b>${assayIdentifier}</b>`, baseProgress + 0.6);

    const isaFileName = isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx';
    const isaRelPath = toRepoRelPathSafe(gitRoot, `${baseAssayPath}/${isaFileName}`);
    const isaBaseline = await root.Elab2ArcFsService.resolveHeadBaseline({
      fs, git, gitRoot, targetRelPath: isaRelPath, prevSyncRecord,
      fallbackRelPath: prevSyncRecord?.target ? `${prevSyncRecord.target}/${isaFileName}` : ''
    });

    const isaFilePath = isStudy
      ? await root.Elab2ArcISA.generateIsaStudy(baseAssayPath, assayIdentifier, isaMetadata, protocolInfo, datasetInfo, llmData)
      : await root.Elab2ArcISA.generateIsaAssayElab2arcWithDatamap(baseAssayPath, assayIdentifier, isaMetadata, protocolInfo, datasetInfo, llmData);

    if (!isaFilePath) {
      deps.updateInfo?.(`⚠️ ISA file generation failed for: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
      return { currIsaSnapshot: null, isaStatus: 'none', isaDiff: null, isaRelPath, isaBaselinePath: isaBaseline.baselinePath };
    }

    const currIsaSnapshot = deps.extractIsaSnapshotSafe ? await deps.extractIsaSnapshotSafe(isaFilePath, null, isaType) : null;
    const isaClassified = await root.Elab2ArcFsService.classifyAndReconcileIsaAgainstHead({
      fs, isaFilePath, targetRelPath: isaRelPath, baseline: isaBaseline, currSnapshot: currIsaSnapshot,
      extractPrevSnapshot: (bytes) => (deps.extractIsaSnapshotSafe ? deps.extractIsaSnapshotSafe(null, bytes, isaType) : null),
      diffIsa: root.Elab2ArcSync?.diffIsa
    });
    if (isaClassified.restoredHeadBytes) {
      console.log(`[ISA Diff] ${isaRelPath} unchanged vs. HEAD — skipped binary rewrite`);
    } else if (isaClassified.status === 'modified' && isaClassified.diff) {
      console.log(`[ISA Diff] ${isaRelPath}: ${isaClassified.diff.summary}`);
    }

    try {
      await git.add({ fs, dir: gitRoot, filepath: toRepoRelPathSafe(gitRoot, isaFilePath) });
      deps.updateInfo?.(`✓ ISA ${isaType} file created for: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
    } catch (gitError) {
      console.warn('[ISA Gen] Could not add ISA file to git:', gitError);
      deps.updateInfo?.(`⚠️ ISA file created but not added to git: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
    }

    if (investigation) {
      try {
        if (isStudy) {
          await root.Elab2ArcISA.registerStudyToInvestigation(investigation, baseAssayPath, assayIdentifier);
        } else {
          const pathParts = baseAssayPath.split('/');
          const studiesIndex = pathParts.findIndex(p => p.toLowerCase() === 'studies');
          const parentStudyName = (studiesIndex >= 0 && studiesIndex + 1 < pathParts.length) ? pathParts[studiesIndex + 1] : null;
          await root.Elab2ArcISA.registerAssayToInvestigation(investigation, baseAssayPath, assayIdentifier, parentStudyName);
        }
      } catch (regError) {
        console.warn(`[ISA Gen] Could not register ${isaType} to investigation:`, regError);
      }
    }

    return {
      currIsaSnapshot,
      isaStatus: isaClassified.status,
      isaDiff: isaClassified.diff,
      isaRelPath,
      isaBaselinePath: isaClassified.baselinePath
    };
  }

  function sumUsageEntries(usageInput) {
    const list = Array.isArray(usageInput) ? usageInput : (usageInput ? [usageInput] : []);
    let prompt = 0;
    let completion = 0;
    let total = 0;
    for (const u of list) {
      if (!u || typeof u !== 'object') continue;
      const p = Number(u.prompt_tokens) || 0;
      const c = Number(u.completion_tokens) || 0;
      const t = Number(u.total_tokens) || (p + c);
      prompt += p;
      completion += c;
      total += t;
    }
    return { prompt, completion, actual: total };
  }

  function buildMetadataLlmPayload({ llmRequestedNow, llmConfig, llmModel, llmModelUsed, extractionRes, markdown, isaError }) {
    const llm = root.Elab2ArcLLM;
    const isCachedOrEmpty = extractionRes?.mode === 'cached' || extractionRes?.status === 'empty';
    const telemetry = extractionRes?.llmTelemetry
      || ((!isCachedOrEmpty && llmRequestedNow && llm?.getLastCallTelemetry) ? llm.getLastCallTelemetry() : null);

    const resolvedModelUsed = llmRequestedNow
      ? (telemetry?.modelUsed || extractionRes?.agentReport?.model || llmModelUsed || llmModel)
      : null;

    const llmMode = llmRequestedNow
      ? (extractionRes?.agentReport?.mode || telemetry?.mode || extractionRes?.mode || null)
      : null;

    const llmProvider = llmRequestedNow
      ? (telemetry?.provider || llmConfig.provider || llm?.getSelectedProvider?.() || null)
      : null;

    let apiParams;
    if (telemetry?.apiParams) {
      apiParams = { ...telemetry.apiParams };
    } else {
      const targetModel = resolvedModelUsed || llmModel || '';
      const defaultMax = llm?.getDefaultMaxTokens ? llm.getDefaultMaxTokens(targetModel) : 65536;
      const ctxWin = llm?.getModelContextWindow ? llm.getModelContextWindow(targetModel) : 131072;
      const sampling = (llmMode !== 'oneshot' && llm?.getAgenticSamplingParams)
        ? llm.getAgenticSamplingParams(targetModel)
        : { temperature: /deepseek|kimi|minimax/i.test(targetModel) ? 1.0 : 0.1 };
      apiParams = {
        temperature: sampling?.temperature ?? 0.1,
        max_tokens: defaultMax,
        context_window: ctxWin,
        ...(sampling?.top_p !== undefined ? { top_p: sampling.top_p } : {}),
        stream: true
      };
    }

    const chunkInfo = telemetry?.chunking
      ? { ...telemetry.chunking }
      : { required: false, chunkCount: 1, chunkSizes: [] };

    const estimated = telemetry?.estimatedInputTokens
      || (markdown && llm?.estimateTokens ? llm.estimateTokens(markdown) : (markdown ? Math.ceil(markdown.length / 4) : 0));
    const usageTotals = sumUsageEntries(extractionRes?.agentReport?.usage || telemetry?.usage);
    const tokenInfo = {
      estimated,
      actual: usageTotals.actual,
      ...(usageTotals.prompt > 0 ? { prompt: usageTotals.prompt } : {}),
      ...(usageTotals.completion > 0 ? { completion: usageTotals.completion } : {})
    };

    const errors = [];
    if (extractionRes?.failReason) errors.push(String(extractionRes.failReason));
    if (isaError) errors.push(isaError instanceof Error ? isaError.message : String(isaError));

    const warnings = [];
    const valWarnings = extractionRes?.agentReport?.validation?.warnings || extractionRes?.agentTrace?.warnings;
    if (Array.isArray(valWarnings)) {
      for (const w of valWarnings) {
        if (w) warnings.push(typeof w === 'string' ? w : (w.message || JSON.stringify(w)));
      }
    }

    return { resolvedModelUsed, llmProvider, llmMode, apiParams, chunkInfo, tokenInfo, errors, warnings, telemetry };
  }

  const DEFAULT_TOOL_VERSION = '2026-12-21-0c4f143';
  const DEFAULT_GIT_COMMIT = '0c4f143';

  function buildToolMetadataPayload() {
    return {
      name: 'elab2arc',
      version: (deps.getVersion && deps.getVersion()) || root.ELAB2ARC_VERSION || DEFAULT_TOOL_VERSION,
      commit: root.ELAB2ARC_GIT_COMMIT || DEFAULT_GIT_COMMIT,
      repository: 'https://github.com/nfdi4plants/elab2arc'
    };
  }

  function buildResolvedMetadataPrompt({ llmRequestedNow, llmDetails, extractionRes }) {
    if (!llmRequestedNow) return null;
    const customPromptSections = root.getCustomPromptSections ? root.getCustomPromptSections() : null;
    if (root.Elab2ArcMetadata && typeof root.Elab2ArcMetadata.resolvePromptMetadata === 'function') {
      return root.Elab2ArcMetadata.resolvePromptMetadata({
        llmEnabled: true,
        llmMode: llmDetails?.llmMode || null,
        agentReport: extractionRes?.agentReport || null,
        telemetry: llmDetails?.telemetry || null,
        customPromptSections
      });
    }
    return extractionRes?.agentReport?.prompt || llmDetails?.telemetry?.prompt || null;
  }

  /**
   * Stage 4 of processExperiment: persist conversion metadata (elab2arc-metadata/),
   * compute specificFileUrl, and write/stage the canonical elab2arc-metadata/sync.json record.
   */
  function extractBoundedStreamExcerpt(sessionKey, maxChars = 4000) {
    const store = root.Elab2ArcAgentSessionStore;
    if (!store || !sessionKey || typeof store.getSession !== 'function') return '';
    const session = store.getSession(sessionKey);
    const raw = String(session?.streamText || '').trim();
    if (!raw) return '';
    const scrubbed = typeof store.scrubSensitiveText === 'function' ? store.scrubSensitiveText(raw) : raw;
    return scrubbed.length > maxChars ? scrubbed.slice(-maxChars) : scrubbed;
  }

  async function syncProjectMemoryToArc({ fs, git, gitRoot }) {
    const store = root.Elab2ArcAgentSessionStore;
    if (!store || typeof store.saveProjectMemoryToArcMemfs !== 'function' || !fs || !gitRoot) return null;
    try {
      const relPath = store.saveProjectMemoryToArcMemfs({ fs, gitRoot });
      if (relPath && git?.add) {
        await git.add({ fs, dir: gitRoot, filepath: relPath }).catch(() => {});
      }
      return relPath;
    } catch (_) {
      return null;
    }
  }

  async function saveExperimentMetadataAndSyncRecord({
    elabid, res, users, params, entryType, isStudy, baseAssayPath, gitRoot, gitName,
    protocolFilename, llmConfig, llmData, hasProtocolText, lastAgentTrace, currIsaSnapshot, conversionStartTime,
    extractionRes = null, markdown = '', isaError = null, userInstructions = null, sessionKey = ''
  }) {
    const fs = getFs();
    const git = getGit();
    const llmRequestedNow = Boolean(llmConfig.enabled);
    const llmModel = llmRequestedNow
      ? (llmConfig.modelRequested || root.Elab2ArcLLM?.getSelectedModel?.() || 'unknown')
      : null;
    const llmDetails = buildMetadataLlmPayload({
      llmRequestedNow,
      llmConfig,
      llmModel,
      llmModelUsed: llmRequestedNow ? (root.Elab2ArcLLM?.lastUsedModel || llmModel) : null,
      extractionRes,
      markdown,
      isaError
    });
    const llmModelUsed = llmRequestedNow ? (llmDetails.resolvedModelUsed || llmModel) : null;
    let savedConversionMetadata = null;

    if (root.Elab2ArcMetadata) {
      try {
        const resolvedPrompt = buildResolvedMetadataPrompt({ llmRequestedNow, llmDetails, extractionRes });
        const conversionMetadata = root.Elab2ArcMetadata.createConversionMetadata({
          elabftw: { experimentId: elabid, title: res.title, author: res.fullname, team: res.team_name || '', instance: params.instance, type: entryType },
          llmEnabled: llmRequestedNow,
          llmProvider: llmDetails.llmProvider,
          llmMode: llmDetails.llmMode,
          llmModel,
          llmModelUsed,
          prompt: resolvedPrompt,
          promptSections: resolvedPrompt,
          fullPrompt: resolvedPrompt?.full || '',
          apiParams: llmDetails.apiParams,
          chunkInfo: llmDetails.chunkInfo,
          tokenInfo: llmDetails.tokenInfo,
          results: {
            status: llmData
              ? (extractionRes?.llmStoppedByUser ? 'partial' : 'success')
              : (extractionRes?.llmStoppedByUser ? 'stopped' : (llmRequestedNow ? (hasProtocolText ? 'failed' : 'skipped_empty') : 'llm_disabled')),
            samplesExtracted: llmData?.samples?.length || 0,
            protocolsExtracted: llmData?.protocols?.length || 0,
            errors: llmDetails.errors,
            warnings: llmDetails.warnings
          },
          files: {
            protocolPath: `protocols/${protocolFilename}`,
            isaPath: isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx',
            dataFiles: (res.uploads || []).map(u => {
              const sanitized = u.real_name.replace(/[^a-zA-Z0-9_,.\-+%$|(){}[\]*=#?&$!^°<>;]/g, '_');
              return `${isStudy ? 'resources' : 'dataset'}/${root.Elab2ArcFsService.generateUploadFileName(sanitized, u.id)}`;
            })
          },
          agentTrace: lastAgentTrace,
          tool: buildToolMetadataPayload(),
          startTime: conversionStartTime,
          endTime: Date.now()
        });
        if (Array.isArray(userInstructions) && userInstructions.length > 0) {
          conversionMetadata.userInstructions = userInstructions.slice(-20);
        }
        const streamExcerpt = extractBoundedStreamExcerpt(sessionKey);
        if (streamExcerpt && conversionMetadata.llm) {
          conversionMetadata.llm.streamExcerpt = streamExcerpt;
        }
        savedConversionMetadata = conversionMetadata;

        const metadataPath = await root.Elab2ArcMetadata.saveMetadataToARC(conversionMetadata, baseAssayPath);
        if (metadataPath) {
          if (root.displayConversionMetadata) root.displayConversionMetadata(conversionMetadata);
          try {
            const waitForFile = async (filePath, maxRetries = 5, delayMs = 100) => {
              for (let i = 0; i < maxRetries; i++) {
                if (fs.existsSync(filePath)) return true;
                await bgSleep(delayMs);
              }
              return false;
            };
            if (!(await waitForFile(metadataPath))) throw new Error(`Metadata file not found: ${metadataPath}`);
            await git.add({ fs, dir: gitRoot, filepath: deps.toRepoRelPath(gitRoot, metadataPath) });
            const latestFullPath = `${baseAssayPath}/elab2arc-metadata/latest.json`;
            if (await waitForFile(latestFullPath)) {
              await git.add({ fs, dir: gitRoot, filepath: deps.toRepoRelPath(gitRoot, latestFullPath) });
            }
          } catch (gitError) {
            console.warn('[Metadata] Could not add metadata to git:', gitError);
          }
        }
      } catch (metadataError) {
        console.error('[Metadata] Error saving conversion metadata:', metadataError);
      }
    }

    const relativeAssayPath = deps.toRepoRelPath(gitRoot, baseAssayPath);
    const protocolFileNameForUrl = (llmRequestedNow && llmData) ? protocolFilename.replace('.md', '.json') : protocolFilename;
    const specificFileUrl = deps.buildRepoFileUrl(gitName, getBranch(), `${relativeAssayPath}/protocols/${protocolFileNameForUrl}`);
    root._lastConversionFileUrl = specificFileUrl;

    let syncRecord = null;
    if (root.Elab2ArcSync) {
      try {
        const syncLlmModel = llmRequestedNow ? (llmModelUsed || llmModel || llmConfig.modelRequested || '') : '';
        syncRecord = root.Elab2ArcSync.buildRecord({
          instance: params.instance,
          entryType,
          entry: deps.withOwnerEmail(res, users),
          targetPath: baseAssayPath.replace(gitRoot, ''),
          isa: currIsaSnapshot,
          tool: `elab2ARC v${deps.getVersion ? deps.getVersion() : ''}`,
          llm: Boolean(llmRequestedNow && llmData),
          llmRequested: llmRequestedNow,
          llmModel: syncLlmModel || undefined,
          llmModelRequested: (llmRequestedNow ? llmConfig.modelRequested : '') || undefined,
          llmProvider: (llmRequestedNow ? llmConfig.provider : '') || undefined
        });
        const syncRecordPath = await root.Elab2ArcSync.writeRecord(fs, gitRoot, syncRecord);
        await git.add({ fs, dir: gitRoot, filepath: syncRecordPath });
        console.log(`[Sync] Recorded ${syncRecordPath} (${syncRecord.schema})`);
      } catch (syncError) {
        console.warn('[Sync] Could not write sync record, continuing without it:', syncError);
        syncRecord = null;
      }
    }

    return { syncRecord, specificFileUrl, conversionMetadata: savedConversionMetadata };
  }

  function finalizeExperimentDisplay(baseProgress, totalEntries, specificFileUrl = null) {
    const progressStep3 = baseProgress + (1 / totalEntries) * 90 * 0.7;
    const fileLinks = specificFileUrl ? [{ label: '🔗 View ARC', url: specificFileUrl }] : [];
    deps.updateInfo?.('Finished adding protocol files in ARC', progressStep3, fileLinks);
    const progressStep4 = baseProgress + (1 / totalEntries) * 90 * 0.85;
    deps.updateInfo?.('All files have been added to ARC, starting to push to DataHub', progressStep4);
  }

  function handleSwitchEntrySession(session) {
    if (!session || typeof session !== 'object') return;
    if (session.metadata && typeof root.displayConversionMetadata === 'function') {
      try { root.displayConversionMetadata(session.metadata); } catch (_) {}
    }
    if (session.fileUrl) {
      deps.setViewArcBtnState?.(true, session.fileUrl);
    }
  }

  function ensureAgentPanelController(reveal = true) {
    if (typeof document === 'undefined') {
      return root._elab2arcAgentUiCtrl || null;
    }
    const agentPanel = document.getElementById('agentActivityPanel');
    if (!agentPanel || !root.Elab2ArcAgentUI?.createAgentPanelController) {
      return root._elab2arcAgentUiCtrl || null;
    }
    if (!root._elab2arcAgentUiCtrl) {
      root._elab2arcAgentUiCtrl = root.Elab2ArcAgentUI.createAgentPanelController(agentPanel);
    }
    const ctrl = root._elab2arcAgentUiCtrl;
    if (ctrl && typeof ctrl.setCallbacks === 'function' && !ctrl._elab2arcCallbacksWired) {
      ctrl.setCallbacks({
        onSwitchEntry: handleSwitchEntrySession,
        onPostConvertRefine: refineConvertedEntry,
        onProjectMemoryChange: () => {
          const store = root.Elab2ArcAgentSessionStore;
          const meta = store?.getActiveProjectMemoryMeta?.();
          const activeFs = getFs();
          if (meta?.gitRoot && activeFs) {
            store.saveProjectMemoryToArcMemfs?.({ fs: activeFs, gitRoot: meta.gitRoot });
          }
        }
      });
      ctrl._elab2arcCallbacksWired = true;
    }
    if (reveal) {
      document.getElementById('agentActivityAccordionItem')?.classList.remove('d-none');
      const agentCollapseEl = document.getElementById('agentActivityCollapse');
      if (agentCollapseEl && root.bootstrap?.Collapse) {
        root.bootstrap.Collapse.getOrCreateInstance(agentCollapseEl, { toggle: false }).show();
      }
    }
    return ctrl;
  }

  function openUnifiedStatusModal({ gitlabURL = '', title = 'Conversion Status', clearSessions = false, startBatch = true } = {}) {
    deps.setStatusInfo?.('');
    if (clearSessions && root.Elab2ArcAgentSessionStore?.clearSessions) {
      try { root.Elab2ArcAgentSessionStore.clearSessions(); } catch (_) {}
    }
    if (startBatch && root.Elab2ArcAgentSessionStore?.startNewBatch) {
      try { root.Elab2ArcAgentSessionStore.startNewBatch(); } catch (_) {}
    }
    if (typeof document !== 'undefined') {
      const detailedInfo = document.getElementById('detailedStatus');
      if (detailedInfo) detailedInfo.innerHTML = '';
      const panelCtrl = ensureAgentPanelController(false);
      panelCtrl?.clearChanges?.();
      panelCtrl?.reset?.();
      document.getElementById('agentActivityAccordionItem')?.classList.add('d-none');
      const metadataContent = document.getElementById('metadataContent');
      if (metadataContent) {
        metadataContent.innerHTML = '<p class="text-muted">No conversion metadata available yet. Metadata is saved after each conversion when LLM is enabled.</p>';
      }
      const pbarModal = document.getElementById('pbarModal');
      if (pbarModal) {
        pbarModal.classList.remove('bg-danger', 'bg-warning', 'bg-success');
        pbarModal.classList.add('progress-bar-animated');
        pbarModal.style.width = '1%';
        pbarModal.setAttribute('aria-valuenow', '1');
        try { root.dispatchEvent(new CustomEvent('elab2arc:conversion-progress', { detail: { progress: 1 } })); } catch (_) {}
      }
      const pbarLabel = document.getElementById('pbarLabel');
      if (pbarLabel) pbarLabel.innerHTML = escapeHtml(title || 'Conversion Status');
      const modalTitle = document.getElementById('statusModalLabel');
      if (modalTitle) modalTitle.textContent = title || 'Conversion Status';
      const traceBtn = document.getElementById('traceChangesBtn');
      if (traceBtn) {
        traceBtn.classList.add('d-none', 'disabled');
        traceBtn.disabled = true;
      }
    }

    hideLlmFailureUI();
    hideConversionInterruptedUI();
    deps.setConversionStartTime?.(Date.now());
    if (typeof document !== 'undefined') {
      const statusModalEl = document.getElementById('statusModal');
      if (statusModalEl && root.bootstrap?.Modal) {
        root.bootstrap.Modal.getOrCreateInstance(statusModalEl, { backdrop: true, keyboard: true }).show();
      }
      const currentTab = document.getElementById('current-tab');
      if (currentTab && root.bootstrap?.Tab) {
        root.bootstrap.Tab.getOrCreateInstance(currentTab).show();
      }
    }
    root._lastConversionFileUrl = null;
    deps.setViewArcBtnState?.(false, String(gitlabURL || '').replace(/\.git$/, ''));
  }

  function updateUnifiedProgress({ html = '', text = '', pct = null, links = null } = {}) {
    const msg = text || html || '';
    if (typeof deps.updateInfo === 'function') {
      deps.updateInfo(msg, pct != null ? pct : 0, links || undefined);
      return;
    }
    if (typeof document === 'undefined') return;
    if (pct != null) {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
      const pbarModal = document.getElementById('pbarModal');
      if (pbarModal) {
        pbarModal.style.width = `${clamped}%`;
        pbarModal.setAttribute('aria-valuenow', String(clamped));
      }
      try { root.dispatchEvent(new CustomEvent('elab2arc:conversion-progress', { detail: { progress: clamped } })); } catch (_) {}
    }
    const pbarLabel = document.getElementById('pbarLabel');
    if (pbarLabel && msg) {
      const pctSuffix = pct != null ? ` (${Math.round(Number(pct) || 0)}%)` : '';
      pbarLabel.textContent = `${msg.replace(/<[^>]+>/g, '')}${pctSuffix}`;
    }
    const detailed = document.getElementById('detailedStatus');
    if (detailed && msg) {
      const row = document.createElement('div');
      row.className = 'status-log-entry';
      row.textContent = msg.replace(/<[^>]+>/g, '');
      detailed.appendChild(row);
      try { root.dispatchEvent(new CustomEvent('elab2arc:conversion-log', { detail: { text: msg, percent: pct } })); } catch (_) {}
    }
  }

  function updateModalExternalButtons(finalFileUrl, traceChangesUrl) {
    if (deps.setViewArcBtnState) {
      deps.setViewArcBtnState(Boolean(finalFileUrl), finalFileUrl || '');
    } else if (typeof document !== 'undefined') {
      const viewBtn = document.getElementById('viewArcBtn');
      if (viewBtn && finalFileUrl) {
        viewBtn.dataset.url = finalFileUrl;
        viewBtn.disabled = false;
        viewBtn.classList.remove('d-none', 'disabled');
      }
    }
    if (typeof document !== 'undefined' && traceChangesUrl) {
      const traceBtn = document.getElementById('traceChangesBtn');
      if (traceBtn) {
        traceBtn.dataset.url = traceChangesUrl;
        traceBtn.disabled = false;
        traceBtn.classList.remove('d-none', 'disabled');
      }
    }
  }

  function finalizeUnifiedStatusModal({
    ok = true, message = '', failedEntries = [], totalEntries = 0,
    finalFileUrl = '', traceChangesUrl = '', arcName = '', aborted = false
  } = {}) {
    const resolvedTrace = traceChangesUrl || (finalFileUrl && deps.deriveTraceChangesUrl ? deps.deriveTraceChangesUrl(finalFileUrl) : '');
    const links = [
      ...(finalFileUrl ? [{ label: '🔗 View ARC', url: finalFileUrl }] : []),
      ...(resolvedTrace ? [{ label: '🕒 Trace Changes', url: resolvedTrace }] : [])
    ];
    const hasFailedEntries = Array.isArray(failedEntries) && failedEntries.length > 0;
    const summaryText = message || (aborted ? 'Conversion stopped by user' : (ok ? 'Conversion complete' : 'Conversion failed'));

    if (aborted) {
      setStatusModalHeaderBadge('⏹ Stopped', 'warning text-dark');
      updateUnifiedProgress({ text: `⏹ ${summaryText}` });
    } else if (hasFailedEntries) {
      updateUnifiedProgress({ text: `⚠️ ${summaryText}`, pct: 100, links });
      showLlmFailureUI(failedEntries, totalEntries);
    } else if (!ok) {
      setStatusModalHeaderBadge('✗ Failed', 'danger');
      updateUnifiedProgress({ text: `✗ ${summaryText}`, pct: 100, links });
      if (typeof document !== 'undefined') {
        const pbarLabel = document.getElementById('pbarLabel');
        if (pbarLabel) pbarLabel.innerHTML = `<strong style="color: #b91c1c;">✗ ${escapeHtml(summaryText)}</strong>`;
        const retryBtn = document.getElementById('statusModalRetryBtn');
        if (retryBtn) {
          retryBtn.classList.remove('d-none');
          retryBtn.disabled = false;
        }
        const bar = document.getElementById('pbarModal');
        if (bar) {
          bar.classList.remove('progress-bar-animated', 'bg-success');
          bar.classList.add('bg-danger');
        }
      }
    } else {
      updateUnifiedProgress({ text: `✓ ${summaryText}`, pct: 100, links });
      hideLlmFailureUI();
      setStatusModalHeaderBadge('✓ Done', 'success');
      if (typeof document !== 'undefined') {
        const pbarLabel = document.getElementById('pbarLabel');
        if (pbarLabel) {
          pbarLabel.innerHTML = `<strong style="color: #28a745; font-size: 1.1em;">✓ ${escapeHtml(summaryText)}</strong>`;
        }
        const bar = document.getElementById('pbarModal');
        if (bar) {
          bar.classList.remove('progress-bar-animated', 'bg-danger', 'bg-warning');
          bar.classList.add('bg-success');
        }
      }
    }

    updateModalExternalButtons(finalFileUrl, resolvedTrace);
    if (arcName) {
      recordBatchHistoryEntry({
        statusHTML: deps.getStatusInfo ? deps.getStatusInfo() : '',
        entryCount: totalEntries,
        success: Boolean(ok && !aborted && !hasFailedEntries),
        arcName
      });
    }
  }

  function tryParseDraftObject(raw) {
    if (!raw) return null;
    try {
      const text = typeof raw === 'string'
        ? raw
        : (raw instanceof Uint8Array ? new TextDecoder('utf-8').decode(raw) : String(raw));
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') return null;
      if (Array.isArray(parsed.samples) || Array.isArray(parsed.protocols)) return parsed;
      return null;
    } catch (_) {
      return null;
    }
  }

  function readDraftFromMemfsDir(fs, protoDir, preferredJsonName) {
    if (!fs || !protoDir || typeof fs.existsSync !== 'function' || !fs.existsSync(protoDir)) return null;
    if (preferredJsonName) {
      const direct = memfsPathJoin(protoDir, preferredJsonName);
      if (fs.existsSync(direct)) {
        try {
          const parsed = tryParseDraftObject(fs.readFileSync(direct, 'utf8'));
          if (parsed) return parsed;
        } catch (_) {}
      }
    }
    try {
      const files = fs.readdirSync(protoDir) || [];
      const candidate = files.find((f) => /\.(elab2arc|altinput)\.json$/i.test(String(f)))
        || files.find((f) => /\.json$/i.test(String(f)) && String(f).toLowerCase() !== 'latest.json');
      if (candidate) {
        return tryParseDraftObject(fs.readFileSync(memfsPathJoin(protoDir, candidate), 'utf8'));
      }
    } catch (_) {}
    return null;
  }

  async function readExistingDraftFromArc({ fs, git, gitRoot, baseAssayPath, protocolFilename, prevSyncRecord } = {}) {
    const activeFs = fs || getFs();
    const activeGit = git || getGit();
    const jsonName = protocolFilename
      ? (/\.json$/i.test(protocolFilename)
          ? protocolFilename
          : protocolFilename.replace(/\.altinput\.md$/i, '.elab2arc.json').replace(/\.md$/i, '.json'))
      : '';

    if (activeFs && baseAssayPath) {
      const fromMemfs = readDraftFromMemfsDir(activeFs, memfsPathJoin(baseAssayPath, 'protocols'), jsonName);
      if (fromMemfs) return fromMemfs;
    }

    if (activeFs && gitRoot && prevSyncRecord?.target) {
      const prevProtoDir = memfsPathJoin(gitRoot, prevSyncRecord.target, 'protocols');
      const fromPrevMemfs = readDraftFromMemfsDir(activeFs, prevProtoDir, jsonName);
      if (fromPrevMemfs) return fromPrevMemfs;
    }

    if (activeFs && activeGit && gitRoot && root.Elab2ArcFsService?.resolveHeadBaseline) {
      const directPath = (baseAssayPath && jsonName)
        ? memfsPathJoin(baseAssayPath, 'protocols', jsonName)
        : (prevSyncRecord?.target && jsonName ? memfsPathJoin(gitRoot, prevSyncRecord.target, 'protocols', jsonName) : '');
      const targetRelPath = directPath
        ? toRepoRelPathSafe(gitRoot, directPath)
        : (prevSyncRecord?.target ? `${String(prevSyncRecord.target).replace(/^\/+|\/+$/g, '')}/protocols/${jsonName || 'protocol.elab2arc.json'}` : '');
      if (targetRelPath) {
        try {
          const baseline = await root.Elab2ArcFsService.resolveHeadBaseline({
            fs: activeFs,
            git: activeGit,
            gitRoot,
            targetRelPath,
            prevSyncRecord: prevSyncRecord || null,
            fallbackSubdir: 'protocols',
            fallbackPattern: /\.(elab2arc|altinput)\.json$/i
          });
          if (baseline?.bytes) {
            const fromHead = tryParseDraftObject(baseline.bytes);
            if (fromHead) return fromHead;
          }
        } catch (_) {}
      }
    }
    return null;
  }

  function resolveRefinementContext(session) {
    const arcCtx = (session && session.arcContext && typeof session.arcContext === 'object') ? session.arcContext : {};
    const fs = getFs();
    const git = getGit();
    const rawGitRoot = arcCtx.gitRoot || (arcCtx.arcName ? (arcCtx.arcName.endsWith('/') ? arcCtx.arcName : `${arcCtx.arcName}/`) : '');
    const arcName = arcCtx.arcName || String(rawGitRoot || '').replace(/\/+$/, '');
    const gitRoot = rawGitRoot || (arcName ? `${arcName}/` : '');
    const baseAssayPath = arcCtx.baseAssayPath || (gitRoot && arcCtx.targetRelPath ? memfsPathJoin(gitRoot, arcCtx.targetRelPath) : '');
    const isStudy = Boolean(arcCtx.isStudy || (baseAssayPath && baseAssayPath.toLowerCase().includes('/studies/')));
    const assayId = arcCtx.assayId || session.assayId || (baseAssayPath ? baseAssayPath.split('/').filter(Boolean).pop() : 'Assay');
    const sourceType = session.sourceType || arcCtx.sourceType || 'elabftw';
    const entryType = session.entryType || arcCtx.entryType || (sourceType === 'elabftw' ? 'experiment' : sourceType);
    const entryId = String(session.entryId || arcCtx.entryId || assayId);
    const title = session.title || arcCtx.title || assayId;
    const domGitlab = typeof document !== 'undefined' ? (document.getElementById('gitlabInfo')?.textContent || '').trim() : '';
    const domToken = typeof document !== 'undefined' ? (document.getElementById('datahubToken')?.value || '').trim() : '';
    const gitlabURL = arcCtx.gitlabURL || (domGitlab && !domGitlab.includes('Please select') ? domGitlab : '');
    const datahubtoken = arcCtx.datahubtoken || (deps.getDatahubToken ? deps.getDatahubToken() : '') || domToken;

    let protocolFilename = arcCtx.protocolFilename || '';
    if (!protocolFilename && fs && baseAssayPath) {
      const protoDir = memfsPathJoin(baseAssayPath, 'protocols');
      try {
        if (fs.existsSync(protoDir)) {
          const files = fs.readdirSync(protoDir) || [];
          protocolFilename = files.find((f) => /\.md$/i.test(String(f))) || '';
        }
      } catch (_) {}
    }
    if (!protocolFilename) {
      protocolFilename = `${formatAssayId(title)}.elab2arc.md`;
    }

    return {
      fs, git, arcName, gitRoot, baseAssayPath, isStudy, assayId,
      sourceType, entryType, entryId, title, protocolFilename,
      jsonFilename: arcCtx.jsonFilename || '',
      gitlabURL, datahubtoken,
      instance: arcCtx.instance || '',
      author: arcCtx.author || '',
      firstName: arcCtx.firstName || '',
      lastName: arcCtx.lastName || '',
      email: arcCtx.email || '',
      teamName: arcCtx.teamName || '',
      prevSyncRecord: arcCtx.prevSyncRecord || null
    };
  }

  async function ensureRefinementWorkspaceAndMarkdown(ctx, session) {
    const { fs, gitRoot, arcName, baseAssayPath, protocolFilename, gitlabURL, datahubtoken } = ctx;
    const needsClone = Boolean(fs && gitRoot && (!fs.existsSync(gitRoot) || (baseAssayPath && !fs.existsSync(baseAssayPath))));
    if (needsClone && gitlabURL && datahubtoken) {
      if (typeof deps.cloneARC === 'function') {
        await deps.cloneARC(gitlabURL, arcName);
      } else if (typeof root.datahubClone === 'function') {
        const cloneUrl = gitlabURL.endsWith('.git') ? gitlabURL : `${gitlabURL}.git`;
        await root.datahubClone(cloneUrl, arcName, datahubtoken);
      }
    }

    if (session.protocolText && String(session.protocolText).trim()) {
      return String(session.protocolText);
    }
    if (fs && baseAssayPath && protocolFilename) {
      const mdPath = memfsPathJoin(baseAssayPath, 'protocols', protocolFilename);
      if (fs.existsSync(mdPath)) {
        try { return String(fs.readFileSync(mdPath, 'utf8') || ''); } catch (_) {}
      }
    }
    return '';
  }

  async function writeRefinedMetadataAndSync({
    ctx, normalizedDraft, extractionRes, markdown, currIsaSnapshot,
    userInstructions, conversionStartTime, llmConfig
  }) {
    const { fs, git, gitRoot, baseAssayPath, isStudy, protocolFilename, entryId, title, author, teamName, instance, entryType } = ctx;
    const metaDir = memfsPathJoin(baseAssayPath, 'elab2arc-metadata');
    if (fs && !fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });

    let conversionMetadata = null;
    const llmDetails = buildMetadataLlmPayload({
      llmRequestedNow: true,
      llmConfig,
      llmModel: llmConfig.modelRequested || root.Elab2ArcLLM?.getSelectedModel?.() || 'unknown',
      llmModelUsed: root.Elab2ArcLLM?.lastUsedModel || llmConfig.modelRequested || 'unknown',
      extractionRes,
      markdown,
      isaError: null
    });

    if (root.Elab2ArcMetadata?.createConversionMetadata) {
      const resolvedPrompt = buildResolvedMetadataPrompt({ llmRequestedNow: true, llmDetails, extractionRes });
      conversionMetadata = root.Elab2ArcMetadata.createConversionMetadata({
        elabftw: { experimentId: entryId, title, author, team: teamName, instance, type: entryType },
        llmEnabled: true,
        llmProvider: llmDetails.llmProvider,
        llmMode: llmDetails.llmMode || 'refine',
        llmModel: llmConfig.modelRequested || 'unknown',
        llmModelUsed: llmDetails.resolvedModelUsed || llmConfig.modelRequested || 'unknown',
        prompt: resolvedPrompt,
        promptSections: resolvedPrompt,
        fullPrompt: resolvedPrompt?.full || '',
        apiParams: llmDetails.apiParams,
        chunkInfo: llmDetails.chunkInfo,
        tokenInfo: llmDetails.tokenInfo,
        results: {
          status: 'refined',
          samplesExtracted: normalizedDraft?.samples?.length || 0,
          protocolsExtracted: normalizedDraft?.protocols?.length || 0,
          errors: llmDetails.errors,
          warnings: llmDetails.warnings
        },
        files: {
          protocolPath: `protocols/${protocolFilename}`,
          isaPath: isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx',
          dataFiles: []
        },
        agentTrace: extractionRes?.agentTrace || null,
        tool: buildToolMetadataPayload(),
        startTime: conversionStartTime,
        endTime: Date.now()
      });
      conversionMetadata.userInstructions = userInstructions;
      const refineStreamExcerpt = extractBoundedStreamExcerpt(ctx.entryKey || makePipelineSessionKey({ sourceType: ctx.sourceType, entryType: ctx.entryType, entryId: ctx.entryId }));
      if (refineStreamExcerpt && conversionMetadata.llm) {
        conversionMetadata.llm.streamExcerpt = refineStreamExcerpt;
      }
      await syncProjectMemoryToArc({ fs, git, gitRoot });
      const savedPath = root.Elab2ArcMetadata.saveMetadataToARC
        ? await root.Elab2ArcMetadata.saveMetadataToARC(conversionMetadata, baseAssayPath)
        : null;
      if (savedPath && git?.add) {
        await git.add({ fs, dir: gitRoot, filepath: toRepoRelPathSafe(gitRoot, savedPath) }).catch(() => {});
        const latestPath = memfsPathJoin(metaDir, 'latest.json');
        if (fs.existsSync(latestPath)) {
          await git.add({ fs, dir: gitRoot, filepath: toRepoRelPathSafe(gitRoot, latestPath) }).catch(() => {});
        }
      }
    } else if (fs) {
      conversionMetadata = {
        schema: 'elab2arc-metadata/1',
        refinedAt: new Date().toISOString(),
        source: { elabftw: { experimentId: entryId, title, type: entryType, instance } },
        results: {
          status: 'refined',
          samplesExtracted: normalizedDraft?.samples?.length || 0,
          protocolsExtracted: normalizedDraft?.protocols?.length || 0
        },
        userInstructions
      };
      const latestPath = memfsPathJoin(metaDir, 'latest.json');
      await fs.promises.writeFile(latestPath, JSON.stringify(conversionMetadata, null, 2) + '\n');
      if (git?.add) {
        await git.add({ fs, dir: gitRoot, filepath: toRepoRelPathSafe(gitRoot, latestPath) }).catch(() => {});
      }
    }
    if (conversionMetadata && root.displayConversionMetadata) {
      try { root.displayConversionMetadata(conversionMetadata); } catch (_) {}
    }

    let syncRecord = ctx.prevSyncRecord || null;
    const syncPath = memfsPathJoin(metaDir, 'sync.json');
    if (fs && fs.existsSync(syncPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
        syncRecord = {
          ...parsed,
          ...(currIsaSnapshot ? { isa: currIsaSnapshot } : {}),
          llm: true,
          llmRequested: true,
          llmModel: llmDetails.resolvedModelUsed || llmConfig.modelRequested || parsed.llmModel,
          llmModelRequested: llmConfig.modelRequested || parsed.llmModelRequested,
          llmProvider: llmDetails.llmProvider || llmConfig.provider || parsed.llmProvider,
          convertedAt: new Date().toISOString()
        };
        await fs.promises.writeFile(syncPath, JSON.stringify(syncRecord, null, 2) + '\n');
        if (git?.add) {
          await git.add({ fs, dir: gitRoot, filepath: toRepoRelPathSafe(gitRoot, syncPath) }).catch(() => {});
        }
      } catch (_) {}
    }

    return { conversionMetadata, syncRecord };
  }

  async function commitAndPushRefinedEntry({ ctx, specificFileUrl, syncRecord, instruction }) {
    const { fs, git, gitRoot, arcName, baseAssayPath, isStudy, protocolFilename, entryId, title, assayId, author, email, teamName, instance, entryType, gitlabURL, datahubtoken } = ctx;
    const pushFn = deps.commitPush || root.commitPush;
    if (typeof pushFn === 'function' && gitlabURL && datahubtoken) {
      await pushFn(
        datahubtoken, gitlabURL, author, email, arcName, gitRoot, entryId, title,
        assayId, isStudy, 0, baseAssayPath.replace(gitRoot, ''),
        protocolFilename, teamName, String(instance || '').replace('api/v2/', ''),
        0, 1, entryType, specificFileUrl, syncRecord
      );
      return;
    }
    if (git && typeof git.commit === 'function' && fs && gitRoot) {
      const summary = String(instruction || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      await git.commit({
        fs,
        dir: gitRoot,
        author: {
          name: root.userId?.name || author || 'elab2arc',
          email: root.userId?.commit_email || email || 'elab@dataplan.top'
        },
        message: `refactor: Refine ARC extraction for ${title || assayId}${summary ? ` (${summary})` : ''}\n\nGenerated by elab2ARC`
      });
    }
  }

  async function persistRefinedEntryFiles({
    ctx, llmData, extractionRes, markdown, instruction, quotes, session, conversionStartTime, llmConfig
  }) {
    const { fs, git, gitRoot, baseAssayPath, isStudy, assayId, protocolFilename, title, entryType, email, firstName, lastName, teamName, gitlabURL, prevSyncRecord } = ctx;
    const protoDir = memfsPathJoin(baseAssayPath, 'protocols');
    const dataDir = memfsPathJoin(baseAssayPath, isStudy ? 'resources' : 'dataset');
    if (fs && !fs.existsSync(protoDir)) fs.mkdirSync(protoDir, { recursive: true });
    if (fs && !fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

    const normalizedDraft = deps.normalizeAndCacheLLMData
      ? deps.normalizeAndCacheLLMData(llmData, `${ctx.sourceType}|${entryType}|${ctx.entryId}`, assayId, title, { entryType, instance: ctx.instance })
      : llmData;

    const jsonFilename = ctx.jsonFilename
      || (/\.json$/i.test(protocolFilename)
        ? protocolFilename
        : protocolFilename.replace(/\.altinput\.md$/i, '.elab2arc.json').replace(/\.md$/i, '.json'));
    const jsonFullPath = memfsPathJoin(protoDir, jsonFilename);
    const jsonRelPath = toRepoRelPathSafe(gitRoot, jsonFullPath);
    let jsonStatus = 'modified';
    let jsonDiff = null;
    let jsonBaselinePath = jsonRelPath;
    if (root.Elab2ArcFsService?.resolveHeadBaseline && git) {
      const jsonBase = await root.Elab2ArcFsService.resolveHeadBaseline({
        fs, git, gitRoot, targetRelPath: jsonRelPath, prevSyncRecord,
        fallbackSubdir: 'protocols', fallbackPattern: /\.(elab2arc|altinput)\.json$/i
      });
      const jsonCls = root.Elab2ArcFsService.classifyJsonAgainstHead({
        baseline: jsonBase, nextJson: normalizedDraft, diffJson: root.Elab2ArcSync?.diffJson
      });
      jsonStatus = jsonCls.status;
      jsonDiff = jsonCls.diff;
      jsonBaselinePath = jsonCls.baselinePath;
    }
    await fs.promises.writeFile(jsonFullPath, JSON.stringify(normalizedDraft, null, 2));
    if (git?.add) await git.add({ fs, dir: gitRoot, filepath: jsonRelPath }).catch(() => {});

    if (typeof root.generateLLMGraphHTML === 'function') {
      try {
        const htmlPath = memfsPathJoin(protoDir, protocolFilename.replace(/\.md$/i, '.graph.html'));
        await fs.promises.writeFile(htmlPath, root.generateLLMGraphHTML(normalizedDraft, title || assayId));
        if (git?.add) await git.add({ fs, dir: gitRoot, filepath: toRepoRelPathSafe(gitRoot, htmlPath) }).catch(() => {});
      } catch (_) {}
    }

    let currIsaSnapshot = null;
    let isaStatus = 'none';
    let isaDiff = null;
    let isaRelPath = '';
    let isaBaselinePath = '';
    if (root.Elab2ArcISA) {
      const protocolInfo = root.Elab2ArcISA.extractProtocolInfo ? root.Elab2ArcISA.extractProtocolInfo(protoDir) : null;
      const datasetInfo = root.Elab2ArcISA.extractDatasetInfo ? root.Elab2ArcISA.extractDatasetInfo(dataDir) : null;
      const isaRes = await generateAndReconcileExperimentIsa({
        baseAssayPath,
        gitRoot,
        assayId,
        useExistingStructure: false,
        isStudy,
        entryType,
        res: { firstname: firstName, lastname: lastName, team_name: teamName, title },
        email,
        protocolInfo,
        datasetInfo,
        llmData: normalizedDraft,
        prevSyncRecord,
        investigation: null,
        baseProgress: 60
      });
      ({ currIsaSnapshot, isaStatus, isaDiff, isaRelPath, isaBaselinePath } = isaRes);
    }

    const priorMsgs = Array.isArray(session.userMessages) ? session.userMessages : [];
    const trimmedInstr = String(instruction || '').trim();
    const lastPrior = priorMsgs[priorMsgs.length - 1];
    const alreadyRecorded = Boolean(trimmedInstr && lastPrior && String(lastPrior.text || '').trim() === trimmedInstr);
    const currentMsg = {
      text: trimmedInstr,
      quotes: Array.isArray(quotes) ? quotes : [],
      phase: 'post_refine',
      timestamp: new Date().toISOString()
    };
    const userInstructions = (alreadyRecorded || !trimmedInstr ? priorMsgs : [...priorMsgs, currentMsg]).slice(-20);

    const { conversionMetadata, syncRecord } = await writeRefinedMetadataAndSync({
      ctx, normalizedDraft, extractionRes, markdown, currIsaSnapshot, userInstructions, conversionStartTime, llmConfig
    });

    const diffHtml = root.Elab2ArcTables?.renderChangedEntryDiffHtml
      ? root.Elab2ArcTables.renderChangedEntryDiffHtml({
          mdStatus: 'unchanged', isaStatus, isaDiff, isaRelPath, isaBaselinePath, currIsaSnapshot,
          jsonStatus, jsonDiff, jsonRelPath, jsonBaselinePath, currJson: normalizedDraft
        })
      : '';

    const gitName = gitlabURL ? gitlabURL.replace(/\.git$/i, '') : '';
    const specificFileUrl = (gitName && deps.buildRepoFileUrl)
      ? deps.buildRepoFileUrl(gitName, getBranch(), jsonRelPath)
      : (session.fileUrl || '');

    await commitAndPushRefinedEntry({ ctx, specificFileUrl, syncRecord, instruction });

    return { normalizedDraft, conversionMetadata, syncRecord, diffHtml, specificFileUrl };
  }

  function extractDraftWarningSummary(draft, markdown, fallbackList) {
    const validator = root.Elab2ArcAgent?.validateLlmDataDraft;
    if (draft && typeof validator === 'function') {
      try {
        const res = validator(draft, markdown || '');
        const list = Array.isArray(res?.warnings) ? res.warnings : [];
        const codes = list.map((w) => String(w?.code || w?.message || w || '').trim()).filter(Boolean);
        return { count: list.length, codes };
      } catch (_) {}
    }
    if (Array.isArray(fallbackList)) {
      const codes = fallbackList.map((w) => String(typeof w === 'string' ? w : (w?.code || w?.message || '')).trim()).filter(Boolean);
      return { count: fallbackList.length, codes };
    }
    return { count: null, codes: [] };
  }

  function computeRefinementWarningDelta({ existingDraft, nextDraft, markdown, prevMetadata, extractionRes }) {
    const before = extractDraftWarningSummary(existingDraft, markdown, prevMetadata?.results?.warnings);
    const afterFallback = extractionRes?.agentReport?.validation?.warnings || extractionRes?.agentTrace?.warnings;
    const after = extractDraftWarningSummary(nextDraft, markdown, afterFallback);
    const afterSet = new Set(after.codes);
    const resolvedCodes = before.codes.filter((c) => !afterSet.has(c));
    return {
      warningsBefore: before.count,
      warningsAfter: after.count,
      resolvedCodes,
      remainingCodes: after.codes
    };
  }

  async function refineConvertedEntry({ entryKey, instruction, quotes = [], formattedInstruction = '', historyId = null } = {}) {
    if (root._conversionRunning) {
      deps.showWarningToast?.('Please wait until the active conversion finishes before refining.');
      return { ok: false, reason: 'busy' };
    }
    const sessionStore = root.Elab2ArcAgentSessionStore;
    const session = sessionStore?.getSession ? sessionStore.getSession(entryKey) : null;
    if (!session) {
      deps.showWarningToast?.('No saved conversion session found for this entry.');
      return { ok: false, reason: 'session_not_found' };
    }
    const refText = String(
      formattedInstruction ||
      (sessionStore?.formatQuotedInstruction ? sessionStore.formatQuotedInstruction(instruction, quotes) : instruction) ||
      ''
    ).trim();
    if (!refText) {
      return { ok: false, reason: 'empty_instruction' };
    }

    const llmConfig = root.Elab2ArcStore?.getState?.()?.getLlmExecutionConfig
      ? root.Elab2ArcStore.getState().getLlmExecutionConfig()
      : { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'auto', aiFlags: {} };
    if (!llmConfig.enabled) {
      deps.showWarningToast?.('Enable AI / LLM in Step 3 before refining this conversion.');
      return { ok: false, reason: 'llm_disabled' };
    }

    const ctx = resolveRefinementContext(session);
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    root._conversionRunning = true;
    root._activeBatchAbortController = abortCtrl;
    const conversionStartTime = Date.now();
    setBatchRunningControls(true);
    setStatusModalHeaderBadge('✨ Refining…', 'primary');
    sessionStore?.upsertSession?.(entryKey, { status: 'running', updatedAt: Date.now() });

    let agentUiCtrl = ensureAgentPanelController(true);
    const runRefineBody = async () => {
      try {
        const markdown = await ensureRefinementWorkspaceAndMarkdown(ctx, session);
        const existingDraft = session.draft || await readExistingDraftFromArc({
          fs: ctx.fs, git: ctx.git, gitRoot: ctx.gitRoot,
          baseAssayPath: ctx.baseAssayPath, protocolFilename: ctx.protocolFilename, prevSyncRecord: ctx.prevSyncRecord
        });
        const learnedPreferences = sessionStore?.buildLearnedPreferencesPromptBlock?.() || '';
        const dataDir = memfsPathJoin(ctx.baseAssayPath, ctx.isStudy ? 'resources' : 'dataset');

        updateUnifiedProgress({ text: `✨ Refining <b>${escapeHtml(ctx.title)}</b> with user instruction…`, pct: 20 });

        const extractionRes = await root.Elab2ArcEntryExtraction.runEntryExtraction({
          llmConfig,
          markdown: markdown || `Refine existing ARC extraction for ${ctx.title}.`,
          assayId: ctx.assayId,
          elabid: ctx.entryId,
          entryType: ctx.entryType,
          instance: ctx.instance,
          protocolMetadata: {
            protocolFilename: ctx.protocolFilename,
            protocolPath: toRepoRelPathSafe(ctx.gitRoot, memfsPathJoin(ctx.baseAssayPath, 'protocols', ctx.protocolFilename)),
            assayId: ctx.assayId
          },
          gitRoot: ctx.gitRoot,
          datasetPath: dataDir,
          baseProgress: 20,
          existingDraft,
          refinementInstruction: refText,
          learnedPreferences,
          bypassPreviewCache: true,
          fs: ctx.fs,
          edgeOcr: root.Elab2ArcEdgeOCR || null,
          agent: root.Elab2ArcAgent || null,
          llm: root.Elab2ArcLLM || null,
          dmpBridge: root.Elab2ArcDmpBridge || null,
          signal: abortCtrl ? abortCtrl.signal : null,
          createAbortError: createUserAbortError,
          onInfo: (msg, pct) => updateUnifiedProgress({ text: msg, pct }),
          onToast: (msg, level) => deps.showToast?.(msg, level),
          onAgentStart: ({ steering, onStopLlm }) => {
            root._elab2arcActiveSteering = steering || null;
            agentUiCtrl = ensureAgentPanelController(true);
            agentUiCtrl?.attachRun?.({
              steering,
              onStopLlm,
              sessionKey: entryKey,
              title: ctx.title,
              sourceType: ctx.sourceType,
              entryType: ctx.entryType,
              entryId: ctx.entryId,
              protocolText: markdown
            });
          },
          onAgentEnd: () => { root._elab2arcActiveSteering = null; },
          onAgentEvent: (ev) => { agentUiCtrl?.handleEvent?.(ev); }
        });

        if (!extractionRes || !extractionRes.llmData) {
          const failMsg = extractionRes?.failReason || 'Refinement returned no updated ISA draft.';
          sessionStore?.upsertSession?.(entryKey, { status: 'failed', updatedAt: Date.now() });
          setStatusModalHeaderBadge('⚠ Refine Failed', 'danger');
          updateUnifiedProgress({ text: `⚠️ Refinement failed for <b>${escapeHtml(ctx.title)}</b>: ${escapeHtml(failMsg)}`, pct: 100 });
          agentUiCtrl?.enterPostConversionMode?.(entryKey);
          return { ok: false, reason: failMsg };
        }

        const persisted = await persistRefinedEntryFiles({
          ctx, llmData: extractionRes.llmData, extractionRes, markdown, instruction, quotes, session, conversionStartTime, llmConfig
        });

        const warningDelta = computeRefinementWarningDelta({
          existingDraft,
          nextDraft: persisted.normalizedDraft,
          markdown,
          prevMetadata: session.metadata,
          extractionRes
        });

        sessionStore?.upsertSession?.(entryKey, {
          status: 'refined',
          draft: persisted.normalizedDraft,
          metadata: persisted.conversionMetadata,
          diffHtml: persisted.diffHtml,
          fileUrl: persisted.specificFileUrl || session.fileUrl || '',
          updatedAt: Date.now()
        });

        if (typeof warningDelta.warningsBefore === 'number' || typeof warningDelta.warningsAfter === 'number') {
          agentUiCtrl?.recordWarningFeedback?.({
            sessionKey: entryKey,
            historyId,
            instruction,
            warningsBefore: warningDelta.warningsBefore,
            warningsAfter: warningDelta.warningsAfter,
            resolvedCodes: warningDelta.resolvedCodes,
            remainingCodes: warningDelta.remainingCodes
          });
        } else if (historyId) {
          sessionStore?.updatePromptHistoryImpact?.(historyId, warningDelta);
        }

        if (persisted.diffHtml || persisted.specificFileUrl) {
          agentUiCtrl?.recordEntryChanges?.({
            sessionKey: entryKey,
            title: ctx.title,
            entryLabel: `${ctx.sourceType === 'kadi4mat' ? 'Kadi4Mat' : (ctx.sourceType === 'file' ? 'File' : (ctx.entryType === 'resource' ? 'Resource' : 'Experiment'))} #${ctx.entryId} (Refined)`,
            fileUrl: persisted.specificFileUrl || '',
            diffHtml: persisted.diffHtml
          });
        }

        agentUiCtrl?.renderEntrySwitcher?.();
        agentUiCtrl?.enterPostConversionMode?.(entryKey);
        setStatusModalHeaderBadge('✓ Refined', 'success');
        const warnSuffix = (typeof warningDelta.warningsBefore === 'number' && typeof warningDelta.warningsAfter === 'number')
          ? ` (warnings: ${warningDelta.warningsBefore} → ${warningDelta.warningsAfter})`
          : '';
        updateUnifiedProgress({
          text: `✓ Refined and updated ARC for <b>${escapeHtml(ctx.title)}</b>${escapeHtml(warnSuffix)}`,
          pct: 100,
          links: persisted.specificFileUrl ? [{ label: '🔗 View ARC', url: persisted.specificFileUrl }] : null
        });
        deps.showSuccessToast?.(`✓ Refined "${ctx.title}" and updated ARC.${warnSuffix}`);
        return {
          ok: true,
          entryKey,
          draft: persisted.normalizedDraft,
          metadata: persisted.conversionMetadata,
          diffHtml: persisted.diffHtml,
          fileUrl: persisted.specificFileUrl,
          warningDelta
        };
      } catch (err) {
        const msg = err?.message || String(err);
        sessionStore?.upsertSession?.(entryKey, { status: 'failed', updatedAt: Date.now() });
        setStatusModalHeaderBadge('✗ Refine Error', 'danger');
        updateUnifiedProgress({ text: `✗ Refinement error: ${escapeHtml(msg)}`, pct: 100 });
        agentUiCtrl?.enterPostConversionMode?.(entryKey);
        deps.showErrorToast?.(`Refinement failed: ${msg}`);
        return { ok: false, reason: msg, error: err };
      } finally {
        root._conversionRunning = false;
        root._activeBatchAbortController = null;
        root._elab2arcActiveSteering = null;
        setBatchRunningControls(false);
      }
    };
    return runGuarded('elabftw-refine', runRefineBody);
  }

  function makePipelineSessionKey({ sourceType, entryType, entryId }) {
    if (root.Elab2ArcAgentSessionStore?.makeSessionKey) {
      return root.Elab2ArcAgentSessionStore.makeSessionKey({ sourceType, entryType, entryId });
    }
    return `${sourceType || 'elabftw'}:${entryType || 'experiment'}:${String(entryId ?? '')}`;
  }

  function recordPipelineSession({
    sessionKey, sourceType, entryType, entryId, title, assayId, status,
    protocolText, draft, metadata, diffHtml, fileUrl, arcContext
  }) {
    if (!root.Elab2ArcAgentSessionStore?.upsertSession) return;
    const activeBatchId = root.Elab2ArcAgentSessionStore.getCurrentBatchId?.() || null;
    root.Elab2ArcAgentSessionStore.upsertSession(sessionKey, {
      sourceType,
      entryType,
      entryId: String(entryId ?? ''),
      title,
      assayId,
      status,
      ...(activeBatchId ? { batchId: activeBatchId } : {}),
      protocolText,
      draft,
      metadata,
      diffHtml,
      fileUrl,
      arcContext,
      updatedAt: Date.now()
    });
  }

  async function enterPostConversionWorkspace({ fs, gitRoot, arcName }) {
    if (root.Elab2ArcAgentSessionStore?.loadSessionsFromArcMemfs && fs && gitRoot) {
      try {
        await root.Elab2ArcAgentSessionStore.loadSessionsFromArcMemfs({ fs, gitRoot, arcName });
      } catch (_) {}
    }
    const sessions = root.Elab2ArcAgentSessionStore?.listSessions?.() || [];
    const panelCtrl = ensureAgentPanelController(sessions.length > 0);
    panelCtrl?.renderEntrySwitcher?.();
    panelCtrl?.enterPostConversionMode?.();
  }

  async function processExperiment(completedEntries, totalEntries, elabid, params, res, users, datahubURL, arcDir, instance, entryType, investigation = null) {
    const fs = getFs();
    const git = getGit();
    const baseProgress = (completedEntries / totalEntries) * 90;
    deps.updateInfo?.(`Processing entry ${completedEntries + 1}/${totalEntries}: <b>${elabid}</b>`, baseProgress);

    const assayId = formatAssayId(res.title);
    const user = Array.isArray(users) ? users.find(e => e.fullname === res.fullname) : null;
    const email = user?.email || '';
    const sessionKey = makePipelineSessionKey({ sourceType: 'elabftw', entryType, entryId: String(elabid) });

    const prep = await prepareExperimentProtocolAndFiles({
      totalEntries, elabid, params, res, datahubURL, arcDir, instance, entryType, assayId, baseProgress
    });
    const {
      markdown, cleanedRawProtocolBody, gitName, gitRoot, baseAssayPath, useExistingStructure,
      isStudy, dataFolderName, protocolPath, datasetPath, protocolFilename, prevSyncRecord, mdStatus
    } = prep;

    const conversionStartTime = Date.now();
    const storeState = root.Elab2ArcStore.getState();
    const llmConfig = storeState.getLlmExecutionConfig();
    const isImproveMode = storeState.unchangedHandling === 'improve';
    const hasProtocolText = Boolean(markdown && markdown.trim());

    let llmData = null;
    let lastAgentTrace = null;
    let extractionRes = null;
    let isaCaughtError = null;
    let jsonStatus = 'none', jsonDiff = null, jsonRelPath = '', jsonBaselinePath = '';
    let currIsaSnapshot = null, isaStatus = 'none', isaDiff = null, isaRelPath = '', isaBaselinePath = '';

    try {
      const isaProtocolPath = protocolPath || memfsPathJoin(baseAssayPath, 'protocols');
      const isaDataPath = datasetPath || memfsPathJoin(baseAssayPath, dataFolderName);
      const protocolInfo = root.Elab2ArcISA.extractProtocolInfo(isaProtocolPath);
      const datasetInfo = root.Elab2ArcISA.extractDatasetInfo(isaDataPath);

      if (llmConfig.enabled) {
        let agentUiCtrl = null;
        const extMod = root.Elab2ArcEntryExtraction;
        const entryInstance = params.instance || instance || '';
        const entryContentHash = extMod?.computeEntryContentHash ? extMod.computeEntryContentHash(cleanedRawProtocolBody, res.metadata_decoded) : '';
        const previewCacheKey = extMod?.makePreviewCacheKey ? extMod.makePreviewCacheKey({ id: elabid, entryType, instance: entryInstance }) : String(elabid);
        const cachedPreviewMatch = extMod?.findPreviewCacheEntry
          ? extMod.findPreviewCacheEntry(root._previewLLMCache, { id: elabid, entryType, instance: entryInstance })
          : (root._previewLLMCache?.[elabid] ? { key: String(elabid), entry: root._previewLLMCache[elabid] } : null);
        const existingDraft = isImproveMode
          ? await readExistingDraftFromArc({ fs, git, gitRoot, baseAssayPath, protocolFilename, prevSyncRecord })
          : null;
        const learnedPreferences = root.Elab2ArcAgentSessionStore?.buildLearnedPreferencesPromptBlock?.() || '';

        extractionRes = await root.Elab2ArcEntryExtraction.runEntryExtraction({
          llmConfig, markdown, assayId, elabid, entryType,
          instance: entryInstance, contentHash: entryContentHash, requireContentHash: true,
          protocolMetadata: { protocolFilename, protocolPath: `${deps.toRepoRelPath(gitRoot, baseAssayPath)}/protocols/${protocolFilename}`, assayId },
          gitRoot, datasetPath: isaDataPath, baseProgress,
          cachedPreview: cachedPreviewMatch ? cachedPreviewMatch.entry : null,
          existingDraft,
          learnedPreferences,
          bypassPreviewCache: Boolean(existingDraft),
          fs, edgeOcr: root.Elab2ArcEdgeOCR || null, agent: root.Elab2ArcAgent || null,
          llm: root.Elab2ArcLLM || null, dmpBridge: root.Elab2ArcDmpBridge || null,
          pendingLaunchDmp: root._pendingLaunchDmp || null,
          signal: root._activeBatchAbortController ? root._activeBatchAbortController.signal : null,
          createAbortError: createUserAbortError,
          fetchLinkedEntry: async (linkedId, linkedType) => {
            const raw = await deps.fetchElabJSON(params.elabtoken, `${linkedType === 'resource' ? 'items' : 'experiments'}/${linkedId}`, params.instance);
            return { title: raw?.title || '', body: raw?.body || '' };
          },
          extraSecrets: [params.elabtoken, params.datahubtoken],
          onInfo: (msg, pct) => deps.updateInfo?.(msg, pct),
          onToast: (msg, level) => deps.showToast?.(msg, level),
          onAgentStart: ({ steering, onStopLlm }) => {
            root._elab2arcActiveSteering = steering || null;
            agentUiCtrl = ensureAgentPanelController(true);
            agentUiCtrl?.attachRun?.({
              steering,
              onStopLlm,
              sessionKey,
              title: res.title || assayId,
              sourceType: 'elabftw',
              entryType,
              entryId: String(elabid),
              protocolText: markdown
            });
          },
          onAgentEnd: () => { root._elab2arcActiveSteering = null; },
          onAgentEvent: (ev) => { if (agentUiCtrl) agentUiCtrl.handleEvent(ev); }
        });

        llmData = extractionRes.llmData;
        if (extractionRes.agentTrace) lastAgentTrace = extractionRes.agentTrace;
        if (extractionRes.agentReport) {
          if (!Array.isArray(root._lastAgentReports)) root._lastAgentReports = [];
          root._lastAgentReports.push({ entry: `${entryType} ${elabid}`, ...extractionRes.agentReport });
        }

        if (llmData) {
          const persisted = await persistExperimentLlmArtifacts({
            llmData, previewCacheKey, baseAssayPath, gitRoot, protocolFilename, prevSyncRecord,
            elabid, assayId, res, baseProgress, entryType, entryInstance, entryContentHash
          });
          ({ llmData, jsonStatus, jsonDiff, jsonRelPath, jsonBaselinePath } = persisted);
        } else if (extractionRes.llmStoppedByUser) {
          deps.updateInfo?.(`⏹ LLM stopped by user — proceeding directly to update ARC &amp; DataHub for: <b>${assayId}</b>`, baseProgress + 0.5);
        } else if (hasProtocolText) {
          const llmFailReason = extractionRes.failReason || 'Model returned empty or unparseable JSON';
          console.warn('[ISA Gen] LLM extraction returned no data:', llmFailReason);
          deps.updateInfo?.(`⚠️ LLM extraction failed (${escapeHtml(llmFailReason)}), using default structure for: <b>${escapeHtml(assayId)}</b>`, baseProgress + 0.5);
          recordBatchLlmFailure({ entryType, id: elabid, assayId, title: res.title || assayId, reason: llmFailReason, previewCacheKey });
        }
      }

      const isaRes = await generateAndReconcileExperimentIsa({
        baseAssayPath, gitRoot, assayId, useExistingStructure, isStudy, entryType, res, email,
        protocolInfo, datasetInfo, llmData, prevSyncRecord, investigation, baseProgress
      });
      ({ currIsaSnapshot, isaStatus, isaDiff, isaRelPath, isaBaselinePath } = isaRes);
    } catch (isaError) {
      if (isaError && (isaError.isUserAbort || isaError.name === 'AbortError')) {
        throw isaError;
      }
      isaCaughtError = isaError;
      console.error('[ISA Gen] ISA generation failed (experimental feature):', isaError);
      deps.updateInfo?.(`⚠️ ISA generation error for: <b>${escapeHtml(assayId)}</b>`, baseProgress + 0.8);
      recordBatchLlmFailure({ entryType, id: elabid, assayId, title: res.title || assayId, reason: `ISA generation error: ${isaError?.message || isaError}` });
    }

    const { syncRecord, specificFileUrl, conversionMetadata } = await saveExperimentMetadataAndSyncRecord({
      elabid, res, users, params, entryType, isStudy, baseAssayPath, gitRoot, gitName,
      protocolFilename, llmConfig, llmData, hasProtocolText, lastAgentTrace, currIsaSnapshot, conversionStartTime,
      extractionRes, markdown, isaError: isaCaughtError, sessionKey
    });
    await syncProjectMemoryToArc({ fs, git, gitRoot });

    const diffHtml = root.Elab2ArcTables?.renderChangedEntryDiffHtml
      ? root.Elab2ArcTables.renderChangedEntryDiffHtml({
          mdStatus, isaStatus, isaDiff, isaRelPath, isaBaselinePath, currIsaSnapshot,
          jsonStatus, jsonDiff, jsonRelPath, jsonBaselinePath, currJson: llmData
        })
      : '';
    if (diffHtml || specificFileUrl) {
      const panelCtrl = ensureAgentPanelController(true);
      panelCtrl?.recordEntryChanges?.({
        sessionKey,
        title: res.title || assayId,
        entryLabel: `${entryType === 'resource' ? 'Resource' : 'Experiment'} #${elabid}`,
        fileUrl: specificFileUrl || '',
        diffHtml
      });
    }

    const sessionStatus = llmData
      ? 'done'
      : (extractionRes?.llmStoppedByUser ? 'stopped' : (llmConfig.enabled && hasProtocolText ? 'failed' : 'done'));
    recordPipelineSession({
      sessionKey,
      sourceType: 'elabftw',
      entryType,
      entryId: String(elabid),
      title: res.title || assayId,
      assayId,
      status: sessionStatus,
      protocolText: markdown,
      draft: llmData,
      metadata: conversionMetadata,
      diffHtml,
      fileUrl: specificFileUrl || '',
      arcContext: {
        arcName: arcDir,
        gitRoot,
        gitlabURL: datahubURL,
        baseAssayPath,
        targetRelPath: toRepoRelPathSafe(gitRoot, baseAssayPath),
        protocolFilename,
        assayId,
        isStudy,
        sourceType: 'elabftw',
        entryType,
        entryId: String(elabid),
        title: res.title || assayId,
        instance: params.instance || instance || '',
        author: res.fullname || '',
        firstName: res.firstname || '',
        lastName: res.lastname || '',
        email,
        teamName: res.team_name || '',
        prevSyncRecord: syncRecord || prevSyncRecord || null
      }
    });

    finalizeExperimentDisplay(baseProgress, totalEntries, specificFileUrl);
    await deps.commitPush(
      params.datahubtoken, datahubURL, res.fullname, email, arcDir, gitRoot, elabid, res.title,
      assayId, isStudy, res.uploads?.length || 0, baseAssayPath.replace(gitRoot, ''),
      protocolFilename, res.team_name, params.instance.replace('api/v2/', ''),
      completedEntries, totalEntries, entryType, specificFileUrl, syncRecord
    );
    return syncRecord;
  }

  async function ensureBatchSkeletonAndInvestigation(gitRoot, arcName) {
    const fs = getFs();
    const git = getGit();
    if (root.ArcSkeletonService && root.ArcSkeletonService.isSelfHealEnabled()) {
      try {
        const skeletonResult = await root.ArcSkeletonService.ensureArcSkeleton(fs, git, gitRoot);
        if (skeletonResult.created.length > 0) {
          console.log(`[ArcSkeleton] Created missing top-level folder(s): ${skeletonResult.created.join(', ')}`);
        }
        if (skeletonResult.errors.length > 0) {
          console.warn('[ArcSkeleton] Some folders could not be checked/created:', skeletonResult.errors);
        }
      } catch (skeletonError) {
        console.warn('[ArcSkeleton] Skeleton check failed, continuing conversion:', skeletonError);
      }
    }

    const gitlabName = root.userId?.name || '';
    const nameParts = gitlabName.split(' ');
    const investigationMetadata = {
      title: arcName,
      description: `eLabFTW to ARC conversion for ${arcName}`,
      lastName: nameParts.slice(1).join(' ') || nameParts[0] || '',
      firstName: nameParts[0] || '',
      email: root.userId?.commit_email || '',
      affiliation: ''
    };

    try {
      const investigation = await root.Elab2ArcISA.readOrCreateInvestigation(gitRoot, arcName, investigationMetadata);
      if (investigation) root.Elab2ArcISA.completeInvestigationMetadata(investigation, investigationMetadata);
      return investigation;
    } catch (invError) {
      console.warn('[ISA Gen] Could not initialize investigation:', invError);
      return null;
    }
  }

  async function saveAndPushBatchInvestigation({ gitRoot, investigation, convertedCount, datahubtoken }) {
    if (!investigation) return;
    if (convertedCount === 0) {
      console.log('[ISA Gen] No entry converted in this run - investigation left as is');
      return;
    }
    const fs = getFs();
    const git = getGit();
    try {
      const prevInvBytes = await deps.readHeadFileBytes(gitRoot, 'isa.investigation.xlsx');
      const invIsaPath = await root.Elab2ArcISA.saveInvestigation(gitRoot, investigation);
      if (!invIsaPath) return;

      const relativeInvPath = invIsaPath.replace(gitRoot, '');
      if (prevInvBytes && root.Elab2ArcSync) {
        const prevInvSnap = await deps.extractIsaSnapshotSafe(null, prevInvBytes, 'investigation');
        const currInvSnap = await deps.extractIsaSnapshotSafe(invIsaPath, null, 'investigation');
        if (prevInvSnap && currInvSnap && !root.Elab2ArcSync.diffIsa(prevInvSnap, currInvSnap).changed) {
          fs.writeFileSync(invIsaPath, prevInvBytes);
          console.log('[ISA Gen] isa.investigation.xlsx semantically unchanged vs. HEAD — skipped binary rewrite');
        }
      }
      await git.add({ fs, dir: gitRoot, filepath: relativeInvPath });

      const invStatus = await git.status({ fs, dir: gitRoot, filepath: relativeInvPath });
      if (invStatus === 'unmodified') return;

      const author = {
        name: root.userId?.name || 'elab2arc',
        email: root.userId?.commit_email || 'elab@dataplan.top'
      };
      await git.commit({
        fs, dir: gitRoot, author,
        message: 'chore: Update isa.investigation.xlsx with study/assay linkages\n\nInvestigation updated with proper ARCtrl linkages to studies and assays\nGenerated by elab2ARC'
      });

      if (!datahubtoken) return;
      try {
        const isaPushStrategy = deps.getGitProxyStrategy();
        const isaBranch = await git.currentBranch({ fs, dir: gitRoot });
        await deps.safePushToRemote({
          dir: gitRoot,
          ref: isaBranch,
          corsProxy: isaPushStrategy.useProxy ? deps.getGitProxy() : undefined,
          datahubtoken,
          author
        });
      } catch (pushError) {
        console.warn('[ISA Gen] Could not push investigation:', pushError);
      }
    } catch (invError) {
      console.warn('[ISA Gen] Could not save/commit investigation:', invError);
    }
  }

  async function finalizeBatchSuccess({
    params, gitlabURL, arcName, gitRoot, canonicalArcKey,
    totalEntries, completedEntries, convertedEntries, skippedUnchanged, convertedSyncRecords,
    llmFailedEntries = []
  }) {
    const fs = getFs();
    const git = getGit();
    const arcWebUrl = (gitlabURL || '').replace(/\.git$/, '');
    const finalFileUrl = root._lastConversionFileUrl || arcWebUrl;
    const traceChangesUrl = deps.deriveTraceChangesUrl(arcWebUrl || finalFileUrl);
    const successLinks = [
      ...(finalFileUrl ? [{ label: '🔗 View ARC', url: finalFileUrl }] : []),
      ...(traceChangesUrl ? [{ label: '🕒 Trace Changes', url: traceChangesUrl }] : [])
    ];

    const requestedEntries = [
      ...(params.elabidList.elabExperimentid || []).filter(Boolean).map(id => `experiment ${id}`),
      ...(params.elabidList.elabResourceid || []).filter(Boolean).map(id => `resource ${id}`)
    ];
    const hasLlmFailures = Array.isArray(llmFailedEntries) && llmFailedEntries.length > 0;
    root._lastLlmFailedEntries = hasLlmFailures ? [...llmFailedEntries] : [];
    root._lastConversionResult = {
      finishedAt: new Date().toISOString(),
      arcName,
      converted: convertedEntries,
      skippedUnchanged: [...skippedUnchanged],
      failed: requestedEntries.filter(e => !convertedEntries.includes(e) && !skippedUnchanged.includes(e)),
      ...(hasLlmFailures ? { llmFailed: [...llmFailedEntries] } : {}),
      ...(Array.isArray(root._lastAgentReports) && root._lastAgentReports.length ? { agentReports: [...root._lastAgentReports] } : {})
    };

    if (typeof deps.emitAgentFeedback === 'function') {
      let profileSummary = null;
      try {
        if (root.Elab2ArcDmpBridge && typeof root.Elab2ArcDmpBridge.buildArcIsaProfileFromMemfs === 'function') {
          const p = await root.Elab2ArcDmpBridge.buildArcIsaProfileFromMemfs({ fsImpl: fs, repoRoot: gitRoot });
          profileSummary = {
            title: p.title, studies: p.studies.length, assays: p.assays.length,
            terms: p.terms.length, declared_ontologies: p.declared_ontologies, has_license: p.has_license
          };
        }
      } catch (_) {}
      const statusFeedbackEl = document.getElementById('statusAgentFeedbackNotice');
      if (statusFeedbackEl) statusFeedbackEl.replaceChildren();
      await deps.emitAgentFeedback('convert_entries', {
        ok: root._lastConversionResult.failed.length === 0 && !hasLlmFailures,
        ...root._lastConversionResult,
        ...(profileSummary ? { arc_isa_profile_summary: profileSummary } : {})
      }, statusFeedbackEl).catch(() => {});
    }

    const completionMessage = deps.formatConversionCompletionMessage({
      convertedCount: convertedEntries.length,
      skippedCount: skippedUnchanged.length,
      failedCount: root._lastConversionResult.failed.length,
      totalEntries
    });
    root._lastConversionResult.message = hasLlmFailures
      ? `${completionMessage} (${llmFailedEntries.length} LLM extraction failed — used default structure)`
      : completionMessage;
    deps.updateInfo?.(
      hasLlmFailures
        ? `⚠️ ${escapeHtml(completionMessage)} (${llmFailedEntries.length} LLM extraction failed — click "Retry LLM" to retry)`
        : `✓ ${completionMessage}`,
      100,
      successLinks
    );
    if (hasLlmFailures) {
      showLlmFailureUI(llmFailedEntries, totalEntries);
    } else {
      hideLlmFailureUI();
      setStatusModalHeaderBadge('✓ Done', 'success');
      const pbarLabel = document.getElementById('pbarLabel');
      if (pbarLabel) {
        pbarLabel.innerHTML = `<strong style="color: #28a745; font-size: 1.1em;">✓ ${escapeHtml(completionMessage)}</strong>`;
      }
    }

    if (root.Elab2ArcConversionRunner && typeof root.Elab2ArcConversionRunner.reconcilePostPushCache === 'function') {
      await root.Elab2ArcConversionRunner.reconcilePostPushCache({
        store: root.Elab2ArcStore,
        workspaceManager: deps.getWorkspaceManager(),
        arcKey: canonicalArcKey,
        arcName,
        fs,
        git,
        convertedSyncRecords,
        convertedCount: convertedEntries.length
      });
    }
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().finishConversionJob?.({
        phase: 'completed',
        completedEntries,
        convertedCount: convertedEntries.length,
        skippedCount: skippedUnchanged.length,
        failedCount: root._lastConversionResult.failed.length + llmFailedEntries.length
      });
    }
    try {
      root.dispatchEvent(new CustomEvent('elab2arc:conversion-complete', {
        detail: { ...root._lastConversionResult, arcWebUrl, finalFileUrl }
      }));
    } catch (_) {}

    deps.setViewArcBtnState?.(true, finalFileUrl);
    recordBatchHistoryEntry({ statusHTML: deps.getStatusInfo ? deps.getStatusInfo() : '', entryCount: totalEntries, success: !hasLlmFailures, arcName });
    await enterPostConversionWorkspace({ fs, gitRoot, arcName });

    setTimeout(() => {
      if (hasLlmFailures) {
        deps.showWarningToast?.(
          `⚠️ LLM conversion failed for ${llmFailedEntries.length} of ${totalEntries} ${totalEntries === 1 ? 'entry' : 'entries'} (pushed with default structure). Open Conversion Status and click "↻ Retry LLM" to retry.`,
          12000
        );
        return;
      }
      deps.showSuccessToast?.(
        convertedEntries.length === 0 && skippedUnchanged.length > 0
          ? completionMessage
          : (skippedUnchanged.length
            ? `Success! ${convertedEntries.length} of ${totalEntries} eLabFTW entries converted and pushed to ${deps.getShortHostLabel()}; ${skippedUnchanged.length} unchanged ${skippedUnchanged.length === 1 ? 'entry was' : 'entries were'} skipped.`
            : `Success! All ${totalEntries} eLabFTW entries have been converted to ARC format and pushed to ${deps.getShortHostLabel()}.`),
        10000
      );
    }, 500);
  }

  async function handleBatchAbortOrFailure({
    error, batchSignal, arcName, canonicalArcKey, totalEntries, completedEntries, convertedEntries, skippedUnchanged
  }) {
    const store = root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function' ? root.Elab2ArcStore : null;

    if (error?.isUserAbort || batchSignal?.aborted || root._activeBatchContext?.aborted) {
      const ctx = root._activeBatchContext || {};
      const abortReason = ctx.abortReason || error?.message || 'Stopped by user';
      store?.getState().finishConversionJob?.({
        phase: 'aborted',
        completedEntries: convertedEntries.length + skippedUnchanged.length,
        convertedCount: convertedEntries.length,
        skippedCount: skippedUnchanged.length,
        abortReason
      });
      root._lastConversionResult = {
        finishedAt: new Date().toISOString(),
        arcName,
        aborted: true,
        converted: [...convertedEntries],
        skippedUnchanged: [...skippedUnchanged],
        failed: []
      };
      showConversionInterruptedUI({
        completedCount: convertedEntries.length + skippedUnchanged.length,
        totalEntries,
        currentEntryLabel: ctx.currentEntryLabel || '',
        reason: abortReason
      });
      setStatusModalHeaderBadge('⏹ Stopped', 'warning text-dark');
      deps.updateInfo?.(`⏹ Conversion stopped immediately (${convertedEntries.length} converted, ${skippedUnchanged.length} skipped of ${totalEntries}). Click "Restart Current Batch" to resume.`);
      deps.showWarningToast?.('⏹ Conversion stopped immediately. Your selection is preserved — click "Restart Current Batch" to resume.', 8000);
      return;
    }

    console.error('Error processing eLab entries:', error);
    setStatusModalHeaderBadge('✗ Failed', 'danger');
    const pbarLabelErr = document.getElementById('pbarLabel');
    if (pbarLabelErr) {
      pbarLabelErr.innerHTML = `<strong style="color: #b91c1c;">✗ Conversion error: ${escapeHtml(error?.message || 'An unexpected error occurred')}</strong>`;
    }
    const retryModalBtnErr = document.getElementById('statusModalRetryBtn');
    if (retryModalBtnErr) {
      retryModalBtnErr.classList.remove('d-none');
      retryModalBtnErr.disabled = false;
    }
    root._clonedArcKey = '';
    if (store) {
      const stErr = store.getState();
      if (canonicalArcKey) stErr.invalidateArcSyncCache(canonicalArcKey);
      stErr.finishConversionJob?.({
        phase: 'failed',
        completedEntries,
        convertedCount: convertedEntries.length,
        skippedCount: skippedUnchanged.length,
        error: error?.message || String(error)
      });
    }
    root._lastConversionResult = {
      finishedAt: new Date().toISOString(), arcName, error: error.message || String(error),
      converted: [...convertedEntries], skippedUnchanged: [...skippedUnchanged], failed: []
    };
    if (typeof deps.emitAgentFeedback === 'function') {
      const statusFeedbackEl = document.getElementById('statusAgentFeedbackNotice');
      if (statusFeedbackEl) statusFeedbackEl.replaceChildren();
      await deps.emitAgentFeedback('convert_entries', { ok: false, ...root._lastConversionResult }, statusFeedbackEl).catch(() => {});
    }
    const baseStatusHtml = deps.getStatusInfo ? deps.getStatusInfo() : '';
    recordBatchHistoryEntry({
      statusHTML: baseStatusHtml + `<div style="margin-bottom: 8px; padding: 6px; border-left: 3px solid #dc3545; background-color: rgba(220,53,69,0.1);"><span style="color: #dc3545; font-weight: bold;">✗ Error:</span> ${escapeHtml(error.message || 'An unexpected error occurred')}</div>`,
      entryCount: 0,
      success: false,
      arcName
    });
    deps.showErrorToast?.('An unexpected error occurred while processing eLabFTW entries.');
  }

  async function processElabEntries(params, users, gitlabURL, arcName, opts = {}) {
    const skippedUnchanged = [];
    const convertedEntries = [];
    const convertedSyncRecords = [];
    const forceEntries = opts && opts.forceEntries instanceof Set ? opts.forceEntries : null;
    const canonicalArcKey = root.Elab2ArcStoreFactory?.normalizeArcKey
      ? root.Elab2ArcStoreFactory.normalizeArcKey(gitlabURL, arcName)
      : '';
    root._lastConversionResult = null;
    root._lastAgentReports = [];
    root._lastLlmFailedEntries = [];

    const batchAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const batchSignal = batchAbortController ? batchAbortController.signal : null;
    const expIds = Object.values(params.elabidList.elabExperimentid || []).filter(Boolean);
    const resIds = Object.values(params.elabidList.elabResourceid || []).filter(Boolean);
    const totalEntries = expIds.length + resIds.length;
    let completedEntries = 0;

    root._activeBatchAbortController = batchAbortController;
    root._activeBatchContext = {
      totalEntries, completedEntries: 0, currentEntryLabel: '', arcName, aborted: false, abortReason: '', llmFailedEntries: []
    };
    hideConversionInterruptedUI();
    hideLlmFailureUI();
    setBatchRunningControls(true);

    const assertNotAborted = () => {
      if (batchSignal?.aborted || root._activeBatchContext?.aborted) {
        throw createUserAbortError(root._activeBatchContext?.abortReason || 'Stopped by user');
      }
    };

    const indexUsersByFullname = (list) => {
      const map = new Map();
      if (Array.isArray(list)) {
        for (const u of list) {
          if (u && u.fullname && !map.has(u.fullname)) map.set(u.fullname, u);
        }
      }
      return map;
    };
    let usersByFullname = indexUsersByFullname(users);

    try {
      if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
        const st = root.Elab2ArcStore.getState();
        if (typeof st.beginConversionJob === 'function') {
          st.beginConversionJob({ arcKey: canonicalArcKey, arcName, totalEntries, phase: 'converting' });
        } else {
          st.setConversionActive(true);
        }
      }
      deps.updateInfo?.(`Starting conversion of ${totalEntries} entries (${expIds.length} experiments, ${resIds.length} resources)`, 0);

      const gitRoot = arcName.endsWith('/') ? arcName : arcName + '/';
      if (root.Elab2ArcAgentSessionStore?.loadProjectMemoryFromArcMemfs) {
        try { root.Elab2ArcAgentSessionStore.loadProjectMemoryFromArcMemfs({ fs: getFs(), gitRoot, arcName }); } catch (_) {}
      }
      const investigation = await ensureBatchSkeletonAndInvestigation(gitRoot, arcName);

      const batchQueue = [
        ...expIds.map(id => ({ entryType: 'experiment', endpoint: 'experiments', id })),
        ...resIds.map(id => ({ entryType: 'resource', endpoint: 'items', id }))
      ];

      for (const { entryType, endpoint, id: entryId } of batchQueue) {
        assertNotAborted();
        if (root._activeBatchContext) {
          root._activeBatchContext.currentEntryLabel = `${entryType} #${entryId} (${completedEntries + 1}/${totalEntries})`;
        }

        const res = await deps.fetchElabJSON(params.elabtoken, `${endpoint}/${entryId}`, params.instance);
        assertNotAborted();

        if (res.code === 403) {
          deps.handleUnauthorized401?.('elabftw');
          deps.showErrorToast?.(`Authorization failed on eLabFTW ${entryType} id ${entryId}, please check your Elab2ARC account or credentials`);
          completedEntries++;
          continue;
        }

        if (!users) {
          users = await deps.fetchElabJSON(params.elabtoken, 'users', params.instance);
          assertNotAborted();
          if (users.code >= 400) {
            deps.showErrorToast?.('Failed to fetch user data from eLabFTW.');
            completedEntries++;
            continue;
          }
          usersByFullname = indexUsersByFullname(users);
        }

        const extraFields = gitlabURL || res.metadata_decoded?.extra_fields;
        const datahubURL = gitlabURL || deps.gitUrlCheck(extraFields?.datahub_url?.value);
        if (!datahubURL) {
          console.warn(`No valid datahub_url found for ${entryType} ${entryId}`);
          completedEntries++;
          continue;
        }

        if (investigation) {
          root.Elab2ArcISA.addInvestigationContact(investigation, {
            firstName: res.firstname,
            lastName: res.lastname,
            email: usersByFullname.get(res.fullname)?.email || '',
            orcid: res.orcid || '',
            affiliation: res.team_name || ''
          });
        }

        const isForcedRetry = Boolean(forceEntries && forceEntries.has(`${entryType}:${entryId}`));
        const syncCheck = isForcedRetry
          ? null
          : await deps.checkIncrementalSync(gitRoot, arcName, params.instance, entryType, res, users);
        assertNotAborted();
        if (syncCheck && !syncCheck.needsConversion) {
          skippedUnchanged.push(`${entryType} ${entryId}`);
          completedEntries++;
          deps.updateInfo?.(`⏭️ Skipped ${entryType} <b>${entryId}</b> (${res.title}): unchanged in eLabFTW since its last conversion into this ARC`, (completedEntries / totalEntries) * 90);
          continue;
        }

        try {
          const pushedRec = await processExperiment(completedEntries, totalEntries, entryId, params, res, users, datahubURL, arcName, params.instance, entryType, investigation);
          assertNotAborted();
          convertedEntries.push(`${entryType} ${entryId}`);
          if (pushedRec) convertedSyncRecords.push({ record: pushedRec, title: res.title });
        } catch (entryError) {
          if (entryError?.isUserAbort || batchSignal?.aborted) throw entryError;
          console.error(`Failed to process ${entryType} ${entryId}:`, entryError);
          deps.showErrorToast?.(`Skipped eLabFTW ${entryType} ${entryId}: ${entryError.message || entryError}`);
          recordBatchLlmFailure({ entryType, id: entryId, assayId: res.title || String(entryId), title: res.title || '', reason: entryError.message || String(entryError) });
        }
        completedEntries++;
        if (root._activeBatchContext) root._activeBatchContext.completedEntries = completedEntries;
      }
      assertNotAborted();

      await saveAndPushBatchInvestigation({
        gitRoot, investigation, convertedCount: convertedEntries.length, datahubtoken: params.datahubtoken
      });

      await finalizeBatchSuccess({
        params, gitlabURL, arcName, gitRoot, canonicalArcKey,
        totalEntries, completedEntries, convertedEntries, skippedUnchanged, convertedSyncRecords,
        llmFailedEntries: root._activeBatchContext?.llmFailedEntries || []
      });
    } catch (error) {
      await handleBatchAbortOrFailure({
        error, batchSignal, arcName, canonicalArcKey,
        totalEntries, completedEntries, convertedEntries, skippedUnchanged
      });
    } finally {
      root._activeBatchAbortController = null;
      root._activeBatchContext = null;
      setBatchRunningControls(false);
      if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
        root.Elab2ArcStore.getState().setConversionActive(false);
      }
    }
  }

  function validateMultiConvertInputs() {
    const targetPathInput = document.getElementById('targetPath');
    if (!targetPathInput || !targetPathInput.value || targetPathInput.value.trim() === '') {
      deps.showWarningToast?.('Please select an ARC first!<br><br>Go to the ARC tab and select your target ARC from the list.');
      return null;
    }
    const gitlabURL = document.getElementById('gitlabInfo')?.textContent || '';
    if (!gitlabURL || gitlabURL.includes('Please select') || gitlabURL.trim() === '') {
      deps.showWarningToast?.('No ARC selected!<br><br>Please select your ARC from the ARC tab.');
      return null;
    }
    try {
      const url = new URL(gitlabURL);
      if (!url.protocol.startsWith('http')) throw new Error('Invalid protocol');
      if (!gitlabURL.includes('git')) {
        deps.showWarningToast?.('Invalid ARC URL!<br><br>The URL does not appear to be a valid Git repository URL.<br><br>URL: ' + gitlabURL);
        return null;
      }
    } catch (_) {
      deps.showWarningToast?.('Invalid ARC URL format!<br><br>Please make sure you selected a valid ARC.<br><br>URL: ' + gitlabURL);
      return null;
    }
    const datahubToken = document.getElementById('datahubToken');
    if (!datahubToken || !datahubToken.value || datahubToken.value.trim() === '') {
      deps.showWarningToast?.('DataHub token is missing!<br><br>Please enter your DataHub API token in the Token tab.');
      return null;
    }
    const elabToken = document.getElementById('elabToken');
    if (!elabToken || !elabToken.value || elabToken.value.trim() === '') {
      deps.showWarningToast?.('eLabFTW token is missing!<br><br>Please enter your eLabFTW API token in the Token tab.');
      return null;
    }
    return { gitlabURL };
  }

  function resetMultiConvertUi(gitlabURL) {
    openUnifiedStatusModal({ gitlabURL, title: 'Conversion Status', clearSessions: false });
  }

  async function multiConvertUnlocked(opts = null) {
    const validated = validateMultiConvertInputs();
    if (!validated) return;
    const { gitlabURL } = validated;
    root._lastConversionSource = 'elabftw';

    resetMultiConvertUi(gitlabURL);

    const arcInfo = document.getElementById('arcInfo')?.textContent || '';
    const pathParts = (arcInfo && !arcInfo.includes('Please select')) ? arcInfo.split('/').filter(Boolean) : [];
    const arcName = pathParts.length > 0 ? pathParts[0] : gitlabURL.split('/').slice(-1)[0].replace('.git', '');
    const gitRoot = arcName;
    if (gitRoot.includes('Please select your ARC')) {
      deps.showWarningToast?.('Please select your ARC.');
      return;
    }

    const fs = getFs();
    const convertArcKey = root.Elab2ArcStoreFactory?.normalizeArcKey
      ? root.Elab2ArcStoreFactory.normalizeArcKey(gitlabURL, arcName)
      : '';
    const wsMgr = deps.getWorkspaceManager();
    let skipCloning = Boolean(
      root.arcClonedViaFolderSelector &&
      root.Elab2ArcWorkspace?.hasGitRepo(fs, gitRoot) &&
      (!convertArcKey || !root._clonedArcKey || root._clonedArcKey === convertArcKey)
    );
    if (skipCloning) {
      const tokenForProbe = (document.getElementById('datahubToken')?.value || '').trim();
      const headCheck = await deps.verifyLocalArcMatchesRemoteHead(fs, gitRoot, gitlabURL, tokenForProbe);
      if (headCheck.behind) skipCloning = false;
    }

    const runConvert = async () => {
      if (!skipCloning) {
        deps.cleanArcDirectory(fs, gitRoot);
        await deps.cloneARC(gitlabURL, gitRoot);
        root._clonedArcKey = convertArcKey;
        deps.refreshTree?.('./' + gitRoot);
      } else {
        deps.refreshTree?.('./' + gitRoot);
        deps.showInfoToast?.(`📂 Using pre-cloned ARC: ${gitRoot}`, 3000);
      }

      const params = await deps.getParameters();
      const users = await deps.fetchElabJSON(params.elabtoken, 'users', params.instance);
      await processElabEntries(params, users, gitlabURL, arcName, opts || {});
      deps.refreshTree?.(gitRoot);
      root.arcClonedViaFolderSelector = false;
    };

    if (wsMgr && convertArcKey) {
      await wsMgr.withWriteLock(convertArcKey, 'conversion', runConvert);
    } else {
      await runConvert();
    }
  }

  async function multiConvert(opts = null) {
    if (typeof root.cancelPendingArcSyncCheck === 'function') {
      root.cancelPendingArcSyncCheck();
    }
    const syncRunning = deps.getSyncCheckRunning ? deps.getSyncCheckRunning() : false;
    if (root._conversionRunning || syncRunning) {
      deps.showWarningToast?.('Please wait until the running conversion or check has finished.');
      return;
    }
    root._conversionRunning = true;
    root._clonedArcKey = '';
    root._conversionAttempts = (root._conversionAttempts || 0) + 1;
    try {
      return await runGuarded(
        'elabftw-convert',
        () => multiConvertUnlocked(opts),
        {
          onVisibilityChange(hidden) {
            if (hidden) {
              const pbar = document.getElementById('pbarModal');
              const currentPct = pbar ? Number(pbar.getAttribute('aria-valuenow') || 0) : 0;
              deps.updateInfo?.('ℹ️ Browser tab is hidden — conversion continues in the background via Web Worker scheduler & Web Lock.', currentPct);
            }
          }
        }
      );
    } finally {
      root._conversionRunning = false;
      if (root._pendingArcSyncCheck && typeof root.scheduleArcSyncCheck === 'function') {
        const pendingOpts = typeof root._pendingArcSyncCheck === 'object' ? root._pendingArcSyncCheck : {};
        root._pendingArcSyncCheck = null;
        bgSetTimeout(() => root.scheduleArcSyncCheck(pendingOpts), 100);
      }
    }
  }

  function handleError(error) {
    if (error.message.includes('401')) {
      deps.handleUnauthorized401?.('datahub');
    } else if (error.message.includes('Cannot read properties of undefined')) {
      deps.showError?.('eLabFTW accessed successfully, but extra_fields is missing. Please check the experiment ID and extra_fields in eLabFTW.');
    } else if (error.message.includes('403')) {
      deps.showError?.(`Error: ${deps.getShortHostLabel()} cannot be accessed. Please verify that the datahub_url in the extra_fields of eLabFTW is correct.`);
    } else {
      deps.showError?.('Error: eLabFTW to ARC conversion failed.');
    }
    console.error(error);
  }

  async function updateAll(elabidText, elabtoken, datahubtoken, instance = 'https://elab.dataplan.top/api/v2/', gitURL, elabResourceidText) {
    return runGuarded('elabftw-update', async () => {
      try {
        ensureAgentPanelController(false)?.clearChanges?.();
        deps.setStatusInfo?.('');
        const params = await deps.getParameters(elabidText, elabResourceidText, elabtoken, datahubtoken, instance);
        const gitlabURL = document.getElementById('gitlabInfo')?.textContent || '';
        const arcName = document.getElementById('arcInfo')?.textContent || '';
        if (arcName.includes('Please select your ARC')) {
          deps.showWarningToast?.('Please select your ARC.');
          return;
        }
        const users = await deps.fetchElabJSON(params.elabtoken, 'users', params.instance);
        await processElabEntries(params, users, gitlabURL, arcName);
      } catch (error) {
        console.error(error);
        handleError(error);
      }
    });
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
    root.multiConvert = multiConvert;
    root.updateAll = updateAll;
    root.abortActiveConversion = abortActiveConversion;
    root.restartCurrentBatch = restartCurrentBatch;
    root.retryFailedLlmConversions = retryFailedLlmConversions;
  }

  const api = {
    init,
    createUserAbortError,
    createAssay,
    buildEntryDatasetReadme,
    processUploadsAndReplaceUrls,
    prepareExperimentProtocolAndFiles,
    persistExperimentLlmArtifacts,
    generateAndReconcileExperimentIsa,
    saveExperimentMetadataAndSyncRecord,
    processExperiment,
    processElabEntries,
    multiConvertUnlocked,
    multiConvert,
    updateAll,
    abortActiveConversion,
    restartCurrentBatch,
    retryFailedLlmConversions,
    showLlmFailureUI,
    hideLlmFailureUI,
    showConversionInterruptedUI,
    hideConversionInterruptedUI,
    setBatchRunningControls,
    setStatusModalHeaderBadge,
    recordBatchLlmFailure,
    openUnifiedStatusModal,
    updateUnifiedProgress,
    finalizeUnifiedStatusModal,
    ensureAgentPanelController,
    readExistingDraftFromArc,
    refineConvertedEntry
  };

  root.Elab2ArcConversionPipeline = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
