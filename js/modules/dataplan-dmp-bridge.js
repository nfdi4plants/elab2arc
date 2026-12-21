// =============================================================================
// DATAPLAN DMP BRIDGE + IN-BROWSER WEBMCP & CHROME DEVTOOLS/PLAYWRIGHT FACADE
// =============================================================================
// Connects elab2ARC directly from the browser to the stateless DataPLAN MCP
// server (https://mcp.dataplan.top/mcp over CORS) with ZERO remote Docker and
// ZERO credential transmission:
//   - Reads/writes resources/dmp/{dataplan.json,madmp.json,dmp-report.md} in memfs
//   - Extracts DMP MI-standard & ontology guidance for Elab2ArcAgent
//   - Builds PII-safe ArcIsaProfile JSON directly from memfs ISA workbooks
//   - Calls check_arc_against_dmp / render_dmp / validate_and_convert_madmp /
//     audit_dmp_completeness directly via browser fetch()
//   - Exposes secret-scrubbed window.Elab2ArcMCP (for Chrome DevTools MCP /
//     Playwright MCP) and registers W3C WebMCP tools on navigator.modelContext
// =============================================================================

(function (root) {
  'use strict';

  const DEFAULT_DATAPLAN_MCP_URL = 'https://mcp.dataplan.top/mcp';
  const MCP_URL_STORAGE_KEY = 'elab2arc_dataplan_mcp_url';
  const MCP_PROTOCOL_VERSION = '2026-07-28';
  const MAX_SHEET_ROWS = 200;
  const MAX_STUDY_WORKBOOKS = 10;
  const MAX_ASSAY_WORKBOOKS = 15;
  const MAX_DMP_HASH_BYTES = 128 * 1024;
  const MAX_LIVE_AGENT_EVENTS = 40;

  const MI_STANDARD_GUIDANCE = {
    check_miappe: {
      name: 'MIAPPE v1.1 (Plant Phenotyping)',
      requiredFields: ['Organism (NCBITaxon)', 'Genotype/Accession/Cultivar', 'Observation unit (plant/plot/pot)', 'Growth facility/Environment (ENVO/PECO)', 'Measured trait (TO/PO/PATO)'],
      ontologies: ['NCBITaxon', 'PO', 'TO', 'PECO', 'ENVO', 'PATO', 'UO', 'MIAPPE', 'DPBO']
    },
    check_minseqe: {
      name: 'MinSEQe (High-Throughput Sequencing)',
      requiredFields: ['Organism (NCBITaxon)', 'Organism part/tissue (PO/UBERON)', 'Nucleic acid extraction', 'Library strategy/layout/selection', 'Sequencing instrument/platform'],
      ontologies: ['OBI', 'EFO', 'NCBITaxon', 'PO', 'UBERON', 'SO', 'UO', 'EDAM', 'DPBO']
    },
    check_miame: {
      name: 'MIAME (Microarray)',
      requiredFields: ['Organism (NCBITaxon)', 'Organism part/tissue', 'Array design/platform', 'Label/hybridization/normalization'],
      ontologies: ['OBI', 'EFO', 'NCBITaxon', 'CHEBI', 'UO']
    },
    check_miape: {
      name: 'MIAPE (Proteomics / Mass Spectrometry)',
      requiredFields: ['Organism (NCBITaxon)', 'Digestion enzyme', 'Fixed/variable modifications (UNIMOD/MOD)', 'Chromatography & MS instrument/acquisition mode'],
      ontologies: ['MS', 'MOD', 'UNIMOD', 'PRIDE', 'CHMO', 'OBI', 'NCBITaxon', 'UO', 'DPBO']
    },
    check_mmiamet: {
      name: 'MMIAMET / MSI (Metabolomics)',
      requiredFields: ['Organism (NCBITaxon)', 'Extraction solvent / sample prep', 'Chromatography/MS/NMR instrument & polarity'],
      ontologies: ['CHMO', 'MS', 'CHEBI', 'OBI', 'NCBITaxon', 'PO', 'UO', 'DPBO']
    },
    check_mixs: {
      name: 'MIxS (Genomic / Environmental Sequencing)',
      requiredFields: ['Organism (NCBITaxon)', 'Collection date', 'Geographic location (GAZ)', 'Broad-scale environment (ENVO)', 'Sequencing method/platform'],
      ontologies: ['ENVO', 'NCBITaxon', 'GAZ', 'MIxS', 'OBI', 'UO', 'DPBO']
    },
    check_rembi: {
      name: 'REMBI (Bioimaging / Microscopy)',
      requiredFields: ['Organism/Biosample', 'Imaging modality (FBbi)', 'Microscope/objective/channels', 'Pixel size/scale/voxel'],
      ontologies: ['FBbi', 'OBI', 'EFO', 'UO', 'NCBITaxon', 'PO', 'DPBO']
    }
  };

  const CANONICAL_PREFIX = {
    NCBITAXON: 'NCBITaxon',
    NCBI: 'NCBITaxon',
    FBBI: 'FBbi',
    MIXS: 'MIxS',
    OBI: 'OBI',
    UO: 'UO',
    EFO: 'EFO',
    NCIT: 'NCIT',
    ENVO: 'ENVO',
    PATO: 'PATO',
    PO: 'PO',
    TO: 'TO',
    PECO: 'PECO',
    EO: 'EO',
    CHEBI: 'CHEBI',
    DPBO: 'DPBO',
    SO: 'SO',
    GO: 'GO',
    UBERON: 'UBERON',
    CHMO: 'CHMO',
    MS: 'MS',
    MOD: 'MOD',
    UNIMOD: 'UNIMOD',
    PRIDE: 'PRIDE',
    EDAM: 'EDAM',
    SCORO: 'SCORO',
    BTO: 'BTO',
    MIAPPE: 'MIAPPE',
    GAZ: 'GAZ'
  };

  function normalizePrefix(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    return CANONICAL_PREFIX[clean.toUpperCase()] || clean;
  }

  function normalizeAccession(rawAcc, fallbackOnt) {
    const clean = String(rawAcc || '').trim();
    if (!clean) return '';
    if (/^https?:\/\//i.test(clean)) {
      let tail = clean.split('/').pop() || '';
      if (tail.includes('%')) {
        try {
          let decoded = decodeURIComponent(tail);
          if (decoded.includes('%')) decoded = decodeURIComponent(decoded);
          if (/^https?:\/\//i.test(decoded)) return normalizeAccession(decoded, fallbackOnt);
          tail = decoded;
        } catch (_) {}
      }
      tail = tail.split('#').pop() || tail;
      const colonM = tail.match(/^([A-Za-z][A-Za-z0-9_-]*):([A-Za-z0-9._]+)$/);
      if (colonM) return `${normalizePrefix(colonM[1])}:${colonM[2]}`;
      const underM = tail.match(/^([A-Za-z][A-Za-z0-9-]*)_([A-Za-z0-9.]+)$/);
      if (underM) return `${normalizePrefix(underM[1])}:${underM[2]}`;
      return clean;
    }
    const idx = clean.indexOf(':');
    if (idx > 0) {
      const p = clean.slice(0, idx);
      let rest = clean.slice(idx + 1);
      const upperP = p.toUpperCase();
      if (rest.toUpperCase().startsWith(upperP + '_') || rest.toUpperCase().startsWith(upperP + ':')) {
        rest = rest.slice(upperP.length + 1);
      }
      return `${normalizePrefix(p)}:${rest}`;
    }
    const ont = normalizePrefix(fallbackOnt);
    return ont ? `${ont}:${clean}` : clean;
  }

  function scrub(value, extraSecrets = []) {
    if (root && root.Elab2ArcAgent && typeof root.Elab2ArcAgent.scrubSecrets === 'function') {
      return root.Elab2ArcAgent.scrubSecrets(value, extraSecrets);
    }
    const secrets = new Set((extraSecrets || []).filter(s => typeof s === 'string' && s.length >= 4));
    try {
      const ls = root && root.localStorage;
      if (ls) {
        for (const k of ['elab2arc_elabtoken', 'elab2arc_datahubtoken', 'togetherAPIKey', 'elab2arc_kadi_token']) {
          const v = ls.getItem(k);
          if (v && v.length >= 4) secrets.add(v);
        }
      }
    } catch (_) {}
    const walk = (v) => {
      if (typeof v === 'string') {
        let s = v;
        for (const sec of secrets) {
          s = s.split(sec).join('***').split(encodeURIComponent(sec)).join('***');
        }
        return s
          .replace(/\b(?:glpat|ghp|github_pat|sk)-[A-Za-z0-9._-]{8,}\b/g, '***')
          .replace(/((?:elab|datahub)token=)[^&#\s"']*/gi, '$1***');
      }
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') {
        const out = {};
        for (const [k, val] of Object.entries(v)) out[k] = walk(val);
        return out;
      }
      return v;
    };
    return walk(value);
  }

  function validateMcpUrl(rawUrl) {
    const candidate = String(rawUrl || '').trim() || getConfiguredMcpUrl();
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch (_) {
      throw new Error(`Invalid DataPLAN MCP URL: ${candidate}`);
    }
    const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(isLocal && parsed.protocol === 'http:')) {
      throw new Error('DataPLAN MCP URL must use https:// (or http:// on localhost)');
    }
    if (parsed.username || parsed.password) {
      throw new Error('DataPLAN MCP URL must not contain embedded credentials');
    }
    return parsed.toString();
  }

  function getConfiguredMcpUrl() {
    try {
      const stored = root && root.localStorage && root.localStorage.getItem(MCP_URL_STORAGE_KEY);
      if (stored && stored.trim()) return stored.trim();
    } catch (_) {}
    return DEFAULT_DATAPLAN_MCP_URL;
  }

  function setConfiguredMcpUrl(url) {
    const safe = validateMcpUrl(url);
    try {
      if (root && root.localStorage) root.localStorage.setItem(MCP_URL_STORAGE_KEY, safe);
    } catch (_) {}
    return safe;
  }

  // ---------------------------------------------------------------------------
  // 1. Direct Browser CORS Client for DataPLAN MCP (Stateless Streamable HTTP)
  // ---------------------------------------------------------------------------
  let rpcCounter = 1;

  function parseMcpSsePayload(text) {
    const lines = String(text || '').split(/\r?\n/);
    let lastParsed = null;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const obj = JSON.parse(payload);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          lastParsed = obj;
        }
      } catch (_) {}
    }
    return lastParsed;
  }

  async function readMcpJsonRpcResponse(resp) {
    const contentType = String(resp && resp.headers && typeof resp.headers.get === 'function'
      ? (resp.headers.get('content-type') || '')
      : '').toLowerCase();

    let rpc = null;
    if (typeof resp.text === 'function') {
      let rawText = '';
      try {
        rawText = await resp.text();
      } catch (readErr) {
        throw new Error(`Failed to read DataPLAN MCP response body: ${readErr?.message || readErr}`);
      }
      const trimmed = String(rawText || '').trim();
      if (!trimmed) {
        throw new Error('DataPLAN MCP returned an empty response body');
      }
      if (contentType.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
        rpc = parseMcpSsePayload(trimmed);
        if (!rpc) {
          throw new Error('DataPLAN MCP returned malformed SSE payload (no valid JSON-RPC data event)');
        }
      } else {
        try {
          rpc = JSON.parse(trimmed);
        } catch (parseErr) {
          throw new Error(`DataPLAN MCP returned malformed JSON: ${parseErr.message}`);
        }
      }
    } else if (typeof resp.json === 'function') {
      try {
        rpc = await resp.json();
      } catch (parseErr) {
        throw new Error(`DataPLAN MCP returned malformed JSON: ${parseErr?.message || parseErr}`);
      }
    } else {
      throw new Error('DataPLAN MCP response does not expose text() or json()');
    }

    if (!rpc || typeof rpc !== 'object' || Array.isArray(rpc)) {
      throw new Error('DataPLAN MCP returned an invalid JSON-RPC object');
    }
    return rpc;
  }

  async function callDataplanMcpTool(toolName, args = {}, opts = {}) {
    const endpoint = validateMcpUrl(opts.mcpUrl);
    const fetchFn = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) {
      throw new Error('fetch is not available in this runtime');
    }

    const payload = {
      jsonrpc: '2.0',
      id: rpcCounter++,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: args || {},
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION,
          'io.modelcontextprotocol/clientCapabilities': {}
        }
      }
    };

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 60000;
    let timedOut = false;
    const onExternalAbort = () => {
      if (controller && !controller.signal.aborted) controller.abort();
    };
    if (opts.signal && controller) {
      if (opts.signal.aborted) {
        controller.abort();
      } else if (typeof opts.signal.addEventListener === 'function') {
        opts.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const bgGuard = root && root.Elab2ArcBackgroundGuard;
    const scheduleTimer = bgGuard && typeof bgGuard.setTimeout === 'function'
      ? bgGuard.setTimeout
      : setTimeout;
    const cancelTimer = bgGuard && typeof bgGuard.clearTimeout === 'function'
      ? bgGuard.clearTimeout
      : clearTimeout;
    const timer = controller
      ? scheduleTimer(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;
    const signal = controller ? controller.signal : opts.signal;

    try {
      let resp;
      try {
        resp = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': MCP_PROTOCOL_VERSION
          },
          body: JSON.stringify(payload),
          signal
        });
      } catch (fetchErr) {
        if (timedOut) {
          const err = new Error(`DataPLAN MCP request timed out after ${timeoutMs}ms (${endpoint})`);
          err.code = 'MCP_TIMEOUT';
          throw err;
        }
        if (opts.signal?.aborted || fetchErr?.name === 'AbortError') {
          const err = new Error(`DataPLAN MCP request was aborted (${endpoint})`);
          err.code = 'MCP_ABORTED';
          throw err;
        }
        const err = new Error(`DataPLAN MCP network/CORS error (${endpoint}): ${fetchErr?.message || fetchErr}`);
        err.code = 'MCP_NETWORK_ERROR';
        err.cause = fetchErr;
        throw err;
      }

      if (!resp || typeof resp !== 'object') {
        throw new Error('DataPLAN MCP fetch returned an empty response object');
      }
      if (!resp.ok) {
        const bodyText = typeof resp.text === 'function'
          ? await resp.text().catch(() => '')
          : '';
        throw new Error(`DataPLAN MCP HTTP ${resp.status}: ${String(bodyText).slice(0, 200)}`);
      }
      const rpc = await readMcpJsonRpcResponse(resp);
      if (rpc.error) {
        const msg = rpc.error.message || JSON.stringify(rpc.error);
        const err = new Error(`DataPLAN MCP error (${rpc.error.code ?? 'rpc'}): ${msg}`);
        err.rpcCode = rpc.error.code;
        throw err;
      }
      const res = (rpc.result && typeof rpc.result === 'object') ? rpc.result : {};
      if (res.isError) {
        const errText = Array.isArray(res.content) && res.content[0] && res.content[0].text
          ? res.content[0].text
          : 'Tool returned isError=true';
        throw new Error(errText);
      }
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        return res.structuredContent;
      }
      if (Array.isArray(res.content) && res.content[0] && typeof res.content[0].text === 'string') {
        try {
          return JSON.parse(res.content[0].text);
        } catch (_) {
          return { text: res.content[0].text };
        }
      }
      return res;
    } finally {
      if (timer !== null) cancelTimer(timer);
      if (opts.signal && typeof opts.signal.removeEventListener === 'function') {
        opts.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. memfs DMP Storage (resources/dmp/dataplan.json + madmp.json) & Guidance
  // ---------------------------------------------------------------------------
  function cleanRepoRoot(repoRoot) {
    const raw = String(repoRoot || '').trim();
    if (!raw) return '';
    return raw.replace(/\/+$/, '');
  }

  function resolveMemfs(opts = {}) {
    return opts.fsImpl || (root && root.FS && root.FS.fs) || (root && root.fs) || null;
  }

  function safeJoin(...parts) {
    return parts
      .filter(p => p !== undefined && p !== null && String(p) !== '')
      .map((p, idx) => (idx === 0 ? String(p).replace(/\/+$/, '') : String(p).replace(/^\/+|\/+$/g, '')))
      .join('/');
  }

  function collectCheckedFlags(dataplanDoc) {
    const out = new Set();
    const cb = dataplanDoc && dataplanDoc.checkbox;
    if (cb && typeof cb === 'object') {
      for (const grp of Object.values(cb)) {
        if (grp && Array.isArray(grp.checked)) {
          for (const item of grp.checked) {
            const norm = String(item || '').trim().toLowerCase();
            if (norm) out.add(norm);
          }
        }
      }
    }
    return out;
  }

  function extractDmpGuidanceForAgent(dataplanDoc) {
    if (!dataplanDoc || typeof dataplanDoc !== 'object') return null;
    const replace = (dataplanDoc.replace && typeof dataplanDoc.replace === 'object') ? dataplanDoc.replace : {};
    const checked = collectCheckedFlags(dataplanDoc);

    const projectName = String(replace.$_PROJECTNAME || '').trim();
    const studyObject = String(replace.$_STUDYOBJECT || '').trim();

    const activeStandards = [];
    const requiredFields = [];
    const preferredOntologies = new Set(['NCBITaxon', 'OBI', 'UO', 'DPBO']);

    for (const [flag, info] of Object.entries(MI_STANDARD_GUIDANCE)) {
      const matched = checked.has(flag) || (flag === 'check_mixs' && [
        'check_migsorg', 'check_migseu', 'check_mims', 'check_mimarksspecimen',
        'check_mimarkssurvey', 'check_mimag', 'check_misag'
      ].some(sub => checked.has(sub)));
      if (matched) {
        activeStandards.push({ flag, name: info.name, requiredFields: info.requiredFields });
        for (const f of info.requiredFields) {
          if (!requiredFields.includes(f)) requiredFields.push(f);
        }
        for (const ont of info.ontologies) preferredOntologies.add(ont);
      }
    }

    const lines = [];
    if (projectName) lines.push(`DMP Project: ${projectName.slice(0, 120)}`);
    if (studyObject) lines.push(`DMP Study Object: ${studyObject.slice(0, 120)}`);
    if (activeStandards.length > 0) {
      lines.push(`Active DMP Minimal Information Standards: ${activeStandards.map(s => s.name).join(', ')}`);
      lines.push(`Prioritize extracting these MI fields if present in protocol: ${requiredFields.slice(0, 10).join('; ')}`);
    }
    const ontList = Array.from(preferredOntologies).slice(0, 12);
    lines.push(`Preferred SwateDB/OLS4 ontologies for this ARC: ${ontList.join(', ')}`);

    return {
      projectName,
      studyObject,
      activeFlags: Array.from(checked).sort(),
      activeStandards: activeStandards.map(s => s.flag),
      requiredFields,
      preferredOntologies: ontList,
      promptBlock: lines.join('\n').slice(0, 750)
    };
  }

  function readArcDmpFromMemfs(opts = {}) {
    const fsImpl = resolveMemfs(opts);
    const repoRoot = cleanRepoRoot(opts.repoRoot);
    if (!fsImpl || !repoRoot) {
      return { found: false, path: null, format: null, dataplan: null, madmp: null, guidance: null };
    }

    const candidates = [
      { rel: 'resources/dmp/dataplan.json', format: 'dataplan' },
      { rel: 'resources/dmp/dmp.json', format: 'dataplan' },
      { rel: 'resources/dmp/madmp.json', format: 'madmp' }
    ];

    let dataplan = null;
    let madmp = null;
    let primaryPath = null;
    let primaryFormat = null;

    for (const cand of candidates) {
      const full = safeJoin(repoRoot, cand.rel);
      try {
        if (!fsImpl.existsSync(full)) continue;
        const raw = fsImpl.readFileSync(full, 'utf8');
        const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') continue;
        if (cand.format === 'dataplan' && !dataplan && (parsed.replace || parsed.checkbox)) {
          dataplan = parsed;
          if (!primaryPath) { primaryPath = cand.rel; primaryFormat = 'dataplan'; }
        } else if (parsed.dmp && typeof parsed.dmp === 'object' && !madmp) {
          madmp = parsed;
          if (!primaryPath) { primaryPath = cand.rel; primaryFormat = 'madmp'; }
        }
      } catch (_) {}
    }

    return {
      found: Boolean(dataplan || madmp),
      path: primaryPath,
      format: primaryFormat,
      dataplan,
      madmp,
      guidance: dataplan ? extractDmpGuidanceForAgent(dataplan) : null
    };
  }

  function writeArcDmpToMemfs(opts = {}) {
    const fsImpl = resolveMemfs(opts);
    const repoRoot = cleanRepoRoot(opts.repoRoot);
    if (!fsImpl || !repoRoot) throw new Error('memfs and repoRoot are required to write ARC DMP files');

    const dmpDir = safeJoin(repoRoot, 'resources/dmp');
    if (!fsImpl.existsSync(safeJoin(repoRoot, 'resources'))) {
      fsImpl.mkdirSync(safeJoin(repoRoot, 'resources'), { recursive: true });
    }
    if (!fsImpl.existsSync(dmpDir)) {
      fsImpl.mkdirSync(dmpDir, { recursive: true });
    }

    const written = [];
    if (opts.dataplan && typeof opts.dataplan === 'object') {
      const p = safeJoin(dmpDir, 'dataplan.json');
      fsImpl.writeFileSync(p, JSON.stringify(opts.dataplan, null, 2) + '\n', 'utf8');
      written.push('resources/dmp/dataplan.json');
    }
    if (opts.madmp && typeof opts.madmp === 'object') {
      const p = safeJoin(dmpDir, 'madmp.json');
      fsImpl.writeFileSync(p, JSON.stringify(opts.madmp, null, 2) + '\n', 'utf8');
      written.push('resources/dmp/madmp.json');
    }
    if (typeof opts.renderedMarkdown === 'string' && opts.renderedMarkdown.trim()) {
      const p = safeJoin(dmpDir, 'dmp-report.md');
      fsImpl.writeFileSync(p, opts.renderedMarkdown.trim() + '\n', 'utf8');
      written.push('resources/dmp/dmp-report.md');
    }
    return { dmpDir, written };
  }

  // ---------------------------------------------------------------------------
  // 3. PII-Safe ArcIsaProfile Builder (reads memfs ISA workbooks via ExcelJS)
  // ---------------------------------------------------------------------------
  function colLetter(idx) {
    let n = idx + 1;
    let out = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  }

  function cellValueToString(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'string') return val.trim();
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    if (val instanceof Date) return val.toISOString().slice(0, 10);
    if (typeof val === 'object') {
      if (Array.isArray(val.richText)) return val.richText.map(r => r.text || '').join('').trim();
      if (val.text !== undefined) return String(val.text).trim();
      if (val.result !== undefined) return cellValueToString(val.result);
    }
    return String(val).trim();
  }

  function isNumericLike(s) {
    const t = String(s || '').trim();
    return !t || !/[A-Za-z]/.test(t);
  }

  function looksLikeIdOrFile(s) {
    const t = String(s || '').trim();
    if (t.length < 2 || t.length > 90) return true;
    if (/^https?:\/\//i.test(t) || t.includes('/') || t.includes('\\')) return true;
    const lc = t.toLowerCase();
    if (['na', 'n/a', 'none', 'null', 'true', 'false', 'yes', 'no', '-'].includes(lc)) return true;
    if (/\.(?:fastq|fq|gz|bam|csv|tsv|xlsx|raw|mzml|tif|tiff)$/i.test(lc)) return true;
    if (!t.includes(' ') && t.includes('_') && /\d/.test(t)) return true;
    return false;
  }

  function extractHeaderTermAndAccession(mainHeader, pairedTsrHeader) {
    const bracketM = String(mainHeader || '').match(/\[([^\]]+)\]/);
    const inner = bracketM ? bracketM[1].trim() : String(mainHeader || '').trim();
    let label = inner;
    let tan = null;
    const curieRe = /\(\s*([A-Za-z][A-Za-z0-9_-]*:[A-Za-z0-9_.:-]+)\s*\)/;
    const m1 = inner.match(curieRe);
    if (m1) {
      tan = normalizeAccession(m1[1], '');
      label = inner.replace(curieRe, '').trim();
    } else if (pairedTsrHeader) {
      const m2 = String(pairedTsrHeader).match(curieRe);
      if (m2) tan = normalizeAccession(m2[1], '');
    }
    return { label, tan };
  }

  async function defaultLoadSheets(buffer, excelJsImpl) {
    const ExcelJS = excelJsImpl || (root && root.ExcelJS);
    if (!ExcelJS || typeof ExcelJS.Workbook !== 'function') {
      throw new Error('ExcelJS is required to parse ISA workbooks in memfs');
    }
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const sheets = [];
    wb.eachSheet((ws) => {
      const rows = [];
      const rowCount = Math.min(ws.rowCount || 0, MAX_SHEET_ROWS + 5);
      for (let r = 1; r <= rowCount; r++) {
        const row = ws.getRow(r);
        const vals = [];
        const colCount = Math.max(row.cellCount || 0, ws.columnCount || 0);
        for (let c = 1; c <= colCount; c++) {
          vals.push(cellValueToString(row.getCell(c).value));
        }
        while (vals.length > 0 && vals[vals.length - 1] === '') vals.pop();
        if (vals.length > 0) rows.push(vals);
      }
      sheets.push({ name: ws.name, rows });
    });
    return sheets;
  }

  function parseInvestigationSheets(sheets) {
    const safeSheets = Array.isArray(sheets) ? sheets.filter(s => s && Array.isArray(s.rows)) : [];
    const target = safeSheets.find(s => String(s.name || '').toLowerCase() === 'isa_investigation') || safeSheets[0];
    const out = {
      title: '',
      description: '',
      submission_date: '',
      declared_ontologies: [],
      investigation_comments: {},
      contacts: [],
      study_designs: [],
      study_factors: [],
      study_assays: [],
      terms: []
    };
    if (!target) return out;

    let section = 'ROOT';
    const invContacts = {};
    const studyContactBlocks = [];
    const studyAssayBlocks = [];
    const studyDesignBlocks = [];
    const studyFactorBlocks = [];

    for (const cells of target.rows) {
      const first = String(cells[0] || '').trim();
      if (!first) continue;
      const rawCols = cells.slice(1).map(s => String(s || '').trim());
      const nonEmpty = rawCols.filter(Boolean);

      if (nonEmpty.length === 0 && first === first.toUpperCase() && first.length >= 4) {
        section = first;
        if (section === 'STUDY CONTACTS') studyContactBlocks.push({});
        if (section === 'STUDY ASSAYS') studyAssayBlocks.push({});
        if (section === 'STUDY DESIGN DESCRIPTORS') studyDesignBlocks.push({});
        if (section === 'STUDY FACTORS') studyFactorBlocks.push({});
        continue;
      }
      if (nonEmpty.length === 0) continue;

      if (section === 'ONTOLOGY SOURCE REFERENCE') {
        if (first.toLowerCase() === 'term source name') {
          for (const ont of nonEmpty) {
            const norm = normalizePrefix(ont);
            if (norm && !out.declared_ontologies.includes(norm)) out.declared_ontologies.push(norm);
          }
        }
      } else if (section === 'INVESTIGATION') {
        if (first === 'Investigation Title') out.title = nonEmpty[0] || '';
        else if (first === 'Investigation Description') out.description = nonEmpty[0] || '';
        else if (first === 'Investigation Submission Date') out.submission_date = nonEmpty[0] || '';
        if (/^Comment\s*\[/i.test(first)) out.investigation_comments[first] = nonEmpty.join('; ');
      } else if (section === 'INVESTIGATION CONTACTS') {
        invContacts[first] = rawCols;
      } else if (section === 'STUDY CONTACTS' && studyContactBlocks.length) {
        studyContactBlocks[studyContactBlocks.length - 1][first] = rawCols;
      } else if (section === 'STUDY DESIGN DESCRIPTORS' && studyDesignBlocks.length) {
        studyDesignBlocks[studyDesignBlocks.length - 1][first] = rawCols;
        if (first.toLowerCase() === 'study design type') out.study_designs.push(...nonEmpty);
      } else if (section === 'STUDY FACTORS' && studyFactorBlocks.length) {
        studyFactorBlocks[studyFactorBlocks.length - 1][first] = rawCols;
        if (first.toLowerCase() === 'study factor name' || first.toLowerCase() === 'study factor type') {
          out.study_factors.push(...nonEmpty);
        }
      } else if (section === 'STUDY ASSAYS' && studyAssayBlocks.length) {
        studyAssayBlocks[studyAssayBlocks.length - 1][first] = rawCols;
      }
    }

    const seenContacts = new Set();
    const contactSources = [['Investigation Person', invContacts], ...studyContactBlocks.map(b => ['Study Person', b])];
    for (const [prefix, rows] of contactSources) {
      const maxLen = Math.max(0, ...Object.values(rows).map(v => v.length));
      const orcidKey = Object.keys(rows).find(k => k.toLowerCase().includes('orcid'));
      for (let i = 0; i < maxLen; i++) {
        const first = (rows[`${prefix} First Name`] || [])[i] || '';
        const last = (rows[`${prefix} Last Name`] || [])[i] || '';
        const email = (rows[`${prefix} Email`] || [])[i] || '';
        const affiliation = (rows[`${prefix} Affiliation`] || [])[i] || '';
        const orcid = orcidKey ? ((rows[orcidKey] || [])[i] || '') : '';
        const name = `${first} ${last}`.trim();
        if (!name && !email) continue;
        const key = `${name.toLowerCase()}|${email.toLowerCase()}`;
        if (!seenContacts.has(key)) {
          seenContacts.add(key);
          out.contacts.push({ name, first_name: first, last_name: last, email, affiliation, orcid });
        }
      }
    }

    for (const blk of studyAssayBlocks) {
      const maxLen = Math.max(0, ...Object.values(blk).map(v => v.length));
      for (let i = 0; i < maxLen; i++) {
        const get = k => ((blk[k] || [])[i] || '').trim();
        const mtype = get('Study Assay Measurement Type');
        const mTsr = get('Study Assay Measurement Type Term Source REF');
        const mTan = get('Study Assay Measurement Type Term Accession Number');
        const ttype = get('Study Assay Technology Type');
        const tTsr = get('Study Assay Technology Type Term Source REF');
        const tTan = get('Study Assay Technology Type Term Accession Number');
        const plat = get('Study Assay Technology Platform');
        const fname = get('Study Assay File Name');
        if (!mtype && !ttype && !fname) continue;
        out.study_assays.push({ file_name: fname, measurement_type: mtype, technology_type: ttype, technology_platform: plat });
        if (mtype) {
          out.terms.push({
            slot_kind: 'metadata', label: mtype, tsr: mTsr, tan: mTan,
            location: `isa.investigation.xlsx!STUDY ASSAYS[${i + 1}]:MeasurementType`,
            column_header: 'Study Assay Measurement Type'
          });
        }
        if (ttype) {
          out.terms.push({
            slot_kind: 'metadata', label: ttype, tsr: tTsr, tan: tTan,
            location: `isa.investigation.xlsx!STUDY ASSAYS[${i + 1}]:TechnologyType`,
            column_header: 'Study Assay Technology Type'
          });
        }
      }
    }

    return out;
  }

  function parseIsaMetadataSheet(relPath, sheet, profile, seenProtocols, terms) {
    const kv = {};
    for (const cells of sheet.rows) {
      const k = String(cells[0] || '').trim();
      const vals = cells.slice(1).map(s => String(s || '').trim()).filter(Boolean);
      if (!k || vals.length === 0) continue;
      kv[k] = vals;
      if ((k === 'Study Identifier' || k === 'Assay Identifier') && vals[0]) profile.identifier = vals[0];
      if (k === 'Assay Measurement Type' && vals[0]) profile.measurement_type = vals[0];
      if (k === 'Assay Technology Type' && vals[0]) profile.technology_type = vals[0];
      if (k === 'Assay Technology Platform' && vals[0]) profile.technology_platform = vals[0];
      if (k === 'Study Protocol Name' || k === 'Assay Protocol Name') {
        for (const p of vals) {
          if (!seenProtocols.has(p)) { seenProtocols.add(p); profile.protocols.push(p); }
        }
      }
    }
    for (const [lk, tsrK, tanK] of [
      ['Assay Measurement Type', 'Assay Measurement Type Term Source REF', 'Assay Measurement Type Term Accession Number'],
      ['Assay Technology Type', 'Assay Technology Type Term Source REF', 'Assay Technology Type Term Accession Number']
    ]) {
      if (kv[lk] && kv[lk][0]) {
        terms.push({
          slot_kind: 'metadata',
          label: kv[lk][0],
          tsr: (kv[tsrK] && kv[tsrK][0]) || '',
          tan: (kv[tanK] && kv[tanK][0]) || '',
          location: `${relPath}!${sheet.name}:${lk}`,
          column_header: lk
        });
      }
    }
  }

  function buildIsaSheetColumnPlan(relPath, sheet, headers, profile, seenHeaders, terms) {
    const plans = [];
    const protocolCols = [];
    const performerCols = [];
    const dataFileCols = [];

    let c = 0;
    while (c < headers.length) {
      const hdr = String(headers[c] || '').trim();
      if (!hdr) { c++; continue; }
      const lc = hdr.toLowerCase();
      if (lc.startsWith('term source ref') || lc.startsWith('term accession number')) { c++; continue; }
      if (!seenHeaders.has(hdr)) { seenHeaders.add(hdr); profile.headers.push(hdr); }

      if (lc.startsWith('protocol ref')) { protocolCols.push(c); c++; continue; }
      if (lc === 'performer' || lc.startsWith('performer')) { performerCols.push(c); c++; continue; }
      if (lc.includes('data file') || lc.includes('image file') || lc.startsWith('output [data')) {
        dataFileCols.push(c); c++; continue;
      }

      const isUnit = lc === 'unit' || lc.startsWith('unit ');
      const isCharOrFactor = lc.startsWith('characteristic') || lc.startsWith('factor');
      const next1 = String(headers[c + 1] || '').trim();
      const next2 = String(headers[c + 2] || '').trim();
      const next1Tsr = next1.toLowerCase().startsWith('term source ref');
      const next2Tan = next2.toLowerCase().startsWith('term accession number');
      const next1Unit = next1.toLowerCase() === 'unit' || next1.toLowerCase().startsWith('unit ');

      const headerForTerm = (isUnit && c > 0) ? String(headers[c - 1] || '').trim() : hdr;
      const { label: hdrLabel, tan: hdrTan } = extractHeaderTermAndAccession(headerForTerm, next1Tsr ? next1 : null);
      if (hdrTan) {
        const tsr = hdrTan.includes(':') ? normalizePrefix(hdrTan.split(':')[0]) : '';
        terms.push({
          slot_kind: 'header',
          label: hdrLabel,
          tsr,
          tan: hdrTan,
          location: `${relPath}!${sheet.name}:${colLetter(isUnit && c > 0 ? c - 1 : c)}1`,
          column_header: headerForTerm
        });
      }

      if (next1Tsr && next2Tan) {
        plans.push({ valCol: c, header: hdr, isUnit, tsrCol: c + 1, tanCol: c + 2, unpaired: false });
        c += 3; continue;
      }
      if (next1Tsr) {
        plans.push({ valCol: c, header: hdr, isUnit, tsrCol: c + 1, tanCol: null, unpaired: false });
        c += 2; continue;
      }
      if (isCharOrFactor && !next1Unit) {
        plans.push({ valCol: c, header: hdr, isUnit: false, tsrCol: null, tanCol: null, unpaired: true });
      }
      c++;
    }
    return { plans, protocolCols, performerCols, dataFileCols };
  }

  function collectIsaSheetDataRows(relPath, sheet, headerIdx, colPlan, profile, seenProtocols, seenDataFiles, terms) {
    const { plans, protocolCols, performerCols, dataFileCols } = colPlan;
    const unpairedCount = new Map();
    const dataRows = sheet.rows.slice(headerIdx + 1, headerIdx + 1 + MAX_SHEET_ROWS);
    for (let rOff = 0; rOff < dataRows.length; rOff++) {
      const row = dataRows[rOff];
      const excelRow = headerIdx + 2 + rOff;
      for (const pc of protocolCols) {
        const v = String(row[pc] || '').trim();
        if (v && !seenProtocols.has(v)) { seenProtocols.add(v); profile.protocols.push(v); }
      }
      for (const pf of performerCols) {
        if (String(row[pf] || '').trim()) profile.has_performer = true;
      }
      for (const df of dataFileCols) {
        const v = String(row[df] || '').trim();
        if (v && profile.data_files.length < 50 && !seenDataFiles.has(v)) {
          seenDataFiles.add(v);
          profile.data_files.push(v);
        }
      }
      for (const plan of plans) {
        const val = String(row[plan.valCol] || '').trim();
        const tsr = plan.tsrCol !== null ? String(row[plan.tsrCol] || '').trim() : '';
        const tan = plan.tanCol !== null ? String(row[plan.tanCol] || '').trim() : '';
        if (!val && !tsr && !tan) continue;
        if (!tsr && !tan && (isNumericLike(val) || looksLikeIdOrFile(val))) continue;
        if (plan.unpaired) {
          const cnt = unpairedCount.get(plan.valCol) || 0;
          if (cnt >= 10) continue;
          unpairedCount.set(plan.valCol, cnt + 1);
        }
        terms.push({
          slot_kind: plan.isUnit ? 'unit' : 'cell',
          label: val,
          tsr,
          tan,
          location: `${relPath}!${sheet.name}:${colLetter(plan.valCol)}${excelRow}`,
          column_header: plan.header
        });
      }
    }
  }

  function parseIsaTableSheets(relPath, sheets) {
    const parts = relPath.split('/');
    const defaultId = parts.length >= 2 ? parts[parts.length - 2] : relPath;
    const profile = {
      path: relPath,
      identifier: defaultId,
      measurement_type: '',
      technology_type: '',
      technology_platform: '',
      headers: [],
      protocols: [],
      data_files: [],
      has_performer: false
    };
    const terms = [];
    const seenHeaders = new Set();
    const seenProtocols = new Set();
    const seenDataFiles = new Set();

    for (const sheet of (Array.isArray(sheets) ? sheets : [])) {
      if (!sheet || !Array.isArray(sheet.rows)) continue;
      const lcName = String(sheet.name || '').toLowerCase();
      if (lcName.includes('fsworkbook') || lcName === 'swate_metadata') continue;

      if (lcName === 'isa_study' || lcName === 'isa_assay') {
        parseIsaMetadataSheet(relPath, sheet, profile, seenProtocols, terms);
        continue;
      }

      if (sheet.rows.length === 0) continue;
      const headerIdx = Math.max(0, sheet.rows.slice(0, 5).findIndex(r =>
        r.some(c => /^(?:source name|sample name|characteristic|parameter|factor|protocol ref|input \[|output \[)/i.test(c) || /data file/i.test(c))
      ));
      const headers = sheet.rows[headerIdx] || [];
      const colPlan = buildIsaSheetColumnPlan(relPath, sheet, headers, profile, seenHeaders, terms);
      collectIsaSheetDataRows(relPath, sheet, headerIdx, colPlan, profile, seenProtocols, seenDataFiles, terms);
    }
    return { profile, terms };
  }

  function walkMemfsTree(fsImpl, dir, relBase = '', out = { files: [], studies: [], assays: [], workflows: [] }, depth = 0) {
    if (depth > 5) return out;
    let entries;
    try {
      entries = fsImpl.readdirSync(dir);
    } catch (_) {
      return out;
    }
    if (!Array.isArray(entries)) return out;
    for (const name of entries) {
      if (name === '.git' || name === '.elab2arc') continue;
      const full = safeJoin(dir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      let isDir = false;
      try {
        isDir = fsImpl.statSync(full).isDirectory();
      } catch (_) {}
      if (isDir) {
        const parts = rel.split('/');
        if (parts.length === 2) {
          if (parts[0] === 'studies') out.studies.push(parts[1]);
          else if (parts[0] === 'assays') out.assays.push(parts[1]);
          else if (parts[0] === 'workflows') out.workflows.push(parts[1]);
        }
        walkMemfsTree(fsImpl, full, rel, out, depth + 1);
      } else {
        out.files.push({ full, rel });
      }
    }
    return out;
  }

  async function buildArcIsaProfileFromMemfs(opts = {}) {
    const fsImpl = resolveMemfs(opts);
    const repoRoot = cleanRepoRoot(opts.repoRoot);
    if (!fsImpl || !repoRoot) {
      throw new Error('memfs and repoRoot are required to build an ARC ISA profile');
    }
    const loadSheets = opts.loadSheetsFn || ((buf) => defaultLoadSheets(buf, opts.excelJsImpl));

    const tree = walkMemfsTree(fsImpl, repoRoot);
    const fileExtensions = {};
    let hasIsaInvestigation = false;
    let hasLicense = false;
    let hasValidationPackages = false;
    const studySheetFiles = [];
    const assaySheetFiles = [];

    for (const f of tree.files) {
      const lc = f.rel.toLowerCase();
      if (lc === 'isa.investigation.xlsx') hasIsaInvestigation = true;
      if (['license', 'license.md', 'license.txt', 'licence', 'licence.md'].includes(lc)) hasLicense = true;
      if (lc === '.arc/validation_packages.yml' || lc === '.arc/validation_packages.yaml') hasValidationPackages = true;
      if (lc.startsWith('studies/') && lc.endsWith('/isa.study.xlsx')) studySheetFiles.push(f);
      if (lc.startsWith('assays/') && lc.endsWith('/isa.assay.xlsx')) assaySheetFiles.push(f);
      const dot = f.rel.lastIndexOf('.');
      if (dot > f.rel.lastIndexOf('/')) {
        const ext = f.rel.slice(dot + 1).toLowerCase();
        if (ext && ext.length <= 10) fileExtensions[ext] = (fileExtensions[ext] || 0) + 1;
      }
    }

    let invData = {
      title: opts.arcName || repoRoot.split('/').filter(Boolean).pop() || 'ARC',
      description: '',
      submission_date: '',
      declared_ontologies: [],
      investigation_comments: {},
      contacts: [],
      study_designs: [],
      study_factors: [],
      study_assays: [],
      terms: []
    };

    if (hasIsaInvestigation) {
      try {
        const bytes = fsImpl.readFileSync(safeJoin(repoRoot, 'isa.investigation.xlsx'));
        const sheets = await loadSheets(bytes, 'isa.investigation.xlsx');
        invData = parseInvestigationSheets(sheets);
      } catch (_) {}
    }

    const studies = [];
    const assays = [];
    const allTerms = [...invData.terms];

    for (const sf of studySheetFiles.slice(0, MAX_STUDY_WORKBOOKS)) {
      try {
        const bytes = fsImpl.readFileSync(sf.full);
        const sheets = await loadSheets(bytes, sf.rel);
        const parsed = parseIsaTableSheets(sf.rel, sheets);
        studies.push(parsed.profile);
        allTerms.push(...parsed.terms);
      } catch (_) {
        studies.push({ path: sf.rel, identifier: sf.rel.split('/')[1] || sf.rel, headers: [], protocols: [], data_files: [], has_performer: false });
      }
    }

    for (const af of assaySheetFiles.slice(0, MAX_ASSAY_WORKBOOKS)) {
      try {
        const bytes = fsImpl.readFileSync(af.full);
        const sheets = await loadSheets(bytes, af.rel);
        const parsed = parseIsaTableSheets(af.rel, sheets);
        const invAssay = invData.study_assays.find(a =>
          a.file_name && (af.rel.toLowerCase() === a.file_name.toLowerCase() || af.rel.endsWith(a.file_name) || (parsed.profile.identifier && a.file_name.includes(parsed.profile.identifier)))
        );
        if (invAssay) {
          if (!parsed.profile.measurement_type && invAssay.measurement_type) parsed.profile.measurement_type = invAssay.measurement_type;
          if (!parsed.profile.technology_type && invAssay.technology_type) parsed.profile.technology_type = invAssay.technology_type;
          if (!parsed.profile.technology_platform && invAssay.technology_platform) parsed.profile.technology_platform = invAssay.technology_platform;
        }
        assays.push(parsed.profile);
        allTerms.push(...parsed.terms);
      } catch (_) {
        assays.push({ path: af.rel, identifier: af.rel.split('/')[1] || af.rel, headers: [], protocols: [], data_files: [], has_performer: false });
      }
    }

    return scrub({
      project_ref: opts.projectRef || `local/${repoRoot.split('/').filter(Boolean).pop() || 'arc'}`,
      title: invData.title || repoRoot.split('/').filter(Boolean).pop() || 'ARC',
      description: invData.description || '',
      submission_date: invData.submission_date || '',
      has_isa_investigation: hasIsaInvestigation,
      has_license: hasLicense,
      has_validation_packages: hasValidationPackages,
      contacts: invData.contacts,
      declared_ontologies: invData.declared_ontologies,
      investigation_comments: invData.investigation_comments,
      study_designs: invData.study_designs,
      study_factors: invData.study_factors,
      studies,
      assays,
      workflows: tree.workflows,
      file_extensions: fileExtensions,
      terms: allTerms
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Local Non-Destructive ARC→DMP Merge (works for private AND public ARCs)
  // ---------------------------------------------------------------------------
  function isPlaceholderDefault(s) {
    const t = String(s || '').trim();
    return !t || t.startsWith('???') || t.startsWith('xxxx-') || [
      'Example Project', 'Beispielprojekt', 'Example Topic', 'Example User',
      'email', 'Add the acronym here', 'add a full projectname'
    ].includes(t);
  }

  function inferDataplanFromProfile(profile) {
    const today = new Date().toISOString().slice(0, 10);
    const exts = new Set(Object.keys(profile.file_extensions || {}).map(k => k.toLowerCase()));
    const corpus = [
      profile.title,
      profile.description,
      ...(profile.studies || []).map(s => `${s.identifier} ${(s.headers || []).join(' ')}`),
      ...(profile.assays || []).map(a => `${a.identifier} ${a.measurement_type} ${a.technology_type} ${(a.headers || []).join(' ')}`),
      ...(profile.workflows || [])
    ].join(' ').toLowerCase();

    const cb1 = ['check_dataplant', 'check_nfdi'];
    const cb2 = [];
    const cb3 = [];
    const cb4 = [];
    const cb5 = [];

    if (/horizon|\beu\b|european/.test(corpus)) cb1.push('check_eu');
    if (/rna_seq|rnaseq|rna-seq|transcriptom/.test(corpus)) {
      cb2.push('check_rnaseq', 'check_transcriptomic');
      cb3.push('check_minseqe');
      cb4.push('check_formatfastq');
      cb5.push('check_ena');
    }
    if (/genom|\bwgs\b/.test(corpus) || exts.has('vcf') || exts.has('bcf')) {
      cb2.push('check_genomic');
      cb3.push('check_mixs');
      cb5.push('check_ena');
    }
    if (/phenotyp|growth|colonization|screening|miappe/.test(corpus)) {
      cb2.push('check_phenotypic');
      cb3.push('check_miappe');
      cb5.push('check_edal');
    }
    if (/proteom|mass\s*spec/.test(corpus) || exts.has('mzidentml')) {
      cb2.push('check_proteomic');
      cb3.push('check_miape');
      cb5.push('check_pride');
    }
    if (/metabolom|gc-ms|lc-ms/.test(corpus)) {
      cb2.push('check_metabolomic');
      cb3.push('check_mmiamet');
      cb5.push('check_metabolights');
    }
    if (/microscop|imag/.test(corpus) || exts.has('tif') || exts.has('tiff') || exts.has('czi')) {
      cb2.push('check_image');
      cb3.push('check_rembi');
      cb5.push('check_bioimage');
    }
    if ((profile.workflows || []).length > 0 || exts.has('py') || exts.has('r') || exts.has('cwl') || exts.has('nf')) {
      cb2.push('check_code');
    }

    const extMap = [
      ['fastq', 'check_formatfastq'], ['fq', 'check_formatfastq'], ['fasta', 'check_formatfasta'],
      ['bam', 'check_formatsambam'], ['vcf', 'check_formatvcfbcf'], ['mzml', 'check_formatmzml'],
      ['csv', 'check_formatcsvtsvpsv'], ['tsv', 'check_formatcsvtsvpsv'], ['xlsx', 'check_formatxlsx'],
      ['txt', 'check_formattxt'], ['json', 'check_formatjson'], ['pdf', 'check_formatpdf']
    ];
    for (const [ext, flag] of extMap) {
      if (exts.has(ext)) cb4.push(flag);
    }
    if (cb5.length === 0) cb5.push('check_edal', 'check_zenodo');

    const uniq = arr => Array.from(new Set(arr)).sort();
    const firstContact = (profile.contacts || [])[0] || {};
    const studyNames = (profile.studies || []).map(s => s.identifier).filter(Boolean);
    const assayNames = (profile.assays || []).map(a => a.identifier).filter(Boolean);

    const replace = {
      $_PROJECTNAME: profile.title || 'ARC Research Project',
      $_STUDYOBJECT: studyNames.length ? `Studies: ${studyNames.join(', ')}${assayNames.length ? ` (assays: ${assayNames.join(', ')})` : ''}` : (profile.title || ''),
      $_PROJECTAIM: (profile.description || `organizes and shares FAIR research data in ARC ${profile.title || ''}`).slice(0, 600),
      $_DMPVERSION: '1.0',
      $_USERNAME: firstContact.name || '',
      $_EMAIL: firstContact.email || '',
      $_CREATIONDATE: today,
      $_MODIFICATIONDATE: today,
      $_RAWDATA: '',
      $_DERIVEDDATA: '',
      $_FUNDINGPROGRAMME: '',
      $_DATAOFFICER: ''
    };
    if (firstContact.orcid) replace.$_CONTACTID = firstContact.orcid;

    return {
      replace,
      checkbox: {
        checkbox_1: { checked: uniq(cb1), unchecked: [] },
        checkbox_2: { checked: uniq(cb2), unchecked: [] },
        checkbox_3: { checked: uniq(cb3), unchecked: [] },
        checkbox_4: { checked: uniq(cb4), unchecked: [] },
        checkbox_5: { checked: uniq(cb5), unchecked: [] }
      }
    };
  }

  function mergeProfileIntoDataplan(profile, existingDataplan) {
    const inferred = inferDataplanFromProfile(profile);
    if (!existingDataplan || typeof existingDataplan !== 'object') {
      return { dataplan: inferred, merge_changes: null };
    }

    const mergedReplace = { ...existingDataplan.replace };
    const preservedUserFieldsCount = Object.values(mergedReplace).filter(v => !isPlaceholderDefault(v)).length;
    const addedReplaceFields = [];

    for (const [k, v] of Object.entries(inferred.replace)) {
      if (!String(v || '').trim()) {
        if (!(k in mergedReplace)) mergedReplace[k] = v;
        continue;
      }
      if (isPlaceholderDefault(mergedReplace[k])) {
        mergedReplace[k] = v;
        addedReplaceFields.push(k);
      }
    }

    const mergedCheckbox = {};
    const existingCb = existingDataplan.checkbox || {};
    for (const [k, v] of Object.entries(existingCb)) {
      mergedCheckbox[k] = {
        checked: Array.isArray(v?.checked) ? [...v.checked] : [],
        unchecked: Array.isArray(v?.unchecked) ? [...v.unchecked] : []
      };
    }

    const addedFlags = [];
    for (const [grpName, infGrp] of Object.entries(inferred.checkbox)) {
      if (!mergedCheckbox[grpName]) mergedCheckbox[grpName] = { checked: [], unchecked: [] };
      const grp = mergedCheckbox[grpName];
      const checkedLower = new Set(grp.checked.map(s => String(s).toLowerCase()));
      const uncheckedLower = new Set(grp.unchecked.map(s => String(s).toLowerCase()));
      for (const flag of infGrp.checked) {
        const fl = flag.toLowerCase();
        if (checkedLower.has(fl)) continue;
        if (grpName === 'checkbox_1' && uncheckedLower.has(fl)) continue;
        grp.checked.push(flag);
        grp.unchecked = grp.unchecked.filter(u => String(u).toLowerCase() !== fl);
        addedFlags.push(flag);
      }
    }

    const dataplan = {};
    for (const [k, v] of Object.entries(existingDataplan)) {
      if (k !== 'replace' && k !== 'checkbox') dataplan[k] = v;
    }
    dataplan.replace = mergedReplace;
    dataplan.checkbox = mergedCheckbox;

    return {
      dataplan,
      merge_changes: {
        merged: true,
        added_replace_fields: addedReplaceFields.sort(),
        added_flags: Array.from(new Set(addedFlags)).sort(),
        preserved_user_fields_count: preservedUserFieldsCount
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 4b. Strict Ontology Suggestion Filter (prevents noisy/unrelated FAIR fixes)
  // ---------------------------------------------------------------------------
  const SUGGESTION_STOPWORDS = new Set([
    'a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'by', 'from',
    'and', 'or', 'as', 'is', 'be', 'per', 'unit', 'value', 'type', 'data', 'item'
  ]);
  const VALID_CURIE_RE = /^[A-Za-z][A-Za-z0-9_.-]{1,15}:[A-Za-z0-9_.-]+$/;
  const VALID_IRI_RE = /^https?:\/\/\S+$/i;

  function isValidOntologyAccession(tan) {
    const s = String(tan || '').trim();
    if (!s || /^(n\/a|none|null|undefined|tbd|unknown)$/i.test(s)) return false;
    return VALID_CURIE_RE.test(s) || VALID_IRI_RE.test(s);
  }

  function isNonTermLiteral(val) {
    const s = String(val || '').trim();
    if (s.length < 2) return true;
    if (/^[+-]?\d+(?:[.,]\d+)?(?:\s*[%a-zA-Zµμ/²³]+)?$/.test(s)) return true; // pure number / measurement
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return true; // ISO date
    if (/^https?:\/\//i.test(s) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return true; // URL or email
    if (/\.(?:csv|tsv|xlsx|xls|pdf|png|jpg|jpeg|tif|tiff|fastq|fq|bam|zip|eln|md|html|txt|json)$/i.test(s)) return true;
    return false;
  }

  function tokenizeTerm(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[_/\\\-–—(),;:]+/g, ' ')
      .replace(/[^a-z0-9\s]/g, '')
      .split(/\s+/)
      .filter(t => t.length >= 2 && !SUGGESTION_STOPWORDS.has(t));
  }

  function diceBigramSimilarity(a, b) {
    const s1 = String(a || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const s2 = String(b || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!s1 || !s2) return 0;
    if (s1 === s2) return 1;
    if (s1.length < 2 || s2.length < 2) return 0;
    const bigrams = new Map();
    for (let i = 0; i < s1.length - 1; i++) {
      const bg = s1.slice(i, i + 2);
      bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
    }
    let overlap = 0;
    for (let i = 0; i < s2.length - 1; i++) {
      const bg = s2.slice(i, i + 2);
      const cnt = bigrams.get(bg) || 0;
      if (cnt > 0) {
        overlap++;
        bigrams.set(bg, cnt - 1);
      }
    }
    return (2 * overlap) / (s1.length - 1 + s2.length - 1);
  }

  function scoreOntologySuggestionRelevance(currentValue, suggestedValue) {
    const curNorm = String(currentValue || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    const sugNorm = String(suggestedValue || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!curNorm || !sugNorm) return 0;
    if (curNorm === sugNorm) return 1.0;

    const curTokens = tokenizeTerm(curNorm);
    const sugTokens = tokenizeTerm(sugNorm);
    if (curTokens.length === 0 || sugTokens.length === 0) return 0;

    const sugSet = new Set(sugTokens);
    let exactTokenHits = 0;
    let stemHits = 0;
    for (const ct of curTokens) {
      if (sugSet.has(ct)) {
        exactTokenHits++;
        stemHits++;
      } else if (ct.length >= 4 && sugTokens.some(st => st.length >= 4 && (st.startsWith(ct) || ct.startsWith(st)))) {
        stemHits += 0.85;
      }
    }

    const queryCoverage = stemHits / curTokens.length;
    const unionSize = new Set([...curTokens, ...sugTokens]).size;
    const jaccard = unionSize > 0 ? stemHits / unionSize : 0;
    const dice = diceBigramSimilarity(curNorm, sugNorm);

    // Substring containment only counts when lengths are reasonably close (avoids "LB" matching "bulb")
    const isCleanSubstring =
      (sugNorm.includes(curNorm) || curNorm.includes(sugNorm)) &&
      (Math.min(curNorm.length, sugNorm.length) / Math.max(curNorm.length, sugNorm.length) >= 0.45) &&
      Math.min(curNorm.length, sugNorm.length) >= 3;

    if (exactTokenHits === 0 && stemHits === 0) {
      // No shared domain token at all -> reject noisy phonetic/unrelated matches
      return 0;
    }
    if (isCleanSubstring && queryCoverage >= 0.5) {
      return Math.max(0.75, 0.5 * queryCoverage + 0.5 * dice);
    }
    if (queryCoverage >= 0.5 && jaccard >= 0.34) {
      return 0.45 * queryCoverage + 0.35 * jaccard + 0.2 * dice;
    }
    if (dice >= 0.55 && queryCoverage >= 0.5) {
      return 0.5 * dice + 0.5 * queryCoverage;
    }
    return 0;
  }

  /**
   * Filter DMP & FAIR ontology suggested_fixes to keep only high-confidence,
   * domain-relevant suggestions with valid non-obsolete accessions.
   */
  function filterOntologySuggestions(suggestedFixes, options = {}) {
    const minScore = typeof options.minScore === 'number' ? options.minScore : 0.45;
    if (!Array.isArray(suggestedFixes)) return { kept: [], filteredOut: 0 };

    const seen = new Set();
    const scored = [];
    let filteredOut = 0;

    for (const fix of suggestedFixes) {
      if (!fix || typeof fix !== 'object') { filteredOut++; continue; }
      const curVal = String(fix.current?.value ?? fix.current_value ?? '').trim();
      const sugVal = String(fix.suggested?.value ?? fix.suggested_value ?? fix.suggested?.label ?? '').trim();
      const sugTan = String(fix.suggested?.tan ?? fix.suggested?.accession ?? fix.suggested?.iri ?? '').trim();

      if (isNonTermLiteral(curVal)) { filteredOut++; continue; }
      if (!sugVal || /^obsolete\b/i.test(sugVal) || fix.suggested?.is_obsolete === true) { filteredOut++; continue; }
      if (!isValidOntologyAccession(sugTan)) { filteredOut++; continue; }

      const relevance = scoreOntologySuggestionRelevance(curVal, sugVal);
      if (relevance < minScore) { filteredOut++; continue; }

      const dedupKey = `${fix.location || ''}|${curVal.toLowerCase()}|${sugTan.toLowerCase()}`;
      if (seen.has(dedupKey)) { filteredOut++; continue; }
      seen.add(dedupKey);

      scored.push({
        ...fix,
        relevance_score: Number(relevance.toFixed(3))
      });
    }

    scored.sort((a, b) => b.relevance_score - a.relevance_score);
    return { kept: scored, filteredOut };
  }

  // ---------------------------------------------------------------------------
  // 5. High-Level Audit & DMP Sync Workflows (Browser -> https://mcp.dataplan.top/mcp)
  // ---------------------------------------------------------------------------
  async function auditArcInMemfsAgainstDmp(opts = {}) {
    let safeMcpUrl = '';
    try {
      safeMcpUrl = validateMcpUrl(opts.mcpUrl);
    } catch (_) {
      safeMcpUrl = String(opts.mcpUrl || '');
    }

    let profile = null;
    let stored = { found: false, path: null, format: null, dataplan: null, madmp: null, guidance: null };
    try {
      profile = await buildArcIsaProfileFromMemfs(opts);
      stored = readArcDmpFromMemfs(opts);
      const args = {
        arc_isa_profile: profile,
        mode: opts.mode || 'full',
        strict_standards: Boolean(opts.strictStandards),
        include_suggested_fixes: opts.includeSuggestedFixes !== false
      };
      if (opts.dataplanDmp && typeof opts.dataplanDmp === 'object') {
        args.dataplan_dmp = opts.dataplanDmp;
      } else if (opts.madmp && typeof opts.madmp === 'object') {
        args.madmp = opts.madmp;
      } else if (stored.dataplan) {
        args.dataplan_dmp = stored.dataplan;
      } else if (stored.madmp) {
        args.madmp = stored.madmp;
      } else {
        // Infer baseline flags locally so check_arc_against_dmp checks the ARC's actual modalities
        args.dataplan_dmp = inferDataplanFromProfile(profile);
      }
      if (Array.isArray(opts.flags) && opts.flags.length > 0) {
        args.flags = opts.flags;
      }

      const report = await callDataplanMcpTool('check_arc_against_dmp', args, opts);
      if (report && report.terminology && Array.isArray(report.terminology.suggested_fixes)) {
        const { kept, filteredOut } = filterOntologySuggestions(report.terminology.suggested_fixes);
        report.terminology.suggested_fixes = kept;
        report.terminology.filtered_low_confidence_count = filteredOut;
      }
      return scrub({
        ok: true,
        mcp_url: safeMcpUrl,
        stored_dmp_found: stored.found,
        stored_dmp_path: stored.path,
        local_profile_summary: {
          title: profile.title,
          studies: profile.studies.length,
          assays: profile.assays.length,
          terms: profile.terms.length,
          has_license: profile.has_license,
          has_validation_packages: profile.has_validation_packages
        },
        report
      });
    } catch (err) {
      return scrub({
        ok: false,
        mcp_url: safeMcpUrl,
        error: err && err.message ? err.message : String(err),
        error_code: (err && err.code) || null,
        stored_dmp_found: stored.found,
        stored_dmp_path: stored.path,
        local_profile_summary: profile ? {
          title: profile.title,
          studies: profile.studies.length,
          assays: profile.assays.length,
          terms: profile.terms.length,
          declared_ontologies: profile.declared_ontologies,
          has_license: profile.has_license,
          has_validation_packages: profile.has_validation_packages
        } : null
      });
    }
  }

  async function syncDmpInMemfs(opts = {}) {
    const profile = await buildArcIsaProfileFromMemfs(opts);
    const stored = readArcDmpFromMemfs(opts);
    const templateId = opts.templateId || 'horizon_europe';
    const format = opts.format || 'markdown';

    const { dataplan, merge_changes } = mergeProfileIntoDataplan(profile, opts.existingDataplan || stored.dataplan);
    let rendered = null;
    let madmp = null;
    let madmpValidation = null;
    let fairAudit = null;
    const mcpWarnings = [];

    try {
      const [madmpRes, renderRes, auditRes] = await Promise.all([
        callDataplanMcpTool('validate_and_convert_madmp', {
          mode: 'dataplan_to_madmp',
          replace: dataplan.replace,
          checkbox: dataplan.checkbox
        }, opts).catch(e => { mcpWarnings.push(`maDMP conversion skipped: ${e.message}`); return null; }),
        callDataplanMcpTool('render_dmp', {
          template_id: templateId,
          replace: dataplan.replace,
          checkbox: dataplan.checkbox,
          format
        }, opts).catch(e => { mcpWarnings.push(`DMP render skipped: ${e.message}`); return null; }),
        callDataplanMcpTool('audit_dmp_completeness', {
          replace: dataplan.replace,
          checkbox: dataplan.checkbox,
          template_id: templateId
        }, opts).catch(e => { mcpWarnings.push(`FAIR audit skipped: ${e.message}`); return null; })
      ]);
      if (madmpRes) {
        madmp = madmpRes.madmp || null;
        madmpValidation = madmpRes.validation || null;
      }
      if (renderRes) rendered = renderRes;
      if (auditRes) fairAudit = auditRes;
    } catch (err) {
      mcpWarnings.push(err.message || String(err));
    }

    let written = [];
    if (opts.writeFiles !== false) {
      const wRes = writeArcDmpToMemfs({
        fsImpl: resolveMemfs(opts),
        repoRoot: opts.repoRoot,
        dataplan,
        madmp,
        renderedMarkdown: rendered && typeof rendered.content === 'string' ? rendered.content : ''
      });
      written = wRes.written;
    }

    return scrub({
      ok: true,
      template_id: templateId,
      written_files: written,
      merge_changes,
      dataplan,
      madmp,
      madmp_validation: madmpValidation,
      rendered_dmp: rendered,
      fair_audit: fairAudit,
      warnings: mcpWarnings
    });
  }

  // ---------------------------------------------------------------------------
  // 5b. URL Deep-Link Helpers (#dmp=<base64url>, localhost callback, feedback)
  // ---------------------------------------------------------------------------
  function utf8ToBase64Url(str) {
    const bytes = new TextEncoder().encode(String(str || ''));
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const b64 = (typeof btoa === 'function')
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToUtf8(b64url) {
    const clean = String(b64url || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    if (!clean || clean.length > MAX_DMP_HASH_BYTES * 2) return null;
    const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
    const padded = clean + pad;
    let bytes;
    if (typeof atob === 'function') {
      const bin = atob(padded);
      if (bin.length > MAX_DMP_HASH_BYTES) return null;
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      const buf = Buffer.from(padded, 'base64');
      if (buf.length > MAX_DMP_HASH_BYTES) return null;
      bytes = new Uint8Array(buf);
    }
    return new TextDecoder().decode(bytes);
  }

  function encodeDmpHashPayload(dataplanObj) {
    if (!dataplanObj || typeof dataplanObj !== 'object') {
      throw new Error('dataplanObj must be an object');
    }
    const jsonStr = JSON.stringify(dataplanObj);
    if (jsonStr.length > MAX_DMP_HASH_BYTES) {
      throw new Error(`DMP hash payload exceeds ${MAX_DMP_HASH_BYTES} bytes`);
    }
    return utf8ToBase64Url(jsonStr);
  }

  function decodeDmpHashPayload(hashOrToken) {
    const raw = String(hashOrToken || '').trim();
    if (!raw) return null;
    let token = raw;
    if (raw.startsWith('#') || raw.includes('dmp=')) {
      const stripped = raw.replace(/^#/, '');
      const parts = stripped.split('&');
      const found = parts.find(p => p.startsWith('dmp='));
      if (!found) return null;
      token = found.slice(4);
    }
    try {
      const text = base64UrlToUtf8(token);
      if (!text) return null;
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') return null;
      if (!parsed.replace && !parsed.checkbox && !parsed.dmp) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function validateLocalCallbackUrl(rawUrl) {
    const clean = String(rawUrl || '').trim();
    if (!clean) return null;
    let parsed;
    try {
      parsed = new URL(clean);
    } catch (_) {
      return null;
    }
    if (parsed.protocol !== 'http:') return null;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) return null;
    if (parsed.username || parsed.password) return null;
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
    return parsed.toString();
  }

  function parseLaunchDirectives(href) {
    const out = {
      action: null,
      templateId: null,
      auditMode: null,
      arcURL: null,
      targetPath: null,
      callbackUrl: null,
      callbackNonce: '',
      preloadedDmp: null,
      cleanedHash: null
    };
    let parsed;
    try {
      parsed = new URL(String(href || ''), 'https://nfdi4plants.org/elab2arc/');
    } catch (_) {
      return out;
    }
    const sp = parsed.searchParams;
    const rawAction = String(sp.get('action') || '').trim();
    if (['dmpAudit', 'dmp_audit', 'syncDmp', 'sync_dmp'].includes(rawAction)) {
      out.action = (rawAction === 'dmpAudit' || rawAction === 'dmp_audit') ? 'dmpAudit' : 'syncDmp';
    }
    const tpl = String(sp.get('templateId') || sp.get('template_id') || '').trim();
    if (tpl && /^[A-Za-z0-9_-]{2,40}$/.test(tpl)) out.templateId = tpl;
    const mode = String(sp.get('auditMode') || sp.get('audit_mode') || '').trim().toLowerCase();
    if (mode === 'fast' || mode === 'full') out.auditMode = mode;
    const arc = String(sp.get('arcURL') || sp.get('arc_url') || '').trim();
    if (arc) out.arcURL = arc;
    const tp = String(sp.get('targetPath') || sp.get('target_path') || '').trim();
    if (tp) out.targetPath = tp;

    const cb = validateLocalCallbackUrl(sp.get('callback') || sp.get('callback_url') || '');
    if (cb) {
      out.callbackUrl = cb;
      out.callbackNonce = String(sp.get('nonce') || sp.get('callback_nonce') || '').slice(0, 128);
    }

    if (parsed.hash && parsed.hash.includes('dmp=')) {
      out.preloadedDmp = decodeDmpHashPayload(parsed.hash);
      const keepParts = parsed.hash.replace(/^#/, '').split('&').filter(p => p && !p.startsWith('dmp='));
      out.cleanedHash = keepParts.length ? `#${keepParts.join('&')}` : '#elabftw';
    }
    return out;
  }

  function buildAgentFeedbackEnvelope({ eventType = 'status', result = null, status = null } = {}) {
    return scrub({
      ok: result && typeof result.ok === 'boolean' ? result.ok : true,
      app: 'elab2arc',
      protocol: 'elab2arc-agent-feedback/1.0',
      event_type: eventType,
      timestamp: new Date().toISOString(),
      status: status || null,
      result: result || null
    });
  }

  async function postLocalAgentFeedback({ callbackUrl, nonce = '', eventType = 'result', payload = null, fetchImpl, timeoutMs = 5000 } = {}) {
    const safeUrl = validateLocalCallbackUrl(callbackUrl);
    if (!safeUrl) {
      return { ok: false, error: 'Callback URL must be an http://127.0.0.1:<port>/... or http://localhost:<port>/... loopback endpoint (port >= 1024)' };
    }
    const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return { ok: false, error: 'fetch is not available' };

    const body = scrub({
      ...buildAgentFeedbackEnvelope({ eventType, result: payload }),
      nonce: String(nonce || '')
    });

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 5000;
    let timedOut = false;
    const bgGuard = root && root.Elab2ArcBackgroundGuard;
    const scheduleTimer = bgGuard && typeof bgGuard.setTimeout === 'function'
      ? bgGuard.setTimeout
      : setTimeout;
    const cancelTimer = bgGuard && typeof bgGuard.clearTimeout === 'function'
      ? bgGuard.clearTimeout
      : clearTimeout;
    const timer = controller ? scheduleTimer(() => { timedOut = true; controller.abort(); }, ms) : null;
    try {
      const resp = await fetchFn(safeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined
      });
      return { ok: Boolean(resp && resp.ok), status: resp ? resp.status : 0, callback_url: safeUrl };
    } catch (err) {
      const msg = timedOut
        ? `Local callback timed out after ${ms}ms`
        : (err && err.message ? err.message : String(err));
      return { ok: false, error: msg, callback_url: safeUrl };
    } finally {
      if (timer !== null) cancelTimer(timer);
    }
  }

  // Live in-browser Elab2ArcAgent telemetry tracker (read by getAgentState() / steerAgent())
  const liveAgentState = {
    running: false,
    assayId: '',
    title: '',
    model: '',
    provider: '',
    turn: 0,
    maxTurns: 0,
    lastValidationOk: null,
    lastDraftSheets: [],
    recentEvents: [],
    updatedAt: null
  };

  function recordLiveAgentEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'stream_delta') return;
    liveAgentState.updatedAt = new Date().toISOString();
    if (ev.type === 'run_start') {
      liveAgentState.running = true;
      liveAgentState.assayId = String(ev.assayId || '');
      liveAgentState.title = String(ev.title || '');
      liveAgentState.model = String(ev.model || '');
      liveAgentState.provider = String(ev.provider || '');
      liveAgentState.turn = 0;
      liveAgentState.maxTurns = Number(ev.maxTurns) || 0;
      liveAgentState.lastValidationOk = null;
      liveAgentState.lastDraftSheets = [];
      liveAgentState.recentEvents = [];
    } else if (ev.type === 'turn_start') {
      liveAgentState.turn = Number(ev.turn) || liveAgentState.turn;
      if (ev.maxTurns) liveAgentState.maxTurns = Number(ev.maxTurns);
    } else if (ev.type === 'tool_end' || ev.type === 'tool_result') {
      if (ev.name === 'isa_validate_draft') {
        liveAgentState.lastValidationOk = Boolean(ev.ok);
      }
      if (ev.draft && root && root.Elab2ArcAgentUI && typeof root.Elab2ArcAgentUI.buildSheetMatricesFromDraft === 'function') {
        try {
          liveAgentState.lastDraftSheets = root.Elab2ArcAgentUI.buildSheetMatricesFromDraft(ev.draft).map(s => ({
            name: s.name,
            headers: s.headers,
            totalRows: s.totalRows,
            sampleRows: s.rows.slice(0, 5)
          }));
        } catch (_) {}
      }
    } else if (ev.type === 'run_end') {
      liveAgentState.running = false;
      if (ev.draft && root && root.Elab2ArcAgentUI && typeof root.Elab2ArcAgentUI.buildSheetMatricesFromDraft === 'function') {
        try {
          liveAgentState.lastDraftSheets = root.Elab2ArcAgentUI.buildSheetMatricesFromDraft(ev.draft).map(s => ({
            name: s.name,
            headers: s.headers,
            totalRows: s.totalRows,
            sampleRows: s.rows.slice(0, 5)
          }));
        } catch (_) {}
      }
    }
    if (ev.type !== 'stream_delta') {
      liveAgentState.recentEvents.push(scrub({
        ts: ev.ts || Date.now(),
        type: ev.type,
        turn: ev.turn,
        name: ev.name,
        summary: ev.summary || ev.instruction || ev.fallbackReason || ''
      }));
      if (liveAgentState.recentEvents.length > MAX_LIVE_AGENT_EVENTS) {
        liveAgentState.recentEvents.shift();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Browser Runtime Facade (window.Elab2ArcMCP) + W3C WebMCP Registration
  // ---------------------------------------------------------------------------
  function detectActiveArcFromDom() {
    const doc = root && root.document;
    if (!doc) return { gitUrl: '', arcName: '', repoRoot: '', targetPath: '' };
    const gitUrl = String(doc.getElementById('gitlabInfo')?.textContent || '').trim();
    const arcInfo = String(doc.getElementById('arcInfo')?.textContent || '').trim();
    const targetPath = String(doc.getElementById('targetPath')?.value || '').trim();
    const hasGitUrl = Boolean(gitUrl && !gitUrl.includes('Please select') && gitUrl !== 'GitLab URL');
    let arcName = '';
    if (arcInfo && !arcInfo.includes('Please select')) {
      arcName = arcInfo.split('/').filter(Boolean)[0] || '';
    } else if (targetPath) {
      arcName = targetPath.split('/').filter(Boolean)[0] || '';
    } else if (hasGitUrl) {
      arcName = (gitUrl.split('/').pop() || '').replace(/\.git$/i, '');
    }
    const repoRoot = arcName ? `./${arcName}` : '';
    return { gitUrl: hasGitUrl ? gitUrl : '', arcName, repoRoot, targetPath };
  }

  async function ensureArcClonedInMemfs(opts = {}) {
    const fsImpl = resolveMemfs(opts);
    const active = detectActiveArcFromDom();
    const repoRoot = cleanRepoRoot(opts.repoRoot || active.repoRoot);
    if (fsImpl && repoRoot && fsImpl.existsSync(repoRoot)) {
      try {
        const entries = fsImpl.readdirSync(repoRoot);
        if (entries && entries.length > 0) return { repoRoot, arcName: active.arcName || repoRoot.split('/').pop(), gitUrl: active.gitUrl };
      } catch (_) {}
    }
    if (!active.gitUrl || !active.arcName) {
      throw new Error('No ARC is currently selected or cloned in elab2ARC. Select an ARC in the ARC tab first.');
    }
    if (typeof root.datahubClone !== 'function') {
      throw new Error('ARC clone helper (datahubClone) is not loaded yet.');
    }
    const token = root.document?.getElementById('datahubToken')?.value || '';
    if (typeof root.deleteAll === 'function') root.deleteAll();
    await root.datahubClone(active.gitUrl, active.arcName, token);
    if (typeof root.refreshTree === 'function') root.refreshTree(`./${active.arcName}`);
    return { repoRoot: `./${active.arcName}`, arcName: active.arcName, gitUrl: active.gitUrl };
  }

  function createBrowserMcpFacade() {
    const api = {
      version: '1.0.0',
      getMcpUrl: getConfiguredMcpUrl,
      setMcpUrl: setConfiguredMcpUrl,

      getStatus() {
        const fsImpl = resolveMemfs();
        const active = detectActiveArcFromDom();
        let cloned = false;
        let dmpFound = false;
        if (fsImpl && active.repoRoot) {
          try {
            cloned = fsImpl.existsSync(active.repoRoot) && fsImpl.readdirSync(active.repoRoot).length > 0;
            if (cloned) dmpFound = readArcDmpFromMemfs({ fsImpl, repoRoot: active.repoRoot }).found;
          } catch (_) {}
        }
        return scrub({
          app: 'elab2arc',
          dataplan_mcp_url: getConfiguredMcpUrl(),
          selected_arc: active.arcName || null,
          git_url: active.gitUrl || null,
          target_path: active.targetPath || null,
          arc_cloned_in_memfs: cloned,
          dmp_stored_in_arc: dmpFound,
          webmcp_registered: Boolean(api._webMcpRegistered),
          conversion_running: Boolean(root && root._conversionRunning)
        });
      },

      async listEntries({ type = 'experiment', search = '', limit = 50 } = {}) {
        if (typeof root.fetchElabJSON !== 'function') {
          throw new Error('eLabFTW client (fetchElabJSON) is not loaded in this page');
        }
        const doc = root.document;
        const token = doc?.getElementById('elabToken')?.value
          || (root.localStorage && root.localStorage.getItem('elab2arc_elabtoken'))
          || '';
        const instance = doc?.getElementById('elabURLInput1')?.value
          || (root.localStorage && root.localStorage.getItem('instance'))
          || '';
        if (!token || !instance) {
          throw new Error('Please configure your eLabFTW URL and API token in the elab2ARC browser UI first.');
        }
        const endpoint = type === 'resource' ? 'items' : 'experiments';
        const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
        const q = `${endpoint}?limit=${safeLimit}&order=lastchange&sort=desc${search ? `&q=${encodeURIComponent(String(search))}` : ''}`;
        const list = await root.fetchElabJSON(token, q, instance);
        if (!Array.isArray(list)) {
          throw new Error(`eLabFTW returned ${list?.statuscode ?? list?.code ?? 'an unexpected response'}`);
        }
        return scrub({
          type,
          count: list.length,
          entries: list.map(e => ({
            id: e.id,
            title: e.title ?? null,
            modified_at: e.modified_at ?? null,
            owner: e.fullname ?? null
          }))
        });
      },

      async checkArcChanges({ onlySelected = false } = {}) {
        if (typeof root.checkArcForChanges !== 'function') {
          throw new Error('checkArcForChanges is not loaded in this page');
        }
        const res = await root.checkArcForChanges({ onlySelected: Boolean(onlySelected) });
        if (!res) throw new Error('ARC change check returned no result (ensure an ARC is selected)');
        return scrub(res);
      },

      async getArcIsaProfile(opts = {}) {
        const { repoRoot, gitUrl } = await ensureArcClonedInMemfs(opts);
        const projectRef = opts.projectRef || (gitUrl ? gitUrl.replace(/^https?:\/\/[^/]+\//i, '').replace(/\.git$/i, '') : undefined);
        return buildArcIsaProfileFromMemfs({ ...opts, repoRoot, projectRef });
      },

      async readArcDmp(opts = {}) {
        const { repoRoot } = await ensureArcClonedInMemfs(opts);
        return scrub(readArcDmpFromMemfs({ ...opts, repoRoot }));
      },

      async auditArcAgainstDmp(opts = {}) {
        const { repoRoot, gitUrl } = await ensureArcClonedInMemfs(opts);
        const projectRef = opts.projectRef || (gitUrl ? gitUrl.replace(/^https?:\/\/[^/]+\//i, '').replace(/\.git$/i, '') : undefined);
        return auditArcInMemfsAgainstDmp({ ...opts, repoRoot, projectRef });
      },

      async syncDmpToArc(opts = {}) {
        const { repoRoot, arcName, gitUrl } = await ensureArcClonedInMemfs(opts);
        const projectRef = opts.projectRef || (gitUrl ? gitUrl.replace(/^https?:\/\/[^/]+\//i, '').replace(/\.git$/i, '') : undefined);
        const existingDataplan = opts.existingDataplan || (root && root._pendingLaunchDmp) || undefined;
        const result = await syncDmpInMemfs({ ...opts, repoRoot, projectRef, existingDataplan });
        if (typeof root.refreshTree === 'function') {
          try { root.refreshTree(repoRoot); } catch (_) {}
        }
        if (opts.commitAndPush && typeof root.commitAndPushArcDmp === 'function') {
          const pushRes = await root.commitAndPushArcDmp({
            arcName,
            repoRoot,
            writtenFiles: result.written_files,
            templateId: result.template_id
          });
          result.git_push = scrub(pushRes);
        }
        return scrub(result);
      },

      getAgentState() {
        const activeSteering = root && root._elab2arcActiveSteering;
        return scrub({
          running: liveAgentState.running,
          can_steer: Boolean(activeSteering && liveAgentState.running),
          assay_id: liveAgentState.assayId || null,
          title: liveAgentState.title || null,
          model: liveAgentState.model || null,
          provider: liveAgentState.provider || null,
          turn: liveAgentState.turn,
          max_turns: liveAgentState.maxTurns,
          last_validation_ok: liveAgentState.lastValidationOk,
          live_sheets: liveAgentState.lastDraftSheets,
          recent_events: liveAgentState.recentEvents.slice(-15),
          last_agent_reports: Array.isArray(root && root._lastAgentReports) ? root._lastAgentReports.slice(-5) : [],
          last_feedback: (root && root._lastAgentFeedback) || null,
          updated_at: liveAgentState.updatedAt
        });
      },

      steerAgent({ instruction, interrupt = false } = {}) {
        const text = String(instruction || '').trim();
        if (!text) throw new Error('instruction must be a non-empty string');
        const activeSteering = root && root._elab2arcActiveSteering;
        if (!activeSteering) {
          return scrub({
            ok: false,
            queued: false,
            error: 'No active in-browser Elab2ArcAgent run to steer right now.'
          });
        }
        if (interrupt && typeof activeSteering.interrupt === 'function') {
          activeSteering.interrupt(text);
          return scrub({ ok: true, mode: 'interrupt', instruction: text });
        }
        if (typeof activeSteering.queue === 'function') {
          activeSteering.queue(text);
          return scrub({ ok: true, mode: 'queue', instruction: text });
        }
        return scrub({ ok: false, error: 'Steering controller does not support queue/interrupt' });
      },

      async searchOntology({ query, ontology, limit = 8, source = 'auto', include_obsolete = false } = {}) {
        if (!root.Elab2ArcAgent || typeof root.Elab2ArcAgent.ontologySearch !== 'function') {
          throw new Error('Elab2ArcAgent.ontologySearch is not loaded');
        }
        const res = await root.Elab2ArcAgent.ontologySearch({
          query,
          ontology,
          rows: limit,
          source,
          includeObsolete: include_obsolete
        });
        return scrub(res);
      },

      async convertEntries({ arcUrl, experiments = [], resources = [], targetPath, onlyChanged = true, llm = false, llmMode = 'agentic' } = {}) {
        const doc = root.document;
        if (!doc || typeof root.multiConvert !== 'function') {
          throw new Error('elab2ARC conversion runner (multiConvert) is not loaded');
        }
        if (root._conversionRunning) {
          throw new Error('A conversion is already running in this tab');
        }
        if (arcUrl) {
          let resolvedArc = String(arcUrl).trim();
          if (typeof root.resolveLinkArcURL === 'function') {
            resolvedArc = await root.resolveLinkArcURL(resolvedArc);
          } else {
            validateMcpUrl(resolvedArc);
          }
          if (!resolvedArc) {
            throw new Error('ARC URL was rejected or not confirmed for the active Git host');
          }
          const arcName = (resolvedArc.split('/').pop() || '').replace(/\.git$/i, '');
          const glEl = doc.getElementById('gitlabInfo');
          const arcEl = doc.getElementById('arcInfo');
          if (glEl) glEl.textContent = resolvedArc;
          if (arcEl && arcName) arcEl.textContent = targetPath || `${arcName}/assays`;
          if (!targetPath && arcName && doc.getElementById('targetPath')) {
            doc.getElementById('targetPath').value = `${arcName}/assays`;
          }
          if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
            root.Elab2ArcStore.getState().setArcTarget({
              name: arcName,
              gitUrl: resolvedArc,
              targetPath: targetPath || (arcName ? `${arcName}/assays` : '')
            });
          }
        }
        if (targetPath && doc.getElementById('targetPath')) {
          doc.getElementById('targetPath').value = String(targetPath);
        }
        if (typeof root.cancelPendingArcSyncCheck === 'function') {
          root.cancelPendingArcSyncCheck();
        }
        const effectiveOnlyChanged = onlyChanged !== false;
        const mappedAiMode = llmMode === 'oneshot' ? 'fast' : (llmMode === 'agentic' ? 'thorough' : 'auto');
        let effectiveLlm = Boolean(llm);
        if (effectiveLlm && root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
          const st = root.Elab2ArcStore.getState();
          if (!st.hasProviderConsent()) {
            if (typeof root.requestCloudLlmConsent === 'function') {
              effectiveLlm = Boolean(await root.requestCloudLlmConsent(st.provider));
            } else {
              effectiveLlm = false;
            }
          }
        }
        const incEl = doc.getElementById('incrementalSyncSwitch');
        if (incEl) incEl.checked = effectiveOnlyChanged;
        const llmEl = doc.getElementById('enableDatamapSwitch');
        if (llmEl) llmEl.checked = effectiveLlm;
        const agentEl = doc.getElementById('enableAgenticModeSwitch');
        if (agentEl) agentEl.checked = Boolean(effectiveLlm && mappedAiMode === 'thorough');
        if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
          const st = root.Elab2ArcStore.getState();
          st.setUnchangedHandling(effectiveOnlyChanged ? 'skip' : 'all', { userExplicit: true });
          st.setLlmEnabled(effectiveLlm, { persist: false });
          st.setAiMode(mappedAiMode, { persist: false });
        }

        // Apply requested selection via single-source-of-truth SelectionStore (updates localStorage, textareas & checkboxes)
        const expList = Array.isArray(experiments) ? experiments : [];
        const resList = Array.isArray(resources) ? resources : [];
        if (expList.length > 0 || resList.length > 0) {
          if (root.Elab2ArcSelection && root.Elab2ArcSelection.defaultStore && typeof root.Elab2ArcSelection.defaultStore.set === 'function') {
            root.Elab2ArcSelection.defaultStore.set({
              elabExperimentid: expList,
              elabResourceid: resList
            });
          } else {
            const expInput = doc.getElementById('elabExperimentid');
            const resInput = doc.getElementById('elabResourceid');
            if (expInput) expInput.value = expList.join(',');
            if (resInput) resInput.value = resList.join(',');
          }
          if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
            root.Elab2ArcStore.getState().setSelection({ experiments: expList, resources: resList });
          }
        }

        await root.multiConvert();
        const convRes = root._lastConversionResult || null;
        return scrub({
          ok: Boolean(convRes && !convRes.error && (!Array.isArray(convRes.failed) || convRes.failed.length === 0)),
          result: convRes,
          agent_reports: root._lastAgentReports || [],
          feedback: root._lastAgentFeedback || null
        });
      },

      listTools() {
        return [
          {
            name: 'elab2arc_status',
            description: 'Read-only: inspect current elab2ARC browser tab state (selected ARC, memfs clone status, resources/dmp/dataplan.json presence, DataPLAN MCP endpoint). Never returns tokens.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true }
          },
          {
            name: 'elab2arc_list_entries',
            description: 'Read-only: list experiments or resources in the user\'s authenticated eLabFTW notebook.',
            inputSchema: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['experiment', 'resource'], default: 'experiment' },
                search: { type: 'string', default: '' },
                limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 }
              }
            },
            annotations: { readOnlyHint: true }
          },
          {
            name: 'elab2arc_check_arc_changes',
            description: 'Read-only: clone the selected ARC in memfs and report which eLabFTW entries are new, changed, or unchanged.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true }
          },
          {
            name: 'elab2arc_get_arc_isa_profile',
            description: 'Read-only: build a PII-safe ArcIsaProfile JSON from the cloned ARC in memfs (3-layer ISA workbooks, declared ontologies, file extensions, LICENSE).',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true }
          },
          {
            name: 'elab2arc_audit_arc_against_dmp',
            description: 'Read-only: audit the cloned ARC against resources/dmp/dataplan.json via https://mcp.dataplan.top/mcp (MI standards, DMP↔ARC drift, SwateDB→OLS4 terminology verification, RDA FAIR indicators).',
            inputSchema: {
              type: 'object',
              properties: {
                mode: { type: 'string', enum: ['fast', 'full'], default: 'full' },
                strictStandards: { type: 'boolean', default: false },
                flags: { type: 'array', items: { type: 'string' } }
              }
            },
            annotations: { readOnlyHint: true }
          },
          {
            name: 'elab2arc_sync_dmp_to_arc',
            description: 'Generate or non-destructively merge resources/dmp/{dataplan.json,madmp.json,dmp-report.md} in memfs (optionally commit & push when commitAndPush=true after user confirmation).',
            inputSchema: {
              type: 'object',
              properties: {
                templateId: { type: 'string', default: 'horizon_europe' },
                writeFiles: { type: 'boolean', default: true },
                commitAndPush: { type: 'boolean', default: false }
              }
            },
            annotations: { readOnlyHint: false }
          },
          {
            name: 'elab2arc_search_ontology',
            description: 'Read-only: search NFDI4Plants SwateDB (default) with automatic EBI OLS4 fallback for verified ontology accessions and IRIs.',
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string' },
                ontology: { type: 'string' },
                limit: { type: 'integer', minimum: 1, maximum: 20, default: 8 },
                source: { type: 'string', enum: ['auto', 'swatedb', 'ols4'], default: 'auto' }
              },
              required: ['query']
            },
            annotations: { readOnlyHint: true }
          },
          {
            name: 'elab2arc_get_agent_state',
            description: 'Read-only: inspect live in-browser Elab2ArcAgent progress (turn, recent tool calls, ISA table preview sheets, validation status, and last feedback envelope).',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true }
          },
          {
            name: 'elab2arc_steer_agent',
            description: 'Send live steering instructions (queued for next turn or immediate interrupt) to an active in-browser Elab2ArcAgent extraction run.',
            inputSchema: {
              type: 'object',
              properties: {
                instruction: { type: 'string', minLength: 1 },
                interrupt: { type: 'boolean', default: false }
              },
              required: ['instruction']
            },
            annotations: { readOnlyHint: false }
          },
          {
            name: 'elab2arc_convert_entries',
            description: 'Convert selected eLabFTW entries into the ARC in the user\'s browser tab, commit, and safely push. Ask user to confirm before calling.',
            inputSchema: {
              type: 'object',
              properties: {
                arcUrl: { type: 'string', description: 'Optional ARC clone URL on the active Git host' },
                experiments: { type: 'array', items: { type: 'integer' } },
                resources: { type: 'array', items: { type: 'integer' } },
                targetPath: { type: 'string' },
                onlyChanged: { type: 'boolean', default: true },
                llm: { type: 'boolean', default: false },
                llmMode: { type: 'string', enum: ['oneshot', 'agentic', 'auto'], default: 'agentic' }
              }
            },
            annotations: { readOnlyHint: false }
          }
        ];
      },

      _webMcpRegistered: false
    };

    return api;
  }

  function registerWebMcpTools(facade, navObj) {
    const nav = navObj || (typeof navigator !== 'undefined' ? navigator : null);
    const mc = nav && nav.modelContext;
    if (!mc) return false;

    const handlers = {
      elab2arc_status: () => facade.getStatus(),
      elab2arc_list_entries: (a) => facade.listEntries(a || {}),
      elab2arc_check_arc_changes: (a) => facade.checkArcChanges(a || {}),
      elab2arc_get_arc_isa_profile: (a) => facade.getArcIsaProfile(a || {}),
      elab2arc_audit_arc_against_dmp: (a) => facade.auditArcAgainstDmp(a || {}),
      elab2arc_sync_dmp_to_arc: (a) => facade.syncDmpToArc(a || {}),
      elab2arc_search_ontology: (a) => facade.searchOntology(a || {}),
      elab2arc_get_agent_state: () => facade.getAgentState(),
      elab2arc_steer_agent: (a) => facade.steerAgent(a || {}),
      elab2arc_convert_entries: (a) => facade.convertEntries(a || {})
    };

    const defs = facade.listTools().map(def => ({
      ...def,
      execute: async (input) => {
        try {
          const out = await handlers[def.name](input || {});
          return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
        } catch (err) {
          const errObj = scrub({ ok: false, error: err && err.message ? err.message : String(err) });
          return { isError: true, content: [{ type: 'text', text: JSON.stringify(errObj, null, 2) }] };
        }
      }
    }));

    try {
      if (typeof mc.registerTool === 'function') {
        for (const tool of defs) mc.registerTool(tool);
        facade._webMcpRegistered = true;
        return true;
      }
      if (typeof mc.provideContext === 'function') {
        mc.provideContext({ tools: defs });
        facade._webMcpRegistered = true;
        return true;
      }
    } catch (_) {}
    return false;
  }

  const facade = createBrowserMcpFacade();
  registerWebMcpTools(facade);

  const bridgeApi = {
    DEFAULT_DATAPLAN_MCP_URL,
    MI_STANDARD_GUIDANCE,
    getConfiguredMcpUrl,
    setConfiguredMcpUrl,
    validateMcpUrl,
    callDataplanMcpTool,
    readArcDmpFromMemfs,
    writeArcDmpToMemfs,
    extractDmpGuidanceForAgent,
    buildArcIsaProfileFromMemfs,
    inferDataplanFromProfile,
    mergeProfileIntoDataplan,
    auditArcInMemfsAgainstDmp,
    filterOntologySuggestions,
    scoreOntologySuggestionRelevance,
    isValidOntologyAccession,
    syncDmpInMemfs,
    encodeDmpHashPayload,
    decodeDmpHashPayload,
    validateLocalCallbackUrl,
    parseLaunchDirectives,
    buildAgentFeedbackEnvelope,
    postLocalAgentFeedback,
    recordLiveAgentEvent,
    registerWebMcpTools,
    createBrowserMcpFacade,
    normalizeAccession
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ...bridgeApi, Elab2ArcMCP: facade };
  }
  if (root) {
    root.Elab2ArcDmpBridge = bridgeApi;
    root.Elab2ArcMCP = facade;
  }
})(typeof window !== 'undefined' ? window : globalThis);
