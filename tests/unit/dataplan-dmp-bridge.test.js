// Unit tests for js/modules/dataplan-dmp-bridge.js (DMP memfs storage, PII-safe
// ArcIsaProfile extraction, non-destructive merge, DataPLAN MCP 2026-07-28 CORS
// client, secret-scrubbed Elab2ArcMCP facade, and W3C WebMCP registration).
const assert = require('assert');
const _bridgeMod = require('../../js/modules/dataplan-dmp-bridge.js');
const Bridge = _bridgeMod && typeof _bridgeMod.buildArcIsaProfileFromMemfs === 'function'
  ? _bridgeMod
  : globalThis.Elab2ArcDmpBridge;

const _agentMod = require('../../js/modules/arc-agent-20261202.js');
const Agent = _agentMod && typeof _agentMod.runExtractionAgent === 'function'
  ? _agentMod
  : globalThis.Elab2ArcAgent;

// Tiny in-memory fs mock matching memfs API used by elab2ARC
function createMockMemfs(initialFiles = {}) {
  const files = new Map();
  const dirs = new Set(['.', '/']);

  function norm(p) {
    return String(p || '').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  }
  function addParents(p) {
    const parts = norm(p).split('/').filter(Boolean);
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      dirs.add(cur);
    }
  }
  for (const [k, v] of Object.entries(initialFiles)) {
    const nk = norm(k);
    addParents(nk);
    files.set(nk, v);
  }

  return {
    existsSync(p) {
      const np = norm(p);
      return files.has(np) || dirs.has(np);
    },
    mkdirSync(p) {
      const np = norm(p);
      addParents(np + '/x');
      dirs.add(np);
    },
    readFileSync(p, enc) {
      const np = norm(p);
      if (!files.has(np)) throw new Error(`ENOENT: ${p}`);
      const val = files.get(np);
      if (enc === 'utf8') return typeof val === 'string' ? val : Buffer.from(val).toString('utf8');
      return val;
    },
    writeFileSync(p, content) {
      const np = norm(p);
      addParents(np);
      files.set(np, content);
    },
    readdirSync(p) {
      const np = norm(p);
      const prefix = np ? np + '/' : '';
      const out = new Set();
      for (const k of files.keys()) {
        if (k.startsWith(prefix)) {
          const rest = k.slice(prefix.length);
          if (rest) out.add(rest.split('/')[0]);
        }
      }
      for (const d of dirs) {
        if (d.startsWith(prefix) && d !== np) {
          const rest = d.slice(prefix.length);
          if (rest) out.add(rest.split('/')[0]);
        }
      }
      return Array.from(out).sort();
    },
    statSync(p) {
      const np = norm(p);
      const isDir = dirs.has(np) && !files.has(np);
      return { isDirectory: () => isDir };
    }
  };
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('validateMcpUrl enforces https (or localhost http) and rejects credentials', () => {
  assert.strictEqual(Bridge.validateMcpUrl('https://mcp.dataplan.top/mcp'), 'https://mcp.dataplan.top/mcp');
  assert.strictEqual(Bridge.validateMcpUrl('http://127.0.0.1:19002/mcp'), 'http://127.0.0.1:19002/mcp');
  assert.throws(() => Bridge.validateMcpUrl('http://evil.example.org/mcp'), /https/);
  assert.throws(() => Bridge.validateMcpUrl('https://user:pass@mcp.dataplan.top/mcp'), /credentials/);
});

