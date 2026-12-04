// Unit tests for js/modules/selection-store.js (all 6 selection-sync bugs)
// and js/modules/elabftw-client.js (DOM-free eLabFTW REST client).
const assert = require('assert');
const { JSDOM } = require('jsdom');

const _selReq = require('../../js/modules/selection-store.js');
const SelectionMod = _selReq && _selReq.createSelectionStore ? _selReq : globalThis.Elab2ArcSelection;
const _cliReq = require('../../js/modules/elabftw-client.js');
const ElabClientMod = _cliReq && _cliReq.createElabClient ? _cliReq : globalThis.Elab2ArcElabClient;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function makeDom() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <textarea id="elabExperimentid"></textarea>
    <textarea id="elabResourceid"></textarea>
    <div id="elabExpInfo"></div>
    <div id="elabResInfo"></div>
    <table><tbody id="elabTable"></tbody></table>
    <ul id="relatedItems">
      <li><input type="checkbox" name="multiElabCheckbox" id="multiCheckRes4" data-id="4" data-type1="Resource"></li>
    </ul>
    <ul id="relatedExps">
      <li><input type="checkbox" name="multiElabCheckbox" id="multiCheckExp4" data-id="4" data-type1="Experiment"></li>
    </ul>
  </body></html>`, { url: 'http://localhost/' });
  return dom.window;
}

function makeRowHtml(type, id, title = 'Title') {
  const short = type === 'Resource' ? 'Res' : 'Exp';
  return `<tr><td>${type}</td><td>${id}</td><td>${title}</td><td><input type="checkbox" id="check${short}${id}" data-type="${type}" data-id="${id}"></td></tr>`;
}

test('Bug #1 & #6: applyTableRows preserves checked state on update/append and deduplicates rows', () => {
  const w = makeDom();
  const store = SelectionMod.createSelectionStore({ document: w.document, storage: w.localStorage });
  const tbody = w.document.getElementById('elabTable');

  store.set({ elabExperimentid: [70, 43], elabResourceid: [4] });
  store.applyTableRows(tbody, makeRowHtml('Experiment', 70) + makeRowHtml('Experiment', 43) + makeRowHtml('Experiment', 42), 'update');

  // Selected rows are checked immediately after "update"
  assert.strictEqual(w.document.getElementById('checkExp70').checked, true);
  assert.strictEqual(w.document.getElementById('checkExp43').checked, true);
  assert.strictEqual(w.document.getElementById('checkExp42').checked, false);

  // Appending a duplicate row (70) + a new row (44) must NOT wipe existing checked boxes or duplicate #checkExp70
  const inserted = store.applyTableRows(tbody, makeRowHtml('Experiment', 70) + makeRowHtml('Experiment', 44), 'append');
  assert.strictEqual(inserted, 1);
  assert.strictEqual(w.document.querySelectorAll('#elabTable input[data-type="Experiment"][data-id="70"]').length, 1);
  assert.strictEqual(w.document.getElementById('checkExp70').checked, true);
  assert.strictEqual(w.document.getElementById('checkExp43').checked, true);
  assert.strictEqual(w.document.getElementById('checkExp44').checked, false);
});

test('Bug #3 & #5: set() syncs both #elabTable and Linked-Items modal checkboxes without Exp/Res ID collision', () => {
  const w = makeDom();
  const store = SelectionMod.createSelectionStore({ document: w.document, storage: w.localStorage });
  const tbody = w.document.getElementById('elabTable');
  store.applyTableRows(tbody, makeRowHtml('Experiment', 4) + makeRowHtml('Resource', 4), 'update');

  // Select Experiment 4 ONLY (not Resource 4)
  store.set({ elabExperimentid: [4], elabResourceid: [] });
  assert.strictEqual(w.document.getElementById('checkExp4').checked, true);
  assert.strictEqual(w.document.getElementById('checkRes4').checked, false);
  assert.strictEqual(w.document.getElementById('multiCheckExp4').checked, true);
  assert.strictEqual(w.document.getElementById('multiCheckRes4').checked, false);

  // Now select Resource 4 ONLY (simulating selectEntriesNeedingSync)
  store.set({ elabExperimentid: [], elabResourceid: [4] });
  assert.strictEqual(w.document.getElementById('checkExp4').checked, false);
  assert.strictEqual(w.document.getElementById('checkRes4').checked, true);
  assert.strictEqual(w.document.getElementById('multiCheckExp4').checked, false);
  assert.strictEqual(w.document.getElementById('multiCheckRes4').checked, true);
});

test('Live typing (readFromTextareas without normalizeTextareas) keeps trailing comma intact', () => {
  const w = makeDom();
  const store = SelectionMod.createSelectionStore({ document: w.document, storage: w.localStorage });
  const ta = w.document.getElementById('elabExperimentid');
  ta.value = '101, ';
  const snap = store.readFromTextareas({ normalizeTextareas: false });
  assert.deepStrictEqual(snap.elabExperimentid, [101]);
  assert.strictEqual(ta.value, '101, '); // cursor/trailing comma NOT clobbered
});

test('Bug #2 & #4: syncWithTable never drops valid IDs on empty table/fetch failure and guards against concurrent races', async () => {
  const w = makeDom();
  const store = SelectionMod.createSelectionStore({ document: w.document, storage: w.localStorage });
  w.document.getElementById('elabExperimentid').value = '70, 43';

  let resolveFetch;
  const fetchPromise = new Promise(r => { resolveFetch = r; });
  const sync1 = store.syncWithTable({
    pruneOnFetchError: false,
    fetchMissing: async (type, id) => {
      if (id === 70) await fetchPromise;
      throw new Error('network down');
    }
  });

  // User unchecks 43 while sync1 is in-flight
  store.toggle('Experiment', 43, false);
  resolveFetch();
  await sync1;

  // 70 must survive failed fetch; 43 must stay deselected (stale sync1 did not clobber newer toggle)
  assert.deepStrictEqual(store.get().elabExperimentid, [70]);
  assert.strictEqual(w.document.getElementById('elabExperimentid').value, '70');
});

test('Elab2ArcElabClient normalizes URLs, builds headers, and retries once with fallback key on 401', async () => {
  assert.strictEqual(ElabClientMod.normalizeInstanceUrl('https://elab.example.org'), 'https://elab.example.org/api/v2/');
  assert.strictEqual(ElabClientMod.normalizeInstanceUrl('https://elab.example.org/login.php'), 'https://elab.example.org/api/v2/');
  assert.strictEqual(ElabClientMod.normalizeInstanceUrl('https://elab.example.org/api/v2'), 'https://elab.example.org/api/v2/');
  assert.strictEqual(ElabClientMod.buildTargetUrl('https://elab.example.org/api/v2/', '/experiments/70'), 'https://elab.example.org/api/v2/experiments/70');

  let fallbackUsed = false;
  const client = ElabClientMod.createElabClient({
    fetchFn: async () => ({ status: 401, ok: false, json: async () => ({ error: 'unauthorized' }) }),
    tryFallbackFn: async () => ({ status: 200, ok: true, json: async () => ({ id: 70, title: 'OK' }) }),
    fallbackApiKey: 'fallback-key',
    onFallbackSuccess: () => { fallbackUsed = true; }
  });

  const data = await client.fetchJSON('bad-key', 'experiments/70', 'https://elab.example.org/api/v2/');
  assert.strictEqual(data.statuscode, 200);
  assert.strictEqual(data.id, 70);
  assert.strictEqual(fallbackUsed, true);
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    await fn();
    console.log('ok  ', name);
    passed++;
  }
  console.log(`\n${passed}/${tests.length} passed`);
})();
