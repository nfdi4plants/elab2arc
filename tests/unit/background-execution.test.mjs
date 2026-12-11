import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..', '..');
const BG_CODE = fs.readFileSync(path.join(APP_ROOT, 'js/modules/background-execution.js'), 'utf8');
const GRAPH_CODE = fs.readFileSync(path.join(APP_ROOT, 'js/modules/llm-graph-visualizer.js'), 'utf8');

function loadBackgroundModule() {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    Error,
    MessageChannel: globalThis.MessageChannel,
    module: { exports: {} }
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(BG_CODE, sandbox, { filename: 'background-execution.js' });
  return sandbox.module.exports;
}

function createMockWorkerEnv() {
  const instances = [];
  const posted = [];
  let terminated = 0;

  class FakeWorker {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      this._timers = new Map();
      instances.push(this);
    }
    postMessage(msg) {
      posted.push(msg);
      if (msg.cmd === 'setTimeout') {
        const h = setTimeout(() => {
          this._timers.delete(msg.id);
          if (this.onmessage) this.onmessage({ data: { id: msg.id, kind: 'timeout' } });
        }, msg.ms);
        this._timers.set(msg.id, { kind: 'timeout', handle: h });
      } else if (msg.cmd === 'setInterval') {
        const h = setInterval(() => {
          if (this.onmessage) this.onmessage({ data: { id: msg.id, kind: 'interval' } });
        }, msg.ms);
        this._timers.set(msg.id, { kind: 'interval', handle: h });
      } else if (msg.cmd === 'clear') {
        const rec = this._timers.get(msg.id);
        if (rec) {
          if (rec.kind === 'interval') clearInterval(rec.handle);
          else clearTimeout(rec.handle);
          this._timers.delete(msg.id);
        }
      }
    }
    terminate() {
      terminated++;
      for (const rec of this._timers.values()) {
        if (rec.kind === 'interval') clearInterval(rec.handle);
        else clearTimeout(rec.handle);
      }
      this._timers.clear();
    }
  }

  class FakeBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.opts = opts;
    }
  }

  const FakeURL = {
    createObjectURL: () => 'blob:fake-worker-1',
    revokeObjectURL: () => {}
  };

  return {
    Worker: FakeWorker,
    Blob: FakeBlob,
    URL: FakeURL,
    instances,
    posted,
    getTerminated: () => terminated
  };
}

test('Worker-backed setTimeout, clearTimeout, setInterval, clearInterval, and abortable sleep', async () => {
  const { createBackgroundGuard } = loadBackgroundModule();
  const mock = createMockWorkerEnv();
  const guard = createBackgroundGuard({
    Worker: mock.Worker,
    Blob: mock.Blob,
    URL: mock.URL,
    document: null,
    navigator: null,
    AudioContext: null
  });

  try {
    // 1. setTimeout fires via Worker
    let fired = 0;
    await new Promise((resolve) => {
      guard.setTimeout(() => { fired++; resolve(); }, 15);
    });
    assert.equal(fired, 1);
    assert.equal(guard.getStatus().workerActive, true);
    assert.ok(mock.posted.some((m) => m.cmd === 'setTimeout'));

    // 2. clearTimeout cancels before firing
    let cancelledFired = false;
    const cancelId = guard.setTimeout(() => { cancelledFired = true; }, 40);
    guard.clearTimeout(cancelId);
    assert.ok(mock.posted.some((m) => m.cmd === 'clear' && m.id === cancelId));
    await guard.sleep(60);
    assert.equal(cancelledFired, false);

    // 3. setInterval ticks multiple times and stops on clearInterval
    let ticks = 0;
    const ivId = guard.setInterval(() => { ticks++; }, 15);
    await guard.sleep(75);
    guard.clearInterval(ivId);
    const ticksAfterClear = ticks;
    assert.ok(ticksAfterClear >= 2, `expected >= 2 worker interval ticks, got ${ticksAfterClear}`);
    await guard.sleep(45);
    assert.equal(ticks, ticksAfterClear);

    // 4. sleep resolves immediately on AbortSignal
    const ac = new AbortController();
    const t0 = Date.now();
    const p = guard.sleep(5000, ac.signal);
    setTimeout(() => ac.abort(), 15);
    await p;
    assert.ok(Date.now() - t0 < 500, 'abortable sleep must resolve immediately on abort');
    assert.equal(guard.getStatus().pendingTimers, 0);
  } finally {
    guard.dispose();
  }
});

