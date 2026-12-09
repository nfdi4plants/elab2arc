import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const git = require('isomorphic-git');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const _wsReq = require(path.join(ROOT, 'js', 'modules', 'arc-workspace-manager.js'));
const Workspace = _wsReq && _wsReq.createWorkspaceManager ? _wsReq : globalThis.Elab2ArcWorkspace;

const _gitReq = require(path.join(ROOT, 'js', 'modules', 'git-datahub-service.js'));
const GitService = _gitReq && _gitReq.probeRemoteArcHead ? _gitReq : globalThis.Elab2ArcGitService;

test('ArcWorkspaceManager: LRU eviction respects maxEntries and never evicts a write-locked workspace', () => {
  const mgr = Workspace.createWorkspaceManager({ maxEntries: 2 });
  mgr.setCached('arc-a', { arcKey: 'arc-a', arcName: 'a', gitUrl: 'https://g/a.git', vol: { id: 'a' }, headOid: '1', records: [], invalid: [], clonedAt: 1 });
  mgr.setCached('arc-b', { arcKey: 'arc-b', arcName: 'b', gitUrl: 'https://g/b.git', vol: { id: 'b' }, headOid: '2', records: [], invalid: [], clonedAt: 2 });

  // Lock arc-a so even though it is the oldest entry, arc-b gets evicted instead
  const lease = mgr.acquireWriteLock('arc-a', 'conversion');
  assert.equal(mgr.isWriteLocked('arc-a'), true);
  assert.equal(mgr.getWriteLockOwner('arc-a'), 'conversion');

  mgr.setCached('arc-c', { arcKey: 'arc-c', arcName: 'c', gitUrl: 'https://g/c.git', vol: { id: 'c' }, headOid: '3', records: [], invalid: [], clonedAt: 3 });
  assert.equal(mgr.has('arc-a'), true, 'Locked workspace must not be evicted');
  assert.equal(mgr.has('arc-b'), false, 'Oldest unlocked workspace should be evicted');
  assert.equal(mgr.has('arc-c'), true);

  // Concurrent write lock on arc-a fails with WORKSPACE_LOCKED
  assert.throws(() => mgr.acquireWriteLock('arc-a', 'reclone'), (err) => err && err.code === 'WORKSPACE_LOCKED');

  // Releasing lock (idempotent) frees arc-a for next writer
  lease.release();
  lease.release();
  assert.equal(mgr.isWriteLocked('arc-a'), false);
});

test('ArcWorkspaceManager: withWriteLock always releases lock even when callback throws', async () => {
  const mgr = Workspace.createWorkspaceManager();
  await assert.rejects(
    () => mgr.withWriteLock('arc-err', 'conversion', async () => {
      assert.equal(mgr.isWriteLocked('arc-err'), true);
      throw new Error('simulated failure');
    }),
    /simulated failure/
  );
  assert.equal(mgr.isWriteLocked('arc-err'), false);
});

