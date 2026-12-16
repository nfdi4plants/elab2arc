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
  const pctIntrinsic = (scores) => Math.round(
    (FairEval.INTRINSIC_INDICATORS.reduce((acc, k) => acc + Number(scores[k] || 0), 0) /
      FairEval.INTRINSIC_INDICATORS.length) * 1000
  ) / 10;

  // 1. All 3 live DataHUB ARCs (both live and local views)
  for (const entry of results.live_arcs) {
    const isaJson = JSON.parse(fs.readFileSync(path.join(ROOT, entry.jsonPath), 'utf8'));
    const reportLive = FairEval.evaluateArcFair({
      arcName: entry.arcIdentifier,
      isaJson,
      isLive: true,
      baselineId: 'elabftw_freetext'
    });
    const reportLocal = FairEval.evaluateArcFair({
      arcName: entry.arcIdentifier,
      isaJson,
      isLive: false,
      baselineId: 'elabftw_freetext'
    });
    assert.strictEqual(reportLive.isa.assays, entry.isa.assays, `${entry.buildId} assays`);
    assert.strictEqual(reportLive.isa.processes, entry.isa.processes, `${entry.buildId} processes`);
    assert.strictEqual(reportLive.isa.parameter_values, entry.isa.parameter_values, `${entry.buildId} params`);
    assert.strictEqual(reportLive.isa.unit_annotations, entry.isa.unit_annotations, `${entry.buildId} units`);
    assert.strictEqual(reportLive.isa.grounded_unit_annotations, entry.isa.grounded_unit_annotations, `${entry.buildId} grounded units`);
    assert.strictEqual(reportLive.isa.term_annotations, entry.isa.term_annotations, `${entry.buildId} terms`);
    assert.strictEqual(reportLive.isa.total_semantic_slots, entry.isa.total_semantic_slots, `${entry.buildId} total semantic slots`);
    assert.strictEqual(reportLive.isa.grounded_semantic_slots, entry.isa.grounded_semantic_slots, `${entry.buildId} grounded semantic slots`);
    assert.strictEqual(reportLive.isa.units_complete, entry.isa.units_complete, `${entry.buildId} units_complete`);
    for (const ind of FairEval.INDICATORS) {
      assert.strictEqual(
        reportLive.after.scores[ind.code],
        entry.fair[ind.code],
        `${entry.buildId} live indicator ${ind.code}`
      );
      assert.strictEqual(
        reportLocal.after.scores[ind.code],
        entry.fairLocal[ind.code],
        `${entry.buildId} local indicator ${ind.code}`
      );
    }
    assert.strictEqual(reportLive.after.intrinsicPct, pctIntrinsic(entry.fair));
    assert.ok(reportLive.after.intrinsicPct > reportLive.before.intrinsicPct, `${entry.buildId} should raise intrinsic FAIR score`);
  }

  // 2. All 30 built ARC packages (17 distinct built ARCs + 13 deterministic baselines)
  for (const entry of results.built_arcs) {
    const isaJson = JSON.parse(fs.readFileSync(path.join(ROOT, entry.isaJsonPath), 'utf8'));
    const report = FairEval.evaluateArcFair({
      arcName: entry.arcIdentifier,
      isaJson,
      artifacts: entry.artifacts,
      rawBaseline: entry.rawBaseline,
      baselineId: entry.rawBaselineId,
      isLive: false
    });
    assert.strictEqual(report.isa.assays, entry.isa.assays, `${entry.buildId} assays`);
    assert.strictEqual(report.isa.processes, entry.isa.processes, `${entry.buildId} processes`);
    assert.strictEqual(report.isa.parameter_values, entry.isa.parameter_values, `${entry.buildId} params`);
    assert.strictEqual(report.isa.unit_annotations, entry.isa.unit_annotations, `${entry.buildId} units`);
    assert.strictEqual(report.isa.grounded_unit_annotations, entry.isa.grounded_unit_annotations, `${entry.buildId} grounded units`);
    assert.strictEqual(report.isa.term_annotations, entry.isa.term_annotations, `${entry.buildId} terms`);
    assert.strictEqual(report.isa.total_semantic_slots, entry.isa.total_semantic_slots, `${entry.buildId} total semantic slots`);
    assert.strictEqual(report.isa.grounded_semantic_slots, entry.isa.grounded_semantic_slots, `${entry.buildId} grounded semantic slots`);
    assert.strictEqual(report.isa.units_complete, entry.isa.units_complete, `${entry.buildId} units_complete`);
    assert.deepStrictEqual(report.invenio.checks, entry.invenio.checks, `${entry.buildId} invenio checks`);
    assert.strictEqual(report.after.intrinsicPct, pctIntrinsic(entry.fair));
    for (const ind of FairEval.INDICATORS) {
      assert.strictEqual(
        report.before.scores[ind.code],
        entry.rawFair[ind.code],
        `${entry.buildId} rawFair ${ind.code}`
      );
      assert.strictEqual(
        report.after.scores[ind.code],
        entry.fair[ind.code],
        `${entry.buildId} fairLocal ${ind.code}`
      );
      assert.strictEqual(
        report.afterLive.scores[ind.code],
        entry.fairLive[ind.code],
        `${entry.buildId} fairLive ${ind.code}`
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
    './demo_arc/assays/Assay_1/dataset',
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
    ['./demo_arc/assays/Assay_1/dataset/README.elab2arc.md', '# Dataset'],
    ['./demo_arc/assays/Assay_1/dataset/raw_plate.csv', 'a,b\n1,2\n'],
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
  assert.strictEqual(reportNoLic.deployment, 'local');
  assert.strictEqual(reportNoLic.conversionMode, 'llm_assisted');
  assert.strictEqual(reportNoLic.before.overallPct, 50.0);
  assert.strictEqual(reportNoLic.before.intrinsicPct, 36.1);
  assert.strictEqual(reportNoLic.after.overallPct, 55.0);
  assert.strictEqual(reportNoLic.after.intrinsicPct, 80.6);
  assert.strictEqual(reportNoLic.afterLive.overallPct, 83.3);
  assert.strictEqual(reportNoLic.afterLive.intrinsicPct, 83.3);
  assert.strictEqual(reportNoLic.improvement.intrinsicDeltaPct, 44.5);
  assert.strictEqual(reportNoLic.invenio.automated_passed, 7);
  assert.strictEqual(reportNoLic.invenio.checks.license_file_present, false);

  // Adding a root LICENSE file moves R1.1 from 0.00 -> 1.00
  files.set('./demo_arc/LICENSE', 'CC-BY-4.0');
  const reportWithLic = FairEval.evaluateArcFair({
    arcName: 'demo_arc',
    fsImpl: mockFs,
    repoRoot: './demo_arc',
    isaJson: sampleIsa
  });
  assert.strictEqual(reportWithLic.after.scores['R1.1'], 1.0);
  assert.strictEqual(reportWithLic.after.overallPct, 61.7);
  assert.strictEqual(reportWithLic.after.intrinsicPct, 91.7);
  assert.strictEqual(reportWithLic.afterLive.overallPct, 90.0);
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

test('Real ARCtrl Investigation.toISAJsonString() + enrichment evaluates cleanly across all 5 raw baselines', () => {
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
    assert.strictEqual(rawStats.grounded_unit_annotations, 1);
    assert.strictEqual(rawStats.units_complete, true);
    assert.strictEqual(rawStats.contacts.length, 1);
    assert.strictEqual(rawStats.contacts[0].orcid, '0000-0001-2345-6789');
    assert.strictEqual(rawStats.ontology_hygiene.clean, true);

    const enriched = globalThis.Elab2ArcEnrich.enrichIsaJson(JSON.parse(rawIsaStr));
    // Expected 5-level baseline full-15 / intrinsic-9 percentages from buildRawEvidence
    const expectedBaselines = {
      elabftw_freetext: { overall: 50.0, intrinsic: 36.1 },
      protocols_text: { overall: 10.0, intrinsic: 11.1 },
      protocols_io_public: { overall: 65.0, intrinsic: 47.2 },
      eln_rocrate: { overall: 35.0, intrinsic: 47.2 },
      kadi4mat_api: { overall: 58.3, intrinsic: 50.0 }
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
      datasetFileCount: 0,
      metadataRecordCount: 1,
      syncRecordCount: 0,
      detectedSource: '',
      llmUsedAny: true
    };

    for (const [baselineId, exp] of Object.entries(expectedBaselines)) {
      const report = FairEval.evaluateArcFair({
        arcName: 'RealARCtrlDemo',
        isaJson: enriched,
        artifacts,
        baselineId
      });
      assert.strictEqual(report.ok, true);
      assert.strictEqual(report.baseline.id, baselineId);
      assert.strictEqual(report.before.overallPct, exp.overall, `baseline ${baselineId} before overallPct`);
      assert.strictEqual(report.before.intrinsicPct, exp.intrinsic, `baseline ${baselineId} before intrinsicPct`);
      assert.strictEqual(report.after.scores.I2, 0.75, '2/2 grounded slots capped at 0.75 when grounded < 4');
      assert.strictEqual(report.after.intrinsicPct, 75.0);
      assert.strictEqual(report.afterLive.overallPct, 80.0);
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

    // Verify 4-level R1.1 license progression: 0.00 -> 0.50 (field) -> 0.75 (SPDX) -> 1.00 (LICENSE file)
    const rField = FairEval.scoreConvertedArc(FairEval.inspectIsaJson(enriched), { ...artifacts, metadataLicense: 'Internal Lab License' }, false);
    const rSpdx = FairEval.scoreConvertedArc(FairEval.inspectIsaJson(enriched), { ...artifacts, metadataLicense: 'CC-BY-4.0' }, false);
    const rFile = FairEval.scoreConvertedArc(FairEval.inspectIsaJson(enriched), { ...artifacts, hasLicenseFile: true }, false);
    assert.strictEqual(rField['R1.1'], 0.5);
    assert.strictEqual(rSpdx['R1.1'], 0.75);
    assert.strictEqual(rFile['R1.1'], 1.0);
  } finally {
    globalThis.window = prevWin;
  }
});

test('Symmetric 5-level rubric invariants: Symmetry, Monotonicity, No-Vacuity & Honest Ceilings', () => {
  // 1. Symmetry: identical evidence vectors yield identical scores regardless of origin
  const evA = FairEval.buildRawEvidence('kadi4mat_api', { hasLicense: true }, true, 'CC-BY-4.0');
  const evB = Object.assign({}, evA);
  assert.deepStrictEqual(FairEval.scoreFair(evA), FairEval.scoreFair(evB));

  // 2. No-Vacuity & Honest Ceilings
  const emptyVocabScores = FairEval.scoreFair({ n_semantic_slots: 0, n_grounded_slots: 0, has_documented_local_vocab: false });
  assert.strictEqual(emptyVocabScores.I2, 0, '0 semantic slots without local vocab must yield I2=0');

  const ungroundedScores = FairEval.scoreFair({
    n_semantic_slots: 10,
    n_grounded_slots: 9,
    n_real_onto_sources: 3,
    n_ungrounded_userterm_units: 1
  });
  assert.strictEqual(ungroundedScores.I2, 0.75, '#UserTerm units must prevent I2 === 1.00 (capped at 0.75)');

  const emptyGraphScores = FairEval.scoreFair({
    format: 'community_valid',
    has_populated_graph: false,
    n_attr_classes_structured: 8,
    units_complete: true,
    package_standard_valid: true,
    domain_checklist_satisfied: true,
    core_count: 10,
    meta_structured: true
  });
  assert.ok(emptyGraphScores.I1 <= 0.75, 'empty graph caps I1 at 0.75');
  assert.ok(emptyGraphScores.R1 <= 0.5, 'empty graph caps R1 at 0.50');
  assert.ok(emptyGraphScores['R1.3'] <= 0.5, 'empty graph caps R1.3 at 0.50');
  assert.ok(emptyGraphScores.F2 <= 0.75, 'empty graph caps F2 at 0.75');

  const localArcScores = FairEval.scoreConvertedArc(
    { errors: 0, protocols: 1, samples: 2, processes: 1, parameter_values: 2, total_semantic_slots: 4, grounded_semantic_slots: 4, real_ontology_sources: ['NCIT', 'UO'], units_complete: true, has_populated_graph: true, has_study_assay_links: true, has_executes_protocol: true },
    { skeletonPresent: true, hasValidationPkg: true, hasInvestigation: true },
    false
  );
  assert.strictEqual(localArcScores.F4, 0, 'local ARC must score F4=0');
  assert.ok(localArcScores.A1 <= 0.25, 'local ARC must score A1<=0.25');
  assert.strictEqual(localArcScores['A1.1'], 0, 'local ARC must score A1.1=0');
  assert.strictEqual(localArcScores['A1.2'], 0, 'local ARC must score A1.2=0');
  assert.ok(localArcScores.A2 <= 0.25, 'local ARC must score A2<=0.25');
  assert.ok(localArcScores.F1 <= 0.5, 'local ARC must score F1<=0.50');

  // 3. Monotonicity across every boolean flag, integer count, and ordinal scale
  let base = {
    id_local: false, id_global_unique: false, id_resolvable: false, id_pid: false,
    meta_structured: false, core_count: 0, has_populated_graph: false, has_domain_descriptor: false,
    meta_embeds_id: false, explicit_artifact_links: false, n_linked_files: 0, has_checksums: false, data_ids_resolvable_and_reciprocal: false,
    in_searchable_system: false, publicly_searchable: false, harvestable_metadata: false, external_registry: false,
    transferable: false, standard_protocol: false, id_dereferences: false, machine_readable_response: false,
    network_access: false, open_protocol_partial: false, open_protocol_both: false, documented_api: false,
    auth: 'none', versioned_or_separable: false, hosted_offdevice: false, preservation_policy: false, pid_metadata_deposited: false,
    format: 'unstructured', has_documented_local_vocab: false, n_semantic_slots: 10, n_grounded_slots: 0, n_real_onto_sources: 0,
    n_ungrounded_userterm_units: 0, n_obsolete_accessions: 0, n_orphan_term_sources: 0,
    unqualified_refs: false, internal_id_links: false, typed_relation_graph: false, external_pid_refs: false,
    has_any_experimental_content: false, n_attr_classes_structured: 0, units_complete: false,
    license: 'none', who_when: false, history_or_conversion_meta: false, process_provenance: false, full_chain_and_conversion_prov: false,
    platform_native_documented: false, package_standard_valid: false, domain_checklist_satisfied: false
  };
  const assertNoDrop = (nextEv, label) => {
    const prevS = FairEval.scoreFair(base);
    const nextS = FairEval.scoreFair(nextEv);
    for (const ind of FairEval.INDICATORS) {
      assert.ok(nextS[ind.code] >= prevS[ind.code], `monotonicity violated on ${ind.code} at step ${label}`);
    }
    base = nextEv;
  };
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === 'boolean' && v === false) {
      assertNoDrop({ ...base, [k]: true }, k);
    }
  }
  for (const val of [4, 7, 10]) assertNoDrop({ ...base, core_count: val }, `core_count=${val}`);
  for (const val of [1, 3, 5, 8]) assertNoDrop({ ...base, n_grounded_slots: val }, `n_grounded_slots=${val}`);
  for (const val of [1, 2]) assertNoDrop({ ...base, n_real_onto_sources: val }, `n_real_onto_sources=${val}`);
  for (const val of [2, 5, 7]) assertNoDrop({ ...base, n_attr_classes_structured: val }, `n_attr=${val}`);
  for (const val of ['manual', 'adhoc', 'token_rbac', 'open_or_federated']) assertNoDrop({ ...base, auth: val }, `auth=${val}`);
  for (const val of ['semi', 'structured', 'community_valid', 'populated_semantic_graph']) assertNoDrop({ ...base, format: val }, `format=${val}`);
  for (const val of ['free_text', 'field', 'spdx', 'open_spdx_consistent']) assertNoDrop({ ...base, license: val }, `license=${val}`);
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
