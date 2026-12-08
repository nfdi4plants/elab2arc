'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

function loadModuleIntoWindow(relPath) {
  const win = { console: { log() {}, warn() {}, error() {}, info() {} } };
  const ctx = vm.createContext({ window: win, globalThis: win, console: win.console, URL, URLSearchParams, Set, Map, RegExp, Object, Array, String, Number, Boolean, Math, JSON });
  const src = fs.readFileSync(path.join(APP_JS, relPath), 'utf8');
  vm.runInContext(src, ctx, { filename: relPath });
  return win;
}

test('isa-enrichment uses OLS4-verified accessions and contains no hallucinated/obsolete IDs', () => {
  const src = fs.readFileSync(path.join(APP_JS, 'modules', 'isa-enrichment-20260504.js'), 'utf8');

  // Obsolete / wrong-concept accessions that must never reappear (note: UO_0000062 is valid for molar 'M', tested below against OD=UO_0000269)
  for (const bad of ['OBI_0000856', 'OBI_0000094', 'UO_0000280', 'EFO_0000716', 'EFO_0000683']) {
    assert.ok(!src.includes(bad), `isa-enrichment must not contain broken/obsolete accession ${bad}`);
  }

  const win = loadModuleIntoWindow(path.join('modules', 'isa-enrichment-20260504.js'));
  const enrich = win.Elab2ArcEnrich;
  assert.ok(enrich && typeof enrich.enrichIsaJson === 'function', 'Elab2ArcEnrich.enrichIsaJson should be exported');

  // Verify direct inference helpers
  assert.equal(enrich.inferProtocolType('DNA extraction').termAccession, 'http://purl.obolibrary.org/obo/OBI_0666667');
  assert.equal(enrich.inferProtocolType('Computational alignment').termAccession, 'http://purl.obolibrary.org/obo/OBI_0200000');
  assert.equal(enrich.inferProtocolType('Generic step').termSource, 'COB');
  assert.equal(enrich.inferProtocolType('Generic step').termAccession, 'http://purl.obolibrary.org/obo/COB_0000110');

  const rpmUnit = enrich.extractUnitFromName('shaking speed (rpm)');
  assert.equal(rpmUnit.termSource, 'NCIT');
  assert.equal(rpmUnit.termAccession, 'http://purl.obolibrary.org/obo/NCIT_C70469');

  const odUnit = enrich.extractUnitFromName('OD600');
  assert.equal(odUnit.termSource, 'UO');
  assert.equal(odUnit.termAccession, 'http://purl.obolibrary.org/obo/UO_0000269');

  assert.equal(enrich.inferParameterValueType('shaking speed').unit.termAccession, 'http://purl.obolibrary.org/obo/NCIT_C70469');
  assert.equal(enrich.inferParameterValueType('optical density').unit.termAccession, 'http://purl.obolibrary.org/obo/UO_0000269');

  assert.equal(enrich.inferFactorFromProcess('Temperature shift')[0].factorType.termAccession, 'http://www.ebi.ac.uk/efo/EFO_0001702');
  assert.equal(enrich.inferFactorFromProcess('Growth cultivation')[0].factorType.termAccession, 'http://www.ebi.ac.uk/efo/EFO_0000523');

  // Verify full enrichIsaJson declares COB and NCIT when used
  const inv = {
    identifier: 'INV_AUDIT',
    title: 'Ontology Audit',
    ontologySourceReferences: [],
    studies: [{
      identifier: 'STUDY_1',
      title: 'Study 1',
      materials: { sources: [{ '@id': '#Source/S1', name: 'S1' }], samples: [{ '@id': '#Sample/S1', name: 'S1' }] },
      protocols: [
        { '@id': '#Protocol/Other', name: 'Generic step', parameters: [{ '@id': '#Param/Speed', parameterName: { annotationValue: 'shaking speed (rpm)' } }] }
      ],
      processSequence: [
        { '@id': '#Process/Run', name: 'Generic run', executesProtocol: { '@id': '#Protocol/Other' }, inputs: [{ '@id': '#Source/S1' }], outputs: [{ '@id': '#Sample/S1' }], parameterValues: [{ category: { '@id': '#Param/Speed' }, value: 200, unit: enrich.extractUnitFromName('rpm') }] }
      ],
      assays: []
    }]
  };

  const enriched = enrich.enrichIsaJson(inv);
  const ontNames = new Set((enriched.ontologySourceReferences || []).map(o => o.name));
  assert.ok(ontNames.has('COB'), 'COB should be declared in ontologySourceReferences');
  assert.ok(ontNames.has('NCIT'), 'NCIT should be declared in ontologySourceReferences');
});

