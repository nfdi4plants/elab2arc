// @ts-check
/**
 * Pure DOM-free Entry LLM / Agentic / Edge-OCR Extraction Runner (Phase 5).
 *
 * Centralizes per-entry AI protocol extraction inside `processExperiment`:
 * - Preview-cache provider/model/aiMode validation (`doesPreviewCacheMatch`)
 * - Auto vs. Agentic vs. One-Shot mode routing (`selectExtractionMode`)
 * - Attachment PDF/Image Edge OCR enrichment
 * - DMP guidance resolution (memfs ARC DMP or pending launch fragment)
 * - Steering + AbortSignal cancellation across every async stage
 * - Guaranteed `onBeforeLlm` / `onAfterLlm` lifecycle bracketing
 *
 * Strict invariants:
 * - Zero `document.*` / `localStorage` access
 * - Never embeds credentials in logs or traces (forwards `extraSecrets` for redaction)
 * - 100% Node-testable without a browser
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcEntryExtraction = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (/** @type {any} */ root) {
  'use strict';

  /**
   * @typedef {Object} LlmExecutionConfig
   * @property {boolean} enabled
   * @property {string} [provider]
   * @property {string} [modelRequested]
   * @property {string} [aiMode]
   * @property {{ aiMode?: string, explicitAgentOn?: boolean, explicitOneShotOff?: boolean }} [aiFlags]
   */

  /**
   * @typedef {Object} EntryExtractionResult
   * @property {'disabled' | 'cached' | 'empty' | 'extracted' | 'stopped' | 'failed'} status
   * @property {'none' | 'cached' | 'agentic' | 'oneshot'} mode
   * @property {any} llmData
   * @property {any} agentReport
   * @property {any} agentTrace
   * @property {any} [llmTelemetry]
   * @property {boolean} [llmStoppedByUser]
   * @property {string} failReason
   * @property {number} ocrCharsAdded
   * @property {any} autoAgentInfo
   */

  /**
   * Create a canonical user-abort Error matching core's AbortError contract.
   * @param {string} [message]
   * @returns {Error & { isUserAbort: boolean }}
   */
  function makeAbortError(message = 'Stopped by user') {
    const err = /** @type {Error & { isUserAbort: boolean }} */ (new Error(message));
    err.name = 'AbortError';
    err.isUserAbort = true;
    return err;
  }

  const MAX_PREVIEW_CACHE_ENTRIES = 12;

  /**
   * Fast deterministic dual-lane FNV-1a hash of normalized protocol text so
   * edited entries never reuse stale preview cache extractions.
   * @param {string} text
   * @returns {string}
   */
  function hashProtocolText(text) {
    const s = String(text ?? '').replace(/\r\n/g, '\n').trim();
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= (c + ((i & 0xff) << 1));
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `${s.length}:${h1.toString(16)}:${h2.toString(16)}`;
  }

  /**
   * Compute canonical content hash for an eLabFTW entry (body after stripDownloadPhp + extra fields).
   * Identical in Preview and Conversion so pre-conversion caches hit even when uploads rewrite URLs,
   * while any edit to body or extra_fields invalidates the cache immediately.
   * @param {string} cleanedBody
   * @param {any} [metadataDecoded]
   * @returns {string}
   */
  function computeEntryContentHash(cleanedBody, metadataDecoded = null) {
    let extra = '';
    if (metadataDecoded && typeof metadataDecoded === 'object') {
      try { extra = JSON.stringify(metadataDecoded); } catch (_) { extra = ''; }
    }
    return hashProtocolText(`${String(cleanedBody ?? '')}\n${extra}`);
  }

  /**
   * Normalize entry type label into canonical 'experiment' | 'resource'.
   * @param {string} [entryType]
   * @returns {'experiment' | 'resource'}
   */
  function normalizeEntryType(entryType) {
    return /res|item/i.test(String(entryType || '')) ? 'resource' : 'experiment';
  }

  /**
   * Normalize eLabFTW instance URL so trailing slashes or /api/v2 differences match cleanly.
   * @param {string} [instance]
   * @returns {string}
   */
  function normalizeInstanceKey(instance) {
    return String(instance || '')
      .trim()
      .toLowerCase()
      .replace(/\/api\/v2\/?$/i, '')
      .replace(/\/+$/, '');
  }

  /**
   * Build composite preview-cache key isolating instance, entryType, and entry ID.
   * @param {{ id: string | number, entryType?: string, instance?: string }} opts
   * @returns {string}
   */
  function makePreviewCacheKey(opts) {
    const idStr = String(opts?.id ?? '').trim();
    if (!idStr) return '';
    return `${normalizeInstanceKey(opts?.instance)}|${normalizeEntryType(opts?.entryType)}|${idStr}`;
  }

  /**
   * Resolve a preview cache entry by composite key (instance|entryType|id), with safe
   * fallback when instance/type is omitted by older UI callers or legacy unit tests.
   * Never mixes experiment and resource entries with the same numeric ID.
   * @param {Record<string, any> | null | undefined} cache
   * @param {{ id: string | number, entryType?: string, instance?: string }} opts
   * @returns {{ key: string, entry: any } | null}
   */
  function findPreviewCacheEntry(cache, opts) {
    if (!cache || typeof cache !== 'object') return null;
    const idStr = String(opts?.id ?? '').trim();
    if (!idStr) return null;
    const hasType = Boolean(opts?.entryType);
    const hasInstance = Boolean(opts?.instance && String(opts.instance).trim());
    const normType = normalizeEntryType(opts?.entryType);
    const normInst = normalizeInstanceKey(opts?.instance);

    if (hasType || hasInstance) {
      const exactKey = `${normInst}|${normType}|${idStr}`;
      if (cache[exactKey]) return { key: exactKey, entry: cache[exactKey] };
    }

    // If instance wasn't passed (e.g. table render / openPreviewGraph), match any instance for that type+id
    if (!hasInstance) {
      const suffix = hasType ? `|${normType}|${idStr}` : `|${idStr}`;
      let bestKey = '';
      let bestEntry = null;
      let bestTs = -1;
      for (const k of Object.keys(cache)) {
        if (!k.endsWith(suffix)) continue;
        const entry = cache[k];
        if (!entry) continue;
        const ts = Number(entry.timestamp) || 0;
        if (ts >= bestTs) {
          bestTs = ts;
          bestKey = k;
          bestEntry = entry;
        }
      }
      if (bestEntry) return { key: bestKey, entry: bestEntry };
    }

    // Legacy plain-id fallback (only if entryType matches or is unstamped, and instance matches or is unstamped)
    const legacy = cache[idStr];
    if (legacy) {
      if (hasType && legacy.entryType && normalizeEntryType(legacy.entryType) !== normType) return null;
      if (hasInstance && legacy.instance && normalizeInstanceKey(legacy.instance) !== normInst) return null;
      return { key: idStr, entry: legacy };
    }
    return null;
  }

  /**
   * Evict oldest entries from _previewLLMCache so large batches don't retain unbounded memory.
   * @param {Record<string, any> | null | undefined} cache
   * @param {number} [maxEntries]
   * @returns {number} Number of evicted entries
   */
  function prunePreviewCache(cache, maxEntries = MAX_PREVIEW_CACHE_ENTRIES) {
    if (!cache || typeof cache !== 'object') return 0;
    const limit = Math.max(1, Number(maxEntries) || MAX_PREVIEW_CACHE_ENTRIES);
    const keys = Object.keys(cache);
    if (keys.length <= limit) return 0;
    keys.sort((a, b) => (Number(cache[a]?.timestamp) || 0) - (Number(cache[b]?.timestamp) || 0));
    const toRemove = keys.length - limit;
    for (let i = 0; i < toRemove; i++) {
      delete cache[keys[i]];
    }
    return toRemove;
  }

  /**
   * Fail-closed check verifying whether a cached pre-conversion preview matches
   * the active LLM provider, model, aiMode, entry identity, and protocol content hash.
   * @param {any} cached
   * @param {LlmExecutionConfig | null | undefined} llmConfig
   * @param {{ markdown?: string, contentHash?: string, entryType?: string, instance?: string, requireContentHash?: boolean } | null} [expectedContext]
   * @returns {boolean}
   */
  function doesPreviewCacheMatch(cached, llmConfig, expectedContext = null) {
    if (!cached || !cached.llmData || !llmConfig || !llmConfig.enabled) return false;
    if (!cached.provider || !cached.model) return false;
    if (cached.provider !== llmConfig.provider) return false;
    if (String(cached.model).toLowerCase() !== String(llmConfig.modelRequested || '').toLowerCase()) return false;
    if (cached.aiMode && llmConfig.aiMode && cached.aiMode !== llmConfig.aiMode) return false;

    if (expectedContext && typeof expectedContext === 'object') {
      if (expectedContext.entryType && cached.entryType &&
          normalizeEntryType(cached.entryType) !== normalizeEntryType(expectedContext.entryType)) {
        return false;
      }
      if (expectedContext.instance && cached.instance &&
          normalizeInstanceKey(cached.instance) !== normalizeInstanceKey(expectedContext.instance)) {
        return false;
      }
      const expectedHash = expectedContext.contentHash
        || (expectedContext.markdown != null ? hashProtocolText(expectedContext.markdown) : '');
      if (cached.contentHash) {
        if (!expectedHash || cached.contentHash !== expectedHash) return false;
      } else if (expectedContext.requireContentHash) {
        return false;
      }
    }
    return true;
  }

  /**
   * Resolve whether to run agentic tool-use extraction or one-shot extraction.
   * @param {Object} opts
   * @param {boolean} opts.agentAvailable
   * @param {boolean} [opts.explicitAgentOn=false]
   * @param {boolean} [opts.explicitOneShotOff=false]
   * @param {string} [opts.protocolText='']
   * @param {((text: string) => { recommended?: boolean, summary?: string } | null) | null} [opts.shouldAutoUseAgentic]
   * @returns {{ mode: 'agentic' | 'oneshot', autoAgentInfo: { recommended?: boolean, summary?: string } | null }}
   */
  function selectExtractionMode(opts) {
    const {
      agentAvailable,
      explicitAgentOn = false,
      explicitOneShotOff = false,
      protocolText = '',
      shouldAutoUseAgentic = null
    } = opts || {};

    let autoAgentInfo = null;
    if (agentAvailable && !explicitAgentOn && !explicitOneShotOff && typeof shouldAutoUseAgentic === 'function') {
      const check = shouldAutoUseAgentic(protocolText);
      if (check && check.recommended) {
        autoAgentInfo = check;
      }
    }
    const mode = (agentAvailable && (explicitAgentOn || autoAgentInfo)) ? 'agentic' : 'oneshot';
    return { mode, autoAgentInfo };
  }

  /**
   * Decide whether preview cache reuse must be bypassed (e.g. Improve mode,
   * post-conversion refinement, or explicit bypass flag).
   * @param {{ bypassPreviewCache?: boolean, existingDraft?: any, refinementInstruction?: string } | null | undefined} opts
   * @returns {boolean}
   */
  function shouldBypassPreviewCache(opts) {
    if (!opts || typeof opts !== 'object') return false;
    if (opts.bypassPreviewCache) return true;
    if (opts.existingDraft && typeof opts.existingDraft === 'object') return true;
    if (String(opts.refinementInstruction || '').trim().length > 0) return true;
    return false;
  }

  /**
   * Resolve effective learned user preferences block from explicit argument or session store.
   * @param {string} [learnedPreferences='']
   * @param {any} [sessionStore=null]
   * @returns {string}
   */
  function resolveEffectiveLearnedPreferences(learnedPreferences = '', sessionStore = null) {
    const explicit = String(learnedPreferences || '').trim();
    if (explicit) return explicit;
    const store = sessionStore || (/** @type {any} */ (root) && /** @type {any} */ (root).Elab2ArcAgentSessionStore) || null;
    if (store && typeof store.buildLearnedPreferencesPromptBlock === 'function') {
      try {
        return String(store.buildLearnedPreferencesPromptBlock() || '').trim();
      } catch (_) {}
    }
    return '';
  }

  /**
   * Compactly serialize an existing draft for the one-shot fallback prompt.
   * @param {any} existingDraft
   * @param {number} [maxChars=12000]
   * @returns {string}
   */
  function compactDraftJsonForOneShot(existingDraft, maxChars = 12000) {
    if (!existingDraft || typeof existingDraft !== 'object') return '';
    try {
      /** @type {(v: any) => any} */
      const strip = (v) => {
        if (Array.isArray(v)) return v.map(strip);
        if (!v || typeof v !== 'object') return v;
        /** @type {Record<string, any>} */
        const out = {};
        for (const [k, val] of Object.entries(v)) {
          if (k.startsWith('_')) continue;
          out[k] = strip(val);
        }
        return out;
      };
      const serialized = JSON.stringify(strip(existingDraft));
      if (serialized.length <= maxChars) return serialized;
      return `${serialized.slice(0, Math.max(200, maxChars - 26))} /* ... truncated ... */`;
    } catch (_) {
      return '';
    }
  }

  /**
   * Append concise Improve-mode existing draft, refinement instruction, and learned
   * preferences to protocol text for the one-shot fallback path.
   * @param {string} protocolText
   * @param {{ existingDraft?: any, refinementInstruction?: string, learnedPreferences?: string }} [opts]
   * @returns {string}
   */
  function appendRefinementAppendixForOneShot(protocolText, opts = {}) {
    const baseText = String(protocolText ?? '');
    const sections = [];
    const prefs = String(opts?.learnedPreferences || '').trim();
    if (prefs) {
      const boundedPrefs = prefs.length > 1500 ? `${prefs.slice(0, 1499)}…` : prefs;
      sections.push(
        /^##\s+/m.test(boundedPrefs)
          ? boundedPrefs
          : `## Learned User Preferences (from previous conversions)\nFollow these user-specified rules whenever applicable:\n${boundedPrefs}`
      );
    }
    const compactDraft = opts?.existingDraft ? compactDraftJsonForOneShot(opts.existingDraft, 12000) : '';
    if (compactDraft) {
      sections.push([
        '## Existing Conversion Draft (Improve / Refine on top of this)',
        'Preserve accurate existing samples, protocols, parameters, and factors rather than restarting from scratch; fix omissions/errors and apply user instructions below.',
        'BEGIN EXISTING DRAFT JSON',
        compactDraft,
        'END EXISTING DRAFT JSON'
      ].join('\n'));
    }
    const instr = String(opts?.refinementInstruction || '').trim();
    if (instr) {
      sections.push([
        '## User Refinement Instruction (Highest Priority)',
        'Apply the following user feedback directly on top of the conversion:',
        instr
      ].join('\n'));
    }
    if (sections.length === 0) return baseText;
    return baseText ? `${baseText}\n\n${sections.join('\n\n')}` : sections.join('\n\n');
  }

  /** @param {any} ctx */
  async function enrichMarkdownWithEdgeOcr(ctx) {
    const { markdown, assayId, baseProgress, datasetPath, fs, edgeOcr, signal, emitInfo, checkAborted } = ctx;
    let protocolTextForLlm = markdown;
    let ocrCharsAdded = 0;
    try {
      if (
        edgeOcr &&
        typeof edgeOcr.extractContextFromAttachments === 'function' &&
        typeof edgeOcr.isOcrCandidate === 'function' &&
        fs &&
        datasetPath &&
        fs.existsSync(datasetPath)
      ) {
        const dsFiles = fs.readdirSync(datasetPath)
          .filter((/** @type {string} */ fname) => edgeOcr.isOcrCandidate(fname))
          .map((/** @type {string} */ fname) => ({
            name: fname,
            path: `${datasetPath}/${fname}`,
            getData: async () => fs.readFileSync(`${datasetPath}/${fname}`)
          }));
        if (dsFiles.length > 0) {
          emitInfo(`🔎 Running edge PDF/OCR on ${dsFiles.length} attachment(s) for: <b>${assayId}</b>`, baseProgress + 0.32);
          const ocrRes = await edgeOcr.extractContextFromAttachments(dsFiles);
          checkAborted();
          if (ocrRes && ocrRes.text) {
            protocolTextForLlm = `${markdown}\n\n${ocrRes.text}`;
            ocrCharsAdded = ocrRes.text.length;
            console.log(`[EdgeOCR] Added ${ocrRes.text.length} chars from ${ocrRes.items.length} attachment(s) to LLM context`);
          }
        }
      }
    } catch (ocrErr) {
      if (/** @type {any} */ (ocrErr)?.isUserAbort || (signal && signal.aborted)) throw ocrErr;
      const msg = ocrErr instanceof Error ? ocrErr.message : String(ocrErr);
      console.warn('[EdgeOCR] Attachment OCR skipped:', msg);
    }
    return { protocolTextForLlm, ocrCharsAdded };
  }

  /** @param {any} ctx */
  function resolveDmpGuidanceForAgent(ctx) {
    const { dmpBridge, fs, gitRoot, pendingLaunchDmp } = ctx;
    let dmpGuidance = null;
    try {
      if (dmpBridge && typeof dmpBridge.readArcDmpFromMemfs === 'function') {
        const dmpInfo = dmpBridge.readArcDmpFromMemfs({ fsImpl: fs, repoRoot: gitRoot });
        if (dmpInfo && dmpInfo.found && dmpInfo.guidance) {
          dmpGuidance = dmpInfo.guidance;
          console.log(`[DMP] Injecting DMP guidance from ${dmpInfo.path}:`, dmpGuidance.activeStandards);
        } else if (pendingLaunchDmp && typeof dmpBridge.extractDmpGuidanceForAgent === 'function') {
          dmpGuidance = dmpBridge.extractDmpGuidanceForAgent(pendingLaunchDmp);
          if (dmpGuidance) {
            console.log('[DMP] Injecting DMP guidance from launch #dmp fragment:', dmpGuidance.activeStandards);
          }
        }
      }
    } catch (dmpErr) {
      const msg = dmpErr instanceof Error ? dmpErr.message : String(dmpErr);
      console.warn('[DMP] Failed to read ARC DMP guidance:', msg);
    }
    return dmpGuidance;
  }

  /** @param {any} ctx */
  async function executeAgenticExtractionPath(ctx) {
    const {
      agent, assayId, baseProgress, autoAgentInfo, dmpBridge, fs, gitRoot, pendingLaunchDmp,
      protocolTextForLlm, protocolMetadata, existingDraft, refinementInstruction,
      effectiveLearnedPreferences, signal, createAbortError, fetchLinkedEntry, extraSecrets,
      emitInfo, emitToast, checkAborted, onAgentStart, onAgentEnd, onAgentEvent
    } = ctx;

    if (autoAgentInfo) {
      const noticeText = `Auto-enabling Agentic Mode for ${assayId} (${autoAgentInfo.summary}) — using SwateDB/OLS4 grounding & live ISA workspace. Toggle Agentic Mode off to force One-Shot.`;
      emitInfo(
        `<b>Auto-enabling Agentic Mode</b> for <b>${assayId}</b> (${autoAgentInfo.summary}) — using SwateDB/OLS4 grounding &amp; live ISA workspace. <span class="text-muted">(Toggle Agentic Mode off to force One-Shot.)</span>`,
        baseProgress + 0.34
      );
      emitToast(noticeText, 'info');
    }
    emitInfo(`🧠 Running agentic tool_use extraction (SwateDB/OLS4 + ISA check) for: <b>${assayId}</b>`, baseProgress + 0.35);

    const dmpGuidance = resolveDmpGuidanceForAgent({ dmpBridge, fs, gitRoot, pendingLaunchDmp });
    const steering = typeof agent.createSteeringController === 'function' ? agent.createSteeringController() : null;
    if (typeof onAgentStart === 'function') onAgentStart({ steering });

    checkAborted();
    const onBatchAbortStopSteering = () => {
      try { if (steering && typeof steering.stop === 'function') steering.stop(); } catch (_) {}
    };
    if (signal && steering) signal.addEventListener('abort', onBatchAbortStopSteering, { once: true });

    let agentRes;
    try {
      agentRes = await agent.runExtractionAgent({
        protocolText: protocolTextForLlm,
        metadata: protocolMetadata,
        dmpGuidance,
        existingDraft,
        refinementInstruction,
        learnedPreferences: effectiveLearnedPreferences,
        steering,
        signal,
        onEvent: (/** @type {any} */ ev) => {
          if (typeof onAgentEvent === 'function') onAgentEvent(ev);
          if (dmpBridge && typeof dmpBridge.recordLiveAgentEvent === 'function') {
            dmpBridge.recordLiveAgentEvent(ev);
          }
        },
        context: typeof fetchLinkedEntry === 'function' ? { fetchLinkedEntry } : undefined,
        extraSecrets
      });
    } finally {
      if (signal && steering) signal.removeEventListener('abort', onBatchAbortStopSteering);
      if (typeof onAgentEnd === 'function') onAgentEnd();
    }

    if (signal && signal.aborted) throw createAbortError('Stopped by user');

    const llmData = agentRes ? agentRes.llmData : null;
    const agentReport = agentRes ? agentRes.report : null;
    let llmStoppedByUser = false;

    if (agentReport && agentReport.aborted) {
      llmStoppedByUser = true;
      emitInfo(
        llmData
          ? `⏹ LLM stopped by user — using latest extracted draft to update ARC &amp; DataHub for: <b>${assayId}</b>`
          : `⏹ LLM stopped by user — skipping remaining LLM progress and updating ARC &amp; DataHub directly for: <b>${assayId}</b>`,
        baseProgress + 0.39
      );
    } else if (agentReport && agentReport.completedFromCachedDraft && llmData) {
      const savedNotice = `Saved last valid agent draft for ${assayId} (turn limit reached — nothing lost). You can re-run to continue refining it.`;
      emitInfo(
        `💾 <b>Saved last valid agent draft</b> for <b>${assayId}</b> (turn limit reached — nothing lost; re-run anytime to continue refining).`,
        baseProgress + 0.39
      );
      emitToast(savedNotice, 'info');
    }
    const agentTrace = (agentReport && typeof agent.compactAgentTrace === 'function')
      ? agent.compactAgentTrace(agentReport, extraSecrets)
      : null;
    return { llmData, agentReport, agentTrace, llmStoppedByUser };
  }

  /** @param {any} ctx */
  async function executeOneShotExtractionPath(ctx) {
    const {
      llm, agent, llmConfig, assayId, baseProgress, protocolTextForLlm, protocolMetadata,
      existingDraft, refinementInstruction, effectiveLearnedPreferences, signal,
      emitInfo, checkAborted, onAgentStart, onAgentEnd, onAgentEvent
    } = ctx;

    checkAborted();
    const oneShotAc = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let oneShotStoppedByUser = false;
    const onBatchAbortStopOneShot = () => {
      try { if (oneShotAc && !oneShotAc.signal.aborted) oneShotAc.abort(); } catch (_) {}
    };
    if (signal && oneShotAc) {
      if (signal.aborted) onBatchAbortStopOneShot();
      else signal.addEventListener('abort', onBatchAbortStopOneShot, { once: true });
    }
    const onStopLlm = () => {
      oneShotStoppedByUser = true;
      try { if (oneShotAc && !oneShotAc.signal.aborted) oneShotAc.abort(); } catch (_) {}
    };
    if (typeof onAgentStart === 'function') onAgentStart({ steering: null, onStopLlm });

    const emitOneShot = (/** @type {any} */ ev) => {
      if (typeof onAgentEvent === 'function') onAgentEvent(ev);
    };
    const selectedModel = llmConfig.modelRequested || (llm && typeof llm.getSelectedModel === 'function' ? llm.getSelectedModel() : '');
    emitOneShot({
      type: 'run_start',
      mode: 'oneshot',
      provider: llmConfig.provider || '',
      model: selectedModel,
      maxTurns: 1,
      assayId,
      title: assayId || 'Protocol'
    });
    const oneShotSignal = oneShotAc ? oneShotAc.signal : signal;
    const oneShotPromptText = appendRefinementAppendixForOneShot(protocolTextForLlm, {
      existingDraft,
      refinementInstruction,
      learnedPreferences: effectiveLearnedPreferences
    });

    let llmData = null;
    let llmStoppedByUser = false;
    try {
      if (llm && typeof llm.callTogetherAI === 'function') {
        llmData = await llm.callTogetherAI(oneShotPromptText, false, protocolMetadata, {
          signal: oneShotSignal,
          onStreamDelta: (/** @type {any} */ d) => emitOneShot({ type: 'stream_delta', turn: 1, kind: d?.kind, delta: d?.delta })
        });
      }
      checkAborted();
      if (oneShotStoppedByUser || (oneShotAc && oneShotAc.signal.aborted)) {
        llmStoppedByUser = true;
        llmData = null;
        emitOneShot({ type: 'run_end', ok: false, mode: 'oneshot', turns: 1, aborted: true, stoppedLlm: true });
        emitInfo(`⏹ LLM stopped by user — skipping remaining LLM progress and updating ARC &amp; DataHub directly for: <b>${assayId}</b>`, baseProgress + 0.39);
      } else {
        if (llmData && agent && typeof agent.verifyAndGroundDraftOntologies === 'function') {
          try {
            await agent.verifyAndGroundDraftOntologies(llmData);
          } catch (groundErr) {
            if (/** @type {any} */ (groundErr)?.isUserAbort || (signal && signal.aborted)) throw groundErr;
            const msg = groundErr instanceof Error ? groundErr.message : String(groundErr);
            console.warn('[ISA Gen] Post-oneshot ontology grounding skipped:', msg);
          }
        }
        checkAborted();
        const oneShotErr = !llmData
          ? ((llm && typeof llm.getLastLLMError === 'function' && llm.getLastLLMError()) || 'Model returned empty or unparseable JSON')
          : '';
        emitOneShot({
          type: 'run_end',
          ok: Boolean(llmData),
          failed: !llmData,
          mode: 'oneshot',
          turns: 1,
          draft: llmData || null,
          ...(oneShotErr ? { error: oneShotErr } : {})
        });
      }
    } catch (oneShotErr) {
      if (signal && signal.aborted) {
        emitOneShot({ type: 'run_end', ok: false, mode: 'oneshot', turns: 1, aborted: true, batchAborted: true });
        throw oneShotErr;
      }
      if (oneShotStoppedByUser || (oneShotAc && oneShotAc.signal.aborted)) {
        llmStoppedByUser = true;
        llmData = null;
        emitOneShot({ type: 'run_end', ok: false, mode: 'oneshot', turns: 1, aborted: true, stoppedLlm: true });
        emitInfo(`⏹ LLM stopped by user — skipping remaining LLM progress and updating ARC &amp; DataHub directly for: <b>${assayId}</b>`, baseProgress + 0.39);
      } else {
        throw oneShotErr;
      }
    } finally {
      if (signal && oneShotAc) signal.removeEventListener('abort', onBatchAbortStopOneShot);
      if (typeof onAgentEnd === 'function') onAgentEnd();
    }
    return { llmData, llmStoppedByUser };
  }

  /**
   * Run full entry AI extraction (preview cache check -> Edge OCR -> agentic/oneshot + grounding).
   * @param {Object} opts
   * @param {LlmExecutionConfig} opts.llmConfig
   * @param {string} opts.markdown
   * @param {string} opts.assayId
   * @param {string | number} opts.elabid
   * @param {string} opts.entryType
   * @param {string} [opts.instance='']
   * @param {string} [opts.contentHash='']
   * @param {boolean} [opts.requireContentHash=false]
   * @param {any} [opts.existingDraft=null]
   * @param {string} [opts.refinementInstruction='']
   * @param {string} [opts.learnedPreferences='']
   * @param {boolean} [opts.bypassPreviewCache=false]
   * @param {any} [opts.sessionStore=null]
   * @param {{ protocolFilename: string, protocolPath: string, assayId: string }} opts.protocolMetadata
   * @param {string} opts.gitRoot
   * @param {string} opts.datasetPath
   * @param {number} [opts.baseProgress=0]
   * @param {any} [opts.cachedPreview=null]
   * @param {any} [opts.fs=null]
   * @param {any} [opts.edgeOcr=null]
   * @param {any} [opts.agent=null]
   * @param {any} [opts.llm=null]
   * @param {any} [opts.dmpBridge=null]
   * @param {any} [opts.pendingLaunchDmp=null]
   * @param {AbortSignal | null} [opts.signal=null]
   * @param {() => Error} [opts.createAbortError]
   * @param {(linkedId: string | number, linkedType: string) => Promise<{ title: string, body: string }>} [opts.fetchLinkedEntry]
   * @param {string[]} [opts.extraSecrets]
   * @param {(msg: string, pct?: number) => void} [opts.onInfo]
   * @param {(msg: string, level?: string) => void} [opts.onToast]
   * @param {() => void} [opts.onBeforeLlm]
   * @param {() => void} [opts.onAfterLlm]
   * @param {(ctx: { steering: any, onStopLlm?: () => void }) => void} [opts.onAgentStart]
   * @param {() => void} [opts.onAgentEnd]
   * @param {(ev: any) => void} [opts.onAgentEvent]
   * @returns {Promise<EntryExtractionResult>}
   */
  async function runEntryExtraction(opts) {
    const {
      llmConfig,
      markdown = '',
      assayId = '',
      entryType = '',
      instance = '',
      contentHash = '',
      requireContentHash = false,
      existingDraft = null,
      refinementInstruction = '',
      learnedPreferences = '',
      bypassPreviewCache = false,
      sessionStore = null,
      protocolMetadata,
      gitRoot = '',
      datasetPath = '',
      baseProgress = 0,
      cachedPreview = null,
      fs = null,
      edgeOcr = null,
      agent = null,
      llm = null,
      dmpBridge = null,
      pendingLaunchDmp = null,
      signal = null,
      createAbortError = makeAbortError,
      fetchLinkedEntry = null,
      extraSecrets = [],
      onInfo = null,
      onToast = null,
      onBeforeLlm = null,
      onAfterLlm = null,
      onAgentStart = null,
      onAgentEnd = null,
      onAgentEvent = null
    } = opts || {};

    const emitInfo = (/** @type {string} */ msg, /** @type {number | undefined} */ pct) => {
      if (typeof onInfo === 'function') onInfo(msg, pct);
    };
    const emitToast = (/** @type {string} */ msg, /** @type {string} */ level = 'info') => {
      if (typeof onToast === 'function') {
        try { onToast(msg, level); } catch (_) {}
      }
    };
    const checkAborted = (/** @type {string} */ reason = 'Stopped by user') => {
      if (signal && signal.aborted) {
        throw createAbortError(reason);
      }
    };

    if (!llmConfig || !llmConfig.enabled) {
      return {
        status: 'disabled', mode: 'none', llmData: null, agentReport: null,
        agentTrace: null, llmTelemetry: null, failReason: '', ocrCharsAdded: 0, autoAgentInfo: null
      };
    }

    const skipPreviewCache = shouldBypassPreviewCache({ bypassPreviewCache, existingDraft, refinementInstruction });
    if (!skipPreviewCache && doesPreviewCacheMatch(cachedPreview, llmConfig, {
      markdown,
      contentHash: contentHash || undefined,
      entryType: entryType || undefined,
      instance: instance || undefined,
      requireContentHash: Boolean(requireContentHash)
    })) {
      const clonedData = JSON.parse(JSON.stringify(cachedPreview.llmData));
      emitInfo(`♻️ Reusing cached LLM analysis for: <b>${assayId}</b>`, baseProgress + 0.3);
      return {
        status: 'cached', mode: 'cached', llmData: clonedData, agentReport: null,
        agentTrace: null, llmTelemetry: cachedPreview.llmTelemetry || null,
        failReason: '', ocrCharsAdded: 0, autoAgentInfo: null
      };
    }

    if ((!markdown || !String(markdown).trim()) && !(existingDraft && typeof existingDraft === 'object')) {
      emitInfo(`ℹ️ Skipped AI extraction (empty protocol body) for: <b>${assayId}</b>`, baseProgress + 0.5);
      return {
        status: 'empty', mode: 'none', llmData: null, agentReport: null,
        agentTrace: null, llmTelemetry: null, failReason: '', ocrCharsAdded: 0, autoAgentInfo: null
      };
    }

    const effectiveLearnedPreferences = resolveEffectiveLearnedPreferences(learnedPreferences, sessionStore);
    checkAborted();
    emitInfo(`Analyzing protocol with AI for: <b>${assayId}</b>`, baseProgress + 0.3);

    if (llm && typeof llm.resetLastCallTelemetry === 'function') llm.resetLastCallTelemetry();
    if (typeof onBeforeLlm === 'function') onBeforeLlm();

    let llmData = null;
    let agentReport = null;
    let agentTrace = null;
    let llmStoppedByUser = false;
    let ocrCharsAdded = 0;
    /** @type {'agentic' | 'oneshot'} */
    let mode = 'oneshot';
    let autoAgentInfo = null;

    try {
      const ocrRes = await enrichMarkdownWithEdgeOcr({
        markdown, assayId, baseProgress, datasetPath, fs, edgeOcr, signal, emitInfo, checkAborted
      });
      const protocolTextForLlm = ocrRes.protocolTextForLlm;
      ocrCharsAdded = ocrRes.ocrCharsAdded;

      const agentAvailable = Boolean(agent && typeof agent.runExtractionAgent === 'function');
      const selection = selectExtractionMode({
        agentAvailable,
        explicitAgentOn: Boolean(llmConfig.aiFlags && llmConfig.aiFlags.explicitAgentOn),
        explicitOneShotOff: Boolean(llmConfig.aiFlags && llmConfig.aiFlags.explicitOneShotOff),
        protocolText: protocolTextForLlm,
        shouldAutoUseAgentic: agentAvailable && typeof agent.shouldAutoUseAgentic === 'function'
          ? (t) => agent.shouldAutoUseAgentic(t)
          : null
      });
      mode = selection.mode;
      autoAgentInfo = selection.autoAgentInfo;

      if (mode === 'agentic' && agent) {
        const res = await executeAgenticExtractionPath({
          agent, assayId, baseProgress, autoAgentInfo, dmpBridge, fs, gitRoot, pendingLaunchDmp,
          protocolTextForLlm, protocolMetadata, existingDraft, refinementInstruction,
          effectiveLearnedPreferences, signal, createAbortError, fetchLinkedEntry, extraSecrets,
          emitInfo, emitToast, checkAborted, onAgentStart, onAgentEnd, onAgentEvent
        });
        llmData = res.llmData;
        agentReport = res.agentReport;
        agentTrace = res.agentTrace;
        llmStoppedByUser = res.llmStoppedByUser;
      } else {
        const res = await executeOneShotExtractionPath({
          llm, agent, llmConfig, assayId, baseProgress, protocolTextForLlm, protocolMetadata,
          existingDraft, refinementInstruction, effectiveLearnedPreferences, signal,
          emitInfo, checkAborted, onAgentStart, onAgentEnd, onAgentEvent
        });
        llmData = res.llmData;
        llmStoppedByUser = res.llmStoppedByUser;
      }
    } finally {
      if (typeof onAfterLlm === 'function') onAfterLlm();
    }

    const llmTelemetry = (llm && typeof llm.getLastCallTelemetry === 'function')
      ? llm.getLastCallTelemetry()
      : null;

    if (llmData) {
      return {
        status: 'extracted', mode, llmData, agentReport, agentTrace,
        llmTelemetry, llmStoppedByUser, failReason: '', ocrCharsAdded, autoAgentInfo
      };
    }
    if (llmStoppedByUser) {
      return {
        status: 'stopped', mode, llmData: null, agentReport, agentTrace,
        llmTelemetry, llmStoppedByUser: true, failReason: 'LLM stopped by user', ocrCharsAdded, autoAgentInfo
      };
    }

    const failReason = (llm && typeof llm.getLastLLMError === 'function' && llm.getLastLLMError())
      || (agentReport && (agentReport.error || agentReport.fallbackReason))
      || 'Model returned empty or unparseable JSON';
    return {
      status: 'failed', mode, llmData: null, agentReport, agentTrace,
      llmTelemetry, llmStoppedByUser: false, failReason, ocrCharsAdded, autoAgentInfo
    };
  }

  return {
    MAX_PREVIEW_CACHE_ENTRIES,
    hashProtocolText,
    computeEntryContentHash,
    normalizeEntryType,
    normalizeInstanceKey,
    makePreviewCacheKey,
    findPreviewCacheEntry,
    prunePreviewCache,
    doesPreviewCacheMatch,
    shouldBypassPreviewCache,
    appendRefinementAppendixForOneShot,
    selectExtractionMode,
    runEntryExtraction
  };
});