test('Worker crash rescues pending timers preserving remaining delay without premature timeout abort', async () => {
  const { createBackgroundGuard } = loadBackgroundModule();
  const mock = createMockWorkerEnv();
  const guard = createBackgroundGuard({
    Worker: mock.Worker,
    Blob: mock.Blob,
    URL: mock.URL,
    document: null,
    navigator: null,
    AudioContext: null
  });

  try {
    let shortFired = false;
    let longFired = false;
    guard.setTimeout(() => { shortFired = true; }, 25);
    const longId = guard.setTimeout(() => { longFired = true; }, 10000);

    // Simulate Worker crash while both timers are in flight
    assert.equal(mock.instances.length, 1);
    mock.instances[0].onerror(new Error('Simulated worker crash'));

    assert.equal(guard.getStatus().workerActive, false);
    assert.equal(mock.getTerminated(), 1);

    await new Promise((r) => setTimeout(r, 70));
    assert.equal(shortFired, true, 'short pending timer must still fire after worker rescue');
    assert.equal(longFired, false, '10s pending timer must NOT fire prematurely at 0ms on worker crash');
    guard.clearTimeout(longId);
    assert.equal(guard.getStatus().pendingTimers, 0);
  } finally {
    guard.dispose();
  }
});

test('runWithBackgroundGuard acquires unique Web Locks, silent 0-gain AudioContext, Wake Lock (with re-acquire), and releases cleanly', async () => {
  const { createBackgroundGuard } = loadBackgroundModule();
  const mock = createMockWorkerEnv();

  // Real exclusive lock map — reusing the same lock key in nested calls WILL deadlock!
  const heldLocks = new Set();
  const requestedLockKeys = [];
  const fakeLocks = {
    async request(key, _opts, cb) {
      if (heldLocks.has(key)) {
        throw new Error(`DEADLOCK on lock key ${key}`);
      }
      requestedLockKeys.push(key);
      heldLocks.add(key);
      try {
        return await cb({ name: key });
      } finally {
        heldLocks.delete(key);
      }
    }
  };

  let wakeLockRequests = 0;
  let wakeLockReleases = 0;
  let currentSentinel = null;
  const fakeWakeLock = {
    async request(type) {
      assert.equal(type, 'screen');
      wakeLockRequests++;
      const listeners = new Set();
      const sentinel = {
        released: false,
        addEventListener(ev, fn) { if (ev === 'release') listeners.add(fn); },
        async release() {
          if (this.released) return;
          this.released = true;
          wakeLockReleases++;
          for (const fn of listeners) fn();
        },
        _simulateSystemRelease() {
          this.released = true;
          for (const fn of listeners) fn();
        }
      };
      currentSentinel = sentinel;
      return sentinel;
    }
  };

  const audioStats = { created: 0, closed: 0, started: 0, stopped: 0, lastGain: null, looped: false };
  class FakeAudioContext {
    constructor() {
      audioStats.created++;
      this.sampleRate = 44100;
      this.state = 'running';
      this.destination = { kind: 'destination' };
    }
    createBuffer(channels, length, sampleRate) {
      return { channels, length, sampleRate };
    }
    createBufferSource() {
      const src = {
        buffer: null,
        loop: false,
        connect() {},
        disconnect() {},
        start() {
          audioStats.started++;
          audioStats.looped = Boolean(src.loop);
        },
        stop() {
          audioStats.stopped++;
        }
      };
      return src;
    }
    createGain() {
      const g = {
        gain: {
          _val: 1,
          set value(v) { this._val = v; audioStats.lastGain = v; },
          get value() { return this._val; }
        },
        connect() {}
      };
      return g;
    }
    async close() {
      audioStats.closed++;
    }
  }

  const docListeners = new Map();
  const fakeDoc = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      docListeners.get(ev)?.delete(fn);
    },
    dispatchVisibility(hidden) {
      this.hidden = hidden;
      this.visibilityState = hidden ? 'hidden' : 'visible';
      for (const fn of Array.from(docListeners.get('visibilitychange') || [])) {
        fn();
      }
    }
  };

  const emittedEvents = [];
  const fakeWin = {
    dispatchEvent(ev) { emittedEvents.push(ev); }
  };

  const guard = createBackgroundGuard({
    Worker: mock.Worker,
    Blob: mock.Blob,
    URL: mock.URL,
    AudioContext: FakeAudioContext,
    document: fakeDoc,
    window: fakeWin,
    navigator: { locks: fakeLocks, wakeLock: fakeWakeLock }
  });

  try {
    const visCallbacks = [];
    const result = await guard.runWithBackgroundGuard('elabftw-convert', async () => {
      await Promise.resolve(); // allow wakeLock promise to settle
      assert.equal(guard.getStatus().activeTasks, 1);
      assert.equal(guard.getStatus().audioKeepAliveActive, true);
      assert.equal(guard.getStatus().wakeLockActive, true);
      assert.equal(audioStats.created, 1);
      assert.equal(audioStats.lastGain, 0, 'silent AudioContext MUST have gain === 0');
      assert.equal(audioStats.looped, true);

      // Nested call with the SAME taskName must use a unique lock key and NOT deadlock
      const inner = await guard.runWithBackgroundGuard('elabftw-convert', async () => {
        assert.equal(guard.getStatus().activeTasks, 2);
        assert.equal(audioStats.created, 1, 'reference-counted keep-alive should not spawn duplicate AudioContext');

        // Simulate tab becoming hidden & OS releasing screen wake lock
        fakeDoc.dispatchVisibility(true);
        currentSentinel._simulateSystemRelease();
        assert.equal(guard.getStatus().wakeLockActive, false);

        // Return to visible while active -> Wake Lock must re-acquire
        fakeDoc.dispatchVisibility(false);
        await Promise.resolve();
        assert.equal(guard.getStatus().wakeLockActive, true);
        assert.equal(wakeLockRequests, 2);
        return 'inner-ok';
      });
      assert.equal(inner, 'inner-ok');
      assert.equal(guard.getStatus().activeTasks, 1);
      assert.equal(audioStats.closed, 0, 'AudioContext stays alive until outer task finishes');
      return 'outer-ok';
    }, {
      onVisibilityChange(hidden, detail) {
        visCallbacks.push({ hidden, detail });
      }
    });

    assert.equal(result, 'outer-ok');
    assert.equal(requestedLockKeys.length, 2);
    assert.notEqual(requestedLockKeys[0], requestedLockKeys[1], 'nested locks must have unique names');
    assert.equal(heldLocks.size, 0);
    assert.equal(audioStats.stopped, 1);
    assert.equal(audioStats.closed, 1);
    assert.equal(wakeLockReleases, 1);
    assert.equal(visCallbacks.some((v) => v.hidden === true && v.detail.backgroundGuardActive === true), true);

    const status = guard.getStatus();
    assert.equal(status.activeTasks, 0);
    assert.equal(status.wakeLockActive, false);
    assert.equal(status.audioKeepAliveActive, false);
    assert.equal(status.pendingTimers, 0);
  } finally {
    guard.dispose();
  }
});

