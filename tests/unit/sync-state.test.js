// Unit tests for js/modules/sync-state-20261130.js (Elab2ArcSync v2):
// canonical ELN/ISA JSON normalization, field-level JSON diffs via microdiff,
// spreadsheet cell/row/column diffs via daff, record storage (node:fs + memfs 3.6),
// status classification, XSS-safe diff HTML rendering, and 4 Git trailers.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');
require('vm').runInThisContext(fs.readFileSync(path.join(APP_JS, 'vendor', 'daff.min.js'), 'utf8'));
require('vm').runInThisContext(fs.readFileSync(path.join(APP_JS, 'vendor', 'microdiff.js'), 'utf8'));
require('vm').runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'sync-state-20261130.js'), 'utf8'));
const Sync = globalThis.Elab2ArcSync;
const { Volume, createFsFromVolume } = require(path.join(APP_JS, 'node_modules', 'memfs'));

const INSTANCE = 'https://elab.dataplan.top/api/v2/';
const clone = value => JSON.parse(JSON.stringify(value));

const ENTRY = {
  id: 40,
  elabid: '20250101-abc',
  title: 'Experiment 1: Bacterial Cultivation',
  body: '<p>Grow <b>E. coli</b> at 37 °C overnight.</p>',
  metadata: '{"extra_fields":{"OD600":{"type":"number","value":"0.6"},"Strain":{"type":"text","value":"K-12"}}}',
  fullname: 'Jane Doe', firstname: 'Jane', lastname: 'Doe', orcid: null, team_name: 'Lab A',
  modified_at: '2026-09-08 13:14:53',
  tags_decoded: [{ tag: 'cultivation' }],
  views: 12,
  uploads: [
    { id: 7, real_name: 'gel.png', long_name: 'aa/aa11.png', hash: 'e800de11', hash_algorithm: 'sha256', filesize: 931313, comment: null },
    { id: 3, real_name: 'plate.csv', long_name: 'bb/bb22.csv', hash: '00ff00ff', hash_algorithm: 'sha256', filesize: 120, comment: null }
  ]
};

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------------------------------------------------------------- canonical normalization + microdiff
test('canonical normalization ignores key order, upload order and metadata key order', () => {
  const base = Sync.canonicalJson(Sync.normalizeEntry(ENTRY));
  const shuffled = {};
  for (const key of Object.keys(ENTRY).reverse()) shuffled[key] = clone(ENTRY[key]);
  shuffled.uploads.reverse();
  shuffled.metadata = '{"extra_fields":{"Strain":{"value":"K-12","type":"text"},"OD600":{"value":"0.6","type":"number"}}}';
  assert.strictEqual(Sync.canonicalJson(Sync.normalizeEntry(shuffled)), base);
  assert.deepStrictEqual(Sync.diffEntry(ENTRY, shuffled), []);
});

test('diffEntry ignores fields the conversion does not read', () => {
  const noisy = clone(ENTRY);
  noisy.views = 999;
  noisy.modified_at = '2027-01-01 00:00:00';
  noisy.tags_decoded = [];
  noisy.uploads[0].comment = 'new comment';
  assert.deepStrictEqual(Sync.diffEntry(ENTRY, noisy), []);
});

test('diffEntry reports exact field paths on all output-relevant edits', () => {
  const edits = {
    body: e => { e.body += ' '; },
    title: e => { e.title = 'Experiment 1: Bacterial Cultivation (repeat)'; },
    'extra field value': e => { e.metadata = e.metadata.replace('0.6', '0.7'); },
    'upload replaced (new hash)': e => { e.uploads[0].hash = 'e800de12'; },
    'upload added': e => { e.uploads.push({ id: 9, real_name: 'x.txt', hash: '11', filesize: 1 }); },
    'upload removed': e => { e.uploads.pop(); },
    'upload renamed': e => { e.uploads[1].real_name = 'plate_v2.csv'; },
    'owner team': e => { e.team_name = 'Lab B'; },
    'owner orcid': e => { e.orcid = '0000-0002-1825-0097'; },
    'body null vs empty string': e => { e.body = null; }
  };
  for (const [name, edit] of Object.entries(edits)) {
    const edited = clone(ENTRY);
    edit(edited);
    const changes = Sync.diffEntry(ENTRY, edited);
    assert.ok(changes.length >= 1, `${name} must report at least one field diff`);
  }
  const extraEdit = clone(ENTRY);
  extraEdit.metadata = extraEdit.metadata.replace('0.6', '0.7');
  const d = Sync.diffEntry(ENTRY, extraEdit);
  assert.deepStrictEqual(d, [{
    type: 'CHANGE',
    path: 'metadata.extra_fields.OD600.value',
    oldValue: '0.6',
    newValue: '0.7'
  }]);
});

