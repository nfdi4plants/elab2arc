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
  const FEEDBACK_STORAGE_KEY = 'elab2arc_user_feedback_memory_v1';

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

  function findCompanionMarkdown(fsImpl, protocolsDir, protoFiles, jsonFile) {
    const base = jsonFile.replace(/\.elab2arc\.json$/i, '');
    const candidates = [
      `${base}.elab2arc.md`,
      `${base}.md`,
      ...protoFiles.filter((f) => /\.md$/i.test(f))
    ];
    for (const cand of candidates) {
      if (!protoFiles.includes(cand)) continue;
      const fullPath = joinMemfsPath(protocolsDir, cand);
      const text = safeReadText(fsImpl, fullPath);
      if (text !== null) {
        return { filename: cand, path: fullPath, text };
      }
    }
    return { filename: '', path: '', text: '' };
  }

  // ---------------------------------------------------------------------------
  // Factory: createSessionStore({ storage })
  // ---------------------------------------------------------------------------
  function createSessionStore(options = {}) {
    const storage = resolveStorage(options && options.storage);
    const sessions = new Map();
    const subscribers = new Set();
    let activeKey = null;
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
        'status', 'model', 'mode', 'startedAt', 'diffHtml', 'fileUrl'
      ];
      for (const field of scalarFields) {
        if (patch[field] !== undefined) session[field] = patch[field];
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
    // Bounded Persistent UserFeedbackMemory
    // -------------------------------------------------------------------------
    function readPersistedRules() {
      try {
        const raw = storage.getItem(FEEDBACK_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.rules) ? parsed.rules : []);
        return list
          .filter((r) => r && typeof r === 'object' && typeof r.instruction === 'string' && r.instruction.trim())
          .slice(0, MAX_LEARNED_RULES);
      } catch (_) {
        return [];
      }
    }

    function writePersistedRules(rules) {
      const bounded = Array.isArray(rules) ? rules.slice(0, MAX_LEARNED_RULES) : [];
      try {
        if (bounded.length === 0 && typeof storage.removeItem === 'function') {
          storage.removeItem(FEEDBACK_STORAGE_KEY);
        } else {
          storage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify({ version: 1, rules: bounded }));
        }
      } catch (_) {}
    }

    function recordLearnedInstruction(input) {
      const opts = typeof input === 'string' ? { instruction: input } : (input || {});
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
      const now = Date.now();

      const rules = readPersistedRules();
      const existingIdx = rules.findIndex((r) => String(r.normKey || r.instruction || '').trim().toLowerCase() === normKey);
      let saved;
      if (existingIdx >= 0) {
        const prev = rules.splice(existingIdx, 1)[0];
        saved = {
          ...prev,
          instruction: scrubbed,
          normKey,
          quotesSummary: quotesSummary || prev.quotesSummary || '',
          entryTitle: entryTitle || prev.entryTitle || '',
          sourceType: sourceType || prev.sourceType || 'elabftw',
          phase: phase || prev.phase || 'steer',
          count: (Number(prev.count) || 1) + 1,
          updatedAt: now
        };
      } else {
        saved = {
          id: nextId('fb'),
          instruction: scrubbed,
          normKey,
          quotesSummary,
          entryTitle,
          sourceType,
          phase,
          count: 1,
          createdAt: now,
          updatedAt: now
        };
      }

      // Most-recent first; enforce MAX_LEARNED_RULES cap
      rules.unshift(saved);
      if (rules.length > MAX_LEARNED_RULES) {
        rules.length = MAX_LEARNED_RULES;
      }
      writePersistedRules(rules);
      notify({ type: 'learned_memory', action: 'record', rule: saved });
      return { ...saved };
    }

    function getLearnedInstructions() {
      return readPersistedRules().map((r) => ({ ...r }));
    }

    function deleteLearnedInstruction(id) {
      const targetId = String(id || '').trim();
      if (!targetId) return false;
      const rules = readPersistedRules();
      const next = rules.filter((r) => r.id !== targetId);
      if (next.length === rules.length) return false;
      writePersistedRules(next);
      notify({ type: 'learned_memory', action: 'delete', id: targetId });
      return true;
    }

    function clearLearnedInstructions() {
      writePersistedRules([]);
      notify({ type: 'learned_memory', action: 'clear' });
    }

    function buildLearnedPreferencesPromptBlock(opts = {}) {
      const maxItems = Math.max(1, Number(opts?.maxItems) || 12);
      const maxChars = Math.max(80, Number(opts?.maxChars) || 1200);
      const rules = readPersistedRules();
      if (rules.length === 0) return '';

      const header = '## Learned User Preferences (from previous conversions)\nFollow these user-specified rules whenever applicable:';
      if (header.length >= maxChars) return '';

      let out = header;
      let added = 0;
      for (const rule of rules.slice(0, maxItems)) {
        const cleanRule = scrubSensitiveText(rule.instruction, [], storage).replace(/\s+/g, ' ').trim();
        if (!cleanRule) continue;
        const bullet = `\n- ${cleanRule}`;
        if (out.length + bullet.length <= maxChars) {
          out += bullet;
          added += 1;
        } else if (added === 0) {
          const remain = maxChars - out.length - 4;
          if (remain >= 10) {
            out += `\n- ${cleanRule.slice(0, remain).trimEnd()}…`;
            added += 1;
          }
          break;
        } else {
          break;
        }
      }
      return added > 0 ? out : '';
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

      const msg = {
        id: nextId('um'),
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

      if (cleanText) {
        recordLearnedInstruction({
          instruction: cleanText,
          quotesSummary: summarizeQuotes(normQuotes),
          entryTitle: session.title || session.assayId || normKey,
          sourceType: session.sourceType || 'elabftw',
          phase
        });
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

          const metadata = safeReadJson(fsImpl, joinMemfsPath(entryDir, 'elab2arc-metadata', 'latest.json'));

          for (const jsonFile of jsonFiles) {
            if (loaded.length >= MAX_MEMFS_LOAD) break;
            const jsonPath = joinMemfsPath(protocolsDir, jsonFile);
            const draft = safeReadJson(fsImpl, jsonPath);
            if (!draft) continue;

            const identity = deriveSessionIdentityFromMemfs({ container, folder, metadata });
            if (hasExistingSessionForTarget(identity.key, folder, entryDir)) continue;

            const mdInfo = findCompanionMarkdown(fsImpl, protocolsDir, protoFiles, jsonFile);
            const session = upsertSession(identity.key, {
              sourceType: identity.sourceType,
              entryType: identity.entryType,
              entryId: identity.entryId,
              title: identity.title,
              assayId: folder,
              status: 'loaded',
              model: metadata?.llm?.modelUsed || metadata?.llm?.model || '',
              mode: metadata?.llm?.mode || '',
              protocolText: mdInfo.text,
              draft,
              metadata,
              timeline: [{ type: 'info', text: `Loaded existing conversion from ARC (${container}/${folder})`, ts: Date.now() }],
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

      return loaded;
    }

    return {
      MAX_SESSIONS,
      MAX_TIMELINE_ITEMS,
      MAX_STREAM_CHARS,
      MAX_PROTOCOL_CHARS,
      MAX_USER_MESSAGES,
      MAX_LEARNED_RULES,
      FEEDBACK_STORAGE_KEY,
      makeSessionKey,
      formatQuotedInstruction,
      scrubSensitiveText,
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
      recordLearnedInstruction,
      getLearnedInstructions,
      deleteLearnedInstruction,
      clearLearnedInstructions,
      buildLearnedPreferencesPromptBlock
    };
  }

  const defaultStore = createSessionStore();
  return {
    ...defaultStore,
    createSessionStore
  };
});
