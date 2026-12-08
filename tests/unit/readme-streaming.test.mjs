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
          const first = d.slice(prefix.length).split('/')[0];
          if (first) names.add(first);
        }
      }
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const first = f.slice(prefix.length).split('/')[0];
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
    }
  };
  return memfs;
}

function createDomElement(initialText = '') {
  const el = {
    textContent: initialText,
    scrollTop: 0,
    get scrollHeight() { return String(this.textContent || '').length * 10; }
  };
  return el;
}

function loadReadmeModule(extraGlobals = {}) {
  const code = fs.readFileSync(path.join(JS_DIR, 'modules/readme-generator20260504.js'), 'utf8');
  const storage = new Map();
  const domElements = extraGlobals._domElements || new Map();

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    document: {
      getElementById: (id) => domElements.get(id) || null
    },
    ...extraGlobals
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'modules/readme-generator20260504.js' });
  return { sandbox, storage, domElements };
}

// ============================================================================
// 1. Feature Flag: ADVANCED_README_ENABLED = false by default + overrides
// ============================================================================
test('ADVANCED_README_ENABLED defaults to false and gates Elab2ArcReadme until overridden', async () => {
  const memfs = createMemfs({
    'arc-1/isa.investigation.xlsx': 'stub',
    'arc-1/assays/AssayA/protocols/p.md': '# Assay A\n- Measure OD600'
  });

  let llmCalls = 0;
  const { sandbox, storage } = loadReadmeModule({
    FS: { fs: memfs },
    Elab2ArcLLM: {
      async chatCompletion() {
        llmCalls++;
        return {
          content: JSON.stringify({
            studies: {},
            assays: { AssayA: '# Assay A\n- Measured OD600' }
          }),
          model: 'test-model'
        };
      }
    }
  });

  assert.equal(sandbox.Elab2ArcReadme.ADVANCED_README_ENABLED, false);
  assert.equal(sandbox.Elab2ArcReadmeGen.ADVANCED_README_ENABLED, false);
  assert.equal(sandbox.Elab2ArcReadme.isEnabled(), false);

  // 1a. Disabled by default: returns disabled result without calling LLM
  const stepsDisabled = [];
  const resDisabled = await sandbox.Elab2ArcReadme.generateARCReadmesPreview('arc-1', {
    onStep: (s) => stepsDisabled.push(s)
  });
  assert.equal(resDisabled.disabled, true);
  assert.equal(llmCalls, 0, 'LLM must not be called when feature flag is disabled');
  assert.equal(stepsDisabled.some(s => s.step === 'disabled' && s.status === 'disabled'), true);

  // 1b. generateARCReadmes also respects disabled state and writes nothing
  const runDisabled = await sandbox.Elab2ArcReadme.generateARCReadmes('arc-1');
  assert.equal(runDisabled.disabled, true);
  assert.equal(runDisabled.writtenPaths.length, 0);
  assert.equal(memfs.existsSync('arc-1/README.md'), false);

  // 1c. throwIfDisabled option throws structured error
  await assert.rejects(
    () => sandbox.Elab2ArcReadme.generateARCReadmesPreview('arc-1', { throwIfDisabled: true }),
    (err) => err && err.code === 'ADVANCED_README_DISABLED'
  );

  // 1d. Override via opts.forceEnable = true (does not mutate global flag)
  const forced = await sandbox.Elab2ArcReadme.generateARCReadmesPreview('arc-1', { forceEnable: true });
  assert.equal(forced.disabled, false);
  assert.ok(llmCalls >= 1);
  assert.equal(sandbox.Elab2ArcReadme.ADVANCED_README_ENABLED, false, 'forceEnable must not mutate global flag');

  // 1e. Override via localStorage.getItem('elab2arc_enable_advanced_readme') === 'true'
  llmCalls = 0;
  storage.set('elab2arc_enable_advanced_readme', 'true');
  assert.equal(sandbox.Elab2ArcReadme.isEnabled(), true);
  const viaStorage = await sandbox.Elab2ArcReadme.generateARCReadmesPreview('arc-1');
  assert.equal(viaStorage.disabled, false);
  assert.ok(llmCalls >= 1);

  // 1f. Global flag setter syncs between Elab2ArcReadme and Elab2ArcReadmeGen
  storage.delete('elab2arc_enable_advanced_readme');
  assert.equal(sandbox.Elab2ArcReadme.isEnabled(), false);
  sandbox.Elab2ArcReadme.ADVANCED_README_ENABLED = true;
  assert.equal(sandbox.Elab2ArcReadmeGen.ADVANCED_README_ENABLED, true);
  assert.equal(sandbox.Elab2ArcReadme.isEnabled(), true);

  // 1g. setEnabled with persist syncs localStorage
  sandbox.Elab2ArcReadme.setEnabled(false, { persist: true });
  assert.equal(sandbox.Elab2ArcReadme.ADVANCED_README_ENABLED, false);
  assert.equal(storage.get('elab2arc_enable_advanced_readme'), undefined);
});

