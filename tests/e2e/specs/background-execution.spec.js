// Playwright E2E suite verifying unpaused background-tab execution in real Chromium:
//   1. Real inline Blob Dedicated Web Worker initializes cleanly (workerActive: true)
//   2. Worker-backed setTimeout, setInterval, sleep, and MessageChannel yieldAsync run cleanly
//   3. Nested runWithBackgroundGuard calls acquire unique real navigator.locks without deadlock
//   4. Simulated hidden tab (document.hidden = true + frozen 0-FPS requestAnimationFrame):
//      - #tabHiddenWarning shows the background-running status notice and auto-hides on finish
//      - Real vis-network offscreen PNG capture completes rapidly without stalling on rAF
//      - Keep-alive leases (activeTasks, wakeLock, silent AudioContext, timers) release cleanly
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const filePath = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

let appSrv;
let appPort;

test.beforeAll(async () => {
  ({ server: appSrv, port: appPort } = await startStaticServer(APP_ROOT));
});

test.afterAll(async () => {
  if (appSrv) appSrv.close();
});

test('Background execution guard runs real Blob Web Worker, Web Locks, and hidden-tab PNG capture without stalling', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

  await page.goto(`http://127.0.0.1:${appPort}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.Elab2ArcBackgroundGuard && window.Elab2ArcGraph));

  const res = await page.evaluate(async () => {
    const guard = window.Elab2ArcBackgroundGuard;

    // 1. Verify Worker timers + MessageChannel yield
    const t0 = performance.now();
    await guard.sleep(30);
    const sleepMs = performance.now() - t0;
    const afterSleepStatus = guard.getStatus();

    let ticks = 0;
    const iv = guard.setInterval(() => { ticks++; }, 20);
    await guard.sleep(85);
    guard.clearInterval(iv);

    const yieldOrder = [];
    const yp = guard.yieldAsync().then(() => yieldOrder.push('yielded'));
    yieldOrder.push('sync');
    await yp;

    // 2. Simulate hidden tab + completely frozen requestAnimationFrame during guarded work
    let simHidden = false;
    const origHiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    const origVisDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    const origRaf = window.requestAnimationFrame;

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => simHidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (simHidden ? 'hidden' : 'visible') });
    window.requestAnimationFrame = () => 99999; // Simulate Chrome 0-FPS frozen rAF

    let warningVisibleWhileHidden = false;
    let activeCountInsideNested = 0;
    let workerActiveInside = false;
    let pngCaptureMs = 0;
    let pngPrefix = '';

    try {
      await guard.runWithBackgroundGuard('elabftw-convert', async () => {
        simHidden = true;
        document.dispatchEvent(new Event('visibilitychange'));

        const warnEl = document.getElementById('tabHiddenWarning');
        warningVisibleWhileHidden = Boolean(warnEl && !warnEl.classList.contains('d-none'));

        // Nested call with same taskName verifies unique real Web Lock keys (no deadlock)
        await guard.runWithBackgroundGuard('elabftw-convert', async () => {
          const st = guard.getStatus();
          activeCountInsideNested = st.activeTasks;
          workerActiveInside = st.workerActive;

          const draft = {
            samples: [
              { name: 'WT_Ctrl_1', organism: 'Arabidopsis thaliana' },
              { name: 'WT_Treated_1', organism: 'Arabidopsis thaliana' }
            ],
            protocols: [
              { name: 'RNA Extraction', steps: ['Grind leaf in liquid N2', 'Elute RNA in 50 uL water'] }
            ]
          };
          const capStart = performance.now();
          const png = await window.Elab2ArcGraph.renderLLMGraphAndCapturePNG(
            draft,
            'e2e-hidden-cap',
            'llmGraphCaptureContainer',
            false
          );
          pngCaptureMs = performance.now() - capStart;
          pngPrefix = typeof png === 'string' ? png.slice(0, 22) : '';
        });
      });
    } finally {
      window.requestAnimationFrame = origRaf;
      if (origHiddenDesc) Object.defineProperty(document, 'hidden', origHiddenDesc);
      else delete document.hidden;
      if (origVisDesc) Object.defineProperty(document, 'visibilityState', origVisDesc);
      else delete document.visibilityState;
    }

    const warnElAfter = document.getElementById('tabHiddenWarning');
    const warningHiddenAfterEnd = Boolean(warnElAfter && warnElAfter.classList.contains('d-none'));
    const finalStatus = guard.getStatus();
    const hintText = document.getElementById('tabVisibilityHint')?.textContent || '';

    return {
      sleepMs,
      workerSupported: afterSleepStatus.workerSupported,
      workerActiveAfterSleep: afterSleepStatus.workerActive,
      webLockSupported: afterSleepStatus.webLockSupported,
      ticks,
      yieldOrder,
      warningVisibleWhileHidden,
      warningHiddenAfterEnd,
      activeCountInsideNested,
      workerActiveInside,
      pngCaptureMs,
      pngPrefix,
      finalStatus,
      hintText
    };
  });

  expect(pageErrors).toEqual([]);
  expect(res.workerSupported).toBe(true);
  expect(res.workerActiveAfterSleep).toBe(true);
  expect(res.webLockSupported).toBe(true);
  expect(res.sleepMs).toBeGreaterThanOrEqual(20);
  expect(res.sleepMs).toBeLessThan(1000);
  expect(res.ticks).toBeGreaterThanOrEqual(2);
  expect(res.yieldOrder).toEqual(['sync', 'yielded']);
  expect(res.warningVisibleWhileHidden).toBe(true);
  expect(res.warningHiddenAfterEnd).toBe(true);
  expect(res.activeCountInsideNested).toBe(2);
  expect(res.workerActiveInside).toBe(true);
  expect(res.pngPrefix).toBe('data:image/png;base64,');
  expect(res.pngCaptureMs).toBeLessThan(1200);
  expect(res.finalStatus.activeTasks).toBe(0);
  expect(res.finalStatus.wakeLockActive).toBe(false);
  expect(res.finalStatus.audioKeepAliveActive).toBe(false);
  expect(res.finalStatus.pendingTimers).toBe(0);
  expect(res.hintText).toContain('Background-tab execution is enabled');
});
