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
    const ontologyFetches = [];
    const mockOntologyFetch = async (url) => {
      ontologyFetches.push(url);
      if (String(url).includes('swate.nfdi4plants.org')) {
        return {
          ok: true,
          status: 200,
          json: async () => ([{
            Accession: 'NCBITAXON:562',
            Name: 'Escherichia coli',
            Description: '"Gram-negative bacterium" []',
            IsObsolete: false,
            FK_Ontology: 'NCBITAXON',
          }]),
        };
      }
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
        characteristics: [{ category: 'organism', value: 'Escherichia coli', unit: '', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:562' }],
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
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_ont_1', type: 'function', function: { name: 'ontology_search', arguments: '{"query":"Escher' } }] }, finish_reason: null }] }) + '\n',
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
      fetchImpl: mockOntologyFetch,
    });

    assert.equal(res.report.mode, 'agentic');
    assert.equal(res.report.turns, 3);
    assert.equal(res.report.olsLookups, 1);
    assert.equal(res.report.validationOk, true);
    assert.equal(res.llmData.samples[0].name, 'S1');
    assert.equal(res.llmData.protocols[0].outputs[0], 'S1_grown');
    assert.ok(ontologyFetches.length >= 1, 'agentic lookup + auto-grounding must hit SwateDB');
    assert.ok(String(ontologyFetches[0]).includes('swate.nfdi4plants.org'), 'agentic lookup must hit SwateDB by default');
    // Secret scrubbing: neither SECRET_ELAB_TOKEN_999 nor glpat-... may appear in ANY LLM request
    const allSent = JSON.stringify(llmRequests);
    assert.ok(!allSent.includes('SECRET_ELAB_TOKEN_999'), 'stored elabtoken must be scrubbed from tool output');
    assert.ok(!allSent.includes('glpat-abcdefghijklmnop'), 'glpat token pattern must be scrubbed');
    // Request with tools must never include response_format
    assert.equal(llmRequests[0].response_format, undefined);
    assert.ok(Array.isArray(llmRequests[0].tools) && llmRequests[0].tools.length === 6);
    assert.equal(llmRequests[0].tools[0].function.name, 'ontology_search');
    assert.ok(llmRequests[0].tools.some(t => t.function.name === 'ontology_batch_search'));
    assert.ok(llmRequests[0].tools.some(t => t.function.name === 'isa_patch_draft'));
  }

  // 2. Unified ontologySearch: SwateDB default (normalization + obsolete filter + cache) + automatic EBI OLS4 fallback
  {
    const w = loadAgentWindow();
    w.Elab2ArcAgent.clearOlsCache();

    // 2a. SwateDB default success, obsolete filtering, NCBITAXON -> NCBITaxon normalization, PURL IRI synthesis, and cache hit
    const calls = [];
    const mockSwateFirst = async (url) => {
      calls.push(String(url));
      if (String(url).includes('swate.nfdi4plants.org')) {
        return {
          ok: true,
          status: 200,
          json: async () => ([
            { Accession: 'NCBITAXON:3702', Name: 'Arabidopsis thaliana', Description: '"Thale cress" []', IsObsolete: false, FK_Ontology: 'NCBITAXON' },
            { Accession: 'NCBITAXON:999999', Name: 'Arabidopsis old', Description: '', IsObsolete: true, FK_Ontology: 'NCBITAXON' },
          ]),
        };
      }
      throw new Error('OLS4 should not be called when SwateDB succeeds');
    };
    const s1 = await w.Elab2ArcAgent.ontologySearch({ query: 'Arabidopsis thaliana', ontology: 'ncbitaxon', rows: 5, fetchImpl: mockSwateFirst });
    const s2 = await w.Elab2ArcAgent.ontologySearch({ query: 'Arabidopsis thaliana', ontology: 'ncbitaxon', rows: 5, fetchImpl: mockSwateFirst });
    assert.equal(s1.ok, true);
    assert.equal(s1.source, 'swatedb');
    assert.equal(s1.fallback_used, false);
    assert.equal(s1.cached, false);
    assert.equal(s1.terms.length, 1, 'obsolete SwateDB terms must be filtered by default');
    assert.equal(s1.terms[0].obo_id, 'NCBITaxon:3702');
    assert.equal(s1.terms[0].ontology, 'NCBITaxon');
    assert.equal(s1.terms[0].iri, 'http://purl.obolibrary.org/obo/NCBITaxon_3702');
    assert.equal(s2.cached, true);
    assert.equal(calls.length, 1);

    // 2b. SwateDB HTTP 500 -> automatic fallback to EBI OLS4
    w.Elab2ArcAgent.clearOlsCache();
    const errFallbackCalls = [];
    const mockSwate500 = async (url) => {
      errFallbackCalls.push(String(url));
      if (String(url).includes('swate.nfdi4plants.org')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          response: {
            docs: [{ label: 'temperature', obo_id: 'PATO:0000146', iri: 'http://purl.obolibrary.org/obo/PATO_0000146', ontology_prefix: 'PATO', is_obsolete: false }],
          },
        }),
      };
    };
    const f1 = await w.Elab2ArcAgent.ontologySearch({ query: 'temperature', ontology: 'pato', rows: 5, fetchImpl: mockSwate500 });
    assert.equal(f1.ok, true);
    assert.equal(f1.source, 'ols4');
    assert.equal(f1.fallback_used, true);
    assert.match(f1.fallback_reason, /HTTP 500/);
    assert.equal(f1.terms[0].obo_id, 'PATO:0000146');
    assert.equal(errFallbackCalls.length, 2);
    assert.ok(errFallbackCalls[0].includes('swate.nfdi4plants.org'));
    assert.ok(errFallbackCalls[1].includes('www.ebi.ac.uk/ols4'));

    // 2c. SwateDB returns 0 matching terms for requested ontology -> automatic fallback to EBI OLS4
    w.Elab2ArcAgent.clearOlsCache();
    const emptyFallbackCalls = [];
    const mockSwateEmpty = async (url) => {
      emptyFallbackCalls.push(String(url));
      if (String(url).includes('swate.nfdi4plants.org')) {
        return { ok: true, status: 200, json: async () => ([]) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          response: {
            docs: [{ label: 'confocal microscopy', obo_id: 'FBbi:00000251', iri: 'http://purl.obolibrary.org/obo/FBbi_00000251', ontology_prefix: 'fbbi' }],
          },
        }),
      };
    };
    const f2 = await w.Elab2ArcAgent.ontologySearch({ query: 'confocal microscopy', ontology: 'fbbi', rows: 5, fetchImpl: mockSwateEmpty });
    assert.equal(f2.ok, true);
    assert.equal(f2.source, 'ols4');
    assert.equal(f2.fallback_used, true);
    assert.match(f2.fallback_reason, /0 matches/);
    assert.equal(f2.terms[0].ontology, 'FBbi');
    assert.equal(emptyFallbackCalls.length, 2);

    // 2d. Direct ols4Search session cache still works independently
    w.Elab2ArcAgent.clearOlsCache();
    let hits = 0;
    const mockOlsOnly = async () => {
      hits++;
      return {
        ok: true,
        status: 200,
        json: async () => ({ response: { docs: [{ label: 'temperature', obo_id: 'PATO:0000146', iri: 'http://purl.obolibrary.org/obo/PATO_0000146', ontology_prefix: 'PATO' }] } }),
      };
    };
    const r1 = await w.Elab2ArcAgent.ols4Search({ query: 'temperature', ontology: 'pato', rows: 5, fetchImpl: mockOlsOnly });
    const r2 = await w.Elab2ArcAgent.ols4Search({ query: 'temperature', ontology: 'pato', rows: 5, fetchImpl: mockOlsOnly });
    assert.equal(r1.ok, true);
    assert.equal(r1.source, 'ols4');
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
    const mockOls = async (url) => {
      olsNetworkCalls++;
      if (String(url).includes('swate.nfdi4plants.org')) {
        return { ok: true, status: 200, json: async () => ([{ Accession: 'OBI:0001', Name: 'term', Description: '', IsObsolete: false, FK_Ontology: 'OBI' }]) };
      }
      return { ok: true, status: 200, json: async () => ({ response: { docs: [{ label: 'term', obo_id: 'OBI:0001', iri: 'http://purl.obolibrary.org/obo/OBI_0001', ontology_prefix: 'OBI' }] } }) };
    };
    let turn = 0;
    let sawBudgetError = false;
    w.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      if (JSON.stringify(body.messages).includes('Ontology lookup budget')) sawBudgetError = true;
      turn++;
      if (turn === 1) {
        return makeSseResponse([
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [
            { index: 0, id: 'o1', type: 'function', function: { name: 'ontology_search', arguments: '{"query":"t1"}' } },
            { index: 1, id: 'o2', type: 'function', function: { name: 'ols4_search', arguments: '{"query":"t2"}' } },
            { index: 2, id: 'o3', type: 'function', function: { name: 'ontology_search', arguments: '{"query":"t3"}' } },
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

  // 9. SwateDB double-prefix normalization, ISA ontology priority, isa_patch_draft, and dynamic eln_get_linked_entry gating
  {
    const w = loadAgentWindow();
    w.Elab2ArcAgent.clearOlsCache();

    // 9a. Double-prefix EFO:EFO_0008863 -> EFO:0008863 and NCBITaxon priority over NCIT
    const mockSwateNorm = async () => ({
      ok: true,
      status: 200,
      json: async () => ([
        { Accession: 'NCIT:C14206', Name: 'Escherichia coli', Description: 'A gram-negative bacterium', IsObsolete: false, FK_Ontology: 'NCIT' },
        { Accession: 'NCBITAXON:562', Name: 'Escherichia coli', Description: '', IsObsolete: false, FK_Ontology: 'NCBITAXON' },
        { Accession: 'EFO:EFO_0008863', Name: 'PLATE-Seq', Description: 'Assay', IsObsolete: false, FK_Ontology: 'EFO' },
        { Accession: 'OBI_0302886', Name: 'centrifugation', Description: '', IsObsolete: false, FK_Ontology: 'OBI' }
      ])
    });
    const rOrg = await w.Elab2ArcAgent.swateSearch({ query: 'Escherichia coli', fetchImpl: mockSwateNorm });
    assert.equal(rOrg.terms[0].obo_id, 'NCBITaxon:562', 'NCBITaxon must outrank NCIT on exact match even without description');
    const efoTerm = rOrg.terms.find(t => t.label === 'PLATE-Seq');
    assert.equal(efoTerm.obo_id, 'EFO:0008863', 'double-prefix EFO:EFO_0008863 must normalize to EFO:0008863');
    assert.equal(efoTerm.iri, 'http://www.ebi.ac.uk/efo/EFO_0008863');
    const obiTerm = rOrg.terms.find(t => t.label === 'centrifugation');
    assert.equal(obiTerm.obo_id, 'OBI:0302886', 'underscore accession OBI_0302886 must normalize to OBI:0302886');

    // 9b. Dynamic gating of eln_get_linked_entry + isa_patch_draft in-place patching
    const seenToolNames = [];
    let turnIdx = 0;
    const patchLlm = {
      getSelectedProvider: () => 'dataplan',
      getSelectedModel: () => 'glm-5.3-flash',
      async chatCompletion({ tools }) {
        turnIdx++;
        if (turnIdx === 1) {
          seenToolNames.push(...tools.map(t => t.function.name));
          return {
            content: '',
            toolCalls: [{
              id: 'c0',
              name: 'ontology',
              arguments: { query: 'Escherichia coli' }
            }, {
              id: 'c1',
              name: 'isa_validate_draft',
              arguments: {
                samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
                protocols: [{ name: 'Treatment', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'CCCP concentration', value: '10', unit: 'µM' }] }]
              }
            }]
          };
        }
        if (turnIdx === 2) {
          return {
            content: '',
            toolCalls: [{
              id: 'c2',
              name: 'isa_patch_draft',
              arguments: {
                patchProtocols: [{ index: 0, setFactorNames: ['CCCP concentration'], addParameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
              }
            }]
          };
        }
        if (turnIdx === 3) {
          // Verify fail-loud rejection on invalid index / unknown keys (must not overwrite valid draft)
          return {
            content: '',
            toolCalls: [{
              id: 'c2b',
              name: 'isa_patch_draft',
              arguments: {
                patchProtocols: [{ index: 99, bogusKey: true }]
              }
            }]
          };
        }
        return {
          content: '',
          toolCalls: [{ id: 'c3', name: 'submit_extraction', arguments: { useLastValidated: true } }]
        };
      }
    };
    const patchRes = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Treat S1 with 10 µM CCCP at 37 °C.',
      llmImpl: patchLlm,
      fetchImpl: mockSwateNorm
    });
    assert.ok(!seenToolNames.includes('eln_get_linked_entry'), 'eln_get_linked_entry must be omitted when no linked fetcher/IDs exist');
    assert.equal(patchRes.llmData.protocols[0].factors.length, 1, 'isa_patch_draft setFactorNames must move CCCP concentration into proto.factors');
    assert.equal(patchRes.llmData.protocols[0].factors[0].name, 'CCCP concentration');
    assert.equal(patchRes.llmData.protocols[0].parameters.length, 1, 'isa_patch_draft must keep Temperature in proto.parameters');
    const badPatchCall = patchRes.report.toolCalls.filter(c => c.name === 'isa_patch_draft')[1];
    assert.equal(badPatchCall.ok, false, 'malformed isa_patch_draft must fail loudly rather than silent continue');

    // 9e. materializeSequentialIO (omitted outputs/inputs chain + side-branch preservation) & dimensionless pseudo-unit stripping
    const seqDraft = {
      samples: [{ name: 'S1', characteristics: [{ category: 'pH', value: '7.2', unit: 'pH' }] }, { name: 'S2' }, { name: 'S3' }],
      protocols: [
        { name: 'Culture', inputs: ['S1', 'S2', 'S3'], outputs: [], parameters: [{ name: 'OD600', value: ['0.5', '0.6', '0.7'], unit: 'OD600' }, { name: 'Speed', value: '200', unit: 'rpm' }] },
        { name: 'Wash', inputs: [], outputs: [], parameters: [{ name: 'Post-wash OD600', value: ['0.1', '0.1', '0.1'], unit: 'OD 600' }, { name: 'Dilution', value: '4', unit: 'fold' }] },
        { name: 'Sequencing', inputs: ['Plasmid_A'], outputs: ['Seq_A'], parameters: [{ name: 'Volume', value: '15', unit: 'µL' }] },
        { name: 'Treatment', inputs: [], outputs: [], parameters: [{ name: 'Concentration', value: ['10', '20', '30'], unit: 'µM' }] }
      ]
    };
    w.Elab2ArcAgent.materializeAndNormalizeDraft(seqDraft, []);
    assert.equal(seqDraft.protocols[0].outputs.length, 3, 'step 1 omitted outputs must be synthesized to match 3 inputs');
    assert.equal(seqDraft.protocols[1].inputs.length, 3, 'step 2 omitted inputs must inherit step 1 synthesized outputs');
    assert.equal(seqDraft.protocols[2].inputs.length, 1, 'independent side-branch Sequencing must keep its own 1 input');
    assert.equal(seqDraft.protocols[3].inputs.length, 3, 'step 4 after side-branch must still inherit main chain (3 rows), not Sequencing');
    assert.equal(seqDraft.samples[0].characteristics[0].unit, '', 'pH pseudo-unit must be normalized to empty string');
    assert.equal(seqDraft.protocols[0].parameters[0].unit, '', 'OD600 pseudo-unit must be normalized to empty string');
    assert.equal(seqDraft.protocols[0].parameters[1].unit, 'rpm', 'real unit rpm must be preserved');
    assert.equal(seqDraft.protocols[1].parameters[0].unit, '', 'OD 600 pseudo-unit must be normalized to empty string');
    assert.equal(seqDraft.protocols[1].parameters[1].unit, 'fold', 'real unit fold must be preserved');

    // 9c. Tool-name alias resolution & deterministic comma-list parameter expansion + range warning
    assert.equal(w.Elab2ArcAgent.resolveToolName('ontology'), 'ontology_search');
    assert.equal(w.Elab2ArcAgent.resolveToolName('validate_draft'), 'isa_validate_draft');
    const commaDraft = {
      samples: [{ name: 'S1' }, { name: 'S2' }, { name: 'S3' }],
      protocols: [{
        name: 'Measurement',
        inputs: ['S1', 'S2', 'S3'],
        outputs: ['S1_m', 'S2_m', 'S3_m'],
        parameters: [
          { name: 'OD600', value: '0.42, 0.51, 0.39', unit: '' },
          { name: 'Buffer components', value: 'Tris, NaCl, EDTA', unit: '' },
          { name: 'Incubation time', value: '20-30', unit: 'min' }
        ]
      }]
    };
    w.Elab2ArcAgent.normalizeDraftParameterValues(commaDraft);
    assert.deepEqual(Array.from(commaDraft.protocols[0].parameters[0].value), ['0.42', '0.51', '0.39'], 'exact-length numeric comma list must expand to per-row array');
    assert.equal(commaDraft.protocols[0].parameters[1].value, 'Tris, NaCl, EDTA', 'non-numeric text list must NOT be split into per-row array');
    const rangeChk = w.Elab2ArcAgent.validateLlmDataDraft(commaDraft, '', []);
    assert.ok(rangeChk.warnings.some(x => x.code === 'COLLAPSED_RANGE_VALUE'), 'collapsed numeric range on multi-row protocol must emit COLLAPSED_RANGE_VALUE');

    // 9d. Auto-agentic threshold helper (small -> One-Shot, large/complex -> auto-Agentic with reasons)
    const smallRes = w.Elab2ArcAgent.shouldAutoUseAgentic('Grow E. coli at 37 °C for 16 h.');
    assert.equal(smallRes.recommended, false, 'small simple protocol must stay on One-Shot');
    const largeRes = w.Elab2ArcAgent.shouldAutoUseAgentic('A'.repeat(8500));
    assert.equal(largeRes.recommended, true, 'protocol >= 8000 chars must auto-enable Agentic Mode');
    assert.ok(largeRes.summary.includes('8k'), 'reason summary must state threshold');
    const linkedRes = w.Elab2ArcAgent.shouldAutoUseAgentic('See upstream /experiments.php?mode=view&id=42 for media prep.');
    assert.equal(linkedRes.recommended, true, 'protocol with linked ELN entry must auto-enable Agentic Mode');
    const datedRes = w.Elab2ArcAgent.shouldAutoUseAgentic('## 2025-12-01\nRun 1\n## 2025-12-08\nRun 2\n## 2025-12-15\nRun 3');
    assert.equal(datedRes.recommended, true, 'protocol with >=3 dated runs must auto-enable Agentic Mode');

    // 9f. Zero-loss maxTurns exhaustion fallback returns cached lastValidDraft / lastDraft with completedFromCachedDraft=true
    let exhaustTurn = 0;
    const exhaustLlm = {
      getSelectedProvider: () => 'dataplan',
      getSelectedModel: () => 'glm-5.3',
      async chatCompletion() {
        exhaustTurn++;
        if (exhaustTurn === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'ex1',
              name: 'isa_validate_draft',
              arguments: {
                samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
                protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
              }
            }]
          };
        }
        return { content: '', toolCalls: [{ id: `ex${exhaustTurn}`, name: 'ontology_search', arguments: { query: `term_${exhaustTurn}` } }] };
      }
    };
    const exhaustRes = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow S1 at 37 °C.',
      maxTurns: 2,
      llmImpl: exhaustLlm,
      fetchImpl: mockSwateNorm
    });
    assert.equal(exhaustRes.report.completedFromCachedDraft, true, 'maxTurns exhaustion with cached draft must set completedFromCachedDraft');
    assert.equal(exhaustRes.report.partialReason, 'max_turns_reached');
    assert.equal(exhaustRes.llmData.protocols[0].name, 'Growth', 'cached draft must be returned so no work is lost');
  }

  // 10. Prompt v8 / mixed-unit prompt parity + mergeChunkResults preservation of factors & assayMetadata
  {
    const w = loadAgentWindow({ llmApiProvider: 'dataplan' });
    const merged = w.Elab2ArcLLM.mergeChunkResults([
      {
        samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }],
        protocols: [{
          name: 'Treatment',
          inputs: ['S1'],
          outputs: ['S1_t'],
          parameters: [{ name: 'Temp', value: '37', unit: '°C' }],
          factors: [{ name: 'Dose', value: ['15 mg/mL', '10%'], unit: '' }],
          dataFiles: ['plate1.csv']
        }],
        assayMetadata: {
          measurementType: { name: 'cell viability' },
          technologyType: { name: 'plate spotting assay' }
        }
      },
      {
        samples: [],
        protocols: [{
          name: 'Treatment',
          inputs: ['S2'],
          outputs: ['S2_t'],
          parameters: [{ name: 'Duration', value: '30', unit: 'min' }],
          factors: [{ name: 'Strain', value: 'WT', unit: '' }],
          dataFiles: ['plate2.csv']
        }]
      }
    ]);
    assert.equal(merged.protocols[0].factors.length, 2, 'mergeChunkResults must merge and preserve protocol factors');
    assert.deepEqual(Array.from(merged.protocols[0].dataFiles), ['plate1.csv', 'plate2.csv'], 'mergeChunkResults must preserve dataFiles');
    assert.equal(merged.assayMetadata.measurementType.name, 'cell viability', 'mergeChunkResults must preserve assayMetadata.measurementType');
    assert.equal(merged.assayMetadata.technologyType.name, 'plate spotting assay', 'mergeChunkResults must preserve assayMetadata.technologyType');

    // Verify both Agent and Hybrid-Fast system prompts include the explicit mixed-unit rule & organism guard
    const agentSrc = fs.readFileSync(path.join(APP_JS, 'modules', 'arc-agent-20261202.js'), 'utf8');
    const hybridBlockMatch = agentSrc.match(/const HYBRID_FAST_SYSTEM_PROMPT = \[([\s\S]*?)\]\.join\('\\n'\);/);
    assert.ok(hybridBlockMatch && hybridBlockMatch[1].includes('mixed/heterogeneous units'), 'HYBRID_FAST_SYSTEM_PROMPT must include explicit mixed-unit rule');
    let capturedAgentSystem = '';
    const promptProbeLlm = {
      getSelectedProvider: () => 'dataplan',
      getSelectedModel: () => 'glm-5.3',
      async chatCompletion({ messages }) {
        capturedAgentSystem = String(messages?.[0]?.content || '');
        return {
          content: '',
          toolCalls: [{
            id: 'sub1',
            name: 'submit_extraction',
            arguments: {
              samples: [{ name: 'S1', organism: '', characteristics: [] }],
              protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
            }
          }]
        };
      }
    };
    await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow sample at 37 °C.',
      maxTurns: 2,
      forceToolLoop: true,
      llmImpl: promptProbeLlm
    });
    assert.ok(capturedAgentSystem.includes('mixed/heterogeneous units'), 'buildAgentSystemPrompt must include explicit mixed-unit rule');
    assert.ok(capturedAgentSystem.includes('NEVER invent or assume an organism'), 'buildAgentSystemPrompt must include unstated-organism guard');
  }

  // 11. Recorded prompt provenance for hybrid_fast (Turn 1 + Turn 2 repair) and agentic tool loop (with secret scrubbing)
  {
    const w = loadAgentWindow({ llmApiProvider: 'dataplan' });
    const mockNoOntologyFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => []
    });
    const fakeSecret = 'sk-supersecret-prompt-token-999';
    let hybridTurn = 0;
    const hybridMockLlm = {
      getSelectedProvider: () => 'dataplan',
      getSelectedModel: () => 'MiniMax-M3.1-Flash',
      stripThinkingBlocks: (s) => s,
      async chatCompletion({ messages }) {
        hybridTurn++;
        if (hybridTurn === 1) {
          // Return draft with inputs/outputs length mismatch so Turn 2 surgical repair fires
          return {
            content: JSON.stringify({
              samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }, { name: 'S2', organism: 'E. coli', characteristics: [] }],
              protocols: [{
                name: 'Growth',
                inputs: ['S1', 'S2'],
                outputs: ['S1_out'],
                parameters: [{ name: 'Temp', value: '37', unit: '°C' }]
              }]
            }),
            finishReason: 'stop',
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
          };
        }
        return {
          content: JSON.stringify({
            patchProtocols: [{ index: 0, outputs: ['S1_grown', 'S2_grown'] }]
          }),
          finishReason: 'stop',
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 }
        };
      }
    };
    const hybridRes = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow E. coli S1 at 37 °C for 2 hours.',
      metadata: { assayId: 'Hybrid_Prov_Test' },
      refinementInstruction: `Check temperature and keep ${fakeSecret} private`,
      extraSecrets: [fakeSecret],
      llmImpl: hybridMockLlm,
      fetchImpl: mockNoOntologyFetch
    });
    assert.equal(hybridRes.report.mode, 'hybrid_fast');
    assert.ok(hybridRes.report.prompt, 'hybrid_fast must attach report.prompt');
    assert.equal(hybridRes.report.prompt.source, 'hybrid_fast');
    assert.ok(hybridRes.report.prompt.systemPrompt.includes("You are elab2ARC's ISA-Tab scientific extractor"), 'hybrid_fast prompt must contain HYBRID_FAST_SYSTEM_PROMPT');
    assert.ok((hybridRes.report.prompt.repairPrompt || '').includes('Fix ONLY the issues below'), 'hybrid_fast prompt must capture Turn 2 surgical repair prompt when triggered');
    assert.ok(hybridRes.report.prompt.full.includes('=== System Prompt ===') && hybridRes.report.prompt.full.includes('=== Turn 2 Surgical Repair Prompt ==='));
    assert.equal(hybridRes.report.prompt.full.includes(fakeSecret), false, 'report.prompt must scrub secrets');

    const agentMockLlm = {
      getSelectedProvider: () => 'dataplan',
      getSelectedModel: () => 'glm-5.3',
      async chatCompletion() {
        return {
          content: '',
          toolCalls: [{
            id: 'sub1',
            name: 'submit_extraction',
            arguments: {
              samples: [{ name: 'S1', organism: '', characteristics: [] }],
              protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
            }
          }]
        };
      }
    };
    const agentRes = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow sample at 37 °C.',
      metadata: { assayId: 'Agentic_Prov_Test' },
      forceToolLoop: true,
      maxTurns: 2,
      llmImpl: agentMockLlm,
      fetchImpl: mockNoOntologyFetch
    });
    assert.equal(agentRes.report.mode, 'agentic');
    assert.ok(agentRes.report.prompt, 'agentic loop must attach report.prompt');
    assert.equal(agentRes.report.prompt.source, 'agentic');
    assert.ok(agentRes.report.prompt.systemPrompt.includes("ISA-Tab extraction agent"), 'agentic prompt must contain buildAgentSystemPrompt');
    assert.ok(Array.isArray(agentRes.report.prompt.tools) && agentRes.report.prompt.tools.includes('isa_validate_draft'), 'agentic prompt must list active tools');
    assert.ok(agentRes.report.prompt.full.includes('=== Available Tools ==='));
  }

  // 12. Editable HYBRID_FAST_SYSTEM_PROMPT & Agentic system prompt persistence and runtime wiring
  {
    const w = loadAgentWindow({ llmApiProvider: 'dataplan' });
    const mockNoOntologyFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => []
    });
    const customHybridPrompt = 'CUSTOM HYBRID PROMPT OVERRIDE FOR BENCHMARK TEST';
    const customAgentPrompt = 'CUSTOM AGENTIC PROMPT OVERRIDE FOR TOOL LOOP TEST';
    try {
      const defHybrid = w.Elab2ArcAgent.DEFAULT_HYBRID_FAST_SYSTEM_PROMPT;
      const defAgentTrue = w.Elab2ArcAgent.getDefaultAgentSystemPrompt(true);
      const defAgentFalse = w.Elab2ArcAgent.getDefaultAgentSystemPrompt(false);
      assert.ok(defHybrid.includes("You are elab2ARC's ISA-Tab scientific extractor"));
      assert.ok(defAgentTrue.includes('eln_get_linked_entry') && !defAgentFalse.includes('eln_get_linked_entry'));

      // Saving built-in defaults should not pollute localStorage
      const noopSave = w.Elab2ArcAgent.saveCustomAgentPrompts({
        hybridFastSystemPrompt: defHybrid,
        agentSystemPrompt: defAgentTrue
      });
      assert.equal(noopSave.hasCustomHybridFast, false);
      assert.equal(noopSave.hasCustomAgentic, false);
      assert.equal(w.localStorage.getItem(w.Elab2ArcAgent.CUSTOM_AGENT_PROMPTS_STORAGE_KEY), null);

      // Persist custom overrides
      const customSave = w.Elab2ArcAgent.saveCustomAgentPrompts({
        hybridFastSystemPrompt: customHybridPrompt,
        agentSystemPrompt: customAgentPrompt
      });
      assert.equal(customSave.hasCustomHybridFast, true);
      assert.equal(customSave.hasCustomAgentic, true);
      assert.ok(w.localStorage.getItem(w.Elab2ArcAgent.CUSTOM_AGENT_PROMPTS_STORAGE_KEY));

      // Verify hybrid_fast uses custom HYBRID_FAST_SYSTEM_PROMPT
      let capturedHybridSystem = '';
      const hybridRes = await w.Elab2ArcAgent.runExtractionAgent({
        protocolText: 'Grow E. coli S1 at 37 °C for 2 hours.',
        metadata: { assayId: 'Custom_Hybrid_Test' },
        llmImpl: {
          getSelectedProvider: () => 'dataplan',
          getSelectedModel: () => 'MiniMax-M3.1-Flash',
          stripThinkingBlocks: (s) => s,
          async chatCompletion({ messages }) {
            capturedHybridSystem = messages[0].content;
            return {
              content: JSON.stringify({
                samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
                protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
              }),
              finishReason: 'stop',
              usage: { prompt_tokens: 50, completion_tokens: 40, total_tokens: 90 }
            };
          }
        },
        fetchImpl: mockNoOntologyFetch
      });
      assert.equal(capturedHybridSystem, customHybridPrompt);
      assert.equal(hybridRes.report.prompt.source, 'hybrid_fast_custom');
      assert.equal(hybridRes.report.prompt.systemPrompt, customHybridPrompt);

      // Verify agentic tool loop uses custom agentic system prompt
      let capturedAgentSystem = '';
      const agentRes = await w.Elab2ArcAgent.runExtractionAgent({
        protocolText: 'Grow E. coli S1 at 37 °C for 2 hours.',
        metadata: { assayId: 'Custom_Agentic_Test' },
        forceToolLoop: true,
        maxTurns: 2,
        llmImpl: {
          getSelectedProvider: () => 'dataplan',
          getSelectedModel: () => 'glm-5.3',
          async chatCompletion({ messages }) {
            capturedAgentSystem = messages[0].content;
            return {
              content: '',
              toolCalls: [{
                id: 'sub1',
                name: 'submit_extraction',
                arguments: {
                  samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
                  protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
                }
              }]
            };
          }
        },
        fetchImpl: mockNoOntologyFetch
      });
      assert.equal(capturedAgentSystem, customAgentPrompt);
      assert.equal(agentRes.report.prompt.source, 'agentic_custom');
      assert.equal(agentRes.report.prompt.systemPrompt, customAgentPrompt);

      // Reset clears storage and restores default source labels
      w.Elab2ArcAgent.resetCustomAgentPrompts();
      assert.equal(w.localStorage.getItem(w.Elab2ArcAgent.CUSTOM_AGENT_PROMPTS_STORAGE_KEY), null);

      const revertedHybridRes = await w.Elab2ArcAgent.runExtractionAgent({
        protocolText: 'Grow E. coli S1 at 37 °C for 2 hours.',
        llmImpl: {
          getSelectedProvider: () => 'dataplan',
          getSelectedModel: () => 'MiniMax-M3.1-Flash',
          stripThinkingBlocks: (s) => s,
          async chatCompletion() {
            return {
              content: JSON.stringify({
                samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
                protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
              }),
              finishReason: 'stop'
            };
          }
        },
        fetchImpl: mockNoOntologyFetch
      });
      assert.equal(revertedHybridRes.report.prompt.source, 'hybrid_fast');
      assert.equal(revertedHybridRes.report.prompt.systemPrompt, defHybrid);

      const revertedAgentRes = await w.Elab2ArcAgent.runExtractionAgent({
        protocolText: 'Grow E. coli S1 at 37 °C for 2 hours.',
        forceToolLoop: true,
        maxTurns: 2,
        llmImpl: {
          getSelectedProvider: () => 'dataplan',
          getSelectedModel: () => 'glm-5.3',
          async chatCompletion() {
            return {
              content: '',
              toolCalls: [{
                id: 'sub2',
                name: 'submit_extraction',
                arguments: {
                  samples: [{ name: 'S1', organism: 'Escherichia coli', characteristics: [] }],
                  protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Temperature', value: '37', unit: '°C' }] }]
                }
              }]
            };
          }
        },
        fetchImpl: mockNoOntologyFetch
      });
      assert.equal(revertedAgentRes.report.prompt.source, 'agentic');
      assert.ok(revertedAgentRes.report.prompt.systemPrompt.includes('ISA-Tab extraction agent'));

      // M1: custom Thorough prompt with hasLinkedLookup=false replaces default T1 linked-lookup line
      // and adds a skip note when custom prose explicitly names eln_get_linked_entry
      w.Elab2ArcAgent.saveCustomAgentPrompts({
        hybridFastSystemPrompt: '   ',
        agentSystemPrompt: defAgentTrue + '\nCustom extra rule.'
      });
      assert.equal(w.Elab2ArcAgent.loadCustomAgentPrompts().hybridFastSystemPrompt, null, 'whitespace-only clears hybrid override');
      const noLinkedFromDefault = w.Elab2ArcAgent.getEffectiveAgentSystemPrompt(false);
      assert.equal(noLinkedFromDefault.isCustom, true);
      assert.ok(!noLinkedFromDefault.prompt.includes('eln_get_linked_entry'), 'default T1 linked-lookup line must be replaced when hasLinkedLookup=false');
      assert.ok(noLinkedFromDefault.prompt.includes('Custom extra rule.'));

      const customMentioningTool = w.Elab2ArcAgent.getEffectiveAgentSystemPrompt(false, {
        agentSystemPrompt: 'Please call eln_get_linked_entry if helpful.'
      });
      assert.ok(customMentioningTool.prompt.includes('unavailable for this entry (no linked IDs); skip it.'));

      // Explicit opts override stored values (including explicit built-in defaults)
      assert.equal(
        w.Elab2ArcAgent.getEffectiveHybridFastSystemPrompt({ hybridFastSystemPrompt: 'OPTS HYBRID OVERRIDE' }).prompt,
        'OPTS HYBRID OVERRIDE'
      );
      w.Elab2ArcAgent.saveCustomAgentPrompts({
        hybridFastSystemPrompt: 'STORED HYBRID CUSTOM',
        agentSystemPrompt: 'STORED AGENTIC CUSTOM'
      });
      const explicitDefaultHybrid = w.Elab2ArcAgent.getEffectiveHybridFastSystemPrompt({
        hybridFastSystemPrompt: defHybrid
      });
      assert.equal(explicitDefaultHybrid.prompt, defHybrid);
      assert.equal(explicitDefaultHybrid.isCustom, false);
      const explicitDefaultAgent = w.Elab2ArcAgent.getEffectiveAgentSystemPrompt(false, {
        agentSystemPrompt: defAgentTrue
      });
      assert.equal(explicitDefaultAgent.prompt, w.Elab2ArcAgent.getDefaultAgentSystemPrompt(false));
      assert.equal(explicitDefaultAgent.isCustom, false);

      // Storage write/remove errors are surfaced via persisted=false and error
      const quotaErr = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
      const failingStore = {
        getItem: () => null,
        setItem: () => { throw quotaErr; },
        removeItem: () => { throw quotaErr; }
      };
      const failedSave = w.Elab2ArcAgent.saveCustomAgentPrompts({ hybridFastSystemPrompt: 'CUSTOM' }, failingStore);
      assert.equal(failedSave.persisted, false);
      assert.equal(failedSave.error, quotaErr);
      const failedReset = w.Elab2ArcAgent.resetCustomAgentPrompts(failingStore);
      assert.equal(failedReset.persisted, false);
      assert.equal(failedReset.error, quotaErr);

      // Malformed / non-object JSON in customAgentSystemPrompts falls back cleanly
      w.localStorage.setItem(w.Elab2ArcAgent.CUSTOM_AGENT_PROMPTS_STORAGE_KEY, '{bad json');
      const malformedParsed = w.Elab2ArcAgent.loadCustomAgentPrompts();
      assert.equal(malformedParsed.hybridFastSystemPrompt, null);
      assert.equal(malformedParsed.agentSystemPrompt, null);
      w.localStorage.setItem(w.Elab2ArcAgent.CUSTOM_AGENT_PROMPTS_STORAGE_KEY, '42');
      const nonObjParsed = w.Elab2ArcAgent.loadCustomAgentPrompts();
      assert.equal(nonObjParsed.hybridFastSystemPrompt, null);
      assert.equal(nonObjParsed.agentSystemPrompt, null);

      // Whitespace-only save of both clears storage key
      w.Elab2ArcAgent.saveCustomAgentPrompts({ hybridFastSystemPrompt: ' \n ', agentSystemPrompt: '\t' });
      assert.equal(w.localStorage.getItem(w.Elab2ArcAgent.CUSTOM_AGENT_PROMPTS_STORAGE_KEY), null);
    } finally {
      w.localStorage.clear();
    }
  }

  console.log('arc-agent: 12/12 test groups passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