// ============================================================================
// 2. Compact ARC-Index extraction & <= 600 chars/assay token budget
// ============================================================================
test('buildCompactArcIndex extracts investigation, conversion_metadata, protocols/*.json steps/params within <= 600 chars/assay and cuts tokens dramatically', async () => {
  const hugeRawProtocol = '# Glucose and CCCP Treatment\n' + 'Detailed verbose protocol paragraph with repetitive lab bench notes. '.repeat(500);
  const hugeRawCsv = 'sample,od600,time\n' + 'S1,0.42,10\n'.repeat(4000);
  const hugePromptDump = 'RAW_PROMPT_HISTORY '.repeat(2500);

  const memfs = createMemfs({
    'big-arc/isa.investigation.xlsx': 'xlsx',
    'big-arc/isa.investigation.json': JSON.stringify({
      title: 'E. coli Bioenergetics under CCCP',
      description: 'Investigating glucose and protonophore stress in E. coli K-12.',
      people: [{ firstName: 'Jane', lastName: 'Doe' }]
    }),
    'big-arc/studies/GrowthStudy/protocols/growth.md': '# Culture Growth\n- Inoculate LB medium at 37 C\n- Shake at 200 rpm\n' + 'Extra notes. '.repeat(400),
    'big-arc/studies/GrowthStudy/resources/media_recipe.txt': 'LB broth recipe ' + 'x'.repeat(5000),
    'big-arc/assays/Glucose_CCCP/isa.assay.xlsx': 'xlsx',
    'big-arc/assays/Glucose_CCCP/elab2arc-metadata/latest.json': JSON.stringify({
      source: { elabftw: { experimentId: '63609', title: 'EXP_JaE_008 Glucose & CCCP', author: 'Jane Doe', type: 'experiment' } },
      llm: { enabled: true, prompt: { full: hugePromptDump } },
      results: { status: 'success', samplesExtracted: 12, protocolsExtracted: 3 }
    }),
    'big-arc/assays/Glucose_CCCP/protocols/extracted.elab2arc.json': JSON.stringify({
      measurementType: 'optical density',
      technologyType: 'plate reader spectrophotometry',
      samples: [
        { name: 'WT_Glucose_1', organism: 'Escherichia coli' },
        { name: 'WT_CCCP_1', organism: 'Escherichia coli' }
      ],
      protocols: [
        {
          name: 'Overnight Preculture',
          parameters: [
            { name: 'temperature', value: '37', unit: '°C' },
            { name: 'shaking speed', value: '200', unit: 'rpm' }
          ]
        },
        {
          name: 'CCCP Treatment',
          parameters: [
            { name: 'CCCP concentration', value: '10', unit: 'µM' },
            { name: 'glucose concentration', value: '20', unit: 'mM' }
          ]
        },
        {
          name: 'OD600 Measurement',
          parameters: [
            { name: 'wavelength', value: '600', unit: 'nm' }
          ]
        }
      ]
    }),
    'big-arc/assays/Glucose_CCCP/protocols/protocol.md': hugeRawProtocol,
    'big-arc/assays/Glucose_CCCP/dataset/plate_readings.csv': hugeRawCsv,
    'big-arc/assays/Glucose_CCCP/dataset/figures/growth_curve.png': 'PNG'
  });

  const capturedPrompts = [];
  const { sandbox } = loadReadmeModule({
    FS: { fs: memfs },
    Elab2ArcLLM: {
      async chatCompletion({ messages }) {
        capturedPrompts.push(messages.map(m => m.content).join('\n'));
        if (capturedPrompts.length === 1) {
          return {
            content: JSON.stringify({
              studies: { GrowthStudy: '# GrowthStudy\n- Inoculate LB' },
              assays: { Glucose_CCCP: '# Glucose CCCP\n- Overnight Preculture\n- CCCP Treatment' }
            }),
            model: 'glm-5.3-flash'
          };
        }
        return {
          content: JSON.stringify({
            abstract: 'E. coli bioenergetics study.',
            dataOverview: 'OD600 plate reader CSV datasets.'
          }),
          model: 'glm-5.3-flash'
        };
      }
    }
  });

  const index = await sandbox.Elab2ArcReadme.buildCompactArcIndex('big-arc');
  const studyEntry = index.studies.GrowthStudy;
  const assayEntry = index.assays.Glucose_CCCP;

  // Strict <= 600 chars/entry budget
  assert.ok(studyEntry.compactSummary.length <= 600, `Study summary too long: ${studyEntry.compactSummary.length}`);
  assert.ok(assayEntry.compactSummary.length <= 600, `Assay summary too long: ${assayEntry.compactSummary.length}`);

  // High-signal extracted metadata preserved
  assert.ok(assayEntry.compactSummary.includes('Overnight Preculture'));
  assert.ok(assayEntry.compactSummary.includes('CCCP Treatment'));
  assert.ok(assayEntry.compactSummary.includes('temperature=37 °C'));
  assert.ok(assayEntry.compactSummary.includes('Escherichia coli'));
  assert.ok(assayEntry.compactSummary.includes('./dataset/figures/growth_curve.png'));
  assert.equal(index.investigation.title, 'E. coli Bioenergetics under CCCP');
  assert.ok(index.metrics.savedPct >= 90, `Expected >=90% token reduction, got ${index.metrics.savedPct}%`);

  // Run preview and verify raw huge protocol / CSV / prompt dump were NEVER sent to LLM
  const preview = await sandbox.Elab2ArcReadme.generateARCReadmesPreview('big-arc', { forceEnable: true });
  assert.equal(capturedPrompts.length, 2);
  assert.ok(capturedPrompts[0].length < 2500, `Compact prompt should stay small, got ${capturedPrompts[0].length} chars`);
  assert.equal(capturedPrompts[0].includes('RAW_PROMPT_HISTORY'), false);
  assert.equal(capturedPrompts[0].includes('Detailed verbose protocol paragraph'), false);
  assert.equal(capturedPrompts[0].includes('S1,0.42,10'), false);
  assert.equal(preview.metrics.llmMode, 'chatCompletion');
  assert.equal(preview.metrics.modelUsed, 'glm-5.3-flash');
});

