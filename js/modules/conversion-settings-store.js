/**
 * Unified Zustand Vanilla Store for Elab2ARC conversion settings, ARC target,
 * entry selection, unchanged-entry handling policy, and per-ARC raw sync cache.
 *
 * Architectural invariant:
 *   UI components (Step 3 panel, Side-by-Side workbench, Tokens tab, Consent UI)
 *   AND conversion execution (checkIncrementalSync, applyConversionPolicy,
 *   llm-service, processExperiment) read from the EXACT SAME store state and
 *   evaluate policy with the EXACT SAME pure selector (`evaluateEntryPolicy`).
 *
 * Security invariant:
 *   NEVER stores API keys, GitLab tokens, eLabFTW tokens, or credentials.
 */
(function (root, factory) {
  let zustand = root && root.ZustandVanilla;
  if (!zustand && typeof require === 'function') {
    try {
      const req = require('../vendor/zustand-vanilla.js');
      zustand = req && typeof req.createStore === 'function' ? req : (root && root.ZustandVanilla);
    } catch (_) {
      zustand = null;
    }
  }
  const api = factory(root, zustand);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcStoreFactory = api;
    if (!root.Elab2ArcStore) {
      root.Elab2ArcStore = api.defaultStore;
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root, zustand) {
  'use strict';

  if (!zustand || typeof zustand.createStore !== 'function') {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[Elab2ArcStore] ZustandVanilla is missing; falling back to minimal store implementation.');
    }
  }

  const createStore = zustand && typeof zustand.createStore === 'function'
    ? zustand.createStore
    : function minimalCreateStore(createState) {
        let state;
        const listeners = new Set();
        const setState = (partial, replace) => {
          const next = typeof partial === 'function' ? partial(state) : partial;
          if (!Object.is(next, state)) {
            const prev = state;
            state = (replace != null ? replace : (typeof next !== 'object' || next === null))
              ? next
              : Object.assign({}, state, next);
            listeners.forEach((fn) => fn(state, prev));
          }
        };
        const api = {
          setState,
          getState: () => state,
          getInitialState: () => initialState,
          subscribe: (fn) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
          }
        };
        const initialState = (state = createState(setState, api.getState, api));
        return api;
      };

  const DEFAULT_PROVIDER = 'dataplan';
  const CONSENT_GROUPS = Object.freeze(['together', 'community']);
  const VALID_PROVIDERS = Object.freeze([
    'dataplan',
    'together',
    'omlx',
    'lmstudio',
    'ollama',
    'custom'
  ]);
  const VALID_TOGETHER_MODELS = Object.freeze([
    'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
    'openai/gpt-oss-120b'
  ]);
  const DEFAULT_MODELS = Object.freeze({
    dataplan: 'MiniMax-M3.1-Flash',
    together: 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
    omlx: 'Inkling-2-Mini-MLX-4bit',
    lmstudio: 'local-model',
    ollama: 'llama3',
    custom: 'local-model'
  });
  const PREDEFINED_PROVIDER_MODELS = Object.freeze({
    dataplan: 'MiniMax-M3.1-Flash'
  });
  const PROVIDER_DISPLAY_META = Object.freeze({
    dataplan: { isCommunity: true, server: 'DataPLANT Community Server (h.dataplan.top)' },
    omlx: { isCommunity: false, server: 'oMLX (Local)' },
    lmstudio: { isCommunity: false, server: 'LM Studio (Local)' },
    ollama: { isCommunity: false, server: 'Ollama (Local)' },
    together: { isCommunity: false, server: 'Together.AI' },
    custom: { isCommunity: false, server: 'Custom API' }
  });
  const PROVIDER_STORAGE_MODEL_KEY = Object.freeze({
    together: 'togetherAIModel',
    omlx: 'omlxModel',
    lmstudio: 'lmstudioModel',
    ollama: 'ollamaModel',
    custom: 'llmCustomModel'
  });
  const DEFAULT_CUSTOM_ENDPOINT = 'http://localhost:11434/v1/chat/completions';
  const TERMINAL_SYNC_STATUSES = Object.freeze(new Set(['other-instance', 'deleted', 'not-found', 'error']));
  const MAX_CACHED_ARCS = 12;

  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
      setItem: (k, v) => { map.set(String(k), String(v)); },
      removeItem: (k) => { map.delete(String(k)); }
    };
  }

  function safeStorageGet(storage, key) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    try { return storage.getItem(key); } catch (_) { return null; }
  }

  function safeStorageSet(storage, key, value) {
    if (!storage || typeof storage.setItem !== 'function') return;
    try { storage.setItem(key, String(value)); } catch (_) {}
  }

  function safeStorageRemove(storage, key) {
    if (!storage || typeof storage.removeItem !== 'function') return;
    try { storage.removeItem(key); } catch (_) {}
  }

  function isKnownProvider(provider) {
    return VALID_PROVIDERS.includes(String(provider || '').trim());
  }

  function normalizeProvider(provider) {
    const raw = String(provider || '').trim();
    return VALID_PROVIDERS.includes(raw) ? raw : DEFAULT_PROVIDER;
  }

  function getConsentGroup(provider) {
    const p = String(provider || '').trim();
    if (!p || !VALID_PROVIDERS.includes(p)) return 'unknown';
    if (p === 'together') return 'together';
    if (p === 'dataplan') return 'community';
    return null;
  }

  function isLocalOrCustomProvider(provider) {
    return getConsentGroup(provider) === null;
  }

  function normalizeModelId(model) {
    return String(model || '').trim().toLowerCase();
  }

  function stripUrlCredentials(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    try {
      const parsed = new URL(s);
      if (parsed.username || parsed.password) {
        parsed.username = '';
        parsed.password = '';
        return parsed.href;
      }
      return s;
    } catch (_) {
      return s.replace(/^(https?:\/\/)[^/@\s]+@/i, '$1');
    }
  }

  function normalizeTargetPath(targetPath) {
    return String(targetPath || '').trim().replace(/^\/+|\/+$/g, '');
  }

  function normalizeArcKey(gitUrl, arcName) {
    const rawUrl = stripUrlCredentials(gitUrl);
    if (rawUrl && !rawUrl.includes('Please select')) {
      return rawUrl.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
    }
    const rawName = String(arcName || '').trim();
    if (rawName && !rawName.includes('Please select')) {
      const rootName = rawName.split('/').filter(Boolean)[0] || rawName;
      return `name:${rootName.toLowerCase()}`;
    }
    return '';
  }

  function isSameLogicalArcUpgrade(prevArc, nextKey, nextName) {
    if (!prevArc || !prevArc.key || !nextKey) return false;
    if (prevArc.key === nextKey) return true;
    // Upgrading a name-only key (`name:foo`) to its resolved repository URL (`https://.../foo`)
    if (prevArc.key.startsWith('name:') && !nextKey.startsWith('name:') && nextName) {
      return prevArc.key === `name:${String(nextName).trim().toLowerCase()}`;
    }
    return false;
  }

  function extractArcName(arcName, gitUrl, targetPath) {
    const explicit = String(arcName || '').trim();
    if (explicit && !explicit.includes('Please select')) {
      return explicit.split('/').filter(Boolean)[0] || explicit;
    }
    const fromTarget = normalizeTargetPath(targetPath);
    if (fromTarget && !fromTarget.includes('Please select')) {
      return fromTarget.split('/').filter(Boolean)[0] || '';
    }
    const rawUrl = stripUrlCredentials(gitUrl);
    if (rawUrl && !rawUrl.includes('Please select')) {
      const seg = rawUrl.replace(/\/+$/, '').split('/').pop() || '';
      return seg.replace(/\.git$/i, '');
    }
    return '';
  }

  function normalizeEntryType(type) {
    const t = String(type || 'experiment').trim().toLowerCase();
    if (t === 'resource' || t === 'resources' || t === 'item' || t === 'items') return 'resource';
    return 'experiment';
  }

  function entryCacheKey(type, id) {
    return `${normalizeEntryType(type)}:${String(id).trim()}`;
  }

  function normalizeIdList(ids) {
    const arr = Array.isArray(ids)
      ? ids
      : (typeof ids === 'string' ? ids.split(/[\s,;]+/) : []);
    const seen = new Set();
    const out = [];
    for (const raw of arr) {
      const s = String(raw ?? '').trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function normalizeAiMode(mode) {
    const raw = String(mode || '').trim().toLowerCase();
    if (raw === 'fast' || raw === 'oneshot') return 'fast';
    if (raw === 'thorough' || raw === 'agentic') return 'thorough';
    return 'auto';
  }

  function aiModeToAgenticStorageValue(mode) {
    const m = normalizeAiMode(mode);
    if (m === 'fast') return 'oneshot';
    if (m === 'thorough') return 'agentic';
    return 'auto';
  }

  function normalizeTargetMode(mode, targetPath, arcName) {
    const raw = String(mode || '').trim().toLowerCase();
    if (raw === 'assays' || raw === 'studies' || raw === 'custom' || raw === 'existing') return raw;
    const tp = normalizeTargetPath(targetPath);
    const name = String(arcName || '').trim();
    if (tp && name) {
      if (tp === `${name}/studies`) return 'studies';
      if (tp === `${name}/assays`) return 'assays';
      return 'custom';
    }
    return 'assays';
  }

  function normalizeUnchangedHandling(mode) {
    const raw = String(mode || '').trim().toLowerCase();
    if (raw === 'all' || raw === 'renew') return 'all';
    if (raw === 'improve') return 'improve';
    return 'skip';
  }

  function normalizeActiveSource(source) {
    const raw = String(source || '').trim().toLowerCase();
    if (raw === 'file') return 'file';
    if (raw === 'other-eln' || raw === 'kadi4mat') return 'other-eln';
    return 'elabftw';
  }

  function normalizeAltSelection(sel) {
    if (!sel || typeof sel !== 'object') {
      return { source: null, label: '', items: [] };
    }
    const rawSource = String(sel.source || '').trim().toLowerCase();
    const source = rawSource === 'file' ? 'file' : (rawSource === 'kadi4mat' ? 'kadi4mat' : null);
    const label = String(sel.label || '').trim();
    const rawItems = Array.isArray(sel.items) ? sel.items : [];
    const seen = new Set();
    const items = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      items.push({
        id,
        title: String(item.title || id).trim(),
        type: String(item.type || (source === 'kadi4mat' ? 'kadi4mat' : 'entry')).trim()
      });
    }
    if (!source || items.length === 0) {
      return { source: null, label: '', items: [] };
    }
    return { source, label, items };
  }

  function altSelectionsEqual(a, b) {
    if (!a || !b) return false;
    if (a.source !== b.source || a.label !== b.label) return false;
    const itemsA = Array.isArray(a.items) ? a.items : [];
    const itemsB = Array.isArray(b.items) ? b.items : [];
    if (itemsA.length !== itemsB.length) return false;
    return itemsA.every((it, idx) => (
      it.id === itemsB[idx].id &&
      it.title === itemsB[idx].title &&
      it.type === itemsB[idx].type
    ));
  }

  function computeEffectiveSelection(state) {
    const expIds = Array.isArray(state?.selection?.experiments) ? state.selection.experiments : [];
    const resIds = Array.isArray(state?.selection?.resources) ? state.selection.resources : [];
    const elabTotal = expIds.length + resIds.length;
    const alt = state?.altSelection && typeof state.altSelection === 'object'
      ? state.altSelection
      : { source: null, label: '', items: [] };
    const altItems = Array.isArray(alt.items) ? alt.items : [];
    const altCount = altItems.length;
    const activeSource = normalizeActiveSource(state?.activeSource);

    if (activeSource === 'file' && alt.source === 'file' && altCount > 0) {
      return {
        source: 'file',
        label: alt.label || 'File Import',
        items: altItems.slice(),
        total: altCount,
        experiments: [],
        resources: []
      };
    }
    if (activeSource === 'other-eln' && alt.source === 'kadi4mat' && altCount > 0) {
      return {
        source: 'kadi4mat',
        label: alt.label || 'Kadi4Mat',
        items: altItems.slice(),
        total: altCount,
        experiments: [],
        resources: []
      };
    }
    if (elabTotal > 0) {
      return {
        source: 'elabftw',
        label: 'eLabFTW',
        items: [
          ...expIds.map((id) => ({ id, title: `#${id}`, type: 'experiment' })),
          ...resIds.map((id) => ({ id, title: `#${id}`, type: 'resource' }))
        ],
        total: elabTotal,
        experiments: expIds.slice(),
        resources: resIds.slice()
      };
    }
    if (altCount > 0 && (alt.source === 'file' || alt.source === 'kadi4mat')) {
      return {
        source: alt.source,
        label: alt.label || (alt.source === 'kadi4mat' ? 'Kadi4Mat' : 'File Import'),
        items: altItems.slice(),
        total: altCount,
        experiments: [],
        resources: []
      };
    }
    return {
      source: 'elabftw',
      label: 'eLabFTW',
      items: [],
      total: 0,
      experiments: [],
      resources: []
    };
  }

  function pruneArcCache(cacheMap, keepKey) {
    const keys = Object.keys(cacheMap);
    if (keys.length <= MAX_CACHED_ARCS) return cacheMap;
    const candidates = keys
      .filter((k) => k !== keepKey)
      .sort((a, b) => (cacheMap[a]?.checkedAt || 0) - (cacheMap[b]?.checkedAt || 0));
    const next = Object.assign({}, cacheMap);
    while (Object.keys(next).length > MAX_CACHED_ARCS && candidates.length > 0) {
      delete next[candidates.shift()];
    }
    return next;
  }

  function readStorageSnapshot(storage) {
    let rawStoredProvider = (safeStorageGet(storage, 'llmApiProvider') || '').trim();
    if (rawStoredProvider === 'dataplan-gemma') {
      rawStoredProvider = DEFAULT_PROVIDER;
      safeStorageSet(storage, 'llmApiProvider', DEFAULT_PROVIDER);
    }
    const unknownStoredProvider = Boolean(rawStoredProvider && !isKnownProvider(rawStoredProvider));
    const provider = rawStoredProvider ? (unknownStoredProvider ? rawStoredProvider : normalizeProvider(rawStoredProvider)) : DEFAULT_PROVIDER;

    const consent = {};
    for (const group of CONSENT_GROUPS) {
      consent[group] = safeStorageGet(storage, `llmCloudConsent_${group}`) === 'true';
    }

    const rawTogether = (safeStorageGet(storage, 'togetherAIModel') || '').trim();
    const togetherModel = VALID_TOGETHER_MODELS.includes(rawTogether) ? rawTogether : DEFAULT_MODELS.together;
    if (rawTogether && !VALID_TOGETHER_MODELS.includes(rawTogether)) {
      safeStorageRemove(storage, 'togetherAIModel');
    }

    const models = {
      dataplan: DEFAULT_MODELS.dataplan,
      together: togetherModel,
      omlx: (safeStorageGet(storage, 'omlxModel') || '').trim() || DEFAULT_MODELS.omlx,
      lmstudio: (safeStorageGet(storage, 'lmstudioModel') || '').trim() || DEFAULT_MODELS.lmstudio,
      ollama: (safeStorageGet(storage, 'ollamaModel') || '').trim() || DEFAULT_MODELS.ollama,
      custom: (safeStorageGet(storage, 'llmCustomModel') || '').trim() || DEFAULT_MODELS.custom
    };

    const customEndpoint = (safeStorageGet(storage, 'llmCustomEndpoint') || '').trim() || DEFAULT_CUSTOM_ENDPOINT;

    // Derive AI mode: prefer explicit elab2arc_ai_mode, fall back to llmAgenticMode
    const storedAiMode = safeStorageGet(storage, 'elab2arc_ai_mode');
    const storedAgentic = safeStorageGet(storage, 'llmAgenticMode');
    let aiMode = 'auto';
    if (storedAiMode) {
      aiMode = normalizeAiMode(storedAiMode);
    } else if (storedAgentic === 'agentic') {
      aiMode = 'thorough';
    } else if (storedAgentic === 'oneshot') {
      aiMode = 'fast';
    }

    const consentGroup = getConsentGroup(provider);
    const consentGranted = consentGroup === null || (consentGroup !== 'unknown' && Boolean(consent[consentGroup]));
    const savedLlmEnabled = safeStorageGet(storage, 'elab2arc_enable_llm_table') === 'true';
    const llmEnabled = Boolean(!unknownStoredProvider && savedLlmEnabled && consentGranted);

    const rawChangedAt = Number(safeStorageGet(storage, 'elab2arc_model_changed_at'));
    const modelChangedAt = Number.isFinite(rawChangedAt) && rawChangedAt > 0 ? rawChangedAt : null;

    let experiments = [];
    let resources = [];
    const rawElabId = safeStorageGet(storage, 'elabid');
    if (rawElabId) {
      try {
        const parsed = JSON.parse(rawElabId);
        if (parsed && typeof parsed === 'object') {
          experiments = normalizeIdList(parsed.elabExperimentid);
          resources = normalizeIdList(parsed.elabResourceid);
        }
      } catch (_) {}
    }

    return {
      provider,
      consent,
      models,
      customEndpoint,
      aiMode,
      llmEnabled,
      modelChangedAt,
      selection: { experiments, resources }
    };
  }

  function resolveActiveModel(state, providerOverride) {
    const rawP = providerOverride !== undefined ? String(providerOverride || '').trim() : String(state.provider || '').trim();
    if (rawP && !isKnownProvider(rawP)) return '';
    const p = normalizeProvider(rawP);
    if (PREDEFINED_PROVIDER_MODELS[p]) return PREDEFINED_PROVIDER_MODELS[p];
    const configured = state.models && state.models[p] ? String(state.models[p]).trim() : '';
    if (p === 'together') {
      return VALID_TOGETHER_MODELS.includes(configured) ? configured : DEFAULT_MODELS.together;
    }
    return configured || DEFAULT_MODELS[p] || 'local-model';
  }

  function hasProviderConsentFromState(state, providerOverride) {
    const rawP = providerOverride !== undefined ? providerOverride : state.provider;
    const group = getConsentGroup(rawP);
    if (group === null) return true;
    if (group === 'unknown') return false;
    return Boolean(state.consent && state.consent[group]);
  }

  function isLlmActiveFromState(state) {
    return Boolean(
      state.llmEnabled &&
      isKnownProvider(state.provider) &&
      hasProviderConsentFromState(state)
    );
  }

  /**
   * Pure single-source-of-truth entry conversion policy evaluator.
   * Used identically by UI summaries (Step 3 radio, badges, button labels)
   * AND by conversion execution (`applyConversionPolicy` / `checkIncrementalSync`).
   */
  function evaluateEntryPolicyFromState(state, rawResult, entryId, opts) {
    if (!rawResult || typeof rawResult !== 'object') return rawResult;
    const status = String(rawResult.status || '');
    if (TERMINAL_SYNC_STATUSES.has(status)) {
      return rawResult;
    }

    const editedBodies = opts && opts.editedBodies ? opts.editedBodies : null;
    const idKey = entryId != null ? entryId : rawResult.id;
    const isLocallyEdited = Boolean(
      editedBodies && (
        editedBodies[idKey] ||
        editedBodies[String(idKey)]
      )
    );
    if (isLocallyEdited) {
      return Object.assign({}, rawResult, {
        status: 'edited',
        needsConversion: true
      });
    }

    if (rawResult.needsConversion) {
      return rawResult;
    }

    const llmActive = isLlmActiveFromState(state);
    if (llmActive && rawResult.record) {
      const rec = rawResult.record;
      const activeModel = resolveActiveModel(state);
      const activeProvider = normalizeProvider(state.provider);

      // 1. Entry was converted earlier without LLM annotation, and LLM is now active
      if (!rec.llmRequested) {
        return Object.assign({}, rawResult, {
          status: 'llm-requested',
          needsConversion: true,
          currentModel: activeModel,
          currentProvider: activeProvider
        });
      }

      // 2. Compare against llmModelRequested first (fallback llmModelUsed is for provenance,
      //    preventing infinite re-conversion loops after a server fallback)
      const recModel = rec.llmModelRequested
        ? String(rec.llmModelRequested).trim()
        : (rec.llmModel ? String(rec.llmModel).trim() : '');
      const recProvider = rec.llmProvider ? String(rec.llmProvider).trim() : '';

      if (recModel && activeModel && normalizeModelId(recModel) !== normalizeModelId(activeModel)) {
        return Object.assign({}, rawResult, {
          status: 'llm-model-changed',
          needsConversion: true,
          previousModel: recModel,
          previousProvider: recProvider || null,
          currentModel: activeModel,
          currentProvider: activeProvider
        });
      }
      if (recProvider && activeProvider && normalizeModelId(recProvider) !== normalizeModelId(activeProvider)) {
        return Object.assign({}, rawResult, {
          status: 'llm-model-changed',
          needsConversion: true,
          previousModel: recModel || recProvider,
          previousProvider: recProvider,
          currentModel: activeModel,
          currentProvider: activeProvider
        });
      }

      // 3. Legacy v2 sync.json (predates llmModel/llmModelRequested/llmProvider fields):
      //    compare record's convertedAt against persisted modelChangedAt so partial pushes
      //    and page reloads never silently drop remaining legacy entries back to 'unchanged'.
      if (!recModel && !recProvider && state.modelChangedAt) {
        const recTime = rec.convertedAt ? Date.parse(rec.convertedAt) : NaN;
        if (!Number.isFinite(recTime) || recTime < state.modelChangedAt) {
          return Object.assign({}, rawResult, {
            status: 'llm-model-changed',
            needsConversion: true,
            previousModel: 'earlier model',
            previousProvider: null,
            currentModel: activeModel,
            currentProvider: activeProvider
          });
        }
      }
    }

    return rawResult;
  }

  function buildAltSourceSyncSummary(state, effectiveSelection, meta) {
    const { hasArc, arcKey, arcName, llmActive, activeModel, activeProvider } = meta;
    const handling = normalizeUnchangedHandling(state.unchangedHandling);
    const totalSelected = effectiveSelection.total;
    const isKadi = effectiveSelection.source === 'kadi4mat';
    const sourceLabel = isKadi ? 'Kadi4Mat' : '.eln / File';
    const unit = isKadi
      ? (totalSelected === 1 ? 'record' : 'records')
      : (totalSelected === 1 ? 'entry' : 'entries');
    const showRadio = hasArc && totalSelected > 0;
    const willImproveCount = handling === 'improve' ? totalSelected : 0;

    let statusTone = 'muted';
    let statusMessage = '';
    if (!hasArc) {
      statusMessage = `Select an ARC to convert ${totalSelected} selected ${sourceLabel} ${unit}.`;
    } else {
      statusTone = 'info';
      statusMessage = `${totalSelected} ${sourceLabel} ${unit} ready for ${arcName || 'this ARC'} — choose No convert (skip unchanged), Renew from scratch, or Improve last conversion.`;
    }

    return {
      hasArc,
      arcKey,
      arcName,
      totalSelected,
      effectiveSource: effectiveSelection.source,
      effectiveTotalSelected: totalSelected,
      effectiveSelection,
      cacheStatus: 'unchecked',
      cacheError: null,
      alreadyInArcCount: 0,
      unchangedCount: 0,
      modelChangedCount: 0,
      llmRequestedCount: 0,
      changedCount: 0,
      newCount: 0,
      uncheckedCount: totalSelected,
      terminalCount: 0,
      previousModels: [],
      activeProvider,
      activeModel,
      llmEnabled: llmActive,
      llmActive,
      unchangedHandling: handling,
      willConvertCount: totalSelected,
      willSkipCount: 0,
      willImproveCount,
      provenNoneInArc: false,
      showRadio,
      statusTone,
      statusMessage,
      entryResults: {}
    };
  }

  function classifySelectedElabEntries(state, selectedEntries, cache, cacheStatus, editedBodies) {
    const checkedKeySet = cache && Array.isArray(cache.checkedEntryKeys) ? new Set(cache.checkedEntryKeys) : null;
    const staleKeySet = cache && Array.isArray(cache.staleEntryKeys) ? new Set(cache.staleEntryKeys) : null;
    const arcRecordsByKey = (cache && cache.arcRecordsByKey && typeof cache.arcRecordsByKey === 'object') ? cache.arcRecordsByKey : null;
    const hasFullInventory = Boolean(cache && cache.hasFullArcInventory);

    let unchangedCount = 0;
    let modelChangedCount = 0;
    let llmRequestedCount = 0;
    let changedCount = 0;
    let newCount = 0;
    let uncheckedCount = 0;
    let terminalCount = 0;
    let alreadyInArcCount = 0;
    const previousModelsSet = new Set();
    const entryResults = {};

    for (const entry of selectedEntries) {
      const rawRow = cache && cache.rowsByEntryKey ? cache.rowsByEntryKey[entry.key] : null;
      const arcRec = arcRecordsByKey ? arcRecordsByKey[entry.key] : null;
      const isStale = Boolean(staleKeySet && staleKeySet.has(entry.key));
      const isLiveChecked = Boolean(checkedKeySet && checkedKeySet.has(entry.key));

      if (isStale) {
        if (arcRec || (rawRow && rawRow.record)) alreadyInArcCount++;
        uncheckedCount++;
        entryResults[entry.key] = {
          type: entry.type, id: entry.id,
          status: cacheStatus === 'checking' ? 'checking' : 'unchecked',
          needsConversion: true, record: arcRec || (rawRow && rawRow.record) || null
        };
        continue;
      }

      if (cache && cache.status === 'checked' && hasFullInventory && !rawRow) {
        if (!arcRec) {
          newCount++;
          entryResults[entry.key] = { type: entry.type, id: entry.id, status: 'new', needsConversion: true };
          continue;
        }
        alreadyInArcCount++;
        uncheckedCount++;
        entryResults[entry.key] = { type: entry.type, id: entry.id, status: 'unchecked', needsConversion: true, record: arcRec };
        continue;
      }

      const isVerifiedInCache = Boolean(cache && cache.status === 'checked' && (rawRow || cache.coversFullArc || isLiveChecked));
      if (!isVerifiedInCache) {
        if (arcRec || (rawRow && rawRow.record)) alreadyInArcCount++;
        uncheckedCount++;
        entryResults[entry.key] = {
          type: entry.type, id: entry.id,
          status: cacheStatus === 'checking' ? 'checking' : (cacheStatus === 'error' ? 'error' : 'unchecked'),
          needsConversion: true
        };
        continue;
      }

      if (!rawRow) {
        newCount++;
        entryResults[entry.key] = { type: entry.type, id: entry.id, status: 'new', needsConversion: true };
        continue;
      }

      if (rawRow.record) alreadyInArcCount++;
      const evaluated = evaluateEntryPolicyFromState(state, rawRow, entry.id, { editedBodies });
      entryResults[entry.key] = evaluated;

      if (evaluated.status === 'unchanged') unchangedCount++;
      else if (evaluated.status === 'llm-model-changed') {
        modelChangedCount++;
        if (evaluated.previousModel) previousModelsSet.add(evaluated.previousModel);
      } else if (evaluated.status === 'llm-requested') llmRequestedCount++;
      else if (evaluated.status === 'new') newCount++;
      else if (evaluated.needsConversion) changedCount++;
      else terminalCount++;
    }

    return {
      unchangedCount, modelChangedCount, llmRequestedCount, changedCount,
      newCount, uncheckedCount, terminalCount, alreadyInArcCount,
      previousModelsSet, entryResults
    };
  }

  function buildSelectedSyncStatusMessage({
    hasArc, totalSelected, cacheStatus, cacheError, arcName, uncheckedCount,
    provenNoneInArc, modelChangedCount, unchangedCount, previousModels, activeModel,
    llmRequestedCount, changedCount, newCount, alreadyInArcCount
  }) {
    if (!hasArc) return { statusTone: 'muted', statusMessage: 'Select an ARC to check whether entries were already converted.' };
    if (totalSelected === 0) return { statusTone: 'muted', statusMessage: 'Select one or more entries to compare with this ARC.' };
    const label = arcName || 'this ARC';
    if (cacheStatus === 'checking') {
      return { statusTone: 'info', statusMessage: `Checking ${totalSelected} selected ${totalSelected === 1 ? 'entry' : 'entries'} against ${label}…` };
    }
    if (cacheStatus === 'error') {
      return { statusTone: 'warning', statusMessage: `Could not verify ${label} yet (${cacheError || 'check failed'}). Choose how to handle entries that may already exist.` };
    }
    if (cacheStatus === 'unchecked' || uncheckedCount > 0) {
      return {
        statusTone: 'info',
        statusMessage: uncheckedCount === totalSelected
          ? `Not checked against ${label} yet — choose whether to skip unchanged entries or re-convert all ${totalSelected}.`
          : `${uncheckedCount} of ${totalSelected} selected ${totalSelected === 1 ? 'entry has' : 'entries have'} not been checked against ${label} yet.`
      };
    }
    if (provenNoneInArc) {
      return { statusTone: 'success', statusMessage: `None of the ${totalSelected} selected ${totalSelected === 1 ? 'entry is' : 'entries are'} in ${label} yet — all ${totalSelected} will be converted.` };
    }
    if (modelChangedCount > 0 && unchangedCount === 0) {
      const prevLabel = previousModels.length > 0 ? previousModels.join(', ') : 'an earlier model';
      return { statusTone: 'warning', statusMessage: `${modelChangedCount} of ${totalSelected} selected ${modelChangedCount === 1 ? 'entry was' : 'entries were'} converted with ${prevLabel} and will be re-converted with ${activeModel}.` };
    }
    if (llmRequestedCount > 0 && unchangedCount === 0) {
      return { statusTone: 'warning', statusMessage: `${llmRequestedCount} of ${totalSelected} selected ${llmRequestedCount === 1 ? 'entry was' : 'entries were'} converted without AI annotation and will be re-converted with ${activeModel}.` };
    }
    if (unchangedCount > 0) {
      const extras = [];
      if (modelChangedCount > 0) extras.push(`${modelChangedCount} model-changed`);
      if (llmRequestedCount > 0) extras.push(`${llmRequestedCount} newly needing AI`);
      if (changedCount > 0) extras.push(`${changedCount} modified`);
      if (newCount > 0) extras.push(`${newCount} new`);
      const extraSuffix = extras.length > 0 ? ` (${extras.join(', ')} will still convert)` : '';
      return { statusTone: 'warning', statusMessage: `${unchangedCount} of ${totalSelected} selected ${unchangedCount === 1 ? 'entry is' : 'entries are'} already up to date in ${label}${extraSuffix}.` };
    }
    return { statusTone: 'info', statusMessage: `${alreadyInArcCount} of ${totalSelected} selected ${alreadyInArcCount === 1 ? 'entry exists' : 'entries exist'} in ${label} and will be updated.` };
  }

  function computeSelectedSyncSummary(state, opts) {
    const editedBodies = opts && opts.editedBodies ? opts.editedBodies : null;
    const arcKey = state.arc.key;
    const arcName = state.arc.name;
    const hasArc = Boolean(arcKey);
    const llmActive = isLlmActiveFromState(state);
    const activeModel = resolveActiveModel(state);
    const activeProvider = isKnownProvider(state.provider) ? normalizeProvider(state.provider) : String(state.provider || '');

    const effectiveSelection = computeEffectiveSelection(state);
    if (effectiveSelection.source === 'file' || effectiveSelection.source === 'kadi4mat') {
      return buildAltSourceSyncSummary(state, effectiveSelection, {
        hasArc, arcKey, arcName, llmActive, activeModel, activeProvider
      });
    }

    const selectedEntries = [];
    for (const id of state.selection.experiments) {
      selectedEntries.push({ type: 'experiment', id, key: entryCacheKey('experiment', id) });
    }
    for (const id of state.selection.resources) {
      selectedEntries.push({ type: 'resource', id, key: entryCacheKey('resource', id) });
    }
    const totalSelected = selectedEntries.length;

    const rawCache = hasArc ? (state.syncCacheByArc[arcKey] || null) : null;
    const targetMismatch = Boolean(
      rawCache && rawCache.targetPath && state.arc.targetPath &&
      normalizeTargetPath(rawCache.targetPath) !== normalizeTargetPath(state.arc.targetPath)
    );
    const cache = targetMismatch ? null : rawCache;
    const cacheStatus = cache ? cache.status : 'unchecked';
    const cacheError = cache ? cache.error : null;

    const classified = classifySelectedElabEntries(state, selectedEntries, cache, cacheStatus, editedBodies);
    const {
      unchangedCount, modelChangedCount, llmRequestedCount, changedCount,
      newCount, uncheckedCount, terminalCount, alreadyInArcCount,
      previousModelsSet, entryResults
    } = classified;

    const handling = normalizeUnchangedHandling(state.unchangedHandling);
    const willSkipCount = handling === 'skip' ? unchangedCount : 0;
    const convertibleCount = Math.max(0, totalSelected - terminalCount);
    const willConvertCount = (handling === 'all' || handling === 'improve')
      ? convertibleCount
      : Math.max(0, convertibleCount - unchangedCount);
    const provenNoneInArc = hasArc && totalSelected > 0 && cacheStatus === 'checked' && uncheckedCount === 0 && alreadyInArcCount === 0;
    const willImproveCount = handling === 'improve'
      ? (alreadyInArcCount > 0 ? Math.min(alreadyInArcCount, convertibleCount) : (provenNoneInArc ? 0 : convertibleCount))
      : 0;
    const showRadio = hasArc && totalSelected > 0 && !provenNoneInArc;
    const previousModels = Array.from(previousModelsSet);

    const { statusTone, statusMessage } = buildSelectedSyncStatusMessage({
      hasArc, totalSelected, cacheStatus, cacheError, arcName, uncheckedCount,
      provenNoneInArc, modelChangedCount, unchangedCount, previousModels, activeModel,
      llmRequestedCount, changedCount, newCount, alreadyInArcCount
    });

    return {
      hasArc, arcKey, arcName, totalSelected,
      effectiveSource: 'elabftw', effectiveTotalSelected: totalSelected, effectiveSelection,
      cacheStatus, cacheError, alreadyInArcCount, unchangedCount, modelChangedCount,
      llmRequestedCount, changedCount, newCount, uncheckedCount, terminalCount,
      previousModels, activeProvider, activeModel, llmEnabled: llmActive, llmActive,
      unchangedHandling: handling, willConvertCount, willSkipCount, willImproveCount,
      provenNoneInArc, showRadio, statusTone, statusMessage, entryResults
    };
  }

  function createConversionStore(opts) {
    const options = opts || {};
    const storage = options.storage !== undefined
      ? options.storage
      : (typeof window !== 'undefined' && window.localStorage ? window.localStorage : createMemoryStorage());

    const initial = readStorageSnapshot(storage);
    let _hydratedOnce = false;

    const store = createStore((set, get) => ({
      // Settings slice (NO secrets/tokens)
      llmEnabled: initial.llmEnabled,
      provider: initial.provider,
      models: initial.models,
      customEndpoint: initial.customEndpoint,
      aiMode: initial.aiMode,
      consent: initial.consent,
      modelChangedAt: initial.modelChangedAt,
      sessionModelChanges: 0,
      lastFallback: null,
      communityQuota: null,
      editedBodiesVersion: 0,

      // Target ARC & entry selection slice
      arc: {
        key: '',
        name: '',
        gitUrl: '',
        webUrl: '',
        targetPath: '',
        targetMode: 'assays'
      },
      selection: initial.selection,
      activeSource: 'elabftw',
      altSelection: { source: null, label: '', items: [] },

      // Unchanged-entry handling policy (shared by UI radio + execution path)
      unchangedHandling: 'skip',
      unchangedHandlingUserExplicit: false,

      // Per-ARC raw sync cache (stores raw Elab2ArcSync results BEFORE dynamic policy)
      syncCacheByArc: {},
      latestCheckSeqByArc: {},
      activeCheckSeq: 0,
      conversionActive: false,
      conversionJob: {
        phase: 'idle', // 'idle' | 'cloning' | 'converting' | 'pushing' | 'completed' | 'aborted' | 'failed'
        arcKey: '',
        arcName: '',
        totalEntries: 0,
        completedEntries: 0,
        convertedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        currentEntryLabel: '',
        startedAt: null,
        finishedAt: null,
        error: null,
        abortReason: ''
      },
      elabLiveMetaByKey: {},
      elabLiveMetaVersion: 0,

      // ----- Pure read helpers / selectors on store state -----

      getActiveModel(providerOverride) {
        return resolveActiveModel(get(), providerOverride);
      },

      getProviderDisplayInfo() {
        const s = get();
        const known = isKnownProvider(s.provider);
        const p = known ? normalizeProvider(s.provider) : String(s.provider || '');
        const meta = PROVIDER_DISPLAY_META[p] || { isCommunity: false, server: p || 'Unknown Provider' };
        return {
          provider: p,
          isCommunity: meta.isCommunity,
          server: meta.server,
          model: resolveActiveModel(s, p) || 'unconfigured',
          llmEnabled: isLlmActiveFromState(s)
        };
      },

      hasProviderConsent(providerOverride) {
        return hasProviderConsentFromState(get(), providerOverride);
      },

      isLlmActive() {
        return isLlmActiveFromState(get());
      },

      getLlmExecutionConfig() {
        const s = get();
        const enabled = isLlmActiveFromState(s);
        const provider = isKnownProvider(s.provider) ? normalizeProvider(s.provider) : String(s.provider || '');
        const modelRequested = enabled ? resolveActiveModel(s, provider) : '';
        const aiMode = s.aiMode;
        return {
          enabled,
          provider,
          modelRequested,
          aiMode,
          aiFlags: {
            aiMode,
            explicitAgentOn: aiMode === 'thorough',
            explicitOneShotOff: aiMode === 'fast'
          }
        };
      },

      shouldUseIncrementalSync() {
        return get().unchangedHandling === 'skip';
      },

      shouldImproveLastConversion() {
        return get().unchangedHandling === 'improve';
      },

      getEffectiveSelection() {
        return computeEffectiveSelection(get());
      },

      getAiExecutionFlags() {
        const mode = get().aiMode;
        return {
          aiMode: mode,
          explicitAgentOn: mode === 'thorough',
          explicitOneShotOff: mode === 'fast'
        };
      },

      evaluateEntryPolicy(rawResult, entryId, policyOpts) {
        return evaluateEntryPolicyFromState(get(), rawResult, entryId, policyOpts);
      },

      getArcSyncCache(arcKeyOverride) {
        const s = get();
        const key = arcKeyOverride !== undefined ? String(arcKeyOverride || '') : s.arc.key;
        if (!key) return null;
        return s.syncCacheByArc[key] || null;
      },

      getEvaluatedArcRows(arcKeyOverride, policyOpts) {
        const s = get();
        const key = arcKeyOverride !== undefined ? String(arcKeyOverride || '') : s.arc.key;
        const cache = key ? s.syncCacheByArc[key] : null;
        if (!cache || !Array.isArray(cache.allRows)) return [];
        return cache.allRows.map((row) => evaluateEntryPolicyFromState(s, row, row.id, policyOpts));
      },

      getSelectedSyncSummary(policyOpts) {
        return computeSelectedSyncSummary(get(), policyOpts);
      },

      isArcSyncFresh(arcKeyOverride, maxAgeMs) {
        const s = get();
        const key = arcKeyOverride !== undefined ? String(arcKeyOverride || '') : s.arc.key;
        if (!key) return false;
        const cache = s.syncCacheByArc[key] || null;
        if (!cache || cache.status !== 'checked') return false;
        if (key === s.arc.key && cache.targetPath && s.arc.targetPath &&
            normalizeTargetPath(cache.targetPath) !== normalizeTargetPath(s.arc.targetPath)) {
          return false;
        }
        const ttl = Number.isFinite(Number(maxAgeMs)) ? Number(maxAgeMs) : 15000;
        const freshAt = Math.max(cache.headCheckedAt || 0, cache.checkedAt || 0);
        if (ttl > 0 && (!freshAt || (Date.now() - freshAt) >= ttl)) return false;
        if (key === s.arc.key) {
          const summary = computeSelectedSyncSummary(s);
          if (summary.uncheckedCount > 0) return false;
        } else if (Array.isArray(cache.staleEntryKeys) && cache.staleEntryKeys.length > 0) {
          const staleSet = new Set(cache.staleEntryKeys);
          const selectedKeys = [
            ...s.selection.experiments.map(id => entryCacheKey('experiment', id)),
            ...s.selection.resources.map(id => entryCacheKey('resource', id))
          ];
          if (selectedKeys.some(k => staleSet.has(k))) return false;
        }
        return true;
      },

      getMissingSelectedEntries(arcKeyOverride) {
        const s = get();
        const key = arcKeyOverride !== undefined ? String(arcKeyOverride || '') : s.arc.key;
        const cache = key ? (s.syncCacheByArc[key] || null) : null;
        const checkedSet = new Set((cache && cache.checkedEntryKeys) || []);
        const staleSet = new Set((cache && cache.staleEntryKeys) || []);
        const hasFullInventory = Boolean(cache && cache.status === 'checked' && cache.hasFullArcInventory);
        const arcRecs = (cache && cache.arcRecordsByKey) || {};
        const missing = [];

        const inspect = (type, id) => {
          const k = entryCacheKey(type, id);
          if (staleSet.has(k)) {
            missing.push({ type, id, key: k });
            return;
          }
          if (!cache || cache.status !== 'checked') {
            missing.push({ type, id, key: k });
            return;
          }
          if (hasFullInventory) {
            // Only entries that ACTUALLY exist in the ARC (and haven't been live-diffed) need live fetch
            if (arcRecs[k] && !checkedSet.has(k)) {
              missing.push({ type, id, key: k });
            }
            return;
          }
          if (!checkedSet.has(k) && !cache.coversFullArc) {
            missing.push({ type, id, key: k });
          }
        };

        for (const id of s.selection.experiments) inspect('experiment', id);
        for (const id of s.selection.resources) inspect('resource', id);
        return missing;
      },

      getTableInArcStatusForEntry(type, id, policyOpts) {
        const s = get();
        if (!s.arc || !s.arc.key) return '';
        const rawCache = s.syncCacheByArc[s.arc.key] || null;
        const targetMismatch = Boolean(
          rawCache &&
          rawCache.targetPath &&
          s.arc.targetPath &&
          normalizeTargetPath(rawCache.targetPath) !== normalizeTargetPath(s.arc.targetPath)
        );
        const cache = targetMismatch ? null : rawCache;
        if (!cache) return 'unchecked';
        if (cache.status === 'checking' || cache.status === 'unchecked') {
          return cache.status;
        }
        const k = entryCacheKey(type, id);
        const staleSet = Array.isArray(cache.staleEntryKeys) ? new Set(cache.staleEntryKeys) : null;
        const liveMeta = s.elabLiveMetaByKey ? s.elabLiveMetaByKey[k] : null;
        const rawRow = cache.rowsByEntryKey ? cache.rowsByEntryKey[k] : null;
        const arcRec = cache.arcRecordsByKey ? cache.arcRecordsByKey[k] : null;

        // An ARC-level sync error is surfaced in the ARC sync banner with Retry;
        // never stamp every eLabFTW accession row with a spurious "Check failed" badge.
        if (cache.status === 'error') {
          if (rawRow && rawRow.status && rawRow.status !== 'error') {
            return evaluateEntryPolicyFromState(s, rawRow, id, policyOpts).status;
          }
          if (arcRec) {
            if (liveMeta && liveMeta.modified_at && arcRec.sourceModifiedAt &&
                String(liveMeta.modified_at) !== String(arcRec.sourceModifiedAt)) {
              return 'changed';
            }
            const synthetic = {
              type: normalizeEntryType(type),
              id: Number(id) || id,
              status: 'unchanged',
              needsConversion: false,
              record: arcRec,
              changes: []
            };
            return evaluateEntryPolicyFromState(s, synthetic, id, policyOpts).status;
          }
          return 'unchecked';
        }

        if (staleSet && staleSet.has(k)) {
          return (arcRec || (rawRow && rawRow.record)) ? 'changed' : 'unchecked';
        }
        if (rawRow) {
          return evaluateEntryPolicyFromState(s, rawRow, id, policyOpts).status;
        }
        if (arcRec) {
          if (liveMeta && liveMeta.modified_at && arcRec.sourceModifiedAt &&
              String(liveMeta.modified_at) !== String(arcRec.sourceModifiedAt)) {
            return 'changed';
          }
          const synthetic = {
            type: normalizeEntryType(type),
            id: Number(id) || id,
            status: 'unchanged',
            needsConversion: false,
            record: arcRec,
            changes: []
          };
          return evaluateEntryPolicyFromState(s, synthetic, id, policyOpts).status;
        }
        if (cache.hasFullArcInventory || cache.coversFullArc) {
          return 'new';
        }
        const checkedSet = Array.isArray(cache.checkedEntryKeys) ? new Set(cache.checkedEntryKeys) : null;
        if (checkedSet && checkedSet.has(k)) return 'new';
        return 'unchecked';
      },

      getModelChangeSnapshot() {
        const s = get();
        return {
          modelChangedAt: s.modelChangedAt,
          sessionModelChanges: s.sessionModelChanges
        };
      },

      // ----- Actions (single write path for state + localStorage persistence) -----

      hydrateFromStorage(force) {
        if (_hydratedOnce && !force) return;
        _hydratedOnce = true;
        const snap = readStorageSnapshot(storage);
        set({
          provider: snap.provider,
          consent: snap.consent,
          models: snap.models,
          customEndpoint: snap.customEndpoint,
          aiMode: snap.aiMode,
          llmEnabled: snap.llmEnabled,
          modelChangedAt: snap.modelChangedAt
        });
      },

      setLlmEnabled(enabled, actionOpts) {
        const s = get();
        const wantOn = Boolean(enabled);
        const allowed = !wantOn || (isKnownProvider(s.provider) && hasProviderConsentFromState(s));
        const next = wantOn && allowed;
        const persist = !(actionOpts && actionOpts.persist === false);
        if (persist) {
          safeStorageSet(storage, 'elab2arc_enable_llm_table', next ? 'true' : 'false');
        }
        if (s.llmEnabled !== next) {
          set({ llmEnabled: next });
        }
        return next;
      },

      setProvider(provider, actionOpts) {
        const raw = String(provider || '').trim();
        const known = isKnownProvider(raw);
        const nextProvider = raw ? (known ? normalizeProvider(raw) : raw) : DEFAULT_PROVIDER;
        const prevState = get();
        const prevProvider = prevState.provider;
        const prevModel = resolveActiveModel(prevState, prevProvider);
        const nextModel = resolveActiveModel(prevState, nextProvider);
        const userInitiated = actionOpts && actionOpts.userInitiated === true;
        const persist = !(actionOpts && actionOpts.persist === false);

        if (persist && known) {
          safeStorageSet(storage, 'llmApiProvider', nextProvider);
        }

        const changed = prevProvider !== nextProvider || normalizeModelId(prevModel) !== normalizeModelId(nextModel);
        let nextModelChangedAt = prevState.modelChangedAt;
        let nextSessionChanges = prevState.sessionModelChanges;
        if (userInitiated && changed) {
          nextModelChangedAt = Date.now();
          nextSessionChanges = prevState.sessionModelChanges + 1;
          if (persist) {
            safeStorageSet(storage, 'elab2arc_model_changed_at', String(nextModelChangedAt));
          }
        }

        const nextLlmEnabled = !known
          ? false
          : prevState.llmEnabled;

        set({
          provider: nextProvider,
          llmEnabled: nextLlmEnabled,
          modelChangedAt: nextModelChangedAt,
          sessionModelChanges: nextSessionChanges,
          lastFallback: changed ? null : prevState.lastFallback
        });
      },

      restoreModelChangeSnapshot(snap) {
        if (!snap || typeof snap !== 'object') return;
        const nextAt = Number.isFinite(Number(snap.modelChangedAt)) && Number(snap.modelChangedAt) > 0
          ? Number(snap.modelChangedAt)
          : null;
        if (nextAt) {
          safeStorageSet(storage, 'elab2arc_model_changed_at', String(nextAt));
        } else {
          safeStorageRemove(storage, 'elab2arc_model_changed_at');
        }
        set({
          modelChangedAt: nextAt,
          sessionModelChanges: Number(snap.sessionModelChanges) || 0
        });
      },

      setModel(providerOrModel, maybeModel, actionOpts) {
        let targetProvider;
        let modelVal;
        let optsObj;
        if (arguments.length >= 2 && isKnownProvider(providerOrModel)) {
          targetProvider = normalizeProvider(providerOrModel);
          modelVal = maybeModel == null ? '' : String(maybeModel).trim();
          optsObj = actionOpts || {};
        } else {
          targetProvider = normalizeProvider(get().provider);
          modelVal = providerOrModel == null ? '' : String(providerOrModel).trim();
          optsObj = (maybeModel && typeof maybeModel === 'object') ? maybeModel : (actionOpts || {});
        }

        if (PREDEFINED_PROVIDER_MODELS[targetProvider]) {
          return resolveActiveModel(get(), targetProvider);
        }

        const prevState = get();
        const prevActiveModel = resolveActiveModel(prevState);
        let nextModel = modelVal || DEFAULT_MODELS[targetProvider] || 'local-model';
        if (targetProvider === 'together' && !VALID_TOGETHER_MODELS.includes(nextModel)) {
          nextModel = DEFAULT_MODELS.together;
        }

        const persist = optsObj.persist !== false;
        const storageKey = PROVIDER_STORAGE_MODEL_KEY[targetProvider];
        if (persist && storageKey) {
          if (targetProvider === 'custom' && !modelVal) {
            safeStorageRemove(storage, storageKey);
          } else {
            safeStorageSet(storage, storageKey, nextModel);
          }
        }

        const userInitiated = optsObj.userInitiated === true;
        const nextModels = Object.assign({}, prevState.models, { [targetProvider]: nextModel });
        const nextActiveModel = resolveActiveModel({ provider: prevState.provider, models: nextModels });
        const activeModelChanged = normalizeModelId(prevActiveModel) !== normalizeModelId(nextActiveModel);

        let nextModelChangedAt = prevState.modelChangedAt;
        let nextSessionChanges = prevState.sessionModelChanges;
        if (userInitiated && activeModelChanged) {
          nextModelChangedAt = Date.now();
          nextSessionChanges = prevState.sessionModelChanges + 1;
          if (persist) {
            safeStorageSet(storage, 'elab2arc_model_changed_at', String(nextModelChangedAt));
          }
        }

        set({
          models: nextModels,
          modelChangedAt: nextModelChangedAt,
          sessionModelChanges: nextSessionChanges,
          lastFallback: activeModelChanged ? null : prevState.lastFallback
        });

        return nextModel;
      },

      setCustomEndpoint(endpoint, actionOpts) {
        const val = String(endpoint || '').trim() || DEFAULT_CUSTOM_ENDPOINT;
        const persist = !(actionOpts && actionOpts.persist === false);
        if (persist) {
          safeStorageSet(storage, 'llmCustomEndpoint', val);
        }
        if (get().customEndpoint !== val) {
          set({ customEndpoint: val });
        }
      },

      setAiMode(mode, actionOpts) {
        const nextMode = normalizeAiMode(mode);
        const persist = !(actionOpts && actionOpts.persist === false);
        if (persist) {
          safeStorageSet(storage, 'elab2arc_ai_mode', nextMode);
          safeStorageSet(storage, 'llmAgenticMode', aiModeToAgenticStorageValue(nextMode));
        }
        if (get().aiMode !== nextMode) {
          set({ aiMode: nextMode });
        }
        return nextMode;
      },

      setConsent(group, granted) {
        if (!CONSENT_GROUPS.includes(group)) return;
        const val = Boolean(granted);
        safeStorageSet(storage, `llmCloudConsent_${group}`, val ? 'true' : 'false');
        const prev = get();
        const nextConsent = Object.assign({}, prev.consent, { [group]: val });
        const activeGroup = getConsentGroup(prev.provider);
        const shouldDisableLlm = !val && activeGroup === group && prev.llmEnabled;
        if (shouldDisableLlm) {
          safeStorageSet(storage, 'elab2arc_enable_llm_table', 'false');
        }
        set({
          consent: nextConsent,
          llmEnabled: shouldDisableLlm ? false : prev.llmEnabled
        });
      },

      setLastFallback(detail) {
        set({ lastFallback: detail || null });
      },

      setCommunityQuota(detail) {
        set({ communityQuota: detail || null });
      },

      markEditedBodiesChanged() {
        set((s) => ({ editedBodiesVersion: s.editedBodiesVersion + 1 }));
      },

      setArcTarget(params) {
        const p = params || {};
        const prev = get();
        const rawGitUrl = p.gitUrl !== undefined ? stripUrlCredentials(p.gitUrl) : '';
        const cleanGitUrl = rawGitUrl.includes('Please select') ? '' : rawGitUrl;
        const cleanName = extractArcName(p.name, cleanGitUrl, p.targetPath);
        const nextKey = normalizeArcKey(cleanGitUrl, cleanName);

        if (!nextKey) {
          get().clearArcTarget();
          return;
        }

        const sameLogicalArc = isSameLogicalArcUpgrade(prev.arc, nextKey, cleanName);
        const switchingBetweenTwoArcs = Boolean(prev.arc.key && !sameLogicalArc);
        const arcChanged = prev.arc.key !== nextKey;

        const nextTargetPath = p.targetPath !== undefined && normalizeTargetPath(p.targetPath)
          ? normalizeTargetPath(p.targetPath)
          : (switchingBetweenTwoArcs
              ? (cleanName ? `${cleanName}/assays` : '')
              : (normalizeTargetPath(prev.arc.targetPath) || (cleanName ? `${cleanName}/assays` : '')));
        const nextTargetMode = normalizeTargetMode(p.targetMode, nextTargetPath, cleanName);
        const nextGitUrl = cleanGitUrl || (switchingBetweenTwoArcs ? '' : prev.arc.gitUrl);
        const nextWebUrl = p.webUrl !== undefined
          ? stripUrlCredentials(p.webUrl)
          : (nextGitUrl ? nextGitUrl.replace(/\.git$/i, '') : (switchingBetweenTwoArcs ? '' : prev.arc.webUrl));

        // Pure no-op if ARC identity & target fields are unchanged (prevents redundant renders & resets)
        if (
          !arcChanged &&
          prev.arc.name === cleanName &&
          prev.arc.gitUrl === nextGitUrl &&
          prev.arc.webUrl === nextWebUrl &&
          normalizeTargetPath(prev.arc.targetPath) === nextTargetPath &&
          prev.arc.targetMode === nextTargetMode
        ) {
          return;
        }

        // If targetPath changed on the SAME ARC (e.g. assays -> studies), bump monotonic
        // checkSeq so any in-flight check for the old targetPath is rejected when it settles.
        let nextSyncCache = prev.syncCacheByArc;
        let nextLatestSeq = prev.latestCheckSeqByArc;
        let nextActiveSeq = prev.activeCheckSeq;
        const existingCache = prev.syncCacheByArc[nextKey];
        if (!switchingBetweenTwoArcs && existingCache && existingCache.targetPath && nextTargetPath &&
            normalizeTargetPath(existingCache.targetPath) !== nextTargetPath) {
          nextActiveSeq = prev.activeCheckSeq + 1;
          nextLatestSeq = Object.assign({}, prev.latestCheckSeqByArc, { [nextKey]: nextActiveSeq });
          nextSyncCache = Object.assign({}, prev.syncCacheByArc);
          delete nextSyncCache[nextKey];
        }

        // Only reset unchangedHandling when switching from one non-empty ARC to a DIFFERENT ARC
        // (preserving explicit 'all' during initial selection or name->URL hydration).
        const preserveHandling = Boolean(p.preserveHandling);
        const shouldResetHandling = switchingBetweenTwoArcs && !preserveHandling;

        set({
          arc: {
            key: nextKey,
            name: cleanName,
            gitUrl: nextGitUrl,
            webUrl: nextWebUrl,
            targetPath: nextTargetPath,
            targetMode: nextTargetMode
          },
          unchangedHandling: shouldResetHandling ? 'skip' : prev.unchangedHandling,
          unchangedHandlingUserExplicit: shouldResetHandling ? false : prev.unchangedHandlingUserExplicit,
          syncCacheByArc: nextSyncCache,
          latestCheckSeqByArc: nextLatestSeq,
          activeCheckSeq: nextActiveSeq
        });
      },

      clearArcTarget() {
        const prev = get();
        if (!prev.arc.key && !prev.arc.name && !prev.arc.gitUrl && prev.unchangedHandling === 'skip') {
          return;
        }
        set({
          arc: {
            key: '',
            name: '',
            gitUrl: '',
            webUrl: '',
            targetPath: '',
            targetMode: 'assays'
          },
          unchangedHandling: 'skip',
          unchangedHandlingUserExplicit: false
        });
      },

      clearAllCachesForAccountSwitch() {
        const nextSeq = get().activeCheckSeq + 1;
        set({
          arc: { key: '', name: '', gitUrl: '', webUrl: '', targetPath: '', targetMode: 'assays' },
          syncCacheByArc: {},
          latestCheckSeqByArc: {},
          activeCheckSeq: nextSeq,
          unchangedHandling: 'skip',
          unchangedHandlingUserExplicit: false
        });
      },

      setSelection(sel) {
        const nextExp = normalizeIdList(sel && (sel.experiments !== undefined ? sel.experiments : sel.elabExperimentid));
        const nextRes = normalizeIdList(sel && (sel.resources !== undefined ? sel.resources : sel.elabResourceid));
        const prev = get().selection;
        if (
          prev.experiments.length === nextExp.length &&
          prev.resources.length === nextRes.length &&
          prev.experiments.every((v, i) => v === nextExp[i]) &&
          prev.resources.every((v, i) => v === nextRes[i])
        ) {
          return;
        }
        set({ selection: { experiments: nextExp, resources: nextRes } });
      },

      setActiveSource(source) {
        const next = normalizeActiveSource(source);
        if (get().activeSource === next) return next;
        set({ activeSource: next });
        return next;
      },

      setAltSelection(payload) {
        const prev = get().altSelection || { source: null, label: '', items: [] };
        const rawSource = payload && typeof payload === 'object' ? String(payload.source || '').trim().toLowerCase() : '';
        const normSource = rawSource === 'file' ? 'file' : (rawSource === 'kadi4mat' ? 'kadi4mat' : null);
        const normalized = normalizeAltSelection(payload);
        // Empty update for a DIFFERENT source should not wipe the currently active alt source
        if (normalized.items.length === 0 && normSource && prev.source && prev.source !== normSource) {
          return prev;
        }
        if (altSelectionsEqual(prev, normalized)) return prev;
        set({ altSelection: normalized });
        return normalized;
      },

      clearAltSelection(sourceFilter) {
        const prev = get().altSelection || { source: null, label: '', items: [] };
        if (!prev.source && (!prev.items || prev.items.length === 0)) return;
        if (sourceFilter) {
          const filter = String(sourceFilter).trim().toLowerCase();
          const normFilter = filter === 'other-eln' ? 'kadi4mat' : filter;
          if (prev.source && prev.source !== normFilter) return;
        }
        set({ altSelection: { source: null, label: '', items: [] } });
      },

      setUnchangedHandling(mode, actionOpts) {
        const next = normalizeUnchangedHandling(mode);
        const userExplicit = !(actionOpts && actionOpts.userExplicit === false);
        const prev = get();
        if (prev.unchangedHandling === next && prev.unchangedHandlingUserExplicit === userExplicit) {
          return;
        }
        set({
          unchangedHandling: next,
          unchangedHandlingUserExplicit: userExplicit
        });
      },

      beginArcSyncCheck(arcKeyOverride, meta) {
        const s = get();
        const key = String(arcKeyOverride || s.arc.key || '').trim();
        if (!key) return 0;
        const nextSeq = s.activeCheckSeq + 1;
        const prevEntry = s.syncCacheByArc[key] || null;
        const m = meta || {};
        const nextTargetPath = normalizeTargetPath(m.targetPath || (prevEntry && prevEntry.targetPath) || (key === s.arc.key ? s.arc.targetPath : ''));
        const nextCacheEntry = {
          arcKey: key,
          arcName: m.arcName || (prevEntry && prevEntry.arcName) || (key === s.arc.key ? s.arc.name : ''),
          gitUrl: stripUrlCredentials(m.gitUrl || (prevEntry && prevEntry.gitUrl) || (key === s.arc.key ? s.arc.gitUrl : '')),
          instance: m.instance || (prevEntry && prevEntry.instance) || '',
          targetPath: nextTargetPath,
          status: 'checking',
          syncPhase: m.syncPhase || 'probing',
          prevStatus: prevEntry && prevEntry.status && prevEntry.status !== 'checking' ? prevEntry.status : 'unchecked',
          checkedAt: prevEntry ? prevEntry.checkedAt : null,
          headOid: prevEntry ? (prevEntry.headOid || '') : '',
          headCheckedAt: prevEntry ? (prevEntry.headCheckedAt || null) : null,
          failedAt: null,
          checkSeq: nextSeq,
          coversFullArc: prevEntry ? prevEntry.coversFullArc : false,
          hasFullArcInventory: prevEntry ? Boolean(prevEntry.hasFullArcInventory) : false,
          arcRecordsByKey: prevEntry && prevEntry.arcRecordsByKey ? prevEntry.arcRecordsByKey : {},
          checkedEntryKeys: prevEntry ? prevEntry.checkedEntryKeys : [],
          staleEntryKeys: prevEntry ? (prevEntry.staleEntryKeys || []) : [],
          rowsByEntryKey: prevEntry ? prevEntry.rowsByEntryKey : {},
          allRows: prevEntry ? prevEntry.allRows : [],
          invalid: prevEntry ? prevEntry.invalid : [],
          error: null
        };
        set({
          activeCheckSeq: nextSeq,
          latestCheckSeqByArc: Object.assign({}, s.latestCheckSeqByArc, { [key]: nextSeq }),
          syncCacheByArc: pruneArcCache(Object.assign({}, s.syncCacheByArc, { [key]: nextCacheEntry }), s.arc.key)
        });
        return nextSeq;
      },

      abortArcSyncCheck(arcKeyOverride, checkSeq) {
        const s = get();
        const key = String(arcKeyOverride || s.arc.key || '').trim();
        if (!key) return;
        const existing = s.syncCacheByArc[key];
        if (!existing || existing.status !== 'checking') return;
        if (checkSeq != null && existing.checkSeq && checkSeq < existing.checkSeq) return;
        const restoredStatus = existing.prevStatus || (existing.checkedAt ? 'checked' : 'unchecked');
        const nextEntry = Object.assign({}, existing, {
          status: restoredStatus,
          syncPhase: restoredStatus === 'checked' ? 'ready' : (restoredStatus === 'error' ? 'error' : 'idle')
        });
        set({
          syncCacheByArc: Object.assign({}, s.syncCacheByArc, { [key]: nextEntry })
        });
      },

      setArcSyncPhase(arcKeyOverride, checkSeq, syncPhase) {
        const s = get();
        const key = String(arcKeyOverride || s.arc.key || '').trim();
        if (!key) return;
        const existing = s.syncCacheByArc[key];
        if (!existing || existing.status !== 'checking') return;
        if (checkSeq != null && existing.checkSeq && checkSeq < existing.checkSeq) return;
        const valid = ['probing', 'cloning', 'diffing'];
        const nextPhase = valid.includes(syncPhase) ? syncPhase : existing.syncPhase;
        if (existing.syncPhase === nextPhase) return;
        set({
          syncCacheByArc: Object.assign({}, s.syncCacheByArc, {
            [key]: Object.assign({}, existing, { syncPhase: nextPhase })
          })
        });
      },

      touchArcHeadFresh(arcKeyOverride, headOid) {
        const s = get();
        const key = String(arcKeyOverride || s.arc.key || '').trim();
        if (!key) return;
        const existing = s.syncCacheByArc[key];
        if (!existing) return;
        const nextEntry = Object.assign({}, existing, {
          headOid: headOid !== undefined ? String(headOid || '') : (existing.headOid || ''),
          headCheckedAt: Date.now()
        });
        set({
          syncCacheByArc: Object.assign({}, s.syncCacheByArc, { [key]: nextEntry })
        });
      },

      reconcileElabLiveEntries(entries) {
        if (!Array.isArray(entries) || entries.length === 0) return { changedKeys: [], addedKeys: [] };
        const s = get();
        const nextMeta = Object.assign({}, s.elabLiveMetaByKey);
        const addedKeys = [];
        const liveByKey = new Map();

        for (const item of entries) {
          if (!item || item.id == null) continue;
          const k = entryCacheKey(item.type, item.id);
          if (!nextMeta[k]) addedKeys.push(k);
          const metaVal = {
            type: normalizeEntryType(item.type),
            id: String(item.id).trim(),
            title: item.title != null ? String(item.title) : '',
            modified_at: item.modified_at != null ? String(item.modified_at) : ''
          };
          nextMeta[k] = metaVal;
          liveByKey.set(k, metaVal);
        }

        const changedKeysSet = new Set();
        let anyCacheChanged = false;
        const nextCacheByArc = Object.assign({}, s.syncCacheByArc);

        for (const [arcKey, cache] of Object.entries(s.syncCacheByArc)) {
          if (!cache || cache.status !== 'checked') continue;
          const checkedSet = new Set(cache.checkedEntryKeys || []);
          const staleSet = new Set(cache.staleEntryKeys || []);
          let dirtyForArc = false;

          for (const [k, metaVal] of liveByKey.entries()) {
            if (!metaVal.modified_at) continue;
            const rawRow = cache.rowsByEntryKey ? cache.rowsByEntryKey[k] : null;
            const arcRec = cache.arcRecordsByKey ? cache.arcRecordsByKey[k] : null;
            const knownModified = (rawRow && rawRow.sourceModifiedAt) ||
              (rawRow && rawRow.record && rawRow.record.sourceModifiedAt) ||
              (arcRec && arcRec.sourceModifiedAt) ||
              '';
            if (knownModified && String(knownModified) !== metaVal.modified_at) {
              if (checkedSet.delete(k) || !staleSet.has(k)) {
                staleSet.add(k);
                changedKeysSet.add(k);
                dirtyForArc = true;
              }
            } else if (knownModified && String(knownModified) === metaVal.modified_at && staleSet.has(k)) {
              staleSet.delete(k);
              if (rawRow) checkedSet.add(k);
              dirtyForArc = true;
            }
          }

          if (dirtyForArc) {
            anyCacheChanged = true;
            nextCacheByArc[arcKey] = Object.assign({}, cache, {
              checkedEntryKeys: Array.from(checkedSet),
              staleEntryKeys: Array.from(staleSet)
            });
          }
        }

        set({
          elabLiveMetaByKey: nextMeta,
          elabLiveMetaVersion: s.elabLiveMetaVersion + 1,
          ...(anyCacheChanged ? { syncCacheByArc: nextCacheByArc } : {})
        });
        return { changedKeys: Array.from(changedKeysSet), addedKeys };
      },

      setArcSyncCache(arcKeyOverride, payload) {
        const s = get();
        const p = payload || {};
        const key = String(arcKeyOverride || normalizeArcKey(p.gitUrl, p.arcName) || s.arc.key || '').trim();
        if (!key) return false;

        const existing = s.syncCacheByArc[key] || null;
        const latestSeq = Math.max(
          s.latestCheckSeqByArc[key] || 0,
          existing && existing.checkSeq ? existing.checkSeq : 0
        );
        // Monotonic guard: survives cache entry deletion/invalidation
        if (p.checkSeq != null && latestSeq > 0 && p.checkSeq < latestSeq) {
          return false;
        }

        // Reject stale targetPath result for the active ARC
        const payloadTarget = normalizeTargetPath(p.targetPath);
        if (key === s.arc.key && payloadTarget && s.arc.targetPath && payloadTarget !== normalizeTargetPath(s.arc.targetPath)) {
          return false;
        }

        const effectiveSeq = p.checkSeq != null ? Math.max(p.checkSeq, latestSeq) : Math.max(latestSeq, s.activeCheckSeq);
        const nextLatestSeq = Object.assign({}, s.latestCheckSeqByArc, { [key]: effectiveSeq });

        if (p.error) {
          const errEntry = Object.assign({}, existing || {}, {
            arcKey: key,
            arcName: p.arcName || (existing && existing.arcName) || (key === s.arc.key ? s.arc.name : ''),
            gitUrl: stripUrlCredentials(p.gitUrl || (existing && existing.gitUrl) || (key === s.arc.key ? s.arc.gitUrl : '')),
            targetPath: payloadTarget || (existing && existing.targetPath) || (key === s.arc.key ? s.arc.targetPath : ''),
            status: 'error',
            syncPhase: 'error',
            failedAt: Date.now(),
            checkSeq: effectiveSeq,
            error: String(p.error)
          });
          set({
            latestCheckSeqByArc: nextLatestSeq,
            syncCacheByArc: pruneArcCache(Object.assign({}, s.syncCacheByArc, { [key]: errEntry }), s.arc.key)
          });
          return true;
        }

        const now = Date.now();
        const rawRows = Array.isArray(p.rawRows) ? p.rawRows : (Array.isArray(p.rows) ? p.rows : []);
        const headChanged = Boolean(
          p.headOid &&
          existing &&
          existing.headOid &&
          String(p.headOid) !== String(existing.headOid)
        );
        const coversFullArc = Boolean(p.coversFullArc);
        const resetPrevious = coversFullArc || headChanged;
        const rowsByEntryKey = resetPrevious ? {} : Object.assign({}, (existing && existing.rowsByEntryKey) || {});
        const checkedSet = new Set(resetPrevious ? [] : ((existing && existing.checkedEntryKeys) || []));
        const staleSet = new Set(resetPrevious ? [] : ((existing && existing.staleEntryKeys) || []));

        // Build full ARC sync.json inventory map whenever arcRecords is provided (or empty repo)
        let hasFullArcInventory = Boolean(p.hasFullArcInventory || coversFullArc || (!resetPrevious && existing && existing.hasFullArcInventory));
        let arcRecordsByKey = resetPrevious ? {} : Object.assign({}, (existing && existing.arcRecordsByKey) || {});
        if (Array.isArray(p.arcRecords)) {
          hasFullArcInventory = true;
          arcRecordsByKey = {};
          for (const rec of p.arcRecords) {
            if (!rec || !rec.source || rec.source.id == null) continue;
            const rawType = String(rec.source.type || '').trim().toLowerCase();
            if (!['experiment', 'experiments', 'resource', 'resources', 'item', 'items'].includes(rawType)) continue;
            if (!/^[1-9]\d*$/.test(String(rec.source.id).trim())) continue;
            arcRecordsByKey[entryCacheKey(rec.source.type, rec.source.id)] = rec;
          }
        }

        // Normalize incoming checkedEntryKeys and delete stale rows for checked keys absent from rawRows
        const normalizedIncomingChecked = [];
        if (Array.isArray(p.checkedEntryKeys)) {
          for (const rawKey of p.checkedEntryKeys) {
            const parts = String(rawKey || '').split(':');
            const normKey = parts.length >= 2 ? entryCacheKey(parts[0], parts.slice(1).join(':')) : String(rawKey || '');
            if (!normKey) continue;
            normalizedIncomingChecked.push(normKey);
            checkedSet.add(normKey);
            staleSet.delete(normKey);
          }
        }
        const presentInRaw = new Set();
        for (const row of rawRows) {
          if (!row || row.id == null || row.status === 'other-instance') continue;
          const k = entryCacheKey(row.type, row.id);
          rowsByEntryKey[k] = row;
          if (row.record) {
            arcRecordsByKey[k] = row.record;
          } else if (row.status === 'new' && !Array.isArray(p.arcRecords)) {
            delete arcRecordsByKey[k];
          }
          checkedSet.add(k);
          staleSet.delete(k);
          presentInRaw.add(k);
        }
        if (!resetPrevious) {
          for (const k of normalizedIncomingChecked) {
            if (!presentInRaw.has(k)) {
              delete rowsByEntryKey[k];
            }
          }
        }

        const allRows = coversFullArc ? rawRows.slice() : Object.values(rowsByEntryKey);
        const nextHeadOid = p.headOid !== undefined
          ? String(p.headOid || '')
          : (existing ? (existing.headOid || '') : '');
        const nextEntry = {
          arcKey: key,
          arcName: p.arcName || (existing && existing.arcName) || (key === s.arc.key ? s.arc.name : ''),
          gitUrl: stripUrlCredentials(p.gitUrl || (existing && existing.gitUrl) || (key === s.arc.key ? s.arc.gitUrl : '')),
          instance: p.instance || (existing && existing.instance) || '',
          targetPath: payloadTarget || (existing && existing.targetPath) || (key === s.arc.key ? s.arc.targetPath : ''),
          status: 'checked',
          syncPhase: 'ready',
          checkedAt: now,
          headOid: nextHeadOid,
          headCheckedAt: p.headCheckedAt || now,
          failedAt: null,
          checkSeq: effectiveSeq,
          coversFullArc: coversFullArc || (!resetPrevious && Boolean(existing && existing.coversFullArc)),
          hasFullArcInventory,
          arcRecordsByKey,
          checkedEntryKeys: Array.from(checkedSet),
          staleEntryKeys: Array.from(staleSet),
          rowsByEntryKey,
          allRows,
          invalid: Array.isArray(p.invalid) ? p.invalid.slice() : [],
          error: null
        };

        set({
          latestCheckSeqByArc: nextLatestSeq,
          syncCacheByArc: pruneArcCache(Object.assign({}, s.syncCacheByArc, { [key]: nextEntry }), s.arc.key)
        });
        return true;
      },

      invalidateArcSyncCache(arcKeyOverride) {
        const s = get();
        const nextSeq = s.activeCheckSeq + 1;
        if (arcKeyOverride === '*') {
          const bumped = {};
          for (const k of Object.keys(s.latestCheckSeqByArc)) bumped[k] = nextSeq;
          for (const k of Object.keys(s.syncCacheByArc)) bumped[k] = nextSeq;
          set({
            activeCheckSeq: nextSeq,
            latestCheckSeqByArc: bumped,
            syncCacheByArc: {}
          });
          return;
        }
        const key = String(arcKeyOverride || s.arc.key || '').trim();
        if (!key) return;
        const next = Object.assign({}, s.syncCacheByArc);
        delete next[key];
        set({
          activeCheckSeq: nextSeq,
          latestCheckSeqByArc: Object.assign({}, s.latestCheckSeqByArc, { [key]: nextSeq }),
          syncCacheByArc: next
        });
      },

      recordConvertedEntries(arcKeyOverride, convertedEntries, meta) {
        const s = get();
        const key = String(arcKeyOverride || s.arc.key || '').trim();
        if (!key || !Array.isArray(convertedEntries) || convertedEntries.length === 0) return;
        const nextSeq = s.activeCheckSeq + 1;
        const now = Date.now();
        const m = meta || {};
        const existing = s.syncCacheByArc[key] || {
          arcKey: key,
          arcName: key === s.arc.key ? s.arc.name : '',
          gitUrl: key === s.arc.key ? s.arc.gitUrl : '',
          instance: '',
          targetPath: key === s.arc.key ? s.arc.targetPath : '',
          status: 'checked',
          syncPhase: 'ready',
          checkedAt: now,
          headOid: '',
          headCheckedAt: now,
          failedAt: null,
          checkSeq: nextSeq,
          coversFullArc: false,
          hasFullArcInventory: false,
          arcRecordsByKey: {},
          checkedEntryKeys: [],
          staleEntryKeys: [],
          rowsByEntryKey: {},
          allRows: [],
          invalid: [],
          error: null
        };
        const rowsByEntryKey = Object.assign({}, existing.rowsByEntryKey);
        const arcRecordsByKey = Object.assign({}, existing.arcRecordsByKey || {});
        const checkedSet = new Set(existing.checkedEntryKeys || []);
        const staleSet = new Set(existing.staleEntryKeys || []);
        for (const item of convertedEntries) {
          if (!item || !item.record || !item.record.source) continue;
          const type = normalizeEntryType(item.record.source.type);
          const id = item.record.source.id;
          const k = entryCacheKey(type, id);
          rowsByEntryKey[k] = {
            type,
            id,
            title: (item.record.entry && item.record.entry.title) || item.title || '',
            status: 'unchanged',
            needsConversion: false,
            record: item.record,
            sourceModifiedAt: item.record.sourceModifiedAt || null,
            changes: [],
            expectedTarget: item.record.target || null
          };
          arcRecordsByKey[k] = item.record;
          checkedSet.add(k);
          staleSet.delete(k);
        }
        const nextEntry = Object.assign({}, existing, {
          status: 'checked',
          syncPhase: 'ready',
          checkedAt: now,
          headOid: m.headOid !== undefined ? String(m.headOid || '') : (existing.headOid || ''),
          headCheckedAt: now,
          failedAt: null,
          checkSeq: nextSeq,
          arcRecordsByKey,
          checkedEntryKeys: Array.from(checkedSet),
          staleEntryKeys: Array.from(staleSet),
          rowsByEntryKey,
          allRows: Object.values(rowsByEntryKey),
          error: null
        });
        // Note: intentionally does NOT clear modelChangedAt globally — newly pushed records
        // carry llmModel/llmModelRequested/llmProvider (and fresh convertedAt) so they drop
        // out of the legacy rule automatically, while untouched legacy entries remain flagged.
        set({
          activeCheckSeq: nextSeq,
          latestCheckSeqByArc: Object.assign({}, s.latestCheckSeqByArc, { [key]: nextSeq }),
          syncCacheByArc: pruneArcCache(Object.assign({}, s.syncCacheByArc, { [key]: nextEntry }), s.arc.key)
        });
      },

      isConversionActive() {
        const s = get();
        const phase = s.conversionJob ? s.conversionJob.phase : 'idle';
        return Boolean(s.conversionActive || phase === 'cloning' || phase === 'converting' || phase === 'pushing');
      },

      beginConversionJob(meta) {
        const s = get();
        const m = meta || {};
        const validActive = ['cloning', 'converting', 'pushing'];
        const phase = validActive.includes(m.phase) ? m.phase : 'converting';
        set({
          conversionActive: true,
          conversionJob: {
            phase,
            arcKey: String(m.arcKey || s.arc.key || ''),
            arcName: String(m.arcName || s.arc.name || ''),
            totalEntries: Math.max(0, Number(m.totalEntries) || 0),
            completedEntries: 0,
            convertedCount: 0,
            skippedCount: 0,
            failedCount: 0,
            currentEntryLabel: String(m.currentEntryLabel || ''),
            startedAt: Date.now(),
            finishedAt: null,
            error: null,
            abortReason: ''
          }
        });
      },

      updateConversionJob(patch) {
        const s = get();
        const p = patch || {};
        const prev = s.conversionJob;
        if (!prev) return;
        const validPhases = ['cloning', 'converting', 'pushing'];
        const nextPhase = p.phase && validPhases.includes(p.phase) ? p.phase : prev.phase;
        set({
          conversionActive: nextPhase === 'cloning' || nextPhase === 'converting' || nextPhase === 'pushing' ? true : s.conversionActive,
          conversionJob: Object.assign({}, prev, {
            phase: nextPhase,
            ...(p.totalEntries !== undefined ? { totalEntries: Math.max(0, Number(p.totalEntries) || 0) } : {}),
            ...(p.completedEntries !== undefined ? { completedEntries: Math.max(0, Number(p.completedEntries) || 0) } : {}),
            ...(p.convertedCount !== undefined ? { convertedCount: Math.max(0, Number(p.convertedCount) || 0) } : {}),
            ...(p.skippedCount !== undefined ? { skippedCount: Math.max(0, Number(p.skippedCount) || 0) } : {}),
            ...(p.failedCount !== undefined ? { failedCount: Math.max(0, Number(p.failedCount) || 0) } : {}),
            ...(p.currentEntryLabel !== undefined ? { currentEntryLabel: String(p.currentEntryLabel || '') } : {})
          })
        });
      },

      finishConversionJob(outcome) {
        const s = get();
        const o = outcome || {};
        const validTerminal = ['completed', 'aborted', 'failed'];
        const nextPhase = validTerminal.includes(o.phase) ? o.phase : 'completed';
        const prev = s.conversionJob || {};
        set({
          conversionActive: false,
          conversionJob: Object.assign({}, prev, {
            phase: nextPhase,
            ...(o.completedEntries !== undefined ? { completedEntries: Math.max(0, Number(o.completedEntries) || 0) } : {}),
            ...(o.convertedCount !== undefined ? { convertedCount: Math.max(0, Number(o.convertedCount) || 0) } : {}),
            ...(o.skippedCount !== undefined ? { skippedCount: Math.max(0, Number(o.skippedCount) || 0) } : {}),
            ...(o.failedCount !== undefined ? { failedCount: Math.max(0, Number(o.failedCount) || 0) } : {}),
            currentEntryLabel: '',
            finishedAt: Date.now(),
            error: o.error ? String(o.error) : null,
            abortReason: o.abortReason ? String(o.abortReason) : ''
          })
        });
      },

      resetConversionJob() {
        set({
          conversionActive: false,
          conversionJob: {
            phase: 'idle',
            arcKey: '',
            arcName: '',
            totalEntries: 0,
            completedEntries: 0,
            convertedCount: 0,
            skippedCount: 0,
            failedCount: 0,
            currentEntryLabel: '',
            startedAt: null,
            finishedAt: null,
            error: null,
            abortReason: ''
          }
        });
      },

      setConversionActive(active) {
        const next = Boolean(active);
        const s = get();
        if (s.conversionActive === next) return;
        const prevJob = s.conversionJob;
        if (next && (!prevJob || prevJob.phase === 'idle' || prevJob.phase === 'completed' || prevJob.phase === 'aborted' || prevJob.phase === 'failed')) {
          set({
            conversionActive: true,
            conversionJob: Object.assign({}, prevJob, {
              phase: 'converting',
              arcKey: s.arc.key || '',
              arcName: s.arc.name || '',
              startedAt: Date.now(),
              finishedAt: null,
              error: null,
              abortReason: ''
            })
          });
        } else if (!next && prevJob && (prevJob.phase === 'cloning' || prevJob.phase === 'converting' || prevJob.phase === 'pushing')) {
          set({
            conversionActive: false,
            conversionJob: Object.assign({}, prevJob, {
              phase: 'completed',
              currentEntryLabel: '',
              finishedAt: Date.now()
            })
          });
        } else {
          set({ conversionActive: next });
        }
      }
    }));

    return store;
  }

  const defaultStore = createConversionStore();

  return {
    createConversionStore,
    defaultStore,
    normalizeArcKey,
    normalizeTargetPath,
    normalizeModelId,
    normalizeProvider,
    isKnownProvider,
    normalizeAiMode,
    normalizeEntryType,
    normalizeUnchangedHandling,
    normalizeActiveSource,
    computeEffectiveSelection,
    aiModeToAgenticStorageValue,
    entryCacheKey,
    getConsentGroup,
    isLocalOrCustomProvider,
    isLlmActiveFromState,
    resolveActiveModel,
    evaluateEntryPolicyFromState,
    computeSelectedSyncSummary,
    DEFAULT_PROVIDER,
    DEFAULT_MODELS,
    PREDEFINED_PROVIDER_MODELS,
    VALID_PROVIDERS,
    VALID_TOGETHER_MODELS,
    DEFAULT_CUSTOM_ENDPOINT,
    CONSENT_GROUPS
  };
});
