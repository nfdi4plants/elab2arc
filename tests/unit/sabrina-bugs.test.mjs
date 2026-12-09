import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.resolve(__dirname, '../../js');

function createMemfs(initialFiles = {}) {
  const files = new Map();
  const dirs = new Set(['/']);

  function norm(p) {
    let s = String(p || '').replace(/^\.\//, '').replace(/\/+/g, '/');
    if (!s.startsWith('/')) s = '/' + s;
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
    return s;
  }

  function ensureParentDirs(filePath) {
    const parts = norm(filePath).split('/').filter(Boolean);
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur += '/' + parts[i];
      dirs.add(cur);
    }
  }

  for (const [k, v] of Object.entries(initialFiles)) {
    const np = norm(k);
    if (v === null) {
      dirs.add(np);
      ensureParentDirs(np + '/x');
    } else {
      ensureParentDirs(np);
      files.set(np, typeof v === 'string' ? v : Buffer.from(v));
    }
  }

  const memfs = {
    existsSync(p) {
      const np = norm(p);
      return files.has(np) || dirs.has(np);
    },
    mkdirSync(p) {
      const parts = norm(p).split('/').filter(Boolean);
      let cur = '';
      for (const part of parts) {
        cur += '/' + part;
        dirs.add(cur);
      }
    },
    statSync(p) {
      const np = norm(p);
      if (dirs.has(np)) return { isDirectory: () => true, isFile: () => false, size: 0 };
      if (files.has(np)) {
        const val = files.get(np);
        return { isDirectory: () => false, isFile: () => true, size: val.length };
      }
      const err = new Error(`ENOENT: ${p}`);
      err.code = 'ENOENT';
      throw err;
    },
    readdirSync(p) {
      const np = norm(p);
      if (!dirs.has(np)) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      }
      const prefix = np === '/' ? '/' : np + '/';
      const names = new Set();
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          const first = rest.split('/')[0];
          if (first) names.add(first);
        }
      }
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          const first = rest.split('/')[0];
          if (first) names.add(first);
        }
      }
      return Array.from(names).sort();
    },
    readFileSync(p, enc) {
      const np = norm(p);
      if (!files.has(np)) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      }
      const val = files.get(np);
      if (enc === 'utf8' || enc === 'utf-8') return Buffer.isBuffer(val) ? val.toString('utf8') : String(val);
      return Buffer.isBuffer(val) ? new Uint8Array(val) : Buffer.from(String(val));
    },
    writeFileSync(p, content) {
      const np = norm(p);
      ensureParentDirs(np);
      files.set(np, content);
    },
    promises: {
      async mkdir(p) { memfs.mkdirSync(p); },
      async writeFile(p, content) { memfs.writeFileSync(p, content); },
      async readFile(p, enc) { return memfs.readFileSync(p, enc); },
      async readdir(p) { return memfs.readdirSync(p); },
      async stat(p) { return memfs.statSync(p); }
    },
    _files: files,
    _dirs: dirs
  };
  return memfs;
}

function loadScriptInSandbox(relPath, extraGlobals = {}) {
  const code = fs.readFileSync(path.join(JS_DIR, relPath), 'utf8');
  const eventTarget = new EventTarget();
  const storage = new Map();
  const domElements = extraGlobals._domElements || new Map();

  const documentStub = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
    getElementById: (id) => domElements.get(id) || null,
    querySelectorAll: (sel) => {
      const out = [];
      for (const [id, el] of domElements.entries()) {
        if (sel.includes('#' + id) || (el.dataset && sel.includes('data-llm-model-badge') && el.dataset.llmModelBadge)) {
          out.push(el);
        }
      }
      return out;
    }
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    MessageChannel,
    CustomEvent: class CustomEvent extends Event {
      constructor(type, init = {}) {
        super(type);
        this.detail = init.detail;
      }
    },
    Event,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    document: documentStub,
    ...extraGlobals
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = eventTarget.addEventListener.bind(eventTarget);
  sandbox.removeEventListener = eventTarget.removeEventListener.bind(eventTarget);
  sandbox.dispatchEvent = eventTarget.dispatchEvent.bind(eventTarget);

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: relPath });
  return sandbox;
}

