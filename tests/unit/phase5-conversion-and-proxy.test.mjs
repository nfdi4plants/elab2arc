// Phase 5 unit tests:
// 1. Unified HEAD-baseline diff & ISA byte restoration (real isomorphic-git repo)
// 2. Pure Elab2ArcEntryExtraction (cache, OCR, auto/agentic/oneshot, abort cleanup)
// 3. Pure Elab2ArcHttpProxy (direct-first, CORS failover, primary->backup, mutating non-replay)
// 4. Native ESM facade exports for Phase 5 services
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const git = require('isomorphic-git');
const microdiffMod = require('microdiff');
const microdiff = microdiffMod.default || microdiffMod;
globalThis.microdiff = microdiff;

import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const _fsReq = require(path.join(ROOT, 'js', 'modules', 'arc-fs-export-service.js'));
const FsSvc = _fsReq && _fsReq.resolveHeadBaseline ? _fsReq : globalThis.Elab2ArcFsService;

const _extReq = require(path.join(ROOT, 'js', 'modules', 'entry-extraction-runner.js'));
const EntryExt = _extReq && _extReq.runEntryExtraction ? _extReq : globalThis.Elab2ArcEntryExtraction;

const _proxyReq = require(path.join(ROOT, 'js', 'modules', 'http-proxy-service.js'));
const HttpProxy = _proxyReq && _proxyReq.createHttpProxyClient ? _proxyReq : globalThis.Elab2ArcHttpProxy;

const _syncReq = require(path.join(ROOT, 'js', 'modules', 'sync-state-20261130.js'));
const SyncMod = _syncReq && _syncReq.diffJson ? _syncReq : globalThis.Elab2ArcSync;