test('resolveUnitOntology distinguishes case-sensitive SI molarity vs SI length units', () => {
  const win = loadModuleIntoWindow(path.join('modules', 'isa-generation-20260422-1145.js'));
  const resolve = win.Elab2ArcISA.resolveUnitOntology;

  // Molarity (uppercase M)
  assert.equal(resolve('M').termAccession, 'http://purl.obolibrary.org/obo/UO_0000062');
  assert.equal(resolve('mM').termAccession, 'http://purl.obolibrary.org/obo/UO_0000063');
  assert.equal(resolve('µM').termAccession, 'http://purl.obolibrary.org/obo/UO_0000064');
  assert.equal(resolve('uM').termAccession, 'http://purl.obolibrary.org/obo/UO_0000064');
  assert.equal(resolve('nM').termAccession, 'http://purl.obolibrary.org/obo/UO_0000065');
  assert.equal(resolve('pM').termAccession, 'http://purl.obolibrary.org/obo/UO_0000066');

  // Length (lowercase m)
  assert.equal(resolve('m').termAccession, 'http://purl.obolibrary.org/obo/UO_0000008');
  assert.equal(resolve('cm').termAccession, 'http://purl.obolibrary.org/obo/UO_0000015');
  assert.equal(resolve('mm').termAccession, 'http://purl.obolibrary.org/obo/UO_0000016');
  assert.equal(resolve('µm').termAccession, 'http://purl.obolibrary.org/obo/UO_0000017');
  assert.equal(resolve('um').termAccession, 'http://purl.obolibrary.org/obo/UO_0000017');
  assert.equal(resolve('nm').termAccession, 'http://purl.obolibrary.org/obo/UO_0000018');
  assert.equal(resolve('pm').termAccession, 'http://purl.obolibrary.org/obo/UO_0000020');
});

test('ols4Search derives canonical defining ontology from obo_id when OLS4 returns an importing ontology', async () => {
  const win = loadModuleIntoWindow(path.join('modules', 'arc-agent-20261202.js'));
  const agent = win.Elab2ArcAgent;
  agent.clearOlsCache();

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      response: {
        docs: [
          {
            label: 'RNA sequencing',
            obo_id: 'OBI:0001177',
            short_form: 'OBI_0001177',
            iri: 'http://purl.obolibrary.org/obo/OBI_0001177',
            ontology_prefix: 'BCGO',
            ontology_name: 'bcgo',
            is_obsolete: false,
            description: ['An assay that sequences RNA.']
          }
        ]
      }
    })
  });

  const res = await agent.ols4Search({ query: 'RNA sequencing', fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.terms.length, 1);
  assert.equal(res.terms[0].obo_id, 'OBI:0001177');
  assert.equal(res.terms[0].ontology, 'OBI');
});

