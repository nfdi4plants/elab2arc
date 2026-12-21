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
    streamContainerId: 'llmGraphStream'
  });
  assert.equal(fakeResp.cancelled, true, 'must cancel runaway SSE stream');
  assert.equal(res.finishReason, 'repetition_loop');
  assert.match(res.error || '', /repetition loop/i);

  // appendToLLMStream bounds DOM size to <=32KB and stays fast across 10,000 chunks
  LLM.clearLLMStream('llmGraphStream');
  const t0 = performance.now();
  for (let i = 0; i < 10000; i++) {
    LLM.appendToLLMStream(`tok_${i}_abcdefgh `, 'llmGraphStream');
  }
  LLM.flushLLMStream('llmGraphStream');
  const dt = performance.now() - t0;
  const domLen = w.document.getElementById('llmGraphStream').textContent.length;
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

test('P0-8: real Entry #70 73KB protocol & 151KB JSON (when present) complete every stage well under budget', (t) => {
  const md70Path = path.resolve(ROOT, '..', 'golden_standard', 'work', 'eval', 'input', 'eLabFTW_protocol_70_2025-08-27-EXP_JaE_008-Glucose.elab2arc.md');
  const json70Path = path.resolve(ROOT, '..', 'golden_standard', 'output', 'EXP_JaE_008_Glucose_and_CCCP_treatment', 'eLabFTW_protocol_63609_EXP_JaE_008_Glucose_and_CCCP_t.elab2arc.json');
  if (!fs.existsSync(md70Path) || !fs.existsSync(json70Path)) {
    t.skip('Optional local ../golden_standard fixture not present');
    return;
  }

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

  // Zero false positives from repetition detector across EVERY 4096-char streaming stride of Entry #70 JSON
  for (let end = 4096; end <= json70Raw.length; end += 4096) {
    const tail = json70Raw.slice(Math.max(0, end - 25000), end);
    assert.equal(w.Elab2ArcLLM.detectDegenerateRepetition(tail, 'content'), null, `false positive at offset ${end}`);
  }
  assert.equal(w.Elab2ArcLLM.detectDegenerateRepetition(JSON.stringify(json70), 'content'), null);
});

test('P0-9: repetition circuit breaker has zero false positives on 500x shared dataFiles/scalar arrays while still catching true loops', () => {
  const w = createSandbox(false);
  const LLM = w.Elab2ArcLLM;

  // 500x shared plate-reader filename in dataFiles (exact Entry #70 / multi-well pattern)
  const sharedDataFilesJson = JSON.stringify({
    protocols: [{
      name: 'Plate Reader Assay',
      inputs: Array.from({ length: 500 }, (_, i) => `S_${i}`),
      dataFiles: Array.from({ length: 500 }, () => 'dataset/plate_reader_export_2025-08-27.xlsx'),
      parameters: [{ name: 'Incubation time', value: Array.from({ length: 500 }, () => '30 min') }]
    }]
  });

  for (const ch of ['content', 'tools']) {
    for (let end = 4096; end <= sharedDataFilesJson.length; end += 4096) {
      const tail = sharedDataFilesJson.slice(Math.max(0, end - 25000), end);
      assert.equal(
        LLM.detectDegenerateRepetition(tail, ch),
        null,
        `false positive on shared dataFiles/30 min array (${ch} @ ${end})`
      );
    }
  }

  // True prose reasoning loop is caught promptly
  const reasoningLoop = 'Wait, let me double-check every single concentration row again carefully. '.repeat(90);
  assert.ok(LLM.detectDegenerateRepetition(reasoningLoop, 'reasoning'), 'must catch reasoning prose loop');

  // True repeated JSON object loop in content channel is caught
  const objLoop = '{"name":"Step A","description":"Repeat same step over and over."},'.repeat(300);
  assert.ok(LLM.detectDegenerateRepetition(objLoop, 'content'), 'must catch repeated JSON object loop on content');
});