describe('Phase 5 (Item 3): Unified HEAD-baseline diffing & ISA byte reconciliation', () => {
  it('toRepoRelPath normalizes trailing slashes, leading slashes, and gitRoot prefixes cleanly', () => {
    assert.equal(FsSvc.toRepoRelPath('syncarc/', 'syncarc/assays/Exp1/isa.assay.xlsx'), 'assays/Exp1/isa.assay.xlsx');
    assert.equal(FsSvc.toRepoRelPath('./syncarc/', './syncarc/assays/Exp1/protocols/p.png'), 'assays/Exp1/protocols/p.png');
    assert.equal(FsSvc.toRepoRelPath('syncarc', '/syncarc//assays/Exp1/p.graph.html'), 'assays/Exp1/p.graph.html');
    assert.equal(FsSvc.toRepoRelPath('syncarc/', 'assays/Exp1/isa.assay.xlsx'), 'assays/Exp1/isa.assay.xlsx');
  });

  it('resolves exact, renamed, and retargeted baselines against real Git HEAD and restores unchanged in-place ISA bytes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-phase5-head-'));
    try {
      await git.init({ fs, dir: tmpDir, defaultBranch: 'main' });
      const oldTarget = 'assays/Old_Growth_Curve';
      const oldProtoDir = path.join(tmpDir, oldTarget, 'protocols');
      fs.mkdirSync(oldProtoDir, { recursive: true });

      const mdText = '# Protocol\nIncubate at 37 C for 2 h.\n';
      const prevJson = { samples: [{ name: 'WT' }], protocols: [{ name: 'Growth', parameters: [{ name: 'temperature', value: '37 C' }] }] };
      const origIsaBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4, 99]);

      const oldMdRel = `${oldTarget}/protocols/eLabFTW_protocol_101_Old_Growth_Curve.elab2arc.md`;
      const oldJsonRel = `${oldTarget}/protocols/eLabFTW_protocol_101_Old_Growth_Curve.elab2arc.json`;
      const oldIsaRel = `${oldTarget}/isa.assay.xlsx`;

      fs.writeFileSync(path.join(tmpDir, oldMdRel), mdText, 'utf8');
      fs.writeFileSync(path.join(tmpDir, oldJsonRel), JSON.stringify(prevJson, null, 2), 'utf8');
      fs.writeFileSync(path.join(tmpDir, oldIsaRel), origIsaBytes);

      await git.add({ fs, dir: tmpDir, filepath: oldMdRel });
      await git.add({ fs, dir: tmpDir, filepath: oldJsonRel });
      await git.add({ fs, dir: tmpDir, filepath: oldIsaRel });
      await git.commit({
        fs,
        dir: tmpDir,
        author: { name: 'test', email: 'test@example.org' },
        message: 'feat: initial conversion'
      });

      const prevSyncRecord = { target: oldTarget };

      // Case 1: In-place ISA workbook re-zipped with different bytes, semantically unchanged -> restores HEAD bytes!
      const rezippedIsaBytes = new Uint8Array([80, 75, 3, 4, 9, 9, 9, 9, 99]);
      const inPlaceIsaFile = path.join(tmpDir, oldIsaRel);
      fs.writeFileSync(inPlaceIsaFile, rezippedIsaBytes);

      const inPlaceIsaBase = await FsSvc.resolveHeadBaseline({
        fs,
        git,
        gitRoot: tmpDir,
        targetRelPath: oldIsaRel,
        prevSyncRecord,
        fallbackRelPath: oldIsaRel
      });
      assert.equal(inPlaceIsaBase.renamed, false);
      assert.equal(inPlaceIsaBase.baselinePath, oldIsaRel);

      const inPlaceRes = await FsSvc.classifyAndReconcileIsaAgainstHead({
        fs,
        isaFilePath: inPlaceIsaFile,
        targetRelPath: oldIsaRel,
        baseline: inPlaceIsaBase,
        currSnapshot: { sheets: { Growth: [['WT', '37 C']] } },
        extractPrevSnapshot: async () => ({ sheets: { Growth: [['WT', '37 C']] } }),
        diffIsa: () => ({ changed: false })
      });
      assert.equal(inPlaceRes.status, 'unchanged');
      assert.equal(inPlaceRes.restoredHeadBytes, true);
      assert.deepEqual(new Uint8Array(fs.readFileSync(inPlaceIsaFile)), origIsaBytes, 'Unchanged in-place ISA must restore exact HEAD bytes');

      // Case 2: Entry title renamed & retargeted to assays/New_Growth_Curve -> all 3 artifacts resolve renamed HEAD baseline!
      const newTarget = 'assays/New_Growth_Curve';
      const newMdRel = `${newTarget}/protocols/eLabFTW_protocol_101_New_Growth_Curve.elab2arc.md`;
      const newJsonRel = `${newTarget}/protocols/eLabFTW_protocol_101_New_Growth_Curve.elab2arc.json`;
      const newIsaRel = `${newTarget}/isa.assay.xlsx`;

      const mdBase = await FsSvc.resolveHeadBaseline({
        fs,
        git,
        gitRoot: tmpDir,
        targetRelPath: newMdRel,
        prevSyncRecord,
        fallbackSubdir: 'protocols',
        fallbackPattern: /_101_.*\.elab2arc\.md$/
      });
      assert.equal(mdBase.renamed, true);
      assert.equal(mdBase.baselinePath, oldMdRel);
      assert.equal(FsSvc.classifyTextAgainstHead({ baseline: mdBase, nextText: mdText }).status, 'unchanged');
      assert.equal(FsSvc.classifyTextAgainstHead({ baseline: mdBase, nextText: mdText + '\nExtra step' }).status, 'modified');

      const jsonBase = await FsSvc.resolveHeadBaseline({
        fs,
        git,
        gitRoot: tmpDir,
        targetRelPath: newJsonRel,
        prevSyncRecord,
        fallbackSubdir: 'protocols',
        fallbackPattern: /_101_.*\.elab2arc\.json$/
      });
      assert.equal(jsonBase.renamed, true);
      assert.equal(jsonBase.baselinePath, oldJsonRel);
      const nextJson = { samples: [{ name: 'WT' }], protocols: [{ name: 'Growth', parameters: [{ name: 'temperature', value: '30 C' }] }] };
      const jsonCls = FsSvc.classifyJsonAgainstHead({ baseline: jsonBase, nextJson, diffJson: SyncMod.diffJson });
      assert.equal(jsonCls.status, 'modified');
      assert.ok(Array.isArray(jsonCls.diff) && jsonCls.diff.length > 0);

      const retargetedIsaFile = path.join(tmpDir, newIsaRel);
      fs.mkdirSync(path.dirname(retargetedIsaFile), { recursive: true });
      fs.writeFileSync(retargetedIsaFile, rezippedIsaBytes);
      const renamedIsaBase = await FsSvc.resolveHeadBaseline({
        fs,
        git,
        gitRoot: tmpDir,
        targetRelPath: newIsaRel,
        prevSyncRecord,
        fallbackRelPath: `${prevSyncRecord.target}/isa.assay.xlsx`
      });
      assert.equal(renamedIsaBase.renamed, true);
      assert.equal(renamedIsaBase.baselinePath, oldIsaRel);
      const renamedIsaRes = await FsSvc.classifyAndReconcileIsaAgainstHead({
        fs,
        isaFilePath: retargetedIsaFile,
        targetRelPath: newIsaRel,
        baseline: renamedIsaBase,
        currSnapshot: { sheets: { Growth: [['WT', '37 C']] } },
        extractPrevSnapshot: async () => ({ sheets: { Growth: [['WT', '37 C']] } }),
        diffIsa: () => ({ changed: false })
      });
      assert.equal(renamedIsaRes.status, 'unchanged');
      assert.equal(renamedIsaRes.restoredHeadBytes, false, 'Retargeted ISA at new path must NOT overwrite with old path bytes');
      assert.deepEqual(new Uint8Array(fs.readFileSync(retargetedIsaFile)), rezippedIsaBytes);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Phase 5 (Item 4): Pure Elab2ArcEntryExtraction', () => {
  it('validates preview cache fail-closed on provider, model, and aiMode', () => {
    const cfg = { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'auto' };
    assert.equal(EntryExt.doesPreviewCacheMatch({ llmData: { protocols: [] }, provider: 'dataplan', model: 'minimax-m3.1-flash', aiMode: 'auto' }, cfg), true);
    assert.equal(EntryExt.doesPreviewCacheMatch({ llmData: { protocols: [] }, provider: 'together', model: 'minimax-m3.1-flash' }, cfg), false);
    assert.equal(EntryExt.doesPreviewCacheMatch({ llmData: { protocols: [] }, provider: 'dataplan', model: 'Qwen3-235B' }, cfg), false);
    assert.equal(EntryExt.doesPreviewCacheMatch({ llmData: { protocols: [] }, provider: 'dataplan', model: 'minimax-m3.1-flash', aiMode: 'thorough' }, cfg), false);
    assert.equal(EntryExt.doesPreviewCacheMatch({ llmData: { protocols: [] } }, cfg), false);
  });

  it('routes extraction modes across explicit agentic, explicit oneshot, auto recommendation, and unavailable agent', () => {
    assert.equal(EntryExt.selectExtractionMode({ agentAvailable: true, explicitAgentOn: true }).mode, 'agentic');
    assert.equal(
      EntryExt.selectExtractionMode({
        agentAvailable: true,
        explicitOneShotOff: true,
        shouldAutoUseAgentic: () => ({ recommended: true, summary: 'multi-step' })
      }).mode,
      'oneshot'
    );
    const autoSel = EntryExt.selectExtractionMode({
      agentAvailable: true,
      protocolText: 'long protocol',
      shouldAutoUseAgentic: () => ({ recommended: true, summary: '3 tables' })
    });
    assert.equal(autoSel.mode, 'agentic');
    assert.deepEqual(autoSel.autoAgentInfo, { recommended: true, summary: '3 tables' });
    assert.equal(EntryExt.selectExtractionMode({ agentAvailable: false, explicitAgentOn: true }).mode, 'oneshot');
  });

  it('handles disabled, cached deep-clone, empty markdown, oneshot + OCR + grounding, and failure paths', async () => {
    const baseCfg = { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'auto', aiFlags: { explicitOneShotOff: true } };

    // Disabled
    const disabledRes = await EntryExt.runEntryExtraction({
      llmConfig: { enabled: false },
      markdown: 'step 1',
      assayId: 'A1',
      elabid: 1,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/A1/protocols/p.md', assayId: 'A1' },
      gitRoot: 'arc/',
      datasetPath: 'arc/assays/A1/dataset'
    });
    assert.equal(disabledRes.status, 'disabled');

    // Cached deep clone (mutating result must not mutate cache)
    const cachedObj = { llmData: { protocols: [{ name: 'P1' }] }, provider: 'dataplan', model: 'MiniMax-M3.1-Flash', aiMode: 'auto' };
    const cachedRes = await EntryExt.runEntryExtraction({
      llmConfig: baseCfg,
      markdown: 'step 1',
      assayId: 'A1',
      elabid: 1,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/A1/protocols/p.md', assayId: 'A1' },
      gitRoot: 'arc/',
      datasetPath: 'arc/assays/A1/dataset',
      cachedPreview: cachedObj
    });
    assert.equal(cachedRes.status, 'cached');
    cachedRes.llmData.protocols[0].name = 'MUTATED';
    assert.equal(cachedObj.llmData.protocols[0].name, 'P1');

    // Empty markdown
    const emptyRes = await EntryExt.runEntryExtraction({
      llmConfig: baseCfg,
      markdown: '   \n  ',
      assayId: 'A1',
      elabid: 1,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/A1/protocols/p.md', assayId: 'A1' },
      gitRoot: 'arc/',
      datasetPath: 'arc/assays/A1/dataset'
    });
    assert.equal(emptyRes.status, 'empty');

    // Oneshot + Edge OCR + post-oneshot ontology grounding + lifecycle hooks
    const events = [];
    let seenPrompt = '';
    let grounded = false;
    const fakeFs = {
      existsSync: () => true,
      readdirSync: () => ['notes.pdf', 'raw.csv'],
      readFileSync: () => Buffer.from('pdf-bytes')
    };
    const oneshotRes = await EntryExt.runEntryExtraction({
      llmConfig: baseCfg,
      markdown: 'Mix 5 mL buffer.',
      assayId: 'A1',
      elabid: 1,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/A1/protocols/p.md', assayId: 'A1' },
      gitRoot: 'arc/',
      datasetPath: 'arc/assays/A1/dataset',
      fs: fakeFs,
      edgeOcr: {
        isOcrCandidate: (n) => n.endsWith('.pdf'),
        extractContextFromAttachments: async (files) => {
          assert.equal(files.length, 1);
          return { text: 'OCR_TEMP: 37 C', items: [{ name: 'notes.pdf' }] };
        }
      },
      llm: {
        resetLastCallTelemetry: () => events.push('resetTelemetry'),
        callTogetherAI: async (text) => {
          seenPrompt = text;
          return { samples: [], protocols: [{ name: 'Mix' }] };
        }
      },
      agent: {
        verifyAndGroundDraftOntologies: async () => { grounded = true; }
      },
      onBeforeLlm: () => events.push('before'),
      onAfterLlm: () => events.push('after')
    });
    assert.equal(oneshotRes.status, 'extracted');
    assert.equal(oneshotRes.mode, 'oneshot');
    assert.equal(oneshotRes.ocrCharsAdded, 'OCR_TEMP: 37 C'.length);
    assert.match(seenPrompt, /OCR_TEMP: 37 C/);
    assert.equal(grounded, true);
    assert.deepEqual(events, ['resetTelemetry', 'before', 'after']);

    // Failure path surfaces llm.getLastLLMError()
    const failRes = await EntryExt.runEntryExtraction({
      llmConfig: baseCfg,
      markdown: 'Step 1',
      assayId: 'A1',
      elabid: 1,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/A1/protocols/p.md', assayId: 'A1' },
      gitRoot: 'arc/',
      datasetPath: 'arc/assays/A1/dataset',
      llm: {
        callTogetherAI: async () => null,
        getLastLLMError: () => 'HTTP 429 rate limited'
      }
    });
    assert.equal(failRes.status, 'failed');
    assert.equal(failRes.failReason, 'HTTP 429 rate limited');
  });

  it('agentic mode stops steering and still runs onAgentEnd + onAfterLlm on mid-run abort', async () => {
    const ac = new AbortController();
    let steeringStopped = false;
    let agentEnded = false;
    let afterLlmRan = false;
    let injectedDmp = null;

    await assert.rejects(
      EntryExt.runEntryExtraction({
        llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'thorough', aiFlags: { explicitAgentOn: true } },
        markdown: 'Complex protocol',
        assayId: 'A2',
        elabid: 2,
        entryType: 'experiment',
        protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/A2/protocols/p.md', assayId: 'A2' },
        gitRoot: 'arc/',
        datasetPath: 'arc/assays/A2/dataset',
        signal: ac.signal,
        dmpBridge: {
          readArcDmpFromMemfs: () => ({ found: true, path: 'arc/dmp.json', guidance: { activeStandards: ['MIAPPE'] } })
        },
        agent: {
          createSteeringController: () => ({ stop: () => { steeringStopped = true; } }),
          runExtractionAgent: async ({ dmpGuidance }) => {
            injectedDmp = dmpGuidance;
            ac.abort();
            return { llmData: null, report: { aborted: true } };
          }
        },
        onAgentEnd: () => { agentEnded = true; },
        onAfterLlm: () => { afterLlmRan = true; }
      }),
      (err) => err && err.isUserAbort === true
    );

    assert.deepEqual(injectedDmp, { activeStandards: ['MIAPPE'] });
    assert.equal(steeringStopped, true, 'AbortSignal must stop steering controller');
    assert.equal(agentEnded, true, 'onAgentEnd must run in finally');
    assert.equal(afterLlmRan, true, 'onAfterLlm must run in finally even after abort');
  });
});