test('empty body "" and null body normalize identically', () => {
  const a = clone(ENTRY); a.body = '';
  const b = clone(ENTRY); b.body = null;
  const c = clone(ENTRY); delete c.body;
  assert.deepStrictEqual(Sync.diffEntry(a, b), []);
  assert.deepStrictEqual(Sync.diffEntry(a, c), []);
});

test('metadata_decoded and metadata JSON string compare equal and diff cleanly', () => {
  const decoded = clone(ENTRY); decoded.metadata_decoded = JSON.parse(ENTRY.metadata); delete decoded.metadata;
  const both = clone(ENTRY); both.metadata_decoded = JSON.parse(ENTRY.metadata);
  assert.deepStrictEqual(Sync.diffEntry(ENTRY, decoded), []);
  assert.deepStrictEqual(Sync.diffEntry(ENTRY, both), []);
  decoded.metadata_decoded.extra_fields.Strain.value = 'BL21';
  const diffs = Sync.diffEntry(ENTRY, decoded);
  assert.strictEqual(diffs[0].path, 'metadata.extra_fields.Strain.value');
  assert.strictEqual(diffs[0].newValue, 'BL21');
});

test('uploads without hash or uploads: null diff accurately without throwing', () => {
  const a = clone(ENTRY); a.uploads[0].hash = null; a.uploads[0].hash_algorithm = null;
  const b = clone(a); b.uploads[0].filesize = 1;
  const diffs = Sync.diffEntry(a, b);
  assert.ok(diffs.some(d => d.path.endsWith('.filesize') && d.newValue === 1));
  const c = clone(ENTRY); c.uploads = null;
  const d = clone(ENTRY); d.uploads = [];
  assert.deepStrictEqual(Sync.diffEntry(c, d), []);
});

test('unparseable metadata string diffs cleanly', () => {
  const a = clone(ENTRY); a.metadata = '{broken';
  const b = clone(ENTRY); b.metadata = '{broken2';
  const diffs = Sync.diffEntry(a, b);
  assert.deepStrictEqual(diffs, [{ type: 'CHANGE', path: 'metadata', oldValue: '{broken', newValue: '{broken2' }]);
});

test('extra field named __proto__ diffs safely without prototype pollution', () => {
  const a = clone(ENTRY); a.metadata = '{"extra_fields":{"__proto__":{"type":"text","value":"x"}}}';
  const b = clone(ENTRY); b.metadata = '{"extra_fields":{"__proto__":{"type":"text","value":"y"}}}';
  const diffs = Sync.diffEntry(a, b);
  assert.deepStrictEqual(diffs, [{
    type: 'CHANGE',
    path: 'metadata.extra_fields.__proto__.value',
    oldValue: 'x',
    newValue: 'y'
  }]);
  assert.strictEqual(({}).value, undefined, 'Object.prototype must never be polluted');
});

test('owner e-mail (resolved by caller) is tracked and diffs accurately', () => {
  const a = { ...clone(ENTRY), owner_email: 'jane@lab.example' };
  const b = { ...clone(ENTRY), owner_email: 'jane.doe@lab.example' };
  const none = clone(ENTRY);
  assert.strictEqual(Sync.diffEntry(a, b)[0].path, 'owner.email');
  assert.ok(Sync.diffEntry(a, none).length === 1);
  assert.deepStrictEqual(Sync.diffEntry(none, { ...clone(ENTRY), owner_email: '' }), []);
});

test('missing uploads/metadata do not throw', () => {
  assert.deepStrictEqual(Sync.diffEntry({ id: 1, title: 't', body: null }, { id: 1, title: 't', body: '' }), []);
});