// ============================================================================
// 3. Real-time streaming via chatCompletion + onStreamDelta + streamContainerId + onStep
// ============================================================================
test('streams live deltas via Elab2ArcLLM.chatCompletion to onStreamDelta and streamContainerId without double-appending', async () => {
  const memfs = createMemfs({
    'stream-arc/isa.investigation.xlsx': 'stub',
    'stream-arc/assays/Metabolomics/protocols/metab.json': JSON.stringify({
      protocols: [{ name: 'LC-MS Run', parameters: [{ name: 'column', value: 'C18' }] }]
    })
  });

  // Case A: Mock chatCompletion ONLY calls onStreamDelta (does not write DOM itself)
  const domElA = createDomElement('stale previous content');
  const deltasA = [];
  const stepsA = [];
  const progressA = [];

  const { sandbox: sbA } = loadReadmeModule({
    _domElements: new Map([['readmeStreamBox', domElA]]),
    FS: { fs: memfs },
    Elab2ArcLLM: {
      async chatCompletion({ onStreamDelta, messages }) {
        const isAbstract = messages[1].content.includes('dataOverview');
        if (!isAbstract) {
          onStreamDelta({ kind: 'reasoning', delta: 'Planning assay summary...' });
          const payload = '<think>internal</think>\n' + JSON.stringify({
            studies: {},
            assays: { Metabolomics: '# Metabolomics\n- LC-MS Run on C18 column' }
          });
          // Stream in 4 chunks
          const chunks = [payload.slice(0, 24), payload.slice(24, 55), payload.slice(55, 85), payload.slice(85)];
          for (const ch of chunks) {
            onStreamDelta({ kind: 'content', delta: ch });
          }
          return { content: payload, model: 'streaming-model', usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 } };
        }
        const abs = JSON.stringify({ abstract: 'Metabolomics workflow.', dataOverview: 'LC-MS data.' });
        onStreamDelta({ kind: 'content', delta: abs.slice(0, 20) });
        onStreamDelta({ kind: 'content', delta: abs.slice(20) });
        return { content: abs, model: 'streaming-model', usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 } };
      },
      async callTogetherAI() {
        throw new Error('callTogetherAI must NOT be called when chatCompletion succeeds');
      }
    }
  });

  const previewA = await sbA.Elab2ArcReadme.generateARCReadmesPreview('stream-arc', {
    forceEnable: true,
    streamContainerId: 'readmeStreamBox',
    onStreamDelta: (d) => deltasA.push(d),
    onStep: (s) => stepsA.push(s),
    onProgress: (msg, pct) => progressA.push({ msg, pct })
  });

  assert.equal(previewA.disabled, false);
  assert.equal(previewA.metrics.llmMode, 'chatCompletion');
  assert.equal(previewA.metrics.usage.total_tokens, 245);
  assert.ok(previewA.assayReadmes[0].content.includes('LC-MS Run on C18 column'));
  assert.equal(previewA.abstract, 'Metabolomics workflow.');

  // Stale text was cleared and live tokens streamed into DOM container
  assert.equal(domElA.textContent.includes('stale previous content'), false);
  assert.ok(domElA.textContent.includes('Planning assay summary...'));
  assert.ok(domElA.textContent.includes('LC-MS Run on C18 column'));
  assert.ok(domElA.scrollTop > 0, 'stream container should auto-scroll');

  // Deltas received in real time with reasoning + content + monotonic accumulatedChars
  assert.equal(deltasA[0].kind, 'reasoning');
  assert.equal(deltasA.filter(d => d.kind === 'content').length, 6);
  for (let i = 1; i < deltasA.length; i++) {
    assert.ok(deltasA[i].accumulatedChars > deltasA[i - 1].accumulatedChars);
  }

  // Step timeline covers all 5 workflow phases and reaches 100%
  const stepIds = stepsA.map(s => s.step);
  assert.ok(stepIds.includes('index'));
  assert.ok(stepIds.includes('plan'));
  assert.ok(stepIds.includes('entries'));
  assert.ok(stepIds.includes('abstract'));
  assert.ok(stepIds.includes('assemble'));
  assert.equal(stepsA[stepsA.length - 1].progress, 100);
  assert.equal(progressA[progressA.length - 1].pct, 100);

  // Case B: Real llm-service behavior where chatCompletion writes directly to streamContainerId BEFORE calling onStreamDelta
  const domElB = createDomElement('');
  const { sandbox: sbB } = loadReadmeModule({
    _domElements: new Map([['readmeStreamBoxB', domElB]]),
    FS: { fs: memfs },
    Elab2ArcLLM: {
      async chatCompletion({ streamContainerId, onStreamDelta, messages }) {
        const el = sbB.document.getElementById(streamContainerId);
        const isAbstract = messages[1].content.includes('dataOverview');
        const payload = isAbstract
          ? JSON.stringify({ abstract: 'AbsB.', dataOverview: 'DataB.' })
          : JSON.stringify({ studies: {}, assays: { Metabolomics: '# UNIQUE_MARKER_TOKEN' } });
        // Simulate real llm-service appendToLLMStream BEFORE onStreamDelta
        if (el) el.textContent += payload;
        onStreamDelta({ kind: 'content', delta: payload });
        return { content: payload, model: 'real-sse-sim' };
      }
    }
  });

  await sbB.Elab2ArcReadme.generateARCReadmesPreview('stream-arc', {
    forceEnable: true,
    streamContainerId: 'readmeStreamBoxB'
  });

  const occurrences = domElB.textContent.split('UNIQUE_MARKER_TOKEN').length - 1;
  assert.equal(occurrences, 1, `Expected UNIQUE_MARKER_TOKEN once (no double-append), found ${occurrences}`);
});

