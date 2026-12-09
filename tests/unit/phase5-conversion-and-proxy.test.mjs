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
        clearLLMStream: () => events.push('clear'),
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
    assert.deepEqual(events, ['clear', 'before', 'after']);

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