test('Plan B: verifyAndGroundDraftOntologies strips hallucinated/obsolete/date/category-on-value IDs while preserving valid chemicals, headers, and network-outage accessions', async () => {
  const win = loadModuleIntoWindow(path.join('modules', 'arc-agent-20261202.js'));
  const agent = win.Elab2ArcAgent;
  agent.clearOlsCache();

  // Abbreviation & synonym matching checks
  assert.equal(agent.doesTermMatchText('E. coli', 'Escherichia coli', []), true);
  assert.equal(agent.doesTermMatchText('MG1655', 'Escherichia coli str. K-12 substr. MG1655', []), true);
  assert.equal(agent.doesTermMatchText('glucose', 'D-glucose', []), true);
  assert.equal(agent.doesTermMatchText('LB', 'lysogeny broth', []), true);
  assert.equal(agent.doesTermMatchText('Escherichia coli', 'Balssiathelphusa', []), false);
  assert.equal(agent.doesTermMatchText('daunorubicin', 'Epanolol', []), false);

  const olsById = {
    'NCBITaxon:545726': { obo_id: 'NCBITaxon:545726', ontology_name: 'ncbitaxon', label: 'Balssiathelphusa', is_obsolete: false, synonyms: [] },
    'CHEBI:41977': { obo_id: 'CHEBI:41977', ontology_name: 'chebi', label: 'daunorubicin', is_obsolete: false, synonyms: [] },
    'CHEBI:16716': { obo_id: 'CHEBI:16716', ontology_name: 'chebi', label: '2-mercaptoethanol', is_obsolete: false, synonyms: ['beta-mercaptoethanol'] },
    'EFO:0000408': { obo_id: 'EFO:0000408', ontology_name: 'efo', label: 'obsolete_disease', is_obsolete: true, synonyms: [] },
    'NCIT:C81286': { obo_id: 'NCIT:C81286', ontology_name: 'ncit', label: 'Collection Date', is_obsolete: false, synonyms: [] }
  };

  const mockFetch = async (urlStr) => {
    if (urlStr.includes('/ols4/api/terms')) {
      const u = new URL(urlStr);
      const id = u.searchParams.get('obo_id');
      if (id === 'CHEBI:99999') {
        throw new Error('simulated network timeout');
      }
      const rec = olsById[id];
      return {
        ok: true,
        status: 200,
        json: async () => ({ _embedded: { terms: rec ? [rec] : [] } })
      };
    }
    if (urlStr.includes('getTermSuggestions')) {
      // Return verified Escherichia coli for replacement lookup
      return {
        ok: true,
        status: 200,
        json: async () => ([
          { Accession: 'NCBITaxon:562', FK_Ontology: 'NCBITAXON', Name: 'Escherichia coli', IsObsolete: false, Description: '' }
        ])
      };
    }
    return { ok: true, status: 200, json: async () => ({ response: { docs: [] } }) };
  };

  const draft = {
    samples: [{
      name: 'S1',
      characteristics: [
        // Hallucinated freshwater crab on E. coli -> must be stripped & replaced with NCBITaxon:562
        { category: 'Organism', value: 'Escherichia coli', termSource: 'NCBITaxon', termAccession: 'NCBITaxon:545726' },
        // Category ID leaked onto literal date -> strip value accession, KEEP headerTermAccession!
        { category: 'Collection Date', value: '2025-07-17', headerTermSource: 'NCIT', headerTermAccession: 'NCIT:C81286', termSource: 'NCIT', termAccession: 'NCIT:C81286' },
        // Numeric-prefixed valid chemical -> MUST NOT be stripped!
        { category: 'Reagent', value: '2-mercaptoethanol', termSource: 'CHEBI', termAccession: 'CHEBI:16716' },
        // Mixed-case prefix -> normalized to CHEBI:41977 & kept
        { category: 'Treatment', value: 'daunorubicin', termSource: 'ChEBI', termAccession: 'ChEBI:41977' },
        // Bare whole number -> stripped
        { category: 'Replicate', value: '3', termSource: 'UO', termAccession: 'UO:0000230' },
        // Obsolete term -> stripped
        { category: 'Condition', value: 'untreated control', termSource: 'EFO', termAccession: 'EFO:0000408' },
        // Network timeout -> KEEP accession and mark _ontologyUnverified = true
        { category: 'Buffer', value: 'HEPES', termSource: 'CHEBI', termAccession: 'CHEBI:99999' }
      ]
    }],
    protocols: []
  };

  const stats = await agent.verifyAndGroundDraftOntologies(draft, mockFetch);
  const chars = draft.samples[0].characteristics;
  assert.equal(chars[0].termAccession, 'NCBITaxon:562', 'hallucinated crab ID replaced with verified E. coli');
  assert.equal(chars[1].termAccession, '', 'date value accession stripped');
  assert.equal(chars[1].headerTermAccession, 'NCIT:C81286', 'headerTermAccession for Collection Date preserved');
  assert.equal(chars[2].termAccession, 'CHEBI:16716', '2-mercaptoethanol (numeric prefix) preserved');
  assert.equal(chars[3].termSource, 'CHEBI');
  assert.equal(chars[3].termAccession, 'CHEBI:41977', 'ChEBI mixed case normalized to CHEBI');
  assert.equal(chars[4].termAccession, '', 'bare whole-string number accession stripped');
  assert.equal(chars[5].termAccession, '', 'obsolete EFO:0000408 stripped');
  assert.equal(chars[6].termAccession, 'CHEBI:99999', 'network outage preserves accession');
  assert.equal(chars[6]._ontologyUnverified, true, 'network outage marks _ontologyUnverified');
  assert.ok(stats.stripped >= 4 && stats.verified >= 2 && stats.unverifiedNetwork === 1);
});

