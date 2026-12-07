// Browser E2E test for the in-browser agentic tool_use mode (ARCtrl + OLS4 + ISA validation + linked ELN)
// running in real Chromium against:
//   1. A scripted OpenAI-compatible tool_calls server + LIVE EBI OLS4 search (proving zero-proxy browser OLS4)
//   2. Live local LLM (thinkingmachines/inkling-2-mini on LM Studio :1234 or oMLX :8082) on real eLabFTW entry #43
//
// All Git pushes go exclusively to a local bare repo (git_http_server.py) - never live DataHUB.
import { test, expect, chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..', '..', '..');
const REPO_PARENT = path.resolve(APP_ROOT, '..');
const PYTHON = process.env.PYTHON || '/opt/homebrew/bin/python3.13';
const ISA_PYTHON = process.env.ISA_PYTHON || path.join(REPO_PARENT, 'isa-api', '.venv', 'bin', 'python3');
const APP_PORT = 8795;
const GIT_PORT = 8796;
const MOCK_LLM_PORT = 8797;
const APP = `http://127.0.0.1:${APP_PORT}/index.html`;
const GIT = `http://127.0.0.1:${GIT_PORT}`;
const LIVE_LLM_BASE = (process.env.AGENTIC_LLM_URL || 'http://127.0.0.1:1234').replace(/\/+$/, '');
const LOCAL_DATAHUB_TOKEN = 'agentic_e2e_token_0123456789';

const servers = [];
let tmp;
let mockLlmServer;
let creds;
let elabHost;

function sh(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
}
function shBuf(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd });
}