test('renderLLMGraphAndCapturePNG never stalls when document.hidden=true and requestAnimationFrame is frozen', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="llmGraphCaptureContainer" style="display:none"></div></body></html>');
  const win = dom.window;

  // Simulate hidden tab + completely frozen requestAnimationFrame (never invokes cb!)
  Object.defineProperty(win.document, 'hidden', { configurable: true, get: () => true });
  Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  win.requestAnimationFrame = () => 999; // frozen 0 FPS in hidden tab
  win.cancelAnimationFrame = () => {};

  const ctx = vm.createContext({
    window: win,
    globalThis: win,
    document: win.document,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    Error,
    CustomEvent: win.CustomEvent,
    MessageChannel: globalThis.MessageChannel,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame
  });
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.setInterval = setInterval;
  win.clearInterval = clearInterval;

  vm.runInContext(BG_CODE, ctx, { filename: 'background-execution.js' });
  vm.runInContext(GRAPH_CODE, ctx, { filename: 'llm-graph-visualizer.js' });

  let fitCalls = 0;
  let redrawCalls = 0;
  let destroyedCount = 0;
  const mockVis = {
    DataSet: class { constructor(items) { this.items = items; } },
    Network: class {
      constructor(container) {
        const canvas = win.document.createElement('canvas');
        canvas.width = 200;
        canvas.height = 120;
        canvas.toDataURL = () => 'data:image/png;base64,HIDDEN_OK';
        container.appendChild(canvas);
      }
      once() { /* Simulate vis-network never firing afterDrawing/stabilizationIterationsDone in hidden tab */ }
      fit() { fitCalls++; }
      redraw() { redrawCalls++; }
      setOptions() {}
      destroy() { destroyedCount++; }
    }
  };
  ctx.vis = mockVis;
  win.vis = mockVis;

  const draft = {
    samples: [{ name: 'Sample_A', organism: 'Arabidopsis thaliana' }],
    protocols: [{ name: 'Extraction', steps: ['Grind tissue'] }]
  };

  const t0 = Date.now();
  const png = await win.Elab2ArcGraph.renderLLMGraphAndCapturePNG(draft, 'exp:1', 'llmGraphCaptureContainer', false);
  const dt = Date.now() - t0;

  assert.equal(png, 'data:image/png;base64,HIDDEN_OK');
  assert.ok(dt < 400, `Hidden-tab PNG capture must complete rapidly without waiting for 1500ms fallback (took ${dt}ms)`);
  assert.ok(fitCalls >= 1 && redrawCalls >= 1, 'must force synchronous fit + redraw before capturing');
  assert.equal(destroyedCount, 1, 'must destroy offscreen network after capture');

  win.Elab2ArcBackgroundGuard.dispose();
});