describe('Phase 5 (Item 5): Pure Elab2ArcHttpProxy', () => {
  it('builds production dual-host vs self-hosted same-origin proxy configs cleanly', () => {
    const prod = HttpProxy.createProxyConfig('https://nfdi4plants.org');
    assert.equal(prod.corsProxy.primary, 'https://proxy.wb-e.com/');
    assert.equal(prod.corsProxy.backup, 'https://proxy2.wb-e.com/');
    assert.equal(prod.gitProxy.primary, 'https://gitproxy.wb-e.com');

    const selfHost = HttpProxy.createProxyConfig('https://arc.my-institute.de:8443/');
    assert.equal(selfHost.corsProxy.primary, 'https://arc.my-institute.de:8443/_corsproxy/');
    assert.equal(selfHost.corsProxy.backup, 'https://arc.my-institute.de:8443/_corsproxy/');
    assert.equal(selfHost.gitProxy.primary, 'https://arc.my-institute.de:8443/_gitproxy');
  });

  it('succeeds direct-first, fails over CORS -> primary -> backup with Origin header, and rethrows non-CORS errors', async () => {
    const calls = [];
    const switched = [];
    const client = HttpProxy.createHttpProxyClient({
      origin: 'https://nfdi4plants.org',
      onSwitchToBackup: (type, url) => switched.push([type, url]),
      fetchFn: async (url, init) => {
        calls.push({ url, headers: init && init.headers });
        if (url === 'https://api.example/ok') return /** @type {any} */ ({ ok: true, status: 200 });
        if (url === 'https://api.example/cors-fail') {
          const e = new TypeError('Failed to fetch');
          throw e;
        }
        if (url === 'https://proxy.wb-e.com/https://api.example/cors-fail') {
          return /** @type {any} */ ({ ok: false, status: 0 });
        }
        if (url === 'https://proxy2.wb-e.com/https://api.example/cors-fail') {
          return /** @type {any} */ ({ ok: true, status: 200, via: 'backup' });
        }
        if (url === 'https://api.example/abort') {
          const e = new Error('aborted');
          e.name = 'AbortError';
          throw e;
        }
        throw new Error(`Unexpected URL: ${url}`);
      }
    });

    // 1. Direct OK
    const r1 = await client.fetchWithProxyFallback('https://api.example/ok');
    assert.equal(r1.status, 200);
    assert.equal(calls.length, 1);

    // 2. Direct CORS TypeError -> primary proxy status 0 -> backup proxy 200
    const r2 = await client.fetchWithProxyFallback('https://api.example/cors-fail', { headers: { Authorization: 'Bearer x' } });
    assert.equal(r2.status, 200);
    assert.deepEqual(switched, [['cors', 'https://proxy2.wb-e.com/']]);
    assert.equal(calls[2].headers.Origin, 'https://nfdi4plants.org');
    assert.equal(calls[3].url, 'https://proxy2.wb-e.com/https://api.example/cors-fail');

    // 3. Non-CORS error (AbortError) rethrows immediately without hitting proxy
    const beforeAbortCalls = calls.length;
    await assert.rejects(client.fetchWithProxyFallback('https://api.example/abort'), /aborted/);
    assert.equal(calls.length, beforeAbortCalls + 1);
  });

  it('NEVER replays HTTP 4xx/5xx mutating requests (POST/PUT/PATCH/DELETE) through the proxy', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const urls = [];
      const client = HttpProxy.createHttpProxyClient({
        origin: 'https://nfdi4plants.org',
        fetchFn: async (url) => {
          urls.push(url);
          return /** @type {any} */ ({ ok: false, status: 400 });
        }
      });
      const res = await client.fetchWithProxyFallback('https://git.example/api/v4/projects', { method });
      assert.equal(res.status, 400);
      assert.deepEqual(urls, ['https://git.example/api/v4/projects'], `${method} 400 must NOT replay via proxy`);
    }

    // Contrast: a CORS TypeError on POST (blocked before reaching server) DOES fall back to proxy
    const postCorsUrls = [];
    const client2 = HttpProxy.createHttpProxyClient({
      origin: 'https://nfdi4plants.org',
      fetchFn: async (url) => {
        postCorsUrls.push(url);
        if (url.startsWith('https://git.example/')) throw new TypeError('CORS blocked');
        return /** @type {any} */ ({ ok: true, status: 201 });
      }
    });
    const created = await client2.fetchWithProxyFallback('https://git.example/api/v4/projects', { method: 'POST' });
    assert.equal(created.status, 201);
    assert.deepEqual(postCorsUrls, [
      'https://git.example/api/v4/projects',
      'https://proxy.wb-e.com/https://git.example/api/v4/projects'
    ]);
  });

  it('respects custom git proxy override and refuses no-op backup switch in self-host mode', () => {
    let custom = 'https://custom-git-proxy.local';
    const selfClient = HttpProxy.createHttpProxyClient({
      origin: 'https://self.local',
      getCustomGitProxy: () => custom
    });
    assert.equal(selfClient.getGitProxy(), 'https://custom-git-proxy.local');
    custom = '';
    assert.equal(selfClient.getGitProxy(), 'https://self.local/_gitproxy');
    assert.equal(selfClient.getCorsProxyNoTrailingSlash(), 'https://self.local/_corsproxy');
    assert.equal(selfClient.switchToBackupProxy('cors'), false, 'Same-URL backup must return false');
    assert.equal(selfClient.switchToBackupProxy('git'), false, 'Same-URL backup must return false');
  });
});

describe('Phase 5: Native ESM facade exposes Phase 5 getters', () => {
  it('exposes getEntryExtraction and getHttpProxy', async () => {
    const facade = await import(pathToFileURL(path.join(ROOT, 'js', 'elab2arc-esm.mjs')).href);
    globalThis.Elab2ArcEntryExtraction = EntryExt;
    globalThis.Elab2ArcHttpProxy = HttpProxy;
    assert.equal(facade.getEntryExtraction(), EntryExt);
    assert.equal(facade.getHttpProxy(), HttpProxy);
  });
});