test('readArcDmpFromMemfs & writeArcDmpToMemfs round-trip resources/dmp/ and extract MI guidance', () => {
  const fsMock = createMockMemfs({ 'myarc/isa.investigation.xlsx': 'stub' });
  const empty = Bridge.readArcDmpFromMemfs({ fsImpl: fsMock, repoRoot: './myarc' });
  assert.strictEqual(empty.found, false);

  const dataplan = {
    replace: {
      $_PROJECTNAME: 'Wheat Drought Multi-Omics',
      $_STUDYOBJECT: 'Triticum aestivum under water deficit'
    },
    checkbox: {
      checkbox_1: { checked: ['check_dataplant'], unchecked: [] },
      checkbox_2: { checked: ['check_rnaseq', 'check_phenotypic'], unchecked: [] },
      checkbox_3: { checked: ['check_miappe', 'check_minseqe'], unchecked: [] }
    }
  };
  const writeRes = Bridge.writeArcDmpToMemfs({
    fsImpl: fsMock,
    repoRoot: './myarc',
    dataplan,
    madmp: { dmp: { title: 'Test maDMP' } },
    renderedMarkdown: '# Data Management Plan\nWheat Drought'
  });
  assert.deepStrictEqual(writeRes.written, [
    'resources/dmp/dataplan.json',
    'resources/dmp/madmp.json',
    'resources/dmp/dmp-report.md'
  ]);

  const readRes = Bridge.readArcDmpFromMemfs({ fsImpl: fsMock, repoRoot: './myarc' });
  assert.strictEqual(readRes.found, true);
  assert.strictEqual(readRes.path, 'resources/dmp/dataplan.json');
  assert.strictEqual(readRes.madmp.dmp.title, 'Test maDMP');
  assert.ok(readRes.guidance.activeStandards.includes('check_miappe'));
  assert.ok(readRes.guidance.activeStandards.includes('check_minseqe'));
  assert.ok(readRes.guidance.preferredOntologies.includes('NCBITaxon'));
  assert.ok(readRes.guidance.promptBlock.includes('MIAPPE v1.1'));
  assert.ok(readRes.guidance.promptBlock.length <= 750);
});

test('buildArcIsaProfileFromMemfs extracts 3-layer ISA workbooks, ARCtrl Unit headers, and scrubs secrets', async () => {
  const fsMock = createMockMemfs({
    'wheat_arc/isa.investigation.xlsx': 'inv-bytes',
    'wheat_arc/LICENSE': 'CC-BY-4.0',
    'wheat_arc/.arc/validation_packages.yml': 'packages: []',
    'wheat_arc/studies/Wheat/isa.study.xlsx': 'study-bytes',
    'wheat_arc/assays/RNA_seq/isa.assay.xlsx': 'assay-bytes',
    'wheat_arc/assays/RNA_seq/dataset/sample1.fastq': 'seq',
    'wheat_arc/workflows/rnaseq/main.nf': 'nf'
  });

  const mockWorkbooks = {
    'isa.investigation.xlsx': [
      {
        name: 'isa_investigation',
        rows: [
          ['ONTOLOGY SOURCE REFERENCE'],
          ['Term Source Name', 'NCBITAXON', 'OBI', 'UO'],
          ['INVESTIGATION'],
          ['Investigation Title', 'Wheat Drought Study'],
          ['Investigation Description', 'RNA-seq study with glpat-secret123456789'],
          ['Comment[DMP]', 'resources/dmp/dataplan.json'],
          ['INVESTIGATION CONTACTS'],
          ['Investigation Person First Name', 'Jane'],
          ['Investigation Person Last Name', 'Doe'],
          ['Investigation Person Email', 'jane@fz-juelich.de'],
          ['Investigation Person Comment[ORCID]', '0000-0001-2345-6789'],
          ['STUDY ASSAYS'],
          ['Study Assay Measurement Type', 'transcription profiling'],
          ['Study Assay Measurement Type Term Source REF', 'OBI'],
          ['Study Assay Measurement Type Term Accession Number', 'OBI:0000424'],
          ['Study Assay Technology Type', 'nucleotide sequencing'],
          ['Study Assay Technology Type Term Source REF', 'OBI'],
          ['Study Assay Technology Type Term Accession Number', 'OBI:0000626'],
          ['Study Assay File Name', 'assays/RNA_seq/isa.assay.xlsx']
        ]
      }
    ],
    'studies/Wheat/isa.study.xlsx': [
      {
        name: 'Study',
        rows: [
          ['Source Name', 'Characteristic [Organism]', 'Term Source REF (OBI:0100026)', 'Term Accession Number (OBI:0100026)'],
          ['Plant_1', 'Triticum aestivum', 'NCBITaxon', 'https://bioregistry.io/NCBITaxon:4565']
        ]
      }
    ],
    'assays/RNA_seq/isa.assay.xlsx': [
      {
        name: 'Sequencing',
        rows: [
          ['Input [Sample Name]', 'Parameter [Temperature]', 'Unit', 'Term Source REF (NCIT:C25206)', 'Term Accession Number (NCIT:C25206)', 'Protocol REF', 'Performer', 'Output [Data File]'],
          ['Plant_1', '22', 'degree Celsius', 'UO', 'UO:0000027', 'RNA_seq_protocol', 'Jane Doe', 'sample1.fastq']
        ]
      }
    ]
  };

  const profile = await Bridge.buildArcIsaProfileFromMemfs({
    fsImpl: fsMock,
    repoRoot: './wheat_arc',
    projectRef: 'group/wheat_arc',
    loadSheetsFn: async (_buf, rel) => mockWorkbooks[rel] || []
  });

  assert.strictEqual(profile.title, 'Wheat Drought Study');
  assert.ok(!profile.description.includes('glpat-secret123456789'), 'secret token must be scrubbed');
  assert.strictEqual(profile.has_isa_investigation, true);
  assert.strictEqual(profile.has_license, true);
  assert.strictEqual(profile.has_validation_packages, true);
  assert.deepStrictEqual(profile.declared_ontologies, ['NCBITaxon', 'OBI', 'UO']);
  assert.strictEqual(profile.contacts[0].email, 'jane@fz-juelich.de');
  assert.strictEqual(profile.contacts[0].orcid, '0000-0001-2345-6789');
  assert.strictEqual(profile.assays[0].measurement_type, 'transcription profiling');
  assert.strictEqual(profile.assays[0].has_performer, true);
  assert.strictEqual(profile.file_extensions.fastq, 1);

  // Verify ARCtrl `Parameter [Temperature] | Unit | Term Source REF (NCIT:C25206)` attributes header to "Temperature", not "Unit"
  const tempHdr = profile.terms.find(t => t.slot_kind === 'header' && t.tan === 'NCIT:C25206');
  assert.ok(tempHdr, 'expected NCIT:C25206 header slot');
  assert.strictEqual(tempHdr.label, 'Temperature');
  assert.strictEqual(tempHdr.column_header, 'Parameter [Temperature]');

  // Verify unit cell captured properly
  const unitCell = profile.terms.find(t => t.slot_kind === 'unit' && t.tan === 'UO:0000027');
  assert.ok(unitCell, 'expected UO:0000027 unit cell');
  assert.strictEqual(unitCell.label, 'degree Celsius');
});

