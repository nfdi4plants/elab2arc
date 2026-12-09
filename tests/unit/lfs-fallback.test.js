// Phase A: a failed Git LFS upload must not drop the file from the commit.
//
// The real core script is loaded here (with a minimal window/document stub, the way
// the browser loads it) so the test exercises the shipped gitAddAll(), not a copy of
// it: js/git.js is the bundled isomorphic-git, memfs is the browser filesystem, and
// GitLFSService is stubbed so addFileWithLFS always fails the way a host whose LFS
// batch API rejects the token does (the local git server answers 501).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

// --- load the app the way the browser does -----------------------------------
const { Volume, createFsFromVolume } = require(path.join(APP_JS, 'node_modules', 'memfs'));
const mfs = createFsFromVolume(new Volume());

globalThis.window = globalThis; // the core reads window.FS, window.GitLFSService, ...
globalThis.self = globalThis;     // the UMD bundle (js/git.js) attaches to `self`
globalThis.location = { origin: 'http://localhost:8080', href: 'http://localhost:8080/' };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
globalThis.document = {
  addEventListener() {},
  removeEventListener() {},
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, setAttribute() {}, addEventListener() {} }),
  body: { appendChild() {}, classList: { add() {} } },
  documentElement: { style: {} },
};
globalThis.bootstrap = { Modal: class { constructor() {} show() {} hide() {} }, Tooltip: class {}, Toast: class {} };
globalThis.TurndownService = class {
  constructor() {}
  turndown() { return ''; }
  keep() {}
  remove() {}
  addRule() {}
};
globalThis.FS = { fs: mfs };

const realLog = console.log;
const realInfo = console.info;
const realWarn = console.warn;
console.log = () => {};
console.info = () => {};
console.warn = () => {};
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'git.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'http-proxy-service.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'git-commit-push-service.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'elab2arc-core20260504.js'), 'utf8'));
console.log = realLog;
console.info = realInfo;
console.warn = realWarn;

const git = globalThis.git;
const gitAddAll = globalThis.gitAddAll;
assert.strictEqual(typeof gitAddAll, 'function', 'core script exposes gitAddAll()');

// --- helpers -----------------------------------------------------------------
const LFS_ERROR = 'LFS batch API returned 501';

function stubLFSService(error = LFS_ERROR) {
  globalThis.GitLFSService = {
    isInDatasetDirectory: (filepath) => filepath.split('/').includes('dataset'),
    addFileWithLFS: async () => { throw new Error(error); },
  };
}

async function makeRepo(dir, files) {
  await git.init({ fs: mfs, dir, defaultBranch: 'main' });
  for (const [name, content] of Object.entries(files)) {
    await mfs.promises.mkdir(path.posix.dirname(`${dir}/${name}`), { recursive: true });
    await mfs.promises.writeFile(`${dir}/${name}`, content);
  }
}

// Collect the toasts the app shows while gitAddAll() runs.
function captureWarnings() {
  const warnings = [];
  const original = globalThis.showWarningToast;
  globalThis.showWarningToast = (message) => warnings.push(message);
  return {
    warnings,
    restore() { globalThis.showWarningToast = original; },
  };
}

// The oid of the tree a commit points at.
async function commitTreeOid(dir, sha) {
  const commit = await git.readCommit({ fs: mfs, dir, oid: sha });
  return commit.commit.tree;
}

// Walk the tree to the blob oid of a path (the file may sit in a subdirectory).
async function findBlobOid(dir, treeOid, pathParts) {
  const tree = await git.readTree({ fs: mfs, dir, oid: treeOid });
  for (const entry of tree.tree) {
    if (entry.type === 'tree') {
      const found = await findBlobOid(dir, entry.oid, pathParts.slice(1));
      if (found) return found;
    } else if (entry.path === pathParts[0]) {
      return entry.oid;
    }
  }
  return null;
}