test('P0-10: exact-500-row design is NOT flagged as row explosion, and row caps slice parameter/factor arrays cleanly', () => {
  const w = createSandbox(false);
  const Agent = w.Elab2ArcAgent;
  const ISA = w.Elab2ArcISA;

  // 100 inputs x 5 CCCP concentrations = exactly 500 rows (NOT capped!)
  const exact500 = {
    samples: Array.from({ length: 100 }, (_, i) => ({ name: `Sample_${i}` })),
    protocols: [{
      name: 'CCCP Treatment',
      rowDesign: {
        inputs: Array.from({ length: 100 }, (_, i) => `Sample_${i}`),
        factors: [{ name: 'CCCP', values: ['62.5', '15.625', '3.9', '0.97', '0'], unit: 'µM' }],
        outputSuffix: 'CCCP'
      }
    }]
  };
  Agent.materializeAndNormalizeDraft(exact500, []);
  assert.equal(exact500.protocols[0].inputs.length, 500);
  assert.equal(Boolean(exact500.protocols[0]._rowCapped), false, 'exact 500 rows must NOT flag _rowCapped');

  // 101 inputs x 5 = 505 rows -> IS capped at 500
  const over500 = {
    samples: Array.from({ length: 101 }, (_, i) => ({ name: `Sample_${i}` })),
    protocols: [{
      name: 'CCCP Treatment',
      rowDesign: {
        inputs: Array.from({ length: 101 }, (_, i) => `Sample_${i}`),
        factors: [{ name: 'CCCP', values: ['62.5', '15.625', '3.9', '0.97', '0'], unit: 'µM' }],
        outputSuffix: 'CCCP'
      }
    }]
  };
  Agent.materializeAndNormalizeDraft(over500, []);
  assert.equal(over500.protocols[0].inputs.length, 500);
  assert.equal(over500.protocols[0]._rowCapped, true, '505 rows must flag _rowCapped');

  // materializeSequentialIO slices per-row parameters & factors alongside inputs/outputs/dataFiles
  const n2500 = 2500;
  const seqDraft = {
    samples: [{ name: 'S_0' }],
    protocols: [{
      name: 'Huge Step',
      inputs: Array.from({ length: n2500 }, (_, i) => `S_${i}`),
      outputs: Array.from({ length: n2500 }, (_, i) => `O_${i}`),
      dataFiles: Array.from({ length: n2500 }, (_, i) => `file_${i}.csv`),
      parameters: [{ name: 'OD600', value: Array.from({ length: n2500 }, (_, i) => `0.${i % 100}`) }],
      factors: [{ name: 'Dose', value: Array.from({ length: n2500 }, (_, i) => `${i % 5} uM`) }]
    }]
  };
  Agent.materializeSequentialIO(seqDraft);
  assert.equal(seqDraft.protocols[0].inputs.length, 1000);
  assert.equal(seqDraft.protocols[0].parameters[0].value.length, 1000);
  assert.equal(seqDraft.protocols[0].factors[0].value.length, 1000);
  assert.equal(seqDraft.protocols[0]._rowCapped, true);
  assert.equal(seqDraft.protocols[0]._rowCapLimit, 1000);

  // reconcileProtocolIO slices per-row parameters/factors to 2000 instead of joining 2500 values into every row
  const isaProto = {
    name: 'Huge ISA Step',
    inputs: Array.from({ length: n2500 }, (_, i) => `S_${i}`),
    outputs: Array.from({ length: n2500 }, (_, i) => `O_${i}`),
    parameters: [{ name: 'OD600', value: Array.from({ length: n2500 }, (_, i) => `v${i}`) }],
    factors: [{ name: 'Conc', value: Array.from({ length: n2500 }, (_, i) => `c${i}`) }]
  };
  const io = ISA.reconcileProtocolIO(isaProto);
  assert.equal(io.rowCount, 2000);
  assert.equal(io.paramValues[0].length, 2000);
  assert.equal(io.paramValues[0][0], 'v0', 'capped per-row parameter must stay per-row, NOT joined into a giant string');
  assert.equal(io.paramValues[0][1999], 'v1999');
  assert.equal(io.factorValues[0].length, 2000);
  assert.equal(io.factorValues[0][1999], 'c1999');
});

