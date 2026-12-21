// Drives the real elab2ARC web app in headless Chromium (Playwright), through the app's own
// URL-driven entry point (softRoute/executePreparedConversion in js/elab2arc-core20260504.js).
// No conversion logic is re-implemented here: every result comes from the code users run.
//
// Credential handling:
//  - tokens come from the environment, never from tool arguments;
//  - the browser navigates to the clean app URL; an init script (run before the app's own
//    scripts) writes the non-secret parameters into the address with history.replaceState,
//    where softRoute() reads them, saves the configured Git host in localStorage (so the
//    app does not ask the user to confirm the host of the link) and puts the two tokens
//    into the app's token store (localStorage): the app reads its tokens from there when
//    the link has none. So the tokens are never in a URL (or a Referer), never in a Cookie
//    header, and the MCP layer never sends them to the app's web host. (The app itself
//    still sends them where it must: eLabFTW, the Git host, and its configured CORS/Git
//    proxies as a fallback.);
//  - every text that leaves this module (results, errors, progress) goes through redact().
// Requests are only intercepted with URL-pattern routes: a function-predicate route, or a
// fulfilled main document, breaks the app's cross-origin preflighted eLabFTW calls (verified).

import { chromium } from 'playwright';

const NAVIGATION_TIMEOUT_MS = 120000;
const START_TIMEOUT_MS = 180000; // the app must have started (or rejected) the conversion by then
// Everything that is neither local nor one of the static CDNs.
const OFFLINE_BLOCK = /^https?:\/\/(?!(?:127\.0\.0\.1|localhost|\[::1\])(?:[:/]|$)|(?:cdn\.jsdelivr\.net|unpkg\.com|nfdi4plants\.github\.io)(?:[:/]|$))[^/]+/;