// ---------------------------------------------------------------- daff Excel / ISA table + metadata diff
test('diffIsa detects cell edits, inserted/deleted rows without false shifts, columns, sheets, and metadata', () => {
  const prev = {
    type: 'assay',
    metadata: { Title: 'Assay A', Contacts: [{ Email: 'a@test.org' }] },
    sheets: {
      samples: [
        ['Source Name', 'Parameter [Temp]', 'Unit'],
        ['S1', '37', 'degree Celsius'],
        ['S2', '30', 'degree Celsius'],
        ['S3', '25', 'degree Celsius']
      ]
    }
  };
  const next = {
    type: 'assay',
    metadata: { Title: 'Assay A (v2)', Contacts: [{ Email: 'a@test.org' }] },
    sheets: {
      samples: [
        ['Source Name', 'Parameter [Temp]', 'Unit', 'Characteristics [Medium]'],
        ['S1', '37', 'degree Celsius', 'LB'],
        ['S1.5', '33', 'degree Celsius', 'M9'],
        ['S2', '42', 'degree Celsius', 'LB']
      ],
      harvest: [
        ['Sample Name', 'Protocol REF'],
        ['S1', 'harvest.md']
      ]
    }
  };

  // Identity / trailing blank cell normalization yields zero diff
  const padded = clone(prev);
  padded.sheets.samples[0].push('  ', '');
  padded.sheets.samples.push(['', '', '']);
  assert.strictEqual(Sync.diffIsa(prev, padded).changed, false);

  const d = Sync.diffIsa(prev, next);
  assert.strictEqual(d.changed, true);
  assert.deepStrictEqual(d.metadataChanges, [{ type: 'CHANGE', path: 'Title', oldValue: 'Assay A', newValue: 'Assay A (v2)' }]);
  assert.strictEqual(d.cellChanges.length, 1, 'only S2 Temp changed; S1 unchanged despite inserted row');
  assert.deepStrictEqual(d.cellChanges[0], {
    sheet: 'samples',
    row: 4,
    column: 'Parameter [Temp]',
    colIndex: 2,
    oldValue: '30',
    newValue: '42'
  });
  const samplesSheet = d.sheetDiffs.find(s => s.sheet === 'samples');
  assert.deepStrictEqual(samplesSheet.addedCols, ['Characteristics [Medium]']);
  assert.strictEqual(samplesSheet.addedRows.length, 1);
  assert.deepStrictEqual(samplesSheet.addedRows[0].values, ['S1.5', '33', 'degree Celsius', 'M9']);
  assert.strictEqual(samplesSheet.removedRows.length, 1);
  assert.deepStrictEqual(samplesSheet.removedRows[0].values, ['S3', '25', 'degree Celsius']);
  assert.strictEqual(d.sheetDiffs.find(s => s.sheet === 'harvest').status, 'added');
});

test('renderIsaDiffHtml escapes malicious XSS payloads inside Excel cells and metadata', () => {
  const d = Sync.diffIsa(
    { metadata: { Title: 'Safe' }, sheets: { s: [['Col', 'Val'], ['A', '1']] } },
    { metadata: { Title: '<script>x</script>' }, sheets: { s: [['Col', 'Val'], ['A', '<img src=x onerror="alert(1)">']] } }
  );
  const html = Sync.renderIsaDiffHtml(d);
  assert.ok(!html.includes('<script>'), 'script tag must be escaped');
  assert.ok(!html.includes('<img '), 'img tag must be escaped');
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
});

// ---------------------------------------------------------------- identity / paths
test('instance base URL and key', () => {
  assert.strictEqual(Sync.instanceBaseUrl('https://elab.dataplan.top/api/v2/'), 'https://elab.dataplan.top/');
  assert.strictEqual(Sync.instanceBaseUrl('https://elab.dataplan.top/api/v2'), 'https://elab.dataplan.top/');
  assert.strictEqual(Sync.instanceBaseUrl('https://uni.example/elab/api/v2/'), 'https://uni.example/elab/');
  assert.strictEqual(Sync.instanceKey('https://elab.dataplan.top/api/v2/'), 'elab.dataplan.top');
  assert.strictEqual(Sync.instanceKey('http://localhost:8443/api/v2/'), 'localhost_3a8443~http');
  assert.strictEqual(Sync.instanceKey('https://uni.example/elab/api/v2/'), 'uni.example_2felab');
  assert.strictEqual(Sync.instanceBaseUrl('elab.example.org/api/v2/'), 'https://elab.example.org/', 'scheme-less defaults to https');
  assert.throws(() => Sync.instanceBaseUrl('https://exa mple/'), /Invalid eLabFTW instance/);
});

