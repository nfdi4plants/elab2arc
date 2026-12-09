/**
 * Zustand v5 vanilla core (`createStore` from MIT-licensed zustand@5/esm/vanilla.mjs,
 * Copyright (c) 2019 Paul Henschel) wrapped in UMD with a local `subscribeSelector`
 * convenience helper so Elab2ArcStore runs identically offline in browsers and Node tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ZustandVanilla = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const createStoreImpl = (createState) => {
    let state;
    const listeners = new Set();
    const setState = (partial, replace) => {
      const nextState = typeof partial === 'function' ? partial(state) : partial;
      if (!Object.is(nextState, state)) {
        const previousState = state;
        state = (replace != null ? replace : (typeof nextState !== 'object' || nextState === null))
          ? nextState
          : Object.assign({}, state, nextState);
        listeners.forEach((listener) => listener(state, previousState));
      }
    };
    const getState = () => state;
    const getInitialState = () => initialState;
    const subscribe = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const api = { setState, getState, getInitialState, subscribe };
    const initialState = (state = createState(setState, getState, api));
    return api;
  };

  const createStore = (createState) =>
    createState ? createStoreImpl(createState) : createStoreImpl;

  /**
   * Optional selector subscription helper (mirrors zustand/middleware subscribeWithSelector).
   * Usage: subscribeSelector(store, (s) => s.arc.key, (next, prev) => { ... }, Object.is)
   */
  function subscribeSelector(store, selector, listener, equalityFn) {
    const eq = typeof equalityFn === 'function' ? equalityFn : Object.is;
    let currentSlice = selector(store.getState());
    return store.subscribe((nextState) => {
      const nextSlice = selector(nextState);
      if (!eq(currentSlice, nextSlice)) {
        const prevSlice = currentSlice;
        currentSlice = nextSlice;
        listener(nextSlice, prevSlice, nextState);
      }
    });
  }

  return {
    createStore,
    subscribeSelector
  };
});
