import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { JSDOM } from 'jsdom';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const APP_JS = path.join(ROOT, 'js');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function createSandbox(withDom = false) {
  if (withDom) {
    const dom = new JSDOM(INDEX_HTML, {
      runScripts: 'outside-only',
      url: 'http://127.0.0.1:8785/index.html'
    });
    const w = dom.window;
    w.console = { log() {}, info() {}, debug() {}, warn() {}, error() {} };
    w.TextEncoder = TextEncoder;
    w.TextDecoder = TextDecoder;
    w.AbortController = AbortController;
    w.AbortSignal = AbortSignal;
    w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'llm-service20260504.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'arc-agent-20261202.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'isa-generation-20260422-1145.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'llm-graph-visualizer.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'agent-ui.js'), 'utf8'));
    return w;
  }

  const sandbox = {
    console: { log() {}, info() {}, debug() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    performance,
    localStorage: {
      _m: Object.create(null),
      getItem(k) { return k in this._m ? this._m[k] : null; },
      setItem(k, v) { this._m[k] = String(v); },
      removeItem(k) { delete this._m[k]; }
    },
    document: {
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const mod of [
    'llm-service20260504.js',
    'arc-agent-20261202.js',
    'isa-generation-20260422-1145.js',
    'llm-graph-visualizer.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(APP_JS, 'modules', mod), 'utf8'), sandbox, { filename: mod });
  }
  return sandbox;
}

function makeBigMultiRunDraft(nRows = 500, nProtocols = 6) {
  const samples = Array.from({ length: 40 }, (_, i) => ({
    name: `2025-09-${String((i % 28) + 1).padStart(2, '0')}_S${i}`,
    organism: 'Escherichia coli',
    characteristics: [{ category: 'strain', value: `Strain_${i % 4}` }]
  }));
  const protocols = [];
  for (let p = 0; p < nProtocols; p++) {
    const inputs = Array.from({ length: nRows }, (_, i) => (p === 0 ? `S_${i}` : `M_${p - 1}_${i}`));
    const outputs = Array.from({ length: nRows }, (_, i) => `M_${p}_${i}`);
    protocols.push({
      name: `Step ${p + 1}`,
      inputs,
      outputs,
      parameters: [
        { name: 'Temperature', value: '37', unit: '°C' },
        { name: 'Measured OD600', value: Array.from({ length: nRows }, (_, i) => (0.1 + (i % 90) * 0.01).toFixed(3)), unit: '' }
      ],
      factors: p === nProtocols - 1
        ? [{ name: 'CCCP concentration', value: Array.from({ length: nRows }, (_, i) => ['62.5', '15.625', '3.9', '0.97', '0'][i % 5]), unit: 'µM' }]
        : []
    });
  }
  return { samples, protocols };
}

function makeSseResponse(chunks) {
  let idx = 0;
  let cancelled = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    get cancelled() { return cancelled; },
    body: {
      getReader: () => ({
        read: async () => {
          if (cancelled || idx >= chunks.length) return { done: true };
          return { done: false, value: new TextEncoder().encode(chunks[idx++]) };
        },
        cancel: async () => { cancelled = true; }
      })
    },
    text: async () => ''
  };
}

test('P0-1: vis.Network graph model summarizes huge 500-row drafts cleanly and disables physics on large graphs', () => {
  const w = createSandbox(false);
  const Graph = w.Elab2ArcGraph;

  // Small workflow preserves full detailed per-sample nodes + dashed traces + bounded physics
  const smallDraft = {
    samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }, { name: 'S2', organism: 'E. coli', characteristics: [] }],
    protocols: [{
      name: 'Incubation',
      inputs: ['S1', 'S2'],
      outputs: ['S1_inc', 'S2_inc'],
      parameters: [{ name: 'Temp', value: '37', unit: '°C' }]
    }]
  };
  const smallModel = Graph.buildProcessGraphModel(smallDraft);
  assert.equal(smallModel.summarized, false);
  assert.equal(smallModel.nodes.length, 5); // 2 samples + 1 protocol + 2 outputs
  assert.ok(smallModel.edges.some(e => e.dashes === true), 'small graphs keep per-row dashed traces');
  const smallOpts = Graph.getGraphOptions(smallModel.nodes.length, smallModel.edges.length);
  assert.equal(smallOpts.physics.enabled, true);
  assert.ok(smallOpts.physics.stabilization.iterations <= 120, 'small graph stabilization must be bounded');

  // Huge 500-row x 6-protocol draft (would previously emit 3,000+ nodes & deadlock Chromium!)
  const bigDraft = makeBigMultiRunDraft(500, 6);
  const t0 = performance.now();
  const bigModel = Graph.buildProcessGraphModel(bigDraft);
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 250, `buildProcessGraphModel(500x6) must finish <250ms, took ${elapsedMs.toFixed(1)}ms`);
  assert.equal(bigModel.summarized, true);
  assert.ok(bigModel.nodes.length <= 120, `nodes must be capped <=120, got ${bigModel.nodes.length}`);
  assert.ok(bigModel.edges.length <= 240, `edges must be capped <=240, got ${bigModel.edges.length}`);
  assert.equal(bigModel.edges.some(e => e.dashes === true), false, 'large summarized graphs omit dashed bypass spaghetti');
  // Every protocol box label must cap per-row parameter previews (never 500-value 15KB labels!)
  for (const n of bigModel.nodes) {
    assert.ok(String(n.label || '').length < 600, `node label too long (${String(n.label).length} chars)`);
  }

  // Large graph options must disable live physics + shadows + smooth curves
  const bigOpts = Graph.getGraphOptions(60, 100);
  assert.equal(bigOpts.physics.enabled, false);
  assert.equal(bigOpts.nodes.shadow, false);
  assert.equal(bigOpts.edges.shadow, false);
  assert.equal(bigOpts.edges.smooth, false);

  // Offscreen capture must destroy its vis.Network instance so physics/RAF loops never leak
  const wDom = createSandbox(true);
  let destroyedCount = 0;
  let createdCount = 0;
  wDom.vis = {
    DataSet: class { constructor(items) { this.items = items; } },
    Network: class {
      constructor(container) {
        createdCount++;
        const canvas = wDom.document.createElement('canvas');
        canvas.width = 100;
        canvas.height = 100;
        canvas.toDataURL = () => 'data:image/png;base64,AAAA';
        container.appendChild(canvas);
      }
      once(ev, cb) { if (ev === 'afterDrawing') setTimeout(cb, 0); }
      fit() {}
      redraw() {}
      setOptions() {}
      destroy() { destroyedCount++; }
    }
  };
  wDom._previewLLMCache = { 70: { llmData: bigDraft } };
  return wDom.Elab2ArcGraph.renderLLMGraphAndCapturePNG(bigDraft, 70, 'llmGraphCaptureContainer', false).then((png) => {
    assert.ok(png && png.startsWith('data:image/png'));
    assert.equal(createdCount, 1);
    assert.equal(destroyedCount, 1, 'offscreen capture container must destroy vis.Network after capture');
  });
});

