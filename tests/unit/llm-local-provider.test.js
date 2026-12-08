// Regression guard for local and OpenAI-compatible LLM providers (custom/oMLX, lmstudio, ollama)
// alongside hosted providers (dataplan, together). Ensures custom models are never wiped by Together.AI validation
// and local errors never fall back to cloud model identifiers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

function loadLlmWindow(storageInit = {}) {
  const w = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'http://127.0.0.1:8785/index.html',
  }).window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  for (const [k, v] of Object.entries(storageInit)) {
    w.localStorage.setItem(k, v);
  }
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'llm-service20260504.js'), 'utf8'));
  return w;
}

(async () => {
  // 1. Custom provider with oMLX model + endpoint
  {
    const w = loadLlmWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: '  LFM3-1.7B-MLX-8bit  ',
      togetherAIModel: 'invalid-leftover',
    });
    assert.equal(w.Elab2ArcLLM.getSelectedProvider(), 'custom');
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'LFM3-1.7B-MLX-8bit');
    assert.deepEqual([...w.Elab2ArcLLM.getFallbackModels()], []);
    assert.equal(w.Elab2ArcLLM.getApiEndpoint(), 'http://127.0.0.1:8082/v1/chat/completions');
    assert.equal(w.Elab2ArcLLM.requiresApiKey(), false);
  }

  // 2. Custom provider with no saved model falls back to 'local-model'
  {
    const w = loadLlmWindow({ llmApiProvider: 'custom' });
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'local-model');
    assert.deepEqual([...w.Elab2ArcLLM.getFallbackModels()], []);
  }

  // 2b. First-class oMLX provider defaults to http://127.0.0.1:8082 and Inkling-2-Mini-MLX-4bit with no cloud fallbacks
  {
    const w = loadLlmWindow({ llmApiProvider: 'omlx' });
    assert.equal(w.Elab2ArcLLM.getSelectedProvider(), 'omlx');
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'Inkling-2-Mini-MLX-4bit');
    assert.equal(w.Elab2ArcLLM.getApiEndpoint(), 'http://127.0.0.1:8082/v1/chat/completions');
    assert.equal(w.Elab2ArcLLM.requiresApiKey(), false);
    assert.deepEqual([...w.Elab2ArcLLM.getFallbackModels()], []);
  }
  {
    const w = loadLlmWindow({
      llmApiProvider: 'omlx',
      omlxModel: '  LFM3-1.7B-MLX-8bit  ',
    });
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'LFM3-1.7B-MLX-8bit');
  }

  // 3. LM Studio provider reads lmstudioModel and uses no cloud fallback models
  {
    const w = loadLlmWindow({
      llmApiProvider: 'lmstudio',
      lmstudioModel: 'Inkling-2-Mini-MLX-4bit',
    });
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'Inkling-2-Mini-MLX-4bit');
    assert.deepEqual([...w.Elab2ArcLLM.getFallbackModels()], []);
    assert.equal(w.Elab2ArcLLM.getApiEndpoint(), 'http://localhost:1234/v1/chat/completions');
  }

  // 4. Ollama provider reads ollamaModel and uses no cloud fallback models
  {
    const w = loadLlmWindow({
      llmApiProvider: 'ollama',
      ollamaModel: 'qwen3:8b',
    });
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'qwen3:8b');
    assert.deepEqual([...w.Elab2ArcLLM.getFallbackModels()], []);
  }

  // 5. DataPlan provider uses MiniMax-M3.1-Flash & verified fallbacks
  {
    const w = loadLlmWindow({ llmApiProvider: 'dataplan' });
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'MiniMax-M3.1-Flash');
    assert.deepEqual([...w.Elab2ArcLLM.getFallbackModels()], ['glm-5.3-flash', 'glm-5.3', 'kimi-k3.1-pro', 'MiniMax-M4', 'deepseek-ai/DeepSeek-V4.1-Flash']);
  }

  // 6. Together.AI validates against VALID_MODELS and preserves Together fallbacks
  {
    const w = loadLlmWindow({
      llmApiProvider: 'together',
      togetherAIModel: 'not-a-real-together-model',
    });
    assert.equal(w.Elab2ArcLLM.getSelectedModel(), 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput');
    assert.equal(w.localStorage.getItem('togetherAIModel'), null);
    assert.deepEqual([...w.Elab2ArcLLM.getFallbackModels()], [
      'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
      'openai/gpt-oss-120b',
    ]);
  }

  // 7. End-to-end callTogetherAI with custom provider sends custom model, enable_thinking=false, chat_template_kwargs, and response_format
  {
    const w = loadLlmWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: 'LFM3-1.7B-MLX-8bit',
    });
    const requests = [];
    const answer = {
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
      protocols: [{ name: 'P1', description: 'Grow', inputs: ['S1'], parameters: [], outputs: ['Out1'], dataFiles: [''] }],
    };
    w.fetch = async (url, opts) => {
      requests.push({ url, body: JSON.parse(opts.body) });
      const chunks = [
        'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(answer) }, finish_reason: null }] }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
        'data: [DONE]\n',
      ];
      let i = 0;
      return {
        ok: true,
        status: 200,
        body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[i++]) } : { done: true }) }) },
        text: async () => '',
      };
    };
    const res = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli in LB at 37 C.', false, { assayId: 'test' });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'http://127.0.0.1:8082/v1/chat/completions');
    assert.equal(requests[0].body.model, 'LFM3-1.7B-MLX-8bit');
    assert.equal(requests[0].body.max_tokens, 65536);
    assert.equal(w.Elab2ArcLLM.getDefaultMaxTokens('openai/gpt-oss-120b'), 16384);
    assert.equal(requests[0].body.enable_thinking, false);
    assert.deepEqual(requests[0].body.chat_template_kwargs, { enable_thinking: false });
    assert.deepEqual(requests[0].body.response_format, { type: 'json_object' });
    assert.equal(res.protocols.length, 1);
  }

  // 8. Automatic fallback without response_format when a local/custom server rejects it with HTTP 400
  {
    const w = loadLlmWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: 'LFM3-1.7B-MLX-8bit',
    });
    const requests = [];
    const answer = {
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
      protocols: [{ name: 'P1', description: 'Grow', inputs: ['S1'], parameters: [], outputs: ['Out1'], dataFiles: [''] }],
    };
    w.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      requests.push(body);
      if (body.response_format) {
        return { ok: false, status: 400, text: async () => 'response_format unsupported' };
      }
      const chunks = [
        'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(answer) }, finish_reason: null }] }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
        'data: [DONE]\n',
      ];
      let i = 0;
      return {
        ok: true,
        status: 200,
        body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[i++]) } : { done: true }) }) },
        text: async () => '',
      };
    };
    const res = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli in LB at 37 C.', false, { assayId: 'rf_fallback' });
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0].response_format, { type: 'json_object' });
    assert.equal(requests[1].response_format, undefined);
    assert.equal(res.protocols.length, 1);
  }

  // 9. repairJSON fixes code fences, comments, missing commas after ], booleans, and numbers
  {
    const w = loadLlmWindow({ llmApiProvider: 'custom' });
    const malformed = [
      '```json',
      '{',
      '  // sample list',
      '  "samples": [{"name": "S1", "active": true\n  "count": 42\n  "organism": "E. coli"}]',
      '  "protocols": []',
      '}',
      '```',
    ].join('\n');
    const repaired = w.Elab2ArcLLM.repairJSON(malformed);
    assert.ok(repaired, 'repairJSON should succeed');
    const parsed = JSON.parse(repaired);
    assert.equal(parsed.samples[0].count, 42);
    assert.equal(parsed.samples[0].active, true);
    assert.deepEqual([...parsed.protocols], []);
  }

  // 10. callTogetherAI performs 1 bounded corrective retry when attempt 1 emits unparseable JSON
  {
    const w = loadLlmWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: 'LFM3-1.7B-MLX-8bit',
    });
    const requests = [];
    const validAnswer = {
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
      protocols: [{ name: 'P1', description: 'Grow', inputs: ['S1'], parameters: [], outputs: ['Out1'], dataFiles: [''] }],
    };
    let attempt = 0;
    w.fetch = async (url, opts) => {
      attempt++;
      requests.push(JSON.parse(opts.body));
      const payloadText = attempt === 1
        ? '{"samples": [...], "protocols": [...]}'
        : JSON.stringify(validAnswer);
      const chunks = [
        'data: ' + JSON.stringify({ choices: [{ delta: { content: payloadText }, finish_reason: null }] }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
        'data: [DONE]\n',
      ];
      let i = 0;
      return {
        ok: true,
        status: 200,
        body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[i++]) } : { done: true }) }) },
        text: async () => '',
      };
    };
    const res = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli in LB.', false, { assayId: 'retry_json' });
    assert.equal(requests.length, 2);
    assert.ok(!requests[0].messages[0].content.includes('IMPORTANT: Your previous response could not be parsed'));
    assert.ok(requests[1].messages[0].content.includes('IMPORTANT: Your previous response could not be parsed'));
    assert.equal(res.protocols.length, 1);
  }

  // 11. repairJSON and callTogetherAI recover from extra trailing }, stray ], and concatenated }{ objects on attempt 1
  {
    const w = loadLlmWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: 'LFM3-1.7B-MLX-8bit',
    });

    const trailingBraceRepaired = w.Elab2ArcLLM.repairJSON('{"samples":[{"name":"S1"}],"protocols":[]}\n}');
    assert.ok(trailingBraceRepaired);
    assert.equal(JSON.parse(trailingBraceRepaired).samples[0].name, 'S1');

    const strayBracketRepaired = w.Elab2ArcLLM.repairJSON('{"samples":[{"name":"S1"}],"protocols":[{"name":"P1"}],\n  ]\n}');
    assert.ok(strayBracketRepaired);
    assert.equal(JSON.parse(strayBracketRepaired).protocols[0].name, 'P1');

    const payloads = [
      '{"samples":[{"name":"First","organism":"E. coli","characteristics":[]}],"protocols":[{"name":"P1","description":"D","inputs":["First"],"parameters":[],"outputs":["Out"],"dataFiles":[""]}]}\n}',
      '{"samples":[{"name":"First","organism":"E. coli","characteristics":[]}],"protocols":[{"name":"P1","description":"D","inputs":["First"],"parameters":[],"outputs":["Out"],"dataFiles":[""]}],\n  ]\n}{"samples":[{"name":"Duplicate"}]}',
      '{"samples":[{"name":"First","organism":"E. coli","characteristics":[]}],"protocols":[{"name":"P1","description":"D","inputs":["First"],"parameters":[],"outputs":["Out"],"dataFiles":[""]}]}{"samples":[{"name":"Second"}]}',
    ];
    for (const payloadText of payloads) {
      let fetchCalls = 0;
      w.fetch = async () => {
        fetchCalls++;
        const chunks = [
          'data: ' + JSON.stringify({ choices: [{ delta: { content: payloadText }, finish_reason: null }] }) + '\n',
          'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
          'data: [DONE]\n',
        ];
        let i = 0;
        return {
          ok: true,
          status: 200,
          body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[i++]) } : { done: true }) }) },
          text: async () => '',
        };
      };
      const res = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli in LB.', false, { assayId: 'delim_recover' });
      assert.equal(fetchCalls, 1);
      assert.equal(res.samples[0].name, 'First');
      assert.equal(res.protocols[0].name, 'P1');
    }
  }

  // 12. Inline thinking blocks (<|content_thinking|>...<|content_text|> and <think>...</think>) are stripped before JSON extraction
  {
    const w = loadLlmWindow({
      llmApiProvider: 'lmstudio',
      lmstudioModel: 'thinkingmachines/inkling-2-mini',
    });
    const requests = [];
    const inklingPayload =
      '<|message_model|><|content_thinking|>Consider {"wrong": 1} first.<|end_message|>' +
      '<|message_model|><|content_text|>{"samples":[{"name":"InkS1","organism":"E. coli","characteristics":[]}],"protocols":[{"name":"InkP1","description":"D","inputs":["InkS1"],"parameters":[],"outputs":["InkOut"],"dataFiles":[""]}]}<|end_message|>';
    w.fetch = async (url, opts) => {
      requests.push(JSON.parse(opts.body));
      const chunks = [
        'data: ' + JSON.stringify({ choices: [{ delta: { content: inklingPayload }, finish_reason: null }] }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
        'data: [DONE]\n',
      ];
      let i = 0;
      return {
        ok: true,
        status: 200,
        body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[i++]) } : { done: true }) }) },
        text: async () => '',
      };
    };
    const res = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli in LB.', false, { assayId: 'inkling_test' });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].reasoning_effort, 'low');
    assert.equal(requests[0].response_format, undefined);
    assert.equal(res.samples[0].name, 'InkS1');
    assert.equal(res.protocols[0].name, 'InkP1');

    const thinkRepaired = w.Elab2ArcLLM.repairJSON('<think>Draft {"ignore":true}</think>\n{"samples":[{"name":"S2"}],"protocols":[]}');
    assert.ok(thinkRepaired);
    assert.equal(JSON.parse(thinkRepaired).samples[0].name, 'S2');
  }

  // 13. Shared Community Daily Token Pool: headers, SSE `: community-pool` trailer, and 429 exhaustion fast-fail
  {
    const w = loadLlmWindow({ llmApiProvider: 'dataplan' });
    const events = [];
    w.Elab2ArcLLM.onCommunityQuota((q) => events.push(q));

    const validPayload = JSON.stringify({
      samples: [{ name: 'PoolS1', organism: 'E. coli', characteristics: [] }],
      protocols: [{ name: 'PoolP1', description: 'D', inputs: ['PoolS1'], parameters: [], outputs: ['PoolOut'], dataFiles: [''] }],
    });
    const todayUtcStr = new Date().toISOString().slice(0, 10);
    const nextUtcMidnight = new Date(Date.UTC(
      new Date().getUTCFullYear(),
      new Date().getUTCMonth(),
      new Date().getUTCDate() + 1,
      0, 0, 0
    )).toISOString().replace('.000Z', 'Z');
    const sseTrailer = JSON.stringify({
      pool: 'community-daily',
      date_utc: todayUtcStr,
      limit_tokens: 10000000,
      used_tokens: 8500000,
      remaining_tokens: 1500000,
      percent_remaining: 15.0,
      status: 'low',
      reset_at: nextUtcMidnight,
      reset_in_seconds: 18000,
      request_tokens: 1200,
    });
    w.fetch = async () => {
      const hdrMap = new Map([
        ['x-community-pool-limit', '10000000'],
        ['x-community-pool-used', '8498800'],
        ['x-community-pool-remaining', '1501200'],
        ['x-community-pool-percent', '15.0'],
        ['x-community-pool-reset', nextUtcMidnight],
        ['x-community-pool-reset-seconds', '18000'],
        ['x-community-pool-status', 'low'],
      ]);
      const chunks = [
        'data: ' + JSON.stringify({ choices: [{ delta: { content: validPayload }, finish_reason: null }] }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
        'data: [DONE]\n',
        `: community-pool ${sseTrailer}\n\n`,
      ];
      let i = 0;
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => hdrMap.get(String(k).toLowerCase()) ?? null },
        body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[i++]) } : { done: true }) }) },
        text: async () => '',
      };
    };

    const res = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli in LB.', false, { assayId: 'pool_test' });
    assert.equal(res.samples[0].name, 'PoolS1');
    assert.ok(events.length >= 2, 'should emit from response headers AND SSE trailer');
    const latest = w.Elab2ArcLLM.getCommunityQuota();
    assert.equal(latest.usedTokens, 8500000);
    assert.equal(latest.remainingTokens, 1500000);
    assert.equal(latest.status, 'low');
    const summaryLow = w.Elab2ArcLLM.formatCommunityQuotaSummary(latest);
    assert.equal(summaryLow.status, 'low');
    assert.ok(summaryLow.badgeText.includes('15%'));

    // When daily community pool is exhausted (429 community_pool_exhausted), do NOT retry fallback models
    let exhaustedCalls = 0;
    const exhaustedErr = {
      error: {
        type: 'community_pool_exhausted',
        code: 'community_pool_exhausted',
        message: 'Today\'s shared community token pool is used up until 00:00 UTC.',
        limit_tokens: 10000000,
        used_tokens: 10000000,
        remaining_tokens: 0,
        reset_at: nextUtcMidnight,
        reset_in_seconds: 14400,
      },
    };
    w.fetch = async () => {
      exhaustedCalls++;
      const hdrMap = new Map([
        ['x-community-pool-limit', '10000000'],
        ['x-community-pool-used', '10000000'],
        ['x-community-pool-remaining', '0'],
        ['x-community-pool-percent', '0.0'],
        ['x-community-pool-reset', nextUtcMidnight],
        ['x-community-pool-reset-seconds', '14400'],
        ['x-community-pool-status', 'exhausted'],
      ]);
      const respObj = {
        ok: false,
        status: 429,
        headers: { get: (k) => hdrMap.get(String(k).toLowerCase()) ?? null },
        clone: () => ({ json: async () => exhaustedErr }),
        json: async () => exhaustedErr,
        text: async () => JSON.stringify(exhaustedErr),
      };
      return respObj;
    };
    const resExhausted = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli in LB.', false, { assayId: 'pool_exhausted' });
    assert.equal(exhaustedCalls, 1, 'should stop immediately on exhausted shared daily pool without retrying fallbacks');
    assert.equal(resExhausted, null);
    const exhaustedState = w.Elab2ArcLLM.getCommunityQuota();
    assert.equal(exhaustedState.status, 'exhausted');
    assert.equal(exhaustedState.remainingTokens, 0);
    const summaryExhausted = w.Elab2ArcLLM.formatCommunityQuotaSummary(exhaustedState);
    assert.equal(summaryExhausted.status, 'exhausted');
    assert.ok(summaryExhausted.noticeText.includes('00:00 UTC'));

    // Subsequent call while known exhausted fails fast without hitting fetch at all
    const resFailFast = await w.Elab2ArcLLM.callTogetherAI('Another protocol.', false, { assayId: 'pool_failfast' });
    assert.equal(exhaustedCalls, 1, 'should fail fast locally while pool is known exhausted');
    assert.equal(resFailFast, null);

    // Regression (Claude HIGH): missing/null quota headers MUST NOT turn into 0 / false "exhausted"!
    const partialHeaders = new Map([['x-community-pool-limit', '10000000']]);
    assert.equal(
      w.Elab2ArcLLM.parseCommunityQuotaHeaders({ get: (k) => partialHeaders.get(String(k).toLowerCase()) ?? null }),
      null,
      'limit-only header without usage/remaining must return null, never false exhausted'
    );

    // Regression (Claude MEDIUM): out-of-order older snapshot for same UTC day must not overwrite newer usage
    const w2 = loadLlmWindow({ llmApiProvider: 'dataplan' });
    const todayUtc = new Date().toISOString().slice(0, 10);
    w2.Elab2ArcLLM.parseCommunityQuotaSseComment(
      `: community-pool ${JSON.stringify({ date_utc: todayUtc, limit_tokens: 10000000, used_tokens: 5000000, remaining_tokens: 5000000, status: 'ok', reset_in_seconds: 10000 })}`
    );
    w2.Elab2ArcLLM.parseCommunityQuotaSseComment(
      `: community-pool ${JSON.stringify({ date_utc: todayUtc, limit_tokens: 10000000, used_tokens: 2000000, remaining_tokens: 8000000, status: 'ok', reset_in_seconds: 10000 })}`
    );
    assert.equal(w2.Elab2ArcLLM.getCommunityQuota().usedTokens, 5000000);

    // Regression (Claude LOW): non-community provider cannot spoof community quota state
    const w3 = loadLlmWindow({ llmApiProvider: 'custom', llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions', llmCustomModel: 'test' });
    w3.Elab2ArcLLM.parseCommunityQuotaSseComment(
      `: community-pool ${JSON.stringify({ date_utc: todayUtc, limit_tokens: 10000000, used_tokens: 10000000, remaining_tokens: 0, status: 'exhausted', reset_in_seconds: 10000 })}`
    );
    assert.equal(w3.Elab2ArcLLM.getCommunityQuota(), null);
  }

  // 14. Community server quota defaults (500k total daily / 150k single-IP daily, 00:00 UTC) & predefined server-side model
  {
    const w = loadLlmWindow({ llmApiProvider: 'dataplan' });
    const defaults = w.Elab2ArcLLM.COMMUNITY_QUOTA_DEFAULTS;
    assert.ok(defaults, 'COMMUNITY_QUOTA_DEFAULTS must be exported');
    assert.equal(defaults.dailyCommunityTokenLimit, 500000);
    assert.equal(defaults.dailyIpTokenLimit, 150000);
    assert.equal(defaults.resetScheduleUtc, '00:00 UTC');
    assert.equal(defaults.modelSelectionPredefined, true);
    assert.equal(defaults.predefinedModel, 'MiniMax-M3.1-Flash');
    assert.ok(/predefined server-side/i.test(defaults.modelSelectionNote));
    assert.deepEqual({ ...w.Elab2ArcLLM.getCommunityQuotaDefaults() }, { ...defaults });

    const providerCfg = w.Elab2ArcLLM.API_PROVIDERS.dataplan;
    assert.equal(providerCfg.modelPredefined, true);
    assert.equal(providerCfg.predefinedModel, 'MiniMax-M3.1-Flash');
    assert.equal(providerCfg.dailyCommunityTokenLimit, 500000);
    assert.equal(providerCfg.dailyIpTokenLimit, 150000);
    assert.equal(providerCfg.quotaResetUtc, '00:00 UTC');

    const todayUtc = new Date().toISOString().slice(0, 10);
    const q = w.Elab2ArcLLM.parseCommunityQuotaSseComment(
      `: community-pool ${JSON.stringify({ date_utc: todayUtc, limit_tokens: 500000, used_tokens: 100000, remaining_tokens: 400000, status: 'ok', reset_in_seconds: 3600 })}`
    );
    assert.equal(q.limitTokens, 500000);
    assert.equal(q.ipLimitTokens, 150000);
    const summary = w.Elab2ArcLLM.formatCommunityQuotaSummary(q);
    assert.ok(summary.badgeText.includes('500K'));
    assert.ok(summary.noticeText.includes('150K/day per IP'));
    assert.ok(summary.noticeText.includes('00:00 UTC'));
    assert.ok(summary.tooltip.includes('MiniMax-M3.1-Flash'));

    // Exhausted 429 without explicit limit_tokens falls back to 500,000 (not stale 10M)
    w.fetch = async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      clone: () => ({ json: async () => ({ error: { code: 'community_pool_exhausted', message: 'Exhausted' } }) }),
      json: async () => ({ error: { code: 'community_pool_exhausted', message: 'Exhausted' } }),
      text: async () => JSON.stringify({ error: { code: 'community_pool_exhausted', message: 'Exhausted' } })
    });
    const w4 = loadLlmWindow({ llmApiProvider: 'dataplan' });
    w4.fetch = w.fetch;
    await w4.Elab2ArcLLM.callTogetherAI('Grow E. coli.', false, { assayId: 'default_500k' });
    assert.equal(w4.Elab2ArcLLM.getCommunityQuota().limitTokens, 500000);
    assert.equal(w4.Elab2ArcLLM.getCommunityQuota().ipLimitTokens, 150000);
  }

  console.log('llm-local-provider: 14/14 test suites passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
