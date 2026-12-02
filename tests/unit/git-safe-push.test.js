// Safe push: when somebody else committed to the ARC in the meantime, the push must
// merge their changes instead of overwriting them. Runs against a real bare repository
// served over HTTP (tests/e2e/sync/git_http_server.py) with the app's own bundled
// isomorphic-git (js/git.js) on memfs, the way the browser does it.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const net = require('net');
const { execFileSync, spawn } = require('child_process');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');
globalThis.self = globalThis; // the UMD bundle attaches to `self`
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'git.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'git-safe-push-20261130.js'), 'utf8'));
const git = globalThis.git;
const SafePush = globalThis.Elab2ArcGitPush;
const { Volume, createFsFromVolume } = require(path.join(APP_JS, 'node_modules', 'memfs'));
const http = require('isomorphic-git/http/node');

const PYTHON = process.env.PYTHON || '/opt/homebrew/bin/python3.13';
const GIT_SERVER = path.resolve(__dirname, '..', 'e2e', 'sync', 'git_http_server.py');
const author = { name: 'elab2arc', email: 'elab@dataplan.top' };

function sh(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
}

function freePort() {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startGitServer(root) {
  const port = await freePort();
  const child = spawn(PYTHON, [GIT_SERVER, '--root', root, '--port', String(port)]);
  await new Promise((resolve, reject) => {
    let out = '';
    const onData = chunk => { out += chunk; if (out.includes('git server ready')) resolve(); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', code => reject(new Error(`git server exited (${code}): ${out}`)));
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

// A bare repository with one commit, as the DataHUB would have it.
function makeBareRepo(root, name, files) {
  const bare = path.join(root, `${name}.git`);
  sh('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  sh('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
  const seed = path.join(root, `${name}-seed`);
  sh('git', ['init', '-q', '-b', 'main', seed]);
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(seed, file), content);
  sh('git', ['add', '-A'], seed);
  sh('git', ['-c', 'user.name=seed', '-c', 'user.email=s@s', 'commit', '-qm', 'seed'], seed);
  sh('git', ['push', '-q', bare, 'main'], seed);
  return bare;
}

// Somebody else commits to the same branch, with the git CLI (not with isomorphic-git).
function commitOnServer(root, name, bare, files, message) {
  const work = path.join(root, `${name}-other`);
  if (!fs.existsSync(work)) sh('git', ['clone', '-q', bare, work]);
  sh('git', ['-C', work, 'config', 'user.name', 'other']);
  sh('git', ['-C', work, 'config', 'user.email', 'other@example.test']);
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(work, file), content);
  sh('git', ['add', '-A'], work);
  sh('git', ['-C', work, 'commit', '-qm', message]);
  sh('git', ['-C', work, 'push', '-q', 'origin', 'main']);
}

// The clone the app makes: shallow (depth 1), single branch, on memfs.
async function cloneLikeTheApp(url, dir) {
  const mfs = createFsFromVolume(new Volume());
  await git.clone({ fs: mfs, http, dir, url, ref: 'main', singleBranch: true, depth: 1 });
  return mfs;
}

async function commitLocally(mfs, dir, files, message) {
  for (const [file, content] of Object.entries(files)) {
    const full = `${dir}/${file}`;
    await mfs.promises.mkdir(path.posix.dirname(full), { recursive: true });
    await mfs.promises.writeFile(full, content);
    await git.add({ fs: mfs, dir, filepath: file });
  }
  return git.commit({ fs: mfs, dir, author, message });
}

const remoteLog = (bare) => sh('git', ['-C', bare, 'log', '--format=%s', 'main']).split('\n');
const remoteFiles = (bare) => sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n');

const tests = [
  ['the server moved on: the push merges the remote changes and keeps both commits', async (ctx) => {
    const bare = makeBareRepo(ctx.root, 'arc', { 'README.md': '# arcarc\n' });
    const mfs = await cloneLikeTheApp(`${ctx.base}/arc.git`, '/arc');
    await commitLocally(mfs, '/arc', { 'assays/entry-a.txt': 'A\n' }, 'feat: entry A');

    // While we were converting, somebody else committed to the same branch.
    commitOnServer(ctx.root, 'arc', bare, { 'other.txt': 'B\n' }, 'feat: entry B');

    // The push must not be forced: record how git.push is called.
    // (The bundled git exports its functions as getters, so it cannot be patched in
    // place - the module gets a copy of it with a recording push.)
    const pushCalls = [];
    const gitSpy = Object.assign({}, git, {
      push: args => { pushCalls.push(args); return git.push(args); }
    });
    const result = await SafePush.pushWithoutForce({
      git: gitSpy, fs: mfs, http, dir: '/arc', ref: 'main', author,
      onAuth: () => ({ username: 'oauth2', password: 'token' })
    });

    assert.ok(pushCalls.length >= 2, `the rejected push is retried (calls: ${pushCalls.length})`);
    assert.ok(pushCalls.every(call => call.force === undefined), 'no push may be forced');
    assert.ok(result && result.ok, 'the push succeeded');

    // Nothing was lost: the server has both commits and both files.
    const log = remoteLog(bare);
    assert.ok(log.includes('feat: entry A'), `the local commit is on the server: ${log}`);
    assert.ok(log.includes('feat: entry B'), `the other commit is on the server: ${log}`);
    const files = remoteFiles(bare);
    assert.ok(files.includes('assays/entry-a.txt'), `the converted file is on the server: ${files}`);
    assert.ok(files.includes('other.txt'), `the other file is on the server: ${files}`);

    // The local worktree and index match the merge commit, so that the file the other
    // person added is not dropped by the next commit.
    const matrix = await git.statusMatrix({ fs: mfs, dir: '/arc' });
    assert.ok(matrix.every(([, head, workdir, stage]) => head === 1 && workdir === 1 && stage === 1),
      `the worktree is in sync with the merge commit: ${JSON.stringify(matrix)}`);
    assert.ok(await mfs.promises.readFile('/arc/other.txt', 'utf8'), 'the other file is in the worktree');
  }],

  ['the same file changed on both sides: nothing is pushed and the conflict is reported', async (ctx) => {
    const bare = makeBareRepo(ctx.root, 'conflict', { 'shared.txt': 'base\n' });
    const mfs = await cloneLikeTheApp(`${ctx.base}/conflict.git`, '/arc');
    await commitLocally(mfs, '/arc', { 'shared.txt': 'local\n' }, 'feat: local change');

    // The same file, the same lines, changed by somebody else.
    commitOnServer(ctx.root, 'conflict', bare, { 'shared.txt': 'remote\n' }, 'feat: remote change');

    let error = null;
    try {
      await SafePush.pushWithoutForce({
        git, fs: mfs, http, dir: '/arc', ref: 'main', author,
        onAuth: () => ({ username: 'oauth2', password: 'token' })
      });
    } catch (e) {
      error = e;
    }
    assert.ok(error, 'the conflict is reported instead of being pushed');
    assert.match(error.message, /changed on the server/i, `the message names the conflict: ${error.message}`);
    assert.match(error.message, /nothing was overwritten/i, `the message says nothing was overwritten: ${error.message}`);
    assert.strictEqual(error.code, 'Elab2ArcPushConflict');

    // The server still has the other person's commit, unchanged.
    assert.strictEqual(sh('git', ['-C', bare, 'show', 'main:shared.txt']), 'remote');
    const log = remoteLog(bare);
    assert.ok(log.includes('feat: remote change'), `the remote commit is still there: ${log}`);
    assert.ok(!log.includes('feat: local change'), `the conflicting commit was not pushed: ${log}`);
    assert.strictEqual(log.length, 2, `the server has no merge commit: ${log}`);
  }],

  ['nobody else committed: the push is a plain fast-forward', async (ctx) => {
    const bare = makeBareRepo(ctx.root, 'ff', { 'README.md': '# ff\n' });
    const mfs = await cloneLikeTheApp(`${ctx.base}/ff.git`, '/arc');
    await commitLocally(mfs, '/arc', { 'assays/entry-a.txt': 'A\n' }, 'feat: entry A');

    await SafePush.pushWithoutForce({
      git, fs: mfs, http, dir: '/arc', ref: 'main', author,
      onAuth: () => ({ username: 'oauth2', password: 'token' })
    });

    const log = remoteLog(bare);
    assert.deepStrictEqual(log, ['feat: entry A', 'seed'], 'the commit is on the server, without a merge commit');
    assert.ok(remoteFiles(bare).includes('assays/entry-a.txt'));
  }],

  ['the error of a rejected push is recognised as "not a fast-forward"', async (ctx) => {
    const bare = makeBareRepo(ctx.root, 'detect', { 'README.md': '# detect\n' });
    const mfs = await cloneLikeTheApp(`${ctx.base}/detect.git`, '/arc');
    await commitLocally(mfs, '/arc', { 'assays/entry-a.txt': 'A\n' }, 'feat: entry A');
    commitOnServer(ctx.root, 'detect', bare, { 'other.txt': 'B\n' }, 'feat: entry B');

    let rejection = null;
    try {
      await git.push({ fs: mfs, http, dir: '/arc', remote: 'origin', ref: 'main',
        onAuth: () => ({ username: 'oauth2', password: 'token' }) });
    } catch (e) {
      rejection = e;
    }
    assert.ok(rejection, 'the plain push is rejected');
    assert.strictEqual(rejection.code, 'PushRejectedError');
    assert.strictEqual(rejection.data.reason, 'not-fast-forward');
    assert.ok(SafePush.isNotFastForward(rejection), 'the rejection is recognised');
    assert.ok(!SafePush.isNotFastForward(new Error('some other problem')));
    // The server can refuse the update itself when it moved on in the meantime.
    const serverRefusal = Object.assign(new Error('refs/heads/main: non-fast-forward'), { code: 'GitPushError' });
    assert.ok(SafePush.isNotFastForward(serverRefusal), 'the refusal of the server is recognised');
    assert.ok(!SafePush.isNotFastForward(Object.assign(new Error('refs/heads/main: permission denied'), { code: 'GitPushError' })));
  }],

  ['the core never forces a push', async () => {
    const core = fs.readFileSync(path.join(APP_JS, 'elab2arc-core20260504.js'), 'utf8');
    const forced = core.split('\n')
      .map((line, number) => [number + 1, line])
      .filter(([, line]) => /force\s*:\s*true/.test(line));
    assert.deepStrictEqual(forced, [], `no push may be forced: ${JSON.stringify(forced)}`);
  }]
];

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-safepush-'));
  const root = path.join(tmp, 'root');
  fs.mkdirSync(root);
  const server = await startGitServer(root);
  const ctx = { root, base: server.base };
  let failed = 0;
  try {
    for (const [name, fn] of tests) {
      try {
        await fn(ctx);
        console.log(`ok   ${name}`);
      } catch (error) {
        failed++;
        console.error(`FAIL ${name}\n     ${error.stack}`);
      }
    }
  } finally {
    server.child.kill();
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
