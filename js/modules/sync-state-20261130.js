// =============================================================================
// SYNC STATE MODULE — canonical JSON state & HEAD diffing (no SHA-256)
// =============================================================================
//
// Every converted ELN entry writes a compact canonical JSON record into its own
// per-assay/study metadata folder inside the ARC:
//
//     <assays|studies>/<folder>/elab2arc-metadata/sync.json
//
// (Read-only fallback is kept for legacy `.elab2arc/sync/<host>/<type>-<id>.json`.)
//
// The record stores:
//   - `entry`: canonical JSON of the ELN fields consumed during conversion
//              (title, body, extra fields, owner/email, upload hashes/names/sizes)
//   - `isa`:   optional canonical JSON snapshot of the generated ARC workbook
//              (`metadata` + 2D `sheets`) for cell- and field-level diffing
//
// On subsequent checks or conversions, live inputs and newly generated Excel/JSON
// tables are compared directly against the record / Git HEAD:
//   - JSON / metadata field changes via `microdiff` (`diffJson` / `diffEntry`)
//   - Excel / ISA sheet row, column, and cell changes via `daff` (`diffSheets`)
//
// Because Git already hashes every committed file in HEAD, storing canonical JSON
// avoids duplicating Git's hashing while enabling exact field- and cell-level diffs
// and avoiding unnecessary binary `.xlsx` re-commits when zero cells changed.
//
// Each conversion commit also carries 4 standard Git trailers:
//   eLabFTW-Entry, eLabFTW-Instance, eLabFTW-Modified-At, eLabFTW-Target
//
// Pure functions + injected `fs` (memfs in browser, node:fs in Node tests).
// Exposed as window.Elab2ArcSync (browser) and module.exports (Node).

