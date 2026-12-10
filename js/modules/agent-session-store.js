// =============================================================================
// MULTI-ENTRY AGENT SESSION STORE & BOUNDED USER FEEDBACK MEMORY
// =============================================================================
// Tracks per-entry Agent Workspace sessions (timeline, bounded stream tail,
// protocol excerpt, ISA draft, metadata, diff HTML, user messages, ARC context)
// with strict memory bounds and LRU eviction of oldest non-running sessions.
// Also maintains bounded persistent UserFeedbackMemory (localStorage with safe
// in-memory fallback for Node/private mode) to carry learned user preferences
// across conversions.
//
// Exposed as window.Elab2ArcAgentSessionStore (browser) and module.exports (Node).
// =============================================================================

(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcAgentSessionStore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const MAX_SESSIONS = 25;
  const MAX_TIMELINE_ITEMS = 60;
  const MAX_STREAM_CHARS = 12000;
  const MAX_PROTOCOL_CHARS = 24000;
  const MAX_USER_MESSAGES = 20;
  const MAX_LEARNED_RULES = 40;
  const MAX_QUOTES = 8;
  const MAX_QUOTE_CHARS = 280;
  const MAX_MEMFS_LOAD = 15;
  const MAX_PROMPT_HISTORY = 25;
  const FEEDBACK_STORAGE_KEY = 'elab2arc_user_feedback_memory_v1';
  const PROMPT_HISTORY_STORAGE_KEY = 'elab2arc_recent_prompt_history_v1';
  const PROJECT_MEMORY_REL_PATH = 'elab2arc-metadata/project-memory.json';

  // ---------------------------------------------------------------------------
  // Pure helpers: key formatting, secret scrubbing, quote formatting
  // ---------------------------------------------------------------------------
  function normalizeEntryType(rawType) {
    const clean = String(rawType || '').trim().toLowerCase();
    if (!clean) return 'experiment';
    return /res|item/i.test(clean) ? 'resource' : clean;
  }

  function makeSessionKey(opts) {
    if (typeof opts === 'string') return opts.trim();
    const src = String(opts?.sourceType || 'elabftw').trim().toLowerCase() || 'elabftw';
    const rawType = String(opts?.entryType || '').trim().toLowerCase();
    const id = String(opts?.entryId ?? opts?.id ?? '').trim() || 'unknown';
    if (src === 'elabftw') {
      const normType = /res|item/i.test(rawType) ? 'resource' : 'experiment';
      return `elabftw:${normType}:${id}`;
    }
    if (src === 'file' || src === 'kadi4mat') {
      return `${src}:${id}`;
    }
    return rawType ? `${src}:${rawType}:${id}` : `${src}:${id}`;
  }

  function getBrowserLocalStorage() {
    if (!root || typeof root.window === 'undefined' || root.window !== root) return null;
    try {
      const ls = root.localStorage;
      if (!ls || typeof ls.getItem !== 'function' || typeof ls.setItem !== 'function') return null;
      return ls;
    } catch (_) {
      return null;
    }
  }

  function collectBrowserSecrets(storage) {
    const out = [];
    const target = storage || getBrowserLocalStorage();
    if (!target || typeof target.getItem !== 'function') return out;
    const keys = [
      'elab2arc_elabtoken',
      'elab2arc_datahubtoken',
      'togetherAPIKey',
      'elab2arc_kadi_token',
      'elab2arc_kaditoken'
    ];
    for (const k of keys) {
      try {
        const val = target.getItem(k);
        if (typeof val === 'string' && val.length >= 6) out.push(val);
      } catch (_) {}
    }
    return out;
  }

  function scrubSensitiveText(text, extraSecrets = [], storage = null) {
    let out = String(text ?? '');
    if (!out) return '';
    const secrets = [...(Array.isArray(extraSecrets) ? extraSecrets : []), ...collectBrowserSecrets(storage)];
    for (const secret of secrets) {
      if (typeof secret !== 'string' || secret.length < 4) continue;
      out = out.split(secret).join('***');
      try {
        const enc = encodeURIComponent(secret);
        if (enc && enc !== secret) out = out.split(enc).join('***');
      } catch (_) {}
    }
    // Named vendor/platform tokens (GitLab, GitHub, OpenAI/Together, Slack, AWS)
    out = out.replace(/\b(?:glpat|ghp|gho|ghu|ghs|ghr|github_pat|sk|xox[baprs])[-_][A-Za-z0-9._-]{8,}\b/g, '***');
    out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, '***');
    // Bearer / Authorization headers (including standalone "Bearer <token>")
    out = out.replace(/(Authorization\s*:\s*(?:Bearer\s+)?)[^\s,"';}]+/gi, '$1***');
    out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}\b/gi, '$1***');
    // Explicit key=value / key: value secrets
    out = out.replace(/((?:elab|datahub|kadi|api|access|auth)[_-]?(?:token|key|secret)\s*[:=]\s*['"]?)[^\s&#"',;}{]{6,}/gi, '$1***');
    // eLabFTW v2 API key format ("<digits>-<32+ hex>") and long raw hex tokens (32+ chars)
    out = out.replace(/\b\d{1,6}-[0-9a-fA-F]{32,}\b/g, '***');
    out = out.replace(/\b[0-9a-fA-F]{32,}\b/g, '***');
    return out;
  }

  function truncateSingleLine(raw, maxLen = MAX_QUOTE_CHARS) {
    const clean = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (clean.length <= maxLen) return clean;
    return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
  }

  function formatSingleQuote(q) {
    if (!q) return '';
    if (typeof q === 'string') {
      return truncateSingleLine(q, MAX_QUOTE_CHARS);
    }
    if (typeof q !== 'object') return '';
    const kind = String(q.kind || '').trim().toLowerCase();
    const sheet = String(q.sheet || '').trim();
    const row = q.row !== undefined && q.row !== null && q.row !== '' ? q.row : null;
    const col = String(q.col || '').trim();
    const rawVal = q.value !== undefined && q.value !== null && String(q.value).trim() !== ''
      ? String(q.value)
      : String(q.text ?? '');
    const snippet = truncateSingleLine(rawVal, MAX_QUOTE_CHARS);

    if (kind === 'cell') {
      const locParts = [
        sheet || 'Sheet',
        row !== null ? `Row ${row}` : '',
        col ? `Col "${truncateSingleLine(col, 80)}"` : ''
      ].filter(Boolean);
      return truncateSingleLine(`Table cell (${locParts.join(', ')}): ${snippet || '(empty)'}`, MAX_QUOTE_CHARS);
    }
    if (kind === 'row') {
      const locParts = [sheet || 'Sheet', row !== null ? `Row ${row}` : ''].filter(Boolean);
      const rowBody = truncateSingleLine(q.text ?? q.value ?? '', MAX_QUOTE_CHARS);
      return truncateSingleLine(`Table row (${locParts.join(', ')}): ${rowBody || '(empty)'}`, MAX_QUOTE_CHARS);
    }
    if (kind === 'column') {
      const locParts = [
        sheet || 'Sheet',
        col ? `Col "${truncateSingleLine(col, 80)}"` : ''
      ].filter(Boolean);
      const colSummary = truncateSingleLine(q.text ?? q.value ?? '', MAX_QUOTE_CHARS);
      return truncateSingleLine(
        colSummary
          ? `Table column (${locParts.join(', ')}): ${colSummary}`
          : `Table column (${locParts.join(', ')})`,
        MAX_QUOTE_CHARS
      );
    }
    if (kind === 'stream') {
      if (!snippet) return '';
      return truncateSingleLine(`Agent stream: "${snippet}"`, MAX_QUOTE_CHARS);
    }
    if (kind === 'prompt') {
      if (!snippet) return '';
      return truncateSingleLine(`Protocol prompt: "${snippet}"`, MAX_QUOTE_CHARS);
    }
    if (!snippet) return '';
    return truncateSingleLine(kind ? `${kind}: ${snippet}` : snippet, MAX_QUOTE_CHARS);
  }

  function formatQuotedInstruction(instruction, quotes) {
    const cleanInstruction = String(instruction ?? '').trim();
    const rawQuotes = Array.isArray(quotes) ? quotes.slice(0, MAX_QUOTES) : [];
    const lines = rawQuotes.map(formatSingleQuote).filter(Boolean);
    if (lines.length === 0) {
      return cleanInstruction;
    }
    const contextBlock = `[Referenced context]\n${lines.map((l) => `- ${l}`).join('\n')}`;
    if (!cleanInstruction) {
      return contextBlock;
    }
    return `${contextBlock}\n\n[User instruction]\n${cleanInstruction}`;
  }

  function summarizeQuotes(quotes) {
    const rawQuotes = Array.isArray(quotes) ? quotes.slice(0, MAX_QUOTES) : [];
    const parts = rawQuotes.map(formatSingleQuote).filter(Boolean);
    return truncateSingleLine(parts.join(' | '), MAX_QUOTE_CHARS);
  }

  function normalizeQuotesList(quotes) {
    if (!Array.isArray(quotes)) return [];
    return quotes.slice(0, MAX_QUOTES).map((q) => {
      if (typeof q === 'string') return { kind: 'text', text: truncateSingleLine(q, MAX_QUOTE_CHARS) };
      if (!q || typeof q !== 'object') return null;
      return {
        kind: String(q.kind || 'text').trim().toLowerCase(),
        ...(q.sheet !== undefined ? { sheet: truncateSingleLine(q.sheet, 80) } : {}),
        ...(q.row !== undefined ? { row: q.row } : {}),
        ...(q.col !== undefined ? { col: truncateSingleLine(q.col, 80) } : {}),
        ...(q.value !== undefined ? { value: truncateSingleLine(q.value, MAX_QUOTE_CHARS) } : {}),
        ...(q.text !== undefined ? { text: truncateSingleLine(q.text, MAX_QUOTE_CHARS) } : {})
      };
    }).filter(Boolean);
  }

  // ---------------------------------------------------------------------------
  // Storage adapter (localStorage or injected custom storage or in-memory Map)
  // ---------------------------------------------------------------------------
  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem(k) { return map.has(k) ? map.get(k) : null; },
      setItem(k, v) { map.set(String(k), String(v)); },
      removeItem(k) { map.delete(String(k)); }
    };
  }

  function resolveStorage(customStorage) {
    if (customStorage && typeof customStorage.getItem === 'function' && typeof customStorage.setItem === 'function') {
      return customStorage;
    }
    try {
      const ls = getBrowserLocalStorage();
      if (ls) {
        const probeKey = '__elab2arc_store_probe__';
        ls.setItem(probeKey, '1');
        ls.removeItem(probeKey);
        return ls;
      }
    } catch (_) {}
    return createMemoryStorage();
  }

  // ---------------------------------------------------------------------------
  // MemFS path & safe file reading helpers for loadSessionsFromArcMemfs
  // ---------------------------------------------------------------------------
  function joinMemfsPath(base, ...parts) {
    let out = String(base || '').replace(/\/+$/, '');
    for (const part of parts) {
      const clean = String(part || '').replace(/^\/+|\/+$/g, '');
      if (!clean) continue;
      out = out ? `${out}/${clean}` : clean;
    }
    return out;
  }

  function safeExists(fsImpl, p) {
    try {
      if (!fsImpl || !p) return false;
      if (typeof fsImpl.existsSync === 'function') return Boolean(fsImpl.existsSync(p));
      if (typeof fsImpl.statSync === 'function') {
        fsImpl.statSync(p);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function safeReaddir(fsImpl, p) {
    try {
      if (!fsImpl || typeof fsImpl.readdirSync !== 'function' || !safeExists(fsImpl, p)) return [];
      const entries = fsImpl.readdirSync(p);
      return Array.isArray(entries) ? entries.map((e) => String(e)) : [];
    } catch (_) {
      return [];
    }
  }

  function safeReadText(fsImpl, p) {
    try {
      if (!fsImpl || typeof fsImpl.readFileSync !== 'function' || !safeExists(fsImpl, p)) return null;
      const raw = fsImpl.readFileSync(p, 'utf8');
      if (typeof raw === 'string') return raw;
      if (raw && typeof raw.toString === 'function') {
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer(raw)) return raw.toString('utf8');
        if (raw instanceof Uint8Array && typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(raw);
        return raw.toString();
      }
    } catch (_) {}
    return null;
  }

  function safeReadJson(fsImpl, p) {
    const txt = safeReadText(fsImpl, p);
    if (!txt) return null;
    try {
      const parsed = JSON.parse(txt);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function deriveSessionIdentityFromMemfs({ container, folder, metadata }) {
    const elabMeta = metadata && metadata.source && metadata.source.elabftw;
    if (elabMeta && elabMeta.experimentId !== undefined && String(elabMeta.experimentId).trim() !== '') {
      const entryType = normalizeEntryType(elabMeta.type || 'experiment');
      const entryId = String(elabMeta.experimentId).trim();
      return {
        key: makeSessionKey({ sourceType: 'elabftw', entryType, entryId }),
        sourceType: 'elabftw',
        entryType,
        entryId,
        title: String(elabMeta.title || folder).trim() || folder
      };
    }
    const kadiMeta = metadata && metadata.source && metadata.source.kadi4mat;
    if (kadiMeta && kadiMeta.recordId !== undefined && String(kadiMeta.recordId).trim() !== '') {
      const entryId = String(kadiMeta.recordId).trim();
      return {
        key: makeSessionKey({ sourceType: 'kadi4mat', entryId }),
        sourceType: 'kadi4mat',
        entryType: 'record',
        entryId,
        title: String(kadiMeta.title || folder).trim() || folder
      };
    }
    const fileMeta = metadata && metadata.source && metadata.source.file;
    if (fileMeta && fileMeta.id !== undefined && String(fileMeta.id).trim() !== '') {
      const entryId = String(fileMeta.id).trim();
      return {
        key: makeSessionKey({ sourceType: 'file', entryId }),
        sourceType: 'file',
        entryType: 'entry',
        entryId,
        title: String(fileMeta.title || folder).trim() || folder
      };
    }
    const arcType = container === 'studies' ? 'study' : 'assay';
    return {
      key: makeSessionKey({ sourceType: 'arc', entryType: arcType, entryId: folder }),
      sourceType: 'arc',
      entryType: arcType,
      entryId: folder,
      title: folder
    };
  }

  function readLatestMetadataFromEntryDir(fsImpl, entryDir) {
    const metaDir = joinMemfsPath(entryDir, 'elab2arc-metadata');
    const latest = safeReadJson(fsImpl, joinMemfsPath(metaDir, 'latest.json'));
    if (latest) return latest;
    const files = safeReaddir(fsImpl, metaDir)
      .filter((f) => /^conversion-.*\.json$/i.test(f))
      .sort()
      .reverse();
    for (const f of files) {
      const parsed = safeReadJson(fsImpl, joinMemfsPath(metaDir, f));
      if (parsed) return parsed;
    }
    return null;
  }

  function findCompanionMarkdown(fsImpl, entryDir, protocolsDir, protoFiles, jsonFile, metadata) {
    if (metadata && metadata.files && typeof metadata.files.protocolPath === 'string' && metadata.files.protocolPath.trim()) {
      const directPath = joinMemfsPath(entryDir, metadata.files.protocolPath.trim());
      const directText = safeReadText(fsImpl, directPath);
      if (directText !== null && directText.trim()) {
        return { filename: metadata.files.protocolPath.split('/').pop() || '', path: directPath, text: directText };
      }
    }
    const base = jsonFile.replace(/\.elab2arc\.json$/i, '');
    const metaProtoName = metadata && metadata.files && typeof metadata.files.protocolPath === 'string'
      ? metadata.files.protocolPath.split('/').pop()
      : '';
    const candidates = [
      ...(metaProtoName ? [metaProtoName] : []),
      `${base}.elab2arc.md`,
      `${base}.md`,
      ...protoFiles.filter((f) => /\.md$/i.test(f))
    ];
    const seen = new Set();
    for (const cand of candidates) {
      if (!cand || seen.has(cand) || !protoFiles.includes(cand)) continue;
      seen.add(cand);
      const fullPath = joinMemfsPath(protocolsDir, cand);
      const text = safeReadText(fsImpl, fullPath);
      if (text !== null && text.trim()) {
        return { filename: cand, path: fullPath, text };
      }
    }
    return { filename: metaProtoName || '', path: '', text: '' };
  }

  function buildArchivedPromptText(mdText, metadata) {
    const cleanMd = String(mdText || '').trim();
    const metaPrompt = String(metadata?.llm?.prompt?.full || '').trim();
    if (cleanMd) return cleanMd;
    if (metaPrompt) return metaPrompt;
    return '';
  }

  function buildArchivedStreamSummary(metadata, draft) {
    const savedExcerpt = String(metadata?.llm?.streamExcerpt || '').trim();
    if (savedExcerpt) return savedExcerpt.slice(-MAX_STREAM_CHARS);

    const lines = [];
    const llm = metadata?.llm;
    const res = metadata?.results;
    if (llm && llm.enabled) {
      const parts = [
        llm.modelUsed || llm.model ? `Model: ${llm.modelUsed || llm.model}` : '',
        llm.mode ? `Mode: ${llm.mode}` : '',
        llm.provider ? `Provider: ${llm.provider}` : ''
      ].filter(Boolean);
      if (parts.length > 0) lines.push(`[Archived ARC Conversion] ${parts.join(' · ')}`);
    } else if (metadata) {
      lines.push('[Archived ARC Conversion]');
    }

    const traceEvents = Array.isArray(metadata?.agentTrace?.events) ? metadata.agentTrace.events : [];
    for (const ev of traceEvents.slice(0, 30)) {
      if (!ev || typeof ev !== 'object') continue;
      const turnTag = ev.turn ? `Turn ${ev.turn}` : '';
      const nameTag = ev.tool || ev.name || ev.type || 'step';
      const detail = ev.summary || ev.message || ev.argsPreview || ev.error || '';
      const row = [turnTag, nameTag, detail].filter(Boolean).join(' · ');
      if (row) lines.push(`- ${row}`);
    }

    if (res && typeof res === 'object') {
      lines.push(`Results: status=${res.status || 'unknown'}, samples=${res.samplesExtracted || 0}, protocols=${res.protocolsExtracted || 0}`);
      if (Array.isArray(res.warnings) && res.warnings.length > 0) {
        lines.push(`Warnings: ${res.warnings.slice(0, 5).join('; ')}`);
      }
    } else if (draft && typeof draft === 'object') {
      const sCount = Array.isArray(draft.samples) ? draft.samples.length : 0;
      const pCount = Array.isArray(draft.protocols) ? draft.protocols.length : 0;
      lines.push(`Loaded ISA draft from ARC: ${sCount} sample(s), ${pCount} protocol step(s).`);
    }

    const userInstr = Array.isArray(metadata?.userInstructions) ? metadata.userInstructions : [];
    if (userInstr.length > 0) {
      lines.push('Recorded user instructions:');
      for (const item of userInstr.slice(-5)) {
        const txt = typeof item === 'string' ? item : String(item?.text || item?.instruction || '').trim();
        if (txt) lines.push(`  • ${txt}`);
      }
    }

    return lines.join('\n').slice(-MAX_STREAM_CHARS);
  }

  function buildArchivedTimeline(container, folder, metadata) {
    const items = [{
      kind: 'notice',
      variant: 'info',
      text: `Loaded existing conversion from ARC (${container}/${folder})`,
      ts: Date.now()
    }];
    const traceEvents = Array.isArray(metadata?.agentTrace?.events) ? metadata.agentTrace.events : [];
    for (const ev of traceEvents.slice(-20)) {
      if (!ev || typeof ev !== 'object') continue;
      const label = ev.tool || ev.name || ev.type || 'step';
      const detail = ev.summary || ev.message || ev.argsPreview || '';
      items.push({
        kind: 'info',
        text: `${ev.turn ? `Turn ${ev.turn} · ` : ''}${label}${detail ? `: ${detail}` : ''}`,
        ts: ev.ts || Date.now()
      });
    }
    const userInstr = Array.isArray(metadata?.userInstructions) ? metadata.userInstructions : [];
    for (const item of userInstr.slice(-5)) {
      const txt = typeof item === 'string' ? item : String(item?.text || item?.instruction || '').trim();
      if (txt) {
        items.push({ kind: 'user_queue', text: `💬 Previous instruction: ${txt}`, badge: 'Archived', ts: item?.ts || Date.now() });
      }
    }
    return items.slice(-MAX_TIMELINE_ITEMS);
  }

  function normalizeLearnedScope(scope) {
    return String(scope || '').trim().toLowerCase() === 'project' ? 'project' : 'personal';
  }

  // ---------------------------------------------------------------------------
  // Factory: createSessionStore({ storage })
  // ---------------------------------------------------------------------------
  function createSessionStore(options = {}) {
    const storage = resolveStorage(options && options.storage);
    const sessions = new Map();
    const subscribers = new Set();
    let activeKey = null;
    let currentBatchId = null;
    let projectRules = [];
    let activeProjectMeta = { arcName: '', gitRoot: '' };
    let accessSeq = 0;
    let idCounter = 0;

    function nextSeq() {
      accessSeq += 1;
      return accessSeq;
    }

    function nextId(prefix) {
      idCounter += 1;
      return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
    }

    function notify(event) {
      for (const fn of Array.from(subscribers)) {
        try { fn(event); } catch (_) {}
      }
    }

    function enforceSessionBounds() {
      while (sessions.size > MAX_SESSIONS) {
        let victimKey = null;
        let victimSeq = Infinity;
        for (const [k, s] of sessions.entries()) {
          if (s.status === 'running') continue;
          const seq = typeof s._accessSeq === 'number' ? s._accessSeq : 0;
          if (seq < victimSeq) {
            victimSeq = seq;
            victimKey = k;
          }
        }
        if (!victimKey) break;
        sessions.delete(victimKey);
        if (activeKey === victimKey) activeKey = null;
      }
    }

    function startNewBatch(batchId) {
      currentBatchId = String(batchId || '').trim() || nextId('batch');
      notify({ type: 'batch_start', batchId: currentBatchId });
      return currentBatchId;
    }

    function getCurrentBatchId() {
      return currentBatchId;
    }

    function createBlankSession(key) {
      const now = Date.now();
      return {
        key,
        sourceType: 'elabftw',
        entryType: 'experiment',
        entryId: '',
        title: '',
        assayId: '',
        status: 'idle',
        batchId: null,
        model: '',
        mode: '',
        startedAt: null,
        updatedAt: now,
        protocolText: '',
        streamText: '',
        timeline: [],
        draft: null,
        metadata: null,
        diffHtml: '',
        fileUrl: '',
        userMessages: [],
        arcContext: null,
        _accessSeq: nextSeq()
      };
    }

    function toPublicSession(s) {
      if (!s) return null;
      const copy = { ...s };
      delete copy._accessSeq;
      return copy;
    }

    function applySessionPatch(session, patch) {
      if (!patch || typeof patch !== 'object') return;
      const scalarFields = [
        'sourceType', 'entryType', 'entryId', 'title', 'assayId',
        'status', 'batchId', 'model', 'mode', 'startedAt', 'diffHtml', 'fileUrl'
      ];
      for (const field of scalarFields) {
        if (patch[field] !== undefined) session[field] = patch[field];
      }
      if (patch.isCurrentBatch === true && currentBatchId && patch.batchId === undefined) {
        session.batchId = currentBatchId;
      }
      if (patch.draft !== undefined) session.draft = patch.draft;
      if (patch.metadata !== undefined) session.metadata = patch.metadata;
      if (patch.arcContext !== undefined) session.arcContext = patch.arcContext;
      if (patch.protocolText !== undefined) {
        session.protocolText = String(patch.protocolText ?? '').slice(0, MAX_PROTOCOL_CHARS);
      }
      if (patch.streamText !== undefined) {
        const s = String(patch.streamText ?? '');
        session.streamText = s.length > MAX_STREAM_CHARS ? s.slice(-MAX_STREAM_CHARS) : s;
      }
      if (Array.isArray(patch.timeline)) {
        session.timeline = patch.timeline.slice(-MAX_TIMELINE_ITEMS);
      }
      if (Array.isArray(patch.userMessages)) {
        session.userMessages = patch.userMessages.slice(-MAX_USER_MESSAGES);
      }
      session.updatedAt = patch.updatedAt !== undefined ? patch.updatedAt : Date.now();
      session._accessSeq = nextSeq();
    }

    function upsertSession(key, patch = {}) {
      const normKey = String(key || '').trim();
      if (!normKey) return null;
      let session = sessions.get(normKey);
      if (!session) {
        session = createBlankSession(normKey);
        sessions.set(normKey, session);
      }
      applySessionPatch(session, patch);
      enforceSessionBounds();
      const pub = toPublicSession(session);
      notify({ type: 'upsert', key: normKey, session: pub });
      return pub;
    }

    function appendTimeline(key, item) {
      const normKey = String(key || '').trim();
      if (!normKey || item === undefined || item === null) return null;
      let session = sessions.get(normKey);
      if (!session) {
        session = createBlankSession(normKey);
        sessions.set(normKey, session);
      }
      const entry = typeof item === 'object'
        ? { ts: Date.now(), ...item }
        : { ts: Date.now(), type: 'info', text: String(item) };
      session.timeline.push(entry);
      if (session.timeline.length > MAX_TIMELINE_ITEMS) {
        session.timeline = session.timeline.slice(-MAX_TIMELINE_ITEMS);
      }
      session.updatedAt = Date.now();
      session._accessSeq = nextSeq();
      enforceSessionBounds();
      notify({ type: 'timeline', key: normKey, item: entry });
      return entry;
    }

    function appendStream(key, chunk) {
      const normKey = String(key || '').trim();
      if (!normKey) return '';
      let session = sessions.get(normKey);
      if (!session) {
        session = createBlankSession(normKey);
        sessions.set(normKey, session);
      }
      const next = session.streamText + String(chunk ?? '');
      session.streamText = next.length > MAX_STREAM_CHARS ? next.slice(-MAX_STREAM_CHARS) : next;
      session.updatedAt = Date.now();
      session._accessSeq = nextSeq();
      enforceSessionBounds();
      notify({ type: 'stream', key: normKey, length: session.streamText.length });
      return session.streamText;
    }

    // -------------------------------------------------------------------------
    // Two-Tier Bounded Learned Memory: Personal (localStorage) + Project (ARC)
    // -------------------------------------------------------------------------
    function readPersistedRules() {
      try {
        const raw = storage.getItem(FEEDBACK_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.rules) ? parsed.rules : []);
        return list
          .filter((r) => r && typeof r === 'object' && typeof r.instruction === 'string' && r.instruction.trim())
          .slice(0, MAX_LEARNED_RULES)
          .map((r) => ({ ...r, scope: 'personal' }));
      } catch (_) {
        return [];
      }
    }

    function writePersistedRules(rules) {
      const bounded = Array.isArray(rules)
        ? rules.slice(0, MAX_LEARNED_RULES).map((r) => ({ ...r, scope: 'personal' }))
        : [];
      try {
        if (bounded.length === 0 && typeof storage.removeItem === 'function') {
          storage.removeItem(FEEDBACK_STORAGE_KEY);
        } else {
          storage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify({ version: 1, rules: bounded }));
        }
      } catch (_) {}
    }

    function upsertRuleIntoList(list, opts, scope, now) {
      const scrubbed = scrubSensitiveText(opts.instruction || '', opts.extraSecrets, storage)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
      if (!scrubbed || scrubbed === '***') return null;

      const normKey = scrubbed.toLowerCase();
      const quotesSummary = scrubSensitiveText(opts.quotesSummary || '', opts.extraSecrets, storage)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_QUOTE_CHARS);
      const entryTitle = scrubSensitiveText(opts.entryTitle || '', opts.extraSecrets, storage)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      const sourceType = String(opts.sourceType || 'elabftw').trim().toLowerCase() || 'elabftw';
      const phase = String(opts.phase || 'steer').trim().toLowerCase() || 'steer';

      const nextList = list.slice();
      const existingIdx = nextList.findIndex((r) => String(r.normKey || r.instruction || '').trim().toLowerCase() === normKey);
      let saved;
      if (existingIdx >= 0) {
        const prev = nextList.splice(existingIdx, 1)[0];
        saved = {
          ...prev,
          instruction: scrubbed,
          normKey,
          scope,
          quotesSummary: quotesSummary || prev.quotesSummary || '',
          entryTitle: entryTitle || prev.entryTitle || '',
          sourceType: sourceType || prev.sourceType || 'elabftw',
          phase: phase || prev.phase || 'steer',
          warningNote: opts.warningNote !== undefined ? String(opts.warningNote || '').slice(0, 140) : (prev.warningNote || ''),
          warningDelta: typeof opts.warningDelta === 'number' ? opts.warningDelta : (prev.warningDelta ?? null),
          count: (Number(prev.count) || 1) + 1,
          updatedAt: now
        };
      } else {
        saved = {
          id: opts.id || nextId(scope === 'project' ? 'pfb' : 'fb'),
          instruction: scrubbed,
          normKey,
          scope,
          quotesSummary,
          entryTitle,
          sourceType,
          phase,
          warningNote: opts.warningNote ? String(opts.warningNote).slice(0, 140) : '',
          warningDelta: typeof opts.warningDelta === 'number' ? opts.warningDelta : null,
          count: Number(opts.count) || 1,
          createdAt: Number(opts.createdAt) || now,
          updatedAt: now
        };
      }
      nextList.unshift(saved);
      if (nextList.length > MAX_LEARNED_RULES) nextList.length = MAX_LEARNED_RULES;
      return { saved, list: nextList };
    }

    function recordLearnedInstruction(input) {
      const opts = typeof input === 'string' ? { instruction: input } : (input || {});
      const scope = normalizeLearnedScope(opts.scope);
      const now = Date.now();
      const baseList = scope === 'project' ? projectRules : readPersistedRules();
      const res = upsertRuleIntoList(baseList, opts, scope, now);
      if (!res) return null;

      if (scope === 'project') {
        projectRules = res.list;
      } else {
        writePersistedRules(res.list);
      }
      notify({ type: 'learned_memory', action: 'record', scope, rule: res.saved });
      return { ...res.saved };
    }

    function getLearnedInstructions(opts = {}) {
      const filter = opts && opts.scope ? String(opts.scope).trim().toLowerCase() : 'all';
      const proj = projectRules.map((r) => ({ ...r, scope: 'project' }));
      const pers = readPersistedRules().map((r) => ({ ...r, scope: 'personal' }));
      if (filter === 'project') return proj;
      if (filter === 'personal') return pers;
      return [...proj, ...pers];
    }

    function setLearnedInstructionScope(id, targetScope) {
      const targetId = String(id || '').trim();
      const nextScope = normalizeLearnedScope(targetScope);
      if (!targetId) return null;

      const projIdx = projectRules.findIndex((r) => r.id === targetId);
      const personalList = readPersistedRules();
      const persIdx = personalList.findIndex((r) => r.id === targetId);

      if (projIdx >= 0 && nextScope === 'personal') {
        const [item] = projectRules.splice(projIdx, 1);
        const res = upsertRuleIntoList(personalList, { ...item, id: item.id }, 'personal', Date.now());
        if (res) writePersistedRules(res.list);
        notify({ type: 'learned_memory', action: 'scope_change', id: targetId, scope: 'personal' });
        return res ? { ...res.saved } : null;
      }
      if (persIdx >= 0 && nextScope === 'project') {
        const [item] = personalList.splice(persIdx, 1);
        writePersistedRules(personalList);
        const res = upsertRuleIntoList(projectRules, { ...item, id: item.id }, 'project', Date.now());
        if (res) projectRules = res.list;
        notify({ type: 'learned_memory', action: 'scope_change', id: targetId, scope: 'project' });
        return res ? { ...res.saved } : null;
      }
      return null;
    }

    function updateLearnedInstruction(id, patch = {}) {
      const targetId = String(id || '').trim();
      if (!targetId) return null;
      const now = Date.now();
      const projIdx = projectRules.findIndex((r) => r.id === targetId);
      const personalList = readPersistedRules();
      const persIdx = personalList.findIndex((r) => r.id === targetId);
      const current = projIdx >= 0 ? projectRules[projIdx] : (persIdx >= 0 ? personalList[persIdx] : null);
      if (!current) return null;

      const currentScope = projIdx >= 0 ? 'project' : 'personal';
      const nextScope = patch.scope !== undefined ? normalizeLearnedScope(patch.scope) : currentScope;
      const rawText = patch.instruction !== undefined ? patch.instruction : current.instruction;
      const scrubbed = scrubSensitiveText(rawText, patch.extraSecrets, storage).replace(/\s+/g, ' ').trim().slice(0, 500);
      if (!scrubbed || scrubbed === '***') return null;

      const updated = {
        ...current,
        instruction: scrubbed,
        normKey: scrubbed.toLowerCase(),
        scope: nextScope,
        ...(patch.warningNote !== undefined ? { warningNote: String(patch.warningNote || '').slice(0, 140) } : {}),
        ...(typeof patch.warningDelta === 'number' ? { warningDelta: patch.warningDelta } : {}),
        updatedAt: now
      };

      if (currentScope === 'project') projectRules.splice(projIdx, 1);
      else personalList.splice(persIdx, 1);

      if (nextScope === 'project') {
        const deduped = projectRules.filter((r) => r.normKey !== updated.normKey);
        deduped.unshift(updated);
        if (deduped.length > MAX_LEARNED_RULES) deduped.length = MAX_LEARNED_RULES;
        projectRules = deduped;
        if (currentScope === 'personal') writePersistedRules(personalList);
      } else {
        const deduped = personalList.filter((r) => r.normKey !== updated.normKey);
        deduped.unshift(updated);
        if (deduped.length > MAX_LEARNED_RULES) deduped.length = MAX_LEARNED_RULES;
        writePersistedRules(deduped);
      }
      notify({ type: 'learned_memory', action: 'update', id: targetId, scope: nextScope, rule: updated });
      return { ...updated };
    }

    function deleteLearnedInstruction(id) {
      const targetId = String(id || '').trim();
      if (!targetId) return false;
      let removed = false;
      let scope = 'personal';
      const nextProj = projectRules.filter((r) => r.id !== targetId);
      if (nextProj.length !== projectRules.length) {
        projectRules = nextProj;
        removed = true;
        scope = 'project';
      }
      const rules = readPersistedRules();
      const nextPers = rules.filter((r) => r.id !== targetId);
      if (nextPers.length !== rules.length) {
        writePersistedRules(nextPers);
        removed = true;
      }
      if (!removed) return false;
      notify({ type: 'learned_memory', action: 'delete', id: targetId, scope });
      return true;
    }

    function clearLearnedInstructions(scopeFilter) {
      const filter = String(scopeFilter || 'all').trim().toLowerCase();
      if (filter === 'all' || filter === 'project') {
        projectRules = [];
      }
      if (filter === 'all' || filter === 'personal') {
        writePersistedRules([]);
      }
      notify({ type: 'learned_memory', action: 'clear', scope: filter });
    }

    function loadProjectMemoryFromArcMemfs({ fs: fsImpl, gitRoot = '', arcName = '' } = {}) {
      const baseRoot = String(gitRoot || arcName || '').replace(/\/+$/, '');
      const resolvedArcName = String(arcName || baseRoot.replace(/^\/+/, '').split('/')[0] || '').trim();
      activeProjectMeta = { arcName: resolvedArcName, gitRoot: baseRoot };
      if (!fsImpl || !baseRoot) {
        projectRules = [];
        notify({ type: 'learned_memory', action: 'load_project', count: 0 });
        return [];
      }
      const memPath = joinMemfsPath(baseRoot, PROJECT_MEMORY_REL_PATH);
      const parsed = safeReadJson(fsImpl, memPath);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.rules) ? parsed.rules : []);
      projectRules = list
        .filter((r) => r && typeof r === 'object' && typeof r.instruction === 'string' && r.instruction.trim())
        .slice(0, MAX_LEARNED_RULES)
        .map((r) => ({
          ...r,
          id: r.id || nextId('pfb'),
          instruction: scrubSensitiveText(r.instruction, [], storage).replace(/\s+/g, ' ').trim().slice(0, 500),
          normKey: String(r.normKey || r.instruction).trim().toLowerCase(),
          scope: 'project'
        }))
        .filter((r) => r.instruction && r.instruction !== '***');
      notify({ type: 'learned_memory', action: 'load_project', arcName: resolvedArcName, count: projectRules.length });
      return projectRules.map((r) => ({ ...r }));
    }

    function saveProjectMemoryToArcMemfs({ fs: fsImpl, gitRoot = '' } = {}) {
      const baseRoot = String(gitRoot || activeProjectMeta.gitRoot || '').replace(/\/+$/, '');
      if (!fsImpl || !baseRoot || typeof fsImpl.writeFileSync !== 'function') return null;
      const metaDir = joinMemfsPath(baseRoot, 'elab2arc-metadata');
      const memPath = joinMemfsPath(baseRoot, PROJECT_MEMORY_REL_PATH);
      try {
        if (projectRules.length === 0) {
          if (safeExists(fsImpl, memPath) && typeof fsImpl.unlinkSync === 'function') {
            fsImpl.unlinkSync(memPath);
          }
          return null;
        }
        if (!safeExists(fsImpl, metaDir) && typeof fsImpl.mkdirSync === 'function') {
          fsImpl.mkdirSync(metaDir, { recursive: true });
        }
        const payload = {
          schema: 'elab2arc-project-memory/1',
          arcName: activeProjectMeta.arcName || baseRoot.replace(/^\/+/, '').split('/')[0] || '',
          updatedAt: new Date().toISOString(),
          rules: projectRules.slice(0, MAX_LEARNED_RULES).map((r) => ({
            id: r.id,
            instruction: scrubSensitiveText(r.instruction, [], storage).replace(/\s+/g, ' ').trim().slice(0, 500),
            quotesSummary: r.quotesSummary || '',
            entryTitle: r.entryTitle || '',
            sourceType: r.sourceType || 'elabftw',
            phase: r.phase || 'refine',
            warningNote: r.warningNote || '',
            warningDelta: typeof r.warningDelta === 'number' ? r.warningDelta : null,
            count: Number(r.count) || 1,
            createdAt: r.createdAt || Date.now(),
            updatedAt: r.updatedAt || Date.now()
          }))
        };
        fsImpl.writeFileSync(memPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
        return PROJECT_MEMORY_REL_PATH;
      } catch (_) {
        return null;
      }
    }

    function getActiveProjectMemoryMeta() {
      return { ...activeProjectMeta, relPath: PROJECT_MEMORY_REL_PATH };
    }

    function buildLearnedPreferencesPromptBlock(opts = {}) {
      const maxItems = Math.max(1, Number(opts?.maxItems) || 14);
      const maxChars = Math.max(80, Number(opts?.maxChars) || 1400);
      const merged = getLearnedInstructions();
      if (merged.length === 0) return '';

      const header = '## Learned User Preferences (from previous conversions)\nFollow these user-specified rules whenever applicable:';
      if (header.length >= maxChars) return '';

      let out = header;
      let added = 0;
      const seenNorm = new Set();
      for (const rule of merged) {
        if (added >= maxItems) break;
        const cleanRule = scrubSensitiveText(rule.instruction, [], storage).replace(/\s+/g, ' ').trim();
        if (!cleanRule) continue;
        const norm = cleanRule.toLowerCase();
        if (seenNorm.has(norm)) continue;
        seenNorm.add(norm);
        const scopeTag = rule.scope === 'project' ? '[Project ARC] ' : '';
        const bullet = `\n- ${scopeTag}${cleanRule}`;
        if (out.length + bullet.length <= maxChars) {
          out += bullet;
          added += 1;
        } else if (added === 0) {
          const remain = maxChars - out.length - 4;
          if (remain >= 10) {
            out += `\n- ${scopeTag}${cleanRule.slice(0, remain).trimEnd()}…`;
            added += 1;
          }
          break;
        } else {
          break;
        }
      }
      return added > 0 ? out : '';
    }

    // -------------------------------------------------------------------------
    // Bounded Recent Prompt History (Opt-in source for Learned Memory)
    // -------------------------------------------------------------------------
    function readPromptHistory() {
      try {
        const raw = storage.getItem(PROMPT_HISTORY_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : []);
        return list
          .filter((item) => item && typeof item === 'object' && typeof item.text === 'string' && item.text.trim())
          .slice(0, MAX_PROMPT_HISTORY);
      } catch (_) {
        return [];
      }
    }

    function writePromptHistory(items) {
      const bounded = Array.isArray(items) ? items.slice(0, MAX_PROMPT_HISTORY) : [];
      try {
        if (bounded.length === 0 && typeof storage.removeItem === 'function') {
          storage.removeItem(PROMPT_HISTORY_STORAGE_KEY);
        } else {
          storage.setItem(PROMPT_HISTORY_STORAGE_KEY, JSON.stringify({ version: 1, items: bounded }));
        }
      } catch (_) {}
    }

    function recordPromptHistory(input) {
      const opts = typeof input === 'string' ? { text: input } : (input || {});
      const clean = scrubSensitiveText(opts.text || opts.instruction || '', opts.extraSecrets, storage)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
      if (!clean || clean === '***') return null;

      const now = Date.now();
      const normKey = clean.toLowerCase();
      const items = readPromptHistory();
      const existingIdx = items.findIndex((it) => String(it.text || '').trim().toLowerCase() === normKey);
      let entry;
      if (existingIdx >= 0) {
        const prev = items.splice(existingIdx, 1)[0];
        entry = {
          ...prev,
          text: clean,
          quotesSummary: scrubSensitiveText(opts.quotesSummary || prev.quotesSummary || '', opts.extraSecrets, storage).slice(0, MAX_QUOTE_CHARS),
          entryTitle: scrubSensitiveText(opts.entryTitle || prev.entryTitle || '', opts.extraSecrets, storage).slice(0, 120),
          sourceType: String(opts.sourceType || prev.sourceType || 'elabftw'),
          phase: String(opts.phase || prev.phase || 'steer'),
          ...(typeof opts.warningsBefore === 'number' ? { warningsBefore: opts.warningsBefore } : {}),
          useCount: (Number(prev.useCount) || 1) + 1,
          updatedAt: now
        };
      } else {
        entry = {
          id: nextId('ph'),
          text: clean,
          quotesSummary: scrubSensitiveText(opts.quotesSummary || '', opts.extraSecrets, storage).slice(0, MAX_QUOTE_CHARS),
          entryTitle: scrubSensitiveText(opts.entryTitle || '', opts.extraSecrets, storage).slice(0, 120),
          sourceType: String(opts.sourceType || 'elabftw'),
          phase: String(opts.phase || 'steer'),
          warningsBefore: typeof opts.warningsBefore === 'number' ? opts.warningsBefore : null,
          warningsAfter: null,
          warningDelta: null,
          resolvedCodes: [],
          savedToMemoryId: null,
          savedScope: null,
          useCount: 1,
          createdAt: now,
          updatedAt: now
        };
      }
      items.unshift(entry);
      if (items.length > MAX_PROMPT_HISTORY) items.length = MAX_PROMPT_HISTORY;
      writePromptHistory(items);
      notify({ type: 'prompt_history', action: 'record', item: entry });
      return { ...entry };
    }

    function getPromptHistory() {
      return readPromptHistory().map((it) => ({ ...it }));
    }

    function updatePromptHistoryImpact(id, impact = {}) {
      const targetId = String(id || '').trim();
      if (!targetId) return null;
      const items = readPromptHistory();
      const idx = items.findIndex((it) => it.id === targetId);
      if (idx < 0) return null;
      const wb = typeof impact.warningsBefore === 'number' ? impact.warningsBefore : items[idx].warningsBefore;
      const wa = typeof impact.warningsAfter === 'number' ? impact.warningsAfter : items[idx].warningsAfter;
      const delta = typeof impact.warningDelta === 'number'
        ? impact.warningDelta
        : (typeof wb === 'number' && typeof wa === 'number' ? wa - wb : (items[idx].warningDelta ?? null));
      const updated = {
        ...items[idx],
        warningsBefore: wb,
        warningsAfter: wa,
        warningDelta: delta,
        resolvedCodes: Array.isArray(impact.resolvedCodes) ? impact.resolvedCodes.slice(0, 8) : (items[idx].resolvedCodes || []),
        updatedAt: Date.now()
      };
      items[idx] = updated;
      writePromptHistory(items);
      notify({ type: 'prompt_history', action: 'impact', item: updated });
      return { ...updated };
    }

    function promotePromptHistoryToMemory(historyId, opts = {}) {
      const targetId = String(historyId || '').trim();
      const items = readPromptHistory();
      const idx = items.findIndex((it) => it.id === targetId);
      if (idx < 0) return null;
      const item = items[idx];
      const scope = normalizeLearnedScope(opts.scope);
      const textToSave = opts.editedText !== undefined ? opts.editedText : item.text;
      let warningNote = String(opts.warningNote || '').trim();
      const resolvedDelta = typeof opts.warningDelta === 'number'
        ? opts.warningDelta
        : (typeof item.warningDelta === 'number'
          ? item.warningDelta
          : (typeof item.warningsBefore === 'number' && typeof item.warningsAfter === 'number'
            ? item.warningsAfter - item.warningsBefore
            : null));
      if (!warningNote && typeof item.warningsBefore === 'number' && typeof item.warningsAfter === 'number') {
        const d = item.warningsAfter - item.warningsBefore;
        warningNote = d < 0
          ? `Reduced warnings ${item.warningsBefore}→${item.warningsAfter} (${d})`
          : (item.warningsAfter === 0 ? '0 warnings' : `Warnings ${item.warningsBefore}→${item.warningsAfter}`);
      }
      const saved = recordLearnedInstruction({
        instruction: textToSave,
        scope,
        quotesSummary: item.quotesSummary || '',
        entryTitle: item.entryTitle || '',
        sourceType: item.sourceType || 'elabftw',
        phase: item.phase || 'refine',
        warningNote,
        warningDelta: resolvedDelta
      });
      if (!saved) return null;
      items[idx] = { ...item, savedToMemoryId: saved.id, savedScope: scope, updatedAt: Date.now() };
      writePromptHistory(items);
      notify({ type: 'prompt_history', action: 'promote', item: items[idx], rule: saved });
      return saved;
    }

    function deletePromptHistoryItem(id) {
      const targetId = String(id || '').trim();
      if (!targetId) return false;
      const items = readPromptHistory();
      const next = items.filter((it) => it.id !== targetId);
      if (next.length === items.length) return false;
      writePromptHistory(next);
      notify({ type: 'prompt_history', action: 'delete', id: targetId });
      return true;
    }

    function clearPromptHistory() {
      writePromptHistory([]);
      notify({ type: 'prompt_history', action: 'clear' });
    }

    function recordUserMessage(key, msgOpts = {}) {
      const normKey = String(key || '').trim();
      if (!normKey) return null;
      let session = sessions.get(normKey);
      if (!session) {
        session = createBlankSession(normKey);
        sessions.set(normKey, session);
      }
      const rawText = typeof msgOpts === 'string' ? msgOpts : String(msgOpts?.text ?? '');
      const cleanText = scrubSensitiveText(rawText, msgOpts?.extraSecrets, storage).trim();
      const normQuotes = normalizeQuotesList(msgOpts?.quotes);
      const phase = String(msgOpts?.phase || 'steer').trim().toLowerCase() || 'steer';

      let historyItem = null;
      if (cleanText) {
        historyItem = recordPromptHistory({
          text: cleanText,
          quotesSummary: summarizeQuotes(normQuotes),
          entryTitle: session.title || session.assayId || normKey,
          sourceType: session.sourceType || 'elabftw',
          phase,
          warningsBefore: typeof msgOpts?.warningsBefore === 'number' ? msgOpts.warningsBefore : undefined
        });
      }

      const msg = {
        id: nextId('um'),
        historyId: historyItem ? historyItem.id : null,
        text: cleanText,
        quotes: normQuotes,
        phase,
        ts: Date.now()
      };
      session.userMessages.push(msg);
      if (session.userMessages.length > MAX_USER_MESSAGES) {
        session.userMessages = session.userMessages.slice(-MAX_USER_MESSAGES);
      }
      session.updatedAt = Date.now();
      session._accessSeq = nextSeq();
      enforceSessionBounds();

      // Opt-in memory: only add to Learned Memory when explicitly requested!
      if (cleanText && msgOpts && msgOpts.saveToMemory === true) {
        const saved = recordLearnedInstruction({
          instruction: cleanText,
          scope: msgOpts.memoryScope || 'personal',
          quotesSummary: summarizeQuotes(normQuotes),
          entryTitle: session.title || session.assayId || normKey,
          sourceType: session.sourceType || 'elabftw',
          phase
        });
        if (saved && historyItem) {
          const hList = readPromptHistory();
          const hIdx = hList.findIndex((it) => it.id === historyItem.id);
          if (hIdx >= 0) {
            hList[hIdx] = { ...hList[hIdx], savedToMemoryId: saved.id, savedScope: saved.scope };
            writePromptHistory(hList);
          }
        }
      }

      notify({ type: 'user_message', key: normKey, message: msg });
      return msg;
    }

    function getSession(key) {
      const normKey = String(key || '').trim();
      if (!normKey || !sessions.has(normKey)) return null;
      return toPublicSession(sessions.get(normKey));
    }

    function listSessions() {
      return Array.from(sessions.values()).map(toPublicSession);
    }

    function getActiveKey() {
      return activeKey;
    }

    function setActiveKey(key) {
      const nextKey = key === null || key === undefined ? null : (String(key).trim() || null);
      activeKey = nextKey;
      if (nextKey && sessions.has(nextKey)) {
        sessions.get(nextKey)._accessSeq = nextSeq();
      }
      notify({ type: 'active', key: activeKey });
      return activeKey;
    }

    function clearSessions() {
      sessions.clear();
      activeKey = null;
      notify({ type: 'clear_sessions' });
    }

    function subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      subscribers.add(fn);
      return () => { subscribers.delete(fn); };
    }

    function hasExistingSessionForTarget(key, folder, entryDir) {
      if (sessions.has(key)) return true;
      for (const s of sessions.values()) {
        if (s.assayId && s.assayId === folder) return true;
        if (s.arcContext && s.arcContext.baseAssayPath && s.arcContext.baseAssayPath === entryDir) return true;
      }
      return false;
    }

    function loadSessionsFromArcMemfs({ fs: fsImpl, gitRoot = '', arcName = '' } = {}) {
      const baseRoot = String(gitRoot || arcName || '').replace(/\/+$/, '');
      if (!fsImpl || !baseRoot || !safeExists(fsImpl, baseRoot)) return [];

      const loaded = [];
      const resolvedArcName = String(arcName || baseRoot.replace(/^\/+/, '').split('/')[0] || '').trim();

      for (const container of ['assays', 'studies']) {
        if (loaded.length >= MAX_MEMFS_LOAD) break;
        const containerDir = joinMemfsPath(baseRoot, container);
        const folders = safeReaddir(fsImpl, containerDir);
        for (const folder of folders) {
          if (loaded.length >= MAX_MEMFS_LOAD) break;
          if (!folder || folder.startsWith('.')) continue;

          const entryDir = joinMemfsPath(containerDir, folder);
          const protocolsDir = joinMemfsPath(entryDir, 'protocols');
          const protoFiles = safeReaddir(fsImpl, protocolsDir);
          const jsonFiles = protoFiles.filter((f) => /\.elab2arc\.json$/i.test(f));
          if (jsonFiles.length === 0) continue;

          const metadata = readLatestMetadataFromEntryDir(fsImpl, entryDir);

          for (const jsonFile of jsonFiles) {
            if (loaded.length >= MAX_MEMFS_LOAD) break;
            const jsonPath = joinMemfsPath(protocolsDir, jsonFile);
            const draft = safeReadJson(fsImpl, jsonPath);
            if (!draft) continue;

            const identity = deriveSessionIdentityFromMemfs({ container, folder, metadata });
            if (hasExistingSessionForTarget(identity.key, folder, entryDir)) continue;

            const mdInfo = findCompanionMarkdown(fsImpl, entryDir, protocolsDir, protoFiles, jsonFile, metadata);
            const promptText = buildArchivedPromptText(mdInfo.text, metadata);
            const streamSummary = buildArchivedStreamSummary(metadata, draft);
            const archivedTimeline = buildArchivedTimeline(container, folder, metadata);
            const session = upsertSession(identity.key, {
              sourceType: identity.sourceType,
              entryType: identity.entryType,
              entryId: identity.entryId,
              title: identity.title,
              assayId: folder,
              status: 'loaded',
              batchId: null,
              model: metadata?.llm?.modelUsed || metadata?.llm?.model || '',
              mode: metadata?.llm?.mode || '',
              protocolText: promptText,
              streamText: streamSummary,
              draft,
              metadata,
              timeline: archivedTimeline,
              arcContext: {
                gitRoot: baseRoot,
                arcName: resolvedArcName,
                container,
                assayId: folder,
                baseAssayPath: entryDir,
                protocolFilename: mdInfo.filename || jsonFile.replace(/\.elab2arc\.json$/i, '.elab2arc.md'),
                protocolPath: mdInfo.path,
                jsonFilename: jsonFile,
                jsonPath
              }
            });
            if (session) loaded.push(session);
          }
        }
      }

      loadProjectMemoryFromArcMemfs({ fs: fsImpl, gitRoot: baseRoot, arcName: resolvedArcName });
      return loaded;
    }

    return {
      MAX_SESSIONS,
      MAX_TIMELINE_ITEMS,
      MAX_STREAM_CHARS,
      MAX_PROTOCOL_CHARS,
      MAX_USER_MESSAGES,
      MAX_LEARNED_RULES,
      MAX_PROMPT_HISTORY,
      FEEDBACK_STORAGE_KEY,
      PROMPT_HISTORY_STORAGE_KEY,
      PROJECT_MEMORY_REL_PATH,
      makeSessionKey,
      formatQuotedInstruction,
      scrubSensitiveText,
      startNewBatch,
      getCurrentBatchId,
      upsertSession,
      appendTimeline,
      appendStream,
      recordUserMessage,
      getSession,
      listSessions,
      getActiveKey,
      setActiveKey,
      clearSessions,
      subscribe,
      loadSessionsFromArcMemfs,
      loadProjectMemoryFromArcMemfs,
      saveProjectMemoryToArcMemfs,
      getActiveProjectMemoryMeta,
      recordLearnedInstruction,
      updateLearnedInstruction,
      setLearnedInstructionScope,
      getLearnedInstructions,
      deleteLearnedInstruction,
      clearLearnedInstructions,
      buildLearnedPreferencesPromptBlock,
      recordPromptHistory,
      getPromptHistory,
      updatePromptHistoryImpact,
      promotePromptHistoryToMemory,
      deletePromptHistoryItem,
      clearPromptHistory
    };
  }

  const defaultStore = createSessionStore();
  return {
    ...defaultStore,
    createSessionStore
  };
});
