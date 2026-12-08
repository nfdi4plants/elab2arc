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

test('Pre-clone / empty memfs / null isaJson / missing fsImpl returns clear guidance with zero exceptions or NaN', () => {
  const emptyFs = {
    existsSync: () => false,
    statSync: () => { throw new Error('ENOENT'); },
    readdirSync: () => [],
    readFileSync: () => { throw new Error('ENOENT'); }
  };

  const cases = [
    FairEval.evaluateArcFair(),
    FairEval.evaluateArcFair({ arcName: 'UnclonedARC', isaJson: null, fsImpl: null, repoRoot: '' }),
    FairEval.evaluateArcFair({ arcName: 'EmptyMemfsARC', isaJson: null, fsImpl: emptyFs, repoRoot: './EmptyMemfsARC' }),
    FairEval.evaluateArcFair({ arcName: 'MalformedIsaStr', isaJson: '{bad json', fsImpl: emptyFs, repoRoot: './EmptyMemfsARC' })
  ];

  for (const report of cases) {
    assert.strictEqual(report.ok, false);
    assert.strictEqual(report.code, 'NO_ARC_DATA');
    assert.ok(report.error && report.error.length > 20, 'error message must explain missing ARC');
    assert.ok(report.guidance && report.guidance.includes('Select a target ARC'), 'guidance must tell user next step');
    assert.strictEqual(report.after.overallPct, 0);
    assert.ok(Number.isFinite(report.before.overallPct));
    assert.ok(Number.isFinite(report.improvement.overallDeltaPct));
    assert.strictEqual(report.isa.errors, 1);
    assert.ok(report.isa.ontology_hygiene && report.isa.ontology_hygiene.clean === true);
    assert.strictEqual(report.invenio.automated_passed, 0);
    assert.strictEqual(report.indicators.length, 15);
    for (const ind of report.indicators) {
      assert.ok(Number.isFinite(ind.before) && Number.isFinite(ind.after) && Number.isFinite(ind.delta));
      assert.strictEqual(ind.after, 0);
    }
    for (const p of report.pillars) {
      assert.ok(Number.isFinite(p.beforePct) && Number.isFinite(p.afterPct) && Number.isFinite(p.deltaPct));
    }
  }

  // inspectArcArtifacts with missing fsImpl / empty repoRoot must never probe root "/"
  let probedPaths = [];
  const spyFs = {
    existsSync: (p) => { probedPaths.push(p); return false; },
    statSync: (p) => { probedPaths.push(p); return { isDirectory: () => false }; },
    readdirSync: (p) => { probedPaths.push(p); return []; },
    readFileSync: (p) => { probedPaths.push(p); return ''; }
  };
  const emptyArt = FairEval.inspectArcArtifacts(spyFs, '', null);
  assert.strictEqual(probedPaths.length, 0, 'empty repoRoot must not probe filesystem root');
  assert.strictEqual(emptyArt.hasInvestigation, false);
  assert.strictEqual(emptyArt.skeletonPresent, false);
});

