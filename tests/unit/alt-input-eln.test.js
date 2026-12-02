// Unit tests for js/modules/alt-input-parsers-20260730.js:
// ELN Consortium .eln (RO-Crate across eLabFTW/RSpace/Kadi4Mat/SampleDB dialects),
// generic markdown/HTML note vaults, and standalone .md/.html files.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');
const JSZip = require(path.join(APP_JS, 'node_modules', 'jszip'));
globalThis.JSZip = JSZip;
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'alt-input-parsers-20260730.js'), 'utf8'));
const Parser = globalThis.Elab2ArcAltInputParser;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

async function buildZipBuffer(files) {
  const zip = new JSZip();
  for (const [p, content] of Object.entries(files)) {
    zip.file(p, content);
  }
  return zip.generateAsync({ type: 'arraybuffer' });
}

test('parses eLabFTW-style .eln RO-Crate archive and resolves attachments', async () => {
  const crate = {
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' }, about: { '@id': './' } },
      { '@id': './', '@type': 'Dataset', sdPublisher: { '@id': '#elabftw' }, hasPart: [{ '@id': './exp-10/' }] },
      { '@id': '#elabftw', '@type': 'SoftwareApplication', name: 'eLabFTW' },
      { '@id': 'https://orcid.org/0000-0002-1825-0097', '@type': 'Person', givenName: 'Ada', familyName: 'Lovelace', email: 'ada@example.org' },
      {
        '@id': './exp-10/',
        '@type': 'Dataset',
        genre: 'experiment',
        identifier: 'exp-10',
        name: 'PCR Amplification',
        text: '<p>Run 30 cycles.</p>',
        keywords: 'pcr, sequencing',
        author: { '@id': 'https://orcid.org/0000-0002-1825-0097' },
        hasPart: [{ '@id': './exp-10/gel.png' }]
      },
      { '@id': './exp-10/gel.png', '@type': 'File', name: 'gel.png' }
    ]
  };
  const buf = await buildZipBuffer({
    'export/ro-crate-metadata.json': JSON.stringify(crate),
    'export/exp-10/gel.png': Buffer.from([137, 80, 78, 71])
  });
  const res = await Parser.detectAndParse(buf, { JSZip });
  assert.strictEqual(res.format, 'eln');
  assert.strictEqual(res.warnings.length, 0);
  assert.strictEqual(res.experiments.length, 1);
  const exp = res.experiments[0];
  assert.strictEqual(exp.sourceEln, 'eLabFTW');
  assert.strictEqual(exp.title, 'PCR Amplification');
  assert.strictEqual(exp.firstname, 'Ada');
  assert.strictEqual(exp.lastname, 'Lovelace');
  assert.strictEqual(exp.email, 'ada@example.org');
  assert.strictEqual(exp.orcid, '0000-0002-1825-0097');
  assert.deepStrictEqual(exp.tags, ['pcr', 'sequencing']);
  assert.strictEqual(exp.protocolEntries[0].isHtml, true);
  assert.strictEqual(exp.protocolEntries[0].attachments.length, 1);
  assert.strictEqual(exp.protocolEntries[0].attachments[0].name, 'gel.png');
  const bytes = await exp.protocolEntries[0].attachments[0].getData();
  assert.deepStrictEqual(Array.from(bytes), [137, 80, 78, 71]);
});