(function (root) {
  'use strict';

  const RECORD_SCHEMA = 'elab2arc-sync/2';
  const METADATA_DIR = 'elab2arc-metadata';
  const SYNC_FILENAME = 'sync.json';
  const LEGACY_SYNC_DIR = '.elab2arc/sync';
  const SYNC_DIR = METADATA_DIR;
  const ARC_SECTIONS = ['assays', 'studies', 'resources'];
  const ENTRY_TYPES = ['experiment', 'resource'];

  // ---------------------------------------------------------------------------
  // Diff library resolution (browser globals or Node require)
  // ---------------------------------------------------------------------------

  function getMicrodiff() {
    if (typeof root.microdiff === 'function') return root.microdiff;
    if (typeof require === 'function') {
      try {
        const mod = require('microdiff');
        return typeof mod === 'function' ? mod : mod.default;
      } catch (_) {
        try {
          const mod = require('../../tests/unit/node_modules/microdiff');
          return typeof mod === 'function' ? mod : mod.default;
        } catch (_2) {}
      }
    }
    throw new Error('microdiff library is not loaded');
  }

  function getDaff() {
    if (root.daff && typeof root.daff.compareTables === 'function') return root.daff;
    if (typeof require === 'function') {
      try {
        return require('daff');
      } catch (_) {
        try {
          return require('../../tests/unit/node_modules/daff');
        } catch (_2) {}
      }
    }
    throw new Error('daff library is not loaded');
  }

  function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // ---------------------------------------------------------------------------
  // Canonical JSON & ELN entry normalization
  // ---------------------------------------------------------------------------

  // Null-prototype canonical tree: sorted keys at every depth, so `__proto__`
  // keys stay safe own properties instead of mutating Object.prototype.
  function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
      const sorted = Object.create(null);
      for (const key of Object.keys(value).sort()) {
        if (value[key] !== undefined) {
          Object.defineProperty(sorted, key, {
            value: canonicalize(value[key]),
            enumerable: true,
            configurable: true,
            writable: true
          });
        }
      }
      return sorted;
    }
    return value;
  }

  function canonicalJson(value) {
    return JSON.stringify(canonicalize(value));
  }

  function parseMetadata(metadata) {
    if (metadata === null || metadata === undefined || metadata === '') return null;
    if (typeof metadata !== 'string') return metadata;
    try {
      return JSON.parse(metadata);
    } catch (_) {
      return metadata;
    }
  }

  // Output-relevant fields read by processExperiment / processUploadsAndReplaceUrls
  // and investigation contact population (tags/views/modified_at/upload comments excluded).
  function normalizeEntry(entry) {
    const e = entry || {};
    const uploads = (e.uploads || [])
      .map(u => ({
        id: u.id ?? null,
        real_name: u.real_name ?? null,
        long_name: u.long_name ?? null,
        hash: u.hash ?? null,
        hash_algorithm: u.hash_algorithm ?? null,
        filesize: u.filesize ?? null
      }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id), 'en', { numeric: true }));

    return {
      title: e.title ?? null,
      body: e.body || '',
      metadata: parseMetadata(e.metadata_decoded ?? e.metadata),
      owner: {
        fullname: e.fullname ?? null,
        firstname: e.firstname ?? null,
        lastname: e.lastname ?? null,
        orcid: e.orcid ?? null,
        team_name: e.team_name ?? null,
        email: e.owner_email || ''
      },
      uploads
    };
  }

  // ---------------------------------------------------------------------------
  // Canonical ISA / Excel workbook snapshot extraction
  // ---------------------------------------------------------------------------

  function normalizeSheetRows(rawRows) {
    const trimmed = (rawRows || []).map(row => (row || []).map(v => String(v ?? '').trim()));
    let maxRow = -1;
    let maxCol = -1;
    for (let r = 0; r < trimmed.length; r++) {
      for (let c = 0; c < trimmed[r].length; c++) {
        if (trimmed[r][c] !== '') {
          if (r > maxRow) maxRow = r;
          if (c > maxCol) maxCol = c;
        }
      }
    }
    if (maxRow < 0 || maxCol < 0) return [];
    const out = [];
    for (let r = 0; r <= maxRow; r++) {
      const row = [];
      for (let c = 0; c <= maxCol; c++) {
        row.push((trimmed[r] && trimmed[r][c]) || '');
      }
      out.push(row);
    }
    return out;
  }

  function oaText(oa) {
    if (!oa) return '';
    if (typeof oa === 'string') return oa;
    return oa.NameText || oa.Name || oa.annotationValue || '';
  }

  function extractArcMetadata(arcObject) {
    if (!arcObject) return {};
    const rawContacts = arcObject.Performers || arcObject.Contacts || [];
    const contacts = Array.from(rawContacts).map(p => ({
      FirstName: p.FirstName || p.firstName || '',
      LastName: p.LastName || p.lastName || '',
      Email: p.Email || p.email || '',
      Affiliation: p.Affiliation || p.affiliation || '',
      ORCID: p.ORCID || ''
    }));
    const rawComments = arcObject.Comments || [];
    const comments = Array.from(rawComments)
      .map(c => ({ Name: c.Name || c.name || '', Value: c.Value || c.value || '' }))
      .filter(c => c.Name !== '' || c.Value !== '');
    const meta = {
      Identifier: arcObject.Identifier || '',
      Title: arcObject.Title || '',
      Description: arcObject.Description || '',
      Contacts: contacts,
      Comments: comments
    };
    if (arcObject.MeasurementType !== undefined) meta.MeasurementType = oaText(arcObject.MeasurementType);
    if (arcObject.TechnologyType !== undefined) meta.TechnologyType = oaText(arcObject.TechnologyType);
    if (arcObject.TechnologyPlatform !== undefined) meta.TechnologyPlatform = oaText(arcObject.TechnologyPlatform);
    return meta;
  }

  function extractFsWorkbookSheets(fsWorkbook) {
    const sheets = Object.create(null);
    if (!fsWorkbook || typeof fsWorkbook.GetWorksheets !== 'function') return sheets;
    const worksheets = Array.from(fsWorkbook.GetWorksheets() || []);
    for (let i = 0; i < worksheets.length; i++) {
      const ws = worksheets[i];
      const name = ws.Name || `Sheet ${i + 1}`;
      const rows = Array.from(ws.Rows || []);
      const grid = [];
      for (let r = 0; r < rows.length; r++) {
        const cells = Array.from(rows[r].Cells || []);
        let maxCol = 0;
        for (const c of cells) {
          if (c && c.ColumnNumber > maxCol) maxCol = c.ColumnNumber;
        }
        const rowArr = new Array(maxCol).fill('');
        for (const c of cells) {
          if (c && c.ColumnNumber >= 1 && c.Value !== null && c.Value !== undefined) {
            rowArr[c.ColumnNumber - 1] = String(c.Value);
          }
        }
        grid.push(rowArr);
      }
      sheets[name] = normalizeSheetRows(grid);
    }
    return sheets;
  }

  function excelJsCellText(cell) {
    if (!cell || cell.value === null || cell.value === undefined) return '';
    if (cell.text !== undefined && cell.text !== null) return String(cell.text);
    const v = cell.value;
    if (typeof v === 'object') {
      if (v.result !== undefined) return String(v.result ?? '');
      if (Array.isArray(v.richText)) return v.richText.map(t => t.text || '').join('');
      if (v.text !== undefined) return String(v.text);
    }
    return String(v);
  }

  function extractExcelJsSnapshot(workbook) {
    const sheets = Object.create(null);
    const list = (workbook && workbook.worksheets) || [];
    for (let i = 0; i < list.length; i++) {
      const ws = list[i];
      const rowCount = ws.actualRowCount || ws.rowCount || 0;
      const colCount = ws.actualColumnCount || ws.columnCount || 0;
      const grid = [];
      for (let r = 1; r <= rowCount; r++) {
        const row = [];
        const wsRow = ws.getRow(r);
        for (let c = 1; c <= colCount; c++) {
          row.push(excelJsCellText(wsRow.getCell(c)));
        }
        grid.push(row);
      }
      sheets[ws.name || `Sheet ${i + 1}`] = normalizeSheetRows(grid);
    }
    return { type: 'xlsx', metadata: Object.create(null), sheets };
  }

  function extractIsaSnapshot(fsWorkbook, arcObject = null, isaType = null) {
    return {
      type: isaType || 'isa',
      metadata: canonicalize(extractArcMetadata(arcObject)),
      sheets: canonicalize(extractFsWorkbookSheets(fsWorkbook))
    };
  }

  // ---------------------------------------------------------------------------
  // Field-level JSON diff (microdiff) & Cell-level table diff (daff)
  // ---------------------------------------------------------------------------

  function formatDiffPath(segments) {
    return segments.map((seg, idx) => {
      if (typeof seg === 'number') return `[${seg}]`;
      return idx === 0 ? String(seg) : `.${seg}`;
    }).join('');
  }

  function diffJson(prevObj, nextObj) {
    const left = canonicalize(prevObj ?? {});
    const right = canonicalize(nextObj ?? {});
    if (JSON.stringify(left) === JSON.stringify(right)) return [];
    const md = getMicrodiff();
    return md(left, right).map(d => ({
      type: d.type,
      path: formatDiffPath(d.path),
      oldValue: d.type === 'CREATE' ? undefined : d.oldValue,
      newValue: d.type === 'REMOVE' ? undefined : d.value
    }));
  }

  function diffSingleSheet(sheetName, rawPrev, rawNext) {
    const prevRows = normalizeSheetRows(rawPrev);
    const nextRows = normalizeSheetRows(rawNext);
    if (canonicalJson(prevRows) === canonicalJson(nextRows)) return null;

    if (prevRows.length === 0) {
      return {
        sheet: sheetName,
        status: 'added',
        addedRows: nextRows.map((values, idx) => ({ row: idx + 1, values })),
        removedRows: [],
        addedCols: nextRows[0] || [],
        removedCols: [],
        cellChanges: [],
        diffRows: [['@@', ...(nextRows[0] || [])], ...nextRows.slice(1).map(r => ['+++', ...r])]
      };
    }
    if (nextRows.length === 0) {
      return {
        sheet: sheetName,
        status: 'removed',
        addedRows: [],
        removedRows: prevRows.map((values, idx) => ({ row: idx + 1, values })),
        addedCols: [],
        removedCols: prevRows[0] || [],
        cellChanges: [],
        diffRows: [['@@', ...(prevRows[0] || [])], ...prevRows.slice(1).map(r => ['---', ...r])]
      };
    }

    const daffLib = getDaff();
    const t1 = new daffLib.TableView(prevRows.map(r => [...r]));
    const t2 = new daffLib.TableView(nextRows.map(r => [...r]));
    const flags = new daffLib.CompareFlags();
    flags.show_unchanged = false;

    const align = daffLib.compareTables(t1, t2, flags).align();
    const rowOrder = align.toOrder().getList();
    let colOrder = align.meta ? align.meta.toOrder().getList() : [];
    const prevHeaders = prevRows[0] || [];
    const nextHeaders = nextRows[0] || [];

    if (colOrder.length === 0) {
      const maxCols = Math.max(prevHeaders.length, nextHeaders.length);
      colOrder = [];
      for (let i = 0; i < maxCols; i++) {
        colOrder.push({ l: i < prevHeaders.length ? i : -1, r: i < nextHeaders.length ? i : -1 });
      }
    }

    const addedCols = colOrder.filter(c => c.l < 0 && c.r >= 0).map(c => nextHeaders[c.r] || `Col ${c.r + 1}`);
    const removedCols = colOrder.filter(c => c.r < 0 && c.l >= 0).map(c => prevHeaders[c.l] || `Col ${c.l + 1}`);
    const addedRows = rowOrder.filter(r => r.l < 0 && r.r >= 0).map(r => ({ row: r.r + 1, values: nextRows[r.r] }));
    const removedRows = rowOrder.filter(r => r.r < 0 && r.l >= 0).map(r => ({ row: r.l + 1, values: prevRows[r.l] }));

    const cellChanges = [];
    for (const rUnit of rowOrder) {
      if (rUnit.l < 0 || rUnit.r < 0) continue;
      for (const cUnit of colOrder) {
        if (cUnit.l < 0 || cUnit.r < 0) continue;
        const oldValue = String(prevRows[rUnit.l]?.[cUnit.l] ?? '');
        const newValue = String(nextRows[rUnit.r]?.[cUnit.r] ?? '');
        if (oldValue !== newValue) {
          cellChanges.push({
            sheet: sheetName,
            row: rUnit.r + 1,
            column: nextHeaders[cUnit.r] || prevHeaders[cUnit.l] || `Col ${cUnit.r + 1}`,
            colIndex: cUnit.r + 1,
            oldValue,
            newValue
          });
        }
      }
    }

    const diffRows = [];
    new daffLib.TableDiff(align, flags).hilite(new daffLib.TableView(diffRows));

    return {
      sheet: sheetName,
      status: 'modified',
      addedRows,
      removedRows,
      addedCols,
      removedCols,
      cellChanges,
      diffRows
    };
  }

  function diffSheets(prevSheets, nextSheets) {
    const left = prevSheets || {};
    const right = nextSheets || {};
    const names = Array.from(new Set([...Object.keys(left), ...Object.keys(right)])).sort();
    const diffs = [];
    for (const name of names) {
      const sd = diffSingleSheet(name, left[name] || [], right[name] || []);
      if (sd) diffs.push(sd);
    }
    return diffs;
  }

  function diffEntry(prevEntry, nextEntry) {
    return diffJson(normalizeEntry(prevEntry), normalizeEntry(nextEntry));
  }

  function summarizeIsaDiff(metadataChanges, sheetDiffs) {
    const parts = [];
    if (metadataChanges.length) parts.push(`${metadataChanges.length} metadata field(s)`);
    for (const sd of sheetDiffs) {
      if (sd.status === 'added') parts.push(`${sd.sheet} (+sheet)`);
      else if (sd.status === 'removed') parts.push(`${sd.sheet} (-sheet)`);
      else {
        const sub = [];
        if (sd.cellChanges.length) sub.push(`~${sd.cellChanges.length} cell(s)`);
        if (sd.addedRows.length) sub.push(`+${sd.addedRows.length} row(s)`);
        if (sd.removedRows.length) sub.push(`-${sd.removedRows.length} row(s)`);
        if (sd.addedCols.length) sub.push(`+${sd.addedCols.length} col(s)`);
        if (sd.removedCols.length) sub.push(`-${sd.removedCols.length} col(s)`);
        parts.push(`${sd.sheet}: ${sub.join(', ') || 'modified'}`);
      }
    }
    return parts.join('; ') || 'No changes';
  }

  function diffIsa(prevSnapshot, nextSnapshot) {
    const metadataChanges = diffJson(prevSnapshot?.metadata || {}, nextSnapshot?.metadata || {});
    const sheetDiffs = diffSheets(prevSnapshot?.sheets || {}, nextSnapshot?.sheets || {});
    const cellChanges = sheetDiffs.flatMap(sd => sd.cellChanges || []);
    return {
      changed: metadataChanges.length > 0 || sheetDiffs.length > 0,
      metadataChanges,
      sheetDiffs,
      cellChanges,
      summary: summarizeIsaDiff(metadataChanges, sheetDiffs)
    };
  }

  // Safely escape every cell before inserting into DOM (untrusted ELN/Excel text).
  function renderSheetDiffHtml(sheetDiff, maxRows = 120) {
    const rows = sheetDiff?.diffRows || [];
    const header = `<div class="mb-3"><h6 class="mb-1">Sheet: <code>${escapeHtml(sheetDiff.sheet)}</code> <span class="badge bg-secondary">${escapeHtml(sheetDiff.status)}</span></h6>`;
    if (!rows.length) return header + '<p class="text-muted small">No tabular rows.</p></div>';

    const limit = Math.max(1, Number(maxRows) || 120);
    const shown = rows.slice(0, limit);
    let html = header + '<div class="table-responsive"><table class="table table-sm table-bordered mb-0" style="font-size:0.8rem;">';
    for (const row of shown) {
      const tag = String(row[0] ?? '');
      const rowCls = tag === '+++' ? 'table-success'
        : tag === '---' ? 'table-danger'
        : (tag === '->' || tag === '-->') ? 'table-warning'
        : (tag === '@@' || tag === '!') ? 'table-info fw-semibold'
        : '';
      html += `<tr class="${rowCls}">`;
      for (const cell of row) {
        html += `<td>${escapeHtml(cell ?? '')}</td>`;
      }
      html += '</tr>';
    }
    const truncNote = rows.length > limit
      ? `<div class="small text-muted mt-1">Showing first ${limit} of ${rows.length} sheet diff rows.</div>`
      : '';
    return html + `</table>${truncNote}</div></div>`;
  }

  function renderJsonDiffHtml(changes, leftLabel = 'HEAD', rightLabel = 'Current', maxRows = 100) {
    if (!changes || changes.length === 0) {
      return '<p class="text-muted small mb-0">No JSON / metadata field changes vs. HEAD.</p>';
    }
    const fmt = v => {
      if (v === undefined) return '';
      const raw = typeof v === 'string' ? v : JSON.stringify(v);
      const clipped = raw && raw.length > 240 ? `${raw.slice(0, 237)}...` : raw;
      return escapeHtml(clipped);
    };
    const badgeCls = t => t === 'CREATE' ? 'bg-success' : t === 'REMOVE' ? 'bg-danger' : 'bg-warning text-dark';
    const shown = changes.slice(0, maxRows);
    const body = shown.map(c => `<tr>
      <td><code>${escapeHtml(c.path)}</code></td>
      <td><span class="badge ${badgeCls(c.type)}">${escapeHtml(c.type)}</span></td>
      <td>${fmt(c.oldValue)}</td>
      <td>${fmt(c.newValue)}</td>
    </tr>`).join('');
    const truncNote = changes.length > maxRows
      ? `<div class="small text-muted mt-1">Showing first ${maxRows} of ${changes.length} field changes.</div>`
      : '';
    return `<div class="table-responsive mb-2"><table class="table table-sm table-bordered mb-0" style="font-size:0.8rem;">
      <thead><tr><th>Field Path</th><th>Change</th><th>${escapeHtml(leftLabel)}</th><th>${escapeHtml(rightLabel)}</th></tr></thead>
      <tbody>${body}</tbody>
    </table>${truncNote}</div>`;
  }

  function renderIsaDiffHtml(isaDiff) {
    if (!isaDiff || !isaDiff.changed) {
      return '<div class="alert alert-success py-2 small mb-0">No metadata or cell changes compared to HEAD.</div>';
    }
    const parts = [`<div class="alert alert-warning py-2 small mb-2"><strong>Changes vs. HEAD:</strong> ${escapeHtml(isaDiff.summary)}</div>`];
    const metaChanges = Array.isArray(isaDiff.metadataChanges) ? isaDiff.metadataChanges : [];
    const sheetDiffs = Array.isArray(isaDiff.sheetDiffs) ? isaDiff.sheetDiffs : [];
    if (metaChanges.length) {
      parts.push('<h6 class="mb-1">ISA Metadata Fields</h6>' + renderJsonDiffHtml(metaChanges));
    }
    for (const sd of sheetDiffs) {
      parts.push(renderSheetDiffHtml(sd));
    }
    return parts.join('');
  }

  // ---------------------------------------------------------------------------
  // Instance URLs & ARC sync record paths
  // ---------------------------------------------------------------------------

  function instanceBaseUrl(instanceUrl) {
    const raw = String(instanceUrl || '').trim();
    if (!raw) throw new Error('eLabFTW instance URL is missing');
    let parsed;
    try {
      parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch (_) {
      throw new Error(`Invalid eLabFTW instance URL: ${raw}`);
    }
    let pathname = parsed.pathname.replace(/\/api\/v\d+\/?$/i, '/');
    if (!pathname.endsWith('/')) pathname += '/';
    return `${parsed.protocol}//${parsed.host}${pathname}`;
  }

  function instanceKey(instanceUrl) {
    const u = new URL(instanceBaseUrl(instanceUrl));
    const slug = (u.host + u.pathname.replace(/\/$/, ''))
      .replace(/[^A-Za-z0-9.-]/g, c => '_' + c.charCodeAt(0).toString(16).padStart(2, '0'));
    const scheme = u.protocol === 'https:' ? '' : '~' + u.protocol.slice(0, -1);
    if (!slug || /^\.+$/.test(slug)) {
      throw new Error(`Invalid eLabFTW host key: ${u.host}`);
    }
    return slug + scheme;
  }

  function normalizeEntryType(entryType) {
    const raw = String(entryType || 'experiment').toLowerCase().trim();
    if (raw === 'experiments' || raw === 'experiment') return 'experiment';
    if (raw === 'items' || raw === 'resources' || raw === 'resource') return 'resource';
    throw new Error(`Unknown eLabFTW entry type: ${entryType}`);
  }

  function canonicalId(id) {
    const text = String(id ?? '').trim();
    if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) {
      throw new Error(`Invalid eLabFTW id: ${id}`);
    }
    return Number(text);
  }

  function legacyRecordRelativePath(instance, entryType, id) {
    return `${LEGACY_SYNC_DIR}/${instanceKey(instance)}/${normalizeEntryType(entryType)}-${canonicalId(id)}.json`;
  }

  function syncRecordPathForTarget(targetPath) {
    const t = normalizeTarget(targetPath);
    if (!isSafeTarget(t)) throw new Error(`Invalid ARC target path for sync record: ${targetPath}`);
    return `${t}/${METADATA_DIR}/${SYNC_FILENAME}`;
  }

  function recordRelativePath(instanceOrTarget, entryType, id, targetPath) {
    if (arguments.length === 1) {
      return syncRecordPathForTarget(instanceOrTarget);
    }
    if (targetPath && isSafeTarget(normalizeTarget(targetPath))) {
      return syncRecordPathForTarget(targetPath);
    }
    return legacyRecordRelativePath(instanceOrTarget, entryType, id);
  }

  function joinPath(gitRoot, relativePath) {
    return String(gitRoot).replace(/\/+$/, '') + '/' + String(relativePath).replace(/^\/+/, '');
  }

  function entryUrl(instance, entryType, id) {
    const page = normalizeEntryType(entryType) === 'resource' ? 'database.php' : 'experiments.php';
    return `${instanceBaseUrl(instance)}${page}?mode=view&id=${id}`;
  }

  // ---------------------------------------------------------------------------
  // Sync records
  // ---------------------------------------------------------------------------

  function buildRecord({ instance, entryType, entry, targetPath, isa, tool, llm, llmRequested, llmModel, llmModelRequested, llmProvider, convertedAt }) {
    const type = normalizeEntryType(entryType);
    let id;
    try {
      id = canonicalId(entry && entry.id);
    } catch (_) {
      throw new Error(`Cannot record eLabFTW ${type} without a numeric id: ${entry && entry.id}`);
    }
    const record = {
      schema: RECORD_SCHEMA,
      source: {
        instance: instanceBaseUrl(instance),
        type,
        id,
        elabid: entry.elabid ?? null,
        url: entryUrl(instance, type, id)
      },
      entry: canonicalize(normalizeEntry(entry)),
      isa: isa ? canonicalize(isa) : null,
      sourceModifiedAt: entry.modified_at ?? null,
      target: normalizeTarget(targetPath),
      convertedAt: convertedAt || new Date().toISOString(),
      tool: tool || 'elab2ARC',
      llm: Boolean(llm),
      llmRequested: Boolean(llmRequested)
    };
    const cleanModel = llmModel != null ? String(llmModel).trim() : '';
    const cleanModelReq = llmModelRequested != null ? String(llmModelRequested).trim() : '';
    const cleanProvider = llmProvider != null ? String(llmProvider).trim() : '';
    if (cleanModel) record.llmModel = cleanModel;
    if (cleanModelReq) record.llmModelRequested = cleanModelReq;
    if (cleanProvider) record.llmProvider = cleanProvider;
    return record;
  }

  // Returns JSON text from `record.entry` without extra spaces for canonical compare,
  // while serializeRecord uses readable 2-space indent for clean native `git diff`.
  function serializeRecord(record) {
    return JSON.stringify(canonicalize(record), null, 2) + '\n';
  }

  function parseRecord(text) {
    const record = JSON.parse(text);
    if (!record || !record.source) throw new Error('Not an elab2arc sync record');
    if (record.schema === RECORD_SCHEMA && record.entry && typeof record.entry === 'object') {
      return record;
    }
    // Legacy v1 SHA record: parse safely so check/sync marks it 'changed' and upgrades to v2.
    if (record.schema === 'elab2arc-sync/1' && record.fingerprint) {
      return { ...record, entry: null, isa: null };
    }
    throw new Error('Not an elab2arc sync record');
  }

  async function writeRecord(fs, gitRoot, record) {
    const relativePath = (record.target && isSafeTarget(normalizeTarget(record.target)))
      ? syncRecordPathForTarget(record.target)
      : legacyRecordRelativePath(record.source.instance, record.source.type, record.source.id);
    const fullPath = joinPath(gitRoot, relativePath);
    await fs.promises.mkdir(fullPath.slice(0, fullPath.lastIndexOf('/')), { recursive: true });
    await fs.promises.writeFile(fullPath, serializeRecord(record));
    return relativePath;
  }

  async function readRecord(fs, gitRoot, instance, entryType, id, targetPath) {
    const base = instanceBaseUrl(instance);
    const type = normalizeEntryType(entryType);
    const numId = canonicalId(id);

    // 1. Direct check in target's elab2arc-metadata/sync.json when targetPath is known
    if (targetPath && isSafeTarget(normalizeTarget(targetPath))) {
      const directRel = syncRecordPathForTarget(targetPath);
      const directFull = joinPath(gitRoot, directRel);
      try {
        const text = await fs.promises.readFile(directFull, 'utf8');
        const rec = parseRecord(String(text));
        if (rec.source.instance === base && rec.source.type === type && Number(rec.source.id) === numId) {
          return rec;
        }
      } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error;
      }
    }

    // 2. Scan all per-folder elab2arc-metadata/sync.json (plus legacy .elab2arc/sync/ fallback)
    const { records, invalid } = await readAllRecords(fs, gitRoot);
    const found = records.find(r =>
      r.source.instance === base && r.source.type === type && Number(r.source.id) === numId
    );
    if (found) return found;

    // 3. Check if a broken file exists at the legacy path for this entry
    const legacyRel = legacyRecordRelativePath(instance, entryType, id);
    const legacyInvalid = invalid.find(inv => inv.path === legacyRel);
    if (legacyInvalid) throw new Error(legacyInvalid.error);

    // Also check if legacy path holds a record for a different entry (spoofed/mismatched)
    const legacyFull = joinPath(gitRoot, legacyRel);
    try {
      const text = await fs.promises.readFile(legacyFull, 'utf8');
      const rec = parseRecord(String(text));
      if (rec.source.instance !== base || rec.source.type !== type || Number(rec.source.id) !== numId) {
        throw new Error(`${legacyRel} describes ${rec.source.type} ${rec.source.id} of ${rec.source.instance}`);
      }
      return rec;
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function readAllRecords(fs, gitRoot) {
    const records = [];
    const invalid = [];
    const seenKeys = new Set();
    const recordKey = (r) => `${r.source.instance}|${r.source.type}|${Number(r.source.id)}`;

    // 1. Primary: <assays|studies|resources>/<folder>/elab2arc-metadata/sync.json
    for (const section of ARC_SECTIONS) {
      const sectionFull = joinPath(gitRoot, section);
      let folders;
      try {
        folders = await fs.promises.readdir(sectionFull);
      } catch (error) {
        if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) continue;
        throw error;
      }
      for (const folder of folders.map(String).sort()) {
        const syncRel = `${section}/${folder}/${METADATA_DIR}/${SYNC_FILENAME}`;
        const syncFull = joinPath(gitRoot, syncRel);
        let text;
        try {
          text = await fs.promises.readFile(syncFull, 'utf8');
        } catch (error) {
          if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) continue;
          throw error;
        }
        try {
          const rec = parseRecord(String(text));
          seenKeys.add(recordKey(rec));
          records.push(rec);
        } catch (error) {
          invalid.push({ path: syncRel, error: error.message });
        }
      }
    }

    // 2. Read-only fallback: legacy .elab2arc/sync/<host>/*.json
    const syncRoot = joinPath(gitRoot, LEGACY_SYNC_DIR);
    let hosts;
    try {
      hosts = await fs.promises.readdir(syncRoot);
    } catch (error) {
      if (error && error.code === 'ENOENT') return { records, invalid };
      throw error;
    }
    for (const host of hosts.map(String).sort()) {
      const hostDir = `${syncRoot}/${host}`;
      if (!(await fs.promises.stat(hostDir)).isDirectory()) continue;
      for (const name of (await fs.promises.readdir(hostDir)).map(String).sort()) {
        if (!name.endsWith('.json')) continue;
        const path = `${LEGACY_SYNC_DIR}/${host}/${name}`;
        try {
          const rec = parseRecord(String(await fs.promises.readFile(`${hostDir}/${name}`, 'utf8')));
          const key = recordKey(rec);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            records.push(rec);
          }
        } catch (error) {
          invalid.push({ path, error: error.message });
        }
      }
    }
    return { records, invalid };
  }

  async function directoryExists(fs, fullPath) {
    try {
      return (await fs.promises.stat(fullPath)).isDirectory();
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Comparison & status classification
  // ---------------------------------------------------------------------------

  // `liveEntry` is a raw or normalized entry object, or null when missing upstream.
  function classify(record, liveEntry, targetExists) {
    if (liveEntry === null) {
      return record ? 'deleted' : 'not-found';
    }
    if (!record) return 'new';
    if (record.schema !== RECORD_SCHEMA || !record.entry) return 'changed';
    if (canonicalJson(record.entry) !== canonicalJson(normalizeEntry(liveEntry))) return 'changed';
    if (!targetExists) return 'missing';
    return 'unchanged';
  }

  function needsConversion(status) {
    return status === 'new' || status === 'changed' || status === 'missing' ||
      status === 'retargeted' || status === 'invalid-record';
  }

  function isSafeTarget(target) {
    const t = String(target || '');
    return t !== '' && !t.startsWith('/') && !t.includes('\\') &&
      !t.split('/').some(segment => segment === '..' || segment === '.' || segment === '');
  }

  function normalizeTarget(targetPath) {
    return String(targetPath || '').replace(/^\/+|\/+$/g, '');
  }

  async function checkEntry(fs, gitRoot, instance, entryType, entry, expectedTarget, preloaded) {
    const liveNorm = normalizeEntry(entry);
    let record;
    if (preloaded && preloaded.hasRecord) {
      record = preloaded.record || null;
    } else {
      try {
        record = await readRecord(fs, gitRoot, instance, entryType, entry.id, expectedTarget);
      } catch (error) {
        if (error && error.code !== undefined) throw error;
        return { status: 'invalid-record', record: null, liveEntry: liveNorm, changes: [], needsConversion: true, error: error.message };
      }
    }
    const targetExists = record && isSafeTarget(record.target)
      ? await directoryExists(fs, joinPath(gitRoot, record.target))
      : false;
    let status = classify(record, entry, targetExists);
    if (status === 'unchanged' && expectedTarget !== undefined && expectedTarget !== null &&
        normalizeTarget(expectedTarget) !== normalizeTarget(record.target)) {
      status = 'retargeted';
    }
    const changes = (status === 'changed' && record && record.entry)
      ? diffJson(record.entry, liveNorm)
      : [];
    return { status, record, liveEntry: liveNorm, changes, needsConversion: needsConversion(status) };
  }

  async function mapWithConcurrency(items, concurrency, worker) {
    const limit = Math.max(1, Math.min(Number(concurrency) || 4, items.length || 1));
    const results = new Array(items.length);
    let nextIndex = 0;
    const runners = Array.from({ length: limit }, async () => {
      while (nextIndex < items.length) {
        const idx = nextIndex++;
        results[idx] = await worker(items[idx], idx);
      }
    });
    await Promise.all(runners);
    return results;
  }

  async function collectStatuses({
    fs,
    gitRoot,
    instance,
    fetchEntry,
    extraEntries = [],
    expectedTargetFor,
    onlySelected = false,
    preloadedRecords = null,
    skipFetchForNew = false,
    concurrency = 4
  }) {
    const base = instanceBaseUrl(instance);
    const { records, invalid } = preloadedRecords
      ? {
          records: Array.isArray(preloadedRecords.records) ? preloadedRecords.records : [],
          invalid: Array.isArray(preloadedRecords.invalid) ? preloadedRecords.invalid : []
        }
      : await readAllRecords(fs, gitRoot);

    const ownRecords = records.filter(r => r && r.source && r.source.instance === base);
    const keyOf = (type, id) => `${normalizeEntryType(type)}-${String(id).trim()}`;

    const ownPrefix = `${LEGACY_SYNC_DIR}/${instanceKey(instance)}/`;
    const invalidKeySet = new Set();
    const recoverable = [];
    for (const inv of invalid) {
      const p = inv && inv.path ? String(inv.path) : '';
      const match = p.startsWith(ownPrefix) && p.slice(ownPrefix.length).match(/^(experiment|resource)-([1-9]\d*)\.json$/);
      if (match) {
        const k = keyOf(match[1], match[2]);
        invalidKeySet.add(k);
        recoverable.push({ type: match[1], id: Number(match[2]) });
      }
    }

    const checkOne = async (type, id, record) => {
      const normType = normalizeEntryType(type);
      const numId = Number(id);
      const k = keyOf(normType, numId);
      const row = { type: normType, id: numId, title: null, record: record || null, changes: [] };

      // Fast path for silent background checks: entries with no ARC record (and not corrupt)
      // are guaranteed 'new' without spending an eLabFTW HTTP round-trip.
      if (skipFetchForNew && !record && !invalidKeySet.has(k)) {
        row.status = 'new';
        row.needsConversion = true;
        return row;
      }

      try {
        const entry = await fetchEntry(row.type, row.id);
        if (entry === null) {
          row.status = classify(record || null, null, false);
        } else {
          const expected = expectedTargetFor ? expectedTargetFor(row.type, entry) : undefined;
          const preloaded = !invalidKeySet.has(k) ? { hasRecord: true, record: record || null } : undefined;
          const result = await checkEntry(fs, gitRoot, instance, row.type, entry, expected, preloaded);
          row.status = result.status;
          row.changes = result.changes || [];
          row.title = entry.title ?? null;
          row.sourceModifiedAt = entry.modified_at ?? null;
        }
      } catch (error) {
        row.status = 'error';
        row.error = error && error.message ? error.message : String(error);
      }
      row.needsConversion = needsConversion(row.status);
      return row;
    };

    if (onlySelected && extraEntries.length > 0) {
      const recordByKey = new Map();
      for (const record of ownRecords) {
        recordByKey.set(keyOf(record.source.type, record.source.id), record);
      }
      const seen = new Set();
      const tasks = [];
      for (const { type, id } of extraEntries) {
        const key = keyOf(type, id);
        if (seen.has(key)) continue;
        seen.add(key);
        tasks.push({ type, id, record: recordByKey.get(key) || null });
      }
      const rows = await mapWithConcurrency(tasks, concurrency, (t) => checkOne(t.type, t.id, t.record));
      return { rows, invalid, arcRecords: ownRecords };
    }

    const seen = new Set();
    const otherInstanceRows = [];
    const tasks = [];
    for (const record of records) {
      const key = keyOf(record.source.type, record.source.id);
      if (record.source.instance !== base) {
        otherInstanceRows.push({
          type: record.source.type, id: record.source.id, title: null, record, changes: [],
          status: 'other-instance', needsConversion: false
        });
        continue;
      }
      seen.add(key);
      tasks.push({ type: record.source.type, id: record.source.id, record });
    }

    for (const { type, id } of [...recoverable, ...extraEntries]) {
      const key = keyOf(type, id);
      if (seen.has(key)) continue;
      seen.add(key);
      tasks.push({ type, id, record: null });
    }

    const checkedRows = await mapWithConcurrency(tasks, concurrency, (t) => checkOne(t.type, t.id, t.record));
    return { rows: [...checkedRows, ...otherInstanceRows], invalid, arcRecords: ownRecords };
  }

  // ---------------------------------------------------------------------------
  // Git trailers (4 trailers — no duplicate hash)
  // ---------------------------------------------------------------------------

  function trailerValue(value) {
    return String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  }

  function buildTrailers(record) {
    const pairs = [
      ['eLabFTW-Entry', `${record.source.type}/${record.source.id}`],
      ['eLabFTW-Instance', record.source.instance]
    ];
    if (record.sourceModifiedAt) pairs.push(['eLabFTW-Modified-At', record.sourceModifiedAt]);
    if (record.target) pairs.push(['eLabFTW-Target', record.target]);
    return pairs.map(([key, value]) => `${key}: ${trailerValue(value)}`).join('\n');
  }

  function appendTrailers(message, record) {
    return String(message).replace(/\s+$/, '') + '\n\n' + buildTrailers(record) + '\n';
  }

  function parseTrailers(message) {
    const paragraphs = String(message).trim().split(/\n\s*\n/);
    const last = paragraphs[paragraphs.length - 1] || '';
    const trailers = {};
    for (const line of last.split('\n')) {
      const match = line.match(/^(eLabFTW-[A-Za-z-]+):\s*(.*)$/);
      if (match) trailers[match[1]] = match[2];
    }
    return trailers;
  }

  const api = {
    RECORD_SCHEMA,
    METADATA_DIR,
    SYNC_FILENAME,
    LEGACY_SYNC_DIR,
    SYNC_DIR,
    ENTRY_TYPES,
    canonicalize,
    canonicalJson,
    normalizeEntry,
    extractIsaSnapshot,
    extractExcelJsSnapshot,
    diffJson,
    diffEntry,
    diffSheets,
    diffIsa,
    renderSheetDiffHtml,
    renderJsonDiffHtml,
    renderIsaDiffHtml,
    instanceBaseUrl,
    instanceKey,
    normalizeEntryType,
    syncRecordPathForTarget,
    legacyRecordRelativePath,
    recordRelativePath,
    entryUrl,
    buildRecord,
    serializeRecord,
    parseRecord,
    writeRecord,
    readRecord,
    readAllRecords,
    classify,
    needsConversion,
    checkEntry,
    collectStatuses,
    buildTrailers,
    appendTrailers,
    parseTrailers
  };

  root.Elab2ArcSync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
