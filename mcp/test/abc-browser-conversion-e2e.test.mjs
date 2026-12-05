// Real end-to-end conversion test across ALL THREE browser-first BYO-agent paths:
//   - Path B: Standalone normal browser via production https://mcp.dataplan.top/mcp
//             `build_elab2arc_url` (?confirmConvert=true + #dmp=<base64url> + localhost callback)
//   - Path A: External agent attached via Chrome DevTools MCP / Playwright MCP (`window.Elab2ArcMCP.*`)
//   - Path C: Native W3C WebMCP (`navigator.modelContext` 10 registered tools)
//
// Uses real bare Git HTTP server (git_http_server.py), real mock eLabFTW (elabftw_mock_server.py),
// real local OpenAI-compatible tool_use mock LLM, real browser memfs + ARCtrl + ExcelJS +
// isomorphic-git push, AND live production https://mcp.dataplan.top/mcp (v3.3.0)!
//
// Run: cd mcp && node test/abc-browser-conversion-e2e.test.mjs

import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_DIR = path.resolve(HERE, '..');
const APP_ROOT = path.resolve(MCP_DIR, '..');
const HARNESS = path.join(APP_ROOT, 'tests', 'e2e', 'sync');
const PYTHON = process.env.PYTHON || '/opt/homebrew/bin/python3.13';
const PROD_MCP = process.env.DATAPLAN_MCP_URL || 'https://mcp.dataplan.top/mcp';

const [APP_PORT, GIT_PORT, ELAB_PORT] = [8891, 8892, 8893];
const APP_BASE = `http://127.0.0.1:${APP_PORT}/index.html`;
const GIT_BASE = `http://127.0.0.1:${GIT_PORT}`;
const ARC_URL = `${GIT_BASE}/abcarc.git`;
const ELAB_URL = `http://127.0.0.1:${ELAB_PORT}/api/v2/`;
const TARGET = 'abcarc/assays';
const ELAB_TOKEN = '1-' + 'ef'.repeat(32);
const DATAHUB_TOKEN = 'abc_test_datahub_token_987654321';

const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2a-abc-e2e-'));
const bare = path.join(tmp, 'root', 'abcarc.git');
const notebookFile = path.join(tmp, 'notebook.json');
const children = [];

const entry = (id, title, body) => ({
  id, elabid: `20261205-${id}`, title, body, metadata: null, fullname: 'Jane Doe', firstname: 'Jane',
  lastname: 'Doe', orcid: '0000-0001-2345-6789', team_name: 'Plant Lab', userid: 1,
  modified_at: '2026-12-05 08:00:00', created_at: '2026-12-05 08:00:00', date: '2026-12-05',
  uploads: [], tags_decoded: [], type: 'experiments', page: 'experiments'
});

const notebook = {
  users: [{ userid: 1, fullname: 'Jane Doe', email: 'jane@fz-juelich.de' }],
  experiments: {
    301: entry(301, 'Arabidopsis Seed Germination', '<p>Grow Arabidopsis thaliana Col-0 in greenhouse growth chamber at 22 C under drought stress.</p>'),
    302: entry(302, 'Wheat RNA-seq Drought Assay', '<p>Extract RNA with TRIzol from Triticum aestivum leaf tissue and run paired-end Illumina NovaSeq RNA-seq.</p>'),
    303: entry(303, `Phenotyping notes ${ELAB_TOKEN}`, '<p>Measure rosette area on day 14.</p>')
  },
  items: {}
};
fs.writeFileSync(notebookFile, JSON.stringify(notebook));

function startPython(args, readyText) {
  const child = spawn(PYTHON, ['-u', ...args]);
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = '';
    const onData = d => {
      out += d;
      if (out.includes(readyText)) resolve(child);
    };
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
  fs.writeFileSync(path.join(seed, 'README.md'), '# abcarc\n');
  fs.writeFileSync(path.join(seed, 'LICENSE'), 'CC-BY-4.0\n');
  for (const dir of ['assays', 'studies', 'workflows', 'runs']) {
    fs.mkdirSync(path.join(seed, dir));
    fs.writeFileSync(path.join(seed, dir, '.gitkeep'), '');
  }
  sh('git', ['add', '-A'], seed);
  sh('git', ['-c', 'user.name=seed', '-c', 'user.email=s@s', 'commit', '-qm', 'Initial ARC'], seed);
  sh('git', ['push', '-q', bare, 'main'], seed);
}