test('Plan B: isa-generation sanitizeValueOntologyAnnotation preserves valid numeric-prefix chemicals and strips date/number/category leaks', () => {
  const win = loadModuleIntoWindow(path.join('modules', 'isa-generation-20260422-1145.js'));
  const sanitize = win.Elab2ArcISA.sanitizeValueOntologyAnnotation;
  assert.deepEqual({ ...sanitize('2025-07-17', 'NCIT', 'NCIT:C81286') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('Lab A', 'NCIT', 'NCIT:C25341') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('42.5', 'UO', 'UO:0000230') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('2-mercaptoethanol', 'ChEBI', 'ChEBI:16716') }, { termSource: 'CHEBI', termAccession: 'CHEBI:16716' });
  assert.deepEqual({ ...sanitize('16S rRNA', 'SO', 'SO:0001000') }, { termSource: 'SO', termAccession: 'SO:0001000' });
});

test('Opus H1/H2/M1: strict chemical/stereo matching rejects wrong IDs, blocks pasted query-mismatched IDs, and skips fuzzy SwateDB hits for exact OLS4 match', async () => {
  const win = loadModuleIntoWindow(path.join('modules', 'arc-agent-20261202.js'));
  const agent = win.Elab2ArcAgent;
  agent.clearOlsCache();

  // H1 negative cases
  assert.equal(agent.doesTermMatchText('glucose-6-phosphate', 'glucose', []), false);
  assert.equal(agent.doesTermMatchText('sodium phosphate', 'sodium chloride', []), false);
  assert.equal(agent.doesTermMatchText('glucose', 'glucose oxidase', []), false);
  assert.equal(agent.doesTermMatchText('L-glucose', 'D-glucose', ['glucose']), false);

  // H1 positive cases
  assert.equal(agent.doesTermMatchText('E. coli', 'Escherichia coli', []), true);
  assert.equal(agent.doesTermMatchText('Escherichia coli K-12', 'Escherichia coli', []), true);
  assert.equal(agent.doesTermMatchText('glucose', 'D-glucose', ['glucose']), true);
  assert.equal(agent.doesTermMatchText('2-mercaptoethanol', '2-mercaptoethanol', []), true);

  // H2: sessionVerifiedMap has CHEBI:17234 (glucose) -> pasted onto "sucrose" must be stripped (NOT matched via query)
  const sessionMap = new Map([
    ['CHEBI:17234', { label: 'glucose', synonyms: ['D-glucose'] }]
  ]);
  const draft = {
    samples: [{
      name: 'S1',
      characteristics: [
        { category: 'Carbon Source', value: 'sucrose', termSource: 'CHEBI', termAccession: 'CHEBI:17234' }
      ]
    }],
    protocols: []
  };
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('SwateDB') || u.includes('searchTerm')) {
      // M1 + M2: SwateDB returns a fuzzy non-exact hit first, then no exact hit
      return {
        ok: true,
        status: 200,
        json: async () => ([
          { Accession: 'CHEBI:99901', FK_Ontology: 'CHEBI', Name: 'sucrose-6-phosphate', IsObsolete: false }
        ])
      };
    }
    if (u.includes('/ols4/api/search')) {
      // M1 + M2: OLS4 returns a fuzzy hit first and the exact hit second
      return {
        ok: true,
        status: 200,
        json: async () => ({
          response: {
            docs: [
              { obo_id: 'CHEBI:99901', ontology_name: 'chebi', label: 'sucrose-6-phosphate', is_obsolete: false },
              { obo_id: 'CHEBI:17992', ontology_name: 'chebi', label: 'sucrose', is_obsolete: false }
            ]
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const stats = await agent.verifyAndGroundDraftOntologies(draft, mockFetch, sessionMap);
  assert.equal(draft.samples[0].characteristics[0].termAccession, 'CHEBI:17992', 'stripped pasted glucose ID and fell back from fuzzy SwateDB to exact OLS4 hit');
  assert.ok(stats.stripped >= 1 && stats.grounded >= 1);
});

test('Addendum 1.1-3.3: orphan termSource cleanup, lab/plasmid/range skip-list, bioregistry->OBO IRI, #UserTerm unit hydration, and FAIR hygiene reporting', async () => {
  const isaWin = loadModuleIntoWindow(path.join('modules', 'isa-generation-20260422-1145.js'));
  const sanitize = isaWin.Elab2ArcISA.sanitizeValueOntologyAnnotation;
  // 1.1: Orphan termSource cleared when termAccession is empty
  assert.deepEqual({ ...sanitize('K-12', 'NCBI', '') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('UMa133', 'NCBITaxon', '') }, { termSource: '', termAccession: '' });
  // 1.2: Lab/plasmid/tube/range codes stripped + expanded category-on-value accessions blocked
  assert.deepEqual({ ...sanitize('pUX782', 'CHEBI', 'CHEBI:12345') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('EXP001_BAS33', 'NCBITaxon', 'NCBITaxon:999') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('Tube_3', 'NCIT', 'NCIT:C123') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('10-20', 'UO', 'UO:0000101') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('my_id', 'NCIT', 'NCIT:C25364') }, { termSource: '', termAccession: '' });
  assert.deepEqual({ ...sanitize('some_val', 'IAO', 'IAO:0000109') }, { termSource: '', termAccession: '' });
  // 1.4: bioregistry.io canonicalized to official OBO IRI, NCBI alias -> NCBITaxon
  assert.deepEqual(
    { ...sanitize('glucose', 'ChEBI', 'https://bioregistry.io/CHEBI:28971') },
    { termSource: 'CHEBI', termAccession: 'http://purl.obolibrary.org/obo/CHEBI_28971' }
  );
  assert.deepEqual(
    { ...sanitize('Escherichia coli', 'NCBI', 'NCBI:562') },
    { termSource: 'NCBITaxon', termAccession: 'NCBITaxon:562' }
  );

  // 1.3: P. putida / C. glutamicum abbreviations in arc-agent
  const agentWin = loadModuleIntoWindow(path.join('modules', 'arc-agent-20261202.js'));
  assert.equal(agentWin.Elab2ArcAgent.doesTermMatchText('P. putida', 'Pseudomonas putida', []), true);
  assert.equal(agentWin.Elab2ArcAgent.doesTermMatchText('C. glutamicum', 'Corynebacterium glutamicum', []), true);

  // 1.1 + 1.4 + 2.2 + 2.3: isa-enrichment canonicalizes bioregistry, clears orphan termSource, backfills CHEBI file URL, hydrates #UserTerm_* units, infers genome/RNA-seq
  const enrichWin = loadModuleIntoWindow(path.join('modules', 'isa-enrichment-20260504.js'));
  const isaDoc = {
    identifier: 'INV1',
    title: 'Test',
    ontologySourceReferences: [{ name: 'CHEBI', file: '', version: '', description: '' }],
    studies: [{
      identifier: 'S1',
      materials: {
        sources: [],
        samples: [{
          '@id': '#Sample/1',
          name: 'S1',
          characteristics: [
            { category: { '@id': '#Char/1' }, value: { annotationValue: 'UMa133', termSource: 'NCBITaxon', termAccession: '' } },
            { category: { '@id': '#Char/2' }, value: { annotationValue: 'glucose', termSource: 'ChEBI', termAccession: 'https://bioregistry.io/CHEBI:28971' } }
          ]
        }],
        otherMaterials: []
      },
      protocols: [{ '@id': '#Proto/1', name: 'RNA-seq sequencing run', parameters: [{ '@id': '#Param/Vol', parameterName: { annotationValue: 'Volume' } }] }],
      assays: [{
        filename: 'a_test.txt',
        materials: { sources: [], samples: [], otherMaterials: [] },
        processSequence: [{
          '@id': '#Proc/1',
          name: 'RNA-seq sequencing run',
          executesProtocol: { '@id': '#Proto/1' },
          inputs: [{ '@id': '#Sample/1' }],
          outputs: [{ '@id': '#Sample/1' }],
          parameterValues: [
            { category: { '@id': '#Param/Vol' }, value: 10, unit: { '@id': '#UserTerm_µl' } },
            { category: { '@id': '#Param/Vol' }, value: 5, unit: { '@id': '#UserTerm_mM' } }
          ]
        }]
      }]
    }]
  };
  const enriched = enrichWin.Elab2ArcEnrich.enrichIsaJson(isaDoc);
  const sChars = enriched.studies[0].materials.samples[0].characteristics;
  assert.equal(sChars[0].value.termSource, '', 'orphan termSource cleared in isa-enrichment');
  assert.equal(sChars[1].value.termAccession, 'http://purl.obolibrary.org/obo/CHEBI_28971', 'bioregistry IRI canonicalized to OBO');
  assert.equal(sChars[1].value.termSource, 'CHEBI');
  const chebiRef = enriched.ontologySourceReferences.find(r => r.name === 'CHEBI');
  assert.ok(chebiRef && chebiRef.file === 'http://purl.obolibrary.org/obo/chebi.owl', 'CHEBI ontologySourceReference file URL populated');
  const pvs = enriched.studies[0].assays[0].processSequence[0].parameterValues;
  assert.equal(pvs[0].unit.termAccession, 'http://purl.obolibrary.org/obo/UO_0000101', '#UserTerm_µl hydrated to UO_0000101');
  assert.equal(pvs[1].unit.termAccession, 'http://purl.obolibrary.org/obo/UO_0000063', '#UserTerm_mM hydrated to UO_0000063');
  assert.equal(enriched.studies[0].assays[0].measurementType.annotationValue, 'transcription profiling', 'RNA-seq assay inferred as transcription profiling');

  // 3.3: fair-evaluator reports ontology hygiene cleanly
  const fairWin = loadModuleIntoWindow(path.join('modules', 'fair-evaluator.js'));
  const cleanStats = fairWin.Elab2ArcFairEval.inspectIsaJson(enriched);
  assert.equal(cleanStats.ontology_hygiene.clean, true);
  assert.equal(cleanStats.obsolete_accessions, 0);
  assert.equal(cleanStats.orphan_term_sources, 0);
  assert.equal(cleanStats.ungrounded_userterm_units, 0);

  const dirtyStats = fairWin.Elab2ArcFairEval.inspectIsaJson({
    identifier: 'INV2',
    studies: [{
      assays: [{
        processSequence: [{
          parameterValues: [{ value: 10, unit: { '@id': '#UserTerm_weird' } }]
        }]
      }],
      protocols: [{ protocolType: { annotationValue: 'material processing', termSource: 'OBI', termAccession: 'http://purl.obolibrary.org/obo/OBI_0000094' } }],
      materials: { samples: [{ characteristics: [{ value: { annotationValue: 'X', termSource: 'NCBI', termAccession: '' } }] }] }
    }]
  });
  assert.equal(dirtyStats.ontology_hygiene.clean, false);
  assert.equal(dirtyStats.obsolete_accessions, 1);
  assert.equal(dirtyStats.orphan_term_sources, 1);
  assert.equal(dirtyStats.ungrounded_userterm_units, 1);
});
