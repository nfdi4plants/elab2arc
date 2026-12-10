import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_JS = path.resolve(__dirname, '..', '..', 'js');
const LLM_SRC = fs.readFileSync(path.join(APP_JS, 'modules', 'llm-service20260504.js'), 'utf8');
const AGENT_SRC = fs.readFileSync(path.join(APP_JS, 'modules', 'arc-agent-20261202.js'), 'utf8');

function createLlmWindow(fetchImpl, provider = 'dataplan', withAgent = false) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'http://127.0.0.1:8000/elab2arc/'
  });
  const w = dom.window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error() {} };
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  w.AbortController = AbortController;
  w.localStorage.setItem('llmApiProvider', provider);
  if (fetchImpl) w.fetch = fetchImpl;
  w.eval(LLM_SRC);
  if (withAgent) w.eval(AGENT_SRC);
  return w;
}

function makeSseResponse(chunks, { stallAfterChunks = false, status = 200 } = {}) {
  let i = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: {
      getReader() {
        let cancelled = false;
        return {
          async read() {
            if (cancelled) return { done: true };
            if (i < chunks.length) {
              return { done: false, value: new TextEncoder().encode(chunks[i++]) };
            }
            if (stallAfterChunks) {
              return new Promise(() => {}); // Simulate stalled upstream SSE connection
            }
            return { done: true };
          },
          cancel() {
            cancelled = true;
          }
        };
      }
    },
    text: async () => '',
    json: async () => ({}),
    clone() { return this; }
  };
}

test('stripThinkingBlocks strips closed, unclosed, and Harmony reasoning tags', () => {
  const w = createLlmWindow();
  const { stripThinkingBlocks, tryParseJsonResponse } = w.Elab2ArcLLM;

  const closed = '<think>Let me analyze {"fake": 1} carefully.</think>\n{"samples":[{"name":"S1"}],"protocols":[]}';
  const res1 = tryParseJsonResponse(closed, '');
  assert.equal(res1.errorMessage, null);
  assert.equal(res1.parsed.samples[0].name, 'S1');

  // Unclosed <think> truncated at max_tokens must NOT leak internal JSON fragments
  const unclosedOnly = '<think>Reasoning about {"bogus": true} and never finishing...';
  assert.equal(stripThinkingBlocks(unclosedOnly), '');
  assert.equal(tryParseJsonResponse(unclosedOnly, '').parsed, null);

  // <thinking> / <reasoning> variants
  const variant = '<thinking>step 1</thinking><reasoning>step 2</reasoning>{"samples":[],"protocols":[{"name":"PCR"}]}';
  const res2 = tryParseJsonResponse(variant, '');
  assert.equal(res2.parsed.protocols[0].name, 'PCR');
});

test('recoverTruncatedJson & tryParseJsonResponse recover truncated JSON at EOF', () => {
  const w = createLlmWindow();
  const { recoverTruncatedJson, tryParseJsonResponse } = w.Elab2ArcLLM;

  // 1. Truncated mid-parameter object
  const trunc1 = '{"samples":[{"name":"S1","organism":"E. coli","characteristics":[]}],"protocols":[{"name":"Growth","inputs":["S1"],"outputs":["S1_out"],"parameters":[{"name":"Temp","value":"37","unit":"C"},{"name":"Time","value":"16","un';
  const rec1 = recoverTruncatedJson(trunc1);
  assert.ok(rec1, 'should recover mid-key truncated JSON');
  const parsed1 = JSON.parse(rec1);
  assert.equal(parsed1.samples[0].name, 'S1');
  assert.equal(parsed1.protocols[0].name, 'Growth');
  assert.equal(parsed1.protocols[0].parameters[0].value, '37');

  // 2. Truncated after colon
  const trunc2 = '<think>planning</think>\n```json\n{"samples":[{"name":"A1"}],"protocols":[{"name":"Spot assay","inputs":["A1"],"outputs":["A1_spot"],"parameters":[{"name":"Volume","value":';
  const res2 = tryParseJsonResponse(trunc2, '');
  assert.ok(res2.parsed, 'tryParseJsonResponse should recover truncated JSON with <think> and fence');
  assert.equal(res2.recovered, true);
  assert.equal(res2.parsed.protocols[0].name, 'Spot assay');

  // 3. Truncated mid-string with dangling escape backslash
  const trunc3 = '{"samples":[{"name":"S1"}],"protocols":[{"name":"Step 1","inputs":["S1"],"outputs":["S1_out"],"description":"incubated at 37\\';
  const res3 = tryParseJsonResponse(trunc3, '');
  assert.ok(res3.parsed);
  assert.equal(res3.parsed.protocols[0].name, 'Step 1');
});

test('callTogetherAI enforces streaming inactivity timeout and recovers partial JSON instead of returning null', async () => {
  const partialJson = '{"samples":[{"name":"UX511","organism":"Ustilago maydis","characteristics":[]}],"protocols":[{"name":"Transformation","inputs":["UX511"],"outputs":["UX511_tr"],"parameters":[{"name":"Temperature","value":"28","unit":"C"}],"dataFiles":[""]},{"name":"Selection","inputs":["UX511_tr';
  let calls = 0;
  const w = createLlmWindow(async () => {
    calls++;
    return makeSseResponse([
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '<think>reasoning...</think>' }, finish_reason: null }] }) + '\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: partialJson }, finish_reason: null }] }) + '\n'
    ], { stallAfterChunks: true });
  });

  const t0 = Date.now();
  const result = await w.Elab2ArcLLM.callTogetherAI(
    'Protocol for UX511 transformation at 28 C.',
    false,
    { assayId: '72729' },
    { streamIdleTimeoutMs: 60, maxStreamWallMs: 300 }
  );
  const elapsed = Date.now() - t0;

  assert.ok(elapsed < 1000, `expected fast stall timeout, took ${elapsed}ms`);
  assert.equal(calls, 1, 'should accept recovered partial protocols without burning a second doomed attempt');
  assert.ok(result, 'should return recovered draft instead of null');
  assert.equal(result.samples[0].name, 'UX511');
  assert.ok(result.protocols.length >= 1);
  assert.equal(result.protocols[0].name, 'Transformation');
});

test('callTogetherAI aborts stalled empty stream quickly and records clear timeout error', async () => {
  const w = createLlmWindow(async () => makeSseResponse([
    'data: ' + JSON.stringify({ choices: [{ delta: { content: '<think>stuck thinking...' }, finish_reason: null }] }) + '\n'
  ], { stallAfterChunks: true }));

  const t0 = Date.now();
  const result = await w.Elab2ArcLLM.callTogetherAI(
    'Short protocol text.',
    false,
    { assayId: '72729' },
    { streamIdleTimeoutMs: 50, maxStreamWallMs: 200 }
  );
  const elapsed = Date.now() - t0;

  assert.equal(result, null);
  assert.ok(elapsed < 1000, `expected fast timeout, took ${elapsed}ms`);
  assert.match(w.Elab2ArcLLM.getLastLLMError() || '', /timeout|inactivity|parseable/i);
});

test('retryWithBackoff dispatches elab2arc:model-fallback CustomEvent and notifies listeners on 429', async () => {
  const answer = {
    samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
    protocols: [{ name: 'Culture', inputs: ['S1'], outputs: ['S1_out'], parameters: [], dataFiles: [''] }]
  };
  const requestedModels = [];
  const w = createLlmWindow(async (_url, opts) => {
    const body = JSON.parse(opts.body);
    requestedModels.push(body.model);
    if (requestedModels.length === 1) {
      return {
        ok: false,
        status: 429,
        json: async () => ({ error: { message: 'Quota exceeded for MiniMax-M3.1-Flash' } }),
        text: async () => 'Rate limit',
        clone() { return this; }
      };
    }
    return makeSseResponse([
      'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(answer) }, finish_reason: null }] }) + '\n',
      'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
      'data: [DONE]\n'
    ]);
  });

  const domEvents = [];
  w.addEventListener('elab2arc:model-fallback', (ev) => domEvents.push(ev.detail));
  const cbEvents = [];
  const unsub = w.Elab2ArcLLM.onModelFallback((detail) => cbEvents.push(detail));

  const res = await w.Elab2ArcLLM.callTogetherAI('Grow E. coli at 37 C.', false, { assayId: 'test' });
  unsub();

  assert.ok(res && res.protocols.length === 1);
  assert.deepEqual(requestedModels, ['MiniMax-M3.1-Flash', 'MiniMax-M4']);
  assert.equal(domEvents.length, 1);
  assert.equal(cbEvents.length, 1);
  assert.equal(domEvents[0].fromModel, 'MiniMax-M3.1-Flash');
  assert.equal(domEvents[0].toModel, 'MiniMax-M4');
  assert.equal(domEvents[0].provider, 'dataplan');
  assert.equal(domEvents[0].reason, 'rate_limit_429');
  assert.equal(domEvents[0].status, 429);
  assert.match(domEvents[0].message, /Quota exceeded|Rate limit \(429\)/);
  assert.deepEqual(w.Elab2ArcLLM.getLastModelFallback().toModel, 'MiniMax-M4');
});