test('Real ARCtrl Investigation.toISAJsonString() + enrichment evaluates cleanly across all 4 raw baselines', () => {
  const arctrl = require('../../js/node_modules/@nfdi4plants/arctrl');
  const prevWin = globalThis.window;
  globalThis.window = globalThis;
  try {
    require('../../js/modules/isa-enrichment-20260504.js');
    const inv = arctrl.ArcInvestigation.init('RealARCtrlDemo');
    inv.Title = 'Real ARCtrl Conversion Test';
    inv.Description = 'End-to-end ISA-JSON verification with real ARCtrl serialization';
    const person = new arctrl.Person(
      '0000-0001-2345-6789', 'Doe', 'Jane', void 0,
      'jane@fz-juelich.de', void 0, void 0, void 0, 'FZJ'
    );
    inv.Contacts = [person];

    const study = arctrl.ArcStudy.init('RealARCtrlDemo');
    const assay = arctrl.ArcAssay.init('Assay_Growth');
    const tbl = arctrl.ArcTable.init('Growth');
    const tempOnt = new arctrl.OntologyAnnotation('Temperature', 'NCIT', 'NCIT:C25206');
    const unitOnt = new arctrl.OntologyAnnotation('degree Celsius', 'UO', 'UO:0000027');
    tbl.AddColumn(arctrl.CompositeHeader.input(arctrl.IOType.source()), [arctrl.CompositeCell.createFreeText('S1')]);
    tbl.AddColumn(arctrl.CompositeHeader.protocolREF(), [arctrl.CompositeCell.createFreeText('growth_protocol.md')]);
    tbl.AddColumn(arctrl.CompositeHeader.parameter(tempOnt), [arctrl.CompositeCell.createUnitized('22', unitOnt)]);
    tbl.AddColumn(arctrl.CompositeHeader.output(arctrl.IOType.sample()), [arctrl.CompositeCell.createFreeText('Sample_1')]);
    assay.Tables = [tbl];
    inv.AddStudy(study);
    inv.AddAssay(assay);
    inv.RegisterAssay('RealARCtrlDemo', 'Assay_Growth');

    const rawIsaStr = arctrl.JsonController.Investigation.toISAJsonString(inv, void 0, true);
    const rawStats = FairEval.inspectIsaJson(rawIsaStr);
    assert.strictEqual(rawStats.errors, 0);
    assert.strictEqual(rawStats.studies, 1);
    assert.strictEqual(rawStats.assays, 1);
    assert.strictEqual(rawStats.protocols, 1, 'raw ARCtrl executesProtocol should be counted');
    assert.strictEqual(rawStats.processes, 1);
    assert.strictEqual(rawStats.parameter_values, 1);
    assert.strictEqual(rawStats.unit_annotations, 1);
    assert.strictEqual(rawStats.contacts.length, 1);
    assert.strictEqual(rawStats.contacts[0].orcid, '0000-0001-2345-6789');
    assert.strictEqual(rawStats.ontology_hygiene.clean, true);

    const enriched = globalThis.Elab2ArcEnrich.enrichIsaJson(JSON.parse(rawIsaStr));
    const expectedBaselines = {
      elabftw_freetext: 6.7,
      protocols_text: 3.3,
      eln_rocrate: 43.3,
      kadi4mat_api: 50.0
    };
    const artifacts = {
      skeletonPresent: true,
      hasValidationPkg: true,
      hasArcSummary: true,
      hasInvestigation: true,
      hasLicenseFile: false,
      metadataLicense: '',
      investigationTitle: inv.Title,
      investigationDescription: inv.Description,
      contacts: rawStats.contacts,
      assayDirCount: 1,
      assayCount: 1,
      assayXlsxCount: 1,
      protocolFileCount: 1,
      metadataRecordCount: 1,
      syncRecordCount: 0,
      detectedSource: '',
      llmUsedAny: true
    };

    for (const [baselineId, expectedBefore] of Object.entries(expectedBaselines)) {
      const report = FairEval.evaluateArcFair({
        arcName: 'RealARCtrlDemo',
        isaJson: enriched,
        artifacts,
        baselineId
      });
      assert.strictEqual(report.ok, true);
      assert.strictEqual(report.baseline.id, baselineId);
      assert.strictEqual(report.before.overallPct, expectedBefore, `baseline ${baselineId} beforePct`);
      assert.strictEqual(report.after.overallPct, 90.0, `baseline ${baselineId} afterPct`);
      assert.strictEqual(report.invenio.automated_passed, 7);
      assert.strictEqual(report.isa.ontology_hygiene.clean, true);
      assert.strictEqual(report.indicators.length, 15);
      for (const ind of report.indicators) {
        assert.ok(Number.isFinite(ind.before) && ind.before >= 0 && ind.before <= 1);
        assert.ok(Number.isFinite(ind.after) && ind.after >= 0 && ind.after <= 1);
        assert.ok(Number.isFinite(ind.delta));
      }
      for (const p of report.pillars) {
        assert.ok(Number.isFinite(p.beforePct) && p.beforePct >= 0 && p.beforePct <= 100);
        assert.ok(Number.isFinite(p.afterPct) && p.afterPct >= 0 && p.afterPct <= 100);
        assert.ok(Number.isFinite(p.deltaPct));
      }
    }
  } finally {
    globalThis.window = prevWin;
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
