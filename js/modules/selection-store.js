/**
 * Single-source-of-truth selection store for eLabFTW Experiment & Resource IDs.
 *
 * Keeps in-memory ordered Sets synchronized with:
 *   - localStorage['elabid'] ({ elabExperimentid: number[], elabResourceid: number[] })
 *   - #elabExperimentid / #elabResourceid textareas & #elabExpInfo / #elabResInfo labels
 *   - #elabTable checkboxes (data-type="Experiment"|"Resource", data-id="<int>")
 *   - Linked-Items modal checkboxes (name="multiElabCheckbox", data-type1, data-id)
 *
 * Strictly scoped to eLabFTW numeric IDs; does not touch Kadi4Mat / .eln / vault string IDs.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcSelection = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const STORAGE_KEY = 'elabid';

  function normalizeId(raw) {
    if (typeof raw === 'number') {
      return Number.isInteger(raw) && raw > 0 ? raw : null;
    }
    const str = String(raw == null ? '' : raw).trim();
    if (!str || !/^\d+$/.test(str)) return null;
    const num = Number(str);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }

  function normalizeIds(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const n = normalizeId(item);
      if (n !== null && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  }

  function parseIdText(text) {
    if (Array.isArray(text)) return normalizeIds(text);
    const str = String(text == null ? '' : text);
    if (!str.trim()) return [];
    return normalizeIds(str.split(','));
  }

  function formatIdText(ids) {
    return normalizeIds(ids).join(',');
  }

  function normalizeType(type) {
    const t = String(type || '').trim().toLowerCase();
    if (t === 'experiment' || t === 'exp' || t === 'experiments') return 'Experiment';
    if (t === 'resource' || t === 'res' || t === 'resources' || t === 'item' || t === 'items') return 'Resource';
    return null;
  }

  function createSelectionStore(opts = {}) {
    const getDoc = () => opts.document || (typeof document !== 'undefined' ? document : null);
    const getStorage = () => {
      if (opts.storage !== undefined) return opts.storage;
      try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
      } catch (_) {
        return null;
      }
    };

    const state = {
      Experiment: new Set(),
      Resource: new Set()
    };
    let generation = 0;
    let inFlightSync = null;

    function snapshot() {
      return {
        elabExperimentid: Array.from(state.Experiment),
        elabResourceid: Array.from(state.Resource)
      };
    }

    function mirrorToUnifiedStore() {
      if (opts.document || opts.storage !== undefined) return;
      if (typeof globalThis !== 'undefined' && globalThis.Elab2ArcStore && typeof globalThis.Elab2ArcStore.getState === 'function') {
        const snap = snapshot();
        globalThis.Elab2ArcStore.getState().setSelection({
          experiments: snap.elabExperimentid,
          resources: snap.elabResourceid
        });
      }
    }

    function persist(persistOpts = {}) {
      const storage = getStorage();
      if (storage) {
        try {
          storage.setItem(STORAGE_KEY, JSON.stringify(snapshot()));
        } catch (_) {
          // Ignore quota/private-mode storage errors
        }
      }
      if (persistOpts.mirror !== false) {
        mirrorToUnifiedStore();
      }
    }

    function loadFromStorage() {
      const storage = getStorage();
      if (!storage) return snapshot();
      try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return snapshot();
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          state.Experiment = new Set(normalizeIds(parsed.elabExperimentid));
          state.Resource = new Set(normalizeIds(parsed.elabResourceid));
        }
      } catch (_) {
        // Ignore malformed localStorage value
      }
      mirrorToUnifiedStore();
      return snapshot();
    }

    function syncDom(domOpts = {}) {
      const doc = domOpts.document || getDoc();
      if (!doc) return snapshot();

      const snap = snapshot();
      const expText = formatIdText(snap.elabExperimentid);
      const resText = formatIdText(snap.elabResourceid);

      const expInput = doc.getElementById('elabExperimentid');
      const resInput = doc.getElementById('elabResourceid');
      const expInfo = doc.getElementById('elabExpInfo');
      const resInfo = doc.getElementById('elabResInfo');

      if (domOpts.writeTextareas !== false) {
        if (expInput && expInput.value !== expText) expInput.value = expText;
        if (resInput && resInput.value !== resText) resInput.value = resText;
      }
      if (expInfo) expInfo.textContent = 'Experiment IDs: ' + (expInput ? expInput.value : expText);
      if (resInfo) resInfo.textContent = 'Resource IDs: ' + (resInput ? resInput.value : resText);

      // Sync #elabTable checkboxes by dataset matching (no dynamic selector interpolation)
      const tableBoxes = doc.querySelectorAll('input[type="checkbox"][data-type][data-id]');
      tableBoxes.forEach(cb => {
        const t = normalizeType(cb.dataset.type);
        const id = normalizeId(cb.dataset.id);
        if (!t || id === null) return;
        const shouldBeChecked = state[t].has(id);
        if (cb.checked !== shouldBeChecked) cb.checked = shouldBeChecked;
      });

      // Sync Linked-Items modal checkboxes (name="multiElabCheckbox")
      const modalBoxes = doc.querySelectorAll('input[type="checkbox"][name="multiElabCheckbox"][data-id]');
      modalBoxes.forEach(cb => {
        const t = normalizeType(cb.dataset.type1 || cb.dataset.type);
        const id = normalizeId(cb.dataset.id);
        if (!t || id === null) return;
        const shouldBeChecked = state[t].has(id);
        if (cb.checked !== shouldBeChecked) cb.checked = shouldBeChecked;
      });

      return snap;
    }

    function set(nextList, setOpts = {}) {
      generation++;
      const expIds = normalizeIds(
        Array.isArray(nextList?.elabExperimentid)
          ? nextList.elabExperimentid
          : parseIdText(nextList?.elabExperimentid)
      );
      const resIds = normalizeIds(
        Array.isArray(nextList?.elabResourceid)
          ? nextList.elabResourceid
          : parseIdText(nextList?.elabResourceid)
      );
      state.Experiment = new Set(expIds);
      state.Resource = new Set(resIds);
      persist({ mirror: false });
      const snap = syncDom({ writeTextareas: setOpts.writeTextareas !== false });
      mirrorToUnifiedStore();
      return snap;
    }

    function readFromTextareas(readOpts = {}) {
      const doc = getDoc();
      if (!doc) return snapshot();
      const expInput = doc.getElementById('elabExperimentid');
      const resInput = doc.getElementById('elabResourceid');
      const expIds = expInput ? parseIdText(expInput.value) : Array.from(state.Experiment);
      const resIds = resInput ? parseIdText(resInput.value) : Array.from(state.Resource);
      generation++;
      state.Experiment = new Set(expIds);
      state.Resource = new Set(resIds);
      persist({ mirror: false });
      // During live typing (oninput), do NOT overwrite textarea.value so cursor & trailing commas stay intact
      const snap = syncDom({ writeTextareas: !!readOpts.normalizeTextareas });
      mirrorToUnifiedStore();
      return snap;
    }

    function toggle(type, rawId, checked) {
      const t = normalizeType(type);
      const id = normalizeId(rawId);
      if (!t || id === null) return snapshot();
      generation++;
      if (checked) {
        state[t].add(id);
      } else {
        state[t].delete(id);
      }
      persist({ mirror: false });
      const snap = syncDom({ writeTextareas: true });
      mirrorToUnifiedStore();
      return snap;
    }

    function has(type, rawId) {
      const t = normalizeType(type);
      const id = normalizeId(rawId);
      if (!t || id === null) return false;
      return state[t].has(id);
    }

    /**
     * Deduplicated, DOM-preserving row insertion for #elabTable.
     * Replaces `tbody.innerHTML += html` (which wiped .checked on existing rows and allowed duplicate IDs).
     */
    function applyTableRows(tbody, html, action = 'update') {
      if (!tbody) return 0;
      const doc = tbody.ownerDocument || getDoc();
      if (!doc) return 0;

      if (action === 'update') {
        tbody.innerHTML = '';
      }

      // Build set of existing (type, id) pairs via dataset attributes
      const existing = new Set();
      tbody.querySelectorAll('input[type="checkbox"][data-type][data-id]').forEach(cb => {
        const t = normalizeType(cb.dataset.type);
        const id = normalizeId(cb.dataset.id);
        if (t && id !== null) existing.add(`${t}:${id}`);
      });

      const tpl = doc.createElement('template');
      tpl.innerHTML = `<table><tbody>${html || ''}</tbody></table>`;
      const incomingRows = Array.from(tpl.content.querySelectorAll('tbody > tr'));
      let inserted = 0;

      for (const row of incomingRows) {
        const cb = row.querySelector('input[type="checkbox"][data-type][data-id]');
        if (cb) {
          const t = normalizeType(cb.dataset.type);
          const id = normalizeId(cb.dataset.id);
          if (t && id !== null) {
            const key = `${t}:${id}`;
            if (existing.has(key)) continue;
            existing.add(key);
            cb.checked = state[t].has(id);
          }
        }
        tbody.appendChild(row);
        inserted++;
      }

      syncDom({ document: doc, writeTextareas: false });
      return inserted;
    }

    /**
     * Serialized, generation-guarded table sync.
     * Ensures selected IDs are reflected in #elabTable, optionally fetching missing rows.
     * Never silently drops valid IDs simply because the table hasn't been loaded yet.
     */
    function syncWithTable(syncOpts = {}) {
      // Synchronously capture textarea edits & generation before queueing async fetches
      const initialSnap = readFromTextareas({ normalizeTextareas: false });
      const startGen = generation;

      const run = async () => {
        const doc = getDoc();
        if (!doc) return initialSnap;
        if (generation !== startGen) {
          return syncDom({ writeTextareas: false });
        }

        const fetchMissing = typeof syncOpts.fetchMissing === 'function' ? syncOpts.fetchMissing : null;
        const onMissingError = typeof syncOpts.onMissingError === 'function' ? syncOpts.onMissingError : null;
        const pruneOnFetchError = !!syncOpts.pruneOnFetchError;

        const missingChecks = [
          { type: 'Experiment', prefix: 'checkExp', ids: initialSnap.elabExperimentid },
          { type: 'Resource', prefix: 'checkRes', ids: initialSnap.elabResourceid }
        ];

        for (const group of missingChecks) {
          for (const id of group.ids) {
            if (generation !== startGen) {
              // User changed selection while fetching; abort stale sync without clobbering
              return syncDom({ writeTextareas: false });
            }
            if (doc.getElementById(group.prefix + id)) continue;
            if (!fetchMissing) continue;
            try {
              await fetchMissing(group.type, id);
            } catch (err) {
              if (pruneOnFetchError && generation === startGen) {
                state[group.type].delete(id);
                persist();
              }
              if (onMissingError) onMissingError(group.type, id, err);
            }
          }
        }

        return syncDom({ writeTextareas: pruneOnFetchError });
      };

      // Serialize concurrent calls so two elabCheckSync() calls cannot race
      const next = (inFlightSync ? inFlightSync.catch(() => {}) : Promise.resolve()).then(run);
      inFlightSync = next;
      return next;
    }

    return {
      STORAGE_KEY,
      normalizeId,
      normalizeIds,
      parseIdText,
      formatIdText,
      get: snapshot,
      has,
      set,
      toggle,
      readFromTextareas,
      loadFromStorage,
      syncDom,
      applyTableRows,
      syncWithTable,
      getGeneration: () => generation
    };
  }

  const defaultStore = createSelectionStore();

  return {
    createSelectionStore,
    defaultStore,
    normalizeId,
    normalizeIds,
    parseIdText,
    formatIdText,
    normalizeType
  };
});
