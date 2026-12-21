#!/usr/bin/env node
/**
 * Reproducible FAIR Evaluation Builder for elab2ARC.
 *
 * Runs elab2ARC's real production JavaScript modules (ARCtrl 3.0.1 bundle,
 * isa-generation, isa-enrichment, arc-skeleton-service, conversion-metadata,
 * sync-state, alt-input-parsers, eln-adapter-kadi4mat) under Node + jsdom
 * across a 20-ARC corpus (~114 assays) spanning:
 *   1. 3 live-exported eLabFTW ARCs (referenced from isa_validation/)
 *   2. 7 domain-stratified microbiology ARCs (70 protocols from test_set_1,
 *      built in both deterministic and pre-computed LLM-assisted modes)
 *   3. 6 curated eLabFTW entry ARCs (5 S11 entries + Glucose/CCCP, paired
 *      deterministic and LLM-assisted modes)
 *   4. 4 multi-ELN / alternative-input ARCs (real eLabFTW .eln archive,
 *      RSpace-dialect .eln archive, Kadi4Mat REST API records, Markdown vault)
 *
 * Writes exported ISA-JSON files + structural inspection manifest into
 * fair_evaluation/generated/ for evaluation by evaluate_fair.py.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const REPO_ROOT = path.resolve(__dirname, '..');
const { JSDOM } = (() => {
  try { return require('jsdom'); } catch (_) { return require(path.join(REPO_ROOT, 'tests', 'unit', 'node_modules', 'jsdom')); }
})();
const WORKSPACE_ROOT = path.resolve(REPO_ROOT, '..');
const PROTOCOL_EVA_DIR = process.env.PROTOCOL_EVA_DIR || path.resolve(WORKSPACE_ROOT, '..', 'protocol-eva');
const RETEST_BASE = process.env.RETEST_BASE || path.join(PROTOCOL_EVA_DIR, 'results', 'audit_test_set_1_retest_package', 'data');
const S11_INPUT_DIR = path.join(PROTOCOL_EVA_DIR, 's11-manual-annotation', 'datasets', 'protocol_inputs');
const S11_V8_DIR = path.join(PROTOCOL_EVA_DIR, 's11-v8-evaluation');
const EVAL_BASE = path.join(WORKSPACE_ROOT, 'golden_standard', 'work');
const GOLDEN_OUTPUT = path.join(WORKSPACE_ROOT, 'golden_standard', 'output');
const ALT_INPUT_ELN = path.join(WORKSPACE_ROOT, 'alternative-input', '2026-07-30-143230-export.eln');
const OUT_DIR = path.join(__dirname, 'generated');

function sanitizeSegment(str, maxLen = 40) {
  return String(str || 'untitled')
    .replace(/[^a-zA-Z0-9\s\-_]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_|_$/g, '')
    .substring(0, maxLen) || 'untitled';
}

function loadRuntime() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'https://nfdi4plants.org/elab2arc/'
  });
  const w = dom.window;
  w.console = { log() {}, info() {}, warn() {}, error: console.error, debug() {} };
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  Object.defineProperty(w, 'crypto', { value: crypto.webcrypto, configurable: true });
  Object.defineProperty(w.document, 'currentScript', {
    value: { src: 'http://localhost/js/arctrl.bundle.js', tagName: 'SCRIPT' },
    configurable: true
  });

  const JS_DIR = path.join(REPO_ROOT, 'js');
  const JSZip = require(path.join(JS_DIR, 'node_modules', 'jszip'));
  w.JSZip = JSZip;
  w.eval(fs.readFileSync(path.join(JS_DIR, 'arctrl.bundle.js'), 'utf8'));
  w.memfsPathJoin = (...parts) => parts.filter(Boolean).join('/').replace(/\/+/g, '/');

  // arctrl.bundle.js's browser memfs.promises uses a browser process.nextTick polyfill that
  // never drains inside Node jsdom; wrap mfs sync methods so memfs.promises works reliably.
  const rawMfs = w.FS.fs;
  rawMfs.promises = {
    mkdir: async (p, opts) => rawMfs.mkdirSync(p, opts),
    writeFile: async (p, data, opts) => rawMfs.writeFileSync(p, data, opts),
    readFile: async (p, opts) => rawMfs.readFileSync(p, opts),
    readdir: async (p, opts) => rawMfs.readdirSync(p, opts),
    stat: async (p) => rawMfs.statSync(p),
    access: async (p) => { if (!rawMfs.existsSync(p)) { const e = new Error(`ENOENT: ${p}`); e.code = 'ENOENT'; throw e; } }
  };

  for (const vendor of ['daff.min.js', 'microdiff.js']) {
    w.eval(fs.readFileSync(path.join(JS_DIR, 'vendor', vendor), 'utf8'));
  }

  for (const mod of [
    'isa-generation-20260422-1145.js',
    'isa-enrichment-20260504.js',
    'arc-skeleton-service.js',
    'conversion-metadata.js',
    'sync-state-20261130.js',
    'alt-input-parsers-20260730.js',
    'eln-adapter-20261201.js'
  ]) {
    w.eval(fs.readFileSync(path.join(JS_DIR, 'modules', mod), 'utf8'));
  }

  return { w, mfs: w.FS.fs, JSZip };
}

function parsePlainProtocolTitle(text, fallback) {
  const m = String(text || '').match(/^Title:\s*(.+)$/m);
  return m ? m[1].trim() : fallback;
}

function buildIsaJsonDirectly(w, mfs, arcRoot, arcIdentifier) {
  const invWb = w.Xlsx.fromXlsxFile(`${arcRoot}/isa.investigation.xlsx`);
  return invWb.then(async wb => {
    const isa = await w.arctrl.XlsxController.Investigation.fromFsWorkbook(wb);
    const overallStudy = w.arctrl.ArcStudy.init(arcIdentifier);
    const assaysBase = `${arcRoot}/assays`;
    const registered = [];

    if (mfs.existsSync(assaysBase)) {
      for (const assayName of mfs.readdirSync(assaysBase).sort()) {
        const assayIsa = `${assaysBase}/${assayName}/isa.assay.xlsx`;
        if (!mfs.existsSync(assayIsa)) continue;
        const awb = await w.Xlsx.fromXlsxFile(assayIsa);
        const assay = w.arctrl.XlsxController.Assay.fromFsWorkbook(awb);
        isa.AddAssay(assay);
        registered.push(assay.Identifier || assayName);
      }
    }

    isa.AddStudy(overallStudy);
    for (const assayId of registered) {
      isa.RegisterAssay(arcIdentifier, assayId);
    }

    const rawStr = w.arctrl.JsonController.Investigation.toISAJsonString(isa, void 0, true);
    const enriched = w.Elab2ArcEnrich.enrichIsaJson(JSON.parse(rawStr));
    return enriched;
  });
}

async function buildSingleArc(runtime, spec) {
  const { w, mfs } = runtime;
  const arcRoot = `eval_arcs/${spec.buildId}`;
  if (mfs.existsSync(arcRoot)) {
    mfs.rmSync(arcRoot, { recursive: true, force: true });
  }
  mfs.mkdirSync(arcRoot, { recursive: true });

  const gitStub = { add: async () => {} };
  await w.ArcSkeletonService.ensureArcSkeleton(mfs, gitStub, arcRoot);

  // ARC specification 2.0 validation packages config (mirrors createNewArc in core)
  mfs.mkdirSync(`${arcRoot}/.arc`, { recursive: true });
  mfs.writeFileSync(
    `${arcRoot}/.arc/validation_packages.yml`,
    'arc_specification: 2.0.0-draft\nvalidation_packages:\n  - name: invenio\n    version: 3.2.0\n'
  );
  mfs.writeFileSync(`${arcRoot}/.arc/arc_summary.yml`, '');

  const investigation = await w.Elab2ArcISA.readOrCreateInvestigation(arcRoot, spec.arcIdentifier, {
    title: spec.title,
    description: spec.description
  });
  w.Elab2ArcISA.completeInvestigationMetadata(investigation, { description: spec.description });

  if (spec.contact) {
    w.Elab2ArcISA.addInvestigationContact(investigation, spec.contact);
  }

  let syncRecordCount = 0;
  let trailerSamples = [];
  let metadataRecordCount = 0;
  let protocolFileCount = 0;
  let datasetFileCount = 0;
  let totalInputsCount = 0;
  let totalOutputsCount = 0;

  for (const entry of spec.entries) {
    const assayName = sanitizeSegment(entry.assayId, 60);
    const baseAssayPath = `${arcRoot}/assays/${assayName}`;
    const protocolsPath = `${baseAssayPath}/protocols`;
    const datasetPath = `${baseAssayPath}/dataset`;
    mfs.mkdirSync(protocolsPath, { recursive: true });
    mfs.mkdirSync(datasetPath, { recursive: true });

    const protoFilename = entry.protocolFilename || `${sanitizeSegment(entry.title, 48)}.md`;
    mfs.writeFileSync(`${protocolsPath}/${protoFilename}`, entry.markdown || '');
    protocolFileCount++;

    if (entry.attachments && entry.attachments.length) {
      for (const att of entry.attachments) {
        const bytes = att.bytes instanceof Uint8Array ? att.bytes : Buffer.from(att.bytes || '');
        mfs.writeFileSync(`${datasetPath}/${att.name}`, bytes);
        datasetFileCount++;
      }
    } else {
      mfs.writeFileSync(`${datasetPath}/README.elab2arc.md`, `# Dataset for ${entry.title}\n`);
    }

    const llmClone = entry.llmData ? JSON.parse(JSON.stringify(entry.llmData)) : null;
    if (llmClone) {
      mfs.writeFileSync(
        `${protocolsPath}/${protoFilename.replace(/\.md$/, '.json')}`,
        JSON.stringify(llmClone, null, 2)
      );
    }

    const protocolInfo = w.Elab2ArcISA.extractProtocolInfo(protocolsPath);
    const datasetInfo = w.Elab2ArcISA.extractDatasetInfo(datasetPath);
    const isaMeta = {
      measurementType: entry.measurementType || 'protocol documentation',
      technologyType: entry.technologyType || 'experimental workflow',
      platform: entry.platform || spec.sourceSystem,
      firstName: (entry.contact && entry.contact.firstName) || (spec.contact && spec.contact.firstName) || '',
      lastName: (entry.contact && entry.contact.lastName) || (spec.contact && spec.contact.lastName) || '',
      familyName: (entry.contact && entry.contact.lastName) || (spec.contact && spec.contact.lastName) || '',
      email: (entry.contact && entry.contact.email) || (spec.contact && spec.contact.email) || '',
      affiliation: (entry.contact && entry.contact.affiliation) || (spec.contact && spec.contact.affiliation) || ''
    };

    await w.Elab2ArcISA.generateIsaAssayElab2arcWithDatamap(
      baseAssayPath, assayName, isaMeta, protocolInfo, datasetInfo, llmClone
    );
    if (entry.groundedXlsxPath && fs.existsSync(entry.groundedXlsxPath)) {
      mfs.writeFileSync(`${baseAssayPath}/isa.assay.xlsx`, new w.Uint8Array(fs.readFileSync(entry.groundedXlsxPath)));
    }

    const convMeta = w.Elab2ArcMetadata.createConversionMetadata({
      elabftw: {
        experimentId: String(entry.id),
        title: entry.title,
        author: `${isaMeta.firstName} ${isaMeta.lastName}`.trim(),
        team: isaMeta.affiliation,
        instance: entry.sourceInstance || spec.sourceInstance || spec.sourceSystem,
        type: 'experiment'
      },
      llmEnabled: Boolean(llmClone),
      llmModel: llmClone ? (entry.llmModel || 'gemma-4-31b') : null,
      llmModelUsed: llmClone ? (entry.llmModel || 'gemma-4-31b') : null,
      fullPrompt: llmClone ? (entry.fullPrompt || 'prompt-v6') : '',
      results: {
        status: llmClone ? 'success' : 'llm_disabled',
        samplesExtracted: (llmClone && llmClone.samples && llmClone.samples.length) || 0,
        protocolsExtracted: (llmClone && llmClone.protocols && llmClone.protocols.length) || 0
      },
      files: {
        protocolPath: `protocols/${protoFilename}`,
        isaPath: 'isa.assay.xlsx',
        dataFiles: (entry.attachments || []).map(a => `dataset/${a.name}`)
      }
    });
    const savedMetaPath = await w.Elab2ArcMetadata.saveMetadataToARC(convMeta, baseAssayPath);
    if (savedMetaPath) metadataRecordCount++;

    // Sync state record + git trailers for ELN entries with numeric IDs (eLabFTW / Kadi4Mat)
    if (/^[1-9]\d*$/.test(String(entry.numericId || ''))) {
      const rec = await w.Elab2ArcSync.buildRecord({
        instance: entry.sourceInstance || 'https://elab.dataplan.top/api/v2/',
        entryType: 'experiment',
        entry: {
          id: Number(entry.numericId),
          title: entry.title,
          body: entry.markdown || '',
          metadata: entry.rawMetadata || null,
          fullname: `${isaMeta.firstName} ${isaMeta.lastName}`.trim(),
          firstname: isaMeta.firstName,
          lastname: isaMeta.lastName,
          orcid: (entry.contact && entry.contact.orcid) || null,
          owner_email: isaMeta.email,
          team_name: isaMeta.affiliation,
          modified_at: entry.modifiedAt || null,
          uploads: (entry.attachments || []).map((a, idx) => ({
            id: idx + 1,
            real_name: a.name,
            long_name: a.name,
            hash: a.hash || null,
            hash_algorithm: a.hash ? 'sha256' : null,
            filesize: a.bytes ? a.bytes.length : 0
          }))
        },
        targetPath: `assays/${assayName}`,
        tool: 'elab2ARC (fair-eval)',
        llm: Boolean(llmClone),
        llmRequested: Boolean(llmClone)
      });
      await w.Elab2ArcSync.writeRecord(mfs, arcRoot, rec);
      syncRecordCount++;
      if (trailerSamples.length === 0) {
        trailerSamples = w.Elab2ArcSync.buildTrailers(rec).split('\n');
      }
    }
  }

  await w.Elab2ArcISA.saveInvestigation(arcRoot, investigation);
  const isaJson = await buildIsaJsonDirectly(w, mfs, arcRoot, spec.arcIdentifier);

  // Inspect artifacts actually present on memfs for ARC/Invenio readiness & FAIR indicators
  const skeletonDirs = ['assays', 'studies', 'workflows', 'runs'];
  const skeletonPresent = skeletonDirs.every(d => mfs.existsSync(`${arcRoot}/${d}`));
  const hasValidationPkg = mfs.existsSync(`${arcRoot}/.arc/validation_packages.yml`);
  const hasArcSummary = mfs.existsSync(`${arcRoot}/.arc/arc_summary.yml`);
  const hasInvestigation = mfs.existsSync(`${arcRoot}/isa.investigation.xlsx`);
  const hasLicenseFile = mfs.existsSync(`${arcRoot}/LICENSE`) || mfs.existsSync(`${arcRoot}/LICENSE.md`);

  const invContacts = Array.from(investigation.Contacts || []).map(c => ({
    firstName: c.FirstName || '',
    lastName: c.LastName || '',
    email: c.EMail || '',
    orcid: c.ORCID || '',
    affiliation: c.Affiliation || ''
  }));

  const isaJsonFile = `${spec.buildId}_isa.json`;
  const asciiJson = JSON.stringify(isaJson, null, 2).replace(
    /[\u007f-\uffff]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  );
  fs.writeFileSync(path.join(OUT_DIR, isaJsonFile), asciiJson);

  // Count assays & processes from the exported ISA-JSON
  let assayCount = 0;
  let processCount = 0;
  let protocolCount = 0;
  let ontologyRefCount = (isaJson.ontologySourceReferences || []).length;
  let parameterValCount = 0;
  let sampleCount = 0;
  let termAnnotationCount = 0;
  let unitRefCount = 0;

  for (const st of (isaJson.studies || [])) {
    sampleCount += ((st.materials || {}).samples || []).length;
    protocolCount += (st.protocols || []).length;
    for (const a of (st.assays || [])) {
      assayCount++;
      sampleCount += ((a.materials || {}).samples || []).length;
      for (const p of (a.processSequence || [])) {
        processCount++;
        totalInputsCount += (p.inputs || []).length;
        totalOutputsCount += (p.outputs || []).length;
        for (const pv of (p.parameterValues || [])) {
          parameterValCount++;
          if (pv.unit && pv.unit.annotationValue) unitRefCount++;
          if (pv.value && typeof pv.value === 'object' && pv.value.termAccession) termAnnotationCount++;
        }
      }
    }
  }

  return {
    buildId: spec.buildId,
    group: spec.group,
    mode: spec.mode,
    arcIdentifier: spec.arcIdentifier,
    sourceSystem: spec.sourceSystem,
    entryCount: spec.entries.length,
    isaJsonPath: path.relative(REPO_ROOT, path.join(OUT_DIR, isaJsonFile)),
    rawBaselineId: spec.rawBaselineId || 'elabftw_freetext',
    rawBaseline: spec.rawBaseline,
    artifacts: {
      skeletonPresent,
      hasValidationPkg,
      hasArcSummary,
      hasInvestigation,
      hasLicenseFile,
      metadataLicense: spec.metadataLicense || '',
      hasSourceUrl: Boolean(spec.sourceInstance && /^https?:\/\//i.test(spec.sourceInstance)),
      llmUsedAny: spec.mode === 'llm',
      investigationTitle: (investigation.Title || '').trim(),
      investigationDescription: (investigation.Description || '').trim(),
      contacts: invContacts,
      assayCount,
      protocolFileCount,
      datasetFileCount,
      metadataRecordCount,
      syncRecordCount,
      trailerSampleCount: trailerSamples.length,
      processCount,
      protocolCount,
      sampleCount,
      parameterValCount,
      unitRefCount,
      termAnnotationCount,
      ontologyRefCount
    }
  };
}

function buildMultiElnFixtures(JSZip) {
  // 1. RSpace-dialect .eln RO-Crate archive (2 protocols, external HTML body + attachment)
  const rspaceZip = new JSZip();
  rspaceZip.file('ro-crate-metadata.json', JSON.stringify({
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
      { '@id': './', '@type': 'Dataset', generator: { '@id': '#rspace' }, hasPart: [{ '@id': 'exp_1/' }, { '@id': 'exp_2/' }] },
      { '@id': '#rspace', '@type': 'SoftwareApplication', name: 'RSpace' },
      { '@id': '#org', '@type': 'Organization', name: 'CEPLAS Lab' },
      { '@id': 'https://orcid.org/0000-0002-1825-0097', '@type': 'Person', givenName: 'Elena', familyName: 'Vance', email: 'elena@ceplas.test', affiliation: { '@id': '#org' } },
      { '@id': 'exp_1/', '@type': ['Dataset', 'LabProtocol'], name: 'Chlorophyll Extraction', author: { '@id': 'https://orcid.org/0000-0002-1825-0097' }, hasPart: [{ '@id': 'exp_1/protocol.html' }, { '@id': 'exp_1/absorbance.csv' }] },
      { '@id': 'exp_1/protocol.html', '@type': 'File', name: 'protocol.html' },
      { '@id': 'exp_1/absorbance.csv', '@type': 'File', name: 'absorbance.csv' },
      { '@id': 'exp_2/', '@type': ['Dataset', 'LabProtocol'], name: 'Fluorometry Measurement', author: { '@id': 'https://orcid.org/0000-0002-1825-0097' }, text: '<p>Excite at 470 nm, record emission at 680 nm.</p>', hasPart: [{ '@id': 'exp_2/fluorometry.csv' }] },
      { '@id': 'exp_2/fluorometry.csv', '@type': 'File', name: 'fluorometry.csv' }
    ]
  }));
  rspaceZip.file('exp_1/protocol.html', '<p>Extract leaf discs in 80% acetone at 4 C for 24 h.</p>');
  rspaceZip.file('exp_1/absorbance.csv', 'wavelength_nm,abs\n645,0.42\n663,0.89\n');
  rspaceZip.file('exp_2/fluorometry.csv', 'sample,fv_fm\nWT,0.81\n');

  // 2. Generic Markdown/HTML vault (3 protocols + attachment)
  const vaultZip = new JSZip();
  vaultZip.file('lab-vault/01_media_prep.md', '---\ntitle: M9 Minimal Media Prep\ntags: [media, ecoli]\n---\nAutoclave 1 L M9 salts ![[recipe.csv]].\n');
  vaultZip.file('lab-vault/02_inoculation.md', '---\ntitle: Batch Inoculation\ntags: [cultivation]\n---\nInoculate at OD600 = 0.05.\n');
  vaultZip.file('lab-vault/03_harvest.html', '<h1>Cell Harvest</h1><p>Centrifuge at 4000 g for 10 min.</p>');
  vaultZip.file('lab-vault/recipe.csv', 'component,g_per_L\nNa2HPO4,6.0\n');

  return { rspaceZip, vaultZip };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const runtime = loadRuntime();
  const { w, JSZip } = runtime;
  const specs = [];

  // -------------------------------------------------------------------------
  // Group 2: 7 domain-stratified ARCs from test_set_1 (70 real protocols)
  // Built in paired deterministic + LLM-assisted modes
  // -------------------------------------------------------------------------
  const categories = fs.readdirSync(path.join(RETEST_BASE, 'inputs')).sort().filter(
    name => fs.statSync(path.join(RETEST_BASE, 'inputs', name)).isDirectory()
  );

  for (const cat of categories) {
    const inputFiles = fs.readdirSync(path.join(RETEST_BASE, 'inputs', cat))
      .filter(f => f.endsWith('.txt'))
      .sort();

    const detEntries = [];
    const llmEntries = [];

    for (const file of inputFiles) {
      const pid = path.basename(file, '.txt');
      const rawText = fs.readFileSync(path.join(RETEST_BASE, 'inputs', cat, file), 'utf8');
      const llmJsonPath = path.join(RETEST_BASE, 'outputs', 'gemma-4-31b', `test_set_1_${cat}_${pid}.json`);
      const llmObj = JSON.parse(fs.readFileSync(llmJsonPath, 'utf8'));
      const title = parsePlainProtocolTitle(rawText, `${cat} ${pid}`);

      const baseEntry = {
        id: pid,
        numericId: /^\d+$/.test(pid) ? Number(pid) : null,
        assayId: `${pid}_${title}`,
        title,
        markdown: rawText,
        protocolFilename: `${pid}_${sanitizeSegment(title, 36)}.md`,
        measurementType: cat.replace(/_/g, ' '),
        technologyType: cat.replace(/_/g, ' '),
        platform: 'protocols.io / elab2ARC',
        sourceInstance: 'https://elab.dataplan.top/api/v2/'
      };
      detEntries.push({ ...baseEntry, llmData: null });
      llmEntries.push({ ...baseEntry, llmData: llmObj.raw_output, llmModel: 'gemma-4-31b' });
    }

    const common = {
      group: 'domain_protocols',
      arcIdentifier: `Domain_${cat}`,
      title: `${cat.replace(/_/g, ' ')} Protocol Benchmark ARC`,
      description: `Ten microbiology protocols in category ${cat.replace(/_/g, ' ')} converted by elab2ARC.`,
      sourceSystem: 'eLabFTW / protocols.io corpus',
      contact: {
        firstName: 'DataPLANT',
        lastName: 'Curator',
        email: 'curator@nfdi4plants.test',
        orcid: '0000-0002-1825-0097',
        affiliation: 'CEPLAS / DataPLANT'
      },
      rawBaselineId: 'protocols_text',
      rawBaseline: {
        baselineId: 'protocols_text',
        hasStructuredIds: false,
        hasStructuredMetadataFile: false,
        hasMachineReadableLinks: false,
        hasStandardVocabularies: false,
        hasProvenanceRecord: false,
        hasLicense: false
      }
    };

    specs.push({ ...common, buildId: `domain_${cat}_det`, mode: 'deterministic', entries: detEntries });
    specs.push({ ...common, buildId: `domain_${cat}_llm`, mode: 'llm', entries: llmEntries });
  }

  // -------------------------------------------------------------------------
  // Group 3: 6 curated eLabFTW entry ARCs (5 S11 entries + Glucose/CCCP)
  // -------------------------------------------------------------------------
  const s11Meta = [
    { key: 'phage', id: 85318, assayId: 'EXP001_BAS33_bacteriophage_sequencing', title: 'EXP001_BAS33 Bacteriophage Sequencing', author: { firstName: 'Curator', lastName: 'One', email: 'curator1@example.org', orcid: '0000-0002-1825-0097', affiliation: 'Biological Data Science' } },
    { key: 'sdy1', id: 51585, assayId: 'SDY1_phenotyping_SSD1', title: 'SDY1 Phenotyping SSD1', author: { firstName: 'Jane', lastName: 'Researcher', email: 'jane@ceplas.test', orcid: '0000-0002-1825-0097', affiliation: 'CEPLAS' } },
    { key: 'ux511', id: 72729, assayId: 'Generation_of_UX511-523', title: 'Generation of UX511-523', author: { firstName: 'Alex', lastName: 'Strain', email: 'alex@ceplas.test', orcid: '0000-0002-1825-0097', affiliation: 'CEPLAS' } },
    { key: 'biolector034', id: 73918, assayId: 'Pima1_Malt_Glc_BioLector-034', title: 'Pima1 Malt Glc BioLector-034', author: { firstName: 'Sam', lastName: 'Ferment', email: 'sam@fzj.test', orcid: '0000-0002-1825-0097', affiliation: 'IBG-4' } },
    { key: 'pux782', id: 71968, assayId: 'Generation_of_pUX782-787', title: 'Generation of pUX782-787', author: { firstName: 'Pat', lastName: 'Plasmid', email: 'pat@ceplas.test', orcid: '0000-0002-1825-0097', affiliation: 'CEPLAS' } }
  ];

  const V8_RUNS_DIR = process.env.V8_RUNS_DIR || path.join(S11_V8_DIR, 'results', 'outputs', 'claude-opus-5-5__fast_v8');
  for (const item of s11Meta) {
    const md = fs.readFileSync(path.join(S11_INPUT_DIR, `${item.key}.md`), 'utf8');
    const v8Dir = path.join(V8_RUNS_DIR, item.key);
    const v8LlmPath = path.join(v8Dir, 'llm.json');
    const v8XlsxPath = path.join(v8Dir, 'isa.assay.xlsx');
    const hasV8 = fs.existsSync(v8LlmPath) && fs.existsSync(v8XlsxPath);
    const llmWrap = JSON.parse(
      fs.readFileSync(
        hasV8 ? v8LlmPath : path.join(EVAL_BASE, `eval_${item.key}`, 'gemma4-31b-lms_v6_r1', 'llm.json'),
        'utf8'
      )
    );
    const entryBase = {
      id: item.id,
      numericId: item.id,
      assayId: item.assayId,
      title: item.title,
      markdown: md,
      protocolFilename: (llmWrap.metadata && llmWrap.metadata.protocolFilename) || `${item.key}.md`,
      measurementType: 'microbiology experiment',
      technologyType: 'eLabFTW experiment',
      sourceInstance: 'https://elab.dataplan.top/api/v2/',
      contact: item.author
    };
    const common = {
      group: 'curated_elabftw',
      arcIdentifier: `Curated_${item.key}`,
      title: `Curated eLabFTW ARC: ${item.title}`,
      description: `Single-entry eLabFTW ARC for ${item.title} (S11/S13 benchmark entry).`,
      sourceSystem: 'eLabFTW (curated benchmark)',
      sourceInstance: 'https://elab.dataplan.top/api/v2/',
      contact: item.author,
      rawBaselineId: 'elabftw_freetext',
      rawBaseline: {
        baselineId: 'elabftw_freetext',
        hasStructuredIds: true,
        hasStructuredMetadataFile: false,
        hasMachineReadableLinks: false,
        hasStandardVocabularies: false,
        hasProvenanceRecord: false,
        hasLicense: false
      }
    };
    specs.push({ ...common, buildId: `curated_${item.key}_det`, mode: 'deterministic', entries: [{ ...entryBase, llmData: null }] });
    specs.push({
      ...common,
      buildId: `curated_${item.key}_llm`,
      mode: 'llm',
      entries: [{
        ...entryBase,
        llmData: llmWrap.llmData,
        llmModel: hasV8 ? 'claude-opus-5-5 (prompt v8)' : 'gemma-4-31b (prompt v6)',
        fullPrompt: hasV8 ? 'prompt-v8' : 'prompt-v6',
        groundedXlsxPath: hasV8 ? v8XlsxPath : null
      }]
    });
  }

  // Glucose & CCCP treatment curated entry (prefer sanitized s11-v8-evaluation input)
  {
    const cleanGlucoseMd = path.join(S11_V8_DIR, 'datasets', 'protocol_inputs', 'glucose.md');
    const cleanGlucoseJson = path.join(S11_V8_DIR, 'results', 'outputs', 'claude-opus-5-5__thorough_stress70', 'glucose', 'llm.json');
    const gDir = path.join(GOLDEN_OUTPUT, 'EXP_008_Glucose_and_CCCP_treatment');
    const gMd = fs.existsSync(cleanGlucoseMd)
      ? fs.readFileSync(cleanGlucoseMd, 'utf8')
      : fs.readFileSync(path.join(gDir, 'eLabFTW_protocol_70_EXP_008_Glucose_and_CCCP_t.elab2arc.md'), 'utf8');
    const gJsonRaw = fs.existsSync(cleanGlucoseJson)
      ? JSON.parse(fs.readFileSync(cleanGlucoseJson, 'utf8'))
      : JSON.parse(fs.readFileSync(path.join(gDir, 'eLabFTW_protocol_70_EXP_008_Glucose_and_CCCP_t.elab2arc.json'), 'utf8'));
    const gJson = gJsonRaw.llmData || gJsonRaw;
    const contact = { firstName: 'Experimenter', lastName: 'One', email: 'experimenter@example.org', orcid: '0000-0002-1825-0097', affiliation: 'Research Institute' };
    const entryBase = {
      id: 70,
      numericId: 70,
      assayId: 'EXP_008_Glucose_and_CCCP_treatment',
      title: 'EXP_008 Glucose and CCCP treatment in E. coli',
      markdown: gMd,
      protocolFilename: 'eLabFTW_protocol_70_EXP_008_Glucose_and_CCCP_t.elab2arc.md',
      sourceInstance: 'https://elab.dataplan.top/api/v2/',
      contact
    };
    const common = {
      group: 'curated_elabftw',
      arcIdentifier: 'Curated_glucose_cccp',
      title: 'Curated eLabFTW ARC: Glucose and CCCP Treatment',
      description: '27-page E. coli Glucose and CCCP multi-run treatment workflow converted into ISA-Tab ARC.',
      sourceSystem: 'eLabFTW (golden standard)',
      sourceInstance: 'https://elab.dataplan.top/api/v2/',
      contact,
      rawBaselineId: 'elabftw_freetext',
      rawBaseline: {
        baselineId: 'elabftw_freetext',
        hasStructuredIds: true,
        hasStructuredMetadataFile: false,
        hasMachineReadableLinks: false,
        hasStandardVocabularies: false,
        hasProvenanceRecord: false,
        hasLicense: false
      }
    };
    specs.push({ ...common, buildId: 'curated_glucose_det', mode: 'deterministic', entries: [{ ...entryBase, llmData: null }] });
    specs.push({ ...common, buildId: 'curated_glucose_llm', mode: 'llm', entries: [{ ...entryBase, llmData: gJson, llmModel: 'curated-v6' }] });
  }

  // -------------------------------------------------------------------------
  // Group 4: 4 Multi-ELN / Alternative-Input ARCs
  // -------------------------------------------------------------------------
  async function parsedExperimentsToEntries(parsed, fallbackInstance) {
    const out = [];
    for (const exp of parsed.experiments) {
      const pe = exp.protocolEntries[0] || { markdownOrHtml: '', attachments: [] };
      const attachments = [];
      for (const att of (pe.attachments || [])) {
        const bytes = await att.getData();
        attachments.push({ name: att.name, bytes });
      }
      out.push({
        id: exp.elabid,
        numericId: /^\d+$/.test(String(exp.numericId || exp.elabid || '')) ? Number(exp.numericId || exp.elabid) : null,
        assayId: `${exp.elabid}_${exp.title}`,
        title: exp.title,
        markdown: pe.markdownOrHtml || '',
        attachments,
        sourceInstance: exp.sourceInstance || fallbackInstance,
        contact: {
          firstName: exp.firstname || 'ELN',
          lastName: exp.lastname || 'User',
          email: exp.email || 'user@eln.test',
          orcid: exp.orcid || '',
          affiliation: exp.teamName || exp.sourceEln || ''
        },
        llmData: null
      });
    }
    return out;
  }

  // 4a. Real eLabFTW .eln archive
  if (fs.existsSync(ALT_INPUT_ELN)) {
    const parsedRealEln = await w.Elab2ArcAltInputParser.detectAndParse(fs.readFileSync(ALT_INPUT_ELN), { JSZip });
    const entries = await parsedExperimentsToEntries(parsedRealEln, 'https://elab.dataplan.top/api/v2/');
    specs.push({
      buildId: 'multieln_elabftw_eln',
      group: 'multi_eln',
      mode: 'deterministic',
      arcIdentifier: 'MultiELN_eLabFTW_RO_Crate',
      title: 'eLabFTW .eln RO-Crate ARC',
      description: 'ARC converted from an eLabFTW RO-Crate (.eln) archive via Elab2ArcAltInputParser.',
      sourceSystem: 'eLabFTW (.eln RO-Crate)',
      contact: entries[0].contact,
      metadataLicense: parsedRealEln.experiments[0].license || '',
      entries,
      rawBaselineId: 'eln_rocrate',
      rawBaseline: {
        baselineId: 'eln_rocrate',
        hasStructuredIds: true,
        hasStructuredMetadataFile: true,
        hasMachineReadableLinks: true,
        hasStandardVocabularies: false,
        hasProvenanceRecord: true,
        hasLicense: Boolean(parsedRealEln.experiments[0].license)
      }
    });
  }

  // 4b & 4d. RSpace .eln RO-Crate & Markdown/HTML vault
  const { rspaceZip, vaultZip } = buildMultiElnFixtures(JSZip);
  const parsedRspace = await w.Elab2ArcAltInputParser.detectAndParse(await rspaceZip.generateAsync({ type: 'arraybuffer' }), { JSZip });
  const rspaceEntries = await parsedExperimentsToEntries(parsedRspace, 'https://rspace.example.org/');
  specs.push({
    buildId: 'multieln_rspace_eln',
    group: 'multi_eln',
    mode: 'deterministic',
    arcIdentifier: 'MultiELN_RSpace_RO_Crate',
    title: 'RSpace .eln RO-Crate ARC',
    description: 'ARC converted from an RSpace-dialect ELN Consortium .eln archive.',
    sourceSystem: 'RSpace (.eln RO-Crate)',
    sourceInstance: 'https://rspace.example.org/',
    contact: rspaceEntries[0].contact,
    entries: rspaceEntries,
    rawBaselineId: 'eln_rocrate',
    rawBaseline: {
      baselineId: 'eln_rocrate',
      hasStructuredIds: true,
      hasStructuredMetadataFile: true,
      hasMachineReadableLinks: true,
      hasStandardVocabularies: false,
      hasProvenanceRecord: true,
      hasLicense: false
    }
  });

  // 4c. Kadi4Mat direct REST API normalized records (3 records)
  const kadiAdapter = w.Elab2ArcElnAdapter.kadi4mat;
  const kadiSampleRecords = [
    {
      rec: {
        id: 701,
        identifier: 'kadi-xrd-01',
        title: 'XRD Diffraction Scan',
        description: 'Measured Cu K-alpha powder diffraction pattern.',
        license: 'CC-BY-4.0',
        last_modified: '2026-11-30T10:00:00Z',
        creator: { displayname: 'Karl Research', email: 'karl@kit.test', orcid: '0000-0002-1825-0097', affiliation: 'KIT' },
        extras: [{ key: 'Wavelength', type: 'float', value: 1.5406, unit: 'Å' }]
      },
      files: [{ id: 'kf1', name: 'xrd_scan.xy', size: 16, checksum: 'a1b2c3', bytes: Buffer.from('10.0 120\n10.1 130\n') }]
    },
    {
      rec: {
        id: 702,
        identifier: 'kadi-raman-02',
        title: 'Raman Surface Mapping',
        description: '785 nm confocal Raman scan over catalyst film.',
        license: 'CC-BY-4.0',
        last_modified: '2026-11-30T11:00:00Z',
        creator: { displayname: 'Karl Research', email: 'karl@kit.test', orcid: '0000-0002-1825-0097', affiliation: 'KIT' },
        extras: [{ key: 'Laser', type: 'int', value: 785, unit: 'nm' }]
      },
      files: [{ id: 'kf2', name: 'raman.csv', size: 14, checksum: 'd4e5f6', bytes: Buffer.from('shift,int\n500,82\n') }]
    },
    {
      rec: {
        id: 703,
        identifier: 'kadi-bet-03',
        title: 'BET Nitrogen Isotherm',
        description: '77 K N2 adsorption-desorption surface area assay.',
        license: 'CC-BY-4.0',
        last_modified: '2026-11-30T12:00:00Z',
        creator: { displayname: 'Karl Research', email: 'karl@kit.test', orcid: '0000-0002-1825-0097', affiliation: 'KIT' },
        extras: [{ key: 'Temperature', type: 'float', value: 77.3, unit: 'K' }]
      },
      files: [{ id: 'kf3', name: 'isotherm.csv', size: 14, checksum: '778899', bytes: Buffer.from('p_p0,vol\n0.1,42\n') }]
    }
  ];
  const kadiEntries = [];
  for (const item of kadiSampleRecords) {
    const exp = kadiAdapter.normalizeKadiRecordToExperiment(
      item.rec,
      item.files,
      async (_recId, f) => f.bytes,
      'https://kadi4mat.iam.kit.edu'
    );
    const attBytes = [];
    for (const att of exp.protocolEntries[0].attachments) {
      attBytes.push({ name: att.name, hash: att.checksum, bytes: await att.getData() });
    }
    kadiEntries.push({
      id: exp.elabid,
      numericId: exp.numericId,
      assayId: `${exp.elabid}_${exp.title}`,
      title: exp.title,
      markdown: exp.protocolEntries[0].markdownOrHtml,
      attachments: attBytes,
      rawMetadata: item.rec.extras,
      modifiedAt: item.rec.last_modified,
      sourceInstance: 'https://kadi4mat.iam.kit.edu',
      contact: {
        firstName: exp.firstname,
        lastName: exp.lastname,
        email: exp.email,
        orcid: exp.orcid,
        affiliation: exp.teamName
      },
      llmData: null
    });
  }
  specs.push({
    buildId: 'multieln_kadi4mat_api',
    group: 'multi_eln',
    mode: 'deterministic',
    arcIdentifier: 'MultiELN_Kadi4Mat_API',
    title: 'Kadi4Mat REST API ARC',
    description: 'ARC built from three Kadi4Mat records fetched via Elab2ArcElnAdapter.',
    sourceSystem: 'Kadi4Mat (REST API v1)',
    sourceInstance: 'https://kadi4mat.iam.kit.edu',
    metadataLicense: 'CC-BY-4.0',
    contact: kadiEntries[0].contact,
    entries: kadiEntries,
    rawBaselineId: 'kadi4mat_api',
    rawBaseline: {
      baselineId: 'kadi4mat_api',
      hasStructuredIds: true,
      hasStructuredMetadataFile: true,
      hasMachineReadableLinks: true,
      hasStandardVocabularies: false,
      hasProvenanceRecord: true,
      hasLicense: true
    }
  });

  // 4d. Generic Markdown/HTML vault (per-note mode = 3 assays)
  const parsedVault = await w.Elab2ArcAltInputParser.detectAndParse(
    await vaultZip.generateAsync({ type: 'arraybuffer' }),
    { JSZip, groupingMode: 'per-note' }
  );
  const vaultEntries = await parsedExperimentsToEntries(parsedVault, 'vault:lab-vault.zip');
  specs.push({
    buildId: 'multieln_markdown_vault',
    group: 'multi_eln',
    mode: 'deterministic',
    arcIdentifier: 'MultiELN_Markdown_Vault',
    title: 'Generic Markdown/HTML Vault ARC',
    description: 'ARC built from a three-note Markdown/HTML experimental vault.',
    sourceSystem: 'Markdown/HTML Note Vault',
    contact: { firstName: 'Vault', lastName: 'Author', email: 'vault@example.test', orcid: '', affiliation: '' },
    entries: vaultEntries,
    rawBaselineId: 'protocols_text',
    rawBaseline: {
      baselineId: 'protocols_text',
      hasStructuredIds: false,
      hasStructuredMetadataFile: false,
      hasMachineReadableLinks: false,
      hasStandardVocabularies: false,
      hasProvenanceRecord: false,
      hasLicense: false
    }
  });

  const manifest = [];
  for (const spec of specs) {
    const info = await buildSingleArc(runtime, spec);
    manifest.push(info);
    console.log(`built ${info.buildId}: assays=${info.artifacts.assayCount}, processes=${info.artifacts.processCount}, params=${info.artifacts.parameterValCount}`);
  }

  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({ generatedAt: new Date().toISOString(), arcs: manifest }, null, 2));
  console.log(`\nDone: built ${manifest.length} ARC packages into ${path.relative(REPO_ROOT, OUT_DIR)}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