function waitForLine(child, text) {
  return new Promise((resolve, reject) => {
    let out = '';
    const onData = (chunk) => {
      out += chunk;
      if (out.includes(text)) resolve();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${out}`)));
  });
}

async function fetchDemoCredentialsInMemory() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('https://nfdi4plants.org/**', (route) => route.abort());
    let target = null;
    page.on('request', (req) => {
      if (req.isNavigationRequest() && req.url().startsWith('https://nfdi4plants.org/')) target = req.url();
    });
    await page.goto('https://e2a.dataplan.top', { waitUntil: 'commit', timeout: 60000 }).catch(() => {});
    for (let i = 0; i < 60 && !target; i++) await page.waitForTimeout(200);
    if (!target) throw new Error('e2a.dataplan.top did not redirect');
    const u = new URL(target);
    return {
      elabtoken: u.searchParams.get('elabtoken'),
      elabURL: u.searchParams.get('elabURL'),
    };
  } finally {
    await browser.close();
  }
}

function createFreshBareArc(repoName) {
  const bare = path.join(tmp, 'root', `${repoName}.git`);
  sh('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  sh('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
  const seed = path.join(tmp, `seed_${repoName}`);
  sh('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), `# ${repoName}\n`);
  for (const dir of ['assays', 'studies', 'workflows', 'runs']) {
    fs.mkdirSync(path.join(seed, dir));
    fs.writeFileSync(path.join(seed, dir, '.gitkeep'), '');
  }
  sh('git', ['add', '-A'], seed);
  sh('git', ['-c', 'user.name=seed', '-c', 'user.email=seed@example.test', 'commit', '-qm', 'Initial ARC'], seed);
  sh('git', ['push', '-q', bare, 'main'], seed);
  fs.rmSync(seed, { recursive: true, force: true });
  return { bare, arcUrl: `${GIT}/${repoName}.git` };
}

function startScriptedToolLlmServer() {
  let reqCount = 0;
  const recordedBodies = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      });
      res.end();
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      recordedBodies.push(parsed);
      reqCount++;
      const headers = {
        'Content-Type': 'text/event-stream',
        'Access-Control-Allow-Origin': '*',
      };
      const sendSse = (chunks) => {
        res.writeHead(200, headers);
        for (const ch of chunks) res.write(`data: ${JSON.stringify(ch)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      };

      const msgs = parsed.messages || [];
      const toolMsgs = msgs.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        // Turn 1: call live OLS4 search (fragmented SSE args)
        sendSse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_ols_1', type: 'function', function: { name: 'ols4_search', arguments: '{"query":"Illumina NovaSeq' } }] }, finish_reason: null }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '","ontology":"obi","rows":3}' } }] }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      } else if (toolMsgs.length === 1) {
        // Turn 2: call isa_validate_draft
        const draft = {
          samples: [{ name: 'SeqSample_1', organism: 'Escherichia coli', characteristics: [{ category: 'strain', value: 'K-12', unit: '', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:83333' }] }],
          protocols: [{ name: 'Illumina NovaSeq Sequencing', description: '2x150 bp paired-end sequencing', inputs: ['SeqSample_1'], parameters: [{ name: 'Loading concentration', value: '200', unit: 'pM', description: 'Library loading concentration' }], outputs: ['SeqSample_1_reads'], dataFiles: [''] }],
        };
        sendSse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_val_1', type: 'function', function: { name: 'isa_validate_draft', arguments: JSON.stringify(draft) } }] }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      } else {
        // Turn 3: submit_extraction
        const finalData = {
          samples: [{ name: 'SeqSample_1', organism: 'Escherichia coli', characteristics: [{ category: 'strain', value: 'K-12', unit: '', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:83333' }] }],
          protocols: [{ name: 'Illumina NovaSeq Sequencing', description: '2x150 bp paired-end sequencing', inputs: ['SeqSample_1'], parameters: [{ name: 'Loading concentration', value: '200', unit: 'pM', description: 'Library loading concentration' }], outputs: ['SeqSample_1_reads'], dataFiles: [''] }],
        };
        sendSse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_sub_1', type: 'function', function: { name: 'submit_extraction', arguments: JSON.stringify(finalData) } }] }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(MOCK_LLM_PORT, '127.0.0.1', () => resolve({ server, recordedBodies, reset: () => { reqCount = 0; recordedBodies.length = 0; } }));
  });
}

async function attachCorsProxy(page) {
  page.on('dialog', (d) => d.dismiss());
  await page.addInitScript(({ gitUrl }) => {
    try {
      window.localStorage.setItem('datahubURL', gitUrl);
      window.localStorage.setItem('datahubAPISuffix', '/api/v4');
      window.localStorage.setItem('llm-refreshed', 'true');
    } catch {}
  }, { gitUrl: GIT });

  await page.route('**/_corsproxy/**', async (route) => {
    const req = route.request();
    const href = req.url();
    const rawTarget = href.slice(href.indexOf('/_corsproxy/') + '/_corsproxy/'.length);
    const target = rawTarget.startsWith('http') ? rawTarget : decodeURIComponent(rawTarget);
    const headers = { ...req.headers() };
    for (const h of ['origin', 'referer', 'host', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-dest']) delete headers[h];
    const resp = await route.fetch({ url: target, method: req.method(), headers, postData: req.postDataBuffer() || undefined, timeout: 0 });
    const bodyBuf = await resp.body();
    const respHeaders = { ...resp.headers() };
    for (const h of ['content-encoding', 'content-length', 'transfer-encoding']) delete respHeaders[h];
    await route.fulfill({ status: resp.status(), headers: respHeaders, body: bodyBuf });
  });
}

async function waitForConversionDone(page, timeoutMs = 10 * 60 * 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = await page.evaluate(() => ({
      result: window._lastConversionResult || null,
      pbar: document.getElementById('pbarLabel')?.innerText || '',
    }));
    if (state.result && /\bDone\b|All conversions complete/.test(state.pbar)) return state;
    await page.waitForTimeout(1000);
  }
  throw new Error('Timed out waiting for conversion');
}

async function validateArcWithIsatools(page, bare, repoName) {
  const treeFiles = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']).split('\n').filter(Boolean);
  const invB64 = shBuf('git', ['-C', bare, 'show', 'main:isa.investigation.xlsx']).toString('base64');
  const assayPaths = treeFiles.filter((f) => /^assays\/[^/]+\/isa\.assay\.xlsx$/.test(f)).sort();
  const assays = assayPaths.map((p) => ({
    assayName: p.split('/')[1],
    xlsxB64: shBuf('git', ['-C', bare, 'show', `main:${p}`]).toString('base64'),
  }));
  const isaJson = await page.evaluate(async ({ invB64In, assaysIn, arcId }) => {
    const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const invWb = await window.Xlsx.fromXlsxBytes(b64ToBytes(invB64In));
    const isa = window.arctrl.XlsxController.Investigation.fromFsWorkbook(invWb);
    if (!Array.from(isa.Studies || []).some((s) => s.Identifier === arcId)) isa.AddStudy(window.arctrl.ArcStudy.init(arcId));
    for (const item of assaysIn) {
      const awb = await window.Xlsx.fromXlsxBytes(b64ToBytes(item.xlsxB64));
      const assay = window.arctrl.XlsxController.Assay.fromFsWorkbook(awb);
      isa.AddAssay(assay);
      isa.RegisterAssay(arcId, assay.Identifier || item.assayName);
    }
    const rawStr = window.arctrl.JsonController.Investigation.toISAJsonString(isa, void 0, true);
    return window.Elab2ArcEnrich.enrichIsaJson(JSON.parse(rawStr));
  }, { invB64In: invB64, assaysIn: assays, arcId: repoName });
  const jsonPath = path.join(tmp, `isa_${repoName}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(isaJson, null, 2));
  const pyOut = execFileSync(ISA_PYTHON, [
    '-c',
    'import json, sys; from isatools import isajson; r = isajson.validate(open(sys.argv[1], encoding="utf-8"), log_level=None); print(json.dumps({"errors": len(r.get("errors", [])), "warnings": len(r.get("warnings", []))}))',
    jsonPath,
  ], { encoding: 'utf8' }).trim();
  return JSON.parse(pyOut);
}

test.beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-agentic-e2e-'));
  fs.mkdirSync(path.join(tmp, 'root'));
  creds = await fetchDemoCredentialsInMemory();
  elabHost = new URL(creds.elabURL).host;

  const appSrv = spawn(PYTHON, [path.join(HERE, 'static_server.py'), '--port', String(APP_PORT), '--root', APP_ROOT], { stdio: ['ignore', 'pipe', 'pipe'] });
  const gitSrv = spawn(PYTHON, [path.join(HERE, 'git_http_server.py'), '--port', String(GIT_PORT), '--root', path.join(tmp, 'root')], { stdio: ['ignore', 'pipe', 'pipe'] });
  servers.push(appSrv, gitSrv);
  await Promise.all([waitForLine(appSrv, 'ready'), waitForLine(gitSrv, 'ready')]);
  mockLlmServer = await startScriptedToolLlmServer();
});