function extractCoreHelperBlock(source) {
  // Load standalone pure helpers & guards from elab2arc-core20260504.js without running full DOM init
  const startSlug = source.indexOf('function sanitizeArcProjectSlug(');
  const endDesc = source.indexOf('const createNewArc = async () => {');
  const slugAndDesc = source.slice(startSlug, endDesc);

  const startCommit = source.indexOf('function buildSourceAwareCommitMessage(');
  const endCommit = source.indexOf('async function commitPush(');
  const commitMsgFn = source.slice(startCommit, endCommit);

  const startGuard = source.indexOf('function formatConversionCompletionMessage(');
  const endGuard = source.indexOf('// A conversion and a "Check for changes"');
  const guardAndModelStatus = source.slice(startGuard, endGuard);

  return `${slugAndDesc}\n${commitMsgFn}\n${guardAndModelStatus}\nwindow.Elab2ArcCoreHelpers = { formatConversionCompletionMessage, sanitizeArcProjectSlug, sanitizeGitLabDescription, buildSourceAwareCommitMessage };`;
}

// ============================================================================
// BUG 1: Tab hidden hangs conversion at 0%
// ============================================================================
test('Bug 1: Elab2ArcBackgroundGuard uses non-RAF yield, Web Locks, and emits visibility-warning', async () => {
  const coreSrc = fs.readFileSync(path.join(JS_DIR, 'elab2arc-core20260504.js'), 'utf8');
  const snippet = extractCoreHelperBlock(coreSrc);

  let lockName = null;
  let rafCalled = false;
  const warnings = [];
  const logEvents = [];

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    MessageChannel,
    Event,
    CustomEvent: class CustomEvent extends Event {
      constructor(type, init = {}) { super(type); this.detail = init.detail; }
    },
    requestAnimationFrame: () => { rafCalled = true; },
    navigator: {
      locks: {
        async request(name, opts, cb) {
          lockName = name;
          return await cb();
        }
      }
    }
  };
  const et = new EventTarget();
  sandbox.document = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener: et.addEventListener.bind(et),
    removeEventListener: et.removeEventListener.bind(et),
    dispatchEvent: et.dispatchEvent.bind(et),
    getElementById: () => null,
    querySelectorAll: () => []
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = et.addEventListener.bind(et);
  sandbox.removeEventListener = et.removeEventListener.bind(et);
  sandbox.dispatchEvent = et.dispatchEvent.bind(et);

  vm.createContext(sandbox);
  vm.runInContext(snippet, sandbox);

  sandbox.addEventListener('elab2arc:visibility-warning', (ev) => warnings.push(ev.detail));

  const res = await sandbox.Elab2ArcBackgroundGuard.runWithBackgroundGuard('test-conv', async () => {
    await sandbox.Elab2ArcBackgroundGuard.yieldAsync();
    sandbox.document.hidden = true;
    sandbox.document.visibilityState = 'hidden';
    sandbox.document.dispatchEvent(new Event('visibilitychange'));
    return 'completed';
  }, {
    onVisibilityChange(hidden) { logEvents.push(hidden); }
  });

  assert.equal(res, 'completed');
  assert.equal(rafCalled, false, 'yieldAsync must never use requestAnimationFrame');
  assert.equal(lockName, 'elab2arc-test-conv', 'must acquire Web Lock during conversion');
  assert.deepEqual(logEvents, [true]);
  assert.equal(warnings.some(w => w.hidden === true && w.taskName === 'test-conv'), true);
  assert.equal(warnings.some(w => w.hidden === false && w.ended === true), true);
});

