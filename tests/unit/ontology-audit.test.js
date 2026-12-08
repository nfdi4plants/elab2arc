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

  // Obsolete / hallucinated accessions that must never reappear
  for (const bad of ['OBI_0000856', 'OBI_0000094', 'UO_0000280', 'UO_0000062', 'EFO_0000716', 'EFO_0000683']) {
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