test('instance keys never collide and never escape the sync folder', () => {
  const pairs = [
    ['http://localhost:8443/api/v2/', 'https://localhost:8443/api/v2/'],
    ['https://x.example/a_b/api/v2/', 'https://x.example/a/b/api/v2/'],
    ['https://x.example:8443/api/v2/', 'https://x.example/8443/api/v2/'],
    ['https://x_5fy.example/api/v2/', 'https://x_y.example/api/v2/']
  ];
  for (const [a, b] of pairs) assert.notStrictEqual(Sync.instanceKey(a), Sync.instanceKey(b), `${a} vs ${b}`);
  for (const bad of ['https://../api/v2/', 'https://./api/v2/']) {
    let key = null;
    try { key = Sync.instanceKey(bad); } catch (_) {}
    assert.ok(key === null || !/^\.+$/.test(key), `${bad} -> ${key}`);
  }
  for (const key of pairs.flat().map(Sync.instanceKey)) assert.match(key, /^[A-Za-z0-9._~-]+$/);
});

test('record path per target (never uses .elab2arc/sync)', () => {
  assert.strictEqual(Sync.LEGACY_SYNC_DIR, undefined);
  assert.strictEqual(Sync.legacyRecordRelativePath, undefined);
  assert.strictEqual(
    Sync.recordRelativePath('/assays/Experiment_1_Bacterial_Cultivation/'),
    'assays/Experiment_1_Bacterial_Cultivation/elab2arc-metadata/sync.json'
  );
  assert.strictEqual(
    Sync.syncRecordPathForTarget('studies/Study_A'),
    'studies/Study_A/elab2arc-metadata/sync.json'
  );
  for (const bad of ['', null, undefined, '../escape', 'assays/../etc', 'assays\\foo']) {
    assert.throws(() => Sync.recordRelativePath(bad), /Invalid ARC target path/, String(bad));
  }
  assert.throws(() => Sync.normalizeEntryType('template'), /Unknown eLabFTW entry type/);
});

test('entry URL', () => {
  assert.strictEqual(Sync.entryUrl(INSTANCE, 'experiment', 40), 'https://elab.dataplan.top/experiments.php?mode=view&id=40');
  assert.strictEqual(Sync.entryUrl(INSTANCE, 'resource', 7), 'https://elab.dataplan.top/database.php?mode=view&id=7');
});

// ---------------------------------------------------------------- records & storage
function makeRecord(entry = ENTRY, extra = {}) {
  return Sync.buildRecord({
    instance: INSTANCE, entryType: 'experiment', entry,
    targetPath: '/assays/Experiment_1_Bacterial_Cultivation/', tool: 'elab2ARC vTEST', llm: false,
    convertedAt: '2026-12-01T10:00:00.000Z', ...extra
  });
}

test('record content, canonical JSON storage, and legacy v1 fallback', () => {
  const isa = { type: 'assay', metadata: { Title: 'T' }, sheets: { samples: [['Source Name'], ['S1']] } };
  const record = makeRecord(ENTRY, { isa });
  assert.strictEqual(record.schema, Sync.RECORD_SCHEMA);
  assert.strictEqual(record.fingerprint, undefined, 'no redundant SHA-256 fingerprint stored');
  assert.deepStrictEqual(record.source, {
    instance: 'https://elab.dataplan.top/', type: 'experiment', id: 40, elabid: '20250101-abc',
    url: 'https://elab.dataplan.top/experiments.php?mode=view&id=40'
  });
  assert.strictEqual(record.entry.title, ENTRY.title);
  assert.deepStrictEqual(record.isa.sheets.samples, [['Source Name'], ['S1']]);
  assert.strictEqual(record.target, 'assays/Experiment_1_Bacterial_Cultivation');

  const text = Sync.serializeRecord(record);
  assert.ok(text.endsWith('}\n'));
  assert.strictEqual(Sync.serializeRecord(JSON.parse(text)), text, 'serialization is a fixed point');
  assert.deepStrictEqual(Sync.parseRecord(text), JSON.parse(text));

  // Legacy v1 SHA records parse and force conservative re-conversion into v2
  const legacy = Sync.parseRecord(JSON.stringify({ schema: 'elab2arc-sync/1', source: record.source, fingerprint: 'sha256:aa', target: record.target }));
  assert.strictEqual(Sync.classify(legacy, ENTRY, true), 'changed');

  assert.throws(() => Sync.parseRecord('{"schema":"other"}'), /Not an elab2arc sync record/);
  assert.throws(() => makeRecord({ ...ENTRY, id: undefined }), /numeric id/);
  assert.throws(() => makeRecord({ ...ENTRY, id: 'abc' }), /numeric id/);
});