test('P0-11: HTML5 tables without closing tags, splitBySentences decimals/tail, and case-sensitive nm/mm units', () => {
  const w = createSandbox(false);
  const Agent = w.Elab2ArcAgent;
  const LLM = w.Elab2ArcLLM;

  // HTML5 omitted </tr> and </td> end tags must NOT be dropped
  const html5Table = '<table><tr><th>Sample<th>OD600<tr><td>WT_1<td>0.42<tr><td>WT_2<td>0.55</table>';
  const cleaned = Agent.cleanProtocolTextForExtraction(html5Table);
  assert.ok(cleaned.includes('WT_1'), 'HTML5 omitted-end-tag table must preserve WT_1');
  assert.ok(cleaned.includes('0.55'), 'HTML5 omitted-end-tag table must preserve 0.55');

  // splitBySentences must preserve decimal numbers, punctuation after breaks, and trailing text
  const chunks = LLM.splitBySentences('Dilution 1.5 ml then add 0.5 ml buffer | row tail', 100);
  const rejoined = chunks.join(' ');
  assert.ok(rejoined.includes('1.5 ml'), `must preserve 1.5 ml, got: ${rejoined}`);
  assert.ok(rejoined.includes('0.5 ml'), `must preserve 0.5 ml, got: ${rejoined}`);
  assert.ok(rejoined.includes('row tail'), `must preserve trailing text, got: ${rejoined}`);
  const punctTest = LLM.splitBySentences('Done. ! Next step.', 100).join(' ');
  assert.ok(punctTest.includes('!'), `must not drop standalone punctuation, got: ${punctTest}`);

  // Wavelengths (nm) and lengths (mm) must NOT be misread as concentrations (nM / mM)
  assert.deepEqual(Array.from(Agent.detectTreatmentSeries('Absorbance at 260, 280, 230 nm')), []);
  assert.deepEqual(Array.from(Agent.detectTreatmentSeries('Cut disks of 5, 10, 15 mm diameter')), []);
  const realConc = Agent.detectTreatmentSeries('Glucose: 5, 10, 25 mM and CCCP: 10, 50, 100 nM');
  assert.equal(realConc.length, 2);
});

test('P0-12: .graph.html escapes </script> XSS payloads, handles prototype keys safely, and caps 75-protocol graphs', () => {
  const w = createSandbox(false);
  const Graph = w.Elab2ArcGraph;

  const xssDraft = {
    samples: [
      { name: '</script><script>alert(1)</script>', organism: 'E. coli' },
      { name: 'constructor', organism: 'E. coli' },
      { name: 'toString', organism: 'E. coli' }
    ],
    protocols: [{
      name: 'Step 1',
      inputs: ['</script><script>alert(1)</script>', 'constructor', 'toString'],
      outputs: ['__proto__'],
      parameters: [{ name: 'Temp', value: '37', unit: '°C' }]
    }]
  };

  const html = Graph.generateLLMGraphHTML(xssDraft, '<img src=x onerror=alert(1)>');
  // Exactly 2 <script> tags: CDN vis-network + inline script; zero unescaped </script> from data
  const closeScriptCount = (html.match(/<\/script>/gi) || []).length;
  assert.equal(closeScriptCount, 2, `Expected exactly 2 </script> tags, got ${closeScriptCount}`);
  assert.ok(html.includes('\\u003c/script\\u003e'), 'must escape </script> inside inline JSON');

  const model = Graph.buildProcessGraphModel(xssDraft, { htmlTooltips: true });
  // Tooltips must never contain literal <br> (vis-network v9+ renders string titles as plain text)
  for (const n of model.nodes) {
    assert.equal(String(n.title || '').includes('<br>'), false, 'tooltips must use \\n, not <br>');
  }
  assert.ok(model.nodes.some(n => n.label === 'constructor'));
  assert.ok(model.nodes.some(n => n.label === 'toString'));

  // 75-protocol workflow enters compactMode and summarizes trailing protocols cleanly
  const manyProtos = {
    samples: [{ name: 'S1' }],
    protocols: Array.from({ length: 75 }, (_, i) => ({
      name: `Protocol_${i + 1}`,
      inputs: [i === 0 ? 'S1' : `Out_${i}`],
      outputs: [`Out_${i + 1}`],
      parameters: []
    }))
  };
  const manyModel = Graph.buildProcessGraphModel(manyProtos);
  assert.equal(manyModel.summarized, true);
  assert.ok(manyModel.nodes.some(n => n.id === 'protocol_more_summary'));
  assert.ok(manyModel.edges.length <= 240, `edges must always respect hard 240 cap, got ${manyModel.edges.length}`);
});

