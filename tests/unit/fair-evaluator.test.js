// Unit tests for js/modules/fair-evaluator.js:
// Verifies exact parity with fair_evaluation/evaluate_fair.py across all 33 ISA-JSON
// packages in the 20-ARC FAIR evaluation corpus, memfs artifact inspection, Before->After
// improvement scoring, and hidden DMP UI controls in index.html.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const _fairReq = require('../../js/modules/fair-evaluator.js');
const FairEval = (_fairReq && typeof _fairReq.evaluateArcFair === 'function')
  ? _fairReq
  : globalThis.Elab2ArcFairEval;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('Exact 33/33 package parity with fair_evaluation/fair_evaluation_results.json', () => {
  const resultsPath = path.join(ROOT, 'fair_evaluation', 'fair_evaluation_results.json');
  const results = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));

  // 1. All 3 live DataHUB ARCs
  for (const entry of results.live_arcs) {
    const isaJson = JSON.parse(fs.readFileSync(path.join(ROOT, entry.jsonPath), 'utf8'));
    const report = FairEval.evaluateArcFair({
      arcName: entry.arcIdentifier,
      isaJson,
      isLive: true,
      baselineId: 'elabftw_freetext'
    });
    assert.strictEqual(report.isa.assays, entry.isa.assays, `${entry.buildId} assays`);
    assert.strictEqual(report.isa.processes, entry.isa.processes, `${entry.buildId} processes`);
    assert.strictEqual(report.isa.parameter_values, entry.isa.parameter_values, `${entry.buildId} params`);
    assert.strictEqual(report.isa.unit_annotations, entry.isa.unit_annotations, `${entry.buildId} units`);
    assert.strictEqual(report.isa.term_annotations, entry.isa.term_annotations, `${entry.buildId} terms`);
    for (const ind of FairEval.INDICATORS) {
      assert.strictEqual(
        report.after.scores[ind.code],
        entry.fair[ind.code],
        `${entry.buildId} indicator ${ind.code}`
      );
    }
    assert.ok(report.improvement.overallDeltaPct > 70, `${entry.buildId} should show >70% FAIR gain`);
  }

  // 2. All 30 built ARC packages (17 distinct built ARCs + 13 deterministic baselines)
  for (const entry of results.built_arcs) {
    const isaJson = JSON.parse(fs.readFileSync(path.join(ROOT, entry.isaJsonPath), 'utf8'));
    const report = FairEval.evaluateArcFair({
      arcName: entry.arcIdentifier,
      isaJson,
      artifacts: entry.artifacts,
      rawBaseline: entry.rawBaseline,
      isLive: false
    });
    assert.strictEqual(report.isa.assays, entry.isa.assays, `${entry.buildId} assays`);
    assert.strictEqual(report.isa.processes, entry.isa.processes, `${entry.buildId} processes`);
    assert.strictEqual(report.isa.parameter_values, entry.isa.parameter_values, `${entry.buildId} params`);
    assert.strictEqual(report.isa.unit_annotations, entry.isa.unit_annotations, `${entry.buildId} units`);
    assert.strictEqual(report.isa.term_annotations, entry.isa.term_annotations, `${entry.buildId} terms`);
    assert.deepStrictEqual(report.invenio.checks, entry.invenio.checks, `${entry.buildId} invenio checks`);
    for (const ind of FairEval.INDICATORS) {
      assert.strictEqual(
        report.before.scores[ind.code],
        entry.rawFair[ind.code],
        `${entry.buildId} rawFair ${ind.code}`
      );
      assert.strictEqual(
        report.after.scores[ind.code],
        entry.fair[ind.code],
        `${entry.buildId} fair ${ind.code}`
      );
    }
  }
});

