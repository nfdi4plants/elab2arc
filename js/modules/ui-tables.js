/**
 * Pure HTML rendering helpers for eLabFTW entry tables, Linked-Items lists,
 * and the Sync Check comparison modal (Phase 2b).
 *
 * Strictly escapes all untrusted API strings to prevent XSS and uses
 * type-prefixed IDs (multiCheckExp* / multiCheckRes*) to avoid DOM ID collisions.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcTables = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeIntId(raw) {
    const n = Number(String(raw == null ? '' : raw).trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  function renderInArcBadge(status, arcSelected) {
    if (!arcSelected && !status) {
      return '<span class="text-muted small">choose an ARC in the ARCs tab</span>';
    }
    const norm = String(status || '').toLowerCase();
    if (norm === 'unchanged' || norm === 'already converted') {
      return '<span class="badge bg-light text-dark border">already converted</span>';
    }
    if (norm === 'llm-model-changed') {
      return '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle" title="Converted earlier with a different LLM model/provider">model changed</span>';
    }
    if (norm === 'llm-requested') {
      return '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle" title="Converted earlier without AI annotation">needs AI</span>';
    }
    if (norm === 'changed' || norm === 'edited' || norm === 'missing' || norm === 'retargeted' || norm === 'invalid-record') {
      return '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">changed</span>';
    }
    if (norm === 'new') {
      return '<span class="badge bg-success-subtle text-success border border-success-subtle">new</span>';
    }
    if (norm === 'checking') {
      return '<span class="badge bg-light text-muted border">checking…</span>';
    }
    if (norm === 'error') {
      return '<span class="badge bg-danger-subtle text-danger border border-danger-subtle" title="Could not check status against ARC">check failed</span>';
    }
    if (norm === 'unchecked' && arcSelected) {
      return '<span class="badge bg-light text-muted border">not checked</span>';
    }
    return '<span class="text-muted small">choose an ARC in the ARCs tab</span>';
  }

  function renderInlineSyncStatusBadge(status) {
    const norm = String(status || '').toLowerCase();
    if (norm === 'llm-model-changed') {
      return '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle fw-normal" style="font-size:0.7rem;" title="Converted earlier with a different LLM model/provider">Model changed</span>';
    }
    if (norm === 'llm-requested') {
      return '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle fw-normal" style="font-size:0.7rem;" title="Converted earlier without AI annotation">Needs AI</span>';
    }
    if (norm === 'changed' || norm === 'modified' || norm === 'edited' || norm === 'missing' || norm === 'retargeted' || norm === 'invalid-record') {
      return '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle fw-normal" style="font-size:0.7rem;">Modified</span>';
    }
    if (norm === 'unchanged' || norm === 'synced' || norm === 'already converted') {
      return '<span class="badge bg-success-subtle text-success border border-success-subtle fw-normal" style="font-size:0.7rem;">Synced</span>';
    }
    if (norm === 'new') {
      return '<span class="badge bg-info-subtle text-info-emphasis border border-info-subtle fw-normal" style="font-size:0.7rem;">New</span>';
    }
    if (norm === 'checking') {
      return '<span class="badge bg-light text-muted border fw-normal" style="font-size:0.7rem;">Checking…</span>';
    }
    if (norm === 'error') {
      return '<span class="badge bg-danger-subtle text-danger border border-danger-subtle fw-normal" style="font-size:0.7rem;">Check failed</span>';
    }
    return '';
  }

  function hasPreviewCacheEntry(previewCache, entryId, typeKey, instance) {
    if (!previewCache || entryId === undefined || entryId === null) return false;
    const g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null);
    const extMod = g && g.Elab2ArcEntryExtraction;
    if (extMod && typeof extMod.findPreviewCacheEntry === 'function') {
      return Boolean(extMod.findPreviewCacheEntry(previewCache, { id: entryId, entryType: typeKey, instance }));
    }
    const idStr = String(entryId).trim();
    const normType = /res|item/i.test(String(typeKey || '')) ? 'resource' : 'experiment';
    const suffix = `|${normType}|${idStr}`;
    for (const k of Object.keys(previewCache)) {
      if (k.endsWith(suffix) && previewCache[k]) return true;
    }
    const legacy = previewCache[entryId];
    if (!legacy) return false;
    if (legacy.entryType && (/res|item/i.test(String(legacy.entryType)) ? 'resource' : 'experiment') !== normType) {
      return false;
    }
    return true;
  }

  function renderElabWorkbenchRows(entries, typeKey, config, opts = {}) {
    if (!Array.isArray(entries) || !config) return '';
    const previewCache = opts.previewCache || null;
    const instance = opts.instance || '';
    const syncStatusMap = opts.syncStatusMap || null;
    const normType = String(typeKey || '').toLowerCase();
    const safeType = escapeHtml(typeKey);
    const jsEntryType = normType === 'resource' ? 'resource' : 'experiment';
    const shortPrefix = escapeHtml(config.short || '');
    const typeBadgeClass = normType === 'resource'
      ? 'bg-info-subtle text-info-emphasis border border-info-subtle'
      : 'bg-primary-subtle text-primary-emphasis border border-primary-subtle';
    const rows = [];

    for (const entry of entries) {
      if (!entry || !entry.id) continue;
      const numericId = safeIntId(entry.id);
      const safeIdAttr = escapeHtml(numericId !== null ? numericId : entry.id);
      const checkboxId = `check${shortPrefix}${safeIdAttr}`;
      const statusKey = `${normType}:${safeIdAttr}`;
      const rowSyncStatus = syncStatusMap ? syncStatusMap[statusKey] : '';
      const syncBadgeHtml = renderInlineSyncStatusBadge(rowSyncStatus);

      const reviewBtn = config.hasPreview
        ? `<button class="elab-inline-review-btn" type="button"
                    data-bs-toggle="modal"
                    data-bs-target="#elabPreviewCanvas"
                    data-id="${safeIdAttr}"
                    data-type="${safeType}"
                    id="preview${shortPrefix}${safeIdAttr}"
                    onclick="elabPreview(this)"
                    title="Review &amp; preview eLabFTW entry">
              Review
            </button>`
        : '';

      const hasCachedGraph = hasPreviewCacheEntry(previewCache, entry.id, typeKey, instance);
      const graphBtn = (config.hasPreview && numericId !== null)
        ? `<button class="btn btn-sm btn-outline-primary py-0 px-1${hasCachedGraph ? '' : ' d-none'}" type="button"
                    data-id="${numericId}"
                    data-type="${safeType}"
                    id="graph${shortPrefix}${numericId}"
                    onclick="openPreviewGraph(${numericId}, '${jsEntryType}')"
                    title="View pre-conversion LLM graph">
              🔮
            </button>`
        : '';

      const extraDiv = config.hasPreview
        ? `<div class="elab-linked-slot" id="linked${safeType}${safeIdAttr}"></div>`
        : '';

      rows.push(`
          <tr class="elab-entry-row" data-entry-type="${safeType}" data-entry-id="${safeIdAttr}">
            <th scope="row" class="elab-col-type" data-col="type" data-label="Type"><span class="badge ${typeBadgeClass} fw-normal">${escapeHtml(config.displayName)}</span></th>
            <td class="elab-col-id font-monospace text-muted" data-col="id" data-label="ID">${safeIdAttr}</td>
            <td class="elab-col-name" data-col="name" data-label="Name">
              <div class="elab-title-inline-wrap">
                <div class="elab-title-main">
                  <a class="elab-title-link" href="javascript:void(0)" onclick="elabPreview(this)" data-id="${safeIdAttr}" data-type="${safeType}">${escapeHtml(entry.title)}</a>
                  <span class="elab-inline-sync-slot" data-sync-key="${escapeHtml(statusKey)}">${syncBadgeHtml}</span>
                  ${graphBtn}
                </div>
                <div class="elab-inline-actions">
                  <label class="elab-inline-select-pill" for="${checkboxId}">
                    <input class="form-check-input" type="checkbox"
                          data-id="${safeIdAttr}"
                          data-type="${safeType}"
                          id="${checkboxId}"
                          onchange="addidToText(this)"
                          value="option1">
                    <span class="elab-inline-sel-label">Select</span>
                  </label>
                  ${reviewBtn}
                </div>
              </div>
              ${extraDiv}
            </td>
            <td class="elab-col-date text-nowrap text-muted" data-col="date" data-label="Date">${escapeHtml(entry.date)}</td>
            <td class="elab-col-author text-muted" data-col="author" data-label="Author">${escapeHtml(entry.fullname)}</td>
          </tr>
        `);
    }
    return rows.join('');
  }

  function renderElabTableRows(entries, typeKey, config, opts = {}) {
    if (!Array.isArray(entries) || !config) return '';
    const previewCache = opts.previewCache || null;
    const syncStatusMap = opts.syncStatusMap || null;
    const arcSelected = Boolean(opts.arcSelected);
    const rows = [];

    for (const entry of entries) {
      if (!entry || !entry.id) continue;
      const numericId = safeIntId(entry.id);
      const safeIdAttr = escapeHtml(numericId !== null ? numericId : entry.id);
      const safeType = escapeHtml(typeKey);
      const normType = String(typeKey || '').toLowerCase();
      const shortPrefix = escapeHtml(config.short || '');
      const checkboxId = `check${shortPrefix}${safeIdAttr}`;
      const statusKey = `${normType}:${safeIdAttr}`;
      const rowSyncStatus = syncStatusMap ? syncStatusMap[statusKey] : '';

      const previewBtn = config.hasPreview
        ? `<button class="btn btn-sm btn-outline-secondary" type="button"
                    data-bs-toggle="modal"
                    data-bs-target="#elabPreviewCanvas"
                    data-id="${safeIdAttr}"
                    data-type="${safeType}"
                    id="preview${shortPrefix}${safeIdAttr}"
                    onclick="elabPreview(this)"
                    >
              Preview
            </button>`
        : '';

      const hasCachedGraph = hasPreviewCacheEntry(previewCache, entry.id, typeKey, opts.instance || '');
      const jsEntryType = normType === 'resource' ? 'resource' : 'experiment';
      const graphBtn = (config.hasPreview && numericId !== null)
        ? `<button class="btn btn-sm btn-outline-primary ms-1${hasCachedGraph ? '' : ' d-none'}" type="button"
                    data-id="${numericId}"
                    data-type="${safeType}"
                    id="graph${shortPrefix}${numericId}"
                    onclick="openPreviewGraph(${numericId}, '${jsEntryType}')"
                    title="View pre-conversion LLM graph"
                    >
              🔮
            </button>`
        : '';

      const extraDiv = config.hasPreview
        ? `<div class="elab-linked-slot" id="linked${safeType}${safeIdAttr}"></div>`
        : '';

      const typeBadgeClass = normType === 'resource'
        ? 'bg-info-subtle text-info-emphasis border border-info-subtle'
        : 'bg-primary-subtle text-primary-emphasis border border-primary-subtle';

      rows.push(`
          <tr class="elab-entry-row" data-entry-type="${safeType}" data-entry-id="${safeIdAttr}">
            <th scope="row" class="elab-col-type" data-label="Type"><span class="badge ${typeBadgeClass} fw-normal">${escapeHtml(config.displayName)}</span></th>
            <td class="elab-col-id" data-label="ID">${safeIdAttr}</td>
            <td class="elab-col-name" data-label="Name"><a href="javascript:void(0)" onclick="elabPreview(this)" data-id="${safeIdAttr}" data-type="${safeType}">${escapeHtml(entry.title)}</a></td>
            <td class="elab-col-date" data-label="Date">${escapeHtml(entry.date)}</td>
            <td class="elab-col-author" data-label="Author">${escapeHtml(entry.fullname)}</td>
            <td class="elab-col-inarc" data-label="In ARC" data-inarc-key="${escapeHtml(statusKey)}">${renderInArcBadge(rowSyncStatus, arcSelected)}</td>
            <td class="elab-col-actions" data-label="Selection/Preview">
              <div class="elab-action-bar">
                <div class="form-check form-check-inline elab-select-check mb-0">
                  <input class="form-check-input" type="checkbox"
                        data-id="${safeIdAttr}"
                        data-type="${safeType}"
                        id="${checkboxId}"
                        onchange="addidToText(this)"
                        value="option1">
                  <label class="form-check-label" for="${checkboxId}"><span class="elab-select-text">Select</span></label>
                </div>
                <div class="elab-action-btns">
                  ${previewBtn}
                  ${graphBtn}
                </div>
              </div>
              ${extraDiv}
            </td>
          </tr>
        `);
    }

    return rows.join('');
  }

  function renderLinkedItemsHtml(items, opts = {}) {
    if (!Array.isArray(items)) return '';
    const isResource = String(opts.type || '').toLowerCase() === 'resource';
    const typeLabel = isResource ? 'Resource' : 'Experiment';
    const badgeLabel = isResource ? 'Resources' : 'Experiment';
    const idPrefix = isResource ? 'multiCheckRes' : 'multiCheckExp';
    const baseUrl = String(opts.instanceUrl || '').replace('api/v2/', '');

    return items.map(item => {
      const safeId = escapeHtml(item.entityid);
      const catBadge = isResource && item.category_title
        ? `<span class="badge bg-secondary ">${escapeHtml(item.category_title)}</span> `
        : '';
      return `
        <li>
          <div class="form-check-inline">
            <input class="form-check-input" type="checkbox" value="" name="multiElabCheckbox" id="${idPrefix}${safeId}" data-id="${safeId}" data-type1="${typeLabel}" onclick="linkCheck(this)" data-elabtitle="${escapeHtml(item.title)}">
            <label class="form-check-label" for="${idPrefix}${safeId}"></label>
          </div>
          <span class="badge bg-info ">${badgeLabel}</span>${catBadge}<a href="${escapeHtml(baseUrl)}/${escapeHtml(item.page)}?mode=view&id=${safeId}" target="_blank" rel="noopener noreferrer">
            ${escapeHtml(item.title)}
          </a> &nbsp;&nbsp;
        </li>
      `;
    }).join('');
  }

  function renderSyncCheckHtml({ rows = [], invalid = [], statusStyle = {}, formatChanges = () => '' } = {}) {
    const counts = {};
    rows.forEach(r => { counts[r.status] = (counts[r.status] || 0) + 1; });
    const toConvert = rows.filter(r => r.needsConversion);
    const summary = Object.entries(counts)
      .map(([status, n]) => `<span class="badge ${(statusStyle[status] && statusStyle[status][0]) || 'bg-dark'} me-1">${n} ${escapeHtml(status)}</span>`)
      .join('') || '<span class="text-muted">No entries selected and no sync records in this ARC yet.</span>';

    const tableRows = rows.map(r => {
      const [badge, help] = statusStyle[r.status] || ['bg-dark', r.status];
      const record = r.record;
      const targetPath = (record && record.target) || '';
      const convertedAt = (record && record.convertedAt) || '';
      const modifiedAt = r.sourceModifiedAt || '';
      return `<tr data-sync-status="${escapeHtml(r.status)}">
        <td class="sync-col-entry" data-label="Entry">${escapeHtml(r.type)} ${escapeHtml(r.id)}</td>
        <td class="sync-col-title" data-label="Title">${escapeHtml(r.title || '')}</td>
        <td class="sync-col-status" data-label="Status"><span class="badge ${badge}" title="${escapeHtml(help)}">${escapeHtml(r.status)}</span>${r.error ? `<div class="small text-danger mt-1">${escapeHtml(r.error)}</div>` : ''}${formatChanges(r.changes)}</td>
        <td class="sync-col-folder${targetPath ? '' : ' sync-cell-empty'}" data-label="ARC folder">${targetPath ? `<code>${escapeHtml(targetPath)}</code>` : ''}</td>
        <td class="small sync-col-converted${convertedAt ? '' : ' sync-cell-empty'}" data-label="Last converted">${escapeHtml(convertedAt)}</td>
        <td class="small sync-col-modified${modifiedAt ? '' : ' sync-cell-empty'}" data-label="eLabFTW modified">${escapeHtml(modifiedAt)}</td>
      </tr>`;
    }).join('');

    const invalidNote = invalid.length
      ? `<div class="alert alert-warning small">Unreadable sync records ignored: ${invalid.map(i => escapeHtml(i.path)).join(', ')}</div>`
      : '';

    const techDetails = "Technical details: compares against the canonical JSON snapshot stored in each folder's elab2arc-metadata/sync.json at Git HEAD; each conversion commit also records eLabFTW-* git trailers.";
    const bodyHtml = `
      <p>${summary}</p>
      ${invalidNote}
      <div class="table-responsive"><table class="table table-sm table-hover align-middle mobile-card-table sync-check-table" id="syncCheckTable">
        <thead><tr><th>Entry</th><th>Title</th><th>Status</th><th>ARC folder</th><th>Last converted</th><th>eLabFTW modified</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table></div>
      <p class="small text-muted mb-0" style="white-space:normal">Compared with the last conversion stored in the ARC. <span class="text-decoration-underline" style="cursor:help" title="${escapeHtml(techDetails)}">Details ℹ️</span></p>`;

    const buttonText = toConvert.length
      ? `Select ${toConvert.length} new/changed ${toConvert.length === 1 ? 'entry' : 'entries'} for conversion`
      : 'Nothing to convert';

    return { bodyHtml, toConvertCount: toConvert.length, buttonText };
  }

  /**
   * Build a compact, XSS-safe, zero-listener (<details>/<summary>) diff panel
   * for a single converted entry inside `#filesChanged` ("Files Changed in ARC").
   * Shows ISA spreadsheet diff vs. HEAD, converted `.elab2arc.json` diff vs. HEAD
   * (or safe truncated JSON preview for new files), and protocol `.md` status.
   */
  function renderChangedEntryDiffHtml(info = {}) {
    const syncApi = typeof window !== 'undefined' ? window.Elab2ArcSync : null;
    const renderIsa = typeof info.renderIsaDiffHtml === 'function'
      ? info.renderIsaDiffHtml
      : (d => (syncApi && typeof syncApi.renderIsaDiffHtml === 'function' ? syncApi.renderIsaDiffHtml(d) : ''));
    const renderJson = typeof info.renderJsonDiffHtml === 'function'
      ? info.renderJsonDiffHtml
      : ((c, l, r) => (syncApi && typeof syncApi.renderJsonDiffHtml === 'function' ? syncApi.renderJsonDiffHtml(c, l, r) : ''));

    const badge = (cls, text) => `<span class="badge ${cls} me-1">${escapeHtml(text)}</span>`;
    const badges = [];
    const drawers = [];

    // 1. Protocol Markdown status
    if (info.mdStatus === 'new') badges.push(badge('bg-success', 'MD: New'));
    else if (info.mdStatus === 'modified') badges.push(badge('bg-warning text-dark', 'MD: Modified'));
    else if (info.mdStatus === 'unchanged') badges.push(badge('bg-secondary', 'MD: Unchanged'));

    // 2. ISA Spreadsheet diff vs. HEAD
    const isaStatus = info.isaStatus || 'none';
    if (isaStatus === 'modified' && info.isaDiff) {
      const sum = info.isaDiff.summary ? ` (${info.isaDiff.summary})` : '';
      badges.push(badge('bg-warning text-dark', `ISA: Modified${sum}`));
      const pathNote = info.isaRelPath ? `<div class="small text-muted mb-1"><code>${escapeHtml(info.isaRelPath)}</code>${info.isaBaselinePath && info.isaBaselinePath !== info.isaRelPath ? ` vs. <code>${escapeHtml(info.isaBaselinePath)}</code>` : ''}</div>` : '';
      drawers.push(`<details class="border rounded p-2 mt-2 bg-light">
        <summary class="small fw-semibold" style="cursor:pointer;">🧪 View ISA Spreadsheet Diff vs. HEAD${escapeHtml(sum)}</summary>
        <div class="mt-2">${pathNote}${renderIsa(info.isaDiff)}</div>
      </details>`);
    } else if (isaStatus === 'unchanged') {
      badges.push(badge('bg-secondary', 'ISA: Unchanged vs. HEAD'));
    } else if (isaStatus === 'new') {
      const sheetCount = info.currIsaSnapshot && info.currIsaSnapshot.sheets ? Object.keys(info.currIsaSnapshot.sheets).length : 0;
      badges.push(badge('bg-success', `ISA: New${sheetCount ? ` (${sheetCount} sheets)` : ''}`));
    }

    // 3. Converted .elab2arc.json diff vs. HEAD (or safe truncated preview if new)
    const jsonStatus = info.jsonStatus || 'none';
    if (jsonStatus === 'modified' && Array.isArray(info.jsonDiff)) {
      badges.push(badge('bg-info text-dark', `JSON: ${info.jsonDiff.length} change${info.jsonDiff.length === 1 ? '' : 's'}`));
      const pathNote = info.jsonRelPath ? `<div class="small text-muted mb-1"><code>${escapeHtml(info.jsonRelPath)}</code>${info.jsonBaselinePath && info.jsonBaselinePath !== info.jsonRelPath ? ` vs. <code>${escapeHtml(info.jsonBaselinePath)}</code>` : ''}</div>` : '';
      drawers.push(`<details class="border rounded p-2 mt-2 bg-light">
        <summary class="small fw-semibold" style="cursor:pointer;">📄 View Converted JSON Diff vs. HEAD (${info.jsonDiff.length} field change${info.jsonDiff.length === 1 ? '' : 's'})</summary>
        <div class="mt-2">${pathNote}${renderJson(info.jsonDiff, 'Previous (HEAD)', 'New Conversion')}</div>
      </details>`);
    } else if (jsonStatus === 'unchanged') {
      badges.push(badge('bg-secondary', 'JSON: Unchanged vs. HEAD'));
    } else if (jsonStatus === 'new' && info.currJson) {
      const nSamples = Array.isArray(info.currJson.samples) ? info.currJson.samples.length : 0;
      const nProtos = Array.isArray(info.currJson.protocols) ? info.currJson.protocols.length : 0;
      badges.push(badge('bg-success', `JSON: New (${nSamples} samples, ${nProtos} steps)`));
      const pretty = JSON.stringify(info.currJson, null, 2) || '';
      const clipped = pretty.length > 6000 ? `${pretty.slice(0, 6000)}\n... (truncated, ${pretty.length} chars total)` : pretty;
      drawers.push(`<details class="border rounded p-2 mt-2 bg-light">
        <summary class="small fw-semibold" style="cursor:pointer;">📄 View Converted JSON (New file — not in HEAD yet)</summary>
        <pre class="mt-2 mb-0 p-2 border rounded bg-white" style="max-height:260px;overflow:auto;font-size:11px;"><code>${escapeHtml(clipped)}</code></pre>
      </details>`);
    }

    if (badges.length === 0 && drawers.length === 0) return '';
    return `<div class="mt-2 pt-2 border-top text-start">
      <div class="d-flex flex-wrap align-items-center gap-1 small">
        <span class="fw-semibold text-muted me-1">Changes vs. HEAD:</span>
        ${badges.join('')}
      </div>
      ${drawers.join('')}
    </div>`;
  }

  return {
    escapeHtml,
    safeIntId,
    renderInArcBadge,
    renderInlineSyncStatusBadge,
    renderElabTableRows,
    renderElabWorkbenchRows,
    renderLinkedItemsHtml,
    renderSyncCheckHtml,
    renderChangedEntryDiffHtml
  };
});