test('callTogetherAI stops immediately on user AbortController.signal without retrying or falling back', async () => {
  let fetchCalls = 0;
  const controller = new AbortController();
  const w = createLlmWindow(async (_url, opts) => {
    fetchCalls++;
    return new Promise((_resolve, reject) => {
      if (opts.signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      opts.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    });
  });

  setTimeout(() => controller.abort(), 25);
  let caught = null;
  try {
    await w.Elab2ArcLLM.callTogetherAI('Grow E. coli at 37 C.', false, { assayId: 'abort_test' }, { signal: controller.signal });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught && caught.isUserAbort === true, 'Expected user AbortError to be rethrown immediately');
  assert.equal(fetchCalls, 1, 'Must NOT retry or switch fallback models after user abort');
});

test('chatCompletion repairs truncated tool_calls arguments on stream timeout', async () => {
  const truncatedArgs = '{"samples":[{"name":"S1"}],"protocols":[{"name":"PCR","inputs":["S1"],"outputs":["S1_pcr"],"parameters":[{"name":"Temp","value":"95","unit":"C"';
  const w = createLlmWindow(async () => makeSseResponse([
    'data: ' + JSON.stringify({
      choices: [{
        delta: {
          tool_calls: [{ index: 0, id: 'call_1', function: { name: 'isa_validate_draft', arguments: truncatedArgs } }]
        },
        finish_reason: null
      }]
    }) + '\n'
  ], { stallAfterChunks: true }));

  const resp = await w.Elab2ArcLLM.chatCompletion({
    messages: [{ role: 'user', content: 'extract' }],
    tools: [{ type: 'function', function: { name: 'isa_validate_draft', parameters: {} } }],
    streamIdleTimeoutMs: 50,
    maxTurnWallMs: 200
  });

  assert.equal(resp.finishReason, 'timeout');
  assert.equal(resp.toolCalls.length, 1);
  assert.equal(resp.toolCalls[0].name, 'isa_validate_draft');
  assert.equal(resp.toolCalls[0].parseError, null);
  assert.equal(resp.toolCalls[0].arguments.protocols[0].name, 'PCR');
});

test('runExtractionAgent preserves best draft on repeated malformed tool args and empty submit', async () => {
  const w = createLlmWindow(null, 'dataplan', true);
  const AGENT_MOD = w.Elab2ArcAgent;
  const validDraft = {
    samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
    protocols: [{
      name: 'Incubation',
      inputs: ['S1'],
      outputs: ['S1_inc'],
      parameters: [{ name: 'Temperature', value: '37', unit: '°C' }]
    }]
  };

  // Case 1: submit_extraction with a minor error followed by 2 malformed tool calls -> preserves draft instead of empty fallback
  let turn1 = 0;
  let oneshotCalled = false;
  const llmMock1 = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'MiniMax-M3.1-Flash',
    chatCompletion: async () => {
      turn1++;
      if (turn1 === 1) {
        return {
          content: '',
          toolCalls: [{
            id: 'c1',
            name: 'submit_extraction',
            argumentsText: JSON.stringify({
              samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
              protocols: [{ name: 'Incubation', inputs: ['S1', 'S2'], outputs: ['S1_inc'], parameters: [{ name: 'Temp', value: '37', unit: '°C' }] }]
            }),
            arguments: {
              samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
              protocols: [{ name: 'Incubation', inputs: ['S1', 'S2'], outputs: ['S1_inc'], parameters: [{ name: 'Temp', value: '37', unit: '°C' }] }]
            },
            parseError: null
          }],
          finishReason: 'tool_calls',
          model: 'MiniMax-M3.1-Flash'
        };
      }
      return {
        content: '',
        toolCalls: [{ id: `bad_${turn1}`, name: 'isa_patch_draft', argumentsText: '{not valid', arguments: null, parseError: 'Unexpected token' }],
        finishReason: 'tool_calls',
        model: 'MiniMax-M3.1-Flash'
      };
    },
    callTogetherAI: async () => {
      oneshotCalled = true;
      return null;
    }
  };

  w.Elab2ArcLLM = llmMock1;
  const res1 = await AGENT_MOD.runExtractionAgent({
    protocolText: 'Incubate S1 at 37 °C.',
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 5,
    forceToolLoop: true
  });
  assert.equal(oneshotCalled, false, 'should preserve cached draft rather than falling back to failing one-shot');
  assert.ok(res1.llmData && res1.llmData.protocols.length === 1);
  assert.equal(res1.report.completedFromCachedDraft, true);

  // Case 2: isa_validate_draft succeeds, then model calls submit_extraction with empty protocols -> preserves cached valid draft
  let turn2 = 0;
  const llmMock2 = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'MiniMax-M3.1-Flash',
    chatCompletion: async () => {
      turn2++;
      if (turn2 === 1) {
        return {
          content: '',
          toolCalls: [{
            id: 'v1',
            name: 'isa_validate_draft',
            argumentsText: JSON.stringify(validDraft),
            arguments: validDraft,
            parseError: null
          }],
          finishReason: 'tool_calls',
          model: 'MiniMax-M3.1-Flash'
        };
      }
      return {
        content: '',
        toolCalls: [{
          id: 's1',
          name: 'submit_extraction',
          argumentsText: '{"samples":[],"protocols":[]}',
          arguments: { samples: [], protocols: [] },
          parseError: null
        }],
        finishReason: 'tool_calls',
        model: 'MiniMax-M3.1-Flash'
      };
    }
  };

  w.Elab2ArcLLM = llmMock2;
  const res2 = await AGENT_MOD.runExtractionAgent({
    protocolText: 'Incubate S1 at 37 °C.',
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 4,
    forceToolLoop: true
  });
  assert.ok(res2.llmData && res2.llmData.protocols.length === 1);
  assert.equal(res2.llmData.protocols[0].name, 'Incubation');
  assert.equal(res2.report.partialReason, 'empty_submit_preserved_cached_draft');
});

test('Plan A: MiniMax-M3.1-Flash and MiniMax-M4 apply reasoning_split, reasoning_effort=low, temperature=1.0, top_p=0.95 and use verified 1M-context max_tokens (500000 / 262144)', () => {
  const w = createLlmWindow(null, 'custom', false);
  assert.equal(w.Elab2ArcLLM.getModelContextWindow('MiniMax-M3.1-Flash'), 1000000);
  assert.equal(w.Elab2ArcLLM.getModelMaxOutputTokens('MiniMax-M3.1-Flash'), 524288);
  assert.equal(w.Elab2ArcLLM.getDefaultMaxTokens('MiniMax-M3.1-Flash'), 500000);
  assert.equal(w.Elab2ArcLLM.getDefaultMaxTokens('MiniMax-M3.1'), 500000);
  assert.equal(w.Elab2ArcLLM.getModelContextWindow('MiniMax-M4'), 1000000);
  assert.equal(w.Elab2ArcLLM.getDefaultMaxTokens('MiniMax-M4'), 262144);
  assert.equal(w.Elab2ArcLLM.getModelContextWindow('MiniMax-M2.7'), 204800);
  assert.equal(w.Elab2ArcLLM.getDefaultMaxTokens('MiniMax-M2.7'), 102400);
  const bodyFlash = { model: 'MiniMax-M3.1-Flash', max_tokens: 500000 };
  w.Elab2ArcLLM.applyModelThinkingParams(bodyFlash, 'MiniMax-M3.1-Flash', 'dataplan', 'hybrid_fast');
  assert.equal(bodyFlash.reasoning_split, true);
  assert.equal(bodyFlash.reasoning_effort, 'low');
  assert.equal(bodyFlash.temperature, 1.0);
  assert.equal(bodyFlash.top_p, 0.95);
  assert.equal(bodyFlash.max_tokens, 500000);

  const bodyM4 = { model: 'MiniMax-M4', max_tokens: 262144 };
  w.Elab2ArcLLM.applyModelThinkingParams(bodyM4, 'MiniMax-M4', 'dataplan', 'agentic');
  assert.equal(bodyM4.reasoning_split, true);
  assert.equal(bodyM4.reasoning_effort, 'low', 'MiniMax-M4 bounds reasoning_effort to avoid 120s gateway timeouts');
  assert.equal(bodyM4.temperature, 1.0);
  assert.equal(bodyM4.top_p, 0.95);
  assert.equal(bodyM4.max_tokens, 262144);
});