test('mergeProfileIntoDataplan preserves user fields & checkbox_1 opt-outs while adding ARC flags', () => {
  const profile = {
    title: 'ARC Inferred Title',
    description: 'RNA-seq study',
    contacts: [{ name: 'Jane Doe', email: 'jane@fz-juelich.de', orcid: '0000-0001-2345-6789' }],
    studies: [{ identifier: 'Wheat', headers: [] }],
    assays: [{ identifier: 'RNA_seq', measurement_type: 'transcription profiling', technology_type: 'RNA-seq', headers: [] }],
    workflows: ['rnaseq'],
    file_extensions: { fastq: 12, csv: 4 }
  };
  const existing = {
    dmp: { template: 'dfg-dmp' },
    replace: {
      $_PROJECTNAME: 'Custom Funded Grant Title',
      $_GRANTID: 'DFG-12345',
      $_RAWDATA: '1.5 TB',
      $_EMAIL: '',
      'text-ethical-en': 'Custom ethics text'
    },
    checkbox: {
      checkbox_1: { checked: ['check_dataplant'], unchecked: ['check_nfdi'] },
      checkbox_2: { checked: [], unchecked: [] },
      checkbox_3: { checked: [], unchecked: [] },
      checkbox_4: { checked: [], unchecked: [] },
      checkbox_5: { checked: ['check_zenodo'], unchecked: [] }
    }
  };

  const { dataplan, merge_changes } = Bridge.mergeProfileIntoDataplan(profile, existing);
  assert.strictEqual(dataplan.dmp.template, 'dfg-dmp');
  assert.strictEqual(dataplan.replace.$_PROJECTNAME, 'Custom Funded Grant Title');
  assert.strictEqual(dataplan.replace.$_GRANTID, 'DFG-12345');
  assert.strictEqual(dataplan.replace.$_RAWDATA, '1.5 TB');
  assert.strictEqual(dataplan.replace['text-ethical-en'], 'Custom ethics text');
  assert.strictEqual(dataplan.replace.$_EMAIL, 'jane@fz-juelich.de');
  assert.strictEqual(dataplan.replace.$_CONTACTID, '0000-0001-2345-6789');
  assert.ok(!dataplan.checkbox.checkbox_1.checked.includes('check_nfdi'), 'checkbox_1 opt-out must be preserved');
  assert.ok(dataplan.checkbox.checkbox_2.checked.includes('check_rnaseq'));
  assert.ok(dataplan.checkbox.checkbox_3.checked.includes('check_minseqe'));
  assert.ok(dataplan.checkbox.checkbox_4.checked.includes('check_formatfastq'));
  assert.strictEqual(merge_changes.merged, true);
  assert.ok(merge_changes.added_flags.includes('check_minseqe'));
});