// ============================================================================
// BUG 2: README preview first, consistent assay READMEs, encoded root links
// ============================================================================
test('Bug 2: generateARCReadmesPreview builds local preview without writing/pushing, fills omitted assays, and URL-encodes links', async () => {
  const memfs = createMemfs({
    'my-arc/isa.investigation.xlsx': 'stub',
    'my-arc/studies/Plant Growth (2026)/protocols/growth.md': '# Growth\n- Water daily',
    'my-arc/assays/RNA Seq (Day 1)/protocols/rna.md': '# RNA Seq\n- Extract RNA',
    'my-arc/assays/RNA Seq (Day 1)/dataset/plot 1.png': 'PNGDATA',
    'my-arc/assays/qPCR Validation/protocols/qpcr.md': '# qPCR\n- Run 40 cycles'
  });

  let gitAddCalls = 0;
  const sandbox = loadScriptInSandbox('modules/readme-generator20260504.js', {
    FS: { fs: memfs },
    git: {
      async add() { gitAddCalls++; }
    },
    Elab2ArcLLM: {
      async callTogetherAI(prompt, _a, meta) {
        if (meta && meta.task === 'readme_abstract_generation') {
          return JSON.stringify({ abstract: 'Project abstract.', dataOverview: 'RNA-seq and qPCR data.' });
        }
        // Intentionally omit "qPCR Validation" and return a slightly mangled key for RNA Seq
        return JSON.stringify({
          studies: { 'Plant Growth (2026)': '# Plant Growth 2026\n- Water daily' },
          assays: { 'assays/rna_seq_day_1': '# RNA Sequencing Day 1\n- Extract RNA' }
        });
      }
    }
  });

  const preview = await sandbox.Elab2ArcReadmeGen.generateARCReadmesPreview('my-arc');

  // 1. Local preview ONLY: no files written to memfs and no git.add called
  assert.equal(memfs.existsSync('my-arc/README.md'), false, 'preview must NOT write root README.md');
  assert.equal(memfs.existsSync('my-arc/assays/RNA Seq (Day 1)/README.md'), false, 'preview must NOT write assay README');
  assert.equal(gitAddCalls, 0, 'preview must NOT stage files in git');

  // 2. Consistent assay READMEs: BOTH assays present (matched + deterministic fallback)
  assert.equal(preview.assayReadmes.length, 2);
  const rnaAssay = preview.assayReadmes.find(a => a.name === 'RNA Seq (Day 1)');
  const qpcrAssay = preview.assayReadmes.find(a => a.name === 'qPCR Validation');
  assert.ok(rnaAssay && rnaAssay.path === 'assays/RNA Seq (Day 1)/README.md');
  assert.ok(rnaAssay.content.includes('RNA Sequencing Day 1'));
  assert.ok(qpcrAssay && qpcrAssay.path === 'assays/qPCR Validation/README.md');
  assert.ok(qpcrAssay.content.includes('qpcr.md'), 'omitted assay gets deterministic fallback README');

  // 3. Root README links properly URL-encode spaces & parentheses
  assert.ok(preview.rootReadme.includes('./studies/Plant%20Growth%20%282026%29/README.md'));
  assert.ok(preview.rootReadme.includes('./assays/RNA%20Seq%20%28Day%201%29/README.md'));
  assert.ok(preview.rootReadme.includes('./assays/qPCR%20Validation/README.md'));
  assert.ok(preview.rootReadme.includes('./assays/RNA%20Seq%20%28Day%201%29/dataset/plot%201.png'));

  // 4. Explicit apply writes & stages
  const applied = await sandbox.Elab2ArcReadmeGen.applyARCReadmesPreview('my-arc', preview, { stageGit: true });
  assert.equal(memfs.existsSync('my-arc/README.md'), true);
  assert.equal(memfs.existsSync('my-arc/assays/qPCR Validation/README.md'), true);
  assert.equal(applied.writtenPaths.length, 4);
  assert.equal(gitAddCalls, 4);
});