test('ArcWorkspaceManager: cleanDirectory removes ONLY target ARC and preserves sibling ARC directories', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-ws-clean-'));
  const prevCwd = process.cwd();
  try {
    process.chdir(tmpRoot);
    fs.mkdirSync('arc-alpha/.git', { recursive: true });
    fs.writeFileSync('arc-alpha/README.md', '# Alpha');
    fs.mkdirSync('arc-beta/assays/exp1', { recursive: true });
    fs.writeFileSync('arc-beta/assays/exp1/isa.assay.xlsx', 'keep me');

    assert.equal(Workspace.hasGitRepo(fs, 'arc-alpha'), true);
    assert.equal(Workspace.cleanDirectory(fs, 'arc-alpha'), true);

    assert.equal(fs.existsSync('arc-alpha'), false, 'Target ARC should be removed');
    assert.equal(fs.existsSync('arc-beta/assays/exp1/isa.assay.xlsx'), true, 'Sibling ARC must stay untouched');
    // Traversal paths are safely refused
    assert.equal(Workspace.cleanDirectory(fs, '../escape'), false);
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('ArcWorkspaceManager: readHeadOid resolves real git commit SHA and returns empty string on empty repo', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-ws-head-'));
  const prevCwd = process.cwd();
  try {
    process.chdir(tmpDir);
    await git.init({ fs, dir: 'repo1', defaultBranch: 'main' });
    assert.equal(await Workspace.readHeadOid(fs, 'repo1', git), '');

    fs.writeFileSync('repo1/README.md', 'hello');
    await git.add({ fs, dir: 'repo1', filepath: 'README.md' });
    const sha = await git.commit({
      fs,
      dir: 'repo1',
      author: { name: 'Tester', email: 'test@example.org' },
      message: 'init'
    });
    assert.equal(await Workspace.readHeadOid(fs, 'repo1', git), sha);
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GitDatahubService: probeRemoteArcHead handles GitLab commits, GitLab 404+empty_repo, and GitHub 409 empty repo', async () => {
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    res.setHeader('Content-Type', 'application/json');
    if (url.includes('/projects/team%2Fpopulated/repository/commits')) {
      res.end(JSON.stringify([{ id: 'deadbeef1234567890' }]));
      return;
    }
    if (url.includes('/projects/team%2Fempty-gl/repository/commits')) {
      res.statusCode = 404;
      res.end(JSON.stringify({ message: '404 Tree Not Found' }));
      return;
    }
    if (url.endsWith('/projects/team%2Fempty-gl')) {
      res.end(JSON.stringify({ id: 42, empty_repo: true }));
      return;
    }
    if (url.includes('/repos/octo/empty-gh/commits')) {
      res.statusCode = 409;
      res.end(JSON.stringify({ message: 'Git Repository is empty.' }));
      return;
    }
    if (url.includes('/repos/octo/populated-gh/commits')) {
      res.end(JSON.stringify([{ sha: 'cafebabe9876543210' }]));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ message: 'not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {any} */ (server.address());
  const apiBase = `http://127.0.0.1:${port}/api/v4`;

  try {
    const glPop = await GitService.probeRemoteArcHead({
      gitUrl: 'https://git.nfdi4plants.org/team/populated.git',
      accessToken: 'tok',
      apiBase,
      isGitHub: false,
      fetchFn: fetch
    });
    assert.deepEqual(glPop, { ok: true, empty: false, headOid: 'deadbeef1234567890' });

    const glEmpty = await GitService.probeRemoteArcHead({
      gitUrl: 'https://git.nfdi4plants.org/team/empty-gl.git',
      accessToken: 'tok',
      apiBase,
      isGitHub: false,
      fetchFn: fetch
    });
    assert.deepEqual(glEmpty, { ok: true, empty: true, headOid: 'EMPTY_REPO' });

    const ghEmpty = await GitService.probeRemoteArcHead({
      gitUrl: 'https://github.com/octo/empty-gh.git',
      accessToken: 'tok',
      apiBase,
      isGitHub: true,
      fetchFn: fetch
    });
    assert.deepEqual(ghEmpty, { ok: true, empty: true, headOid: 'EMPTY_REPO' });

    const ghPop = await GitService.probeRemoteArcHead({
      gitUrl: 'https://github.com/octo/populated-gh.git',
      accessToken: 'tok',
      apiBase,
      isGitHub: true,
      fetchFn: fetch
    });
    assert.deepEqual(ghPop, { ok: true, empty: false, headOid: 'cafebabe9876543210' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GitDatahubService: cloneRepository falls back main -> master, never switches backup proxy on empty repo, and initializes verified 0-commit repo', async () => {
  // Case 1: main missing, master succeeds (and switchToBackupProxy is NEVER called)
  let backupSwitches = 0;
  const refsTried = [];
  const resMaster = await GitService.cloneRepository({
    fs: {},
    http: {},
    dir: 'legacy-arc',
    gitUrl: 'https://git.nfdi4plants.org/u/legacy-arc.git',
    accessToken: 'tok',
    initialProxy: 'https://proxy.test',
    useProxy: true,
    getProxy: () => 'https://proxy.test',
    switchToBackupProxy: () => { backupSwitches++; return true; },
    git: {
      clone: async ({ ref }) => {
        refsTried.push(ref);
        if (ref === 'main') throw new Error('Could not find main');
      }
    }
  });
  assert.deepEqual(refsTried, ['main', 'master']);
  assert.equal(backupSwitches, 0, 'Missing branch must NOT trigger backup proxy switch');
  assert.equal(resMaster.branch, 'master');
  assert.equal(resMaster.empty, false);

  // Case 2: 0-commit empty repo with allowEmptyRepo: true returns { empty: true } cleanly without switching proxy
  backupSwitches = 0;
  const resEmptySilent = await GitService.cloneRepository({
    fs: {},
    http: {},
    dir: 'new-arc',
    gitUrl: 'https://git.nfdi4plants.org/u/new-arc.git',
    accessToken: 'tok',
    initialProxy: 'https://proxy.test',
    useProxy: true,
    allowEmptyRepo: true,
    silent: true,
    switchToBackupProxy: () => { backupSwitches++; return true; },
    git: {
      clone: async ({ ref }) => { throw new Error(`Could not find ${ref}`); }
    }
  });
  assert.equal(resEmptySilent.empty, true);
  assert.equal(backupSwitches, 0);

  // Case 3: 0-commit empty repo with allowEmptyRepo: false verifies via API and runs git.init + addRemote
  let inited = false;
  let remoteAdded = '';
  const resEmptyInit = await GitService.cloneRepository({
    fs: {},
    http: {},
    dir: 'new-arc',
    gitUrl: 'https://git.nfdi4plants.org/u/new-arc.git',
    accessToken: 'tok',
    initialProxy: 'https://proxy.test',
    useProxy: true,
    allowEmptyRepo: false,
    silent: false,
    apiBase: 'https://git.nfdi4plants.org/api/v4',
    fetchFn: async () => /** @type {any} */ ({ ok: true, status: 200, json: async () => [] }),
    switchToBackupProxy: () => { backupSwitches++; return true; },
    git: {
      clone: async ({ ref }) => { throw new Error(`Could not find ${ref}`); },
      init: async () => { inited = true; },
      addRemote: async ({ url }) => { remoteAdded = url; }
    }
  });
  assert.equal(resEmptyInit.empty, true);
  assert.equal(resEmptyInit.initialized, true);
  assert.equal(inited, true);
  assert.equal(remoteAdded, 'https://git.nfdi4plants.org/u/new-arc.git');
  assert.equal(backupSwitches, 0);

  // Case 4: Real network error DOES switch to proxy/backup proxy
  let proxyUsed = [];
  const resNetFallback = await GitService.cloneRepository({
    fs: {},
    http: {},
    dir: 'net-arc',
    gitUrl: 'https://custom.gitlab.org/u/net-arc.git',
    accessToken: 'tok',
    initialProxy: undefined,
    useProxy: false,
    getProxy: () => 'https://proxy.test',
    switchToBackupProxy: () => false,
    git: {
      clone: async ({ corsProxy }) => {
        proxyUsed.push(corsProxy || 'direct');
        if (!corsProxy) throw new Error('Failed to fetch (CORS)');
      }
    }
  });
  assert.deepEqual(proxyUsed, ['direct', 'https://proxy.test']);
  assert.equal(resNetFallback.via, 'proxy');
});

test('GitDatahubService: verifyLocalMatchesRemoteHead detects up-to-date vs behind local clone', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-verify-head-'));
  const prevCwd = process.cwd();
  try {
    process.chdir(tmpDir);
    await git.init({ fs, dir: 'arc1', defaultBranch: 'main' });
    fs.writeFileSync('arc1/README.md', 'v1');
    await git.add({ fs, dir: 'arc1', filepath: 'README.md' });
    const localSha = await git.commit({
      fs,
      dir: 'arc1',
      author: { name: 'T', email: 't@example.org' },
      message: 'v1'
    });

    const upToDate = await GitService.verifyLocalMatchesRemoteHead({
      fs,
      git,
      dir: 'arc1',
      gitUrl: 'https://git.nfdi4plants.org/u/arc1.git',
      accessToken: 'tok',
      apiBase: 'https://git.nfdi4plants.org/api/v4',
      fetchFn: async () => /** @type {any} */ ({ ok: true, status: 200, json: async () => [{ id: localSha }] })
    });
    assert.equal(upToDate.matches, true);
    assert.equal(upToDate.behind, false);

    const behind = await GitService.verifyLocalMatchesRemoteHead({
      fs,
      git,
      dir: 'arc1',
      gitUrl: 'https://git.nfdi4plants.org/u/arc1.git',
      accessToken: 'tok',
      apiBase: 'https://git.nfdi4plants.org/api/v4',
      fetchFn: async () => /** @type {any} */ ({ ok: true, status: 200, json: async () => [{ id: '9999999999999999' }] })
    });
    assert.equal(behind.matches, false);
    assert.equal(behind.behind, true);
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GitDatahubService: createFreshGitFsHandle isolates isomorphic-git WeakMap index cache per clone', () => {
  const sharedPromises = { readFile: async () => '' };
  const vol = { promises: sharedPromises, existsSync: () => true };
  const h1 = GitService.createFreshGitFsHandle(vol);
  const h2 = GitService.createFreshGitFsHandle(vol);
  assert.notEqual(h1, vol);
  assert.notEqual(h1, h2);
  assert.equal(h1.promises, sharedPromises);
  assert.equal(h2.promises, sharedPromises);
  assert.equal(Object.getOwnPropertyDescriptor(h1, 'promises')?.enumerable, true);
});