// --- tests -------------------------------------------------------------------
const tests = [
  ['a failed LFS upload falls back to a plain git.add', async () => {
    stubLFSService();
    const dir = '/arc-lfs-fallback';
    await makeRepo(dir, { 'dataset/README.elab2arc.md': '# dataset\n' });

    const toast = captureWarnings();
    let result;
    try {
      result = await gitAddAll(dir, {
        url: 'http://127.0.0.1:9/repo.git',
        auth: 'Basic dGVzdA==',
        corsProxy: 'http://127.0.0.1:9/_corsproxy',
      });
    } finally {
      toast.restore();
    }

    assert.deepStrictEqual(result.added, ['dataset/README.elab2arc.md'], 'the dataset file is staged');
    assert.deepStrictEqual(result.deleted, []);

    // The file is really in the index, not just reported: [path, HEAD, WORKDIR, STAGE].
    const matrix = await git.statusMatrix({ fs: mfs, dir });
    const entry = matrix.find(([p]) => p === 'dataset/README.elab2arc.md');
    assert.ok(entry, 'the dataset file shows up in the status matrix');
    assert.strictEqual(entry[3], 2, 'the dataset file is staged in the index');

    // And the committed content is the real file, not an LFS pointer.
    const sha = await git.commit({
      fs: mfs,
      dir,
      author: { name: 'elab2arc', email: 'elab@dataplan.top' },
      message: 'test: dataset file survives a failed LFS upload',
    });
    const files = await git.listFiles({ fs: mfs, dir, ref: sha });
    assert.ok(files.includes('dataset/README.elab2arc.md'), 'the dataset file is in the committed tree');
    const blobOid = await findBlobOid(dir, await commitTreeOid(dir, sha), ['dataset', 'README.elab2arc.md']);
    assert.ok(blobOid, 'the committed tree holds the dataset file');
    const blob = await git.readBlob({ fs: mfs, dir, oid: blobOid });
    assert.ok(new TextDecoder().decode(blob.blob).includes('# dataset'), 'the committed file keeps its real content');

    assert.strictEqual(toast.warnings.length, 1, 'exactly one warning is shown');
    assert.ok(toast.warnings[0].includes('dataset/README.elab2arc.md'), 'the warning names the file');
    assert.ok(/without Git LFS/.test(toast.warnings[0]), 'the warning says the file was committed without LFS');
  }],

  ['one warning lists every file committed without LFS', async () => {
    stubLFSService();
    const dir = '/arc-lfs-fallback-many';
    await makeRepo(dir, {
      'dataset/README.elab2arc.md': '# dataset\n',
      'dataset/measurements.tsv': 'a\tb\n',
    });

    const toast = captureWarnings();
    try {
      await gitAddAll(dir, {
        url: 'http://127.0.0.1:9/repo.git',
        auth: 'Basic dGVzdA==',
        corsProxy: 'http://127.0.0.1:9/_corsproxy',
      });
    } finally {
      toast.restore();
    }

    assert.strictEqual(toast.warnings.length, 1, 'exactly one warning is shown for both files');
    assert.ok(toast.warnings[0].includes('dataset/README.elab2arc.md'), 'the warning names the first file');
    assert.ok(toast.warnings[0].includes('dataset/measurements.tsv'), 'the warning names the second file');
  }],

  ['a failing plain git.add still only logs', async () => {
    stubLFSService();
    const dir = '/arc-lfs-fallback-broken';
    await makeRepo(dir, { 'dataset/broken.bin': 'x' });

    // Make the plain fallback add fail as well.
    const realGit = globalThis.git;
    globalThis.git = new Proxy(realGit, {
      get(target, prop) {
        if (prop === 'add') {
          return async (opts) => {
            if (opts.filepath === 'dataset/broken.bin') throw new Error('disk full');
            return target.add(opts);
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const toast = captureWarnings();
    let result;
    try {
      result = await gitAddAll(dir, {
        url: 'http://127.0.0.1:9/repo.git',
        auth: 'Basic dGVzdA==',
        corsProxy: 'http://127.0.0.1:9/_corsproxy',
      });
    } finally {
      toast.restore();
      globalThis.git = realGit;
    }

    assert.deepStrictEqual(result.added, [], 'the file is not staged');
    assert.deepStrictEqual(toast.warnings, [], 'no warning is shown for a file that could not be added at all');
  }],
];

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n     ${error.stack}`); }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