// ============================================================================
// BUG 3: Create new ARC HTTP 400 on first attempt
// ============================================================================
test('Bug 3: ARC slug/description sanitization & boolean GitLab payload prevent HTTP 400', () => {
  const coreSrc = fs.readFileSync(path.join(JS_DIR, 'elab2arc-core20260504.js'), 'utf8');
  const snippet = extractCoreHelperBlock(coreSrc);
  const sandbox = { console, Event, CustomEvent: Event };
  sandbox.window = sandbox;
  sandbox.document = { getElementById: () => null, querySelectorAll: () => [] };
  vm.createContext(sandbox);
  vm.runInContext(snippet, sandbox);

  const { sanitizeArcProjectSlug, sanitizeGitLabDescription } = sandbox.Elab2ArcCoreHelpers;

  assert.equal(sanitizeArcProjectSlug('  My ARC (2026).git  '), 'My-ARC-2026');
  assert.equal(sanitizeArcProjectSlug('---Test___ARC---'), 'Test___ARC');
  assert.equal(sanitizeArcProjectSlug('   ...   '), '');

  const desc = sanitizeGitLabDescription('# Project Title: [Your Project Title]\n## Abstract\n...', 'My-ARC-2026');
  assert.ok(desc.length <= 250 && !desc.includes('\n'));
  assert.ok(desc.includes('My-ARC-2026'));

  // Verify GitLab POST payload uses real booleans (not string 'true') and mutating POSTs are not replayed on 4xx
  const httpProxySrc = fs.readFileSync(path.join(JS_DIR, 'modules', 'http-proxy-service.js'), 'utf8');
  assert.match(coreSrc, /initialize_with_readme:\s*true/);
  assert.match(coreSrc, /lfs_enabled:\s*true/);
  assert.match(coreSrc, /Elab2ArcHttpProxy/);
  assert.match(httpProxySrc, /if \(isMutating && response\.status >= 400\)/);
});

