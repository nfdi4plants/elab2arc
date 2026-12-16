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
  const CURIE_RE = /^[A-Za-z][A-Za-z0-9_-]*:[A-Za-z0-9_.-]+$/;
  const ID_CURIE_RE = /^#(?:MaterialAttribute|Factor|ProtocolParameter|Unit)\/([A-Za-z][A-Za-z0-9_-]*:[A-Za-z0-9_.-]+)$/;
  const HTTP_BIO_RE = /\/([A-Za-z][A-Za-z0-9_-]*):[^/]+$/i;
  const HTTP_OBO_RE = /\/obo\/([A-Za-z][A-Za-z0-9_-]*)_[^/]+$/i;
  const ACC_PREF_RE = /^([A-Za-z][A-Za-z0-9_-]*)[_:]/;
  const KNOWN_OBSOLETE_RE = /(?:OBI_0000094|OBI_0000856|EFO_0000716|EFO_0000408|OBI:0000094|OBI:0000856|EFO:0000716|EFO:0000408)\b/;
  const SPDX_LIKE_RE = /(?:CC[-_ ]?BY|MIT|Apache|GPL|LGPL|BSD|CC0|ODC|MPL)/i;

  const LEVELS = [0.25, 0.50, 0.75, 1.00];
  const AUTH_SCALE = ['none', 'manual', 'adhoc', 'token_rbac', 'open_or_federated'];
  const FORMAT_SCALE = ['unstructured', 'semi', 'structured', 'community_valid', 'populated_semantic_graph'];
  const LICENSE_SCALE = ['none', 'free_text', 'field', 'spdx', 'open_spdx_consistent'];
  const INTRINSIC_INDICATORS = ['F2', 'F3', 'I1', 'I2', 'I3', 'R1', 'R1.1', 'R1.2', 'R1.3'];
  const DEPLOYMENT_INDICATORS = ['F1', 'F4', 'A1', 'A1.1', 'A1.2', 'A2'];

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
      label: 'eLabFTW entry (REST API v2)',
      hasStructuredIds: true,
      hasStructuredMetadataFile: true,
      hasMachineReadableLinks: true,
      hasStandardVocabularies: false,
      hasProvenanceRecord: true,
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
    protocols_io_public: {
      id: 'protocols_io_public',
      label: 'protocols.io public protocol (DOI)',
      hasStructuredIds: true,
      hasStructuredMetadataFile: true,
      hasMachineReadableLinks: true,
      hasStandardVocabularies: false,
      hasProvenanceRecord: true,
      hasLicense: true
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

  // Verified 20-ARC (115-assay) reference summary from fair_evaluation/FAIR_EVALUATION_REPORT.md
  // Rubric: symmetric 5-level (0.00 / 0.25 / 0.50 / 0.75 / 1.00), 9 intrinsic + 6 deployment indicators
  const BENCHMARK_20_ARC = {
    rubricVersion: '5-level-symmetric-v2',
    distinctArcs: 20,
    uniqueAssays: 115,
    rawPct: 30.1,
    rawIntrinsicPct: 26.8,
    deterministicPct: 62.2,
    deterministicLocalPct: 35.5,
    deterministicIntrinsicPct: 48.0,
    llmAssistedPct: 81.4,
    llmAssistedLocalPct: 53.1,
    llmAssistedIntrinsicPct: 77.3,
    llmAssistedLiveIntrinsicPct: 80.1,
    curatedRawPct: 50.0,
    curatedRawIntrinsicPct: 36.1,
    curatedDetLivePct: 61.7,
    curatedDetLocalPct: 35.0,
    curatedDetIntrinsicPct: 47.2,
    curatedV8LivePct: 83.0,
    curatedV8LocalPct: 54.7,
    curatedV8IntrinsicPct: 80.0,
    curatedV8LiveIntrinsicPct: 82.8,
    corpusMeanPct: 76.3,
    corpusLocalPct: 47.1,
    corpusIntrinsicPct: 71.7,
    corpusLocalIntrinsicPct: 67.4
  };

  function round1(n) {
    const num = Number(n);
    return Number.isFinite(num) ? Math.round(num * 10) / 10 : 0;
  }

  function round2(n) {
    const num = Number(n);
    return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
  }

  /**
   * Cumulative 5-level maturity ladder: level 0.25*k requires criteria[0..k-1] all true.
   * @param {...boolean} criteria
   * @returns {number}
   */
  function ladder(...criteria) {
    let score = 0;
    for (let i = 0; i < LEVELS.length && i < criteria.length; i++) {
      if (!criteria[i]) break;
      score = LEVELS[i];
    }
    return score;
  }

  /**
   * Map an ordinal stage string onto the 0.00-1.00 5-level scale.
   * @param {string} value
   * @param {string[]} scale
   * @returns {number}
   */
  function ordinal(value, scale) {
    const idx = scale.indexOf(value);
    return idx >= 0 ? round2(0.25 * idx) : 0;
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
   * Resolve @id lookup & return { grounded, source }, rejecting #UserTerm_* placeholders.
   * @param {any} obj
   * @param {Record<string, any> | null} lookup
   * @returns {{ grounded: boolean, source: string }}
   */
  function extractOntologyInfo(obj, lookup) {
    if (!obj || typeof obj !== 'object') return { grounded: false, source: '' };
    const idKey = obj['@id'];
    const resolved = (lookup && idKey && Object.prototype.hasOwnProperty.call(lookup, idKey))
      ? lookup[idKey]
      : obj;
    const candidates = [
      resolved,
      resolved.parameterName,
      resolved.characteristicType,
      resolved.factorType,
      obj
    ];
    for (const cand of candidates) {
      if (!cand || typeof cand !== 'object') continue;
      const acc = String(cand.termAccession || '').trim();
      const src = String(cand.termSource || '').trim();
      const idv = String(cand['@id'] || '').trim();
      if (acc && !acc.startsWith('#UserTerm')) {
        const m = ACC_PREF_RE.exec(acc);
        return { grounded: true, source: src || (m ? m[1] : '') };
      }
      if (idv && !idv.includes('#UserTerm')) {
        const lower = idv.toLowerCase();
        if (lower.startsWith('http://') || lower.startsWith('https://')) {
          const bm = HTTP_BIO_RE.exec(idv) || HTTP_OBO_RE.exec(idv);
          return { grounded: true, source: src || (bm ? bm[1] : '') };
        }
        if (CURIE_RE.test(idv)) {
          return { grounded: true, source: src || idv.slice(0, idv.indexOf(':')) };
        }
        const pm = ID_CURIE_RE.exec(idv);
        if (pm) {
          return { grounded: true, source: src || pm[1].slice(0, pm[1].indexOf(':')) };
        }
      }
    }
    return { grounded: false, source: '' };
  }

  function registerScopeArray(arr, map) {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (item && typeof item === 'object' && item['@id']) {
        map[item['@id']] = item;
      }
    }
  }

  function registerIsaScope(scope, maps) {
    if (!scope || typeof scope !== 'object') return;
    registerScopeArray(scope.unitCategories, maps.unitMap);
    registerScopeArray(scope.characteristicCategories, maps.charMap);
    registerScopeArray(scope.factors, maps.factorMap);
    if (Array.isArray(scope.protocols)) {
      for (const pr of scope.protocols) {
        if (pr && typeof pr === 'object') {
          registerScopeArray(pr.parameters, maps.paramMap);
        }
      }
    }
  }

  function buildIsaMaps(data) {
    const maps = {
      unitMap: Object.create(null),
      charMap: Object.create(null),
      factorMap: Object.create(null),
      paramMap: Object.create(null)
    };
    registerIsaScope(data, maps);
    const studies = Array.isArray(data.studies) ? data.studies : [];
    for (const st of studies) {
      registerIsaScope(st, maps);
      if (st && Array.isArray(st.assays)) {
        for (const a of st.assays) registerIsaScope(a, maps);
      }
    }
    return maps;
  }

  function addMaterialsFromBag(bag, addFn) {
    if (!bag || typeof bag !== 'object') return;
    for (const arr of [bag.sources, bag.samples, bag.otherMaterials]) {
      if (Array.isArray(arr)) {
        for (const m of arr) addFn(m);
      }
    }
  }

  function collectMaterials(studies) {
    const seenIds = new Set();
    const seenObjs = new Set();
    const mats = [];
    function add(mat) {
      if (!mat || typeof mat !== 'object') return;
      const hasChars = Array.isArray(mat.characteristics) && mat.characteristics.length > 0;
      const hasFacs = Array.isArray(mat.factorValues) && mat.factorValues.length > 0;
      if (!hasChars && !hasFacs) return;
      const mid = mat['@id'];
      if (mid) {
        if (seenIds.has(mid)) return;
        seenIds.add(mid);
      } else {
        if (seenObjs.has(mat)) return;
        seenObjs.add(mat);
      }
      mats.push(mat);
    }
    for (const st of studies) {
      if (!st || typeof st !== 'object') continue;
      addMaterialsFromBag(st.materials, add);
      if (Array.isArray(st.assays)) {
        for (const a of st.assays) {
          if (!a || typeof a !== 'object') continue;
          addMaterialsFromBag(a.materials, add);
          if (Array.isArray(a.processSequence)) {
            for (const pr of a.processSequence) {
              if (!pr || typeof pr !== 'object') continue;
              for (const arr of [pr.inputs, pr.outputs]) {
                if (Array.isArray(arr)) {
                  for (const m of arr) add(m);
                }
              }
            }
          }
        }
      }
    }
    return mats;
  }

  function recordOntologySource(src, realSources) {
    if (src && src !== 'SCORO') realSources.add(src);
  }

  function checkUnitSlot(unitObj, unitMap, realSources) {
    if (!unitObj || typeof unitObj !== 'object') return null;
    if (!(unitObj['@id'] || unitObj.annotationValue || unitObj.termAccession)) return null;
    const info = extractOntologyInfo(unitObj, unitMap);
    if (info.grounded) recordOntologySource(info.source, realSources);
    return info.grounded;
  }

  function scoreTypedSlot(item, countKey, catMap, unitMap, counters, realSources) {
    if (!item || typeof item !== 'object') return;
    if (countKey) counters[countKey]++;
    counters.totalSemanticSlots++;
    const valInfo = extractOntologyInfo(item.value, null);
    const catInfo = extractOntologyInfo(item.category, catMap);
    if (valInfo.grounded) {
      counters.groundedSemanticSlots++;
      recordOntologySource(valInfo.source, realSources);
    } else if (catInfo.grounded) {
      counters.groundedSemanticSlots++;
      recordOntologySource(catInfo.source, realSources);
    }
    const uRes = checkUnitSlot(item.unit, unitMap, realSources);
    if (uRes !== null) {
      counters.unitAnnotations++;
      counters.totalSemanticSlots++;
      if (uRes) {
        counters.groundedSemanticSlots++;
        counters.groundedUnitAnnotations++;
      } else {
        counters.ungroundedUserTermUnits++;
      }
    }
  }

  function walkTermCounts(data) {
    const counts = {
      termRefs: 0,
      nonRoleTermRefs: 0,
      obsoleteAccessions: 0,
      orphanTermSources: 0
    };
    const visited = typeof WeakSet === 'function' ? new WeakSet() : null;
    function walk(obj, inRoles, parentKey) {
      if (!obj || typeof obj !== 'object') return;
      if (visited) {
        if (visited.has(obj)) return;
        visited.add(obj);
      }
      if (Array.isArray(obj)) {
        for (const item of obj) walk(item, inRoles, parentKey);
        return;
      }
      if (obj.termAccession) {
        counts.termRefs++;
        if (!inRoles) counts.nonRoleTermRefs++;
        if (KNOWN_OBSOLETE_RE.test(String(obj.termAccession))) counts.obsoleteAccessions++;
      } else if (obj.termSource && parentKey !== 'measurementType' && parentKey !== 'technologyType') {
        counts.orphanTermSources++;
      }
      for (const k of Object.keys(obj)) {
        walk(obj[k], inRoles || k === 'roles', k);
      }
    }
    walk(data, false, '');
    return counts;
  }

  function buildEmptyIsaStats() {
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
      grounded_unit_annotations: 0,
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
      total_semantic_slots: 0,
      grounded_semantic_slots: 0,
      characteristic_count: 0,
      factor_count: 0,
      data_file_count: 0,
      units_complete: false,
      has_populated_graph: false,
      ontology_sources: 0,
      ontology_source_names: [],
      domain_ontology_sources: [],
      real_ontology_sources: [],
      has_study_assay_links: false,
      has_executes_protocol: false,
      has_process_chain: false,
      investigation_identifier: '',
      investigation_title: '',
      investigation_description: '',
      has_date: false,
      has_assay_types: false,
      contacts: []
    };
  }

  /**
   * Layer 1: Inspect an ISA-JSON object (exact mirror of evaluate_fair.py inspect_isa_json).
   * @param {any} isaJson
   */
  function inspectIsaJson(isaJson) {
    const data = parseIsaJsonInput(isaJson);
    if (!data) return buildEmptyIsaStats();

    const structuralErrors = [];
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

    const termCounts = walkTermCounts(data);
    const maps = buildIsaMaps(data);
    const mats = collectMaterials(studies);
    const realSources = new Set();
    const counters = {
      totalSemanticSlots: 0,
      groundedSemanticSlots: 0,
      unitAnnotations: 0,
      groundedUnitAnnotations: 0,
      ungroundedUserTermUnits: 0,
      characteristicCount: 0,
      factorValueCount: 0
    };

    for (const m of mats) {
      for (const ch of (Array.isArray(m.characteristics) ? m.characteristics : [])) {
        scoreTypedSlot(ch, 'characteristicCount', maps.charMap, maps.unitMap, counters, realSources);
      }
      for (const fv of (Array.isArray(m.factorValues) ? m.factorValues : [])) {
        scoreTypedSlot(fv, 'factorValueCount', maps.factorMap, maps.unitMap, counters, realSources);
      }
    }
    for (const pv of paramVals) {
      scoreTypedSlot(pv, '', maps.paramMap, maps.unitMap, counters, realSources);
    }

    let samples = 0;
    let protocols = 0;
    let studyFactors = 0;
    for (const st of studies) {
      if (st && st.materials && Array.isArray(st.materials.samples)) {
        samples += st.materials.samples.length;
      }
      if (st && Array.isArray(st.protocols)) {
        protocols += st.protocols.length;
      }
      if (st && Array.isArray(st.factors)) {
        studyFactors += st.factors.length;
      }
    }
    let dataFileCount = 0;
    for (const a of assays) {
      if (a && a.materials && Array.isArray(a.materials.samples)) {
        samples += a.materials.samples.length;
      }
      if (a && Array.isArray(a.dataFiles)) {
        dataFileCount += a.dataFiles.length;
      }
    }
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
    const domainOntologySources = [...realSources].sort();

    const hasStudyAssayLinks = studies.length > 0 && assays.length > 0;
    const hasExecutesProtocol = processes.some(p => Boolean(p && p.executesProtocol));
    const hasProcessChain = processes.some(p => Boolean(p && (p.nextProcess || p.previousProcess)));
    const hasPopulatedGraph = processes.length > 0 && samples > 0 && hasExecutesProtocol;
    const unitsComplete = counters.unitAnnotations > 0 && counters.ungroundedUserTermUnits === 0;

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
      unit_annotations: counters.unitAnnotations,
      grounded_unit_annotations: counters.groundedUnitAnnotations,
      term_annotations: termCounts.termRefs,
      non_role_term_annotations: termCounts.nonRoleTermRefs,
      obsolete_accessions: termCounts.obsoleteAccessions,
      orphan_term_sources: termCounts.orphanTermSources,
      ungrounded_userterm_units: counters.ungroundedUserTermUnits,
      ontology_hygiene: {
        clean: termCounts.obsoleteAccessions === 0 &&
          termCounts.orphanTermSources === 0 &&
          counters.ungroundedUserTermUnits === 0,
        obsolete_accessions: termCounts.obsoleteAccessions,
        orphan_term_sources: termCounts.orphanTermSources,
        ungrounded_userterm_units: counters.ungroundedUserTermUnits
      },
      total_semantic_slots: counters.totalSemanticSlots,
      grounded_semantic_slots: counters.groundedSemanticSlots,
      characteristic_count: counters.characteristicCount,
      factor_count: Math.max(counters.factorValueCount, studyFactors),
      data_file_count: dataFileCount,
      units_complete: unitsComplete,
      has_populated_graph: hasPopulatedGraph,
      ontology_sources: ontoArr.length,
      ontology_source_names: ontologySourceNames,
      domain_ontology_sources: domainOntologySources,
      real_ontology_sources: domainOntologySources,
      has_study_assay_links: hasStudyAssayLinks,
      has_executes_protocol: hasExecutesProtocol,
      has_process_chain: hasProcessChain,
      investigation_identifier: String(data.identifier || '').trim(),
      investigation_title: String(data.title || '').trim(),
      investigation_description: String(data.description || '').trim(),
      has_date: Boolean(data.submissionDate || data.publicReleaseDate),
      has_assay_types: assays.some(a => Boolean(a && (a.measurementType || a.technologyType))),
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
        hasSourceUrl: false,
        investigationTitle: String(stats.investigation_title || '').trim(),
        investigationDescription: String(stats.investigation_description || '').trim(),
        contacts: Array.isArray(stats.contacts) ? stats.contacts : [],
        assayDirCount: 0,
        assayCount: statsAssayCount,
        assayXlsxCount: 0,
        protocolFileCount: 0,
        datasetFileCount: 0,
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
    let datasetFileCount = 0;
    let metadataRecordCount = 0;
    let metadataLicense = '';
    let detectedSource = '';
    let hasSourceUrl = false;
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
      const datasetDir = `${assayDir}/dataset`;
      for (const df of safeReaddir(fsImpl, datasetDir)) {
        if (!df || df.startsWith('.') || df === '.gitkeep' || df === 'README.elab2arc.md') continue;
        datasetFileCount++;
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
          const instRaw = String(
            (parsed.elabftw && parsed.elabftw.instance) ||
            (parsed.source && parsed.source.system) ||
            ''
          ).trim();
          if (/^https?:\/\//i.test(instRaw)) hasSourceUrl = true;
          const inst = instRaw.toLowerCase();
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
          const instRaw = String((rec.source && rec.source.instance) || '').trim();
          if (/^https?:\/\//i.test(instRaw)) hasSourceUrl = true;
          const inst = instRaw.toLowerCase();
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
      hasSourceUrl,
      investigationTitle: String(stats.investigation_title || '').trim(),
      investigationDescription: String(stats.investigation_description || '').trim(),
      contacts: Array.isArray(stats.contacts) ? stats.contacts : [],
      assayDirCount,
      assayCount: effectiveAssayCount,
      assayXlsxCount,
      protocolFileCount,
      datasetFileCount,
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
    if (src.includes('protocols.io')) return 'protocols_io_public';
    if (src.includes('kadi')) return 'kadi4mat_api';
    if (src.includes('rspace') || src.includes('.eln') || src.includes('rocrate')) return 'eln_rocrate';
    if (src.includes('markdown') || src.includes('vault') || src.includes('plain')) return 'protocols_text';
    return 'elabftw_freetext';
  }

  /**
   * Single symmetric 5-level (0.00/0.25/0.50/0.75/1.00) 15-indicator RDA FAIR scorer
   * (exact mirror of evaluate_fair.py score_fair).
   * @param {Record<string, any>} ev
   * @returns {Record<string, number>}
   */
  function scoreFair(ev) {
    const e = ev || {};
    const slots = Number(e.n_semantic_slots || 0);
    const grounded = Number(e.n_grounded_slots || 0);
    const g = slots > 0 ? (grounded / slots) : 0;
    let i2 = 0;
    if (slots === 0) {
      i2 = e.has_documented_local_vocab ? 0.25 : 0;
    } else {
      i2 = ladder(
        Boolean(e.has_documented_local_vocab) || g > 0,
        g >= 0.25,
        g >= 0.50 && Number(e.n_real_onto_sources || 0) >= 1,
        g >= 0.80 &&
          Number(e.n_ungrounded_userterm_units || 0) === 0 &&
          Number(e.n_obsolete_accessions || 0) === 0 &&
          Number(e.n_orphan_term_sources || 0) === 0 &&
          Number(e.n_real_onto_sources || 0) >= 2 &&
          grounded >= 4
      );
    }
    const hasGraph = Boolean(e.has_populated_graph);
    const nStruct = Number(e.n_attr_classes_structured || 0);
    return {
      F1: ladder(Boolean(e.id_local), Boolean(e.id_global_unique), Boolean(e.id_resolvable), Boolean(e.id_pid)),
      F2: ladder(Boolean(e.meta_structured), Number(e.core_count || 0) >= 4, Number(e.core_count || 0) >= 7, hasGraph && Boolean(e.has_domain_descriptor)),
      F3: ladder(Boolean(e.meta_embeds_id), Boolean(e.explicit_artifact_links), Number(e.n_linked_files || 0) > 0 && Boolean(e.has_checksums), Boolean(e.data_ids_resolvable_and_reciprocal)),
      F4: ladder(Boolean(e.in_searchable_system), Boolean(e.publicly_searchable), Boolean(e.harvestable_metadata), Boolean(e.external_registry)),
      A1: ladder(Boolean(e.transferable), Boolean(e.standard_protocol), Boolean(e.id_dereferences), Boolean(e.machine_readable_response)),
      'A1.1': ladder(Boolean(e.network_access), Boolean(e.open_protocol_partial), Boolean(e.open_protocol_both), Boolean(e.documented_api)),
      'A1.2': ordinal(String(e.auth || 'none'), AUTH_SCALE),
      A2: ladder(Boolean(e.versioned_or_separable), Boolean(e.hosted_offdevice), Boolean(e.preservation_policy), Boolean(e.pid_metadata_deposited)),
      I1: ordinal(String(e.format || 'unstructured'), FORMAT_SCALE),
      I2: i2,
      I3: ladder(Boolean(e.unqualified_refs), Boolean(e.internal_id_links), Boolean(e.typed_relation_graph), Boolean(e.typed_relation_graph) && Boolean(e.external_pid_refs)),
      R1: ladder(Boolean(e.has_any_experimental_content), nStruct >= 2, hasGraph && nStruct >= 5, hasGraph && nStruct >= 7 && Boolean(e.units_complete)),
      'R1.1': ordinal(String(e.license || 'none'), LICENSE_SCALE),
      'R1.2': ladder(Boolean(e.who_when), Boolean(e.history_or_conversion_meta), Boolean(e.process_provenance), Boolean(e.full_chain_and_conversion_prov)),
      'R1.3': ladder(
        Boolean(e.platform_native_documented),
        Boolean(e.package_standard_valid),
        Boolean(e.package_standard_valid) && hasGraph && Boolean(e.has_domain_descriptor),
        Boolean(e.package_standard_valid) && hasGraph && Boolean(e.domain_checklist_satisfied)
      )
    };
  }

  const SHARED_RAW_FIELDS = {
    has_populated_graph: false,
    external_registry: false,
    pid_metadata_deposited: false,
    n_semantic_slots: 0,
    n_grounded_slots: 0,
    n_real_onto_sources: 0,
    n_ungrounded_userterm_units: 0,
    n_obsolete_accessions: 0,
    n_orphan_term_sources: 0,
    unqualified_refs: true,
    typed_relation_graph: false,
    has_any_experimental_content: true,
    units_complete: false,
    process_provenance: false,
    full_chain_and_conversion_prov: false,
    domain_checklist_satisfied: false
  };

  const RAW_EVIDENCE_PRESETS = {
    protocols_text: {
      id_local: true, id_global_unique: false, id_resolvable: false, id_pid: false,
      meta_structured: false, core_count: 1, has_domain_descriptor: false,
      meta_embeds_id: true, explicit_artifact_links: false, n_linked_files: 0, has_checksums: false, data_ids_resolvable_and_reciprocal: false,
      in_searchable_system: false, publicly_searchable: false, harvestable_metadata: false,
      transferable: true, standard_protocol: false, id_dereferences: false, machine_readable_response: false,
      network_access: false, open_protocol_partial: false, open_protocol_both: false, documented_api: false,
      auth: 'none', versioned_or_separable: false, hosted_offdevice: false, preservation_policy: false,
      format: 'semi', has_documented_local_vocab: false,
      internal_id_links: false, external_pid_refs: false, n_attr_classes_structured: 0,
      who_when: false, history_or_conversion_meta: false,
      platform_native_documented: false, package_standard_valid: false
    },
    protocols_io_public: {
      id_local: true, id_global_unique: true, id_resolvable: true, id_pid: true,
      meta_structured: true, core_count: 7, has_domain_descriptor: true,
      meta_embeds_id: true, explicit_artifact_links: true, n_linked_files: 0, has_checksums: false, data_ids_resolvable_and_reciprocal: false,
      in_searchable_system: true, publicly_searchable: true, harvestable_metadata: true,
      transferable: true, standard_protocol: true, id_dereferences: true, machine_readable_response: true,
      network_access: true, open_protocol_partial: true, open_protocol_both: true, documented_api: true,
      auth: 'open_or_federated', versioned_or_separable: true, hosted_offdevice: true, preservation_policy: true,
      format: 'structured', has_documented_local_vocab: false,
      internal_id_links: true, external_pid_refs: true, n_attr_classes_structured: 3,
      who_when: true, history_or_conversion_meta: true,
      platform_native_documented: true, package_standard_valid: false
    },
    eln_rocrate: {
      id_local: true, id_global_unique: true, id_resolvable: false, id_pid: false,
      meta_structured: true, core_count: 5, has_domain_descriptor: true,
      meta_embeds_id: true, explicit_artifact_links: true, n_linked_files: 1, has_checksums: true, data_ids_resolvable_and_reciprocal: false,
      in_searchable_system: false, publicly_searchable: false, harvestable_metadata: false,
      transferable: true, standard_protocol: false, id_dereferences: false, machine_readable_response: false,
      network_access: false, open_protocol_partial: false, open_protocol_both: false, documented_api: false,
      auth: 'none', versioned_or_separable: true, hosted_offdevice: false, preservation_policy: false,
      format: 'community_valid', has_documented_local_vocab: true,
      internal_id_links: true, external_pid_refs: false, n_attr_classes_structured: 2,
      who_when: true, history_or_conversion_meta: true,
      platform_native_documented: true, package_standard_valid: true
    },
    kadi4mat_api: {
      id_local: true, id_global_unique: true, id_resolvable: true, id_pid: false,
      meta_structured: true, core_count: 7, has_domain_descriptor: true,
      meta_embeds_id: true, explicit_artifact_links: true, n_linked_files: 3, has_checksums: true, data_ids_resolvable_and_reciprocal: false,
      in_searchable_system: true, publicly_searchable: false, harvestable_metadata: false,
      transferable: true, standard_protocol: true, id_dereferences: true, machine_readable_response: true,
      network_access: true, open_protocol_partial: true, open_protocol_both: true, documented_api: true,
      auth: 'token_rbac', versioned_or_separable: true, hosted_offdevice: true, preservation_policy: false,
      format: 'structured', has_documented_local_vocab: false,
      internal_id_links: true, external_pid_refs: true, n_attr_classes_structured: 3,
      who_when: true, history_or_conversion_meta: true,
      platform_native_documented: true, package_standard_valid: false
    },
    elabftw_freetext: {
      id_local: true, id_global_unique: true, id_resolvable: true, id_pid: false,
      meta_structured: true, core_count: 6, has_domain_descriptor: false,
      meta_embeds_id: true, explicit_artifact_links: true, n_linked_files: 0, has_checksums: false, data_ids_resolvable_and_reciprocal: false,
      in_searchable_system: true, publicly_searchable: false, harvestable_metadata: false,
      transferable: true, standard_protocol: true, id_dereferences: true, machine_readable_response: true,
      network_access: true, open_protocol_partial: true, open_protocol_both: true, documented_api: true,
      auth: 'token_rbac', versioned_or_separable: true, hosted_offdevice: true, preservation_policy: false,
      format: 'structured', has_documented_local_vocab: false,
      internal_id_links: true, external_pid_refs: false, n_attr_classes_structured: 2,
      who_when: true, history_or_conversion_meta: true,
      platform_native_documented: true, package_standard_valid: false
    }
  };

  /**
   * Build observable evidence dictionary for a raw ELN / protocol input baseline.
   * @param {string} baselineId
   * @param {any} rawBase
   * @param {boolean} [hasLicense]
   * @param {string} [metadataLicense]
   */
  function buildRawEvidence(baselineId, rawBase, hasLicense, metadataLicense) {
    const rb = (rawBase && typeof rawBase === 'object') ? rawBase : {};
    const bid = String(rb.baselineId || rb.id || baselineId || 'elabftw_freetext');
    const licPresent = Boolean(rb.hasLicense || hasLicense || metadataLicense);
    const licLevel = (licPresent && SPDX_LIKE_RE.test(String(metadataLicense || 'CC-BY-4.0')))
      ? 'spdx'
      : (licPresent ? 'field' : 'none');

    let license = licLevel;
    if (bid === 'protocols_io_public' && !licPresent) license = 'spdx';
    else if (bid === 'eln_rocrate') license = licPresent ? 'field' : 'none';
    else if (bid === 'kadi4mat_api') license = licPresent ? 'spdx' : 'none';

    const preset = RAW_EVIDENCE_PRESETS[bid] || RAW_EVIDENCE_PRESETS.elabftw_freetext;
    return Object.assign({}, SHARED_RAW_FIELDS, preset, { license });
  }

  /**
   * Build observable evidence dictionary for a converted ARC (local vs live DataHUB deployment).
   * @param {any} isaStats
   * @param {any} artifacts
   * @param {'local'|'live'|string} [deployment='local']
   * @param {any} [invenio=null]
   */
  function buildArcEvidence(isaStats, artifacts, deployment, invenio) {
    const isa = isaStats || {};
    const art = (artifacts && typeof artifacts === 'object') ? artifacts : {};
    const isLive = deployment === 'live';
    const invAuto = Number((invenio && invenio.automated_passed) || (isLive ? 7 : 0));

    const title = String(art.investigationTitle || isa.investigation_title || '').trim();
    const desc = String(art.investigationDescription || isa.investigation_description || '').trim();
    const contacts = (Array.isArray(art.contacts) && art.contacts.length > 0)
      ? art.contacts
      : (Array.isArray(isa.contacts) ? isa.contacts : []);

    const hasContactName = contacts.some(c => Boolean(c && c.firstName && c.lastName));
    const validOrcid = contacts.some(c => ORCID_RE.test(String((c && c.orcid) || '')));
    const validEmail = contacts.some(c => EMAIL_RE.test(String((c && c.email) || '')));
    const hasAffil = contacts.some(c => Boolean(String((c && c.affiliation) || '').trim()));
    const metaCount = Number(art.metadataRecordCount || 0);
    const syncCount = Number(art.syncRecordCount || 0);
    const protoCount = Number(isa.protocols || 0);
    const protoFiles = Number(art.protocolFileCount || 0);
    const datasetFiles = Number(art.datasetFileCount || 0);
    const dataFiles = Number(isa.data_file_count || 0);

    const hasDateOrMeta = Boolean(isa.has_date || metaCount > 0 || syncCount > 0);
    const hasKeywords = Boolean(isa.has_assay_types || Number(art.assayCount || 0) > 0);
    const hasIdent = Boolean(isa.investigation_identifier || title);
    const hasRel = Boolean(protoCount > 0 || protoFiles > 0 || isa.has_study_assay_links);

    const coreFlags = [
      Boolean(title), Boolean(desc), hasContactName, validOrcid, validEmail,
      hasAffil, hasDateOrMeta, hasKeywords, hasIdent, hasRel
    ];
    const coreCount = coreFlags.filter(Boolean).length;

    const realSources = Array.isArray(isa.real_ontology_sources)
      ? isa.real_ontology_sources
      : (Array.isArray(isa.domain_ontology_sources) ? isa.domain_ontology_sources : []);
    const hasGraph = Boolean(isa.has_populated_graph);
    const errs = Number(isa.errors || 0);
    const hasFiles = Boolean(dataFiles > 0 || protoCount > 0 || protoFiles > 0 || datasetFiles > 0);

    const attrFlags = [
      Boolean(title && desc),
      Number(isa.samples || 0) > 0,
      Number(isa.characteristic_count || 0) > 0,
      Number(isa.processes || 0) > 0,
      Number(isa.parameter_values || 0) > 0,
      Number(isa.unit_annotations || 0) > 0,
      Number(isa.factor_count || 0) > 0,
      hasFiles
    ];
    const nAttrClasses = attrFlags.filter(Boolean).length;

    const hasDomainDesc = Boolean(
      Number(isa.characteristic_count || 0) > 0 ||
      Number(isa.factor_count || 0) > 0 ||
      realSources.length > 0 ||
      Number(isa.parameter_values || 0) > 0
    );

    const nLinked = Math.max(protoCount, protoFiles) + datasetFiles + dataFiles;
    const hasChecksums = Boolean(syncCount > 0 || metaCount > 0 || isLive);
    const hasSkel = Boolean(art.skeletonPresent || isLive);
    const hasPkg = Boolean(art.hasValidationPkg || isLive);
    const pkgValid = Boolean(errs === 0 && hasSkel && hasPkg);

    const hasLicFile = Boolean(art.hasLicenseFile);
    const metaLic = String(art.metadataLicense || '').trim();
    let licLevel = 'none';
    if (hasLicFile) licLevel = 'open_spdx_consistent';
    else if (metaLic && SPDX_LIKE_RE.test(metaLic)) licLevel = 'spdx';
    else if (metaLic) licLevel = 'field';

    let formatStage = 'structured';
    if (errs === 0 && hasGraph) formatStage = 'populated_semantic_graph';
    else if (errs === 0) formatStage = 'community_valid';

    return {
      id_local: true,
      id_global_unique: true,
      id_resolvable: isLive,
      id_pid: false,
      meta_structured: Boolean(art.hasInvestigation || isLive || (errs === 0 && hasIdent)),
      core_count: coreCount,
      has_populated_graph: hasGraph,
      has_domain_descriptor: hasDomainDesc,
      meta_embeds_id: Boolean(errs === 0 && (art.hasInvestigation || isLive || hasIdent)),
      explicit_artifact_links: Boolean(errs === 0 && (protoCount > 0 || protoFiles > 0)),
      n_linked_files: nLinked,
      has_checksums: hasChecksums,
      data_ids_resolvable_and_reciprocal: Boolean(isLive && hasGraph && isa.has_executes_protocol),
      in_searchable_system: isLive,
      publicly_searchable: isLive,
      harvestable_metadata: isLive,
      external_registry: false,
      transferable: true,
      standard_protocol: isLive,
      id_dereferences: isLive,
      machine_readable_response: isLive,
      network_access: isLive,
      open_protocol_partial: isLive,
      open_protocol_both: isLive,
      documented_api: isLive,
      auth: isLive ? 'open_or_federated' : 'none',
      versioned_or_separable: true,
      hosted_offdevice: isLive,
      preservation_policy: false,
      pid_metadata_deposited: false,
      format: formatStage,
      has_documented_local_vocab: false,
      n_semantic_slots: Number(isa.total_semantic_slots || 0),
      n_grounded_slots: Number(isa.grounded_semantic_slots || 0),
      n_real_onto_sources: realSources.length,
      n_ungrounded_userterm_units: Number(isa.ungrounded_userterm_units || 0),
      n_obsolete_accessions: Number(isa.obsolete_accessions || 0),
      n_orphan_term_sources: Number(isa.orphan_term_sources || 0),
      unqualified_refs: Boolean(protoCount > 0 || protoFiles > 0),
      internal_id_links: Boolean(isa.has_study_assay_links),
      typed_relation_graph: Boolean(isa.has_study_assay_links && hasGraph && isa.has_executes_protocol),
      external_pid_refs: Boolean(validOrcid || realSources.length > 0 || art.hasSourceUrl),
      has_any_experimental_content: Boolean(protoCount > 0 || protoFiles > 0 || hasGraph),
      n_attr_classes_structured: nAttrClasses,
      units_complete: Boolean(isa.units_complete),
      license: licLevel,
      who_when: Boolean(hasContactName || isLive),
      history_or_conversion_meta: Boolean(metaCount > 0 || syncCount > 0 || isLive),
      process_provenance: Boolean(hasGraph && isa.has_executes_protocol),
      full_chain_and_conversion_prov: Boolean(hasGraph && isa.has_process_chain && (metaCount > 0 || syncCount > 0)),
      platform_native_documented: true,
      package_standard_valid: pkgValid,
      domain_checklist_satisfied: Boolean(
        invAuto >= 7 &&
        hasGraph &&
        realSources.length >= 2 &&
        (Number(isa.factor_count || 0) > 0 || Number(isa.characteristic_count || 0) > 0) &&
        Number(isa.ungrounded_userterm_units || 0) === 0
      )
    };
  }

  /**
   * Layer 3 (Before): Score raw ELN / protocol input baseline.
   * @param {any} rawBase
   * @param {boolean} [hasLicense]
   * @param {string} [metadataLicense]
   */
  function scoreRawBaseline(rawBase, hasLicense, metadataLicense) {
    const rb = (rawBase && typeof rawBase === 'object') ? rawBase : RAW_BASELINES.elabftw_freetext;
    const bid = String(rb.baselineId || rb.id || (rb.hasLicense ? 'kadi4mat_api' : 'elabftw_freetext'));
    return scoreFair(buildRawEvidence(bid, rb, hasLicense, metadataLicense));
  }

  /**
   * Layer 3 (After): Score converted ARC across all 15 RDA FAIR indicators.
   * @param {any} isaStats
   * @param {any} [artifacts]
   * @param {boolean} [isLive]
   * @param {any} [invenio]
   */
  function scoreConvertedArc(isaStats, artifacts, isLive, invenio) {
    return scoreFair(buildArcEvidence(isaStats, artifacts, isLive ? 'live' : 'local', invenio));
  }

  function summarizeScores(scoreMap) {
    const total = INDICATORS.reduce((acc, ind) => acc + Number(scoreMap[ind.code] || 0), 0);
    const overallPct = round1((total / INDICATORS.length) * 100);
    const intrinsicTotal = INTRINSIC_INDICATORS.reduce((acc, code) => acc + Number(scoreMap[code] || 0), 0);
    const intrinsicPct = round1((intrinsicTotal / INTRINSIC_INDICATORS.length) * 100);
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
    return { overallPct, intrinsicPct, pillars };
  }

  function buildIndicatorNote(code, afterScore, isa, art, isLive) {
    const live = Boolean(isLive);
    switch (code) {
      case 'F1':
        if (afterScore >= 1.0) return 'Repository-minted persistent identifier (DOI) resolves externally.';
        return live
          ? 'Live DataHUB HTTPS URL + ARC identifiers active (0.75); mint a DOI on Invenio release for 1.00.'
          : 'Deterministic local ARC/assay IDs (0.50); push to DataHUB (0.75) & mint a DOI (1.00) for full persistence.';
      case 'F2':
        return afterScore >= 1.0
          ? 'Investigation metadata, contact ORCID/affiliation, and domain descriptors in populated ISA graph.'
          : `Populate Investigation core fields, contact ORCID/affiliation, and domain descriptors (score ${afterScore.toFixed(2)}).`;
      case 'F3':
        return afterScore >= 1.0
          ? `${isa.protocols || 0} protocol reference(s) and checksums with resolvable live DataHUB links.`
          : `${isa.protocols || 0} protocol reference(s) & ${art.datasetFileCount || 0} dataset file(s) linked locally; push to DataHUB for 1.00.`;
      case 'F4':
        return live
          ? 'Hosted on DataHUB GitLab & indexed for ARC search (0.75); harvest via DataCite/Invenio for 1.00.'
          : 'Local workspace only (0.00): push to DataHUB/PLANTdataHUB to become searchable & indexable.';
      case 'A1':
        return live
          ? 'ARC files & ISA metadata are dereferenceable over standard HTTPS / GitLab API.'
          : 'Local Git filesystem only (0.25): push to DataHUB/GitLab for network-resolvable HTTPS access (1.00).';
      case 'A1.1':
        return live
          ? 'Open, free Git + HTTPS + XLSX/ISA-JSON protocols with documented DataHUB API.'
          : 'Local repo only (0.00 network access): push to DataHUB over open HTTPS/Git to reach 1.00.';
      case 'A1.2':
        return live
          ? 'DataHUB/GitLab provides federated OAuth/token RBAC authentication.'
          : 'Local filesystem carries no network authentication (0.00); push to DataHUB for token/OAuth RBAC (1.00).';
      case 'A2':
        return live
          ? 'Metadata stays self-contained off-device on DataHUB (0.50); deposit PID metadata for preservation policy (0.75–1.00).'
          : 'Self-contained locally (0.25); push off-device to DataHUB (0.50) and mint PID for long-term preservation.';
      case 'I1':
        return afterScore >= 1.0
          ? 'Valid ISA-JSON with populated sample/process knowledge graph (1.00).'
          : (afterScore >= 0.75
            ? 'Valid ISA-Tab/ISA-JSON schema (0.75); run LLM structuring to populate sample/process graph (1.00).'
            : 'Resolve ISA-JSON structural issues to reach valid community representation.');
      case 'I2': {
        const slots = Number(isa.total_semantic_slots || 0);
        const grounded = Number(isa.grounded_semantic_slots || 0);
        const pct = slots > 0 ? Math.round((grounded / slots) * 100) : 0;
        const hygiene = [];
        if (isa.obsolete_accessions > 0) hygiene.push(`${isa.obsolete_accessions} obsolete`);
        if (isa.orphan_term_sources > 0) hygiene.push(`${isa.orphan_term_sources} orphan source`);
        if (isa.ungrounded_userterm_units > 0) hygiene.push(`${isa.ungrounded_userterm_units} #UserTerm unit(s)`);
        const suffix = hygiene.length ? ` (Hygiene: ${hygiene.join(', ')})` : '';
        if (slots === 0) return '0 semantic slots extracted (0.00); run LLM structuring to ground parameters & units.';
        return `${grounded}/${slots} semantic slots (${pct}%) grounded across ${(isa.real_ontology_sources || []).length} domain ontology(ies)${suffix}.`;
      }
      case 'I3':
        if (afterScore >= 1.0) {
          return `${isa.processes || 0} process(es) linked via typed executesProtocol relations + external PID/ontology refs.`;
        }
        return afterScore >= 0.5
          ? 'Study-to-assay links present (0.50); enable LLM structuring for typed protocol process chains.'
          : 'Link assays to studies and protocol executions in ISA tables.';
      case 'R1':
        return afterScore >= 1.0
          ? `${isa.samples || 0} sample(s), ${isa.parameter_values || 0} param(s), ${isa.grounded_unit_annotations || 0} grounded unit(s) (units complete).`
          : `Attribute coverage score ${afterScore.toFixed(2)}: ${isa.samples || 0} sample(s), ${isa.parameter_values || 0} param(s), units_complete=${Boolean(isa.units_complete)}.`;
      case 'R1.1':
        if (afterScore >= 1.0) return 'Root LICENSE file detected in ARC repository (1.00).';
        if (afterScore >= 0.75) return `SPDX license metadata (${art.metadataLicense}) preserved (0.75); add a root LICENSE file for 1.00.`;
        if (afterScore >= 0.5) return `Source license metadata (${art.metadataLicense}) recorded (0.50); use SPDX & add root LICENSE file.`;
        return 'No license found (0.00): add a root LICENSE file (e.g. CC-BY-4.0) before PLANTdataHUB/Invenio release.';
      case 'R1.2':
        return afterScore >= 1.0
          ? 'Full process chain (previousProcess/nextProcess) + conversion/sync provenance preserved (1.00).'
          : `Provenance score ${afterScore.toFixed(2)}: include conversion/sync records and process chains for 1.00.`;
      case 'R1.3':
        return afterScore >= 1.0
          ? 'Valid DataPLANT ARC 2.0 package satisfying full invenio + ontology domain checklist (1.00).'
          : `Community standards score ${afterScore.toFixed(2)}: pass 7/7 Invenio checks, >=2 domain ontologies & 0 #UserTerm units for 1.00.`;
      default:
        return '';
    }
  }

  /**
   * Run full 3-layer FAIR evaluation and compute Before (Raw) -> After (Converted ARC) improvement.
   * @param {any} [opts]
   */
  function evaluateArcFair(opts) {
    const o = (opts && typeof opts === 'object') ? opts : {};
    const arcName = String(o.arcName || 'ARC').trim() || 'ARC';
    const isLive = Boolean(o.isLive);
    const parsedIsa = parseIsaJsonInput(o.isaJson);
    const isaStats = inspectIsaJson(parsedIsa);
    const hasExplicitArtifactsOrFs = Boolean((o.artifacts && typeof o.artifacts === 'object') || (o.fsImpl && o.repoRoot));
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

    const rawScores = scoreRawBaseline(
      baselineSpec,
      Boolean(artifacts.metadataLicense),
      String(artifacts.metadataLicense || '')
    );
    const beforeSummary = summarizeScores(rawScores);

    // Pre-clone / empty-workspace guard: never fabricate an ARC score when no ARC exists yet.
    if (!isLive && !parsedIsa && !hasArcArtifacts) {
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
        deployment: 'local',
        conversionMode: 'none',
        baseline: {
          id: baselineId,
          label: baselineSpec.label || baselineId
        },
        before: {
          overallPct: beforeSummary.overallPct,
          intrinsicPct: beforeSummary.intrinsicPct,
          scores: rawScores
        },
        after: {
          overallPct: 0,
          intrinsicPct: 0,
          scores: zeroScores
        },
        afterLive: {
          overallPct: 0,
          intrinsicPct: 0,
          scores: zeroScores
        },
        improvement: {
          overallDeltaPct: 0,
          intrinsicDeltaPct: 0,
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

    const invenioForScoring = hasExplicitArtifactsOrFs ? invenio : null;
    const arcScores = scoreConvertedArc(isaStats, artifacts, isLive, invenioForScoring);
    const arcLiveScores = isLive
      ? arcScores
      : scoreConvertedArc(isaStats, artifacts, true, invenioForScoring);
    const afterSummary = summarizeScores(arcScores);
    const afterLiveSummary = summarizeScores(arcLiveScores);
    const overallDeltaPct = round1(afterSummary.overallPct - beforeSummary.overallPct);
    const intrinsicDeltaPct = round1(afterSummary.intrinsicPct - beforeSummary.intrinsicPct);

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
        delta: round2(after - before),
        note: buildIndicatorNote(ind.code, after, isaStats, artifacts, isLive)
      };
    });

    const conversionMode = (isaStats.processes > 0 || isaStats.parameter_values > 0 || artifacts.llmUsedAny)
      ? 'llm_assisted'
      : 'deterministic';

    return {
      ok: true,
      evaluatedAt: new Date().toISOString(),
      arcName,
      deployment: isLive ? 'live' : 'local',
      conversionMode,
      baseline: {
        id: baselineId,
        label: baselineSpec.label || baselineId
      },
      before: {
        overallPct: beforeSummary.overallPct,
        intrinsicPct: beforeSummary.intrinsicPct,
        scores: rawScores
      },
      after: {
        overallPct: afterSummary.overallPct,
        intrinsicPct: afterSummary.intrinsicPct,
        scores: arcScores
      },
      afterLive: {
        overallPct: afterLiveSummary.overallPct,
        intrinsicPct: afterLiveSummary.intrinsicPct,
        scores: arcLiveScores
      },
      improvement: {
        overallDeltaPct,
        intrinsicDeltaPct,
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
    INTRINSIC_INDICATORS,
    DEPLOYMENT_INDICATORS,
    PILLARS,
    RAW_BASELINES,
    BENCHMARK_20_ARC,
    inspectIsaJson,
    inspectArcArtifacts,
    checkInvenioReadiness,
    inferRawBaselineId,
    scoreFair,
    buildRawEvidence,
    buildArcEvidence,
    scoreRawBaseline,
    scoreConvertedArc,
    summarizeScores,
    evaluateArcFair
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcFairEval = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