test('Opus H3 & M5: generic 400 error does not disable MiniMax Flash reasoning_effort; hybrid_fast accepts explicit removeProtocols repair', async () => {
  // H3: HTTP 400 "context length invalid" must NOT trigger reasoning_effort downgrade or cache 'none'
  const sentBodies = [];
  const w = createLlmWindow(async (_url, init) => {
    sentBodies.push(JSON.parse(init.body));
    return {
      ok: false,
      status: 400,
      headers: new Map([['content-type', 'application/json']]),
      clone() { return this; },
      text: async () => JSON.stringify({ error: { message: 'context length invalid for this request' } })
    };
  }, 'custom', true);
  w.localStorage.setItem('llmCustomModel', 'MiniMax-M3.1-Flash');
  w.localStorage.setItem('llmCustomEndpoint', 'https://h.dataplan.top/v1/chat/completions');
  let threw = false;
  let chatRes = null;
  try {
    chatRes = await w.Elab2ArcLLM.chatCompletion({
      messages: [{ role: 'user', content: 'hi' }],
      reasoningEffort: 'low',
      mode: 'hybrid_fast'
    });
  } catch (_) {
    threw = true;
  }
  assert.ok(threw || (chatRes && chatRes.error), 'non-reasoning_effort 400 should surface as error without downgrading reasoning_effort');
  assert.equal(sentBodies.length, 1, 'should not retry reasoning_effort on unrelated 400');
  assert.equal(sentBodies[0].reasoning_effort, 'low');
  // Confirm capability cache was NOT poisoned to 'none'
  const nextBody = { model: 'MiniMax-M3.1-Flash' };
  w.Elab2ArcLLM.applyModelThinkingParams(nextBody, 'MiniMax-M3.1-Flash', 'custom', 'hybrid_fast');
  assert.equal(nextBody.reasoning_effort, 'low', 'reasoning_effort cache must remain intact after unrelated 400');

  // M5: hybrid_fast repair with removeProtocols is accepted even when populated param count decreases
  let callN = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'MiniMax-M3.1-Flash',
    chatCompletion: async () => {
      callN++;
      if (callN === 1) {
        return {
          content: JSON.stringify({
            samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
            protocols: [
              { name: 'Incubation', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temp', value: '37', unit: '°C' }, { name: 'Time', value: '30', unit: 'min' }] },
              // Bad duplicate protocol with empty name -> triggers hard validation error
              { name: '', inputs: ['S1_out'], outputs: ['S1_bad'], parameters: [{ name: 'Noise', value: '1', unit: 'mL' }] }
            ]
          }),
          toolCalls: []
        };
      }
      return {
        content: JSON.stringify({ removeProtocols: [1] }),
        toolCalls: []
      };
    }
  };
  const res = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: 'Incubate S1 at 37 °C for 30 min.',
    fetchImpl: async () => ({ ok: false, status: 500 })
  });
  assert.equal(res.report.repairAccepted, true, 'explicit removeProtocols repair should be accepted despite lower populated param count');
  assert.equal(res.llmData.protocols.length, 1);
});

test('Plan C: MiniMax-M3.1-Flash hybrid_fast uses chatCompletion with same-prefix 1-turn repair, strict-improvement gate, and materialization', async () => {
  const w = createLlmWindow(null, 'dataplan', true);
  const recordedMessages = [];
  let oneshotCalls = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'MiniMax-M3.1-Flash',
    chatCompletion: async ({ messages }) => {
      recordedMessages.push(JSON.parse(JSON.stringify(messages)));
      if (recordedMessages.length === 1) {
        // Turn 1: emits 0-parameter stub on a measured protocol -> triggers 1-turn surgical repair
        return {
          content: JSON.stringify({
            samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
            protocols: [{ name: 'Incubation', inputs: ['S1'], outputs: ['S1_out'], parameters: [] }]
          }),
          toolCalls: [],
          usage: { prompt_tokens: 500, completion_tokens: 80 }
        };
      }
      // Turn 2: surgical patch adding the missing parameters
      return {
        content: JSON.stringify({
          patchProtocols: [{
            index: 0,
            addParameters: [
              { name: 'Temperature', value: '37', unit: '°C' },
              { name: 'Duration', value: '30', unit: 'min' },
              { name: 'Volume', value: '50', unit: 'mL' },
              { name: 'Speed', value: '200', unit: 'rpm' },
              { name: 'Concentration', value: '120', unit: 'ng/µL' }
            ]
          }]
        }),
        toolCalls: [],
        usage: { prompt_tokens: 700, prompt_tokens_details: { cached_tokens: 490 }, completion_tokens: 60 }
      };
    },
    callTogetherAI: async () => { oneshotCalls++; return null; }
  };
  const proto = 'Protocol: Inoculate S1 (Escherichia coli K-12) in 50 mL LB medium and incubate at 37 °C for 30 min at 200 rpm. ' +
    'Harvest cells by centrifugation, resuspend in 10 µL elution buffer, measure DNA concentration (120 ng/µL), and dilute to 500 µL before reading absorbance at 600 nm.';
  const res = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: proto,
    fetchImpl: async () => ({ ok: false, status: 500 })
  });
  assert.equal(oneshotCalls, 0);
  assert.equal(recordedMessages.length, 2, 'should run 1 extraction + 1 surgical repair');
  // Verify exact prefix preserved for server-side prompt caching
  assert.deepEqual(recordedMessages[1][0], recordedMessages[0][0]);
  assert.deepEqual(recordedMessages[1][1], recordedMessages[0][1]);
  assert.equal(res.report.mode, 'hybrid_fast');
  assert.equal(res.report.turns, 2);
  assert.equal(res.report.repairAccepted, true);
  assert.equal(res.llmData.protocols[0].parameters.length, 5);
});

