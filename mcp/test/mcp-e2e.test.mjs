// End-to-end test of the elab2ARC MCP server with a real MCP client over stdio.
// Everything is local: the app is served from this repository, the ARC is a bare git repo
// behind git_http_server.py, eLabFTW is elabftw_mock_server.py, and the server runs with
// ELAB2ARC_MCP_OFFLINE=1 so the browser cannot reach any other host.
//
// Verifies: protocol revision 2026-07-28 is negotiated; tools and annotations; the skill is
// served through the MCP Skills extension and verifies; list -> check -> convert -> edit ->
// check -> incremental convert -> check, with the resulting git history inspected by git itself.
//
// Run: cd mcp && npm test
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_DIR = path.resolve(HERE, '..');
const APP_ROOT = path.resolve(MCP_DIR, '..');
const HARNESS = path.join(APP_ROOT, 'tests', 'e2e', 'sync');
const PYTHON = process.env.PYTHON || '/opt/homebrew/bin/python3.13';
const [APP_PORT, GIT_PORT, ELAB_PORT] = [8785, 8786, 8787];
const GIT = `http://127.0.0.1:${GIT_PORT}`;
const ARC_URL = `${GIT}/mcparc.git`;
const TARGET = 'mcparc/assays';
const LONG = { timeout: 30 * 60 * 1000 };
const ELAB_TOKEN = '1-' + 'cd'.repeat(32);
const DATAHUB_TOKEN = 'mcp_test_token_0123456789';
const allResultTexts = []; // every tool result, checked for leaked tokens at the end

const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-mcp-e2e-'));
const bare = path.join(tmp, 'root', 'mcparc.git');
const notebookFile = path.join(tmp, 'notebook.json');
const children = [];

const entry = (id, title, body) => ({
  id, elabid: `20261130-${id}`, title, body, metadata: null, fullname: 'Jane Doe', firstname: 'Jane',
  lastname: 'Doe', orcid: null, team_name: 'MCP Lab', userid: 1, modified_at: '2026-11-30 09:00:00',
  created_at: '2026-11-30 09:00:00', date: '2026-11-30', uploads: [], tags_decoded: [], type: 'experiments',
  page: 'experiments'
});
const notebook = {
  users: [{ userid: 1, fullname: 'Jane Doe', email: 'jane@example.test' }],
  experiments: {
    201: entry(201, 'Seed germination', '<p>Sterilise seeds, stratify 3 d at 4 °C.</p>'),
    202: entry(202, 'Root length assay', '<p>Measure primary root length on day 7.</p>'),
    // A notebook title that happens to contain a credential must never reach the model.
    299: entry(299, `Notes, key ${'1-' + 'cd'.repeat(32)}`, '<p>scratch</p>')
  },
  items: {}
};
// Atomic replace: the mock re-reads the file on every request and must never see half a file.
const saveNotebook = () => {
  fs.writeFileSync(`${notebookFile}.tmp`, JSON.stringify(notebook));
  fs.renameSync(`${notebookFile}.tmp`, notebookFile);
};