describe('Conversion Metadata Accuracy & Half-Context Telemetry', () => {
  function loadBrowserModules(files, extraGlobals = {}) {
    const store = new Map();
    const win = {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k)
      },
      providerConsentGiven: () => true,
      addEventListener: () => {},
      document: {
        readyState: 'complete',
        addEventListener: () => {},
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => []
      },
      console,
      setTimeout,
      clearTimeout,
      URL,
      Blob,
      AbortController,
      TextDecoder,
      TextEncoder,
      ...extraGlobals
    };
    win.window = win;
    win.globalThis = win;
    const ctx = vm.createContext(win);
    for (const rel of files) {
      const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      vm.runInContext(code, ctx, { filename: rel });
    }
    return win;
  }

  it('captures exact MiniMax-M3.1-Flash apiParams (temperature=1.0, half of 1M context = 500000, top_p=0.95, reasoning_effort=low), lastUsedModel, and usage', async () => {
    let sentBody = null;
    const fakeFetch = async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          choices: [{ message: { content: '{"samples":[],"protocols":[]}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1200, completion_tokens: 450, total_tokens: 1650 }
        })
      };
    };
    const w = loadBrowserModules(['js/modules/llm-service20260504.js'], { fetch: fakeFetch });
    w.localStorage.setItem('llmApiProvider', 'dataplan');

    const res = await w.Elab2ArcLLM.chatCompletion({
      messages: [{ role: 'user', content: 'Extract protocol' }],
      mode: 'hybrid_fast'
    });

    assert.equal(sentBody.temperature, 1.0);
    assert.equal(sentBody.max_tokens, 500000);
    assert.equal(sentBody.top_p, 0.95);
    assert.equal(sentBody.reasoning_effort, 'low');
    assert.equal(sentBody.reasoning_split, true);
    assert.equal(res.model, 'MiniMax-M3.1-Flash');
    assert.equal(w.Elab2ArcLLM.lastUsedModel, 'MiniMax-M3.1-Flash');

    const tel = w.Elab2ArcLLM.getLastCallTelemetry();
    assert.equal(tel.provider, 'dataplan');
    assert.equal(tel.mode, 'hybrid_fast');
    assert.equal(tel.modelUsed, 'MiniMax-M3.1-Flash');
    assert.equal(tel.apiParams.temperature, 1.0);
    assert.equal(tel.apiParams.max_tokens, 500000);
    assert.equal(tel.apiParams.context_window, 1000000);
    assert.equal(tel.apiParams.top_p, 0.95);
    assert.equal(tel.apiParams.reasoning_effort, 'low');
    assert.equal(tel.apiParams.reasoning_split, true);
    assert.deepEqual(JSON.parse(JSON.stringify(tel.usage)), { prompt_tokens: 1200, completion_tokens: 450, total_tokens: 1650 });
  });

  it('preserves temperature=0, half-context default 65536, rich LLM metadata, and renders troubleshooting report + UI', () => {
    const rendered = { html: '' };
    const w = loadBrowserModules(
      ['js/modules/conversion-metadata.js', 'js/modules/metadata-history-ui.js'],
      {
        document: {
          getElementById: (id) => {
            if (id === 'metadataContent') return { set innerHTML(v) { rendered.html = v; } };
            if (id === 'metadataActions') return { style: {} };
            return null;
          }
        }
      }
    );

    const meta0 = w.Elab2ArcMetadata.createConversionMetadata({
      elabftw: { experimentId: 70, title: 'Exp 70', author: 'Researcher', instance: 'https://elab.example' },
      llmEnabled: true,
      llmProvider: 'dataplan',
      llmMode: 'hybrid_fast',
      llmModel: 'MiniMax-M3.1-Flash',
      llmModelUsed: 'MiniMax-M4',
      apiParams: { temperature: 0, max_tokens: 65536, context_window: 131072, top_p: 0.95, reasoning_effort: 'low', reasoning_split: true },
      tokenInfo: { estimated: 800, actual: 2400, prompt: 1800, completion: 600 },
      results: { status: 'success', samplesExtracted: 4, protocolsExtracted: 3, warnings: ['Minor unit normalized'] }
    });

    assert.equal(meta0.llm.apiParams.temperature, 0, 'temperature: 0 must not be overwritten by fallback');
    assert.equal(meta0.llm.apiParams.max_tokens, 65536);
    assert.equal(meta0.llm.apiParams.context_window, 131072);
    assert.equal(meta0.llm.apiParams.top_p, 0.95);
    assert.equal(meta0.llm.apiParams.reasoning_effort, 'low');
    assert.equal(meta0.llm.provider, 'dataplan');
    assert.equal(meta0.llm.mode, 'hybrid_fast');
    assert.equal(meta0.llm.modelUsed, 'MiniMax-M4');
    assert.deepEqual(JSON.parse(JSON.stringify(meta0.llm.tokens)), { estimated: 800, actual: 2400, prompt: 1800, completion: 600 });
    assert.equal(meta0.tool.coreFile, 'elab2arc-core20260504.js');

    const report = w.Elab2ArcMetadata.generateTroubleshootingReport(meta0);
    assert.match(report, /Provider\*\*: dataplan/);
    assert.match(report, /Mode\*\*: hybrid_fast/);
    assert.match(report, /Temperature\*\*: 0/);
    assert.match(report, /Top P\*\*: 0\.95/);
    assert.match(report, /Reasoning Effort\*\*: low/);
    assert.match(report, /Max Tokens\*\*: 65536 \(half of 131072 context\)/);
    assert.match(report, /Tokens Actual\*\*: 2400 \(1800 prompt \+ 600 completion\)/);

    w.Elab2ArcMetadataUI.displayConversionMetadata(meta0);
    assert.match(rendered.html, /<strong>Temperature:<\/strong> 0/);
    assert.match(rendered.html, /<strong>Top P:<\/strong> 0\.95/);
    assert.match(rendered.html, /<strong>Reasoning Effort:<\/strong> low/);
    assert.match(rendered.html, /65536/);
    assert.match(rendered.html, /2400 actual/);
  });

  it('writes real telemetry, summed multi-turn usage, warnings, and errors in conversion-pipeline & alt-input metadata', async () => {
    const memFiles = new Map();
    const memDirs = new Set();
    const fakeFs = {
      existsSync: (p) => memFiles.has(p) || memDirs.has(p) || [...memFiles.keys()].some((k) => k.startsWith(`${p}/`)),
      mkdirSync: (p) => { memDirs.add(p); },
      writeFileSync: (p, data) => memFiles.set(p, String(data)),
      readdirSync: (dir) => {
        const prefix = `${dir}/`;
        return [...memFiles.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((k) => k.slice(prefix.length).split('/')[0]);
      },
      readFileSync: (p) => memFiles.get(p) || '',
      unlinkSync: (p) => memFiles.delete(p)
    };
    const w = loadBrowserModules(
      ['js/modules/conversion-metadata.js', 'js/modules/alt-input-convert-20260730.js'],
      {
        FS: { fs: fakeFs },
        Elab2ArcLLM: {
          getSelectedModel: () => 'MiniMax-M3.1-Flash',
          getSelectedProvider: () => 'dataplan',
          getDefaultMaxTokens: () => 65536,
          getModelContextWindow: () => 131072,
          lastUsedModel: 'MiniMax-M3.1-Flash',
          getLastCallTelemetry: () => ({
            provider: 'dataplan',
            mode: 'hybrid_fast',
            modelRequested: 'MiniMax-M3.1-Flash',
            modelUsed: 'MiniMax-M3.1-Flash',
            apiParams: { temperature: 1.0, max_tokens: 65536, context_window: 131072, top_p: 0.95, reasoning_effort: 'low', reasoning_split: true, stream: true },
            chunking: { required: false, chunkCount: 1, chunkSizes: [] },
            estimatedInputTokens: 640,
            usage: { prompt_tokens: 700, completion_tokens: 300, total_tokens: 1000 }
          })
        }
      }
    );

    const altMeta = await w.Elab2ArcAltInputConvert._internal.saveAltInputConversionMetadata(
      fakeFs,
      '/arc/assays/MyAssay',
      { elabid: 'kadi-99', title: 'Kadi Experiment', fullname: 'Lab User', sourceFormat: 'kadi4mat', protocolFilename: 'proto.md' },
      'MyAssay',
      { llmEnabled: true, sourceLabel: 'Kadi4Mat' },
      { samples: [{ name: 'S1' }], protocols: [{ name: 'P1' }, { name: 'P2' }] },
      'success'
    );

    assert.equal(altMeta.source.elabftw.experimentId, 'kadi-99');
    assert.equal(altMeta.source.elabftw.title, 'Kadi Experiment');
    assert.equal(altMeta.llm.apiParams.temperature, 1.0);
    assert.equal(altMeta.llm.apiParams.max_tokens, 65536);
    assert.equal(altMeta.llm.apiParams.reasoning_effort, 'low');
    assert.equal(altMeta.llm.tokens.actual, 1000);
    assert.equal(altMeta.results.samplesExtracted, 1);
    assert.equal(altMeta.results.protocolsExtracted, 2);

    // Also test conversion-pipeline's saveExperimentMetadataAndSyncRecord directly
    let savedPipelineMeta = null;
    const wPipe = loadBrowserModules(
      ['js/modules/conversion-metadata.js', 'js/modules/conversion-pipeline.js'],
      {
        FS: { fs: fakeFs },
        git: { add: async () => {} },
        Elab2ArcFsService: { generateUploadFileName: (name, id) => `${id}_${name}` },
        displayConversionMetadata: (m) => { savedPipelineMeta = m; },
        Elab2ArcLLM: {
          getSelectedModel: () => 'MiniMax-M3.1-Flash',
          getSelectedProvider: () => 'dataplan',
          getDefaultMaxTokens: () => 65536,
          getModelContextWindow: () => 131072,
          estimateTokens: (s) => Math.ceil(String(s || '').length / 4),
          lastUsedModel: 'MiniMax-M4'
        }
      }
    );
    wPipe.Elab2ArcConversionPipeline.init({
      toRepoRelPath: (_root, p) => p.replace(/^\/arc\//, ''),
      buildRepoFileUrl: (_git, _br, p) => `https://git.example/${p}`,
      getVersion: () => '20261210a'
    });
    await wPipe.Elab2ArcConversionPipeline.saveExperimentMetadataAndSyncRecord({
      elabid: 70,
      res: { title: 'Glucose Treatment', fullname: 'Lab User', uploads: [] },
      users: [],
      params: { instance: 'https://elab.dataplan.top/api/v2/' },
      entryType: 'experiment',
      isStudy: false,
      baseAssayPath: '/arc/assays/Glucose_Treatment',
      gitRoot: '/arc',
      gitName: 'https://git.example/elab/test',
      protocolFilename: 'proto.elab2arc.md',
      llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash' },
      llmData: { samples: [{ name: 'S1' }, { name: 'S2' }], protocols: [{ name: 'P1' }] },
      hasProtocolText: true,
      lastAgentTrace: null,
      currIsaSnapshot: null,
      conversionStartTime: Date.now() - 1200,
      extractionRes: {
        status: 'extracted',
        mode: 'agentic',
        llmTelemetry: {
          provider: 'dataplan',
          mode: 'hybrid_fast',
          modelRequested: 'MiniMax-M3.1-Flash',
          modelUsed: 'MiniMax-M4',
          apiParams: { temperature: 1.0, max_tokens: 65536, context_window: 131072, top_p: 0.95, reasoning_effort: 'low', reasoning_split: true, stream: true },
          chunking: { required: false, chunkCount: 1, chunkSizes: [] }
        },
        agentReport: {
          mode: 'hybrid_fast',
          model: 'MiniMax-M4',
          usage: [
            { prompt_tokens: 1000, completion_tokens: 400, total_tokens: 1400 },
            { prompt_tokens: 500, completion_tokens: 200, total_tokens: 700 }
          ],
          validation: { warnings: ['Check unit on step 2'] }
        }
      },
      markdown: 'A'.repeat(400)
    });

    assert.ok(savedPipelineMeta, 'conversion-pipeline must save and display metadata');
    assert.equal(savedPipelineMeta.llm.provider, 'dataplan');
    assert.equal(savedPipelineMeta.llm.mode, 'hybrid_fast');
    assert.equal(savedPipelineMeta.llm.model, 'MiniMax-M3.1-Flash');
    assert.equal(savedPipelineMeta.llm.modelUsed, 'MiniMax-M4');
    assert.equal(savedPipelineMeta.llm.apiParams.temperature, 1.0);
    assert.equal(savedPipelineMeta.llm.apiParams.max_tokens, 65536);
    assert.equal(savedPipelineMeta.llm.apiParams.top_p, 0.95);
    assert.equal(savedPipelineMeta.llm.apiParams.reasoning_effort, 'low');
    assert.deepEqual(JSON.parse(JSON.stringify(savedPipelineMeta.llm.tokens)), { estimated: 100, actual: 2100, prompt: 1500, completion: 600 });
    assert.deepEqual(JSON.parse(JSON.stringify(savedPipelineMeta.results.warnings)), ['Check unit on step 2']);
    assert.equal(savedPipelineMeta.tool.version, '20261210a');
  });

  it('deprecates legacy #llmStreamInfo/#filesChanged accordions, caps Agent Workspace DOM (timeline <= 60, changes <= 15), and routes one-shot mode through Agent UI', async () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.equal(indexHtml.includes('id="llmStreamInfo"'), false, 'Legacy #llmStreamInfo accordion must be removed');
    assert.equal(indexHtml.includes('id="filesChanged"'), false, 'Legacy #filesChanged accordion must be removed');
    assert.equal(indexHtml.includes('id="agentChangesDetails"'), true, 'Concise #agentChangesDetails section must exist in Agent Workspace');
    assert.equal(indexHtml.includes('id="agentChangesContainer"'), true, 'Bounded #agentChangesContainer must exist in Agent Workspace');

    // Verify P0 DOM caps in agent-ui.js using a lightweight DOM stub
    const makeDomNode = (tag = 'div', id = '') => {
      const node = {
        tagName: tag.toUpperCase(),
        id,
        className: '',
        textContent: '',
        innerHTML: '',
        dataset: {},
        style: {},
        open: false,
        disabled: false,
        scrollTop: 0,
        scrollHeight: 0,
        children: [],
        get firstElementChild() { return this.children[0] || null; },
        get firstChild() { return this.children[0] || null; },
        classList: {
          _set: new Set(),
          add(...c) { c.forEach(x => this._set.add(x)); },
          remove(...c) { c.forEach(x => this._set.delete(x)); },
          toggle(c, force) { if (force === undefined ? !this._set.has(c) : force) this._set.add(c); else this._set.delete(c); },
          contains(c) { return this._set.has(c); }
        },
        appendChild(ch) { this.children.push(ch); return ch; },
        append(...chs) { chs.forEach(ch => this.children.push(ch)); },
        removeChild(ch) { const idx = this.children.indexOf(ch); if (idx >= 0) this.children.splice(idx, 1); return ch; },
        replaceChildren(...chs) { this.children = [...chs]; },
        addEventListener() {},
        querySelector(sel) { return idMap.get(sel.replace(/^#/, '')) || null; }
      };
      if (id) idMap.set(id, node);
      return node;
    };
    const idMap = new Map();
    const panel = makeDomNode('div', 'agentActivityPanel');
    const feed = makeDomNode('div', 'agentTimelineFeed');
    const pre = makeDomNode('pre', 'agentLiveStreamPre');
    const tables = makeDomNode('div', 'agentDraftTablesContainer');
    const changesDetails = makeDomNode('details', 'agentChangesDetails');
    changesDetails.classList.add('d-none');
    const changesCountBadge = makeDomNode('span', 'agentChangesCountBadge');
    const changesContainer = makeDomNode('div', 'agentChangesContainer');
    const titleEl = makeDomNode('small', 'agentRunTitle');
    const statusBadge = makeDomNode('span', 'agentRunStatusBadge');
    const steerInput = makeDomNode('input', 'agentSteerInput');
    const steerQueueBtn = makeDomNode('button', 'agentSteerQueueBtn');
    const steerIntBtn = makeDomNode('button', 'agentSteerInterruptBtn');
    const stopBtn = makeDomNode('button', 'agentStopBtn');

    const wUi = loadBrowserModules(['js/modules/agent-ui.js'], {
      document: {
        hidden: false,
        createElement: (tag) => makeDomNode(tag),
        getElementById: (id) => idMap.get(id) || null
      }
    });
    const ctrl = wUi.Elab2ArcAgentUI.createAgentPanelController(panel);
    ctrl.attachRun({ steering: null });
    assert.equal(steerInput.disabled, false, 'input remains enabled so /mcp-tool-name can be called during Fast/one-shot');
    assert.equal(steerQueueBtn.disabled, true, 'steer Send button disabled for non-slash input when steering is null');
    assert.equal(steerIntBtn.disabled, true, 'steer Interrupt button disabled when steering is null');
    assert.equal(stopBtn.disabled, false, 'stop button remains active during Fast/one-shot run');

    // Stress-test timeline cap (120 tool events -> <= 60 DOM nodes)
    for (let i = 0; i < 120; i++) {
      ctrl.handleEvent({ type: 'tool_start', id: `t${i}`, turn: 1, name: 'ontology_search', argsPreview: `term_${i}` });
    }
    assert.ok(feed.children.length <= wUi.Elab2ArcAgentUI.MAX_TIMELINE_NODES,
      `Timeline DOM must stay capped at <= 60 (got ${feed.children.length})`);

    // Stress-test Changes vs HEAD cap (75 entries -> 15 DOM cards, zero freeze)
    for (let i = 1; i <= 75; i++) {
      ctrl.recordEntryChanges({
        title: `Entry ${i}`,
        entryLabel: `Experiment #${i}`,
        fileUrl: `https://git.example/elab/arc/-/blob/main/assays/A${i}/isa.assay.xlsx`,
        diffHtml: '<div>MD: New</div>'
      });
    }
    assert.equal(changesContainer.children.length, wUi.Elab2ArcAgentUI.MAX_CHANGE_CARDS);
    assert.equal(changesCountBadge.textContent, '15 latest of 75');
    assert.equal(changesDetails.classList.contains('d-none'), false);

    ctrl.clearChanges();
    assert.equal(changesContainer.children.length, 0);
    assert.equal(changesCountBadge.textContent, '0');
    assert.equal(changesDetails.classList.contains('d-none'), true);

    // Verify Fast/one-shot extraction routes live stream + draft through Agent Workspace events
    const events = [];
    let startSteering = 'unset';
    let ended = false;
    const oneShotRes = await EntryExt.runEntryExtraction({
      llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'fast', aiFlags: { explicitOneShotOff: true } },
      markdown: 'Grow E. coli at 37 C.',
      assayId: 'FastAssay',
      elabid: 9,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/FastAssay/protocols/p.md', assayId: 'FastAssay' },
      llm: {
        callTogetherAI: async (_text, _test, _meta, opts) => {
          opts?.onStreamDelta?.({ kind: 'content', delta: '{"samples":[' });
          return { samples: [{ name: 'Ecoli_1' }], protocols: [{ name: 'Growth' }] };
        }
      },
      onAgentStart: ({ steering }) => { startSteering = steering; },
      onAgentEvent: (ev) => { events.push(ev); },
      onAgentEnd: () => { ended = true; }
    });
    assert.equal(oneShotRes.status, 'extracted');
    assert.equal(startSteering, null);
    assert.equal(ended, true);
    assert.equal(events[0].type, 'run_start');
    assert.equal(events[0].mode, 'oneshot');
    assert.ok(events.some(e => e.type === 'stream_delta' && e.delta === '{"samples":['), 'Fast/one-shot must forward stream_delta to Agent Workspace');
    assert.ok(events.some(e => e.type === 'run_end' && e.ok === true && e.draft?.samples?.length === 1), 'Fast/one-shot must forward extracted draft to Agent Workspace');
    void pre; void tables; void titleEl; void statusBadge; void steerQueueBtn; void steerIntBtn;
  });

  it('Agent Workspace Stop LLM stops LLM extraction without throwing AbortError so ARC/DataHub update runs immediately', async () => {
    // 1. Agentic / hybrid_fast LLM-only stop (steering.stop() WITHOUT outer signal abort) preserves draft & returns cleanly
    const outerAc = new AbortController();
    const preservedDraft = { samples: [{ name: 'S1' }], protocols: [{ name: 'Step 1' }] };
    const agentResWithDraft = await EntryExt.runEntryExtraction({
      llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'thorough', aiFlags: { explicitAgentOn: true } },
      markdown: 'Step 1 protocol',
      assayId: 'StopKeepDraft',
      elabid: 70,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/StopKeepDraft/protocols/p.md', assayId: 'StopKeepDraft' },
      signal: outerAc.signal,
      agent: {
        createSteeringController: () => ({ stop: () => {}, isStopped: () => true }),
        runExtractionAgent: async () => ({ llmData: preservedDraft, report: { mode: 'hybrid_fast', aborted: true, stoppedByUser: true } })
      }
    });
    assert.equal(agentResWithDraft.status, 'extracted');
    assert.equal(agentResWithDraft.llmStoppedByUser, true);
    assert.deepEqual(agentResWithDraft.llmData, preservedDraft);

    // 2. Agentic LLM-only stop before any draft exists returns status='stopped' (does NOT throw AbortError)
    const agentResNoDraft = await EntryExt.runEntryExtraction({
      llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'thorough', aiFlags: { explicitAgentOn: true } },
      markdown: 'Step 1 protocol',
      assayId: 'StopNoDraft',
      elabid: 71,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/StopNoDraft/protocols/p.md', assayId: 'StopNoDraft' },
      signal: outerAc.signal,
      agent: {
        createSteeringController: () => ({ stop: () => {}, isStopped: () => true }),
        runExtractionAgent: async () => ({ llmData: null, report: { mode: 'hybrid_fast', aborted: true, stoppedByUser: true } })
      }
    });
    assert.equal(agentResNoDraft.status, 'stopped');
    assert.equal(agentResNoDraft.llmStoppedByUser, true);
    assert.equal(agentResNoDraft.llmData, null);

    // 3. Fast/one-shot LLM-only stop via onStopLlm aborts only the LLM call and returns status='stopped' without throwing
    let capturedStopLlm = null;
    const oneShotEvents = [];
    const oneShotStopRes = await EntryExt.runEntryExtraction({
      llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash', aiMode: 'fast', aiFlags: { explicitOneShotOff: true } },
      markdown: 'Step 1 protocol',
      assayId: 'StopOneShot',
      elabid: 72,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/StopOneShot/protocols/p.md', assayId: 'StopOneShot' },
      signal: outerAc.signal,
      llm: {
        callTogetherAI: async (_t, _f, _m, opts) => {
          assert.equal(typeof capturedStopLlm, 'function');
          capturedStopLlm();
          assert.equal(opts.signal.aborted, true, 'onStopLlm must abort one-shot LLM signal');
          assert.equal(outerAc.signal.aborted, false, 'onStopLlm must NOT abort outer batch signal');
          return null;
        }
      },
      onAgentStart: ({ onStopLlm }) => { capturedStopLlm = onStopLlm; },
      onAgentEvent: (ev) => oneShotEvents.push(ev)
    });
    assert.equal(oneShotStopRes.status, 'stopped');
    assert.equal(oneShotStopRes.llmStoppedByUser, true);
    assert.equal(oneShotStopRes.llmData, null);
    assert.ok(oneShotEvents.some(e => e.type === 'run_end' && e.aborted === true && e.stoppedLlm === true));
  });

  it('highlights LLM failure on modal/section headers, strips Entry #70 PDF bloat, rejects ROW_EXPLOSION repair, and Retry LLM forces only failed entries', async () => {
    // 1. Verify index.html has modal header badge, Retry LLM button, and LLM failure banners
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('id="statusModalHeaderBadge"'), 'modal header must include #statusModalHeaderBadge');
    assert.ok(html.includes('id="statusModalRetryBtn"'), 'modal header must include #statusModalRetryBtn');
    assert.ok(html.includes('id="statusLlmFailureBanner"'), '#statusModal must include #statusLlmFailureBanner');
    assert.ok(html.includes('id="conversionLlmFailureBanner"'), 'ARCs tab must include #conversionLlmFailureBanner');

    // 2. Verify cleanProtocolTextForExtraction strips PDF footer & NBSP padding bloat cleanly
    const wAgent = loadBrowserModules(['js/modules/llm-service20260504.js', 'js/modules/arc-agent-20261202.js']);
    const pdfNoisy = [
      '\u00a0'.repeat(40) + 'Datum: 2025-08-27',
      '\u00a0'.repeat(30) + '7mu   LSSmApple   ->   OD   0,51',
      '   PDF generated with elabftw, a free and open source lab notebook',
      '   File generated on 07-04-2026 at 15:54',
      '',
      '   1 / 27',
      '   20µl 6,3mM Glucose in M9'
    ].join('\n');
    const cleanedPdf = wAgent.Elab2ArcAgent.cleanProtocolTextForExtraction(pdfNoisy);
    assert.ok(!cleanedPdf.includes('PDF generated with elabftw'), 'PDF export footer must be stripped');
    assert.ok(!cleanedPdf.includes('File generated on 07-04-2026'), 'PDF timestamp line must be stripped');
    assert.ok(!cleanedPdf.includes('\u00a0'), 'NBSP padding must be normalized');
    assert.ok(cleanedPdf.includes('2025-08-27') && cleanedPdf.includes('0,51') && cleanedPdf.includes('20µl 6,3mM Glucose'), 'all scientific content must remain intact');

    // 3. Verify Agent UI highlights final LLM failure in red (bg-danger) with reason & retry hint
    const idMap = new Map();
    const makeDomNode = (tag, id = '') => {
      const cls = new Set();
      const node = {
        tagName: tag.toUpperCase(),
        id,
        dataset: {},
        style: {},
        value: '',
        disabled: false,
        textContent: '',
        innerHTML: '',
        open: false,
        children: [],
        classList: {
          add: (...c) => c.forEach(x => cls.add(x)),
          remove: (...c) => c.forEach(x => cls.delete(x)),
          contains: (x) => cls.has(x),
          toggle: (x, f) => { if (f === undefined) { if (cls.has(x)) cls.delete(x); else cls.add(x); } else if (f) cls.add(x); else cls.delete(x); }
        },
        set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(x => cls.add(x)); },
        get className() { return Array.from(cls).join(' '); },
        appendChild(child) { this.children.push(child); return child; },
        append(...items) { items.forEach(i => this.children.push(i)); },
        removeChild(child) { const idx = this.children.indexOf(child); if (idx >= 0) this.children.splice(idx, 1); },
        replaceChildren(...items) { this.children = [...items]; },
        addEventListener() {},
        querySelector(sel) { return sel.startsWith('#') ? (idMap.get(sel.slice(1)) || null) : null; }
      };
      if (id) idMap.set(id, node);
      return node;
    };
    const panel = makeDomNode('div', 'agentActivityPanel');
    const feed = makeDomNode('div', 'agentTimelineFeed');
    const statusBadge = makeDomNode('span', 'agentRunStatusBadge');
    const wUi = loadBrowserModules(['js/modules/agent-ui.js'], {
      document: { hidden: false, createElement: (t) => makeDomNode(t), getElementById: (id) => idMap.get(id) || null }
    });
    const ctrl = wUi.Elab2ArcAgentUI.createAgentPanelController(panel);
    ctrl.attachRun({ steering: null });
    ctrl.handleEvent({ type: 'run_end', ok: false, failed: true, mode: 'hybrid_fast', turns: 1, error: 'Stream timeout after 120s' });
    assert.match(statusBadge.textContent, /LLM Failed/);
    assert.ok(statusBadge.className.includes('bg-danger'), 'failed run badge must be red bg-danger');
    assert.ok(feed.children.length === 1 && feed.children[0].className.includes('alert-danger'), 'timeline must show red failure notice');

    // 4. Verify conversion-pipeline showLlmFailureUI / hideLlmFailureUI / retryFailedLlmConversions (XSS-safe + forced retry + cache clear + double-click guard)
    const headerBadge = makeDomNode('span', 'statusModalHeaderBadge');
    const retryModalBtn = makeDomNode('button', 'statusModalRetryBtn');
    retryModalBtn.classList.add('d-none');
    const banner = makeDomNode('div', 'statusLlmFailureBanner');
    banner.classList.add('d-none');
    const bannerTitle = makeDomNode('div', 'statusLlmFailureTitle');
    const bannerDetails = makeDomNode('div', 'statusLlmFailureDetails');
    const pbarLabel = makeDomNode('button', 'pbarLabel');
    const pbarModal = makeDomNode('div', 'pbarModal');
    pbarModal.classList.add('bg-success', 'progress-bar-animated');

    const warnings = [];
    const wPipe = loadBrowserModules(['js/modules/conversion-pipeline.js'], {
      document: { getElementById: (id) => idMap.get(id) || null },
      Elab2ArcBackgroundGuard: { runWithBackgroundGuard: (_k, fn) => fn() }
    });
    wPipe.Elab2ArcConversionPipeline.init({
      showWarningToast: (m) => warnings.push(m),
      getSyncCheckRunning: () => false
    });

    wPipe.Elab2ArcConversionPipeline.showLlmFailureUI([
      { entryType: 'experiment', id: 70, title: '<img src=x onerror=alert(1)>', reason: 'HTTP 524 timeout' }
    ], 1);
    assert.equal(headerBadge.textContent, '⚠ LLM Failed (1/1)');
    assert.ok(headerBadge.className.includes('bg-danger'));
    assert.equal(retryModalBtn.classList.contains('d-none'), false, 'Retry LLM button must appear in modal header');
    assert.equal(banner.classList.contains('d-none'), false, 'LLM failure banner must appear');
    assert.match(pbarLabel.innerHTML, /LLM failed \(1\/1\)/);
    assert.ok(!bannerDetails.innerHTML.includes('<img'), 'entry title must be XSS-escaped in failure banner');
    assert.equal(pbarModal.classList.contains('bg-success'), false, 'progress bar must NOT stay green on LLM failure');
    assert.equal(pbarModal.classList.contains('bg-danger'), true, 'progress bar must turn red on LLM failure');

    // Guard against retry while conversion is already running
    wPipe._conversionRunning = true;
    await wPipe.retryFailedLlmConversions();
    assert.ok(warnings.some(m => /wait until/i.test(m)), 'retry must guard against concurrent conversion');

    // Verify retry clears preview cache for failed entry & hides failure UI cleanly
    wPipe._conversionRunning = false;
    wPipe._previewLLMCache = { 'inst|experiment|70': { llmData: {} }, '70': { llmData: {} }, '71': { llmData: {} } };
    wPipe._lastLlmFailedEntries = [{ entryType: 'experiment', id: 70, previewCacheKey: 'inst|experiment|70', reason: 'timeout' }];
    // validateMultiConvertInputs safely returns after clearing cache & failure UI since targetPath isn't populated
    await wPipe.retryFailedLlmConversions();
    assert.equal(wPipe._previewLLMCache['inst|experiment|70'], undefined, 'retry must clear stale preview cache for failed entry');
    assert.equal(wPipe._previewLLMCache['70'], undefined, 'retry must clear legacy numeric cache key for failed entry');
    assert.ok(wPipe._previewLLMCache['71'], 'retry must preserve cache of unrelated entries');
    assert.equal(banner.classList.contains('d-none'), true, 'retry must clear failure banner');
    assert.equal(retryModalBtn.classList.contains('d-none'), true, 'retry must hide header Retry button while retrying');
    void bannerTitle;
  });

  it('records actual hybrid_fast / oneshot prompts in conversion metadata instead of legacy custom prompt sections', async () => {
    const memFiles = new Map();
    const memDirs = new Set();
    const fakeFs = {
      existsSync: (p) => memFiles.has(p) || memDirs.has(p) || [...memFiles.keys()].some((k) => k.startsWith(`${p}/`)),
      mkdirSync: (p) => { memDirs.add(p); },
      writeFileSync: (p, data) => memFiles.set(p, String(data)),
      readdirSync: (dir) => {
        const prefix = `${dir}/`;
        return [...memFiles.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((k) => k.slice(prefix.length).split('/')[0]);
      },
      readFileSync: (p) => memFiles.get(p) || '',
      unlinkSync: (p) => memFiles.delete(p)
    };
    const savedRecords = [];
    const wPipe = loadBrowserModules(
      ['js/modules/conversion-metadata.js', 'js/modules/conversion-pipeline.js'],
      {
        FS: { fs: fakeFs },
        git: { add: async () => {} },
        ELAB2ARC_VERSION: '2026-12-16-eab1193',
        ELAB2ARC_GIT_COMMIT: 'eab1193',
        Elab2ArcFsService: { generateUploadFileName: (name, id) => `${id}_${name}` },
        displayConversionMetadata: (m) => { savedRecords.push(m); },
        getCustomPromptSections: () => ({
          systemRole: 'LEGACY ONE-SHOT SYSTEM ROLE',
          jsonSchema: 'LEGACY SCHEMA',
          extractionRules: 'LEGACY RULES',
          examples: 'LEGACY EXAMPLES'
        }),
        Elab2ArcLLM: {
          getSelectedModel: () => 'MiniMax-M3.1-Flash',
          getSelectedProvider: () => 'dataplan',
          getDefaultMaxTokens: () => 500000,
          getModelContextWindow: () => 1000000,
          estimateTokens: (s) => Math.ceil(String(s || '').length / 4),
          lastUsedModel: 'MiniMax-M3.1-Flash'
        }
      }
    );
    wPipe.Elab2ArcConversionPipeline.init({
      toRepoRelPath: (_root, p) => p.replace(/^\/arc\//, ''),
      buildRepoFileUrl: (_git, _br, p) => `https://git.example/${p}`
    });

    // 1. hybrid_fast conversion must record the hybrid_fast prompt + Turn 2 repair prompt, never LEGACY ONE-SHOT
    await wPipe.Elab2ArcConversionPipeline.saveExperimentMetadataAndSyncRecord({
      elabid: 70,
      res: { title: 'Hybrid Prompt Test', fullname: 'Lab User', uploads: [] },
      users: [],
      params: { instance: 'https://elab.dataplan.top/api/v2/' },
      entryType: 'experiment',
      isStudy: false,
      baseAssayPath: '/arc/assays/Hybrid_Prompt_Test',
      gitRoot: '/arc',
      gitName: 'https://git.example/elab/test',
      protocolFilename: 'proto.elab2arc.md',
      llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash' },
      llmData: { samples: [{ name: 'S1' }], protocols: [{ name: 'P1' }] },
      hasProtocolText: true,
      lastAgentTrace: null,
      currIsaSnapshot: null,
      conversionStartTime: Date.now() - 500,
      extractionRes: {
        status: 'extracted',
        mode: 'agentic',
        llmTelemetry: {
          provider: 'dataplan',
          mode: 'hybrid_fast',
          modelRequested: 'MiniMax-M3.1-Flash',
          modelUsed: 'MiniMax-M3.1-Flash'
        },
        agentReport: {
          mode: 'hybrid_fast',
          model: 'MiniMax-M3.1-Flash',
          prompt: {
            source: 'hybrid_fast',
            systemPrompt: 'HYBRID_FAST_SYSTEM_PROMPT_BODY',
            systemRole: 'HYBRID_FAST_SYSTEM_PROMPT_BODY',
            jsonSchema: '',
            extractionRules: '',
            examples: '',
            userContextHeader: 'Assay/Entry ID: Hybrid_Prompt_Test',
            repairPrompt: 'Fix ONLY the issues below',
            full: '=== System Prompt ===\nHYBRID_FAST_SYSTEM_PROMPT_BODY\n\n=== Turn 2 Surgical Repair Prompt ===\nFix ONLY the issues below'
          }
        }
      },
      markdown: 'B'.repeat(400)
    });

    const hybridMeta = savedRecords[0];
    assert.ok(hybridMeta, 'hybrid_fast conversion must save metadata');
    assert.equal(hybridMeta.llm.prompt.source, 'hybrid_fast');
    assert.match(hybridMeta.llm.prompt.full, /HYBRID_FAST_SYSTEM_PROMPT_BODY/);
    assert.match(hybridMeta.llm.prompt.full, /Fix ONLY the issues below/);
    assert.equal(hybridMeta.llm.prompt.full.includes('LEGACY ONE-SHOT SYSTEM ROLE'), false, 'hybrid_fast must never record legacy one-shot prompt');
    assert.equal(wPipe.Elab2ArcMetadata.validateMetadata(hybridMeta).valid, true, 'hybrid_fast metadata must pass validation');
    assert.equal(hybridMeta.tool.version, '2026-12-16-eab1193');
    assert.equal(hybridMeta.tool.commit, 'eab1193');
    assert.equal(hybridMeta.tool.repository, 'https://github.com/nfdi4plants/elab2arc');

    // 2. oneshot conversion must record telemetry.prompt (actual built-in Prompt v8 / custom template)
    await wPipe.Elab2ArcConversionPipeline.saveExperimentMetadataAndSyncRecord({
      elabid: 71,
      res: { title: 'Oneshot Prompt Test', fullname: 'Lab User', uploads: [] },
      users: [],
      params: { instance: 'https://elab.dataplan.top/api/v2/' },
      entryType: 'experiment',
      isStudy: false,
      baseAssayPath: '/arc/assays/Oneshot_Prompt_Test',
      gitRoot: '/arc',
      gitName: 'https://git.example/elab/test',
      protocolFilename: 'proto2.elab2arc.md',
      llmConfig: { enabled: true, provider: 'dataplan', modelRequested: 'MiniMax-M3.1-Flash' },
      llmData: { samples: [{ name: 'S1' }], protocols: [{ name: 'P1' }] },
      hasProtocolText: true,
      lastAgentTrace: null,
      currIsaSnapshot: null,
      conversionStartTime: Date.now() - 400,
      extractionRes: {
        status: 'extracted',
        mode: 'oneshot',
        llmTelemetry: {
          provider: 'dataplan',
          mode: 'oneshot',
          modelRequested: 'MiniMax-M3.1-Flash',
          modelUsed: 'MiniMax-M3.1-Flash',
          prompt: {
            source: 'oneshot_default',
            systemRole: 'You are a scientific data extraction assistant.',
            jsonSchema: 'SCHEMA_BLOCK',
            extractionRules: 'RULES_BLOCK',
            examples: 'EXAMPLES_BLOCK',
            full: 'ONESHOT_DEFAULT_PROMPT_V8_TEMPLATE'
          }
        }
      },
      markdown: 'C'.repeat(200)
    });

    const oneshotMeta = savedRecords[1];
    assert.ok(oneshotMeta, 'oneshot conversion must save metadata');
    assert.equal(oneshotMeta.llm.prompt.source, 'oneshot_default');
    assert.equal(oneshotMeta.llm.prompt.full, 'ONESHOT_DEFAULT_PROMPT_V8_TEMPLATE');
    assert.equal(wPipe.Elab2ArcMetadata.validateMetadata(oneshotMeta).valid, true, 'oneshot metadata must pass validation');
  });
});