test('P0-2: splitBySentences and chunkProtocolText never deadloop on 0, negative, or NaN token limits', () => {
  const w = createSandbox(false);
  const LLM = w.Elab2ArcLLM;
  const bigStr = 'A'.repeat(6000);
  for (const badLimit of [0, -100, NaN, null, undefined]) {
    const t0 = performance.now();
    const chunks = LLM.splitBySentences(bigStr, badLimit);
    const dt = performance.now() - t0;
    assert.ok(dt < 100, `splitBySentences(${badLimit}) took ${dt.toFixed(1)}ms`);
    assert.ok(Array.isArray(chunks) && chunks.length >= 1);
  }
});

test('P0-3: repairMalformedJsonOutsideStrings and repairJSON stay strictly O(N) on 150KB malformed/flipped JSON', () => {
  const w = createSandbox(false);
  const LLM = w.Elab2ArcLLM;

  // 8,000 single-line missing commas (previously triggered O(N^2) out.splice array shifts)
  const missingCommas = '{' + Array.from({ length: 8000 }, (_, i) => `"k${i}":"v${i}"`).join(' ') + '}';
  const t0 = performance.now();
  const repaired = LLM.repairJSON(missingCommas);
  const dt0 = performance.now() - t0;
  assert.ok(repaired, 'must repair missing commas');
  assert.ok(dt0 < 250, `repairJSON(8000 missing commas) took ${dt0.toFixed(1)}ms`);
  assert.equal(Object.keys(JSON.parse(repaired)).length, 8000);

  // Dropped `{"` between array objects still repairs cleanly
  const droppedBrace = '{"samples":[{"name":"S1"},name":"S2","organism":"E. coli"}]}';
  const rep2 = LLM.repairJSON(droppedBrace);
  assert.ok(rep2);
  assert.equal(JSON.parse(rep2).samples.length, 2);

  // 150KB prose / flipped-quote payload finishes swiftly
  const prose150k = '{' + 'Escherichia coli cultured at 37 C with glucose and CCCP treatment. '.repeat(2200) + '}';
  const t1 = performance.now();
  LLM.repairJSON(prose150k);
  const dt1 = performance.now() - t1;
  assert.ok(dt1 < 300, `repairJSON(150KB prose) took ${dt1.toFixed(1)}ms`);
});

