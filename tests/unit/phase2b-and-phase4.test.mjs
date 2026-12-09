// Unit tests for Phase 2b services (Elab2ArcFsService, Elab2ArcGitCommitPush),
// Phase 3 native ESM facade (js/elab2arc-esm.mjs), and Phase 4 unified tables + domain events.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const _fsReq = require(path.join(ROOT, 'js', 'modules', 'arc-fs-export-service.js'));
const FsSvc = _fsReq && _fsReq.normalizePathSeparators ? _fsReq : globalThis.Elab2ArcFsService;

const _gitReq = require(path.join(ROOT, 'js', 'modules', 'git-commit-push-service.js'));
const GitCommitPush = _gitReq && _gitReq.formatBytes ? _gitReq : globalThis.Elab2ArcGitCommitPush;

const _tblReq = require(path.join(ROOT, 'js', 'modules', 'ui-tables.js'));
const TablesMod = _tblReq && _tblReq.renderElabWorkbenchRows ? _tblReq : globalThis.Elab2ArcTables;

const _zReq = require(path.join(ROOT, 'js', 'vendor', 'zustand-vanilla.js'));
const zustandVanilla = _zReq && _zReq.createStore ? _zReq : globalThis.ZustandVanilla;

const _sReq = require(path.join(ROOT, 'js', 'modules', 'conversion-settings-store.js'));
const StoreFactory = _sReq && _sReq.createConversionStore ? _sReq : globalThis.Elab2ArcStoreFactory;