// ============================================================================
// BUG 4: .eln import bugs (folder names, sync/metadata, commit msg, preview, ontology)
// ============================================================================
test('Bug 4: .eln import uses human-readable folder names, writes sync+metadata, source-aware commit msg, preview, and runs agentic ontology pipeline', async () => {
  const memfs = createMemfs({ 'test-arc/isa.investigation.xlsx': 'stub' });
  const domElements = new Map();
  let agentCalledWith = null;
  let commitPushArgs = null;

  const sandbox = loadScriptInSandbox('modules/alt-input-convert-20260730.js', {
    _domElements: domElements,
    FS: { fs: memfs },
    Elab2ArcISA: {
      extractProtocolInfo: () => ({ files: [] }),
      extractDatasetInfo: () => ({ files: [] }),
      generateIsaAssayElab2arcWithDatamap: async () => {},
      registerAssayToInvestigation: async () => {}
    },
    Elab2ArcLLM: {
      callTogetherAI: async () => ({ samples: [], protocols: [] })
    },
    Elab2ArcAgent: {
      shouldAutoUseAgentic: () => ({ recommended: true, summary: 'protocol' }),
      runExtractionAgent: async (opts) => {
        agentCalledWith = opts;
        return {
          llmData: {
            samples: [{ name: 'Sample A', characteristics: [] }],
            protocols: [{ name: 'Growth', parameters: [{ name: 'temperature', value: '37', unit: 'degree Celsius', termAccession: 'PATO:0000146' }] }]
          }
        };
      }
    },
    commitPush: async (...args) => { commitPushArgs = args; }
  });

  // 1. Human-readable folder names (never a 49-char hash), short suffix only on collision
  const used = new Set();
  const exp1 = {
    sourceFormat: 'eln',
    sourceEln: 'eLabFTW',
    elabid: '20260504-a1b2c3d4e5f67890abcdef1234567890abcdef12',
    title: 'Arabidopsis RNA Extraction',
    protocolEntries: [{
      title: 'Arabidopsis RNA Extraction',
      markdownOrHtml: '<p>Grow <b>Arabidopsis thaliana</b> seedlings at 22 C for 14 days, then extract total RNA using TRIzol reagent.</p>',
      isHtml: true,
      attachments: []
    }],
    datasetFiles: []
  };
  const exp2 = { ...exp1, elabid: '20260504-ffffffffffffffffffffffffffffffffffffffff' };

  const folder1 = sandbox.Elab2ArcAltInputConvert.buildAssayFolderName(exp1, 0, used, memfs, 'test-arc');
  const folder2 = sandbox.Elab2ArcAltInputConvert.buildAssayFolderName(exp2, 1, used, memfs, 'test-arc');
  assert.equal(folder1, 'Arabidopsis_RNA_Extraction');
  assert.ok(folder2.startsWith('Arabidopsis_RNA_Extraction_'), `collision should append short suffix: ${folder2}`);
  assert.notEqual(folder1, folder2);

  // 2. Clean preview model for @ui-redesign E5
  const preview = sandbox.Elab2ArcAltInputConvert.buildFilePreview({
    format: 'eln',
    experiments: [exp1],
    warnings: ['sample warning']
  }, 'export.eln');
  assert.equal(preview.entries.length, 1);
  assert.equal(preview.entries[0].title, 'Arabidopsis RNA Extraction');
  assert.equal(preview.entries[0].selected, true);
  assert.ok(!preview.entries[0].textPreview.includes('<p>'), 'HTML tags must be stripped from preview');
  assert.ok(preview.entries[0].textPreview.includes('Arabidopsis thaliana'));

  // 3. Full convertExperiment writes assays/<name>/elab2arc-metadata/ (NOT .elab2arc/sync/), runs agentic ontology pipeline, passes entryType='eln'
  await sandbox.Elab2ArcAltInputConvert._internal.convertExperiment(exp1, 0, {
    gitlabURL: 'https://git.nfdi4plants.org/u/test-arc',
    cloneUrl: 'https://git.nfdi4plants.org/u/test-arc.git',
    datahubtoken: 'tok',
    gitRoot: 'test-arc',
    llmEnabled: true,
    llmMode: 'auto',
    usedAssayNames: new Set(),
    investigation: {},
    total: 1,
    sourceLabel: 'alt-input:eln:export.eln'
  });

  assert.ok(agentCalledWith, '.eln entry must invoke Elab2ArcAgent.runExtractionAgent for ontology grounding');
  assert.ok(!agentCalledWith.protocolText.includes('<p>'), 'HTML must be converted/stripped before LLM');
  assert.equal(memfs.existsSync('test-arc/assays/Arabidopsis_RNA_Extraction/elab2arc-metadata/latest.json'), true);
  assert.equal(memfs.existsSync('test-arc/assays/Arabidopsis_RNA_Extraction/elab2arc-metadata/sync.json'), true);
  assert.equal(memfs.existsSync('test-arc/.elab2arc/sync/eln'), false, 'must NOT create top-level .elab2arc/sync/eln folder');
  const syncRec = JSON.parse(memfs.readFileSync('test-arc/assays/Arabidopsis_RNA_Extraction/elab2arc-metadata/sync.json', 'utf8'));
  assert.equal(syncRec.schema, 'elab2arc-sync/2');
  assert.equal(commitPushArgs[17], 'eln', 'commitPush must receive entryType="eln"');

  // 4. Source-aware commit messages
  const coreSrc = fs.readFileSync(path.join(JS_DIR, 'elab2arc-core20260504.js'), 'utf8');
  const gitCommitPushSrc = fs.readFileSync(path.join(JS_DIR, 'modules', 'git-commit-push-service.js'), 'utf8');
  const coreSandbox = { console, Event, CustomEvent: Event };
  coreSandbox.window = coreSandbox;
  coreSandbox.globalThis = coreSandbox;
  coreSandbox.document = { getElementById: () => null, querySelectorAll: () => [] };
  vm.createContext(coreSandbox);
  vm.runInContext(gitCommitPushSrc, coreSandbox);
  vm.runInContext(extractCoreHelperBlock(coreSrc), coreSandbox);

  const elnMsg = coreSandbox.Elab2ArcCoreHelpers.buildSourceAwareCommitMessage({
    elabid: exp1.elabid, experimentTitle: 'Arabidopsis RNA Extraction', assayId: 'Arabidopsis_RNA_Extraction',
    isStudy: false, fileCount: 1, targetPath: 'assays/Arabidopsis_RNA_Extraction', protocolFilename: 'p.md',
    fullname: 'Sabrina', sourceInstance: 'alt-input:eln:export.eln', entryType: 'eln', versionStr: '1.0', timestamp: '2026-12-07T00:00:00Z'
  });
  assert.ok(elnMsg.startsWith('feat: Import .eln archive: Arabidopsis RNA Extraction'));
  assert.ok(!elnMsg.includes('Convert eLabFTW experiment'));

  const kadiMsg = coreSandbox.Elab2ArcCoreHelpers.buildSourceAwareCommitMessage({
    elabid: '42', experimentTitle: 'Kadi Record', assayId: 'Kadi_Record',
    isStudy: false, fileCount: 0, targetPath: 'assays/Kadi_Record', protocolFilename: 'p.md',
    fullname: 'Sabrina', sourceInstance: 'alt-input:kadi4mat:https://kadi.example', entryType: 'kadi4mat', versionStr: '1.0', timestamp: '2026-12-07T00:00:00Z'
  });
  assert.ok(kadiMsg.startsWith('feat: Import Kadi4Mat record: Kadi Record'));
});

