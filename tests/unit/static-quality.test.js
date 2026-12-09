// Phase 3 static quality gate + unit tests for app-state.js and ui-tables.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const MODULES_DIR = path.join(ROOT, 'js', 'modules');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const CORE_SRC = fs.readFileSync(path.join(ROOT, 'js', 'elab2arc-core20260504.js'), 'utf8');

const _stateReq = require('../../js/modules/app-state.js');
const AppStateMod = _stateReq && _stateReq.createAppState ? _stateReq : globalThis.Elab2ArcState;
const _tblReq = require('../../js/modules/ui-tables.js');
const TablesMod = _tblReq && _tblReq.renderElabTableRows ? _tblReq : globalThis.Elab2ArcTables;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('Static gate: all js/modules/*.js and core pass node --check syntax validation', () => {
  const files = fs.readdirSync(MODULES_DIR)
    .filter(f => f.endsWith('.js'))
    .map(f => path.join(MODULES_DIR, f));
  files.push(path.join(ROOT, 'js', 'vendor', 'zustand-vanilla.js'));
  files.push(path.join(ROOT, 'js', 'elab2arc-core20260504.js'));
  for (const f of files) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  }
});

test('Static gate: every <script src="./js/modules/..."> and ./js/vendor/... in index.html exists, has ?v=, and loads before core', () => {
  const coreIdx = INDEX_HTML.indexOf('js/elab2arc-core20260504.js');
  assert.ok(coreIdx > 0, 'elab2arc-core20260504.js script tag missing');
  const re = /<script[^>]+src="\.\/(js\/(?:modules|vendor)\/[^"?]+)(\?v=[^"]+)?"/g;
  let m, count = 0;
  while ((m = re.exec(INDEX_HTML)) !== null) {
    count++;
    const relPath = m[1];
    const query = m[2];
    assert.ok(fs.existsSync(path.join(ROOT, relPath)), `Missing script on disk: ${relPath}`);
    assert.ok(query && query.startsWith('?v='), `Missing ?v= cache buster on ${relPath}`);
    assert.ok(m.index < coreIdx, `Module ${relPath} must load before elab2arc-core20260504.js`);
  }
  assert.ok(count >= 25, `Expected >=25 module+vendor script tags, found ${count}`);
  assert.ok(CORE_SRC.includes('shouldUseIncrementalSync()'), 'Core checkIncrementalSync must delegate to unified Elab2ArcStore.shouldUseIncrementalSync()');
  assert.ok(CORE_SRC.includes('Elab2ArcWorkspace'), 'Core must delegate workspace isolation/cache to Elab2ArcWorkspace');
  assert.ok(CORE_SRC.includes('Elab2ArcGitService'), 'Core must delegate Git clone & HEAD probing to Elab2ArcGitService');
  assert.ok(CORE_SRC.includes('Elab2ArcGitCommitPush'), 'Core must delegate Git staging/commit/push/ZIP to Elab2ArcGitCommitPush');
  assert.ok(CORE_SRC.includes('Elab2ArcSyncRunner'), 'Core must delegate sync-check orchestration to Elab2ArcSyncRunner');
  const PIPELINE_SRC = fs.readFileSync(path.join(MODULES_DIR, 'conversion-pipeline.js'), 'utf8');
  assert.ok(CORE_SRC.includes('Elab2ArcConversionPipeline'), 'Core must delegate conversion orchestration to Elab2ArcConversionPipeline');
  assert.ok(CORE_SRC.includes('Elab2ArcDatahubProjectsUI'), 'Core must delegate DataHUB projects UI to Elab2ArcDatahubProjectsUI');
  assert.ok((CORE_SRC + PIPELINE_SRC).includes('Elab2ArcConversionRunner'), 'Conversion pipeline must delegate batch completion/cache reconciliation to Elab2ArcConversionRunner');
  assert.ok(CORE_SRC.includes('Elab2ArcFsService'), 'Core must delegate ARCtrl FS/path/ISA-JSON/HEAD-baseline helpers to Elab2ArcFsService');
  assert.ok((CORE_SRC + PIPELINE_SRC).includes('Elab2ArcFsService.resolveHeadBaseline'), 'Conversion pipeline must delegate HEAD baseline lookups to Elab2ArcFsService.resolveHeadBaseline');
  assert.ok((CORE_SRC + PIPELINE_SRC).includes('Elab2ArcEntryExtraction'), 'Conversion pipeline must delegate entry LLM/agent/OCR extraction to Elab2ArcEntryExtraction');
  assert.ok(CORE_SRC.includes('Elab2ArcHttpProxy'), 'Core must delegate HTTP/Git proxy fallback to Elab2ArcHttpProxy');
});

