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

  function renderElabTableRows(entries, typeKey, config, opts = {}) {
    if (!Array.isArray(entries) || !config) return '';
    const previewCache = opts.previewCache || null;
    const rows = [];

    for (const entry of entries) {
      if (!entry || !entry.id) continue;
      const numericId = safeIntId(entry.id);
      const safeIdAttr = escapeHtml(numericId !== null ? numericId : entry.id);
      const safeType = escapeHtml(typeKey);
      const shortPrefix = escapeHtml(config.short || '');
      const checkboxId = `check${shortPrefix}${safeIdAttr}`;

      const previewBtn = config.hasPreview
        ? `<button class="btn btn-sm " type="button"
                    data-bs-toggle="offcanvas"
                    data-bs-target="#elabPreviewCanvas"
                    aria-controls="elabPreviewCanvas"
                    data-id="${safeIdAttr}"
                    data-type="${safeType}"
                    id="preview${shortPrefix}${safeIdAttr}"
                    onclick="elabPreview(this)"
                    >
              Preview
            </button>`
        : '';

      const hasCachedGraph = !!(previewCache && previewCache[entry.id]);
      const graphBtn = (config.hasPreview && numericId !== null)
        ? `<button class="btn btn-sm btn-outline-primary ms-1${hasCachedGraph ? '' : ' d-none'}" type="button"
                    data-id="${numericId}"
                    data-type="${safeType}"
                    id="graph${shortPrefix}${numericId}"
                    onclick="openPreviewGraph(${numericId})"
                    title="View pre-conversion LLM graph"
                    >
              🔮
            </button>`
        : '';

      const extraDiv = config.hasPreview
        ? `<div id="linked${safeType}${safeIdAttr}"></div>`
        : '';

      rows.push(`
          <tr>
            <th scope="row">${escapeHtml(config.displayName)}</th>
            <td>${safeIdAttr}</td>
            <td><a href="javascript:void(0)" onclick="elabPreview(this)" data-id="${safeIdAttr}" data-type="${safeType}">${escapeHtml(entry.title)}</a></td>

            <td>${escapeHtml(entry.date)}</td>
            <td>${escapeHtml(entry.fullname)}</td>
            <td>
              <div class="form-check form-check-inline">
                <input class="form-check-input" type="checkbox"
                      data-id="${safeIdAttr}"
                      data-type="${safeType}"
                      id="${checkboxId}"
                      onchange="addidToText(this)"
                      value="option1">
                <label class="form-check-label" for="${checkboxId}"></label>
                ${extraDiv}
                  ${previewBtn}
                  ${graphBtn}
              </div>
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
      return `<tr data-sync-status="${escapeHtml(r.status)}">
        <td class="text-nowrap">${escapeHtml(r.type)} ${escapeHtml(r.id)}</td>
        <td class="text-break">${escapeHtml(r.title || '')}</td>
        <td class="text-break"><span class="badge ${badge}" title="${escapeHtml(help)}">${escapeHtml(r.status)}</span>${r.error ? `<div class="small text-danger">${escapeHtml(r.error)}</div>` : ''}${formatChanges(r.changes)}</td>
        <td class="text-break"><code>${escapeHtml(record && record.target || '')}</code></td>
        <td class="small text-nowrap">${escapeHtml(record && record.convertedAt || '')}</td>
        <td class="small text-nowrap">${escapeHtml(r.sourceModifiedAt || '')}</td>
      </tr>`;
    }).join('');

    const invalidNote = invalid.length
      ? `<div class="alert alert-warning small">Unreadable sync records ignored: ${invalid.map(i => escapeHtml(i.path)).join(', ')}</div>`
      : '';

    const techDetails = "Technical details: compares against the canonical JSON snapshot stored in each folder's elab2arc-metadata/sync.json at Git HEAD; each conversion commit also records eLabFTW-* git trailers.";
    const bodyHtml = `
      <p>${summary}</p>
      ${invalidNote}
      <div class="table-responsive"><table class="table table-sm table-hover align-middle" id="syncCheckTable">
        <thead><tr><th>Entry</th><th>Title</th><th>Status</th><th>ARC folder</th><th>Last converted</th><th>eLabFTW modified</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table></div>
      <p class="small text-muted mb-0" style="white-space:normal">Compared with the last conversion stored in the ARC. <span class="text-decoration-underline" style="cursor:help" title="${escapeHtml(techDetails)}">Details ℹ️</span></p>`;

    const buttonText = toConvert.length
      ? `Select ${toConvert.length} new/changed ${toConvert.length === 1 ? 'entry' : 'entries'} for conversion`
      : 'Nothing to convert';

    return { bodyHtml, toConvertCount: toConvert.length, buttonText };
  }

  return {
    escapeHtml,
    safeIntId,
    renderElabTableRows,
    renderLinkedItemsHtml,
    renderSyncCheckHtml
  };
});
