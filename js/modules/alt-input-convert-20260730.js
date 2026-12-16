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
    previewModel: null,
    selectedEntryIds: new Set(),
    kadiUrl: '',
    kadiToken: '',
    kadiRecords: [],
    selectedKadiIds: new Set()
  };

  function escapeHtml(text) {
    if (window.Elab2ArcTables && typeof window.Elab2ArcTables.escapeHtml === 'function') {
      return window.Elab2ArcTables.escapeHtml(text);
    }
    return String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

  function looksLikeHashOrUuid(str) {
    const s = String(str || '').trim();
    if (!s) return false;
    if (/^urn:uuid:/i.test(s)) return true;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return true;
    if (/^\d{8}[-_][0-9a-f]{16,}$/i.test(s)) return true;
    if (/^[0-9a-f]{16,}$/i.test(s)) return true;
    return false;
  }

  function shortHashSuffix(seed) {
    let h = 2166136261;
    const s = String(seed || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6);
  }

  /**
   * Build a clean, human-readable assay folder name from an imported entry.
   * Prefers sanitized title/filename over hash/UUID @ids; appends a short hash
   * suffix ONLY on collision.
   */
  function buildAssayFolderName(exp, index, usedNames, fs, gitRoot) {
    const rawTitle = String(exp?.title || '').trim();
    const rawFile = String(exp?.sourceFile || '').replace(/\.[^.]+$/, '').trim();
    let baseCandidate = '';
    if (rawTitle && !looksLikeHashOrUuid(rawTitle)) {
      baseCandidate = sanitizeSegment(rawTitle, 52);
    } else if (rawFile && !looksLikeHashOrUuid(rawFile)) {
      baseCandidate = sanitizeSegment(rawFile, 52);
    } else if (exp?.elabid && /^\d+$/.test(String(exp.elabid).trim())) {
      baseCandidate = `experiment_${String(exp.elabid).trim()}`;
    } else {
      baseCandidate = `experiment_${(index || 0) + 1}`;
    }
    if (!baseCandidate || baseCandidate === 'untitled') {
      baseCandidate = `experiment_${(index || 0) + 1}`;
    }

    const existsInArc = (name) => {
      if (usedNames && usedNames.has(name.toLowerCase())) return true;
      if (fs && gitRoot) {
        try {
          return fs.existsSync(memfsJoin(gitRoot, 'assays', name));
        } catch (_) {
          return false;
        }
      }
      return false;
    };

    let finalName = baseCandidate;
    if (existsInArc(finalName)) {
      const suffix = shortHashSuffix(`${exp?.elabid || ''}|${exp?.title || ''}|${index}`);
      finalName = `${baseCandidate.slice(0, 44)}_${suffix}`;
      let counter = 2;
      while (existsInArc(finalName)) {
        finalName = `${baseCandidate.slice(0, 42)}_${suffix}_${counter++}`;
      }
    }
    if (usedNames) usedNames.add(finalName.toLowerCase());
    return finalName;
  }

  function stripHtmlToPlainText(raw) {
    return String(raw || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function htmlToCleanMarkdown(raw, isHtmlHint) {
    const text = String(raw || '');
    const hasHtmlTags = /<(?:p|div|br|table|tr|td|th|ul|ol|li|h[1-6]|span|strong|em|b|i|a|img)\b[^>]*>/i.test(text);
    if (isHtmlHint || hasHtmlTags) {
      if (window.turndownService && typeof window.turndownService.turndown === 'function') {
        try {
          return window.turndownService.turndown(text);
        } catch (_) {
          // fall through to plain text strip
        }
      }
      return stripHtmlToPlainText(text);
    }
    return text;
  }

  function buildFilePreview(parseResult, fileName) {
    if (!parseResult || !Array.isArray(parseResult.experiments)) {
      return {
        format: parseResult?.format || null,
        fileName: fileName || state.fileName || '',
        entries: [],
        warnings: parseResult?.warnings ? [...parseResult.warnings] : (parseResult?.error ? [parseResult.error] : [])
      };
    }

    const entries = parseResult.experiments.map((exp, idx) => {
      const id = String(exp.elabid || exp.numericId || `entry-${idx + 1}`);
      const entryWarnings = [];
      const firstProto = Array.isArray(exp.protocolEntries) && exp.protocolEntries[0] ? exp.protocolEntries[0] : null;
      const rawBody = firstProto ? String(firstProto.markdownOrHtml || '') : '';
      const cleanPreview = stripHtmlToPlainText(rawBody).replace(/\s+/g, ' ').trim().slice(0, 320);

      if (!cleanPreview) {
        entryWarnings.push('No protocol text detected (attachments/metadata only).');
      } else if (cleanPreview.length < 40) {
        entryWarnings.push('Very short protocol text (< 40 chars); AI annotation may be limited.');
      }
      if (!exp.title || looksLikeHashOrUuid(exp.title)) {
        entryWarnings.push('Entry title is missing or hash-like; a clean folder name will be generated.');
      }

      const attCount = (Array.isArray(exp.protocolEntries)
        ? exp.protocolEntries.reduce((sum, p) => sum + ((p.attachments && p.attachments.length) || 0), 0)
        : 0) + ((exp.datasetFiles && exp.datasetFiles.length) || 0);

      return {
        id,
        index: idx,
        title: String(exp.title || `Untitled entry ${idx + 1}`).trim(),
        type: String(exp.genre || exp.sourceFormat || 'experiment').trim(),
        sourceEln: String(exp.sourceEln || '').trim(),
        attachmentCount: attCount,
        warnings: entryWarnings,
        textPreview: cleanPreview,
        selected: true
      };
    });

    return {
      format: parseResult.format || null,
      fileName: fileName || state.fileName || '',
      entries,
      warnings: Array.isArray(parseResult.warnings) ? [...parseResult.warnings] : []
    };
  }

  function syncFileSelectionToStore() {
    const entries = state.previewModel && Array.isArray(state.previewModel.entries) ? state.previewModel.entries : [];
    const selectedItems = entries
      .filter(e => state.selectedEntryIds.has(String(e.id)))
      .map(e => ({
        id: String(e.id),
        title: String(e.title || e.id),
        type: String(e.type || 'entry')
      }));
    const convertBtn = document.getElementById('extConvertBtn');
    if (convertBtn) convertBtn.disabled = selectedItems.length === 0;
    const continueBtn = document.getElementById('extContinueToArcBtn');
    if (continueBtn) continueBtn.disabled = selectedItems.length === 0;
    const store = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function' ? window.Elab2ArcStore : null;
    if (store && typeof store.getState().setAltSelection === 'function') {
      store.getState().setAltSelection({
        source: 'file',
        label: state.fileName || (state.previewModel && state.previewModel.format) || 'File Import',
        items: selectedItems
      });
    }
    if (window.Elab2ArcRedesign && typeof window.Elab2ArcRedesign.updateSelectionUI === 'function') {
      window.Elab2ArcRedesign.updateSelectionUI();
    }
  }

  function setEntrySelected(id, selected) {
    const key = String(id);
    if (selected) state.selectedEntryIds.add(key);
    else state.selectedEntryIds.delete(key);
    if (state.previewModel && Array.isArray(state.previewModel.entries)) {
      for (const e of state.previewModel.entries) {
        if (String(e.id) === key) e.selected = Boolean(selected);
      }
    }
    syncFileSelectionToStore();
  }

  function getSelectedExperiments() {
    if (!state.parseResult || !Array.isArray(state.parseResult.experiments)) return [];
    if (!state.previewModel || !Array.isArray(state.previewModel.entries)) {
      return state.parseResult.experiments;
    }
    return state.parseResult.experiments.filter((exp, idx) => {
      const entry = state.previewModel.entries[idx];
      return entry ? state.selectedEntryIds.has(String(entry.id)) : true;
    });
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

    state.previewModel = buildFilePreview(result, state.fileName);
    state.selectedEntryIds = new Set(state.previewModel.entries.filter(e => e.selected).map(e => String(e.id)));
    syncFileSelectionToStore();

    try {
      window.dispatchEvent(new CustomEvent('elab2arc:alt-input-preview', { detail: state.previewModel }));
    } catch (_) {}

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
    convertBtn.disabled = state.selectedEntryIds.size === 0;
  }

  async function handleFileSelected(file) {
    const summary = document.getElementById('extFormatSummary');
    const groupingRow = document.getElementById('extGroupingRow');
    const convertBtn = document.getElementById('extConvertBtn');
    if (convertBtn) convertBtn.disabled = true;
    const continueBtn = document.getElementById('extContinueToArcBtn');
    if (continueBtn) continueBtn.disabled = true;
    if (groupingRow) groupingRow.classList.add('d-none');
    if (summary) summary.innerHTML = '<span class="text-muted">Reading file…</span>';

    state.arrayBuffer = null;
    state.singleFileText = null;
    state.parseResult = null;
    state.previewModel = null;
    state.selectedEntryIds.clear();
    state.fileName = null;

    if (!file) {
      syncFileSelectionToStore();
      return;
    }
    const ext = extOf(file.name);
    const isOcrSingle = Boolean(window.Elab2ArcEdgeOCR && window.Elab2ArcEdgeOCR.isOcrCandidate(file.name));
    if (!ACCEPTED_ARCHIVE_EXTS.includes(ext) && !ACCEPTED_SINGLE_EXTS.includes(ext) && !isOcrSingle) {
      if (summary) summary.innerHTML = `<span class="text-danger">${escapeHtml('Unsupported file type. Select .eln, .zip, .md, .markdown, .html, .htm, .pdf, or an image (.png, .jpg, .webp).')}</span>`;
      syncFileSelectionToStore();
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
    const markdown = htmlToCleanMarkdown(entry.markdownOrHtml || '', Boolean(entry.isHtml));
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

  function computeProtocolDigest(exp) {
    const entries = Array.isArray(exp?.protocolEntries) ? exp.protocolEntries : [];
    const combined = entries.map((p) => `${p?.title || ''}\n${p?.markdownOrHtml || ''}`).join('\n---\n');
    return `${combined.length}:${shortHashSuffix(combined)}`;
  }

  function resolveAltLlmConfig() {
    const store = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function' ? window.Elab2ArcStore : null;
    if (store && typeof store.getState().getLlmExecutionConfig === 'function') {
      return store.getState().getLlmExecutionConfig();
    }
    const enabled = Boolean((document.getElementById('enableDatamapSwitch') || {}).checked);
    const aiMode = storageGet('elab2arc_ai_mode') || (storageGet('llmAgenticMode') === 'agentic' ? 'thorough' : (storageGet('llmAgenticMode') === 'oneshot' ? 'fast' : 'auto'));
    return {
      enabled,
      provider: window.Elab2ArcLLM?.getSelectedProvider?.() || storageGet('llmApiProvider') || 'dataplan',
      modelRequested: enabled ? (window.Elab2ArcLLM?.getSelectedModel?.() || '') : '',
      aiMode,
      aiFlags: {
        aiMode,
        explicitAgentOn: aiMode === 'thorough' || Boolean(document.getElementById('enableAgenticModeSwitch')?.checked),
        explicitOneShotOff: aiMode === 'fast'
      }
    };
  }

  function findExistingAltSyncRecord(fs, gitRoot, exp) {
    if (!fs || !gitRoot) return null;
    const assaysDir = memfsJoin(gitRoot, 'assays');
    if (!fs.existsSync(assaysDir)) return null;
    const expId = String(exp?.numericId ?? exp?.elabid ?? '').trim();
    const expTitle = String(exp?.title || '').trim().toLowerCase();
    let folders = [];
    try { folders = fs.readdirSync(assaysDir) || []; } catch (_) { return null; }

    for (const folder of folders) {
      const syncPath = memfsJoin(assaysDir, folder, 'elab2arc-metadata', 'sync.json');
      if (!fs.existsSync(syncPath)) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
        const recId = String(rec?.source?.id ?? rec?.entry?.id ?? '').trim();
        const recTitle = String(rec?.source?.title || rec?.entry?.title || '').trim().toLowerCase();
        const idMatches = Boolean(expId && recId && recId === expId);
        const titleMatches = Boolean(!expId && expTitle && recTitle && recTitle === expTitle);
        if (idMatches || titleMatches) {
          return {
            record: rec,
            assayName: folder,
            baseAssayPath: memfsJoin(assaysDir, folder)
          };
        }
      } catch (_) {}
    }
    return null;
  }

  async function shouldSkipUnchangedAltEntry(fs, exp, ctx, prevMatch) {
    if (ctx.unchangedHandling !== 'skip') return { skip: false, record: prevMatch?.record || null };
    const idStr = String(exp.numericId ?? exp.elabid ?? '').trim();
    const isNumericId = /^[1-9]\d*$/.test(idStr);
    const instance = exp.sourceInstance || ctx.sourceLabel || `alt-input:${exp.sourceFormat || 'file'}`;

    if (window.Elab2ArcSync && typeof window.Elab2ArcSync.checkEntry === 'function' && typeof exp.toSyncEntry === 'function' && isNumericId) {
      try {
        const expectedTarget = prevMatch ? `assays/${prevMatch.assayName}` : undefined;
        let checkRes = await window.Elab2ArcSync.checkEntry(fs, ctx.gitRoot, instance, 'experiment', exp.toSyncEntry(), expectedTarget);
        const store = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function' ? window.Elab2ArcStore : null;
        if (store && typeof store.getState().evaluateEntryPolicy === 'function') {
          checkRes = store.getState().evaluateEntryPolicy(checkRes, idStr);
        }
        return { skip: Boolean(checkRes && !checkRes.needsConversion), record: checkRes?.record || prevMatch?.record || null };
      } catch (_) {
        return { skip: false, record: prevMatch?.record || null };
      }
    }

    const rec = prevMatch?.record || null;
    if (!rec || !rec.entry || !rec.entry.protocolDigest) {
      return { skip: false, record: rec };
    }
    const sameDigest = rec.entry.protocolDigest === computeProtocolDigest(exp);
    const sameTitle = String(rec.entry.title || '') === String(exp.title || '');
    if (!sameDigest || !sameTitle) {
      return { skip: false, record: rec };
    }
    if (ctx.llmConfig?.enabled) {
      if (!rec.llmRequested) return { skip: false, record: rec };
      const reqModel = String(ctx.llmConfig.modelRequested || '').trim().toLowerCase();
      const prevModel = String(rec.llmModelRequested || rec.llmModel || '').trim().toLowerCase();
      if (reqModel && prevModel && reqModel !== prevModel) return { skip: false, record: rec };
    }
    return { skip: true, record: rec };
  }

  async function buildSyncRecordForExperiment(fs, ctx, exp, baseAssayPath) {
    const instance = exp.sourceInstance || ctx.sourceLabel || `alt-input:${exp.sourceFormat || 'file'}`;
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

    const idStr = String(exp.numericId ?? exp.elabid ?? '').trim();
    const isNumericId = /^[1-9]\d*$/.test(idStr);
    let record = null;

    const activeLlmProvider = ctx.llmEnabled
      ? (ctx.llmConfig?.provider || window.Elab2ArcStore?.getState?.()?.provider || window.Elab2ArcLLM?.getSelectedProvider?.() || '')
      : '';
    const activeLlmModel = ctx.llmEnabled
      ? (ctx.llmConfig?.modelRequested || window.Elab2ArcStore?.getState?.()?.getActiveModel?.() || window.Elab2ArcLLM?.getSelectedModel?.() || '')
      : '';

    if (window.Elab2ArcSync && typeof exp.toSyncEntry === 'function' && isNumericId) {
      record = window.Elab2ArcSync.buildRecord({
        instance,
        entryType: 'experiment',
        entry: exp.toSyncEntry(),
        targetPath: target,
        isa: isaSnapshot,
        tool: `elab2ARC (${exp.sourceFormat})`,
        llm: ctx.llmEnabled,
        llmRequested: ctx.llmEnabled,
        llmModel: activeLlmModel || undefined,
        llmModelRequested: activeLlmModel || undefined,
        llmProvider: activeLlmProvider || undefined
      });
    } else {
      // Canonical sync record for .eln / local-file / non-numeric ID imports
      const safeId = sanitizeSegment(idStr || exp.title || 'entry', 48);
      record = {
        schema: 'elab2arc-sync/2',
        source: {
          instance,
          type: exp.sourceFormat || 'eln',
          id: idStr || safeId,
          title: exp.title || '',
          sourceEln: exp.sourceEln || ''
        },
        target,
        entry: {
          id: idStr || safeId,
          title: exp.title || '',
          dateModified: exp.dateModified || null,
          protocolDigest: computeProtocolDigest(exp),
          tags: Array.isArray(exp.tags) ? exp.tags : []
        },
        isa: isaSnapshot,
        tool: `elab2ARC (${exp.sourceFormat || 'alt-input'})`,
        llm: Boolean(ctx.llmEnabled),
        llmRequested: Boolean(ctx.llmEnabled),
        ...(activeLlmModel ? { llmModel: activeLlmModel, llmModelRequested: activeLlmModel } : {}),
        ...(activeLlmProvider ? { llmProvider: activeLlmProvider } : {}),
        syncedAt: new Date().toISOString()
      };
    }

    // Store sync record exclusively inside assays/<name>/elab2arc-metadata/sync.json
    const metaSyncDir = memfsJoin(baseAssayPath, 'elab2arc-metadata');
    ensureDir(fs, metaSyncDir);
    await fs.promises.writeFile(
      memfsJoin(metaSyncDir, 'sync.json'),
      JSON.stringify(record, null, 2) + '\n'
    );
    return record;
  }

  async function saveAltInputConversionMetadata(fs, baseAssayPath, exp, assayName, ctx, llmData, llmStatus, extractionRes = null) {
    const metaDir = memfsJoin(baseAssayPath, 'elab2arc-metadata');
    ensureDir(fs, metaDir);
    const isKadi = exp.sourceFormat === 'kadi4mat';
    const entryIdStr = String(exp.elabid || exp.numericId || assayName);
    if (window.Elab2ArcMetadata && typeof window.Elab2ArcMetadata.createConversionMetadata === 'function' &&
        typeof window.Elab2ArcMetadata.saveMetadataToARC === 'function') {
      const llmEnabled = Boolean(ctx.llmEnabled);
      const llm = window.Elab2ArcLLM;
      const telemetry = extractionRes?.llmTelemetry
        || ((llmEnabled && llm && typeof llm.getLastCallTelemetry === 'function') ? llm.getLastCallTelemetry() : null);
      const llmModel = llmEnabled
        ? (telemetry?.modelRequested || llm?.getSelectedModel?.() || 'unknown')
        : null;
      const llmModelUsed = llmEnabled
        ? (telemetry?.modelUsed || extractionRes?.agentReport?.model || llm?.lastUsedModel || llmModel)
        : null;
      const llmMode = llmEnabled
        ? (extractionRes?.agentReport?.mode || telemetry?.mode || extractionRes?.mode || null)
        : null;
      const defaultMax = (llm && typeof llm.getDefaultMaxTokens === 'function')
        ? llm.getDefaultMaxTokens(llmModelUsed || '')
        : 65536;
      const apiParams = telemetry?.apiParams
        ? { ...telemetry.apiParams }
        : {
          temperature: /deepseek|kimi|minimax/i.test(String(llmModelUsed || '')) ? 1.0 : 0.1,
          max_tokens: defaultMax,
          stream: true
        };
      const usage = telemetry?.usage || null;
      const promptTokens = Number(usage?.prompt_tokens) || 0;
      const completionTokens = Number(usage?.completion_tokens) || 0;
      const actualTokens = Number(usage?.total_tokens) || (promptTokens + completionTokens);
      const customPromptSections = llmEnabled && window.getCustomPromptSections ? window.getCustomPromptSections() : null;
      const resolvedPrompt = llmEnabled && typeof window.Elab2ArcMetadata.resolvePromptMetadata === 'function'
        ? window.Elab2ArcMetadata.resolvePromptMetadata({
            llmEnabled,
            llmMode,
            agentReport: extractionRes?.agentReport || null,
            telemetry,
            customPromptSections
          })
        : (extractionRes?.agentReport?.prompt || telemetry?.prompt || null);
      const meta = window.Elab2ArcMetadata.createConversionMetadata({
        elabftw: {
          experimentId: entryIdStr,
          title: exp.title || assayName,
          author: exp.fullname || '',
          team: exp.team_name || exp.teamName || '',
          instance: exp.sourceInstance || ctx.sourceLabel || exp.sourceFormat || 'alt-input',
          type: exp.sourceFormat || 'eln'
        },
        llmEnabled,
        llmProvider: llmEnabled ? (telemetry?.provider || llm?.getSelectedProvider?.() || null) : null,
        llmMode,
        llmModel,
        llmModelUsed,
        prompt: resolvedPrompt,
        promptSections: resolvedPrompt,
        fullPrompt: resolvedPrompt?.full || '',
        apiParams,
        chunkInfo: telemetry?.chunking ? { ...telemetry.chunking } : { required: false, chunkCount: 1, chunkSizes: [] },
        tokenInfo: {
          estimated: Number(telemetry?.estimatedInputTokens) || 0,
          actual: actualTokens,
          ...(promptTokens > 0 ? { prompt: promptTokens } : {}),
          ...(completionTokens > 0 ? { completion: completionTokens } : {})
        },
        results: {
          status: llmStatus || (llmData ? 'success' : (llmEnabled ? 'failed' : 'llm_disabled')),
          samplesExtracted: llmData && Array.isArray(llmData.samples) ? llmData.samples.length : 0,
          protocolsExtracted: llmData && Array.isArray(llmData.protocols) ? llmData.protocols.length : 0,
          errors: extractionRes?.failReason ? [String(extractionRes.failReason)] : [],
          warnings: Array.isArray(extractionRes?.agentReport?.validation?.warnings)
            ? extractionRes.agentReport.validation.warnings.map(w => typeof w === 'string' ? w : (w?.message || JSON.stringify(w)))
            : []
        },
        files: {
          protocolPath: exp.protocolFilename ? `protocols/${exp.protocolFilename}` : '',
          isaPath: 'isa.assay.xlsx',
          dataFiles: Array.isArray(exp.uploads) ? exp.uploads.map(u => u.real_name || u.name || '').filter(Boolean) : []
        },
        agentTrace: extractionRes?.agentTrace || null
      });
      if (meta && meta.source) {
        if (isKadi) {
          meta.source.kadi4mat = { recordId: entryIdStr, title: exp.title || assayName, instance: exp.sourceInstance || ctx.sourceLabel || '' };
        } else {
          meta.source.file = { id: entryIdStr, title: exp.title || assayName, format: exp.sourceFormat || 'eln' };
        }
      }
      const sessStore = window.Elab2ArcAgentSessionStore;
      if (meta && meta.llm && sessStore && typeof sessStore.getSession === 'function') {
        const sk = sessStore.makeSessionKey
          ? sessStore.makeSessionKey({ sourceType: isKadi ? 'kadi4mat' : 'file', entryId: entryIdStr })
          : `${isKadi ? 'kadi4mat' : 'file'}:${entryIdStr}`;
        const sess = sessStore.getSession(sk);
        const rawStream = String(sess?.streamText || '').trim();
        if (rawStream) {
          const cleanStream = typeof sessStore.scrubSensitiveText === 'function' ? sessStore.scrubSensitiveText(rawStream) : rawStream;
          meta.llm.streamExcerpt = cleanStream.slice(-4000);
        }
      }
      await window.Elab2ArcMetadata.saveMetadataToARC(meta, baseAssayPath);
      if (typeof window.displayConversionMetadata === 'function') {
        try { window.displayConversionMetadata(meta); } catch (_) {}
      }
      return meta;
    }
    const fallbackMeta = {
      schema: 'elab2arc-metadata/1',
      convertedAt: new Date().toISOString(),
      sourceFormat: exp.sourceFormat || 'eln',
      sourceEln: exp.sourceEln || ctx.sourceLabel || '',
      entryId: entryIdStr,
      title: exp.title || assayName,
      assayId: assayName,
      llmEnabled: Boolean(ctx.llmEnabled),
      llmStatus: llmStatus || (llmData ? 'success' : 'disabled'),
      protocolCount: llmData && Array.isArray(llmData.protocols) ? llmData.protocols.length : 0
    };
    const json = JSON.stringify(fallbackMeta, null, 2) + '\n';
    await fs.promises.writeFile(memfsJoin(metaDir, 'latest.json'), json);
    await fs.promises.writeFile(memfsJoin(metaDir, `conversion-${Date.now()}.json`), json);
    return fallbackMeta;
  }

  async function extractAltEntryLlm({
    fs, exp, assayName, baseAssayPath, datasetPath, protocolFilename, combinedMarkdown,
    prevSyncRecord, sessionKey, sourceType, entryId, baseProgress, ctx
  }) {
    if (!ctx.llmEnabled) {
      return { llmData: null, llmStatus: 'disabled', extractionRes: null };
    }
    const mdTrimmed = String(combinedMarkdown || '').trim();
    const pipeline = window.Elab2ArcConversionPipeline || null;
    const isImproveMode = ctx.unchangedHandling === 'improve';
    const existingDraft = (isImproveMode && pipeline && typeof pipeline.readExistingDraftFromArc === 'function')
      ? await pipeline.readExistingDraftFromArc({
          fs,
          git: window.git || null,
          gitRoot: ctx.gitRoot,
          baseAssayPath,
          protocolFilename,
          prevSyncRecord
        })
      : null;

    if (mdTrimmed.length < 40 && !existingDraft) {
      return { llmData: null, llmStatus: 'skipped_empty', extractionRes: null };
    }

    const learnedPreferences = window.Elab2ArcAgentSessionStore?.buildLearnedPreferencesPromptBlock?.() || '';
    const llmMeta = {
      protocolFilename: protocolFilename || `${assayName}.altinput.md`,
      protocolPath: `assays/${assayName}/protocols/${protocolFilename || `${assayName}.altinput.md`}`,
      assayId: assayName
    };

    if (window.Elab2ArcEntryExtraction && typeof window.Elab2ArcEntryExtraction.runEntryExtraction === 'function') {
      let agentUiCtrl = null;
      const extractionRes = await window.Elab2ArcEntryExtraction.runEntryExtraction({
        llmConfig: ctx.llmConfig,
        markdown: combinedMarkdown,
        assayId: assayName,
        elabid: entryId,
        entryType: exp.sourceFormat || sourceType,
        instance: exp.sourceInstance || ctx.sourceLabel || '',
        protocolMetadata: llmMeta,
        gitRoot: ctx.gitRoot,
        datasetPath,
        baseProgress,
        existingDraft,
        learnedPreferences,
        bypassPreviewCache: Boolean(existingDraft),
        fs,
        edgeOcr: window.Elab2ArcEdgeOCR || null,
        agent: window.Elab2ArcAgent || null,
        llm: window.Elab2ArcLLM || null,
        dmpBridge: window.Elab2ArcDmpBridge || null,
        signal: ctx.signal || null,
        createAbortError: pipeline?.createUserAbortError,
        onInfo: (msg, pct) => {
          log(String(msg || '').replace(/<[^>]+>/g, ''));
          pipeline?.updateUnifiedProgress?.({ text: msg, pct });
        },
        onToast: (msg, level) => {
          if (typeof window.showToast === 'function') window.showToast(msg, level);
        },
        onAgentStart: ({ steering, onStopLlm }) => {
          window._elab2arcActiveSteering = steering || null;
          agentUiCtrl = pipeline?.ensureAgentPanelController?.(true) || null;
          agentUiCtrl?.attachRun?.({
            steering,
            onStopLlm,
            sessionKey,
            title: exp.title || assayName,
            sourceType,
            entryType: exp.sourceFormat || sourceType,
            entryId,
            protocolText: combinedMarkdown
          });
        },
        onAgentEnd: () => { window._elab2arcActiveSteering = null; },
        onAgentEvent: (ev) => { agentUiCtrl?.handleEvent?.(ev); }
      });

      let llmData = extractionRes?.llmData || null;
      if (llmData && window.Elab2ArcEnrichment && typeof window.Elab2ArcEnrichment.enrichLlmData === 'function') {
        try {
          const enriched = await window.Elab2ArcEnrichment.enrichLlmData(llmData, { protocolText: combinedMarkdown });
          if (enriched) llmData = enriched;
        } catch (_) {}
      }
      const llmStatus = llmData
        ? (extractionRes?.llmStoppedByUser ? 'partial' : 'success')
        : (extractionRes?.llmStoppedByUser ? 'stopped' : 'failed');
      return { llmData, llmStatus, extractionRes };
    }

    // Fallback when Elab2ArcEntryExtraction is not loaded (lightweight unit test)
    let llmData = null;
    if (window.Elab2ArcAgent && typeof window.Elab2ArcAgent.runExtractionAgent === 'function') {
      const agentRes = await window.Elab2ArcAgent.runExtractionAgent({
        protocolText: combinedMarkdown,
        metadata: llmMeta,
        existingDraft,
        learnedPreferences
      });
      llmData = agentRes?.llmData || null;
    } else if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.callTogetherAI === 'function') {
      llmData = await window.Elab2ArcLLM.callTogetherAI(combinedMarkdown, false, llmMeta);
    }
    return { llmData, llmStatus: llmData ? 'success' : 'failed', extractionRes: null };
  }

  async function computeAltEntryDiffHtml({ fs, gitRoot, baseAssayPath, jsonFullPath, llmData, prevSyncRecord }) {
    if (!window.Elab2ArcTables || typeof window.Elab2ArcTables.renderChangedEntryDiffHtml !== 'function') {
      return '';
    }
    let jsonStatus = llmData ? 'new' : 'none';
    let jsonDiff = null;
    let jsonRelPath = '';
    let jsonBaselinePath = '';
    if (llmData && jsonFullPath && window.Elab2ArcFsService?.resolveHeadBaseline && window.git) {
      jsonRelPath = window.Elab2ArcFsService.toRepoRelPath(gitRoot, jsonFullPath);
      try {
        const base = await window.Elab2ArcFsService.resolveHeadBaseline({
          fs,
          git: window.git,
          gitRoot,
          targetRelPath: jsonRelPath,
          prevSyncRecord: prevSyncRecord || null,
          fallbackSubdir: 'protocols',
          fallbackPattern: /\.(elab2arc|altinput)\.json$/i
        });
        const cls = window.Elab2ArcFsService.classifyJsonAgainstHead({
          baseline: base,
          nextJson: llmData,
          diffJson: window.Elab2ArcSync?.diffJson
        });
        jsonStatus = cls.status;
        jsonDiff = cls.diff;
        jsonBaselinePath = cls.baselinePath;
      } catch (_) {}
    }
    return window.Elab2ArcTables.renderChangedEntryDiffHtml({
      mdStatus: prevSyncRecord ? 'modified' : 'new',
      isaStatus: prevSyncRecord ? 'modified' : 'new',
      jsonStatus,
      jsonDiff,
      jsonRelPath,
      jsonBaselinePath,
      currJson: llmData
    });
  }

  async function convertExperiment(exp, index, ctx) {
    const fs = window.FS.fs;
    const pipeline = window.Elab2ArcConversionPipeline || null;
    const baseProgress = Math.round(5 + (index / Math.max(1, ctx.total || 1)) * 85);
    if (ctx.assertNotAborted) ctx.assertNotAborted();

    const prevMatch = findExistingAltSyncRecord(fs, ctx.gitRoot, exp);
    const skipCheck = await shouldSkipUnchangedAltEntry(fs, exp, ctx, prevMatch);
    if (skipCheck.skip) {
      const msg = `⏭️ Skipped "${exp.title}": unchanged since last conversion in ARC`;
      log(msg);
      pipeline?.updateUnifiedProgress?.({ text: msg, pct: ((index + 1) / Math.max(1, ctx.total || 1)) * 90 });
      return { status: 'skipped', assayName: prevMatch?.assayName || '', syncRecord: skipCheck.record };
    }

    const canReuseAssay = Boolean(
      prevMatch &&
      prevMatch.assayName &&
      (!ctx.usedAssayNames || !ctx.usedAssayNames.has(prevMatch.assayName.toLowerCase()))
    );
    const assayName = canReuseAssay
      ? (ctx.usedAssayNames?.add(prevMatch.assayName.toLowerCase()), prevMatch.assayName)
      : buildAssayFolderName(exp, index, ctx.usedAssayNames, fs, ctx.gitRoot);
    const baseAssayPath = memfsJoin(ctx.gitRoot, 'assays', assayName);
    const protocolsPath = memfsJoin(baseAssayPath, 'protocols');
    const datasetPath = memfsJoin(baseAssayPath, 'dataset');

    const sourceType = exp.sourceFormat === 'kadi4mat' ? 'kadi4mat' : 'file';
    const entryId = String(exp.elabid || exp.numericId || `entry-${index + 1}`);
    const sessionKey = window.Elab2ArcAgentSessionStore?.makeSessionKey
      ? window.Elab2ArcAgentSessionStore.makeSessionKey({ sourceType, entryType: exp.sourceFormat || sourceType, entryId })
      : `${sourceType}:${entryId}`;

    log(`Converting "${exp.title}" -> assays/${assayName}`);
    pipeline?.updateUnifiedProgress?.({
      text: `Processing ${sourceType === 'kadi4mat' ? 'Kadi4Mat' : 'File'} entry ${index + 1}/${ctx.total || 1}: <b>${escapeHtml(exp.title || assayName)}</b>`,
      pct: baseProgress
    });

    const seenNames = new Set();
    let protocolFilename = null;
    const mdParts = [];
    if (ctx.llmEnabled && window.Elab2ArcLLM && typeof window.Elab2ArcLLM.resetLastCallTelemetry === 'function') {
      window.Elab2ArcLLM.resetLastCallTelemetry();
    }

    for (let i = 0; i < (exp.protocolEntries || []).length; i++) {
      if (ctx.assertNotAborted) ctx.assertNotAborted();
      const entry = exp.protocolEntries[i];
      const written = await writeProtocolEntry(fs, protocolsPath, entry, i);
      if (i === 0) protocolFilename = written.filename;
      if (entry.attachments && entry.attachments.length) {
        await writeAttachments(fs, datasetPath, entry.attachments, seenNames);
      }
      if (written.markdown && written.markdown.trim()) {
        mdParts.push(exp.protocolEntries.length > 1 ? `## ${entry.title || `Protocol ${i + 1}`}\n\n${written.markdown}` : written.markdown);
      }
    }
    if (exp.datasetFiles && exp.datasetFiles.length) {
      await writeAttachments(fs, datasetPath, exp.datasetFiles, seenNames);
    }
    const combinedMarkdown = mdParts.join('\n\n');
    exp.protocolFilename = protocolFilename || '';

    const { llmData, llmStatus, extractionRes } = await extractAltEntryLlm({
      fs, exp, assayName, baseAssayPath, datasetPath, protocolFilename, combinedMarkdown,
      prevSyncRecord: prevMatch?.record || null, sessionKey, sourceType, entryId, baseProgress, ctx
    });
    if (ctx.assertNotAborted) ctx.assertNotAborted();

    if (ctx.llmEnabled && !llmData && combinedMarkdown.trim().length >= 40 && !extractionRes?.llmStoppedByUser) {
      const reason = extractionRes?.failReason || 'Model returned empty or unparseable JSON';
      ctx.llmFailedEntries?.push({ entryType: sourceType, id: entryId, assayId: assayName, title: exp.title || assayName, reason });
      pipeline?.recordBatchLlmFailure?.({ entryType: sourceType, id: entryId, assayId: assayName, title: exp.title || assayName, reason });
    }

    let jsonFilename = '';
    let jsonFullPath = '';
    if (llmData && protocolFilename) {
      try {
        jsonFilename = protocolFilename.replace(/\.altinput\.md$/i, '.elab2arc.json').replace(/\.md$/i, '.json');
        jsonFullPath = memfsJoin(protocolsPath, jsonFilename);
        await fs.promises.writeFile(jsonFullPath, JSON.stringify(llmData, null, 2));
        if (typeof window.generateLLMGraphHTML === 'function') {
          const htmlPath = memfsJoin(protocolsPath, protocolFilename.replace(/\.md$/i, '.graph.html'));
          await fs.promises.writeFile(htmlPath, window.generateLLMGraphHTML(llmData, exp.title || assayName));
        }
      } catch (_) {}
    }

    const protocolInfo = window.Elab2ArcISA.extractProtocolInfo(protocolsPath);
    const datasetInfo = window.Elab2ArcISA.extractDatasetInfo(datasetPath);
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

    let savedMeta = null;
    try {
      savedMeta = await saveAltInputConversionMetadata(fs, baseAssayPath, exp, assayName, ctx, llmData, llmStatus, extractionRes);
    } catch (metaErr) {
      log(`Metadata write skipped for "${exp.title}": ${metaErr.message}`);
    }

    let syncRecord = null;
    try {
      syncRecord = await buildSyncRecordForExperiment(fs, ctx, exp, baseAssayPath);
    } catch (syncErr) {
      log(`Sync record skipped for "${exp.title}": ${syncErr.message}`);
    }

    const arcWebUrl = String(ctx.gitlabURL || '').replace(/\.git$/i, '');
    const fileForUrl = (llmData && jsonFilename) ? jsonFilename : protocolFilename;
    const specificFileUrl = (arcWebUrl && fileForUrl)
      ? `${arcWebUrl}/-/blob/main/assays/${assayName}/protocols/${fileForUrl}`
      : arcWebUrl;
    window._lastConversionFileUrl = specificFileUrl;

    const diffHtml = await computeAltEntryDiffHtml({
      fs, gitRoot: ctx.gitRoot, baseAssayPath, jsonFullPath, llmData, prevSyncRecord: prevMatch?.record || null
    });
    const panelCtrl = pipeline?.ensureAgentPanelController?.(Boolean(llmData || diffHtml)) || null;
    if (diffHtml || specificFileUrl) {
      panelCtrl?.recordEntryChanges?.({
        sessionKey,
        title: exp.title || assayName,
        entryLabel: `${sourceType === 'kadi4mat' ? 'Kadi4Mat' : 'File'} #${entryId}`,
        fileUrl: specificFileUrl || '',
        diffHtml
      });
    }

    if (window.Elab2ArcAgentSessionStore?.upsertSession) {
      const activeBatchId = window.Elab2ArcAgentSessionStore.getCurrentBatchId?.() || null;
      window.Elab2ArcAgentSessionStore.upsertSession(sessionKey, {
        sourceType,
        entryType: exp.sourceFormat || sourceType,
        entryId,
        title: exp.title || assayName,
        assayId: assayName,
        status: llmData ? 'done' : (extractionRes?.llmStoppedByUser ? 'stopped' : (ctx.llmEnabled && combinedMarkdown.trim().length >= 40 ? 'failed' : 'done')),
        ...(activeBatchId ? { batchId: activeBatchId } : {}),
        protocolText: combinedMarkdown,
        draft: llmData,
        metadata: savedMeta,
        diffHtml,
        fileUrl: specificFileUrl || '',
        arcContext: {
          arcName: ctx.arcName || ctx.gitRoot.replace(/\/+$/, ''),
          gitRoot: ctx.gitRoot,
          gitlabURL: ctx.gitlabURL,
          baseAssayPath,
          targetRelPath: `assays/${assayName}`,
          protocolFilename: protocolFilename || '',
          jsonFilename,
          assayId: assayName,
          isStudy: false,
          sourceType,
          entryType: exp.sourceFormat || sourceType,
          entryId,
          title: exp.title || assayName,
          instance: exp.sourceInstance || ctx.sourceLabel || '',
          author: exp.fullname || '',
          firstName: exp.firstname || '',
          lastName: exp.lastname || '',
          email: exp.email || '',
          teamName: exp.teamName || '',
          prevSyncRecord: syncRecord || prevMatch?.record || null
        },
        updatedAt: Date.now()
      });
    }

    const commitEntryType = exp.sourceFormat === 'eln'
      ? 'eln'
      : (exp.sourceFormat === 'kadi4mat' ? 'kadi4mat' : 'local-file');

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
      commitEntryType,
      specificFileUrl,
      syncRecord
    );

    log(`Done: "${exp.title}"`);
    return { status: 'converted', assayName, syncRecord, specificFileUrl };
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
    if (window._conversionRunning) {
      notify('Please wait until the running conversion has finished.', 'warning');
      return false;
    }

    const storeGitUrl = window.Elab2ArcStore?.getState?.()?.arc?.gitUrl || '';
    const domGitUrl = (document.getElementById('gitlabInfo')?.textContent || '').trim();
    const gitlabURL = (domGitUrl && !domGitUrl.includes('Please select') && domGitUrl !== 'GitLab URL')
      ? domGitUrl
      : storeGitUrl;
    if (!gitlabURL || gitlabURL.includes('Please select') || gitlabURL === 'GitLab URL') {
      notify('Please select a target ARC in the ARC tab first.', 'warning');
      return false;
    }
    const datahubtoken = getDatahubTokenSafe();
    if (!datahubtoken) {
      notify('Please set your DataHUB token in the Token tab first.', 'warning');
      return false;
    }

    const pipeline = window.Elab2ArcConversionPipeline || null;
    const llmConfig = resolveAltLlmConfig();
    const unchangedHandling = window.Elab2ArcStore?.getState?.()?.unchangedHandling || 'skip';
    const isKadi = String(sourcePrefix || '').includes('kadi4mat') || experiments.some((e) => e && e.sourceFormat === 'kadi4mat');
    window._lastConversionSource = isKadi ? 'kadi4mat' : 'file';

    const cloneUrl = gitlabURL.endsWith('.git') ? gitlabURL : `${gitlabURL}.git`;
    const pathParts = gitlabURL.replace(/\.git$/, '').split('/').filter(Boolean);
    const arcName = pathParts.length ? pathParts[pathParts.length - 1] : 'arc';
    const gitRoot = arcName;
    const arcWebUrl = gitlabURL.replace(/\.git$/i, '');

    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const signal = abortController ? abortController.signal : null;
    window._conversionRunning = true;
    window._activeBatchAbortController = abortController;
    window._activeBatchContext = {
      totalEntries: experiments.length,
      completedEntries: 0,
      currentEntryLabel: '',
      arcName,
      aborted: false,
      abortReason: '',
      llmFailedEntries: []
    };
    window._lastLlmFailedEntries = [];

    const assertNotAborted = () => {
      if (signal?.aborted || window._activeBatchContext?.aborted) {
        const reason = window._activeBatchContext?.abortReason || 'Stopped by user';
        if (pipeline?.createUserAbortError) throw pipeline.createUserAbortError(reason);
        const err = new Error(reason);
        err.name = 'AbortError';
        err.isUserAbort = true;
        throw err;
      }
    };

    pipeline?.openUnifiedStatusModal?.({
      gitlabURL,
      title: `Conversion Status — ${sourceLabel || (isKadi ? 'Kadi4Mat' : 'File Import')}`,
      clearSessions: false
    });
    pipeline?.setBatchRunningControls?.(true);
    window.Elab2ArcStore?.getState?.().beginConversionJob?.({
      arcName,
      totalEntries: experiments.length,
      phase: 'cloning'
    });

    const convertedNames = [];
    const skippedNames = [];
    const llmFailedEntries = [];
    let finalFileUrl = arcWebUrl;

    try {
      const runImport = async () => {
        const fs = window.FS.fs;
        if (!fs.existsSync(gitRoot)) {
          log(`Cloning ${cloneUrl} -> ${gitRoot}`);
          pipeline?.updateUnifiedProgress?.({ text: `Cloning ${arcName}…`, pct: 5 });
          await window.datahubClone(cloneUrl, gitRoot, datahubtoken);
        } else {
          log(`Using already-cloned ${gitRoot}`);
        }
        assertNotAborted();

        if (window.Elab2ArcSkeleton && typeof window.Elab2ArcSkeleton.ensureArcSkeleton === 'function') {
          await window.Elab2ArcSkeleton.ensureArcSkeleton(fs, window.git, gitRoot);
        }
        if (window.Elab2ArcAgentSessionStore?.loadProjectMemoryFromArcMemfs) {
          try { window.Elab2ArcAgentSessionStore.loadProjectMemoryFromArcMemfs({ fs, gitRoot, arcName }); } catch (_) {}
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
          arcName,
          gitRoot,
          llmEnabled: llmConfig.enabled,
          llmConfig,
          llmMode: llmConfig.aiMode || storageGet('llmAgenticMode') || 'auto',
          unchangedHandling,
          usedAssayNames: new Set(),
          investigation,
          total: experiments.length,
          sourceLabel: sourcePrefix || sourceLabel,
          signal,
          assertNotAborted,
          llmFailedEntries
        };

        window.Elab2ArcStore?.getState?.().updateConversionJob?.({ phase: 'converting' });

        for (let i = 0; i < experiments.length; i++) {
          assertNotAborted();
          const exp = experiments[i];
          if (window._activeBatchContext) {
            window._activeBatchContext.currentEntryLabel = `${exp.title || `Entry ${i + 1}`} (${i + 1}/${experiments.length})`;
          }
          const res = await convertExperiment(exp, i, ctx);
          if (res?.status === 'skipped') {
            skippedNames.push(exp.title || `entry-${i + 1}`);
          } else {
            convertedNames.push(exp.title || `entry-${i + 1}`);
            if (res?.specificFileUrl) finalFileUrl = res.specificFileUrl;
          }
          if (window._activeBatchContext) window._activeBatchContext.completedEntries = i + 1;
        }
        assertNotAborted();
        if (convertedNames.length > 0) {
          await commitAndPushInvestigation(fs, gitRoot, investigation, datahubtoken);
        }
      };

      if (window.Elab2ArcBackgroundGuard && typeof window.Elab2ArcBackgroundGuard.runWithBackgroundGuard === 'function') {
        await window.Elab2ArcBackgroundGuard.runWithBackgroundGuard('alt-input-convert', runImport, {
          onVisibilityChange(hidden) {
            if (hidden) log('ℹ️ Browser tab hidden during import — conversion continues in the background via Web Worker scheduler & Web Lock.');
          }
        });
      } else {
        await runImport();
      }

      if (window.Elab2ArcAgentSessionStore?.loadSessionsFromArcMemfs) {
        try {
          await window.Elab2ArcAgentSessionStore.loadSessionsFromArcMemfs({ fs, gitRoot, arcName });
        } catch (_) {}
      }
      const sessions = window.Elab2ArcAgentSessionStore?.listSessions?.() || [];
      const panelCtrl = pipeline?.ensureAgentPanelController?.(sessions.length > 0) || null;
      panelCtrl?.renderEntrySwitcher?.();
      panelCtrl?.enterPostConversionMode?.();

      window._lastLlmFailedEntries = [...llmFailedEntries];
      const msg = skippedNames.length > 0
        ? `Done. ${convertedNames.length} converted, ${skippedNames.length} unchanged skipped into ${arcName}.`
        : `Done. Converted ${convertedNames.length} entry(s) into ${arcName}.`;
      pipeline?.finalizeUnifiedStatusModal?.({
        ok: llmFailedEntries.length === 0,
        message: msg,
        failedEntries: llmFailedEntries,
        totalEntries: experiments.length,
        finalFileUrl,
        arcName
      });
      window.Elab2ArcStore?.getState?.().finishConversionJob?.({
        phase: 'completed',
        completedEntries: convertedNames.length + skippedNames.length,
        convertedCount: convertedNames.length,
        skippedCount: skippedNames.length,
        failedCount: llmFailedEntries.length
      });
      try {
        window.dispatchEvent(new CustomEvent('elab2arc:conversion-complete', {
          detail: {
            converted: convertedNames.length,
            skipped: skippedNames.length,
            arcWebUrl,
            finalFileUrl,
            message: msg
          }
        }));
      } catch (_) {}
      notify(msg, llmFailedEntries.length > 0 ? 'warning' : 'success');
      return true;
    } catch (error) {
      const wasAbort = Boolean(error?.isUserAbort || error?.name === 'AbortError' || signal?.aborted || window._activeBatchContext?.aborted);
      if (wasAbort) {
        const abortReason = window._activeBatchContext?.abortReason || error?.message || 'Stopped by user';
        pipeline?.showConversionInterruptedUI?.({
          completedCount: convertedNames.length + skippedNames.length,
          totalEntries: experiments.length,
          currentEntryLabel: window._activeBatchContext?.currentEntryLabel || '',
          reason: abortReason
        });
        pipeline?.finalizeUnifiedStatusModal?.({
          ok: false,
          aborted: true,
          message: `Conversion stopped (${convertedNames.length} converted, ${skippedNames.length} skipped of ${experiments.length}).`,
          totalEntries: experiments.length,
          arcName
        });
        window.Elab2ArcStore?.getState?.().finishConversionJob?.({
          phase: 'aborted',
          completedEntries: convertedNames.length + skippedNames.length,
          convertedCount: convertedNames.length,
          skippedCount: skippedNames.length,
          abortReason
        });
        notify('⏹ Conversion stopped by user.', 'warning');
        return false;
      }
      pipeline?.finalizeUnifiedStatusModal?.({
        ok: false,
        message: error?.message || String(error),
        totalEntries: experiments.length,
        arcName
      });
      window.Elab2ArcStore?.getState?.().finishConversionJob?.({
        phase: 'failed',
        completedEntries: convertedNames.length + skippedNames.length,
        convertedCount: convertedNames.length,
        skippedCount: skippedNames.length,
        error: error?.message || String(error)
      });
      throw error;
    } finally {
      window._conversionRunning = false;
      window._activeBatchAbortController = null;
      window._activeBatchContext = null;
      window._elab2arcActiveSteering = null;
      pipeline?.setBatchRunningControls?.(false);
    }
  }

  async function runConversion() {
    const convertBtn = document.getElementById('extConvertBtn');
    const result = state.parseResult;
    const selected = getSelectedExperiments();
    if (!result || !selected.length) return;

    if (convertBtn) convertBtn.disabled = true;
    try {
      const formatTag = result.format === 'eln' ? 'eln' : (result.format || 'local-file');
      await runExperimentsToArc(
        selected,
        state.fileName || result.format,
        `alt-input:${formatTag}:${state.fileName || result.format}`
      );
    } catch (error) {
      console.error('[AltInput] Conversion failed:', error);
      notify('Conversion failed: ' + error.message, 'danger');
    } finally {
      if (convertBtn) convertBtn.disabled = state.selectedEntryIds.size === 0;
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

  function syncKadiSelectionToStore() {
    const selectedItems = (state.kadiRecords || [])
      .filter((rec) => state.selectedKadiIds.has(String(rec.id)))
      .map((rec) => ({
        id: String(rec.id),
        title: String(rec.title || rec.identifier || rec.id),
        type: 'kadi4mat'
      }));
    const continueBtn = document.getElementById('kadiContinueToArcBtn');
    if (continueBtn) continueBtn.disabled = selectedItems.length === 0;
    const store = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function' ? window.Elab2ArcStore : null;
    if (store && typeof store.getState().setAltSelection === 'function') {
      store.getState().setAltSelection({
        source: 'kadi4mat',
        label: state.kadiUrl || 'Kadi4Mat',
        items: selectedItems
      });
    }
    if (window.Elab2ArcRedesign && typeof window.Elab2ArcRedesign.updateSelectionUI === 'function') {
      window.Elab2ArcRedesign.updateSelectionUI();
    }
  }

  function updateKadiConvertButton() {
    const btn = document.getElementById('kadiConvertBtn');
    const n = state.selectedKadiIds.size;
    if (btn) {
      btn.disabled = n === 0;
      btn.textContent = n > 0 ? `Convert ${n} selected Kadi4Mat record(s)` : 'Convert Selected Kadi4Mat Records';
    }
    syncKadiSelectionToStore();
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
      await runExperimentsToArc(experiments, `Kadi4Mat (${state.kadiUrl})`, `alt-input:kadi4mat:${state.kadiUrl}`);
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

  let _domEventsBound = false;

  function bindAltInputDomEvents() {
    if (_domEventsBound || typeof document === 'undefined') return;
    _domEventsBound = true;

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
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bindAltInputDomEvents);
    } else {
      bindAltInputDomEvents();
    }
  }

  async function previewFile(file) {
    await handleFileSelected(file);
    return state.previewModel;
  }

  window.Elab2ArcAltInputConvert = {
    runConversion,
    previewFile,
    buildFilePreview,
    getPreviewModel: () => state.previewModel,
    setEntrySelected,
    getSelectedEntries: () => (state.previewModel ? state.previewModel.entries.filter(e => state.selectedEntryIds.has(String(e.id))) : []),
    buildAssayFolderName,
    connectKadi4Mat,
    convertSelectedKadiRecords,
    _internal: {
      escapeHtml,
      getDatahubTokenSafe,
      looksLikeHashOrUuid,
      shortHashSuffix,
      htmlToCleanMarkdown,
      stripHtmlToPlainText,
      buildSyncRecordForExperiment,
      saveAltInputConversionMetadata,
      convertExperiment,
      runExperimentsToArc,
      renderKadiRecords,
      syncFileSelectionToStore,
      syncKadiSelectionToStore,
      findExistingAltSyncRecord,
      shouldSkipUnchangedAltEntry
    }
  };
  window.Elab2ArcAltInput = window.Elab2ArcAltInputConvert;
  window.previewAltInputFile = previewFile;

})(window);