test('auditArcInMemfsAgainstDmp & syncDmpInMemfs send MCP 2026-07-28 requests and write memfs DMP', async () => {
  const fsMock = createMockMemfs({
    'myarc/isa.investigation.xlsx': 'inv',
    'myarc/LICENSE': 'MIT'
  });
  const calls = [];
  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, tool: body.params.name, args: body.params.arguments, proto: init.headers['MCP-Protocol-Version'] });
    const tool = body.params.name;
    let sc = {};
    if (tool === 'check_arc_against_dmp') {
      sc = { gate_status: 'pass', summary: { arc_fair_score_pct: 90, mi_compliance_pct: 100, terminology_grounding_pct: 100 }, mi_standards: [], terminology: { verified_count: 1, total_unique_terms: 1 } };
    } else if (tool === 'validate_and_convert_madmp') {
      sc = { madmp: { dmp: { title: 'Synced DMP' } }, validation: { valid: true, error_count: 0 } };
    } else if (tool === 'render_dmp') {
      sc = { template_id: 'dfg-dmp', content: '# DFG Data Management Plan' };
    } else if (tool === 'audit_dmp_completeness') {
      sc = { score_pct: 85, grade: 'B' };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: '2.0', id: body.id, result: { isError: false, structuredContent: sc } })
    };
  };

  const loadSheetsFn = async () => [{ name: 'isa_investigation', rows: [['INVESTIGATION'], ['Investigation Title', 'Sync Demo']] }];

  const auditRes = await Bridge.auditArcInMemfsAgainstDmp({
    fsImpl: fsMock,
    repoRoot: './myarc',
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    mode: 'fast',
    loadSheetsFn,
    fetchImpl: mockFetch
  });
  assert.strictEqual(auditRes.ok, true);
  assert.strictEqual(auditRes.report.gate_status, 'pass');
  assert.strictEqual(calls[0].tool, 'check_arc_against_dmp');
  assert.strictEqual(calls[0].proto, '2026-07-28');
  assert.strictEqual(calls[0].args.arc_isa_profile.title, 'Sync Demo');

  const syncRes = await Bridge.syncDmpInMemfs({
    fsImpl: fsMock,
    repoRoot: './myarc',
    templateId: 'dfg-dmp',
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    loadSheetsFn,
    fetchImpl: mockFetch
  });
  assert.strictEqual(syncRes.ok, true);
  assert.strictEqual(syncRes.madmp_validation.valid, true);
  assert.strictEqual(syncRes.fair_audit.grade, 'B');
  assert.ok(fsMock.existsSync('myarc/resources/dmp/dataplan.json'));
  assert.ok(fsMock.existsSync('myarc/resources/dmp/madmp.json'));
  assert.ok(fsMock.existsSync('myarc/resources/dmp/dmp-report.md'));
});

