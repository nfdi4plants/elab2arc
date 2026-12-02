// Unit tests for js/modules/edge-ocr-20261202.js, UO unit ontology grounding,
// Factor [...] column generation, and generalized LOW_PARAMETER_COVERAGE advisory.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'edge-ocr-20261202.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'arc-agent-20261202.js'), 'utf8'));
const EdgeOCR = globalThis.Elab2ArcEdgeOCR;
const ArcAgent = globalThis.Elab2ArcAgent;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('EdgeOCR classifies PDF and image files accurately', () => {
  assert.strictEqual(EdgeOCR.isPdfFilename('protocol.PDF'), true);
  assert.strictEqual(EdgeOCR.isImageFilename('handwritten_notes.jpg'), true);
  assert.strictEqual(EdgeOCR.isImageFilename('gel_screenshot.png'), true);
  assert.strictEqual(EdgeOCR.isOcrCandidate('data.csv'), false);
});

test('EdgeOCR extracts embedded text from PDF and falls back to OCR on scanned pages', async () => {
  const mockPdfJs = {
    getDocument() {
      return {
        promise: Promise.resolve({
          numPages: 2,
          async getPage(p) {
            if (p === 1) {
              return { getTextContent: async () => ({ items: [{ str: 'Incubate at 37 °C for 16 h at 200 rpm in LB medium.' }] }) };
            }
            return { getTextContent: async () => ({ items: [{ str: '' }] }) };
          }
        })
      };
    }
  };
  const res = await EdgeOCR.extractContextFromAttachments(
    [
      { name: 'kit_manual.pdf', bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]) },
      { name: 'handwritten_note.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      { name: 'ignored.csv', bytes: new Uint8Array([65, 66]) }
    ],
    {
      pdfjsImpl: mockPdfJs,
      ocrImpl: async (_src, opts) => opts.pageNumber === 2
        ? 'Handwritten note: add 50 µM CCCP after 30 min'
        : 'Screenshot note: OD600 = 0.65 at 37 °C'
    }
  );
  assert.strictEqual(res.items.length, 2);
  assert.strictEqual(res.items[0].method, 'pdf-ocr');
  assert.strictEqual(res.items[1].method, 'image-ocr');
  assert.ok(res.text.includes('Incubate at 37 °C'));
  assert.ok(res.text.includes('add 50 µM CCCP'));
  assert.ok(res.text.includes('OD600 = 0.65'));
});

test('EdgeOCR fails gracefully when an attachment cannot be read', async () => {
  const res = await EdgeOCR.extractContextFromAttachments(
    [{ name: 'broken.png', getData: async () => { throw new Error('corrupt'); } }],
    { ocrImpl: async () => 'never' }
  );
  assert.strictEqual(res.text, '');
  assert.deepStrictEqual(res.items, []);
});

