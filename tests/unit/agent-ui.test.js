// Tests for js/modules/agent-ui.js + steering/interrupt hooks in arc-agent-20261202.js.
// Verifies:
//   1. All extracted ISA tables render using elab2ARC's existing .excel-preview / .sheet-tabs / .excel-table UI
//   2. Tab switching works across Sample Table + all protocol sheets, with XSS-safe text rendering
//   3. Live turn/tool/stream timeline updates & warning badges
//   4. Soft steering (queueInstruction) injects user instructions at the next turn boundary
//   5. Hard interrupt (interruptAndSteer) aborts in-flight stream and resumes with user's correction
//   6. Stop button aborts cleanly without one-shot fallback
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const APP_JS = path.join(ROOT, 'js');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function loadUiWindow() {
  const dom = new JSDOM(INDEX_HTML, {
    runScripts: 'outside-only',
    url: 'http://127.0.0.1:8785/index.html',
  });
  const w = dom.window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  w.AbortController = AbortController;
  w.localStorage.setItem('llmApiProvider', 'omlx');
  w.localStorage.setItem('omlxModel', 'Inkling-2-Mini-MLX-4bit');
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'llm-service20260504.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'arc-agent-20261202.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'agent-ui.js'), 'utf8'));
  return w;
}

function makeSseResponse(lines) {
  let i = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader: () => ({
        read: async () => (i < lines.length
          ? { done: false, value: new TextEncoder().encode(lines[i++]) }
          : { done: true }),
        cancel: async () => {}
      })
    },
    text: async () => ''
  };
}

