// Unit tests for the in-browser agentic tool_use extraction loop, OLS4 search cache,
// pure-JS structural ISA validator, ARCtrl memfs cell editing, path guards, and secret scrubbing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

function loadAgentWindow(storageInit = {}) {
  const w = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'http://127.0.0.1:8785/index.html',
  }).window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  w.AbortController = AbortController;
  for (const [k, v] of Object.entries(storageInit)) {
    w.localStorage.setItem(k, v);
  }
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'llm-service20260504.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'arc-agent-20261202.js'), 'utf8'));
  return w;
}

function makeSseResponse(lines) {
  let i = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: {
      getReader: () => ({
        read: async () => (i < lines.length
          ? { done: false, value: new TextEncoder().encode(lines[i++]) }
          : { done: true }),
      }),
    },
    text: async () => lines.join(''),
  };
}

(async () => {
  // 1. Multi-turn fragmented SSE tool_calls: ols4_search -> isa_validate_draft -> submit_extraction
  {
    const w = loadAgentWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: 'test-tool-model',
      elab2arc_elabtoken: 'SECRET_ELAB_TOKEN_999',
    });

    const llmRequests = [];
    const olsFetches = [];
    const mockOlsFetch = async (url) => {
      olsFetches.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          response: {
            docs: [{
              label: 'Escherichia coli',
              obo_id: 'NCBITaxon:562',
              iri: 'http://purl.obolibrary.org/obo/NCBITaxon_562',
              ontology_prefix: 'NCBITAXON',
              description: ['Gram-negative bacterium'],
            }],
          },
        }),
      };
    };

    const finalExtraction = {
      samples: [{
        name: 'S1',
        organism: 'Escherichia coli',
        characteristics: [{ category: 'organism', value: 'Escherichia coli', unit: '', termSource: 'NCBITAXON', termAccession: 'NCBITaxon:562' }],
      }],
      protocols: [{
        name: 'Cultivation',
        description: 'Grow in LB',
        inputs: ['S1'],
        parameters: [{ name: 'Temperature', value: '37', unit: '°C', description: 'Incubation' }],
        outputs: ['S1_grown'],
        dataFiles: [''],
      }],
    };

    let turn = 0;
    w.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      llmRequests.push(body);
      turn++;
      if (turn === 1) {
        // Fragmented SSE delta.tool_calls across chunks + eln_get_linked_entry
        return makeSseResponse([
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_ols_1', type: 'function', function: { name: 'ols4_search', arguments: '{"query":"Escher' } }] }, finish_reason: null }] }) + '\n',
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ichia coli","ontology":"ncbitaxon"}' } }] }, finish_reason: null }] }) + '\n',
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_eln_1', type: 'function', function: { name: 'eln_get_linked_entry', arguments: '{"id":42}' } }] }, finish_reason: null }] }) + '\n',
          'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + '\n',
          'data: [DONE]\n',
        ]);
      }
      if (turn === 2) {
        // Validate draft (with deliberate mismatch first, then fix? Here valid draft)
        return makeSseResponse([
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_val_1', type: 'function', function: { name: 'isa_validate_draft', arguments: JSON.stringify(finalExtraction) } }] }, finish_reason: null }] }) + '\n',
          'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + '\n',
          'data: [DONE]\n',
        ]);
      }
      // Turn 3: non-streaming JSON response with submit_extraction
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_sub_1',
                type: 'function',
                function: { name: 'submit_extraction', arguments: JSON.stringify(finalExtraction) },
              }],
            },
          }],
        }),
      };
    };

    const res = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow E. coli using protocol from https://elab.example/experiments.php?mode=view&id=42',
      metadata: { assayId: 'TestAssay' },
      context: {
        fetchLinkedEntry: async (id) => ({
          title: `Linked ${id}`,
          body: 'Upstream media prep with leaked token SECRET_ELAB_TOKEN_999 and glpat-abcdefghijklmnop',
        }),
      },
      fetchImpl: mockOlsFetch,
    });

    assert.equal(res.report.mode, 'agentic');
    assert.equal(res.report.turns, 3);
    assert.equal(res.report.olsLookups, 1);
    assert.equal(res.report.validationOk, true);
    assert.equal(res.llmData.samples[0].name, 'S1');
    assert.equal(res.llmData.protocols[0].outputs[0], 'S1_grown');
    assert.equal(olsFetches.length, 1);
    // Secret scrubbing: neither SECRET_ELAB_TOKEN_999 nor glpat-... may appear in ANY LLM request
    const allSent = JSON.stringify(llmRequests);
    assert.ok(!allSent.includes('SECRET_ELAB_TOKEN_999'), 'stored elabtoken must be scrubbed from tool output');
    assert.ok(!allSent.includes('glpat-abcdefghijklmnop'), 'glpat token pattern must be scrubbed');
    // Request with tools must never include response_format
    assert.equal(llmRequests[0].response_format, undefined);
    assert.ok(Array.isArray(llmRequests[0].tools) && llmRequests[0].tools.length === 4);
  }

  // 2. OLS4 search session cache avoids duplicate network requests
  {
    const w = loadAgentWindow();
    w.Elab2ArcAgent.clearOlsCache();
    let hits = 0;
    const mockFetch = async () => {
      hits++;
      return {
        ok: true,
        status: 200,
        json: async () => ({ response: { docs: [{ label: 'temperature', obo_id: 'PATO:0000146', iri: 'http://purl.obolibrary.org/obo/PATO_0000146', ontology_prefix: 'PATO' }] } }),
      };
    };
    const r1 = await w.Elab2ArcAgent.ols4Search({ query: 'temperature', ontology: 'pato', rows: 5, fetchImpl: mockFetch });
    const r2 = await w.Elab2ArcAgent.ols4Search({ query: 'temperature', ontology: 'pato', rows: 5, fetchImpl: mockFetch });
    assert.equal(r1.ok, true);
    assert.equal(r1.cached, false);
    assert.equal(r2.cached, true);
    assert.equal(hits, 1);
    assert.equal(r2.terms[0].obo_id, 'PATO:0000146');
  }

  // 3. HTTP 400 "tools unsupported" caches capability='no' and falls back cleanly to one-shot callTogetherAI
  {
    const w = loadAgentWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: 'no-tools-model',
    });
    const oneShotAnswer = {
      samples: [{ name: 'FallbackS1', organism: 'E. coli', characteristics: [] }],
      protocols: [{ name: 'P1', description: 'D', inputs: ['FallbackS1'], parameters: [], outputs: ['Out1'], dataFiles: [''] }],
    };
    let toolCallsAttempted = 0;
    w.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.tools) {
        toolCallsAttempted++;
        return { ok: false, status: 400, text: async () => 'tools parameter is not supported by this model' };
      }
      return makeSseResponse([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(oneShotAnswer) }, finish_reason: null }] }) + '\n',
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n',
        'data: [DONE]\n',
      ]);
    };
    const res1 = await w.Elab2ArcAgent.runExtractionAgent({ protocolText: 'Grow E. coli at 37 C.', metadata: { assayId: 'A1' } });
    assert.equal(res1.report.mode, 'oneshot_fallback');
    assert.equal(res1.report.fallbackReason, 'provider_rejected_tools');
    assert.equal(res1.llmData.samples[0].name, 'FallbackS1');
    assert.equal(toolCallsAttempted, 1);

    // Second call uses cached capability and skips the 400 probe
    const res2 = await w.Elab2ArcAgent.runExtractionAgent({ protocolText: 'Grow E. coli at 37 C.', metadata: { assayId: 'A2' } });
    assert.equal(res2.report.fallbackReason, 'cached_tools_unsupported');
    assert.equal(toolCallsAttempted, 1);
  }

  // 4. Pure-JS structural ISA validator & draft validator catch real referential & length bugs
  {
    const w = loadAgentWindow();
    const validIsa = {
      identifier: 'INV_1',
      ontologySourceReferences: [{ name: 'OBI', file: '', version: '', description: '' }],
      studies: [{
        identifier: 'S1',
        materials: { sources: [{ '@id': '#src/1', name: 'Src1' }], samples: [{ '@id': '#smp/1', name: 'Smp1' }] },
        protocols: [{ '@id': '#proto/1', name: 'P1', protocolType: { annotationValue: 'growth', termSource: 'OBI' }, parameters: [{ '@id': '#param/1', parameterName: { annotationValue: 'temp' } }] }],
        processSequence: [{ executesProtocol: { '@id': '#proto/1' }, inputs: [{ '@id': '#src/1' }], outputs: [{ '@id': '#smp/1' }], parameterValues: [{ category: { '@id': '#param/1' }, value: '37' }] }],
        assays: [],
      }],
    };
    assert.equal(w.Elab2ArcAgent.validateIsaStructural(validIsa).ok, true);

    const brokenIsa = JSON.parse(JSON.stringify(validIsa));
    brokenIsa.studies[0].processSequence[0].executesProtocol['@id'] = '#proto/MISSING';
    brokenIsa.studies[0].processSequence[0].outputs[0]['@id'] = '#smp/MISSING';
    brokenIsa.studies[0].protocols[0].protocolType.termSource = 'UNDECLARED_ONT';
    const brokenCheck = w.Elab2ArcAgent.validateIsaStructural(brokenIsa);
    assert.equal(brokenCheck.ok, false);
    const codes = new Set(brokenCheck.errors.map((e) => e.code));
    assert.ok(codes.has('ISA_UNDECLARED_PROTOCOL'));
    assert.ok(codes.has('ISA_UNDECLARED_MATERIAL'));
    assert.ok(codes.has('ISA_UNDECLARED_ONTOLOGY_SOURCE'));

    const badDraft = w.Elab2ArcAgent.validateLlmDataDraft({
      samples: [{ name: 'S1' }],
      protocols: [{ name: 'P1', inputs: ['S1', 'S2'], outputs: ['O1'], dataFiles: ['*.fastq', ''], parameters: [{ name: 'OD', value: ['0.1'] }] }],
    });
    assert.equal(badDraft.ok, false);
    const dCodes = new Set(badDraft.errors.map((e) => e.code));
    assert.ok(dCodes.has('IO_LENGTH_MISMATCH'));
    assert.ok(dCodes.has('INVALID_DATAFILE_REF'));
    assert.ok(dCodes.has('PARAM_ARRAY_LENGTH_MISMATCH'));
  }

  // 5. Path guard rejects .., .git, .elab2arc, and out-of-root paths
  {
    const w = loadAgentWindow();
    assert.throws(() => w.Elab2ArcAgent.assertSafeMemfsPath('/arc/../etc/passwd', '/arc'), /traversal/i);
    assert.throws(() => w.Elab2ArcAgent.assertSafeMemfsPath('/arc/.git/config', '/arc'), /protected/i);
    assert.throws(() => w.Elab2ArcAgent.assertSafeMemfsPath('/arc/.elab2arc/sync/x.json', '/arc'), /protected/i);
    assert.throws(() => w.Elab2ArcAgent.assertSafeMemfsPath('/other/isa.assay.xlsx', '/arc'), /outside allowed root/i);
    assert.equal(w.Elab2ArcAgent.assertSafeMemfsPath('/arc/assays/A1/isa.assay.xlsx', '/arc'), '/arc/assays/A1/isa.assay.xlsx');
  }

  // 6. ARCtrl editIsaCells + readIsaWorkbook round-trip in jsdom + memfs
  {
    const w = new JSDOM('<!doctype html><html><body></body></html>', {
      runScripts: 'outside-only',
      url: 'http://127.0.0.1:8785/index.html',
    }).window;
    w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
    w.TextEncoder = TextEncoder;
    w.TextDecoder = TextDecoder;
    Object.defineProperty(w.document, 'currentScript', { value: { src: 'http://localhost/js/arctrl.bundle.js', tagName: 'SCRIPT' }, configurable: true });
    w.eval(fs.readFileSync(path.join(APP_JS, 'arctrl.bundle.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'arc-agent-20261202.js'), 'utf8'));

    w.FS.fs.mkdirSync('/scratch/assays/A1', { recursive: true });
    const assay = w.arctrl.ArcAssay.init('A1');
    const tbl = w.arctrl.ArcTable.init('Growth');
    tbl.AddColumn(w.arctrl.CompositeHeader.input(w.arctrl.IOType.sample()), [w.arctrl.CompositeCell.freeText('Sample_1')]);
    tbl.AddColumn(w.arctrl.CompositeHeader.output(w.arctrl.IOType.sample()), [w.arctrl.CompositeCell.freeText('Sample_1_out')]);
    assay.AddTable(tbl);
    const wb = w.arctrl.XlsxController.Assay.toFsWorkbook(assay);
    const target = '/scratch/assays/A1/isa.assay.xlsx';
    await w.Xlsx.toFile(target, wb);

    const editRes = await w.Elab2ArcAgent.editIsaCells({
      path: target,
      allowedRoot: '/scratch',
      sheet: 'Growth',
      cells: [{ row: 2, col: 2, value: 'AGENT_EDITED_CELL' }],
    });
    assert.equal(editRes.ok, true);
    assert.equal(editRes.cellsUpdated, 1);

    const readRes = await w.Elab2ArcAgent.readIsaWorkbook({ path: target, allowedRoot: '/scratch', sheet: 'Growth' });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.sheets.Growth[1][1], 'AGENT_EDITED_CELL');
  }

  // 7. OLS4 per-entry lookup budget cap prevents runaway search loops and nudges submit_extraction
  {
    const w = loadAgentWindow({
      llmApiProvider: 'custom',
      llmCustomEndpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      llmCustomModel: 'ols-hungry-model',
    });
    w.Elab2ArcAgent.clearOlsCache();
    let olsNetworkCalls = 0;
    const mockOls = async () => {
      olsNetworkCalls++;
      return { ok: true, status: 200, json: async () => ({ response: { docs: [{ label: 'term', obo_id: 'OBI:0001', iri: 'http://purl.obolibrary.org/obo/OBI_0001', ontology_prefix: 'OBI' }] } }) };
    };
    let turn = 0;
    let sawBudgetError = false;
    w.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      if (JSON.stringify(body.messages).includes('OLS4 lookup budget')) sawBudgetError = true;
      turn++;
      if (turn === 1) {
        return makeSseResponse([
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [
            { index: 0, id: 'o1', type: 'function', function: { name: 'ols4_search', arguments: '{"query":"t1"}' } },
            { index: 1, id: 'o2', type: 'function', function: { name: 'ols4_search', arguments: '{"query":"t2"}' } },
            { index: 2, id: 'o3', type: 'function', function: { name: 'ols4_search', arguments: '{"query":"t3"}' } },
          ] }, finish_reason: 'tool_calls' }] }) + '\n',
          'data: [DONE]\n',
        ]);
      }
      return makeSseResponse([
        'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [
          { index: 0, id: 'sub1', type: 'function', function: { name: 'submit_extraction', arguments: JSON.stringify({ samples: [{ name: 'S1' }], protocols: [{ name: 'P1', inputs: ['S1'], outputs: ['S1_out'], parameters: [], dataFiles: [''] }] }) } },
        ] }, finish_reason: 'tool_calls' }] }) + '\n',
        'data: [DONE]\n',
      ]);
    };
    const res = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow E. coli.',
      metadata: { assayId: 'OlsCap' },
      maxOlsLookups: 2,
      fetchImpl: mockOls,
    });
    assert.equal(res.report.mode, 'agentic');
    assert.equal(res.report.olsLookups, 2);
    assert.equal(olsNetworkCalls, 2);
    assert.equal(sawBudgetError, true);
  }

  // 8. Non-truncating Cartesian guard in materializeDesignRows + Best-of-N Consensus Merge
  {
    const w = loadAgentWindow();
    const dates = Array.from({ length: 30 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`);
    const draftExplode = {
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
      protocols: [
        {
          name: 'Inoculation',
          description: 'Grow',
          inputs: [],
          outputs: [],
          parameters: [{ name: 'Temperature', value: '37', unit: '°C' }],
          rowDesign: {
            inputs: ['S1', 'S2', 'S3', 'S4', 'S5'],
            factors: [{ name: 'Run', values: dates, asParameter: true }]
          }
        },
        {
          name: 'Drug treatment',
          description: 'Treat with 5 doses',
          inputs: [],
          outputs: [],
          parameters: [],
          rowDesign: {
            factors: [{ name: 'Drug concentration', values: ['62.5', '15.625', '3.9', '0.97', '0'], unit: 'µM' }]
          }
        }
      ]
    };
    w.Elab2ArcAgent.materializeDesignRows(draftExplode, 500);
    // Step 1 expands to 5 * 30 = 150 rows; Step 2 would be 150 * 5 = 750 > 500, so guard preserves linkage & factor values without truncation
    assert.equal(draftExplode.protocols[0].inputs.length, 150);
    assert.equal(draftExplode.protocols[1].inputs.length, 0);
    assert.equal(draftExplode.protocols[1]._rowCapped, undefined);
    assert.equal(draftExplode.protocols[1].factors.length, 1);
    assert.equal(draftExplode.protocols[1].factors[0].name, 'Drug concentration');
    assert.match(draftExplode.protocols[1].factors[0].value, /62\.5.*15\.625/);

    // Consensus merge: prefers clean non-collapsed backbone and merges missing grounded params + factors (including EU comma decimals)
    const protoText = 'Grow E. coli at 37 °C, 200 rpm in 5 mL. Treat with drug at 62,5, 15,625, 3,9, 0,97, 0 µM.';
    const candCleanNoFactor = {
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
      protocols: [
        { name: 'Inoculation', inputs: Array(30).fill('S1'), outputs: Array(30).fill('O1'), parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] },
        { name: 'Drug treatment', inputs: [], outputs: [], parameters: [] }
      ]
    };
    const candRichSibling = {
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [{ category: 'Strain', value: 'XL1-Blue', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:562' }] }],
      protocols: [
        { name: 'Inoculation step', inputs: Array(30).fill('S1'), outputs: Array(30).fill('O1'), parameters: [{ name: 'Shaking speed', value: '200', unit: 'rpm' }] },
        { name: 'Drug treatment', inputs: [], outputs: [], parameters: [{ name: 'Volume', value: '5', unit: 'mL' }], factors: [{ name: 'Drug concentration', value: ['62.5', '15.625', '3.9', '0.97', '0'], unit: 'µM' }] }
      ]
    };
    const candCapped = {
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
      protocols: [
        { name: 'Inoculation', inputs: Array(30).fill('S1'), outputs: Array(30).fill('O1'), parameters: [] },
        { name: 'Drug treatment', inputs: Array(500).fill('O1'), outputs: Array(500).fill('O2'), _rowCapped: true, parameters: [] }
      ]
    };
    const merged = w.Elab2ArcAgent.mergeExtractionCandidates([candCapped, candCleanNoFactor, candRichSibling], protoText, []);
    assert.notEqual(merged.selectedIndex, 0, 'capped ROW_EXPLOSION candidate must not win');
    assert.equal(merged.llmData.protocols[1].factors.length, 1, 'factor merged into winning backbone');
    assert.ok(merged.llmData.protocols[0].parameters.some(p => p.name === 'Temperature' || p.name === 'Shaking speed'));
    assert.ok(merged.llmData.protocols[0].parameters.length >= 2, 'grounded scalar parameters merged across candidates');

    // High (5x) & low (<0.4x) row outliers relative to median are flagged as penalized and never beat clean peers
    const mkRows = (n) => ({
      samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
      protocols: [{ name: 'Cultivation', inputs: Array(n).fill('S1'), outputs: Array(n).fill('O1'), parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
    });
    const outlierRes = w.Elab2ArcAgent.mergeExtractionCandidates([mkRows(200), mkRows(40), mkRows(40), mkRows(13)], protoText, []);
    assert.equal(outlierRes.medianRows, 40);
    assert.equal(outlierRes.cleanCount, 2);
    assert.equal(outlierRes.penalizedCount, 2);
    assert.equal(outlierRes.scores.find(s => s.idx === 0).isHighOutlier, true);
    assert.equal(outlierRes.scores.find(s => s.idx === 3).isLowOutlier, true);
    assert.ok(outlierRes.selectedIndex === 1 || outlierRes.selectedIndex === 2, 'clean 40-row peer must beat 200-row and 13-row outliers');

    // Cross-datasheet alignment checks: UNEXPANDED_SAMPLES & BROKEN_SHEET_ALIGNMENT
    const collapsedSamplesDraft = {
      samples: Array.from({ length: 10 }, (_, i) => ({ name: `S${i + 1}`, organism: 'E. coli', characteristics: [] })),
      protocols: [
        { name: 'Cultivation', inputs: ['E. coli'], outputs: ['Culture'], parameters: [] },
        { name: 'Harvest', inputs: ['Culture'], outputs: ['Pellet'], parameters: [] }
      ]
    };
    const chkUnexp = w.Elab2ArcAgent.validateLlmDataDraft(collapsedSamplesDraft, protoText, []);
    assert.ok(chkUnexp.warnings.some(x => x.code === 'UNEXPANDED_SAMPLES'), 'must flag UNEXPANDED_SAMPLES when 10 samples collapse to 1 protocol input');
    assert.equal(w.Elab2ArcAgent.scoreExtractionCandidate(collapsedSamplesDraft, protoText, [], 2).penalized, true);

    const brokenChainDraft = {
      samples: Array.from({ length: 5 }, (_, i) => ({ name: `S${i + 1}`, organism: 'E. coli', characteristics: [] })),
      protocols: [
        { name: 'Cultivation', inputs: ['S1', 'S2', 'S3', 'S4', 'S5'], outputs: ['O1', 'O2', 'O3', 'O4', 'O5'], parameters: [] },
        { name: 'Washing', inputs: ['O1'], outputs: ['W1'], parameters: [] }
      ]
    };
    const chkBroken = w.Elab2ArcAgent.validateLlmDataDraft(brokenChainDraft, protoText, []);
    assert.ok(chkBroken.warnings.some(x => x.code === 'BROKEN_SHEET_ALIGNMENT'), 'must flag BROKEN_SHEET_ALIGNMENT when 5 outputs collapse to 1 input on Washing');
    assert.equal(w.Elab2ArcAgent.scoreExtractionCandidate(brokenChainDraft, protoText, [], 6).penalized, true);
  }

  console.log('arc-agent: 8/8 test groups passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