test('registerWebMcpTools registers all 10 tools on navigator.modelContext and scrubs secrets', async () => {
  const registered = [];
  const facade = Bridge.createBrowserMcpFacade();
  const ok = Bridge.registerWebMcpTools(facade, {
    modelContext: {
      registerTool(def) { registered.push(def); }
    }
  });
  assert.strictEqual(ok, true);
  assert.strictEqual(facade._webMcpRegistered, true);
  assert.strictEqual(registered.length, 10);
  const statusTool = registered.find(t => t.name === 'elab2arc_status');
  assert.ok(statusTool && statusTool.annotations.readOnlyHint === true);
  const out = await statusTool.execute({});
  const parsed = JSON.parse(out.content[0].text);
  assert.strictEqual(parsed.app, 'elab2arc');
  assert.strictEqual(parsed.webmcp_registered, true);

  // Also test provideContext fallback shape
  let provided = null;
  const facade2 = Bridge.createBrowserMcpFacade();
  assert.strictEqual(Bridge.registerWebMcpTools(facade2, {
    modelContext: { provideContext(ctx) { provided = ctx; } }
  }), true);
  assert.strictEqual(provided.tools.length, 10);
});

test('URL deep-link helpers handle UTF-8 #dmp base64url, localhost-only callback validation, and feedback POST', async () => {
  const dmp = {
    replace: { $_PROJECTNAME: 'Plant Stress — 200 μmol/m²/s', $_GRANTID: 'DFG-999' },
    checkbox: { checkbox_3: { checked: ['check_miappe'], unchecked: [] } }
  };
  const encoded = Bridge.encodeDmpHashPayload(dmp);
  const decoded = Bridge.decodeDmpHashPayload(`#elabftw&dmp=${encoded}`);
  assert.deepStrictEqual(decoded, dmp);

  // Localhost callback validation
  assert.strictEqual(Bridge.validateLocalCallbackUrl('http://127.0.0.1:54321/cb'), 'http://127.0.0.1:54321/cb');
  assert.strictEqual(Bridge.validateLocalCallbackUrl('http://localhost:8088/hook'), 'http://localhost:8088/hook');
  assert.strictEqual(Bridge.validateLocalCallbackUrl('https://evil.example.org/cb'), null);
  assert.strictEqual(Bridge.validateLocalCallbackUrl('http://127.0.0.1:80/cb'), null);
  assert.strictEqual(Bridge.validateLocalCallbackUrl('http://user:pass@127.0.0.1:54321/cb'), null);

  // Full directive parsing
  const dir = Bridge.parseLaunchDirectives(
    `https://nfdi4plants.org/elab2arc/?action=sync_dmp&templateId=dfg-dmp&auditMode=full&arcURL=https%3A%2F%2Fgit.nfdi4plants.org%2Fg%2Fa.git&callback=http%3A%2F%2F127.0.0.1%3A54321%2Fcb&nonce=n-42#elabftw&dmp=${encoded}`
  );
  assert.strictEqual(dir.action, 'syncDmp');
  assert.strictEqual(dir.templateId, 'dfg-dmp');
  assert.strictEqual(dir.auditMode, 'full');
  assert.strictEqual(dir.callbackUrl, 'http://127.0.0.1:54321/cb');
  assert.strictEqual(dir.callbackNonce, 'n-42');
  assert.deepStrictEqual(dir.preloadedDmp, dmp);
  assert.strictEqual(dir.cleanedHash, '#elabftw');

  // Localhost feedback POST scrubs secrets and rejects remote hosts
  let postedBody = null;
  const postOk = await Bridge.postLocalAgentFeedback({
    callbackUrl: 'http://127.0.0.1:54321/cb',
    nonce: 'n-42',
    eventType: 'sync_dmp',
    payload: { note: 'leaked glpat-secret123456789' },
    fetchImpl: async (_url, init) => {
      postedBody = JSON.parse(init.body);
      return { ok: true, status: 200 };
    }
  });
  assert.strictEqual(postOk.ok, true);
  assert.strictEqual(postedBody.nonce, 'n-42');
  assert.ok(!postedBody.result.note.includes('glpat-secret123456789'));

  const postBad = await Bridge.postLocalAgentFeedback({
    callbackUrl: 'https://remote.example.org/cb',
    payload: {}
  });
  assert.strictEqual(postBad.ok, false);
});