test('Plan C: ontology_batch_search handles strings/objects/pipes with per-query budget & applyDraftPatch resolves pre-patch indices + cascades sample renames', async () => {
  const w = createLlmWindow(null, 'custom', true);
  const agent = w.Elab2ArcAgent;
  agent.clearOlsCache();

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ([
      { Accession: 'NCBITaxon:562', FK_Ontology: 'NCBITAXON', Name: 'Escherichia coli', IsObsolete: false, Description: '' }
    ])
  });

  // Pipe-delimited string with budget cap = 2
  const bRes = await agent.ontologyBatchSearch('Escherichia coli|CCCP|glucose', { fetchImpl: mockFetch, budgetRemaining: 2 });
  assert.equal(bRes.ok, true);
  assert.equal(bRes.executedQueries, 2);
  assert.equal(bRes.truncatedByBudget, true);

  // applyDraftPatch: pre-patch index resolution + sample rename cascade + removeProtocols last
  const base = {
    samples: [{ name: 'OldSample', organism: 'E. coli', characteristics: [] }],
    protocols: [
      { name: 'Bogus', inputs: ['OldSample'], outputs: ['B1'], parameters: [] },
      { name: 'Culture', inputs: ['OldSample'], outputs: ['C1'], parameters: [{ name: 'Temp', value: '37', unit: '°C' }, { name: 'Noise', value: 'x', unit: '' }] }
    ]
  };
  const { patched, appliedPatches, rejectedPatches, hasExplicitRemoval } = agent.applyDraftPatch(base, {
    patchSamples: [{ index: 0, newName: 'S_Renamed' }],
    patchProtocols: [{ index: 1, removeParameters: ['Noise'], addParameters: [{ name: 'Time', value: '16', unit: 'h' }] }],
    removeProtocols: [0]
  });
  assert.equal(rejectedPatches.length, 0);
  assert.ok(appliedPatches >= 3);
  assert.equal(hasExplicitRemoval, true);
  assert.equal(patched.samples[0].name, 'S_Renamed');
  assert.equal(patched.protocols.length, 1);
  assert.equal(patched.protocols[0].name, 'Culture');
  assert.deepEqual(Array.from(patched.protocols[0].inputs), ['S_Renamed'], 'sample rename cascaded into protocol inputs');
  assert.deepEqual(Array.from(patched.protocols[0].parameters.map(p => p.name)), ['Temp', 'Time']);

  // protocol_inspect_structure wraps table rows in UNTRUSTED markers
  const cleaned = agent.cleanProtocolTextForExtraction('data:image/png;base64,AAAA\n\n\n\n| Sample | Conc (mM) |\n|---|---|\n| S1 | 10 |\n| S2 | 20 |\n| S3 | 30 |');
  assert.ok(!cleaned.includes('base64,AAAA'));
  const tbls = agent.extractSourceTables(cleaned);
  const insp = agent.inspectProtocolStructure(tbls, cleaned, { tableId: 'T1', rowStart: 1, rowLimit: 2 });
  assert.equal(insp.ok, true);
  assert.equal(insp.rowCountReturned, 2);
  assert.ok(insp.rowsBlock.includes('BEGIN UNTRUSTED TABLE DATA'));
  assert.ok(insp.rowsBlock.includes('END UNTRUSTED TABLE DATA'));
});

test('Plan C: one-shot draft passes through materializeAndNormalizeDraft + isa-generation resolveProtocolInputs without conflict', () => {
  const w = createLlmWindow(null, 'custom', true);
  const isaSrc = fs.readFileSync(path.join(APP_JS, 'modules', 'isa-generation-20260422-1145.js'), 'utf8');
  w.eval(isaSrc);
  const draft = {
    samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }, { name: 'S2', organism: 'E. coli', characteristics: [] }],
    protocols: [
      { name: 'Culture', inputs: ['S1', 'S2'], outputs: ['S1_cult', 'S2_cult'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] },
      { name: 'Harvest', inputs: [], outputs: [], parameters: [{ name: 'Speed', value: '4000', unit: 'rpm' }] }
    ]
  };
  w.Elab2ArcAgent.materializeAndNormalizeDraft(draft, []);
  assert.deepEqual(Array.from(draft.protocols[1].inputs), ['S1_cult', 'S2_cult']);
  assert.equal(draft.protocols[1].outputs.length, 2);
  const resolved = w.Elab2ArcISA.resolveProtocolInputs(draft);
  assert.deepEqual(Array.from(resolved[0]), ['S1', 'S2']);
  assert.deepEqual(Array.from(resolved[1]), ['S1_cult', 'S2_cult']);

  // Table header unit parser + HTML &nbsp; decoding + uniform-array collapse
  const htmlTbl = '<table><tr><th>sample&nbsp;</th><th>ng/µl</th><th>volume in µl</th><th>ng DNA</th><th>OD 600 ( Tecan measurement )</th></tr><tr><td>S1</td><td>45.0</td><td>11</td><td>495</td><td>0.72</td></tr></table>';
  const tbls = w.Elab2ArcAgent.extractSourceTables(htmlTbl);
  assert.equal(tbls.length, 1);
  assert.equal(tbls[0].headers[0].name, 'sample');
  assert.equal(tbls[0].headers[1].unit, 'ng/µl');
  assert.equal(tbls[0].headers[2].unit, 'µl');
  assert.equal(tbls[0].headers[3].unit, 'ng');
  assert.equal(tbls[0].headers[4].unit, '', 'prose parenthetical (Tecan measurement) must NOT become a unit');

  const mismatchDraft = {
    samples: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    protocols: [{
      name: 'Digest',
      inputs: ['A', 'B', 'C'],
      outputs: ['A_d', 'B_d', 'C_d'],
      parameters: [{ name: 'gDNA volume', value: ['15', '15', '15', '15', '15', '15', '15'], unit: 'µL' }]
    }]
  };
  w.Elab2ArcAgent.materializeAndNormalizeDraft(mismatchDraft, []);
  assert.equal(mismatchDraft.protocols[0].parameters[0].value, '15', 'uniform array with mismatched rowCount collapses to scalar');
});

test('P2: validateLlmDataDraft rejects 0-parameter stubs and warns on missing physical units', () => {
  const w = createLlmWindow(null, 'custom', true);
  const measuredProto = 'Protocol: Inoculate E. coli K-12 in 50 mL LB medium and incubate at 37 °C for 30 min at 200 rpm. ' +
    'Harvest cells by centrifugation and resuspend in 10 µL elution buffer. Measure DNA concentration (120 ng/µL) and add 0.5 mg/mL inhibitor stock to a final volume of 500 µL before reading absorbance at 600 nm.';
  const stub = { samples: [{ name: 'S1' }], protocols: [{ name: 'Step 1', inputs: ['S1'], outputs: ['S2'], parameters: [], factors: [] }] };
  const r1 = w.Elab2ArcAgent.validateLlmDataDraft(stub, measuredProto);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some(e => e.code === 'ZERO_PARAMETERS_ON_MEASURED_PROTOCOL'));

  const noUnit = { samples: [{ name: 'S1' }], protocols: [{ name: 'Step 1', inputs: ['S1'], outputs: ['S2'], parameters: [{ name: 'DNA Concentration', value: '120', unit: '' }] }] };
  const r2 = w.Elab2ArcAgent.validateLlmDataDraft(noUnit, measuredProto);
  assert.ok(r2.warnings.some(warn => warn.code === 'MISSING_PHYSICAL_UNIT'));
});

test('P3: isa-generation splits per-row mixed-unit strings (0.5 mg/mL, 200 nM, 150 µg, 0.05%) into Unitized cells', () => {
  const isaSrc = fs.readFileSync(path.join(APP_JS, 'modules', 'isa-generation-20260422-1145.js'), 'utf8');
  const unitizedCalls = [];
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
  const w = dom.window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error() {} };
  w.arctrl = {
    OntologyAnnotation: class { constructor(name, src, acc) { this.Name = name; this.TermSourceREF = src; this.TermAccessionNumber = acc; } },
    CompositeHeader: {
      input: () => 'Input', output: () => 'Output',
      parameter: (oa) => `Parameter [${oa.Name}]`,
      factor: (oa) => `Factor [${oa.Name}]`,
      protocolREF: () => 'Protocol REF'
    },
    CompositeCell: {
      createFreeText: (v) => ({ isFreeText: true, val: v }),
      createTerm: (oa) => ({ isTerm: true, oa }),
      createUnitized: (v, oa) => { const c = { isUnitized: true, val: v, unit: oa.Name, src: oa.TermSourceREF }; unitizedCalls.push(c); return c; }
    },
    ArcTable: { init: (name) => ({ Name: name, Columns: [], AddColumn(h, cells) { this.Columns.push({ h, cells }); } }) },
    IOType: { source: () => 'Source', sample: () => 'Sample', data: () => 'Data' }
  };
  w.eval(isaSrc);
  w.Elab2ArcISA.createProcessTable({
    name: 'Phenotyping',
    inputs: ['S1', 'S2', 'S3', 'S4'],
    outputs: ['O1', 'O2', 'O3', 'O4'],
    parameters: [{ name: 'Inhibitor concentration', value: ['0.5 mg/mL', '200 nM', '150 µg', '0.05%'], unit: '' }]
  }, 1, new Set());
  assert.equal(unitizedCalls.length, 4);
  assert.deepEqual(unitizedCalls.map(c => c.val), ['0.5', '200', '150', '0.05']);
  assert.ok(unitizedCalls.every(c => c.unit && c.unit.length > 0));
});