test('parses RSpace-style .eln with array @type, no genre, external HTML body and array author', async () => {
  const crate = {
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
      { '@id': './', '@type': 'Dataset', generator: { '@id': '#rspace' }, hasPart: [{ '@id': 'entry_42/' }] },
      { '@id': '#rspace', '@type': 'SoftwareApplication', name: 'RSpace' },
      { '@id': '#org1', '@type': 'Organization', name: 'BioLab' },
      { '@id': '#p1', '@type': 'Person', name: 'Grace Murray Hopper', email: 'grace@example.org', affiliation: { '@id': '#org1' } },
      {
        '@id': 'entry_42/',
        '@type': ['Dataset', 'LabProtocol'],
        name: 'Cell Lysis Protocol',
        author: [{ '@id': '#p1' }],
        hasPart: [{ '@id': 'entry_42/protocol.html' }, { '@id': 'entry_42/counts.csv' }]
      },
      { '@id': 'entry_42/protocol.html', '@type': ['File', 'DigitalDocument'], name: 'protocol.html' },
      { '@id': 'entry_42/counts.csv', '@type': 'File', name: 'counts.csv' }
    ]
  };
  const buf = await buildZipBuffer({
    'ro-crate-metadata.json': JSON.stringify(crate),
    'ro-crate-preview.html': '<html><body>preview</body></html>',
    'entry_42/protocol.html': '<h1>Cell Lysis</h1><p>Incubate on ice for 15 min.</p>',
    'entry_42/counts.csv': 'sample,cells\nS1,1000\n'
  });
  const res = await Parser.detectAndParse(buf, { JSZip });
  assert.strictEqual(res.format, 'eln');
  assert.strictEqual(res.experiments.length, 1);
  const exp = res.experiments[0];
  assert.strictEqual(exp.sourceEln, 'RSpace');
  assert.strictEqual(exp.firstname, 'Grace Murray');
  assert.strictEqual(exp.lastname, 'Hopper');
  assert.strictEqual(exp.email, 'grace@example.org');
  assert.strictEqual(exp.teamName, 'BioLab');
  assert.strictEqual(exp.protocolEntries[0].isHtml, true);
  assert.ok(exp.protocolEntries[0].markdownOrHtml.includes('Incubate on ice'));
  // Note file used as body should not be duplicated as binary attachment
  assert.deepStrictEqual(exp.protocolEntries[0].attachments.map(a => a.name), ['counts.csv']);
});

test('parses Kadi4Mat-style single-root .eln archive fallback with creator & license', async () => {
  const crate = {
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
      {
        '@id': './',
        '@type': 'Dataset',
        name: 'XRD Powder Scan',
        description: 'Measured on Cu K-alpha diffractometer.',
        keywords: ['xrd', 'powder'],
        license: 'CC-BY-4.0',
        sdPublisher: { '@id': '#kadi' },
        creator: { '@id': '#kuser' },
        hasPart: [{ '@id': 'scan.xy' }]
      },
      { '@id': '#kadi', '@type': 'SoftwareApplication', name: 'Kadi4Mat' },
      { '@id': '#kuser', '@type': 'Person', givenName: 'Max', familyName: 'Planck', email: 'max@kit.test' },
      { '@id': 'scan.xy', '@type': 'File', name: 'scan.xy' }
    ]
  };
  const buf = await buildZipBuffer({
    'xrd/ro-crate-metadata.json': JSON.stringify(crate),
    'xrd/scan.xy': '10.0 500\n10.1 520\n'
  });
  const res = await Parser.detectAndParse(buf, { JSZip });
  assert.strictEqual(res.format, 'eln');
  assert.strictEqual(res.experiments.length, 1);
  const exp = res.experiments[0];
  assert.strictEqual(exp.sourceEln, 'Kadi4Mat');
  assert.strictEqual(exp.title, 'XRD Powder Scan');
  assert.strictEqual(exp.license, 'CC-BY-4.0');
  assert.strictEqual(exp.protocolEntries[0].isHtml, false);
  assert.strictEqual(exp.protocolEntries[0].markdownOrHtml, 'Measured on Cu K-alpha diffractometer.');
  assert.deepStrictEqual(exp.protocolEntries[0].attachments.map(a => a.name), ['scan.xy']);
});