// Runs in the page before any app script (see the credential notes above).
function injectParameters({ base, query, tokens, datahubUrl, datahubApiSuffix }) {
  if (location.origin + location.pathname !== base) return;
  history.replaceState(null, '', `${base}?${query}${location.hash}`);
  // The app asks the user to confirm a Git host that a link wants to use, before it
  // stores it and sends the DataHUB token there. The host this driver is configured
  // with is the host the operator trusts, so it is saved here: the link then names
  // the host that is already saved and no confirmation dialog appears.
  if (datahubUrl) window.localStorage.setItem('datahubURL', datahubUrl);
  if (datahubApiSuffix) window.localStorage.setItem('datahubAPISuffix', datahubApiSuffix);
  // The app keeps its tokens in localStorage (the token store), never in a cookie:
  // a cookie is sent to the app's web host with every request.
  if (tokens.elabtoken) window.localStorage.setItem('elab2arc_elabtoken', tokens.elabtoken);
  if (tokens.datahubtoken) window.localStorage.setItem('elab2arc_datahubtoken', tokens.datahubtoken);
  // Defence in depth: an in-memory cookie jar that never reaches the network, so a
  // token that some code writes into a cookie still stays in the browser.
  const jar = new Map(Object.entries(tokens));
  Object.defineProperty(Document.prototype, 'cookie', {
    configurable: true,
    get() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; '); },
    set(text) {
      const [pair] = String(text).split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  });
}

export class Elab2ArcDriver {
  #browserPromise = null;
  #connectedViaCdp = false;
  #queue = Promise.resolve();
  #closing = false;
  #config;
  #log;

  /**
   * @param {object} config
   * @param {string} config.appUrl            URL of the elab2ARC app (index.html or its folder)
   * @param {string} config.elabUrl           eLabFTW API base, e.g. https://elab.example.org/api/v2/
   * @param {string} config.elabToken         eLabFTW API key
   * @param {string} config.datahubToken      DataHUB / GitLab / GitHub token
   * @param {string} [config.datahubUrl]      custom Git host base URL (default: the app's PLANTdataHUB)
   * @param {string} [config.datahubApiSuffix]
   * @param {string} [config.cdpUrl]          optional Chrome DevTools CDP URL (e.g. http://127.0.0.1:9222) to attach to user's running browser
   * @param {boolean} [config.offline]        abort every request that is not local or a static CDN GET
   * @param {string} [config.llmConsentGroup] app consent group to pre-grant for llm=true ('community' | 'together')
   * @param {number} [config.conversionTimeoutMs]
   * @param {(msg: string) => void} [log]     diagnostics sink (stderr in the server)
   */
  constructor(config, log = () => {}) {
    this.#config = { conversionTimeoutMs: 60 * 60 * 1000, ...config };
    this.#log = message => log(this.redact(message));
  }

  /** Removes tokens and LLM keys, also inside URLs (raw or percent-encoded), from any text. */
  redact(text) {
    let out = String(text ?? '');
    for (const secret of [this.#config.elabToken, this.#config.datahubToken, this.#config.llmKey]) {
      if (!secret) continue;
      for (const form of new Set([secret, encodeURIComponent(secret)])) out = out.split(form).join('***');
    }
    return out.replace(/((?:elab|datahub)token=)[^&#\s"']*/gi, '$1***');
  }

  async close() {
    this.#closing = true; // no new work may start a browser that would never be closed
    const pending = this.#browserPromise;
    this.#browserPromise = null;
    if (pending) {
      const b = await pending.catch(() => null);
      if (b) await b.close().catch(() => {});
    }
    this.#connectedViaCdp = false;
  }

  // One operation at a time: two concurrent conversions of the same ARC would race each other's
  // pushes (each then merges the other's commits or stops on overlap), and checks/conversions are cheap to serialise.
  #exclusive(task) {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => {});
    return run;
  }

  async #browser() {
    if (!this.#browserPromise) {
      const cdpUrl = String(this.#config.cdpUrl || '').trim();
      const launcher = cdpUrl
        ? chromium.connectOverCDP(cdpUrl).then(browser => {
            this.#connectedViaCdp = true;
            this.#log(`attached to user browser over CDP (${cdpUrl})`);
            return browser;
          })
        : chromium.launch({
            headless: true,
            // Allow HTTPS appUrl (e.g. https://nfdi4plants.org/elab2arc/) to reach local
            // OpenAI-compatible LLM endpoints (LM Studio / oMLX / Ollama on 127.0.0.1 / localhost).
            args: ['--disable-features=BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks']
          });

      this.#browserPromise = launcher.then(browser => {
        browser.on('disconnected', () => {
          this.#browserPromise = null;
          this.#connectedViaCdp = false;
        }); // relaunch / reconnect next time
        return browser;
      }, error => {
        this.#browserPromise = null;
        this.#connectedViaCdp = false;
        throw error;
      });
    }
    return this.#browserPromise;
  }

  async #newPage(signal) {
    if (this.#closing) throw new Error('the server is shutting down');
    if (signal?.aborted) throw new Error('cancelled by the client'); // e.g. while waiting in the queue
    const context = await (await this.#browser()).newContext({ serviceWorkers: 'block' });
    try {
      if (this.#config.llmConsentGroup) {
        const key = `llmCloudConsent_${this.#config.llmConsentGroup}`;
        await context.addInitScript(k => window.localStorage.setItem(k, 'true'), key);
      }
      if (this.#config.llmProvider || this.#config.llmUrl || this.#config.llmModel || this.#config.llmKey) {
        await context.addInitScript(({ provider, url, model, key }) => {
          try {
            // Prevent DOMContentLoaded first-run reset from overwriting local/custom provider back to 'dataplan'
            window.localStorage.setItem('llm-refreshed', 'true');
            // Local/custom providers do not send data to the cloud Community Server, but the app's
            // toggleTogetherAPIKeyField() still checks the default consent key on fresh profiles.
            if (provider === 'omlx' || provider === 'lmstudio' || provider === 'ollama' || provider === 'custom') {
              window.localStorage.setItem('llmCloudConsent_community', 'true');
            }
            if (provider) window.localStorage.setItem('llmApiProvider', provider);
            if (url) window.localStorage.setItem('llmCustomEndpoint', url);
            if (model) {
              window.localStorage.setItem('llmCustomModel', model);
              if (provider === 'omlx') window.localStorage.setItem('omlxModel', model);
              else if (provider === 'lmstudio') window.localStorage.setItem('lmstudioModel', model);
              else if (provider === 'ollama') window.localStorage.setItem('ollamaModel', model);
            }
            if (key) window.localStorage.setItem('togetherAPIKey', key);
          } catch (_) {}
        }, {
          provider: this.#config.llmProvider || '',
          url: this.#config.llmUrl || '',
          model: this.#config.llmModel || '',
          key: this.#config.llmKey || ''
        });
      }
      const page = await context.newPage();
      page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
      page.on('dialog', dialog => dialog.dismiss());
      page.on('pageerror', error => this.#log(`[page error] ${error.message}`));
      if (process.env.ELAB2ARC_MCP_DEBUG === '1') { // diagnostics: page console + failed requests
        page.on('console', msg => this.#log(`[page ${msg.type()}] ${msg.text().slice(0, 300)}`));
        page.on('requestfailed', r => this.#log(`[request failed] ${r.method()} ${r.url().slice(0, 150)} ${r.failure()?.errorText}`));
        page.on('response', r => { if (r.status() >= 400) this.#log(`[http ${r.status()}] ${r.url().slice(0, 150)}`); });
      }
      if (this.#config.offline) {
        await context.route(OFFLINE_BLOCK, route => {
          this.#log(`[offline] blocked ${route.request().method()} ${new URL(route.request().url()).origin}`);
          return route.abort();
        });
      }
      if (signal) signal.addEventListener('abort', () => context.close().catch(() => {}), { once: true });
      return { page, context };
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  #appBase() {
    const url = new URL(this.#config.appUrl);
    return `${url.origin}${url.pathname}`;
  }

  // Query string understood by softRoute(). Tokens are passed raw (the app does not decode
  // them; the server validated their characters); every other value is percent-encoded.
  #appUrl({ experiments = [], resources = [], targetPath, arcUrl, mode, incremental, llm, llmMode }) {
    const c = this.#config;
    const q = [`elabURL=${c.elabUrl}`]; // tokens travel in the token store, never in the URL
    if (experiments.length) q.push(`elabid=${experiments.join(',')}`);
    if (resources.length) q.push(`elabResourceid=${resources.join(',')}`);
    if (targetPath) q.push(`targetPath=${encodeURIComponent(targetPath)}`);
    if (arcUrl) q.push(`arcURL=${encodeURIComponent(arcUrl)}`);
    if (c.datahubUrl) q.push(`datahubURL=${encodeURIComponent(c.datahubUrl)}`);
    if (c.datahubApiSuffix) q.push(`datahubAPISuffix=${encodeURIComponent(c.datahubApiSuffix)}`);
    if (incremental !== undefined) q.push(`incrementalSync=${incremental ? 'true' : 'false'}`);
    if (llm !== undefined) q.push(`llmDatamap=${llm ? 'true' : 'false'}`);
    if (llmMode) q.push(`llmMode=${encodeURIComponent(llmMode)}`);
    if (mode === 'auto') q.push('autoConvert=true');
    if (mode === 'confirm') q.push('confirmConvert=true');
    return q.join('&');
  }

  // Opens the app with these parameters without sending them over the network.
  async #goto(page, params) {
    const base = this.#appBase();
    const tokens = { elabtoken: this.#config.elabToken, datahubtoken: this.#config.datahubToken };
    await page.addInitScript(injectParameters, {
      base,
      query: this.#appUrl(params),
      tokens,
      datahubUrl: this.#config.datahubUrl || '',
      datahubApiSuffix: this.#config.datahubApiSuffix || ''
    });
    await page.goto(`${base}#elabftw`, { waitUntil: 'domcontentloaded' });
  }

  // Visible toast texts: the app reports most failures this way.
  static async #toasts(page) {
    return page.evaluate(() => [...document.querySelectorAll('#toastContainer .toast')]
      .map(t => t.innerText.trim()).filter(Boolean)).catch(() => []);
  }

  // The app silently retries a rejected eLabFTW key with its public demo key; results would
  // then come from the demo notebook. Refuse instead.
  async #assertOwnKey(page) {
    const toasts = await Elab2ArcDriver.#toasts(page);
    if (toasts.some(t => /switched to test key/i.test(t))) {
      throw new Error('eLabFTW rejected ELABFTW_TOKEN (the app fell back to its demo key); check the token and ELABFTW_URL');
    }
  }

  async #withPage(signal, fn) {
    const { page, context } = await this.#newPage(signal);
    try {
      return await fn(page);
    } catch (error) {
      if (signal?.aborted) throw new Error('cancelled by the client');
      const toasts = await Elab2ArcDriver.#toasts(page);
      const detail = toasts.length ? ` (app said: ${toasts.slice(-2).join(' | ')})` : '';
      throw new Error(this.redact(`${error.message.split('\n')[0]}${detail}`));
    } finally {
      await context.close().catch(() => {});
    }
  }

  // Opens the app with ARC + selection preset but no conversion: the app shows its
  // "Confirm Prepared Conversion" dialog, which is declined like a user would.
  async #openPrepared(page, args) {
    await this.#goto(page, { ...args, mode: 'confirm' });
    const modal = page.locator('#confirmConvertModal');
    await modal.waitFor({ state: 'visible' });
    // Bootstrap ignores hide() while the modal's open transition is still running, so a
    // Cancel click during the fade-in is silently lost (seen as a 120 s wait). Click only
    // once the modal is fully shown.
    await page.waitForFunction(() => {
      const el = document.getElementById('confirmConvertModal');
      const instance = window.bootstrap?.Modal.getInstance(el);
      return el.classList.contains('show') && instance && !instance._isTransitioning;
    });
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await modal.waitFor({ state: 'hidden' });
    await this.#assertOwnKey(page);
  }

  /** Read-only: which recorded/selected entries are new, changed, unchanged, ... */
  checkChanges({ arcUrl, targetPath, experiments = [], resources = [], signal }) {
    return this.#exclusive(() => this.#withPage(signal, async page => {
      await this.#openPrepared(page, { arcUrl, targetPath, experiments, resources });
      const result = await page.evaluate(async () => {
        const r = await window.checkArcForChanges();
        if (!r) throw new Error(document.getElementById('syncCheckBody')?.innerText || 'check failed');
        return r;
      });
      await this.#assertOwnKey(page);
      return {
        rows: result.rows.map(row => {
          const fmtVal = v => v === undefined ? null : (typeof v === 'string' ? (v.length > 200 ? v.slice(0, 197) + '...' : v) : JSON.stringify(v));
          const changes = Array.isArray(row.changes) && row.changes.length
            ? row.changes.map(c => ({
                type: String(c.type || 'CHANGE'),
                path: String(c.path || ''),
                ...(c.oldValue !== undefined ? { oldValue: fmtVal(c.oldValue) } : {}),
                ...(c.newValue !== undefined ? { newValue: fmtVal(c.newValue) } : {})
              }))
            : undefined;
          return {
            entry: `${row.type} ${row.id}`,
            type: row.type,
            id: row.id,
            title: row.title ?? null,
            status: row.status,
            needs_conversion: row.needsConversion,
            arc_folder: row.record?.target ?? null,
            last_converted: row.record?.convertedAt ?? null,
            source_modified_at: row.sourceModifiedAt ?? row.record?.sourceModifiedAt ?? null,
            ...(changes ? { changes } : {}),
            ...(row.error ? { error: this.redact(row.error) } : {})
          };
        }),
        invalid_records: result.invalid
      };
    }));
  }

  /** Converts entries into the ARC (commit + push), optionally only new/changed ones. */
  convert({ arcUrl, targetPath, experiments = [], resources = [], onlyChanged = true, llm = false, llmMode = 'oneshot', onProgress, signal }) {
    return this.#exclusive(() => this.#withPage(signal, async page => {
      await this.#goto(page, { arcUrl, targetPath, experiments, resources, mode: 'auto', incremental: onlyChanged, llm, llmMode });
      const started = Date.now();
      let sawRunning = false;
      let lastLine = '';
      for (;;) {
        if (signal?.aborted) throw new Error('cancelled by the client');
        const state = await page.evaluate(() => ({
          result: window._lastConversionResult || null,
          running: Boolean(window._conversionRunning),
          attempts: window._conversionAttempts || 0,
          status: document.getElementById('detailedStatus')?.innerText || ''
        }));
        const line = this.redact(state.status.trim().split('\n').filter(Boolean).pop() || '');
        if (line && line !== lastLine && onProgress) onProgress(line);
        lastLine = line;
        sawRunning ||= state.running || state.attempts > 0;
        if (state.result) {
          await this.#assertOwnKey(page);
          return {
            converted: state.result.converted,
            skipped_unchanged: state.result.skippedUnchanged,
            failed: state.result.failed,
            ...(Array.isArray(state.result.agentReports) && state.result.agentReports.length
              ? { agent_report: state.result.agentReports }
              : {}),
            ...(state.result.error ? { error: this.redact(state.result.error) } : {}),
            status_log: state.status.trim().split('\n').filter(Boolean).slice(-40).map(l => this.redact(l))
          };
        }
        // The app validates before converting and returns early (with a toast) on bad input.
        if (sawRunning && !state.running) throw new Error('the app stopped without a result');
        if (!sawRunning && Date.now() - started > START_TIMEOUT_MS) throw new Error('the app did not start the conversion');
        if (Date.now() - started > this.#config.conversionTimeoutMs) {
          throw new Error(`conversion did not finish within ${this.#config.conversionTimeoutMs} ms; last status: ${line}`);
        }
        await page.waitForTimeout(1000);
      }
    }));
  }

  /** Read-only: clones the ARC in memfs and runs ARCtrl + structural ISA validation. */
  validateArcIsa({ arcUrl, targetPath, signal }) {
    return this.#exclusive(() => this.#withPage(signal, async page => {
      await this.#openPrepared(page, { arcUrl, targetPath });
      const result = await page.evaluate(async (tp) => {
        await window.checkArcForChanges();
        const arcName = String(tp || '').split('/').filter(Boolean)[0];
        if (!arcName) throw new Error('Could not determine ARC root folder from target_path');
        if (!window.Elab2ArcAgent || typeof window.Elab2ArcAgent.validateArcInMemfs !== 'function') {
          throw new Error('Elab2ArcAgent.validateArcInMemfs is not loaded in the app');
        }
        return window.Elab2ArcAgent.validateArcInMemfs({ repoRoot: `./${arcName}`, targetPath: tp });
      }, targetPath);
      await this.#assertOwnKey(page);
      return result;
    }));
  }

  /** Lists eLabFTW experiments (or resources) visible to the configured API key. */
  listEntries({ type = 'experiment', search = '', limit = 50, signal }) {
    return this.#exclusive(() => this.#withPage(signal, async page => {
      await this.#goto(page, { mode: 'none' });
      await page.waitForFunction(() => typeof window.fetchElabJSON === 'function' && document.getElementById('elabToken')?.value);
      const entries = await page.evaluate(async ({ type, search, limit }) => {
        const endpoint = type === 'resource' ? 'items' : 'experiments';
        const query = `${endpoint}?limit=${limit}&order=lastchange&sort=desc${search ? `&q=${encodeURIComponent(search)}` : ''}`;
        const token = document.getElementById('elabToken').value;
        const instance = document.getElementById('elabURLInput1').value;
        // fetchElabJSON is the app's own eLabFTW client (proxy fallback included)
        const list = await fetchElabJSON(token, query, instance);
        if (!Array.isArray(list)) throw new Error(`eLabFTW returned ${list?.statuscode ?? list?.code ?? 'no list'}`);
        return list.map(e => ({ id: e.id, title: e.title ?? null, modified_at: e.modified_at ?? null, owner: e.fullname ?? null }));
      }, { type, search, limit });
      await this.#assertOwnKey(page);
      return entries;
    }));
  }
}