test('P0-13: preview cache isolates entryType/instance/contentHash, evicts LRU, and appendToLLMStream never resurrects external clears', () => {
  const w = createSandbox(true);
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'entry-extraction-runner.js'), 'utf8'));
  const Ext = w.Elab2ArcEntryExtraction;
  const LLM = w.Elab2ArcLLM;

  // Composite cache key isolates Experiment 40 vs Resource 40 vs different instances
  const kExpA = Ext.makePreviewCacheKey({ id: 40, entryType: 'experiment', instance: 'https://lab-a.org/api/v2/' });
  const kResA = Ext.makePreviewCacheKey({ id: 40, entryType: 'resource', instance: 'https://lab-a.org/api/v2/' });
  const kExpB = Ext.makePreviewCacheKey({ id: 40, entryType: 'experiment', instance: 'https://lab-b.org/api/v2/' });
  assert.notEqual(kExpA, kResA);
  assert.notEqual(kExpA, kExpB);

  const cfg = { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'auto' };
  const hashV1 = Ext.computeEntryContentHash('<p>Version 1</p>', null);
  const hashV2 = Ext.computeEntryContentHash('<p>Version 2 edited</p>', null);
  const cached = {
    llmData: { protocols: [{ name: 'P1' }] },
    provider: 'dataplan',
    model: 'MiniMax-M3.1-Flash',
    aiMode: 'auto',
    entryType: 'experiment',
    instance: 'https://lab-a.org',
    contentHash: hashV1
  };
  assert.equal(Ext.doesPreviewCacheMatch(cached, cfg, { contentHash: hashV1, entryType: 'experiment', instance: 'https://lab-a.org/api/v2/' }), true);
  assert.equal(Ext.doesPreviewCacheMatch(cached, cfg, { contentHash: hashV2, entryType: 'experiment', instance: 'https://lab-a.org/api/v2/' }), false, 'edited entry must invalidate cache');
  assert.equal(Ext.doesPreviewCacheMatch(cached, cfg, { contentHash: hashV1, entryType: 'resource', instance: 'https://lab-a.org/api/v2/' }), false, 'resource must not reuse experiment cache');

  // LRU pruning keeps at most 12 entries (newest preserved)
  const bigCache = {};
  for (let i = 1; i <= 25; i++) {
    bigCache[`inst|experiment|${i}`] = { llmData: {}, timestamp: i * 1000 };
  }
  const evicted = Ext.prunePreviewCache(bigCache, 12);
  assert.equal(evicted, 13);
  assert.equal(Object.keys(bigCache).length, 12);
  assert.ok(bigCache['inst|experiment|25']);
  assert.equal(bigCache['inst|experiment|1'], undefined);

  // External DOM clear must NOT be resurrected by throttled appendToLLMStream
  const el = w.document.getElementById('llmGraphStream');
  LLM.clearLLMStream('llmGraphStream');
  LLM.appendToLLMStream('OLD_STALE_TEXT', 'llmGraphStream');
  LLM.flushLLMStream('llmGraphStream');
  assert.equal(el.textContent, 'OLD_STALE_TEXT');
  el.textContent = ''; // external clear (e.g. innerHTML = '' or readme sink)
  LLM.appendToLLMStream('FRESH_TEXT', 'llmGraphStream');
  LLM.flushLLMStream('llmGraphStream');
  assert.equal(el.textContent, 'FRESH_TEXT', 'must never resurrect externally cleared stream text');
});