test('Elab2ArcMCP getAgentState and steerAgent interact with live steering controller', () => {
  const facade = Bridge.createBrowserMcpFacade();
  const queued = [];
  const interrupted = [];
  globalThis._elab2arcActiveSteering = {
    queue: (msg) => queued.push(msg),
    interrupt: (msg) => interrupted.push(msg)
  };
  try {
    Bridge.recordLiveAgentEvent({ type: 'run_start', assayId: 'A_RNA', title: 'RNA-seq', model: 'glm-5.3-flash', maxTurns: 6 });
    Bridge.recordLiveAgentEvent({ type: 'turn_start', turn: 2, maxTurns: 6 });
    Bridge.recordLiveAgentEvent({ type: 'tool_result', turn: 2, name: 'isa_validate_draft', ok: true, summary: 'valid' });

    const st = facade.getAgentState();
    assert.strictEqual(st.running, true);
    assert.strictEqual(st.can_steer, true);
    assert.strictEqual(st.turn, 2);
    assert.strictEqual(st.last_validation_ok, true);

    const qRes = facade.steerAgent({ instruction: 'Add MIAPPE Growth facility column', interrupt: false });
    assert.strictEqual(qRes.ok, true);
    assert.strictEqual(qRes.mode, 'queue');
    assert.deepStrictEqual(queued, ['Add MIAPPE Growth facility column']);

    const iRes = facade.steerAgent({ instruction: 'Use ENVO:00000073', interrupt: true });
    assert.strictEqual(iRes.ok, true);
    assert.strictEqual(iRes.mode, 'interrupt');
    assert.deepStrictEqual(interrupted, ['Use ENVO:00000073']);

    Bridge.recordLiveAgentEvent({ type: 'run_end', ok: true });
    assert.strictEqual(facade.getAgentState().running, false);
  } finally {
    globalThis._elab2arcActiveSteering = null;
  }
});

test('Elab2ArcAgent.runExtractionAgent injects dmpGuidance into prompt and sets report.dmpGuided', async () => {
  let capturedUserMsg = '';
  const fakeLlm = {
    getLLMConfig: () => ({ provider: 'mock', model: 'mock-model', endpoint: 'http://127.0.0.1:1234' }),
    chatCompletion: async ({ messages }) => {
      capturedUserMsg = messages.find(m => m.role === 'user')?.content || '';
      return {
        toolCalls: [{
          id: 'c1',
          name: 'submit_extraction',
          arguments: {
            samples: [{ name: 'Plant_1', organism: 'Arabidopsis thaliana' }],
            protocols: [{ name: 'Growth', inputs: ['Plant_1'], outputs: ['Leaf_1'], parameters: [] }]
          }
        }]
      };
    }
  };
  const res = await Agent.runExtractionAgent({
    protocolText: 'Grow Arabidopsis thaliana Col-0 in greenhouse at 22 C.',
    metadata: { assayId: 'A1' },
    dmpGuidance: { promptBlock: 'Active DMP Minimal Information Standards: MIAPPE v1.1 (Plant Phenotyping)' },
    llmImpl: fakeLlm
  });
  assert.strictEqual(res.report.dmpGuided, true);
  assert.ok(capturedUserMsg.includes('MIAPPE v1.1 (Plant Phenotyping)'));
});

test('normalizeAccession decodes ARCtrl 3.x double-percent-encoded EBI OLS4 URLs and bioregistry IRIs', () => {
  assert.strictEqual(
    Bridge.normalizeAccession('https://www.ebi.ac.uk/ols4/ontologies/po/classes/http%253A%252F%252Fpurl.obolibrary.org%252Fobo%252FPO_0025034', 'PO'),
    'PO:0025034'
  );
  assert.strictEqual(
    Bridge.normalizeAccession('https://www.ebi.ac.uk/ols4/ontologies/ms/classes/http%253A%252F%252Fpurl.obolibrary.org%252Fobo%252FMS_1000031', 'MS'),
    'MS:1000031'
  );
  assert.strictEqual(Bridge.normalizeAccession('https://bioregistry.io/UO:0000027', 'UO'), 'UO:0000027');
  assert.strictEqual(Bridge.normalizeAccession('EFO:EFO:0008634', 'EFO'), 'EFO:0008634');
  assert.strictEqual(Bridge.normalizeAccession('NCBITAXON:3702', 'NCBITaxon'), 'NCBITaxon:3702');
});

