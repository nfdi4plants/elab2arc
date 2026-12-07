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
        json: async () => ({ error: { message: 'Quota exceeded for glm-5.3-flash' } }),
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
  assert.deepEqual(requestedModels, ['glm-5.3-flash', 'glm-5.3']);
  assert.equal(domEvents.length, 1);
  assert.equal(cbEvents.length, 1);
  assert.equal(domEvents[0].fromModel, 'glm-5.3-flash');
  assert.equal(domEvents[0].toModel, 'glm-5.3');
  assert.equal(domEvents[0].provider, 'dataplan');
  assert.equal(domEvents[0].reason, 'rate_limit_429');
  assert.equal(domEvents[0].status, 429);
  assert.match(domEvents[0].message, /Quota exceeded/);
  assert.deepEqual(w.Elab2ArcLLM.getLastModelFallback().toModel, 'glm-5.3');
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
    maxTurns: 5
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
    maxTurns: 4
  });
  assert.ok(res2.llmData && res2.llmData.protocols.length === 1);
  assert.equal(res2.llmData.protocols[0].name, 'Incubation');
  assert.equal(res2.report.partialReason, 'empty_submit_preserved_cached_draft');
});