test('Mandatory patch nudge: blocks premature submit ONCE on UNEXPANDED_MULTI_RUN and succeeds after isa_patch_draft', async () => {
  const w = createLlmWindow(null, 'custom', true);
  const multiRunProto = [
    '# Repeated BioLector Assay Across 4 Dated Runs',
    'All runs test Strain_A and Strain_B in standard M9 glucose medium at 30 °C and 800 rpm for 24 h.',
    '## 2025-08-01',
    'Inoculate Strain_A (OD600 = 0.12) and Strain_B (OD600 = 0.15) in 200 µL wells. Measure final OD600 after 24 h.',
    '## 2025-08-08',
    'Inoculate Strain_A (OD600 = 0.14) and Strain_B (OD600 = 0.16) in 200 µL wells. Measure final OD600 after 24 h.',
    '## 2025-08-15',
    'Inoculate Strain_A (OD600 = 0.11) and Strain_B (OD600 = 0.18) in 200 µL wells. Measure final OD600 after 24 h.',
    '## 2025-08-22',
    'Inoculate Strain_A (OD600 = 0.13) and Strain_B (OD600 = 0.17) in 200 µL wells. Measure final OD600 after 24 h.'
  ].join('\n');

  const unexpandedDraft = {
    samples: [
      { name: 'Strain_A', organism: 'Escherichia coli', characteristics: [] },
      { name: 'Strain_B', organism: 'Escherichia coli', characteristics: [] }
    ],
    protocols: [{
      name: 'Cultivation',
      inputs: ['Strain_A', 'Strain_B'],
      outputs: ['Strain_A_out', 'Strain_B_out'],
      parameters: [
        { name: 'Temperature', value: '30', unit: '°C' },
        { name: 'Shaking speed', value: '800', unit: 'rpm' },
        { name: 'Volume', value: '200', unit: 'µL' },
        { name: 'Duration', value: '24', unit: 'h' }
      ]
    }]
  };

  const toolReplies = [];
  let turn = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'custom',
    getSelectedModel: () => 'Inkling-2-Mini-MLX-4bit',
    chatCompletion: async ({ messages }) => {
      const lastTool = [...messages].reverse().find(m => m.role === 'tool');
      if (lastTool) toolReplies.push(JSON.parse(lastTool.content));
      turn++;
      if (turn === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'v1', name: 'isa_validate_draft', argumentsText: JSON.stringify(unexpandedDraft), arguments: unexpandedDraft, parseError: null }]
        };
      }
      if (turn === 2) {
        // Premature submit ignoring PATCH_REQUIRED -> must be blocked ONCE
        return {
          content: '',
          toolCalls: [{ id: 's1', name: 'submit_extraction', argumentsText: '{"useLastValidated":true}', arguments: { useLastValidated: true }, parseError: null }]
        };
      }
      if (turn === 3) {
        // Surgical patch expanding all 4 dated runs via rowDesign
        const patchArgs = {
          patchProtocols: [{
            index: 0,
            rowDesign: {
              inputs: ['Strain_A', 'Strain_B'],
              factors: [{ name: 'Run Date', values: ['2025-08-01', '2025-08-08', '2025-08-15', '2025-08-22'], asParameter: true }],
              outputSuffix: 'cult'
            }
          }]
        };
        return {
          content: '',
          toolCalls: [{ id: 'p1', name: 'isa_patch_draft', argumentsText: JSON.stringify(patchArgs), arguments: patchArgs, parseError: null }]
        };
      }
      return {
        content: '',
        toolCalls: [{ id: 's2', name: 'submit_extraction', argumentsText: '{"useLastValidated":true}', arguments: { useLastValidated: true }, parseError: null }]
      };
    }
  };

  const res = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: multiRunProto,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 6,
    forceToolLoop: true
  });

  assert.equal(toolReplies[0].nextAction, 'PATCH_REQUIRED', 'isa_validate_draft must set nextAction=PATCH_REQUIRED on UNEXPANDED_MULTI_RUN');
  assert.equal(toolReplies[1].ok, false, 'first premature submit_extraction must be blocked');
  assert.equal(toolReplies[1].patchRequired, true, 'blocked submit must set patchRequired=true');
  assert.match(toolReplies[1].error, /isa_patch_draft/i);
  assert.equal(toolReplies[2].nextAction, 'SUBMIT_NOW', 'isa_patch_draft must advance to SUBMIT_NOW');
  assert.equal(res.report.mandatoryPatchNudgeIssued, true);
  assert.equal(res.report.turns, 4);
  assert.equal(res.llmData.protocols[0].inputs.length, 8, 'patched draft with 2 strains x 4 dated runs must be returned');
});

test('Mandatory patch nudge: blocks ONCE on LOW_NUMERIC_COVERAGE < 25%, allows 2nd submit & direct re-submit & final turn without infinite loop', async () => {
  const w = createLlmWindow(null, 'custom', true);
  const measuredProto = [
    'Protocol with 12 distinct numeric measurements:',
    'Prepare buffer with 50 mM Tris, 150 mM NaCl, 5 mM MgCl2, 10 mM KCl, 2 mM DTT, 1 mM EDTA, 20 mM HEPES, 100 mM sucrose.',
    'Incubate cells at 37 °C for 45 min at 220 rpm in 500 µL volume, add 25 µM CCCP, spin at 4000 rpm for 15 min, resuspend in 75 µL, read at 600 nm (OD600 = 0.65).'
  ].join('\n');

  const sparseDraft = {
    samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
    protocols: [{
      name: 'Incubation',
      inputs: ['S1'],
      outputs: ['S1_out'],
      // Only 1 out of 15+ distinct measurements (~6% < 25%) -> severe LOW_NUMERIC_COVERAGE
      parameters: [{ name: 'Temperature', value: '37', unit: '°C' }]
    }]
  };

  // Subcase A: useLastValidated blocked once, then 2nd submit WITHOUT patching succeeds cleanly (no duplicate_call_blocked, no loop)
  const repliesA = [];
  let turnA = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'custom',
    getSelectedModel: () => 'Inkling-2-Mini-MLX-4bit',
    chatCompletion: async ({ messages }) => {
      const lastTool = [...messages].reverse().find(m => m.role === 'tool');
      if (lastTool) repliesA.push(JSON.parse(lastTool.content));
      turnA++;
      if (turnA === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'v1', name: 'isa_validate_draft', argumentsText: JSON.stringify(sparseDraft), arguments: sparseDraft, parseError: null }]
        };
      }
      return {
        content: '',
        toolCalls: [{ id: `s_${turnA}`, name: 'submit_extraction', argumentsText: '{"useLastValidated":true}', arguments: { useLastValidated: true }, parseError: null }]
      };
    }
  };

  const resA = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: measuredProto,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 5,
    forceToolLoop: true
  });
  assert.equal(repliesA[0].nextAction, 'PATCH_REQUIRED', 'severe LOW_NUMERIC_COVERAGE (<25%) must trigger PATCH_REQUIRED');
  assert.ok(repliesA[0].numericCoverage.pct < 25);
  assert.equal(repliesA[1].ok, false);
  assert.equal(repliesA[1].patchRequired, true);
  assert.equal(resA.report.turns, 3, '2nd submit attempt must succeed without looping');
  assert.equal(resA.llmData.protocols[0].name, 'Incubation', 'lastValidDraft must be preserved');

  // Subcase B: direct submit_extraction({ samples, protocols }) re-submitting unexpanded draft -> blocked once, succeeds on 2nd attempt
  const repliesB = [];
  let turnB = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'custom',
    getSelectedModel: () => 'Inkling-2-Mini-MLX-4bit',
    chatCompletion: async ({ messages }) => {
      const lastTool = [...messages].reverse().find(m => m.role === 'tool');
      if (lastTool) repliesB.push(JSON.parse(lastTool.content));
      turnB++;
      return {
        content: '',
        toolCalls: [{ id: `sub_${turnB}`, name: 'submit_extraction', argumentsText: JSON.stringify(sparseDraft), arguments: sparseDraft, parseError: null }]
      };
    }
  };
  const resB = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: measuredProto,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 4,
    forceToolLoop: true
  });
  assert.equal(repliesB.length, 1);
  assert.equal(repliesB[0].ok, false);
  assert.equal(repliesB[0].patchRequired, true);
  assert.equal(resB.report.turns, 2, 'direct re-submit must succeed on 2nd try');
  assert.equal(resB.llmData.protocols[0].name, 'Incubation');

  // Subcase C: final turn (turn === effectiveMaxTurns) allows submit immediately without blocking
  let turnC = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'custom',
    getSelectedModel: () => 'Inkling-2-Mini-MLX-4bit',
    chatCompletion: async () => {
      turnC++;
      if (turnC === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'v1', name: 'isa_validate_draft', argumentsText: JSON.stringify(sparseDraft), arguments: sparseDraft, parseError: null }]
        };
      }
      return {
        content: '',
        toolCalls: [{ id: 's_final', name: 'submit_extraction', argumentsText: '{"useLastValidated":true}', arguments: { useLastValidated: true }, parseError: null }]
      };
    }
  };
  const resC = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: measuredProto,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 2,
    forceToolLoop: true
  });
  assert.equal(resC.report.turns, 2);
  assert.equal(resC.report.mandatoryPatchNudgeIssued, undefined, 'final turn submission must not be blocked');
  assert.equal(resC.llmData.protocols[0].name, 'Incubation');
});

