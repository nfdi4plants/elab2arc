// ============================================================================
// MULTI-LAYER FAIR EVALUATION MODULE FOR ELAB2ARC (100% In-Browser)
// Mirrors fair_evaluation/evaluate_fair.py (3 layers):
//   Layer 1: ISA-JSON structural & semantic inspection
//   Layer 2: DataPLANT ARC 2.0 & invenio@3.2.0 publication-readiness checks
//   Layer 3: 15-indicator RDA FAIR Data Maturity Model (Before Raw -> After ARC)
// ============================================================================
(function (root) {
  'use strict';

  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const ORCID_RE = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/;

  const INDICATORS = [
    { code: 'F1', pillar: 'F', label: 'Globally unique & persistent identifier' },
    { code: 'F2', pillar: 'F', label: 'Rich metadata describes the data' },
    { code: 'F3', pillar: 'F', label: 'Metadata explicitly identifies data/protocols' },
    { code: 'F4', pillar: 'F', label: 'Metadata packaged for indexed FAIR repository' },
    { code: 'A1', pillar: 'A', label: 'Metadata & data retrievable via standard protocol' },
    { code: 'A1.1', pillar: 'A', label: 'Protocol is open, free, universally implementable' },
    { code: 'A1.2', pillar: 'A', label: 'Protocol allows authentication & authorization' },
    { code: 'A2', pillar: 'A', label: 'Metadata remains accessible independently' },
    { code: 'I1', pillar: 'I', label: 'Formal, shared knowledge representation language' },
    { code: 'I2', pillar: 'I', label: 'Uses FAIR-compliant vocabularies / ontologies' },
    { code: 'I3', pillar: 'I', label: 'Includes qualified references to other data' },
    { code: 'R1', pillar: 'R', label: 'Plurality of accurate, relevant attributes' },
    { code: 'R1.1', pillar: 'R', label: 'Clear & accessible data usage license' },
    { code: 'R1.2', pillar: 'R', label: 'Detailed provenance associated with data' },
    { code: 'R1.3', pillar: 'R', label: 'Meets domain-relevant community standards' }
  ];

  const PILLARS = [
    { key: 'F', name: 'Findable (F)' },
    { key: 'A', name: 'Accessible (A)' },
    { key: 'I', name: 'Interoperable (I)' },
    { key: 'R', name: 'Reusable (R)' }
  ];

  const RAW_BASELINES = {
    elabftw_freetext: {
      id: 'elabftw_freetext',
      label: 'eLabFTW free-text entry',
      hasStructuredIds: true,
      hasStructuredMetadataFile: false,
      hasMachineReadableLinks: false,
      hasStandardVocabularies: false,
      hasProvenanceRecord: false,
      hasLicense: false
    },
    protocols_text: {
      id: 'protocols_text',
      label: 'Plain-text / Markdown lab notes',
      hasStructuredIds: false,
      hasStructuredMetadataFile: false,
      hasMachineReadableLinks: false,
      hasStandardVocabularies: false,
      hasProvenanceRecord: false,
      hasLicense: false
    },
    eln_rocrate: {
      id: 'eln_rocrate',
      label: '.eln RO-Crate archive (eLabFTW / RSpace)',
      hasStructuredIds: true,
      hasStructuredMetadataFile: true,
      hasMachineReadableLinks: true,
      hasStandardVocabularies: false,
      hasProvenanceRecord: true,
      hasLicense: false
    },
    kadi4mat_api: {
      id: 'kadi4mat_api',
      label: 'Kadi4Mat REST API record',
      hasStructuredIds: true,
      hasStructuredMetadataFile: true,
      hasMachineReadableLinks: true,
      hasStandardVocabularies: false,
      hasProvenanceRecord: true,
      hasLicense: true
    }
  };

  // Published 20-ARC (115-assay) reference summary from fair_evaluation/FAIR_EVALUATION_REPORT.md
  const BENCHMARK_20_ARC = {
    distinctArcs: 20,
    uniqueAssays: 115,
    rawPct: 11.9,
    deterministicPct: 76.9,
    llmAssistedPct: 90.0,
    corpusMeanPct: 86.8
  };

  function round1(n) {
    const num = Number(n);
    return Number.isFinite(num) ? Math.round(num * 10) / 10 : 0;
  }

  function cleanRoot(repoRoot) {
    return String(repoRoot || '').trim().replace(/\/+$/, '');
  }

  function safeExists(fsImpl, p) {
    try {
      return Boolean(fsImpl && typeof fsImpl.existsSync === 'function' && fsImpl.existsSync(p));
    } catch (_) {
      return false;
    }
  }

  function safeReaddir(fsImpl, p) {
    try {
      if (!safeExists(fsImpl, p) || typeof fsImpl.readdirSync !== 'function') return [];
      const entries = fsImpl.readdirSync(p);
      return Array.isArray(entries) ? entries : [];
    } catch (_) {
      return [];
    }
  }

  function safeReadText(fsImpl, p) {
    try {
      if (!safeExists(fsImpl, p)) return '';
      const raw = fsImpl.readFileSync(p, 'utf8');
      return typeof raw === 'string' ? raw : new TextDecoder('utf-8').decode(raw);
    } catch (_) {
      return '';
    }
  }

  function safeIsDir(fsImpl, p) {
    try {
      if (!safeExists(fsImpl, p)) return false;
      const st = fsImpl.statSync(p);
      return Boolean(st && typeof st.isDirectory === 'function' && st.isDirectory());
    } catch (_) {
      return false;
    }
  }

  function extractOrcidFromComments(comments) {
    if (!Array.isArray(comments)) return '';
    for (const cm of comments) {
      if (cm && String(cm.name || '').toLowerCase().includes('orcid')) {
        const val = String(cm.value || '').trim();
        if (val) return val;
      }
    }
    return '';
  }

  function parseIsaJsonInput(isaJson) {
    if (!isaJson) return null;
    if (typeof isaJson === 'string') {
      const trimmed = isaJson.trim();
      if (!trimmed) return null;
      try {
        const parsed = JSON.parse(trimmed);
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
      } catch (_) {
        return null;
      }
    }
    return (typeof isaJson === 'object' && !Array.isArray(isaJson)) ? isaJson : null;
  }

  /**
   * Layer 1: Inspect an ISA-JSON object (exact mirror of evaluate_fair.py inspect_isa_json).
   */
  function inspectIsaJson(isaJson) {
    const data = parseIsaJsonInput(isaJson);
    const structuralErrors = [];

    if (!data) {
      return {
        errors: 1,
        error_details: ['ISA-JSON object is missing or could not be serialized'],
        studies: 0,
        assays: 0,
        protocols: 0,
        processes: 0,
        samples: 0,
        parameter_values: 0,
        unit_annotations: 0,
        term_annotations: 0,
        non_role_term_annotations: 0,
        obsolete_accessions: 0,
        orphan_term_sources: 0,
        ungrounded_userterm_units: 0,
        ontology_hygiene: {
          clean: true,
          obsolete_accessions: 0,
          orphan_term_sources: 0,
          ungrounded_userterm_units: 0
        },
        ontology_sources: 0,
        ontology_source_names: [],
        domain_ontology_sources: [],
        has_study_assay_links: false,
        has_executes_protocol: false,
        has_process_chain: false,
        investigation_title: '',
        investigation_description: '',
        contacts: []
      };
    }

    if (!data.identifier && !data.title) {
      structuralErrors.push('Investigation is missing both identifier and title');
    }

    const studies = Array.isArray(data.studies) ? data.studies : [];
    const assays = [];
    for (const st of studies) {
      if (st && Array.isArray(st.assays)) {
        for (const a of st.assays) {
          if (a && typeof a === 'object') assays.push(a);
        }
      }
    }

    const processes = [];
    for (const a of assays) {
      if (Array.isArray(a.processSequence)) {
        for (const p of a.processSequence) {
          if (p && typeof p === 'object') processes.push(p);
        }
      }
    }

    const paramVals = [];
    for (const p of processes) {
      if (Array.isArray(p.parameterValues)) {
        for (const pv of p.parameterValues) {
          if (pv && typeof pv === 'object') paramVals.push(pv);
        }
      }
    }

    let unitRefs = 0;
    for (const pv of paramVals) {
      const u = pv.unit;
      if (u && typeof u === 'object' && (u['@id'] || u.annotationValue)) {
        unitRefs++;
      }
    }

    const KNOWN_OBSOLETE_RE = /(?:OBI_0000094|OBI_0000856|EFO_0000716|EFO_0000408|OBI:0000094|OBI:0000856|EFO:0000716|EFO:0000408)\b/;
    let termRefs = 0;
    let nonRoleTermRefs = 0;
    let obsoleteAccessions = 0;
    let orphanTermSources = 0;
    let ungroundedUserTermUnits = 0;
    for (const pv of paramVals) {
      const u = pv.unit;
      if (u && typeof u === 'object' && !u.termAccession && typeof u['@id'] === 'string' && u['@id'].startsWith('#UserTerm_')) {
        ungroundedUserTermUnits++;
      }
    }
    const visited = typeof WeakSet === 'function' ? new WeakSet() : null;
    function walkTerms(obj, inRoles, parentKey) {
      if (!obj || typeof obj !== 'object') return;
      if (visited) {
        if (visited.has(obj)) return;
        visited.add(obj);
      }
      if (Array.isArray(obj)) {
        for (const item of obj) walkTerms(item, inRoles, parentKey);
        return;
      }
      if (obj.termAccession) {
        termRefs++;
        if (!inRoles) nonRoleTermRefs++;
        if (KNOWN_OBSOLETE_RE.test(String(obj.termAccession))) obsoleteAccessions++;
      } else if (obj.termSource && parentKey !== 'measurementType' && parentKey !== 'technologyType') {
        orphanTermSources++;
      }
      for (const k of Object.keys(obj)) {
        walkTerms(obj[k], inRoles || k === 'roles', k);
      }
    }
    walkTerms(data, false, '');

    let samples = 0;
    let protocols = 0;
    for (const st of studies) {
      if (st && st.materials && Array.isArray(st.materials.samples)) {
        samples += st.materials.samples.length;
      }
      if (st && Array.isArray(st.protocols)) {
        protocols += st.protocols.length;
      }
    }
    for (const a of assays) {
      if (a && a.materials && Array.isArray(a.materials.samples)) {
        samples += a.materials.samples.length;
      }
    }
    // Raw ARCtrl Investigation.toISAJsonString() may embed protocols on assay processSequence[].executesProtocol
    // without duplicating them in study.protocols until enrichment runs.
    if (protocols === 0 && processes.length > 0) {
      const seenProtoIds = new Set();
      for (const p of processes) {
        const ep = p && p.executesProtocol;
        if (ep && typeof ep === 'object') {
          const key = String(ep['@id'] || ep.name || '').trim();
          if (key) seenProtoIds.add(key);
        }
      }
      protocols = seenProtoIds.size;
    }

    const ontoArr = Array.isArray(data.ontologySourceReferences) ? data.ontologySourceReferences : [];
    const ontologySourceNames = ontoArr
      .map(o => (o && o.name ? String(o.name).trim() : ''))
      .filter(Boolean);
    const domainOntologySources = ontologySourceNames.filter(n => n !== 'SCORO' && n !== 'OBI');

    const hasStudyAssayLinks = studies.length > 0 && assays.length > 0;
    const hasExecutesProtocol = processes.some(p => Boolean(p && p.executesProtocol));
    const hasProcessChain = processes.some(p => Boolean(p && (p.nextProcess || p.previousProcess)));

    const people = Array.isArray(data.people) ? data.people : [];
    const contacts = people.map(c => ({
      firstName: String((c && c.firstName) || '').trim(),
      lastName: String((c && c.lastName) || '').trim(),
      email: String((c && c.email) || '').trim(),
      affiliation: String((c && c.affiliation) || '').trim(),
      orcid: extractOrcidFromComments(c && c.comments) || String((c && c.orcid) || '').trim()
    }));

    return {
      errors: structuralErrors.length,
      error_details: structuralErrors,
      studies: studies.length,
      assays: assays.length,
      protocols,
      processes: processes.length,
      samples,
      parameter_values: paramVals.length,
      unit_annotations: unitRefs,
      term_annotations: termRefs,
      non_role_term_annotations: nonRoleTermRefs,
      obsolete_accessions: obsoleteAccessions,
      orphan_term_sources: orphanTermSources,
      ungrounded_userterm_units: ungroundedUserTermUnits,
      ontology_hygiene: {
        clean: obsoleteAccessions === 0 && orphanTermSources === 0 && ungroundedUserTermUnits === 0,
        obsolete_accessions: obsoleteAccessions,
        orphan_term_sources: orphanTermSources,
        ungrounded_userterm_units: ungroundedUserTermUnits
      },
      ontology_sources: ontoArr.length,
      ontology_source_names: ontologySourceNames,
      domain_ontology_sources: domainOntologySources,
      has_study_assay_links: hasStudyAssayLinks,
      has_executes_protocol: hasExecutesProtocol,
      has_process_chain: hasProcessChain,
      investigation_title: String(data.title || '').trim(),
      investigation_description: String(data.description || '').trim(),
      contacts
    };
  }

  /**
   * Layer 2 helper: Inspect ARC files on memfs for DataPLANT ARC 2.0 & invenio@3.2.0 readiness
   * and conversion provenance metadata.
   */
  function inspectArcArtifacts(fsImpl, repoRoot, isaStats) {
    const rawRoot = String(repoRoot || '').trim();
    const rootDir = cleanRoot(rawRoot);
    const stats = isaStats || {};
    const statsAssayCount = Number.isFinite(Number(stats.assays)) ? Math.max(0, Number(stats.assays)) : 0;

    if (!fsImpl || !rawRoot) {
      return {
        skeletonPresent: false,
        hasValidationPkg: false,
        hasArcSummary: false,
        hasInvestigation: false,
        hasLicenseFile: false,
        metadataLicense: '',
        investigationTitle: String(stats.investigation_title || '').trim(),
        investigationDescription: String(stats.investigation_description || '').trim(),
        contacts: Array.isArray(stats.contacts) ? stats.contacts : [],
        assayDirCount: 0,
        assayCount: statsAssayCount,
        assayXlsxCount: 0,
        protocolFileCount: 0,
        metadataRecordCount: 0,
        syncRecordCount: 0,
        detectedSource: '',
        llmUsedAny: false
      };
    }

    const skeletonDirs = ['assays', 'studies', 'workflows', 'runs'];
    const skeletonPresent = skeletonDirs.every(d => safeIsDir(fsImpl, `${rootDir}/${d}`));
    const hasValidationPkg =
      safeExists(fsImpl, `${rootDir}/.arc/validation_packages.yml`) ||
      safeExists(fsImpl, `${rootDir}/.arc/validation_packages.yaml`);
    const hasArcSummary =
      safeExists(fsImpl, `${rootDir}/.arc/arc_summary.yml`) ||
      safeExists(fsImpl, `${rootDir}/.arc/arc_summary.yaml`);
    const hasInvestigation = safeExists(fsImpl, `${rootDir}/isa.investigation.xlsx`);
    const hasLicenseFile = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md']
      .some(name => safeExists(fsImpl, `${rootDir}/${name}`));

    let assayDirCount = 0;
    let assayXlsxCount = 0;
    let protocolFileCount = 0;
    let metadataRecordCount = 0;
    let metadataLicense = '';
    let detectedSource = '';
    let llmUsedAny = false;

    const assaysRoot = `${rootDir}/assays`;
    for (const name of safeReaddir(fsImpl, assaysRoot)) {
      if (!name || name.startsWith('.')) continue;
      const assayDir = `${assaysRoot}/${name}`;
      if (!safeIsDir(fsImpl, assayDir)) continue;
      assayDirCount++;
      if (safeExists(fsImpl, `${assayDir}/isa.assay.xlsx`)) {
        assayXlsxCount++;
      }
      const protoDir = `${assayDir}/protocols`;
      for (const pf of safeReaddir(fsImpl, protoDir)) {
        if (!pf || pf.startsWith('.') || pf === '.gitkeep') continue;
        if (/\.(md|txt|html|htm|pdf|docx)$/i.test(pf)) {
          protocolFileCount++;
        }
      }
      // Check conversion provenance metadata file(s)
      const metaCandidates = [
        `${assayDir}/elab2arc-metadata/latest.json`,
        `${assayDir}/conversion_metadata.json`,
        `${assayDir}/protocols/conversion_metadata.json`
      ];
      for (const mp of metaCandidates) {
        if (!safeExists(fsImpl, mp)) continue;
        const raw = safeReadText(fsImpl, mp);
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object') continue;
          metadataRecordCount++;
          if (parsed.llm && parsed.llm.enabled) llmUsedAny = true;
          const inst = String(
            (parsed.elabftw && parsed.elabftw.instance) ||
            (parsed.source && parsed.source.system) ||
            ''
          ).toLowerCase();
          if (inst && !detectedSource) detectedSource = inst;
          const lic = String(
            parsed.license ||
            (parsed.elabftw && parsed.elabftw.license) ||
            ''
          ).trim();
          if (lic && !metadataLicense) metadataLicense = lic;
        } catch (_) {
          // ignore malformed metadata json
        }
        break;
      }
    }

    // Check per-folder <assays|studies|resources>/*/elab2arc-metadata/sync.json for provenance & source detection
    let syncRecordCount = 0;
    for (const section of ['assays', 'studies', 'resources']) {
      const sectionDir = `${rootDir}/${section}`;
      for (const entry of safeReaddir(fsImpl, sectionDir)) {
        if (!entry || entry.startsWith('.')) continue;
        const syncJsonPath = `${sectionDir}/${entry}/elab2arc-metadata/sync.json`;
        if (!safeExists(fsImpl, syncJsonPath)) continue;
        try {
          const rec = JSON.parse(safeReadText(fsImpl, syncJsonPath));
          if (!rec || typeof rec !== 'object') continue;
          syncRecordCount++;
          if (rec.llm) llmUsedAny = true;
          const inst = String((rec.source && rec.source.instance) || '').toLowerCase();
          if (inst && !detectedSource) detectedSource = inst;
        } catch (_) {
          // ignore parse failure
        }
      }
    }
    if (syncRecordCount > 0 && metadataRecordCount === 0) {
      metadataRecordCount = syncRecordCount;
    }

    const effectiveAssayCount = Math.max(assayXlsxCount, statsAssayCount);
    return {
      skeletonPresent,
      hasValidationPkg,
      hasArcSummary,
      hasInvestigation,
      hasLicenseFile,
      metadataLicense,
      investigationTitle: String(stats.investigation_title || '').trim(),
      investigationDescription: String(stats.investigation_description || '').trim(),
      contacts: Array.isArray(stats.contacts) ? stats.contacts : [],
      assayDirCount,
      assayCount: effectiveAssayCount,
      assayXlsxCount,
      protocolFileCount,
      metadataRecordCount,
      syncRecordCount,
      detectedSource,
      llmUsedAny
    };
  }

  /**
   * Layer 2: DataPLANT ARC 2.0 & invenio@3.2.0 publication-readiness checks
   * (exact mirror of evaluate_fair.py check_invenio_readiness).
   */
  function checkInvenioReadiness(artifacts) {
    const art = artifacts || {};
    const contacts = Array.isArray(art.contacts) ? art.contacts : [];
    const validContact = contacts.some(c =>
      Boolean(
        c &&
        c.firstName &&
        c.lastName &&
        EMAIL_RE.test(String(c.email || '')) &&
        Boolean(c.affiliation) &&
        ORCID_RE.test(String(c.orcid || ''))
      )
    );

    const assayCount = Number.isFinite(Number(art.assayCount)) ? Math.max(0, Number(art.assayCount)) : 0;
    const protocolFileCount = Number.isFinite(Number(art.protocolFileCount)) ? Math.max(0, Number(art.protocolFileCount)) : 0;

    const checks = {
      arc_skeleton: Boolean(art.skeletonPresent),
      validation_packages_yml: Boolean(art.hasValidationPkg),
      arc_summary_yml: Boolean(art.hasArcSummary),
      investigation_title: Boolean(art.investigationTitle),
      investigation_description: Boolean(art.investigationDescription),
      complete_contact_with_orcid: validContact,
      assay_xlsx_and_protocols: assayCount > 0 && protocolFileCount >= assayCount,
      license_file_present: Boolean(art.hasLicenseFile)
    };

    const autoKeys = Object.keys(checks).filter(k => k !== 'license_file_present');
    const automatedPassed = autoKeys.filter(k => checks[k]).length;

    return {
      checks,
      automated_passed: automatedPassed,
      automated_total: autoKeys.length,
      all_invenio_ready_incl_license: Object.values(checks).every(Boolean)
    };
  }

  /**
   * Infer the closest Raw Input Baseline key from ARC artifacts or explicit user choice.
   */
  function inferRawBaselineId(artifacts, explicitId) {
    if (explicitId && RAW_BASELINES[explicitId]) return explicitId;
    const src = String((artifacts && artifacts.detectedSource) || '').toLowerCase();
    if (src.includes('kadi')) return 'kadi4mat_api';
    if (src.includes('rspace') || src.includes('.eln') || src.includes('rocrate')) return 'eln_rocrate';
    if (src.includes('markdown') || src.includes('vault') || src.includes('plain')) return 'protocols_text';
    return 'elabftw_freetext';
  }

  /**
   * Layer 3 (Before): Score raw ELN / protocol input baseline
   * (exact mirror of evaluate_fair.py score_raw_baseline).
   */
  function scoreRawBaseline(rawBase, hasLicense) {
    const rb = rawBase || RAW_BASELINES.elabftw_freetext;
    const ids = Boolean(rb.hasStructuredIds);
    const meta = Boolean(rb.hasStructuredMetadataFile);
    const links = Boolean(rb.hasMachineReadableLinks);
    const voc = Boolean(rb.hasStandardVocabularies);
    const prov = Boolean(rb.hasProvenanceRecord);
    const lic = Boolean(rb.hasLicense || hasLicense);
    return {
      F1: ids ? 0.5 : 0.0,
      F2: meta ? 0.5 : 0.0,
      F3: links ? 0.5 : 0.0,
      F4: 0.0,
      A1: meta ? 0.5 : 0.0,
      'A1.1': meta ? 1.0 : 0.5,
      'A1.2': (ids && meta) ? 1.0 : 0.0,
      A2: 0.0,
      I1: (meta && links) ? 0.5 : 0.0,
      I2: voc ? 0.5 : 0.0,
      I3: links ? 0.5 : 0.0,
      R1: meta ? 0.5 : 0.0,
      'R1.1': lic ? 1.0 : 0.0,
      'R1.2': (prov || meta) ? 0.5 : 0.0,
      'R1.3': (meta && links) ? 0.5 : 0.0
    };
  }

  /**
   * Layer 3 (After): Score converted ARC across all 15 RDA FAIR indicators
   * (exact mirror of evaluate_fair.py score_converted_arc).
   */
  function scoreConvertedArc(isaStats, artifacts, isLive) {
    const isa = isaStats || {};
    const art = artifacts || {};
    const live = Boolean(isLive);

    const hasMeta = live
      ? true
      : (Boolean(art.hasInvestigation) && (Number(art.metadataRecordCount || 0) > 0 || Boolean(art.investigationTitle)));
    const contacts = live ? (isa.contacts || []) : (art.contacts || isa.contacts || []);
    const hasRichContact = contacts.some(c =>
      Boolean(c && c.firstName && c.lastName && (c.email || c.affiliation))
    );
    const hasSkeleton = live ? true : Boolean(art.skeletonPresent);
    const hasPkg = live ? true : Boolean(art.hasValidationPkg);
    const hasLicenseFile = Boolean(art.hasLicenseFile);
    const hasMetaLicense = Boolean(art.metadataLicense);

    const hasOntoRefs = Number(isa.ontology_sources || 0) > 0;
    const hasDomainOrUnitVocab =
      Number(isa.unit_annotations || 0) > 0 ||
      (Array.isArray(isa.domain_ontology_sources) && isa.domain_ontology_sources.length > 0);
    const hasProcesses = Number(isa.processes || 0) > 0;
    const hasSamplesAndParams =
      Number(isa.samples || 0) > 0 && Number(isa.parameter_values || 0) > 0;

    return {
      // Full F1=1.0 requires repository-minted DOI upon PLANTdataHUB/Invenio release
      F1: 0.5,
      F2: (hasMeta && hasRichContact) ? 1.0 : 0.5,
      F3: (Number(isa.errors || 0) === 0 && Number(isa.protocols || 0) > 0) ? 1.0 : 0.5,
      F4: (hasSkeleton && hasPkg) ? 1.0 : 0.5,
      A1: 1.0,
      'A1.1': 1.0,
      'A1.2': 1.0,
      A2: 1.0,
      I1: Number(isa.errors || 0) === 0 ? 1.0 : 0.0,
      I2: (hasOntoRefs && hasDomainOrUnitVocab) ? 1.0 : (hasOntoRefs ? 0.5 : 0.0),
      I3: (isa.has_study_assay_links && hasProcesses && isa.has_executes_protocol)
        ? 1.0
        : (isa.has_study_assay_links ? 0.5 : 0.0),
      R1: hasSamplesAndParams ? 1.0 : 0.5,
      // R1.1 requires explicit researcher-chosen LICENSE file in ARC (or source metadata license -> 0.5)
      'R1.1': hasLicenseFile ? 1.0 : (hasMetaLicense ? 0.5 : 0.0),
      'R1.2': hasMeta ? 1.0 : 0.5,
      'R1.3': (Number(isa.errors || 0) === 0 && hasSkeleton && hasPkg) ? 1.0 : 0.5
    };
  }

  function summarizeScores(scoreMap) {
    const total = INDICATORS.reduce((acc, ind) => acc + Number(scoreMap[ind.code] || 0), 0);
    const overallPct = round1((total / INDICATORS.length) * 100);
    const pillars = {};
    for (const p of PILLARS) {
      const inds = INDICATORS.filter(ind => ind.pillar === p.key);
      const sum = inds.reduce((acc, ind) => acc + Number(scoreMap[ind.code] || 0), 0);
      pillars[p.key] = {
        key: p.key,
        name: p.name,
        pct: round1((sum / inds.length) * 100)
      };
    }
    return { overallPct, pillars };
  }

  function buildIndicatorNote(code, afterScore, isa, art) {
    switch (code) {
      case 'F1':
        return 'Unique ELN/ARC IDs & Git SHAs generated; full 1.0 requires minting a DOI on PLANTdataHUB/Invenio release.';
      case 'F2':
        return afterScore >= 1.0
          ? 'Investigation metadata and contact details (name + email/affiliation) are populated.'
          : 'Populate Investigation title/description and at least one contact with email or affiliation.';
      case 'F3':
        return afterScore >= 1.0
          ? `${isa.protocols || 0} protocol reference(s) linked inside valid ISA-JSON.`
          : 'Add or link assay protocol files so metadata explicitly references protocols.';
      case 'F4':
        return afterScore >= 1.0
          ? 'Canonical ARC skeleton + .arc/validation_packages.yml ready for PLANTdataHUB indexing.'
          : 'Add canonical ARC folders (assays/studies/workflows/runs) and .arc/validation_packages.yml.';
      case 'A1':
        return 'ARC files & ISA metadata are retrievable via standard Git / HTTPS protocols.';
      case 'A1.1':
        return 'Open, free Git + XLSX/ISA-JSON formats require no proprietary software.';
      case 'A1.2':
        return 'DataHUB/GitLab supports token-based authentication & project access controls.';
      case 'A2':
        return 'ISA metadata and provenance remain self-contained in Git even if source ELN changes.';
      case 'I1':
        return afterScore >= 1.0
          ? 'Valid ISA-Tab / ISA-JSON knowledge representation (0 structural errors).'
          : 'Resolve ISA-JSON structural issues to reach valid ISA representation.';
      case 'I2': {
        const hygieneIssues = [];
        if (isa.obsolete_accessions > 0) hygieneIssues.push(`${isa.obsolete_accessions} obsolete accession(s)`);
        if (isa.orphan_term_sources > 0) hygieneIssues.push(`${isa.orphan_term_sources} orphan termSource(s)`);
        if (isa.ungrounded_userterm_units > 0) hygieneIssues.push(`${isa.ungrounded_userterm_units} ungrounded #UserTerm unit(s)`);
        const hygieneSuffix = hygieneIssues.length ? ` (Ontology hygiene: ${hygieneIssues.join(', ')})` : '';
        if (afterScore >= 1.0) {
          return `${isa.ontology_sources || 0} ontology source(s), ${isa.unit_annotations || 0} unit annotation(s), ${isa.term_annotations || 0} term annotation(s).${hygieneSuffix}`;
        }
        return afterScore >= 0.5
          ? `Base structural vocabularies (SCORO/OBI) declared; enable LLM structuring to add parameter units & domain ontologies.${hygieneSuffix}`
          : 'Declare FAIR ontologies (SCORO, OBI, NCBITaxon, CHEBI, UO) in ISA sheets.';
      }
      case 'I3':
        if (afterScore >= 1.0) {
          return `${isa.processes || 0} process(es) linked to protocols across ${isa.assays || 0} assay(s).`;
        }
        return afterScore >= 0.5
          ? 'Study-to-assay links present; enable LLM structuring to populate process chains executing protocols.'
          : 'Link assays to studies and protocol executions in ISA tables.';
      case 'R1':
        return afterScore >= 1.0
          ? `${isa.samples || 0} sample(s) and ${isa.parameter_values || 0} structured parameter value(s) extracted.`
          : 'Enable LLM structuring to extract structured samples & protocol parameter values.';
      case 'R1.1':
        if (afterScore >= 1.0) return 'Root LICENSE file detected in ARC repository.';
        if (afterScore >= 0.5) return `Source license metadata (${art.metadataLicense}) preserved; add a root LICENSE file before publication.`;
        return 'Honest boundary: add a root LICENSE file (e.g. CC-BY-4.0) before PLANTdataHUB/Invenio publication.';
      case 'R1.2':
        return afterScore >= 1.0
          ? 'Conversion provenance, sync records, and Git history preserved in ARC.'
          : 'Include conversion_metadata.json or sync-state records for full provenance.';
      case 'R1.3':
        return afterScore >= 1.0
          ? 'Conforms to DataPLANT ARC 2.0 & ISA community standards.'
          : 'Complete ARC 2.0 skeleton and validation package metadata.';
      default:
        return '';
    }
  }

  /**
   * Run full 3-layer FAIR evaluation and compute Before (Raw) -> After (Converted ARC) improvement.
   */
  function evaluateArcFair(opts) {
    const o = (opts && typeof opts === 'object') ? opts : {};
    const arcName = String(o.arcName || 'ARC').trim() || 'ARC';
    const parsedIsa = parseIsaJsonInput(o.isaJson);
    const isaStats = inspectIsaJson(parsedIsa);
    const artifacts = (o.artifacts && typeof o.artifacts === 'object')
      ? o.artifacts
      : (o.fsImpl && o.repoRoot ? inspectArcArtifacts(o.fsImpl, o.repoRoot, isaStats) : {});
    const invenio = checkInvenioReadiness(artifacts);

    const baselineId = inferRawBaselineId(artifacts, o.baselineId);
    const baselineSpec = o.rawBaseline || RAW_BASELINES[baselineId] || RAW_BASELINES.elabftw_freetext;

    const hasArcArtifacts = Boolean(
      artifacts && (
        artifacts.hasInvestigation ||
        artifacts.skeletonPresent ||
        Number(artifacts.assayDirCount || 0) > 0 ||
        Number(artifacts.assayCount || 0) > 0 ||
        Number(artifacts.metadataRecordCount || 0) > 0 ||
        Number(artifacts.syncRecordCount || 0) > 0
      )
    );

    const rawScores = scoreRawBaseline(baselineSpec, Boolean(artifacts.metadataLicense));
    const beforeSummary = summarizeScores(rawScores);

    // Pre-clone / empty-workspace guard: never fabricate a 50% score when no ARC exists yet.
    if (!o.isLive && !parsedIsa && !hasArcArtifacts) {
      const zeroScores = {};
      for (const ind of INDICATORS) zeroScores[ind.code] = 0;
      const guidance = 'Select a target ARC in the ARC tab (or convert an eLabFTW entry first) so isa.investigation.xlsx and assays/ are present, then run FAIR Evaluation again.';
      const emptyPillars = PILLARS.map(p => ({
        key: p.key,
        name: p.name,
        beforePct: beforeSummary.pillars[p.key].pct,
        afterPct: 0,
        deltaPct: 0
      }));
      const emptyIndicators = INDICATORS.map(ind => ({
        code: ind.code,
        pillar: ind.pillar,
        label: ind.label,
        before: Number(rawScores[ind.code] || 0),
        after: 0,
        delta: 0,
        note: 'No cloned or converted ARC found in workspace yet.'
      }));
      return {
        ok: false,
        code: 'NO_ARC_DATA',
        error: `No cloned or converted ARC found for "${arcName}". ${guidance}`,
        guidance,
        evaluatedAt: new Date().toISOString(),
        arcName,
        conversionMode: 'none',
        baseline: {
          id: baselineId,
          label: baselineSpec.label || baselineId
        },
        before: {
          overallPct: beforeSummary.overallPct,
          scores: rawScores
        },
        after: {
          overallPct: 0,
          scores: zeroScores
        },
        improvement: {
          overallDeltaPct: 0,
          improvedIndicators: 0,
          passingIndicators: 0,
          partialIndicators: 0,
          totalIndicators: INDICATORS.length
        },
        pillars: emptyPillars,
        indicators: emptyIndicators,
        isa: isaStats,
        invenio,
        benchmark20Arc: BENCHMARK_20_ARC
      };
    }

    const arcScores = scoreConvertedArc(isaStats, artifacts, Boolean(o.isLive));
    const afterSummary = summarizeScores(arcScores);
    const overallDeltaPct = round1(afterSummary.overallPct - beforeSummary.overallPct);

    const pillars = PILLARS.map(p => {
      const beforePct = beforeSummary.pillars[p.key].pct;
      const afterPct = afterSummary.pillars[p.key].pct;
      return {
        key: p.key,
        name: p.name,
        beforePct,
        afterPct,
        deltaPct: round1(afterPct - beforePct)
      };
    });

    const indicators = INDICATORS.map(ind => {
      const before = Number(rawScores[ind.code] || 0);
      const after = Number(arcScores[ind.code] || 0);
      return {
        code: ind.code,
        pillar: ind.pillar,
        label: ind.label,
        before,
        after,
        delta: round1(after - before),
        note: buildIndicatorNote(ind.code, after, isaStats, artifacts)
      };
    });

    const conversionMode = (isaStats.processes > 0 || isaStats.parameter_values > 0 || artifacts.llmUsedAny)
      ? 'llm_assisted'
      : 'deterministic';

    return {
      ok: true,
      evaluatedAt: new Date().toISOString(),
      arcName,
      conversionMode,
      baseline: {
        id: baselineId,
        label: baselineSpec.label || baselineId
      },
      before: {
        overallPct: beforeSummary.overallPct,
        scores: rawScores
      },
      after: {
        overallPct: afterSummary.overallPct,
        scores: arcScores
      },
      improvement: {
        overallDeltaPct,
        improvedIndicators: indicators.filter(i => i.delta > 0).length,
        passingIndicators: indicators.filter(i => i.after >= 1.0).length,
        partialIndicators: indicators.filter(i => i.after > 0 && i.after < 1.0).length,
        totalIndicators: INDICATORS.length
      },
      pillars,
      indicators,
      isa: isaStats,
      invenio,
      benchmark20Arc: BENCHMARK_20_ARC
    };
  }

  const api = {
    INDICATORS,
    PILLARS,
    RAW_BASELINES,
    BENCHMARK_20_ARC,
    inspectIsaJson,
    inspectArcArtifacts,
    checkInvenioReadiness,
    inferRawBaselineId,
    scoreRawBaseline,
    scoreConvertedArc,
    evaluateArcFair
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcFairEval = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