// ============================================================================
// 4. Clean Fallback Chain: callTogetherAI & Deterministic Local Markdown
// ============================================================================
test('falls back cleanly to callTogetherAI when chatCompletion is absent, and to deterministic local Markdown when LLM is unavailable', async () => {
  const memfs = createMemfs({
    'fallback-arc/isa.investigation.xlsx': 'stub',
    'fallback-arc/assays/Proteomics/conversion_metadata.json': JSON.stringify({
      source: { elabftw: { title: 'Shotgun Proteomics', author: 'Dr. Ada' } }
    }),
    'fallback-arc/assays/Proteomics/protocols/steps.json': JSON.stringify({
      measurementType: 'mass spectrometry',
      samples: [{ name: 'S1', organism: 'Arabidopsis thaliana' }],
      protocols: [{ name: 'Trypsin Digestion', parameters: [{ name: 'temp', value: '37', unit: '°C' }] }]
    }),
    'fallback-arc/assays/Proteomics/dataset/spectra.mzML': 'BIN',
    'fallback-arc/assays/Proteomics/dataset/volcano.png': 'PNG'
  });

  // 4a. Fallback to callTogetherAI
  const legacyDeltas = [];
  const { sandbox: sbLegacy } = loadReadmeModule({
    FS: { fs: memfs },
    Elab2ArcLLM: {
      async callTogetherAI(_prompt, _test, meta) {
        if (meta?.task === 'readme_abstract_generation') {
          return JSON.stringify({ abstract: 'Legacy abstract.', dataOverview: 'mzML spectra.' });
        }
        return JSON.stringify({
          studies: {},
          assays: { Proteomics: '# Proteomics\n- Trypsin Digestion' }
        });
      }
    }
  });

  const legacyPreview = await sbLegacy.Elab2ArcReadme.generateARCReadmesPreview('fallback-arc', {
    forceEnable: true,
    onStreamDelta: (d) => legacyDeltas.push(d)
  });
  assert.equal(legacyPreview.metrics.llmMode, 'callTogetherAI');
  assert.equal(legacyPreview.abstract, 'Legacy abstract.');
  assert.ok(legacyDeltas.length >= 2, 'callTogetherAI fallback should still emit stream deltas');

  // 4b. Offline / No LLM -> Deterministic Local Markdown (rich with extracted steps, params, links, images, abstract)
  const offlineDom = createDomElement('');
  const { sandbox: sbOffline } = loadReadmeModule({
    _domElements: new Map([['offlineStream', offlineDom]]),
    FS: { fs: memfs }
    // No Elab2ArcLLM global at all!
  });

  const detPreview = await sbOffline.Elab2ArcReadme.generateARCReadmesPreview('fallback-arc', {
    forceEnable: true,
    streamContainerId: 'offlineStream'
  });
  assert.equal(detPreview.disabled, false);
  assert.equal(detPreview.metrics.llmMode, 'deterministic');
  assert.equal(detPreview.assayReadmes.length, 1);
  const assayMd = detPreview.assayReadmes[0].content;
  assert.ok(assayMd.includes('Shotgun Proteomics'));
  assert.ok(assayMd.includes('Trypsin Digestion'));
  assert.ok(assayMd.includes('temp=37 °C'));
  assert.ok(assayMd.includes('./dataset/spectra.mzML'));
  assert.ok(assayMd.includes('![volcano.png](./dataset/volcano.png)'));
  assert.ok(detPreview.abstract.includes('Arabidopsis thaliana'));
  assert.ok(detPreview.rootReadme.includes('./assays/Proteomics/README.md'));
  assert.ok(offlineDom.textContent.includes('deterministic'));

  // 4c. Provider error (privacy consent denied) fails fast to deterministic without crashing
  let callTogetherAttempts = 0;
  const { sandbox: sbConsent } = loadReadmeModule({
    FS: { fs: memfs },
    Elab2ArcLLM: {
      async chatCompletion() {
        return { content: '', error: 'No privacy consent for the selected cloud LLM provider' };
      },
      async callTogetherAI() {
        callTogetherAttempts++;
        return null;
      }
    }
  });
  const consentPreview = await sbConsent.Elab2ArcReadme.generateARCReadmesPreview('fallback-arc', { forceEnable: true });
  assert.equal(consentPreview.metrics.llmMode, 'deterministic');
  assert.equal(callTogetherAttempts, 0, 'non-retryable privacy consent error must fail fast without retrying callTogetherAI');
});