test('P0-4: cleanProtocolTextForExtraction (linear HTML tables) & detectTreatmentSeries stay O(N) on adversarial inputs', () => {
  const w = createSandbox(false);
  const Agent = w.Elab2ArcAgent;

  // Adversarial unclosed + nested HTML tables
  const adversarialHtml = '<table>'.repeat(80) + '<p>37 °C 100 µL</p>'.repeat(1500);
  const t0 = performance.now();
  const cleaned1 = Agent.cleanProtocolTextForExtraction(adversarialHtml);
  const dt0 = performance.now() - t0;
  assert.ok(dt0 < 150, `cleanProtocolTextForExtraction(80 unclosed tables) took ${dt0.toFixed(1)}ms`);
  assert.ok(cleaned1.includes('37 °C'));

  // Legitimate nested + colspan/rowspan table still converts cleanly
  const nestedHtml = '<table><tr><td colspan="2">Nanodrop</td></tr><tr><td>Sample</td><td>ng/µl</td></tr><tr><td>S1</td><td>45.2</td></tr></table>';
  const cleanedNested = Agent.cleanProtocolTextForExtraction(nestedHtml);
  assert.ok(cleanedNested.includes('| Sample | ng/µl |') || cleanedNested.includes('45.2'));

  // Adversarial 2,000-number line without unit (previously 361ms O(N^2) regex backtracking!)
  const plateLine = Array.from({ length: 2000 }, (_, i) => (i * 0.01).toFixed(2)).join(', ') + ' end';
  const t1 = performance.now();
  const none = Agent.detectTreatmentSeries(plateLine);
  const dt1 = performance.now() - t1;
  assert.ok(dt1 < 40, `detectTreatmentSeries(2000 nums) took ${dt1.toFixed(1)}ms`);
  assert.equal(none.length, 0);

  // Legitimate concentration series still detected accurately
  const found = Agent.detectTreatmentSeries('Final CCCP: 62.5, 15.625, 3.9, 0.97 and 0 µM');
  assert.equal(found.length, 1);
  assert.deepEqual(Array.from(found[0].values), ['62.5', '15.625', '3.9', '0.97', '0']);
  assert.equal(found[0].unit, 'µM');
});