const serverOutput = new Map(); // child -> everything it printed (http.server logs each request line)
function start(args, readyText) {
  const child = spawn(PYTHON, ['-u', ...args]);
  children.push(child);
  serverOutput.set(child, '');
  return new Promise((resolve, reject) => {
    let out = '';
    const onData = d => { out += d; serverOutput.set(child, serverOutput.get(child) + d); if (out.includes(readyText)) resolve(child); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', code => reject(new Error(`${args[0]} exited (${code}): ${out}`)));
  });
}

function seedArc() {
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  sh('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  sh('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
  const seed = path.join(tmp, 'seed');
  sh('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), '# mcparc\n');
  for (const dir of ['assays', 'studies', 'workflows', 'runs']) {
    fs.mkdirSync(path.join(seed, dir));
    fs.writeFileSync(path.join(seed, dir, '.gitkeep'), '');
  }
  sh('git', ['add', '-A'], seed);
  sh('git', ['-c', 'user.name=seed', '-c', 'user.email=s@s', 'commit', '-qm', 'Initial ARC'], seed);
  sh('git', ['push', '-q', bare, 'main'], seed);
}

const steps = [];
const step = (name, fn) => steps.push([name, fn]);
let client;
let serverParams;
const call = async (name, args, on = client) => {
  const result = await on.callTool({ name, arguments: args }, LONG);
  allResultTexts.push(JSON.stringify(result));
  return result;
};
const statusOf = rows => Object.fromEntries(rows.map(r => [r.entry, r.status]));

step('negotiates MCP protocol revision 2026-07-28', async () => {
  assert.equal(client.getNegotiatedProtocolVersion(), '2026-07-28');
  assert.equal(client.getServerVersion()?.name, 'elab2arc');
});

step('a 2025-era client (default handshake) is still served', async () => {
  const legacy = new Client({ name: 'elab2arc-mcp-legacy', version: '1.0.0' });
  await legacy.connect(new StdioClientTransport({ ...serverParams, stderr: 'ignore' }));
  try {
    assert.equal(legacy.getNegotiatedProtocolVersion(), '2025-11-25');
    const { tools } = await legacy.listTools();
    assert.equal(tools.length, 6);
    const listed = await call('list_elabftw_entries', { type: 'experiment' }, legacy);
    assert.ok(!listed.isError, JSON.stringify(listed.content));
    assert.deepEqual(listed.structuredContent.entries.map(e => e.id).sort(), [201, 202, 299]);
  } finally {
    await legacy.close();
  }
});

step('lists the six tools with honest annotations (including SwateDB-default search_ontology_term)', async () => {
  const { tools } = await client.listTools();
  const byName = Object.fromEntries(tools.map(t => [t.name, t]));
  assert.deepEqual(Object.keys(byName).sort(), ['check_arc_changes', 'convert_entries', 'list_elabftw_entries', 'ols4_search_term', 'search_ontology_term', 'validate_arc_isa']);
  assert.equal(byName.check_arc_changes.annotations.readOnlyHint, true);
  assert.equal(byName.list_elabftw_entries.annotations.readOnlyHint, true);
  assert.equal(byName.search_ontology_term.annotations.readOnlyHint, true);
  assert.equal(byName.ols4_search_term.annotations.readOnlyHint, true);
  assert.equal(byName.validate_arc_isa.annotations.readOnlyHint, true);
  assert.equal(byName.convert_entries.annotations.readOnlyHint, false);
  assert.equal(byName.convert_entries.annotations.destructiveHint, true);
  for (const tool of tools) assert.ok(tool.outputSchema, `${tool.name} declares an output schema`);
});

step('serves the elab2arc-sync skill through the MCP Skills extension (digest-verified)', async () => {
  const skills = new SkillsClient(client);
  assert.equal(skills.supported, true);
  const listing = await skills.list();
  assert.equal(listing.skills.length, 1);
  const file = await skills.read(listing.skills[0]);
  assert.equal(file.verified, true);
  assert.equal(file.frontmatter.name, 'elab2arc-sync');
  assert.match(file.body, /check_arc_changes/);
});

step('list_elabftw_entries', async () => {
  const result = await call('list_elabftw_entries', { type: 'experiment' });
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.deepEqual(result.structuredContent.entries.map(e => e.id).sort(), [201, 202, 299]);
  assert.equal(result.structuredContent.entries.find(e => e.id === 299).title, 'Notes, key ***');
});

step('a call cancelled while queued does not disturb the running one', async () => {
  const first = client.callTool({ name: 'list_elabftw_entries', arguments: {} }, LONG);
  const controller = new AbortController();
  const second = client.callTool({ name: 'list_elabftw_entries', arguments: {} }, { ...LONG, signal: controller.signal });
  controller.abort();
  await assert.rejects(second);
  const result = await first;
  allResultTexts.push(JSON.stringify(result));
  assert.ok(!result.isError, JSON.stringify(result.content));
});

step('a consent value that could never unlock the app is refused at startup', async () => {
  const bad = new Client({ name: 'elab2arc-mcp-badenv', version: '1.0.0' });
  await assert.rejects(bad.connect(new StdioClientTransport({
    ...serverParams, stderr: 'ignore', env: { ...serverParams.env, ELAB2ARC_MCP_LLM_CONSENT: 'together' }
  })));
});

step('check_arc_changes on a fresh ARC: both entries are new', async () => {
  const result = await call('check_arc_changes', { arc_url: ARC_URL, target_path: TARGET, experiments: [201, 202] });
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.deepEqual(statusOf(result.structuredContent.rows), { 'experiment 201': 'new', 'experiment 202': 'new' });
  assert.deepEqual(result.structuredContent.needs_conversion, { experiments: [201, 202], resources: [] });
});

step('convert_entries converts both and pushes records + trailers', async () => {
  const result = await call('convert_entries', { arc_url: ARC_URL, target_path: TARGET, experiments: [201, 202] });
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.deepEqual(result.structuredContent.converted, ['experiment 201', 'experiment 202']);
  assert.deepEqual(result.structuredContent.skipped_unchanged, []);
  assert.deepEqual(result.structuredContent.failed, []);
  const entries = sh('git', ['-C', bare, 'log', '--format=%(trailers:key=eLabFTW-Entry,valueonly,separator=%x2C)', 'main'])
    .split('\n').filter(Boolean);
  assert.deepEqual(entries.sort(), ['experiment/201', 'experiment/202']);
  const syncFiles = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main'])
    .split('\n').filter(p => p.endsWith('/elab2arc-metadata/sync.json'));
  assert.equal(syncFiles.length, 2, `expected 2 per-folder elab2arc-metadata/sync.json files, got ${JSON.stringify(syncFiles)}`);
  assert.ok(!sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).includes('.elab2arc/sync/'),
    'no legacy .elab2arc/sync/ directory should be written');
  assert.equal(sh('git', ['-C', bare, 'log', '--format=%s', 'main']).split('\n').filter(s => s.startsWith('chore: initialize Git LFS')).length, 1,
    'the LFS setup commit is made once, not on every clone');
});

step('after an edit in eLabFTW only the edited entry is reported and re-converted', async () => {
  notebook.experiments[202].body = '<p>Measure primary and lateral root length on day 7.</p>';
  saveNotebook();
  const check = await call('check_arc_changes', { arc_url: ARC_URL, target_path: TARGET });
  assert.deepEqual(statusOf(check.structuredContent.rows), { 'experiment 201': 'unchanged', 'experiment 202': 'changed' });
  assert.deepEqual(check.structuredContent.needs_conversion.experiments, [202]);
  const changedRow = check.structuredContent.rows.find(r => r.id === 202);
  assert.ok(Array.isArray(changedRow.changes) && changedRow.changes.some(c => c.path === 'body'), 'changed row reports field-level diff');

  const head = sh('git', ['-C', bare, 'rev-parse', 'main']);
  const result = await call('convert_entries', { arc_url: ARC_URL, target_path: TARGET, experiments: [201, 202], only_changed: true });
  assert.deepEqual(result.structuredContent.converted, ['experiment 202']);
  assert.deepEqual(result.structuredContent.skipped_unchanged, ['experiment 201']);
  const touched = sh('git', ['-C', bare, 'diff', '--name-only', head, 'main']);
  assert.match(touched, /Root_length_assay\/elab2arc-metadata\/sync\.json/);
  assert.doesNotMatch(touched, /Seed_germination/);

  const after = await call('check_arc_changes', { arc_url: ARC_URL, target_path: TARGET });
  assert.deepEqual(statusOf(after.structuredContent.rows), { 'experiment 201': 'unchanged', 'experiment 202': 'unchanged' });
});

step('search_ontology_term and legacy ols4_search_term return typed offline responses when ELAB2ARC_MCP_OFFLINE=1', async () => {
  const primary = await call('search_ontology_term', { query: 'Arabidopsis thaliana', ontology: 'ncbitaxon', limit: 5 });
  assert.ok(!primary.isError, JSON.stringify(primary.content));
  assert.equal(primary.structuredContent.ok, false);
  assert.equal(primary.structuredContent.source, 'swatedb');
  assert.equal(primary.structuredContent.fallback_used, false);
  assert.match(primary.structuredContent.error || '', /offline/i);
  assert.deepEqual(primary.structuredContent.terms, []);

  const legacyAlias = await call('ols4_search_term', { query: 'temperature', ontology: 'pato', limit: 5, source: 'ols4' });
  assert.ok(!legacyAlias.isError, JSON.stringify(legacyAlias.content));
  assert.equal(legacyAlias.structuredContent.ok, false);
  assert.equal(legacyAlias.structuredContent.source, 'ols4');
  assert.match(legacyAlias.structuredContent.error || '', /offline/i);
  assert.deepEqual(legacyAlias.structuredContent.terms, []);
});

step('validate_arc_isa validates the converted ARC in memfs via ARCtrl + structural checks', async () => {
  const result = await call('validate_arc_isa', { arc_url: ARC_URL, target_path: TARGET });
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.equal(result.structuredContent.ok, true, JSON.stringify(result.structuredContent.errors));
  assert.equal(result.structuredContent.errorCount, 0);
  assert.ok(result.structuredContent.checkedFiles.includes('isa.investigation.xlsx'));
  assert.ok(result.structuredContent.checkedFiles.some(f => f.endsWith('/isa.assay.xlsx')));
});

step('an ARC on a host the DataHUB token is not meant for is refused', async () => {
  const head = sh('git', ['-C', bare, 'rev-parse', 'main']);
  for (const bad of ['https://evil.example/x/arc.git', 'file:///etc/passwd', `${GIT}/<img src=x onerror=alert(1)>.git`, 'http://user:pw@127.0.0.1:8786/mcparc.git']) {
    let refused = false;
    try {
      refused = (await call('check_arc_changes', { arc_url: bad, target_path: TARGET })).isError === true;
    } catch (_) {
      refused = true;
    }
    assert.ok(refused, bad);
  }
  for (const badPath of ['mcparc/../x', 'mcparc/<b>', '../etc']) {
    let refused = false;
    try {
      refused = (await call('check_arc_changes', { arc_url: ARC_URL, target_path: badPath })).isError === true;
    } catch (_) {
      refused = true;
    }
    assert.ok(refused, badPath);
  }
  assert.equal(sh('git', ['-C', bare, 'rev-parse', 'main']), head);
});

step('llm=true is refused unless the operator consented to the cloud LLM', async () => {
  const result = await call('convert_entries', { arc_url: ARC_URL, target_path: TARGET, experiments: [201], llm: true });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /ELAB2ARC_MCP_LLM_CONSENT/);
});

step('an unreachable app gives a clean error without credentials', async () => {
  const broken = new Client({ name: 'elab2arc-mcp-broken', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  await broken.connect(new StdioClientTransport({
    ...serverParams, stderr: 'ignore', env: { ...serverParams.env, ELAB2ARC_APP_URL: 'http://127.0.0.1:9/index.html' }
  }));
  try {
    const result = await call('list_elabftw_entries', {}, broken);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /elab2ARC error/);
  } finally {
    await broken.close();
  }
});

step('invalid arguments are rejected before anything runs', async () => {
  const head = sh('git', ['-C', bare, 'rev-parse', 'main']);
  let rejected = false;
  try {
    const result = await call('convert_entries', { arc_url: ARC_URL, target_path: TARGET });
    rejected = result.isError === true;
  } catch (_) {
    rejected = true;
  }
  assert.ok(rejected, 'convert_entries without any ID must fail');
  assert.equal(sh('git', ['-C', bare, 'rev-parse', 'main']), head);
});

(async () => {
  let failed = 0;
  try {
    seedArc();
    saveNotebook();
    await start([path.join(HARNESS, 'git_http_server.py'), '--root', path.dirname(bare), '--port', String(GIT_PORT)], 'git server ready');
    await start([path.join(HARNESS, 'elabftw_mock_server.py'), '--notebook', notebookFile, '--port', String(ELAB_PORT), '--token', ELAB_TOKEN], 'elabftw mock ready');
    const appServer = await start([path.join(HARNESS, 'static_server.py'), '--root', APP_ROOT, '--port', String(APP_PORT)], 'static server ready');

    const stderrLog = path.join(MCP_DIR, 'test-output', 'server-stderr.log');
    fs.mkdirSync(path.dirname(stderrLog), { recursive: true });
    serverParams = {
      command: process.execPath,
      args: [path.join(MCP_DIR, 'server.mjs')],
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME,
        ELAB2ARC_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
        ELABFTW_URL: `http://127.0.0.1:${ELAB_PORT}/api/v2/`,
        ELABFTW_TOKEN: ELAB_TOKEN,
        DATAHUB_TOKEN: DATAHUB_TOKEN,
        DATAHUB_URL: GIT,
        DATAHUB_API_SUFFIX: '/api/v4',
        ELAB2ARC_MCP_OFFLINE: '1',
        ELAB2ARC_MCP_DEBUG: process.env.ELAB2ARC_MCP_DEBUG || ''
      },
      stderr: 'pipe'
    };
    const transport = new StdioClientTransport(serverParams);
    const stderr = fs.createWriteStream(stderrLog);
    transport.stderr?.pipe(stderr);
    // Pinned: modern era at exactly 2026-07-28, no fallback to the 2025 handshake.
    client = new Client({ name: 'elab2arc-mcp-e2e', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    await client.connect(transport);

    for (const [name, fn] of steps) {
      try {
        await fn();
        console.log(`ok   ${name}`);
      } catch (error) {
        failed++;
        console.error(`FAIL ${name}\n     ${error.stack}`);
      }
    }
    await client.close();

    // Standing check over everything the server returned or logged.
    const stderrText = fs.readFileSync(stderrLog, 'utf8');
    const appRequests = serverOutput.get(appServer);
    assert.match(appRequests, /"path": "\/index\.html"/, 'the app server log (path, Referer, Cookie per request) is captured');
    // The app's referrer policy is no-referrer: no request to its host carries a Referer.
    assert.doesNotMatch(appRequests, /"referer": "http/, 'no request sends a Referer');
    for (const [label, text] of [['tool results', allResultTexts.join('\n')], ['server stderr', stderrText],
      ['requests to the app web server', appRequests]]) {
      for (const secret of [ELAB_TOKEN, DATAHUB_TOKEN]) {
        if (text.includes(secret)) {
          failed++;
          console.error(`FAIL a token appeared in the ${label}`);
        }
      }
    }
    console.log(`checked ${allResultTexts.length} tool results, the MCP server log and every request to the app web server: no token present`);
  } catch (error) {
    failed++;
    console.error(`FAIL setup: ${error.stack}`);
  } finally {
    for (const child of children) child.kill();
  }
  console.log(`\n${steps.length - failed}/${steps.length} passed`);
  process.exit(failed ? 1 : 0);
})();