test('Mandatory patch nudge: normal drafts with >= 25% numeric coverage and no UNEXPANDED_MULTI_RUN submit on first try', async () => {
  const w = createLlmWindow(null, 'custom', true);
  const measuredProto = [
    'Protocol with 10 distinct numeric measurements:',
    'Prepare buffer with 50 mM Tris, 150 mM NaCl, 5 mM MgCl2, 10 mM KCl, 2 mM DTT.',
    'Incubate at 37 °C for 45 min at 220 rpm in 500 µL volume and read absorbance at 600 nm.'
  ].join('\n');

  const adequateDraft = {
    samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
    protocols: [{
      name: 'Incubation',
      inputs: ['S1'],
      outputs: ['S1_out'],
      // 4 out of 10 distinct measurements = 40% (>= 25%, still < 70% so LOW_NUMERIC_COVERAGE warning exists, but NOT severe!)
      parameters: [
        { name: 'Temperature', value: '37', unit: '°C' },
        { name: 'Duration', value: '45', unit: 'min' },
        { name: 'Shaking speed', value: '220', unit: 'rpm' },
        { name: 'Volume', value: '500', unit: 'µL' }
      ]
    }]
  };

  const replies = [];
  let turn = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'custom',
    getSelectedModel: () => 'Inkling-2-Mini-MLX-4bit',
    chatCompletion: async ({ messages }) => {
      const lastTool = [...messages].reverse().find(m => m.role === 'tool');
      if (lastTool) replies.push(JSON.parse(lastTool.content));
      turn++;
      if (turn === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'v1', name: 'isa_validate_draft', argumentsText: JSON.stringify(adequateDraft), arguments: adequateDraft, parseError: null }]
        };
      }
      return {
        content: '',
        toolCalls: [{ id: 's1', name: 'submit_extraction', argumentsText: '{"useLastValidated":true}', arguments: { useLastValidated: true }, parseError: null }]
      };
    }
  };

  const res = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: measuredProto,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 5,
    forceToolLoop: true
  });

  assert.ok(replies[0].numericCoverage.pct >= 25, `expected >= 25% coverage, got ${replies[0].numericCoverage.pct}%`);
  assert.notEqual(replies[0].nextAction, 'PATCH_REQUIRED', 'draft with >=25% coverage and no UNEXPANDED_MULTI_RUN must not force PATCH_REQUIRED');
  assert.equal(replies[0].nextAction, 'PATCH_OR_SUBMIT');
  assert.equal(res.report.turns, 2, 'must submit cleanly on first try');
  assert.equal(res.report.mandatoryPatchNudgeIssued, undefined);
  assert.equal(res.llmData.protocols[0].parameters.length, 4);
});

test('MiniMax M3.1 fixes: repairJSON heals dropped {" and missing commas outside strings', () => {
  const w = createLlmWindow(null, 'dataplan', false);
  // Real MiniMax-M3.1-Flash corruption observed on ux511 ("nit":""},name":"Incu")
  const droppedOpen = '{"samples":[{"name":"S1"}],"protocols":[{"name":"Step1","parameters":[{"name":"Temp","value":"37","unit":"°C"},name":"Time","value":"30","unit":"min"}]}]}';
  const parsed1 = w.Elab2ArcLLM.tryParseJsonResponse(droppedOpen, '');
  assert.ok(parsed1 && parsed1.parsed, 'should repair dropped {" after },');
  assert.equal(parsed1.parsed.protocols[0].parameters.length, 2);
  assert.equal(parsed1.parsed.protocols[0].parameters[1].name, 'Time');

  // Missing comma between single-line JSON fields + string literal containing },name": must stay untouched
  const missingComma = '{"samples":[{"name":"S1","note":"keep },name\\": verbatim"}],"protocols":[{"name":"Step1" "inputs":["S1"] "outputs":["S1_out"]}]}';
  const parsed2 = w.Elab2ArcLLM.tryParseJsonResponse(missingComma);
  assert.ok(parsed2 && parsed2.parsed, 'should repair missing single-line commas without corrupting string literals');
  assert.equal(parsed2.parsed.samples[0].note, 'keep },name": verbatim');
  assert.deepEqual([...parsed2.parsed.protocols[0].outputs], ['S1_out']);
});

test('MiniMax M3.1 fixes: extractSourceTables handles HTML colspan group headers without off-by-1 row shift', () => {
  const w = createLlmWindow(null, 'dataplan', true);
  const phageHtml = `<table><tbody>
    <tr><td>&nbsp;</td><td colspan="3"><strong>Nanodrop</strong></td><td colspan="3"><strong>Qubit</strong></td></tr>
    <tr><td>sample</td><td>ng/µl</td><td>A260/A280</td><td>A260/A230</td><td>1.) ng/µl</td><td>2.) ng/µl</td><td>average ng/µl</td></tr>
    <tr><td>B_R1</td><td>734</td><td>1.8</td><td>2.1</td><td>292</td><td>107</td><td>199.5</td></tr>
    <tr><td>BD_R3</td><td>523</td><td>1.7</td><td>2.0</td><td>173</td><td>94.2</td><td>133.6</td></tr>
  </tbody></table>`;
  const tables = w.Elab2ArcAgent.extractSourceTables(phageHtml);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].rowCount, 2, 'sub-header row must not be treated as data row 0');
  assert.equal(tables[0].rows[0][0], 'B_R1');
  assert.equal(tables[0].rows[1][0], 'BD_R3');
  assert.equal(tables[0].headers[0].raw, 'sample');
  assert.equal(tables[0].headers[1].raw, 'Nanodrop ng/µl');
  assert.equal(tables[0].headers[1].unit, 'ng/µl');
  assert.equal(tables[0].headers[6].raw, 'Qubit average ng/µl');
  assert.equal(tables[0].headers[6].unit, 'ng/µl');

  // Blank dataFiles: [""] and underscore/space duplicate columns are cleaned during materialization
  const draft = {
    samples: [{ name: 'B_R1' }, { name: 'BD_R3' }],
    protocols: [{
      name: 'DNA QC',
      dataFiles: [''],
      parameters: [
        { name: 'Nanodrop_conc', value: ['734'], unit: 'ng/µl' },
        { name: 'Temp', value: ['25'], unit: '°C' }
      ],
      rowSource: {
        table: 'T1',
        columnMap: {
          sample: 'input',
          'Nanodrop ng/µl': 'param:Nanodrop conc'
        }
      }
    }]
  };
  w.Elab2ArcAgent.materializeTableRows(draft, tables);
  w.Elab2ArcAgent.normalizeDraftParameterValues(draft);
  assert.equal(draft.protocols[0].dataFiles, undefined, 'blank dataFiles [""] should be stripped');
  assert.deepEqual([...draft.protocols[0].inputs], ['B_R1', 'BD_R3']);
  assert.equal(draft.protocols[0].parameters.filter(p => /nanodrop/i.test(p.name)).length, 1, 'underscore vs space param names should deduplicate');
  assert.equal(draft.protocols[0].parameters.find(p => p.name === 'Temp').value, '25', 'single-element array should collapse to scalar');
  const val = w.Elab2ArcAgent.validateLlmDataDraft(draft, '', tables);
  assert.equal(val.ok, true, JSON.stringify(val.errors));
});

