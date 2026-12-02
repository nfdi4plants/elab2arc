// Git round trip for canonical-JSON incremental sync using isomorphic-git + microdiff + daff:
// convert -> canonical entry + ISA JSON snapshot + 4 trailers committed -> later run diffs
// directly against HEAD (native git diff shows exact field & cell edits without duplicate SHA-256).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');
globalThis.self = globalThis;
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'git.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'vendor', 'daff.min.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'vendor', 'microdiff.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'sync-state-20261130.js'), 'utf8'));
const git = globalThis.git;
const Sync = globalThis.Elab2ArcSync;
const { Volume, createFsFromVolume } = require(path.join(APP_JS, 'node_modules', 'memfs'));

const INSTANCE = 'https://elab.dataplan.top/api/v2/';
const author = { name: 'elab2arc', email: 'elab@dataplan.top' };
const entry = (id, body, temp = '37') => ({
  id, elabid: `e-${id}`, title: `Experiment ${id}`, body, metadata: null,
  fullname: 'Jane Doe', firstname: 'Jane', lastname: 'Doe', team_name: 'Lab',
  modified_at: '2026-12-01 10:00:00', uploads: [], _temp: temp
});

async function convert(fsImpl, dir, e) {
  const target = `assays/Experiment_${e.id}`;
  await fsImpl.promises.mkdir(`${dir}/${target}/protocols`, { recursive: true });
  await fsImpl.promises.writeFile(`${dir}/${target}/protocols/protocol.md`, e.body);
  await git.add({ fs: fsImpl, dir, filepath: `${target}/protocols/protocol.md` });
  const isa = {
    type: 'assay',
    metadata: { Identifier: `Experiment_${e.id}`, Title: e.title },
    sheets: { samples: [['Source Name', 'Parameter [Temp]'], ['S1', e._temp || '37']] }
  };
  const record = Sync.buildRecord({ instance: INSTANCE, entryType: 'experiment', entry: e, targetPath: target, isa, tool: 'elab2ARC vTEST' });
  const recordPath = await Sync.writeRecord(fsImpl, dir, record);
  await git.add({ fs: fsImpl, dir, filepath: recordPath });
  const message = Sync.appendTrailers(`feat: Convert eLabFTW experiment #${e.id} to ARC assay\n\nExperiment: ${e.title}\nDate: 2026-12-01`, record);
  return { sha: await git.commit({ fs: fsImpl, dir, author, message }), recordPath, record };
}

async function statuses(fsImpl, dir, entries) {
  const out = {};
  for (const e of entries) out[e.id] = (await Sync.checkEntry(fsImpl, dir, INSTANCE, 'experiment', e)).status;
  return out;
}

async function scenario(fsImpl, dir) {
  await git.init({ fs: fsImpl, dir, defaultBranch: 'main' });
  const run1 = [entry(40, 'v1', '37'), entry(41, 'v1', '37')];
  for (const e of run1) await convert(fsImpl, dir, e);

  // Second run: 40 edited (body + cell temp 37 -> 30), 41 untouched, 42 new.
  const live = [entry(40, 'v2', '30'), entry(41, 'v1', '37'), entry(42, 'v1', '37')];
  assert.deepStrictEqual(await statuses(fsImpl, dir, live), { 40: 'changed', 41: 'unchanged', 42: 'new' });

  const check40 = await Sync.checkEntry(fsImpl, dir, INSTANCE, 'experiment', live[0]);
  assert.deepStrictEqual(check40.changes, [{ type: 'CHANGE', path: 'body', oldValue: 'v1', newValue: 'v2' }]);

  const converted = [];
  for (const e of live) {
    if ((await Sync.checkEntry(fsImpl, dir, INSTANCE, 'experiment', e)).needsConversion) {
      await convert(fsImpl, dir, e);
      converted.push(e.id);
    }
  }
  assert.deepStrictEqual(converted, [40, 42]);
  assert.deepStrictEqual(await statuses(fsImpl, dir, live), { 40: 'unchanged', 41: 'unchanged', 42: 'unchanged' });

  const log = await git.log({ fs: fsImpl, dir });
  assert.deepStrictEqual(log.map(c => Sync.parseTrailers(c.commit.message)['eLabFTW-Entry']),
    ['experiment/42', 'experiment/40', 'experiment/41', 'experiment/40']);

  const { records, invalid } = await Sync.readAllRecords(fsImpl, dir);
  assert.deepStrictEqual(invalid, []);
  assert.deepStrictEqual(records.map(r => r.source.id).sort(), [40, 41, 42]);
  const syncPaths = [
    'assays/Experiment_40/elab2arc-metadata/sync.json',
    'assays/Experiment_41/elab2arc-metadata/sync.json',
    'assays/Experiment_42/elab2arc-metadata/sync.json'
  ];
  const matrix = await git.statusMatrix({ fs: fsImpl, dir, filepaths: syncPaths });
  assert.ok(matrix.length === 3 && matrix.every(([, h, w, s]) => h === 1 && w === 1 && s === 1), JSON.stringify(matrix));
}

const tests = [
  ['memfs 3.6 + bundled isomorphic-git (browser setup)', async () => {
    const mfs = createFsFromVolume(new Volume());
    await scenario(mfs, '/arc');
  }],
  ['node fs + bundled isomorphic-git, inspected with native git diff & log', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-roundtrip-'));
    await scenario(fs, dir);
    const cli = (...args) => execFileSync('git', ['-C', dir, ...args]).toString().trim();
    assert.strictEqual(cli('status', '--porcelain'), '', 'clean tree');
    const sync40 = 'assays/Experiment_40/elab2arc-metadata/sync.json';
    const commits40 = cli('log', '--format=%H', '--', sync40).split('\n');
    assert.strictEqual(commits40.length, 2);
    // Native git diff directly shows both the ELN body change and the Excel cell temp change!
    const diff40 = cli('diff', commits40[1], commits40[0], '--', sync40);
    assert.ok(diff40.includes('-    "body": "v1"') && diff40.includes('+    "body": "v2"'), diff40);
    assert.ok(diff40.includes('"37"') && diff40.includes('"30"'), diff40);
    // Semantic daff diff across the two stored ISA snapshots confirms 37 -> 30 on cell Temp
    const recOld = JSON.parse(cli('show', `${commits40[1]}:${sync40}`));
    const recNew = JSON.parse(cli('show', `${commits40[0]}:${sync40}`));
    const isaD = Sync.diffIsa(recOld.isa, recNew.isa);
    assert.strictEqual(isaD.cellChanges[0].oldValue, '37');
    assert.strictEqual(isaD.cellChanges[0].newValue, '30');
    assert.ok(cli('log', '--format=%(trailers:key=eLabFTW-Entry,valueonly,separator=%x2C)').includes('experiment/41'));
  }]
];

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n     ${error.stack}`); }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