// ============================================================================
// BUG 5: Model fallback visibility
// ============================================================================
test('Bug 5: elab2arc:model-fallback updates Elab2ArcModelStatus, DOM badge, and conversion log', () => {
  const coreSrc = fs.readFileSync(path.join(JS_DIR, 'elab2arc-core20260504.js'), 'utf8');
  const snippet = extractCoreHelperBlock(coreSrc);

  const badgeEl = {
    textContent: 'glm-5.3-flash, quota OK',
    dataset: { llmModelBadge: '1' },
    _classes: new Set(['bg-success-subtle']),
    _attrs: new Map(),
    classList: {
      add(...cs) { cs.forEach(c => badgeEl._classes.add(c)); },
      remove(...cs) { cs.forEach(c => badgeEl._classes.delete(c)); }
    },
    setAttribute(k, v) { badgeEl._attrs.set(k, v); }
  };
  const domElements = new Map([['llmActiveModelBadge', badgeEl]]);
  const logged = [];
  const et = new EventTarget();

  const sandbox = {
    console,
    Event,
    CustomEvent: class CustomEvent extends Event {
      constructor(type, init = {}) { super(type); this.detail = init.detail; }
    },
    _conversionRunning: true,
    updateInfo: (msg) => logged.push(msg),
    showWarningToast: () => {}
  };
  sandbox.document = {
    getElementById: (id) => domElements.get(id) || null,
    querySelectorAll: () => [badgeEl]
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = et.addEventListener.bind(et);
  sandbox.removeEventListener = et.removeEventListener.bind(et);
  sandbox.dispatchEvent = et.dispatchEvent.bind(et);

  vm.createContext(sandbox);
  vm.runInContext(snippet, sandbox);

  sandbox.dispatchEvent(new sandbox.CustomEvent('elab2arc:model-fallback', {
    detail: {
      fromModel: 'glm-5.3-flash',
      toModel: 'glm-5.3-air',
      provider: 'dataplan',
      reason: 'rate_limit_429',
      status: 429,
      message: 'Quota exceeded on primary model',
      timestamp: Date.now()
    }
  }));

  const st = sandbox.Elab2ArcModelStatus.getActiveModelStatus();
  assert.equal(st.fallbackActive, true);
  assert.equal(st.activeModel, 'glm-5.3-air');
  assert.equal(st.fromModel, 'glm-5.3-flash');
  assert.ok(badgeEl.textContent.includes('glm-5.3-air'));
  assert.ok(badgeEl._classes.has('bg-warning'));
  assert.equal(logged.length, 1);
  assert.ok(logged[0].includes('Model fallback'));
  assert.ok(logged[0].includes('glm-5.3-air'));
});

// ============================================================================
// BUG 6: DMP & FAIR ontology suggestions mostly wrong
// ============================================================================
test('Bug 6: filterOntologySuggestions keeps relevant valid terms and drops noisy/unrelated/invalid suggestions', () => {
  const sandbox = loadScriptInSandbox('modules/dataplan-dmp-bridge.js');
  const { filterOntologySuggestions } = sandbox.Elab2ArcDmpBridge;

  const rawFixes = [
    // Valid & relevant
    { location: 'assays/a1', current: { value: 'RNA sequencing' }, suggested: { value: 'RNA sequencing assay', tan: 'OBI:0001271', resolver: 'SwateDB' } },
    { location: 'assays/a1', current: { value: 'temperature' }, suggested: { value: 'temperature', tan: 'PATO:0000146', resolver: 'OLS4' } },
    // Noisy / unrelated -> must be dropped
    { location: 'assays/a1', current: { value: 'OD600' }, suggested: { value: 'odometer', tan: 'NCIT:C99999', resolver: 'OLS4' } },
    { location: 'assays/a1', current: { value: 'PBS buffer' }, suggested: { value: 'public broadcasting service', tan: 'NCIT:C12345', resolver: 'OLS4' } },
    { location: 'assays/a1', current: { value: 'LB medium' }, suggested: { value: 'pound mass', tan: 'UO:0000100', resolver: 'OLS4' } },
    // Invalid accession -> must be dropped
    { location: 'assays/a1', current: { value: 'pH' }, suggested: { value: 'pH', tan: 'N/A', resolver: 'OLS4' } },
    // Obsolete term -> must be dropped
    { location: 'assays/a1', current: { value: 'growth' }, suggested: { value: 'obsolete growth', tan: 'GO:0000001', is_obsolete: true, resolver: 'OLS4' } },
    // Non-term literal (date / filename / number) -> must be dropped
    { location: 'assays/a1', current: { value: '2026-01-01' }, suggested: { value: 'date', tan: 'NCIT:C25164', resolver: 'OLS4' } },
    { location: 'assays/a1', current: { value: 'counts.csv' }, suggested: { value: 'CSV file', tan: 'EDAM:format_3752', resolver: 'OLS4' } }
  ];

  const { kept, filteredOut } = filterOntologySuggestions(rawFixes);
  assert.equal(kept.length, 2, `Expected 2 valid suggestions, got: ${JSON.stringify(kept)}`);
  assert.equal(filteredOut, 7);
  assert.deepEqual(Array.from(kept, k => k.suggested.tan).sort(), ['OBI:0001271', 'PATO:0000146']);
});

// ============================================================================
// BUG 7: All selected entries skipped as unchanged -> progress stays at 45%
// ============================================================================
test('Bug 7: all-skipped conversion emits clear 100% completion message and increments progress before updateInfo', () => {
  const coreSrc = fs.readFileSync(path.join(JS_DIR, 'elab2arc-core20260504.js'), 'utf8');
  const convRunnerSrc = fs.readFileSync(path.join(JS_DIR, 'modules', 'conversion-batch-runner.js'), 'utf8');
  const snippet = extractCoreHelperBlock(coreSrc);
  const sandbox = { console, Event, CustomEvent: Event };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.document = { getElementById: () => null, querySelectorAll: () => [] };
  vm.createContext(sandbox);
  vm.runInContext(convRunnerSrc, sandbox);
  vm.runInContext(snippet, sandbox);

  const { formatConversionCompletionMessage } = sandbox.Elab2ArcCoreHelpers;
  assert.equal(
    formatConversionCompletionMessage({ convertedCount: 0, skippedCount: 2, failedCount: 0, totalEntries: 2 }),
    'Done. 0 entries converted, 2 unchanged entries skipped.'
  );
  assert.equal(
    formatConversionCompletionMessage({ convertedCount: 0, skippedCount: 1, failedCount: 0, totalEntries: 1 }),
    'Done. 0 entries converted, 1 unchanged entry skipped.'
  );
  assert.equal(
    formatConversionCompletionMessage({ convertedCount: 2, skippedCount: 1, failedCount: 0, totalEntries: 3 }),
    'Done. 2 entries converted, 1 unchanged entry skipped.'
  );

  // Verify completedEntries++ occurs BEFORE updateInfo in the unified experiment/resource batch loop
  assert.match(coreSrc, /skippedUnchanged\.push\(`\$\{entryType\} \$\{entryId\}`\);\s*completedEntries\+\+;\s*updateInfo\(/);
  assert.match(coreSrc, /updateInfo\(`✓ \$\{completionMessage\}`, 100, successLinks\)/);
});