test('parses SampleDB-style .eln with Markdown text body and array keywords', async () => {
  const crate = {
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
      { '@id': './', '@type': 'Dataset', publisher: { '@id': '#sdb' }, hasPart: [{ '@id': './objects/7/' }] },
      { '@id': '#sdb', '@type': 'SoftwareApplication', name: 'SampleDB' },
      {
        '@id': './objects/7/',
        '@type': 'Dataset',
        genre: 'sample',
        name: 'Polymer Film A',
        text: '## Preparation\nSpin-coat at **2000 rpm** for 30 s.',
        keywords: ['polymer', 'thin-film'],
        hasPart: [{ '@id': 'spectrum.csv' }]
      },
      { '@id': 'spectrum.csv', '@type': 'File', name: 'spectrum.csv' }
    ]
  };
  const buf = await buildZipBuffer({
    'ro-crate-metadata.json': JSON.stringify(crate),
    'objects/7/spectrum.csv': 'nm,abs\n400,0.12\n'
  });
  const res = await Parser.detectAndParse(buf, { JSZip });
  assert.strictEqual(res.format, 'eln');
  assert.strictEqual(res.experiments.length, 1);
  const exp = res.experiments[0];
  assert.strictEqual(exp.sourceEln, 'SampleDB');
  assert.strictEqual(exp.protocolEntries[0].isHtml, false);
  assert.ok(exp.protocolEntries[0].markdownOrHtml.includes('**2000 rpm**'));
  assert.deepStrictEqual(exp.tags, ['polymer', 'thin-film']);
  assert.deepStrictEqual(exp.protocolEntries[0].attachments.map(a => a.name), ['spectrum.csv']);
});

test('parses real eLabFTW .eln archive in workspace when present', async () => {
  const samplePath = path.resolve(__dirname, '..', '..', '..', 'alternative-input', '2026-07-30-143230-export.eln');
  if (!fs.existsSync(samplePath)) return;
  const raw = fs.readFileSync(samplePath);
  const res = await Parser.detectAndParse(raw, { JSZip });
  assert.strictEqual(res.format, 'eln');
  assert.ok(res.experiments.length >= 1);
  assert.strictEqual(res.experiments[0].sourceEln, 'eLabFTW');
});

test('parses generic note vault across whole-vault, top-folder, and per-note modes', async () => {
  const buf = await buildZipBuffer({
    'my-vault/cultivation/day1.md': '---\ntitle: Day 1 Growth\ntags: [ecoli, lb]\n---\nGrow overnight ![[plate.png]].',
    'my-vault/analysis/qc.html': '<h1>QC</h1><p>All reads passed.</p>',
    'my-vault/assets/plate.png': Buffer.from([1, 2, 3]),
    'my-vault/.obsidian/workspace.json': '{}'
  });

  const whole = await Parser.detectAndParse(buf, { JSZip, groupingMode: 'whole-vault' });
  assert.strictEqual(whole.format, 'vault');
  assert.strictEqual(whole.experiments.length, 1);
  assert.strictEqual(whole.experiments[0].protocolEntries.length, 2);
  assert.strictEqual(whole.experiments[0].protocolEntries[0].attachments[0].name, 'plate.png');

  const top = await Parser.detectAndParse(buf, { JSZip, groupingMode: 'top-folder' });
  assert.strictEqual(top.experiments.length, 2);

  const per = await Parser.detectAndParse(buf, { JSZip, groupingMode: 'per-note' });
  assert.strictEqual(per.experiments.length, 2);
  assert.strictEqual(per.experiments[0].title, 'Day 1 Growth');
  assert.deepStrictEqual(per.experiments[0].tags, ['ecoli', 'lb']);
});