// ============================================================================
// 5. Hierarchical Batching (>6 entries) & AbortSignal cancellation
// ============================================================================
test('automatically batches large ARCs (>6 entries) and supports AbortController cancellation', async () => {
  const files = { 'large-arc/isa.investigation.xlsx': 'stub' };
  for (let i = 1; i <= 8; i++) {
    files[`large-arc/assays/Assay_${i}/protocols/p.json`] = JSON.stringify({
      protocols: [{ name: `Step_${i}`, parameters: [{ name: 'idx', value: String(i) }] }]
    });
  }
  const memfs = createMemfs(files);

  let entryBatchCalls = 0;
  let abstractCalls = 0;
  const { sandbox } = loadReadmeModule({
    FS: { fs: memfs },
    Elab2ArcLLM: {
      async chatCompletion({ messages }) {
        const userMsg = messages[1].content;
        if (userMsg.includes('dataOverview')) {
          abstractCalls++;
          return { content: JSON.stringify({ abstract: 'Eight assays.', dataOverview: 'JSON protocols.' }), model: 'batch-llm' };
        }
        entryBatchCalls++;
        const assays = {};
        const matches = userMsg.matchAll(/### Assay: (Assay_\d+)/g);
        for (const m of matches) {
          assays[m[1]] = `# ${m[1]}\n- Generated in batch ${entryBatchCalls}`;
        }
        return { content: JSON.stringify({ studies: {}, assays }), model: 'batch-llm' };
      }
    }
  });

  const preview = await sandbox.Elab2ArcReadme.generateARCReadmesPreview('large-arc', {
    forceEnable: true,
    batchSize: 4
  });

  assert.equal(entryBatchCalls, 2, '8 assays with batchSize=4 should execute in 2 compact batches');
  assert.equal(abstractCalls, 1);
  assert.equal(preview.assayReadmes.length, 8);
  assert.equal(preview.metrics.batchCount, 2);
  assert.ok(preview.assayReadmes.find(a => a.name === 'Assay_8').content.includes('Generated in batch 2'));

  // AbortController cancellation
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => sandbox.Elab2ArcReadme.generateARCReadmesPreview('large-arc', {
      forceEnable: true,
      signal: ac.signal
    }),
    (err) => err && (err.name === 'AbortError' || err.isUserAbort === true)
  );
});