test('Elab2ArcISA.createSampleTable keeps header category accessions separate from cell value accessions and avoids duplicate Organism columns', () => {
  const arctrl = require('../../js/node_modules/@nfdi4plants/arctrl');
  const prevWindow = globalThis.window;
  globalThis.window = globalThis;
  const prevArctrl = globalThis.arctrl;
  globalThis.arctrl = arctrl;
  try {
    require('../../js/modules/isa-generation-20260422-1145.js');
    const tbl = globalThis.Elab2ArcISA.createSampleTable([
      {
        name: 'Wheat_1',
        organism: 'Triticum aestivum',
        characteristics: [
          { category: 'Organism', value: 'Triticum aestivum', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:4565' },
          { category: 'Organism part', value: 'leaf', termSource: 'PO', termAccession: 'PO:0025034' },
          { category: 'Growth facility', value: 'greenhouse', termSource: 'AGRO', termAccession: 'AGRO:00000363' }
        ]
      }
    ]);
    const assay = arctrl.ArcAssay.init('sample_test');
    assay.Tables = [tbl];
    const wb = arctrl.XlsxController.Assay.toFsWorkbook(assay);
    const sheet = wb.GetWorksheets().find(w => w.Name === 'samples');
    sheet.RescanRows();
    const rows = Array.from(sheet.Rows).map(r => Array.from(r.Cells).map(c => c.Value));
    const headerRow = rows[0];
    const valueRow = rows[1];

    // Exactly ONE Characteristic [Organism] column (no ungrounded duplicate)
    assert.strictEqual(headerRow.filter(h => h === 'Characteristic [Organism]').length, 1);
    // Header gets category accession (OBI:0100026 / NCIT:C103199), NEVER cell value accession (NCBITaxon:4565 / PO:0025034 / AGRO:00000363)
    assert.ok(headerRow.includes('Term Source REF (OBI:0100026)'), `missing OBI:0100026 header in ${JSON.stringify(headerRow)}`);
    assert.ok(headerRow.includes('Term Source REF (NCIT:C103199)'), `missing NCIT:C103199 header in ${JSON.stringify(headerRow)}`);
    assert.ok(!headerRow.some(h => String(h).includes('NCBITaxon:4565')), 'header must not carry cell value accession NCBITaxon:4565');
    assert.ok(!headerRow.some(h => String(h).includes('PO:0025034')), 'header must not carry cell value accession PO:0025034');
    assert.ok(!headerRow.some(h => String(h).includes('AGRO:00000363')), 'header must not carry cell value accession AGRO:00000363');
    // Cell values still preserve their grounded value accessions
    assert.ok(valueRow.some(v => String(v).includes('NCBITaxon_4565') || String(v).includes('NCBITaxon:4565')));
    assert.ok(valueRow.some(v => String(v).includes('PO_0025034') || String(v).includes('PO:0025034')));
    assert.ok(valueRow.some(v => String(v).includes('AGRO_00000363') || String(v).includes('AGRO:00000363')));
  } finally {
    globalThis.arctrl = prevArctrl;
    globalThis.window = prevWindow;
  }
});

test('dataplan-dmp-bridge handles network/CORS failures, timeouts, malformed JSON, SSE responses, and invalid URLs without unhandled rejections', async () => {
  const fsMock = createMockMemfs({
    'myarc/isa.investigation.xlsx': 'inv'
  });
  const loadSheetsFn = async () => [{ name: 'isa_investigation', rows: [['INVESTIGATION'], ['Investigation Title', 'Resilience Demo']] }];

  // 1. Network / CORS failure
  const netFail = await Bridge.auditArcInMemfsAgainstDmp({
    fsImpl: fsMock,
    repoRoot: './myarc',
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    loadSheetsFn,
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
  });
  assert.strictEqual(netFail.ok, false);
  assert.strictEqual(netFail.error_code, 'MCP_NETWORK_ERROR');
  assert.ok(/network\/CORS/i.test(netFail.error));
  assert.strictEqual(netFail.local_profile_summary.title, 'Resilience Demo');

  // 2. Timeout via AbortController
  const timeoutRes = await Bridge.auditArcInMemfsAgainstDmp({
    fsImpl: fsMock,
    repoRoot: './myarc',
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    timeoutMs: 25,
    loadSheetsFn,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })
  });
  assert.strictEqual(timeoutRes.ok, false);
  assert.strictEqual(timeoutRes.error_code, 'MCP_TIMEOUT');
  assert.ok(/timed out/i.test(timeoutRes.error));

  // 3. Malformed JSON (e.g. HTML 502 page returned with HTTP 200)
  const badJsonRes = await Bridge.auditArcInMemfsAgainstDmp({
    fsImpl: fsMock,
    repoRoot: './myarc',
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    loadSheetsFn,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      text: async () => '<html><body>502 Bad Gateway</body></html>'
    })
  });
  assert.strictEqual(badJsonRes.ok, false);
  assert.ok(/malformed JSON/i.test(badJsonRes.error));

  // 4. Null JSON-RPC body
  const nullRpcRes = await Bridge.auditArcInMemfsAgainstDmp({
    fsImpl: fsMock,
    repoRoot: './myarc',
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    loadSheetsFn,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => 'null'
    })
  });
  assert.strictEqual(nullRpcRes.ok, false);
  assert.ok(/invalid JSON-RPC/i.test(nullRpcRes.error));

  // 5. Invalid MCP URL inside auditArcInMemfsAgainstDmp must resolve to { ok: false } instead of rejecting inside catch
  const badUrlRes = await Bridge.auditArcInMemfsAgainstDmp({
    fsImpl: fsMock,
    repoRoot: './myarc',
    mcpUrl: 'http://insecure.example.org/mcp',
    loadSheetsFn
  });
  assert.strictEqual(badUrlRes.ok, false);
  assert.ok(/https/i.test(badUrlRes.error));

  // 6. Missing fsImpl / repoRoot inside auditArcInMemfsAgainstDmp returns { ok: false } cleanly
  const noFsRes = await Bridge.auditArcInMemfsAgainstDmp({ fsImpl: null, repoRoot: '' });
  assert.strictEqual(noFsRes.ok, false);
  assert.ok(/memfs and repoRoot/i.test(noFsRes.error));

  // 7. Valid SSE (text/event-stream) MCP response parses cleanly
  const sseRes = await Bridge.callDataplanMcpTool('check_arc_against_dmp', {}, {
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
      text: async () => 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"isError":false,"structuredContent":{"gate_status":"pass"}}}\n\n'
    })
  });
  assert.strictEqual(sseRes.gate_status, 'pass');

  // 8. syncDmpInMemfs degrades gracefully on MCP failure and still writes local dataplan.json
  const syncOffline = await Bridge.syncDmpInMemfs({
    fsImpl: fsMock,
    repoRoot: './myarc',
    mcpUrl: 'https://mcp.dataplan.top/mcp',
    loadSheetsFn,
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
  });
  assert.strictEqual(syncOffline.ok, true);
  assert.strictEqual(syncOffline.warnings.length, 3);
  assert.ok(fsMock.existsSync('myarc/resources/dmp/dataplan.json'));

  // 9. postLocalAgentFeedback handles timeout cleanly
  const fbTimeout = await Bridge.postLocalAgentFeedback({
    callbackUrl: 'http://127.0.0.1:54321/cb',
    timeoutMs: 20,
    payload: { test: true },
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })
  });
  assert.strictEqual(fbTimeout.ok, false);
  assert.ok(/timed out/i.test(fbTimeout.error));
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    await fn();
    console.log('ok  ', name);
    passed++;
  }
  console.log(`\n${passed}/${tests.length} passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
