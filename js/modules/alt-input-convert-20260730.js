// =============================================================================
// ALTERNATIVE INPUT CONVERSION + MULTI-ELN UI
// Plugin module: drives #extensionTab for:
//   1. ELN Consortium .eln (RO-Crate), eLabFTW export zips, note vaults, and
//      standalone .md / .html files (via Elab2ArcAltInputParser)
//   2. Direct Kadi4Mat REST API v1 records (via Elab2ArcElnAdapter)
// Reuses the same ISA-Tab / ARC / safe-push primitives as the core pipeline.
// =============================================================================

(function (window) {
  'use strict';

  const KADI_URL_STORAGE_KEY = 'elab2arc_kadi_url';
  const KADI_TOKEN_STORAGE_KEY = 'elab2arc_kaditoken';
  const ACCEPTED_SINGLE_EXTS = ['.md', '.markdown', '.html', '.htm'];
  const ACCEPTED_ARCHIVE_EXTS = ['.eln', '.zip'];

  const state = {
    arrayBuffer: null,
    singleFileText: null,
    fileName: null,
    parseResult: null,
    kadiUrl: '',
    kadiToken: '',
    kadiRecords: [],
    selectedKadiIds: new Set()
  };

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function log(message) {
    const panel = document.getElementById('extLogPanel');
    if (!panel) { console.log('[AltInput]', message); return; }
    const time = new Date().toISOString().split('T')[1].split('.')[0];
    panel.textContent += `[${time}] ${message}\n`;
    panel.scrollTop = panel.scrollHeight;
  }

  function notify(message, type) {
    if (typeof window.showToast === 'function') {
      window.showToast(message, type || 'info');
    }
    log(message);
  }

  function getDatahubTokenSafe() {
    if (window.TokenStore && typeof window.TokenStore.get === 'function') {
      const stored = window.TokenStore.get('datahubtoken');
      if (stored) return stored;
    }
    const input = document.getElementById('datahubToken');
    return (input && input.value) || '';
  }

  function storageGet(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (_) { return ''; }
  }

  function storageSet(key, value) {
    try {
      if (value) window.localStorage.setItem(key, String(value));
      else window.localStorage.removeItem(key);
    } catch (_) { /* ignore quota / private mode */ }
  }

  function extOf(name) {
    const lower = String(name || '').toLowerCase();
    const dot = lower.lastIndexOf('.');
    return dot === -1 ? '' : lower.substring(dot);
  }

  function sanitizeSegment(str, maxLen) {
    return String(str || 'untitled')
      .replace(/[^a-zA-Z0-9\s\-_]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_{2,}/g, '_')
      .replace(/^_|_$/g, '')
      .substring(0, maxLen || 40) || 'untitled';
  }

  function memfsJoin(...segments) {
    return segments
      .filter(Boolean)
      .join('/')
      .replace(/\/+/g, '/')
      .replace(/^\//, '');
  }

  function ensureDir(fs, dirPath) {
    if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
  }

  function mergeLlmData(results) {
    const merged = { samples: [], protocols: [] };
    results.filter(Boolean).forEach(r => {
      if (r.samples) merged.samples.push(...r.samples);
      if (r.protocols) merged.protocols.push(...r.protocols);
    });
    return (merged.samples.length || merged.protocols.length) ? merged : null;
  }

  // ---------------------------------------------------------------------
  // File selection / parsing preview
  // ---------------------------------------------------------------------

  function renderParseResult(result) {
    const summary = document.getElementById('extFormatSummary');
    const groupingRow = document.getElementById('extGroupingRow');
    const convertBtn = document.getElementById('extConvertBtn');
    if (!summary || !convertBtn) return;

    if (!result || !result.format) {
      summary.innerHTML = `<span class="text-danger">${escapeHtml((result && result.error) || 'Unrecognized file content.')}</span>`;
      convertBtn.disabled = true;
      if (groupingRow) groupingRow.classList.add('d-none');
      return;
    }

    const formatLabels = {
      eln: 'ELN Consortium .eln archive (RO-Crate)',
      'elabftw-zip': 'eLabFTW native export zip',
      vault: 'Generic note vault (Obsidian-style)',
      'single-file': 'Standalone Markdown / HTML file'
    };
    const formatLabel = formatLabels[result.format] || result.format;
    const sources = [...new Set(result.experiments.map(e => e.sourceEln).filter(Boolean))];
    const sourceBadge = sources.length ? ` <span class="text-muted">(${escapeHtml(sources.join(', '))})</span>` : '';

    if (groupingRow) groupingRow.classList.toggle('d-none', result.format !== 'vault');

    const warningsHtml = result.warnings && result.warnings.length
      ? `<ul class="text-warning mb-0">${result.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
      : '';
    summary.innerHTML = `<strong>${escapeHtml(formatLabel)}</strong>${sourceBadge} — ${result.experiments.length} entry(s) detected.${warningsHtml}`;
    convertBtn.disabled = result.experiments.length === 0;
  }

  async function handleFileSelected(file) {
    const summary = document.getElementById('extFormatSummary');
    const groupingRow = document.getElementById('extGroupingRow');
    const convertBtn = document.getElementById('extConvertBtn');
    convertBtn.disabled = true;
    if (groupingRow) groupingRow.classList.add('d-none');
    summary.innerHTML = '<span class="text-muted">Reading file…</span>';

    state.arrayBuffer = null;
    state.singleFileText = null;
    state.parseResult = null;
    state.fileName = null;

    if (!file) return;
    const ext = extOf(file.name);
    const isOcrSingle = Boolean(window.Elab2ArcEdgeOCR && window.Elab2ArcEdgeOCR.isOcrCandidate(file.name));
    if (!ACCEPTED_ARCHIVE_EXTS.includes(ext) && !ACCEPTED_SINGLE_EXTS.includes(ext) && !isOcrSingle) {
      summary.innerHTML = `<span class="text-danger">${escapeHtml('Unsupported file type. Select .eln, .zip, .md, .markdown, .html, .htm, .pdf, or an image (.png, .jpg, .webp).')}</span>`;
      return;
    }

    state.fileName = file.name;
    if (isOcrSingle) {
      summary.innerHTML = `<span class="text-muted">Running edge PDF/OCR on ${escapeHtml(file.name)}...</span>`;
      const buf = new Uint8Array(await file.arrayBuffer());
      const ocrRes = await window.Elab2ArcEdgeOCR.extractContextFromAttachments([{ name: file.name, bytes: buf }]);
      const baseTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Uploaded document';
      state.parseResult = {
        format: 'single-file',
        experiments: [{
          sourceFormat: 'single-file',
          sourceEln: window.Elab2ArcEdgeOCR.isPdfFilename(file.name) ? 'PDF (Edge OCR)' : 'Image / Note (Edge OCR)',
          elabid: file.name,
          title: baseTitle,
          tags: [],
          authors: [],
          fullname: '', firstname: '', lastname: '', email: '', orcid: '', teamName: '',
          protocolEntries: [{
            title: baseTitle,
            markdownOrHtml: ocrRes.text || `Uploaded file: ${file.name} (no text extracted by edge OCR).`,
            isHtml: false,
            attachments: []
          }],
          datasetFiles: [{ name: file.name, path: file.name, getData: async () => buf }]
        }],
        warnings: ocrRes.text ? [] : [`Edge OCR extracted no text from ${file.name}; file will still be attached in dataset/.`]
      };
      renderParseResult(state.parseResult);
      return;
    }
    if (ACCEPTED_SINGLE_EXTS.includes(ext)) {
      state.singleFileText = await file.text();
    } else {
      state.arrayBuffer = await file.arrayBuffer();
    }

    await reparse();
  }

  async function reparse() {
    if (!state.arrayBuffer && state.singleFileText === null) return;
    const groupingSelect = document.getElementById('extGroupingSelect');
    const opts = { groupingMode: groupingSelect ? groupingSelect.value : 'whole-vault' };

    const result = state.singleFileText !== null
      ? window.Elab2ArcAltInputParser.parseSingleFile(state.fileName, state.singleFileText)
      : await window.Elab2ArcAltInputParser.detectAndParse(state.arrayBuffer, opts);
    state.parseResult = result;
    renderParseResult(result);
  }

  // ---------------------------------------------------------------------
  // Shared ARC conversion + investigation commit/safe-push pipeline
  // ---------------------------------------------------------------------

  async function writeProtocolEntry(fs, protocolsPath, entry, index) {
    let markdown = entry.markdownOrHtml || '';
    if (entry.isHtml && window.turndownService) {
      markdown = window.turndownService.turndown(markdown);
    }
    const baseName = sanitizeSegment(entry.title, 60) + `_${index + 1}`;
    const filename = `${baseName}.altinput.md`;
    ensureDir(fs, protocolsPath);
    await fs.promises.writeFile(memfsJoin(protocolsPath, filename), markdown);
    return { filename, markdown, baseName };
  }

  async function writeAttachments(fs, datasetPath, attachments, seenNames) {
    ensureDir(fs, datasetPath);
    for (const att of attachments) {
      let name = att.name;
      let suffix = 1;
      while (seenNames.has(name)) {
        const dot = att.name.lastIndexOf('.');
        name = dot === -1 ? `${att.name}_${suffix}` : `${att.name.substring(0, dot)}_${suffix}${att.name.substring(dot)}`;
        suffix++;
      }
      seenNames.add(name);
      const data = await att.getData();
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      await fs.promises.writeFile(memfsJoin(datasetPath, name), bytes);
    }
  }

  async function buildSyncRecordForExperiment(fs, ctx, exp, baseAssayPath) {
    if (!window.Elab2ArcSync || typeof exp.toSyncEntry !== 'function') return null;
    const idStr = String(exp.numericId ?? exp.elabid ?? '').trim();
    if (!/^[1-9]\d*$/.test(idStr)) return null;
    const instance = exp.sourceInstance || ctx.sourceLabel;
    const syncEntry = exp.toSyncEntry();
    const target = baseAssayPath.replace(ctx.gitRoot, '').replace(/^\/+/, '');
    let isaSnapshot = null;
    try {
      const isaPath = memfsJoin(baseAssayPath, 'isa.assay.xlsx');
      if (window.Xlsx && window.arctrl?.XlsxController && fs.existsSync(isaPath)) {
        const wb = await window.Xlsx.fromXlsxFile(isaPath);
        const arcObj = window.arctrl.XlsxController.Assay.fromFsWorkbook(wb);
        isaSnapshot = window.Elab2ArcSync.extractIsaSnapshot(wb, arcObj, 'assay');
      }
    } catch (_) {
      isaSnapshot = null;
    }
    const record = window.Elab2ArcSync.buildRecord({
      instance,
      entryType: 'experiment',
      entry: syncEntry,
      targetPath: target,
      isa: isaSnapshot,
      tool: `elab2ARC (${exp.sourceFormat})`,
      llm: ctx.llmEnabled,
      llmRequested: ctx.llmEnabled
    });
    await window.Elab2ArcSync.writeRecord(fs, ctx.gitRoot, record);
    return record;
  }

  async function convertExperiment(exp, index, ctx) {
    const fs = window.FS.fs;
    const assayName = sanitizeSegment(`${exp.elabid}-${exp.title}`, 60) || `experiment-${index + 1}`;
    const baseAssayPath = memfsJoin(ctx.gitRoot, 'assays', assayName);
    const protocolsPath = memfsJoin(baseAssayPath, 'protocols');
    const datasetPath = memfsJoin(baseAssayPath, 'dataset');

    log(`Converting "${exp.title}" -> assays/${assayName}`);

    const seenNames = new Set();
    let protocolFilename = null;
    const llmResults = [];

    for (let i = 0; i < exp.protocolEntries.length; i++) {
      const entry = exp.protocolEntries[i];
      const written = await writeProtocolEntry(fs, protocolsPath, entry, i);
      if (i === 0) protocolFilename = written.filename;
      if (entry.attachments && entry.attachments.length) {
        await writeAttachments(fs, datasetPath, entry.attachments, seenNames);
      }

      let textForLlm = String(written.markdown || '');
      try {
        if (window.Elab2ArcEdgeOCR && typeof window.Elab2ArcEdgeOCR.extractContextFromAttachments === 'function' &&
            entry.attachments && entry.attachments.length) {
          const ocrRes = await window.Elab2ArcEdgeOCR.extractContextFromAttachments(entry.attachments);
          if (ocrRes && ocrRes.text) {
            textForLlm = textForLlm ? `${textForLlm}\n\n${ocrRes.text}` : ocrRes.text;
            log(`Edge PDF/OCR added ${ocrRes.text.length} chars from ${ocrRes.items.length} attachment(s)`);
          }
        }
      } catch (ocrErr) {
        log(`Edge PDF/OCR skipped for "${entry.title}": ${ocrErr.message}`);
      }
      const mdTrimmed = textForLlm.trim();
      const useAgentic = Boolean(
        window.Elab2ArcAgent &&
        typeof window.Elab2ArcAgent.runExtractionAgent === 'function' &&
        (ctx.llmMode === 'agentic' || ctx.llmMode === 'auto' ||
          document.getElementById('enableAgenticModeSwitch')?.checked)
      );
      if (ctx.llmEnabled && window.Elab2ArcLLM && mdTrimmed.length >= 40) {
        try {
          const llmMeta = {
            protocolFilename: written.filename,
            protocolPath: `assays/${assayName}/protocols/${written.filename}`,
            assayId: assayName
          };
          let llmData = null;
          if (useAgentic) {
            const agentRes = await window.Elab2ArcAgent.runExtractionAgent({
              protocolText: textForLlm,
              metadata: llmMeta
            });
            llmData = agentRes && agentRes.llmData ? agentRes.llmData : null;
          } else {
            llmData = await window.Elab2ArcLLM.callTogetherAI(textForLlm, false, llmMeta);
          }
          if (llmData) llmResults.push(llmData);
        } catch (llmError) {
          log(`LLM annotation failed for "${entry.title}": ${llmError.message}`);
        }
      }
    }
    if (exp.datasetFiles && exp.datasetFiles.length) {
      await writeAttachments(fs, datasetPath, exp.datasetFiles, seenNames);
    }

    const protocolInfo = window.Elab2ArcISA.extractProtocolInfo(protocolsPath);
    const datasetInfo = window.Elab2ArcISA.extractDatasetInfo(datasetPath);
    const llmData = mergeLlmData(llmResults);

    const metadata = {
      firstName: exp.firstname || '',
      familyName: exp.lastname || '',
      email: exp.email || '',
      orcid: exp.orcid || '',
      affiliation: exp.teamName || '',
      authors: Array.isArray(exp.authors) ? exp.authors : [],
      sourceEln: exp.sourceEln || ctx.sourceLabel || '',
      sourceFile: exp.sourceFile || '',
      sourceEntryId: exp.elabid ? String(exp.elabid) : '',
      keywords: Array.isArray(exp.tags) ? exp.tags : [],
      license: exp.license || '',
      entryGenre: exp.genre || '',
      measurementType: exp.measurementType || null
    };

    await window.Elab2ArcISA.generateIsaAssayElab2arcWithDatamap(
      baseAssayPath, assayName, metadata, protocolInfo, datasetInfo, llmData
    );
    await window.Elab2ArcISA.registerAssayToInvestigation(ctx.investigation, baseAssayPath, assayName, null);

    let syncRecord = null;
    try {
      syncRecord = await buildSyncRecordForExperiment(fs, ctx, exp, baseAssayPath);
    } catch (syncErr) {
      log(`Sync record skipped for "${exp.title}": ${syncErr.message}`);
    }

    await window.commitPush(
      ctx.datahubtoken,
      ctx.cloneUrl,
      exp.fullname || '',
      exp.email || '',
      ctx.gitRoot,
      ctx.gitRoot,
      exp.elabid,
      exp.title,
      assayName,
      false,
      seenNames.size,
      baseAssayPath.replace(ctx.gitRoot, ''),
      protocolFilename,
      exp.teamName || '',
      exp.sourceInstance || ctx.sourceLabel,
      index,
      ctx.total,
      'experiment',
      null,
      syncRecord
    );

    log(`Done: "${exp.title}"`);
  }

  async function commitAndPushInvestigation(fs, gitRoot, investigation, datahubtoken) {
    const invIsaPath = await window.Elab2ArcISA.saveInvestigation(gitRoot, investigation);
    if (!invIsaPath || !window.git) return;

    const relativeInvPath = invIsaPath.replace(new RegExp('^' + gitRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/?'), '');
    await window.git.add({ fs, dir: gitRoot, filepath: relativeInvPath });
    const status = await window.git.status({ fs, dir: gitRoot, filepath: relativeInvPath });
    if (status === 'unmodified') {
      log('isa.investigation.xlsx unchanged — no extra commit needed.');
      return;
    }

    const author = {
      name: (window.userId && window.userId.name) || 'elab2arc',
      email: (window.userId && window.userId.commit_email) || 'elab@dataplan.top'
    };
    await window.git.commit({
      fs,
      dir: gitRoot,
      author,
      message: 'chore: Update isa.investigation.xlsx with imported assays\n\nGenerated by elab2ARC'
    });

    if (!datahubtoken) {
      log('Committed isa.investigation.xlsx locally (no DataHUB token for push).');
      return;
    }

    const strategy = typeof window.getGitProxyStrategy === 'function' ? window.getGitProxyStrategy() : { useProxy: false };
    const branch = (await window.git.currentBranch({ fs, dir: gitRoot })) || 'main';
    const pushWith = async (ref, corsProxy) => {
      if (typeof window.safePushToRemote === 'function') {
        return window.safePushToRemote({ dir: gitRoot, ref, corsProxy, datahubtoken, author });
      }
      const onAuth = () => ({ username: 'oauth2', password: datahubtoken });
      if (window.Elab2ArcGitPush) {
        return window.Elab2ArcGitPush.pushWithoutForce({ git: window.git, fs, http: window.http, dir: gitRoot, ref, corsProxy, onAuth, author });
      }
      return window.git.push({ fs, http: window.http, dir: gitRoot, remote: 'origin', ref, corsProxy, onAuth });
    };

    const initialProxy = strategy.useProxy && typeof window.getGitProxy === 'function' ? window.getGitProxy() : undefined;
    try {
      await pushWith(branch, initialProxy);
    } catch (err) {
      if (!initialProxy && typeof window.getGitProxy === 'function' && err && err.message && /fetch|network|CORS/i.test(err.message)) {
        await pushWith(branch, window.getGitProxy());
      } else {
        throw err;
      }
    }
    log('Committed and pushed isa.investigation.xlsx.');
  }

  async function runExperimentsToArc(experiments, sourceLabel, sourcePrefix) {
    if (!experiments || experiments.length === 0) return false;

    const gitlabURL = (document.getElementById('gitlabInfo').textContent || '').trim();
    if (!gitlabURL || gitlabURL.includes('Please select') || gitlabURL === 'GitLab URL') {
      notify('Please select a target ARC in the ARC tab first.', 'warning');
      return false;
    }
    const datahubtoken = getDatahubTokenSafe();
    if (!datahubtoken) {
      notify('Please set your DataHUB token in the Token tab first.', 'warning');
      return false;
    }
    const llmEnabled = !!(document.getElementById('enableDatamapSwitch') || {}).checked;
    const cloneUrl = gitlabURL.endsWith('.git') ? gitlabURL : `${gitlabURL}.git`;
    const pathParts = gitlabURL.replace(/\.git$/, '').split('/').filter(Boolean);
    const arcName = pathParts.length ? pathParts[pathParts.length - 1] : 'arc';
    const gitRoot = arcName;

    const fs = window.FS.fs;
    if (!fs.existsSync(gitRoot)) {
      log(`Cloning ${cloneUrl} -> ${gitRoot}`);
      await window.datahubClone(cloneUrl, gitRoot, datahubtoken);
    } else {
      log(`Using already-cloned ${gitRoot}`);
    }

    if (window.Elab2ArcSkeleton && typeof window.Elab2ArcSkeleton.ensureArcSkeleton === 'function') {
      await window.Elab2ArcSkeleton.ensureArcSkeleton(fs, window.git, gitRoot);
    }

    const investigation = await window.Elab2ArcISA.readOrCreateInvestigation(gitRoot, arcName, {
      title: arcName,
      description: `Imported from ${sourceLabel}`
    });

    for (const exp of experiments) {
      const people = Array.isArray(exp.authors) && exp.authors.length > 0
        ? exp.authors
        : [{ firstname: exp.firstname, lastname: exp.lastname, email: exp.email, orcid: exp.orcid, affiliation: exp.teamName }];
      for (const p of people) {
        if ((p.firstname || p.lastname || p.email) && window.Elab2ArcISA.addInvestigationContact) {
          window.Elab2ArcISA.addInvestigationContact(investigation, {
            firstName: p.firstname || '',
            lastName: p.lastname || '',
            email: p.email || '',
            orcid: p.orcid || '',
            affiliation: p.affiliation || exp.teamName || ''
          });
        }
      }
    }

    const ctx = {
      gitlabURL,
      cloneUrl,
      datahubtoken,
      gitRoot,
      llmEnabled,
      investigation,
      total: experiments.length,
      sourceLabel: sourcePrefix || sourceLabel
    };

    for (let i = 0; i < experiments.length; i++) {
      await convertExperiment(experiments[i], i, ctx);
    }

    await commitAndPushInvestigation(fs, gitRoot, investigation, datahubtoken);
    notify(`Converted ${experiments.length} entry(s) into ${arcName}.`, 'success');
    return true;
  }

  async function runConversion() {
    const convertBtn = document.getElementById('extConvertBtn');
    const result = state.parseResult;
    if (!result || !result.experiments.length) return;

    convertBtn.disabled = true;
    try {
      await runExperimentsToArc(
        result.experiments,
        state.fileName || result.format,
        `alt-input:${state.fileName || result.format}`
      );
    } catch (error) {
      console.error('[AltInput] Conversion failed:', error);
      notify('Conversion failed: ' + error.message, 'danger');
    } finally {
      convertBtn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------
  // Direct ELN API: Kadi4Mat
  // ---------------------------------------------------------------------

  function isLoopbackUrl(rawUrl) {
    try {
      const h = new URL(rawUrl).hostname.toLowerCase();
      return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
    } catch (_) {
      return false;
    }
  }

  function kadiFetch(url, options) {
    if (isLoopbackUrl(url) || typeof window.fetchWithProxyFallback !== 'function') {
      return window.fetch(url, options);
    }
    return window.fetchWithProxyFallback(url, options);
  }

  function setKadiStatus(text, level = 'muted') {
    const el = document.getElementById('kadiStatusMsg');
    if (!el) return;
    const cls = level === 'danger' ? 'text-danger' : level === 'success' ? 'text-success' : 'text-muted';
    el.className = `small mt-2 ${cls}`;
    el.textContent = text;
  }

  function updateKadiConvertButton() {
    const btn = document.getElementById('kadiConvertBtn');
    if (!btn) return;
    const n = state.selectedKadiIds.size;
    btn.disabled = n === 0;
    btn.textContent = n > 0 ? `Convert ${n} selected Kadi4Mat record(s)` : 'Convert Selected Kadi4Mat Records';
  }

  function renderKadiRecords(records) {
    const container = document.getElementById('kadiRecordsContainer');
    const tbody = document.getElementById('kadiRecordsTable');
    if (!container || !tbody) return;

    state.kadiRecords = records;
    state.selectedKadiIds.clear();
    updateKadiConvertButton();

    container.classList.remove('d-none');
    if (!records.length) {
      tbody.innerHTML = '<tr class="mobile-empty-row"><td colspan="5" class="text-muted text-center">No Kadi4Mat records matched.</td></tr>';
      return;
    }

    tbody.innerHTML = records.map(rec => `
      <tr class="kadi-record-row">
        <td class="kadi-col-select" data-label="Select"><input type="checkbox" class="form-check-input kadi-record-checkbox" data-record-id="${escapeHtml(rec.id)}" aria-label="Select Kadi4Mat record ${escapeHtml(rec.id)}"></td>
        <td class="kadi-col-id" data-label="ID"><code>${escapeHtml(rec.id)}</code></td>
        <td class="kadi-col-title" data-label="Title">${escapeHtml(rec.title)}</td>
        <td class="kadi-col-identifier" data-label="Identifier"><code>${escapeHtml(rec.identifier)}</code></td>
        <td class="kadi-col-creator${rec.fullname ? '' : ' kadi-cell-empty'}" data-label="Creator">${escapeHtml(rec.fullname || '')}</td>
      </tr>
    `).join('');
  }

  async function connectKadi4Mat(searchQuery) {
    const urlInput = document.getElementById('kadiInstanceUrl');
    const tokenInput = document.getElementById('kadiTokenInput');
    const searchRow = document.getElementById('kadiSearchRow');
    const connectBtn = document.getElementById('kadiConnectBtn');
    if (!urlInput || !tokenInput || !window.Elab2ArcElnAdapter) return;

    let normalizedUrl;
    try {
      normalizedUrl = window.Elab2ArcElnAdapter.kadi4mat.normalizeBaseUrl(urlInput.value);
    } catch (err) {
      setKadiStatus(err.message, 'danger');
      return;
    }
    const token = tokenInput.value.trim();
    if (!token) {
      setKadiStatus('Please enter a Kadi4Mat personal access token.', 'danger');
      return;
    }

    // Persist in localStorage only (never in cookies or URLs)
    storageSet(KADI_URL_STORAGE_KEY, normalizedUrl);
    storageSet(KADI_TOKEN_STORAGE_KEY, token);
    state.kadiUrl = normalizedUrl;
    state.kadiToken = token;

    if (connectBtn) connectBtn.disabled = true;
    setKadiStatus('Connecting to Kadi4Mat…');
    try {
      const kadi = window.Elab2ArcElnAdapter.kadi4mat;
      await kadi.checkConnection(kadiFetch, normalizedUrl, token);
      const query = searchQuery !== undefined ? searchQuery : ((document.getElementById('kadiSearchInput') || {}).value || '');
      const records = await kadi.listRecords(kadiFetch, normalizedUrl, token, { query });
      if (searchRow) searchRow.classList.remove('d-none');
      renderKadiRecords(records);
      setKadiStatus(`Connected to ${normalizedUrl} — ${records.length} record(s) loaded.`, 'success');
    } catch (err) {
      console.error('[Kadi4Mat] Connection/listing failed:', err);
      setKadiStatus(`Kadi4Mat error: ${err.message}`, 'danger');
    } finally {
      if (connectBtn) connectBtn.disabled = false;
    }
  }

  async function convertSelectedKadiRecords() {
    const btn = document.getElementById('kadiConvertBtn');
    const ids = [...state.selectedKadiIds];
    if (!ids.length || !window.Elab2ArcElnAdapter) return;

    if (btn) btn.disabled = true;
    try {
      const kadi = window.Elab2ArcElnAdapter.kadi4mat;
      const experiments = [];
      for (const id of ids) {
        log(`Fetching Kadi4Mat record #${id}…`);
        const fetched = await kadi.fetchRecord(kadiFetch, state.kadiUrl, state.kadiToken, id);
        experiments.push(fetched.experiment);
      }
      await runExperimentsToArc(experiments, `Kadi4Mat (${state.kadiUrl})`, state.kadiUrl);
    } catch (error) {
      console.error('[Kadi4Mat] Conversion failed:', error);
      notify('Kadi4Mat conversion failed: ' + error.message, 'danger');
    } finally {
      updateKadiConvertButton();
    }
  }

  // ---------------------------------------------------------------------
  // Wiring (self-contained — does not touch core.js's DOMContentLoaded)
  // ---------------------------------------------------------------------

  window.addEventListener('DOMContentLoaded', function () {
    const fileInput = document.getElementById('extFileInput');
    const groupingSelect = document.getElementById('extGroupingSelect');
    const convertBtn = document.getElementById('extConvertBtn');
    if (fileInput && convertBtn) {
      fileInput.addEventListener('change', (e) => handleFileSelected(e.target.files[0]));
      if (groupingSelect) groupingSelect.addEventListener('change', reparse);
      convertBtn.addEventListener('click', runConversion);
    }

    const kadiUrlInput = document.getElementById('kadiInstanceUrl');
    const kadiTokenInput = document.getElementById('kadiTokenInput');
    const kadiConnectBtn = document.getElementById('kadiConnectBtn');
    const kadiSearchBtn = document.getElementById('kadiSearchBtn');
    const kadiSearchInput = document.getElementById('kadiSearchInput');
    const kadiTable = document.getElementById('kadiRecordsTable');
    const kadiConvertBtn = document.getElementById('kadiConvertBtn');

    if (kadiUrlInput) kadiUrlInput.value = storageGet(KADI_URL_STORAGE_KEY);
    if (kadiTokenInput) kadiTokenInput.value = storageGet(KADI_TOKEN_STORAGE_KEY);
    if (kadiConnectBtn) kadiConnectBtn.addEventListener('click', () => connectKadi4Mat());
    if (kadiSearchBtn) kadiSearchBtn.addEventListener('click', () => connectKadi4Mat(kadiSearchInput ? kadiSearchInput.value : ''));
    if (kadiTable) {
      kadiTable.addEventListener('change', (event) => {
        const cb = event.target.closest('.kadi-record-checkbox');
        if (!cb) return;
        const id = cb.dataset.recordId;
        if (cb.checked) state.selectedKadiIds.add(id);
        else state.selectedKadiIds.delete(id);
        updateKadiConvertButton();
      });
    }
    if (kadiConvertBtn) kadiConvertBtn.addEventListener('click', convertSelectedKadiRecords);
  });

  window.Elab2ArcAltInputConvert = {
    runConversion,
    connectKadi4Mat,
    convertSelectedKadiRecords,
    _internal: { escapeHtml, getDatahubTokenSafe }
  };

})(window);