(async () => {
  // 1. Live ISA Table visualization reuses .excel-preview + .sheet-tabs + .excel-table and is XSS-safe
  {
    const w = loadUiWindow();
    const container = w.document.getElementById('agentDraftTablesContainer');
    assert.ok(container, '#agentDraftTablesContainer must exist in index.html');

    const draft = {
      samples: [
        { name: 'S1', organism: 'E. coli', characteristics: [{ category: 'Organism', value: 'Escherichia coli', termAccession: 'NCBITaxon:562' }, { category: 'Strain', value: '<img src=x onerror=alert(1)>' }] },
        { name: 'S2', organism: 'E. coli', characteristics: [{ category: 'Organism', value: 'Escherichia coli', termAccession: 'NCBITaxon:562' }, { category: 'Strain', value: 'XL1-Blue' }] }
      ],
      protocols: [
        {
          name: 'Cultivation',
          inputs: ['S1', 'S2'],
          outputs: ['C1', 'C2'],
          parameters: [{ name: 'Temperature', value: '37', unit: '°C' }]
        },
        {
          name: 'Treatment',
          inputs: [],
          outputs: ['T1', 'T2'],
          parameters: [{ name: 'Volume', value: '180', unit: 'µL' }],
          factors: [{ name: 'CCCP concentration', value: ['0', '62.5'], unit: 'µM' }]
        }
      ]
    };

    w.Elab2ArcAgentUI.renderDraftTables(container, draft);
    assert.ok(container.querySelector('.excel-preview'), 'must use existing .excel-preview container');
    const tabs = container.querySelectorAll('.sheet-tabs .sheet-tab');
    assert.equal(tabs.length, 3, 'must render tabs for Sample Table + 2 protocol sheets');
    assert.match(tabs[0].textContent, /Sample Table \(2\)/);
    assert.match(tabs[1].textContent, /Cultivation \(2\)/);
    assert.match(tabs[2].textContent, /Treatment \(2\)/);
    assert.ok(container.querySelector('table.table.table-bordered.excel-table'), 'must use existing .excel-table class');
    assert.equal(container.querySelectorAll('img').length, 0, 'XSS payload must be rendered as text, never HTML');
    assert.ok(container.textContent.includes('<img src=x onerror=alert(1)>'));

    // Click 3rd tab (Treatment) and verify Factor column + per-row units render
    tabs[2].click();
    assert.ok(tabs[2].classList.contains('active'));
    assert.ok(container.textContent.includes('Factor [CCCP concentration]'));
    assert.ok(container.textContent.includes('62.5 µM'));
    console.log('ok   ISA table visualizer renders all sheets with .excel-preview/.sheet-tab/.excel-table and escapes XSS');
  }

  // 2. Soft steer (queueInstruction) injects user instruction at next turn boundary
  {
    const w = loadUiWindow();
    const panel = w.document.getElementById('agentActivityPanel');
    const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);
    const steering = w.Elab2ArcAgent.createSteeringController();
    ctrl.attachRun({ steering });

    const seenMessages = [];
    let callIdx = 0;
    w.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      seenMessages.push(body.messages.slice());
      callIdx++;
      if (callIdx === 1) {
        // Queue a user steering instruction via the UI input + Send button during Turn 1
        const input = w.document.getElementById('agentSteerInput');
        input.value = 'Keep CCCP as an experimental Factor in uM';
        w.document.getElementById('agentSteerQueueBtn').click();
        return makeSseResponse([
          'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'Checking ontology...' }, finish_reason: null }] }) + '\n',
          'data: ' + JSON.stringify({
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0, id: 'call_1', type: 'function',
                  function: { name: 'ols4_search', arguments: JSON.stringify({ query: 'Escherichia coli' }) }
                }]
              },
              finish_reason: null
            }]
          }) + '\n',
          'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + '\n',
          'data: [DONE]\n'
        ]);
      }
      const submission = {
        samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
        protocols: [{
          name: 'CCCP treatment',
          inputs: ['S1'],
          outputs: ['T1'],
          parameters: [{ name: 'Temperature', value: '37', unit: '°C' }],
          factors: [{ name: 'CCCP concentration', value: '62.5', unit: 'µM' }]
        }]
      };
      return makeSseResponse([
        'data: ' + JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0, id: 'call_2', type: 'function',
                function: { name: 'submit_extraction', arguments: JSON.stringify(submission) }
              }]
            },
            finish_reason: null
          }]
        }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + '\n',
        'data: [DONE]\n'
      ]);
    };

    const mockOntology = async (url) => {
      if (String(url).includes('swate.nfdi4plants.org')) {
        return {
          ok: true,
          json: async () => ([{ Accession: 'NCBITAXON:562', Name: 'Escherichia coli', Description: '', IsObsolete: false, FK_Ontology: 'NCBITAXON' }])
        };
      }
      return {
        ok: true,
        json: async () => ({ response: { docs: [{ label: 'Escherichia coli', obo_id: 'NCBITaxon:562', ontology_name: 'ncbitaxon', iri: 'http://purl.obolibrary.org/obo/NCBITaxon_562' }] } })
      };
    };

    const res = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow E. coli at 37 C and treat with 62.5 uM CCCP.',
      metadata: { assayId: 'SteerTest', title: 'Steer Test' },
      steering,
      onEvent: (ev) => ctrl.handleEvent(ev),
      fetchImpl: mockOntology
    });

    assert.equal(res.report.mode, 'agentic');
    assert.equal(seenMessages.length, 2);
    assert.ok(
      seenMessages[1].some(m => m.role === 'user' && String(m.content).includes('Keep CCCP as an experimental Factor in uM')),
      'queued user instruction must be injected into Turn 2 messages'
    );
    assert.match(w.document.getElementById('agentRunStatusBadge').textContent, /Completed/);
    assert.ok(w.document.getElementById('agentDraftTablesContainer').querySelector('.excel-preview'), 'live table preview rendered');
    console.log('ok   Soft steering queues instruction and injects it into next turn + renders timeline & tables');
  }

  // 3. Hard interrupt (⚡ Interrupt & Steer) aborts in-flight stream and resumes immediately with correction
  {
    const w = loadUiWindow();
    const panel = w.document.getElementById('agentActivityPanel');
    const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);
    const steering = w.Elab2ArcAgent.createSteeringController();
    ctrl.attachRun({ steering });

    const seenMessages = [];
    let callIdx = 0;
    w.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      seenMessages.push(body.messages.slice());
      callIdx++;
      if (callIdx === 1) {
        // Simulate a slow streaming turn that gets interrupted mid-flight by user clicking Interrupt & Steer
        setTimeout(() => {
          const input = w.document.getElementById('agentSteerInput');
          input.value = 'Split Washing into 2 separate steps';
          w.document.getElementById('agentSteerInterruptBtn').click();
        }, 15);
        return await new Promise((_, reject) => {
          opts.signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        });
      }
      const submission = {
        samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
        protocols: [
          { name: 'Wash 1', inputs: ['S1'], outputs: ['W1'], parameters: [] },
          { name: 'Wash 2', inputs: ['W1'], outputs: ['W2'], parameters: [] }
        ]
      };
      return makeSseResponse([
        'data: ' + JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0, id: 'call_int_2', type: 'function',
                function: { name: 'submit_extraction', arguments: JSON.stringify(submission) }
              }]
            },
            finish_reason: null
          }]
        }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + '\n',
        'data: [DONE]\n'
      ]);
    };

    const res = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Wash E. coli twice in M9.',
      metadata: { assayId: 'InterruptTest', title: 'Interrupt Test' },
      steering,
      onEvent: (ev) => ctrl.handleEvent(ev)
    });

    assert.equal(res.report.mode, 'agentic');
    assert.equal(res.llmData.protocols.length, 2);
    assert.equal(seenMessages.length, 2);
    assert.ok(
      seenMessages[1].some(m => m.role === 'user' && String(m.content).includes('Split Washing into 2 separate steps')),
      'interrupted turn must resume with user correction injected'
    );
    assert.ok(w.document.getElementById('agentTimelineFeed').textContent.includes('Interrupted & steered'));
    console.log('ok   Hard interrupt aborts in-flight turn immediately and resumes with user instruction');
  }

  // 4. Stop button cancels cleanly without falling back to one-shot
  {
    const w = loadUiWindow();
    const panel = w.document.getElementById('agentActivityPanel');
    const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);
    const steering = w.Elab2ArcAgent.createSteeringController();
    ctrl.attachRun({ steering });

    let fetchCalls = 0;
    w.fetch = async (url, opts) => {
      fetchCalls++;
      setTimeout(() => w.document.getElementById('agentStopBtn').click(), 15);
      return await new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    };

    const res = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow E. coli.',
      metadata: { assayId: 'StopTest' },
      steering,
      onEvent: (ev) => ctrl.handleEvent(ev)
    });

    assert.equal(fetchCalls, 1, 'stop must not retry or fall back to one-shot');
    assert.equal(res.report.aborted, true);
    assert.match(w.document.getElementById('agentRunStatusBadge').textContent, /Stopped/);
    console.log('ok   Stop button cancels cleanly without one-shot fallback');
  }

  // 5. Compact agent trace archiving: secret-scrubbed, storage-bounded (<= 16 KB), wired into Elab2ArcMetadata
  {
    const w = loadUiWindow();
    w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'conversion-metadata.js'), 'utf8'));
    const secretTok = 'SUPER_SECRET_ELAB_TOKEN_999';
    const bigEvents = Array.from({ length: 80 }, (_, i) => ({
      dtMs: i * 100,
      type: 'tool',
      turn: (i % 5) + 1,
      name: 'ols4_search',
      ok: true,
      args: `query_${i}_${'x'.repeat(80)}`,
      summary: `Bearer ${secretTok} result_${i}_${'y'.repeat(100)}`
    }));
    const trace = w.Elab2ArcAgent.compactAgentTrace(
      { mode: 'agentic', provider: 'dataplan', model: 'glm-5.3-flash', turns: 4, olsLookups: 4, validationOk: true, trace: bigEvents },
      [secretTok],
      4096
    );
    const serialized = JSON.stringify(trace);
    assert.equal(trace.schema, 'elab2arc-agent-trace/1');
    assert.ok(serialized.length <= 4096, `compactAgentTrace must respect maxBytes cap (got ${serialized.length})`);
    assert.equal(trace.truncated, true, 'oversized trace must mark truncated=true');
    assert.ok(!serialized.includes(secretTok), 'compactAgentTrace must scrub secret tokens');

    const meta = w.Elab2ArcMetadata.createConversionMetadata({
      elabftw: { experimentId: 40, title: 'Exp 40' },
      llmEnabled: true,
      llmModel: 'glm-5.3-flash',
      agentTrace: trace
    });
    assert.deepEqual(meta.agentTrace, trace, 'conversion metadata must archive agentTrace');
    console.log('ok   compactAgentTrace scrubs secrets, caps storage size, and archives into conversion-metadata');
  }

  // 6. Auto-expanded live stream, hover tooltips, pause-between-turns in hybrid_fast, and LLM-only Stop (no batch abort)
  {
    const w = loadUiWindow();
    const streamDetails = w.document.getElementById('agentLiveStreamDetails');
    const intBtn = w.document.getElementById('agentSteerInterruptBtn');
    const stopBtn = w.document.getElementById('agentStopBtn');
    assert.ok(streamDetails && streamDetails.open === true, '#agentLiveStreamDetails must be expanded by default');
    assert.equal(intBtn.getAttribute('data-bs-toggle'), 'tooltip', '#agentSteerInterruptBtn must have Bootstrap hover tooltip');
    assert.match(intBtn.getAttribute('title') || '', /pause.*between turns|user instructions/i);
    assert.equal(stopBtn.getAttribute('data-bs-toggle'), 'tooltip', '#agentStopBtn must have Bootstrap hover tooltip');
    assert.match(stopBtn.getAttribute('title') || '', /ARC|DataHub/i);

    let batchAbortCalled = false;
    w.abortActiveConversion = () => { batchAbortCalled = true; };

    const panel = w.document.getElementById('agentActivityPanel');
    const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);
    const steering = w.Elab2ArcAgent.createSteeringController();

    // Even if user collapsed stream details previously, attachRun() / run_start re-expands automatically
    streamDetails.open = false;
    ctrl.attachRun({ steering });
    assert.equal(streamDetails.open, true, 'attachRun must auto-expand live model thinking / token stream');
    streamDetails.open = false;
    ctrl.handleEvent({ type: 'run_start', title: 'MiniMax Entry', model: 'MiniMax-M3.1-Flash', maxTurns: 2 });
    assert.equal(streamDetails.open, true, 'run_start must auto-expand live model thinking / token stream');

    // Test pause-between-turns in hybrid_fast (Turn 1/2): clicking Interrupt & Redirect with empty input pauses between Turn 1 & Turn 2,
    // then user adds an instruction and clicks Send to resume Turn 2 with that instruction applied!
    w.localStorage.setItem('llmApiProvider', 'dataplan');
    const hybridPayloads = [];
    let hybridTurn = 0;
    w.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      hybridPayloads.push(body.messages.slice());
      hybridTurn++;
      if (hybridTurn === 1) {
        // Click Interrupt & Redirect with empty input during Turn 1 -> pauses cleanly after Turn 1
        w.document.getElementById('agentSteerInput').value = '';
        intBtn.click();
        return makeSseResponse([
          'data: ' + JSON.stringify({
            choices: [{
              delta: {
                content: JSON.stringify({
                  samples: [{ name: 'S1', organism: 'Arabidopsis thaliana', characteristics: [] }],
                  protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_grown'], parameters: [{ name: 'Temperature', value: '22', unit: '°C' }] }]
                })
              },
              finish_reason: null
            }]
          }) + '\n',
          'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
          'data: [DONE]\n'
        ]);
      }
      // Turn 2 applies the user's surgical patch
      return makeSseResponse([
        'data: ' + JSON.stringify({
          choices: [{
            delta: {
              content: JSON.stringify({
                patchProtocols: [{ index: 0, addParameters: [{ name: 'Light Intensity', value: '120', unit: 'µmol/m²/s' }] }]
              })
            },
            finish_reason: null
          }]
        }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
        'data: [DONE]\n'
      ]);
    };

    const hybridEvents = [];
    const hybridRes = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow Arabidopsis thaliana at 22 C under 120 umol/m2/s light.',
      metadata: { assayId: 'HybridPauseTest', title: 'Hybrid Pause Test' },
      steering,
      llmImpl: {
        ...w.Elab2ArcLLM,
        getSelectedProvider: () => 'dataplan',
        getSelectedModel: () => 'MiniMax-M3.1-Flash'
      },
      onEvent: (ev) => {
        hybridEvents.push(ev);
        ctrl.handleEvent(ev);
        if (ev.type === 'run_paused') {
          assert.match(intBtn.textContent, /Resume/, 'button must toggle to Resume while paused between turns');
          setTimeout(() => {
            w.document.getElementById('agentSteerInput').value = 'Also add Light Intensity = 120 umol/m2/s';
            w.document.getElementById('agentSteerQueueBtn').click();
          }, 10);
        }
      },
      fetchImpl: async () => ({ ok: true, json: async () => ([]) })
    });

    assert.equal(hybridRes.report.mode, 'hybrid_fast');
    assert.ok(hybridEvents.some(e => e.type === 'run_paused'), 'must pause cleanly between Turn 1 and Turn 2');
    assert.equal(hybridPayloads.length, 2, 'must run Turn 2 after user resumes with instruction');
    assert.ok(
      hybridPayloads[1].some(m => m.role === 'user' && String(m.content).includes('Light Intensity = 120')),
      'Turn 2 prompt must include user instruction entered during pause'
    );
    assert.ok(
      hybridRes.llmData.protocols[0].parameters.some(p => p.name === 'Light Intensity'),
      'user-requested surgical patch must be accepted on Turn 2'
    );

    // Clicking #agentStopBtn must stop ONLY the LLM (never call window.abortActiveConversion)
    let onStopLlmCalled = false;
    const steering2 = w.Elab2ArcAgent.createSteeringController();
    ctrl.attachRun({ steering: steering2, onStopLlm: () => { onStopLlmCalled = true; } });
    stopBtn.click();
    assert.equal(steering2.isStopped(), true, 'Stop LLM must stop activeSteering');
    assert.equal(onStopLlmCalled, true, 'Stop LLM must invoke onStopLlm');
    assert.equal(batchAbortCalled, false, 'Stop LLM in Agent Workspace must NOT abort the outer conversion batch');
    console.log('ok   Auto-expanded stream, tooltips, hybrid_fast pause-between-turns, and LLM-only Stop verified');
  }

  console.log('agent-ui: 6/6 test groups passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
