/**
 * elab2ARC Bootstrap-native UI Redesign Controller (E1-E8 & A1-A9).
 *
 * Strictly disjoint from core workflow/service modules:
 * - Preserves all existing DOM IDs and handlers.
 * - Adapts #elabTable, #userProjectsTable, #elabPreviewCanvas, and #statusModal
 *   progress/log into the redesigned Bootstrap layout without overwriting core JS.
 * - Listens to `elab2arc:model-fallback` (from @harness-analyst) and wires to
 *   @bug-fixer's file-preview & README-preview helpers with graceful fallbacks.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcRedesign = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const state = {
    activeSource: 'elabftw',
    typeFilter: 'all',
    selectedArc: null, // { name, url, webUrl, owner, visibility }
    targetMode: 'assays',
    syncStatusMap: {}, // { 'experiment:70': 'new' | 'changed' | 'unchanged' }
    unchangedCount: 0,
    syncCheckedForArc: '',
    conversionActive: false,
    lastReadmePreview: null,
    filePreviewData: null,
    lastFallback: null,
    communityQuota: null,
    badgeShowsExhausted: false
  };

  function esc(s) {
    if (typeof window !== 'undefined' && window.Elab2ArcTables && window.Elab2ArcTables.escapeHtml) {
      return window.Elab2ArcTables.escapeHtml(s);
    }
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getUnifiedStore() {
    return (typeof window !== 'undefined' && window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function')
      ? window.Elab2ArcStore
      : null;
  }

  let _renderingFromStore = false;
  let _renderDirty = false;
  let _hadStoreArc = false;

  function parseIdList(raw) {
    return String(raw || '')
      .split(/[\s,;]+/)
      .map(s => s.trim())
      .filter(Boolean);
  }

  function getSelectedIds() {
    const store = getUnifiedStore();
    if (_renderingFromStore && store) {
      const sel = store.getState().selection || {};
      return {
        experiments: Array.isArray(sel.experiments) ? sel.experiments.slice() : [],
        resources: Array.isArray(sel.resources) ? sel.resources.slice() : []
      };
    }
    const expEl = document.getElementById('elabExperimentid');
    const resEl = document.getElementById('elabResourceid');
    if (expEl || resEl) {
      return {
        experiments: parseIdList(expEl ? expEl.value : ''),
        resources: parseIdList(resEl ? resEl.value : '')
      };
    }
    if (store) {
      const sel = store.getState().selection || {};
      return {
        experiments: Array.isArray(sel.experiments) ? sel.experiments.slice() : [],
        resources: Array.isArray(sel.resources) ? sel.resources.slice() : []
      };
    }
    return { experiments: [], resources: [] };
  }

  function hasValidSelectedArc() {
    const store = getUnifiedStore();
    if (store && store.getState().arc && store.getState().arc.key) return true;
    if (state.selectedArc && state.selectedArc.name) return true;
    const gitEl = document.getElementById('gitlabInfo');
    const arcEl = document.getElementById('arcInfo');
    const gitTxt = (gitEl ? gitEl.textContent : '').trim();
    const arcTxt = (arcEl ? arcEl.textContent : '').trim();
    if (gitTxt && /^https?:\/\//i.test(gitTxt)) return true;
    if (arcTxt && !/please select/i.test(arcTxt) && arcTxt !== 'GitLab URL') return true;
    return false;
  }

  function getSelectedArcName() {
    const store = getUnifiedStore();
    if (store && store.getState().arc && store.getState().arc.name) return store.getState().arc.name;
    if (state.selectedArc && state.selectedArc.name) return state.selectedArc.name;
    const arcEl = document.getElementById('arcInfo');
    const arcTxt = (arcEl ? arcEl.textContent : '').trim();
    if (arcTxt && !/please select/i.test(arcTxt)) {
      return arcTxt.split('/')[0];
    }
    const tp = (document.getElementById('targetPath')?.value || '').trim();
    if (tp) return tp.split('/')[0];
    return '';
  }

  function getEffectiveSelection() {
    const store = getUnifiedStore();
    if (store && typeof store.getState().getEffectiveSelection === 'function') {
      return store.getState().getEffectiveSelection();
    }
    const { experiments, resources } = getSelectedIds();
    const total = experiments.length + resources.length;
    return {
      source: 'elabftw',
      label: 'eLabFTW',
      items: [
        ...experiments.map(id => ({ id, title: `#${id}`, type: 'experiment' })),
        ...resources.map(id => ({ id, title: `#${id}`, type: 'resource' }))
      ],
      total,
      experiments,
      resources
    };
  }

  function startUnifiedConversion() {
    const effective = getEffectiveSelection();
    if (effective.source === 'file') {
      if (typeof window !== 'undefined' && window.Elab2ArcAltInputConvert && typeof window.Elab2ArcAltInputConvert.runConversion === 'function') {
        return window.Elab2ArcAltInputConvert.runConversion();
      }
    }
    if (effective.source === 'kadi4mat') {
      if (typeof window !== 'undefined' && window.Elab2ArcAltInputConvert && typeof window.Elab2ArcAltInputConvert.convertSelectedKadiRecords === 'function') {
        return window.Elab2ArcAltInputConvert.convertSelectedKadiRecords();
      }
    }
    if (typeof window !== 'undefined' && typeof window.multiConvert === 'function') {
      return window.multiConvert();
    }
    return null;
  }

  function continueAltSourceToArcTab(source) {
    const mapped = (source === 'kadi4mat' || source === 'other-eln') ? 'other-eln' : 'file';
    setActiveSource(mapped);
    if (typeof window !== 'undefined' && typeof window.showTab === 'function') {
      window.showTab('arcTab');
    } else {
      updateSelectionUI();
      updateArcSelectionUI();
    }
  }

  // =========================================================================
  // E1: Source Cards Switching
  // =========================================================================
  function setActiveSource(source) {
    const valid = ['elabftw', 'file', 'other-eln'];
    const normalized = source === 'kadi4mat' ? 'other-eln' : source;
    const next = valid.includes(normalized) ? normalized : 'elabftw';
    state.activeSource = next;

    const map = {
      elabftw: { card: 'sourceCardElabftw', panel: 'sourcePanelElabftw' },
      file: { card: 'sourceCardFile', panel: 'sourcePanelFile' },
      'other-eln': { card: 'sourceCardOtherEln', panel: 'sourcePanelOtherEln' }
    };

    for (const key of valid) {
      const card = document.getElementById(map[key].card);
      const panel = document.getElementById(map[key].panel);
      const isActive = key === next;
      if (card) {
        card.classList.toggle('source-card-active', isActive);
        card.setAttribute('aria-selected', isActive ? 'true' : 'false');
      }
      if (panel) {
        panel.classList.toggle('d-none', !isActive);
      }
    }

    const badge = document.getElementById('sourceCardElabBadge');
    if (badge) {
      badge.classList.toggle('d-none', next !== 'elabftw');
    }

    const connBar = document.getElementById('elabConnectionBar');
    if (connBar) {
      connBar.classList.toggle('d-none', next !== 'elabftw');
    }

    const stickyBar = document.getElementById('elabStickySelectionBar');
    if (stickyBar) {
      stickyBar.classList.toggle('d-none', next !== 'elabftw');
    }

    const store = getUnifiedStore();
    if (store && !_renderingFromStore && typeof store.getState().setActiveSource === 'function') {
      store.getState().setActiveSource(next);
    }
    if (!_renderingFromStore) {
      updateSelectionUI();
    }
  }

  // =========================================================================
  // E2: Connection Status Bar
  // =========================================================================
  function updateConnectionBar(override) {
    const badge = document.getElementById('elabConnStatusBadge');
    const summary = document.getElementById('elabConnSummary');
    const demoBadge = document.getElementById('elabDemoBadge');
    if (!badge || !summary) return;

    let connected = false;
    let host = '';
    let user = '';
    let isDemo = false;

    if (override && typeof override === 'object') {
      connected = Boolean(override.connected);
      host = override.host || '';
      user = override.user || '';
      isDemo = Boolean(override.isDemo);
    } else {
      const rawUrl = (typeof localStorage !== 'undefined' && (localStorage.getItem('elabURL') || localStorage.getItem('elabInstance')))
        || (document.getElementById('elabURLInput1')?.textContent || '');
      const match = String(rawUrl).match(/https?:\/\/([^/\s]+)/i);
      if (match) host = match[1];
      else if (/dataplant/i.test(rawUrl)) host = 'elab.dataplan.top';
      else if (/hhu/i.test(rawUrl)) host = 'elabftw.hhu.de';

      const token = (document.getElementById('elabToken')?.value || '')
        || (typeof localStorage !== 'undefined' ? (localStorage.getItem('elabToken') || '') : '');
      const checkText = (document.getElementById('elabFTWCheck')?.textContent || '').trim();
      const hasRows = document.querySelectorAll('#elabTable tr.elab-entry-row').length > 0;
      connected = Boolean(token && (checkText.includes('✅') || checkText.includes('✔') || hasRows));

      if (window.elabUser && (window.elabUser.fullname || window.elabUser.email)) {
        user = window.elabUser.fullname || window.elabUser.email;
      } else if (connected) {
        const firstAuthor = document.querySelector('#elabTable tr.elab-entry-row .elab-col-author')?.textContent?.trim();
        user = firstAuthor || 'authenticated user';
      }

      isDemo = Boolean(
        host === 'elab.dataplan.top' ||
        host === 'demo.elabftw.net' ||
        String(token).startsWith('20-b8e2485c173f8d8f')
      );
    }

    if (connected) {
      badge.className = 'badge bg-success';
      badge.textContent = 'connected';
      summary.textContent = `eLabFTW ${host || 'instance'}${user ? `, user ${user}` : ''}`;
    } else {
      badge.className = 'badge bg-warning text-dark';
      badge.textContent = 'not connected';
      summary.textContent = host
        ? `eLabFTW ${host} — add an API key to load entries`
        : 'eLabFTW — add an API key in Tokens to connect';
    }

    if (demoBadge) {
      demoBadge.classList.toggle('d-none', !isDemo);
    }
  }

  // =========================================================================
  // E3: Segmented Type Filter & Select All Shown & In ARC column
  // =========================================================================
  function applyTypeFilter(filter) {
    state.typeFilter = filter || 'all';
    const group = document.getElementById('elabTypeFilterGroup');
    if (group) {
      group.querySelectorAll('button[data-type-filter]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.typeFilter === state.typeFilter);
      });
    }

    const rows = document.querySelectorAll('#elabTable tr.elab-entry-row');
    rows.forEach(tr => {
      const rowType = (tr.dataset.entryType || tr.querySelector('.elab-col-type')?.textContent || '').trim().toLowerCase();
      const visible = state.typeFilter === 'all' || rowType.startsWith(state.typeFilter);
      tr.classList.toggle('d-none', !visible);
    });

    syncSelectAllShownCheckbox();
  }

  function syncSelectAllShownCheckbox() {
    const selectAll = document.getElementById('elabSelectAllShown');
    if (!selectAll) return;
    const visibleBoxes = Array.from(document.querySelectorAll('#elabTable tr.elab-entry-row:not(.d-none) input[type="checkbox"]'));
    if (visibleBoxes.length === 0) {
      selectAll.checked = false;
      selectAll.indeterminate = false;
      return;
    }
    const checkedCount = visibleBoxes.filter(cb => cb.checked).length;
    selectAll.checked = checkedCount === visibleBoxes.length;
    selectAll.indeterminate = checkedCount > 0 && checkedCount < visibleBoxes.length;
  }

  function toggleSelectAllShown(checked) {
    const visibleBoxes = Array.from(document.querySelectorAll('#elabTable tr.elab-entry-row:not(.d-none) input[type="checkbox"]'));
    visibleBoxes.forEach(cb => {
      if (cb.checked !== checked) {
        cb.checked = checked;
        if (typeof window.addidToText === 'function') {
          window.addidToText(cb);
        } else {
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });
    updateSelectionUI();
  }

  function updateTableInArcStatuses(statusMap, arcSelected) {
    const store = getUnifiedStore();
    if (store) {
      const s = store.getState();
      const isSelected = arcSelected != null ? Boolean(arcSelected) : hasValidSelectedArc();
      const renderBadge = window.Elab2ArcTables && window.Elab2ArcTables.renderInArcBadge;
      const renderInlineBadge = (window.Elab2ArcTables && typeof window.Elab2ArcTables.renderInlineSyncStatusBadge === 'function')
        ? window.Elab2ArcTables.renderInlineSyncStatusBadge
        : (typeof window.renderInlineSyncStatusBadge === 'function'
          ? window.renderInlineSyncStatusBadge
          : (st) => (st && renderBadge ? renderBadge(st, true) : ''));

      const nextMap = {};
      const resolveStatus = (rawKey) => {
        const lower = String(rawKey || '').toLowerCase();
        const parts = lower.split(':');
        const entryType = parts.length >= 2 ? parts[0] : 'experiment';
        const entryId = parts.length >= 2 ? parts.slice(1).join(':') : lower;
        const normKey = window.Elab2ArcStoreFactory?.entryCacheKey
          ? window.Elab2ArcStoreFactory.entryCacheKey(entryType, entryId)
          : lower;
        const status = typeof s.getTableInArcStatusForEntry === 'function'
          ? s.getTableInArcStatusForEntry(entryType, entryId, { editedBodies: window.elabEditedBodies })
          : '';
        if (status) nextMap[normKey] = status;
        return status;
      };

      if (renderBadge) {
        document.querySelectorAll('#elabTable td.elab-col-inarc').forEach(td => {
          const status = resolveStatus(td.dataset.inarcKey);
          td.innerHTML = renderBadge(status || '', isSelected);
        });
      }
      document.querySelectorAll('#elabTable .elab-inline-sync-slot').forEach(slot => {
        const status = resolveStatus(slot.dataset.syncKey);
        slot.innerHTML = isSelected ? renderInlineBadge(status || '') : '';
      });
      state.syncStatusMap = nextMap;
      if (typeof window !== 'undefined') {
        window._elabSyncStatusMap = nextMap;
      }
      return;
    }

    if (statusMap && typeof statusMap === 'object') {
      state.syncStatusMap = { ...statusMap };
    }
    const isSelected = arcSelected != null ? Boolean(arcSelected) : hasValidSelectedArc();
    const renderBadge = window.Elab2ArcTables && window.Elab2ArcTables.renderInArcBadge;
    if (!renderBadge) return;

    document.querySelectorAll('#elabTable td.elab-col-inarc').forEach(td => {
      const key = (td.dataset.inarcKey || '').toLowerCase();
      const status = state.syncStatusMap[key] || (isSelected ? 'new' : '');
      td.innerHTML = renderBadge(status, isSelected);
    });
    document.querySelectorAll('#elabTable .elab-inline-sync-slot').forEach(slot => {
      const key = (slot.dataset.syncKey || '').toLowerCase();
      const status = state.syncStatusMap[key] || (isSelected ? 'new' : '');
      slot.innerHTML = isSelected
        ? (typeof window.renderInlineSyncStatusBadge === 'function' ? window.renderInlineSyncStatusBadge(status) : renderBadge(status, true))
        : '';
    });
  }

  // =========================================================================
  // E4 & E5: Drop Zone & File Import Entry Preview
  // =========================================================================
  function syncFilePreviewSelectionToStore(pushToAltConvert = false) {
    const tbody = document.getElementById('filePreviewEntriesTable');
    const convertBtn = document.getElementById('extConvertBtn');
    const continueBtn = document.getElementById('extContinueToArcBtn');
    const entries = (state.filePreviewData && Array.isArray(state.filePreviewData.entries))
      ? state.filePreviewData.entries
      : [];

    const selectedItems = [];
    const checks = tbody ? Array.from(tbody.querySelectorAll('.file-preview-entry-check')) : [];
    if (checks.length > 0) {
      const byId = new Map(entries.map((entry, idx) => [
        String(entry.id != null ? entry.id : `entry-${idx + 1}`),
        entry
      ]));
      checks.forEach((cb) => {
        const entryId = String(cb.dataset.entryId || '');
        const entry = byId.get(entryId);
        if (entry) entry.selected = Boolean(cb.checked);
        if (pushToAltConvert && window.Elab2ArcAltInputConvert && typeof window.Elab2ArcAltInputConvert.setEntrySelected === 'function') {
          window.Elab2ArcAltInputConvert.setEntrySelected(entryId, Boolean(cb.checked));
        }
        if (cb.checked) {
          selectedItems.push({
            id: entryId,
            title: String((entry && entry.title) || entryId),
            type: String((entry && entry.type) || 'entry')
          });
        }
      });
    } else {
      entries.forEach((entry, idx) => {
        if (entry && entry.selected !== false) {
          const entryId = String(entry.id != null ? entry.id : `entry-${idx + 1}`);
          selectedItems.push({
            id: entryId,
            title: String(entry.title || entryId),
            type: String(entry.type || 'entry')
          });
        }
      });
    }

    if (convertBtn) convertBtn.disabled = selectedItems.length === 0;
    if (continueBtn) continueBtn.disabled = selectedItems.length === 0;

    const store = getUnifiedStore();
    if (store && typeof store.getState().setAltSelection === 'function') {
      store.getState().setAltSelection({
        source: 'file',
        label: (state.filePreviewData && (state.filePreviewData.fileName || state.filePreviewData.format)) || 'File Import',
        items: selectedItems
      });
    }
    if (!_renderingFromStore) {
      updateSelectionUI();
    }
  }

  function renderFilePreview(previewData) {
    state.filePreviewData = previewData || null;
    const panel = document.getElementById('filePreviewPanel');
    const titleEl = document.getElementById('filePreviewTitle');
    const warningsEl = document.getElementById('filePreviewWarnings');
    const tbody = document.getElementById('filePreviewEntriesTable');
    const convertBtn = document.getElementById('extConvertBtn');
    const continueBtn = document.getElementById('extContinueToArcBtn');
    if (!panel || !tbody) return;

    if (!previewData || !Array.isArray(previewData.entries) || previewData.entries.length === 0) {
      panel.classList.add('d-none');
      if (convertBtn) convertBtn.disabled = true;
      if (continueBtn) continueBtn.disabled = true;
      const store = getUnifiedStore();
      if (store && typeof store.getState().clearAltSelection === 'function') {
        store.getState().clearAltSelection('file');
      }
      if (!_renderingFromStore) updateSelectionUI();
      return;
    }

    panel.classList.remove('d-none');
    const entries = previewData.entries;
    if (titleEl) {
      titleEl.textContent = `Detected entries (${entries.length})`;
    }

    const topWarnings = Array.isArray(previewData.warnings) ? previewData.warnings : [];
    if (warningsEl) {
      warningsEl.innerHTML = topWarnings.length
        ? `<div class="alert alert-warning py-1 px-2 small mb-0">${topWarnings.map(w => `<div>⚠️ ${esc(w)}</div>`).join('')}</div>`
        : '';
    }

    tbody.innerHTML = entries.map((entry, idx) => {
      const idAttr = esc(entry.id != null ? entry.id : `entry-${idx + 1}`);
      const checkedAttr = entry.selected === false ? '' : 'checked';
      const entryWarnings = Array.isArray(entry.warnings) && entry.warnings.length
        ? `<div class="text-warning-emphasis small mt-1">${entry.warnings.map(w => `⚠️ ${esc(w)}`).join('<br>')}</div>`
        : '';
      const snippet = entry.textPreview
        ? `<div class="small text-muted text-truncate" style="max-width: 360px;">${esc(entry.textPreview)}</div>`
        : '';
      return `
        <tr>
          <td>
            <input class="form-check-input file-preview-entry-check" type="checkbox"
              data-entry-id="${idAttr}" ${checkedAttr} aria-label="Select ${esc(entry.title || idAttr)}">
          </td>
          <td class="fw-semibold small">${esc(entry.title || idAttr)}</td>
          <td><span class="badge bg-light text-secondary border fw-normal">${esc(entry.type || 'entry')}</span></td>
          <td>${snippet}${entryWarnings}</td>
        </tr>
      `;
    }).join('');

    const selectAllEl = document.getElementById('filePreviewSelectAll');
    if (selectAllEl) {
      const checks = Array.from(tbody.querySelectorAll('.file-preview-entry-check'));
      selectAllEl.checked = checks.length > 0 && checks.every(c => c.checked);
    }

    syncFilePreviewSelectionToStore(false);
  }

  async function handleFileForPreview(file) {
    if (!file) return;
    try {
      let preview = null;
      if (typeof window.previewAltInputFile === 'function') {
        preview = await window.previewAltInputFile(file);
      } else if (window.Elab2ArcAltInput && typeof window.Elab2ArcAltInput.previewFile === 'function') {
        preview = await window.Elab2ArcAltInput.previewFile(file);
      } else if (window.AltInputParsers && typeof window.AltInputParsers.previewFile === 'function') {
        preview = await window.AltInputParsers.previewFile(file);
      } else {
        // Lightweight fallback preview until @bug-fixer's preview helper is invoked
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        const isArchive = ext === 'eln' || ext === 'zip';
        preview = {
          entries: [{
            id: file.name,
            title: file.name.replace(/\.[^.]+$/, ''),
            type: isArchive ? `${ext.toUpperCase()} archive` : `${ext.toUpperCase()} file`,
            textPreview: `${Math.max(1, Math.round(file.size / 1024))} KB ready for import`,
            warnings: [],
            selected: true
          }],
          warnings: []
        };
      }
      renderFilePreview(preview);
    } catch (err) {
      const warningsEl = document.getElementById('filePreviewWarnings');
      const panel = document.getElementById('filePreviewPanel');
      if (panel) panel.classList.remove('d-none');
      if (warningsEl) {
        warningsEl.innerHTML = `<div class="alert alert-danger py-1 px-2 small mb-0">Could not preview file: ${esc(err && err.message ? err.message : String(err))}</div>`;
      }
    }
  }

  function routeFileToFileSource(file) {
    if (!file) return;
    setActiveSource('file');
    const extInput = document.getElementById('extFileInput');
    if (extInput && typeof DataTransfer !== 'undefined') {
      try {
        const dt = new DataTransfer();
        dt.items.add(file);
        extInput.files = dt.files;
        extInput.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      } catch (_) {
        // fallback below
      }
    }
    handleFileForPreview(file);
  }

  // =========================================================================
  // E7 & A1: Sticky Selection Bar & Step 1 Summary
  // =========================================================================
  function getEntryTitleFromTable(type, id) {
    const escapedId = (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function')
      ? CSS.escape(String(id))
      : String(id).replace(/"/g, '\\"');
    const tr = document.querySelector(`#elabTable tr.elab-entry-row[data-entry-id="${escapedId}"]`);
    if (tr) {
      const nameLink = tr.querySelector('.elab-col-name a');
      if (nameLink && nameLink.textContent.trim()) return nameLink.textContent.trim();
    }
    return `#${id}`;
  }

  function updateSelectionUI() {
    const { experiments, resources } = getSelectedIds();
    const store = getUnifiedStore();
    if (store && !_renderingFromStore) {
      store.getState().setSelection({ experiments, resources });
    }
    const total = experiments.length + resources.length;

    // E7: Sticky bottom bar
    const countEl = document.getElementById('elabSelectionCount');
    const clearLink = document.getElementById('elabClearSelectionLink');
    const subHint = document.getElementById('elabSelectionSubHint');
    const confirmBtn = document.getElementById('confirmElabSelectionBtn');

    if (countEl) {
      countEl.textContent = `${total} ${total === 1 ? 'entry' : 'entries'} selected`;
    }
    if (clearLink) {
      clearLink.classList.toggle('d-none', total === 0);
    }
    if (subHint) {
      if (total === 0) {
        subHint.textContent = 'Select one or more entries above to continue';
      } else {
        const parts = [];
        if (experiments.length) parts.push(`${experiments.length} ${experiments.length === 1 ? 'experiment' : 'experiments'}`);
        if (resources.length) parts.push(`${resources.length} ${resources.length === 1 ? 'resource' : 'resources'}`);
        subHint.textContent = parts.join(', ');
      }
    }
    if (confirmBtn) {
      confirmBtn.disabled = total === 0;
    }

    syncSelectAllShownCheckbox();

    // A1: Step 1 summary line in ARC tab (unified across eLabFTW, .eln/File, and Kadi4Mat)
    const effective = getEffectiveSelection();
    const summaryEl = document.getElementById('arcSelectedEntriesSummary');
    if (summaryEl) {
      if (effective.source === 'file' && effective.total > 0) {
        const titles = effective.items.map(it => it.title || it.id);
        const previewTitles = titles.slice(0, 4).join(', ');
        const overflow = titles.length > 4 ? ` (+${titles.length - 4} more)` : '';
        const unit = effective.total === 1 ? 'entry' : 'entries';
        summaryEl.className = 'mb-0 small text-body';
        summaryEl.innerHTML = `📄 <strong>.eln / File Import — ${effective.total} ${unit}:</strong> ${esc(previewTitles)}${esc(overflow)} <a href="#file" class="ms-1 small" onclick="event.preventDefault(); if (typeof showTab === 'function') showTab('elabftwTab'); if (window.Elab2ArcRedesign) window.Elab2ArcRedesign.setActiveSource('file');">Change file selection</a>`;
      } else if (effective.source === 'kadi4mat' && effective.total > 0) {
        const titles = effective.items.map(it => it.title || it.id);
        const previewTitles = titles.slice(0, 4).join(', ');
        const overflow = titles.length > 4 ? ` (+${titles.length - 4} more)` : '';
        const unit = effective.total === 1 ? 'record' : 'records';
        summaryEl.className = 'mb-0 small text-body';
        summaryEl.innerHTML = `🔗 <strong>Kadi4Mat — ${effective.total} ${unit}:</strong> ${esc(previewTitles)}${esc(overflow)} <a href="#kadi4mat" class="ms-1 small" onclick="event.preventDefault(); if (typeof showTab === 'function') showTab('elabftwTab'); if (window.Elab2ArcRedesign) window.Elab2ArcRedesign.setActiveSource('other-eln');">Change Kadi4Mat selection</a>`;
      } else if (total === 0) {
        summaryEl.className = 'mb-0 text-muted small';
        summaryEl.innerHTML = 'No entries selected yet. Choose entries in the <a href="#elabftw" onclick="event.preventDefault(); showTab(\'elabftwTab\');">eLabFTW / File / Kadi4Mat tab</a>.';
      } else {
        const parts = [];
        if (experiments.length) parts.push(`${experiments.length} ${experiments.length === 1 ? 'experiment' : 'experiments'}`);
        if (resources.length) parts.push(`${resources.length} ${resources.length === 1 ? 'resource' : 'resources'}`);

        const titles = [
          ...experiments.map(id => getEntryTitleFromTable('experiment', id)),
          ...resources.map(id => getEntryTitleFromTable('resource', id))
        ];
        const previewTitles = titles.slice(0, 4).join(', ');
        const overflow = titles.length > 4 ? ` (+${titles.length - 4} more)` : '';

        summaryEl.className = 'mb-0 small text-body';
        summaryEl.innerHTML = `<strong>${esc(parts.join(', '))}:</strong> ${esc(previewTitles)}${esc(overflow)}`;
      }
    }

    if (store) {
      const altSel = store.getState().altSelection || { source: null, items: [] };
      const altCount = Array.isArray(altSel.items) ? altSel.items.length : 0;
      const extCont = document.getElementById('extContinueToArcBtn');
      const kadiCont = document.getElementById('kadiContinueToArcBtn');
      if (extCont && altSel.source === 'file') extCont.disabled = altCount === 0;
      if (kadiCont && altSel.source === 'kadi4mat') kadiCont.disabled = altCount === 0;
    }

    updateAlreadyConvertedUI();
    updateStartConversionState();
  }

  function clearSelection() {
    const expEl = document.getElementById('elabExperimentid');
    const resEl = document.getElementById('elabResourceid');
    if (expEl) expEl.value = '';
    if (resEl) resEl.value = '';

    document.querySelectorAll('#elabTable input[type="checkbox"]').forEach(cb => {
      cb.checked = false;
    });
    if (typeof window.elabListSync === 'function') {
      try { window.elabListSync(); } catch (_) {}
    }
    updateSelectionUI();
  }

  // =========================================================================
  // A2 & A3: ARC Table Enhancement, Selection, Deselect, Target Path Box
  // =========================================================================
  function findProjectMeta(name, url) {
    const list = Array.isArray(window.userProjects) ? window.userProjects : [];
    return list.find(p => p && (p.http_url_to_repo === url || p.name === name)) || null;
  }

  function enhanceArcTableRows() {
    const tbody = document.getElementById('userProjectsTable');
    if (!tbody) return;

    // Hide legacy in-table new-ARC row so our clean inline bottom row is the single Create UI
    tbody.querySelectorAll('tr.arc-new-row').forEach(tr => {
      tr.classList.add('d-none');
    });

    const rows = tbody.querySelectorAll('tr.arc-project-row');
    const currentArcName = getSelectedArcName();

    rows.forEach((tr, idx) => {
      if (tr.dataset.redesignEnhanced === 'true') return;
      tr.dataset.redesignEnhanced = 'true';

      const assayBtn = tr.querySelector('[data-action="select-assay"]');
      const name = assayBtn ? assayBtn.dataset.name : (tr.querySelector('.arc-col-name')?.textContent?.trim() || '');
      const url = assayBtn ? assayBtn.dataset.url : '';
      const linkEl = tr.querySelector('.arc-col-link a');
      const webUrl = linkEl ? linkEl.getAttribute('href') : '';
      const meta = findProjectMeta(name, url);
      const owner = (meta && ((meta.namespace && (meta.namespace.full_path || meta.namespace.name)) || (meta.owner && meta.owner.username))) || '';
      const visibility = (meta && meta.visibility) || '';

      tr.dataset.arcName = name;
      tr.dataset.arcUrl = url;
      tr.dataset.arcWebUrl = webUrl;

      // Replace number cell with clean radio input
      const numCell = tr.querySelector('.arc-col-num');
      if (numCell) {
        const radioId = `arcRadio_${idx}`;
        const isChecked = currentArcName && currentArcName === name;
        numCell.innerHTML = `<input class="form-check-input arc-select-radio" type="radio" name="selectedArcRadio" id="${radioId}" value="${esc(name)}" ${isChecked ? 'checked' : ''} aria-label="Select ARC ${esc(name)}">`;
      }

      // Add owner/visibility subtitle under Repo Name
      const nameCell = tr.querySelector('.arc-col-name');
      if (nameCell) {
        const subParts = [];
        if (owner) subParts.push(owner);
        if (visibility) subParts.push(visibility);
        const subtitleHtml = subParts.length
          ? `<div class="arc-repo-subtitle">${esc(subParts.join(' · '))}</div>`
          : '';
        nameCell.innerHTML = `<div class="fw-semibold">${esc(name)}</div>${subtitleHtml}`;
      }

      // Hide legacy action buttons cell visually (kept in DOM for compatibility)
      const actionsCell = tr.querySelector('.arc-col-actions');
      if (actionsCell) {
        actionsCell.classList.add('d-none');
      }

      if (currentArcName && currentArcName === name) {
        tr.classList.add('arc-row-selected');
      }
    });
  }

  function syncSelectedArcRowHighlight(arcName, gitUrl) {
    const nameNeedle = String(arcName || '').trim().toLowerCase();
    const urlNeedle = String(gitUrl || '').trim().toLowerCase().replace(/\.git$/, '');
    document.querySelectorAll('#userProjectsTable tr.arc-project-row').forEach(r => {
      const rn = String(r.dataset.arcName || '').trim().toLowerCase();
      const ru = String(r.dataset.arcUrl || '').trim().toLowerCase().replace(/\.git$/, '');
      const match = Boolean(
        (urlNeedle && ru && ru === urlNeedle) ||
        (nameNeedle && rn && rn === nameNeedle)
      );
      r.classList.toggle('arc-row-selected', match);
      const radio = r.querySelector('.arc-select-radio');
      if (radio) radio.checked = match;
    });
  }

  function selectArcFromRow(tr) {
    if (!tr) return;
    const name = tr.dataset.arcName || '';
    const url = tr.dataset.arcUrl || '';
    const webUrl = tr.dataset.arcWebUrl || '';
    if (!name) return;

    const store = getUnifiedStore();
    if (store) {
      const { experiments, resources } = getSelectedIds();
      store.getState().setSelection({ experiments, resources });
    }

    state.selectedArc = { name, url, webUrl };
    state.targetMode = 'assays';

    syncSelectedArcRowHighlight(name, url);

    const target = `${name}/assays`;
    if (typeof window !== 'undefined' && typeof window.commitUnifiedArcSelection === 'function') {
      window.commitUnifiedArcSelection({
        arcName: name,
        gitUrl: url,
        webUrl,
        targetPath: target,
        arcLabel: name,
        source: 'redesign-row'
      });
    } else {
      const targetInput = document.getElementById('targetPath');
      if (targetInput) targetInput.value = target;

      if (window.Elab2ArcState && window.Elab2ArcState.defaultState) {
        window.Elab2ArcState.defaultState.setArcTarget({ gitUrl: url, arcInfo: name, targetPath: target });
      } else {
        const gitEl = document.getElementById('gitlabInfo');
        const arcEl = document.getElementById('arcInfo');
        if (gitEl) gitEl.textContent = url;
        if (arcEl) arcEl.textContent = name;
      }
      if (store) {
        store.getState().setArcTarget({ name, gitUrl: url, webUrl, targetPath: target, targetMode: 'assays' });
      }
    }

    updateArcSelectionUI();
    updateTableInArcStatuses(null, true);
  }

  function deselectArc() {
    state.selectedArc = null;
    state.syncCheckedForArc = '';
    state.unchangedCount = 0;

    syncSelectedArcRowHighlight('', '');

    if (typeof window !== 'undefined' && typeof window.clearUnifiedArcSelection === 'function') {
      window.clearUnifiedArcSelection();
    } else {
      const targetInput = document.getElementById('targetPath');
      if (targetInput) targetInput.value = '';

      if (window.Elab2ArcState && window.Elab2ArcState.defaultState) {
        window.Elab2ArcState.defaultState.setArcTarget({ gitUrl: '', arcInfo: 'Please select your ARC', targetPath: '' });
      } else {
        const gitEl = document.getElementById('gitlabInfo');
        const arcEl = document.getElementById('arcInfo');
        if (gitEl) gitEl.textContent = '';
        if (arcEl) arcEl.textContent = 'Please select your ARC';
      }
      const store = getUnifiedStore();
      if (store) store.getState().clearArcTarget();
    }

    updateArcSelectionUI();
    updateTableInArcStatuses({}, false);
  }

  function updateArcSelectionUI() {
    const selected = hasValidSelectedArc();
    const arcName = getSelectedArcName();

    const toolsBtn = document.getElementById('arcToolsDropdownBtn');
    const deselectBtn = document.getElementById('deselectArcBtn');
    const emptyNotice = document.getElementById('arcTargetEmptyNotice');
    const configArea = document.getElementById('arcTargetConfiguredArea');
    const targetBox = document.getElementById('arcTargetPathBox');
    const nameLabel = document.getElementById('arcSelectedNameLabel');

    if (toolsBtn) {
      toolsBtn.disabled = !selected;
      toolsBtn.title = selected ? 'Tools for the selected ARC' : 'Select a target ARC first';
    }
    if (deselectBtn) {
      deselectBtn.disabled = !selected;
    }
    if (emptyNotice) emptyNotice.classList.toggle('d-none', selected);
    if (configArea) configArea.classList.toggle('d-none', !selected);
    if (targetBox) targetBox.classList.toggle('arc-target-active', selected);
    if (nameLabel) nameLabel.textContent = arcName || '';

    // Highlight active quick target button
    const btnAssay = document.getElementById('targetBtnNewAssay');
    const btnStudy = document.getElementById('targetBtnNewStudy');
    const btnExisting = document.getElementById('targetBtnExistingFolder');
    if (btnAssay) btnAssay.classList.toggle('active', state.targetMode === 'assays');
    if (btnStudy) btnStudy.classList.toggle('active', state.targetMode === 'studies');
    if (btnExisting) btnExisting.classList.toggle('active', state.targetMode === 'existing');

    updateAlreadyConvertedUI();
    updateStartConversionState();
  }

  function setTargetQuickMode(mode) {
    if (!hasValidSelectedArc()) return;
    const arcName = getSelectedArcName();
    const store = getUnifiedStore();
    const gitUrl = (store && store.getState().arc?.gitUrl) || (state.selectedArc && state.selectedArc.url) || (document.getElementById('gitlabInfo')?.textContent || '').trim();
    state.targetMode = mode;

    if (mode === 'assays' || mode === 'studies') {
      const target = `${arcName}/${mode}`;
      const arcLabel = mode === 'assays' ? arcName : `${arcName}/studies`;
      const targetInput = document.getElementById('targetPath');
      if (targetInput) targetInput.value = target;
      if (window.Elab2ArcState && window.Elab2ArcState.defaultState) {
        window.Elab2ArcState.defaultState.setArcTarget({ gitUrl, arcInfo: arcLabel, targetPath: target });
      }
      if (store) {
        store.getState().setArcTarget({ name: arcName, gitUrl, targetPath: target, targetMode: mode });
      }
    } else if (mode === 'existing') {
      if (typeof window.cloneARCWithLoading === 'function' && gitUrl && arcName) {
        window.cloneARCWithLoading(gitUrl, arcName);
      } else {
        const modalEl = document.getElementById('folderModal');
        if (modalEl && typeof bootstrap !== 'undefined') {
          bootstrap.Modal.getOrCreateInstance(modalEl).show();
        }
      }
    }
    updateArcSelectionUI();
  }

  // =========================================================================
  // A4 & A5: LLM Server Summary, Model/Quota Badge, Fallback Event, AI Settings
  // =========================================================================
  function getProviderDisplayInfo() {
    const store = getUnifiedStore();
    if (store && typeof store.getState().getProviderDisplayInfo === 'function') {
      return store.getState().getProviderDisplayInfo();
    }
    const sel = document.getElementById('llmApiProvider');
    const val = sel ? sel.value : (typeof localStorage !== 'undefined' ? (localStorage.getItem('llmApiProvider') || 'dataplan') : 'dataplan');
    const labels = {
      dataplan: { provider: 'dataplan', isCommunity: true, server: 'DataPLANT Community Server (h.dataplan.top)', model: 'MiniMax-M3.1-Flash' },
      omlx: { provider: 'omlx', isCommunity: false, server: 'oMLX (Local)', model: (document.getElementById('omlxModel')?.value || 'Inkling-2-Mini-MLX-4bit') },
      lmstudio: { provider: 'lmstudio', isCommunity: false, server: 'LM Studio (Local)', model: (document.getElementById('lmstudioModel')?.value || 'local-model') },
      ollama: { provider: 'ollama', isCommunity: false, server: 'Ollama (Local)', model: 'llama3' },
      together: { provider: 'together', isCommunity: false, server: 'Together.AI', model: (document.getElementById('togetherAIModel')?.value || 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput') },
      custom: { provider: 'custom', isCommunity: false, server: 'Custom API', model: (document.getElementById('llmCustomModel')?.value || 'local-model') }
    };
    return labels[val] || { provider: val || 'dataplan', isCommunity: !val || val === 'dataplan', server: val || 'DataPLANT Community Server (h.dataplan.top)', model: 'MiniMax-M3.1-Flash' };
  }

  function syncAiModeRadiosFromStore() {
    const store = getUnifiedStore();
    if (!store) return;
    const mode = store.getState().aiMode || 'auto';
    document.querySelectorAll('input[name="aiExtractionMode"]').forEach(radio => {
      radio.checked = radio.value === mode;
    });
    const legacySwitch = document.getElementById('enableAgenticModeSwitch');
    if (legacySwitch) {
      legacySwitch.checked = mode === 'thorough';
    }
  }

  function renderCommunityQuotaUI(info, isEnabled) {
    const badgeEl = document.getElementById('llmModelStatusBadge');
    const bannerEl = document.getElementById('llmCommunityQuotaBanner');
    const textEl = document.getElementById('llmCommunityQuotaText');
    const barEl = document.getElementById('llmCommunityQuotaBar');

    const quota = state.communityQuota || (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.getCommunityQuota === 'function'
      ? window.Elab2ArcLLM.getCommunityQuota()
      : null);

    if (!info.isCommunity) {
      if (bannerEl) bannerEl.classList.add('d-none');
      if (badgeEl && (!state.lastFallback || state.badgeShowsExhausted)) {
        state.badgeShowsExhausted = false;
        badgeEl.className = 'badge bg-success-subtle text-success border border-success-subtle fw-normal';
        const nextText = `${info.model}, ready`;
        if (badgeEl.textContent !== nextText) badgeEl.textContent = nextText;
        badgeEl.title = `Active LLM model on ${info.server}`;
      }
      return;
    }

    const summary = quota && window.Elab2ArcLLM && typeof window.Elab2ArcLLM.formatCommunityQuotaSummary === 'function'
      ? window.Elab2ArcLLM.formatCommunityQuotaSummary(quota)
      : null;

    if (bannerEl) {
      const showBanner = isEnabled || (summary && summary.status !== 'ok');
      bannerEl.classList.toggle('d-none', !showBanner);
    }

    if (summary && quota) {
      const pct = Math.max(0, Math.min(100, Number(quota.percentRemaining) || 0));
      if (barEl) {
        barEl.style.width = `${pct}%`;
        barEl.className = summary.status === 'exhausted'
          ? 'progress-bar bg-danger'
          : (summary.status === 'low' ? 'progress-bar bg-warning' : 'progress-bar bg-success');
      }
      if (textEl) {
        if (textEl.textContent !== summary.noticeText) textEl.textContent = summary.noticeText;
        textEl.className = summary.status === 'exhausted'
          ? 'text-danger fw-semibold'
          : (summary.status === 'low' ? 'text-warning-emphasis fw-semibold' : 'text-muted');
      }
      if (badgeEl && (!state.lastFallback || summary.status === 'exhausted' || state.badgeShowsExhausted)) {
        if (summary.status === 'exhausted') {
          state.badgeShowsExhausted = true;
          badgeEl.className = 'badge bg-danger text-white border border-danger fw-normal';
          if (badgeEl.textContent !== summary.badgeText) badgeEl.textContent = summary.badgeText;
        } else if (summary.status === 'low') {
          state.badgeShowsExhausted = false;
          badgeEl.className = 'badge bg-warning-subtle text-warning-emphasis border border-warning fw-normal';
          const nextText = `${info.model} · ${summary.badgeText}`;
          if (badgeEl.textContent !== nextText) badgeEl.textContent = nextText;
        } else {
          state.badgeShowsExhausted = false;
          badgeEl.className = 'badge bg-success-subtle text-success border border-success-subtle fw-normal';
          const nextText = `${info.model} · ${summary.badgeText}`;
          if (badgeEl.textContent !== nextText) badgeEl.textContent = nextText;
        }
        badgeEl.title = summary.tooltip;
      }
    } else {
      const defaults = (window.Elab2ArcLLM && window.Elab2ArcLLM.COMMUNITY_QUOTA_DEFAULTS) || {
        dailyCommunityTokenLimit: 500000,
        dailyIpTokenLimit: 150000,
        resetScheduleUtc: '00:00 UTC',
        predefinedModel: 'MiniMax-M3.1-Flash'
      };
      const totalK = Math.round((defaults.dailyCommunityTokenLimit || 500000) / 1000);
      const ipK = Math.round((defaults.dailyIpTokenLimit || 150000) / 1000);
      const resetUtc = defaults.resetScheduleUtc || '00:00 UTC';
      const activeCommunityModel = info.model || defaults.predefinedModel || 'MiniMax-M3.1-Flash';
      const fallbackNotice = `DataPLANT Community Server: model selection is predefined server-side (${activeCommunityModel}). Limits: ${totalK}k total daily community token limit, ${ipK}k single-IP daily limit (resets at ${resetUtc}).`;
      if (textEl) {
        if (textEl.textContent !== fallbackNotice) textEl.textContent = fallbackNotice;
        textEl.className = 'text-muted';
      }
      if (barEl) {
        barEl.style.width = '100%';
        barEl.className = 'progress-bar bg-success';
      }
      if (badgeEl && (!state.lastFallback || state.badgeShowsExhausted)) {
        state.badgeShowsExhausted = false;
        badgeEl.className = 'badge bg-success-subtle text-success border border-success-subtle fw-normal';
        const nextText = `${activeCommunityModel} · predefined (${totalK}k/day, ${ipK}k/IP)`;
        if (badgeEl.textContent !== nextText) badgeEl.textContent = nextText;
        badgeEl.title = `Predefined server-managed model on ${info.server} (${totalK}k total daily community limit, ${ipK}k single-IP daily limit, resets at ${resetUtc})`;
      }
    }
  }

  function handleCommunityQuotaEvent(detail) {
    if (!detail || typeof detail !== 'object') return;
    const prevStatus = state.communityQuota ? state.communityQuota.status : null;
    state.communityQuota = detail;
    const store = getUnifiedStore();
    if (store && !_renderingFromStore) {
      store.getState().setCommunityQuota(detail);
    }
    const llmSwitch = document.getElementById('enableDatamapSwitch');
    const isEnabled = store ? Boolean(store.getState().llmEnabled) : Boolean(llmSwitch && llmSwitch.checked);
    renderCommunityQuotaUI(getProviderDisplayInfo(), isEnabled);
    if (detail.status === 'exhausted' && prevStatus !== 'exhausted') {
      const summary = window.Elab2ArcLLM && typeof window.Elab2ArcLLM.formatCommunityQuotaSummary === 'function'
        ? window.Elab2ArcLLM.formatCommunityQuotaSummary(detail)
        : null;
      appendInlineLog(`[Community pool] ${summary ? summary.noticeText : 'Shared daily community token pool is exhausted until 00:00 UTC.'}`);
    }
  }

  function syncSelectIfOptionExists(el, val) {
    if (!el || !val || document.activeElement === el) return;
    if (el.value === val) return;
    const hasOpt = Array.from(el.options || []).some((o) => o.value === val);
    if (hasOpt) el.value = val;
  }

  function syncInputIfNotFocused(el, val) {
    if (!el || document.activeElement === el) return;
    const str = String(val || '');
    if (el.value !== str) el.value = str;
  }

  function syncLlmControlsFromStore(store) {
    if (!store) return;
    const s = store.getState();
    syncSelectIfOptionExists(document.getElementById('llmApiProvider'), s.provider);
    if (s.models) {
      syncSelectIfOptionExists(document.getElementById('togetherAIModel'), s.models.together);
      syncSelectIfOptionExists(document.getElementById('omlxModel'), s.models.omlx);
      syncSelectIfOptionExists(document.getElementById('lmstudioModel'), s.models.lmstudio);
      if (s.models.custom && s.models.custom !== 'local-model') {
        syncInputIfNotFocused(document.getElementById('llmCustomModel'), s.models.custom);
      }
    }
    if (s.customEndpoint) {
      syncInputIfNotFocused(document.getElementById('llmCustomEndpoint'), s.customEndpoint);
    }
  }

  function updateLlmStatusUI() {
    const llmSwitch = document.getElementById('enableDatamapSwitch');
    const serverEl = document.getElementById('llmServerSummary');
    const toggleBtn = document.getElementById('aiSettingsToggleBtn');
    const panel = document.getElementById('aiSettingsPanel');
    const store = getUnifiedStore();

    const isEnabled = store
      ? Boolean(typeof store.getState().isLlmActive === 'function' ? store.getState().isLlmActive() : store.getState().llmEnabled)
      : Boolean(llmSwitch && llmSwitch.checked);
    if (llmSwitch && store && document.activeElement !== llmSwitch && llmSwitch.checked !== isEnabled) {
      llmSwitch.checked = isEnabled;
    }
    if (store) {
      syncLlmControlsFromStore(store);
      if (!store.getState().lastFallback) {
        state.lastFallback = null;
      }
    }
    const info = getProviderDisplayInfo();
    syncAiModeRadiosFromStore();

    if (serverEl) {
      serverEl.textContent = `Server: ${info.server}`;
    }

    renderCommunityQuotaUI(info, isEnabled);

    // Fetch live pool snapshot (single notification via elab2arc:community-quota listener; no duplicate .then dispatch)
    if (isEnabled && info.isCommunity && window.Elab2ArcLLM && typeof window.Elab2ArcLLM.fetchCommunityQuota === 'function') {
      window.Elab2ArcLLM.fetchCommunityQuota().catch(() => {});
    }

    if (toggleBtn) {
      toggleBtn.classList.toggle('d-none', !isEnabled);
    }
    const editPromptBtn = document.getElementById('editPromptBtn');
    const localHint = document.getElementById('agenticLocalHint');
    if (isEnabled) {
      if (editPromptBtn) editPromptBtn.classList.remove('d-none');
      if (localHint) localHint.classList.remove('d-none');
    } else if (editPromptBtn) {
      editPromptBtn.classList.add('d-none');
    }
    if (panel && !isEnabled) {
      panel.classList.add('d-none');
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', 'false');
        toggleBtn.textContent = 'AI settings ▾';
      }
    }
  }

  function handleModelFallbackEvent(detail) {
    if (!detail || typeof detail !== 'object') return;
    state.lastFallback = detail;
    const store = getUnifiedStore();
    if (store && !_renderingFromStore) {
      store.getState().setLastFallback(detail);
    }

    const badgeEl = document.getElementById('llmModelStatusBadge');
    const reasonLabels = {
      rate_limit_429: 'quota/rate limit',
      server_error_5xx: 'server error',
      stream_timeout: 'stream timeout',
      network_error: 'network error'
    };
    const reasonText = reasonLabels[detail.reason] || detail.reason || 'fallback';
    const fromM = detail.fromModel || 'primary';
    const toM = detail.toModel || 'fallback';

    if (badgeEl) {
      badgeEl.className = 'badge bg-warning text-dark border border-warning fw-normal';
      badgeEl.textContent = `Switched: ${fromM} → ${toM} (${reasonText})`;
      badgeEl.title = detail.message || `Model switched from ${fromM} to ${toM} due to ${reasonText}`;
    }

    appendInlineLog(`[Model fallback] ${fromM} → ${toM} (${reasonText})${detail.message ? `: ${detail.message}` : ''}`);
  }

  function applyAiModeRadio(mode) {
    const store = getUnifiedStore();
    const legacySwitch = document.getElementById('enableAgenticModeSwitch');
    if (store) {
      const normalized = store.getState().setAiMode(mode);
      if (legacySwitch) legacySwitch.checked = normalized === 'thorough';
      if (typeof window.updateAgenticLocalHint === 'function') {
        try { window.updateAgenticLocalHint(); } catch (_) {}
      }
      return;
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('elab2arc_ai_mode', mode);
        localStorage.setItem('llmAgenticMode', mode === 'fast' ? 'oneshot' : (mode === 'thorough' ? 'agentic' : 'auto'));
      }
    } catch (_) {}

    if (legacySwitch) {
      legacySwitch.checked = mode === 'thorough';
    }
  }

  // =========================================================================
  // A6: Already Converted Entries Box (backed directly by unified Elab2ArcStore)
  // =========================================================================
  function updateAlreadyConvertedUI(opts) {
    const store = getUnifiedStore();
    const statusText = document.getElementById('alreadyConvertedStatusText');
    const checkStateEl = document.getElementById('alreadyConvertedCheckState');
    const radioGroup = document.getElementById('alreadyConvertedRadioGroup');
    const skipRadio = document.getElementById('skipUnchangedRadio');
    const reconvertRadio = document.getElementById('reconvertAllRadio');
    const improveRadio = document.getElementById('improveLastRadio');
    const skipLabel = document.getElementById('skipUnchangedLabel');
    const allLabel = document.getElementById('reconvertAllLabel');
    const improveLabel = document.getElementById('improveLastLabel');
    const incSwitch = document.getElementById('incrementalSyncSwitch');

    if (store) {
      const summary = store.getState().getSelectedSyncSummary({ editedBodies: window.elabEditedBodies });
      state.unchangedCount = summary.unchangedCount;
      state.syncCheckedForArc = summary.arcName;

      // Always keep all 3 radio inputs and legacy hidden #incrementalSyncSwitch 100% locked to the store
      const handling = summary.unchangedHandling || 'skip';
      const useSkip = handling === 'skip';
      if (skipRadio) skipRadio.checked = useSkip;
      if (reconvertRadio) reconvertRadio.checked = handling === 'all';
      if (improveRadio) improveRadio.checked = handling === 'improve';
      if (incSwitch) incSwitch.checked = useSkip;

      if (!statusText || !radioGroup) return;

      const isAltSource = summary.effectiveSource === 'file' || summary.effectiveSource === 'kadi4mat';
      if (checkStateEl) {
        if (!summary.hasArc || summary.totalSelected === 0) {
          checkStateEl.innerHTML = '';
        } else if (isAltSource) {
          const srcTag = summary.effectiveSource === 'kadi4mat' ? 'Kadi4Mat' : '.eln / File';
          checkStateEl.innerHTML = `<span class="badge bg-info-subtle text-info-emphasis border fw-normal">${esc(srcTag)}</span>`;
        } else if (summary.cacheStatus === 'checking') {
          checkStateEl.innerHTML = '<span class="spinner-border spinner-border-sm text-primary me-1" role="status" aria-hidden="true"></span><span>Checking…</span>';
        } else if (summary.cacheStatus === 'checked' && summary.uncheckedCount === 0) {
          checkStateEl.innerHTML = '<span class="text-success">✓ Checked</span> <button type="button" class="btn btn-link btn-sm p-0 ms-1 text-decoration-none" data-action="recheck-arc-sync" title="Re-check this ARC against eLabFTW">Re-check</button>';
        } else if (summary.cacheStatus === 'error') {
          checkStateEl.innerHTML = '<span class="text-warning-emphasis">Check failed</span> <button type="button" class="btn btn-outline-secondary btn-sm py-0 px-2 ms-1" data-action="recheck-arc-sync">Retry</button>';
        } else {
          checkStateEl.innerHTML = '<button type="button" class="btn btn-outline-primary btn-sm py-0 px-2" data-action="recheck-arc-sync">Check ARC now</button>';
        }
      }

      statusText.textContent = summary.statusMessage;
      statusText.className = summary.statusTone === 'warning'
        ? 'small text-warning-emphasis mb-0'
        : (summary.statusTone === 'success' ? 'small text-success mb-0' : 'small text-muted mb-0');

      radioGroup.classList.toggle('d-none', !summary.showRadio);

      const count = summary.totalSelected;
      const entryWord = count === 1 ? 'entry' : 'entries';
      if (skipLabel) {
        if (!isAltSource && summary.cacheStatus === 'checked' && summary.uncheckedCount === 0) {
          if (summary.unchangedCount > 0) {
            skipLabel.textContent = `No convert — skip the ${summary.unchangedCount} unchanged ${summary.unchangedCount === 1 ? 'entry' : 'entries'} (${summary.willConvertCount} will convert)`;
          } else if (summary.modelChangedCount > 0) {
            skipLabel.textContent = `No convert — skip unchanged (0 unchanged — all ${summary.modelChangedCount} will re-run with ${summary.activeModel})`;
          } else if (summary.llmRequestedCount > 0) {
            skipLabel.textContent = `No convert — skip unchanged (0 unchanged — all ${summary.llmRequestedCount} will run with AI)`;
          } else {
            skipLabel.textContent = `No convert — skip unchanged entries (0 unchanged — all ${summary.willConvertCount} will convert)`;
          }
        } else {
          skipLabel.textContent = 'No convert — skip entries already up to date in this ARC (recommended)';
        }
      }
      if (allLabel) {
        allLabel.textContent = `Renew conversion — convert & overwrite all ${count} ${entryWord} from scratch`;
      }
      if (improveLabel) {
        improveLabel.textContent = (!isAltSource && summary.alreadyInArcCount > 0)
          ? `Improve last conversion — refine existing ARC draft & tables (${summary.alreadyInArcCount} in ARC, ${count} total) instead of restarting`
          : `Improve last conversion — refine existing ARC draft & tables for ${count} ${entryWord} instead of restarting`;
      }
      return;
    }

    // Legacy fallback when Elab2ArcStore is absent (isolated unit tests)
    if (opts && typeof opts === 'object') {
      if (typeof opts.unchangedCount === 'number') state.unchangedCount = opts.unchangedCount;
      if (typeof opts.arcName === 'string') state.syncCheckedForArc = opts.arcName;
    }
    if (!statusText || !radioGroup) return;

    const arcSelected = hasValidSelectedArc();
    const { experiments, resources } = getSelectedIds();
    const total = experiments.length + resources.length;

    if (!arcSelected) {
      statusText.textContent = 'Choose a target ARC to check whether any selected entries are already in it.';
      radioGroup.classList.add('d-none');
      return;
    }

    if (state.unchangedCount > 0) {
      const n = state.unchangedCount;
      statusText.textContent = `${n} of the selected ${total === 1 ? 'entry is' : 'entries are'} already in this ARC and unchanged since the last conversion:`;
      radioGroup.classList.remove('d-none');
      if (skipLabel) skipLabel.textContent = `No convert — skip the ${n} unchanged ${n === 1 ? 'entry' : 'entries'} (recommended)`;
      if (allLabel) allLabel.textContent = `Renew conversion — convert all ${Math.max(total, n)} from scratch`;
      if (improveLabel) improveLabel.textContent = `Improve last conversion — refine existing ARC draft & tables instead of restarting`;
      if (incSwitch) {
        incSwitch.checked = skipRadio ? skipRadio.checked : true;
      }
    } else {
      statusText.textContent = 'None of the selected entries is in this ARC yet.';
      radioGroup.classList.add('d-none');
    }
  }

  // =========================================================================
  // A7 & A8: Start Conversion State, Visibility Warning, Progress & Inline Log
  // =========================================================================
  function updateStartConversionState() {
    const startBtn = document.getElementById('startConversionBtn');
    const reasonEl = document.getElementById('startConversionReason');
    if (!startBtn || !reasonEl) return;

    const effective = getEffectiveSelection();
    const hasEntries = effective.total > 0;
    const hasArc = hasValidSelectedArc();

    if (!hasEntries && !hasArc) {
      startBtn.disabled = true;
      reasonEl.textContent = 'Select entries and choose a target ARC first.';
      reasonEl.className = 'small text-muted';
      return;
    }
    if (!hasEntries) {
      startBtn.disabled = true;
      reasonEl.textContent = 'Select entries first.';
      reasonEl.className = 'small text-muted';
      return;
    }
    if (!hasArc) {
      startBtn.disabled = true;
      reasonEl.textContent = 'Choose a target ARC first.';
      reasonEl.className = 'small text-muted';
      return;
    }

    startBtn.disabled = false;
    const store = getUnifiedStore();
    if (!store) {
      reasonEl.textContent = 'Ready to convert into the selected ARC.';
      reasonEl.className = 'small text-success';
      return;
    }

    const summary = store.getState().getSelectedSyncSummary({ editedBodies: window.elabEditedBodies });
    const arcLabel = summary.arcName || getSelectedArcName() || 'the selected ARC';
    const modelNote = summary.llmEnabled ? ` with ${summary.activeModel}` : ' (no AI)';

    if (effective.source === 'file' || effective.source === 'kadi4mat') {
      const srcLabel = effective.source === 'kadi4mat' ? 'Kadi4Mat' : '.eln / File';
      const unit = effective.source === 'kadi4mat'
        ? (effective.total === 1 ? 'record' : 'records')
        : (effective.total === 1 ? 'entry' : 'entries');
      if (summary.unchangedHandling === 'improve') {
        reasonEl.textContent = `Ready: improve last conversion for ${effective.total} ${srcLabel} ${unit}${modelNote} in ${arcLabel}.`;
      } else if (summary.unchangedHandling === 'all') {
        reasonEl.textContent = `Ready: renew conversion from scratch for ${effective.total} ${srcLabel} ${unit}${modelNote} into ${arcLabel}.`;
      } else {
        reasonEl.textContent = `Ready: convert ${effective.total} ${srcLabel} ${unit}${modelNote} into ${arcLabel} (unchanged skipped).`;
      }
      reasonEl.className = 'small text-success';
      return;
    }

    if (summary.unchangedHandling === 'improve') {
      reasonEl.textContent = `Ready: improve last conversion for ${summary.willConvertCount} ${summary.willConvertCount === 1 ? 'entry' : 'entries'}${modelNote} (refining existing ARC drafts).`;
      reasonEl.className = 'small text-success';
      return;
    }
    if (summary.cacheStatus === 'checked' && summary.uncheckedCount === 0) {
      if (summary.willConvertCount === 0 && summary.willSkipCount > 0) {
        reasonEl.textContent = `All ${summary.willSkipCount} selected ${summary.willSkipCount === 1 ? 'entry is' : 'entries are'} already up to date — choose "Renew conversion" or "Improve last conversion" above to run again.`;
        reasonEl.className = 'small text-warning-emphasis';
        return;
      }
      const skipNote = summary.willSkipCount > 0 ? `; ${summary.willSkipCount} unchanged skipped` : '';
      reasonEl.textContent = `Ready: ${summary.willConvertCount} ${summary.willConvertCount === 1 ? 'entry' : 'entries'} will convert${modelNote}${skipNote}.`;
      reasonEl.className = 'small text-success';
      return;
    }
    if (summary.unchangedHandling === 'all') {
      reasonEl.textContent = `Ready to renew conversion (convert & overwrite all ${summary.totalSelected} selected ${summary.totalSelected === 1 ? 'entry' : 'entries'}) into ${arcLabel}.`;
      reasonEl.className = 'small text-success';
      return;
    }
    reasonEl.textContent = 'Ready to convert into the selected ARC.';
    reasonEl.className = 'small text-success';
  }

  function appendInlineLog(line) {
    const box = document.getElementById('arcInlineLogContent');
    if (!box) return;
    if (box.textContent === 'No conversion log entries yet.') {
      box.textContent = '';
    }
    const ts = new Date().toLocaleTimeString();
    box.textContent += (box.textContent ? '\n' : '') + `[${ts}] ${line}`;
    box.scrollTop = box.scrollHeight;
  }

  function syncProgressFromModal() {
    const modalBar = document.getElementById('pbarModal');
    const modalLabel = document.getElementById('pbarLabel');
    const wrap = document.getElementById('arcProgressWrap');
    const bar = document.getElementById('arcInlineProgressBar');
    const label = document.getElementById('arcInlineProgressLabel');
    const pctEl = document.getElementById('arcInlineProgressPct');
    if (!modalBar || !wrap || !bar) return;

    const rawWidth = modalBar.style.width || `${modalBar.getAttribute('aria-valuenow') || 0}%`;
    const pct = Math.max(0, Math.min(100, parseInt(rawWidth, 10) || 0));
    if (pct > 1) {
      wrap.classList.remove('d-none');
      state.conversionActive = pct < 100;
    }
    bar.style.width = `${pct}%`;
    bar.setAttribute('aria-valuenow', String(pct));
    if (pct >= 100) {
      bar.classList.remove('progress-bar-animated');
      bar.classList.add('bg-success');
    } else {
      bar.classList.add('progress-bar-animated');
      bar.classList.remove('bg-success');
    }
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (label && modalLabel) label.textContent = modalLabel.textContent.trim() || 'Converting…';
  }

  // =========================================================================
  // A9: Post-Conversion Next-Steps & README Preview Modal
  // =========================================================================
  function showPostConversionSummary({ converted = 0, skipped = 0, arcWebUrl = '', message = '' } = {}) {
    state.conversionActive = false;
    const section = document.getElementById('postConversionSection');
    const summaryEl = document.getElementById('postConversionSummaryText');
    const viewBtn = document.getElementById('postConvViewArcBtn');
    if (!section || !summaryEl) return;

    const text = message || `Done. ${converted} converted, ${skipped} unchanged skipped. Pushed to the DataHUB.`;
    summaryEl.textContent = text;
    section.classList.remove('d-none');

    const url = arcWebUrl
      || (state.selectedArc && state.selectedArc.webUrl)
      || (document.getElementById('viewArcBtn')?.dataset?.url)
      || '';
    if (viewBtn) {
      viewBtn.disabled = !url;
      viewBtn.onclick = () => { if (url) window.open(url, '_blank', 'noopener,noreferrer'); };
    }
  }

  function renderReadmePreviewFiles(preview) {
    state.lastReadmePreview = preview;
    const loading = document.getElementById('readmePreviewLoading');
    const errorEl = document.getElementById('readmePreviewError');
    const workspace = document.getElementById('readmePreviewWorkspace');
    const listEl = document.getElementById('readmePreviewFileList');
    const countEl = document.getElementById('readmePreviewFileCount');
    const pathEl = document.getElementById('readmePreviewActivePath');
    const typeEl = document.getElementById('readmePreviewActiveType');
    const contentEl = document.getElementById('readmePreviewContent');
    const confirmBtn = document.getElementById('readmeConfirmPushBtn');

    if (loading) loading.classList.add('d-none');
    if (errorEl) errorEl.classList.add('d-none');

    const files = [];
    if (preview && typeof preview.rootReadme === 'string') {
      files.push({ path: 'README.md', name: 'README.md', type: 'Root README', content: preview.rootReadme });
    }
    if (preview && Array.isArray(preview.studyReadmes)) {
      preview.studyReadmes.forEach(r => files.push({
        path: r.path || `studies/${r.name || 'study'}/README.md`,
        name: r.name || r.path || 'Study README',
        type: 'Study README',
        content: r.content || ''
      }));
    }
    if (preview && Array.isArray(preview.assayReadmes)) {
      preview.assayReadmes.forEach(r => files.push({
        path: r.path || `assays/${r.name || 'assay'}/README.md`,
        name: r.name || r.path || 'Assay README',
        type: 'Assay README',
        content: r.content || ''
      }));
    }

    if (files.length === 0) {
      if (workspace) workspace.classList.add('d-none');
      if (errorEl) {
        errorEl.textContent = 'No README files were generated for this ARC yet.';
        errorEl.classList.remove('d-none');
      }
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }

    if (workspace) workspace.classList.remove('d-none');
    if (countEl) countEl.textContent = `Generated files (${files.length})`;
    if (confirmBtn) confirmBtn.disabled = false;

    const selectFile = (idx) => {
      const f = files[idx];
      if (!f) return;
      listEl.querySelectorAll('.list-group-item').forEach((item, i) => {
        item.classList.toggle('active', i === idx);
      });
      if (pathEl) pathEl.textContent = f.path;
      if (typeEl) typeEl.textContent = f.type;
      if (contentEl) contentEl.textContent = f.content;
    };

    listEl.innerHTML = files.map((f, idx) => `
      <button type="button" class="list-group-item list-group-item-action py-2 px-2 small text-start${idx === 0 ? ' active' : ''}" data-readme-idx="${idx}">
        <div class="fw-semibold text-truncate">${esc(f.name)}</div>
        <div class="text-muted text-truncate" style="font-size: 0.72rem;">${esc(f.path)}</div>
      </button>
    `).join('');

    listEl.querySelectorAll('[data-readme-idx]').forEach(btn => {
      btn.addEventListener('click', () => selectFile(Number(btn.dataset.readmeIdx)));
    });

    selectFile(0);
  }

  async function openReadmePreviewModal() {
    const modalEl = document.getElementById('readmePreviewModal');
    const loading = document.getElementById('readmePreviewLoading');
    const errorEl = document.getElementById('readmePreviewError');
    const workspace = document.getElementById('readmePreviewWorkspace');
    const confirmBtn = document.getElementById('readmeConfirmPushBtn');
    if (!modalEl) return;

    if (typeof window.syncAdvancedReadmeUI === 'function') {
      window.syncAdvancedReadmeUI();
    }

    if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }

    if (typeof window.isAdvancedReadmeEnabled === 'function' && !window.isAdvancedReadmeEnabled()) {
      if (loading) loading.classList.add('d-none');
      if (workspace) workspace.classList.add('d-none');
      if (confirmBtn) confirmBtn.disabled = true;
      if (errorEl) {
        errorEl.textContent = 'README generation is an Advanced (Experimental) feature and is currently disabled by default.';
        errorEl.classList.remove('d-none');
      }
      return;
    }

    if (loading) loading.classList.remove('d-none');
    if (errorEl) errorEl.classList.add('d-none');
    if (workspace) workspace.classList.add('d-none');
    if (confirmBtn) confirmBtn.disabled = true;

    try {
      let preview = null;
      if (typeof window.previewARCReadmes === 'function') {
        preview = await window.previewARCReadmes();
      } else if (typeof window.generateARCReadmesPreview === 'function') {
        preview = await window.generateARCReadmesPreview();
      } else if (window.ReadmeGenerator && typeof window.ReadmeGenerator.generatePreview === 'function') {
        preview = await window.ReadmeGenerator.generatePreview();
      } else {
        throw new Error('Clone or select an ARC first so README files can be previewed locally.');
      }
      renderReadmePreviewFiles(preview);
    } catch (err) {
      if (loading) loading.classList.add('d-none');
      if (errorEl) {
        errorEl.textContent = (err && err.message) ? err.message : String(err);
        errorEl.classList.remove('d-none');
      }
    }
  }

  async function confirmPushReadmes() {
    const btn = document.getElementById('readmeConfirmPushBtn');
    const errorEl = document.getElementById('readmePreviewError');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Pushing READMEs…';
    }
    try {
      if (typeof window.commitPushARCReadmes === 'function') {
        await window.commitPushARCReadmes(state.lastReadmePreview);
      } else if (typeof window.commitPushReadmesFromModal === 'function') {
        await window.commitPushReadmesFromModal();
      }
      const modalEl = document.getElementById('readmePreviewModal');
      if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        bootstrap.Modal.getOrCreateInstance(modalEl).hide();
      }
    } catch (err) {
      if (errorEl) {
        errorEl.textContent = `Push failed: ${(err && err.message) ? err.message : String(err)}`;
        errorEl.classList.remove('d-none');
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⬆️ Push READMEs to DataHUB';
      }
    }
  }

  // =========================================================================
  // E8: Entry Preview as Proper Bootstrap Modal (Escape closes cleanly)
  // =========================================================================
  function wrapCoreGlobals() {
    // Wrap window.elabPreview so #elabPreviewCanvas opens as a Bootstrap Modal (E8)
    if (typeof window.elabPreview === 'function' && !window.elabPreview.__redesignWrapped) {
      const origElabPreview = window.elabPreview;
      window.elabPreview = async function (element) {
        const modalEl = document.getElementById('elabPreviewCanvas');
        if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
          bootstrap.Modal.getOrCreateInstance(modalEl).show();
        }
        if (typeof window.loading !== 'undefined' && window.loading && typeof window.loading.show === 'function') {
          window.loading.show();
        }
        try {
          if (typeof window.getParameters === 'function' && typeof window.loadExperiment === 'function') {
            const { elabtoken, datahubtoken, instance } = await window.getParameters();
            const elabid = element && element.dataset ? element.dataset.id : '';
            const elabType = element && element.dataset ? element.dataset.type : 'Experiment';
            if (typeof window.saveTokens === 'function') {
              window.saveTokens(elabtoken, datahubtoken, instance);
            }
            await window.loadExperiment(instance, elabid, elabtoken, elabType);
          } else {
            await origElabPreview(element);
          }
        } finally {
          if (typeof window.loading !== 'undefined' && window.loading && typeof window.loading.hide === 'function') {
            window.loading.hide();
          }
        }
      };
      window.elabPreview.__redesignWrapped = true;
    }

    // Wrap window.showTab so extensionTab redirects cleanly into #elabftwTab source cards
    if (typeof window.showTab === 'function' && !window.showTab.__redesignWrapped) {
      const origShowTab = window.showTab;
      window.showTab = function (name) {
        if (name === 'extensionTab') {
          origShowTab('elabftwTab');
          setActiveSource('file');
          return;
        }
        origShowTab(name);
        if (name === 'arcTab') {
          updateSelectionUI();
          updateArcSelectionUI();
          updateLlmStatusUI();
          if (typeof window.scheduleArcSyncCheck === 'function') {
            window.scheduleArcSyncCheck({ checkFreshness: true });
          }
        } else if (name === 'elabftwTab' || name === 'sideBySideTab') {
          updateConnectionBar();
          updateSelectionUI();
          if (name === 'elabftwTab' && typeof window.refreshElabTableIfStale === 'function') {
            window.refreshElabTableIfStale({ minIntervalMs: 20000 });
          }
          if (typeof window.scheduleArcSyncCheck === 'function') {
            window.scheduleArcSyncCheck({ checkFreshness: true });
          }
        }
      };
      window.showTab.__redesignWrapped = true;
    }
  }

  // =========================================================================
  // Initialization & Event Binding
  // =========================================================================
  function bindEvents() {
    // E1: Source cards click & keyboard
    ['sourceCardElabftw', 'sourceCardFile', 'sourceCardOtherEln'].forEach(id => {
      const card = document.getElementById(id);
      if (!card) return;
      const activate = () => setActiveSource(card.dataset.source);
      card.addEventListener('click', activate);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });

    // E3: Segmented type filter & select all shown
    const filterGroup = document.getElementById('elabTypeFilterGroup');
    if (filterGroup) {
      filterGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-type-filter]');
        if (btn) applyTypeFilter(btn.dataset.typeFilter);
      });
    }
    const selectAllShown = document.getElementById('elabSelectAllShown');
    if (selectAllShown) {
      selectAllShown.addEventListener('change', () => toggleSelectAllShown(selectAllShown.checked));
    }

    // E4: Quick dropzone under eLabFTW table
    const dropzone = document.getElementById('elabQuickDropzone');
    const dropInput = document.getElementById('elabQuickDropInput');
    const chooseFileLink = document.getElementById('elabQuickChooseFileLink');
    const openFileSourceLink = document.getElementById('elabQuickOpenFileSourceLink');

    if (chooseFileLink && dropInput) {
      chooseFileLink.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropInput.click();
      });
    }
    if (openFileSourceLink) {
      openFileSourceLink.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setActiveSource('file');
      });
    }
    if (dropzone && dropInput) {
      dropzone.addEventListener('click', () => dropInput.click());
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('elab-dropzone-dragover');
      });
      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('elab-dropzone-dragover');
      });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('elab-dropzone-dragover');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) routeFileToFileSource(file);
      });
      dropInput.addEventListener('change', () => {
        const file = dropInput.files && dropInput.files[0];
        if (file) routeFileToFileSource(file);
      });
    }

    // E5: File import input & preview select-all
    const extFileInput = document.getElementById('extFileInput');
    if (extFileInput) {
      extFileInput.addEventListener('change', () => {
        // When alt-input-convert is loaded, it owns #extFileInput change parsing and
        // dispatches 'elab2arc:alt-input-preview' -> renderFilePreview (avoids concurrent double parse).
        if (window.Elab2ArcAltInputConvert) return;
        const file = extFileInput.files && extFileInput.files[0];
        if (file) handleFileForPreview(file);
      });
    }
    const filePreviewSelectAll = document.getElementById('filePreviewSelectAll');
    if (filePreviewSelectAll) {
      filePreviewSelectAll.addEventListener('change', () => {
        document.querySelectorAll('#filePreviewEntriesTable .file-preview-entry-check').forEach(cb => {
          cb.checked = filePreviewSelectAll.checked;
        });
        syncFilePreviewSelectionToStore(true);
      });
    }
    const filePreviewTbody = document.getElementById('filePreviewEntriesTable');
    if (filePreviewTbody) {
      filePreviewTbody.addEventListener('change', () => {
        const checks = Array.from(filePreviewTbody.querySelectorAll('.file-preview-entry-check'));
        const checked = checks.filter(c => c.checked).length;
        if (filePreviewSelectAll) filePreviewSelectAll.checked = checked === checks.length && checks.length > 0;
        syncFilePreviewSelectionToStore(true);
      });
    }

    // E7: Selection sync listeners
    const clearLink = document.getElementById('elabClearSelectionLink');
    if (clearLink) {
      clearLink.addEventListener('click', (e) => {
        e.preventDefault();
        clearSelection();
      });
    }
    ['elabExperimentid', 'elabResourceid'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', updateSelectionUI);
        el.addEventListener('change', updateSelectionUI);
      }
    });
    const elabTable = document.getElementById('elabTable');
    if (elabTable) {
      elabTable.addEventListener('change', () => updateSelectionUI());
    }

    // A2: ARC table row/radio click, Deselect ARC, inline Create new ARC
    const userProjectsTable = document.getElementById('userProjectsTable');
    if (userProjectsTable) {
      userProjectsTable.addEventListener('click', (e) => {
        // Ignore clicks on external View link
        if (e.target.closest('a')) return;
        const tr = e.target.closest('tr.arc-project-row');
        if (tr) selectArcFromRow(tr);
      });
    }
    const deselectBtn = document.getElementById('deselectArcBtn');
    if (deselectBtn) {
      deselectBtn.addEventListener('click', deselectArc);
    }
    const createNewArcBtn = document.getElementById('createNewArcBtn');
    if (createNewArcBtn) {
      createNewArcBtn.addEventListener('click', () => {
        const inlineInput = document.getElementById('newArcNameInput');
        const name = (inlineInput ? inlineInput.value : '').trim();
        let legacyInput = document.getElementById('projectnameInput');
        if (!legacyInput) {
          legacyInput = document.createElement('input');
          legacyInput.type = 'hidden';
          legacyInput.id = 'projectnameInput';
          document.body.appendChild(legacyInput);
        }
        legacyInput.value = name;
        let descInput = document.getElementById('descriptionInput');
        if (!descInput) {
          descInput = document.createElement('input');
          descInput.type = 'hidden';
          descInput.id = 'descriptionInput';
          descInput.value = 'An ARC created by elab2arc tool';
          document.body.appendChild(descInput);
        }
        if (typeof window.createNewArc === 'function') {
          window.createNewArc();
        }
      });
    }

    // A3: Target quick buttons
    const targetQuickBtns = document.getElementById('arcTargetQuickBtns');
    if (targetQuickBtns) {
      targetQuickBtns.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-target-mode]');
        if (btn) setTargetQuickMode(btn.dataset.targetMode);
      });
    }

    // A4 & A5: LLM toggle, AI settings toggle, AI mode radios
    const llmSwitch = document.getElementById('enableDatamapSwitch');
    if (llmSwitch) {
      llmSwitch.addEventListener('change', () => {
        setTimeout(updateLlmStatusUI, 0);
      });
    }
    const aiSettingsToggleBtn = document.getElementById('aiSettingsToggleBtn');
    if (aiSettingsToggleBtn) {
      aiSettingsToggleBtn.addEventListener('click', () => {
        const panel = document.getElementById('aiSettingsPanel');
        if (!panel) return;
        const willShow = panel.classList.contains('d-none');
        panel.classList.toggle('d-none', !willShow);
        aiSettingsToggleBtn.setAttribute('aria-expanded', willShow ? 'true' : 'false');
        aiSettingsToggleBtn.textContent = willShow ? 'AI settings ▴' : 'AI settings ▾';
      });
    }
    document.querySelectorAll('input[name="aiExtractionMode"]').forEach(radio => {
      radio.addEventListener('change', () => {
        if (radio.checked) applyAiModeRadio(radio.value);
      });
    });
    const providerSelect = document.getElementById('llmApiProvider');
    if (providerSelect) {
      providerSelect.addEventListener('change', () => {
        // When saveApiProvider is not loaded (isolated unit tests), mirror directly into store
        const store = getUnifiedStore();
        if (store && typeof window.saveApiProvider !== 'function') {
          store.getState().setProvider(providerSelect.value, { userInitiated: true });
        }
      });
    }

    // A6: Already converted entries 3-way radio (skip / all / improve) -> unified Elab2ArcStore + legacy #incrementalSyncSwitch
    document.querySelectorAll('input[name="unchangedHandling"]').forEach(radio => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        const store = getUnifiedStore();
        if (store) {
          store.getState().setUnchangedHandling(radio.value, { userExplicit: true });
        }
        const incSwitch = document.getElementById('incrementalSyncSwitch');
        if (incSwitch) incSwitch.checked = radio.value === 'skip';
        updateAlreadyConvertedUI();
        updateStartConversionState();
      });
    });

    // A7: Bind Start Conversion button cleanly when no inline onclick is present
    const startConvBtn = document.getElementById('startConversionBtn');
    if (startConvBtn && !startConvBtn.getAttribute('onclick')) {
      startConvBtn.addEventListener('click', startUnifiedConversion);
    }

    // A6: Inline "Check ARC now" / "Re-check" button inside alreadyConvertedCheckState
    const checkStateEl = document.getElementById('alreadyConvertedCheckState');
    if (checkStateEl) {
      checkStateEl.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action="recheck-arc-sync"]');
        if (!btn) return;
        if (typeof window.scheduleArcSyncCheck === 'function') {
          window.scheduleArcSyncCheck({ force: true, immediate: true });
        } else if (typeof window.checkArcForChanges === 'function') {
          window.checkArcForChanges({ silent: true, force: true });
        }
      });
    }

    // A7/A8: Collapsible log button label
    const logCollapse = document.getElementById('arcInlineLogCollapse');
    const logToggleBtn = document.getElementById('toggleInlineLogBtn');
    if (logCollapse && logToggleBtn) {
      logCollapse.addEventListener('show.bs.collapse', () => { logToggleBtn.textContent = 'Hide log'; });
      logCollapse.addEventListener('hide.bs.collapse', () => { logToggleBtn.textContent = 'Show log'; });
    }

    // A8: Live visibilitychange status notice (background-guard aware) + freshness re-check on returning to tab
    document.addEventListener('visibilitychange', () => {
      const warn = document.getElementById('tabHiddenWarning');
      if (document.visibilityState === 'hidden' && state.conversionActive && warn) {
        warn.classList.remove('d-none');
        appendInlineLog('Tab hidden — background execution guard is keeping conversion running.');
      } else if (document.visibilityState === 'visible') {
        if (warn) warn.classList.add('d-none');
        if (!state.conversionActive) {
          if (typeof window.refreshElabTableIfStale === 'function') {
            window.refreshElabTableIfStale({ minIntervalMs: 20000 });
          }
          if (typeof window.scheduleArcSyncCheck === 'function') {
            window.scheduleArcSyncCheck({ checkFreshness: true });
          }
        }
      }
    });
    window.addEventListener('elab2arc:visibility-warning', (e) => {
      const warn = document.getElementById('tabHiddenWarning');
      if (!warn) return;
      const detail = e && e.detail ? e.detail : null;
      if (detail && (detail.hidden === false || detail.ended)) {
        warn.classList.add('d-none');
      } else {
        warn.classList.remove('d-none');
      }
    });

    // A4: Listen to @harness-analyst's model-fallback event
    window.addEventListener('elab2arc:model-fallback', (e) => {
      handleModelFallbackEvent(e && e.detail ? e.detail : null);
    });
    if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.onModelFallback === 'function') {
      window.Elab2ArcLLM.onModelFallback(handleModelFallbackEvent);
    }

    // A4: Listen to live Community Daily Token Pool updates (single channel to avoid redundant renders)
    if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.onCommunityQuota === 'function') {
      window.Elab2ArcLLM.onCommunityQuota(handleCommunityQuotaEvent);
    } else {
      window.addEventListener('elab2arc:community-quota', (e) => {
        handleCommunityQuotaEvent(e && e.detail ? e.detail : null);
      });
    }

    // A9: Conversion complete custom event
    window.addEventListener('elab2arc:conversion-complete', (e) => {
      showPostConversionSummary(e && e.detail ? e.detail : {});
      refreshAll();
    });

    // README Preview Modal buttons
    const regenBtn = document.getElementById('readmeRegenerateBtn');
    if (regenBtn) regenBtn.addEventListener('click', openReadmePreviewModal);
    const pushBtn = document.getElementById('readmeConfirmPushBtn');
    if (pushBtn) pushBtn.addEventListener('click', confirmPushReadmes);

    // E8: Guarantee Escape always closes the Entry Preview modal cleanly
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const previewEl = document.getElementById('elabPreviewCanvas');
      if (previewEl && previewEl.classList.contains('show') && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        bootstrap.Modal.getOrCreateInstance(previewEl).hide();
      }
    });
  }

  function bindDomainEvents() {
    if (typeof window === 'undefined') return;

    window.addEventListener('elab2arc:elab-table-rendered', () => {
      applyTypeFilter(state.typeFilter);
      updateConnectionBar();
      updateSelectionUI();
      updateTableInArcStatuses();
    });

    window.addEventListener('elab2arc:projects-rendered', () => {
      enhanceArcTableRows();
      updateArcSelectionUI();
    });

    window.addEventListener('elab2arc:conversion-progress', () => {
      syncProgressFromModal();
    });

    window.addEventListener('elab2arc:alt-input-preview', (e) => {
      if (e && e.detail) {
        renderFilePreview(e.detail);
      }
    });

    window.addEventListener('elab2arc:conversion-log', () => {
      const detailedStatus = document.getElementById('detailedStatus');
      const box = document.getElementById('arcInlineLogContent');
      if (box && detailedStatus && detailedStatus.textContent.trim()) {
        box.textContent = detailedStatus.textContent.trim();
        box.scrollTop = box.scrollHeight;
      }
    });
  }

  function refreshAll() {
    if (_renderingFromStore) {
      _renderDirty = true;
      return;
    }
    _renderingFromStore = true;
    let passes = 0;
    try {
      do {
        _renderDirty = false;
        const store = getUnifiedStore();
        if (store) {
          const s = store.getState();
          if (s.arc && s.arc.key) {
            _hadStoreArc = true;
            state.selectedArc = { name: s.arc.name, url: s.arc.gitUrl, webUrl: s.arc.webUrl };
            state.targetMode = s.arc.targetMode || 'assays';
          } else if (_hadStoreArc) {
            _hadStoreArc = false;
            state.selectedArc = null;
          }
          state.lastFallback = s.lastFallback || null;
          if (s.activeSource) state.activeSource = s.activeSource;
          if (s.communityQuota) state.communityQuota = s.communityQuota;
          syncSelectedArcRowHighlight(s.arc?.name || '', s.arc?.gitUrl || '');
        }
        updateSelectionUI();
        updateArcSelectionUI();
        updateLlmStatusUI();
        updateTableInArcStatuses();
      } while (_renderDirty && ++passes < 5);
    } finally {
      _renderingFromStore = false;
      _renderDirty = false;
    }
  }

  let _storeUnsubscribe = null;
  let _lastSyncTriggerSig = '';

  function bindStoreSubscription() {
    const store = getUnifiedStore();
    if (!store || _storeUnsubscribe) return;
    const initState = store.getState();
    _lastSyncTriggerSig = `${initState.arc?.key || ''}|${initState.arc?.targetPath || ''}|${(initState.selection?.experiments || []).join(',')}|${(initState.selection?.resources || []).join(',')}`;
    _storeUnsubscribe = store.subscribe((nextState) => {
      refreshAll();
      // Dedicated sync-check trigger watching ONLY (arc.key, arc.targetPath, selection),
      // never syncCacheByArc — covers ALL selection/ARC writers with zero retry storms.
      const nextTriggerSig = `${nextState.arc?.key || ''}|${nextState.arc?.targetPath || ''}|${(nextState.selection?.experiments || []).join(',')}|${(nextState.selection?.resources || []).join(',')}`;
      if (nextTriggerSig !== _lastSyncTriggerSig) {
        _lastSyncTriggerSig = nextTriggerSig;
        const totalSelected = (nextState.selection?.experiments?.length || 0) + (nextState.selection?.resources?.length || 0);
        const hasTableRows = typeof document !== 'undefined' && Boolean(document.querySelector('#elabTable tr.elab-entry-row'));
        if (nextState.arc?.key && (totalSelected > 0 || hasTableRows) && typeof window.scheduleArcSyncCheck === 'function') {
          const arcCache = typeof nextState.getArcSyncCache === 'function' ? nextState.getArcSyncCache(nextState.arc.key) : null;
          window.scheduleArcSyncCheck({
            checkFreshness: true,
            ...(arcCache && arcCache.status === 'error' ? { force: true } : {})
          });
        }
      }
    });
  }

  let _initialized = false;

  function init() {
    if (typeof document === 'undefined' || _initialized) return;
    _initialized = true;
    const store = getUnifiedStore();
    if (store) {
      const { experiments, resources } = getSelectedIds();
      if (experiments.length > 0 || resources.length > 0) {
        store.getState().setSelection({ experiments, resources });
      }
    }
    bindEvents();
    bindDomainEvents();
    bindStoreSubscription();
    enhanceArcTableRows();
    updateConnectionBar();
    refreshAll();
    // Defer wrapping core globals until after elab2arc-core20260504.js executes
    setTimeout(wrapCoreGlobals, 0);
  }

  bindStoreSubscription();

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  if (typeof window !== 'undefined') {
    window.startUnifiedConversion = startUnifiedConversion;
  }

  return {
    state,
    refreshAll,
    setActiveSource,
    getEffectiveSelection,
    startUnifiedConversion,
    continueAltSourceToArcTab,
    updateConnectionBar,
    applyTypeFilter,
    updateTableInArcStatuses,
    renderFilePreview,
    updateSelectionUI,
    clearSelection,
    enhanceArcTableRows,
    syncSelectedArcRowHighlight,
    selectArcFromRow,
    deselectArc,
    updateArcSelectionUI,
    setTargetQuickMode,
    updateLlmStatusUI,
    handleModelFallbackEvent,
    updateAlreadyConvertedUI,
    updateStartConversionState,
    showPostConversionSummary,
    openReadmePreviewModal,
    renderReadmePreviewFiles,
    confirmPushReadmes
  };
});