test('P0-5: resolveProtocolInputs is O(R+M) on 10x500 unmatched rows & reconcileProtocolIO caps runaway arrays', () => {
  const w = createSandbox(false);
  const ISA = w.Elab2ArcISA;

  const bigDraft = makeBigMultiRunDraft(500, 10);
  for (const p of bigDraft.protocols) {
    for (let i = 0; i < 100; i++) p.inputs[i] = `Unmatched_Sample_${i}_variant`;
  }
  const t0 = performance.now();
  const resolved = ISA.resolveProtocolInputs(bigDraft);
  const dt = performance.now() - t0;
  assert.equal(resolved.length, 10);
  assert.ok(dt < 100, `resolveProtocolInputs(10x500) must finish <100ms, took ${dt.toFixed(1)}ms`);

  // Runaway 20,000-element array gets safely bounded instead of OOMing
  const runaway = {
    name: 'Runaway',
    inputs: Array.from({ length: 20000 }, (_, i) => `S_${i}`),
    outputs: ['Out_1'],
    parameters: []
  };
  const io = ISA.reconcileProtocolIO(runaway);
  assert.ok(io.rowCount <= 2000, `rowCount must be capped <=2000, got ${io.rowCount}`);
  assert.equal(io.outputs.length, io.rowCount);
});

test('P0-6: live stream repetition circuit breaker aborts runaway SSE loops early & appendToLLMStream caps DOM size', async () => {
  const w = createSandbox(true);
  w.localStorage.setItem('llmApiProvider', 'omlx');
  w.localStorage.setItem('omlxModel', 'Test-Model');
  const LLM = w.Elab2ArcLLM;

  // Repetition detector catches degenerate loops in <5ms
  const degenerate = 'Let me reconsider the CCCP concentration step carefully. '.repeat(120);
  const hit = LLM.detectDegenerateRepetition(degenerate);
  assert.ok(hit && hit.repeats >= 8, 'must detect degenerate repetition loop');

  // Live SSE chatCompletion cancels a runaway repetition stream long before consuming all chunks
  const loopChunk = 'Let me re-verify the 62.5 uM CCCP dilution series step. ';
  const sseChunks = Array.from({ length: 600 }, () =>
    'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: loopChunk }, finish_reason: null }] }) + '\n'
  );
  const fakeResp = makeSseResponse(sseChunks);
  w.fetch = async () => fakeResp;

  const res = await LLM.chatCompletion({
    messages: [{ role: 'user', content: 'test' }],
    streamContainerId: 'llmStreamContent'
  });
  assert.equal(fakeResp.cancelled, true, 'must cancel runaway SSE stream');
  assert.equal(res.finishReason, 'repetition_loop');
  assert.match(res.error || '', /repetition loop/i);

  // appendToLLMStream bounds DOM size to <=32KB and stays fast across 10,000 chunks
  LLM.clearLLMStream('llmStreamContent');
  const t0 = performance.now();
  for (let i = 0; i < 10000; i++) {
    LLM.appendToLLMStream(`tok_${i}_abcdefgh `);
  }
  LLM.flushLLMStream('llmStreamContent');
  const dt = performance.now() - t0;
  const domLen = w.document.getElementById('llmStreamContent').textContent.length;
  assert.ok(dt < 250, `10,000 appendToLLMStream calls took ${dt.toFixed(1)}ms`);
  assert.ok(domLen <= 32100, `stream DOM must stay bounded <=32KB, got ${domLen}`);

  // AgentUI caps rolling stream buffer & previews 500-row sheets cleanly at 100 rows while keeping totalRows=500
  const panel = w.document.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);
  ctrl.attachRun({});
  ctrl.handleEvent({ type: 'run_start', title: 'Entry 70', model: 'Test', maxTurns: 8 });
  for (let i = 0; i < 5000; i++) {
    ctrl.handleEvent({ type: 'stream_delta', turn: 1, kind: 'reasoning', delta: `chunk_${i} ` });
  }
  const bigDraft = makeBigMultiRunDraft(500, 3);
  const sheets = w.Elab2ArcAgentUI.buildSheetMatricesFromDraft(bigDraft);
  assert.equal(sheets.length, 4);
  assert.equal(sheets[1].rows.length, 100);
  assert.equal(sheets[1].totalRows, 500);
  ctrl.reset();
});