test('Static gate: pure domain services (Phase 1+) contain zero document.* or localStorage calls', () => {
  const pureDomainMods = [
    'arc-workspace-manager.js',
    'git-datahub-service.js',
    'git-commit-push-service.js',
    'arc-sync-runner.js',
    'conversion-batch-runner.js',
    'arc-fs-export-service.js',
    'entry-extraction-runner.js',
    'http-proxy-service.js'
  ];
  for (const f of pureDomainMods) {
    const src = fs.readFileSync(path.join(MODULES_DIR, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.ok(!/\bdocument\./.test(src), `${f} must stay DOM-free (found document.*)`);
    assert.ok(!/\blocalStorage\b/.test(src), `${f} must not touch localStorage directly`);
  }
});

test('Static gate: no innerHTML +=, no unescape(), and no un-prefixed multiCheck IDs in new modules & core sync paths', () => {
  const newMods = ['selection-store.js', 'elabftw-client.js', 'app-state.js', 'ui-tables.js', 'dataplan-dmp-bridge.js', 'fair-evaluator.js', 'conversion-settings-store.js', 'llm-consent-store.js'];
  for (const f of newMods) {
    const src = fs.readFileSync(path.join(MODULES_DIR, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.ok(!src.includes('innerHTML +='), `${f} must not use innerHTML +=`);
    assert.ok(!/\bunescape\s*\(/.test(src), `${f} must not use deprecated unescape()`);
  }
  assert.ok(!/id="multiCheck\$\{(?!type)/.test(CORE_SRC), 'Found un-prefixed id="multiCheck${...}" in core');
  assert.ok(!/document\.getElementById\(tableid\)\.innerHTML\s*\+=/.test(CORE_SRC), 'Found table innerHTML += in core');
});

test('Static gate (Phase 3): js/module-manifest.json matches index.html with one unified ?v= version and nginx ETag no-cache', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'js', 'module-manifest.json'), 'utf8'));
  const expectedVer = manifest.assetVersion;
  assert.ok(expectedVer && /^[a-zA-Z0-9._-]+$/.test(expectedVer), 'module-manifest.json must declare a valid assetVersion');
  const allManifestPaths = Object.values(manifest.layers).flat();
  const coreIdx = INDEX_HTML.indexOf('js/elab2arc-core20260504.js');
  for (const rel of allManifestPaths) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Manifest module missing on disk: ${rel}`);
    const needle = `src="./${rel}?v=${expectedVer}"`;
    const pos = INDEX_HTML.indexOf(needle);
    assert.ok(pos > 0, `index.html missing unified versioned tag for ${rel} (expected ${needle}; run npm run sync-versions)`);
    if (rel !== 'js/elab2arc-core20260504.js') {
      assert.ok(pos < coreIdx, `Manifest module ${rel} must load before core`);
    }
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'js', 'elab2arc-esm.mjs')), 'Native ESM facade js/elab2arc-esm.mjs must exist');
  const nginxConf = fs.readFileSync(path.join(ROOT, 'docker', 'web', 'nginx.conf'), 'utf8');
  assert.ok(nginxConf.includes('Cache-Control "no-cache"'), 'docker/web/nginx.conf must set Cache-Control "no-cache" for static JS/HTML revalidation');
});

test('Static gate (Phase 4): zero authored MutationObservers, unified table/badge presenter, explicit domain events', () => {
  const authoredFiles = fs.readdirSync(MODULES_DIR)
    .filter(f => f.endsWith('.js'))
    .map(f => path.join(MODULES_DIR, f));
  authoredFiles.push(path.join(ROOT, 'js', 'elab2arc-core20260504.js'));
  for (const f of authoredFiles) {
    const src = fs.readFileSync(f, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.ok(!/\bnew\s+MutationObserver\b/.test(src), `${path.basename(f)} must not use MutationObserver — subscribe to Elab2ArcStore or elab2arc:* domain events instead`);
  }
  assert.strictEqual(typeof TablesMod.renderElabWorkbenchRows, 'function', 'Elab2ArcTables must export renderElabWorkbenchRows');
  assert.strictEqual(typeof TablesMod.renderInlineSyncStatusBadge, 'function', 'Elab2ArcTables must export renderInlineSyncStatusBadge');
  assert.ok(CORE_SRC.includes('window.Elab2ArcTables.renderElabWorkbenchRows'), 'Core must delegate renderElabWorkbenchRows to Elab2ArcTables');
  assert.ok(CORE_SRC.includes('window.Elab2ArcTables.renderInlineSyncStatusBadge'), 'Core must delegate renderInlineSyncStatusBadge to Elab2ArcTables');
  const DOMAIN_EVT_SRC = CORE_SRC
    + fs.readFileSync(path.join(MODULES_DIR, 'datahub-projects-ui.js'), 'utf8')
    + fs.readFileSync(path.join(MODULES_DIR, 'conversion-pipeline.js'), 'utf8');
  for (const evtName of [
    'elab2arc:projects-rendered',
    'elab2arc:elab-table-rendered',
    'elab2arc:conversion-log',
    'elab2arc:conversion-progress'
  ]) {
    assert.ok(DOMAIN_EVT_SRC.includes(`'${evtName}'`), `App must dispatch explicit domain event ${evtName}`);
  }
});

test('Elab2ArcState centralizes ARC target with DOM mirrors and fallback reads', () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <span id="gitlabInfo">Please select a DataHUB project</span>
    <span id="arcInfo">Please select an ARC</span>
  </body></html>`);
  const st = AppStateMod.createAppState({ document: dom.window.document });
  assert.strictEqual(st.getGitRoot(), '');

  st.setArcTarget({ gitUrl: 'https://git.nfdi4plants.org/elab/test.git', arcInfo: 'test/studies', targetPath: 'test/studies' });
  assert.strictEqual(dom.window.document.getElementById('gitlabInfo').textContent, 'https://git.nfdi4plants.org/elab/test.git');
  assert.strictEqual(dom.window.document.getElementById('arcInfo').textContent, 'test/studies');
  assert.strictEqual(st.getGitRoot(), 'test');

  // External DOM update (e.g. MCP/legacy) is still read seamlessly
  dom.window.document.getElementById('arcInfo').textContent = 'external_arc/assays';
  assert.strictEqual(st.getGitRoot(), 'external_arc');
});

test('Elab2ArcTables escapes XSS, uses unique multiCheckExp/Res IDs, and renders plain-language Sync Check footer', () => {
  const rowsHtml = TablesMod.renderElabTableRows(
    [{ id: 70, title: 'Bad <img src=x onerror=alert(1)>', date: '2026-12-01', fullname: 'Alice' }],
    'Experiment',
    { short: 'Exp', displayName: 'Experiment', hasPreview: true }
  );
  assert.ok(rowsHtml.includes('id="checkExp70"'));
  assert.ok(!rowsHtml.includes('<img src=x'), 'Title XSS must be escaped');
  assert.ok(rowsHtml.includes('&lt;img src=x'));

  const resHtml = TablesMod.renderLinkedItemsHtml([{ entityid: 4, title: 'Scope', category_title: 'Equip', page: 'database.php' }], { type: 'Resource', instanceUrl: 'https://elab.test/api/v2/' });
  const expHtml = TablesMod.renderLinkedItemsHtml([{ entityid: 4, title: 'Exp4', page: 'experiments.php' }], { type: 'Experiment', instanceUrl: 'https://elab.test/api/v2/' });
  assert.ok(resHtml.includes('id="multiCheckRes4"'));
  assert.ok(expHtml.includes('id="multiCheckExp4"'));

  const sync = TablesMod.renderSyncCheckHtml({
    rows: [{ type: 'experiment', id: 70, title: 'A', status: 'changed', needsConversion: true }],
    invalid: [],
    statusStyle: { changed: ['bg-warning', 'Changed'] }
  });
  assert.strictEqual(sync.toConvertCount, 1);
  assert.ok(sync.bodyHtml.includes('Compared with the last conversion stored in the ARC.'));
  assert.ok(sync.bodyHtml.includes('Details'));

  const diffHtml = TablesMod.renderChangedEntryDiffHtml({
    mdStatus: 'modified',
    isaStatus: 'modified',
    isaDiff: { changed: true, summary: 'Sheet1: ~1 cell(s)' },
    isaRelPath: 'assays/A1/isa.assay.xlsx',
    jsonStatus: 'modified',
    jsonDiff: [{ path: 'protocols[0].name', type: 'CHANGE', oldValue: 'A', newValue: '<script>xss</script>' }],
    jsonRelPath: 'assays/A1/protocols/p.elab2arc.json',
    renderIsaDiffHtml: () => '<div>ISA_DIFF_OK</div>',
    renderJsonDiffHtml: () => '<div>JSON_DIFF_OK</div>'
  });
  assert.ok(diffHtml.includes('MD: Modified'));
  assert.ok(diffHtml.includes('ISA_DIFF_OK'));
  assert.ok(diffHtml.includes('JSON_DIFF_OK'));
  assert.ok(!diffHtml.includes('<script>xss</script>'));

  const newJsonHtml = TablesMod.renderChangedEntryDiffHtml({
    mdStatus: 'new',
    isaStatus: 'new',
    currIsaSnapshot: { sheets: { S1: [] } },
    jsonStatus: 'new',
    currJson: { samples: [{ name: '</textarea><script>bad()</script>' }], protocols: [] }
  });
  assert.ok(newJsonHtml.includes('JSON: New (1 samples, 0 steps)'));
  assert.ok(!newJsonHtml.includes('<script>bad()</script>'), 'new JSON preview must escape script tags');
});

let passed = 0;
for (const [name, fn] of tests) {
  fn();
  console.log('ok  ', name);
  passed++;
}
console.log(`\n${passed}/${tests.length} passed`);