test('parses standalone .md with YAML front matter and standalone .html with <title>', () => {
  const md = Parser.parseSingleFile('assay_note.md',
    '---\ntitle: Buffer Prep\ntags: [tris, nacl]\nauthor: Jane Doe\nemail: jane@example.org\norcid: 0000-0001-2345-6789\naffiliation: Inst A\n---\nDissolve 10 g NaCl.');
  assert.strictEqual(md.format, 'single-file');
  assert.strictEqual(md.experiments.length, 1);
  assert.strictEqual(md.experiments[0].title, 'Buffer Prep');
  assert.strictEqual(md.experiments[0].firstname, 'Jane');
  assert.strictEqual(md.experiments[0].lastname, 'Doe');
  assert.strictEqual(md.experiments[0].email, 'jane@example.org');
  assert.strictEqual(md.experiments[0].orcid, '0000-0001-2345-6789');
  assert.strictEqual(md.experiments[0].teamName, 'Inst A');
  assert.strictEqual(md.experiments[0].protocolEntries[0].isHtml, false);
  assert.strictEqual(md.experiments[0].protocolEntries[0].markdownOrHtml, 'Dissolve 10 g NaCl.');

  const html = Parser.parseSingleFile('protocol.html',
    '<html><head><title>ELISA Assay</title></head><body><p>Wash 3x with PBST.</p></body></html>');
  assert.strictEqual(html.format, 'single-file');
  assert.strictEqual(html.experiments[0].title, 'ELISA Assay');
  assert.strictEqual(html.experiments[0].protocolEntries[0].isHtml, true);

  const bad = Parser.parseSingleFile('notes.txt', 'hello');
  assert.strictEqual(bad.format, null);
  assert.ok(bad.error);
});