// Local mock OpenAI-compatible LLM (records prompts to verify DMP guidance reached Elab2ArcAgent!)
const llmPrompts = [];
const llmServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, institution');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    const msgs = body.messages || [];
    const userMsg = msgs.find(m => m.role === 'user')?.content || '';
    llmPrompts.push(userMsg);

    const isWheat = /Triticum|RNA-seq/i.test(userMsg);
    const extraction = isWheat ? {
      samples: [{
        name: 'Wheat_1',
        organism: 'Triticum aestivum',
        characteristics: [
          { category: 'Organism', value: 'Triticum aestivum', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:4565' },
          { category: 'Organism part', value: 'leaf', termSource: 'PO', termAccession: 'PO:0025034' }
        ]
      }],
      protocols: [{
        name: 'RNA Sequencing',
        inputs: ['Wheat_1'],
        outputs: ['Wheat_1_RNA'],
        parameters: [
          { name: 'nucleic acid extraction', value: 'TRIzol' },
          { name: 'library layout', value: 'paired-end' },
          { name: 'instrument model', value: 'Illumina NovaSeq 6000' }
        ],
        factors: [{ name: 'Treatment', value: 'drought stress' }]
      }],
      assayMetadata: {
        measurementType: { name: 'transcription profiling', termSource: 'OBI', termAccession: 'OBI:0000424' },
        technologyType: { name: 'nucleotide sequencing', termSource: 'OBI', termAccession: 'OBI:0000626' }
      }
    } : {
      samples: [{
        name: 'Col0_1',
        organism: 'Arabidopsis thaliana',
        characteristics: [
          { category: 'Organism', value: 'Arabidopsis thaliana', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:3702' },
          { category: 'Genotype', value: 'Col-0' },
          { category: 'Growth facility', value: 'greenhouse', termSource: 'AGRO', termAccession: 'AGRO:00000363' }
        ]
      }],
      protocols: [{
        name: 'Growth',
        inputs: ['Col0_1'],
        outputs: ['Col0_1_grown'],
        parameters: [{ name: 'Temperature', value: '22', unit: 'degree Celsius' }],
        factors: [{ name: 'Treatment', value: 'drought stress' }]
      }]
    };

    const reply = {
      id: 'chatcmpl-mock',
      model: 'mock-agent-model',
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'tc_submit_1',
            type: 'function',
            function: { name: 'submit_extraction', arguments: JSON.stringify(extraction) }
          }]
        }
      }]
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
});

// Ephemeral localhost callback listener (simulating standalone Claude Code / Codex / Antigravity CLI)
const callbacks = [];
const cbServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    try { callbacks.push(JSON.parse(raw)); } catch (_) {}
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
});

async function seedBrowserSession(context, llmEndpoint, withWebMcp = false) {
  await context.addInitScript(({ elabUrl, elabToken, datahubUrl, datahubToken, llmUrl, enableWebMcp }) => {
    window.localStorage.setItem('instance', elabUrl);
    window.localStorage.setItem('elab2arc_elabtoken', elabToken);
    window.localStorage.setItem('datahubURL', datahubUrl);
    window.localStorage.setItem('datahubAPISuffix', '/api/v4');
    window.localStorage.setItem('elab2arc_datahubtoken', datahubToken);
    window.localStorage.setItem('llm-refreshed', 'true');
    window.localStorage.setItem('llmCloudConsent_community', 'true');
    window.localStorage.setItem('llmApiProvider', 'custom');
    window.localStorage.setItem('llmCustomEndpoint', llmUrl);
    window.localStorage.setItem('llmCustomModel', 'mock-agent-model');
    if (enableWebMcp) {
      window.__webMcpTools = [];
      Object.defineProperty(navigator, 'modelContext', {
        configurable: true,
        value: {
          registerTool(tool) { window.__webMcpTools.push(tool); }
        }
      });
    }
  }, {
    elabUrl: ELAB_URL,
    elabToken: ELAB_TOKEN,
    datahubUrl: GIT_BASE,
    datahubToken: DATAHUB_TOKEN,
    llmUrl: llmEndpoint,
    enableWebMcp: withWebMcp
  });
}