test('ISA generation grounds standard SI/lab units in UO and emits Factor [...] columns', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'http://localhost/' });
  const w = dom.window;
  w.console = { log() {}, warn() {}, error() {}, info() {} };
  const s = w.document.createElement('script');
  s.src = 'http://localhost/js/arctrl.bundle.js';
  w.document.head.appendChild(s);
  Object.defineProperty(w.document, 'currentScript', { value: s, configurable: true });
  w.eval(fs.readFileSync(path.join(APP_JS, 'arctrl.bundle.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'isa-generation-20260422-1145.js'), 'utf8'));

  const uC = w.Elab2ArcISA.resolveUnitOntology('°C');
  assert.strictEqual(uC.termSource, 'UO');
  assert.strictEqual(uC.termAccession, 'http://purl.obolibrary.org/obo/UO_0000027');
  const uNM = w.Elab2ArcISA.resolveUnitOntology('nM');
  assert.strictEqual(uNM.termAccession, 'http://purl.obolibrary.org/obo/UO_0000065');
  const uNm = w.Elab2ArcISA.resolveUnitOntology('nm');
  assert.strictEqual(uNm.termAccession, 'http://purl.obolibrary.org/obo/UO_0000018');
  // Safety checks: centrifugal force / rpm / bare 'c' must NOT be mis-grounded as gram or Celsius
  assert.strictEqual(w.Elab2ArcISA.resolveUnitOntology('× g').termAccession, '');
  assert.strictEqual(w.Elab2ArcISA.resolveUnitOntology('4000 x g').termAccession, '');
  assert.strictEqual(w.Elab2ArcISA.resolveUnitOntology('rpm').termAccession, '');
  assert.strictEqual(w.Elab2ArcISA.resolveUnitOntology('c').termAccession, '');
  assert.strictEqual(w.Elab2ArcISA.resolveUnitOntology('kb').termAccession, 'http://purl.obolibrary.org/obo/UO_0000328');
  assert.strictEqual(w.Elab2ArcISA.resolveUnitOntology('Mbp').termAccession, 'http://purl.obolibrary.org/obo/UO_0000329');
  assert.strictEqual(w.Elab2ArcISA.resolveUnitOntology('Gb').termAccession, 'http://purl.obolibrary.org/obo/UO_0000330');

  const tbl = w.Elab2ArcISA.createProcessTable({
    name: 'Treatment',
    inputs: ['S1', 'S2'],
    outputs: ['S1_out', 'S2_out'],
    parameters: [{ name: 'Temperature', value: '37', unit: '°C' }],
    factors: [{ name: 'Drug dose', value: ['0', '50'], unit: 'µM' }]
  }, 1);

  const headers = tbl.Headers.map(h => h.toString());
  assert.ok(headers.includes('Parameter [Temperature]'), `missing Parameter header: ${headers}`);
  assert.ok(headers.includes('Factor [Drug dose]'), `missing Factor header: ${headers}`);
  const paramCol = tbl.Columns.find(c => c.Header.toString() === 'Parameter [Temperature]');
  assert.strictEqual(paramCol.Cells[0].AsUnitized[1].TermSourceREF, 'UO');
  assert.strictEqual(paramCol.Cells[0].AsUnitized[1].TermAccessionNumber, 'http://purl.obolibrary.org/obo/UO_0000027');
  const factorCol = tbl.Columns.find(c => c.Header.toString() === 'Factor [Drug dose]');
  assert.strictEqual(factorCol.Cells[1].AsUnitized[0], '50');
  assert.strictEqual(factorCol.Cells[1].AsUnitized[1].TermAccessionNumber, 'http://purl.obolibrary.org/obo/UO_0000064');
});

test('validateLlmDataDraft emits generalized LOW_PARAMETER_COVERAGE warning when rich text is under-extracted', () => {
  const richProtocol = 'Grow cells at 37 °C, 200 rpm for 16 h in 5 mL LB with 100 µg/mL ampicillin. ' +
    'Wash with 1 mL M9, spin at 4000 rpm for 5 min, dilute to 180 µL, add 25 mM glucose and 62.5 µM CCCP for 30 min at 30 °C. ' +
    'Measure at 500 nm and 600 nm across 10 ng/µL plasmid and 100 bp ladder.\n| S | OD |\n| A | 0.5 |\n| B | 0.6 |\n| C | 0.7 |\n| D | 0.8 |';
  const sparseDraft = {
    samples: [{ name: 'A' }],
    protocols: [{ name: 'Growth', inputs: ['A'], outputs: ['A_out'], parameters: [{ name: 'Temp', value: '37', unit: '°C' }] }]
  };
  const check = ArcAgent.validateLlmDataDraft(sparseDraft, richProtocol);
  assert.strictEqual(check.ok, true);
  assert.ok(check.warnings.some(w => w.code === 'LOW_PARAMETER_COVERAGE'), JSON.stringify(check.warnings));
});

test('extractSourceTables + segmentProtocolBranches + materializeTableRows expand ALL table rows deterministically', () => {
  const md = [
    '## Culture Growth',
    'Incubate at 37 °C for 16 h at 200 rpm.',
    '',
    '## Dose Response Plate',
    '| Sample | Dose (µM) | Volume (µL) | Raw File |',
    '| --- | --- | --- | --- |',
    '| S1 | 0 | 200 | run1.csv |',
    '| S2 | 12.5 | 200 | run2.csv |',
    '| S3 | 25 | 200 | run3.csv |',
    '| S4 | 50 | 200 | run4.csv |',
    '| S5 | 100 | 200 | run5.csv |'
  ].join('\n');

  const tables = ArcAgent.extractSourceTables(md);
  assert.strictEqual(tables.length, 1);
  assert.strictEqual(tables[0].id, 'T1');
  assert.strictEqual(tables[0].rowCount, 5);
  assert.strictEqual(tables[0].headers[1].name, 'Dose');
  assert.strictEqual(tables[0].headers[1].unit, 'µM');

  const branches = ArcAgent.segmentProtocolBranches(md, tables);
  assert.strictEqual(branches.length, 2);
  assert.deepStrictEqual(branches[1].tableIds, ['T1']);

  // Before binding rowSource, validateLlmDataDraft warns UNCOVERED_TABLE
  const uncovered = ArcAgent.validateLlmDataDraft({
    samples: [{ name: 'S1' }],
    protocols: [{ name: 'Growth', inputs: ['S1'], outputs: ['S1_grown'] }]
  }, md, tables);
  assert.ok(uncovered.warnings.some(w => w.code === 'UNCOVERED_TABLE'), JSON.stringify(uncovered.warnings));

  // With rowSource bound, materializeTableRows expands all 5 rows + units idempotently
  const draft = {
    samples: [{ name: 'S1' }],
    protocols: [{
      name: 'Dose Response',
      inputs: [],
      outputs: [],
      parameters: [{ name: 'Temperature', value: '30', unit: '°C' }],
      rowSource: {
        table: 'T1',
        columnMap: {
          'Sample': 'input',
          'Dose (µM)': 'factor:Final concentration',
          'Volume (µL)': 'param:Reaction volume',
          'Raw File': 'dataFile'
        }
      }
    }]
  };
  ArcAgent.materializeTableRows(draft, tables);
  ArcAgent.materializeTableRows(draft, tables); // idempotency check
  const p = draft.protocols[0];
  assert.strictEqual(p.inputs.length, 5);
  assert.strictEqual(p.outputs.length, 5);
  assert.deepStrictEqual(p.dataFiles, ['run1.csv', 'run2.csv', 'run3.csv', 'run4.csv', 'run5.csv']);
  assert.strictEqual(p.factors.length, 1);
  assert.strictEqual(p.factors[0].name, 'Final concentration');
  assert.strictEqual(p.factors[0].unit, 'µM');
  assert.deepStrictEqual(p.factors[0].value, ['0', '12.5', '25', '50', '100']);
  assert.strictEqual(p.parameters.length, 2);
  assert.strictEqual(p.parameters[1].unit, 'µL');

  const covered = ArcAgent.validateLlmDataDraft(draft, md, tables);
  assert.strictEqual(covered.ok, true);
  assert.ok(!covered.warnings.some(w => w.code === 'UNCOVERED_TABLE'), JSON.stringify(covered.warnings));
});

test('normalizeSampleCharacteristics splits multi-facet compound strings into atomic characteristics', () => {
  const samples = [{
    name: 'Culture1',
    characteristics: [
      { category: 'Organism', value: 'Escherichia coli', termSource: 'NCBITAXON', termAccession: 'NCBITaxon:562' },
      { category: 'Strain', value: 'XL1-Blue, pBad33-sensor, LSSmApple' }
    ]
  }];
  ArcAgent.normalizeSampleCharacteristics(samples);
  const cats = samples[0].characteristics.map(c => `${c.category}=${c.value}`);
  assert.ok(cats.includes('Organism=Escherichia coli'));
  assert.ok(cats.includes('Strain background=XL1-Blue'), JSON.stringify(cats));
  assert.ok(cats.includes('Plasmid=pBad33-sensor'), JSON.stringify(cats));
  assert.ok(cats.includes('Reporter=LSSmApple'), JSON.stringify(cats));
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL ${name}\n`, err);
      process.exitCode = 1;
    }
  }
  console.log(`\n${passed}/${tests.length} passed`);
})();