test('resolves Kadi4Mat TextObject, external URI licenses, sdPublisher priority, multi-author ORCIDs, and measurementTechnique', async () => {
  const buf = await buildZipBuffer({
    'crate/ro-crate-metadata.json': JSON.stringify({
      '@context': 'https://w3id.org/ro/crate/1.1/context',
      '@graph': [
        { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' }, sdPublisher: { '@id': '#kadi' } },
        { '@id': '#kadi', '@type': 'Organization', name: 'Kadi4Mat' },
        { '@id': '#person1', '@type': 'Person', name: 'Alice Smith', identifier: 'https://orcid.org/0000-0001-2345-6789' },
        { '@id': '#person2', '@type': 'Person', name: 'Bob Jones', '@id': 'https://orcid.org/0000-0002-9876-5432' },
        { '@id': './', '@type': 'Dataset', publisher: { '@id': '#person1' }, hasPart: [{ '@id': './rec1/' }] },
        {
          '@id': './rec1/',
          '@type': 'Dataset',
          name: 'NMR Run 1',
          description: { '@id': './rec1/#desc' },
          author: [{ '@id': '#person1' }, { '@id': 'https://orcid.org/0000-0002-9876-5432' }],
          license: { '@id': 'https://creativecommons.org/licenses/by-nc-sa/4.0/' },
          measurementTechnique: { '@id': 'http://purl.obolibrary.org/obo/CHMO_0000593' },
          variableMeasured: [{ '@type': 'PropertyValue', name: 'Temperature', value: 298, unitText: 'K' }]
        },
        { '@id': './rec1/#desc', '@type': 'TextObject', text: '1H NMR spectrum acquired at 400 MHz.' },
        { '@id': 'http://purl.obolibrary.org/obo/CHMO_0000593', '@type': 'DefinedTerm', name: '1H nuclear magnetic resonance spectroscopy' }
      ]
    })
  });
  const res = await Parser.detectAndParse(buf);
  assert.strictEqual(res.warnings.length, 0);
  const exp = res.experiments[0];
  assert.strictEqual(exp.sourceEln, 'Kadi4Mat');
  assert.strictEqual(exp.license, 'https://creativecommons.org/licenses/by-nc-sa/4.0/');
  assert.strictEqual(exp.authors.length, 2);
  assert.strictEqual(exp.authors[0].orcid, '0000-0001-2345-6789');
  assert.strictEqual(exp.authors[1].orcid, '0000-0002-9876-5432');
  assert.deepStrictEqual(exp.measurementType, {
    name: '1H nuclear magnetic resonance spectroscopy',
    termSource: 'CHMO',
    termAccession: 'CHMO:0000593'
  });
  const body = exp.protocolEntries[0].markdownOrHtml;
  assert.ok(!body.includes('[object Object]'));
  assert.ok(body.includes('1H NMR spectrum acquired at 400 MHz.'));
  assert.ok(body.includes('**Temperature**: 298 K'));
});

test('handles SciLog nested Datasets, RSpace XML & ./resources skip, datalab CreateAction + metadata.json, and eLabFTW steps/compounds', async () => {
  const buf = await buildZipBuffer({
    'crate/ro-crate-metadata.json': JSON.stringify({
      '@context': 'https://w3id.org/ro/crate/1.1/context',
      '@graph': [
        { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' }, sdPublisher: { '@id': '#org' } },
        { '@id': '#org', '@type': 'Organization', name: 'MixedELN' },
        { '@id': './', '@type': 'Dataset', hasPart: [{ '@id': './resources' }, { '@id': './book/' }, { '@id': './rs_doc/' }, { '@id': './dl_item/' }] },
        { '@id': './resources', '@type': 'Dataset', description: 'Common resources shared among exported data' },
        { '@id': './book/', '@type': 'Dataset', name: 'Logbook', author: { '@id': '#emailonly' }, hasPart: [{ '@id': './book/msg1/' }] },
        { '@id': '#emailonly', '@type': 'Person', email: 'researcher@psi.ch' },
        { '@id': './book/msg1/', '@type': ['Message', 'Dataset'], name: 'Entry 1', text: 'Beamline aligned at 12 keV', keywords: 'xrd,beamline', hasPart: [{ '@id': './book/msg1/scan.dat' }] },
        { '@id': './rs_doc/', '@type': 'Dataset', name: 'RSpace Doc', hasPart: [{ '@id': './rs_doc/doc_1.xml' }] },
        { '@id': './dl_item/', '@type': 'Dataset', name: 'Sample X', hasPart: [{ '@id': './dl_item/metadata.json' }], step: [{ '@id': '#s1' }], compounds_links: [{ '@id': '#cmp1' }] },
        { '@id': '#s1', '@type': 'HowToStep', name: 'Heat', itemListElement: [{ '@type': 'HowToDirection', text: 'Heat to 80 C' }] },
        { '@id': '#cmp1', '@type': 'MolecularEntity', name: 'Aspirin', molecularFormula: 'C9H8O4', identifier: [{ name: 'CAS', value: '50-78-2' }] },
        { '@id': '#ca1', '@type': 'CreateAction', result: { '@id': './dl_item/' }, agent: { '@id': '#dl_user' } },
        { '@id': '#dl_user', '@type': 'Person', name: 'Datalab User' }
      ]
    }),
    'crate/book/msg1/scan.dat': '1,2,3',
    'crate/rs_doc/doc_1.xml': '<doc><name>Buffer Test</name><field><name>Protocol</name><content>Mix 10 mM Tris</content></field></doc>',
    'crate/dl_item/metadata.json': JSON.stringify({ name: 'LiCoO2', type: 'samples', chemform: 'LiCoO2', synthesis_constituents: [{ item: { name: 'Li2CO3' }, quantity: 5, unit: 'g' }] })
  });
  const res = await Parser.detectAndParse(buf);
  assert.strictEqual(res.experiments.length, 3, 'RSpace ./resources must be skipped');
  const book = res.experiments.find(e => e.title === 'Logbook');
  assert.strictEqual(book.email, 'researcher@psi.ch');
  assert.ok(book.protocolEntries[0].markdownOrHtml.includes('Beamline aligned at 12 keV'));
  assert.strictEqual(book.protocolEntries[0].attachments.length, 1);
  assert.ok(book.tags.includes('beamline'));

  const rs = res.experiments.find(e => e.title === 'RSpace Doc');
  assert.ok(rs.protocolEntries[0].markdownOrHtml.includes('Mix 10 mM Tris'));

  const dl = res.experiments.find(e => e.title === 'Sample X');
  assert.strictEqual(dl.fullname, 'Datalab User');
  const dlBody = dl.protocolEntries[0].markdownOrHtml;
  assert.ok(dlBody.includes('LiCoO2') && dlBody.includes('Li2CO3') && dlBody.includes('Heat to 80 C') && dlBody.includes('CAS: 50-78-2'));
  assert.ok(!dlBody.includes('[object Object]'));
});

test('parses all 13 ELN Consortium examples cleanly when present locally', async () => {
  const candidates = [
    process.env.ELN_CONSORTIUM_EXAMPLES_DIR,
    '/Users/xr/.gemini/antigravity-cli/brain/cdff0a1b-441b-40ea-990f-9408e0e5e155/scratch/TheELNFileFormat/examples'
  ].filter(Boolean);
  const rootDir = candidates.find(d => fs.existsSync(d));
  if (!rootDir) return; // skip cleanly in CI where external examples repo is not cloned

  const elnFiles = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.eln')) elnFiles.push(p);
    }
  })(rootDir);
  assert.strictEqual(elnFiles.length, 13, 'expected all 13 ELN Consortium examples');

  for (const file of elnFiles) {
    const rel = path.relative(rootDir, file);
    const res = await Parser.detectAndParse(fs.readFileSync(file));
    assert.strictEqual(res.format, 'eln', rel);
    assert.strictEqual(res.warnings.length, 0, `${rel} warnings: ${res.warnings.join('; ')}`);
    assert.ok(res.experiments.length > 0, `${rel} had 0 experiments`);
    for (const exp of res.experiments) {
      const body = exp.protocolEntries[0]?.markdownOrHtml || '';
      assert.ok(!body.includes('[object Object]'), `${rel} leaked [object Object]`);
    }
    if (rel.includes('PASTA/PASTA.eln')) {
      assert.strictEqual(res.experiments[0].sourceEln, 'PASTA-ELN');
      assert.strictEqual(res.experiments.length, 1, 'PASTA project hierarchy must fold tasks/subtasks/devices/samples into 1 project entry');
      const pastaBody = res.experiments[0].protocolEntries[0].markdownOrHtml;
      assert.ok(pastaBody.includes('This is an example task') && pastaBody.includes('This is an example subtask') &&
        pastaBody.includes('Big instrument') && pastaBody.includes('Example sample'),
        'PASTA project body must preserve task, subtask, device, and sample hierarchy');
      assert.ok(pastaBody.length > 1000 && res.experiments[0].protocolEntries[0].attachments.some(a => a.path.includes('simple.csv') || a.name.includes('simple.csv')),
        'PASTA project must include SOP/hierarchy text (>1000 chars) and nested data files (simple.csv)');
    }
    if (rel.includes('PASTA/goldStandard.eln')) {
      assert.strictEqual(res.experiments[0].sourceEln, 'chemotion-repository');
      assert.strictEqual(res.experiments[0].measurementType?.termAccession, 'CHMO:0000593');
    }
    if (rel.includes('RSpace/')) assert.strictEqual(res.experiments.length, 2, 'RSpace ./resources must be skipped');
    if (rel.includes('SciLog/')) assert.ok(res.experiments[0].protocolEntries[0].markdownOrHtml.length > 500);
    if (rel.includes('SampleDB/')) assert.ok(res.experiments[1].protocolEntries[0].markdownOrHtml.length > 1000);
    if (rel.includes('kadi4mat/records-example.eln')) assert.ok(res.experiments[0].protocolEntries[0].markdownOrHtml.length > 100);
    if (rel.includes('datalab/')) assert.ok(res.experiments.every(e => e.protocolEntries[0].markdownOrHtml.length > 100));
    if (rel.includes('elabftw/export.eln')) assert.ok(res.experiments[0].license.includes('creativecommons.org'));
  }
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