async function storageSuite(label, fsImpl, gitRoot) {
  const record = makeRecord();
  assert.strictEqual(await Sync.readRecord(fsImpl, gitRoot, INSTANCE, 'experiment', 40), null, `${label}: absent record is null`);
  assert.deepStrictEqual(await Sync.readAllRecords(fsImpl, gitRoot), { records: [], invalid: [] }, `${label}: no sync dir`);

  const rel = await Sync.writeRecord(fsImpl, gitRoot, record);
  assert.strictEqual(rel, 'assays/Experiment_1_Bacterial_Cultivation/elab2arc-metadata/sync.json');
  assert.deepStrictEqual(await Sync.readRecord(fsImpl, gitRoot, INSTANCE, 'experiment', 40), JSON.parse(Sync.serializeRecord(record)));

  const other = makeRecord({ ...ENTRY, id: 5 }, { entryType: 'resource', targetPath: 'studies/S' });
  await Sync.writeRecord(fsImpl, gitRoot, { ...other, source: { ...other.source, instance: 'http://localhost:8443/' } });
  await fsImpl.promises.mkdir(`${gitRoot}/assays/Broken_Assay/elab2arc-metadata`, { recursive: true });
  await fsImpl.promises.writeFile(`${gitRoot}/assays/Broken_Assay/elab2arc-metadata/sync.json`, '{not json');
  // Legacy .elab2arc/sync directory must be completely ignored if ever present
  await fsImpl.promises.mkdir(`${gitRoot}/.elab2arc/sync/elab.dataplan.top`, { recursive: true });
  await fsImpl.promises.writeFile(`${gitRoot}/.elab2arc/sync/elab.dataplan.top/experiment-99.json`, Sync.serializeRecord(makeRecord({ ...ENTRY, id: 99 }, { targetPath: 'assays/Ghost' })));
  const all = await Sync.readAllRecords(fsImpl, gitRoot);
  assert.deepStrictEqual(all.records.map(r => `${r.source.type}-${r.source.id}`).sort(), ['experiment-40', 'resource-5']);
  assert.deepStrictEqual(all.invalid.map(i => i.path), ['assays/Broken_Assay/elab2arc-metadata/sync.json']);

  // Directory already exists because writeRecord created assays/Experiment_1_Bacterial_Cultivation/elab2arc-metadata/
  const unchanged = await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', clone(ENTRY));
  assert.strictEqual(unchanged.status, 'unchanged');
  assert.strictEqual(unchanged.needsConversion, false);
  assert.deepStrictEqual(unchanged.changes, []);

  assert.strictEqual((await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', ENTRY, '/assays/Experiment_1_Bacterial_Cultivation/')).status,
    'unchanged', 'same target modulo slashes');
  const retargeted = await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', ENTRY, 'studies/Experiment_1_Bacterial_Cultivation');
  assert.strictEqual(retargeted.status, 'retargeted');
  assert.strictEqual(retargeted.needsConversion, true);

  const edited = clone(ENTRY); edited.body = '<p>changed</p>';
  const changed = await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', edited);
  assert.strictEqual(changed.status, 'changed');
  assert.strictEqual(changed.needsConversion, true);
  assert.strictEqual(changed.changes[0].path, 'body');
  assert.strictEqual(changed.changes[0].newValue, '<p>changed</p>');

  assert.strictEqual((await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', { ...ENTRY, id: 41 })).status, 'new');
  // Entry 99 only present in ignored .elab2arc/sync must be treated as new
  assert.strictEqual((await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', { ...ENTRY, id: 99 })).status, 'new');

  // Corrupt sync.json inside target's elab2arc-metadata/ marks entry invalid-record
  await fsImpl.promises.mkdir(`${gitRoot}/assays/Conflict_41/elab2arc-metadata`, { recursive: true });
  await fsImpl.promises.writeFile(`${gitRoot}/assays/Conflict_41/elab2arc-metadata/sync.json`, '<<<<<<< HEAD\n{}\n=======\n');
  const corrupt = await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', { ...ENTRY, id: 41 }, 'assays/Conflict_41');
  assert.strictEqual(corrupt.status, 'invalid-record');
  assert.strictEqual(corrupt.needsConversion, true);

  // Target folder that points to a regular file (recorded elsewhere) marks entry missing
  const fileTarget = makeRecord({ ...ENTRY, id: 43 }, { targetPath: 'assays/not_a_dir' });
  await fsImpl.promises.mkdir(`${gitRoot}/assays/Holder_43/elab2arc-metadata`, { recursive: true });
  await fsImpl.promises.writeFile(`${gitRoot}/assays/Holder_43/elab2arc-metadata/sync.json`, Sync.serializeRecord(fileTarget));
  await fsImpl.promises.writeFile(`${gitRoot}/assays/not_a_dir`, 'x');
  assert.strictEqual((await Sync.checkEntry(fsImpl, gitRoot, INSTANCE, 'experiment', { ...ENTRY, id: 43 })).status, 'missing');

  // writeRecord must reject escaping/unsafe target paths instead of falling back to .elab2arc/sync
  const escaping = makeRecord({ ...ENTRY, id: 42 }, { targetPath: '../../etc' });
  await assert.rejects(() => Sync.writeRecord(fsImpl, gitRoot, escaping), /Invalid ARC target path/);
}

test('storage on node:fs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-sync-'));
  await storageSuite('node:fs', fs, dir + '/myarc/');
});

test('storage on memfs 3.6 (the browser filesystem)', async () => {
  const mfs = createFsFromVolume(new Volume());
  mfs.mkdirSync('/myarc', { recursive: true });
  await storageSuite('memfs', mfs, '/myarc/');
});

test('collectStatuses: recorded + extra entries, field changes, other instances, unreadable records, retargets', async () => {
  const mfs = createFsFromVolume(new Volume());
  const root = '/arc';
  const e = id => ({ ...clone(ENTRY), id });
  for (const id of [1, 2, 3]) {
    await Sync.writeRecord(mfs, root, Sync.buildRecord({ instance: INSTANCE, entryType: 'experiment', entry: e(id), targetPath: `assays/A${id}` }));
  }
  await Sync.writeRecord(mfs, root, Sync.buildRecord({ instance: 'https://other.example/api/v2/', entryType: 'experiment', entry: e(9), targetPath: 'assays/A9' }));
  await mfs.promises.mkdir(`${root}/assays/A7/elab2arc-metadata`, { recursive: true });
  await mfs.promises.writeFile(`${root}/assays/A7/elab2arc-metadata/sync.json`, '{broken');
  const live = { 1: e(1), 2: { ...e(2), body: 'edited' }, 5: e(5), 7: { ...e(7) } };
  const fetched = [];
  const { rows, invalid } = await Sync.collectStatuses({
    fs: mfs, gitRoot: root, instance: INSTANCE,
    fetchEntry: async (type, id) => { fetched.push(`${type}-${id}`); if (id === 4) throw new Error('HTTP 500'); return live[id] ?? null; },
    extraEntries: [{ type: 'experiment', id: 1 }, { type: 'experiment', id: 5 }, { type: 'experiment', id: 4 }, { type: 'resource', id: 7 }],
    expectedTargetFor: (type, entry) => entry.id === 1 ? 'studies/A1' : `assays/A${entry.id}`
  });
  const byEntry = Object.fromEntries(rows.map(r => [`${r.type} ${r.id}`, r.status]));
  assert.deepStrictEqual(byEntry, {
    'experiment 1': 'retargeted', 'experiment 2': 'changed', 'experiment 3': 'deleted',
    'experiment 9': 'other-instance', 'resource 7': 'invalid-record', 'experiment 5': 'new', 'experiment 4': 'error'
  });
  const changedRow = rows.find(r => r.type === 'experiment' && r.id === 2);
  assert.strictEqual(changedRow.changes[0].path, 'body');
  assert.ok(!fetched.includes('experiment-9'));
  assert.strictEqual(fetched.filter(f => f === 'experiment-1').length, 1);
  assert.deepStrictEqual(invalid.map(i => i.path), ['assays/A7/elab2arc-metadata/sync.json']);
  assert.deepStrictEqual(rows.filter(r => r.needsConversion).map(r => `${r.type} ${r.id}`).sort(),
    ['experiment 1', 'experiment 2', 'experiment 5', 'resource 7']);
});

test('record keeps LLM requested and LLM succeeded apart', () => {
  const r = Sync.buildRecord({ instance: INSTANCE, entryType: 'experiment', entry: ENTRY, targetPath: 'assays/A', llm: false, llmRequested: true });
  assert.strictEqual(r.llm, false);
  assert.strictEqual(r.llmRequested, true);
});

// ---------------------------------------------------------------- classify
test('classify covers every status', () => {
  const rec = makeRecord();
  assert.strictEqual(Sync.classify(null, ENTRY, false), 'new');
  assert.strictEqual(Sync.classify(rec, { ...ENTRY, title: 'Other' }, true), 'changed');
  assert.strictEqual(Sync.classify(rec, { ...ENTRY, title: 'Other' }, false), 'changed');
  assert.strictEqual(Sync.classify(rec, ENTRY, false), 'missing');
  assert.strictEqual(Sync.classify(rec, ENTRY, true), 'unchanged');
  assert.strictEqual(Sync.classify(rec, null, true), 'deleted');
  assert.strictEqual(Sync.classify(null, null, false), 'not-found');
  assert.strictEqual(Sync.classify({ ...rec, schema: 'elab2arc-sync/1', entry: null }, ENTRY, true), 'changed');
  assert.deepStrictEqual(['new', 'changed', 'missing', 'retargeted', 'invalid-record', 'unchanged', 'deleted', 'not-found', 'other-instance', 'error']
    .map(Sync.needsConversion), [true, true, true, true, true, false, false, false, false, false]);
});

// ---------------------------------------------------------------- 4 Git trailers
test('trailers are recognised by real git without duplicate hash trailer', () => {
  const record = makeRecord();
  const message = Sync.appendTrailers('feat: Convert eLabFTW experiment #40 to ARC assay\n\nExperiment: X\nDate: 2026-12-01\n\n', record);
  assert.deepStrictEqual(Sync.parseTrailers(message), {
    'eLabFTW-Entry': 'experiment/40',
    'eLabFTW-Instance': 'https://elab.dataplan.top/',
    'eLabFTW-Modified-At': '2026-09-08 13:14:53',
    'eLabFTW-Target': 'assays/Experiment_1_Bacterial_Cultivation'
  });
  assert.ok(!message.includes('eLabFTW-Fingerprint'));

  const parsed = execFileSync('git', ['interpret-trailers', '--only-trailers', '--only-input'], { input: message }).toString();
  assert.ok(parsed.includes('eLabFTW-Entry: experiment/40'), parsed);
  assert.ok(parsed.includes('eLabFTW-Target: assays/Experiment_1_Bacterial_Cultivation'), parsed);

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-git-'));
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]).toString();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', message);
  assert.strictEqual(git('log', '-1', '--format=%(trailers:key=eLabFTW-Entry,valueonly)').trim(), 'experiment/40');
});

test('a newline in a record value cannot forge a trailer (git agrees)', () => {
  const record = makeRecord();
  record.sourceModifiedAt = '2026-01-01\neLabFTW-Entry: resource/999';
  const message = Sync.appendTrailers('feat: x\n\nbody', record);
  assert.strictEqual(Sync.parseTrailers(message)['eLabFTW-Entry'], 'experiment/40');
  const parsed = execFileSync('git', ['interpret-trailers', '--only-trailers', '--only-input'], { input: message }).toString();
  const entryLines = parsed.split('\n').filter(l => l.startsWith('eLabFTW-Entry:'));
  assert.deepStrictEqual(entryLines, ['eLabFTW-Entry: experiment/40'], parsed);
});

test('trailers without modified_at omit that line', () => {
  const record = makeRecord({ ...ENTRY, modified_at: undefined });
  assert.ok(!Sync.buildTrailers(record).includes('Modified-At'));
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed++;
      console.error(`FAIL ${name}\n     ${error.stack.split('\n').slice(0, 3).join('\n     ')}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