test.afterAll(async () => {
  if (mockLlmServer) mockLlmServer.server.close();
  for (const s of servers) s.kill('SIGTERM');
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test('Agentic mode E2E (scripted tool_calls + LIVE EBI OLS4 + ARCtrl/ISA validation in Chromium)', async ({ browser }) => {
  test.setTimeout(5 * 60 * 1000);
  const repoName = 'agentic_mock';
  const { bare, arcUrl } = createFreshBareArc(repoName);
  mockLlmServer.reset();

  const context = await browser.newContext();
  await context.addInitScript(({ endpoint }) => {
    window.localStorage.setItem('llmApiProvider', 'custom');
    window.localStorage.setItem('llmCustomEndpoint', endpoint);
    window.localStorage.setItem('llmCustomModel', 'scripted-agent-model');
  }, { endpoint: `http://127.0.0.1:${MOCK_LLM_PORT}/v1/chat/completions` });

  const page = await context.newPage();
  try {
    await attachCorsProxy(page);
    const url = `${APP}?elabid=43&elabURL=${creds.elabURL}&elabtoken=${creds.elabtoken}&datahubtoken=${LOCAL_DATAHUB_TOKEN}&targetPath=${encodeURIComponent(`${repoName}/assays`)}&arcURL=${encodeURIComponent(arcUrl)}&datahubURL=${encodeURIComponent(GIT)}&datahubAPISuffix=${encodeURIComponent('/api/v4')}&llmDatamap=true&llmMode=agentic&incrementalSync=true&autoConvert=true#elabftw`;
    await page.goto(url);
    const done = await waitForConversionDone(page);
    expect(done.result.converted).toEqual(['experiment 43']);
    expect(done.result.agentReports?.length).toBe(1);
    const rep = done.result.agentReports[0];
    expect(rep.mode).toBe('agentic');
    expect(rep.turns).toBe(3);
    expect(rep.olsLookups).toBe(1);
    expect(rep.validationOk).toBe(true);

    // Verify LIVE OLS4 response was actually fed back to the LLM in Turn 2
    const turn2ToolMsg = mockLlmServer.recordedBodies[1].messages.find((m) => m.role === 'tool');
    const olsPayload = JSON.parse(turn2ToolMsg.content);
    expect(olsPayload.ok).toBe(true);
    expect(olsPayload.terms.length).toBeGreaterThan(0);

    // Verify zero secret leakage into LLM requests
    const allReqJson = JSON.stringify(mockLlmServer.recordedBodies);
    expect(allReqJson).not.toContain(creds.elabtoken);
    expect(allReqJson).not.toContain(LOCAL_DATAHUB_TOKEN);

    // Verify in-browser validateArcInMemfs AND official Python isa-api
    const inBrowserVal = await page.evaluate((r) => window.Elab2ArcAgent.validateArcInMemfs({ repoRoot: `./${r}` }), repoName);
    expect(inBrowserVal.ok).toBe(true);
    expect(inBrowserVal.errorCount).toBe(0);
    const isaApiVal = await validateArcWithIsatools(page, bare, repoName);
    expect(isaApiVal.errors).toBe(0);
  } finally {
    await context.close();
  }
});

test('Agentic mode E2E with LIVE local model (LM Studio Inkling-2-Mini) on Experiment #43', async ({ browser }) => {
  test.setTimeout(10 * 60 * 1000);
  let liveModel = null;
  try {
    const r = await fetch(`${LIVE_LLM_BASE}/v1/models`);
    if (r.ok) {
      const d = await r.json();
      const chat = (d.data || []).find((m) => m.id && !/embed/i.test(m.id));
      if (chat) liveModel = chat.id;
    }
  } catch {}
  test.skip(!liveModel, `No live local LLM found at ${LIVE_LLM_BASE}`);

  const repoName = 'agentic_live';
  const { bare, arcUrl } = createFreshBareArc(repoName);
  const context = await browser.newContext();
  await context.addInitScript(({ endpoint, model }) => {
    window.localStorage.setItem('llmApiProvider', 'custom');
    window.localStorage.setItem('llmCustomEndpoint', endpoint);
    window.localStorage.setItem('llmCustomModel', model);
  }, { endpoint: `${LIVE_LLM_BASE}/v1/chat/completions`, model: liveModel });

  const page = await context.newPage();
  try {
    await attachCorsProxy(page);
    const url = `${APP}?elabid=43&elabURL=${creds.elabURL}&elabtoken=${creds.elabtoken}&datahubtoken=${LOCAL_DATAHUB_TOKEN}&targetPath=${encodeURIComponent(`${repoName}/assays`)}&arcURL=${encodeURIComponent(arcUrl)}&datahubURL=${encodeURIComponent(GIT)}&datahubAPISuffix=${encodeURIComponent('/api/v4')}&llmDatamap=true&llmMode=agentic&incrementalSync=true&autoConvert=true#elabftw`;
    await page.goto(url);
    const done = await waitForConversionDone(page);
    expect(done.result.converted).toEqual(['experiment 43']);
    expect(done.result.agentReports?.length).toBe(1);
    console.log(`[Agentic Live E2E] model=${liveModel} report=${JSON.stringify(done.result.agentReports[0])}`);

    const inBrowserVal = await page.evaluate((r) => window.Elab2ArcAgent.validateArcInMemfs({ repoRoot: `./${r}` }), repoName);
    expect(inBrowserVal.ok).toBe(true);
    const isaApiVal = await validateArcWithIsatools(page, bare, repoName);
    expect(isaApiVal.errors).toBe(0);
  } finally {
    await context.close();
  }
});