describe('Phase 2b: Elab2ArcFsService', () => {
  it('normalizes paths, joins segments, computes dirname, and formats deterministic names', () => {
    assert.equal(FsSvc.normalizePathSeparators('arc\\assays//Exp_1\\\\isa.assay.xlsx'), 'arc/assays/Exp_1/isa.assay.xlsx');
    assert.equal(FsSvc.memfsPathDirname('arc/assays/Exp1/isa.assay.xlsx'), 'arc/assays/Exp1');
    assert.equal(FsSvc.memfsPathDirname('singlefile.md'), '.');
    assert.equal(FsSvc.memfsPathDirname('/'), '/');
    assert.equal(FsSvc.memfsPathJoin('/arc/', './assays', 'foo/../Exp1/'), 'arc/assays/Exp1');

    assert.equal(
      FsSvc.generateProtocolFilename(70, 'RNA-seq @ Test!! (Run 1) & More Details Here'),
      'eLabFTW_protocol_70_RNA-seq_Test_Run_1_More_Detail.elab2arc.md'
    );
    assert.equal(
      FsSvc.generateExperimentFolderName(42, 'CRISPR Screen / Batch 2'),
      '42-CRISPR_Screen_Batch_'
    );
    assert.equal(FsSvc.generateUploadFileName('plate.results.csv', 99), 'plate.results_99.elab2arc.csv');
    assert.equal(FsSvc.generateUploadFileName('README', 5), 'README_5.elab2arc');
  });

  it('resolves ARC base paths and target-in-ARC folders across root, assays, studies, and custom subfolders', () => {
    assert.deepEqual(FsSvc.resolveEntryBasePath('myarc', 'myarc', 'Exp_1'), {
      baseAssayPath: 'myarc/assays/Exp_1',
      useExistingStructure: false
    });
    assert.deepEqual(FsSvc.resolveEntryBasePath('myarc/studies', 'myarc', 'Study_1'), {
      baseAssayPath: 'myarc/studies/Study_1',
      useExistingStructure: false
    });
    assert.deepEqual(FsSvc.resolveEntryBasePath('myarc/assays/ExistingAssay', 'myarc', 'Exp_1'), {
      baseAssayPath: 'myarc/assays/ExistingAssay',
      useExistingStructure: true
    });
    assert.equal(FsSvc.entryTargetInArc('myarc/assays', 'myarc', 'Exp 1!'), 'assays/Exp_1_');
    assert.equal(FsSvc.entryTargetInArc('myarc/studies/Custom', 'myarc', 'Ignored'), 'studies/Custom');
  });

  it('cleanElab2ArcFiles deletes only .elab2arc artifacts and preserves user files; migrateOldFilenames renames safely', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-fs-svc-'));
    try {
      const dsDir = path.join(tmp, 'assays', 'A1', 'dataset');
      const gitDir = path.join(tmp, '.git');
      fs.mkdirSync(dsDir, { recursive: true });
      fs.mkdirSync(gitDir, { recursive: true });

      fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
      fs.writeFileSync(path.join(dsDir, 'manual_user_data.csv'), 'a,b\n1,2\n');
      fs.writeFileSync(path.join(dsDir, 'auto_10.elab2arc.csv'), 'x\n');
      fs.writeFileSync(path.join(dsDir, '0_legacy_scan.tif'), 'img');

      // getAllFilePaths and countFilesInDir skip .git
      const paths = FsSvc.getAllFilePaths(fs, tmp);
      assert.equal(paths.length, 3);
      assert.ok(paths.every((p) => !p.includes('.git')));
      assert.equal(FsSvc.countFilesInDir(fs, tmp), 3);

      // cleanElab2ArcFiles removes only .elab2arc files
      const cleaned = FsSvc.cleanElab2ArcFiles(fs, dsDir);
      assert.deepEqual(cleaned, { deleted: 1, preserved: 2 });
      assert.equal(fs.existsSync(path.join(dsDir, 'auto_10.elab2arc.csv')), false);
      assert.equal(fs.existsSync(path.join(dsDir, 'manual_user_data.csv')), true);

      // migrateOldFilenames renames legacy 0_legacy_scan.tif -> legacy_scan_501.elab2arc.tif
      const migrated = FsSvc.migrateOldFilenames(fs, dsDir, [{ id: 501, real_name: 'legacy_scan.tif' }]);
      assert.deepEqual(migrated, ['0_legacy_scan.tif → legacy_scan_501.elab2arc.tif']);
      assert.equal(fs.existsSync(path.join(dsDir, 'legacy_scan_501.elab2arc.tif')), true);
      assert.equal(fs.existsSync(path.join(dsDir, '0_legacy_scan.tif')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Phase 2b: Elab2ArcGitCommitPush', () => {
  it('formats sizes, extracts repo names, and builds source-aware commit messages', () => {
    assert.equal(GitCommitPush.formatBytes(0), '0 Bytes');
    assert.equal(GitCommitPush.formatBytes(1536), '1.5 KB');
    assert.equal(GitCommitPush.getRepoName('https://git.nfdi4plants.org/alice/demo-arc.git'), 'alice/demo-arc');

    const initMsg = GitCommitPush.buildSourceAwareCommitMessage({
      experimentTitle: 'Initial ARC setup',
      protocolFilename: 'isa.investigation.xlsx',
      versionStr: '3.0',
      timestamp: '2026-12-09'
    });
    assert.match(initMsg, /^chore: Initialize ARC structure/);

    const readmeMsg = GitCommitPush.buildSourceAwareCommitMessage({
      elabid: 'N/A',
      experimentTitle: 'Update README files',
      versionStr: '3.0',
      timestamp: '2026-12-09'
    });
    assert.match(readmeMsg, /^docs: Update README files/);

    const elnMsg = GitCommitPush.buildSourceAwareCommitMessage({
      experimentTitle: 'Exported Bench Archive',
      assayId: 'Bench_1',
      entryType: 'eln',
      sourceInstance: 'alt-input:eln:bench.eln',
      fileCount: 2
    });
    assert.match(elnMsg, /^feat: Import \.eln archive: Exported Bench Archive/);
    assert.match(elnMsg, /Files: 2 uploaded files/);

    const kadiMsg = GitCommitPush.buildSourceAwareCommitMessage({
      experimentTitle: 'Microscopy Run',
      assayId: 'Mic_1',
      entryType: 'kadi4mat',
      sourceInstance: 'https://kadi4mat.iam.kit.edu/records/12'
    });
    assert.match(kadiMsg, /^feat: Import Kadi4Mat record: Microscopy Run/);

    const elabResMsg = GitCommitPush.buildSourceAwareCommitMessage({
      elabid: 14,
      experimentTitle: 'Confocal Microscope',
      assayId: '14-Confocal',
      entryType: 'resource',
      isStudy: true,
      sourceInstance: 'https://elab.example.org/',
      fullname: 'Dr. Bob'
    });
    assert.match(elabResMsg, /^feat: Convert eLabFTW resource #14 to ARC study/);
    assert.match(elabResMsg, /database\.php\?mode=view&id=14/);
  });

  it('stageAllChanges falls back to plain git.add on LFS failure and warns cleanly', async () => {
    const added = [];
    const removed = [];
    const warnings = [];
    const fakeGit = {
      statusMatrix: async () => [
        ['assays/A1/dataset/big.bin', 0, 2, 0],
        ['assays/A1/isa.assay.xlsx', 0, 2, 0],
        ['assays/A1/old.md', 1, 0, 1],
        ['unchanged.txt', 1, 1, 1]
      ],
      add: async ({ filepath }) => { added.push(filepath); },
      remove: async ({ filepath }) => { removed.push(filepath); }
    };
    const fakeLfs = {
      isInDatasetDirectory: (p) => p.includes('/dataset/'),
      addFileWithLFS: async () => { throw new Error('502 LFS offline'); }
    };

    const res = await GitCommitPush.stageAllChanges({
      fs: {},
      git: fakeGit,
      gitRoot: 'arc',
      lfsCtx: { url: 'https://git.example/a/b.git', auth: 'Basic xx' },
      lfsService: fakeLfs,
      onWarning: (w) => warnings.push(w)
    });

    assert.deepEqual(res.added, ['assays/A1/dataset/big.bin', 'assays/A1/isa.assay.xlsx']);
    assert.deepEqual(res.deleted, ['assays/A1/old.md']);
    assert.equal(res.lfsFallbackFiles.length, 1);
    assert.deepEqual(added, ['assays/A1/dataset/big.bin', 'assays/A1/isa.assay.xlsx']);
    assert.deepEqual(removed, ['assays/A1/old.md']);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /without Git LFS/);
  });

  it('commitAndPush handles happy path, Elab2ArcPushConflict, 401, 403, and NotFoundError -> master fallback without ever forcing', async () => {
    const baseOpts = (pushImpl) => ({
      fs: {},
      git: {
        statusMatrix: async () => [],
        commit: async () => 'deadbeef1234'
      },
      http: {},
      safePushService: {
        pushWithoutForce: async (args) => {
          assert.equal(args.force, undefined, 'Must NEVER pass force: true');
          return pushImpl(args);
        }
      },
      datahubToken: 'tok-secret',
      datahubUrl: 'https://git.example/u/demo.git',
      dir: 'demo',
      gitRoot: 'demo',
      commitMessage: 'feat: test',
      proxyStrategy: { useProxy: false, cacheKey: 'git.example' },
      getGitProxy: () => 'https://proxy.example'
    });

    // 1. Happy path on main
    const ok = await GitCommitPush.commitAndPush(baseOpts(async ({ ref }) => ({ ok: true, ref })));
    assert.deepEqual(ok, { sha: 'deadbeef1234', branch: 'main', via: 'direct' });

    // 2. Elab2ArcPushConflict surfaces immediately with error toast
    const toasts = [];
    await assert.rejects(
      GitCommitPush.commitAndPush({
        ...baseOpts(async () => {
          const e = new Error('Non-fast-forward conflict');
          e.code = 'Elab2ArcPushConflict';
          throw e;
        }),
        onErrorToast: (m) => toasts.push(m)
      }),
      /Non-fast-forward conflict/
    );
    assert.equal(toasts.length, 1);

    // 3. 401 invokes onUnauthorized
    let unauthCalls = 0;
    await assert.rejects(
      GitCommitPush.commitAndPush({
        ...baseOpts(async () => { throw new Error('HTTP Error: 401 Unauthorized'); }),
        onUnauthorized: () => { unauthCalls++; }
      }),
      /token expired/i
    );
    assert.equal(unauthCalls, 1);

    // 4. 403 invokes describePermissionError + onErrorToast
    let permToast = '';
    await assert.rejects(
      GitCommitPush.commitAndPush({
        ...baseOpts(async () => { throw new Error('HTTP Error: 403 Forbidden'); }),
        describePermissionError: (code, ctx) => `Denied ${code} for ${ctx}`,
        onErrorToast: (m) => { permToast = m; }
      }),
      /Denied 403 for push to this ARC/
    );
    assert.equal(permToast, 'Denied 403 for push to this ARC');

    // 5. NotFoundError on main falls back cleanly to master
    const pushedRefs = [];
    const masterRes = await GitCommitPush.commitAndPush(baseOpts(async ({ ref }) => {
      pushedRefs.push(ref);
      if (ref === 'main') {
        const e = new Error('Could not find refs/heads/main');
        e.name = 'NotFoundError';
        throw e;
      }
      return { ok: true };
    }));
    assert.deepEqual(pushedRefs, ['main', 'master']);
    assert.equal(masterRes.branch, 'master');
  });
});

describe('Phase 3: Native ES Module facade (js/elab2arc-esm.mjs)', () => {
  it('loads via native dynamic import() and exposes all service getters cleanly', async () => {
    const modUrl = pathToFileURL(path.join(ROOT, 'js', 'elab2arc-esm.mjs')).href;
    const facade = await import(modUrl);
    for (const fnName of [
      'getStore',
      'getStoreFactory',
      'getWorkspaceManager',
      'getGitService',
      'getGitCommitPush',
      'getSyncRunner',
      'getConversionRunner',
      'getFsService',
      'getSyncEngine',
      'getTablesPresenter'
    ]) {
      assert.equal(typeof facade[fnName], 'function', `ESM facade missing ${fnName}`);
      assert.equal(typeof facade.default[fnName], 'function', `ESM facade default export missing ${fnName}`);
    }
    globalThis.Elab2ArcFsService = FsSvc;
    globalThis.Elab2ArcGitCommitPush = GitCommitPush;
    globalThis.Elab2ArcTables = TablesMod;
    assert.equal(facade.getFsService(), FsSvc);
    assert.equal(facade.getGitCommitPush(), GitCommitPush);
    assert.equal(facade.getTablesPresenter(), TablesMod);
  });
});

describe('Phase 4: Unified Elab2ArcTables & MutationObserver-free domain events', () => {
  it('renderInlineSyncStatusBadge renders all canonical badge states and escapes workbench XSS', () => {
    assert.match(TablesMod.renderInlineSyncStatusBadge('unchanged'), /Synced/);
    assert.match(TablesMod.renderInlineSyncStatusBadge('changed'), /Modified/);
    assert.match(TablesMod.renderInlineSyncStatusBadge('new'), /New/);
    assert.match(TablesMod.renderInlineSyncStatusBadge('llm-model-changed'), /Model changed/);
    assert.match(TablesMod.renderInlineSyncStatusBadge('llm-requested'), /Needs AI/);
    assert.match(TablesMod.renderInlineSyncStatusBadge('checking'), /Checking…/);
    assert.match(TablesMod.renderInlineSyncStatusBadge('error'), /Check failed/);
    assert.equal(TablesMod.renderInlineSyncStatusBadge(''), '');

    const html = TablesMod.renderElabWorkbenchRows(
      [{ id: 70, title: 'Exp <img src=x onerror=alert(1)>', date: '2026-12-09', fullname: 'Alice' }],
      'Experiment',
      { short: 'Exp', displayName: 'Experiment', hasPreview: true },
      { syncStatusMap: { 'experiment:70': 'unchanged' }, previewCache: { 70: { ok: true } } }
    );
    assert.ok(html.includes('id="checkExp70"'));
    assert.ok(html.includes('data-sync-key="experiment:70"'));
    assert.ok(html.includes('Synced'));
    assert.ok(html.includes('id="graphExp70"'));
    assert.ok(!html.includes('id="graphExp70" class="btn btn-sm btn-outline-primary py-0 px-1 d-none"'));
    assert.ok(!html.includes('<img src=x'), 'XSS payload must be escaped');
  });

  it('ui-redesign-controller responds to all 4 elab2arc:* domain events with MutationObserver completely absent', () => {
    const dom = new JSDOM(`<!doctype html><html><body>
      <table id="userProjectsTableOuter"><tbody id="userProjectsTable"></tbody></table>
      <table id="elabTableOuter"><tbody id="elabTable"></tbody></table>
      <div id="pbarModal" style="width: 1%" aria-valuenow="1"></div>
      <div id="pbarLabel">Converting entry 1/2</div>
      <div id="arcProgressWrap" class="d-none">
        <div id="arcInlineProgressBar" style="width: 0%" aria-valuenow="0"></div>
        <span id="arcInlineProgressLabel"></span>
        <span id="arcInlineProgressPct">0%</span>
      </div>
      <div id="detailedStatus"></div>
      <pre id="arcInlineLogContent"></pre>
      <textarea id="elabExperimentid"></textarea>
      <textarea id="elabResourceid"></textarea>
    </body></html>`, { url: 'http://localhost/', runScripts: 'outside-only' });

    try {
      // Explicitly remove MutationObserver inside JSDOM window to prove Phase 4 requires ZERO MutationObservers!
      dom.window.MutationObserver = undefined;
      dom.window.ZustandVanilla = zustandVanilla;
      dom.window.Elab2ArcTables = TablesMod;

      const store = StoreFactory.createConversionStore({ zustand: zustandVanilla, storage: null });
      dom.window.Elab2ArcStore = store;

      // Load ui-redesign-controller.js cleanly inside the JSDOM window context
      const ctrlSrc = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'ui-redesign-controller.js'), 'utf8');
      const ctx = dom.getInternalVMContext();
      vm.runInContext(ctrlSrc, ctx, { filename: 'ui-redesign-controller.js' });
      dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));

      // 1. elab2arc:projects-rendered enhances rows with radio inputs
      const projTbody = dom.window.document.getElementById('userProjectsTable');
      projTbody.innerHTML = `<tr class="arc-project-row">
        <td class="arc-col-num">1</td>
        <td class="arc-col-name">my-demo-arc</td>
        <td class="arc-col-link"><a href="https://git.example/u/my-demo-arc">link</a></td>
        <td><button data-action="select-assay" data-name="my-demo-arc" data-url="https://git.example/u/my-demo-arc.git">Use</button></td>
      </tr>`;
      dom.window.dispatchEvent(new dom.window.CustomEvent('elab2arc:projects-rendered', { detail: { count: 1 } }));
      assert.ok(dom.window.document.getElementById('arcRadio_0'), 'projects-rendered event must enhance ARC row with radio input');

      // 2. elab2arc:elab-table-rendered updates live inline sync badges from store
      store.getState().setArcTarget({
        key: 'https://git.example/u/my-demo-arc',
        name: 'my-demo-arc',
        gitUrl: 'https://git.example/u/my-demo-arc.git'
      });
      store.getState().setArcSyncCache('https://git.example/u/my-demo-arc', {
        headOid: 'abc123',
        coversFullArc: true,
        arcRecords: [{ source: { type: 'experiment', id: 70 }, target: 'assays/Exp_70' }],
        rows: [{ type: 'experiment', id: 70, status: 'unchanged', needsConversion: false }]
      });
      const elabTbody = dom.window.document.getElementById('elabTable');
      elabTbody.innerHTML = TablesMod.renderElabWorkbenchRows(
        [{ id: 70, title: 'Exp 70', date: '2026-12-09', fullname: 'Alice' }],
        'Experiment',
        { short: 'Exp', displayName: 'Experiment', hasPreview: true }
      );
      dom.window.dispatchEvent(new dom.window.CustomEvent('elab2arc:elab-table-rendered', { detail: { count: 1, action: 'update' } }));
      const badgeSlot = dom.window.document.querySelector('.elab-inline-sync-slot[data-sync-key="experiment:70"]');
      assert.ok(badgeSlot && badgeSlot.textContent.includes('Synced'), 'elab-table-rendered must hydrate inline sync badge');

      // 3. elab2arc:conversion-progress mirrors progress bar into inline workbench bar
      const pbarModal = dom.window.document.getElementById('pbarModal');
      pbarModal.style.width = '64%';
      pbarModal.setAttribute('aria-valuenow', '64');
      dom.window.dispatchEvent(new dom.window.CustomEvent('elab2arc:conversion-progress', { detail: { progress: 64 } }));
      assert.equal(dom.window.document.getElementById('arcInlineProgressPct').textContent, '64%');
      assert.equal(dom.window.document.getElementById('arcInlineProgressBar').style.width, '64%');
      assert.equal(dom.window.document.getElementById('arcProgressWrap').classList.contains('d-none'), false);

      // 4. elab2arc:conversion-log mirrors detailedStatus into arcInlineLogContent
      dom.window.document.getElementById('detailedStatus').textContent = 'Pushing commit to DataHUB...';
      dom.window.dispatchEvent(new dom.window.CustomEvent('elab2arc:conversion-log', { detail: { text: 'Pushing commit to DataHUB...' } }));
      assert.equal(dom.window.document.getElementById('arcInlineLogContent').textContent, 'Pushing commit to DataHUB...');
    } finally {
      dom.window.close();
    }
  });
});