test('P0-14: DMP bridge handles tool_end, repetition_loop stops agent turns, steering stops one-shot fallback, and sheet diff caps rows', async () => {
  const w = createSandbox(true);
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'dataplan-dmp-bridge.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'sync-state-20261130.js'), 'utf8'));

  // DMP bridge records live validation state on tool_end (canonical arc-agent event)
  const facade = w.Elab2ArcDmpBridge.createBrowserMcpFacade();
  w.Elab2ArcDmpBridge.recordLiveAgentEvent({ type: 'run_start', assayId: 'A70', title: 'Entry 70', model: 'm', provider: 'p', maxTurns: 6 });
  w.Elab2ArcDmpBridge.recordLiveAgentEvent({ type: 'tool_end', name: 'isa_validate_draft', ok: true });
  assert.equal(facade.getAgentState().last_validation_ok, true);

  // Agent exits immediately on repetition_loop without spinning 6 turns
  let chatCalls = 0;
  let oneShotCalls = 0;
  const resLoop = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: 'Protocol with glucose and CCCP treatment at 37 C.',
    llmImpl: {
      getSelectedProvider: () => 'custom',
      getSelectedModel: () => 'test',
      async chatCompletion() {
        chatCalls++;
        return { content: '', toolCalls: [], finishReason: 'repetition_loop', streamGuardTripped: 'repetition_loop', error: 'repetition loop' };
      },
      async callTogetherAI() {
        oneShotCalls++;
        return { samples: [{ name: 'S1' }], protocols: [{ name: 'Step', inputs: ['S1'], outputs: ['O1'], parameters: [] }] };
      }
    }
  });
  assert.equal(chatCalls, 1, 'repetition_loop must exit agent loop immediately instead of retrying 6 turns');
  assert.equal(oneShotCalls, 1, 'repetition_loop with no cached draft falls back once to one-shot');
  assert.ok(resLoop.llmData);

  // Steering Stop button aborts one-shot fallback, while Interrupt & Steer does NOT cancel one-shot fallback
  const steering = w.Elab2ArcAgent.createSteeringController();
  let signalAbortedAfterInterrupt = null;
  let seenSignalAborted = false;
  const resStop = await w.Elab2ArcAgent.runExtractionAgent({
    protocolText: 'Protocol text for stop test at 37 C.',
    steering,
    llmImpl: {
      getSelectedProvider: () => 'custom',
      getSelectedModel: () => 'test',
      async chatCompletion() {
        return { content: '', toolCalls: [], finishReason: 'error', error: 'tool_use unsupported' };
      },
      async callTogetherAI(_t, _f, _m, opts) {
        steering.interruptAndSteer('Try adding extra column');
        signalAbortedAfterInterrupt = Boolean(opts?.signal?.aborted);
        steering.stop();
        seenSignalAborted = Boolean(opts?.signal?.aborted);
        return null;
      }
    }
  });
  assert.equal(signalAbortedAfterInterrupt, false, 'interruptAndSteer() must NOT abort one-shot fallback');
  assert.equal(seenSignalAborted, true, 'steering.stop() must abort the signal passed to one-shot fallback');
  assert.equal(resStop.report.aborted, true);

  // renderSheetDiffHtml caps huge sheet diffs cleanly
  const bigSheetDiff = {
    sheet: 'CCCP Treatment',
    status: 'modified',
    diffRows: Array.from({ length: 500 }, (_, i) => ['+++', `S_${i}`, `O_${i}`])
  };
  const diffHtml = w.Elab2ArcSync.renderSheetDiffHtml(bigSheetDiff);
  assert.ok(diffHtml.includes('Showing first 120 of 500 sheet diff rows'));
});

test('P0-15: conversion pipeline processExperiment rethrows AbortError, respects study resources/ path, frees PNG cache, and index pins vis-network SRI', () => {
  const pipelineSrc = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'conversion-pipeline.js'), 'utf8');
  assert.match(pipelineSrc, /catch\s*\(isaError\)\s*\{[\s\S]{0,240}isaError\.isUserAbort\s*\|\|\s*isaError\.name\s*===\s*'AbortError'/, 'catch (isaError) must rethrow user AbortError');
  assert.equal(pipelineSrc.includes("const datasetPath = memfsPathJoin(baseAssayPath, 'dataset');"), false, 'must not shadow datasetPath with hardcoded dataset/ for studies');
  assert.ok(pipelineSrc.includes('cacheEntry.pngDataUrl = null;'), 'must release multi-MB pngDataUrl after writing to memfs');
  assert.match(INDEX_HTML, /vis-network@\d+\.\d+\.\d+\/standalone\/umd\/vis-network\.min\.js"[^>]*integrity="sha384-/, 'index.html must pin vis-network version with SRI');
});

test('P0-16: saveExperimentMetadataAndSyncRecord scopes llmModelUsed for sync records & dead core functions stay removed', () => {
  const coreSrc = fs.readFileSync(path.join(ROOT, 'js', 'elab2arc-core20260504.js'), 'utf8');
  const pipelineSrc = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'conversion-pipeline.js'), 'utf8');
  // llmModel + llmModelUsed must be declared in saveExperimentMetadataAndSyncRecord BEFORE Elab2ArcMetadata/Elab2ArcSync
  const fnIdx = pipelineSrc.indexOf('async function saveExperimentMetadataAndSyncRecord(');
  assert.ok(fnIdx > 0, 'saveExperimentMetadataAndSyncRecord helper must exist');
  const fnSlice = pipelineSrc.slice(fnIdx, fnIdx + 6500);
  const modelDeclIdx = fnSlice.indexOf('const llmModelUsed =');
  const metaIdx = fnSlice.indexOf('if (root.Elab2ArcMetadata)');
  const syncIdx = fnSlice.indexOf('if (root.Elab2ArcSync)');
  assert.ok(modelDeclIdx > 0 && metaIdx > modelDeclIdx && syncIdx > metaIdx,
    'llmModelUsed must be scoped above both Elab2ArcMetadata and Elab2ArcSync blocks');

  // Verify deleted dead functions & shadowing globals stay gone
  for (const deadSymbol of [
    'window.manualGitCommitPush',
    'window.fullAssay2',
    'window.generateARCReadmesUI',
    'window.addInvestigationPerformers',
    'function isFileTrackedByGit',
    'window.ARC2JSON',
    'function setArcRepoCache',
    'const PATH_CONFIG',
    'function getDirectoryStructure',
    'async function readDirectory',
    'function showConversionNotification'
  ]) {
    assert.equal(coreSrc.includes(deadSymbol), false, `dead/shadowing symbol "${deadSymbol}" must not exist in elab2arc-core`);
  }
});