test('MiniMax M3.1 fixes: hybrid_fast activates on MiniMax-M3.1, omits responseFormat/temp=0.2, emits UI events with ok:true & draft, and sends valid JSON after Turn 1 fallback', async () => {
  const w = createLlmWindow(null, 'dataplan', true);
  const events = [];
  const chatCalls = [];
  let oneshotCalls = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'MiniMax-M3.1',
    chatCompletion: async (opts) => {
      chatCalls.push({
        temperature: opts.temperature,
        responseFormat: opts.responseFormat,
        messages: JSON.parse(JSON.stringify(opts.messages))
      });
      if (typeof opts.onStreamDelta === 'function') {
        opts.onStreamDelta({ kind: 'content', delta: '{"samples":[]}' });
      }
      if (chatCalls.length === 1) {
        // Return broken unparseable JSON on Turn 1 -> falls back to callTogetherAI
        return { content: '{"samples":[{"name":"S1"}], "protocols": [BROKEN', toolCalls: [] };
      }
      // Turn 2 surgical repair: includes 1 valid patch + 1 invalid sibling patch (partial patch acceptance)
      return {
        content: JSON.stringify({
          patchProtocols: [
            { index: 0, addParameters: [{ name: 'Temperature', value: '37', unit: '°C' }, { name: 'Duration', value: '30', unit: 'min' }, { name: 'Volume', value: '50', unit: 'mL' }, { name: 'Speed', value: '200', unit: 'rpm' }, { name: 'Concentration', value: '120', unit: 'ng/µL' }] },
            { index: 99, addParameters: [{ name: 'Ghost', value: '1', unit: '' }] }
          ]
        }),
        toolCalls: []
      };
    },
    callTogetherAI: async () => {
      oneshotCalls++;
      return {
        samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
        protocols: [{ name: 'Incubation', inputs: ['S1'], outputs: ['S1_out'], parameters: [] }]
      };
    }
  };

  const proto = 'Protocol: Inoculate S1 (Escherichia coli K-12) in 50 mL LB medium and incubate at 37 °C for 30 min at 200 rpm. ' +
    'Harvest cells by centrifugation at 4000 rpm for 5 min, resuspend in 10 µL elution buffer, measure DNA concentration (120 ng/µL), and dilute to 500 µL before reading absorbance at 600 nm.';
  const res = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: proto,
    metadata: { assayId: 'test_m31', title: 'MiniMax M3.1 Test' },
    fetchImpl: async () => ({ ok: false, status: 500 }),
    onEvent: (ev) => events.push(ev)
  });

  assert.equal(res.report.mode, 'hybrid_fast', 'MiniMax-M3.1 alias should route to hybrid_fast');
  assert.equal(oneshotCalls, 1);
  assert.equal(chatCalls.length, 2);
  assert.equal(chatCalls[0].temperature, undefined, 'hybrid_fast must not force temperature: 0.2');
  assert.equal(chatCalls[0].responseFormat, undefined, 'hybrid_fast must not force responseFormat json_object');
  // Turn 2 assistant message must be valid serialized draft JSON, NOT the broken resp1.content!
  assert.doesNotThrow(() => JSON.parse(chatCalls[1].messages[2].content), 'Turn 2 must receive valid JSON draft after Turn 1 fallback');
  assert.equal(res.report.repairAccepted, true, 'partial patch with appliedPatches > 0 and strict error reduction should be accepted');
  assert.equal(res.llmData.protocols[0].parameters.length, 5);

  const runEnd = events.find(e => e.type === 'run_end');
  assert.ok(runEnd, 'run_end event emitted');
  assert.equal(runEnd.ok, true, 'hybrid_fast run_end must emit ok: true so UI shows Completed badge');
  assert.ok(runEnd.draft && runEnd.draft.protocols.length === 1, 'hybrid_fast run_end must emit draft for Live ISA Table Preview');
  assert.ok(events.some(e => e.type === 'turn_start' && e.turn === 1));
  assert.ok(events.some(e => e.type === 'stream_delta' && e.turn === 1));
  assert.ok(events.some(e => e.type === 'tool_end' && e.name === 'isa_validate_draft' && e.draft));
});

test('8-turn tool loop exits cleanly on finishReason=length with 0 tool calls instead of burning all turns', async () => {
  const w = createLlmWindow(null, 'dataplan', true);
  let chatCalls = 0;
  let oneshotCalls = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'deepseek-ai/DeepSeek-V4.1-Flash',
    chatCompletion: async () => {
      chatCalls++;
      return { content: '', toolCalls: [], finishReason: 'length' };
    },
    callTogetherAI: async () => {
      oneshotCalls++;
      return { samples: [{ name: 'S1' }], protocols: [{ name: 'Step1', inputs: ['S1'], outputs: ['S1_out'], parameters: [] }] };
    }
  };
  const res = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: 'Grow S1 at 37 °C for 30 min.',
    fetchImpl: async () => ({ ok: false, status: 500 }),
    maxTurns: 8,
    forceToolLoop: true
  });
  assert.equal(chatCalls, 1, 'must stop immediately after 1 length-exhausted turn');
  assert.equal(oneshotCalls, 1, 'should fall back cleanly to one-shot');
  assert.equal(res.report.fallbackReason, 'turn_length_exhausted');
});

test('materializeSequentialIO aligns 1-to-N splits, N-to-1 pools, and 1-row uniform parallel arrays; hybrid_fast respects steering.stop()', async () => {
  const w = createLlmWindow(null, 'dataplan', true);
  const draft = {
    samples: [{ name: 'S1' }, { name: 'S2' }, { name: 'S3' }],
    protocols: [
      {
        name: 'Library split (1-to-2)',
        inputs: ['S1', 'S2', 'S3'],
        outputs: ['S1_L1', 'S1_L2', 'S2_L1', 'S2_L2', 'S3_L1', 'S3_L2'],
        parameters: [{ name: 'Input DNA', value: ['400', '410', '420'], unit: 'ng' }]
      },
      {
        name: 'Pool libraries (3-to-1)',
        inputs: ['S1_L1', 'S2_L1', 'S3_L1'],
        outputs: ['Pool_1'],
        parameters: [{ name: 'Volume', value: '10', unit: 'µL' }]
      },
      {
        name: 'Dilution series (1-row parallel arrays)',
        inputs: ['Pool_1'],
        outputs: ['Pool_diluted'],
        parameters: [
          { name: 'Primer volume', value: ['3', '6', '12'], unit: 'µL' },
          { name: 'Primer concentration', value: ['20', '10', '5'], unit: 'µM' }
        ]
      }
    ]
  };
  w.Elab2ArcAgent.materializeSequentialIO(draft);
  assert.deepEqual([...draft.protocols[0].inputs], ['S1', 'S1', 'S2', 'S2', 'S3', 'S3']);
  assert.deepEqual([...draft.protocols[0].parameters[0].value], ['400', '400', '410', '410', '420', '420']);
  assert.deepEqual([...draft.protocols[1].outputs], ['Pool_1', 'Pool_1', 'Pool_1']);
  assert.equal(draft.protocols[2].inputs.length, 3);
  assert.equal(draft.protocols[2].outputs.length, 3);
  const val = w.Elab2ArcAgent.validateLlmDataDraft(draft);
  assert.equal(val.ok, true, JSON.stringify(val.errors));

  // Verify hybrid_fast aborts cleanly when steering.stop() is triggered mid-turn
  const steering = w.Elab2ArcAgent.createSteeringController();
  const events = [];
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'MiniMax-M3.1-Flash',
    chatCompletion: async ({ signal }) => {
      steering.stop();
      assert.equal(signal?.aborted, true, 'steering.stop() must abort hybrid_fast turn signal');
      return { aborted: true, content: '', toolCalls: [] };
    }
  };
  const abortRes = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: 'Incubate S1 at 37 °C for 30 min.',
    steering,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    onEvent: (ev) => events.push(ev)
  });
  assert.equal(abortRes.report.aborted, true);
  assert.equal(abortRes.llmData, null);
  assert.ok(events.some(e => e.type === 'run_end' && e.aborted === true));

  // Verify hybrid_fast accepts array-to-string PARAM_ARRAY_LENGTH_MISMATCH repair that clears all errors to 0
  let callNum = 0;
  w.Elab2ArcLLM = {
    getSelectedProvider: () => 'dataplan',
    getSelectedModel: () => 'MiniMax-M3.1-Flash',
    chatCompletion: async () => {
      callNum++;
      if (callNum === 1) {
        return {
          content: JSON.stringify({
            samples: [{ name: 'S1' }, { name: 'S2' }],
            protocols: [{
              name: 'Digest',
              inputs: ['S1', 'S2'],
              outputs: ['S1_dig', 'S2_dig'],
              parameters: [
                { name: 'Temperature', value: '37', unit: '°C' },
                { name: 'Duration', value: '60', unit: 'min' },
                { name: 'Volume', value: '20', unit: 'µL' },
                { name: 'Expected fragment sizes', value: ['2658', '1982', '5895', '6132', '7368'], unit: 'bp' }
              ]
            }]
          }),
          toolCalls: []
        };
      }
      return {
        content: JSON.stringify({
          patchProtocols: [{
            index: 0,
            updateParameters: [{ name: 'Expected fragment sizes', value: '2658; 1982; 5895; 6132; 7368', unit: 'bp' }]
          }]
        }),
        toolCalls: []
      };
    }
  };
  const arrFixRes = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: 'Digest S1 and S2 at 37 °C for 60 min in 20 µL volume. Expected fragment sizes: 2658, 1982, 5895, 6132, 7368 bp.',
    fetchImpl: async () => ({ ok: false, status: 500 })
  });
  assert.equal(arrFixRes.report.repairAccepted, true, 'array-to-string fix eliminating all errors to 0 must be accepted');
  assert.equal(arrFixRes.report.validationOk, true);
  assert.equal(arrFixRes.llmData.protocols[0].parameters.find(p => p.name === 'Expected fragment sizes').value, '2658; 1982; 5895; 6132; 7368');
});

