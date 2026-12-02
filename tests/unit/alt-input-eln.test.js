// Unit tests for js/modules/alt-input-parsers-20260730.js:
// ELN Consortium .eln (RO-Crate across eLabFTW/RSpace/Kadi4Mat/SampleDB dialects),
// generic markdown/HTML note vaults, and standalone .md/.html files.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');
const JSZip = require(path.join(APP_JS, 'node_modules', 'jszip'));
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