let browser;
try {
  seedArc();
  await new Promise(r => llmServer.listen(0, '127.0.0.1', r));
  await new Promise(r => cbServer.listen(0, '127.0.0.1', r));
  const llmEndpoint = `http://127.0.0.1:${llmServer.address().port}/v1/chat/completions`;
  const cbUrl = `http://127.0.0.1:${cbServer.address().port}/cb`;

  await startPython([path.join(HARNESS, 'static_server.py'), '--root', APP_ROOT, '--port', String(APP_PORT)], 'static server ready');
  await startPython([path.join(HARNESS, 'git_http_server.py'), '--root', path.dirname(bare), '--port', String(GIT_PORT)], 'git server ready');
  await startPython([path.join(HARNESS, 'elabftw_mock_server.py'), '--notebook', notebookFile, '--port', String(ELAB_PORT), '--token', ELAB_TOKEN], 'elabftw mock ready');

  browser = await chromium.launch({
    headless: true,
    args: ['--disable-features=BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks']
  });

  // =========================================================================
  // PATH B: Standalone normal browser — URL from LIVE https://mcp.dataplan.top/mcp
  //         `build_elab2arc_url` + #dmp=<base64url> + user confirms + localhost callback
  // =========================================================================
  {
    const rpcResp = await fetch(PROD_MCP, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: {
          name: 'build_elab2arc_url',
          arguments: {
            action: 'convert',
            app_base_url: APP_BASE,
            elab_url: ELAB_URL,
            arc_url: ARC_URL,
            target_path: TARGET,
            experiments: [301],
            only_changed: true,
            llm: true,
            llm_mode: 'agentic',
            dataplan_dmp: {
              replace: { $_PROJECTNAME: 'Path B Arabidopsis Study', $_GRANTID: 'DFG-PATH-B' },
              checkbox: {
                checkbox_1: { checked: ['check_dataplant'], unchecked: [] },
                checkbox_3: { checked: ['check_miappe'], unchecked: [] }
              }
            },
            callback_url: cbUrl,
            callback_nonce: 'path-b-conv-301'
          },
          _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
        }
      })
    });
    const rpc = await rpcResp.json();
    assert.equal(rpc.result.isError, false, JSON.stringify(rpc));
    const launchUrl = rpc.result.structuredContent.url;
    assert.ok(launchUrl.includes('confirmConvert=true'));
    assert.ok(launchUrl.includes('#elabftw&dmp='));

    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedBrowserSession(ctx, llmEndpoint, false);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => d.dismiss());

    await page.goto(launchUrl, { waitUntil: 'domcontentloaded' });
    const modal = page.locator('#confirmConvertModal');
    await modal.waitFor({ state: 'visible', timeout: 60000 });
    await page.waitForFunction(() => {
      const el = document.getElementById('confirmConvertModal');
      const inst = window.bootstrap?.Modal.getInstance(el);
      return el.classList.contains('show') && inst && !inst._isTransitioning;
    });

    // Address bar must have stripped #dmp= and callback=
    const cleanHref = await page.evaluate(() => window.location.href);
    assert.ok(!cleanHref.includes('dmp=') && !cleanHref.includes('callback='), `address bar not scrubbed: ${cleanHref}`);

    // User clicks "Confirm & Start Conversion" in their normal browser
    await modal.getByRole('button', { name: /Confirm/i }).click();
    await page.waitForFunction(() => Boolean(window._lastConversionResult), { timeout: 120000 });
    // Wait briefly for callback POST to settle
    await page.waitForFunction(() => (document.getElementById('statusAgentFeedbackNotice')?.innerText || '').includes('Feedback sent to local agent'), { timeout: 15000 });

    assert.equal(callbacks.length, 1, 'Expected 1 localhost callback after Path B conversion');
    assert.equal(callbacks[0].event_type, 'convert_entries');
    assert.equal(callbacks[0].nonce, 'path-b-conv-301');
    assert.deepEqual(callbacks[0].result.converted, ['experiment 301'], `Path B callback result: ${JSON.stringify(callbacks[0])}`);
    assert.equal(callbacks[0].result.ok, true);
    assert.ok(callbacks[0].result.arc_isa_profile_summary.assays >= 1);
    assert.ok(!JSON.stringify(callbacks[0]).includes(ELAB_TOKEN) && !JSON.stringify(callbacks[0]).includes(DATAHUB_TOKEN), 'tokens must never appear in callback');

    // Verify #dmp MIAPPE guidance ACTUALLY reached Elab2ArcAgent's prompt!
    assert.ok(llmPrompts.some(p => p.includes('MIAPPE v1.1')), 'Preloaded #dmp MIAPPE guidance must reach in-browser agent prompt');
    const copyVisible = await page.locator('#statusCopyFeedbackBtn').isVisible();
    assert.equal(copyVisible, true, '#statusCopyFeedbackBtn should be visible after conversion');
    assert.equal(errs.length, 0, `Path B page errors: ${errs.join('; ')}`);

    // Verify Git commit landed in bare repo with eLabFTW trailer
    const log = sh('git', ['-C', bare, 'log', '--format=%B', '-n', '2']);
    assert.ok(log.includes('eLabFTW-Entry: experiment/301'), `Missing git trailer in bare repo: ${log}`);
    await ctx.close();
    console.log('ok   Path B (standalone browser URL + #dmp MIAPPE guidance + user confirm + git push + localhost callback)');
  }

  // =========================================================================
  // PATH A: External BYO Agent attached via Chrome DevTools MCP / Playwright MCP
  //         calling `window.Elab2ArcMCP.*` directly on a normal open tab
  // =========================================================================
  {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedBrowserSession(ctx, llmEndpoint, false);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => d.dismiss());

    await page.goto(`${APP_BASE}#elabftw`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.Elab2ArcMCP && window.multiConvert && window.fetchElabJSON && document.getElementById('elabToken')?.value));

    // 1. List entries and verify token in 303's title is scrubbed
    const listed = await page.evaluate(() => window.Elab2ArcMCP.listEntries({ type: 'experiment' }));
    assert.equal(listed.count, 3);
    assert.ok(!JSON.stringify(listed).includes(ELAB_TOKEN), 'listEntries must redact token from title');

    // 2. Convert experiment 302 with agentic LLM via window.Elab2ArcMCP.convertEntries (passing arcUrl directly!)
    const convRes = await page.evaluate(({ arcUrl, target }) => window.Elab2ArcMCP.convertEntries({
      arcUrl,
      targetPath: target,
      experiments: [302],
      onlyChanged: true,
      llm: true,
      llmMode: 'agentic'
    }), { arcUrl: ARC_URL, target: TARGET });
    assert.equal(convRes.ok, true, JSON.stringify(convRes));
    assert.deepEqual(convRes.result.converted, ['experiment 302']);
    assert.ok(!JSON.stringify(convRes).includes(ELAB_TOKEN) && !JSON.stringify(convRes).includes(DATAHUB_TOKEN));

    // 3. Sync DMP via PRODUCTION https://mcp.dataplan.top/mcp AND commit & push resources/dmp/ to abcarc.git!
    const syncRes = await page.evaluate(() => window.Elab2ArcMCP.syncDmpToArc({
      templateId: 'dfg-dmp',
      writeFiles: true,
      commitAndPush: true
    }));
    assert.equal(syncRes.ok, true, JSON.stringify(syncRes));
    assert.equal(syncRes.madmp_validation?.valid, true);
    assert.equal(syncRes.git_push?.ok, true);

    // Verify both experiment 302 AND resources/dmp/dataplan.json exist in bare Git HEAD!
    const filesInGit = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main']);
    assert.ok(filesInGit.includes('resources/dmp/dataplan.json'), 'resources/dmp/dataplan.json must be pushed to ARC');
    assert.ok(filesInGit.includes('resources/dmp/madmp.json'), 'resources/dmp/madmp.json must be pushed to ARC');
    assert.ok(sh('git', ['-C', bare, 'log', '--format=%B', '-n', '5']).includes('eLabFTW-Entry: experiment/302'));
    assert.equal(errs.length, 0, `Path A page errors: ${errs.join('; ')}`);
    await ctx.close();
    console.log('ok   Path A (window.Elab2ArcMCP listEntries + convertEntries 302 + live production syncDmpToArc commit/push)');
  }

  // =========================================================================
  // PATH C: Native W3C WebMCP (`navigator.modelContext` 10 registered tools)
  //         check_arc_changes -> convert_entries 303 (token in title!) -> LIVE FAIR audit
  // =========================================================================
  {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedBrowserSession(ctx, llmEndpoint, true);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => d.dismiss());

    await page.goto(`${APP_BASE}#elabftw`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Array.isArray(window.__webMcpTools) && window.__webMcpTools.length === 10 && window.multiConvert);

    const callWebMcp = (name, args = {}) => page.evaluate(async ({ n, a }) => {
      const tool = window.__webMcpTools.find(t => t.name === n);
      if (!tool) throw new Error(`WebMCP tool not found: ${n}`);
      const res = await tool.execute(a);
      return JSON.parse(res.content[0].text);
    }, { n: name, a: args });

    // 1. Convert experiment 303 (whose title contains ELAB_TOKEN) via WebMCP elab2arc_convert_entries
    const conv303 = await callWebMcp('elab2arc_convert_entries', {
      arcUrl: ARC_URL,
      targetPath: TARGET,
      experiments: [303],
      onlyChanged: true,
      llm: false
    });
    assert.equal(conv303.ok, true, JSON.stringify(conv303));
    assert.deepEqual(conv303.result.converted, ['experiment 303']);
    assert.ok(!JSON.stringify(conv303).includes(ELAB_TOKEN) && !JSON.stringify(conv303).includes(DATAHUB_TOKEN), 'WebMCP result must scrub tokens');

    // 2. Verify incremental change check via WebMCP reports all 3 converted entries as unchanged
    const changes = await callWebMcp('elab2arc_check_arc_changes');
    const byId = Object.fromEntries((changes.rows || []).map(r => [r.id, r.status]));
    assert.equal(byId[301], 'unchanged');
    assert.equal(byId[302], 'unchanged');
    assert.equal(byId[303], 'unchanged');

    // 3. Run full LIVE FAIR & MI-standard audit via WebMCP -> PRODUCTION https://mcp.dataplan.top/mcp!
    const audit = await callWebMcp('elab2arc_audit_arc_against_dmp', { mode: 'full' });
    assert.equal(audit.ok, true, JSON.stringify(audit));
    assert.equal(audit.stored_dmp_found, true);
    assert.equal(audit.stored_dmp_path, 'resources/dmp/dataplan.json');
    assert.ok(audit.local_profile_summary.assays >= 3, `expected >=3 assays in ARC, got ${audit.local_profile_summary.assays}`);
    assert.ok(audit.report.mi_standards.length >= 2);
    assert.equal(audit.report.summary.errors, 0, `expected 0 audit errors after FAIR fixes: ${JSON.stringify(audit.report.terminology?.findings)}`);
    assert.equal(audit.report.terminology.invalid_count, 0, 'ARCtrl OLS4 URLs must resolve cleanly with 0 invalid accessions');
    assert.equal(audit.report.terminology.mismatch_count, 0, 'header vs cell accessions must not trigger LABEL_ACCESSION_MISMATCH');
    assert.ok(audit.report.summary.terminology_grounding_pct >= 80, `expected >=80% grounding, got ${audit.report.summary.terminology_grounding_pct}`);
    assert.ok(!JSON.stringify(audit).includes(ELAB_TOKEN) && !JSON.stringify(audit).includes(DATAHUB_TOKEN));
    assert.equal(errs.length, 0, `Path C page errors: ${errs.join('; ')}`);
    await ctx.close();
    console.log('ok   Path C (WebMCP navigator.modelContext: convert 303 + check_arc_changes + LIVE production FAIR audit on 3-assay ARC)');
    if (process.env.ABC_DEBUG === '1') {
      console.log('     DEBUG non-ungrounded findings:', JSON.stringify((audit.report.terminology?.findings || []).filter(f => f.code !== 'UNGROUNDED_TERM'), null, 2));
      console.log('     DEBUG sample ungrounded:', JSON.stringify((audit.report.terminology?.findings || []).filter(f => f.code === 'UNGROUNDED_TERM').slice(0, 5), null, 2));
    }
    console.log('     LIVE audit summary:', JSON.stringify({
      gate: audit.report.gate_status,
      summary: audit.report.summary,
      standards: audit.report.mi_standards.map(s => `${s.standard}:${s.status}`),
      fixes: (audit.report.terminology?.suggested_fixes || []).slice(0, 3).map(f => `${f.current?.value} -> ${f.suggested?.tan}`)
    }));
  }

  console.log('\nALL A + B + C REAL CONVERSION E2E PATHS PASSED!');
} finally {
  if (browser) await browser.close().catch(() => {});
  llmServer.close();
  cbServer.close();
  for (const c of children) c.kill('SIGTERM');
  fs.rmSync(tmp, { recursive: true, force: true });
}