test('HTML extraction cleaner converts colspan/rowspan tables to compact Markdown, preserves links/subscripts/inequalities, and prevents CSS % false positives in numericCoverage', async () => {
  const w = createLlmWindow(null, 'dataplan', true);
  const rawHtmlProto = [
    'Protocol: Keep OD<sub>600</sub> < 0.5 in H<sub>2</sub>O at 10<sup>6</sup> cells/mL, incubate at 37 °C for 30 min at 200 rpm in 50 mL.',
    '<style>.unused { width: 99.123%; }</style>',
    '<table style="width:65.2134%;height:98px;"><tbody>',
    '<tr><td style="width:13.5367%;">&nbsp;</td><td style="width:22.1994%;" colspan="2"><strong>Nanodrop</strong></td></tr>',
    '<tr><td style="width:13.5367%;">sample</td><td style="width:22.1994%;">ng/µl</td><td style="width:29.0684%;">A260/A280</td></tr>',
    '<tr><td style="width:13.5367%;">B_R1</td><td style="width:22.1994%;">734</td><td style="width:29.0684%;">1.8</td></tr>',
    '</tbody></table>',
    '<table style="width:39.6942%;"><tbody>',
    '<tr><td style="width:28.9013%;">&nbsp;</td><td style="width:40.3701%;">OD<sub>600</sub> (<a href="experiments.php?mode=view&amp;id=56629">Tecan</a>)</td><td style="width:30.7363%;">Inoculation volume</td></tr>',
    '<tr><td>UMa133</td><td>10.53</td><td rowspan="2">80 µl</td></tr>',
    '<tr><td>UX264</td><td>10.40</td></tr>',
    '</tbody></table>'
  ].join('\n');

  const cleaned = w.Elab2ArcAgent.cleanProtocolTextForExtraction(rawHtmlProto);
  assert.ok(cleaned.length < rawHtmlProto.length * 0.65, `expected substantial HTML shrinkage, got ${cleaned.length} vs ${rawHtmlProto.length}`);
  assert.ok(!/<table|<td|<style|65\.2134|99\.123/.test(cleaned), 'raw HTML tags and CSS widths must be removed');
  assert.ok(cleaned.includes('OD600 < 0.5'), 'subscripts and scientific inequalities must be preserved cleanly');
  assert.ok(cleaned.includes('H2O') && cleaned.includes('10^6'), 'chemical subscripts and numeric exponents preserved');
  assert.ok(cleaned.includes('[Tecan](experiments.php?mode=view&id=56629)'), 'eLabFTW linked ID href preserved');
  // rowspan="2" fills both UMa133 and UX264 rows with 80 µl
  const tables = w.Elab2ArcAgent.extractSourceTables(cleaned);
  assert.equal(tables.length, 2);
  assert.equal(tables[0].headers[1].raw, 'Nanodrop ng/µl');
  assert.equal(tables[0].headers[1].unit, 'ng/µl');
  assert.equal(tables[1].rowCount, 2);
  assert.equal(tables[1].rows[0][2], '80 µl');
  assert.equal(tables[1].rows[1][2], '80 µl');
  // Linked ID URL pattern remains discoverable on cleaned text
  assert.match(cleaned, /experiments\.php\?mode=view&id=56629/);

  // validateLlmDataDraft must NOT flag CSS width percentages (65.2134%, 13.5367%, ...) even when raw HTML is passed directly
  const htmlWithManyCssWidths = [
    'Prepare 400 ng DNA in 11 µL at 37 °C for 30 min at 200 rpm in 50 mL buffer with 0.8 % agarose gel (1 µL dye, 10 mM Tris, 100 mM NaCl, 5 mM MgCl2).',
    '<table style="width:65.2134%;"><tbody><tr><td style="width:13.5367%;">sample</td><td style="width:22.1994%;">ng/µl</td><td style="width:29.0684%;">vol</td><td style="width:35.1955%;">mass</td></tr><tr><td>S1</td><td>45</td><td>11</td><td>495</td></tr></tbody></table>'
  ].join('\n');
  const fullDraft = {
    samples: [{ name: 'S1', organism: '', characteristics: [] }],
    protocols: [{
      name: 'Prep',
      inputs: ['S1'],
      outputs: ['S1_out'],
      parameters: [
        { name: 'DNA', value: '400', unit: 'ng' },
        { name: 'Vol', value: '11', unit: 'µL' },
        { name: 'Temp', value: '37', unit: '°C' },
        { name: 'Time', value: '30', unit: 'min' },
        { name: 'Speed', value: '200', unit: 'rpm' },
        { name: 'Buffer', value: '50', unit: 'mL' },
        { name: 'Agarose', value: '0.8', unit: '%' },
        { name: 'Dye', value: '1', unit: 'µL' },
        { name: 'Tris', value: '10', unit: 'mM' },
        { name: 'NaCl', value: '100', unit: 'mM' },
        { name: 'MgCl2', value: '5', unit: 'mM' }
      ]
    }]
  };
  const val = w.Elab2ArcAgent.validateLlmDataDraft(fullDraft, htmlWithManyCssWidths);
  assert.equal(val.ok, true);
  assert.equal(val.numericCoverage.pct, 100, `CSS widths must not pollute numericCoverage: ${JSON.stringify(val.numericCoverage)}`);
  assert.ok(!val.warnings.some(warn => warn.code === 'LOW_NUMERIC_COVERAGE'));

  // callTogetherAI also strips raw HTML tables via Elab2ArcAgent.cleanProtocolTextForExtraction
  let sentUserPrompt = '';
  const w2 = createLlmWindow(async (_url, init) => {
    sentUserPrompt = JSON.parse(init.body).messages[0].content;
    return makeSseResponse([
      'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(fullDraft) }, finish_reason: null }] }) + '\n',
      'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
      'data: [DONE]\n'
    ]);
  }, 'dataplan', true);
  await w2.Elab2ArcLLM.callTogetherAI(rawHtmlProto, false, { assayId: 'html_clean_test' });
  assert.ok(!sentUserPrompt.includes('width:65.2134%'), 'callTogetherAI should strip inline HTML table bloat before sending prompt');
  assert.ok(sentUserPrompt.includes('| B_R1 | 734 | 1.8 |'), 'callTogetherAI should receive clean Markdown table');
});