test('P0-17: SSE guard catches >550x scalar dataFiles loops & empty tool_calls bursts, and reconcileProtocolIO clamps runaway repeated dataFiles', async () => {
  const w = createSandbox(true);
  w.localStorage.setItem('llmApiProvider', 'omlx');
  w.localStorage.setItem('omlxModel', 'Test-Model');
  const LLM = w.Elab2ArcLLM;
  const ISA = w.Elab2ArcISA;

  // >550 consecutive identical dataFiles items (sdy1 2,515x loop) IS caught
  const runawayScalar = '"grafik_4355ff27.elab2arc.png", '.repeat(620);
  const scalarHit = LLM.detectDegenerateRepetition(runawayScalar, 'content');
  assert.ok(scalarHit && scalarHit.repeats > 550, 'must catch >550x scalar array repetition loop');

  // Empty-argument tool_calls burst (>=6 empty calls in one turn) aborts SSE stream early
  const emptyToolChunks = Array.from({ length: 24 }, (_, idx) =>
    'data: ' + JSON.stringify({
      choices: [{
        delta: {
          tool_calls: [{ index: idx, id: `call_${idx}`, type: 'function', function: { name: 'isa_validate_draft', arguments: '{}' } }]
        },
        finish_reason: null
      }]
    }) + '\n'
  );
  const burstResp = makeSseResponse(emptyToolChunks);
  w.fetch = async () => burstResp;
  const burstRes = await LLM.chatCompletion({
    messages: [{ role: 'user', content: 'test' }],
    tools: [{ type: 'function', function: { name: 'isa_validate_draft', parameters: { type: 'object' } } }],
    streamContainerId: 'llmGraphStream'
  });
  assert.equal(burstRes.streamGuardTripped, 'repetition_loop', 'empty tool_calls burst must trip repetition_loop');
  assert.ok(burstRes.toolCalls.length <= 8, `must abort early before reading all 24 calls (got ${burstRes.toolCalls.length})`);

  // reconcileProtocolIO clamps 2,515 repeated dataFiles down to the 84-row I/O anchor instead of blowing up to 2,000 rows
  const io = ISA.reconcileProtocolIO({
    name: 'Plate Macrograph',
    inputs: Array.from({ length: 84 }, (_, i) => `S_${i}`),
    outputs: Array.from({ length: 84 }, (_, i) => `O_${i}`),
    dataFiles: Array.from({ length: 2515 }, () => 'grafik_4355ff27.elab2arc.png'),
    parameters: []
  });
  assert.equal(io.rowCount, 84, `rowCount must stay at 84, not blow up to ${io.rowCount}`);
  assert.equal(io.dataFiles.length, 84);
});