test('renderLLMGraphAndCapturePNG captures immediately when tab becomes hidden mid-stabilization', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="llmGraphCaptureContainer" style="display:none"></div></body></html>');
  const win = dom.window;

  let isHidden = false;
  Object.defineProperty(win.document, 'hidden', { configurable: true, get: () => isHidden });
  Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => (isHidden ? 'hidden' : 'visible') });

  const ctx = vm.createContext({
    window: win,
    globalThis: win,
    document: win.document,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    Error,
    CustomEvent: win.CustomEvent,
    MessageChannel: globalThis.MessageChannel
  });
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.setInterval = setInterval;
  win.clearInterval = clearInterval;

  vm.runInContext(BG_CODE, ctx, { filename: 'background-execution.js' });
  vm.runInContext(GRAPH_CODE, ctx, { filename: 'llm-graph-visualizer.js' });

  let destroyedCount = 0;
  const mockVis = {
    DataSet: class { constructor(items) { this.items = items; } },
    Network: class {
      constructor(container) {
        const canvas = win.document.createElement('canvas');
        canvas.width = 200;
        canvas.height = 120;
        canvas.toDataURL = () => 'data:image/png;base64,MID_HIDE_OK';
        container.appendChild(canvas);
      }
      once() { /* stabilization never completes because user hides tab */ }
      fit() {}
      redraw() {}
      setOptions() {}
      destroy() { destroyedCount++; }
    }
  };
  ctx.vis = mockVis;
  win.vis = mockVis;

  const draft = {
    samples: [{ name: 'S1' }, { name: 'S2' }],
    protocols: [{ name: 'Growth', steps: ['Incubate'] }]
  };

  const t0 = Date.now();
  const capturePromise = win.Elab2ArcGraph.renderLLMGraphAndCapturePNG(draft, 'exp:2', 'llmGraphCaptureContainer', false);

  // User switches tab 25ms after stabilization starts
  setTimeout(() => {
    isHidden = true;
    win.document.dispatchEvent(new win.Event('visibilitychange'));
  }, 25);

  const png = await capturePromise;
  const dt = Date.now() - t0;

  assert.equal(png, 'data:image/png;base64,MID_HIDE_OK');
  assert.ok(dt < 500, `Mid-stabilization tab hide must capture immediately instead of waiting 4000ms (took ${dt}ms)`);
  assert.equal(destroyedCount, 1);

  win.Elab2ArcBackgroundGuard.dispose();
});

test('yieldAsync yields via MessageChannel without depending on requestAnimationFrame', async () => {
  const { createBackgroundGuard } = loadBackgroundModule();
  const guard = createBackgroundGuard({
    Worker: null,
    Blob: null,
    URL: null,
    document: null,
    navigator: null,
    AudioContext: null
  });

  const order = [];
  const p = guard.yieldAsync().then(() => order.push('yielded'));
  order.push('sync');
  await p;
  assert.deepEqual(order, ['sync', 'yielded']);
  guard.dispose();
});
