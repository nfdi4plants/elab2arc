// Lightweight vanilla Agentic Activity Timeline + Live ISA Table Preview + Interrupt/Steer UI.
// Reuses elab2ARC's existing `.excel-preview`, `.sheet-tabs`, `.sheet-tab`, and `.excel-table`
// table styling (css/MEMfsGUI0929.css) and Bootstrap 5 components with zero framework overhead.
// All DOM updates use textContent / createElement (never innerHTML with untrusted data).
(function (root) {
  'use strict';

  const MAX_PREVIEW_ROWS = 100;
  const MAX_STREAM_TAIL = 2400;
  const MAX_TIMELINE_NODES = 60;
  const MAX_CHANGE_CARDS = 15;

  const TOOL_META = {
    ontology_search: { icon: '🔍', label: 'SwateDB / OLS4 Ontology Lookup' },
    ols4_search: { icon: '🔍', label: 'SwateDB / OLS4 Ontology Lookup' },
    eln_get_linked_entry: { icon: '🔗', label: 'Linked ELN Entry' },
    isa_validate_draft: { icon: '🧪', label: 'ISA Draft Validation' },
    isa_patch_draft: { icon: '🩹', label: 'ISA Draft Patch' },
    submit_extraction: { icon: '📦', label: 'Submit ISA Extraction' }
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /**
   * Build displayable sheet matrices ({ name, headers, rows, totalRows }) from an
   * agent draft `{ samples, protocols }`. Uses Elab2ArcISA when available so the
   * preview matches the exact generated ISA-Tab spreadsheets; falls back cleanly
   * to a direct matrix builder if ARCtrl/Elab2ArcISA is not loaded.
   */
  function buildSheetMatricesFromDraft(draft) {
    const sheets = [];
    if (!draft || typeof draft !== 'object') return sheets;

    const isa = root && root.Elab2ArcISA;
    const arctrl = root && root.arctrl;
    if (isa && arctrl && typeof isa.createSampleTable === 'function' && typeof isa.createProcessTable === 'function') {
      try {
        const tables = [];
        const rawSamples = Array.isArray(draft.samples) ? draft.samples : [];
        if (rawSamples.length > 0) {
          // Only materialize up to MAX_PREVIEW_ROWS into ARCtrl for live preview; keep exact totalRows
          const st = isa.createSampleTable(rawSamples.slice(0, MAX_PREVIEW_ROWS));
          if (st) tables.push({ table: st, totalRows: rawSamples.length });
        }
        const resolvedInputs = typeof isa.resolveProtocolInputs === 'function'
          ? isa.resolveProtocolInputs(draft)
          : [];
        const safeStr = (val) => {
          if (val === null || val === undefined) return '';
          if (typeof val === 'object') {
            return Array.isArray(val) ? val.map(safeStr).join(', ') : JSON.stringify(val);
          }
          return String(val);
        };
        const usedNames = new Set(tables.map(item => String(item.table.Name || '').toLowerCase()));
        const upstreamOutputs = new Set();
        (draft.protocols || []).forEach((proto, idx) => {
          const fullInputs = resolvedInputs[idx] || proto?.inputs || [];
          const fullOutputs = Array.isArray(proto?.outputs) ? proto.outputs : [];
          const fullDataFiles = Array.isArray(proto?.dataFiles) ? proto.dataFiles : null;
          const totalProtoRows = Math.max(fullInputs.length, fullOutputs.length, fullDataFiles ? fullDataFiles.length : 0, 1);
          const sliceColList = (arr) => Array.isArray(arr)
            ? arr.map(item => (item && Array.isArray(item.value) && item.value.length === totalProtoRows
                ? { ...item, value: item.value.slice(0, MAX_PREVIEW_ROWS) }
                : item))
            : arr;
          const pCopy = {
            ...proto,
            inputs: fullInputs.slice(0, MAX_PREVIEW_ROWS),
            outputs: fullOutputs.slice(0, MAX_PREVIEW_ROWS),
            ...(fullDataFiles ? { dataFiles: fullDataFiles.slice(0, MAX_PREVIEW_ROWS) } : {}),
            parameters: sliceColList(proto?.parameters),
            factors: sliceColList(proto?.factors)
          };
          const tableName = typeof isa.uniqueTableName === 'function'
            ? isa.uniqueTableName(proto?.name, idx + 1, usedNames)
            : (String(proto?.name || '').trim().slice(0, 31) || `process nr. ${idx + 1}`);
          const pt = isa.createProcessTable(pCopy, idx + 1, null, null, upstreamOutputs, tableName);
          if (pt) {
            usedNames.add(String(pt.Name || '').toLowerCase());
            tables.push({ table: pt, totalRows: totalProtoRows });
          }
          fullOutputs.forEach(o => {
            const s = safeStr(o).trim();
            if (s) upstreamOutputs.add(s);
          });
        });

        for (const { table: t, totalRows: exactTotalRows } of tables) {
          const headers = [];
          const colValues = [];
          for (const col of t.Columns) {
            headers.push(col.Header.toString());
            const vals = [];
            for (const c of col.Cells) {
              if (c.isUnitized) {
                const v = String(c.AsUnitized?.[0] ?? '').trim();
                const u = String(c.AsUnitized?.[1]?.NameText ?? '').trim();
                vals.push(u ? `${v} ${u}` : v);
              } else if (c.isTerm) {
                const name = String(c.AsTerm?.NameText ?? '').trim();
                const acc = String(c.AsTerm?.TermAccessionNumber ?? '').trim();
                vals.push(acc ? `${name} [${acc}]` : name);
              } else if (c.isFreeText) {
                vals.push(String(c.AsFreeText ?? '').trim());
              } else {
                vals.push('');
              }
            }
            colValues.push(vals);
          }
          const totalRows = Math.max(exactTotalRows || 0, t.RowCount || 0);
          const rowLimit = Math.min(t.RowCount || 0, MAX_PREVIEW_ROWS);
          const rows = [];
          for (let r = 0; r < rowLimit; r++) {
            rows.push(colValues.map(cv => (r < cv.length ? cv[r] : '')));
          }
          sheets.push({ name: t.Name, headers, rows, totalRows });
        }
        if (sheets.length > 0) return sheets;
      } catch (_) {
        // Fall through to pure-JS fallback below
      }
    }

    // Pure-JS fallback matrix builder (also used in lightweight DOM unit tests)
    if (Array.isArray(draft.samples) && draft.samples.length > 0) {
      const charCats = [];
      const seenCats = new Set();
      for (const s of draft.samples) {
        for (const c of (s?.characteristics || [])) {
          const cat = String(c?.category || '').trim();
          if (cat && !seenCats.has(cat.toLowerCase())) {
            seenCats.add(cat.toLowerCase());
            charCats.push(cat);
          }
        }
      }
      const headers = ['Source Name', ...charCats.map(c => `Characteristic [${c}]`)];
      const totalRows = draft.samples.length;
      const rows = draft.samples.slice(0, MAX_PREVIEW_ROWS).map((s) => {
        const map = new Map();
        for (const c of (s?.characteristics || [])) {
          const cat = String(c?.category || '').trim().toLowerCase();
          if (!cat) continue;
          const v = String(c?.value ?? '').trim();
          const u = String(c?.unit ?? '').trim();
          const acc = String(c?.termAccession ?? '').trim();
          const label = u ? `${v} ${u}` : (acc ? `${v} [${acc}]` : v);
          map.set(cat, label);
        }
        return [String(s?.name || ''), ...charCats.map(c => map.get(c.toLowerCase()) || '')];
      });
      sheets.push({ name: 'Sample Table', headers, rows, totalRows });
    }

    let prevOutputs = (draft.samples || []).map(s => String(s?.name || '')).filter(Boolean);
    (draft.protocols || []).forEach((p, idx) => {
      const inputs = (Array.isArray(p?.inputs) && p.inputs.length > 0) ? p.inputs : (prevOutputs.length ? prevOutputs : ['']);
      const outputs = (Array.isArray(p?.outputs) && p.outputs.length > 0) ? p.outputs : inputs.map(() => '');
      const params = Array.isArray(p?.parameters) ? p.parameters : [];
      const factors = Array.isArray(p?.factors) ? p.factors : [];
      const headers = [
        'Input [Sample Name]',
        ...params.map(pm => `Parameter [${pm?.name || 'Param'}]`),
        ...factors.map(fc => `Factor [${fc?.name || 'Factor'}]`),
        'Output [Sample Name]'
      ];
      const totalRows = Math.max(inputs.length, outputs.length, 1);
      const rowLimit = Math.min(totalRows, MAX_PREVIEW_ROWS);
      const rows = [];
      const cellOf = (item, r) => {
        const rawVal = Array.isArray(item?.value) ? (item.value[r] ?? item.value[0] ?? '') : (item?.value ?? '');
        const u = String(item?.unit || '').trim();
        const v = String(rawVal).trim();
        return u && v ? `${v} ${u}` : v;
      };
      for (let r = 0; r < rowLimit; r++) {
        rows.push([
          String(inputs[r] ?? inputs[0] ?? ''),
          ...params.map(pm => cellOf(pm, r)),
          ...factors.map(fc => cellOf(fc, r)),
          String(outputs[r] ?? '')
        ]);
      }
      if (Array.isArray(p?.outputs) && p.outputs.length > 0) prevOutputs = p.outputs;
      sheets.push({ name: String(p?.name || `Step ${idx + 1}`), headers, rows, totalRows });
    });

    return sheets;
  }

  /**
   * Render all extracted ISA sheets into `container` using elab2ARC's existing
   * `.excel-preview` + `.sheet-tabs` + `.sheet-tab` + `table.table.table-bordered.excel-table` UI.
   */
  function renderDraftTables(container, draft, state = {}) {
    if (!container) return;
    const sheets = buildSheetMatricesFromDraft(draft);
    if (sheets.length === 0) {
      container.replaceChildren();
      return;
    }

    let activeIdx = typeof state.activeSheetIndex === 'number' ? state.activeSheetIndex : 0;
    if (activeIdx < 0 || activeIdx >= sheets.length) activeIdx = 0;

    const preview = el('div', 'excel-preview border rounded p-2 bg-white mt-2');

    // Summary header bar
    const totalRowsAll = sheets.reduce((acc, s) => acc + s.totalRows, 0);
    const bar = el('div', 'd-flex justify-content-between align-items-center mb-2 small text-muted');
    const left = el('span', 'fw-semibold text-dark', `Live ISA Table Preview (${sheets.length} sheet${sheets.length === 1 ? '' : 's'}, ${totalRowsAll} row${totalRowsAll === 1 ? '' : 's'})`);
    const right = el('span', '', '');
    bar.append(left, right);
    preview.appendChild(bar);

    // Sheet tabs (same `.sheet-tabs` / `.sheet-tab` classes as MEMfsGUI1006.js)
    const tabsWrap = el('div', 'sheet-tabs mb-2');
    const sheetContainer = el('div', 'excel-sheet-container');
    sheetContainer.style.maxHeight = '320px';
    sheetContainer.style.overflow = 'auto';

    const renderActiveSheet = () => {
      const sheet = sheets[activeIdx];
      right.textContent = sheet.totalRows > sheet.rows.length
        ? `Showing first ${sheet.rows.length} of ${sheet.totalRows} rows`
        : `${sheet.totalRows} row${sheet.totalRows === 1 ? '' : 's'} × ${sheet.headers.length} col${sheet.headers.length === 1 ? '' : 's'}`;

      const sheetDiv = el('div', 'excel-sheet');
      const table = el('table', 'table table-bordered table-sm excel-table mb-0');
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      const numTh = el('th', '', '#');
      numTh.style.width = '38px';
      headRow.appendChild(numTh);
      for (const h of sheet.headers) {
        const th = el('th', '', h);
        th.style.minWidth = '110px';
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      sheet.rows.forEach((rowVals, rIdx) => {
        const tr = document.createElement('tr');
        tr.appendChild(el('td', 'row-header text-muted', String(rIdx + 1)));
        for (const val of rowVals) {
          tr.appendChild(el('td', '', val));
        }
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      sheetDiv.appendChild(table);
      sheetContainer.replaceChildren(sheetDiv);

      Array.from(tabsWrap.children).forEach((btn, i) => {
        btn.classList.toggle('active', i === activeIdx);
      });
    };

    sheets.forEach((sheet, idx) => {
      const btn = el('button', `sheet-tab${idx === activeIdx ? ' active' : ''}`, `${sheet.name} (${sheet.totalRows})`);
      btn.type = 'button';
      btn.dataset.sheetIndex = String(idx);
      btn.addEventListener('click', () => {
        activeIdx = idx;
        state.activeSheetIndex = idx;
        renderActiveSheet();
      });
      tabsWrap.appendChild(btn);
    });

    preview.append(tabsWrap, sheetContainer);
    renderActiveSheet();
    container.replaceChildren(preview);
  }

  /**
   * Create a controller bound to `#agentActivityPanel` inside `#statusModal`.
   * Exposes `attachRun({ steering, title })`, `handleEvent(ev)`, and `reset()`.
   */
  function createAgentPanelController(panelRoot) {
    let activeSteering = null;
    let activeOnStopLlm = null;
    let isPausedBetweenTurns = false;
    let runStartTs = 0;
    let streamBuffer = '';
    let streamDirty = false;
    let streamLastFlushAt = 0;
    let streamTimerId = null;
    let streamRafId = null;
    let isRunning = false;
    let totalChangesRecorded = 0;
    const STREAM_FLUSH_INTERVAL_MS = 80;
    const toolNodes = new Map();
    const tableState = { activeSheetIndex: 0 };

    const q = (id) => (panelRoot && panelRoot.querySelector(`#${id}`))
      || ((panelRoot?.ownerDocument || document).getElementById(id));

    function ensureStreamExpanded() {
      const details = q('agentLiveStreamDetails');
      if (details) details.open = true;
    }

    function hideTooltip(node) {
      if (!node || !root?.bootstrap?.Tooltip) return;
      try {
        const inst = root.bootstrap.Tooltip.getInstance(node);
        if (inst) inst.hide();
      } catch (_) {}
    }

    function initControlTooltips() {
      if (!root?.bootstrap?.Tooltip) return;
      ['agentSteerQueueBtn', 'agentSteerInterruptBtn', 'agentStopBtn'].forEach((id) => {
        const btn = q(id);
        if (!btn) return;
        try {
          root.bootstrap.Tooltip.getOrCreateInstance(btn, {
            trigger: 'hover focus',
            placement: 'top',
            container: '#statusModal'
          });
        } catch (_) {}
      });
    }

    function setInterruptBtnLabel(paused) {
      const intBtn = q('agentSteerInterruptBtn');
      if (!intBtn) return;
      intBtn.textContent = paused ? '▶ Resume' : '⚡ Interrupt & Redirect';
    }

    function setControlsEnabled(running) {
      isRunning = running;
      const canSteer = Boolean(running && activeSteering);
      const input = q('agentSteerInput');
      const queueBtn = q('agentSteerQueueBtn');
      const intBtn = q('agentSteerInterruptBtn');
      const stopBtn = q('agentStopBtn');
      if (!running) {
        isPausedBetweenTurns = false;
        setInterruptBtnLabel(false);
        hideTooltip(queueBtn);
        hideTooltip(intBtn);
        hideTooltip(stopBtn);
      }
      if (input) input.disabled = !canSteer;
      if (queueBtn) queueBtn.disabled = !canSteer;
      if (intBtn) intBtn.disabled = !canSteer;
      if (stopBtn) stopBtn.disabled = !running;
    }

    function setStatusBadge(text, variant) {
      const badge = q('agentRunStatusBadge');
      if (!badge) return;
      badge.className = `badge bg-${variant || 'secondary'}`;
      badge.textContent = text;
    }

    function appendTimelineItem(node) {
      const feed = q('agentTimelineFeed');
      if (!feed) return;
      feed.appendChild(node);
      while (feed.children && feed.children.length > MAX_TIMELINE_NODES) {
        feed.removeChild(feed.firstElementChild || feed.firstChild);
      }
      feed.scrollTop = feed.scrollHeight;
    }

    function flushStreamBox() {
      if (streamTimerId) { clearTimeout(streamTimerId); streamTimerId = null; }
      if (streamRafId && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(streamRafId); } catch (_) {}
        streamRafId = null;
      }
      streamDirty = false;
      streamLastFlushAt = Date.now();
      const pre = q('agentLiveStreamPre');
      if (!pre) return;
      const tail = streamBuffer.length > MAX_STREAM_TAIL
        ? `…${streamBuffer.slice(-MAX_STREAM_TAIL)}`
        : streamBuffer;
      pre.textContent = tail;
      pre.scrollTop = pre.scrollHeight;
    }

    function updateStreamBox(immediate = false) {
      if (immediate) {
        flushStreamBox();
        return;
      }
      streamDirty = true;
      const now = Date.now();
      if (!streamTimerId && !streamRafId && (now - streamLastFlushAt >= STREAM_FLUSH_INTERVAL_MS)) {
        flushStreamBox();
        return;
      }
      if (!streamTimerId && !streamRafId) {
        const waitMs = Math.max(16, STREAM_FLUSH_INTERVAL_MS - (now - streamLastFlushAt));
        streamTimerId = setTimeout(() => {
          streamTimerId = null;
          if (typeof requestAnimationFrame === 'function' && (typeof document === 'undefined' || !document.hidden)) {
            streamRafId = requestAnimationFrame(() => {
              streamRafId = null;
              if (streamDirty) flushStreamBox();
            });
          } else if (streamDirty) {
            flushStreamBox();
          }
        }, waitMs);
      }
    }

    function bindControlListeners() {
      if (!panelRoot || panelRoot.dataset.agentUiBound === '1') return;
      panelRoot.dataset.agentUiBound = '1';

      const input = q('agentSteerInput');
      const queueBtn = q('agentSteerQueueBtn');
      const intBtn = q('agentSteerInterruptBtn');
      const stopBtn = q('agentStopBtn');
      initControlTooltips();

      const submitSteer = (interruptNow) => {
        if (!activeSteering || !isRunning || !input) return;
        const text = input.value.trim();
        if (!text) {
          if (!interruptNow) return;
          hideTooltip(intBtn);
          if (isPausedBetweenTurns && typeof activeSteering.resume === 'function') {
            isPausedBetweenTurns = false;
            setInterruptBtnLabel(false);
            activeSteering.resume();
            setStatusBadge('Resuming…', 'primary');
            return;
          }
          if (typeof activeSteering.pauseBetweenTurns === 'function') {
            activeSteering.pauseBetweenTurns();
            setStatusBadge('⏸ Pausing after current turn…', 'warning text-dark');
            const note = el('div', 'alert alert-warning py-1 px-2 mb-1 small');
            note.textContent = '⏸ Pause requested — LLM will pause after this turn so you can add instructions.';
            appendTimelineItem(note);
            if (typeof input.focus === 'function') input.focus();
          }
          return;
        }
        input.value = '';
        hideTooltip(interruptNow ? intBtn : queueBtn);
        if (isPausedBetweenTurns && typeof activeSteering.resume === 'function') {
          isPausedBetweenTurns = false;
          setInterruptBtnLabel(false);
          activeSteering.resume(text);
          setStatusBadge('Resuming with instruction…', 'primary');
          const bubble = el('div', 'alert alert-primary py-1 px-2 mb-1 small d-flex justify-content-between align-items-center');
          bubble.appendChild(el('span', '', `💬 Resuming with instruction: ${text}`));
          bubble.appendChild(el('span', 'badge bg-primary ms-2', 'Applied'));
          appendTimelineItem(bubble);
          return;
        }
        if (interruptNow) {
          activeSteering.interruptAndSteer(text);
          setStatusBadge('Interrupting…', 'warning text-dark');
        } else {
          activeSteering.queueInstruction(text);
          const bubble = el('div', 'alert alert-primary py-1 px-2 mb-1 small d-flex justify-content-between align-items-center');
          bubble.appendChild(el('span', '', `💬 Queued for next turn: ${text}`));
          bubble.appendChild(el('span', 'badge bg-primary ms-2', 'Queued'));
          appendTimelineItem(bubble);
        }
      };

      if (queueBtn) queueBtn.addEventListener('click', () => submitSteer(false));
      if (intBtn) intBtn.addEventListener('click', () => submitSteer(true));
      if (stopBtn) {
        stopBtn.addEventListener('click', () => {
          if (!isRunning) return;
          hideTooltip(stopBtn);
          isPausedBetweenTurns = false;
          setInterruptBtnLabel(false);
          if (activeSteering && typeof activeSteering.stop === 'function') activeSteering.stop();
          if (typeof activeOnStopLlm === 'function') {
            try { activeOnStopLlm(); } catch (_) {}
          }
          setStatusBadge('⏹ Stopping LLM → updating ARC…', 'warning text-dark');
        });
      }
      if (input) {
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submitSteer(Boolean(e.metaKey || e.ctrlKey));
          }
        });
      }
    }

    bindControlListeners();

    return {
      reset() {
        toolNodes.clear();
        streamBuffer = '';
        tableState.activeSheetIndex = 0;
        const feed = q('agentTimelineFeed');
        if (feed) feed.replaceChildren();
        const tables = q('agentDraftTablesContainer');
        if (tables) tables.replaceChildren();
        updateStreamBox(true);
        setControlsEnabled(false);
        setStatusBadge('Idle', 'secondary');
      },

      clearChanges() {
        totalChangesRecorded = 0;
        const container = q('agentChangesContainer');
        if (container) container.replaceChildren();
        const badge = q('agentChangesCountBadge');
        if (badge) badge.textContent = '0';
        const details = q('agentChangesDetails');
        if (details) {
          details.classList.add('d-none');
          details.open = false;
        }
      },

      recordEntryChanges({ title = '', entryLabel = '', fileUrl = '', diffHtml = '' } = {}) {
        const container = q('agentChangesContainer');
        if (!container || (!diffHtml && !fileUrl)) return;
        totalChangesRecorded += 1;

        const card = el('div', 'border rounded p-2 mb-2 bg-white text-start small');
        const head = el('div', 'd-flex flex-wrap justify-content-between align-items-center gap-1');
        const label = [entryLabel, title].filter(Boolean).join(' · ') || 'Converted entry';
        head.appendChild(el('span', 'fw-semibold text-truncate', label));
        if (fileUrl && /^https?:\/\//i.test(fileUrl)) {
          const link = el('a', 'small text-decoration-none flex-shrink-0', 'Open in ARC ↗');
          link.href = fileUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          head.appendChild(link);
        }
        card.appendChild(head);

        if (diffHtml) {
          const slot = el('div', 'entry-diff-slot');
          slot.innerHTML = diffHtml;
          card.appendChild(slot);
        }

        container.appendChild(card);
        while (container.children && container.children.length > MAX_CHANGE_CARDS) {
          container.removeChild(container.firstElementChild || container.firstChild);
        }

        const badge = q('agentChangesCountBadge');
        if (badge) {
          badge.textContent = totalChangesRecorded > MAX_CHANGE_CARDS
            ? `${MAX_CHANGE_CARDS} latest of ${totalChangesRecorded}`
            : String(totalChangesRecorded);
        }
        const details = q('agentChangesDetails');
        if (details) details.classList.remove('d-none');
      },

      attachRun({ steering, onStopLlm } = {}) {
        bindControlListeners();
        this.reset();
        activeSteering = steering || null;
        activeOnStopLlm = typeof onStopLlm === 'function' ? onStopLlm : null;
        isPausedBetweenTurns = false;
        setInterruptBtnLabel(false);
        ensureStreamExpanded();
        runStartTs = Date.now();
        setControlsEnabled(true);
        setStatusBadge('Starting…', 'primary');
      },

      handleEvent(ev) {
        if (!ev || !ev.type) return;

        if (ev.type === 'run_start') {
          runStartTs = ev.ts || Date.now();
          isPausedBetweenTurns = false;
          setInterruptBtnLabel(false);
          ensureStreamExpanded();
          const titleEl = q('agentRunTitle');
          if (titleEl) {
            const modelPart = ev.model ? ` · ${ev.model}` : '';
            titleEl.textContent = `${ev.title || ev.assayId || 'Protocol'}${modelPart}`;
          }
          if (ev.mode === 'oneshot') {
            setStatusBadge('Running · Fast (one-shot)', 'primary');
          } else {
            setStatusBadge(`Running · Turn 1/${ev.maxTurns || 8}`, 'primary');
          }
          return;
        }

        if (ev.type === 'run_paused') {
          if (streamDirty) flushStreamBox();
          isPausedBetweenTurns = true;
          setInterruptBtnLabel(true);
          setStatusBadge('⏸ Paused · add instructions & Resume', 'warning text-dark');
          const notice = el('div', 'alert alert-warning py-1 px-2 mb-1 small');
          notice.textContent = '⏸ Paused between turns — type instructions below and click Send / Resume, or click Stop LLM to update ARC now.';
          appendTimelineItem(notice);
          const input = q('agentSteerInput');
          if (input && typeof input.focus === 'function') input.focus();
          return;
        }

        if (ev.type === 'turn_start') {
          isPausedBetweenTurns = false;
          setInterruptBtnLabel(false);
          streamBuffer = '';
          updateStreamBox(true);
          setStatusBadge(`Running · Turn ${ev.turn}/${ev.maxTurns}`, 'primary');
          const divider = el('div', 'd-flex align-items-center gap-2 my-1 small text-muted');
          divider.appendChild(el('span', 'badge bg-light text-dark border', `Turn ${ev.turn}/${ev.maxTurns}`));
          const sec = Math.max(0, Math.round(((ev.ts || Date.now()) - runStartTs) / 1000));
          divider.appendChild(el('span', '', `${sec}s elapsed`));
          appendTimelineItem(divider);
          return;
        }

        if (ev.type === 'stream_delta') {
          if (ev.delta) {
            streamBuffer += ev.delta;
            // Cap in-memory rolling buffer so 100k+ token streams never bloat RAM
            if (streamBuffer.length > MAX_STREAM_TAIL * 2) {
              streamBuffer = streamBuffer.slice(-MAX_STREAM_TAIL);
            }
            updateStreamBox(false);
          }
          return;
        }

        if (ev.type === 'user_steer') {
          if (streamDirty) flushStreamBox();
          const card = el('div', `alert ${ev.interrupted ? 'alert-warning' : 'alert-info'} py-1 px-2 mb-1 small`);
          const prefix = ev.interrupted ? '⚡ Interrupted & steered: ' : '💬 Applied user instruction: ';
          card.textContent = `${prefix}${ev.instruction || ''}`;
          appendTimelineItem(card);
          return;
        }

        if (ev.type === 'tool_start') {
          if (streamDirty) flushStreamBox();
          const meta = TOOL_META[ev.name] || { icon: '🔧', label: ev.name };
          const card = el('div', 'border rounded px-2 py-1 mb-1 bg-white small');
          const top = el('div', 'd-flex justify-content-between align-items-center');
          const left = el('span', 'fw-semibold', `${meta.icon} ${meta.label}${ev.argsPreview ? ` · ${ev.argsPreview}` : ''}`);
          const statusBadge = el('span', 'badge bg-info text-dark', 'Running…');
          top.append(left, statusBadge);
          const detail = el('div', 'text-muted mt-1 d-none');
          card.append(top, detail);
          toolNodes.set(ev.id || `${ev.turn}:${ev.name}`, { card, statusBadge, detail });
          appendTimelineItem(card);
          return;
        }

        if (ev.type === 'tool_end') {
          const key = ev.id || `${ev.turn}:${ev.name}`;
          const ref = toolNodes.get(key);
          const hasWarn = Array.isArray(ev.warnings) && ev.warnings.length > 0;
          if (ref) {
            ref.statusBadge.className = `badge bg-${!ev.ok ? 'danger' : (hasWarn ? 'warning text-dark' : 'success')}`;
            ref.statusBadge.textContent = !ev.ok ? 'Error' : (hasWarn ? `${ev.warnings.length} warn` : 'Done');
            const summaryLines = [];
            if (ev.summary) summaryLines.push(ev.summary);
            if (Array.isArray(ev.errors) && ev.errors.length) {
              summaryLines.push(...ev.errors.slice(0, 3).map(e => `✗ ${e.message || e}`));
            }
            if (hasWarn) {
              summaryLines.push(...ev.warnings.slice(0, 4).map(w => `⚠ ${w.code || ''}: ${w.message || w}`));
            }
            if (summaryLines.length) {
              ref.detail.classList.remove('d-none');
              ref.detail.replaceChildren(...summaryLines.map(line => el('div', '', line)));
            }
          }
          if (ev.draft) {
            const tablesEl = q('agentDraftTablesContainer');
            renderDraftTables(tablesEl, ev.draft, tableState);
          }
          return;
        }

        if (ev.type === 'run_end') {
          if (streamDirty) flushStreamBox();
          activeOnStopLlm = null;
          setControlsEnabled(false);
          const sec = Math.max(0, Math.round(((ev.ts || Date.now()) - runStartTs) / 1000));
          if (ev.aborted) {
            const isBatchAbort = Boolean(ev.batchAborted);
            setStatusBadge(isBatchAbort ? `⏹ Stopped (${sec}s)` : `⏹ Stopped · updating ARC (${sec}s)`, 'warning text-dark');
            const notice = el('div', 'alert alert-warning py-2 px-2 mb-1 small');
            notice.appendChild(el('div', 'fw-semibold', isBatchAbort ? `⏹ Conversion stopped immediately (${sec}s)` : `⏹ LLM extraction stopped (${sec}s)`));
            notice.appendChild(el(
              'div',
              'text-muted',
              isBatchAbort
                ? 'Your selected entries and target ARC are preserved. Click "Restart Current Batch" or "Start Conversion" to resume.'
                : (ev.draft
                  ? 'Proceeding directly to update ARC / DataHub using the latest extracted draft.'
                  : 'Skipping remaining LLM progress and proceeding directly to update ARC / DataHub.')
            ));
            appendTimelineItem(notice);
          } else if (ev.ok) {
            setStatusBadge(`Completed · ${ev.turns || 1} turns (${sec}s)`, 'success');
          } else if (ev.mode === 'oneshot_fallback' && !ev.failed) {
            setStatusBadge(`Fallback · ${ev.fallbackReason || 'one-shot'} (${sec}s)`, 'warning text-dark');
          } else {
            const failDetail = String(ev.error || ev.fallbackReason || 'Model returned empty or unparseable JSON');
            setStatusBadge(`✗ LLM Failed (${sec}s)`, 'danger');
            const notice = el('div', 'alert alert-danger py-2 px-2 mb-1 small');
            notice.appendChild(el('div', 'fw-semibold', `✗ LLM extraction failed (${sec}s)`));
            notice.appendChild(el('div', '', failDetail));
            notice.appendChild(el('div', 'text-muted mt-1', 'Entry will use default structure unless retried. Click "↻ Retry LLM" in the header above to run AI extraction again.'));
            appendTimelineItem(notice);
          }
          if (ev.draft) {
            const tablesEl = q('agentDraftTablesContainer');
            renderDraftTables(tablesEl, ev.draft, tableState);
          }
        }
      }
    };
  }

  const api = {
    MAX_TIMELINE_NODES,
    MAX_CHANGE_CARDS,
    buildSheetMatricesFromDraft,
    renderDraftTables,
    createAgentPanelController
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcAgentUI = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