test('P0-18: materializeDesignRows deduplicates synonym factor arrays & expands per-input arrays; swateSearch sanitizes Lucene chars; 403 model_not_allowed fast-fails', async () => {
  const w = createSandbox(false);
  const Agent = w.Elab2ArcAgent;

  // BioLector pattern: 12 cultures x 3 sugars = 36 rows, plus synonym pre-design factor "Sugar treatment" & 12-element per-culture OD
  const bioDraft = {
    samples: Array.from({ length: 12 }, (_, i) => ({ name: `Culture_${i + 1}` })),
    protocols: [{
      name: 'Addition of Sugar',
      rowDesign: {
        inputs: Array.from({ length: 12 }, (_, i) => `Culture_${i + 1}`),
        factors: [{ name: 'Added sugar', values: ['Glucose', 'Maltose', 'Arabinose'] }],
        outputSuffix: 'sugar'
      },
      factors: [{ name: 'Sugar treatment', value: ['Glucose', 'Maltose', 'Arabinose'], unit: '' }],
      parameters: [{ name: 'Initial OD600', value: Array.from({ length: 12 }, (_, i) => String((0.1 + i * 0.01).toFixed(2))), unit: '' }]
    }]
  };
  Agent.materializeAndNormalizeDraft(bioDraft, []);
  const p0 = bioDraft.protocols[0];
  assert.equal(p0.inputs.length, 36);
  assert.equal(p0.factors.length, 1, 'duplicate pre-design synonym factor array must be deduplicated');
  assert.equal(p0.factors[0].name, 'Added sugar');
  assert.equal(p0.factors[0].value.length, 36);
  assert.equal(p0.parameters[0].value.length, 36, 'per-base-input parameter array (12) must expand cleanly to 36');
  assert.equal(p0.parameters[0].value[0], '0.10');
  assert.equal(p0.parameters[0].value[3], '0.11');

  // swateSearch sanitizes Lucene slash/colon metacharacters before POSTing
  let postedBody = null;
  const swateRes = await Agent.swateSearch({
    query: 'Malt/-Glc: [test]',
    fetchImpl: async (_url, init) => {
      postedBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => [[]] };
    }
  });
  assert.equal(swateRes.ok, true);
  assert.equal(postedBody[0].query, 'Malt -Glc test', 'SwateDB query must strip Lucene metacharacters');

  // 403 model_not_allowed fast-fails without duplicate one-shot request
  let oneShotCalls = 0;
  const fastFailRes = await Agent.runExtractionAgent({
    protocolText: 'Cultivate E. coli K-12 at 37 C for 16 h in LB broth.',
    forceToolLoop: true,
    forceTools: true,
    llmImpl: {
      getSelectedProvider: () => 'dataplan',
      getSelectedModel: () => 'unavailable-model',
      chatCompletion: async () => ({
        content: '', toolCalls: [], finishReason: 'error',
        error: 'dataplan API error: 403 - {"error":{"code":"model_not_allowed","message":"Requested model is not available"}}'
      }),
      callTogetherAI: async () => { oneShotCalls++; return null; }
    }
  });
  assert.equal(oneShotCalls, 0, 'model_not_allowed 403 must not trigger a duplicate one-shot request');
  assert.match(fastFailRes.report.fallbackReason || '', /model_not_allowed/);
});