test('Memfs artifact inspection detects ARC 2.0 skeleton, Invenio metadata, LICENSE, and source baseline', () => {
  const dirs = new Set([
    './demo_arc',
    './demo_arc/.arc',
    './demo_arc/assays',
    './demo_arc/assays/Assay_1',
    './demo_arc/assays/Assay_1/protocols',
    './demo_arc/studies',
    './demo_arc/workflows',
    './demo_arc/runs'
  ]);
  const files = new Map([
    ['./demo_arc/.arc/validation_packages.yml', 'arc_specification: 2.0.0-draft\nvalidation_packages:\n  - name: invenio\n    version: 3.2.0\n'],
    ['./demo_arc/.arc/arc_summary.yml', ''],
    ['./demo_arc/isa.investigation.xlsx', 'xlsx-bytes'],
    ['./demo_arc/assays/Assay_1/isa.assay.xlsx', 'xlsx-bytes'],
    ['./demo_arc/assays/Assay_1/protocols/protocol.md', '# Protocol'],
    ['./demo_arc/assays/Assay_1/conversion_metadata.json', JSON.stringify({
      elabftw: { instance: 'https://elab.dataplan.top/api/v2/' },
      llm: { enabled: true }
    })]
  ]);
  const mockFs = {
    existsSync: (p) => dirs.has(p) || files.has(p),
    statSync: (p) => ({ isDirectory: () => dirs.has(p) }),
    readdirSync: (p) => {
      const prefix = p.endsWith('/') ? p : `${p}/`;
      const out = new Set();
      for (const key of [...dirs, ...files.keys()]) {
        if (key.startsWith(prefix)) {
          const rest = key.slice(prefix.length);
          const seg = rest.split('/')[0];
          if (seg) out.add(seg);
        }
      }
      return Array.from(out);
    },
    readFileSync: (p) => files.get(p) || ''
  };

  const sampleIsa = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'fair_evaluation', 'generated', 'curated_phage_llm_isa.json'), 'utf8')
  );
  const reportNoLic = FairEval.evaluateArcFair({
    arcName: 'demo_arc',
    fsImpl: mockFs,
    repoRoot: './demo_arc',
    isaJson: sampleIsa
  });
  assert.strictEqual(reportNoLic.baseline.id, 'elabftw_freetext');
  assert.strictEqual(reportNoLic.conversionMode, 'llm_assisted');
  assert.strictEqual(reportNoLic.before.overallPct, 6.7);
  assert.strictEqual(reportNoLic.after.overallPct, 90.0);
  assert.strictEqual(reportNoLic.improvement.overallDeltaPct, 83.3);
  assert.strictEqual(reportNoLic.invenio.automated_passed, 7);
  assert.strictEqual(reportNoLic.invenio.checks.license_file_present, false);

  // Adding a root LICENSE file moves R1.1 from 0.0 -> 1.0 and overall from 90.0% -> 96.7%
  files.set('./demo_arc/LICENSE', 'CC-BY-4.0');
  const reportWithLic = FairEval.evaluateArcFair({
    arcName: 'demo_arc',
    fsImpl: mockFs,
    repoRoot: './demo_arc',
    isaJson: sampleIsa
  });
  assert.strictEqual(reportWithLic.after.scores['R1.1'], 1.0);
  assert.strictEqual(reportWithLic.after.overallPct, 96.7);
  assert.strictEqual(reportWithLic.invenio.all_invenio_ready_incl_license, true);
});

test('index.html exposes FAIR Evaluation UI and hides DataPLAN DMP integration controls', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  const menuBtn = doc.getElementById('dmpAuditBtn');
  assert.ok(menuBtn && menuBtn.textContent.includes('FAIR Evaluation'));
  assert.ok(!menuBtn.textContent.includes('DMP'), 'ARC tools button must not expose DMP label');

  const postConvBtn = doc.getElementById('postConvCheckFairBtn');
  assert.ok(postConvBtn && postConvBtn.textContent.includes('FAIR'));

  const modalTitle = doc.getElementById('dmpAuditModalLabel');
  assert.ok(modalTitle && modalTitle.textContent.includes('FAIR Evaluation'));
  assert.ok(!modalTitle.textContent.includes('DMP'), 'Modal title must not expose DMP label');

  // Baseline selector and download button are present & visible
  assert.ok(doc.getElementById('fairBaselineSelect'));
  assert.ok(doc.getElementById('fairDownloadJsonBtn'));

  // All DMP controls must be hidden (d-none on self or ancestor [data-dmp-hidden="true"])
  for (const id of ['dmpMcpUrlInput', 'dmpAuditModeSelect', 'dmpTemplateSelect', 'dmpSyncBtn', 'dmpCommitPushBtn']) {
    const el = doc.getElementById(id);
    assert.ok(el, `Hidden legacy element #${id} should exist`);
    const hidden = el.classList.contains('d-none') || Boolean(el.closest('.d-none[data-dmp-hidden="true"]'));
    assert.ok(hidden, `DMP control #${id} must be hidden via d-none`);
  }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`PASS  ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL  ${name}\n`, err && err.stack ? err.stack : err);
    }
  }
  console.log(`\nfair-evaluator: ${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
})();
