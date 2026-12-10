// Lightweight vanilla Agentic Activity Timeline + Live ISA Table Preview + Interactive Workspace UI.
// Supports multi-entry session switching, interactive select-and-quote (cells, rows, stream, prompt),
// live interrupt/steer, post-conversion iterative refinement, and persisted learned user instructions.
// Reuses elab2ARC's existing `.excel-preview`, `.sheet-tabs`, `.sheet-tab`, and `.excel-table`
// table styling (css/MEMfsGUI0929.css) and Bootstrap 5 components with zero framework overhead.
// All DOM updates use textContent / createElement (never innerHTML with untrusted data).
(function (root) {
  'use strict';

  const MAX_PREVIEW_ROWS = 100;
  const MAX_STREAM_TAIL = 2400;
  const MAX_TIMELINE_NODES = 60;
  const MAX_CHANGE_CARDS = 15;
  const MAX_QUOTES = 8;
  const MAX_QUOTE_TEXT_LEN = 280;
  const MAX_PROMPT_PREVIEW_CHARS = 4000;
  const FALLBACK_MAX_SESSIONS = 25;
  const FALLBACK_MAX_STREAM_CHARS = 12000;
  const FALLBACK_MAX_LEARNED = 40;

  const DEFAULT_STEER_PLACEHOLDER = "Add instructions or corrections (e.g. 'Split Washing into 2 steps, keep CCCP as a Factor')...";
  const REFINE_STEER_PLACEHOLDER = 'Refine this conversion or comment on quoted table cells/stream (updates ARC & DataHub)...';
  const VIEWING_OTHER_RUNNING_PLACEHOLDER = 'Switch back to the running entry to send live steering instructions...';

  const TOOL_META = {
    ontology_search: { icon: '🔍', label: 'SwateDB / OLS4 Ontology Lookup' },
    ols4_search: { icon: '🔍', label: 'SwateDB / OLS4 Ontology Lookup' },
    eln_get_linked_entry: { icon: '🔗', label: 'Linked ELN Entry' },
    isa_validate_draft: { icon: '🧪', label: 'ISA Draft Validation' },
    isa_patch_draft: { icon: '🩹', label: 'ISA Draft Patch' },
    submit_extraction: { icon: '📦', label: 'Submit ISA Extraction' }
  };

  function resolveDoc(ownerDoc) {
    return ownerDoc || (typeof document !== 'undefined' ? document : null);
  }

  function el(tag, className, text, ownerDoc) {
    const doc = resolveDoc(ownerDoc);
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function truncateStr(val, maxLen) {
    const s = String(val ?? '').replace(/\s+/g, ' ').trim();
    if (s.length <= maxLen) return s;
    return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
  }

  function normalizeQuote(quote) {
    if (!quote || typeof quote !== 'object') return null;
    const kind = ['cell', 'row', 'column', 'stream', 'prompt'].includes(quote.kind) ? quote.kind : 'stream';
    if (kind === 'cell') {
      return {
        kind: 'cell',
        sheet: truncateStr(quote.sheet || 'Sheet', 80),
        row: Number(quote.row) || 1,
        col: truncateStr(quote.col || 'Column', 80),
        value: truncateStr(quote.value ?? '', MAX_QUOTE_TEXT_LEN)
      };
    }
    if (kind === 'row') {
      return {
        kind: 'row',
        sheet: truncateStr(quote.sheet || 'Sheet', 80),
        row: Number(quote.row) || 1,
        text: truncateStr(quote.text ?? '', MAX_QUOTE_TEXT_LEN)
      };
    }
    if (kind === 'column') {
      return {
        kind: 'column',
        sheet: truncateStr(quote.sheet || 'Sheet', 80),
        col: truncateStr(quote.col || 'Column', 80),
        text: truncateStr(quote.text ?? '', MAX_QUOTE_TEXT_LEN)
      };
    }
    const text = truncateStr(quote.text ?? quote.value ?? '', MAX_QUOTE_TEXT_LEN);
    if (!text) return null;
    return { kind, text };
  }

  function quoteIdentityKey(q) {
    if (!q) return '';
    if (q.kind === 'cell') return `cell|${q.sheet}|${q.row}|${q.col}|${q.value}`;
    if (q.kind === 'row') return `row|${q.sheet}|${q.row}|${q.text}`;
    if (q.kind === 'column') return `column|${q.sheet}|${q.col}`;
    return `${q.kind}|${q.text}`;
  }

  function formatSingleQuoteLine(q) {
    if (!q) return '';
    if (q.kind === 'cell') {
      return `Table cell [${q.sheet} · Row ${q.row} · ${q.col}]: ${q.value || '(empty)'}`;
    }
    if (q.kind === 'row') {
      return `Table row [${q.sheet} · Row ${q.row}]: ${q.text || '(empty)'}`;
    }
    if (q.kind === 'column') {
      return `Table column [${q.sheet} · Col "${q.col}"]${q.text ? `: ${q.text}` : ''}`;
    }
    if (q.kind === 'prompt') {
      return `Source prompt excerpt: "${q.text}"`;
    }
    return `Stream excerpt: "${q.text}"`;
  }

  function formatQuoteChipLabel(q) {
    if (!q) return '';
    if (q.kind === 'cell') {
      const valPreview = q.value ? truncateStr(q.value, 36) : '(empty)';
      return `📋 ${q.sheet} R${q.row}·${q.col}: ${valPreview}`;
    }
    if (q.kind === 'row') {
      return `📋 ${q.sheet} Row ${q.row}: ${truncateStr(q.text, 48)}`;
    }
    if (q.kind === 'column') {
      return `📊 ${q.sheet} · Col "${truncateStr(q.col, 40)}"`;
    }
    if (q.kind === 'prompt') {
      return `📄 Prompt: "${truncateStr(q.text, 48)}"`;
    }
    return `💬 Stream: "${truncateStr(q.text, 48)}"`;
  }

  function summarizeQuotes(quotes) {
    if (!Array.isArray(quotes) || quotes.length === 0) return '';
    return quotes.slice(0, MAX_QUOTES).map(formatSingleQuoteLine).filter(Boolean).join(' | ');
  }

  function fallbackFormatQuotedInstruction(instruction, quotes) {
    const cleanInstr = String(instruction || '').trim();
    const list = Array.isArray(quotes)
      ? quotes.map(normalizeQuote).filter(Boolean).slice(0, MAX_QUOTES)
      : [];
    if (list.length === 0) return cleanInstr;
    const refLines = list.map((q) => `- ${formatSingleQuoteLine(q)}`).join('\n');
    return `[Referenced context]\n${refLines}\n\n[User instruction]\n${cleanInstr}`;
  }

  /**
   * Lightweight in-memory fallback store used only when `window.Elab2ArcAgentSessionStore`
   * is not loaded (e.g. isolated unit tests). Implements the exact shared store surface.
   */
  function createLocalFallbackStore() {
    const sessions = new Map();
    const learned = [];
    const subscribers = new Set();
    let activeKey = null;
    let learnedSeq = 0;

    function notify() {
      subscribers.forEach((fn) => {
        try { fn(); } catch (_) {}
      });
    }

    function evictIfNeeded() {
      while (sessions.size > FALLBACK_MAX_SESSIONS) {
        let oldestKey = null;
        let oldestTs = Infinity;
        for (const [k, s] of sessions.entries()) {
          if (s.status === 'running') continue;
          const ts = s.updatedAt || s.startedAt || 0;
          if (ts < oldestTs) {
            oldestTs = ts;
            oldestKey = k;
          }
        }
        if (!oldestKey) break;
        sessions.delete(oldestKey);
      }
    }

    function makeSessionKey({ sourceType = 'elabftw', entryType = 'experiment', entryId = '' } = {}) {
      const src = String(sourceType || 'elabftw').trim().toLowerCase();
      const id = String(entryId || '').trim();
      if (src === 'elabftw') return `elabftw:${String(entryType || 'experiment').trim().toLowerCase()}:${id}`;
      return `${src}:${id}`;
    }

    function upsertSession(key, patch = {}) {
      if (!key) return null;
      const now = Date.now();
      const prev = sessions.get(key) || {
        key,
        sourceType: 'elabftw',
        entryType: 'experiment',
        entryId: '',
        title: '',
        assayId: '',
        status: 'idle',
        model: '',
        mode: '',
        startedAt: now,
        updatedAt: now,
        protocolText: '',
        streamText: '',
        timeline: [],
        draft: null,
        metadata: null,
        diffHtml: '',
        fileUrl: '',
        userMessages: [],
        arcContext: null
      };
      const merged = { ...prev, ...patch, key, updatedAt: patch.updatedAt || now };
      if (Array.isArray(merged.timeline) && merged.timeline.length > MAX_TIMELINE_NODES) {
        merged.timeline = merged.timeline.slice(-MAX_TIMELINE_NODES);
      }
      if (typeof merged.streamText === 'string' && merged.streamText.length > FALLBACK_MAX_STREAM_CHARS) {
        merged.streamText = merged.streamText.slice(-FALLBACK_MAX_STREAM_CHARS);
      }
      sessions.set(key, merged);
      evictIfNeeded();
      notify();
      return merged;
    }

    function appendTimeline(key, item) {
      if (!key || !item) return;
      const s = sessions.get(key) || upsertSession(key, {});
      const next = Array.isArray(s.timeline) ? s.timeline.slice() : [];
      next.push(item);
      if (next.length > MAX_TIMELINE_NODES) next.splice(0, next.length - MAX_TIMELINE_NODES);
      s.timeline = next;
      s.updatedAt = Date.now();
    }

    function appendStream(key, chunk) {
      if (!key || !chunk) return;
      const s = sessions.get(key) || upsertSession(key, {});
      let next = `${s.streamText || ''}${String(chunk)}`;
      if (next.length > FALLBACK_MAX_STREAM_CHARS) next = next.slice(-FALLBACK_MAX_STREAM_CHARS);
      s.streamText = next;
      s.updatedAt = Date.now();
    }

    function recordLearnedInstruction({ instruction = '', quotesSummary = '', entryTitle = '', sourceType = '', phase = '' } = {}) {
      const clean = String(instruction || '').trim();
      if (!clean) return null;
      const norm = clean.toLowerCase();
      const existingIdx = learned.findIndex((item) => item.instruction.toLowerCase() === norm);
      const entry = {
        id: existingIdx >= 0 ? learned[existingIdx].id : `fb_${Date.now()}_${++learnedSeq}`,
        instruction: clean,
        quotesSummary: String(quotesSummary || '').trim(),
        entryTitle: String(entryTitle || '').trim(),
        sourceType: String(sourceType || '').trim(),
        phase: String(phase || '').trim(),
        updatedAt: Date.now()
      };
      if (existingIdx >= 0) learned.splice(existingIdx, 1);
      learned.unshift(entry);
      if (learned.length > FALLBACK_MAX_LEARNED) learned.length = FALLBACK_MAX_LEARNED;
      notify();
      return entry;
    }

    function recordUserMessage(key, { text = '', quotes = [], phase = 'live' } = {}) {
      const clean = String(text || '').trim();
      const s = key ? (sessions.get(key) || upsertSession(key, {})) : null;
      const msg = { text: clean, quotes: Array.isArray(quotes) ? quotes.slice(0, MAX_QUOTES) : [], phase, ts: Date.now() };
      if (s) {
        const msgs = Array.isArray(s.userMessages) ? s.userMessages.slice() : [];
        msgs.push(msg);
        if (msgs.length > 20) msgs.splice(0, msgs.length - 20);
        s.userMessages = msgs;
        s.updatedAt = Date.now();
      }
      if (clean) {
        recordLearnedInstruction({
          instruction: clean,
          quotesSummary: summarizeQuotes(msg.quotes),
          entryTitle: s?.title || '',
          sourceType: s?.sourceType || '',
          phase
        });
      } else {
        notify();
      }
      return msg;
    }

    return {
      makeSessionKey,
      upsertSession,
      appendTimeline,
      appendStream,
      recordUserMessage,
      getSession: (key) => (key ? sessions.get(key) || null : null),
      listSessions: () => Array.from(sessions.values()),
      getActiveKey: () => activeKey,
      setActiveKey: (key) => { activeKey = key || null; notify(); },
      clearSessions: () => { sessions.clear(); activeKey = null; notify(); },
      subscribe: (fn) => {
        if (typeof fn !== 'function') return () => {};
        subscribers.add(fn);
        return () => { subscribers.delete(fn); };
      },
      formatQuotedInstruction: fallbackFormatQuotedInstruction,
      recordLearnedInstruction,
      getLearnedInstructions: () => learned.slice(),
      deleteLearnedInstruction: (id) => {
        const idx = learned.findIndex((item) => item.id === id);
        if (idx >= 0) {
          learned.splice(idx, 1);
          notify();
          return true;
        }
        return false;
      },
      clearLearnedInstructions: () => {
        learned.length = 0;
        notify();
      }
    };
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
        const usedNames = new Set(tables.map((item) => String(item.table.Name || '').toLowerCase()));
        const upstreamOutputs = new Set();
        (draft.protocols || []).forEach((proto, idx) => {
          const fullInputs = resolvedInputs[idx] || proto?.inputs || [];
          const fullOutputs = Array.isArray(proto?.outputs) ? proto.outputs : [];
          const fullDataFiles = Array.isArray(proto?.dataFiles) ? proto.dataFiles : null;
          const totalProtoRows = Math.max(fullInputs.length, fullOutputs.length, fullDataFiles ? fullDataFiles.length : 0, 1);
          const sliceColList = (arr) => Array.isArray(arr)
            ? arr.map((item) => (item && Array.isArray(item.value) && item.value.length === totalProtoRows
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
          fullOutputs.forEach((o) => {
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
            rows.push(colValues.map((cv) => (r < cv.length ? cv[r] : '')));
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
      const headers = ['Source Name', ...charCats.map((c) => `Characteristic [${c}]`)];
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
        return [String(s?.name || ''), ...charCats.map((c) => map.get(c.toLowerCase()) || '')];
      });
      sheets.push({ name: 'Sample Table', headers, rows, totalRows });
    }

    let prevOutputs = (draft.samples || []).map((s) => String(s?.name || '')).filter(Boolean);
    (draft.protocols || []).forEach((p, idx) => {
      const inputs = (Array.isArray(p?.inputs) && p.inputs.length > 0) ? p.inputs : (prevOutputs.length ? prevOutputs : ['']);
      const outputs = (Array.isArray(p?.outputs) && p.outputs.length > 0) ? p.outputs : inputs.map(() => '');
      const params = Array.isArray(p?.parameters) ? p.parameters : [];
      const factors = Array.isArray(p?.factors) ? p.factors : [];
      const headers = [
        'Input [Sample Name]',
        ...params.map((pm) => `Parameter [${pm?.name || 'Param'}]`),
        ...factors.map((fc) => `Factor [${fc?.name || 'Factor'}]`),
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
          ...params.map((pm) => cellOf(pm, r)),
          ...factors.map((fc) => cellOf(fc, r)),
          String(outputs[r] ?? '')
        ]);
      }
      if (Array.isArray(p?.outputs) && p.outputs.length > 0) prevOutputs = p.outputs;
      sheets.push({ name: String(p?.name || `Step ${idx + 1}`), headers, rows, totalRows });
    });

    return sheets;
  }

  function flashQuotedClass(node, className = 'agent-quoted-cell') {
    if (!node || !node.classList) return;
    node.classList.add(className);
    if (node._quoteFlashTimer) clearTimeout(node._quoteFlashTimer);
    const timer = setTimeout(() => {
      node._quoteFlashTimer = null;
      try { node.classList.remove(className); } catch (_) {}
    }, 1200);
    if (timer && typeof timer.unref === 'function') timer.unref();
    node._quoteFlashTimer = timer;
  }

  function buildRowQuoteSummary(sheet, rowVals, rIdx) {
    const pairs = [];
    for (let i = 0; i < sheet.headers.length; i++) {
      const val = String(rowVals[i] ?? '').trim();
      if (!val) continue;
      pairs.push(`${sheet.headers[i]}=${val}`);
      if (pairs.length >= 8) break;
    }
    return `${sheet.name} · Row ${rIdx + 1}: ${pairs.join('; ') || '(empty row)'}`;
  }

  function buildColumnQuoteSummary(sheet, colIdx) {
    const vals = [];
    const seen = new Set();
    for (const row of (Array.isArray(sheet?.rows) ? sheet.rows : [])) {
      const v = String(row?.[colIdx] ?? '').trim();
      if (!v || seen.has(v)) continue;
      seen.add(v);
      vals.push(v);
      if (vals.length >= 4) break;
    }
    return vals.length > 0 ? `values: ${vals.join(', ')}` : '';
  }

  function bindQuotableInteraction(node, handler) {
    node.addEventListener('click', handler);
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handler();
      }
    });
  }

  const ROW_NUM_COL_WIDTH = 44;
  const MIN_COL_WIDTH = 72;
  const MAX_COL_WIDTH = 640;
  const DEFAULT_MIN_COL_WIDTH = 128;
  const DEFAULT_MAX_COL_WIDTH = 260;

  function estimateColumnWidth(sheet, colIdx) {
    const hdrLen = String(sheet?.headers?.[colIdx] || '').length;
    let maxChars = hdrLen;
    const sampleRows = Array.isArray(sheet?.rows) ? sheet.rows.slice(0, 24) : [];
    for (const row of sampleRows) {
      const len = String(row?.[colIdx] ?? '').length;
      if (len > maxChars) maxChars = len;
    }
    const px = Math.round(maxChars * 7.2 + 28);
    return Math.max(DEFAULT_MIN_COL_WIDTH, Math.min(DEFAULT_MAX_COL_WIDTH, px));
  }

  function computeAutoFitWidth(sheet, colIdx) {
    const hdrLen = String(sheet?.headers?.[colIdx] || '').length;
    let maxChars = hdrLen;
    for (const row of (Array.isArray(sheet?.rows) ? sheet.rows : [])) {
      const len = String(row?.[colIdx] ?? '').length;
      if (len > maxChars) maxChars = len;
    }
    const px = Math.round(maxChars * 7.6 + 34);
    return Math.max(108, Math.min(480, px));
  }

  function applyTableColumnWidth({ colEl, thEl, tableEl, colWidths, colIdx, nextWidth }) {
    const clamped = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(nextWidth)));
    colWidths[colIdx] = clamped;
    if (colEl) colEl.style.width = `${clamped}px`;
    if (thEl) thEl.style.width = `${clamped}px`;
    if (tableEl) {
      const total = ROW_NUM_COL_WIDTH + colWidths.reduce((acc, w) => acc + (Number(w) || DEFAULT_MIN_COL_WIDTH), 0);
      tableEl.style.width = `${total}px`;
    }
    return clamped;
  }

  function bindColumnResizer({ handle, colEl, thEl, tableEl, colWidths, colIdx, sheet, ownerDoc, onResized }) {
    const startResize = (startClientX) => {
      const startW = Number(colWidths[colIdx]) || thEl.offsetWidth || DEFAULT_MIN_COL_WIDTH;
      const body = ownerDoc?.body;
      if (body && body.classList) body.classList.add('agent-col-resizing');
      handle.classList.add('active');

      const onMove = (ev) => {
        const x = typeof ev.clientX === 'number' ? ev.clientX : startClientX;
        applyTableColumnWidth({ colEl, thEl, tableEl, colWidths, colIdx, nextWidth: startW + (x - startClientX) });
      };
      const onEnd = () => {
        if (body && body.classList) body.classList.remove('agent-col-resizing');
        handle.classList.remove('active');
        ownerDoc.removeEventListener('mousemove', onMove);
        ownerDoc.removeEventListener('mouseup', onEnd);
        ownerDoc.removeEventListener('pointermove', onMove);
        ownerDoc.removeEventListener('pointerup', onEnd);
        if (typeof onResized === 'function') onResized();
      };
      ownerDoc.addEventListener('mousemove', onMove);
      ownerDoc.addEventListener('mouseup', onEnd);
      ownerDoc.addEventListener('pointermove', onMove);
      ownerDoc.addEventListener('pointerup', onEnd);
    };

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      startResize(e.clientX);
    });
    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return; // handled by mousedown so tests & mouse work uniformly
      e.preventDefault();
      e.stopPropagation();
      startResize(e.clientX);
    });
    handle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      applyTableColumnWidth({
        colEl,
        thEl,
        tableEl,
        colWidths,
        colIdx,
        nextWidth: computeAutoFitWidth(sheet, colIdx)
      });
      if (typeof onResized === 'function') onResized();
    });
  }

  /**
   * Render all extracted ISA sheets into `container` using elab2ARC's existing
   * `.excel-preview` + `.sheet-tabs` + `.sheet-tab` + `table.table.table-bordered.excel-table` UI.
   * Supports interactive select-and-quote via `state.onQuote(quote)`, horizontal scrolling
   * for wide tables, and drag-to-resize columns persisted per sheet in `state.colWidthsBySheet`.
   */
  function renderDraftTables(container, draft, state = {}) {
    if (!container) return;
    const ownerDoc = resolveDoc(container.ownerDocument);
    const sheets = buildSheetMatricesFromDraft(draft);
    if (sheets.length === 0) {
      container.replaceChildren();
      return;
    }

    let activeIdx = typeof state.activeSheetIndex === 'number' ? state.activeSheetIndex : 0;
    if (activeIdx < 0 || activeIdx >= sheets.length) activeIdx = 0;
    if (!state.colWidthsBySheet || typeof state.colWidthsBySheet !== 'object') {
      state.colWidthsBySheet = {};
    }
    const onQuote = typeof state.onQuote === 'function' ? state.onQuote : null;

    const preview = el('div', 'excel-preview border rounded p-2 bg-white mt-2', null, ownerDoc);

    const totalRowsAll = sheets.reduce((acc, s) => acc + s.totalRows, 0);
    const bar = el('div', 'd-flex flex-wrap justify-content-between align-items-center gap-2 mb-2 small text-muted', null, ownerDoc);
    const left = el(
      'span',
      'fw-semibold text-dark',
      `Live ISA Table Preview (${sheets.length} sheet${sheets.length === 1 ? '' : 's'}, ${totalRowsAll} row${totalRowsAll === 1 ? '' : 's'})`,
      ownerDoc
    );
    const rightWrap = el('div', 'd-flex flex-wrap align-items-center gap-2', null, ownerDoc);
    const right = el('span', '', '', ownerDoc);
    const resetWidthsBtn = el('button', 'btn btn-outline-secondary btn-xs py-0 px-2 d-none', '↺ Reset widths', ownerDoc);
    resetWidthsBtn.type = 'button';
    resetWidthsBtn.title = 'Reset column widths for this sheet';
    rightWrap.append(right, resetWidthsBtn);
    bar.append(left, rightWrap);
    preview.appendChild(bar);

    const tabsWrap = el('div', 'sheet-tabs mb-2', null, ownerDoc);
    const sheetContainer = el('div', 'excel-sheet-container', null, ownerDoc);

    const renderActiveSheet = () => {
      const sheet = sheets[activeIdx];
      const baseMeta = sheet.totalRows > sheet.rows.length
        ? `Showing first ${sheet.rows.length} of ${sheet.totalRows} rows × ${sheet.headers.length} col${sheet.headers.length === 1 ? '' : 's'}`
        : `${sheet.totalRows} row${sheet.totalRows === 1 ? '' : 's'} × ${sheet.headers.length} col${sheet.headers.length === 1 ? '' : 's'}`;
      right.textContent = onQuote
        ? `${baseMeta} · Drag column edge to resize · Click column/cell/row to quote`
        : `${baseMeta} · Drag column edge to resize`;

      const savedWidths = state.colWidthsBySheet[sheet.name];
      const hasCustomWidths = Array.isArray(savedWidths) && savedWidths.length === sheet.headers.length;
      const colWidths = hasCustomWidths
        ? savedWidths.slice()
        : sheet.headers.map((_, cIdx) => estimateColumnWidth(sheet, cIdx));
      resetWidthsBtn.classList.toggle('d-none', !hasCustomWidths);

      const sheetDiv = el('div', 'excel-sheet', null, ownerDoc);
      const table = el('table', 'table table-bordered table-sm excel-table agent-resizable-table mb-0', null, ownerDoc);
      const totalWidth = ROW_NUM_COL_WIDTH + colWidths.reduce((acc, w) => acc + w, 0);
      table.style.width = `${totalWidth}px`;

      const colgroup = ownerDoc.createElement('colgroup');
      const numCol = ownerDoc.createElement('col');
      numCol.style.width = `${ROW_NUM_COL_WIDTH}px`;
      colgroup.appendChild(numCol);
      const dataColEls = colWidths.map((w) => {
        const col = ownerDoc.createElement('col');
        col.style.width = `${w}px`;
        colgroup.appendChild(col);
        return col;
      });
      table.appendChild(colgroup);

      const thead = ownerDoc.createElement('thead');
      const headRow = ownerDoc.createElement('tr');
      const numTh = el('th', 'agent-col-num-header', '#', ownerDoc);
      numTh.style.width = `${ROW_NUM_COL_WIDTH}px`;
      headRow.appendChild(numTh);

      sheet.headers.forEach((h, cIdx) => {
        const headerText = String(h || `Col ${cIdx + 1}`);
        const th = el('th', 'agent-resizable-th agent-quotable-col', null, ownerDoc);
        th.style.width = `${colWidths[cIdx]}px`;
        th.title = onQuote ? `${headerText}\n(Click column name to quote in your prompt)` : headerText;
        const labelSpan = el('span', 'agent-th-label', headerText, ownerDoc);
        if (onQuote && typeof labelSpan.setAttribute === 'function') {
          labelSpan.setAttribute('tabindex', '0');
          labelSpan.setAttribute('role', 'button');
          labelSpan.setAttribute('aria-label', `Quote column ${headerText}`);
        }
        if (onQuote) {
          bindQuotableInteraction(labelSpan, () => {
            flashQuotedClass(th, 'agent-quoted-col');
            onQuote({
              kind: 'column',
              sheet: sheet.name,
              col: headerText,
              text: buildColumnQuoteSummary(sheet, cIdx)
            });
          });
        }
        th.appendChild(labelSpan);
        const resizer = el('span', 'agent-col-resizer', null, ownerDoc);
        resizer.title = 'Drag to resize column (double-click to auto-fit)';
        if (typeof resizer.setAttribute === 'function') {
          resizer.setAttribute('role', 'separator');
          resizer.setAttribute('aria-orientation', 'vertical');
          resizer.setAttribute('aria-label', `Resize column ${h}`);
        }
        bindColumnResizer({
          handle: resizer,
          colEl: dataColEls[cIdx],
          thEl: th,
          tableEl: table,
          colWidths,
          colIdx: cIdx,
          sheet,
          ownerDoc,
          onResized: () => {
            state.colWidthsBySheet[sheet.name] = colWidths.slice();
            resetWidthsBtn.classList.remove('d-none');
          }
        });
        th.appendChild(resizer);
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = ownerDoc.createElement('tbody');
      sheet.rows.forEach((rowVals, rIdx) => {
        const tr = ownerDoc.createElement('tr');
        const rowTd = el('td', 'row-header text-muted agent-quotable-row', String(rIdx + 1), ownerDoc);
        rowTd.title = 'Click to quote this entire row';
        if (typeof rowTd.setAttribute === 'function') {
          rowTd.setAttribute('tabindex', '0');
          rowTd.setAttribute('role', 'button');
        }
        bindQuotableInteraction(rowTd, () => {
          flashQuotedClass(rowTd, 'agent-quoted-cell');
          flashQuotedClass(tr, 'agent-quoted-row');
          if (onQuote) {
            onQuote({
              kind: 'row',
              sheet: sheet.name,
              row: rIdx + 1,
              text: buildRowQuoteSummary(sheet, rowVals, rIdx)
            });
          }
        });
        tr.appendChild(rowTd);

        rowVals.forEach((val, cIdx) => {
          const valStr = String(val ?? '');
          const td = el('td', 'agent-quotable-cell', valStr, ownerDoc);
          td.title = valStr ? `${valStr}\n(Click to quote this cell)` : 'Click to quote this cell in your prompt';
          if (typeof td.setAttribute === 'function') {
            td.setAttribute('tabindex', '0');
            td.setAttribute('role', 'button');
          }
          bindQuotableInteraction(td, () => {
            flashQuotedClass(td, 'agent-quoted-cell');
            if (onQuote) {
              onQuote({
                kind: 'cell',
                sheet: sheet.name,
                row: rIdx + 1,
                col: sheet.headers[cIdx] || `Col ${cIdx + 1}`,
                value: valStr
              });
            }
          });
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      sheetDiv.appendChild(table);
      sheetContainer.replaceChildren(sheetDiv);

      Array.from(tabsWrap.children).forEach((btn, i) => {
        btn.classList.toggle('active', i === activeIdx);
      });
    };

    resetWidthsBtn.addEventListener('click', () => {
      const sheet = sheets[activeIdx];
      if (sheet && state.colWidthsBySheet) {
        delete state.colWidthsBySheet[sheet.name];
      }
      renderActiveSheet();
    });

    sheets.forEach((sheet, idx) => {
      const btn = el('button', `sheet-tab${idx === activeIdx ? ' active' : ''}`, `${sheet.name} (${sheet.totalRows})`, ownerDoc);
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

  function statusMetaFor(status) {
    switch (status) {
      case 'running': return { icon: '●', label: 'Running…', badge: 'primary', dotClass: 'agent-status-dot-running' };
      case 'done':
      case 'completed': return { icon: '✓', label: 'Completed', badge: 'success', dotClass: 'agent-status-dot-done' };
      case 'refined': return { icon: '✨', label: '✨ Refined', badge: 'success', dotClass: 'agent-status-dot-refined' };
      case 'failed':
      case 'error': return { icon: '⚠', label: '✗ Failed', badge: 'danger', dotClass: 'agent-status-dot-failed' };
      case 'stopped': return { icon: '⏹', label: '⏹ Stopped', badge: 'warning text-dark', dotClass: 'agent-status-dot-stopped' };
      case 'loaded': return { icon: '📂', label: '📂 Loaded from ARC', badge: 'info text-dark', dotClass: 'agent-status-dot-loaded' };
      default: return { icon: '•', label: 'Idle', badge: 'secondary', dotClass: 'agent-status-dot-idle' };
    }
  }

  function buildChangeCard({ title = '', entryLabel = '', fileUrl = '', diffHtml = '' }, ownerDoc) {
    const card = el('div', 'border rounded p-2 mb-2 bg-white text-start small', null, ownerDoc);
    const head = el('div', 'd-flex flex-wrap justify-content-between align-items-center gap-1', null, ownerDoc);
    const label = [entryLabel, title].filter(Boolean).join(' · ') || 'Converted entry';
    head.appendChild(el('span', 'fw-semibold text-truncate', label, ownerDoc));
    if (fileUrl && /^https?:\/\//i.test(fileUrl)) {
      const link = el('a', 'small text-decoration-none flex-shrink-0', 'Open in ARC ↗', ownerDoc);
      link.href = fileUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      head.appendChild(link);
    }
    card.appendChild(head);
    if (diffHtml) {
      const slot = el('div', 'entry-diff-slot', null, ownerDoc);
      slot.innerHTML = diffHtml;
      card.appendChild(slot);
    }
    return card;
  }

  function buildTimelineNode(item, ownerDoc, toolNodesMap) {
    if (!item) return null;
    if (typeof item === 'string') {
      return el('div', 'alert alert-light py-1 px-2 mb-1 small', item, ownerDoc);
    }
    if (item.kind === 'turn') {
      const divider = el('div', 'd-flex align-items-center gap-2 my-1 small text-muted', null, ownerDoc);
      divider.appendChild(el('span', 'badge bg-light text-dark border', `Turn ${item.turn}/${item.maxTurns}`, ownerDoc));
      divider.appendChild(el('span', '', `${item.elapsedSec ?? 0}s elapsed`, ownerDoc));
      return divider;
    }
    if (item.kind === 'tool') {
      const meta = TOOL_META[item.name] || { icon: '🔧', label: item.name || 'Tool' };
      const card = el('div', 'border rounded px-2 py-1 mb-1 bg-white small', null, ownerDoc);
      const top = el('div', 'd-flex justify-content-between align-items-center', null, ownerDoc);
      const left = el('span', 'fw-semibold', `${meta.icon} ${meta.label}${item.argsPreview ? ` · ${item.argsPreview}` : ''}`, ownerDoc);
      const badgeClass = item.status === 'error'
        ? 'badge bg-danger'
        : (item.status === 'warn'
          ? 'badge bg-warning text-dark'
          : (item.status === 'done' ? 'badge bg-success' : 'badge bg-info text-dark'));
      const badgeLabel = item.status === 'error'
        ? 'Error'
        : (item.status === 'warn'
          ? `${item.warnCount || 1} warn`
          : (item.status === 'done' ? 'Done' : 'Running…'));
      const statusBadge = el('span', badgeClass, badgeLabel, ownerDoc);
      top.append(left, statusBadge);
      const detail = el('div', 'text-muted mt-1 d-none', null, ownerDoc);
      if (Array.isArray(item.summaryLines) && item.summaryLines.length > 0) {
        detail.classList.remove('d-none');
        detail.replaceChildren(...item.summaryLines.map((line) => el('div', '', line, ownerDoc)));
      }
      card.append(top, detail);
      if (toolNodesMap && item.id) {
        toolNodesMap.set(item.id, { card, statusBadge, detail });
      }
      return card;
    }
    if (item.kind === 'user_steer') {
      const cls = `alert ${item.interrupted ? 'alert-warning' : 'alert-info'} py-1 px-2 mb-1 small`;
      const prefix = item.interrupted ? '⚡ Interrupted & steered: ' : '💬 Applied user instruction: ';
      return el('div', cls, `${prefix}${item.instruction || ''}`, ownerDoc);
    }
    if (item.kind === 'user_queue') {
      const bubble = el('div', 'alert alert-primary py-1 px-2 mb-1 small d-flex justify-content-between align-items-center', null, ownerDoc);
      bubble.appendChild(el('span', '', item.text || '', ownerDoc));
      if (item.badge) bubble.appendChild(el('span', 'badge bg-primary ms-2', item.badge, ownerDoc));
      return bubble;
    }
    if (item.kind === 'notice') {
      const variant = item.variant || 'info';
      const pad = item.title ? 'py-2' : 'py-1';
      const notice = el('div', `alert alert-${variant} ${pad} px-2 mb-1 small`, null, ownerDoc);
      if (item.title) {
        notice.appendChild(el('div', 'fw-semibold', item.title, ownerDoc));
        if (item.text) notice.appendChild(el('div', item.mutedText ? 'text-muted' : '', item.text, ownerDoc));
        if (item.detail) notice.appendChild(el('div', 'text-muted mt-1', item.detail, ownerDoc));
      } else {
        notice.textContent = String(item.text || '');
      }
      return notice;
    }
    return el('div', 'alert alert-info py-1 px-2 mb-1 small', String(item.text || item.message || item.instruction || ''), ownerDoc);
  }

  function extractSelectionInside(targetNode, ownerDoc) {
    if (!targetNode) return '';
    const win = (ownerDoc && ownerDoc.defaultView) || root;
    const sel = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
    if (!sel || sel.isCollapsed) return '';
    const text = String(typeof sel.toString === 'function' ? sel.toString() : '').trim();
    if (!text) return '';
    const isInside = (n) => Boolean(n && (n === targetNode || (typeof targetNode.contains === 'function' && targetNode.contains(n))));
    if (typeof sel.getRangeAt === 'function' && Number(sel.rangeCount) > 0) {
      try {
        const range = sel.getRangeAt(0);
        if (range && range.startContainer && range.endContainer) {
          if (!isInside(range.startContainer) || !isInside(range.endContainer)) return '';
          return text;
        }
      } catch (_) {}
    }
    const anchor = sel.anchorNode || null;
    const focus = sel.focusNode || null;
    if (!anchor && !focus) return '';
    if ((anchor && !isInside(anchor)) || (focus && !isInside(focus))) return '';
    return text;
  }

  /**
   * Create a controller bound to `#agentActivityPanel` inside `#statusModal`.
   * Exposes session switching, interactive quoting, live steering, post-conversion
   * refinement, and learned user instructions management.
   */
  function createAgentPanelController(panelRoot) {
    const fallbackStore = createLocalFallbackStore();
    let subscribedStoreRef = null;
    let storeUnsubscribe = null;

    let activeSteering = null;
    let activeOnStopLlm = null;
    let activeCallbacks = { onSwitchEntry: null, onPostConvertRefine: null, onProjectMemoryChange: null };
    let isPausedBetweenTurns = false;
    let runStartTs = 0;
    let streamBuffer = '';
    let streamDirty = false;
    let streamLastFlushAt = 0;
    let streamTimerId = null;
    let streamRafId = null;
    let isRunning = false;
    let isSubmittingRefine = false;
    let totalChangesRecorded = 0;
    let runSessionKey = null;
    let viewedSessionKey = null;
    let anonRunSeq = 0;
    let pendingQuotes = [];
    let lastSwitcherSig = '';
    let lastLearnedSig = '';
    let capturedStreamSelection = '';
    let capturedPromptSelection = '';
    const sessionBadges = new Map();

    const STREAM_FLUSH_INTERVAL_MS = 80;
    const toolNodes = new Map();
    const tableState = { activeSheetIndex: 0, colWidthsBySheet: {} };

    const getDoc = () => resolveDoc(panelRoot && panelRoot.ownerDocument);
    const q = (id) => {
      const fromPanel = panelRoot && typeof panelRoot.querySelector === 'function'
        ? panelRoot.querySelector(`#${id}`)
        : null;
      if (fromPanel) return fromPanel;
      const doc = getDoc();
      return doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
    };

    function getStore() {
      const external = root && root.Elab2ArcAgentSessionStore;
      const active = (external && typeof external.upsertSession === 'function') ? external : fallbackStore;
      if (active !== subscribedStoreRef) {
        if (typeof storeUnsubscribe === 'function') {
          try { storeUnsubscribe(); } catch (_) {}
        }
        subscribedStoreRef = active;
        if (typeof active.subscribe === 'function') {
          storeUnsubscribe = active.subscribe(handleStoreMutation);
        } else {
          storeUnsubscribe = null;
        }
      }
      return active;
    }

    function computeSwitcherSig(sessions) {
      const store = subscribedStoreRef;
      const batchId = store && typeof store.getCurrentBatchId === 'function' ? (store.getCurrentBatchId() || '') : '';
      return `${viewedSessionKey || ''}|${batchId}|${sessions.map((s) => `${s.key}:${s.status || ''}:${s.batchId || ''}:${s.title || ''}`).join(';')}`;
    }

    function computeLearnedSig(items) {
      return items.map((it) => `${it.id}:${it.scope || 'personal'}:${it.instruction}`).join(';');
    }

    function handleStoreMutation(ev) {
      if (ev && (ev.type === 'stream' || ev.type === 'timeline')) return;
      const store = subscribedStoreRef;
      if (!store) return;
      const sessions = typeof store.listSessions === 'function' ? store.listSessions() : [];
      const swSig = computeSwitcherSig(sessions);
      if (swSig !== lastSwitcherSig) {
        renderEntrySwitcher();
      }
      const learned = typeof store.getLearnedInstructions === 'function' ? store.getLearnedInstructions() : [];
      const lnSig = computeLearnedSig(learned);
      if (lnSig !== lastLearnedSig) {
        renderLearnedPreferences();
      }
    }

    function ensureWorkspaceDom() {
      if (!panelRoot || typeof panelRoot.insertBefore !== 'function') return;
      const ownerDoc = getDoc();
      if (!ownerDoc) return;

      if (!q('agentEntrySwitcherWrap')) {
        const wrap = el('div', 'agent-entry-switcher-wrap d-none mb-2', null, ownerDoc);
        wrap.id = 'agentEntrySwitcherWrap';
        wrap.appendChild(el('div', 'small text-muted fw-semibold mb-1', 'Converted entries (click to switch & refine):', ownerDoc));
        const list = el('div', 'agent-entry-switcher d-flex flex-wrap gap-1', null, ownerDoc);
        list.id = 'agentEntrySwitcher';
        if (typeof list.setAttribute === 'function') {
          list.setAttribute('role', 'tablist');
          list.setAttribute('aria-label', 'Converted entries');
        }
        wrap.appendChild(list);
        panelRoot.insertBefore(wrap, panelRoot.firstChild || null);
      }

      const streamDetails = q('agentLiveStreamDetails');
      if (streamDetails && !q('agentQuoteStreamBtn')) {
        const summary = streamDetails.querySelector('summary');
        if (summary) {
          summary.classList.add('d-flex', 'flex-wrap', 'align-items-center', 'justify-content-between', 'gap-2');
          const btn = el('button', 'btn btn-outline-secondary btn-xs agent-quote-trigger py-0 px-2', '💬 Quote stream', ownerDoc);
          btn.type = 'button';
          btn.id = 'agentQuoteStreamBtn';
          btn.title = 'Highlight text in the stream below with your mouse, then click to quote only your selection';
          summary.appendChild(btn);
        }
      }

      if (!q('agentPromptPreviewDetails')) {
        const details = el('details', 'mb-2 d-none', null, ownerDoc);
        details.id = 'agentPromptPreviewDetails';
        const summary = el('summary', 'small text-muted d-flex flex-wrap align-items-center justify-content-between gap-2', null, ownerDoc);
        summary.style.cursor = 'pointer';
        summary.appendChild(el('span', '', 'Source protocol / prompt excerpt', ownerDoc));
        const qBtn = el('button', 'btn btn-outline-secondary btn-xs agent-quote-trigger py-0 px-2', '💬 Quote prompt', ownerDoc);
        qBtn.type = 'button';
        qBtn.id = 'agentQuotePromptBtn';
        qBtn.title = 'Highlight text in the protocol below with your mouse, then click to quote only your selection';
        summary.appendChild(qBtn);
        const pre = el('pre', 'mt-1 mb-0 p-2 border rounded bg-white', '', ownerDoc);
        pre.id = 'agentPromptPreviewPre';
        pre.style.maxHeight = '120px';
        pre.style.overflowY = 'auto';
        pre.style.fontSize = '11px';
        pre.style.whiteSpace = 'pre-wrap';
        details.append(summary, pre);
        const anchor = q('agentDraftTablesContainer');
        if (anchor && anchor.parentNode === panelRoot) {
          panelRoot.insertBefore(details, anchor);
        } else {
          panelRoot.appendChild(details);
        }
      }

      if (!q('agentQuoteChips')) {
        const chips = el('div', 'agent-quote-chips d-none mt-2', null, ownerDoc);
        chips.id = 'agentQuoteChips';
        if (typeof chips.setAttribute === 'function') chips.setAttribute('aria-label', 'Quoted references');
        const steerBar = panelRoot.querySelector('.agent-steer-bar');
        if (steerBar && steerBar.parentNode === panelRoot) {
          panelRoot.insertBefore(chips, steerBar);
        } else {
          panelRoot.appendChild(chips);
        }
      }

      if (!q('agentLearnedMemoryDetails')) {
        const details = el('details', 'mt-2 d-none', null, ownerDoc);
        details.id = 'agentLearnedMemoryDetails';
        const summary = el('summary', 'small text-muted d-flex flex-wrap align-items-center justify-content-between gap-2', null, ownerDoc);
        summary.style.cursor = 'pointer';
        const titleSpan = el('span', '', '🧠 Learned user instructions ', ownerDoc);
        const badge = el('span', 'badge bg-info-subtle text-info-emphasis border', '0', ownerDoc);
        badge.id = 'agentLearnedCountBadge';
        titleSpan.appendChild(badge);
        const clearBtn = el('button', 'btn btn-outline-danger btn-xs py-0 px-2', 'Clear all', ownerDoc);
        clearBtn.type = 'button';
        clearBtn.id = 'agentClearLearnedBtn';
        clearBtn.title = 'Clear all saved user feedback instructions';
        summary.append(titleSpan, clearBtn);
        const list = el('div', 'agent-learned-list mt-1', null, ownerDoc);
        list.id = 'agentLearnedList';
        details.append(summary, list);
        panelRoot.appendChild(details);
      }
    }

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

    function isSessionRefinable(session) {
      if (!session || typeof session !== 'object') return false;
      return Boolean(session.draft || session.protocolText || session.arcContext);
    }

    function getActiveViewedSession() {
      const store = getStore();
      const key = viewedSessionKey || (typeof store.getActiveKey === 'function' ? store.getActiveKey() : null);
      return key && typeof store.getSession === 'function' ? store.getSession(key) : null;
    }

    function canRefineActiveSession() {
      if (isRunning || isSubmittingRefine) return false;
      if (typeof activeCallbacks.onPostConvertRefine !== 'function') return false;
      return isSessionRefinable(getActiveViewedSession());
    }

    function applyRefineModeControls(enabled) {
      const input = q('agentSteerInput');
      const queueBtn = q('agentSteerQueueBtn');
      const intBtn = q('agentSteerInterruptBtn');
      const stopBtn = q('agentStopBtn');
      const steerBar = panelRoot && typeof panelRoot.querySelector === 'function'
        ? panelRoot.querySelector('.agent-steer-bar')
        : null;

      if (enabled) {
        if (steerBar && steerBar.classList) steerBar.classList.add('agent-refine-mode');
        if (input) {
          input.disabled = false;
          input.placeholder = REFINE_STEER_PLACEHOLDER;
        }
        if (queueBtn) {
          queueBtn.disabled = false;
          queueBtn.textContent = '✨ Refine & Update ARC';
          queueBtn.className = 'btn btn-primary btn-sm';
        }
        if (intBtn) intBtn.disabled = true;
        if (stopBtn) stopBtn.disabled = true;
        return;
      }

      if (steerBar && steerBar.classList) steerBar.classList.remove('agent-refine-mode');
      if (queueBtn) {
        queueBtn.textContent = 'Send';
        queueBtn.className = 'btn btn-outline-primary btn-sm';
      }
      if (input) {
        input.placeholder = DEFAULT_STEER_PLACEHOLDER;
      }
    }

    function setControlsEnabled(running) {
      isRunning = running;
      const viewingRunning = !runSessionKey || !viewedSessionKey || viewedSessionKey === runSessionKey;
      const canSteer = Boolean(running && activeSteering && viewingRunning);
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

      if (running) {
        applyRefineModeControls(false);
        if (input) {
          input.disabled = !canSteer;
          if (activeSteering && !viewingRunning) {
            input.placeholder = VIEWING_OTHER_RUNNING_PLACEHOLDER;
          }
        }
        if (queueBtn) queueBtn.disabled = !canSteer;
        if (intBtn) intBtn.disabled = !canSteer;
        if (stopBtn) stopBtn.disabled = false;
        return;
      }

      if (canRefineActiveSession()) {
        applyRefineModeControls(true);
        return;
      }

      applyRefineModeControls(false);
      if (input) input.disabled = true;
      if (queueBtn) queueBtn.disabled = true;
      if (intBtn) intBtn.disabled = true;
      if (stopBtn) stopBtn.disabled = true;
    }

    function setStatusBadge(text, variant) {
      const badge = q('agentRunStatusBadge');
      if (!badge) return;
      badge.className = `badge bg-${variant || 'secondary'}`;
      badge.textContent = text;
    }

    function appendTimelineNodeToDom(node) {
      if (!node) return;
      const feed = q('agentTimelineFeed');
      if (!feed) return;
      feed.appendChild(node);
      while (feed.children && feed.children.length > MAX_TIMELINE_NODES) {
        feed.removeChild(feed.firstElementChild || feed.firstChild);
      }
      feed.scrollTop = feed.scrollHeight;
    }

    function recordAndRenderTimelineItem(targetKey, item, renderToDom) {
      const store = getStore();
      if (targetKey && typeof store.appendTimeline === 'function') {
        store.appendTimeline(targetKey, item);
      }
      if (renderToDom) {
        const node = buildTimelineNode(item, getDoc(), toolNodes);
        appendTimelineNodeToDom(node);
      }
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
          const doc = getDoc();
          if (typeof requestAnimationFrame === 'function' && (!doc || !doc.hidden)) {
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

    function updatePromptPreview(protocolText) {
      const details = q('agentPromptPreviewDetails');
      const pre = q('agentPromptPreviewPre');
      const text = String(protocolText || '').trim();
      if (!details || !pre) return;
      if (!text) {
        pre.textContent = '';
        details.classList.add('d-none');
        return;
      }
      pre.textContent = text.length > MAX_PROMPT_PREVIEW_CHARS
        ? `${text.slice(0, MAX_PROMPT_PREVIEW_CHARS)}\n… (preview truncated)`
        : text;
      details.classList.remove('d-none');
    }

    function renderQuoteChips() {
      const chipsEl = q('agentQuoteChips');
      if (!chipsEl) return;
      if (pendingQuotes.length === 0) {
        chipsEl.replaceChildren();
        chipsEl.classList.add('d-none');
        return;
      }
      const ownerDoc = getDoc();
      const nodes = pendingQuotes.map((item, idx) => {
        const chip = el('span', 'agent-quote-chip', null, ownerDoc);
        chip.dataset.quoteIndex = String(idx);
        chip.dataset.quoteKind = item.kind;
        if (typeof chip.setAttribute === 'function') chip.setAttribute('role', 'listitem');
        const label = el('span', 'agent-quote-chip-label', formatQuoteChipLabel(item), ownerDoc);
        label.title = formatSingleQuoteLine(item);
        const rmBtn = el('button', 'agent-quote-chip-remove', '×', ownerDoc);
        rmBtn.type = 'button';
        rmBtn.title = 'Remove quote';
        if (typeof rmBtn.setAttribute === 'function') rmBtn.setAttribute('aria-label', 'Remove quote');
        rmBtn.addEventListener('click', () => {
          pendingQuotes.splice(idx, 1);
          renderQuoteChips();
        });
        chip.append(label, rmBtn);
        return chip;
      });
      chipsEl.replaceChildren(...nodes);
      chipsEl.classList.remove('d-none');
    }

    function addQuote(rawQuote) {
      const normalized = normalizeQuote(rawQuote);
      if (!normalized) return false;
      const idKey = quoteIdentityKey(normalized);
      if (pendingQuotes.some((existing) => quoteIdentityKey(existing) === idKey)) {
        return false;
      }
      if (pendingQuotes.length >= MAX_QUOTES) {
        return false;
      }
      pendingQuotes.push(normalized);
      renderQuoteChips();
      const input = q('agentSteerInput');
      if (input && !input.disabled && typeof input.focus === 'function') {
        input.focus();
      }
      return true;
    }

    function clearQuotes() {
      pendingQuotes = [];
      renderQuoteChips();
    }

    function getTableRenderState() {
      return {
        get activeSheetIndex() { return tableState.activeSheetIndex; },
        set activeSheetIndex(v) { tableState.activeSheetIndex = v; },
        onQuote: (quote) => addQuote(quote)
      };
    }

    function formatInstructionWithQuotes(rawInstruction, quotes) {
      const store = getStore();
      if (typeof store.formatQuotedInstruction === 'function') {
        return store.formatQuotedInstruction(rawInstruction, quotes);
      }
      return fallbackFormatQuotedInstruction(rawInstruction, quotes);
    }

    function recordUserInstructionToStore(sessionKey, rawText, quotes, phase) {
      const store = getStore();
      if (typeof store.recordUserMessage === 'function') {
        store.recordUserMessage(sessionKey, { text: rawText, quotes, phase });
      } else if (rawText && typeof store.recordLearnedInstruction === 'function') {
        const s = sessionKey && typeof store.getSession === 'function' ? store.getSession(sessionKey) : null;
        store.recordLearnedInstruction({
          instruction: rawText,
          quotesSummary: summarizeQuotes(quotes),
          entryTitle: s?.title || '',
          sourceType: s?.sourceType || '',
          phase
        });
      }
      renderLearnedPreferences();
    }

    function buildSwitcherPill(s, isCurrentBatch, ownerDoc) {
      const meta = statusMetaFor(s.status);
      const isActive = s.key === viewedSessionKey;
      const statusCls = `status-${String(s.status || 'idle').replace(/[^a-z0-9_-]/gi, '')}`;
      const batchCls = isCurrentBatch ? 'current-batch' : 'previous-arc';
      const btn = el('button', `agent-entry-pill ${batchCls} ${statusCls}${isActive ? ' active' : ''}`, null, ownerDoc);
      btn.type = 'button';
      btn.dataset.sessionKey = s.key;
      btn.dataset.batchGroup = isCurrentBatch ? 'current' : 'previous';
      btn.title = `${s.title || s.assayId || s.key} (${isCurrentBatch ? 'current session · ' : 'previous in ARC · '}${s.status || 'idle'})`;
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      }
      const statusSpan = el('span', `agent-entry-pill-status ${meta.dotClass}`, meta.icon, ownerDoc);
      const titleSpan = el('span', 'agent-entry-pill-title', s.title || s.assayId || s.entryId || s.key, ownerDoc);
      btn.append(statusSpan, titleSpan);
      btn.addEventListener('click', () => {
        loadSession(s.key);
      });
      return btn;
    }

    function renderEntrySwitcher() {
      const wrap = q('agentEntrySwitcherWrap');
      const container = q('agentEntrySwitcher');
      const store = getStore();
      const sessions = typeof store.listSessions === 'function' ? store.listSessions() : [];
      const currentBatchId = typeof store.getCurrentBatchId === 'function' ? store.getCurrentBatchId() : null;
      lastSwitcherSig = computeSwitcherSig(sessions);
      if (!wrap || !container) return;

      if (sessions.length === 0) {
        container.replaceChildren();
        wrap.classList.add('d-none');
        return;
      }

      const ownerDoc = getDoc();
      const isCurrentSession = (s) => Boolean(
        (currentBatchId && s.batchId === currentBatchId)
        || (!currentBatchId && s.status && s.status !== 'loaded')
      );
      const currentSessions = sessions.filter(isCurrentSession);
      const previousSessions = sessions.filter((s) => !isCurrentSession(s));
      const nodes = [];

      if (currentSessions.length > 0 && previousSessions.length > 0) {
        nodes.push(el('span', 'agent-entry-group-label', 'This run:', ownerDoc));
      }
      for (const s of currentSessions) {
        nodes.push(buildSwitcherPill(s, true, ownerDoc));
      }
      if (previousSessions.length > 0) {
        if (currentSessions.length > 0) {
          nodes.push(el('span', 'agent-entry-group-sep', 'Earlier in ARC:', ownerDoc));
        }
        for (const s of previousSessions) {
          nodes.push(buildSwitcherPill(s, false, ownerDoc));
        }
      }

      container.replaceChildren(...nodes);
      wrap.classList.remove('d-none');
    }

    function renderLearnedPreferences() {
      const details = q('agentLearnedMemoryDetails');
      const badge = q('agentLearnedCountBadge');
      const listEl = q('agentLearnedList');
      const clearBtn = q('agentClearLearnedBtn');
      const store = getStore();
      const items = typeof store.getLearnedInstructions === 'function' ? store.getLearnedInstructions() : [];
      lastLearnedSig = computeLearnedSig(items);

      if (badge) badge.textContent = String(items.length);
      if (clearBtn) clearBtn.disabled = items.length === 0;
      if (!listEl) return;

      if (items.length === 0) {
        listEl.replaceChildren();
        if (details) details.classList.add('d-none');
        return;
      }

      const ownerDoc = getDoc();
      const note = el(
        'div',
        'agent-learned-scope-note text-muted mb-1',
        'Personal rules stay in this browser · Project rules are saved in elab2arc-metadata/project-memory.json inside the ARC and injected into future prompts.',
        ownerDoc
      );
      const rows = items.map((item) => {
        const isProject = item.scope === 'project';
        const row = el('div', `agent-learned-item ${isProject ? 'scope-project' : 'scope-personal'}`, null, ownerDoc);
        row.dataset.learnedId = String(item.id || '');
        row.dataset.learnedScope = isProject ? 'project' : 'personal';

        const body = el('div', 'agent-learned-item-body', null, ownerDoc);
        const topLine = el('div', 'd-flex flex-wrap align-items-center gap-1', null, ownerDoc);
        const scopeBadge = el(
          'span',
          `badge agent-learned-scope-badge ${isProject ? 'agent-learned-scope-project' : 'agent-learned-scope-personal'}`,
          isProject ? 'Project (ARC)' : 'Personal (Browser)',
          ownerDoc
        );
        topLine.append(scopeBadge, el('span', 'agent-learned-item-text', item.instruction || '', ownerDoc));
        body.appendChild(topLine);

        const metaParts = [item.entryTitle, item.quotesSummary].filter(Boolean);
        if (metaParts.length > 0) {
          body.appendChild(el('div', 'agent-learned-item-meta text-muted', truncateStr(metaParts.join(' · '), 120), ownerDoc));
        }

        const actions = el('div', 'd-flex align-items-center gap-1 flex-shrink-0', null, ownerDoc);
        if (typeof store.setLearnedInstructionScope === 'function') {
          const toggleBtn = el(
            'button',
            'btn btn-outline-secondary btn-xs agent-learned-scope-btn',
            isProject ? '→ Personal' : '→ Project ARC',
            ownerDoc
          );
          toggleBtn.type = 'button';
          toggleBtn.title = isProject
            ? 'Move to Personal (browser localStorage only)'
            : 'Save to Project ARC (elab2arc-metadata/project-memory.json)';
          toggleBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const nextScope = isProject ? 'personal' : 'project';
            store.setLearnedInstructionScope(item.id, nextScope);
            if (typeof activeCallbacks.onProjectMemoryChange === 'function') {
              try { activeCallbacks.onProjectMemoryChange({ action: 'scope_change', id: item.id, scope: nextScope }); } catch (_) {}
            }
            renderLearnedPreferences();
          });
          actions.appendChild(toggleBtn);
        }

        const delBtn = el('button', 'agent-learned-delete-btn', '×', ownerDoc);
        delBtn.type = 'button';
        delBtn.title = 'Delete this learned instruction';
        if (typeof delBtn.setAttribute === 'function') delBtn.setAttribute('aria-label', 'Delete learned instruction');
        delBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (typeof store.deleteLearnedInstruction === 'function') {
            store.deleteLearnedInstruction(item.id);
          }
          if (isProject && typeof activeCallbacks.onProjectMemoryChange === 'function') {
            try { activeCallbacks.onProjectMemoryChange({ action: 'delete', id: item.id, scope: 'project' }); } catch (_) {}
          }
          renderLearnedPreferences();
        });
        actions.appendChild(delBtn);

        row.append(body, actions);
        return row;
      });
      listEl.replaceChildren(note, ...rows);
      if (details) details.classList.remove('d-none');
    }

    function renderSessionChanges(session) {
      const container = q('agentChangesContainer');
      const badge = q('agentChangesCountBadge');
      const details = q('agentChangesDetails');
      if (!container) return;

      if (session && (session.diffHtml || session.fileUrl)) {
        const entryLabel = session.entryId
          ? `${session.entryType === 'resource' ? 'Resource' : 'Entry'} #${session.entryId}`
          : '';
        const card = buildChangeCard({
          title: session.title || session.assayId || session.key,
          entryLabel,
          fileUrl: session.fileUrl || '',
          diffHtml: session.diffHtml || ''
        }, getDoc());
        container.replaceChildren(card);
        if (badge) badge.textContent = '1';
        if (details) details.classList.remove('d-none');
        return;
      }

      container.replaceChildren();
      if (badge) badge.textContent = '0';
      if (details) {
        details.classList.add('d-none');
        details.open = false;
      }
    }

    function loadSession(sessionKey) {
      const store = getStore();
      const session = sessionKey && typeof store.getSession === 'function'
        ? store.getSession(sessionKey)
        : null;
      if (!session) return null;

      viewedSessionKey = session.key;
      if (typeof store.setActiveKey === 'function') store.setActiveKey(session.key);
      clearQuotes();
      toolNodes.clear();

      const titleEl = q('agentRunTitle');
      if (titleEl) {
        const modelPart = session.model ? ` · ${session.model}` : '';
        titleEl.textContent = `${session.title || session.assayId || session.key}${modelPart}`;
      }

      const meta = statusMetaFor(session.status);
      const cachedBadge = sessionBadges.get(session.key);
      if (cachedBadge && cachedBadge.status === session.status) {
        setStatusBadge(cachedBadge.text, cachedBadge.variant);
      } else {
        setStatusBadge(meta.label, meta.badge);
      }

      const feed = q('agentTimelineFeed');
      if (feed) {
        const ownerDoc = getDoc();
        const items = Array.isArray(session.timeline) ? session.timeline.slice(-MAX_TIMELINE_NODES) : [];
        const activeToolMap = (isRunning && runSessionKey === session.key) ? toolNodes : null;
        const nodes = items.map((item) => buildTimelineNode(item, ownerDoc, activeToolMap)).filter(Boolean);
        feed.replaceChildren(...nodes);
        feed.scrollTop = feed.scrollHeight;
      }

      streamBuffer = String(session.streamText || '');
      flushStreamBox();
      updatePromptPreview(session.protocolText || '');

      const tablesEl = q('agentDraftTablesContainer');
      tableState.activeSheetIndex = 0;
      if (tablesEl) {
        if (session.draft) {
          renderDraftTables(tablesEl, session.draft, getTableRenderState());
        } else {
          tablesEl.replaceChildren();
        }
      }

      renderSessionChanges(session);
      renderEntrySwitcher();
      setControlsEnabled(isRunning);

      if (typeof activeCallbacks.onSwitchEntry === 'function') {
        try { activeCallbacks.onSwitchEntry(session); } catch (_) {}
      }
      return session;
    }

    function enterPostConversionMode(sessionKey) {
      const store = getStore();
      renderEntrySwitcher();
      renderLearnedPreferences();
      if (isRunning) return;

      const targetKey = sessionKey
        || viewedSessionKey
        || (typeof store.getActiveKey === 'function' ? store.getActiveKey() : null)
        || (typeof store.listSessions === 'function' ? store.listSessions()[0]?.key : null);

      if (targetKey) {
        const s = typeof store.getSession === 'function' ? store.getSession(targetKey) : null;
        if (s && targetKey !== viewedSessionKey) {
          loadSession(targetKey);
          return;
        }
        if (s) {
          viewedSessionKey = targetKey;
          updatePromptPreview(s.protocolText || '');
          const tablesEl = q('agentDraftTablesContainer');
          if (tablesEl && s.draft && tablesEl.children.length === 0) {
            renderDraftTables(tablesEl, s.draft, getTableRenderState());
          }
          if (s.diffHtml || s.fileUrl) {
            const changesEl = q('agentChangesContainer');
            if (changesEl && changesEl.children.length === 0) {
              renderSessionChanges(s);
            }
          }
        }
      }
      setControlsEnabled(false);
    }

    function flashSelectHintOnQuoteBtn(btn, defaultLabel) {
      if (!btn) return;
      if (btn._hintTimer) clearTimeout(btn._hintTimer);
      btn.textContent = 'Select text first';
      btn.classList.add('agent-quote-empty-hint');
      const timer = setTimeout(() => {
        btn._hintTimer = null;
        btn.classList.remove('agent-quote-empty-hint');
        btn.textContent = defaultLabel;
      }, 1400);
      if (timer && typeof timer.unref === 'function') timer.unref();
      btn._hintTimer = timer;
    }

    function syncQuoteSelectionButtons() {
      const ownerDoc = getDoc();
      const streamBtn = q('agentQuoteStreamBtn');
      const promptBtn = q('agentQuotePromptBtn');
      const hasStreamSel = Boolean(extractSelectionInside(q('agentLiveStreamPre'), ownerDoc));
      const hasPromptSel = Boolean(extractSelectionInside(q('agentPromptPreviewPre'), ownerDoc));
      if (streamBtn) {
        streamBtn.classList.toggle('agent-quote-ready', hasStreamSel);
        streamBtn.classList.toggle('btn-primary', hasStreamSel);
        streamBtn.classList.toggle('btn-outline-secondary', !hasStreamSel);
      }
      if (promptBtn) {
        promptBtn.classList.toggle('agent-quote-ready', hasPromptSel);
        promptBtn.classList.toggle('btn-primary', hasPromptSel);
        promptBtn.classList.toggle('btn-outline-secondary', !hasPromptSel);
      }
    }

    function clearDomSelection(ownerDoc) {
      const win = (ownerDoc && ownerDoc.defaultView) || root;
      const sel = win && typeof win.getSelection === 'function' ? win.getSelection() : null;
      if (sel && typeof sel.removeAllRanges === 'function') {
        try { sel.removeAllRanges(); } catch (_) {}
      }
    }

    function handleQuoteStreamClick(e) {
      if (e) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
      }
      const pre = q('agentLiveStreamPre');
      const btn = q('agentQuoteStreamBtn');
      const ownerDoc = getDoc();
      const excerpt = extractSelectionInside(pre, ownerDoc) || capturedStreamSelection;
      capturedStreamSelection = '';
      if (!excerpt) {
        flashSelectHintOnQuoteBtn(btn, '💬 Quote stream');
        return;
      }
      addQuote({ kind: 'stream', text: excerpt.slice(0, MAX_QUOTE_TEXT_LEN) });
      clearDomSelection(ownerDoc);
      syncQuoteSelectionButtons();
      const input = q('agentSteerInput');
      if (input && !input.disabled && typeof input.focus === 'function') input.focus();
    }

    function handleQuotePromptClick(e) {
      if (e) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
      }
      const pre = q('agentPromptPreviewPre');
      const btn = q('agentQuotePromptBtn');
      const ownerDoc = getDoc();
      const excerpt = extractSelectionInside(pre, ownerDoc) || capturedPromptSelection;
      capturedPromptSelection = '';
      if (!excerpt) {
        flashSelectHintOnQuoteBtn(btn, '💬 Quote prompt');
        return;
      }
      addQuote({ kind: 'prompt', text: excerpt.slice(0, MAX_QUOTE_TEXT_LEN) });
      clearDomSelection(ownerDoc);
      syncQuoteSelectionButtons();
      const input = q('agentSteerInput');
      if (input && !input.disabled && typeof input.focus === 'function') input.focus();
    }

    function submitPostConvertRefine(input, queueBtn) {
      const rawText = input.value.trim();
      const quotes = pendingQuotes.slice();
      if (!rawText && quotes.length === 0) return;

      const session = getActiveViewedSession();
      const entryKey = session?.key || viewedSessionKey;
      const formattedInstruction = formatInstructionWithQuotes(rawText, quotes);

      input.value = '';
      clearQuotes();
      hideTooltip(queueBtn);

      const displayText = quotes.length > 0
        ? `✨ Refining (${quotes.length} quote${quotes.length === 1 ? '' : 's'}): ${rawText || formatQuoteChipLabel(quotes[0])}`
        : `✨ Refining: ${rawText}`;
      recordAndRenderTimelineItem(entryKey, { kind: 'user_queue', text: displayText, badge: 'Refining', ts: Date.now() }, true);
      recordUserInstructionToStore(entryKey, rawText, quotes, 'post_convert');

      const cb = activeCallbacks.onPostConvertRefine;
      if (typeof cb !== 'function') return;

      setStatusBadge('✨ Refining conversion…', 'primary');
      try {
        const ret = cb({ entryKey, instruction: rawText, quotes, formattedInstruction });
        if (ret && typeof ret.then === 'function') {
          isSubmittingRefine = true;
          input.disabled = true;
          if (queueBtn) queueBtn.disabled = true;
          ret.catch((err) => {
            const msg = String(err?.message || err || 'Refinement failed');
            recordAndRenderTimelineItem(entryKey, {
              kind: 'notice',
              variant: 'danger',
              title: '✗ Refinement failed',
              text: msg,
              ts: Date.now()
            }, true);
            setStatusBadge('✗ Refinement failed', 'danger');
          }).finally(() => {
            isSubmittingRefine = false;
            if (!isRunning) setControlsEnabled(false);
          });
        }
      } catch (err) {
        isSubmittingRefine = false;
        recordAndRenderTimelineItem(entryKey, {
          kind: 'notice',
          variant: 'danger',
          title: '✗ Refinement failed',
          text: String(err?.message || err || 'Refinement failed'),
          ts: Date.now()
        }, true);
        if (!isRunning) setControlsEnabled(false);
      }
    }

    function submitLiveSteer(input, queueBtn, intBtn, interruptNow) {
      const rawText = input.value.trim();
      const quotes = pendingQuotes.slice();
      if (!rawText && quotes.length === 0) {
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
          recordAndRenderTimelineItem(runSessionKey, {
            kind: 'notice',
            variant: 'warning',
            text: '⏸ Pause requested — LLM will pause after this turn so you can add instructions.',
            ts: Date.now()
          }, true);
          if (typeof input.focus === 'function') input.focus();
        }
        return;
      }

      const formatted = formatInstructionWithQuotes(rawText, quotes);
      input.value = '';
      clearQuotes();
      hideTooltip(interruptNow ? intBtn : queueBtn);
      recordUserInstructionToStore(runSessionKey, rawText, quotes, 'live');

      const quoteTag = quotes.length > 0 ? ` [${quotes.length} quote${quotes.length === 1 ? '' : 's'}]` : '';
      if (isPausedBetweenTurns && typeof activeSteering.resume === 'function') {
        isPausedBetweenTurns = false;
        setInterruptBtnLabel(false);
        activeSteering.resume(formatted);
        setStatusBadge('Resuming with instruction…', 'primary');
        recordAndRenderTimelineItem(runSessionKey, {
          kind: 'user_queue',
          text: `💬 Resuming with instruction${quoteTag}: ${rawText || formatted}`,
          badge: 'Applied',
          ts: Date.now()
        }, true);
        return;
      }
      if (interruptNow) {
        activeSteering.interruptAndSteer(formatted);
        setStatusBadge('Interrupting…', 'warning text-dark');
      } else {
        activeSteering.queueInstruction(formatted);
        recordAndRenderTimelineItem(runSessionKey, {
          kind: 'user_queue',
          text: `💬 Queued for next turn${quoteTag}: ${rawText || formatted}`,
          badge: 'Queued',
          ts: Date.now()
        }, true);
      }
    }

    function bindControlListeners() {
      if (!panelRoot) return;
      ensureWorkspaceDom();
      if (panelRoot.dataset.agentUiBound === '1') return;
      panelRoot.dataset.agentUiBound = '1';

      const input = q('agentSteerInput');
      const queueBtn = q('agentSteerQueueBtn');
      const intBtn = q('agentSteerInterruptBtn');
      const stopBtn = q('agentStopBtn');
      const quoteStreamBtn = q('agentQuoteStreamBtn');
      const quotePromptBtn = q('agentQuotePromptBtn');
      const clearLearnedBtn = q('agentClearLearnedBtn');
      initControlTooltips();

      const submitSteer = (interruptNow) => {
        if (!input) return;
        if (isRunning && activeSteering) {
          const viewingRunning = !runSessionKey || !viewedSessionKey || viewedSessionKey === runSessionKey;
          if (!viewingRunning) return;
          submitLiveSteer(input, queueBtn, intBtn, interruptNow);
          return;
        }
        if (canRefineActiveSession()) {
          submitPostConvertRefine(input, queueBtn);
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
      if (quoteStreamBtn) {
        quoteStreamBtn.addEventListener('mousedown', (e) => {
          if (e) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
          }
          capturedStreamSelection = extractSelectionInside(q('agentLiveStreamPre'), getDoc());
        });
        quoteStreamBtn.addEventListener('click', handleQuoteStreamClick);
      }
      if (quotePromptBtn) {
        quotePromptBtn.addEventListener('mousedown', (e) => {
          if (e) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
          }
          capturedPromptSelection = extractSelectionInside(q('agentPromptPreviewPre'), getDoc());
        });
        quotePromptBtn.addEventListener('click', handleQuotePromptClick);
      }
      const ownerDoc = getDoc();
      if (ownerDoc && typeof ownerDoc.addEventListener === 'function') {
        ownerDoc.addEventListener('selectionchange', syncQuoteSelectionButtons);
      }
      [q('agentLiveStreamPre'), q('agentPromptPreviewPre')].forEach((preEl) => {
        if (!preEl || typeof preEl.addEventListener !== 'function') return;
        preEl.addEventListener('mouseup', syncQuoteSelectionButtons);
        preEl.addEventListener('keyup', syncQuoteSelectionButtons);
      });
      const fullscreenBtn = q('statusModalFullscreenBtn');
      if (fullscreenBtn && fullscreenBtn.dataset.fsBound !== '1') {
        fullscreenBtn.dataset.fsBound = '1';
        fullscreenBtn.addEventListener('click', () => {
          const dialog = q('statusModalDialog') || (ownerDoc && ownerDoc.querySelector('#statusModal .modal-dialog'));
          if (!dialog) return;
          const isFs = dialog.classList.contains('modal-fullscreen');
          dialog.classList.toggle('modal-fullscreen', !isFs);
          dialog.classList.toggle('modal-xl', isFs);
          dialog.classList.toggle('modal-fullscreen-lg-down', isFs);
          fullscreenBtn.setAttribute('aria-pressed', isFs ? 'false' : 'true');
          fullscreenBtn.textContent = isFs ? '⤢ Fullscreen' : '⤡ Compact';
        });
      }
      if (clearLearnedBtn) {
        clearLearnedBtn.addEventListener('click', (e) => {
          if (e) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
          }
          const store = getStore();
          if (typeof store.clearLearnedInstructions === 'function') {
            store.clearLearnedInstructions();
          }
          renderLearnedPreferences();
        });
      }
    }

    function updateStoredToolEnd(targetKey, toolKey, update) {
      if (!targetKey) return;
      const store = getStore();
      const s = typeof store.getSession === 'function' ? store.getSession(targetKey) : null;
      if (!s || !Array.isArray(s.timeline)) return;
      const nextTimeline = s.timeline.slice();
      for (let i = nextTimeline.length - 1; i >= 0; i--) {
        if (nextTimeline[i]?.kind === 'tool' && nextTimeline[i].id === toolKey) {
          nextTimeline[i] = { ...nextTimeline[i], ...update };
          if (typeof store.upsertSession === 'function') {
            store.upsertSession(targetKey, { timeline: nextTimeline });
          }
          break;
        }
      }
    }

    function isViewingActiveRun() {
      return !runSessionKey || !viewedSessionKey || viewedSessionKey === runSessionKey;
    }

    function handleRunStartEvent(ev) {
      runStartTs = ev.ts || Date.now();
      isPausedBetweenTurns = false;
      const viewing = isViewingActiveRun();
      const badgeText = ev.mode === 'oneshot'
        ? 'Running · Fast (one-shot)'
        : `Running · Turn 1/${ev.maxTurns || 8}`;
      const store = getStore();
      if (runSessionKey) {
        sessionBadges.set(runSessionKey, { status: 'running', text: badgeText, variant: 'primary' });
      }
      if (runSessionKey && typeof store.upsertSession === 'function') {
        const existing = typeof store.getSession === 'function' ? store.getSession(runSessionKey) : null;
        store.upsertSession(runSessionKey, {
          title: ev.title || ev.assayId || existing?.title || 'Protocol',
          assayId: ev.assayId || existing?.assayId || '',
          model: ev.model || existing?.model || '',
          mode: ev.mode || existing?.mode || '',
          status: 'running',
          startedAt: runStartTs
        });
      }
      if (viewing) {
        setInterruptBtnLabel(false);
        ensureStreamExpanded();
        const titleEl = q('agentRunTitle');
        if (titleEl) {
          const modelPart = ev.model ? ` · ${ev.model}` : '';
          titleEl.textContent = `${ev.title || ev.assayId || 'Protocol'}${modelPart}`;
        }
        setStatusBadge(badgeText, 'primary');
      }
      renderEntrySwitcher();
    }

    function handleToolEndEvent(ev) {
      const toolKey = ev.id || `${ev.turn}:${ev.name}`;
      const hasWarn = Array.isArray(ev.warnings) && ev.warnings.length > 0;
      const summaryLines = [];
      if (ev.summary) summaryLines.push(ev.summary);
      if (Array.isArray(ev.errors) && ev.errors.length) {
        summaryLines.push(...ev.errors.slice(0, 3).map((e) => `✗ ${e.message || e}`));
      }
      if (hasWarn) {
        summaryLines.push(...ev.warnings.slice(0, 4).map((w) => `⚠ ${w.code || ''}: ${w.message || w}`));
      }
      const status = !ev.ok ? 'error' : (hasWarn ? 'warn' : 'done');
      updateStoredToolEnd(runSessionKey, toolKey, {
        status,
        warnCount: hasWarn ? ev.warnings.length : 0,
        summaryLines
      });

      const store = getStore();
      if (ev.draft && runSessionKey && typeof store.upsertSession === 'function') {
        store.upsertSession(runSessionKey, { draft: ev.draft });
      }

      if (!isViewingActiveRun()) return;

      const ref = toolNodes.get(toolKey);
      if (ref) {
        ref.statusBadge.className = `badge bg-${!ev.ok ? 'danger' : (hasWarn ? 'warning text-dark' : 'success')}`;
        ref.statusBadge.textContent = !ev.ok ? 'Error' : (hasWarn ? `${ev.warnings.length} warn` : 'Done');
        if (summaryLines.length) {
          const ownerDoc = getDoc();
          ref.detail.classList.remove('d-none');
          ref.detail.replaceChildren(...summaryLines.map((line) => el('div', '', line, ownerDoc)));
        }
      }
      if (ev.draft) {
        const tablesEl = q('agentDraftTablesContainer');
        renderDraftTables(tablesEl, ev.draft, getTableRenderState());
      }
    }

    function handleRunEndEvent(ev) {
      const viewing = isViewingActiveRun();
      if (viewing && streamDirty) flushStreamBox();
      activeOnStopLlm = null;
      const finishedKey = runSessionKey;
      const sec = Math.max(0, Math.round(((ev.ts || Date.now()) - runStartTs) / 1000));

      let finalStatus = 'done';
      let badgeText = `Completed · ${ev.turns || 1} turns (${sec}s)`;
      let badgeVariant = 'success';
      let noticeItem = null;

      if (ev.aborted) {
        const isBatchAbort = Boolean(ev.batchAborted);
        finalStatus = 'stopped';
        badgeText = isBatchAbort ? `⏹ Stopped (${sec}s)` : `⏹ Stopped · updating ARC (${sec}s)`;
        badgeVariant = 'warning text-dark';
        noticeItem = {
          kind: 'notice',
          variant: 'warning',
          title: isBatchAbort ? `⏹ Conversion stopped immediately (${sec}s)` : `⏹ LLM extraction stopped (${sec}s)`,
          text: isBatchAbort
            ? 'Your selected entries and target ARC are preserved. Click "Restart Current Batch" or "Start Conversion" to resume.'
            : (ev.draft
              ? 'Proceeding directly to update ARC / DataHub using the latest extracted draft.'
              : 'Skipping remaining LLM progress and proceeding directly to update ARC / DataHub.'),
          mutedText: true,
          ts: ev.ts || Date.now()
        };
      } else if (ev.ok) {
        finalStatus = 'done';
      } else if (ev.mode === 'oneshot_fallback' && !ev.failed) {
        finalStatus = 'done';
        badgeText = `Fallback · ${ev.fallbackReason || 'one-shot'} (${sec}s)`;
        badgeVariant = 'warning text-dark';
      } else {
        const failDetail = String(ev.error || ev.fallbackReason || 'Model returned empty or unparseable JSON');
        finalStatus = 'failed';
        badgeText = `✗ LLM Failed (${sec}s)`;
        badgeVariant = 'danger';
        noticeItem = {
          kind: 'notice',
          variant: 'danger',
          title: `✗ LLM extraction failed (${sec}s)`,
          text: failDetail,
          detail: 'Entry will use default structure unless retried. Click "↻ Retry LLM" in the header above to run AI extraction again.',
          ts: ev.ts || Date.now()
        };
      }

      if (noticeItem) {
        recordAndRenderTimelineItem(finishedKey, noticeItem, viewing);
      }

      const store = getStore();
      if (finishedKey) {
        sessionBadges.set(finishedKey, { status: finalStatus, text: badgeText, variant: badgeVariant });
      }
      if (finishedKey && typeof store.upsertSession === 'function') {
        store.upsertSession(finishedKey, {
          status: finalStatus,
          ...(ev.draft ? { draft: ev.draft } : {}),
          updatedAt: Date.now()
        });
      }

      runSessionKey = null;
      isRunning = false;

      if (viewing) {
        setStatusBadge(badgeText, badgeVariant);
        if (ev.draft) {
          const tablesEl = q('agentDraftTablesContainer');
          renderDraftTables(tablesEl, ev.draft, getTableRenderState());
        }
      }

      renderEntrySwitcher();
      renderLearnedPreferences();

      const activeSession = getActiveViewedSession();
      if (typeof activeCallbacks.onPostConvertRefine === 'function' || isSessionRefinable(activeSession)) {
        enterPostConversionMode(viewedSessionKey);
      } else {
        setControlsEnabled(false);
      }
    }

    bindControlListeners();
    getStore();
    renderEntrySwitcher();
    renderLearnedPreferences();

    return {
      setCallbacks({ onSwitchEntry, onPostConvertRefine, onProjectMemoryChange } = {}) {
        if (onSwitchEntry !== undefined) {
          activeCallbacks.onSwitchEntry = typeof onSwitchEntry === 'function' ? onSwitchEntry : null;
        }
        if (onPostConvertRefine !== undefined) {
          activeCallbacks.onPostConvertRefine = typeof onPostConvertRefine === 'function' ? onPostConvertRefine : null;
        }
        if (onProjectMemoryChange !== undefined) {
          activeCallbacks.onProjectMemoryChange = typeof onProjectMemoryChange === 'function' ? onProjectMemoryChange : null;
        }
        setControlsEnabled(isRunning);
      },

      reset() {
        toolNodes.clear();
        streamBuffer = '';
        tableState.activeSheetIndex = 0;
        clearQuotes();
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

      recordEntryChanges({ title = '', entryLabel = '', fileUrl = '', diffHtml = '', sessionKey = '' } = {}) {
        const container = q('agentChangesContainer');
        if (!diffHtml && !fileUrl) return;

        const targetKey = sessionKey || runSessionKey || viewedSessionKey;
        const store = getStore();
        if (targetKey && typeof store.upsertSession === 'function' && typeof store.getSession === 'function' && store.getSession(targetKey)) {
          store.upsertSession(targetKey, {
            ...(diffHtml ? { diffHtml } : {}),
            ...(fileUrl ? { fileUrl } : {})
          });
        }

        if (!container) return;
        totalChangesRecorded += 1;
        const card = buildChangeCard({ title, entryLabel, fileUrl, diffHtml }, getDoc());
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

      attachRun({
        steering,
        onStopLlm,
        sessionKey,
        title,
        sourceType,
        entryType,
        entryId,
        protocolText
      } = {}) {
        bindControlListeners();
        const store = getStore();
        let resolvedKey = sessionKey ? String(sessionKey) : '';
        if (!resolvedKey && entryId !== undefined && entryId !== null && String(entryId).trim()) {
          resolvedKey = typeof store.makeSessionKey === 'function'
            ? store.makeSessionKey({ sourceType: sourceType || 'elabftw', entryType: entryType || 'experiment', entryId: String(entryId) })
            : `${sourceType || 'elabftw'}:${entryType || 'experiment'}:${entryId}`;
        }
        if (!resolvedKey) {
          resolvedKey = `run:${Date.now()}:${++anonRunSeq}`;
        }

        const existing = typeof store.getSession === 'function' ? store.getSession(resolvedKey) : null;
        const keepRecentTimeline = Boolean(
          existing
          && Array.isArray(existing.timeline)
          && existing.timeline.length > 0
          && existing.timeline[existing.timeline.length - 1]?.badge === 'Refining'
        );

        toolNodes.clear();
        streamBuffer = '';
        tableState.activeSheetIndex = 0;
        clearQuotes();
        const feed = q('agentTimelineFeed');
        if (feed) feed.replaceChildren();
        const tables = q('agentDraftTablesContainer');
        if (tables) tables.replaceChildren();

        activeSteering = steering || null;
        activeOnStopLlm = typeof onStopLlm === 'function' ? onStopLlm : null;
        isPausedBetweenTurns = false;
        isSubmittingRefine = false;
        runStartTs = Date.now();
        runSessionKey = resolvedKey;
        viewedSessionKey = resolvedKey;

        const nextProtocolText = protocolText !== undefined ? protocolText : (existing?.protocolText || '');
        const activeBatchId = typeof store.getCurrentBatchId === 'function' ? store.getCurrentBatchId() : null;
        sessionBadges.set(resolvedKey, { status: 'running', text: 'Starting…', variant: 'primary' });
        const patch = {
          status: 'running',
          ...(activeBatchId ? { batchId: activeBatchId } : {}),
          startedAt: runStartTs,
          streamText: '',
          ...(title ? { title } : {}),
          ...(sourceType ? { sourceType } : {}),
          ...(entryType ? { entryType } : {}),
          ...(entryId !== undefined && entryId !== null ? { entryId: String(entryId) } : {}),
          ...(protocolText !== undefined ? { protocolText } : {}),
          ...(!keepRecentTimeline ? { timeline: [] } : {})
        };
        if (typeof store.upsertSession === 'function') store.upsertSession(resolvedKey, patch);
        if (typeof store.setActiveKey === 'function') store.setActiveKey(resolvedKey);

        if (keepRecentTimeline && feed) {
          const ownerDoc = getDoc();
          const nodes = existing.timeline.slice(-MAX_TIMELINE_NODES).map((item) => buildTimelineNode(item, ownerDoc, toolNodes)).filter(Boolean);
          feed.replaceChildren(...nodes);
          feed.scrollTop = feed.scrollHeight;
        }
        if (existing?.draft && tables) {
          renderDraftTables(tables, existing.draft, getTableRenderState());
        }

        const titleEl = q('agentRunTitle');
        if (titleEl && (title || existing?.title)) {
          titleEl.textContent = title || existing.title;
        }

        updateStreamBox(true);
        updatePromptPreview(nextProtocolText);
        setInterruptBtnLabel(false);
        ensureStreamExpanded();
        setControlsEnabled(true);
        setStatusBadge('Starting…', 'primary');
        renderEntrySwitcher();
        renderLearnedPreferences();
      },

      handleEvent(ev) {
        if (!ev || !ev.type) return;
        const viewing = isViewingActiveRun();

        if (ev.type === 'run_start') {
          handleRunStartEvent(ev);
          return;
        }

        if (ev.type === 'run_paused') {
          if (viewing && streamDirty) flushStreamBox();
          isPausedBetweenTurns = true;
          const notice = {
            kind: 'notice',
            variant: 'warning',
            text: '⏸ Paused between turns — type instructions below and click Send / Resume, or click Stop LLM to update ARC now.',
            ts: ev.ts || Date.now()
          };
          recordAndRenderTimelineItem(runSessionKey, notice, viewing);
          if (viewing) {
            setInterruptBtnLabel(true);
            setStatusBadge('⏸ Paused · add instructions & Resume', 'warning text-dark');
            const input = q('agentSteerInput');
            if (input && typeof input.focus === 'function') input.focus();
          }
          return;
        }

        if (ev.type === 'turn_start') {
          isPausedBetweenTurns = false;
          const sec = Math.max(0, Math.round(((ev.ts || Date.now()) - runStartTs) / 1000));
          const turnItem = { kind: 'turn', turn: ev.turn, maxTurns: ev.maxTurns, elapsedSec: sec, ts: ev.ts || Date.now() };
          recordAndRenderTimelineItem(runSessionKey, turnItem, viewing);
          const store = getStore();
          if (runSessionKey && typeof store.appendStream === 'function') {
            const s = typeof store.getSession === 'function' ? store.getSession(runSessionKey) : null;
            if (s && s.streamText) {
              store.appendStream(runSessionKey, `\n--- Turn ${ev.turn}/${ev.maxTurns} ---\n`);
            }
          }
          const turnBadgeText = `Running · Turn ${ev.turn}/${ev.maxTurns}`;
          if (runSessionKey) {
            sessionBadges.set(runSessionKey, { status: 'running', text: turnBadgeText, variant: 'primary' });
          }
          if (viewing) {
            setInterruptBtnLabel(false);
            streamBuffer = '';
            updateStreamBox(true);
            setStatusBadge(turnBadgeText, 'primary');
          }
          return;
        }

        if (ev.type === 'stream_delta') {
          if (ev.delta) {
            const store = getStore();
            if (runSessionKey && typeof store.appendStream === 'function') {
              store.appendStream(runSessionKey, ev.delta);
            }
            if (viewing) {
              streamBuffer += ev.delta;
              if (streamBuffer.length > MAX_STREAM_TAIL * 2) {
                streamBuffer = streamBuffer.slice(-MAX_STREAM_TAIL);
              }
              updateStreamBox(false);
            }
          }
          return;
        }

        if (ev.type === 'user_steer') {
          if (viewing && streamDirty) flushStreamBox();
          recordAndRenderTimelineItem(runSessionKey, {
            kind: 'user_steer',
            interrupted: Boolean(ev.interrupted),
            instruction: ev.instruction || '',
            ts: ev.ts || Date.now()
          }, viewing);
          return;
        }

        if (ev.type === 'user_instruction' || ev.type === 'info') {
          const text = String(ev.message || ev.instruction || ev.text || '').trim();
          if (text) {
            recordAndRenderTimelineItem(runSessionKey, {
              kind: 'notice',
              variant: ev.type === 'user_instruction' ? 'primary' : 'info',
              text,
              ts: ev.ts || Date.now()
            }, viewing);
          }
          return;
        }

        if (ev.type === 'tool_start') {
          if (viewing && streamDirty) flushStreamBox();
          const toolKey = ev.id || `${ev.turn}:${ev.name}`;
          recordAndRenderTimelineItem(runSessionKey, {
            kind: 'tool',
            id: toolKey,
            turn: ev.turn,
            name: ev.name,
            argsPreview: ev.argsPreview || '',
            status: 'running',
            warnCount: 0,
            summaryLines: [],
            ts: ev.ts || Date.now()
          }, viewing);
          return;
        }

        if (ev.type === 'tool_end') {
          handleToolEndEvent(ev);
          return;
        }

        if (ev.type === 'run_end') {
          handleRunEndEvent(ev);
        }
      },

      loadSession,
      renderEntrySwitcher,
      enterPostConversionMode,
      renderLearnedPreferences,
      addQuote,
      clearQuotes,
      getPendingQuotes: () => pendingQuotes.slice(),
      getViewedSessionKey: () => viewedSessionKey
    };
  }

  const api = {
    MAX_TIMELINE_NODES,
    MAX_CHANGE_CARDS,
    MAX_QUOTES,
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
