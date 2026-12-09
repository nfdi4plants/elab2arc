/**
 * Cloud LLM privacy consent facade backed lazily by the unified Zustand vanilla store
 * (window.Elab2ArcStore in js/modules/conversion-settings-store.js).
 *
 * Preserves the exact window.Elab2ArcConsentStore API (getState, subscribe,
 * setProvider, setConsent) synchronously without external CDN ESM imports.
 */
(function (root) {
  'use strict';

  const CONSENT_GROUPS = ['together', 'community'];

  function readFallbackState() {
    const ls = root && root.localStorage;
    const provider = (ls && ls.getItem('llmApiProvider')) || 'dataplan';
    const consent = {};
    for (const group of CONSENT_GROUPS) {
      consent[group] = Boolean(ls && ls.getItem(`llmCloudConsent_${group}`) === 'true');
    }
    return { provider, consent };
  }

  function createConsentBridge(getStoreFn) {
    const resolveStore = typeof getStoreFn === 'function'
      ? getStoreFn
      : () => (root && root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function' ? root.Elab2ArcStore : null);

    // Fallback listener list only used if Elab2ArcStore is absent
    const fallbackListeners = new Set();
    let fallbackState = readFallbackState();

    function projectUnified(store, s) {
      return {
        provider: s.provider,
        consent: s.consent,
        setProvider: (provider) => store.getState().setProvider(provider, { userInitiated: true }),
        setConsent: (group, granted) => store.getState().setConsent(group, granted)
      };
    }

    function projectFallback() {
      return {
        provider: fallbackState.provider,
        consent: fallbackState.consent,
        setProvider: (provider) => {
          const prev = projectFallback();
          try { root.localStorage.setItem('llmApiProvider', provider); } catch (_) {}
          fallbackState = Object.assign({}, fallbackState, { provider });
          const next = projectFallback();
          fallbackListeners.forEach((fn) => fn(next, prev));
        },
        setConsent: (group, granted) => {
          const prev = projectFallback();
          try { root.localStorage.setItem(`llmCloudConsent_${group}`, granted ? 'true' : 'false'); } catch (_) {}
          fallbackState = Object.assign({}, fallbackState, {
            consent: Object.assign({}, fallbackState.consent, { [group]: Boolean(granted) })
          });
          const next = projectFallback();
          fallbackListeners.forEach((fn) => fn(next, prev));
        }
      };
    }

    return {
      getState() {
        const store = resolveStore();
        return store ? projectUnified(store, store.getState()) : projectFallback();
      },
      subscribe(listener) {
        const store = resolveStore();
        if (store && typeof store.subscribe === 'function') {
          let prevProj = projectUnified(store, store.getState());
          return store.subscribe((nextState) => {
            if (nextState.provider !== prevProj.provider || nextState.consent !== prevProj.consent) {
              const prev = prevProj;
              prevProj = projectUnified(store, nextState);
              listener(prevProj, prev);
            }
          });
        }
        fallbackListeners.add(listener);
        return () => fallbackListeners.delete(listener);
      }
    };
  }

  const facade = createConsentBridge();
  if (typeof module === 'object' && module.exports) {
    module.exports = { createConsentBridge, store: facade };
  }
  if (root) {
    root.Elab2ArcConsentStore = facade;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
