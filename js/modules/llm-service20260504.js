// =============================================================================
// LLM SERVICE MODULE
// Handles Together.AI API integration for protocol analysis and extraction
// =============================================================================

(function(window) {
  'use strict';

  function memfsPathJoin(...segments) {
    if (window.Elab2ArcFsService && typeof window.Elab2ArcFsService.memfsPathJoin === 'function') {
      return window.Elab2ArcFsService.memfsPathJoin(...segments);
    }
    const joined = segments.filter(s => s != null && s !== '').join('/');
    return joined.replace(/\/+/g, '/').replace(/(?!^)\/$/, '') || '.';
  }

  function bgSetTimeout(fn, ms) {
    const g = window.Elab2ArcBackgroundGuard;
    return (g && typeof g.setTimeout === 'function') ? g.setTimeout(fn, ms) : setTimeout(fn, ms);
  }

  function bgClearTimeout(id) {
    if (id == null) return;
    const g = window.Elab2ArcBackgroundGuard;
    if (g && typeof g.clearTimeout === 'function') {
      g.clearTimeout(id);
      return;
    }
    clearTimeout(id);
  }

  function bgSleep(ms, signal) {
    const g = window.Elab2ArcBackgroundGuard;
    if (g && typeof g.sleep === 'function') return g.sleep(ms, signal);
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Valid model IDs available in Together AI
  const VALID_MODELS = [
    'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
    'openai/gpt-oss-120b'
  ];

  const DEFAULT_MODEL = 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput';

  // DataPLANT community server (`dataplan`) predefined model & daily token quota defaults.
  // Model selection on the community server is predefined server-side (`MiniMax-M3.1-Flash`);
  // shared pool resets daily at 00:00 UTC (500,000 total community tokens/day, 150,000 single-IP tokens/day).
  const COMMUNITY_QUOTA_DEFAULTS = Object.freeze({
    provider: 'dataplan',
    predefinedModel: 'MiniMax-M3.1-Flash',
    modelSelectionPredefined: true,
    modelSelectionNote: 'Model selection on the DataPLANT community server is predefined server-side (MiniMax-M3.1-Flash).',
    dailyCommunityTokenLimit: 500_000,
    dailyIpTokenLimit: 150_000,
    resetScheduleUtc: '00:00 UTC'
  });

  function getCommunityQuotaDefaults() {
    return { ...COMMUNITY_QUOTA_DEFAULTS };
  }

  // =============================================================================
  // API PROVIDER CONFIGURATION
  // =============================================================================
  const API_PROVIDERS = {
    omlx: {
      name: 'oMLX (Local — Recommended for Agentic)',
      endpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      modelsEndpoint: 'http://127.0.0.1:8082/v1/models',
      requiresApiKey: false,
      headers: {}
    },
    lmstudio: {
      name: 'LM Studio (Local)',
      endpoint: 'http://localhost:1234/v1/chat/completions',
      modelsEndpoint: 'http://localhost:1234/v1/models',
      requiresApiKey: false,
      headers: {}
    },
    dataplan: {
      name: 'DataPlan (Default)',
      endpoint: 'https://h.dataplan.top/v1/chat/completions',
      quotaEndpoint: 'https://h.dataplan.top/v1/quota',
      requiresApiKey: false,
      modelPredefined: true,
      predefinedModel: COMMUNITY_QUOTA_DEFAULTS.predefinedModel,
      dailyCommunityTokenLimit: COMMUNITY_QUOTA_DEFAULTS.dailyCommunityTokenLimit,
      dailyIpTokenLimit: COMMUNITY_QUOTA_DEFAULTS.dailyIpTokenLimit,
      quotaResetUtc: COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc,
      headers: {
        'Host': 'h.dataplan.top',
        'institution': 'IBG-4'
      }
    },
    together: {
      name: 'Together.AI',
      endpoint: 'https://api.together.xyz/v1/chat/completions',
      requiresApiKey: true,
      headers: {}
    },
    ollama: {
      name: 'Ollama (Local)',
      endpoint: 'http://localhost:11434/v1/chat/completions',
      modelsEndpoint: 'http://localhost:11434/v1/models',
      requiresApiKey: false,
      headers: {}
    },
    custom: {
      name: 'Custom API (Ollama, LM Studio, etc.)',
      endpoint: '',  // User-configured
      requiresApiKey: false,
      headers: {}
    }
  };

  const DEFAULT_PROVIDER = 'dataplan';

  /**
   * Get the currently selected API provider
   * @returns {string} - Provider identifier ('dataplan', 'together', 'custom')
   */
  function getSelectedProvider() {
    if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
      const p = window.Elab2ArcStore.getState().provider;
      if (p) return p === 'dataplan-gemma' ? DEFAULT_PROVIDER : p;
    }
    const stored = window.localStorage.getItem('llmApiProvider');
    if (!stored || stored === 'dataplan-gemma') return DEFAULT_PROVIDER;
    return stored;
  }

  /**
   * Get the API endpoint based on selected provider
   * @returns {string} - API endpoint URL
   */
  function getApiEndpoint() {
    const provider = getSelectedProvider();
    console.log(`[LLM] getApiEndpoint called - provider: "${provider}"`);

    if (provider === 'custom') {
      const storeEndpoint = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function'
        ? window.Elab2ArcStore.getState().customEndpoint
        : '';
      const customEndpoint = storeEndpoint || window.localStorage.getItem('llmCustomEndpoint') || 'http://localhost:11434/v1/chat/completions';
      console.log(`[LLM] Returning custom endpoint: ${customEndpoint}`);
      return customEndpoint;
    }

    const endpoint = API_PROVIDERS[provider]?.endpoint;
    if (!endpoint) {
      console.warn(`[LLM] No endpoint found for provider "${provider}", using default`);
      return API_PROVIDERS[DEFAULT_PROVIDER].endpoint;
    }

    console.log(`[LLM] Returning endpoint for ${provider}: ${endpoint}`);
    return endpoint;
  }

  /**
   * Get API headers based on selected provider
   * @param {string} apiKey - API key (only used for Together.AI)
   * @returns {Object} - Headers object for fetch request
   */
  function getApiHeaders(apiKey) {
    const provider = getSelectedProvider();
    const baseHeaders = {
      'Content-Type': 'application/json'
    };

    const effectiveKey = apiKey || (provider === 'custom' ? (window.localStorage.getItem('llmCustomApiKey') || '') : '');
    if ((provider === 'together' || provider === 'custom') && effectiveKey) {
      baseHeaders['Authorization'] = `Bearer ${effectiveKey}`;
    } else if (provider === 'dataplan') {
      baseHeaders['Host'] = 'h.dataplan.top';
      baseHeaders['institution'] = 'IBG-4';
    }

    // Merge with any custom headers from provider config
    const providerConfig = API_PROVIDERS[provider];
    if (providerConfig?.headers) {
      Object.assign(baseHeaders, providerConfig.headers);
    }

    return baseHeaders;
  }

  /**
   * Check if the current provider requires an API key
   * @returns {boolean} - True if API key is required
   */
  function requiresApiKey() {
    const provider = getSelectedProvider();
    return API_PROVIDERS[provider]?.requiresApiKey || false;
  }

  /**
   * Get the currently selected LLM model from localStorage with validation
   * @returns {string} - Model identifier
   */
  function getSelectedModel() {
    if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
      const storeState = window.Elab2ArcStore.getState();
      if (typeof storeState.getActiveModel === 'function') {
        const active = storeState.getActiveModel();
        if (active) return active;
      }
    }
    const provider = getSelectedProvider();

    // For oMLX (local Apple Silicon MLX server with KV prefix caching)
    if (provider === 'omlx') {
      return (window.localStorage.getItem('omlxModel') || '').trim() || 'Inkling-2-Mini-MLX-4bit';
    }

    // For LM Studio, use the selected local model
    if (provider === 'lmstudio') {
      return window.localStorage.getItem('lmstudioModel') || 'local-model';
    }

    // For Ollama, use the selected local model
    if (provider === 'ollama') {
      return window.localStorage.getItem('ollamaModel') || 'llama3';
    }

    // For Custom OpenAI-compatible API (oMLX, vLLM, local gateways, etc.)
    if (provider === 'custom') {
      const customModel = (window.localStorage.getItem('llmCustomModel') || '').trim();
      return customModel || 'local-model';
    }

    // For dataplan provider, default to MiniMax-M3.1-Flash routed via Higress
    if (provider === 'dataplan') {
      return 'MiniMax-M3.1-Flash';
    }

    // For other providers, use existing logic
    const savedModel = window.localStorage.getItem('togetherAIModel');

    // If no saved model, use default
    if (!savedModel) {
      return DEFAULT_MODEL;
    }

    // Validate saved model against valid list
    if (VALID_MODELS.includes(savedModel)) {
      return savedModel;
    }

    // Invalid model found - clear it and use default
    console.warn(`[LLM Model] Invalid model in localStorage: "${savedModel}". Resetting to default: "${DEFAULT_MODEL}"`);
    window.localStorage.removeItem('togetherAIModel');
    return DEFAULT_MODEL;
  }

  /**
   * Get fallback models when rate limited or the primary model errors out.
   * Provider-aware: the "dataplan" host (h.dataplan.top) does not serve the
   * Together.AI-only model names below - falling back to
   * 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput' there would just 404/error a
   * second time and mask the real problem.
   * @returns {string[]} - Fallback model identifiers for the current provider
   */
  function isLocalOrCustomProvider(provider) {
    return provider === 'omlx' || provider === 'lmstudio' || provider === 'ollama' || provider === 'custom';
  }

  function getFallbackModels() {
    const provider = getSelectedProvider();
    if (isLocalOrCustomProvider(provider)) {
      return [];
    }
    if (provider === 'dataplan') {
      // Verified reachable on h.dataplan.top independently of the primary MiniMax-M3.1-Flash model.
      // Put healthy MiniMax-M4 first ahead of Volcengine Ark models (glm-5.3* / kimi) which can hit monthly quota 429s.
      return ['MiniMax-M4', 'glm-5.3-flash', 'glm-5.3', 'kimi-k3.1-pro', 'deepseek-ai/DeepSeek-V4.1-Flash'];
    }
    return [
      'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
      'openai/gpt-oss-120b'
    ];
  }

  /**
   * Get context window size for the selected model.
   * Official MiniMax specs (verified via minimax.io / models.dev & live h.dataplan.top):
   *   - MiniMax-M3.1-Flash / MiniMax-M3: 1,000,000 context, 524,288 max output
   *   - MiniMax-M4:                      1,000,000 context, 262,144 max output
   *   - MiniMax-M2.x (M2/M2.1/M2.5/M2.7):  204,800 context, 131,072 max output
   * @param {string} model - Model identifier
   * @returns {number} - Context window size in tokens
   */
  function getModelContextWindow(model) {
    const m = String(model || '');
    if (/minimax[-_/ ]?m(?:3(?:\.1)?|4)\b/i.test(m)) {
      return 1000000; // 1M tokens (official MiniMax M3 / M3.1-Flash / M4 spec)
    } else if (/minimax[-_/ ]?m2/i.test(m)) {
      return 204800; // 204.8K tokens (MiniMax M2 / M2.1 / M2.5 / M2.7)
    } else if (m.includes('Qwen3-235B-A22B')) {
      return 131072; // 131K tokens
    } else if (m.includes('gpt-oss-120b')) {
      return 32768; // 32K tokens
    } else if (m.includes('gpt-oss-20b')) {
      return 131072; // 131K tokens
    } else if (m.includes('DeepSeek-V4')) {
      return 131072; // 131K tokens
    } else if (/glm-5|kimi/i.test(m)) {
      return 131072; // 131K tokens
    }
    return 131072; // Default fallback
  }

  /**
   * Get model-specific maximum completion/output token cap when smaller than half context.
   * @param {string} model - Model identifier
   * @returns {number | null} - Official max output tokens, or null if half-context applies directly
   */
  function getModelMaxOutputTokens(model) {
    const m = String(model || '');
    if (/minimax[-_/ ]?m3(?:\.1)?\b/i.test(m)) {
      return 524288; // 512K max output (official MiniMax-M3.1-Flash / M3)
    } else if (/minimax[-_/ ]?m4\b/i.test(m)) {
      return 262144; // 256K max output (official minimax.io MiniMax-M4 spec)
    } else if (/minimax[-_/ ]?m2/i.test(m)) {
      return 131072; // 128K max output (official MiniMax M2.x)
    }
    return null;
  }

  /**
   * Default max_tokens budget: half of the model's context window (clamped to the
   * model's official max output limit when lower) so large multi-run protocols and
   * reasoning tokens are never cut off by an artificial cap.
   * @param {string} model - Model identifier
   * @returns {number} - Default max_tokens
   */
  function getDefaultMaxTokens(model) {
    const halfContext = Math.floor(getModelContextWindow(model || '') / 2);
    const maxOutput = getModelMaxOutputTokens(model || '');
    return maxOutput ? Math.min(halfContext, maxOutput) : halfContext;
  }

  /**
   * Estimate token count (rough approximation: 1 token ≈ 4 characters)
   * @param {string} text - Text to estimate
   * @returns {number} - Estimated token count
   */
  function estimateTokens(text) {
    return Math.ceil(text.length / 4);
  }

  /**
   * Chunk protocol text intelligently by sections, paragraphs, or sentences
   * Tries to split at natural boundaries: ### headers, ## headers, paragraphs, sentences
   * @param {string} protocolText - Full protocol text
   * @param {number} maxChunkTokens - Maximum tokens per chunk
   * @returns {Array<string>} - Array of text chunks
   */
  function chunkProtocolText(protocolText, maxChunkTokens) {
    const safeMaxTokens = Math.max(100, Math.floor(Number(maxChunkTokens) || 1000));
    const estimatedTokens = estimateTokens(protocolText);

    console.log(`[Chunking] Protocol size: ${protocolText.length} chars (~${estimatedTokens} tokens)`);
    console.log(`[Chunking] Max chunk size: ${safeMaxTokens} tokens (~${safeMaxTokens * 4} chars)`);

    // If small enough, return as single chunk
    if (estimatedTokens <= safeMaxTokens) {
      console.log(`[Chunking] Protocol fits in single chunk`);
      return [protocolText];
    }

    const maxChunkChars = safeMaxTokens * 4; // Rough conversion
    const chunks = [];

    // Try splitting by sections first (### headers)
    const sectionPattern = /(?=^#{1,3}\s)/gm;
    const sections = protocolText.split(sectionPattern).filter(s => s.trim());

    let currentChunk = '';

    for (const section of sections) {
      const sectionTokens = estimateTokens(section);
      const currentTokens = estimateTokens(currentChunk);

      // If adding this section keeps us under limit, add it
      if (currentTokens + sectionTokens <= safeMaxTokens) {
        currentChunk += section;
      } else {
        // Save current chunk if not empty
        if (currentChunk.trim()) {
          chunks.push(currentChunk.trim());
          console.log(`[Chunking] Created chunk ${chunks.length}: ${estimateTokens(currentChunk)} tokens`);
        }

        // If this section is too large, need to split it further
        if (sectionTokens > safeMaxTokens) {
          const subChunks = splitByParagraphs(section, safeMaxTokens);
          chunks.push(...subChunks);
          currentChunk = '';
        } else {
          currentChunk = section;
        }
      }
    }

    // Add remaining chunk
    if (currentChunk.trim()) {
      chunks.push(currentChunk.trim());
      console.log(`[Chunking] Created chunk ${chunks.length}: ${estimateTokens(currentChunk)} tokens`);
    }

    console.log(`[Chunking] Total chunks created: ${chunks.length}`);
    return chunks;
  }

  /**
   * Split text by paragraphs when section is too large
   * @param {string} text - Text to split
   * @param {number} maxChunkTokens - Maximum tokens per chunk
   * @returns {Array<string>} - Array of chunks
   */
  function splitByParagraphs(text, maxChunkTokens) {
    const safeMaxTokens = Math.max(100, Math.floor(Number(maxChunkTokens) || 1000));
    const paragraphs = text.split(/\n\n+/).filter(p => p.trim());
    const chunks = [];
    let currentChunk = '';

    for (const para of paragraphs) {
      const paraTokens = estimateTokens(para);
      const currentTokens = estimateTokens(currentChunk);

      if (currentTokens + paraTokens <= safeMaxTokens) {
        currentChunk += (currentChunk ? '\n\n' : '') + para;
      } else {
        if (currentChunk.trim()) {
          chunks.push(currentChunk.trim());
        }

        // If single paragraph is too large, split by sentences
        if (paraTokens > safeMaxTokens) {
          const subChunks = splitBySentences(para, safeMaxTokens);
          chunks.push(...subChunks);
          currentChunk = '';
        } else {
          currentChunk = para;
        }
      }
    }

    if (currentChunk.trim()) {
      chunks.push(currentChunk.trim());
    }

    return chunks;
  }

  /**
   * Split text by sentences when paragraph is too large (last resort)
   * @param {string} text - Text to split
   * @param {number} maxChunkTokens - Maximum tokens per chunk
   * @returns {Array<string>} - Array of chunks
   */
  function splitBySentences(text, maxChunkTokens) {
    const safeMaxTokens = Math.max(100, Math.floor(Number(maxChunkTokens) || 1000));
    const maxChunkChars = safeMaxTokens * 4;
    // Only split on sentence punctuation followed by whitespace/end; second branch keeps standalone
    // punctuation after a break (e.g. "Done. ! Next") so zero characters are ever dropped.
    const sentences = text.match(/(?:[^.!?]|[.!?](?!\s|$))+[.!?]*(?:\s+|$)|[.!?]+(?:\s+|$)/g) || [text];
    const chunks = [];
    let currentChunk = '';

    for (const sentence of sentences) {
      const sentTokens = estimateTokens(sentence);
      const currentTokens = estimateTokens(currentChunk);

      if (currentTokens + sentTokens <= safeMaxTokens) {
        currentChunk += sentence;
      } else {
        if (currentChunk.trim()) {
          chunks.push(currentChunk.trim());
        }

        // If single sentence is still too large, force split by chars (strictly positive stride)
        if (sentTokens > safeMaxTokens) {
          let offset = 0;
          while (offset + maxChunkChars < sentence.length) {
            const slice = sentence.slice(offset, offset + maxChunkChars).trim();
            if (slice) chunks.push(slice);
            offset += maxChunkChars;
          }
          const remaining = sentence.slice(offset);
          currentChunk = remaining.trim() ? remaining : '';
        } else {
          currentChunk = sentence;
        }
      }
    }

    if (currentChunk.trim()) {
      chunks.push(currentChunk.trim());
    }

    return chunks;
  }

  /**
   * Merge multiple chunk results into a single protocol structure
   * @param {Array<Object>} chunkResults - Array of parsed results from each chunk
   * @returns {Object} - Merged protocol structure
   */
  function mergeChunkResults(chunkResults) {
    try {
      console.log(`[Merging] Merging ${chunkResults.length} chunk result(s)`);

      const merged = {
        samples: [],
        protocols: []
      };

      const sampleMap = new Map(); // Track samples by name to merge duplicates
      const protocolMap = new Map(); // Track protocols by name to merge duplicates
      const mergedAssayMetadata = { measurementType: null, technologyType: null };

      const mergeNamedItems = (existingList, incomingList) => {
        const byName = new Map((existingList || []).map(item => [item.name, item]));
        for (const item of (incomingList || [])) {
          if (item && !byName.has(item.name)) {
            byName.set(item.name, item);
          }
        }
        return Array.from(byName.values());
      };

      for (const result of chunkResults) {
        if (!result) continue;

        if (result.assayMetadata && typeof result.assayMetadata === 'object') {
          const am = result.assayMetadata;
          if (!mergedAssayMetadata.measurementType && am.measurementType?.name && String(am.measurementType.name).trim()) {
            mergedAssayMetadata.measurementType = { ...am.measurementType };
          }
          if (!mergedAssayMetadata.technologyType && am.technologyType?.name && String(am.technologyType.name).trim()) {
            mergedAssayMetadata.technologyType = { ...am.technologyType };
          }
        }

        // Merge samples
        if (result.samples) {
          try {
            for (const sample of result.samples) {
              const key = sample.name || 'Sample';
              if (!sampleMap.has(key)) {
                sampleMap.set(key, {
                  name: sample.name || 'Sample',
                  organism: sample.organism || '',
                  characteristics: sample.characteristics || []
                });
              }
            }
          } catch (sampleError) {
            console.error('[Merging] Error merging samples:', sampleError);
            // Continue with other results
          }
        }

        // Merge protocols
        if (result.protocols) {
          try {
            for (const protocol of result.protocols) {
              const key = protocol.name || 'Main Protocol';

              if (protocolMap.has(key)) {
                // Merge with existing protocol
                const existing = protocolMap.get(key);

                // Merge inputs (unique)
                const inputSet = new Set([...(existing.inputs || []), ...(protocol.inputs || [])]);
                existing.inputs = Array.from(inputSet);

                // Merge parameters and factors (by name)
                existing.parameters = mergeNamedItems(existing.parameters, protocol.parameters);
                existing.factors = mergeNamedItems(existing.factors, protocol.factors);

                // Merge outputs (unique)
                const outputSet = new Set([...(existing.outputs || []), ...(protocol.outputs || [])]);
                existing.outputs = Array.from(outputSet);

                if (Array.isArray(protocol.dataFiles)) {
                  existing.dataFiles = Array.isArray(existing.dataFiles)
                    ? existing.dataFiles.concat(protocol.dataFiles)
                    : [...protocol.dataFiles];
                }

                // Combine descriptions
                if (protocol.description && !existing.description.includes(protocol.description)) {
                  existing.description += ' ' + protocol.description;
                }
              } else {
                // Add new protocol
                const entry = {
                  name: protocol.name || 'Main Protocol',
                  description: protocol.description || '',
                  inputs: protocol.inputs || [],
                  parameters: protocol.parameters || [],
                  factors: protocol.factors || [],
                  outputs: protocol.outputs || []
                };
                if (Array.isArray(protocol.dataFiles)) {
                  entry.dataFiles = [...protocol.dataFiles];
                }
                protocolMap.set(key, entry);
              }
            }
          } catch (protocolError) {
            console.error('[Merging] Error merging protocols:', protocolError);
            // Continue with other results
          }
        }
      }

      merged.samples = Array.from(sampleMap.values());
      merged.protocols = Array.from(protocolMap.values());
      if (mergedAssayMetadata.measurementType || mergedAssayMetadata.technologyType) {
        merged.assayMetadata = {};
        if (mergedAssayMetadata.measurementType) merged.assayMetadata.measurementType = mergedAssayMetadata.measurementType;
        if (mergedAssayMetadata.technologyType) merged.assayMetadata.technologyType = mergedAssayMetadata.technologyType;
      }

      console.log(`[Merging] Merged into ${merged.samples.length} sample(s) and ${merged.protocols.length} protocol(s)`);
      return merged;
    } catch (error) {
      console.error('[Merging] Critical error in mergeChunkResults:', error);
      // Return minimal fallback structure
      return {
        samples: [],
        protocols: []
      };
    }
  }

  // Model fallback event state & listeners (for UI visibility)
  let lastModelFallback = null;
  const modelFallbackListeners = new Set();

  function emitModelFallback({ fromModel, toModel, provider, reason, status = null, message = '' }) {
    const detail = {
      fromModel: String(fromModel || ''),
      toModel: String(toModel || ''),
      provider: String(provider || getSelectedProvider()),
      reason: String(reason || 'fallback'),
      status: status !== undefined ? status : null,
      message: String(message || ''),
      timestamp: Date.now()
    };
    lastModelFallback = detail;
    try {
      const CustomEventCtor = (typeof window !== 'undefined' && typeof window.CustomEvent === 'function')
        ? window.CustomEvent
        : (typeof CustomEvent === 'function' ? CustomEvent : null);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && CustomEventCtor) {
        window.dispatchEvent(new CustomEventCtor('elab2arc:model-fallback', { detail }));
      }
    } catch (e) {
      console.warn('[Datamap LLM] Failed to dispatch elab2arc:model-fallback event:', e);
    }
    for (const cb of modelFallbackListeners) {
      try { cb(detail); } catch (_) {}
    }
    return detail;
  }

  function getLastModelFallback() {
    return lastModelFallback ? { ...lastModelFallback } : null;
  }

  function onModelFallback(cb) {
    if (typeof cb !== 'function') return () => {};
    modelFallbackListeners.add(cb);
    return () => modelFallbackListeners.delete(cb);
  }

  // Shared Community Daily Token Pool state & listeners (populated from
  // X-Community-Pool-* response headers, SSE `: community-pool {...}` comments,
  // and GET https://h.dataplan.top/v1/quota).
  let lastCommunityQuota = null;
  let lastCommunityQuotaFetchAt = 0;
  let communityQuotaFailureCount = 0;
  let pendingCommunityQuotaFetch = null;
  const communityQuotaListeners = new Set();

  function toFiniteNumber(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return NaN;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }

  function currentUtcDateString() {
    try {
      return new Date().toISOString().slice(0, 10);
    } catch (_) {
      return '';
    }
  }

  function computeEffectiveResetSeconds(q) {
    if (!q) return 0;
    if (q.resetAt) {
      const targetMs = Date.parse(q.resetAt);
      if (Number.isFinite(targetMs)) {
        return Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
      }
    }
    if (Number.isFinite(q.resetInSeconds) && q.resetInSeconds > 0) {
      const elapsed = q.updatedAt ? Math.max(0, Math.floor((Date.now() - q.updatedAt) / 1000)) : 0;
      return Math.max(0, q.resetInSeconds - elapsed);
    }
    return 0;
  }

  function isQuotaStaleOrExpired(q) {
    if (!q) return true;
    const today = currentUtcDateString();
    if (q.dateUtc && today && q.dateUtc < today) return true;
    if (q.resetAt) {
      const targetMs = Date.parse(q.resetAt);
      if (Number.isFinite(targetMs) && Date.now() >= targetMs) return true;
    }
    return false;
  }

  function formatResetCountdown(seconds) {
    const secs = Math.max(0, Number(seconds) || 0);
    const hours = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
    if (hours > 0) return `${hours}h`;
    return `${Math.max(1, mins)}m`;
  }

  function formatCompactTokens(n) {
    const val = Math.max(0, Number(n) || 0);
    if (val >= 999_500) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (val >= 1_000) return `${Math.round(val / 1_000)}K`;
    return String(Math.round(val));
  }

  function normalizeCommunityQuota(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const limitTokens = toFiniteNumber(raw.limit_tokens ?? raw.limitTokens);
    if (!Number.isFinite(limitTokens) || limitTokens <= 0) return null;

    const usedRaw = toFiniteNumber(raw.used_tokens ?? raw.usedTokens);
    const remRaw = toFiniteNumber(raw.remaining_tokens ?? raw.remainingTokens);
    const pctRaw = toFiniteNumber(raw.percent_remaining ?? raw.percentRemaining);
    const rawStatus = String(raw.status || '').toLowerCase();
    const hasValidStatus = rawStatus === 'ok' || rawStatus === 'low' || rawStatus === 'exhausted';

    // Require at least one real usage/remaining signal (prevents missing/null headers from
    // turning into 0 and falsely triggering "exhausted"!)
    if (!Number.isFinite(usedRaw) && !Number.isFinite(remRaw) && !Number.isFinite(pctRaw) && !hasValidStatus) {
      return null;
    }

    let safeUsed;
    let safeRem;
    if (Number.isFinite(usedRaw) && Number.isFinite(remRaw)) {
      safeUsed = Math.max(0, usedRaw);
      safeRem = Math.max(0, remRaw);
    } else if (Number.isFinite(remRaw)) {
      safeRem = Math.max(0, remRaw);
      safeUsed = Math.max(0, limitTokens - safeRem);
    } else if (Number.isFinite(usedRaw)) {
      safeUsed = Math.max(0, usedRaw);
      safeRem = Math.max(0, limitTokens - safeUsed);
    } else if (Number.isFinite(pctRaw)) {
      const clampedPct = Math.max(0, Math.min(100, pctRaw));
      safeRem = Math.round((clampedPct / 100) * limitTokens);
      safeUsed = Math.max(0, limitTokens - safeRem);
    } else {
      // Only explicit status present
      safeRem = rawStatus === 'exhausted' ? 0 : limitTokens;
      safeUsed = Math.max(0, limitTokens - safeRem);
    }

    const percentRemaining = Number.isFinite(pctRaw)
      ? Math.max(0, Math.min(100, Math.round(pctRaw * 10) / 10))
      : Math.max(0, Math.min(100, Math.round((safeRem / limitTokens) * 1000) / 10));

    const resetAt = String(raw.reset_at ?? raw.resetAt ?? '');
    const resetInRaw = toFiniteNumber(raw.reset_in_seconds ?? raw.resetInSeconds);
    const resetInSeconds = Number.isFinite(resetInRaw) ? Math.max(0, resetInRaw) : 0;

    // Derive status consistently from actual numbers (or explicit exhausted)
    const status = (safeRem <= 0 || rawStatus === 'exhausted')
      ? 'exhausted'
      : (percentRemaining < 20 || rawStatus === 'low' ? 'low' : 'ok');

    const reqTokRaw = toFiniteNumber(raw.request_tokens ?? raw.requestTokens);
    const requestTokens = Number.isFinite(reqTokRaw) ? Math.max(0, reqTokRaw) : null;

    const ipLimitRaw = toFiniteNumber(raw.ip_limit_tokens ?? raw.ipLimitTokens ?? raw.dailyIpTokenLimit);
    const ipLimitTokens = (Number.isFinite(ipLimitRaw) && ipLimitRaw > 0)
      ? ipLimitRaw
      : COMMUNITY_QUOTA_DEFAULTS.dailyIpTokenLimit;

    return {
      pool: String(raw.pool || 'community-daily'),
      dateUtc: String(raw.date_utc ?? raw.dateUtc ?? (resetAt ? '' : currentUtcDateString())),
      limitTokens,
      ipLimitTokens,
      usedTokens: safeUsed,
      remainingTokens: safeRem,
      percentRemaining,
      status,
      resetAt,
      resetInSeconds,
      requestTokens,
      updatedAt: Number.isFinite(toFiniteNumber(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now()
    };
  }

  function emitCommunityQuota(rawQuota) {
    const detail = normalizeCommunityQuota(rawQuota);
    if (!detail) return null;

    // Monotonicity guard: within the same UTC day, ignore out-of-order older snapshots
    // (e.g., a slow GET /v1/quota resolving after a fresher SSE trailer already landed).
    if (lastCommunityQuota && !isQuotaStaleOrExpired(lastCommunityQuota)) {
      const sameDay = !detail.dateUtc || !lastCommunityQuota.dateUtc || detail.dateUtc === lastCommunityQuota.dateUtc;
      if (sameDay && detail.usedTokens < lastCommunityQuota.usedTokens && detail.limitTokens === lastCommunityQuota.limitTokens) {
        return getCommunityQuota();
      }
    }

    lastCommunityQuota = detail;
    try {
      const CustomEventCtor = (typeof window !== 'undefined' && typeof window.CustomEvent === 'function')
        ? window.CustomEvent
        : (typeof CustomEvent === 'function' ? CustomEvent : null);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && CustomEventCtor) {
        window.dispatchEvent(new CustomEventCtor('elab2arc:community-quota', { detail }));
      }
    } catch (_) {}
    for (const cb of communityQuotaListeners) {
      try { cb(detail); } catch (_) {}
    }
    return detail;
  }

  function parseCommunityQuotaHeaders(headers) {
    if (!headers || typeof headers.get !== 'function') return null;
    const limit = headers.get('x-community-pool-limit');
    if (limit == null || limit === '') return null;
    return normalizeCommunityQuota({
      limit_tokens: limit,
      ip_limit_tokens: headers.get('x-community-ip-limit'),
      used_tokens: headers.get('x-community-pool-used'),
      remaining_tokens: headers.get('x-community-pool-remaining'),
      percent_remaining: headers.get('x-community-pool-percent'),
      reset_at: headers.get('x-community-pool-reset') || '',
      reset_in_seconds: headers.get('x-community-pool-reset-seconds'),
      status: headers.get('x-community-pool-status') || ''
    });
  }

  function isCommunityProvider(provider = getSelectedProvider()) {
    return provider === 'dataplan';
  }

  function updateCommunityQuotaFromResponse(response, provider = getSelectedProvider()) {
    if (!isCommunityProvider(provider)) return null;
    try {
      const parsed = parseCommunityQuotaHeaders(response?.headers);
      if (parsed) return emitCommunityQuota(parsed);
    } catch (_) {}
    return null;
  }

  function parseCommunityQuotaSseComment(line, provider = getSelectedProvider()) {
    if (!isCommunityProvider(provider)) return null;
    if (typeof line !== 'string') return null;
    const match = line.match(/^:\s*community-pool\s+(\{.*\})\s*$/);
    if (!match) return null;
    try {
      return emitCommunityQuota(JSON.parse(match[1]));
    } catch (_) {
      return null;
    }
  }

  function getCommunityQuota() {
    if (!lastCommunityQuota || isQuotaStaleOrExpired(lastCommunityQuota)) return null;
    return { ...lastCommunityQuota };
  }

  function onCommunityQuota(cb) {
    if (typeof cb !== 'function') return () => {};
    communityQuotaListeners.add(cb);
    return () => communityQuotaListeners.delete(cb);
  }

  async function fetchCommunityQuota({ force = false } = {}) {
    const provider = getSelectedProvider();
    if (!isCommunityProvider(provider)) return null;
    const now = Date.now();
    // Exponential backoff on repeated failures (30s -> 60s -> 120s) even when lastCommunityQuota is null
    const minIntervalMs = communityQuotaFailureCount > 0
      ? Math.min(120000, 30000 * Math.pow(2, communityQuotaFailureCount - 1))
      : 30000;
    if (!force && lastCommunityQuotaFetchAt > 0 && (now - lastCommunityQuotaFetchAt) < minIntervalMs) {
      return getCommunityQuota();
    }
    // Keep offline/loopback Playwright tests pure (no unexpected external traffic on http://127.0.0.1)
    if (!force && typeof window !== 'undefined' && window.location && window.location.protocol !== 'https:') {
      return getCommunityQuota();
    }
    if (pendingCommunityQuotaFetch) return pendingCommunityQuotaFetch;
    if (typeof fetch !== 'function') return getCommunityQuota();

    const providerCfg = API_PROVIDERS[provider] || API_PROVIDERS.dataplan;
    const quotaUrl = providerCfg.quotaEndpoint || API_PROVIDERS.dataplan.quotaEndpoint;
    lastCommunityQuotaFetchAt = now;

    const p = (async () => {
      try {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? bgSetTimeout(() => controller.abort(), 5000) : null;
        try {
          const resp = await fetch(quotaUrl, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            signal: controller ? controller.signal : undefined
          });
          if (resp.ok) {
            const json = await resp.json().catch(() => null);
            const emitted = emitCommunityQuota(json) || updateCommunityQuotaFromResponse(resp, provider);
            if (emitted) {
              communityQuotaFailureCount = 0;
              return emitted;
            }
          } else {
            const fromHeaders = updateCommunityQuotaFromResponse(resp, provider);
            if (fromHeaders) {
              communityQuotaFailureCount = 0;
              return fromHeaders;
            }
          }
          communityQuotaFailureCount = Math.min(communityQuotaFailureCount + 1, 4);
          return getCommunityQuota();
        } finally {
          if (timer !== null) bgClearTimeout(timer);
        }
      } catch (_) {
        communityQuotaFailureCount = Math.min(communityQuotaFailureCount + 1, 4);
        return getCommunityQuota();
      }
    })();

    pendingCommunityQuotaFetch = p;
    p.finally(() => {
      if (pendingCommunityQuotaFetch === p) pendingCommunityQuotaFetch = null;
    });
    return p;
  }

  function formatCommunityQuotaSummary(quota = lastCommunityQuota) {
    const q = normalizeCommunityQuota(quota);
    if (!q || isQuotaStaleOrExpired(q)) return null;
    const remStr = formatCompactTokens(q.remainingTokens);
    const limStr = formatCompactTokens(q.limitTokens);
    const ipLimStr = formatCompactTokens(q.ipLimitTokens || COMMUNITY_QUOTA_DEFAULTS.dailyIpTokenLimit);
    const secsLeft = computeEffectiveResetSeconds(q);
    const hasCountdown = secsLeft > 0;
    const resetWait = hasCountdown ? formatResetCountdown(secsLeft) : '';
    const resetPhrase = hasCountdown ? `in ${resetWait} (${COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc})` : `at the next ${COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc} reset`;

    if (q.status === 'exhausted' || q.remainingTokens <= 0) {
      return {
        status: 'exhausted',
        badgeText: hasCountdown
          ? `Daily shared pool used up · resets in ${resetWait} (${COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc})`
          : `Daily shared pool used up · resets at ${COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc}`,
        noticeText: `Today's shared DataPLANT community token pool (${limStr}/day total; ${ipLimStr}/day per IP) is exhausted. Please wait until it resets ${resetPhrase}, or switch to your own API key or local LLM in AI settings.`,
        tooltip: `Shared daily pool: 0 / ${limStr} tokens remaining (${ipLimStr}/day single-IP limit). ${COMMUNITY_QUOTA_DEFAULTS.modelSelectionNote} Resets at ${q.resetAt || COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc}.`
      };
    }
    if (q.status === 'low') {
      return {
        status: 'low',
        badgeText: `Shared pool low: ${q.percentRemaining}% left (${remStr}/${limStr})`,
        noticeText: `Shared community daily pool is running low (${remStr} of ${limStr} tokens left today; ${ipLimStr}/day per IP; resets ${resetPhrase}).`,
        tooltip: `Shared daily pool: ${remStr} / ${limStr} tokens remaining (${q.percentRemaining}%; ${ipLimStr}/day single-IP limit). ${COMMUNITY_QUOTA_DEFAULTS.modelSelectionNote} Resets at ${q.resetAt || COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc}.`
      };
    }
    return {
      status: 'ok',
      badgeText: `Shared pool ${q.percentRemaining}% left (${remStr}/${limStr} today)`,
      noticeText: `Shared daily community pool: ${remStr} of ${limStr} tokens left today (${ipLimStr}/day per IP; resets ${resetPhrase}).`,
      tooltip: `Shared daily pool: ${remStr} / ${limStr} tokens remaining (${q.percentRemaining}%; ${ipLimStr}/day single-IP limit). ${COMMUNITY_QUOTA_DEFAULTS.modelSelectionNote} Resets at ${q.resetAt || COMMUNITY_QUOTA_DEFAULTS.resetScheduleUtc}.`
    };
  }

  /**
   * Helper: Retry a fetch request with exponential backoff and model fallback
   * Handles 429 (rate limit) by switching models, 503 (service unavailable), and network errors
   * @param {Function} fetchFn - Async function that takes (model) and returns a fetch response
   * @param {string} initialModel - Initial model to try
   * @param {number} maxRetries - Maximum number of retries (default: 3)
   * @param {number} initialDelay - Initial delay in ms (default: 1000)
   * @returns {Promise<{response: Response, model: string}>} - Fetch response and model used
   */
  async function retryWithBackoff(fetchFn, initialModel, maxRetries = 3, initialDelay = 1000) {
    let lastError;
    let lastResponse;
    let currentModel = initialModel;
    const provider = getSelectedProvider();
    // Filter out the initial model from fallback list to avoid retrying with same model
    const allFallbacks = getFallbackModels();
    const fallbackModels = allFallbacks.filter(model => model !== initialModel);
    let fallbackIndex = 0;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await fetchFn(currentModel);
        lastResponse = response;
        updateCommunityQuotaFromResponse(response, provider);

        // If successful, return immediately with the model used
        if (response.ok) {
          return { response, model: currentModel };
        }

        // 429 Rate Limit - check shared community daily pool or IP daily quota exhaustion first
        if (response.status === 429) {
          let errorData;
          try {
            errorData = await response.clone().json();
            console.warn(`[Datamap LLM] Rate limit (429) on model: ${currentModel}`);
            if (errorData.error?.message) {
              console.warn(`[Datamap LLM] Error message: ${errorData.error.message}`);
            }
          } catch (e) {
            // Ignore JSON parse errors
          }

          const errCode = errorData?.error?.code || errorData?.error?.type || '';
          const isPoolExhausted =
            isCommunityProvider(provider) && (
              errCode === 'community_pool_exhausted' ||
              String(response.headers?.get?.('x-community-pool-status') || '').toLowerCase() === 'exhausted'
            );
          const isIpDailyExhausted = isCommunityProvider(provider) && errCode === 'ip_daily_quota_exceeded';

          if (isPoolExhausted) {
            if (errorData?.error) {
              const lim = toFiniteNumber(errorData.error.limit_tokens) || lastCommunityQuota?.limitTokens || COMMUNITY_QUOTA_DEFAULTS.dailyCommunityTokenLimit;
              emitCommunityQuota({
                limit_tokens: lim,
                ip_limit_tokens: toFiniteNumber(errorData.error.ip_limit_tokens) || lastCommunityQuota?.ipLimitTokens || COMMUNITY_QUOTA_DEFAULTS.dailyIpTokenLimit,
                used_tokens: lim,
                remaining_tokens: 0,
                percent_remaining: 0,
                status: 'exhausted',
                reset_at: errorData.error.reset_at || lastCommunityQuota?.resetAt || '',
                reset_in_seconds: toFiniteNumber(errorData.error.reset_in_seconds) || 0
              });
            }
            // All models on the community server share this daily pool — stop retrying immediately.
            return { response, model: currentModel };
          }
          if (isIpDailyExhausted) {
            // Per-IP daily fair-use share reached across all community models — stop retrying immediately.
            return { response, model: currentModel };
          }

          if (attempt < maxRetries) {
            // Switch to next fallback model if available
            if (fallbackIndex < fallbackModels.length) {
              const prevModel = currentModel;
              currentModel = fallbackModels[fallbackIndex];
              fallbackIndex++;
              console.warn(`[Datamap LLM] Switching to fallback model: ${currentModel}`);
              emitModelFallback({
                fromModel: prevModel,
                toModel: currentModel,
                provider,
                reason: 'rate_limit_429',
                status: 429,
                message: errorData?.error?.message || 'Rate limit (429)'
              });
              continue; // Retry immediately with new model
            } else {
              // No more fallback models, use delay
              const delay = 5000;
              console.warn(`[Datamap LLM] No more fallback models, retrying with delay ${delay/1000}s (attempt ${attempt + 1}/${maxRetries})...`);
              await bgSleep(delay);
              continue;
            }
          }
          return { response, model: currentModel };
        }

        // Server error (5xx) - retry with exponential backoff, switching to fallback on repeated 5xx
        if (response.status >= 500 && attempt < maxRetries) {
          if (attempt >= 1 && fallbackIndex < fallbackModels.length) {
            const prevModel = currentModel;
            currentModel = fallbackModels[fallbackIndex];
            fallbackIndex++;
            console.warn(`[Datamap LLM] Repeated server error ${response.status} on ${prevModel}, switching to fallback model: ${currentModel}`);
            emitModelFallback({
              fromModel: prevModel,
              toModel: currentModel,
              provider,
              reason: 'server_error_5xx',
              status: response.status,
              message: `Server error HTTP ${response.status}`
            });
            continue;
          }
          const delay = initialDelay * Math.pow(2, attempt);
          console.warn(`[Datamap LLM] Server error ${response.status}, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})...`);
          await bgSleep(delay);
          continue;
        }

        // Other client errors (4xx except 429) - don't retry
        if (response.status >= 400 && response.status < 500) {
          return { response, model: currentModel };
        }

        return { response, model: currentModel };
      } catch (error) {
        lastError = error;
        if (error?.isUserAbort) {
          throw error;
        }
        if (attempt < maxRetries) {
          if (attempt >= 1 && fallbackIndex < fallbackModels.length) {
            const prevModel = currentModel;
            currentModel = fallbackModels[fallbackIndex];
            fallbackIndex++;
            const isTimeout = /timed? ?out/i.test(String(error?.message || ''));
            console.warn(`[Datamap LLM] Switching to fallback model ${currentModel} after error on ${prevModel}:`, error.message);
            emitModelFallback({
              fromModel: prevModel,
              toModel: currentModel,
              provider,
              reason: isTimeout ? 'stream_timeout' : 'network_error',
              status: null,
              message: String(error?.message || error)
            });
            continue;
          }
          const delay = initialDelay * Math.pow(2, attempt);
          console.warn(`[Datamap LLM] Network error, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})...`, error.message);
          await bgSleep(delay);
        }
      }
    }

    // Return the last response if we have one, otherwise throw error
    if (lastResponse) {
      return { response: lastResponse, model: currentModel };
    }
    throw lastError || new Error('Max retries exceeded');
  }

  /**
   * Strip inline reasoning/thinking blocks emitted inside `content` by local or reasoning models
   * when the server does not separate them into `reasoning_content`
   * (e.g., `<think>...</think>`, unclosed `<think>...`, `<thinking>...</thinking>`,
   * or Inkling `<|content_thinking|>...<|end_message|>`).
   * @param {string} raw
   * @returns {string}
   */
  function stripThinkingBlocks(raw) {
    let str = String(raw || '');
    // Inkling-2 / Harmony-style thinking blocks (closed and unclosed)
    str = str.replace(/(?:<\|message_model\|>)?<\|content_thinking\|>[\s\S]*?<\|end_message\|>/gi, '');
    const contentTextIdx = str.lastIndexOf('<|content_text|>');
    if (contentTextIdx !== -1) {
      str = str.slice(contentTextIdx + '<|content_text|>'.length);
    }
    str = str.replace(/(?:<\|message_model\|>)?<\|content_thinking\|>[\s\S]*$/gi, '');
    str = str.replace(/<\|(?:message_model|end_message|content_model_end_sampling)\|>/gi, '');
    // Standard closed <think>...</think>, <thinking>...</thinking>, <reasoning>...</reasoning> blocks
    str = str.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '');
    // Unclosed <think> / <thinking> / <reasoning> block (e.g. truncated at max_tokens)
    str = str.replace(/<(think|thinking|reasoning)>[\s\S]*$/gi, '');
    // Stray closing tags if opening tag was omitted
    str = str.replace(/<\/(?:think|thinking|reasoning)>/gi, '');
    return str.trim();
  }

  /**
   * Extract the first brace-balanced JSON object substring while respecting JSON strings.
   * Prevents trailing braces or concatenated second JSON objects from poisoning JSON.parse.
   * @param {string} raw
   * @returns {string|null}
   */
  function extractBalancedJsonObject(raw) {
    const str = String(raw || '');
    const start = str.indexOf('{');
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < str.length; i++) {
      const ch = str[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return str.slice(start, i + 1);
        }
      }
    }
    return null;
  }

  /**
   * Drop unmatched closing brackets/braces outside JSON strings and stop when
   * the root object closes (handles stray `]` before `}` and `}{` concatenation).
   * @param {string} raw
   * @returns {string}
   */
  function balanceJsonDelimiters(raw) {
    const str = String(raw || '');
    const start = str.indexOf('{');
    if (start === -1) return '';
    const out = [];
    const stack = [];
    let openBraces = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < str.length; i++) {
      const ch = str[i];
      if (inString) {
        out.push(ch);
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        out.push(ch);
      } else if (ch === '{' || ch === '[') {
        stack.push(ch);
        if (ch === '{') openBraces++;
        out.push(ch);
      } else if (ch === ']') {
        if (stack[stack.length - 1] === '[') {
          stack.pop();
          out.push(ch);
        }
      } else if (ch === '}') {
        while (stack.length > 0 && stack[stack.length - 1] === '[' && openBraces > 0) {
          stack.pop();
          out.push(']');
        }
        if (stack[stack.length - 1] === '{') {
          stack.pop();
          openBraces--;
          out.push('}');
          if (stack.length === 0) break;
        }
      } else {
        out.push(ch);
      }
    }
    return out.join('');
  }

  /**
   * Recover a truncated JSON object (e.g. from finish_reason === 'length' or stream timeout)
   * by closing unclosed strings and open `{`/`[` delimiters, trimming dangling commas/colons/keys,
   * and backtracking to the last safe delimiter boundary if needed.
   * @param {string} raw
   * @returns {string|null} - Valid JSON string or null if unrecoverable
   */
  function recoverTruncatedJson(raw) {
    const cleaned = stripThinkingBlocks(raw)
      .replace(/^```(?:json)?\s*\n?/i, '')
      .replace(/\n?```\s*$/i, '')
      .trim();
    const start = cleaned.indexOf('{');
    if (start === -1) return null;
    const base = cleaned.slice(start);

    const tryCloseFragment = (fragment) => {
      const stack = [];
      let inString = false;
      let escaped = false;
      for (let i = 0; i < fragment.length; i++) {
        const ch = fragment[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{' || ch === '[') stack.push(ch);
        else if (ch === '}' && stack[stack.length - 1] === '{') stack.pop();
        else if (ch === ']' && stack[stack.length - 1] === '[') stack.pop();
      }
      let s = fragment;
      if (inString) {
        if (escaped) s = s.slice(0, -1);
        s += '"';
      }
      // Trim trailing whitespace, dangling commas, or dangling colons
      s = s.replace(/[\s,]+$/, '');
      if (s.endsWith(':')) {
        // Drop incomplete "key": at tail
        s = s.replace(/,?\s*"(?:\\.|[^"\\])*"\s*:\s*$/, '');
      }
      // If inside an object and the tail is a lone string key without a colon (e.g. `,"foo"`), drop it
      if (stack[stack.length - 1] === '{') {
        s = s.replace(/(?:,\s*|\{\s*)"(?:\\.|[^"\\])*"\s*$/, (m) => (m.trimStart().startsWith('{') ? '{' : ''));
      }
      s = s.replace(/[\s,]+$/, '');

      // Recompute stack on the trimmed fragment so closing delimiters match accurately
      const closeStack = [];
      inString = false;
      escaped = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{' || ch === '[') closeStack.push(ch);
        else if (ch === '}' && closeStack[closeStack.length - 1] === '{') closeStack.pop();
        else if (ch === ']' && closeStack[closeStack.length - 1] === '[') closeStack.pop();
      }
      if (inString) {
        if (escaped) s = s.slice(0, -1);
        s += '"';
      }
      s = s.replace(/,(\s*[}\]])/g, '$1');
      let suffix = '';
      for (let i = closeStack.length - 1; i >= 0; i--) {
        suffix += closeStack[i] === '{' ? '}' : ']';
      }
      const candidate = s + suffix;
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return candidate;
        }
      } catch (_) {}
      return null;
    };

    // First try closing the full fragment directly
    const direct = tryCloseFragment(base);
    if (direct) return direct;

    // Collect safe cut points (commas / closing braces / brackets outside strings) and backtrack
    const cutPoints = [];
    let inString = false;
    let escaped = false;
    for (let i = 0; i < base.length; i++) {
      const ch = base[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === ',' || ch === '}' || ch === ']') {
        cutPoints.push(ch === ',' ? i : i + 1);
      }
    }

    const maxAttempts = Math.min(cutPoints.length, 24);
    for (let k = 0; k < maxAttempts; k++) {
      const cutIdx = cutPoints[cutPoints.length - 1 - k];
      if (cutIdx <= 1) break;
      const recovered = tryCloseFragment(base.slice(0, cutIdx));
      if (recovered) return recovered;
    }
    return null;
  }

  /**
   * String-aware repair for common single-line LLM JSON corruption patterns
   * (e.g. MiniMax-M3.1-Flash dropping `{"` between array objects `},name":"...`
   * or omitting commas between adjacent JSON values/keys on a single minified line).
   * Never mutates characters inside quoted string literals.
   * @param {string} raw
   * @returns {string}
   */
  function repairMalformedJsonOutsideStrings(raw) {
    const str = String(raw || '');
    const out = [];
    let inString = false;
    let escaped = false;
    let i = 0;
    // Track last two non-whitespace token indices in O(1) — zero backward scans, zero splice() shifts
    let lastNonWsIdx = -1;
    let prevNonWsIdx = -1;
    const LIT_RE = /(?:true|false|null)(?=$|[\s,}\]])/y;
    const KEY_RE = /([A-Za-z_][A-Za-z0-9_-]*)"\s*:/y;
    const isWsChar = (c) => c === ' ' || c === '\n' || c === '\r' || c === '\t';

    const pushToken = (tok, isWs) => {
      const idx = out.length;
      out.push(tok);
      if (!isWs) {
        prevNonWsIdx = lastNonWsIdx;
        lastNonWsIdx = idx;
      }
    };

    while (i < str.length) {
      const ch = str[i];
      if (inString) {
        // Inside strings, advance normally (closing quote becomes lastNonWsIdx)
        if (escaped) {
          out.push(ch);
          escaped = false;
        } else if (ch === '\\') {
          out.push(ch);
          escaped = true;
        } else if (ch === '"') {
          inString = false;
          pushToken(ch, false);
        } else {
          out.push(ch);
        }
        i++;
        continue;
      }

      if (ch === '"') {
        const prevTok = lastNonWsIdx >= 0 ? out[lastNonWsIdx] : '';
        const prevCh = prevTok ? prevTok[prevTok.length - 1] : '';
        const isPrevBoolOrNull = prevTok === 'true' || prevTok === 'false' || prevTok === 'null';
        if (prevCh === '"' || prevCh === '}' || prevCh === ']' || (prevCh >= '0' && prevCh <= '9') || isPrevBoolOrNull) {
          // O(1) comma insertion right after previous value token (no array splice shift!)
          out[lastNonWsIdx] = prevTok + ',';
        }
        inString = true;
        pushToken(ch, false);
        i++;
        continue;
      }

      // Detect dropped opening `{"` or `"` before a key name: e.g. `},name":"...` or `,unit":"...`
      const code = ch.charCodeAt(0);
      const isAlphaOrUnderscore = (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
      if (isAlphaOrUnderscore) {
        LIT_RE.lastIndex = i;
        const litMatch = LIT_RE.exec(str);
        if (litMatch) {
          pushToken(litMatch[0], false);
          i += litMatch[0].length;
          continue;
        }
        KEY_RE.lastIndex = i;
        const keyMatch = KEY_RE.exec(str);
        if (keyMatch) {
          const prevTok = lastNonWsIdx >= 0 ? out[lastNonWsIdx] : '';
          const prevCh = prevTok ? prevTok[prevTok.length - 1] : '';
          const prev2Tok = prevNonWsIdx >= 0 ? out[prevNonWsIdx] : '';
          const prev2Ch = prev2Tok ? prev2Tok[prev2Tok.length - 1] : '';

          if (prevCh === ',' && prev2Ch === '}') {
            // `},name":` -> `},{"name":` (dropped `{"` between array of objects)
            pushToken('{"' + keyMatch[1] + '":', false);
            i += keyMatch[0].length;
            continue;
          } else if (prevCh === '[') {
            // `[name":` -> `[{"name":`
            pushToken('{"' + keyMatch[1] + '":', false);
            i += keyMatch[0].length;
            continue;
          } else if (prevCh === '{' || prevCh === ',') {
            // `{name":` or `,unit":` -> missing opening quote on key
            pushToken('"' + keyMatch[1] + '":', false);
            i += keyMatch[0].length;
            continue;
          }
        }
      }

      pushToken(ch, isWsChar(ch));
      i++;
    }
    return out.join('');
  }

  /**
   * Attempt to repair malformed JSON strings
   * Handles common issues like missing commas, trailing commas, dropped `{"`, unescaped quotes, and truncation
   * @param {string} jsonString - Potentially malformed JSON string
   * @returns {string|null} - Repaired JSON string or null if repair failed
   */
  function repairJSON(jsonString) {
    try {
      let repaired = stripThinkingBlocks(jsonString);

      // Strip leading/trailing markdown code fences if present
      repaired = repaired.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();

      // Strip comment-only lines (e.g., // ...)
      repaired = repaired.replace(/^\s*\/\/.*$/gm, '');

      // Fix dropped `{"` / unquoted keys and single-line missing commas BEFORE delimiter balancing
      // (so a dropped `{` in `},name":` doesn't cause balanceJsonDelimiters to mis-close the root object!)
      repaired = repairMalformedJsonOutsideStrings(repaired);

      // Balance delimiters and stop after the first root object before comma fixes
      const balanced = balanceJsonDelimiters(repaired);
      if (balanced) {
        repaired = balanced;
      }

      // Fix 1: Remove trailing commas before closing brackets/braces
      repaired = repaired.replace(/,(\s*[}\]])/g, '$1');

      // Fix 2: Add missing commas between array elements (common LLM error)
      // Look for patterns like }\n{ or ]\n[ without comma
      repaired = repaired.replace(/\}(\s*)\{/g, '},$1{');
      repaired = repaired.replace(/\](\s*)\[/g, '],$1[');

      // Fix 3: Add missing commas between object properties (strings, arrays, scalars)
      repaired = repaired.replace(/"(\s*)\n(\s*)"/g, '",$1\n$2"');
      repaired = repaired.replace(/\](\s*\n\s*)"/g, '],$1"');
      repaired = repaired.replace(/(true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(\s*\n\s*)"/g, '$1,$2"');

      // Fix 5: Ensure proper structure for common patterns
      // Fix missing commas after closing braces in arrays
      repaired = repaired.replace(/\}(\s+)\]/g, '}\n]'); // Clean up spacing
      repaired = repaired.replace(/\}(\s+)(?=")/g, '},\n'); // Add comma before next property

      // Final trailing-comma sweep after delimiter balancing and comma insertions
      repaired = repaired.replace(/,(\s*[}\]])/g, '$1');

      console.log(`[JSON Repair] Applied repair patterns`);

      // Try to parse the repaired JSON
      JSON.parse(repaired);
      return repaired;
    } catch (error) {
      // Fall back to truncated JSON recovery (handles finish_reason === 'length' or mid-stream cutoff)
      const preFixed = repairMalformedJsonOutsideStrings(stripThinkingBlocks(jsonString));
      const truncatedRecovered = recoverTruncatedJson(preFixed) || recoverTruncatedJson(jsonString);
      if (truncatedRecovered) {
        console.log(`[JSON Repair] Recovered truncated JSON (length: ${truncatedRecovered.length})`);
        return truncatedRecovered;
      }
      console.error(`[JSON Repair] Repair attempt failed:`, error.message);
      return null;
    }
  }

  function tryParseJsonResponse(rawContent, chunkLabel = '') {
    const label = chunkLabel || '';
    const cleaned = stripThinkingBlocks(rawContent)
      .replace(/^```(?:json)?\s*\n?/i, '')
      .replace(/\n?```\s*$/i, '')
      .trim();
    const balancedObj = extractBalancedJsonObject(cleaned);
    const firstBrace = cleaned.indexOf('{');
    // When balancedObj is null (root `{` was never closed, e.g. truncated at max_tokens),
    // use the full tail from firstBrace instead of `/\{[\s\S]*\}/` which would prematurely
    // cut off at the last inner `}` and drop trailing protocols/parameters!
    const jsonString = balancedObj || (firstBrace !== -1 ? cleaned.slice(firstBrace) : null);
    if (!jsonString) {
      return { parsed: null, recovered: false, errorMessage: 'No JSON object found in response' };
    }
    const wasTruncatedCandidate = !balancedObj;
    console.log(`[Datamap LLM] Extracted JSON string (length: ${jsonString.length}):`, jsonString.length > 600 ? `${jsonString.slice(0, 600)}…` : jsonString);
    try {
      const parsed = JSON.parse(jsonString);
      console.log(`[Datamap LLM] Extracted data${label}:`, parsed);
      return { parsed, recovered: false, errorMessage: null };
    } catch (parseError) {
      console.error(`[Datamap LLM] JSON parse error${label}:`, parseError);
      console.error(`[Datamap LLM] Error position: ${parseError.message}`);
      console.log(`[Datamap LLM] Attempting to repair JSON...`);
      // Try repairing full `cleaned` first when `jsonString` was cut short by a dropped `{`
      const repairedJSON = repairJSON(jsonString) || (cleaned !== jsonString ? repairJSON(cleaned) : null);
      if (repairedJSON) {
        try {
          const parsed = JSON.parse(repairedJSON);
          console.log(`[Datamap LLM] ✓ Successfully repaired and parsed JSON`);
          console.log(`[Datamap LLM] Extracted data${label}:`, parsed);
          return { parsed, recovered: true, truncated: wasTruncatedCandidate, errorMessage: null };
        } catch (repairError) {
          console.error(`[Datamap LLM] ✗ Failed to parse repaired JSON:`, repairError);
          return { parsed: null, recovered: false, errorMessage: repairError.message || parseError.message };
        }
      }
      console.error(`[Datamap LLM] ✗ Could not repair JSON`);
      return { parsed: null, recovered: false, errorMessage: parseError.message };
    }
  }

  function salvageRepetitionDraft(content, chunkInfo, bestRecoveredDraft) {
    if (!content) return bestRecoveredDraft;
    const salvage = tryParseJsonResponse(content, chunkInfo);
    return (salvage.parsed && scoreDraftRichness(salvage.parsed) >= scoreDraftRichness(bestRecoveredDraft))
      ? salvage.parsed
      : bestRecoveredDraft;
  }

  function loadSavedCustomPrompt() {
    try {
      const savedPrompt = window.localStorage.getItem('customLLMPrompt');
      if (savedPrompt) {
        const parsed = JSON.parse(savedPrompt);
        console.log('[Datamap LLM] Using custom prompt from localStorage');
        return parsed;
      }
    } catch (_e) {
      console.warn('[Datamap LLM] Could not parse custom prompt, using default');
    }
    return null;
  }

  function buildDefaultOneShotPromptText({ chunk, chunks = [1], chunkInfo = '', contextInfo = '', metadata = {} }) {
    const promptTemplate = `You are a scientific data extraction assistant. Analyze this experimental protocol${chunks.length > 1 ? ' section' : ''} and extract structured information.
${contextInfo}
Protocol Text${chunkInfo}:
"""
${chunk}
"""

Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana) or empty string if not explicitly stated in the protocol — NEVER invent or assume an organism",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string for dimensionless/mixed values",
          "termSource": "Leave empty string — deterministic SwateDB/OLS4 grounding runs automatically afterward; never guess IDs from memory or attach to dates/lab names",
          "termAccession": "Leave empty string — deterministic SwateDB/OLS4 grounding runs automatically afterward; never guess IDs from memory or attach to dates/lab names"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified. If the value DIFFERS BETWEEN ROWS (e.g. an OD measured per sample), an array with ONE VALUE PER ROW, same length as inputs: ['0.27', '0.36', '0.33']. For mixed-unit columns across rows, put '<number> <unit>' in each row entry and leave unit empty: ['15 mg/mL', '10%', '200 nM']",
          "unit": "uniform measurement unit (e.g., °C, min, h, mM, µM, µL, mL, ng/µL, rpm, %, × g), or empty string for dimensionless values (OD600, pH, ratios) and mixed-unit columns"
        }
      ],
      "factors": [
        {
          "name": "experimentally varied factor (e.g., inhibitor concentration, carbon source, treatment dose)",
          "value": "single value or per-row array matching inputs.length (use '<number> <unit>' per row with empty unit if mixed units across rows)",
          "unit": "uniform measurement unit or empty string for dimensionless/mixed-unit columns"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["optional — OMIT when no concrete local filenames appear in the protocol; when present, length MUST match inputs/outputs (repeat shared filenames; never use wildcards '*.fastq' or external paths 'smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ],
  "assayMetadata": {
    "measurementType": { "name": "primary assay measurement type (e.g., cell viability, optical density, DNA sequencing) or empty string" },
    "technologyType": { "name": "primary technology/platform (e.g., plate spotting assay, fluorometry, Nanopore sequencing) or empty string" }
  }
}

CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **Units, dimensionless values & mixed-unit columns** - CRITICAL:
   - Keep numeric values in "value" and their uniform unit separately in "unit" (e.g., {"name": "Temperature", "value": "37", "unit": "°C"}).
   - Use "unit": "" for dimensionless quantities (OD600, pH, A260/280, ratios, fold changes, counts).
   - For columns with MIXED/HETEROGENEOUS units across rows (e.g. a stock/inhibitor table mixing mg/mL, %, nM, µM in one column), leave "unit": "" and write "<number> <unit>" in each row value (e.g. {"name": "Stock concentration", "value": ["15 mg/mL", "10%", "200 nM"], "unit": ""}) so each cell is unitized individually.
   - Omit redundant parameter "description" fields to keep JSON concise.
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to find at least 2-3 key parameters stated in the protocol (never invent a value)
6. **Per-row values** - CRITICAL when a value differs between the rows of one protocol:
   - Use an ARRAY for "value" with exactly one entry per row, in the same order as inputs/outputs
     (e.g. the OD, concentration, volume, time or date recorded for each sample, run or library)
   - Keep a single string when the value is the same for every row
   - Put measured values here, on the step where they were measured - NOT in sample characteristics
   - Example (3 cultures washed): inputs ["WT", "Mutant", "Biosensor"],
     {"name": "OD after washing", "value": ["0.27", "0.36", "0.33"], "unit": ""}
   - A table with N rows carries every per-row value the entry recorded as an N-entry array (each
     OD, volume, time) - do not drop readings because there are many rows.
7. **Experimental factors & assay metadata**: Put experimentally varied independent variables (treatment, dose, inhibitor/media grid, stress condition) in "factors" (empty array [] if none), and populate top-level "assayMetadata" (measurementType, technologyType) when clear from the protocol.

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - NEVER invent or assume an organism not explicitly stated in the protocol text (leave "organism": "" if unstated). Keep characteristics ATOMIC (Organism, Strain, Genotype, Plasmid, Tissue) — put measured process outputs in protocol parameters, not sample characteristics.
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")
2. **Record the experiment as it was performed, not only the method** - CRITICAL:
   - FIRST enumerate every run (each date/heading where the procedure was performed) x every culture
     in it: one samples entry per run x culture - NEVER one per strain (8 runs x 3 cultures = 24 samples, not 3).
   - All runs using the SAME procedure share ONE protocol per step (its rows = every run's cultures) -
     do not create one protocol per run; only an actually changed procedure is a separate protocol.
   - If the entry records the same procedure performed several times (runs, dates, batches, replicates),
     every physical sample of every run is its own sample with a unique name (e.g. add the run date or
     run ID: "2024-03-05_Sample_A", "Run2_Sample_A"), and each protocol has one row per sample per run.
   - The name prefix is the run's OWN date or label as written next to that run in the entry
     (its inoculation/start date) - NEVER the entry's creation date or title date.
   - Different versions of a procedure (e.g. a pilot run and a later modified protocol) are separate protocols.
   - Preparations described in the entry (media, reagents, dilution series) and side procedures (e.g. sending
     samples for sequencing) are protocols of their own, with the materials used as inputs.
3. **Never summarise values that differ**: do not write ranges ("20-25", "2-3 h") or "sometimes X" when the
   entry states the individual values - give each row its own value (parameter rule 6).
4. **Keep every recorded measurement** (e.g. each OD reading, volume, concentration, time, date) as written,
   on the row of the sample it was measured on. Never state a value the entry does not contain; use "" instead.
5. **Use the entry's own labels** for materials and parameters (do not rename or re-classify them).

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
   - A step's output name must DIFFER from its input name: append the step to the sample name
     (input "2024-03-05_Sample_A" -> output "2024-03-05_Sample_A_washed"), so the material
     keeps its identity but moves forward. Never copy the inputs array into outputs unchanged.
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file${metadata.protocolPath ? ` (${metadata.protocolPath})` : ''}
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]
7. **Gradients expand the rows** - CRITICAL: one row per sample x condition when every sample gets
   several conditions (e.g. each dilution of a treatment), repeating inputs; the condition is a
   per-row parameter. 2 cultures x 4 CCCP concentrations = 8 rows:
   inputs ["C1","C1","C1","C1","C2","C2","C2","C2"], outputs ["C1_100uM",...,"C2_0uM"],
   {"name": "CCCP concentration", "value": ["100","10","1","0","100","10","1","0"], "unit": "µM"}
8. **Order**: steps that prepare or verify the starting materials come FIRST - reagent/media
   preparation, and sequencing submission of the source strains/plasmids (that always comes first,
   before the culture/processing chain); then the experimental chain in execution order.

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - Prefer omitting the "dataFiles" field when no concrete files appear in the protocol (or use empty strings: ["", "", ""])

${chunks.length > 1 ? 'NOTE: This is part of a larger protocol, extract what you can from this section\n\n' : ''}EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C"}
- {"name": "FastQC version", "value": "0.11.9", "unit": ""}
- {"name": "Minimum read length", "value": "50", "unit": "bp"}
- {"name": "DNA concentration", "value": ["12.1", "15.4", "9.8"], "unit": "ng/µL"}
- {"name": "Stock concentration", "value": ["15 mg/mL", "5 mg/mL", "10%"], "unit": ""}
- {"name": "OD600", "value": ["0.27", "0.36", "0.33"], "unit": ""}

Note: Keep numeric values in "value" and their uniform unit separately in "unit" (e.g., "value": "37", "unit": "°C") so ISA-Tab generates proper Unitized cells. For mixed-unit columns across rows, leave "unit": "" and include each unit inline ("15 mg/mL", "10%", "200 nM").

**Good experimental factors and assayMetadata**:
- "factors": [{"name": "Inhibitor concentration", "value": ["150 µg", "200 nM", "0.1%"], "unit": ""}]
- "assayMetadata": {"measurementType": {"name": "cell viability"}, "technologyType": {"name": "plate spotting assay"}}

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date (leave termSource/termAccession empty for dates, lab names, strain codes, or any unverified term — never attach category IDs to literal values):
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "Organism", "value": "Escherichia coli", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:562"},
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "", "termAccession": ""}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "", "termAccession": ""},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`;
    return promptTemplate;
  }

  function splitDefaultOneShotPromptSections(fullTemplate) {
    const schemaIdx = fullTemplate.indexOf('Extract and return ONLY a JSON object');
    const rulesIdx = fullTemplate.indexOf('CRITICAL - PARAMETER EXTRACTION RULES:');
    const examplesIdx = fullTemplate.indexOf('EXAMPLES:');
    if (schemaIdx < 0 || rulesIdx <= schemaIdx || examplesIdx <= rulesIdx) {
      return { systemRole: '', jsonSchema: '', extractionRules: '', examples: '' };
    }
    return {
      systemRole: 'You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.',
      jsonSchema: fullTemplate.slice(schemaIdx, rulesIdx).trim(),
      extractionRules: fullTemplate.slice(rulesIdx, examplesIdx).trim(),
      examples: fullTemplate.slice(examplesIdx).trim()
    };
  }

  function buildOneShotPromptPayload({ chunk, chunks, chunkInfo, contextInfo, metadata, options }) {
    const chunkCount = Array.isArray(chunks) ? chunks.length : 1;
    if (options && options.rawPrompt) {
      return {
        promptTemplate: chunk,
        recordedPrompt: {
          source: 'oneshot_raw',
          systemRole: '',
          jsonSchema: '',
          extractionRules: '',
          examples: '',
          full: '<RAW_PROTOCOL_PROMPT>'
        }
      };
    }
    const customPrompt = loadSavedCustomPrompt();
    if (customPrompt) {
      const promptTemplate = `${customPrompt.systemRole}${chunkCount > 1 ? ' Analyze this experimental protocol section and extract structured information.' : ''}
${contextInfo}
Protocol Text${chunkInfo}:
"""
${chunk}
"""

${customPrompt.jsonSchema}

${customPrompt.extractionRules}

${chunkCount > 1 ? 'NOTE: This is part of a larger protocol, extract what you can from this section\n\n' : ''}${customPrompt.examples}`;
      const sections = {
        systemRole: String(customPrompt.systemRole || ''),
        jsonSchema: String(customPrompt.jsonSchema || ''),
        extractionRules: String(customPrompt.extractionRules || ''),
        examples: String(customPrompt.examples || '')
      };
      return {
        promptTemplate,
        recordedPrompt: {
          source: 'oneshot_custom',
          ...sections,
          full: [sections.systemRole, sections.jsonSchema, sections.extractionRules, sections.examples].filter(Boolean).join('\n\n')
        }
      };
    }
    const promptTemplate = buildDefaultOneShotPromptText({ chunk, chunks, chunkInfo, contextInfo, metadata });
    const canonicalFull = buildDefaultOneShotPromptText({
      chunk: '<PROTOCOL_TEXT>',
      chunks: [1],
      chunkInfo: '',
      contextInfo,
      metadata
    });
    const sections = splitDefaultOneShotPromptSections(canonicalFull);
    return {
      promptTemplate,
      recordedPrompt: {
        source: 'oneshot_default',
        ...sections,
        full: canonicalFull
      }
    };
  }

  /**
   * Call Together.AI API to extract structured data from protocol text
   * Supports chunking for long protocols and model selection
   * @param {string} protocolText - Protocol markdown text
   * @returns {Promise<Object>} - Extracted parameters, inputs, outputs
   */
  async function callTogetherAI(protocolText, useTestData = false, metadata = {}, options = {}) {
    // Allow callers to redirect the streaming output to a specific container (e.g. llmGraphStream)
    currentStreamContainerId = options.streamContainerId || '';
    lastLLMError = null;
    try {
      // Get provider and API configuration
      const provider = getSelectedProvider();
      const endpoint = getApiEndpoint();
      const apiKey = window.localStorage.getItem('togetherAPIKey');

      // Debug: Log raw localStorage value
      console.log(`[Datamap LLM] Raw localStorage llmApiProvider: "${window.localStorage.getItem('llmApiProvider')}"`);
      console.log(`[Datamap LLM] Provider: ${provider}`);
      console.log(`[Datamap LLM] Endpoint: ${endpoint}`);

      // Fail closed: nothing leaves the browser for a cloud provider without the user's
      // recorded privacy consent, whichever code path called this (preview, conversion,
      // README generation, alt-input). providerConsentGiven() lives in the core script.
      if (typeof window.providerConsentGiven === 'function' && !window.providerConsentGiven(provider)) {
        console.warn(`[Datamap LLM] No privacy consent for provider ${provider} - not sending protocol text`);
        lastLLMError = 'No privacy consent for the selected cloud LLM provider';
        return null;
      }

      if (!protocolText || !protocolText.trim()) {
        console.warn('[Datamap LLM] Protocol text is empty - skipping LLM extraction');
        lastLLMError = 'Protocol content is empty';
        return null;
      }

      // Only require API key for Together.AI provider
      if (provider === 'together' && !apiKey) {
        console.warn('[Datamap LLM] Together.AI requires an API key');
        lastLLMError = 'Missing Together.AI API key';
        return null;
      }

      // Get selected model and context window
      const selectedModel = getSelectedModel();
      const contextWindow = getModelContextWindow(selectedModel);
      const headers = getApiHeaders(apiKey);

      console.log(`[Datamap LLM] Provider: ${provider}`);
      console.log(`[Datamap LLM] Endpoint: ${endpoint}`);
      console.log(`[Datamap LLM] Using model: ${selectedModel}`);
      console.log(`[Datamap LLM] Context window: ${contextWindow} tokens`);

      // Reserve tokens for prompt template and half of context window for output (never overflow small 8k contexts)
      const defaultMaxTokens = getDefaultMaxTokens(selectedModel);
      const promptOverhead = Math.min(4500, Math.floor(contextWindow * 0.35)); // Tokens for instructions and schema
      const responseBuffer = Math.min(defaultMaxTokens, Math.floor(contextWindow * 0.5));
      const availableInput = contextWindow - promptOverhead - responseBuffer;
      const maxInputTokens = contextWindow >= 16384
        ? Math.max(4096, availableInput)
        : Math.max(1024, availableInput);

      // Clean raw HTML table/style bloat for LLM extraction (saves 55-75% tokens on eLabFTW HTML tables)
      if (!options.rawPrompt && typeof window !== 'undefined' && window.Elab2ArcAgent && typeof window.Elab2ArcAgent.cleanProtocolTextForExtraction === 'function') {
        const cleaned = window.Elab2ArcAgent.cleanProtocolTextForExtraction(protocolText);
        if (cleaned) protocolText = cleaned;
      }

      // Check if chunking is needed
      const estimatedTokens = estimateTokens(protocolText);
      console.log(`[Datamap LLM] Protocol estimated tokens: ${estimatedTokens}`);

      let chunks = [];
      if (estimatedTokens > maxInputTokens) {
        console.log(`[Datamap LLM] Protocol exceeds limit, chunking required`);
        chunks = chunkProtocolText(protocolText, maxInputTokens);
        console.log(`[Datamap LLM] Created ${chunks.length} chunk(s)`);
      } else {
        console.log(`[Datamap LLM] Protocol fits in single request`);
        chunks = [protocolText];
      }

      // Process each chunk
      const chunkResults = [];
      const oneShotTelemetryState = {
        chunkTokenSizes: chunks.map(c => estimateTokens(c)),
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        hasReportedUsage: false
      };
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const chunkInfo = chunks.length > 1 ? ` (chunk ${i + 1}/${chunks.length})` : '';
        console.log(`[Datamap LLM] Processing${chunkInfo}...`);

        // Build context information if metadata provided
        let contextInfo = '';
        if (metadata.protocolFilename) {
          contextInfo += `\nProtocol File: ${metadata.protocolFilename}`;
        }
        if (metadata.protocolPath) {
          contextInfo += `\nProtocol Path: ${metadata.protocolPath}`;
        }
        if (metadata.assayId) {
          contextInfo += `\nAssay/Experiment ID: ${metadata.assayId}`;
        }

        // Build prompt template (custom from localStorage if available, otherwise default Prompt v8)
        const { promptTemplate, recordedPrompt } = buildOneShotPromptPayload({
          chunk,
          chunks,
          chunkInfo,
          contextInfo,
          metadata,
          options
        });
        if (!oneShotTelemetryState.recordedPrompt) {
          oneShotTelemetryState.recordedPrompt = recordedPrompt;
        }

        // Reasoning models can occasionally fall into a degenerate repetition
        // loop - the same reasoning paragraph repeated verbatim hundreds of
        // times until max_tokens is exhausted with zero real content. This is
        // a sampling-variance failure, not an insufficient-budget one (the
        // same prompt has been observed to succeed cleanly on a plain retry),
        // so retry once before giving up rather than just raising max_tokens
        // further, which would only delay the same loop at higher cost.
        const MAX_DEGENERATE_ATTEMPTS = 2;
        const isLocalOrCustom = isLocalOrCustomProvider(provider);
        // LM Studio rejects response_format.type === 'json_object' (accepts only 'json_schema' or 'text')
        let useJsonResponseFormat = isLocalOrCustom && provider !== 'lmstudio' && !options.rawPrompt;
        let parseRetryHint = '';
        let content = '';
        let reasoningChars = 0;
        let lastFinishReason = null;
        let bestRecoveredDraft = null;
        const scoreDraftRichness = (d) => {
          if (!d || typeof d !== 'object') return 0;
          const pLen = Array.isArray(d.protocols) ? d.protocols.length : 0;
          const sLen = Array.isArray(d.samples) ? d.samples.length : 0;
          const paramLen = Array.isArray(d.protocols)
            ? d.protocols.reduce((acc, p) => acc + (Array.isArray(p?.parameters) ? p.parameters.length : 0), 0)
            : 0;
          return pLen * 100 + paramLen * 10 + sLen;
        };
        const STREAM_IDLE_TIMEOUT_MS = options.streamIdleTimeoutMs || (isLocalOrCustom ? 300000 : 90000);
        const MAX_STREAM_WALL_MS = options.maxStreamWallMs || (isLocalOrCustom ? 600000 : 240000);

        for (let attempt = 1; attempt <= MAX_DEGENERATE_ATTEMPTS; attempt++) {
          // Fail fast before sending further chunks/attempts if the shared daily pool is already known exhausted
          if (isCommunityProvider(provider)) {
            const curQuota = getCommunityQuota();
            if (curQuota && curQuota.status === 'exhausted') {
              const summary = formatCommunityQuotaSummary(curQuota);
              lastLLMError = summary ? summary.noticeText : 'Today\'s shared community token pool is exhausted until 00:00 UTC.';
              throw new Error(lastLLMError);
            }
          }

          content = '';
          reasoningChars = 0;
          lastFinishReason = null;
          let streamTimedOut = false;
          let streamTimeoutError = null;

          // Use retry with exponential backoff and model fallback for resilience
          let lastSentRequestBody = null;
          const { response, model: usedModel } = await retryWithBackoff(async (model) => {
            // Build request body with provider-specific parameters
            const userPrompt = parseRetryHint ? `${promptTemplate}\n\n${parseRetryHint}` : promptTemplate;
            const requestBody = {
              model: model,
              // Allocate half of the model's context window to output tokens by default
              // so large multi-run protocols and reasoning preambles are never truncated.
              max_tokens: options.maxTokens || getDefaultMaxTokens(model),
              // Verified against the deepseek-ai/DeepSeek-V4-Flash-0731 model
              // card (huggingface.co/deepseek-ai/DeepSeek-V4-Flash-0731,
              // cross-checked against together.ai's model page) and carried over
              // to DeepSeek-V4.1-Flash: "For local deployment, we recommend
              // setting the sampling parameters to
              // temperature = 1.0, with top_p = 0.95 for agentic scenarios and
              // top_p = 1.0 otherwise." This structured-extraction task is
              // closer to their own "agentic/tool-use" evaluation setup than
              // free-form chat, so top_p 0.95 applies. (An earlier version of
              // this comment cited temperature 0.6 - that's DeepSeek-R1's
              // guidance, a different model, mistakenly applied here.) Scoped
              // to DeepSeek specifically since this is model-family-specific,
              // not a general LLM default.
              temperature: options.temperature !== undefined ? options.temperature
                : ((model.toLowerCase().includes('deepseek') || model.toLowerCase().includes('kimi')) ? 1.0 : 0.1),
              stream: true, // Enable streaming mode
              stream_options: { include_usage: true },
              messages: [{
                role: 'user',
                content: userPrompt
              }]
            };

            if (options.temperature === undefined && model.toLowerCase().includes('deepseek')) {
              requestBody.top_p = 0.95;
              // Empirically confirmed the repetition-degeneracy loop is
              // stochastic, not deterministic per-prompt - the exact same
              // ambiguous prompt (dataFiles count matching row count, but one
              // file clearly shared and two not attributable to any sample)
              // looped in one real run and completed cleanly in 5/6 raw API
              // trials with no penalty at all. repetition_penalty directly
              // targets this failure mode (penalizes recently-generated tokens
              // from reappearing, which is exactly what a repeated-paragraph
              // loop does) rather than relying only on temperature/top_p or
              // catching it after the fact via retry. 1.1 is a conservative
              // value - confirmed via live testing not to break normal
              // extraction (valid JSON, sensible content, no missing fields).
              requestBody.repetition_penalty = 1.1;
            }

            // Apply model-specific thinking/reasoning budget defaults across all providers
            // (prevents unbounded reasoning loops on GLM-5/Kimi-K3 and analysis preambles before JSON).
            applyModelThinkingParams(requestBody, model, provider, 'oneshot', {
              reasoningEffort: options.reasoningEffort,
              temperature: options.temperature
            });

            if (useJsonResponseFormat) {
              requestBody.response_format = { type: 'json_object' };
            }

            console.log('[Datamap LLM] Request body keys:', Object.keys(requestBody).join(', '));

            const externalSignal = (options && options.signal)
              || (typeof window !== 'undefined' && window._activeBatchAbortController ? window._activeBatchAbortController.signal : null);
            lastSentRequestBody = requestBody;
            return await sendOpenAIChatWithFallback({
              endpoint,
              headers,
              requestBody,
              provider,
              model,
              requestTimeoutMs: isLocalOrCustom ? 900000 : 180000,
              signal: externalSignal,
              abortMessage: 'Conversion stopped by user',
              dropUnmatchedResponseFormat: useJsonResponseFormat,
              onDropResponseFormat: () => { useJsonResponseFormat = false; }
            });
          }, selectedModel, 3, 2000); // Start with selected model, 3 retries, 2s delay

          lastUsedModel = usedModel;
          recordOneShotCallTelemetry(provider, selectedModel, usedModel, lastSentRequestBody, estimatedTokens, oneShotTelemetryState);

          if (!response.ok) {
            const errorText = await response.text();
            console.error(`[Datamap LLM] API error ${response.status}:`, errorText);
            throw new Error(`${provider} API error: ${response.status} - ${errorText}`);
          }

          console.log(`[Datamap LLM] Successfully used model: ${usedModel} (streaming mode)`);

          // Display stream header
          appendToLLMStream(`\n${'='.repeat(80)}\n[Chunk ${i + 1}/${chunks.length}] Model: ${usedModel} (Streaming)\n${'='.repeat(80)}\n`);

          const streamExternalSignal = (options && options.signal)
            || (typeof window !== 'undefined' && window._activeBatchAbortController ? window._activeBatchAbortController.signal : null);
          const streamRes = await consumeOpenAISseStream(response, {
            provider,
            maxTokens: options.maxTokens || getDefaultMaxTokens(usedModel),
            maxStreamTotalChars: options.maxStreamTotalChars,
            idleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
            maxWallMs: MAX_STREAM_WALL_MS,
            signal: streamExternalSignal,
            abortMessage: 'Conversion stopped by user',
            throwOnAbort: true,
            showReasoningHeaders: true,
            collectToolCalls: false,
            onStreamDelta: options.onStreamDelta,
            logPrefix: '[Datamap LLM]'
          });
          content = streamRes.content;
          reasoningChars = streamRes.reasoningChars;
          lastFinishReason = streamRes.finishReason;
          streamTimedOut = streamRes.timedOut;
          streamTimeoutError = streamRes.timeoutError;
          const streamGuardTripped = streamRes.streamGuardTripped;
          recordOneShotUsageTelemetry(oneShotTelemetryState, streamRes.usage);

          console.log(`[Datamap LLM] Raw response${chunkInfo} (length: ${content.length}):`, content.length > 600 ? `${content.slice(0, 600)}…` : content);
          console.log(`[Datamap LLM] Reasoning chars: ${reasoningChars}, finish_reason: ${lastFinishReason}`);

          // Empty content + finish_reason "length" or timeout (including unclosed <think> only),
          // or content/tools stream-guard abort (never silently accept truncated guard output).
          const strippedContent = stripThinkingBlocks(content);
          const wasContentSizeCapAbort = Boolean(
            streamGuardTripped && streamGuardTripped.channel !== 'reasoning' && streamGuardTripped.reason === 'max_stream_chars'
          );
          const wasContentRepetitionAbort = Boolean(
            streamGuardTripped && streamGuardTripped.channel !== 'reasoning' && streamGuardTripped.reason === 'repetition_loop'
          );
          if (wasContentSizeCapAbort) {
            // Hitting the hard output size ceiling is deterministic for a huge protocol — do not burn
            // MAX_DEGENERATE_ATTEMPTS retries streaming 600k chars again; surface the error visibly.
            const capError = `${streamTimeoutError} (chunk ${i + 1}/${chunks.length}).`;
            console.warn(`[Datamap LLM] ${capError}`);
            appendToLLMStream(`\n\n[warning] ${capError}\n`);
            lastLLMError = capError;
            break;
          }
          if (wasContentRepetitionAbort && !options.rawPrompt) {
            bestRecoveredDraft = salvageRepetitionDraft(strippedContent ? content : '', chunkInfo, bestRecoveredDraft);
            parseRetryHint = 'IMPORTANT: Your previous response entered a repetition loop (repeating the same array item or text block hundreds of times). Never repeat an identical value more than once per actual row — use a single string for constant values/files and keep arrays compact and strictly aligned with inputs/outputs.';
          }
          const isDegenerateFailure = (!strippedContent && (lastFinishReason === 'length' || streamTimedOut)) || wasContentRepetitionAbort;
          if (isDegenerateFailure && attempt < MAX_DEGENERATE_ATTEMPTS) {
            const retryMsg = streamTimedOut
              ? `Stream halted (${streamTimeoutError}) - retrying (attempt ${attempt + 1}/${MAX_DEGENERATE_ATTEMPTS})...`
              : `Model produced no content after ~${reasoningChars} reasoning chars (likely a repetition loop) - retrying (attempt ${attempt + 1}/${MAX_DEGENERATE_ATTEMPTS})...`;
            console.warn(`[Datamap LLM] ${retryMsg}`);
            appendToLLMStream(`\n\n[retry] ${retryMsg}\n`);
            continue;
          }

          // The model can spend the entire max_tokens budget on reasoning and
          // hit the length limit before emitting any real content - this is a
          // token-budget problem, not a parse bug, so surface it as one instead
          // of falling through to the generic "no parseable data" message.
          if (isDegenerateFailure) {
            const budgetError = streamTimedOut
              ? `${streamTimeoutError} after ${MAX_DEGENERATE_ATTEMPTS} attempts (chunk ${i + 1}/${chunks.length}).`
              : `Model exhausted its token budget on reasoning without producing output after ${MAX_DEGENERATE_ATTEMPTS} attempts (chunk ${i + 1}/${chunks.length}, ~${reasoningChars} reasoning chars on last attempt). Try a shorter protocol or increase max_tokens.`;
            console.warn(`[Datamap LLM] ${budgetError}`);
            appendToLLMStream(`\n\n[warning] ${budgetError}\n`);
            lastLLMError = budgetError;
            break;
          }

          // If raw prompt mode, return the full content without JSON extraction
          if (options.rawPrompt) {
            chunkResults.push(content);
            break;
          }

          const { parsed, recovered, truncated, errorMessage } = tryParseJsonResponse(content, chunkInfo);
          if (parsed) {
            const isPartialRecovery = Boolean(streamTimedOut || lastFinishReason === 'length' || truncated);
            if (!isPartialRecovery) {
              parseRetryHint = '';
              chunkResults.push(parsed);
              bestRecoveredDraft = null;
              break;
            }
            // Truncated or timed-out stream still yielded a recoverable JSON object!
            // Preserve the richest recovered draft; if it already has protocols, accept it
            // directly instead of burning another full max_tokens / wall-clock budget.
            if (scoreDraftRichness(parsed) >= scoreDraftRichness(bestRecoveredDraft)) {
              bestRecoveredDraft = parsed;
            }
            if (Array.isArray(parsed.protocols) && parsed.protocols.length > 0) {
              console.warn(`[Datamap LLM] Accepted recovered partial JSON (${parsed.protocols.length} protocol(s)) after ${streamTimedOut ? 'stream timeout' : 'truncation'}`);
              chunkResults.push(parsed);
              bestRecoveredDraft = null;
              break;
            }
          }

          if (attempt < MAX_DEGENERATE_ATTEMPTS) {
            const errSummary = String(streamTimeoutError || errorMessage || 'invalid JSON').slice(0, 160);
            parseRetryHint = `IMPORTANT: Your previous response could not be parsed as valid JSON (${errSummary}). Return ONLY one complete, strictly valid RFC 8259 JSON object. NEVER use ellipsis (...) to abbreviate arrays/objects, comments, or markdown code fences.`;
            const retryMsg = `Response was not valid JSON (${errSummary}) - retrying with strict JSON reminder (attempt ${attempt + 1}/${MAX_DEGENERATE_ATTEMPTS})...`;
            console.warn(`[Datamap LLM] ${retryMsg}`);
            appendToLLMStream(`\n\n[retry] ${retryMsg}\n`);
            continue;
          }
        } // end for (attempt...)

        if (bestRecoveredDraft && chunkResults.length <= i) {
          console.warn('[Datamap LLM] Using best recovered partial draft after exhausting retries');
          chunkResults.push(bestRecoveredDraft);
        }
      }

      // Merge results if multiple chunks
      if (chunkResults.length === 0) {
        console.error('[Datamap LLM] No valid results from any chunk');
        lastLLMError = 'Model returned no parseable data for any protocol chunk';
        return null;
      } else if (chunkResults.length === 1) {
        return chunkResults[0];
      } else {
        if (options.rawPrompt) {
          return chunkResults.join('\n\n');
        }
        return mergeChunkResults(chunkResults);
      }

    } catch (error) {
      if (error && error.isUserAbort) {
        lastLLMError = 'Stopped by user';
        throw error;
      }
      console.error('[Datamap LLM] Error calling Together.AI API:', error);
      lastLLMError = error.message || String(error);
      return null;
    }
  }

  /**
   * Generate isa.datamap.xlsx from LLM-extracted data
   * @param {Object} llmData - Extracted data from Together.AI API
   * @param {string} assayName - Assay identifier
   * @param {string} assayPath - Full path to assay folder
   * @param {string} collaborators - Comma-separated collaborator names
   * @returns {Promise<string>} - Path to generated datamap file
   */
  async function generateDatamapFromLLM(llmData, assayName, assayPath, collaborators) {
    try {
      console.log('[Datamap Gen] Generating datamap from LLM data...');

      // Load datamap template
      const response = await fetch('templates/isa.datamap.xlsx');
      if (!response.ok) {
        throw new Error('Could not load datamap template');
      }

      const templateBuffer = await response.arrayBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(templateBuffer);

      const worksheet = workbook.getWorksheet('isa_datamap');
      if (!worksheet) {
        throw new Error('Template missing isa_datamap worksheet');
      }

      const datasetPath = `./dataset/${assayName}-data.csv`;
      let colIndex = 1;

      // Add sample name row (always first)
      worksheet.addRow([
        `"${datasetPath}#col=${colIndex}"`,
        'text/csv',
        'https://datatracker.ietf.org/doc/html/rfc7111',
        'Sample Name',
        'DPBO',
        'DPBO:0000180',
        ' ',
        ' ',
        ' ',
        'text',
        ' ',
        ' ',
        'Samples are a kind of material and represent major outputs resulting from a protocol application.',
        `"${collaborators}"`
      ]);
      colIndex++;

      // Add input columns
      if (llmData.inputs && llmData.inputs.length > 0) {
        for (const input of llmData.inputs) {
          worksheet.addRow([
            `"${datasetPath}#col=${colIndex}"`,
            'text/csv',
            'https://datatracker.ietf.org/doc/html/rfc7111',
            input,
            ' ',
            ' ',
            ' ',
            ' ',
            ' ',
            'text',
            ' ',
            ' ',
            `Input: ${input}`,
            `"${collaborators}"`
          ]);
          colIndex++;
        }
      }

      // Add parameter columns from LLM extraction
      if (llmData.parameters && llmData.parameters.length > 0) {
        for (const param of llmData.parameters) {
          worksheet.addRow([
            `"${datasetPath}#col=${colIndex}"`,
            'text/csv',
            'https://datatracker.ietf.org/doc/html/rfc7111',
            param.name || 'Unknown Parameter',
            ' ',
            ' ',
            param.unit || ' ',
            ' ',
            ' ',
            param.type || 'text',
            ' ',
            ' ',
            param.description || '',
            `"${collaborators}"`
          ]);
          colIndex++;
        }
      }

      // Add output columns
      if (llmData.outputs && llmData.outputs.length > 0) {
        for (const output of llmData.outputs) {
          worksheet.addRow([
            `"${datasetPath}#col=${colIndex}"`,
            'text/csv',
            'https://datatracker.ietf.org/doc/html/rfc7111',
            output,
            ' ',
            ' ',
            ' ',
            ' ',
            ' ',
            'text',
            ' ',
            ' ',
            `Output: ${output}`,
            `"${collaborators}"`
          ]);
          colIndex++;
        }
      }

      // Write datamap file
      const buffer = await workbook.xlsx.writeBuffer();
      const datamapPath = memfsPathJoin(assayPath, 'dataset', 'isa.datamap.xlsx');

      // Ensure dataset directory exists
      const datasetDir = memfsPathJoin(assayPath, 'dataset');
      if (!window.FS.fs.existsSync(datasetDir)) {
        window.FS.fs.mkdirSync(datasetDir, { recursive: true });
      }

      window.FS.fs.writeFileSync(datamapPath, new Uint8Array(buffer));
      console.log(`[Datamap Gen] Created: ${datamapPath}`);

      return datamapPath;

    } catch (error) {
      console.error('[Datamap Gen] Error generating datamap:', error);
      return null;
    }
  }

  /**
   * Main coordinator function: Parse protocol and generate datamap
   * @param {string} protocolMarkdown - Protocol text in markdown format
   * @param {string} assayName - Assay identifier
   * @param {string} assayPath - Full path to assay folder
   * @returns {Promise<string|null>} - Path to generated datamap or null if failed
   */
  async function parseProtocolToDatamap(protocolMarkdown, assayName, assayPath) {
    try {
      console.log('[Datamap] Starting protocol-to-datamap conversion...');

      // Call LLM to extract structured data
      const llmData = await callTogetherAI(protocolMarkdown);

      if (!llmData) {
        console.warn('[Datamap] LLM extraction failed or returned no data');
        return null;
      }

      // Get collaborator info from GitLab user
      const collaborators = window.userId?.name || 'elab2arc';

      // Generate datamap from extracted data
      const datamapPath = await generateDatamapFromLLM(llmData, assayName, assayPath, collaborators);

      if (datamapPath) {
        console.log('[Datamap] Successfully created datamap:', datamapPath);
      } else {
        console.warn('[Datamap] Failed to generate datamap file');
      }

      return datamapPath;

    } catch (error) {
      console.error('[Datamap] Error in parseProtocolToDatamap:', error);
      return null;
    }
  }

  // Configurable stream container ID (set explicitly by Preview Graph / README callers)
  let currentStreamContainerId = '';
  const MAX_STREAM_DISPLAY_CHARS = 32000;
  const STREAM_DOM_FLUSH_INTERVAL_MS = 80;
  const MAX_STREAM_TOTAL_CHARS = 600000;
  const streamDisplayBuffers = new Map(); // containerId -> { text, lastDomText, dirty, lastFlushAt, timerId, rafId }

  // Reason callTogetherAI() last returned null, so callers can surface *why*
  // extraction failed (empty content / API error / timeout / no API key)
  // instead of just "using default structure". Read via getLastLLMError().
  let lastLLMError = null;
  let lastUsedModel = null;
  let lastCallTelemetry = null;

  function extractSafeApiParams(requestBody, usedModel) {
    const b = requestBody && typeof requestBody === 'object' ? requestBody : {};
    const targetModel = usedModel || b.model || '';
    const out = {
      temperature: typeof b.temperature === 'number' ? b.temperature : 0.1,
      max_tokens: typeof b.max_tokens === 'number' ? b.max_tokens : getDefaultMaxTokens(targetModel),
      context_window: getModelContextWindow(targetModel),
      stream: b.stream !== undefined ? Boolean(b.stream) : true
    };
    if (typeof b.top_p === 'number') out.top_p = b.top_p;
    if (typeof b.repetition_penalty === 'number') out.repetition_penalty = b.repetition_penalty;
    if (b.reasoning_effort !== undefined) out.reasoning_effort = b.reasoning_effort;
    if (b.reasoning_split !== undefined) out.reasoning_split = Boolean(b.reasoning_split);
    if (b.thinking && typeof b.thinking === 'object') out.thinking = { ...b.thinking };
    return out;
  }

  function accumulateUsageInto(target, usage) {
    if (!usage || typeof usage !== 'object') return false;
    const p = Number(usage.prompt_tokens) || 0;
    const c = Number(usage.completion_tokens) || 0;
    const t = Number(usage.total_tokens) || (p + c);
    if (p <= 0 && c <= 0 && t <= 0) return false;
    target.prompt_tokens += p;
    target.completion_tokens += c;
    target.total_tokens += t;
    return true;
  }

  function recordCallTelemetry(patch) {
    if (!patch || typeof patch !== 'object') return;
    lastCallTelemetry = {
      ...(lastCallTelemetry || {}),
      ...patch
    };
  }

  function recordOneShotCallTelemetry(provider, selectedModel, usedModel, requestBody, estimatedTokens, state) {
    const chunkCount = state.chunkTokenSizes.length;
    recordCallTelemetry({
      provider,
      mode: 'oneshot',
      modelRequested: selectedModel,
      modelUsed: usedModel,
      ...(state.recordedPrompt ? { prompt: { ...state.recordedPrompt } } : {}),
      apiParams: extractSafeApiParams(requestBody, usedModel),
      chunking: { required: chunkCount > 1, chunkCount, chunkSizes: state.chunkTokenSizes },
      estimatedInputTokens: estimatedTokens,
      usage: state.hasReportedUsage ? { ...state.usage } : null
    });
  }

  function recordOneShotUsageTelemetry(state, usage) {
    if (accumulateUsageInto(state.usage, usage)) {
      state.hasReportedUsage = true;
      recordCallTelemetry({ usage: { ...state.usage } });
    }
  }

  function getLastCallTelemetry() {
    if (!lastCallTelemetry) return null;
    return {
      ...lastCallTelemetry,
      prompt: lastCallTelemetry.prompt ? { ...lastCallTelemetry.prompt } : null,
      apiParams: lastCallTelemetry.apiParams ? { ...lastCallTelemetry.apiParams } : null,
      chunking: lastCallTelemetry.chunking
        ? { ...lastCallTelemetry.chunking, chunkSizes: Array.isArray(lastCallTelemetry.chunking.chunkSizes) ? [...lastCallTelemetry.chunking.chunkSizes] : [] }
        : null,
      usage: lastCallTelemetry.usage ? { ...lastCallTelemetry.usage } : null
    };
  }

  function resetLastCallTelemetry() {
    lastCallTelemetry = null;
  }

  /**
   * Cheap O(1)-window detector for degenerate LLM repetition loops in streaming
   * reasoning/content/tool-argument buffers.
   * - On `reasoning`: catches >= 4,000 trailing chars of exact 24..600-char period (>= 8 repeats).
   * - On `content`/`tools` (structured JSON): requires >= 16,000 trailing chars (>= 12 repeats)
   *   AND ignores pure JSON scalar array lists (e.g. 500 rows sharing one `dataFiles` filename
   *   or identical per-row parameter strings) which legitimately repeat without `{`/`}`/sentence prose.
   * @param {string} text
   * @param {'reasoning'|'content'|'tools'} [channel='reasoning']
   * @returns {{ period: number, repeats: number, matchedChars: number } | null}
   */
  function detectDegenerateRepetition(text, channel = 'reasoning') {
    const isStructured = channel === 'content' || channel === 'tools';
    const minMatched = isStructured ? 16000 : 4000;
    const minRepeats = isStructured ? 12 : 8;
    const windowSize = isStructured ? 24000 : 4800;
    if (!text || text.length < minMatched + 400) return null;
    const tail = text.slice(-windowSize);
    const len = tail.length;
    const lastCh = tail.charCodeAt(len - 1);
    for (let p = 24; p <= 600; p++) {
      if (len < p * minRepeats) break;
      if (tail.charCodeAt(len - 1 - p) !== lastCh) continue;
      if (tail.charCodeAt(len - 1 - (p >> 1)) !== tail.charCodeAt(len - 1 - p - (p >> 1))) continue;
      const unit = tail.slice(len - p);
      if (unit.trim().length < 8) continue;
      // On JSON content/tools, legitimate <=500-row arrays repeat scalar items like `"file.xlsx", ` or `"30 min", `.
      // Flag structured loops immediately for JSON objects (`{`/`}`) or prose sentences (`[.!?] `),
      // and only flag pure scalar-array repetition once it exceeds 550 consecutive identical items
      // (catches 2,500x runaway `dataFiles` loops without false-positiving on 500-row designs).
      const isPureScalarJson = isStructured && !unit.includes('{') && !unit.includes('}') && !/[.!?]\s/.test(unit);
      let matched = p;
      while (matched + p <= len && tail.slice(len - matched - p, len - matched) === unit) {
        matched += p;
      }
      const repeats = Math.floor(matched / p);
      if (isPureScalarJson) {
        if (repeats > 550) {
          return { period: p, repeats, matchedChars: matched };
        }
        continue;
      }
      if (matched >= minMatched && repeats >= minRepeats) {
        return { period: p, repeats, matchedChars: matched };
      }
    }
    return null;
  }

  /**
   * Create a lightweight per-stream guard that enforces separate generous character ceilings
   * for reasoning vs. output (scaled from max_tokens) and checks for runaway repetition loops.
   */
  function createStreamLoopGuard(opts = {}) {
    const scaledFromTokens = Number(opts.maxTokens) > 0
      ? Math.min(1000000, Math.floor(Number(opts.maxTokens) * 5))
      : 0;
    const maxOutputChars = opts.maxTotalChars
      ? Math.max(20000, Number(opts.maxTotalChars))
      : Math.max(MAX_STREAM_TOTAL_CHARS, scaledFromTokens);
    const maxReasoningChars = opts.maxTotalChars
      ? Math.max(20000, Number(opts.maxTotalChars))
      : Math.max(400000, maxOutputChars);
    const checkStride = 4096;
    let reasoningChars = 0;
    let outputChars = 0;
    const tails = { reasoning: '', content: '', tools: '' };
    const sinceCheck = { reasoning: 0, content: 0, tools: 0 };

    return {
      feed(channel, chunk) {
        if (!chunk) return null;
        const str = String(chunk);
        const key = channel in tails ? channel : 'content';
        if (key === 'reasoning') {
          reasoningChars += str.length;
          if (reasoningChars > maxReasoningChars) {
            return {
              reason: 'max_stream_chars',
              channel: key,
              message: `Reasoning stream exceeded safety cap (${Math.round(maxReasoningChars / 1000)}k chars) — aborted to keep browser responsive`
            };
          }
        } else {
          outputChars += str.length;
          if (outputChars > maxOutputChars) {
            return {
              reason: 'max_stream_chars',
              channel: key,
              message: `Output stream exceeded safety cap (${Math.round(maxOutputChars / 1000)}k chars) — aborted to keep browser responsive`
            };
          }
        }
        const maxTail = key === 'reasoning' ? 9600 : 40000;
        const keepTail = key === 'reasoning' ? 6400 : 36000;
        const minLen = key === 'reasoning' ? 4800 : 16400;
        let next = tails[key] + str;
        if (next.length > maxTail) next = next.slice(-keepTail);
        tails[key] = next;
        sinceCheck[key] += str.length;
        if (sinceCheck[key] >= checkStride && next.length >= minLen) {
          sinceCheck[key] = 0;
          const hit = detectDegenerateRepetition(next, key);
          if (hit) {
            return {
              reason: 'repetition_loop',
              channel: key,
              message: `Detected degenerate repetition loop (${hit.repeats}× repeated ${hit.period}-char block in ${key}) — aborted stream early`,
              hit
            };
          }
        }
        return null;
      }
    };
  }

  function safeCancelReader(reader) {
    if (!reader) return;
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (_) {}
  }

  function makeStreamAbortError(message = 'Conversion stopped by user') {
    const err = new Error(message);
    err.name = 'AbortError';
    err.isUserAbort = true;
    return err;
  }

  /**
   * Shared OpenAI-compatible POST helper with timeout, external AbortSignal forwarding,
   * and provider 400/422 compatibility downgrade (reasoning_effort / stream_options / response_format).
   */
  async function sendOpenAIChatWithFallback({
    endpoint,
    headers,
    requestBody,
    provider,
    model,
    requestTimeoutMs,
    signal,
    abortMessage = 'Request cancelled by user',
    dropUnmatchedResponseFormat = false,
    onDropResponseFormat = null
  }) {
    if (signal && signal.aborted) throw makeStreamAbortError(abortMessage);

    const sendOnce = async (bodyObj) => {
      if (signal && signal.aborted) throw makeStreamAbortError(abortMessage);
      const abortController = new AbortController();
      const timeoutId = bgSetTimeout(() => abortController.abort(), requestTimeoutMs);
      const onExternalAbort = () => abortController.abort();
      if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
      try {
        return await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyObj),
          signal: abortController.signal
        });
      } catch (fetchError) {
        if (signal && signal.aborted) throw makeStreamAbortError(abortMessage);
        if (fetchError.name === 'AbortError') {
          throw new Error(`Request to ${new URL(endpoint).host} timed out after ${requestTimeoutMs / 1000}s`);
        }
        throw fetchError;
      } finally {
        bgClearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
      }
    };

    let resp = await sendOnce(requestBody);
    const hasOptionalParams = Boolean(requestBody.reasoning_effort || requestBody.response_format || requestBody.stream_options);
    if (resp && (resp.status === 400 || resp.status === 422) && hasOptionalParams) {
      const errClone = typeof resp.clone === 'function' ? resp.clone() : null;
      const errPreview = errClone ? await errClone.text().catch(() => '') : '';
      let errParam = '';
      try { errParam = String(JSON.parse(errPreview)?.error?.param || '').toLowerCase(); } catch (_) {}
      let retried = false;
      let pendingCap = null;
      if (requestBody.reasoning_effort && (errParam === 'reasoning_effort' || /reasoning[_ ]?effort/i.test(errPreview))) {
        const capKey = getReasoningEffortCapKey(provider, model);
        if (requestBody.reasoning_effort === 'minimal') {
          pendingCap = { key: capKey, val: 'low' };
          requestBody.reasoning_effort = 'low';
        } else {
          pendingCap = { key: capKey, val: 'none' };
          delete requestBody.reasoning_effort;
        }
        retried = true;
      }
      if (requestBody.stream_options && (errParam === 'stream_options' || /stream_options|include_usage/i.test(errPreview))) {
        delete requestBody.stream_options;
        retried = true;
      }
      if (requestBody.response_format && (
        (dropUnmatchedResponseFormat && !retried) ||
        errParam === 'response_format' ||
        /response_format|json_object/i.test(errPreview)
      )) {
        if (typeof onDropResponseFormat === 'function') onDropResponseFormat();
        delete requestBody.response_format;
        retried = true;
      }
      if (retried) {
        resp = await sendOnce(requestBody);
        if (resp && resp.ok && pendingCap) {
          providerReasoningEffortCaps.set(pendingCap.key, pendingCap.val);
        }
      }
    }
    return resp;
  }

  /**
   * Shared OpenAI SSE response consumer for both one-shot (callTogetherAI) and agentic (chatCompletion).
   * Handles idle timeouts, wall-clock caps, AbortSignal racing, quota SSE comments, reasoning channels,
   * tool_call delta assembly, and the degenerate repetition / size-cap circuit breaker.
   */
  async function consumeOpenAISseStream(response, {
    provider,
    maxTokens,
    maxStreamTotalChars,
    idleTimeoutMs,
    maxWallMs,
    signal = null,
    abortMessage = 'Request cancelled by user',
    throwOnAbort = false,
    showReasoningHeaders = false,
    collectToolCalls = false,
    onStreamDelta = null,
    logPrefix = '[Datamap LLM]'
  }) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const streamStartMs = Date.now();
    const streamGuard = createStreamLoopGuard({ maxTotalChars: maxStreamTotalChars, maxTokens });
    const toolCallMap = new Map();

    let content = '';
    let reasoningChars = 0;
    let finishReason = null;
    let usage = null;
    let buffer = '';
    let sawReasoningHeader = false;
    let sawContentHeader = false;
    let timedOut = false;
    let timeoutError = null;
    let aborted = false;
    let streamGuardTripped = null;

    const emitDelta = (kind, delta) => {
      if (typeof onStreamDelta === 'function') {
        try { onStreamDelta({ kind, delta }); } catch (_) {}
      }
    };
    const orderedToolCalls = () => Array.from(toolCallMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);

    const handleReasoningText = (txt) => {
      if (!txt) return null;
      if (showReasoningHeaders && !sawReasoningHeader) {
        appendToLLMStream('[thinking...]\n');
        sawReasoningHeader = true;
      }
      reasoningChars += txt.length;
      appendToLLMStream(txt);
      emitDelta('reasoning', txt);
      return streamGuard.feed('reasoning', txt);
    };

    try {
      while (true) {
        if (signal && signal.aborted) {
          safeCancelReader(reader);
          if (throwOnAbort) throw makeStreamAbortError(abortMessage);
          aborted = true;
          timeoutError = abortMessage;
          finishReason = 'aborted';
          break;
        }
        const remainingWallMs = maxWallMs - (Date.now() - streamStartMs);
        if (remainingWallMs <= 0) {
          safeCancelReader(reader);
          timedOut = true;
          timeoutError = `Stream wall-clock limit (${Math.round(maxWallMs / 1000)}s) exceeded`;
          finishReason = finishReason || 'timeout';
          console.warn(`${logPrefix} ${timeoutError}`);
          appendToLLMStream(`\n\n[warning] ${timeoutError}\n`);
          break;
        }

        const stepTimeoutMs = Math.min(idleTimeoutMs, remainingWallMs);
        let idleTimer = null;
        let onAbort = null;
        let readResult;
        try {
          const racers = [
            reader.read(),
            new Promise((_, reject) => {
              idleTimer = bgSetTimeout(() => {
                safeCancelReader(reader);
                reject(new Error(`Stream inactivity timeout after ${Math.round(stepTimeoutMs / 1000)}s`));
              }, stepTimeoutMs);
            })
          ];
          if (signal) {
            racers.push(new Promise((_, reject) => {
              onAbort = () => {
                safeCancelReader(reader);
                reject(makeStreamAbortError(abortMessage));
              };
              signal.addEventListener('abort', onAbort, { once: true });
            }));
          }
          readResult = await Promise.race(racers);
        } catch (streamErr) {
          if (idleTimer !== null) bgClearTimeout(idleTimer);
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
          const isAbort = Boolean(streamErr?.isUserAbort || (signal && signal.aborted));
          if (isAbort) {
            if (throwOnAbort) throw makeStreamAbortError(abortMessage);
            aborted = true;
            timeoutError = String(streamErr?.message || abortMessage);
            finishReason = 'aborted';
            break;
          }
          timedOut = true;
          timeoutError = String(streamErr?.message || streamErr);
          finishReason = finishReason || 'timeout';
          console.warn(`${logPrefix} ${timeoutError}`);
          appendToLLMStream(`\n\n[warning] ${timeoutError}\n`);
          break;
        }
        if (idleTimer !== null) bgClearTimeout(idleTimer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);

        const { done, value } = readResult;
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (trimmed.startsWith(':')) {
            parseCommunityQuotaSseComment(trimmed, provider);
            continue;
          }
          if (!trimmed.startsWith('data:')) continue;
          const dataPayload = trimmed.slice(5).trim();
          if (!dataPayload || dataPayload === '[DONE]') continue;

          try {
            const data = JSON.parse(dataPayload);
            if (data.usage && typeof data.usage === 'object') usage = data.usage;
            const choice = data.choices?.[0];
            const delta = choice?.delta || (collectToolCalls ? choice?.message : null) || {};
            if (choice?.finish_reason) finishReason = choice.finish_reason;

            if (delta.reasoning_content) {
              streamGuardTripped = handleReasoningText(delta.reasoning_content);
            } else if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
              const rdTxt = delta.reasoning_details.map(d => String(d?.text || '')).join('');
              streamGuardTripped = handleReasoningText(rdTxt);
            }

            if (delta.content && !streamGuardTripped) {
              if (showReasoningHeaders && sawReasoningHeader && !sawContentHeader) {
                appendToLLMStream('\n\n[response]\n');
              }
              sawContentHeader = true;
              content += delta.content;
              appendToLLMStream(delta.content);
              emitDelta('content', delta.content);
              streamGuardTripped = streamGuard.feed('content', delta.content);
            }

            if (collectToolCalls && Array.isArray(delta.tool_calls) && !streamGuardTripped) {
              for (const tc of delta.tool_calls) {
                const key = tc.index !== undefined ? tc.index : toolCallMap.size;
                if (!toolCallMap.has(key)) {
                  toolCallMap.set(key, { id: '', name: '', argumentsText: '' });
                  if (toolCallMap.size > 16) {
                    streamGuardTripped = {
                      reason: 'repetition_loop',
                      channel: 'tools',
                      message: `Detected runaway tool_calls burst (${toolCallMap.size} calls in one turn) — aborted stream early`
                    };
                    break;
                  }
                  let emptyCompleted = 0;
                  for (const [k2, prev] of toolCallMap.entries()) {
                    if (k2 === key) continue;
                    const argT = (prev.argumentsText || '').trim();
                    if (!argT || argT === '{}') emptyCompleted++;
                  }
                  if (emptyCompleted >= 6) {
                    streamGuardTripped = {
                      reason: 'repetition_loop',
                      channel: 'tools',
                      message: `Detected degenerate empty-argument tool_calls loop (${emptyCompleted} empty calls in one turn) — aborted stream early`
                    };
                    break;
                  }
                }
                const acc = toolCallMap.get(key);
                if (tc.id && !acc.id) acc.id = tc.id;
                if (tc.function?.name) acc.name += tc.function.name;
                if (typeof tc.function?.arguments === 'string') {
                  acc.argumentsText += tc.function.arguments;
                  streamGuardTripped = streamGuard.feed('tools', tc.function.arguments);
                  if (streamGuardTripped) break;
                }
              }
            }

            if (streamGuardTripped) {
              safeCancelReader(reader);
              timedOut = true;
              timeoutError = streamGuardTripped.message;
              finishReason = finishReason || streamGuardTripped.reason;
              console.warn(`${logPrefix} ${timeoutError}`);
              appendToLLMStream(`\n\n[warning] ${timeoutError}\n`);
              break;
            }
          } catch (err) {
            console.error(`${logPrefix} Streaming parse error:`, err);
          }
        }
        if (streamGuardTripped) break;
      }
    } finally {
      flushLLMStream();
    }
    if (buffer && buffer.trim().startsWith(':')) {
      parseCommunityQuotaSseComment(buffer.trim(), provider);
    }

    return {
      content,
      reasoningChars,
      finishReason,
      usage,
      rawToolCalls: orderedToolCalls(),
      timedOut,
      timeoutError,
      aborted,
      streamGuardTripped
    };
  }

  function hasPendingLLMStream(containerId) {
    const id = containerId || currentStreamContainerId;
    const state = streamDisplayBuffers.get(id);
    return Boolean(state && state.dirty);
  }

  function flushLLMStream(containerId) {
    const id = containerId || currentStreamContainerId;
    const state = streamDisplayBuffers.get(id);
    if (!state) return;
    if (state.timerId !== null) { bgClearTimeout(state.timerId); state.timerId = null; }
    if (state.rafId && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(state.rafId); } catch (_) {}
      state.rafId = null;
    }
    if (!state.dirty) return;
    state.dirty = false;
    state.lastFlushAt = Date.now();
    const streamContent = typeof document !== 'undefined' ? document.getElementById(id) : null;
    if (streamContent) {
      const curDom = streamContent.textContent || '';
      if (curDom === '' && state.lastDomText !== '') {
        // Container was externally cleared while a throttled write was queued — do not resurrect stale text.
        state.text = '';
        state.lastDomText = '';
        return;
      }
      streamContent.textContent = state.text;
      state.lastDomText = state.text;
      streamContent.scrollTop = streamContent.scrollHeight;
    }
  }

  /**
   * Append text to LLM stream UI accordion with bounded rolling tail and
   * throttled DOM writes so 30k+ token streams never freeze browser layout.
   * Re-syncs automatically if external code cleared or wrote banners directly to the container.
   * @param {string} text - Text to append
   */
  function appendToLLMStream(text, containerId) {
    if (!text) return;
    const id = containerId || currentStreamContainerId;
    if (!id) return;
    const streamContent = typeof document !== 'undefined' ? document.getElementById(id) : null;
    if (!streamContent) return;

    const curDomText = streamContent.textContent || '';
    let state = streamDisplayBuffers.get(id);
    if (!state) {
      state = { text: curDomText, lastDomText: curDomText, dirty: false, lastFlushAt: 0, timerId: null, rafId: null };
      streamDisplayBuffers.set(id, state);
    } else if (curDomText !== state.lastDomText) {
      // External writer cleared (innerHTML/textContent = '') or appended a banner directly to DOM
      state.text = curDomText;
      state.lastDomText = curDomText;
    }
    let next = state.text + String(text);
    if (next.length > MAX_STREAM_DISPLAY_CHARS) {
      next = '… [earlier output truncated]\n' + next.slice(-(MAX_STREAM_DISPLAY_CHARS - 32));
    }
    state.text = next;
    state.dirty = true;

    const now = Date.now();
    if (!state.timerId && !state.rafId && (now - state.lastFlushAt >= STREAM_DOM_FLUSH_INTERVAL_MS)) {
      flushLLMStream(id);
      return;
    }
    if (!state.timerId && !state.rafId) {
      const waitMs = Math.max(16, STREAM_DOM_FLUSH_INTERVAL_MS - (now - state.lastFlushAt));
      state.timerId = bgSetTimeout(() => {
        state.timerId = null;
        if (typeof requestAnimationFrame === 'function' && (typeof document === 'undefined' || !document.hidden)) {
          state.rafId = requestAnimationFrame(() => {
            state.rafId = null;
            flushLLMStream(id);
          });
        } else {
          flushLLMStream(id);
        }
      }, waitMs);
    }
  }

  /**
   * Clear LLM stream UI accordion
   * @param {string} [containerId] - Optional container to clear; falls back to current stream target
   */
  function clearLLMStream(containerId) {
    const id = containerId || currentStreamContainerId;
    const state = streamDisplayBuffers.get(id);
    if (state) {
      if (state.timerId !== null) bgClearTimeout(state.timerId);
      if (state.rafId && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(state.rafId); } catch (_) {}
      }
      streamDisplayBuffers.delete(id);
    }
    const streamContent = typeof document !== 'undefined' ? document.getElementById(id) : null;
    if (streamContent) {
      streamContent.textContent = '';
    }
  }

  /**
   * Model-card optimal sampling defaults for agentic/tool-calling mode.
   * Modern reasoning & tool-calling families degrade (repetition loops / dropped
   * tool calls / HTTP 400 on kimi-k3) at greedy temperature=0.1.
   */
  function getAgenticSamplingParams(model) {
    const m = String(model || '').toLowerCase();
    if (m.includes('deepseek')) {
      return { temperature: 1.0, top_p: 0.95, repetition_penalty: 1.1 };
    }
    if (m.includes('kimi')) {
      // Kimi instant mode (thinking: disabled) requires temperature=0.6
      return { temperature: 0.6, top_p: 0.95 };
    }
    if (m.includes('minimax')) {
      // MiniMax model-card optimal sampling: temperature=1.0, top_p=0.95
      // (lower temperatures like 0.2 caused JSON corruption & lower recall in live benchmarks)
      return { temperature: 1.0, top_p: 0.95 };
    }
    if (m.includes('glm')) {
      return { temperature: 0.4, top_p: 0.95 };
    }
    if (m.includes('inkling') || m.includes('qwen3') || m.includes('qwen-3') || m.includes('gemma-4') || m.includes('gpt-oss')) {
      return { temperature: 0.6, top_p: 0.95 };
    }
    return { temperature: 0.2 };
  }

  // Per-(provider|model) cache of reasoning_effort support discovered via HTTP 400 fallback
  // Values: 'low' (downgraded from minimal) or 'none' (provider rejects reasoning_effort)
  const providerReasoningEffortCaps = new Map();

  function getReasoningEffortCapKey(provider, model) {
    return `${String(provider || '').toLowerCase()}|${String(model || '').toLowerCase()}`;
  }

  /**
   * Apply model-specific thinking/reasoning budget controls in both one-shot and
   * agentic modes. Applied unconditionally across all providers for Kimi and GLM
   * models so large protocols never overflow max_tokens in unbounded reasoning.
   */
  function applyModelThinkingParams(requestBody, model, provider, mode = 'agentic', opts = {}) {
    const m = String(model || '').toLowerCase();
    const isLocalOrCustom = isLocalOrCustomProvider(provider);

    if (m.includes('kimi')) {
      // Kimi instant mode avoids >70k-char reasoning overflow and runs ~15x faster;
      // Kimi/Ark API requires temperature=0.6 when thinking.type === 'disabled'.
      requestBody.thinking = { type: 'disabled' };
      requestBody.enable_thinking = false;
      requestBody.temperature = 0.6;
      return requestBody;
    }
    if (m.includes('glm')) {
      // GLM-5 on Volcengine Ark rejects thinking.type='disabled' with HTTP 400;
      // reasoning_effort='low' bounds reasoning cleanly (~10x faster, zero overflow).
      requestBody.reasoning_effort = 'low';
      return requestBody;
    }
    if (m.includes('minimax')) {
      // MiniMax ignores enable_thinking:false and emits <think> inside content unless
      // reasoning_split:true separates reasoning into reasoning_content/reasoning_details.
      // Use MiniMax recommended sampling (temperature=1.0, top_p=0.95) and bound thinking
      // via reasoning_effort='low' across all MiniMax M3/M4 models (MiniMax-M3.1 aliases to
      // M3.1-Flash and exhausts max_tokens without reasoning_effort; MiniMax-M4 times out at
      // 120s without reasoning_effort vs 37s with valid JSON when set to 'low').
      requestBody.reasoning_split = true;
      requestBody.temperature = (opts && opts.temperature !== undefined) ? opts.temperature : 1.0;
      if (requestBody.top_p === undefined) {
        requestBody.top_p = 0.95;
      }
      const cap = providerReasoningEffortCaps.get(getReasoningEffortCapKey(provider, model));
      if (cap !== 'none') {
        const requested = opts && opts.reasoningEffort ? String(opts.reasoningEffort).toLowerCase() : 'low';
        requestBody.reasoning_effort = (requested === 'minimal' && cap !== 'low') ? 'minimal' : 'low';
      }
      return requestBody;
    }
    if (isLocalOrCustom || provider === 'dataplan') {
      if (m.includes('inkling')) {
        requestBody.reasoning_effort = opts.reasoningEffort || (mode === 'agentic' ? 'medium' : 'low');
      } else if (m.includes('gpt-oss')) {
        requestBody.reasoning_effort = opts.reasoningEffort || 'low';
      } else {
        requestBody.enable_thinking = false;
        if (isLocalOrCustom) {
          requestBody.chat_template_kwargs = { enable_thinking: false };
        }
      }
    }
    return requestBody;
  }

  /**
   * Low-level OpenAI-compatible chat completion with optional `tools` / `tool_calls`.
   * Supports both SSE streaming (assembling fragmented delta.tool_calls by index)
   * and non-streaming JSON responses. Never sends `response_format` when `tools`
   * is provided, and returns `{ toolsUnsupported: true }` on HTTP 400/422 tool errors
   * so callers can fall back cleanly to one-shot `callTogetherAI()`.
   * @param {Object} params
   * @returns {Promise<Object>}
   */
  async function chatCompletion(params = {}) {
    const {
      messages = [],
      tools = null,
      toolChoice = 'auto',
      maxTokens,
      temperature,
      responseFormat,
      reasoningEffort,
      mode = 'agentic',
      signal,
      streamContainerId,
      onStreamDelta
    } = params;
    currentStreamContainerId = streamContainerId || '';
    lastLLMError = null;

    const provider = getSelectedProvider();
    const endpoint = getApiEndpoint();
    const apiKey = window.localStorage.getItem('togetherAPIKey');

    if (typeof window.providerConsentGiven === 'function' && !window.providerConsentGiven(provider)) {
      lastLLMError = 'No privacy consent for the selected cloud LLM provider';
      return { content: '', toolCalls: [], finishReason: null, model: null, toolsUnsupported: false, error: lastLLMError };
    }
    if (provider === 'together' && !apiKey) {
      lastLLMError = 'Missing Together.AI API key';
      return { content: '', toolCalls: [], finishReason: null, model: null, toolsUnsupported: false, error: lastLLMError };
    }

    const selectedModel = getSelectedModel();
    const headers = getApiHeaders(apiKey);
    const isLocalOrCustom = isLocalOrCustomProvider(provider);
    const REQUEST_TIMEOUT_MS = isLocalOrCustom ? 900000 : 180000;

    let response;
    let usedModel = selectedModel;
    let lastSentRequestBody = null;
    try {
      const resObj = await retryWithBackoff(async (model) => {
        if (signal?.aborted) {
          const err = new Error('Agent request cancelled by user');
          err.isUserAbort = true;
          throw err;
        }
        const sampling = getAgenticSamplingParams(model);
        const requestBody = {
          model: model,
          max_tokens: maxTokens || getDefaultMaxTokens(model),
          temperature: temperature !== undefined ? temperature : sampling.temperature,
          stream: true,
          stream_options: { include_usage: true },
          messages: messages
        };
        if (temperature === undefined) {
          if (sampling.top_p !== undefined) requestBody.top_p = sampling.top_p;
          if (sampling.repetition_penalty !== undefined) requestBody.repetition_penalty = sampling.repetition_penalty;
        }
        applyModelThinkingParams(requestBody, model, provider, mode, { reasoningEffort, temperature });
        if (Array.isArray(tools) && tools.length > 0) {
          requestBody.tools = tools;
          requestBody.tool_choice = toolChoice || 'auto';
        } else if (responseFormat && typeof responseFormat === 'object') {
          requestBody.response_format = responseFormat;
        }

        lastSentRequestBody = requestBody;
        return await sendOpenAIChatWithFallback({
          endpoint,
          headers,
          requestBody,
          provider,
          model,
          requestTimeoutMs: REQUEST_TIMEOUT_MS,
          signal,
          abortMessage: 'Agent request cancelled by user'
        });
      }, selectedModel, 2, 2000);
      response = resObj.response;
      usedModel = resObj.model;
      lastUsedModel = usedModel;
      recordCallTelemetry({
        provider,
        mode,
        modelRequested: selectedModel,
        modelUsed: usedModel,
        apiParams: extractSafeApiParams(lastSentRequestBody, usedModel),
        chunking: { required: false, chunkCount: 1, chunkSizes: [] }
      });
    } catch (outerErr) {
      if (outerErr?.isUserAbort || signal?.aborted) {
        return {
          content: '',
          reasoningChars: 0,
          toolCalls: [],
          finishReason: 'aborted',
          model: usedModel,
          toolsUnsupported: false,
          aborted: true,
          error: 'Agent request cancelled by user'
        };
      }
      throw outerErr;
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      const toolsUnsupported = Boolean(
        Array.isArray(tools) && tools.length > 0 &&
        (response.status === 400 || response.status === 422) &&
        /tool|function|choice|unsupported|not supported/i.test(errorText)
      );
      lastLLMError = `${provider} API error: ${response.status} - ${errorText}`;
      return {
        content: '',
        reasoningChars: 0,
        toolCalls: [],
        finishReason: null,
        model: usedModel,
        toolsUnsupported,
        error: lastLLMError
      };
    }

    const contentType = (response.headers && typeof response.headers.get === 'function')
      ? String(response.headers.get('content-type') || '').toLowerCase()
      : '';

    let content = '';
    let reasoningChars = 0;
    let finishReason = null;
    let usage = null;

    const finalizeToolCalls = (rawList) => {
      return rawList.map((tc, idx) => {
        const argsText = typeof tc.argumentsText === 'string' ? tc.argumentsText : '';
        let parsedArgs = null;
        let parseError = null;
        if (argsText.trim()) {
          try {
            parsedArgs = JSON.parse(argsText);
          } catch (e) {
            const repaired = repairJSON(argsText);
            if (repaired) {
              try {
                parsedArgs = JSON.parse(repaired);
              } catch (e2) {
                parseError = e2.message || e.message;
              }
            } else {
              parseError = e.message;
            }
          }
        } else {
          parsedArgs = {};
        }
        return {
          id: tc.id || `call_${idx + 1}`,
          name: tc.name || '',
          argumentsText: argsText,
          arguments: parsedArgs,
          parseError
        };
      });
    };

    // Handle servers that reply with a single non-streaming JSON body for tool calls
    if (contentType.includes('application/json') || !response.body || typeof response.body.getReader !== 'function') {
      const data = typeof response.json === 'function' ? await response.json() : JSON.parse(await response.text());
      const choice = data?.choices?.[0];
      const msg = choice?.message || {};
      content = typeof msg.content === 'string' ? msg.content : '';
      reasoningChars = typeof msg.reasoning_content === 'string' ? msg.reasoning_content.length : 0;
      if (!reasoningChars && Array.isArray(msg.reasoning_details)) {
        reasoningChars = msg.reasoning_details.reduce((s, d) => s + String(d?.text || '').length, 0);
      }
      if (data?.usage && typeof data.usage === 'object') {
        usage = data.usage;
        recordCallTelemetry({ usage: { ...usage } });
      }
      finishReason = choice?.finish_reason || null;
      const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls.map((tc, idx) => ({
        id: tc.id || `call_${idx + 1}`,
        name: tc.function?.name || tc.name || '',
        argumentsText: typeof tc.function?.arguments === 'string'
          ? tc.function.arguments
          : JSON.stringify(tc.function?.arguments || {})
      })) : [];
      if (content) appendToLLMStream(content);
      return {
        content,
        reasoningChars,
        toolCalls: finalizeToolCalls(rawCalls),
        finishReason,
        model: usedModel,
        usage,
        toolsUnsupported: false
      };
    }

    // Standard SSE stream via shared consumer (idle timeout + wall-clock cap + loop guard)
    const streamRes = await consumeOpenAISseStream(response, {
      provider,
      maxTokens: maxTokens || getDefaultMaxTokens(usedModel),
      maxStreamTotalChars: params.maxStreamTotalChars,
      idleTimeoutMs: params.streamIdleTimeoutMs || (isLocalOrCustom ? 300000 : 120000),
      maxWallMs: params.maxTurnWallMs || (isLocalOrCustom ? 420000 : 300000),
      signal,
      abortMessage: 'Agent request cancelled by user',
      throwOnAbort: false,
      showReasoningHeaders: false,
      collectToolCalls: true,
      onStreamDelta,
      logPrefix: '[Datamap LLM] Agent'
    });
    content = streamRes.content;
    reasoningChars = streamRes.reasoningChars;
    finishReason = streamRes.finishReason;
    usage = streamRes.usage;
    if (usage && typeof usage === 'object') {
      recordCallTelemetry({ usage: { ...usage } });
    }

    if (streamRes.aborted) {
      lastLLMError = streamRes.timeoutError || 'Agent request cancelled by user';
      return {
        content,
        reasoningChars,
        toolCalls: [],
        finishReason: 'aborted',
        model: usedModel,
        toolsUnsupported: false,
        aborted: true,
        error: lastLLMError
      };
    }
    if (streamRes.streamGuardTripped) {
      lastLLMError = streamRes.timeoutError;
      return {
        content,
        reasoningChars,
        toolCalls: streamRes.streamGuardTripped.reason === 'repetition_loop' ? [] : finalizeToolCalls(streamRes.rawToolCalls),
        finishReason: finishReason || streamRes.streamGuardTripped.reason,
        streamGuardTripped: streamRes.streamGuardTripped.reason,
        model: usedModel,
        usage,
        toolsUnsupported: false,
        error: lastLLMError
      };
    }
    if (streamRes.timedOut) {
      lastLLMError = streamRes.timeoutError;
      return {
        content,
        reasoningChars,
        toolCalls: finalizeToolCalls(streamRes.rawToolCalls),
        finishReason: finishReason || 'timeout',
        model: usedModel,
        usage,
        toolsUnsupported: false,
        error: lastLLMError
      };
    }

    const orderedCalls = streamRes.rawToolCalls;

    // Fallback for local runtimes (e.g. LM Studio MLX with Inkling-2) that emit inline
    // `<|content_invoke_tool_json|>{"name":"...","args":{...}}<|end_message|>` in `content`
    // instead of structured `delta.tool_calls`.
    if (orderedCalls.length === 0 && content.includes('<|content_invoke_tool_json|>')) {
      const inlineRegex = /<\|content_invoke_tool_json\|>([\s\S]*?)(?:<\|end_message\|>|$)/gi;
      let m;
      while ((m = inlineRegex.exec(content)) !== null) {
        const rawJson = extractBalancedJsonObject(m[1]) || m[1].trim();
        let obj = null;
        try {
          obj = JSON.parse(rawJson);
        } catch (_) {
          // Repair minor 1-char trailing brace typos emitted by local MLX/GGUF models (e.g. Inkling-2)
          const repaired = tryParseJsonResponse(rawJson);
          if (repaired && repaired.parsed && typeof repaired.parsed === 'object') {
            obj = repaired.parsed;
          }
        }
        if (obj && typeof obj.name === 'string') {
          orderedCalls.push({
            id: `inline_call_${orderedCalls.length + 1}`,
            name: obj.name,
            argumentsText: JSON.stringify(obj.args || obj.arguments || {})
          });
        }
      }
    }

    return {
      content,
      reasoningChars,
      toolCalls: finalizeToolCalls(orderedCalls),
      finishReason,
      model: usedModel,
      usage,
      toolsUnsupported: false
    };
  }

  // Export public API
  window.Elab2ArcLLM = {
    getSelectedModel: getSelectedModel,
    getAgenticSamplingParams: getAgenticSamplingParams,
    applyModelThinkingParams: applyModelThinkingParams,
    getModelContextWindow: getModelContextWindow,
    getModelMaxOutputTokens: getModelMaxOutputTokens,
    getDefaultMaxTokens: getDefaultMaxTokens,
    estimateTokens: estimateTokens,
    chunkProtocolText: chunkProtocolText,
    splitByParagraphs: splitByParagraphs,
    splitBySentences: splitBySentences,
    mergeChunkResults: mergeChunkResults,
    callTogetherAI: callTogetherAI,
    chatCompletion: chatCompletion,
    tryParseJsonResponse: tryParseJsonResponse,
    repairJSON: repairJSON,
    repairMalformedJsonOutsideStrings: repairMalformedJsonOutsideStrings,
    recoverTruncatedJson: recoverTruncatedJson,
    detectDegenerateRepetition: detectDegenerateRepetition,
    stripThinkingBlocks: stripThinkingBlocks,
    get lastUsedModel() { return lastUsedModel; },
    getLastUsedModel: () => lastUsedModel,
    getLastCallTelemetry: getLastCallTelemetry,
    resetLastCallTelemetry: resetLastCallTelemetry,
    getLastLLMError: () => lastLLMError,
    getLastModelFallback: getLastModelFallback,
    onModelFallback: onModelFallback,
    // Shared Community Daily Token Pool API
    COMMUNITY_QUOTA_DEFAULTS: COMMUNITY_QUOTA_DEFAULTS,
    getCommunityQuotaDefaults: getCommunityQuotaDefaults,
    getCommunityQuota: getCommunityQuota,
    onCommunityQuota: onCommunityQuota,
    fetchCommunityQuota: fetchCommunityQuota,
    parseCommunityQuotaHeaders: parseCommunityQuotaHeaders,
    parseCommunityQuotaSseComment: parseCommunityQuotaSseComment,
    formatCommunityQuotaSummary: formatCommunityQuotaSummary,
    generateDatamapFromLLM: generateDatamapFromLLM,
    parseProtocolToDatamap: parseProtocolToDatamap,
    appendToLLMStream: appendToLLMStream,
    flushLLMStream: flushLLMStream,
    hasPendingLLMStream: hasPendingLLMStream,
    clearLLMStream: clearLLMStream,
    // API Provider functions
    getSelectedProvider: getSelectedProvider,
    getFallbackModels: getFallbackModels,
    getApiEndpoint: getApiEndpoint,
    getApiHeaders: getApiHeaders,
    requiresApiKey: requiresApiKey,
    API_PROVIDERS: API_PROVIDERS,
    // Graph builder helper (delegates to bounded Elab2ArcGraph when loaded)
    buildProcessGraphData: function(llmData) {
      if (typeof window !== 'undefined' && window.Elab2ArcGraph && typeof window.Elab2ArcGraph.buildProcessGraphModel === 'function') {
        return window.Elab2ArcGraph.buildProcessGraphModel(llmData, { htmlTooltips: false });
      }
      const nodes = [];
      const edges = [];
      let nodeId = 0;
      const sampleNodeIds = Object.create(null);
      const outputNodeIds = Object.create(null);

      if (llmData.samples) {
        llmData.samples.forEach((sample, idx) => {
          const id = 'sample_' + idx;
          sampleNodeIds[sample.name] = id;
          const tooltipParts = [];
          if (sample.organism) tooltipParts.push('Organism: ' + sample.organism);
          if (sample.characteristics && sample.characteristics.length) {
            tooltipParts.push('Characteristics:\n' + sample.characteristics.map(c =>
              '• ' + c.category + ': ' + c.value + (c.unit ? ' ' + c.unit : '')
            ).join('\n'));
          }
          nodes.push({
            id: id, label: sample.name || 'Sample', shape: 'dot',
            color: { background: '#28a745', border: '#1e7e34' },
            font: { color: '#fff', size: 14 },
            title: tooltipParts.join('\n') || undefined, size: 20
          });
        });
      }

      if (llmData.protocols) {
        llmData.protocols.forEach((protocol, pIdx) => {
          const pid = 'protocol_' + pIdx;
          const paramTooltip = protocol.parameters && protocol.parameters.length
            ? 'Parameters:\n' + protocol.parameters.map(p =>
                '• ' + p.name + ': ' + (Array.isArray(p.value) ? p.value.join(' | ') + ' (per row)' : (p.value || '-')) + (p.unit ? ' ' + p.unit : '')
              ).join('\n')
            : undefined;

          nodes.push({
            id: pid, label: protocol.name || 'Protocol', shape: 'box',
            color: { background: '#0d6efd', border: '#0a58ca' },
            font: { color: '#fff', size: 14 },
            title: paramTooltip, margin: 10
          });

          if (protocol.inputs) {
            protocol.inputs.forEach((inputName) => {
              const sourceId = sampleNodeIds[inputName] || outputNodeIds[inputName];
              if (sourceId) {
                edges.push({ from: sourceId, to: pid, label: 'input', arrows: 'to', color: { color: '#6c757d' }, font: { size: 10 } });
              } else {
                const adHocId = 'input_' + (nodeId++);
                nodes.push({ id: adHocId, label: inputName, shape: 'ellipse', color: { background: '#6f42c1', border: '#59359a' }, font: { color: '#fff', size: 12 } });
                edges.push({ from: adHocId, to: pid, label: 'input', arrows: 'to', color: { color: '#6c757d' }, font: { size: 10 } });
              }
            });
          }

          if (protocol.outputs) {
            protocol.outputs.forEach((outputName) => {
              let oid = outputNodeIds[outputName];
              if (!oid) {
                oid = 'output_' + (nodeId++);
                outputNodeIds[outputName] = oid;
                nodes.push({ id: oid, label: outputName, shape: 'diamond', color: { background: '#fd7e14', border: '#e56b0a' }, font: { color: '#fff', size: 12 }, size: 18 });
              }
              edges.push({ from: pid, to: oid, label: 'output', arrows: 'to', color: { color: '#6c757d' }, font: { size: 10 } });
            });
          }
        });
      }

      return { nodes, edges };
    }
  };

})(window);
