// @ts-check
/**
 * Background-Tab Unthrottled Execution Engine (`Elab2ArcBackgroundGuard`).
 *
 * Ensures long-running elab2ARC workflows (multi-entry conversion, agentic LLM
 * extraction, streaming, OCR, offscreen PNG capture, ARC clone/diff, Git push)
 * continue running smoothly when a Chrome/Edge/Safari/Firefox tab is inactive:
 *
 * 1. Dedicated Web Worker Timer Scheduler (`setTimeout`, `setInterval`, `sleep`):
 *    Timers run inside an inline Blob Web Worker, avoiding Chrome's 1 Hz and
 *    1-minute Intensive Wake Up Throttling on hidden main-thread timers.
 * 2. Cooperative `MessageChannel` micro-macrotask yield (`yieldAsync`):
 *    Zero `requestAnimationFrame` dependency (rAF stops at 0 FPS in hidden tabs).
 * 3. Reference-counted Keep-Alive while any guarded task runs:
 *    - Exclusive Web Lock (`navigator.locks`) with unique per-invocation key
 *      (prevents Page Freezing without deadlocking nested tasks)
 *    - Dedicated Web Worker heartbeat (keeps worker & message channel active)
 *    - Screen Wake Lock (`navigator.wakeLock`, re-acquired on visibility return)
 *    - Strictly silent zero-amplitude `AudioContext` keep-alive (0 dB, no icon,
 *      prevents aggressive renderer suspension; closed immediately when idle)
 *
 * Graceful fallback: every browser API is feature-detected and safely degrades
 * in Node/JSDOM or CSP-restricted environments.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcBackgroundGuard = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const WORKER_SCRIPT = [
    "'use strict';",
    'const timers = new Map();',
    'self.onmessage = function (ev) {',
    '  const m = ev && ev.data ? ev.data : {};',
    "  if (m.cmd === 'setTimeout') {",
    '    const delay = Math.max(0, Number(m.ms) || 0);',
    '    const handle = setTimeout(function () {',
    '      timers.delete(m.id);',
    "      self.postMessage({ id: m.id, kind: 'timeout' });",
    '    }, delay);',
    "    timers.set(m.id, { kind: 'timeout', handle: handle });",
    "  } else if (m.cmd === 'setInterval') {",
    '    const delay = Math.max(10, Number(m.ms) || 10);',
    '    const handle = setInterval(function () {',
    "      self.postMessage({ id: m.id, kind: 'interval' });",
    '    }, delay);',
    "    timers.set(m.id, { kind: 'interval', handle: handle });",
    "  } else if (m.cmd === 'clear') {",
    '    const rec = timers.get(m.id);',
    '    if (rec) {',
    "      if (rec.kind === 'interval') clearInterval(rec.handle);",
    '      else clearTimeout(rec.handle);',
    '      timers.delete(m.id);',
    '    }',
    '  }',
    '};'
  ].join('\n');

  const HEARTBEAT_INTERVAL_MS = 15000;

  /**
   * Create an isolated Background Execution Guard instance (injectable for Node tests).
   * @param {Object} [deps]
   */
  function createBackgroundGuard(deps) {
    const env = deps || {};
    const getDoc = () => (env.document !== undefined ? env.document : (typeof document !== 'undefined' ? document : null));
    const getNav = () => (env.navigator !== undefined ? env.navigator : (typeof navigator !== 'undefined' ? navigator : null));
    const getWin = () => (env.window !== undefined ? env.window : (root || null));
    const nativeSetTimeout = env.setTimeout || globalThis.setTimeout.bind(globalThis);
    const nativeClearTimeout = env.clearTimeout || globalThis.clearTimeout.bind(globalThis);
    const nativeSetInterval = env.setInterval || globalThis.setInterval.bind(globalThis);
    const nativeClearInterval = env.clearInterval || globalThis.clearInterval.bind(globalThis);
    const WorkerCtor = env.Worker !== undefined ? env.Worker : (typeof Worker === 'function' ? Worker : null);
    const BlobCtor = env.Blob !== undefined ? env.Blob : (typeof Blob === 'function' ? Blob : null);
    const UrlApi = env.URL !== undefined ? env.URL : (typeof URL !== 'undefined' ? URL : null);
    const AudioCtxCtor = env.AudioContext !== undefined
      ? env.AudioContext
      : (typeof AudioContext === 'function'
          ? AudioContext
          : (root && typeof /** @type {any} */ (root).webkitAudioContext === 'function'
              ? /** @type {any} */ (root).webkitAudioContext
              : null));
    const MessageChannelCtor = env.MessageChannel !== undefined
      ? env.MessageChannel
      : (typeof MessageChannel === 'function' ? MessageChannel : null);

    /** @type {any} */
    let worker = null;
    let workerDisabled = false;
    let nextTimerId = 1;
    let nextLockSeq = 1;
    /** @type {Map<number, { fn: () => void, interval: boolean, delay: number, expiresAt: number, nativeHandle: any, viaWorker: boolean }>} */
    const callbacks = new Map();

    // Reference-counted keep-alive state
    let activeTasks = 0;
    /** @type {number | null} */
    let heartbeatId = null;
    /** @type {any} */
    let wakeLockSentinel = null;
    /** @type {(() => void) | null} */
    let wakeLockReacquireListener = null;
    /** @type {{ ctx: any, source: any } | null} */
    let silentAudio = null;

    function handleWorkerMessage(ev) {
      const msg = ev && ev.data ? ev.data : {};
      const entry = callbacks.get(msg.id);
      if (!entry) return;
      if (!entry.interval) {
        callbacks.delete(msg.id);
      }
      try {
        entry.fn();
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[BackgroundGuard] Timer callback error:', err);
        }
      }
    }

    function teardownWorkerAndFallbackPending() {
      const dead = worker;
      worker = null;
      workerDisabled = true;
      if (dead && typeof dead.terminate === 'function') {
        try { dead.terminate(); } catch (_) {}
      }
      // Rescue any in-flight worker timers onto native timers preserving remaining delay
      const now = Date.now();
      for (const [id, entry] of callbacks.entries()) {
        if (!entry.viaWorker) continue;
        entry.viaWorker = false;
        if (entry.interval) {
          const intervalMs = Math.max(10, Number(entry.delay) || 1000);
          entry.nativeHandle = nativeSetInterval(() => {
            if (!callbacks.has(id)) return;
            try { entry.fn(); } catch (_) {}
          }, intervalMs);
        } else {
          const remainingMs = Math.max(0, (Number(entry.expiresAt) || now) - now);
          entry.nativeHandle = nativeSetTimeout(() => {
            if (!callbacks.delete(id)) return;
            try { entry.fn(); } catch (_) {}
          }, remainingMs);
        }
      }
    }

    function ensureWorker() {
      if (worker) return worker;
      if (workerDisabled) return null;
      if (!WorkerCtor || !BlobCtor || !UrlApi || typeof UrlApi.createObjectURL !== 'function') {
        workerDisabled = true;
        return null;
      }
      let blobUrl = '';
      try {
        const blob = new BlobCtor([WORKER_SCRIPT], { type: 'application/javascript' });
        blobUrl = UrlApi.createObjectURL(blob);
        const w = new WorkerCtor(blobUrl);
        w.onmessage = handleWorkerMessage;
        w.onerror = () => teardownWorkerAndFallbackPending();
        worker = w;
        return worker;
      } catch (_) {
        workerDisabled = true;
        return null;
      } finally {
        if (blobUrl && typeof UrlApi.revokeObjectURL === 'function') {
          try { UrlApi.revokeObjectURL(blobUrl); } catch (_) {}
        }
      }
    }

    /**
     * Unthrottled `setTimeout` backed by a Dedicated Web Worker (falls back to native).
     * @param {() => void} fn
     * @param {number} [ms=0]
     * @returns {number}
     */
    function bgSetTimeout(fn, ms) {
      if (typeof fn !== 'function') return 0;
      const delay = Math.max(0, Number(ms) || 0);
      const expiresAt = Date.now() + delay;
      const id = nextTimerId++;
      const w = ensureWorker();
      if (w) {
        callbacks.set(id, { fn, interval: false, delay, expiresAt, nativeHandle: null, viaWorker: true });
        try {
          w.postMessage({ cmd: 'setTimeout', id, ms: delay });
          return id;
        } catch (_) {
          callbacks.delete(id);
          teardownWorkerAndFallbackPending();
        }
      }
      const nativeHandle = nativeSetTimeout(() => {
        if (!callbacks.delete(id)) return;
        fn();
      }, delay);
      callbacks.set(id, { fn, interval: false, delay, expiresAt, nativeHandle, viaWorker: false });
      return id;
    }

    /**
     * Cancel a timer created by `setTimeout` or `setInterval`.
     * @param {any} id
     */
    function bgClearTimer(id) {
      if (id == null) return;
      const numId = Number(id);
      const entry = callbacks.get(numId);
      if (!entry) return;
      callbacks.delete(numId);
      if (entry.viaWorker && worker) {
        try { worker.postMessage({ cmd: 'clear', id: numId }); } catch (_) {}
      } else if (entry.nativeHandle != null) {
        if (entry.interval) nativeClearInterval(entry.nativeHandle);
        else nativeClearTimeout(entry.nativeHandle);
      }
    }

    /**
     * Unthrottled `setInterval` backed by a Dedicated Web Worker (falls back to native).
     * @param {() => void} fn
     * @param {number} [ms=100]
     * @returns {number}
     */
    function bgSetInterval(fn, ms) {
      if (typeof fn !== 'function') return 0;
      const delay = Math.max(10, Number(ms) || 100);
      const id = nextTimerId++;
      const w = ensureWorker();
      if (w) {
        callbacks.set(id, { fn, interval: true, delay, expiresAt: 0, nativeHandle: null, viaWorker: true });
        try {
          w.postMessage({ cmd: 'setInterval', id, ms: delay });
          return id;
        } catch (_) {
          callbacks.delete(id);
          teardownWorkerAndFallbackPending();
        }
      }
      const nativeHandle = nativeSetInterval(() => {
        if (!callbacks.has(id)) return;
        fn();
      }, delay);
      callbacks.set(id, { fn, interval: true, delay, expiresAt: 0, nativeHandle, viaWorker: false });
      return id;
    }

    /**
     * Unthrottled Promise sleep with optional AbortSignal cancellation.
     * @param {number} ms
     * @param {AbortSignal | null} [signal]
     * @returns {Promise<void>}
     */
    function sleep(ms, signal) {
      if (signal && signal.aborted) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        /** @type {number | null} */
        let timerId = null;
        const onAbort = () => {
          if (timerId !== null) {
            bgClearTimer(timerId);
            timerId = null;
          }
          resolve();
        };
        if (signal && typeof signal.addEventListener === 'function') {
          signal.addEventListener('abort', onAbort, { once: true });
        }
        timerId = bgSetTimeout(() => {
          timerId = null;
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort);
          }
          resolve();
        }, ms);
      });
    }

    /**
     * Non-RAF, non-throttled cooperative macrotask yield using MessageChannel.
     * @returns {Promise<void>}
     */
    function yieldAsync() {
      if (MessageChannelCtor) {
        return new Promise((resolve) => {
          const ch = new MessageChannelCtor();
          ch.port1.onmessage = () => {
            try { ch.port1.close(); ch.port2.close(); } catch (_) {}
            resolve();
          };
          ch.port2.postMessage(null);
        });
      }
      return Promise.resolve();
    }

    function startSilentAudioKeepAlive() {
      if (silentAudio || !AudioCtxCtor) return;
      try {
        const ctx = new AudioCtxCtor();
        const sampleRate = Number(ctx.sampleRate) || 44100;
        const buffer = ctx.createBuffer(1, sampleRate, sampleRate);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        source.connect(gain);
        gain.connect(ctx.destination);
        source.start(0);
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          Promise.resolve(ctx.resume()).catch(() => {});
        }
        silentAudio = { ctx, source };
      } catch (_) {
        silentAudio = null;
      }
    }

    function stopSilentAudioKeepAlive() {
      if (!silentAudio) return;
      const cur = silentAudio;
      silentAudio = null;
      try { cur.source.stop(); } catch (_) {}
      try { cur.source.disconnect(); } catch (_) {}
      try {
        if (typeof cur.ctx.close === 'function') {
          Promise.resolve(cur.ctx.close()).catch(() => {});
        }
      } catch (_) {}
    }

    function requestWakeLockOnce() {
      const nav = getNav();
      if (!nav || !nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;
      if (wakeLockSentinel) return;
      try {
        Promise.resolve(nav.wakeLock.request('screen'))
          .then((sentinel) => {
            if (activeTasks <= 0) {
              try {
                if (sentinel && typeof sentinel.release === 'function') {
                  Promise.resolve(sentinel.release()).catch(() => {});
                }
              } catch (_) {}
              return;
            }
            wakeLockSentinel = sentinel;
            if (sentinel && typeof sentinel.addEventListener === 'function') {
              sentinel.addEventListener('release', () => {
                if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
              });
            }
          })
          .catch(() => {});
      } catch (_) {}
    }

    function startWakeLockKeepAlive() {
      requestWakeLockOnce();
      const doc = getDoc();
      if (doc && typeof doc.addEventListener === 'function' && !wakeLockReacquireListener) {
        wakeLockReacquireListener = () => {
          if (activeTasks > 0 && !doc.hidden && doc.visibilityState !== 'hidden') {
            requestWakeLockOnce();
          }
        };
        doc.addEventListener('visibilitychange', wakeLockReacquireListener);
      }
    }

    function stopWakeLockKeepAlive() {
      const doc = getDoc();
      if (doc && wakeLockReacquireListener && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', wakeLockReacquireListener);
      }
      wakeLockReacquireListener = null;
      const sentinel = wakeLockSentinel;
      wakeLockSentinel = null;
      if (sentinel && typeof sentinel.release === 'function') {
        try { Promise.resolve(sentinel.release()).catch(() => {}); } catch (_) {}
      }
    }

    function retainKeepAlive() {
      activeTasks += 1;
      if (activeTasks === 1) {
        ensureWorker();
        heartbeatId = bgSetInterval(() => {}, HEARTBEAT_INTERVAL_MS);
        startWakeLockKeepAlive();
        startSilentAudioKeepAlive();
      }
    }

    function releaseKeepAlive() {
      activeTasks = Math.max(0, activeTasks - 1);
      if (activeTasks === 0) {
        if (heartbeatId !== null) {
          bgClearTimer(heartbeatId);
          heartbeatId = null;
        }
        stopWakeLockKeepAlive();
        stopSilentAudioKeepAlive();
      }
    }

    /**
     * Run an async task with full background-tab anti-freeze & anti-throttle protection:
     * Web Lock (per-invocation unique key), Web Worker heartbeat, Screen Wake Lock,
     * and silent WebAudio keep-alive. Releases all leases in `finally`.
     * @template T
     * @param {string} taskName
     * @param {() => Promise<T>} fn
     * @param {{ onVisibilityChange?: (hidden: boolean, detail: any) => void }} [options]
     * @returns {Promise<T>}
     */
    async function runWithBackgroundGuard(taskName, fn, options) {
      const opts = options || {};
      const name = String(taskName || 'conversion');
      const logFn = typeof opts.onVisibilityChange === 'function' ? opts.onVisibilityChange : null;
      const doc = getDoc();
      const win = getWin();
      const nav = getNav();
      let lastHidden = null;

      const emitEvent = (detail) => {
        if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          try {
            win.dispatchEvent(new CustomEvent('elab2arc:visibility-warning', { detail }));
          } catch (_) {}
        }
      };

      const notifyVisibility = () => {
        if (!doc) return;
        const hidden = Boolean(doc.hidden || doc.visibilityState === 'hidden');
        if (hidden === lastHidden) return;
        lastHidden = hidden;
        const detail = {
          hidden,
          taskName: name,
          backgroundGuardActive: true,
          workerActive: Boolean(worker),
          timestamp: Date.now()
        };
        emitEvent(detail);
        if (logFn) {
          try { logFn(hidden, detail); } catch (_) {}
        }
      };

      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', notifyVisibility);
        if (doc.hidden || doc.visibilityState === 'hidden') {
          notifyVisibility();
        }
      }

      retainKeepAlive();

      const runBody = async () => {
        try {
          return await fn();
        } finally {
          releaseKeepAlive();
          if (doc && typeof doc.removeEventListener === 'function') {
            doc.removeEventListener('visibilitychange', notifyVisibility);
          }
          if (lastHidden) {
            emitEvent({
              hidden: false,
              taskName: name,
              backgroundGuardActive: false,
              ended: true,
              timestamp: Date.now()
            });
          }
        }
      };

      if (nav && nav.locks && typeof nav.locks.request === 'function') {
        const lockKey = `elab2arc-${name}-${nextLockSeq++}`;
        return nav.locks.request(lockKey, { mode: 'exclusive' }, () => runBody());
      }
      return runBody();
    }

    function getStatus() {
      const doc = getDoc();
      const nav = getNav();
      return {
        activeTasks,
        workerActive: Boolean(worker),
        workerSupported: Boolean(!workerDisabled && WorkerCtor && BlobCtor && UrlApi && typeof UrlApi.createObjectURL === 'function'),
        webLockSupported: Boolean(nav && nav.locks && typeof nav.locks.request === 'function'),
        wakeLockActive: Boolean(wakeLockSentinel),
        audioKeepAliveActive: Boolean(silentAudio),
        pendingTimers: callbacks.size,
        hidden: Boolean(doc && (doc.hidden || doc.visibilityState === 'hidden'))
      };
    }

    function dispose() {
      for (const id of Array.from(callbacks.keys())) {
        bgClearTimer(id);
      }
      if (heartbeatId !== null) {
        bgClearTimer(heartbeatId);
        heartbeatId = null;
      }
      activeTasks = 0;
      stopWakeLockKeepAlive();
      stopSilentAudioKeepAlive();
      if (worker && typeof worker.terminate === 'function') {
        try { worker.terminate(); } catch (_) {}
      }
      worker = null;
    }

    return {
      setTimeout: bgSetTimeout,
      clearTimeout: bgClearTimer,
      setInterval: bgSetInterval,
      clearInterval: bgClearTimer,
      sleep,
      yieldAsync,
      runWithBackgroundGuard,
      getStatus,
      dispose
    };
  }

  const defaultGuard = createBackgroundGuard();
  return Object.assign(defaultGuard, { createBackgroundGuard });
});