test('P0-7: runExtractionAgent respects AbortSignal without falling through to one-shot & caps runaway arrays', async () => {
  const w = createSandbox(false);
  const Agent = w.Elab2ArcAgent;

  let oneShotCalled = false;
  const ctrl = new AbortController();
  const fakeLlm = {
    getSelectedProvider: () => 'custom',
    getSelectedModel: () => 'test-model',
    async chatCompletion() {
      ctrl.abort();
      return { content: '', toolCalls: [], finishReason: 'aborted', aborted: true, error: 'cancelled' };
    },
    async callTogetherAI() {
      oneShotCalled = true;
      return null;
    }
  };

  const out = await Agent.runExtractionAgent({
    protocolText: 'Standard E. coli protocol at 37 °C for 30 min in LB medium.',
    llmImpl: fakeLlm,
    signal: ctrl.signal
  });
  assert.equal(out.report.aborted, true);
  assert.equal(oneShotCalled, false, 'aborted agent run must NEVER fall through to one-shot callTogetherAI');

  // materializeSequentialIO caps runaway 5,000-element protocol arrays
  const runawayDraft = {
    samples: [{ name: 'S1' }],
    protocols: [{
      name: 'Step 1',
      inputs: Array.from({ length: 5000 }, (_, i) => `S_${i}`),
      outputs: Array.from({ length: 5000 }, (_, i) => `O_${i}`),
      parameters: []
    }]
  };
  Agent.materializeSequentialIO(runawayDraft);
  assert.equal(runawayDraft.protocols[0].inputs.length, 1000);
  assert.equal(runawayDraft.protocols[0]._rowCapped, true);
});

test('P0-8: real Entry #70 73KB protocol & 151KB JSON (when present) complete every stage well under budget', () => {
  const md70Path = path.resolve(ROOT, '..', 'golden_standard', 'work', 'eval', 'input', 'eLabFTW_protocol_70_2025-08-27-EXP_JaE_008-Glucose.elab2arc.md');
  const json70Path = path.resolve(ROOT, '..', 'golden_standard', 'output', 'EXP_JaE_008_Glucose_and_CCCP_treatment', 'eLabFTW_protocol_63609_EXP_JaE_008_Glucose_and_CCCP_t.elab2arc.json');
  if (!fs.existsSync(md70Path) || !fs.existsSync(json70Path)) return;

  const md70 = fs.readFileSync(md70Path, 'utf8');
  const json70Raw = fs.readFileSync(json70Path, 'utf8');
  const json70 = JSON.parse(json70Raw);

  const w = createSandbox(false);
  const t0 = performance.now();
  const cleaned = w.Elab2ArcAgent.cleanProtocolTextForExtraction(md70);
  const tables = w.Elab2ArcAgent.extractSourceTables(cleaned);
  w.Elab2ArcAgent.materializeAndNormalizeDraft(json70, tables);
  const val = w.Elab2ArcAgent.validateLlmDataDraft(json70, cleaned, tables);
  const resolved = w.Elab2ArcISA.resolveProtocolInputs(json70);
  const graph = w.Elab2ArcGraph.buildProcessGraphModel(json70);
  const dt = performance.now() - t0;

  assert.equal(val.ok, true);
  assert.equal(resolved.length, json70.protocols.length);
  assert.ok(graph.nodes.length <= 60, `Entry #70 graph nodes must stay compact, got ${graph.nodes.length}`);
  assert.ok(graph.edges.length <= 80, `Entry #70 graph edges must stay compact, got ${graph.edges.length}`);
  assert.ok(dt < 300, `Full Entry #70 pipeline took ${dt.toFixed(1)}ms`);

  // Zero false positives from repetition detector on real 151KB Entry #70 JSON
  assert.equal(w.Elab2ArcLLM.detectDegenerateRepetition(json70Raw), null);
  assert.equal(w.Elab2ArcLLM.detectDegenerateRepetition(JSON.stringify(json70)), null);
});