test('P0-19: callTogetherAI salvages partial JSON via scoreDraftRichness on repetition_loop and retries cleanly', async () => {
  const w = createSandbox(true);
  w.localStorage.setItem('llmApiProvider', 'omlx');
  w.localStorage.setItem('omlxModel', 'Test-Model');
  const LLM = w.Elab2ArcLLM;

  const streamContentInChunks = (text, chunkSize = 1024) => {
    const chunks = [];
    for (let i = 0; i < text.length; i += chunkSize) {
      chunks.push(
        'data: ' + JSON.stringify({
          choices: [{ delta: { content: text.slice(i, i + chunkSize) }, finish_reason: null }]
        }) + '\n\n'
      );
    }
    chunks.push('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    chunks.push('data: [DONE]\n\n');
    return makeSseResponse(chunks);
  };

  const loopBlock = '{"name":"LoopStep","description":"Repeating the exact same protocol step again and again."},'.repeat(260);

  // Sub-case A: salvage + clean retry
  const partialPrefixA = '{"samples":[{"name":"S1","organism":"Escherichia coli"}],"protocols":[{"name":"Incubation","inputs":["S1"],"outputs":["O1"],"parameters":[{"name":"Temp","value":"37","unit":"°C"}]},';
  const cleanRetryA = JSON.stringify({
    samples: [{ name: 'S1', organism: 'Escherichia coli' }],
    protocols: [
      { name: 'Incubation', inputs: ['S1'], outputs: ['O1'], parameters: [{ name: 'Temp', value: '37', unit: '°C' }] },
      { name: 'Harvest', inputs: ['O1'], outputs: ['O2'], parameters: [{ name: 'Speed', value: '4000', unit: 'rpm' }] }
    ]
  });
  let fetchCallsA = 0;
  let retryPromptSeen = false;
  w.fetch = async (_url, init) => {
    fetchCallsA++;
    if (fetchCallsA === 1) {
      return streamContentInChunks(partialPrefixA + loopBlock);
    }
    const body = JSON.parse(init?.body || '{}');
    const userMsg = String(body?.messages?.[0]?.content || '');
    retryPromptSeen = userMsg.includes('IMPORTANT: Your previous response entered a repetition loop');
    return streamContentInChunks(cleanRetryA);
  };
  const resA = await LLM.callTogetherAI('Cultivate E. coli at 37 C and harvest at 4000 rpm.', false, {}, { streamContainerId: 'llmGraphStream' });
  assert.equal(fetchCallsA, 2, 'Sub-case A must retry once after repetition_loop');
  assert.equal(retryPromptSeen, true, 'Sub-case A retry must include repetition-loop hint');
  assert.equal(LLM.getLastLLMError(), null, 'Sub-case A must not record a ReferenceError or other LLM error');
  assert.ok(resA && Array.isArray(resA.protocols) && resA.protocols.length === 2, 'Sub-case A must return clean retry draft with 2 protocols');
  assert.ok(resA.protocols.some(p => p.name === 'Harvest'), 'Sub-case A must preserve Harvest protocol from retry');

  // Sub-case B: salvage fallback beats broken retry via scoreDraftRichness
  const partialPrefixB = '{"samples":[{"name":"S1","organism":"Escherichia coli"},{"name":"S2","organism":"Escherichia coli"}],"protocols":[{"name":"Incubation","inputs":["S1","S2"],"outputs":["O1","O2"],"parameters":[{"name":"Temp","value":"37","unit":"°C"},{"name":"Time","value":"30","unit":"min"}]},';
  let fetchCallsB = 0;
  w.fetch = async () => {
    fetchCallsB++;
    if (fetchCallsB === 1) {
      return streamContentInChunks(partialPrefixB + loopBlock);
    }
    return streamContentInChunks('not valid json at all');
  };
  const resB = await LLM.callTogetherAI('Cultivate E. coli S1 and S2 at 37 C for 30 min.', false, {}, { streamContainerId: 'llmGraphStream' });
  assert.equal(fetchCallsB, 2, 'Sub-case B must attempt retry once after repetition_loop');
  assert.ok(resB, 'Sub-case B must fall back to salvaged partial draft instead of returning null');
  assert.equal(resB.samples.length, 2, 'Sub-case B must keep both samples from salvaged draft');
  assert.ok(resB.protocols.length >= 1 && resB.protocols.length < 260, `Sub-case B must salvage partial protocols cut short before 260 repeats (got ${resB.protocols.length})`);
  assert.equal(resB.protocols[0].name, 'Incubation', 'Sub-case B must keep Incubation protocol name');
  assert.equal(resB.protocols[0].parameters.length, 2, 'Sub-case B must keep both parameters from salvaged draft');

  // Sub-case C: scoreDraftRichness chooses the richer of two non-null partial drafts
  const streamTruncated = (text, chunkSize = 1024) => {
    const chunks = [];
    for (let i = 0; i < text.length; i += chunkSize) {
      chunks.push(
        'data: ' + JSON.stringify({
          choices: [{ delta: { content: text.slice(i, i + chunkSize) }, finish_reason: null }]
        }) + '\n\n'
      );
    }
    chunks.push('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] }) + '\n\n');
    chunks.push('data: [DONE]\n\n');
    return makeSseResponse(chunks);
  };
  const partialPrefixC = '{"samples":[{"name":"S1","organism":"Escherichia coli"},{"name":"S2","organism":"Escherichia coli"}],"protocols":[{"name":"Incubation","inputs":["S1","S2"],"outputs":["O1","O2"],"parameters":[{"name":"Temp","value":"37","unit":"°C"},{"name":"Time","value":"30","unit":"min"}]},{"name":"Harvest","inputs":["O1","O2"],"outputs":["P1","P2"],"parameters":[{"name":"Speed","value":"4000","unit":"rpm"}]},';
  const weakTruncatedC = '{"samples":[{"name":"S_weak"}],"protocols":[';
  let fetchCallsC = 0;
  w.fetch = async () => {
    fetchCallsC++;
    if (fetchCallsC === 1) {
      return streamContentInChunks(partialPrefixC + loopBlock);
    }
    return streamTruncated(weakTruncatedC);
  };
  const resC = await LLM.callTogetherAI('Cultivate E. coli S1 and S2 at 37 C for 30 min, then harvest at 4000 rpm.', false, {}, { streamContainerId: 'llmGraphStream' });
  assert.equal(fetchCallsC, 2, 'Sub-case C must retry once after repetition_loop');
  assert.ok(resC, 'Sub-case C must return the richer salvaged draft');
  assert.equal(resC.samples.length, 2, 'Sub-case C must prefer Attempt 1 (2 samples) over weaker Attempt 2 (S_weak)');
  assert.equal(resC.samples[0].name, 'S1', 'Sub-case C must keep S1 from richer Attempt 1 draft');
  assert.equal(resC.protocols[0].name, 'Incubation', 'Sub-case C must keep Incubation from richer Attempt 1 draft');
  assert.equal(resC.protocols[1].name, 'Harvest', 'Sub-case C must keep Harvest from richer Attempt 1 draft');
});
