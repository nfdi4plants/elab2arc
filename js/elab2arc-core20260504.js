// =============================================================================
// ELAB2ARC CORE
// Main application logic for converting eLabFTW experiments to ARCs
// =============================================================================

// =============================================================================
// CONFIGURATION & GLOBALS
// =============================================================================

var fs = window.FS.fs;
var elabJSON;
var statusInfo = "";
const version = "2025-12-04";
var blobb = [];
var conversionHistory = []; // Store last 5 conversions
var conversionStartTime = null; // Track when conversion starts
    var typeConfig = {
      Experiment: {
        displayName: 'Experiment',
        short: 'Exp',
        endpoint: 'experiments',
        idendpoint: 'experiments/',
        hasPreview: true,
      },
      Resource: {
        displayName: 'Resource',
        short: 'Res',
        endpoint: 'items',
        idendpoint: 'items/',
        hasPreview: true,
      },
      // Add more types here as needed
      /*
      Template: {
        displayName: 'Template',
        short: 'Temp',
        endpoint: 'templates',
        hasPreview: true
      }
      */
    };
    const detailedInfo = document.getElementById("detailedStatus");
    const filesChanged = document.getElementById("filesChanged");

    // =============================================================================
    // PROGRESS UPDATE THROTTLING
    // =============================================================================
    let lastProgressUpdate = 0;
    const PROGRESS_THROTTLE_MS = 1000; // Update at most once per second

    // =============================================================================
    // TOKEN STORE
    // The eLabFTW and DataHUB tokens used to be kept in cookies. The browser sends
    // a cookie to the app's own web host with every request, so the tokens left
    // the page on every page load; localStorage is never sent anywhere. The
    // "remember me" behaviour is unchanged: the tokens are still there on the next
    // visit, just not in a cookie.
    // =============================================================================
    const TOKEN_STORE_KEYS = {
      elabtoken: 'elab2arc_elabtoken',
      datahubtoken: 'elab2arc_datahubtoken'
    };

    const TokenStore = {
      /**
       * @param {string} name - 'elabtoken' or 'datahubtoken'
       * @returns {string} the stored token, or '' when there is none
       */
      get(name) {
        const key = TOKEN_STORE_KEYS[name];
        if (!key) return '';
        try {
          return window.localStorage.getItem(key) || '';
        } catch (error) {
          // No storage at all (private mode): the token is asked for again.
          console.warn('[TokenStore] The token cannot be read:', error);
          return '';
        }
      },

      /**
       * @param {string} name - 'elabtoken' or 'datahubtoken'
       * @param {string} value - the token; an empty value removes it
       */
      set(name, value) {
        const key = TOKEN_STORE_KEYS[name];
        if (!key) return;
        try {
          if (value) {
            window.localStorage.setItem(key, String(value));
          } else {
            window.localStorage.removeItem(key);
          }
        } catch (error) {
          console.warn('[TokenStore] The token cannot be stored:', error);
        }
      },

      /**
       * @param {string} name - 'elabtoken' or 'datahubtoken'
       */
      clear(name) {
        TokenStore.set(name, '');
      }
    };
    window.TokenStore = TokenStore;

    // =============================================================================
    // HELPER FUNCTIONS
    // =============================================================================

    // Helper to derive the Git commit history URL ("Trace Changes") from an ARC web URL
    function deriveTraceChangesUrl(url) {
      if (!url || typeof url !== 'string') return '';
      const clean = url.replace(/\.git$/, '').replace(/\/(-\/)?(tree|blob|commits?)\/.*$/, '').replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(clean)) return '';
      const isGitHub = /^https?:\/\/(www\.)?github\.com\//i.test(clean);
      return isGitHub ? `${clean}/commits/main` : `${clean}/-/commits/main`;
    }

    // Track the last ARC key so selecting a different ARC immediately resets View ARC
    let _lastSelectedArcKey = '';

    // Reset "View ARC" & "Trace Changes" buttons whenever a new/different ARC is selected
    function resetViewArcButton() {
      const btn = document.getElementById('viewArcBtn');
      if (btn) {
        delete btn.dataset.url;
        btn.disabled = true;
        btn.classList.add('disabled', 'd-none');
        btn.style.backgroundColor = '';
        btn.style.color = '';
        btn.style.borderColor = '';
      }
      const traceBtn = document.getElementById('traceChangesBtn');
      if (traceBtn) {
        delete traceBtn.dataset.url;
        traceBtn.disabled = true;
        traceBtn.classList.add('disabled', 'd-none');
        traceBtn.style.backgroundColor = '';
        traceBtn.style.color = '';
        traceBtn.style.borderColor = '';
      }
      window._lastConversionFileUrl = null;
      const postConvViewBtn = document.getElementById('postConvViewArcBtn');
      if (postConvViewBtn) {
        postConvViewBtn.disabled = true;
        postConvViewBtn.onclick = null;
      }
      const postConvSec = document.getElementById('postConversionSection');
      if (postConvSec) {
        postConvSec.classList.add('d-none');
      }
    }
    window.resetViewArcButton = resetViewArcButton;

    function notifyArcSelectionChanged(nextArcKey) {
      const normalized = String(nextArcKey || '').trim().replace(/\.git$/i, '').replace(/\/+$/, '');
      if (normalized !== _lastSelectedArcKey) {
        _lastSelectedArcKey = normalized;
        resetViewArcButton();
      }
    }

    // Helper to manage "View ARC" and "Trace Changes" button states
    function setViewArcBtnState(enabled, url = null, traceUrl = null) {
      const btn = document.getElementById('viewArcBtn');
      if (btn) {
        if (url) {
          btn.dataset.url = url;
        } else if (!enabled) {
          delete btn.dataset.url;
        }
        const canShow = Boolean(enabled && btn.dataset.url);
        btn.disabled = !canShow;
        btn.classList.toggle('disabled', !canShow);
        btn.classList.toggle('d-none', !canShow);
        if (canShow) {
          btn.style.backgroundColor = '#28a745';
          btn.style.color = 'white';
          btn.style.borderColor = '#28a745';
        } else {
          btn.style.backgroundColor = '';
          btn.style.color = '';
          btn.style.borderColor = '';
        }
      }
      const traceBtn = document.getElementById('traceChangesBtn');
      if (traceBtn) {
        if (!enabled && !url && !traceUrl) {
          delete traceBtn.dataset.url;
        } else {
          const resolvedTrace = traceUrl || deriveTraceChangesUrl(url || (btn && btn.dataset.url) || '');
          if (resolvedTrace) traceBtn.dataset.url = resolvedTrace;
        }
        const canEnable = Boolean(enabled && traceBtn.dataset.url);
        traceBtn.disabled = !canEnable;
        traceBtn.classList.toggle('disabled', !canEnable);
        traceBtn.classList.toggle('d-none', !canEnable);
        if (canEnable) {
          traceBtn.style.backgroundColor = '#0d6efd';
          traceBtn.style.color = 'white';
          traceBtn.style.borderColor = '#0d6efd';
        } else {
          traceBtn.style.backgroundColor = '';
          traceBtn.style.color = '';
          traceBtn.style.borderColor = '';
        }
      }
    }

    // =============================================================================
    // PROXY CONFIGURATION WITH FALLBACK
    // =============================================================================
    // NOTE: primary and backup are deliberately on different physical hosts
    // (primary: zap/[redacted-ip], backup: luxvps2/[redacted-ip]) so the
    // fallback is real host-level redundancy, not just a second domain
    // pointed at the same box. Both are wb-e.com (personal infra) - no more
    // cplantbox.com proxy usage anywhere in this app.
    //
    // Self-host awareness (added August 2026, see docker/TODOs.md): these
    // wb-e.com URLs are the maintainer's own infrastructure, not something a
    // self-hosted Docker deployment has access to. Only the two known
    // production origins get the real wb-e.com config, byte-for-byte
    // unchanged; every other origin (including a self-hosted `docker compose
    // up` on any host/port) gets same-origin relative paths that the bundled
    // docker/proxy service answers - see docker/web/nginx.conf for the
    // /_corsproxy//_gitproxy reverse-proxy locations. There's only one bundled
    // proxy container in self-host mode, so "backup" is the same URL as
    // "primary" there - harmless, matches the pre-existing fallback-to-backup
    // code path without erroring.
    // TEMPORARY LOCAL TESTING ONLY (added 2026-09-21, revert before committing):
    // 'http://localhost:8080' added so this local `python3 -m http.server 8080`
    // instance uses the real wb-e.com proxies (localhost:8080 is already on
    // their Origin allowlist) instead of the self-host same-origin
    // /_corsproxy//_gitproxy paths, which this plain static server doesn't
    // serve. Needed to exercise a real eLabFTW fetch + DataHub push end to
    // end against elab2arc_test for mobile-navbar testing.
    const PRODUCTION_ORIGINS = ['https://nfdi4plants.org', 'https://nfdi4plants.github.io', 'http://localhost:8080'];
    const IS_PRODUCTION_ORIGIN = PRODUCTION_ORIGINS.includes(window.location.origin);

    const proxyConfig = IS_PRODUCTION_ORIGIN ? {
      corsProxy: {
        primary: 'https://proxy.wb-e.com/',
        backup: 'https://proxy2.wb-e.com/',
        current: 'https://proxy.wb-e.com/',
        tryDirectFirst: true  // Try direct access before using proxy
      },
      gitProxy: {
        primary: 'https://gitproxy.wb-e.com',
        backup: 'https://gitproxy2.wb-e.com',
        current: 'https://gitproxy.wb-e.com'
      }
    } : {
      corsProxy: {
        primary: window.location.origin + '/_corsproxy/',
        backup: window.location.origin + '/_corsproxy/',
        current: window.location.origin + '/_corsproxy/',
        tryDirectFirst: true
      },
      gitProxy: {
        primary: window.location.origin + '/_gitproxy',
        backup: window.location.origin + '/_gitproxy',
        current: window.location.origin + '/_gitproxy'
      }
    };

    // Log CORS info message at application startup
    console.info('%c[elab2arc] Note: CORS errors in the console are normal and expected. The application automatically falls back to using a CORS proxy when direct access is blocked.', 'color: #888; font-style: italic;');

    function getCorsProxy() {
      return proxyConfig.corsProxy.current;
    }
    // Exposed so git-lfs-service.js (which loads before this file - see
    // index.html's script order) can read the current proxy lazily at call
    // time instead of hardcoding its own copy of the same URL.
    window.getCorsProxy = getCorsProxy;

    // Both LFS call sites in this file build a proxy URL by hand
    // (`${lfsProxy}/...`), so they need the trailing slash stripped first -
    // shared here instead of repeating the same .replace() at each call site.
    function getCorsProxyNoTrailingSlash() {
      return getCorsProxy().replace(/\/$/, '');
    }

    function getGitProxy() {
      const custom = localStorage.getItem('gitProxyURL');
      if (custom) return custom;
      return proxyConfig.gitProxy.current;
    }

    function switchToBackupProxy(proxyType) {
      if (proxyType === 'cors' && proxyConfig.corsProxy.current === proxyConfig.corsProxy.primary) {
        proxyConfig.corsProxy.current = proxyConfig.corsProxy.backup;
        console.warn('[Proxy] Switched CORS proxy to backup:', proxyConfig.corsProxy.current);
        showWarningToast('Switched to backup CORS proxy');
        return true;
      } else if (proxyType === 'git' && proxyConfig.gitProxy.current === proxyConfig.gitProxy.primary) {
        proxyConfig.gitProxy.current = proxyConfig.gitProxy.backup;
        console.warn('[Proxy] Switched Git proxy to backup:', proxyConfig.gitProxy.current);
        showWarningToast('Switched to backup Git proxy');
        return true;
      }
      return false;
    }

    async function fetchWithProxyFallback(url, options = {}) {
      // Helper to detect CORS errors - treat any TypeError as CORS error when in direct-first mode
      // since we're specifically checking if direct browser-to-API access works
      const isCorsError = (error) => {
        // CORS errors typically manifest as TypeError with various messages
        // When tryDirectFirst is enabled, assume TypeError = CORS block
        return error && error.name === 'TypeError';
      };

      // Step 1: Try direct fetch (no proxy) - if enabled
      const method = String(options.method || 'GET').toUpperCase();
      const isMutating = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
      if (proxyConfig.corsProxy.tryDirectFirst) {
        try {
          console.log('[fetchWithProxyFallback] Trying direct access:', url);
          const response = await fetch(url, options);
          if (response.ok) {
            console.log('[fetchWithProxyFallback] Direct access succeeded');
            return response;
          }
          // A real HTTP 4xx/5xx from a mutating request (e.g. POST /projects) means the
          // server WAS reached (no CORS block). Never replay it through the proxy, or a
          // partially-processed/non-idempotent POST can fail with HTTP 400 on the replay.
          if (isMutating && response.status >= 400) {
            console.log('[fetchWithProxyFallback] Direct mutating request returned HTTP', response.status, '- returning directly without replay');
            return response;
          }
          // If direct fetch got a response but not OK (e.g., 401, 404), proceed to proxy
          console.log('[fetchWithProxyFallback] Direct fetch returned non-OK status:', response.status);
        } catch (directError) {
          if (!isCorsError(directError)) {
            // Not a CORS error - rethrow immediately (e.g., network error, invalid URL)
            console.error('[fetchWithProxyFallback] Non-CORS error on direct fetch:', directError);
            throw directError;
          }
          // CORS error is expected - fall back to proxy silently
          console.log('[fetchWithProxyFallback] Direct access blocked (CORS), using proxy');
        }
      }

      // Step 2: Try primary CORS proxy
      const corsProxy = getCorsProxy();
      const fullUrl = corsProxy + url;

      // Add Origin header for CORS proxy (required for the origin-allowlist check)
      const proxyOptions = {
        ...options,
        headers: {
          ...options.headers,
          'Origin': window.location.origin
        }
      };

      try {
        console.log('[fetchWithProxyFallback] Trying primary proxy:', fullUrl);
        const response = await fetch(fullUrl, proxyOptions);
        if (!response.ok && response.status === 0) {
          throw new Error('CORS proxy failed');
        }
        return response;
      } catch (error) {
        // Step 3: Try backup CORS proxy
        if (switchToBackupProxy('cors')) {
          const backupUrl = getCorsProxy() + url;
          console.log('[fetchWithProxyFallback] Retrying with backup proxy:', backupUrl);
          return fetch(backupUrl, proxyOptions);
        }
        throw error;
      }
    }

    // =============================================================================
    // ARC README TEMPLATE
    // =============================================================================

    const arcReadmeText = `#   Project Title: [Your Project Title]

## Abstract

[Provide a concise summary of your research project.]

## Investigators

* [Name 1, Affiliation 1]
* [Name 2, Affiliation 2]
    ...

## Funding

[List funding sources and grant numbers.]

## Project Description

[Provide a detailed description of the research, including background, objectives, and methodology.]

## Data Overview

[Describe the types of data generated in this project.]

## ARC Structure

This ARC is organized as follows:

* **Studies:** Each study represents a specific experiment within the project.
* **Assays:** Each assay represents a specific technical analysis performed within a study.

## Studies

* [Study 1: *Descriptive Study Title 1*](./study1/README.md)
* [Study 2: *Descriptive Study Title 2*](./study2/README.md)
    ...

## License

CC BY 4.0

## Citations

[List relevant publications or datasets.]
`;

    // =============================================================================
    // TOAST NOTIFICATION SYSTEM
    // =============================================================================

    /**
     * Show a Bootstrap toast notification
     * The message is rendered as HTML, so it is escaped first: only the few
     * formatting tags the app uses itself (br, b, strong, em, code, i) survive.
     * @param {string} message - The message to display (raw text, not HTML)
     * @param {string} type - Type: 'success', 'danger', 'warning', 'info', 'primary'
     * @param {number} duration - Auto-hide delay in milliseconds (default: 5000, use 0 for no auto-hide)
     */
    function showToast(message, type = 'info', duration = 5000) {
      showToastHtml(formatMessageHtml(message), type, duration);
    }

    /**
     * Show a Bootstrap toast notification whose body is trusted markup.
     * Only for HTML that is written in this file (a literal or a constant of this
     * file); never for data that comes from eLabFTW, a git host or a link.
     * @param {string} trustedHtml - The HTML body of the toast
     * @param {string} type - Type: 'success', 'danger', 'warning', 'info', 'primary'
     * @param {number} duration - Auto-hide delay in milliseconds (default: 5000, use 0 for no auto-hide)
     */
    function showToastHtml(trustedHtml, type = 'info', duration = 5000) {
      const toastContainer = document.getElementById('toastContainer');
      if (!toastContainer) {
        console.error('Toast container not found');
        return;
      }

      // Create unique ID for this toast
      const toastId = 'toast-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);

      // Icon mapping
      const icons = {
        success: '✓',
        danger: '✗',
        warning: '⚠',
        info: 'ℹ',
        primary: '▸'
      };

      const icon = icons[type] || 'ℹ';

      // Create toast HTML
      const toastHTML = `
        <div id="${toastId}" class="toast align-items-center text-bg-${type} border-0" role="alert" aria-live="assertive" aria-atomic="true">
          <div class="d-flex">
            <div class="toast-body">
              <strong>${icon}</strong> ${trustedHtml}
            </div>
            <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
          </div>
        </div>
      `;

      // Add to container
      toastContainer.insertAdjacentHTML('beforeend', toastHTML);

      // Initialize and show toast
      const toastElement = document.getElementById(toastId);
      const bsToast = new bootstrap.Toast(toastElement, {
        autohide: duration > 0,
        delay: duration
      });

      // Remove from DOM after hidden
      toastElement.addEventListener('hidden.bs.toast', () => {
        toastElement.remove();
      });

      bsToast.show();
    }

    // Convenience functions for different toast types
    function showSuccessToast(message, duration = 5000) {
      showToast(message, 'success', duration);
    }

    function showErrorToast(message, duration = 8000) {
      showToast(message, 'danger', duration);
    }

    function showWarningToast(message, duration = 6000) {
      showToast(message, 'warning', duration);
    }

    function showInfoToast(message, duration = 5000) {
      showToast(message, 'info', duration);
    }

    // =============================================================================
    // FRIENDLY 401 UNAUTHORIZED HANDLER
    // =============================================================================

    // Retry counters to prevent infinite auto-jump loops
    const _401RetryState = {
      datahub: { count: 0, maxRetries: 2, lastReset: 0 },
      elabftw: { count: 0, maxRetries: 2, lastReset: 0 }
    };

    const ELABFTW_FALLBACK_API_KEY = '20-b8e2485c173f8d8f8893bc7806f37847625d0c922c4ff7cc6b9cecf10b34035f7a243366ccd50a659c9320';

    // Cache for edited eLabFTW preview bodies (keyed by elabid)
    window.elabEditedBodies = {};

    /**
     * Attempts to retry an eLabFTW request with the fallback test API key.
     * Updates the input field and the token store if fallback is used.
     * @param {string} currentToken - The token that just failed
     * @param {string} targetUrl - URL to fetch
     * @param {object} options - fetch options
     * @returns {Promise<Response|null>} - Fallback response or null if already using fallback
     */
    async function tryElabFallbackRequest(currentToken, targetUrl, options) {
      if (currentToken === ELABFTW_FALLBACK_API_KEY) return null;
      console.warn('[eLabFTW] Auth failed, trying fallback test token...');
      document.getElementById('elabToken').value = ELABFTW_FALLBACK_API_KEY;
      if (typeof saveTokenSettings === 'function') saveTokenSettings();
      const fallbackOptions = {
        ...options,
        headers: { ...options.headers, 'Authorization': ELABFTW_FALLBACK_API_KEY }
      };
      return await fetchWithProxyFallback(targetUrl, fallbackOptions);
    }

    /**
     * Reset 401 retry counter for a context (call on successful auth).
     * @param {string} context - 'datahub' or 'elabftw'
     */
    function reset401RetryCounter(context) {
      if (_401RetryState[context]) {
        _401RetryState[context].count = 0;
      }
    }

    /**
     * The "your token expired" message links to the documentation, so it needs
     * markup. The link target is a constant of this file and the wording is a
     * literal, so this markup is trusted; a custom message from a caller is not
     * and therefore goes through the escaping toast.
     */
    const TOKEN_DOCS_URL = 'https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/#create-an-personal-access-token-in-datahub';
    const TOKEN_DOCS_LINK_HTML = `<a href="${TOKEN_DOCS_URL}" target="_blank" rel="noopener noreferrer" class="text-dark fw-bold text-decoration-underline">How to create a personal access token</a>`;
    const EXPIRED_TOKEN_MESSAGES = {
      datahub: 'Your DataHUB token is expired or invalid. Please get a new token: ' + TOKEN_DOCS_LINK_HTML,
      elabftw: 'Your eLabFTW token is expired or invalid. Please get a new token: ' + TOKEN_DOCS_LINK_HTML,
    };

    function showExpiredTokenToast(context, customMessage) {
      if (customMessage) {
        showToast(customMessage, 'warning', 15000);
        return;
      }
      showToastHtml(EXPIRED_TOKEN_MESSAGES[context] || EXPIRED_TOKEN_MESSAGES.datahub, 'warning', 15000);
    }

    /**
     * Show a friendly unauthorized (401) notification with countdown and auto-retry.
     * Auto-jump is limited to maxRetries attempts to prevent infinite loops.
     * @param {string} context - 'datahub' or 'elabftw' - determines retry behavior
     * @param {string} [customMessage] - Optional override for the final warning message
     */
    function handleUnauthorized401(context, customMessage) {
      const state = _401RetryState[context] || _401RetryState.datahub;
      state.count++;

      const toastContainer = document.getElementById('toastContainer');
      if (!toastContainer) return;

      const label = context === 'elabftw' ? 'eLabFTW token' : 'DataHUB token';
      const canAutoRetry = state.count <= state.maxRetries;

      // A customized DataHub host (e.g. GitHub) with no explicit SSO URL configured has no
      // meaningful token page to auto-open - the default falls back to GitLab's SSO, which
      // bounces back without a token. Also rate-limit the auto-redirect itself: it's a
      // full-page navigation, so the in-memory _401RetryState above resets to 0 on every
      // bounce-back and never actually caps anything - a persistent (localStorage) cooldown
      // is needed to stop a real infinite loop, not just an in-memory counter.
      const DATAHUB_REDIRECT_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes
      const lastRedirectAt = parseInt(localStorage.getItem('datahubSSORedirectAt') || '0', 10);
      const redirectOnCooldown = (Date.now() - lastRedirectAt) < DATAHUB_REDIRECT_COOLDOWN_MS;
      const noMeaningfulSSOTarget = isCustomDatahub() && !localStorage.getItem('datahubSSOURL');
      const skipAutoRedirect = context === 'datahub' && (noMeaningfulSSOTarget || redirectOnCooldown);

      // If max retries exceeded, or there's nowhere useful to auto-redirect to, skip
      // countdown — just show the warning directly
      if (!canAutoRetry || skipAutoRedirect) {
        showExpiredTokenToast(context, customMessage);
        return;
      }

      // For eLabFTW, immediately switch to fallback test key without countdown
      if (context === 'elabftw') {
        document.getElementById('elabToken').value = ELABFTW_FALLBACK_API_KEY;
        if (typeof saveTokenSettings === 'function') {
          saveTokenSettings();
        }
        showToast(`Your ${label} is expired or invalid. Automatically switched to the test API key.`, 'warning', 15000);
        return;
      }

      // Show countdown toast with auto-jump (DataHub only)
      const toastId = 'toast-401-' + Date.now();
      const countdownId = 'countdown-' + toastId;

      const remaining = state.maxRetries - state.count + 1;
      const toastHTML = `
        <div id="${toastId}" class="toast align-items-center text-bg-warning border-0" role="alert" aria-live="assertive" aria-atomic="true" data-bs-autohide="false">
          <div class="d-flex">
            <div class="toast-body">
              <strong> ${label} expired.</strong> Opening token page in <strong id="${countdownId}">5</strong>s&hellip;
              <small class="ms-1">(retry ${state.count}/${state.maxRetries})</small>
            </div>
            <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
          </div>
        </div>
      `;

      toastContainer.insertAdjacentHTML('beforeend', toastHTML);
      const toastElement = document.getElementById(toastId);
      const bsToast = new bootstrap.Toast(toastElement, { autohide: false });
      bsToast.show();

      // Countdown from 5 to 0
      let seconds = 5;
      const countdownEl = document.getElementById(countdownId);

      const timer = setInterval(() => {
        seconds--;
        if (countdownEl) countdownEl.textContent = seconds;

        if (seconds <= 0) {
          clearInterval(timer);

          // Dismiss the countdown toast
          bsToast.hide();

          // Auto-retry based on context (DataHub only)
          if (context === 'datahub') {
            localStorage.setItem('datahubSSORedirectAt', String(Date.now()));
            handleGetTokenClick();
          }

          // Show final warning toast with guidance
          showExpiredTokenToast(context, customMessage);
        }
      }, 1000);
    }

    // =============================================================================
    // END TOAST NOTIFICATION SYSTEM
    // =============================================================================

    var turndownService = new TurndownService();
    var mainOrMaster = "main";
    turndownService.keep(['table']);
    const kblinkJSON = {
      home: "https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/",
      arc: "https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/#select-arc--start-conversion",
      token: "https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/#create-an-personal-access-token-in-datahub",
      elabftw: "https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/#select-elabftw-experimentresource",
      sideBySide: "https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/#select-elabftw-experimentresource"

    }

    // =============================================================================
    // SECURITY UTILITIES
    // =============================================================================

    /**
     * Sanitizes URLs by masking embedded credentials for safe logging
     * @param {string} url - URL that may contain credentials
     * @returns {string} - Sanitized URL with credentials masked
     */
    function sanitizeURLForLogging(url) {
      if (!url || typeof url !== 'string') return url;

      // Match pattern: //username:password@domain or //oauth2:token@domain
      // Replace with: //***:***@domain
      return url.replace(/\/\/([^:/@]+):([^@/]+)@/g, '//***:***@');
    }

    /**
     * Safe console logging that masks credentials in URLs
     * @param {string} message - Log message
     * @param {...any} args - Additional arguments (URLs will be sanitized)
     */
    function safeLog(message, ...args) {
      const sanitizedArgs = args.map(arg => {
        if (typeof arg === 'string' && (arg.includes('://') || arg.includes('@'))) {
          return sanitizeURLForLogging(arg);
        }
        return arg;
      });
      console.log(message, ...sanitizedArgs);
    }

    // =============================================================================
    // TOKEN VALIDATION UTILITIES
    // =============================================================================

    /**
     * Validates eLabFTW API token format
     * Expected format: optional {teamId}- prefix + hex string of 32+ characters
     * (eLabFTW shortened its keys to 32 hex chars, so length is checked loosely)
     * Example (older, prefixed): "20-b8e2485c173f8d8f8893bc7806f37847625d0c922c4ff7cc6b9cecf10b34035f7a243366ccd50a659c9320"
     * @param {string} token - eLabFTW API token to validate
     * @returns {Object} - { valid: boolean, warning: string }
     */
    function validateElabToken(token) {
      if (!token || typeof token !== 'string') {
        return { valid: false, warning: 'eLabFTW token is required' };
      }

      token = token.trim();

      // Check minimum length
      if (token.length < 10) {
        return { valid: false, warning: 'eLabFTW token is too short' };
      }

      // Check for expected format: optional teamId- prefix + hexstring
      const elabTokenPattern = /^(\d+-)?[a-f0-9]{32,}$/i;
      if (!elabTokenPattern.test(token)) {
        return { valid: false, warning: 'eLabFTW token format appears invalid (expected: hexstring, optionally prefixed by teamId-)' };
      }

      return { valid: true, warning: '' };
    }

    /**
     * Validates DataHub (GitLab) personal access token format
     * GitLab tokens are typically 20-26 alphanumeric characters with dashes/underscores
     * @param {string} token - DataHub token to validate
     * @returns {Object} - { valid: boolean, warning: string }
     */
    function validateDataHubToken(token) {
      if (!token || typeof token !== 'string') {
        return { valid: false, warning: 'DataHub token is required' };
      }

      token = token.trim();

      // Check minimum length
      if (token.length < 10) {
        return { valid: false, warning: 'DataHub token is too short' };
      }

      // Check for suspicious characters (should be alphanumeric + dash/underscore/dot)
      const gitlabTokenPattern = /^[a-zA-Z0-9_.-]+$/;
      if (!gitlabTokenPattern.test(token)) {
        return { valid: false, warning: 'DataHub token contains invalid characters' };
      }

      // Typical GitLab token length is 20-26 characters, warn if unusual
      if (token.length < 15) {
        return { valid: true, warning: 'DataHub token seems short (verify it is correct)' };
      }

      return { valid: true, warning: '' };
    }

    // =============================================================================
    // DATAHUB URL CONFIGURATION
    // =============================================================================

    // Default DataHub URLs
    const DEFAULT_DATAHUB_URL = 'https://git.nfdi4plants.org';
    const DEFAULT_DATAHUB_API_SUFFIX = '/api/v4';
    const DEFAULT_DATAHUB_SSO_URL = 'https://datahublogin.dataplan.top/auth/gitlab';

    /**
     * Check if DataHub URL is customized (not default)
     * @returns {boolean}
     */
    function isCustomDatahub() {
      const url = localStorage.getItem('datahubURL');
      return !!url && url !== DEFAULT_DATAHUB_URL;
    }

    /**
     * Normalize a DataHub base URL (a GitLab/GitHub host): no trailing slash and no
     * API suffix, so that the same host written in different ways compares equal.
     * @param {string} url
     * @returns {string}
     */
    function normalizeDatahubBaseURL(url) {
      return String(url || '').trim().replace(/\/$/, '').replace(/\/api\/v?\d*$/, '');
    }

    /**
     * Whether a URL that comes from a one-click link may be used as a DataHub host.
     *
     * A link-supplied host is written to localStorage and is used for every later
     * request, so it must not be able to point the DataHUB token at an arbitrary
     * host. Only https: is accepted; http: is accepted on the loopback addresses
     * only, for the local test servers. A URL with credentials is never accepted:
     * they would be stored and sent along with every request.
     * @param {string} value - the raw URL from the link
     * @returns {boolean}
     */
    function isSafeDatahubLinkUrl(value) {
      if (!value || typeof value !== 'string') return false;
      let parsed;
      try {
        parsed = new URL(value.trim());
      } catch (e) {
        return false;
      }
      if (parsed.username || parsed.password) return false;
      if (parsed.protocol === 'https:') return true;
      if (parsed.protocol === 'http:') {
        const host = parsed.hostname.toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
      }
      return false;
    }

    /**
     * Decide which Git host a one-click link may install.
     *
     * The default host and the host the user has already saved are trusted and are
     * taken over silently, as before. A link that wants any other host has to be
     * confirmed by the user, because the DataHUB token would be sent there from now
     * on. An unsafe URL is never taken, not even after a confirmation.
     * @param {Object} hosts
     * @param {string} hosts.linkHost - datahubURL from the link (may be empty)
     * @param {string} hosts.linkSso - datahubSSOURL from the link (may be empty)
     * @param {string} hosts.savedHost - the DataHub host saved in localStorage
     * @param {string} hosts.savedSso - the SSO URL saved in localStorage
     * @returns {{needsConfirmation: boolean, gitHost: string, ssoHost: string}}
     */
    function evaluateLinkDatahubHosts({ linkHost, linkSso, savedHost, savedSso }) {
      const gitHost = isSafeDatahubLinkUrl(linkHost) ? normalizeDatahubBaseURL(linkHost) : '';
      const ssoHost = isSafeDatahubLinkUrl(linkSso) ? String(linkSso).trim() : '';
      const currentHost = normalizeDatahubBaseURL(savedHost || DEFAULT_DATAHUB_URL);
      const currentSso = savedSso || DEFAULT_DATAHUB_SSO_URL;
      const hostChanges = !!gitHost && gitHost !== currentHost && gitHost !== DEFAULT_DATAHUB_URL;
      const ssoChanges = !!ssoHost && ssoHost !== currentSso && ssoHost !== DEFAULT_DATAHUB_SSO_URL;
      return { needsConfirmation: hostChanges || ssoChanges, gitHost, ssoHost };
    }

    /**
     * The host of an http(s) URL, lower-cased and with its port.
     * @param {string} url
     * @returns {string} the host, or '' when the value is not a usable http(s) URL
     */
    function getHttpUrlHost(url) {
      let parsed;
      try {
        parsed = new URL(String(url || '').trim());
      } catch (e) {
        return '';
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.host.toLowerCase();
    }

    /**
     * The host the repositories of a DataHub instance are cloned from.
     * GitHub's API base is https://api.github.com, but its repositories live on
     * https://github.com/<owner>/<repo>.git, so the clone host is github.com.
     * @param {string} datahubUrl - the DataHub base URL
     * @returns {string} the host, or '' when the base URL is not a usable http(s) URL
     */
    function getDatahubCloneHost(datahubUrl) {
      const host = getHttpUrlHost(datahubUrl);
      return host === 'api.github.com' ? 'github.com' : host;
    }

    /**
     * Whether a repository URL points at the Git host the app is talking to.
     * The DataHUB token is sent to the host of the repository when it is cloned
     * and pushed, so a repository on another host is not the host of this app.
     * @param {string} repoUrl - the repository URL
     * @param {string} datahubUrl - the active DataHub base URL
     * @returns {boolean}
     */
    function isSameDatahubHost(repoUrl, datahubUrl) {
      const repoHost = getHttpUrlHost(repoUrl);
      if (!repoHost) return false;
      return repoHost === getDatahubCloneHost(datahubUrl);
    }

    /**
     * Get the appropriate git proxy setting for isomorphic-git.
     * - Default DataHub: always use proxy (no direct attempt)
     * - Custom DataHub: check localStorage cache, try direct if not cached as 'proxy'
     * @returns {{ useProxy: boolean, cacheKey: string }}
     */
    function getGitProxyStrategy() {
      const url = getDatahubURL();
      const cacheKey = 'gitDirect_' + url.replace(/[^a-zA-Z0-9]/g, '_');

      // If a custom git proxy is configured, always use it (skip direct attempt)
      const customGitProxy = localStorage.getItem('gitProxyURL');
      if (customGitProxy) {
        console.log('[Git Proxy] Custom proxy configured:', customGitProxy);
        return { useProxy: true, cacheKey };
      }

      if (!isCustomDatahub()) {
        // Default DataHub: always proxy
        return { useProxy: true, cacheKey };
      }

      const cached = localStorage.getItem(cacheKey);
      if (cached === 'direct') {
        console.log('[Git Proxy] Cached: direct access works for', url);
        return { useProxy: false, cacheKey };
      }
      if (cached === 'proxy') {
        console.log('[Git Proxy] Cached: proxy required for', url);
        return { useProxy: true, cacheKey };
      }

      // No cache yet: will try direct first, caller handles fallback
      return { useProxy: false, cacheKey };
    }

    /**
     * Cache the git proxy result after a successful operation
     * @param {string} cacheKey
     * @param {'direct'|'proxy'} mode
     */
    function cacheGitProxyResult(cacheKey, mode) {
      localStorage.setItem(cacheKey, mode);
    }

    /**
     * Toggle custom DataHub settings visibility
     * @param {boolean} show - Whether to show custom settings
     */
    function toggleCustomDatahub(show) {
      const settings = document.getElementById('customDatahubSettings');
      if (settings) {
        settings.style.display = show ? 'block' : 'none';
      }
      if (!show) {
        // Reset to defaults
        localStorage.removeItem('datahubURL');
        localStorage.removeItem('datahubAPISuffix');
        localStorage.removeItem('datahubSSOURL');
        localStorage.removeItem('gitProxyURL');
        const urlInput = document.getElementById('datahubURLInput');
        const suffixInput = document.getElementById('datahubAPISuffixInput');
        const ssoInput = document.getElementById('datahubSSOInput');
        const proxyInput = document.getElementById('gitProxyInput');
        if (urlInput) urlInput.value = '';
        if (suffixInput) suffixInput.value = '';
        if (ssoInput) ssoInput.value = '';
        if (proxyInput) proxyInput.value = '';
      }
    }

    /**
     * Set and store DataHub base URL (e.g., https://gitlab.com)
     * Automatically strips /api/v4 if accidentally included
     * @param {string} url - GitLab base URL
     */
    function setDatahubBaseURL(url) {
      if (!url || url === 'null' || url === 'undefined') {
        localStorage.removeItem('datahubURL');
        console.log('[DataHub] Base URL reset to default');
        return;
      }

      // Normalize the URL (no trailing slash, no API suffix)
      const normalized = normalizeDatahubBaseURL(url);

      localStorage.setItem('datahubURL', normalized);
      console.log('[DataHub] Base URL set to:', normalized);

      // Update input field with normalized value
      const input = document.getElementById('datahubURLInput');
      if (input) {
        input.value = normalized;
      }
    }

    /**
     * Set and store DataHub API suffix (e.g., /api/v4)
     * Normalizes various input formats: "api/v4", "api/v4/", "/api/v4/", "/api/v4"
     * @param {string} suffix - API suffix
     */
    function setDatahubAPISuffix(suffix) {
      if (!suffix || suffix === 'null' || suffix === 'undefined') {
        localStorage.removeItem('datahubAPISuffix');
        console.log('[DataHub] API suffix reset to default');
        return;
      }

      // Normalize the suffix
      let normalized = suffix.trim();

      // Remove trailing slash
      normalized = normalized.replace(/\/$/, '');

      // Ensure suffix starts with /
      if (!normalized.startsWith('/')) {
        normalized = '/' + normalized;
      }

      localStorage.setItem('datahubAPISuffix', normalized);
      console.log('[DataHub] API suffix set to:', normalized);

      // Update input field with normalized value
      const input = document.getElementById('datahubAPISuffixInput');
      if (input) {
        input.value = normalized;
      }
    }

    /**
     * Set and store DataHub SSO URL
     * @param {string} url - SSO/Token URL
     */
    function setDatahubSSOURL(url) {
      if (!url || url === 'null' || url === 'undefined') {
        localStorage.removeItem('datahubSSOURL');
      } else {
        localStorage.setItem('datahubSSOURL', url);
      }
      console.log('[DataHub] SSO URL set to:', url || '(default)');
    }

    /**
     * Ask the user whether a one-click link may point the app at another Git host.
     *
     * The hosts are shown as text (never as markup) and the dialog can only be
     * answered with its two buttons: closing it any other way counts as a decline.
     * @param {string} gitHost - the Git host the link wants to use
     * @param {string} ssoHost - the SSO host the link wants to use
     * @param {string} [message] - the question to ask; the default names the Git host
     * @returns {Promise<boolean>} true when the user accepted the link's host
     */
    function confirmDatahubHostUsage(gitHost, ssoHost, message) {
      const modalEl = document.getElementById('datahubHostConfirmModal');
      const bodyEl = document.getElementById('datahubHostConfirmBody');
      const acceptBtn = document.getElementById('datahubHostAcceptBtn');
      const declineBtn = document.getElementById('datahubHostDeclineBtn');
      if (!modalEl || !bodyEl || !acceptBtn || !declineBtn || !window.bootstrap) {
        // Without a way to ask, the safe answer is "no": the saved host stays.
        console.warn('[DataHub] No confirmation dialog available, keeping the saved host');
        return Promise.resolve(false);
      }

      bodyEl.textContent = message || (`This link wants to use the Git host ${gitHost} (SSO: ${ssoHost}). ` +
        'Your DataHUB token will be sent there. Use it?');

      const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
      return new Promise(resolve => {
        let answered = false;
        const answer = (accepted) => {
          if (answered) return;
          answered = true;
          acceptBtn.removeEventListener('click', onAccept);
          declineBtn.removeEventListener('click', onDecline);
          modalEl.removeEventListener('hidden.bs.modal', onHidden);
          resolve(accepted);
        };
        const onAccept = () => { answer(true); modal.hide(); };
        const onDecline = () => { answer(false); modal.hide(); };
        const onHidden = () => answer(false); // closed by Escape or the backdrop
        acceptBtn.addEventListener('click', onAccept);
        declineBtn.addEventListener('click', onDecline);
        modalEl.addEventListener('hidden.bs.modal', onHidden);
        modal.show();
      });
    }

    /**
     * Set and store custom Git CORS proxy URL
     * @param {string} url - CORS proxy URL (e.g., http://localhost:8443)
     */
    function setGitProxyURL(url) {
      if (!url || url === 'null' || url === 'undefined') {
        localStorage.removeItem('gitProxyURL');
        console.log('[Proxy] Git proxy reset to default:', proxyConfig.gitProxy.current);
      } else {
        localStorage.setItem('gitProxyURL', url);
        console.log('[Proxy] Git proxy set to:', url);
      }
    }

    /**
     * Check if SSO URL is a manual token page (no automatic redirect)
     * Manual pages typically end with patterns like:
     * - /personal_access_tokens
     * - /user_settings/personal_access_tokens
     * - /profile/personal_access_tokens
     * @returns {boolean} True if it's a manual token page
     */
    function isManualTokenPage() {
      const ssoUrl = getDatahubSSOURL();
      const manualPatterns = [
        '/personal_access_tokens',
        '/user_settings/personal_access_tokens',
        '/profile/personal_access_tokens',
        '/-/profile/personal_access_tokens',
        '/settings/personal_access_tokens'
      ];
      return manualPatterns.some(pattern => ssoUrl.includes(pattern));
    }

    /**
     * Handle "get a token" button click
     * - For SSO services: redirect in same window (for token return)
     * - For manual token pages: open in new tab
     */
    function handleGetTokenClick() {
      const ssoUrl = getDatahubSSOURL();

      // The SSO URL ends up in the address bar of the browser and receives the
      // DataHUB token: only a real https address (or a local test server) may be
      // opened, never a javascript: or data: URL.
      if (!isSafeDatahubLinkUrl(ssoUrl)) {
        showErrorToast('The token URL of this Git host is not a valid https address and was not opened.');
        console.warn('[DataHub] Refused to open an unsafe SSO URL:', ssoUrl);
        return;
      }

      if (isManualTokenPage()) {
        // Open in new tab for manual token creation
        window.open(ssoUrl, '_blank');
        console.log('[DataHub] Opened token page in new tab:', ssoUrl);
      } else {
        // Redirect in same window for SSO with automatic token return
        window.location.href = ssoUrl;
        console.log('[DataHub] Redirecting to SSO:', ssoUrl);
      }
    }

    /**
     * Get DataHub base URL
     * @returns {string} GitLab base URL
     */
    function getDatahubURL() {
      let url = localStorage.getItem('datahubURL');
      if (!url) {
        url = DEFAULT_DATAHUB_URL;
      }
      return url;
    }

    /**
     * Get DataHub API suffix
     * @returns {string} API suffix (e.g., /api/v4)
     */
    function getDatahubAPISuffix() {
      let suffix = localStorage.getItem('datahubAPISuffix');
      if (!suffix) {
        suffix = DEFAULT_DATAHUB_API_SUFFIX;
      }
      return suffix;
    }

    /**
     * Get DataHub API URL (base URL + suffix)
     * @returns {string} Full GitLab (or GitHub) API URL
     */
    function getDatahubAPIURL() {
      // GitHub's API is unversioned at the host root (api.github.com/user, not
      // api.github.com/api/v4/user) - never append a suffix for it. This also
      // sidesteps setDatahubAPISuffix() treating an empty custom suffix as
      // "reset to the GitLab default /api/v4", which would otherwise make it
      // impossible to configure GitHub through the custom-instance panel.
      if (isGitHubHost()) {
        return getDatahubURL();
      }
      return getDatahubURL() + getDatahubAPISuffix();
    }

    /**
     * Whether the configured DataHub instance is GitHub rather than GitLab.
     * GitHub has no /projects endpoint - repo listing/creation go through /user/repos
     * with a different response shape, so callers branch on this.
     * @returns {boolean}
     */
    function isGitHubHost() {
      return getDatahubURL().includes('github.com');
    }

    /**
     * Short, protocol-free host label for user-facing messages (e.g.
     * "git.nfdi4plants.org" or "github.com"), so push/status messages read
     * correctly for any configured DataHub/GitLab/GitHub host instead of a
     * hardcoded "PLANTDataHUB" that was only ever true for the default host.
     * @param {string} [url] - repo or base URL; defaults to the configured DataHub URL
     * @returns {string}
     */
    function getShortHostLabel(url) {
      const target = url || getDatahubURL();
      try {
        return new URL(target).host;
      } catch (e) {
        return String(target || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      }
    }

    /**
     * Build a file/path-specific "View ARC" web URL, in whichever host's own URL
     * convention actually resolves. GitLab uses `/-/blob/<branch>/<path>`; GitHub's
     * equivalent has no `/-/` - it's just `/blob/<branch>/<path>`. Every "View ARC"
     * link that points at a specific file (not just the bare repo root) must go
     * through this, or it 404s on whichever host isn't the one it was hardcoded for.
     * @param {string} repoUrl - repo URL, with or without a trailing .git
     * @param {string} branch - branch name (e.g. "main" or "master")
     * @param {string} relativePath - path within the repo, no leading slash
     * @returns {string}
     */
    function buildRepoFileUrl(repoUrl, branch, relativePath) {
      const base = repoUrl.replace(/\.git$/, '');
      const sep = isGitHubHost() ? '/blob/' : '/-/blob/';
      return `${base}${sep}${branch}/${relativePath}`;
    }

    /**
     * Describe a token-permission failure (401/403) in host-aware, actionable terms.
     * Returns null for any other status, so callers can fall back to their own
     * more-specific guess (e.g. a real name-conflict message) for other cases.
     * @param {number} status - HTTP status code
     * @param {string} context - what the token was trying to do, e.g. "create a new ARC"
     * @returns {string|null}
     */
    function describeTokenPermissionError(status, context) {
      if (status === 401) {
        return `Your DataHub/GitHub token is invalid or expired. Please get a new token.`;
      }
      if (status === 403) {
        return isGitHubHost()
          ? `Your GitHub token doesn't have permission to ${context}. A fine-grained PAT needs "Contents: Read and write" (and, for creating new repos, "Administration: Read and write") explicitly granted for this repository.`
          : `Your DataHub/GitLab token doesn't have permission to ${context}. Check that it has at least the Developer role and the write_repository scope.`;
      }
      return null;
    }

    /**
     * Map a GitHub repo object (from /user/repos) onto the field names the rest
     * of the app already consumes from GitLab's /projects response shape.
     * @param {Object} repo - GitHub repo object
     * @returns {Object} GitLab-shaped project object
     */
    function mapGitHubRepoToProject(repo) {
      return {
        id: repo.id,
        name: repo.name,
        path_with_namespace: repo.full_name,
        http_url_to_repo: repo.clone_url,
        web_url: repo.html_url,
        visibility: repo.private ? 'private' : 'public',
        description: repo.description || ''
      };
    }

    /**
     * Get DataHub SSO URL
     * @returns {string} SSO/Token URL
     */
    function getDatahubSSOURL() {
      let url = localStorage.getItem('datahubSSOURL');
      if (!url) {
        url = DEFAULT_DATAHUB_SSO_URL;
      }
      return url;
    }

    /**
     * Validates Together.AI API key format
     * Together.AI keys typically start with specific prefix and have specific length
     * @param {string} key - Together.AI API key to validate
     * @returns {Object} - { valid: boolean, warning: string }
     */
    function validateTogetherAPIKey(key) {
      if (!key || typeof key !== 'string') {
        return { valid: false, warning: 'Together.AI API key is required' };
      }

      key = key.trim();

      // Check minimum length (API keys are typically 40+ characters)
      if (key.length < 20) {
        return { valid: false, warning: 'Together.AI API key is too short' };
      }

      // Check for alphanumeric characters (API keys shouldn't have spaces or special chars)
      const apiKeyPattern = /^[a-zA-Z0-9_-]+$/;
      if (!apiKeyPattern.test(key)) {
        return { valid: false, warning: 'Together.AI API key contains invalid characters' };
      }

      return { valid: true, warning: '' };
    }

    /**
     * Display inline warning message for a form field
     * @param {string} fieldId - ID of the input field
     * @param {string} message - Warning message to display
     * @param {string} type - 'warning' or 'error' (default: 'warning')
     */
    function showTokenWarning(fieldId, message, type = 'warning') {
      const inputElement = document.getElementById(fieldId);
      if (!inputElement) return;

      // Remove existing warning
      const existingWarning = inputElement.parentElement.querySelector('.token-validation-warning');
      if (existingWarning) {
        existingWarning.remove();
      }

      if (!message) return;  // No message, just clear warnings

      // Create warning element
      const warningDiv = document.createElement('div');
      warningDiv.className = `token-validation-warning alert alert-${type === 'error' ? 'danger' : 'warning'} alert-dismissible fade show mt-2`;
      warningDiv.role = 'alert';
      warningDiv.style.fontSize = '0.875rem';
      warningDiv.innerHTML = `
        <small><strong>${type === 'error' ? '⚠️ Error:' : '⚠️ Warning:'}</strong> ${message}</small>
        <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
      `;

      // Insert after the input's parent container
      inputElement.parentElement.appendChild(warningDiv);
    }


    /**
     * Syncs experiment and resource IDs between input fields and localStorage.
     * If a new list is provided, updates DOM and localStorage.
     * If not, reads from DOM and updates internal state.
     *
     * @param {Object} [newList] - Optional object containing elabExperimentid / elabResourceid arrays
     * @returns {Object} - Updated or existing elablist object
     */
    function elabListSync(newList) {
      const store = window.Elab2ArcSelection && window.Elab2ArcSelection.defaultStore;
      if (store) {
        if (newList) {
          return store.set(newList, { writeTextareas: true });
        }
        return store.readFromTextareas({ normalizeTextareas: false });
      }
      const expInput = document.getElementById("elabExperimentid");
      const resInput = document.getElementById("elabResourceid");
      const expInfo = document.getElementById("elabExpInfo");
      const resInfo = document.getElementById("elabResInfo");
      let elablist;
      if (newList) {
        expInput.value = ElabidToText(newList.elabExperimentid);
        resInput.value = ElabidToText(newList.elabResourceid);
        localStorage.setItem('elabid', JSON.stringify(newList));
        elablist = newList;
      } else {
        elablist = {
          elabExperimentid: textToElabid(expInput.value),
          elabResourceid: textToElabid(resInput.value)
        };
        localStorage.setItem('elabid', JSON.stringify(elablist));
      }
      expInfo.textContent = "Experiment IDs: " + expInput.value;
      resInfo.textContent = "Resource IDs: " + resInput.value;
      return elablist;
    }


    window.updateelabList = async (search) => {
      fillElabTable("?q=" + search + "&order=id&sort=des&limit=999&", "elabTable", "update");
    }


    const elabCheckSync = async () => {
      const store = window.Elab2ArcSelection && window.Elab2ArcSelection.defaultStore;
      if (store) {
        return store.syncWithTable({
          // Only fetch missing rows if the table already has rows or user has a token;
          // never silently drop valid IDs just because the table hasn't been loaded yet.
          pruneOnFetchError: false,
          fetchMissing: async (type, id) => {
            if (!window.typeConfig || !window.typeConfig[type]) return;
            const order = type === 'Experiment' ? 'last_activity_at' : 'id';
            await fillElabTable(`?q=${id}&order=${order}&sort=des&limit=999&`, "elabTable", "append", { [type]: window.typeConfig[type] }, id);
          },
          onMissingError: (type, id, error) => {
            showErrorToast(`Error: ${error}. ${type} No. ${id} could not be loaded into the table.`);
          }
        });
      }
      return elabListSync();
    }






    // Convert comma-separated text to unique ID array
    const textToElabid = (text) => {
      if (window.Elab2ArcSelection) return window.Elab2ArcSelection.parseIdText(text);
      return String(text || '').split(',')
        .map(item => item.trim())
        .filter(item => {
          const num = parseInt(item, 10);
          return item !== '' && !isNaN(num) && num > 0 && /^\d+$/.test(item);
        })
        .map(Number)
        .filter((item, index, self) => self.indexOf(item) === index);
    };
    // Convert array of IDs back to comma-separated text
    const ElabidToText = (arr) => {
      if (window.Elab2ArcSelection) return window.Elab2ArcSelection.formatIdText(arr);
      return (arr || []).filter(Boolean).join(',');
    };

    window.elabPreview = async (element) => {
      loading.show();

      // Ensure offcanvas is opened - use getOrCreateInstance to avoid multiple instances
      const offcanvasEl = document.getElementById('elabPreviewCanvas');
      if (offcanvasEl) {
        const offcanvas = bootstrap.Offcanvas.getOrCreateInstance(offcanvasEl);
        offcanvas.show();
      }

      // Get all required parameters using getParameters
      const { elabtoken, datahubtoken, instance, elabidList } = await getParameters();

      // Extract ID from dataset
      const elabid = element.dataset.id;

      // Save the current values
      saveTokens(elabtoken, datahubtoken, instance);

      // Load experiment/resource preview
      await window.loadExperiment(instance, elabid, elabtoken, element.dataset.type);

      loading.hide();
    };

    // =============================================================================
    // PRE-CONVERSION LLM GRAPH
    // Runs LLM extraction on the currently previewed experiment and visualizes
    // the resulting process graph as an interactive vis-network diagram.
    // =============================================================================
    // =============================================================================
    // UNIFIED LLM GRAPH HELPERS
    // =============================================================================

    /**
     * Normalize old-format LLM data and cache it.
     * @param {Object} llmData - Raw LLM response data
     * @param {string} cacheKey - Key for caching (usually elabid)
     * @param {string} assayId - Formatted assay ID
     * @param {string} title - Experiment title
     * @returns {Object} Normalized llmData
     */
    function normalizeAndCacheLLMData(llmData, cacheKey, assayId, title) {
      // Normalize old format (backward compatibility)
      if (llmData && !llmData.protocols && llmData.inputs) {
        console.log('[LLM Helper] Converting old LLM format to multi-protocol structure');
        llmData = {
          protocols: [{
            name: 'Main Protocol',
            description: '',
            inputs: llmData.inputs || [],
            parameters: llmData.parameters || [],
            outputs: llmData.outputs || []
          }]
        };
      }

      // Cache LLM data keyed by experiment ID for reuse
      // Preserve existing pngDataUrl so pre-conversion captures are not lost
      if (cacheKey) {
        if (!window._previewLLMCache) window._previewLLMCache = {};
        const existingPng = window._previewLLMCache[cacheKey] && window._previewLLMCache[cacheKey].pngDataUrl;
        window._previewLLMCache[cacheKey] = {
          llmData: JSON.parse(JSON.stringify(llmData)),
          assayId: assayId,
          title: title,
          timestamp: Date.now(),
          pngDataUrl: existingPng || null
        };
      }

      return llmData;
    }

    /**
     * Generate a self-contained interactive HTML file for the LLM graph.
     * @param {Object} llmData - Normalized LLM data
     * @param {string} title - Graph title
     * @returns {string} HTML content
     */
    function generateLLMGraphHTML(llmData, title) {
      const nodes = [];
      const edges = [];
      let nodeId = 0;
      const sampleNodeIds = {};
      const outputNodeIds = {};

      if (llmData.samples) {
        llmData.samples.forEach((sample, idx) => {
          const id = 'sample_' + idx;
          sampleNodeIds[sample.name] = id;
          const tooltipParts = [];
          if (sample.organism) tooltipParts.push('Organism: ' + sample.organism);
          if (sample.characteristics && sample.characteristics.length) {
            tooltipParts.push('Characteristics:\n' + sample.characteristics.map(c =>
              '• ' + c.category + ': ' + c.value + (c.unit ? ' ' + c.unit : '')
            ).join('\n'));
          }
          nodes.push({
            id: id, label: sample.name || 'Sample', shape: 'dot',
            color: { background: '#28a745', border: '#1e7e34' },
            font: { color: '#212529', size: 14, bold: true },
            title: tooltipParts.join('\n') || undefined, size: 20
          });
        });
      }

      const adHocNodeIds = {};

      if (llmData.protocols) {
        const resolvedInputs = (window.Elab2ArcISA && window.Elab2ArcISA.resolveProtocolInputs)
          ? window.Elab2ArcISA.resolveProtocolInputs(llmData)
          : null;
        llmData.protocols.forEach((protocol, pIdx) => {
          const pid = 'protocol_' + pIdx;
          // Reconcile inputs/outputs to one common, index-paired length -
          // the SAME reconciliation createProcessTable() applies when
          // building the xlsx (see reconcileProtocolIO() in
          // isa-generation-20260422-1145.js), so the graph and the xlsx
          // never disagree about which input produced which output.
          // Inputs are first resolved against upstream materials exactly as
          // the xlsx generation does (resolveProtocolInputs()).
          const linked = resolvedInputs ? { ...protocol, inputs: resolvedInputs[pIdx] } : protocol;
          const io = (window.Elab2ArcISA && window.Elab2ArcISA.reconcileProtocolIO)
            ? window.Elab2ArcISA.reconcileProtocolIO(linked)
            : { rowCount: 0, inputs: linked.inputs || [], outputs: linked.outputs || [] };

          const paramTooltip = protocol.parameters && protocol.parameters.length
            ? 'Parameters:\n' + protocol.parameters.map(p =>
                '• ' + p.name + ': ' + (Array.isArray(p.value) ? p.value.join(' | ') + ' (per row)' : (p.value || '-')) + (p.unit ? ' ' + p.unit : '')
              ).join('\n')
            : undefined;

          const paramLines = protocol.parameters && protocol.parameters.length
            ? protocol.parameters.map(p => `${p.name}: ${Array.isArray(p.value) ? p.value.join(' | ') + ' (per row)' : (p.value || '-')}${p.unit ? ' ' + p.unit : ''}`)
            : [];
          const labelText = paramLines.length
            ? [protocol.name || 'Protocol', '──────────', ...paramLines].join('\n')
            : (protocol.name || 'Protocol');

          nodes.push({
            id: pid, label: labelText, shape: 'box',
            color: { background: '#dbeafe', border: '#93c5fd' },
            font: { color: '#212529', size: 13, bold: true, multi: true },
            title: paramTooltip,
            margin: { top: 12, right: 15, bottom: 12, left: 15 },
            widthConstraint: { maximum: 320 }
          });

          if (io.inputs.length) {
            io.inputs.forEach((inputName) => {
              const sourceId = sampleNodeIds[inputName] || outputNodeIds[inputName] || adHocNodeIds[inputName];
              if (sourceId) {
                edges.push({ from: sourceId, to: pid, label: 'input', arrows: 'to', color: { color: '#6c757d' }, font: { color: '#212529', size: 10 } });
              } else {
                const adHocId = 'input_' + (nodeId++);
                adHocNodeIds[inputName] = adHocId;
                nodes.push({ id: adHocId, label: inputName, shape: 'ellipse', color: { background: '#6f42c1', border: '#59359a' }, font: { color: '#212529', size: 12 } });
                edges.push({ from: adHocId, to: pid, label: 'input', arrows: 'to', color: { color: '#6c757d' }, font: { color: '#212529', size: 10 } });
              }
            });
          }

          if (protocol.outputs) {
            io.outputs.forEach((outputName) => {
              let oid = outputNodeIds[outputName];
              if (!oid) {
                oid = 'output_' + (nodeId++);
                outputNodeIds[outputName] = oid;
                nodes.push({ id: oid, label: outputName, shape: 'diamond', color: { background: '#fd7e14', border: '#e56b0a' }, font: { color: '#212529', size: 12 }, size: 18 });
              }
              edges.push({ from: pid, to: oid, label: 'output', arrows: 'to', color: { color: '#6c757d' }, font: { color: '#212529', size: 10 } });
            });
          }

          // Direct, index-paired edges preserving the exact row-level
          // input->output correspondence that reconcileProtocolIO()/rule 6
          // guarantee. Without these, the hub edges above make a
          // one-input/two-output split visually indistinguishable from an
          // unrelated many-to-many fan, since every input edge and every
          // output edge only ever touches the shared protocol box - there's
          // no way to see, e.g., that BAS33_R1 specifically produced BOTH
          // BAS33_R1_1 and BAS33_R1_2 rather than some other combination.
          for (let i = 0; i < io.rowCount; i++) {
            const inputName = io.inputs[i];
            const outputName = io.outputs[i];
            if (!inputName || !outputName) continue;
            const sourceId = sampleNodeIds[inputName] || outputNodeIds[inputName] || adHocNodeIds[inputName];
            const targetId = outputNodeIds[outputName];
            if (sourceId && targetId && sourceId !== targetId) {
              edges.push({
                from: sourceId, to: targetId,
                dashes: true, arrows: 'to',
                color: { color: '#adb5bd', opacity: 0.55 }, width: 1,
                smooth: { type: 'curvedCW', roundness: 0.12 + (i % 4) * 0.06 },
                title: `Row ${i + 1} via "${protocol.name || 'Protocol'}": ${inputName} → ${outputName}`
              });
            }
          }
        });
      }

      const nodesJson = JSON.stringify(nodes);
      const edgesJson = JSON.stringify(edges);

      return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} — Protocol Graph</title>
<script src="https://unpkg.com/vis-network/standalone/umd/vis-network.min.js"></script>
<style>
  body { margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8f9fa; }
  h1 { margin: 0 0 12px; font-size: 1.4rem; color: #212529; }
  .subtitle { color: #6c757d; font-size: 0.9rem; margin-bottom: 16px; }
  #graph { width: 100%; height: 85vh; background: #fff; border: 1px solid #dee2e6; border-radius: 8px; }
  .legend { margin-top: 12px; display: flex; gap: 12px; flex-wrap: wrap; font-size: 0.85rem; }
  .legend span { display: inline-flex; align-items: center; gap: 4px; }
  .dot { width: 12px; height: 12px; border-radius: 50%; display: inline-block; }
  .box { width: 12px; height: 12px; border-radius: 2px; display: inline-block; }
  .diamond { width: 10px; height: 10px; transform: rotate(45deg); display: inline-block; }
  .dash { width: 16px; height: 0; border-top: 2px dashed #adb5bd; display: inline-block; }
</style>
</head>
<body>
<h1>🔮 ${title}</h1>
<div class="subtitle">Interactive protocol graph — scroll to zoom, drag to pan, hover for details.</div>
<div id="graph"></div>
<div class="legend">
  <span><span class="dot" style="background:#28a745;"></span> Sample</span>
  <span><span class="box" style="background:#dbeafe;border:1px solid #93c5fd;"></span> Protocol</span>
  <span><span class="diamond" style="background:#fd7e14;"></span> Output</span>
  <span><span class="dot" style="background:#6f42c1;"></span> Ad-hoc Input</span>
  <span><span class="dash"></span> Traces which input produced which output</span>
</div>
<script>
  const nodes = new vis.DataSet(${nodesJson});
  const edges = new vis.DataSet(${edgesJson});
  const container = document.getElementById('graph');
  const options = {
    layout: { hierarchical: { direction: 'LR', sortMethod: 'directed', levelSeparation: 200, nodeSpacing: 150 } },
    physics: { enabled: true, hierarchicalRepulsion: { centralGravity: 0, springLength: 150, springConstant: 0.01, nodeDistance: 150, damping: 0.09 }, solver: 'hierarchicalRepulsion' },
    interaction: { hover: true, tooltipDelay: 100, zoomView: true, dragView: true },
    nodes: { borderWidth: 2, shadow: true },
    edges: { width: 2, shadow: true, smooth: { type: 'cubicBezier', forceDirection: 'horizontal', roundness: 0.4 } }
  };
  new vis.Network(container, { nodes, edges }, options);
</script>
</body>
</html>`;
    }

    /**
     * Render LLM graph to a container and capture PNG.
     * Returns a Promise that resolves with the PNG data URL when captured.
     * @param {Object} llmData - Normalized LLM data
     * @param {string} cacheKey - Key to store PNG in cache
     * @param {string} containerId - vis-network container element ID
     * @param {boolean} visible - Whether the container should be visible
     * @returns {Promise<string|null>} PNG data URL or null
     */
    function renderLLMGraphAndCapturePNG(llmData, cacheKey, containerId, visible) {
      return new Promise((resolve) => {
        if (!llmData) {
          resolve(null);
          return;
        }

        const container = document.getElementById(containerId);
        if (!container) {
          console.warn('[LLM Helper] Graph container not found:', containerId);
          resolve(null);
          return;
        }

        container.style.display = 'block';
        const network = renderLLMGraph(llmData, containerId);

        let settled = false;

        const capture = (reason) => {
          if (settled) return;
          settled = true;
          try {
            // Force an immediate paint of the network's CURRENT node
            // positions before reading the canvas. Without this, capturing
            // on 'afterDrawing' alone fires on the very first paint - before
            // vis-network's hierarchical+physics layout has spread nodes
            // out - producing a non-blank but visually useless graph with
            // every node crushed into a near-vertical stack. Confirmed
            // against a real pushed PNG from a live conversion: the file
            // had real content (not blank/white) but every node sat within
            // a ~400px-wide column instead of spanning the full hierarchy.
            if (network && typeof network.redraw === 'function') {
              network.redraw();
            }
            const canvas = container.querySelector('canvas');
            if (!canvas || canvas.width < 10 || canvas.height < 10) {
              console.warn(`[LLM Helper] Cannot capture PNG for ${cacheKey} (${reason}): canvas missing or too small`);
              resolve(null);
              return;
            }
            const pngDataUrl = canvas.toDataURL('image/png');
            if (cacheKey && window._previewLLMCache && window._previewLLMCache[cacheKey]) {
              window._previewLLMCache[cacheKey].pngDataUrl = pngDataUrl;
            }
            console.log(`[LLM Helper] Captured graph PNG for ${cacheKey} (${reason}, ${pngDataUrl.length} chars)`);
            resolve(pngDataUrl);
          } catch (capErr) {
            console.warn('[LLM Helper] Could not capture graph PNG:', capErr);
            resolve(null);
          }
        };

        // Wait for vis-network's own 'stabilizationIterationsDone' event -
        // fired once the hierarchicalRepulsion physics has actually
        // converged on final node positions - rather than any fixed delay
        // or the first 'afterDrawing' paint (see the comment in capture()
        // above for why that undershoots). Verified live: for the real
        // 85318 dataset this fires in single-digit milliseconds and
        // produces node x/y ranges spanning the network the way the
        // hierarchical layout intends, instead of collapsing onto one axis.
        // The previous 'afterDrawing'-only approach was itself a fix for a
        // genuinely different failure mode (truly blank canvas when a
        // conversion runs in a backgrounded tab, since requestAnimationFrame
        // is throttled there) - that risk doesn't apply here:
        // 'stabilizationIterationsDone' is driven by vis-network's physics
        // loop, not rAF-gated painting, so it still fires even if the tab
        // never gets a paint tick; the redraw() above then forces the one
        // paint we actually need once positions are known. 15s fallback in
        // case stabilization somehow never fires (e.g. a vis-network
        // internals change).
        if (typeof document !== 'undefined' && document.hidden) {
          // Hidden tabs throttle timers/rAF; capture immediately via non-RAF yield so conversion never stalls.
          const yieldFn = window.Elab2ArcBackgroundGuard?.yieldAsync || (() => Promise.resolve());
          yieldFn().then(() => capture('hidden-tab-immediate'));
          setTimeout(() => capture('hidden-tab-fallback'), 2000);
        } else {
          if (network && typeof network.once === 'function') {
            network.once('stabilizationIterationsDone', () => capture('stabilized'));
          }
          setTimeout(() => capture('fallback-timeout'), 15000);
        }
      });
    }

    window.runPreviewLLM = async function() {
      // Auto-save any pending edits before running LLM analysis
      saveElabPreviewEdit();

      const btn = document.getElementById('preConvertLLMBtn');
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Analyzing...';
      }

      try {
        const data = window.elabJSON;
        if (!data) {
          showWarningToast('No experiment loaded. Please open an experiment preview first.');
          return;
        }

        // 1. Enable LLM switch
        const datamapSwitch = document.getElementById('enableDatamapSwitch');
        if (datamapSwitch) {
          datamapSwitch.checked = true;
          // Awaited: protocol text may only be sent once the privacy consent is decided.
          await toggleTogetherAPIKeyField();
          if (!datamapSwitch.checked) {
            showInfoToast('LLM preview cancelled: no consent for the selected cloud LLM provider.');
            return;
          }
        }

        // 2. Convert HTML body to markdown
        const protocolHTML = data.body || '';
        const markdown = turndownService.turndown(protocolHTML);

        // 3. Build metadata
        const assayId = (data.title || 'untitled').replace(/\//g, '|').replace(/[^a-zA-Z0-9_\-]/g, '_');
        const protocolMetadata = {
          assayId: assayId,
          protocolPath: `protocols/${assayId}.md`
        };

        // 4. Show modal with loading state
        const graphModalEl = document.getElementById('llmGraphModal');
        const graphModal = bootstrap.Modal.getOrCreateInstance(graphModalEl);
        document.getElementById('llmGraphLoading').classList.remove('d-none');
        document.getElementById('llmGraphError').classList.add('d-none');
        document.getElementById('llmGraphContainer').style.display = 'none';
        document.getElementById('llmGraphLegend').classList.add('d-none');

        // Prepare streaming output area in the modal so users can see progress
        const graphStream = document.getElementById('llmGraphStream');
        if (graphStream) {
          graphStream.textContent = '';
          graphStream.style.display = 'block';
        }
        if (window.Elab2ArcLLM && window.Elab2ArcLLM.clearLLMStream) {
          window.Elab2ArcLLM.clearLLMStream('llmGraphStream');
        }

        graphModal.show();

        // 5. Call LLM (redirect stream to the graph modal)
        let llmData = null;
        if (window.Elab2ArcLLM && window.Elab2ArcLLM.callTogetherAI) {
          llmData = await window.Elab2ArcLLM.callTogetherAI(markdown, false, protocolMetadata, { streamContainerId: 'llmGraphStream' });
          if (llmData && window.Elab2ArcAgent && typeof window.Elab2ArcAgent.verifyAndGroundDraftOntologies === 'function') {
            try {
              await window.Elab2ArcAgent.verifyAndGroundDraftOntologies(llmData);
            } catch (_) {}
          }
        } else {
          throw new Error('LLM service not available');
        }

        if (!llmData) {
          throw new Error('LLM extraction returned no data');
        }

        // 6. Normalize, cache, render graph, capture PNG
        llmData = normalizeAndCacheLLMData(llmData, data.id, assayId, data.title);
        await renderLLMGraphAndCapturePNG(llmData, data.id, 'llmGraphContainer', true);

        // Reveal the 🔮 graph button for this experiment in the table
        if (data.id) {
          const graphBtn = document.getElementById(`graphExp${data.id}`) || document.getElementById(`graphRes${data.id}`);
          if (graphBtn) graphBtn.classList.remove('d-none');
        }

        // Hide the stream container on success — the graph is ready
        const graphStreamAfter = document.getElementById('llmGraphStream');
        if (graphStreamAfter) graphStreamAfter.style.display = 'none';

      } catch (error) {
        console.error('[Preview LLM] Error:', error);
        document.getElementById('llmGraphLoading').classList.add('d-none');
        const errorEl = document.getElementById('llmGraphError');
        errorEl.classList.remove('d-none');
        errorEl.textContent = 'LLM extraction failed: ' + (error.message || error);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = '🔮 Pre-conversion with LLM';
        }
      }
    };

    /**
     * Re-open the LLM graph modal for a given experiment ID using cached data.
     */
    window.openPreviewGraph = async function(experimentId) {
      // Try to find the experiment data if not already loaded
      if (!window._previewLLMCache || !window._previewLLMCache[experimentId]) {
        showWarningToast('No pre-conversion graph available. Please preview the experiment first and run LLM analysis.');
        return;
      }

      const cache = window._previewLLMCache[experimentId];
      const graphModalEl = document.getElementById('llmGraphModal');
      const graphModal = bootstrap.Modal.getOrCreateInstance(graphModalEl);

      document.getElementById('llmGraphLoading').classList.add('d-none');
      document.getElementById('llmGraphError').classList.add('d-none');
      document.getElementById('llmGraphStream').style.display = 'none';
      document.getElementById('llmGraphContainer').style.display = 'block';
      document.getElementById('llmGraphLegend').classList.remove('d-none');

      renderLLMGraph(cache.llmData);
      graphModal.show();
    };

    window.openLlmProcessGraphFromData = function (llmData, titleLabel = '') {
      if (!llmData || typeof llmData !== 'object') {
        if (typeof showWarningToast === 'function') showWarningToast('Invalid agentic extraction JSON for process graph.');
        return;
      }
      const graphModalEl = document.getElementById('llmGraphModal');
      if (!graphModalEl) return;
      const titleEl = document.getElementById('llmGraphModalLabel');
      if (titleEl) {
        titleEl.textContent = titleLabel
          ? `🔮 Agentic Process Graph — ${titleLabel}`
          : '🔮 LLM Pre-conversion Process Graph';
      }
      const loadingEl = document.getElementById('llmGraphLoading');
      const errorEl = document.getElementById('llmGraphError');
      const streamEl = document.getElementById('llmGraphStream');
      const containerEl = document.getElementById('llmGraphContainer');
      const legendEl = document.getElementById('llmGraphLegend');
      if (loadingEl) loadingEl.classList.add('d-none');
      if (errorEl) errorEl.classList.add('d-none');
      if (streamEl) streamEl.style.display = 'none';
      if (containerEl) containerEl.style.display = 'block';
      if (legendEl) legendEl.classList.remove('d-none');

      // Hide folderModal first so Bootstrap backdrops don't collide
      const folderModalEl = document.getElementById('folderModal');
      const folderInst = folderModalEl && window.bootstrap?.Modal ? bootstrap.Modal.getInstance(folderModalEl) : null;
      if (folderInst) folderInst.hide();

      const graphModal = bootstrap.Modal.getOrCreateInstance(graphModalEl);
      graphModal.show();
      setTimeout(() => {
        try {
          renderLLMGraph(llmData);
        } catch (err) {
          console.error('[Process Graph] Render failed:', err);
          if (errorEl) {
            errorEl.textContent = `Could not render process graph: ${err.message || err}`;
            errorEl.classList.remove('d-none');
          }
        }
      }, 150);
    };

    function renderLLMGraph(llmData, targetContainerId = 'llmGraphContainer') {
      const container = document.getElementById(targetContainerId);
      const nodes = new vis.DataSet([]);
      const edges = new vis.DataSet([]);

      let nodeId = 0;
      const sampleNodeIds = {};
      const outputNodeIds = {};
      const protocolNodeIds = {};
      const adHocNodeIds = {};

      // --- Create sample nodes ---
      if (llmData.samples) {
        llmData.samples.forEach((sample, idx) => {
          const id = `sample_${idx}`;
          sampleNodeIds[sample.name] = id;
          const tooltipParts = [];
          if (sample.organism) tooltipParts.push(`Organism: ${sample.organism}`);
          if (sample.characteristics && sample.characteristics.length) {
            tooltipParts.push('Characteristics:<br>' + sample.characteristics.map(c =>
              `• ${c.category}: ${c.value}${c.unit ? ' ' + c.unit : ''}`
            ).join('<br>'));
          }
          nodes.add({
            id: id,
            label: sample.name || 'Sample',
            shape: 'dot',
            color: { background: '#28a745', border: '#1e7e34' },
            font: { color: '#212529', size: 14, bold: true },
            title: tooltipParts.join('<br>') || undefined,
            size: 20
          });
        });
      }

      // --- Create protocol nodes and edges ---
      if (llmData.protocols) {
        const resolvedInputs = (window.Elab2ArcISA && window.Elab2ArcISA.resolveProtocolInputs)
          ? window.Elab2ArcISA.resolveProtocolInputs(llmData)
          : null;
        llmData.protocols.forEach((protocol, pIdx) => {
          const pid = `protocol_${pIdx}`;
          protocolNodeIds[protocol.name] = pid;

          // Reconcile inputs/outputs to one common, index-paired length -
          // the SAME reconciliation createProcessTable() applies when
          // building the xlsx (see reconcileProtocolIO() in
          // isa-generation-20260422-1145.js), so the graph and the xlsx
          // never disagree about which input produced which output.
          // Inputs are first resolved against upstream materials exactly as
          // the xlsx generation does (resolveProtocolInputs()).
          const linked = resolvedInputs ? { ...protocol, inputs: resolvedInputs[pIdx] } : protocol;
          const io = (window.Elab2ArcISA && window.Elab2ArcISA.reconcileProtocolIO)
            ? window.Elab2ArcISA.reconcileProtocolIO(linked)
            : { rowCount: 0, inputs: linked.inputs || [], outputs: linked.outputs || [] };

          // Build multiline label: name + separator + parameters
          const paramLines = protocol.parameters && protocol.parameters.length
            ? protocol.parameters.map(p =>
                `${p.name}: ${Array.isArray(p.value) ? p.value.join(' | ') + ' (per row)' : (p.value || '-')}${p.unit ? ' ' + p.unit : ''}`
              )
            : [];
          const labelText = paramLines.length
            ? [protocol.name || 'Protocol', '──────────', ...paramLines].join('\n')
            : (protocol.name || 'Protocol');

          // Build plain-text tooltip (vis-network title does not render HTML)
          const paramTooltip = protocol.parameters && protocol.parameters.length
            ? 'Parameters:\n' + protocol.parameters.map(p =>
                `  ${p.name}: ${Array.isArray(p.value) ? p.value.join(' | ') + ' (per row)' : (p.value || '-')}${p.unit ? ' ' + p.unit : ''}`
              ).join('\n')
            : undefined;

          nodes.add({
            id: pid,
            label: labelText,
            shape: 'box',
            color: { background: '#dbeafe', border: '#93c5fd' },
            font: { color: '#212529', size: 13, bold: true, multi: true, face: 'Segoe UI, Roboto, Helvetica, Arial, sans-serif' },
            title: paramTooltip,
            margin: { top: 12, right: 15, bottom: 12, left: 15 },
            widthConstraint: { maximum: 320 }
          });

          // Inputs → Protocol
          if (io.inputs.length) {
            io.inputs.forEach((inputName) => {
              const sourceId = sampleNodeIds[inputName] || outputNodeIds[inputName] || adHocNodeIds[inputName];
              if (sourceId) {
                edges.add({
                  from: sourceId,
                  to: pid,
                  label: 'input',
                  arrows: 'to',
                  color: { color: '#6c757d' },
                  font: { color: '#212529', size: 10 }
                });
              } else {
                // Create ad-hoc input node if not seen before
                const adHocId = `input_${nodeId++}`;
                adHocNodeIds[inputName] = adHocId;
                nodes.add({
                  id: adHocId,
                  label: inputName,
                  shape: 'ellipse',
                  color: { background: '#6f42c1', border: '#59359a' },
                  font: { color: '#212529', size: 12 }
                });
                edges.add({
                  from: adHocId,
                  to: pid,
                  label: 'input',
                  arrows: 'to',
                  color: { color: '#6c757d' },
                  font: { color: '#212529', size: 10 }
                });
              }
            });
          }

          // Protocol → Outputs
          if (protocol.outputs) {
            io.outputs.forEach((outputName) => {
              let oid = outputNodeIds[outputName];
              if (!oid) {
                oid = `output_${nodeId++}`;
                outputNodeIds[outputName] = oid;
                nodes.add({
                  id: oid,
                  label: outputName,
                  shape: 'diamond',
                  color: { background: '#fd7e14', border: '#e56b0a' },
                  font: { color: '#212529', size: 12 },
                  size: 18
                });
              }
              edges.add({
                from: pid,
                to: oid,
                label: 'output',
                arrows: 'to',
                color: { color: '#6c757d' },
                font: { color: '#212529', size: 10 }
              });
            });
          }

          // Direct, index-paired edges preserving the exact row-level
          // input->output correspondence that reconcileProtocolIO()/rule 6
          // guarantee. Without these, the hub edges above make a
          // one-input/two-output split visually indistinguishable from an
          // unrelated many-to-many fan, since every input edge and every
          // output edge only ever touches the shared protocol box - there's
          // no way to see, e.g., that BAS33_R1 specifically produced BOTH
          // BAS33_R1_1 and BAS33_R1_2 rather than some other combination.
          for (let i = 0; i < io.rowCount; i++) {
            const inputName = io.inputs[i];
            const outputName = io.outputs[i];
            if (!inputName || !outputName) continue;
            const sourceId = sampleNodeIds[inputName] || outputNodeIds[inputName] || adHocNodeIds[inputName];
            const targetId = outputNodeIds[outputName];
            if (sourceId && targetId && sourceId !== targetId) {
              edges.add({
                from: sourceId, to: targetId,
                dashes: true, arrows: 'to',
                color: { color: '#adb5bd', opacity: 0.55 }, width: 1,
                smooth: { type: 'curvedCW', roundness: 0.12 + (i % 4) * 0.06 },
                title: `Row ${i + 1} via "${protocol.name || 'Protocol'}": ${inputName} → ${outputName}`
              });
            }
          }
        });
      }

      // Layout hint: use hierarchical layout for left-to-right flow
      const options = {
        layout: {
          hierarchical: {
            direction: 'LR',
            sortMethod: 'directed',
            levelSeparation: 200,
            nodeSpacing: 150
          }
        },
        physics: {
          enabled: true,
          hierarchicalRepulsion: {
            centralGravity: 0.0,
            springLength: 150,
            springConstant: 0.01,
            nodeDistance: 150,
            damping: 0.09
          },
          solver: 'hierarchicalRepulsion'
        },
        interaction: {
          hover: true,
          tooltipDelay: 100,
          zoomView: true,
          dragView: true
        },
        nodes: {
          borderWidth: 2,
          shadow: true
        },
        edges: {
          width: 2,
          shadow: true,
          smooth: { type: 'cubicBezier', forceDirection: 'horizontal', roundness: 0.4 }
        }
      };

      container.innerHTML = '';
      const network = new vis.Network(container, { nodes, edges }, options);

      const loadingEl = document.getElementById('llmGraphLoading');
      if (loadingEl) loadingEl.classList.add('d-none');
      container.style.display = 'block';
      const legendEl = document.getElementById('llmGraphLegend');
      if (legendEl) legendEl.classList.remove('d-none');

      return network;
    }


    // const startStepByStep= async ()=>{
    //   document.getElementById("ftwBtn").click();
    //   loading.show();
    //   const datahubToken = document.getElementById("datahubToken").value;
    //   const elabToken = document.getElementById("elabToken").value;
    //   const instance = window.localStorage.getItem('instance');
    //   const elablist = elabListSync();
    //   const elabid = elablist.elabExperimentid;
    //   saveTokens( elabToken, datahubToken, instance);
    //   const id = await fetchUser(datahubToken);
    //   if (id){
    //   //document.getElementById("usernameInput").value = id.username;
    //   await fetchUserProjects(id.username, datahubToken) 
    //   loading.hide();
    // }
    //   else{
    //     return;
    //   }

    //  await loadExperiment(instance, elabid, elabToken);


    //  //const checkbox = document.getElementById("multiElabSwitch");
    //    // multiElabSelect(checkbox); 

    // }

    // Function to check connection to eLabFTW API
    async function checkElabFTWConnection() {
      // A brand-new session has no "elabid" key in localStorage yet - JSON.parse(null)
      // returns null, and null.elabExperimentid would throw before this function ever
      // reaches its own try/catch. Fall back to an empty selection instead.
      const elabid = (window.Elab2ArcSelection && window.Elab2ArcSelection.defaultStore)
        ? window.Elab2ArcSelection.defaultStore.loadFromStorage()
        : (() => {
            try {
              const storedElabid = localStorage.getItem("elabid");
              return storedElabid ? JSON.parse(storedElabid) : { elabExperimentid: [], elabResourceid: [] };
            } catch (_) {
              return { elabExperimentid: [], elabResourceid: [] };
            }
          })();
      const params = await getParameters(elabid.elabExperimentid, elabid.elabResourceid);
      // const elabtoken = document.getElementById("elabToken").value;
      // const datahubtoken = document.getElementById("datahubToken").value;
      // const instance = document.getElementById("elabURLInput").value;

      // Same principle as checkGitLabConnection(): this also runs unconditionally on
      // every page load. No token configured yet isn't a failure - skip silently
      // rather than switching to the fallback test key and toasting about it.
      if (!params.elabtoken) {
        return false;
      }

      try {
        const response = await fetchElabJSON(params.elabtoken, "users", params.instance);

        console.log('ElabFTW API Status Code:', response.statuscode);

        if (response.statuscode == 200) {
          document.getElementById("elabFTWCheck").innerHTML = "&#127760;";
          await fillElabTable();
          await elabCheckSync();
          console.log('✅ Successfully connected to eLabFTW API');
          return true;
        } else {
          document.getElementById("elabFTWCheck").innerHTML = "&#10060;";
          console.error('❌ eLabFTW API returned an error:', response.statuscode);
          handleUnauthorized401('elabftw');
          return false;
        }
      } catch (error) {
        document.getElementById("elabFTWCheck").innerHTML = "&#128680;";
        console.error('🚨 Failed to connect to eLabFTW API:', error.message);
        return false;
      }
    }

    window.updateARCList = async (search) => {
      const { elabtoken, datahubtoken, instance, elabidList } = await getParameters();
      // Fetch user info
      const id = await fetchUser(datahubtoken);
      // Plain offset pagination (page=N), not GitLab's keyset mode - keyset silently
      // ignores the page param and just re-returns page 1 every time, which would
      // break fetchUserProjects's pagination loop (verified empirically against
      // gitlab.com). per_page=100 matches GitLab's real, non-configurable cap - it
      // silently truncates a higher requested value rather than erroring.
      const apiParameter = "?per_page=100&order_by=id&sort=desc&membership=true&search_namespaces=true&" + "search=" + search;
      if (id) {
        // Optionally load user projects
        await fetchUserProjects(id.username, datahubtoken, apiParameter);
        document.getElementById("arcCheck").innerHTML = "&#127760;";
        console.log('✅ Successfully connected to DataHUB API');
        return true;

      } else {
        console.error('🚨 DataHUB API can be accessed but the user information could not be fetched. Please check your credentials.');
        return;
      }

    }

    // Function to check connection to GitLab API (tracks loading promise for unified ARC deep-link hydration)
    async function checkGitLabConnection() {
      const run = (async () => {
        // This runs unconditionally on every page load (see the DOMContentLoaded handler
        // below), before the user has necessarily entered anything. Treating "no token
        // configured yet" the same as "an actual token was rejected" produces a
        // misleading "Your DataHUB token is expired or invalid" warning on a completely
        // fresh session that never had a token to begin with. Skip silently instead -
        // there's nothing to check yet, and this isn't a failure.
        const { datahubtoken: precheckToken } = await getParameters();
        if (!precheckToken) {
          return false;
        }

        if (isGitHubHost()) {
          // GitHub has no /projects endpoint to probe - go straight through /user,
          // which is the same call the GitLab branch below makes once it confirms /projects.
          try {
            const { datahubtoken } = await getParameters();
            const id = await fetchUser(datahubtoken);
            if (id) {
              await fetchUserProjects(id.username, datahubtoken);
              document.getElementById("arcCheck").innerHTML = "&#127760;";
              console.log('✅ Successfully connected to GitHub API');
              return true;
            } else {
              console.error('🚨 GitHub API can be accessed but the user information could not be fetched. Please check your credentials.');
              return false;
            }
          } catch (error) {
            document.getElementById("arcCheck").innerHTML = "&#128680;";
            console.error('🚨 Failed to connect to GitHub API:', error.message);
            return false;
          }
        }

        const targetUrl = getDatahubAPIURL() + '/projects';

        try {
          const response = await fetchWithProxyFallback(targetUrl, {
            method: 'GET',
          });

          console.log('GitLab API Status Code:', response.status);

          if (response.status === 404) {
            console.warn('⚠️ GitLab API endpoint not found (404)');
            return false;
          }

          if (response.ok) {

            const { elabtoken, datahubtoken, instance, elabidList } = await getParameters();
            // Fetch user info
            const id = await fetchUser(datahubtoken);

            if (id) {
              // Optionally load user projects
              await fetchUserProjects(id.username, datahubtoken);
              document.getElementById("arcCheck").innerHTML = "&#127760;";
              console.log('✅ Successfully connected to DataHUB API');
              return true;

            } else {
              console.error('🚨 DataHUB API can be accessed but the user information could not be fetched. Please check your credentials.');
              return;
            }

          } else {
            document.getElementById("arcCheck").innerHTML = "&#10060;";
            console.error('❌ DataHUB API returned an error:', response.statusText);
            return false;
          }
        } catch (error) {
          document.getElementById("arcCheck").innerHTML = "&#128680;";
          console.error('🚨 Failed to connect to DataHUB API:', error.message);
          return false;
        }
      })();

      window._arcProjectsLoadingPromise = run;
      try {
        return await run;
      } finally {
        if (window._arcProjectsLoadingPromise === run) {
          window._arcProjectsLoadingPromise = null;
        }
        window._arcProjectsLoadedOnce = true;
        if (typeof window.hydratePendingSideBySideArc === 'function') {
          window.hydratePendingSideBySideArc();
        }
      }
    }


    const fetchUser = async (accessToken) => {
      try {
        // Define the API endpoint for fetching user-related projects
        const targetUrl = getDatahubAPIURL() + '/user';

        // Fetch the data from the API with the access token in the headers
        const response = await fetchWithProxyFallback(targetUrl, {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${accessToken}`
          }
        });
        console.log(response);
        // Check for bad responses (status codes between 400 and 599)
        if (response.status == 401) {
          loading.hide();
          throw new Error(" Unauthorized, the DataHUB token is wrong or expired. Or a project-token has been used for step by step conversion. Please use a personal-token with correct rights ");
        } else if (response.status >= 400 && response.status < 500) {
          throw new Error(" Unauthorized, the DataHUB token is wrong or expired. Or a project-token has been used for step by step conversion. Please use a personal-token with correct rights  ");
        } else if (response.status >= 500 && response.status < 600) {
          throw new Error("Bad response from server, please check the availability of the server. ");
        }

        // Parse the JSON response
        const userJSON = await response.json();

        // GitHub's /user uses different field names than GitLab's - normalize onto
        // the fields the rest of the app reads (username, commit_email, name).
        // GitHub returns name: null for accounts with no display name set (common) -
        // without a fallback, createNewArc()'s `name.split(" ")` throws for those users.
        if (isGitHubHost()) {
          userJSON.username = userJSON.login;
          userJSON.commit_email = userJSON.email || `${userJSON.id}+${userJSON.login}@users.noreply.github.com`;
          userJSON.name = userJSON.name || userJSON.login;
        }

        // Assign the fetched data to a global variable (if needed)
        window.userId = userJSON;

        // Build the HTML table dynamically
        return userJSON;
      } catch (error) {
        // Handle any errors that occur during the fetch or processing
        if (error.message && error.message.includes('Unauthorized')) {
          handleUnauthorized401('datahub');
        } else {
          showErrorToast(error.message || error);
        }
      }
    };

    function sanitizeArcProjectSlug(rawName) {
      let slug = String(rawName || '')
        .trim()
        .replace(/[^a-zA-Z0-9_\-.]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^[\-._]+|[\-._]+$/g, '')
        .replace(/\.(git|atom)$/i, '')
        .replace(/^[\-._]+|[\-._]+$/g, '');
      return slug;
    }

    function sanitizeGitLabDescription(rawDesc, projectName) {
      const cleaned = String(rawDesc || '')
        .replace(/^#+\s*/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned || cleaned.includes('[Your Project Title]')) {
        return `ARC repository "${projectName}" created with elab2ARC.`;
      }
      return cleaned.slice(0, 250);
    }

    const createNewArc = async () => {
      try {
        resetViewArcButton();
        loading.show();
        const rawInput = document.getElementById("projectnameInput")?.value || '';
        const projectName = sanitizeArcProjectSlug(rawInput);
        if (!projectName) {
          showWarningToast('Please enter a valid ARC name (letters, numbers, hyphens, or underscores).');
          return;
        }
        const projectDescription = sanitizeGitLabDescription(arcReadmeText, projectName);
        const username = window.userId.username;

        const accessToken = document.getElementById("datahubToken").value;
        const createdRepo = await createGitLabRepo(projectName, projectDescription, accessToken);
        // Use the clone URL the API actually returned rather than reconstructing it -
        // on GitHub the git-clone host (github.com) differs from the API host
        // (api.github.com), so a manually built URL from getDatahubURL() is wrong there.
        const url = createdRepo?.http_url_to_repo || `${getDatahubURL()}/${username}/${projectName}.git`;

        // GitLab initializes `initialize_with_readme: true` asynchronously on Gitaly;
        // cloning milliseconds after HTTP 201 can fail with a transient 400/404/empty ref
        // on the very first attempt. Retry briefly before giving up.
        const cloneBackoffsMs = [400, 800, 1500, 2500];
        let lastCloneErr = null;
        for (let attempt = 0; attempt <= cloneBackoffsMs.length; attempt++) {
          try {
            await cloneARC(url, projectName);
            lastCloneErr = null;
            break;
          } catch (cloneErr) {
            lastCloneErr = cloneErr;
            if (attempt < cloneBackoffsMs.length) {
              console.warn(`[createNewArc] Initial clone attempt ${attempt + 1} failed (${cloneErr.message || cloneErr}); retrying after ${cloneBackoffsMs[attempt]}ms...`);
              await new Promise(r => setTimeout(r, cloneBackoffsMs[attempt]));
            }
          }
        }
        if (lastCloneErr) throw lastCloneErr;
        const name = window.userId.name;

        // Create investigation first, then build ARC from it
        let inv = arctrl.ArcInvestigation.init(projectName);
        inv.Title = projectName;
        inv.Description = '';
        inv.SubmissionDate = new Date().toISOString().split('T')[0];
        // Same name split as the investigation metadata in processElabEntries (first word =
        // first name, rest = last name) so a later conversion recognises this contact.
        // Person fields are named via createPerson(): ARCtrl's positional order is
        // (orcid, lastName, firstName, ...), and the commit e-mail used to land in midInitials.
        const nameParts = (name || '').split(' ');
        const newContact = Elab2ArcISA.createPerson({
          firstName: nameParts[0] || '',
          lastName: nameParts.slice(1).join(' ') || nameParts[0] || '',
          email: window.userId.commit_email || ''
        });
        inv.Contacts = [newContact];
        newARC = arctrl.ARC.fromArcInvestigation(inv);

        await arcWrite(projectName, newARC);
        // Default .arc files: validation_packages.yml makes arc-validate (invenio) run on the DataHUB,
        // arc_summary.yml is the (empty) placeholder the ARC specification expects next to it.
        fs.mkdirSync(projectName + '/.arc', { recursive: true });
        await fs.promises.writeFile(projectName + '/.arc/validation_packages.yml',
          'arc_specification: 2.0.0-draft\nvalidation_packages:\n  - name: invenio\n    version: 3.2.0\n');
        await fs.promises.writeFile(projectName + '/.arc/arc_summary.yml', '');
        await git.add({ fs, dir: projectName, filepath: '.' });
        const gitRoot = projectName + "/";
        await commitPush(
          accessToken,
          url,
          "elab2arcTool",
          "",
          projectName,
          gitRoot,
          1,
          "N/A",
          "Initial ARC setup",
          projectName,
          false,
          0,
          "",
          "isa.investigation.xlsx",
          "",
          "",
          0,
          1,
          null
        );
        //document.getElementById('gitlabInfo').textContent= `${url}`;
        //document.getElementById('arcInfo').textContent= `${projectName}`;
        checkGitLabConnection()
        showToast("ARC created successfully!", "success", 5000);
      } catch (error) {
        console.error("Error creating new ARC:", error);
        showErrorToast(`Failed to create new ARC: ${error.message || error}`, 10000);
      } finally {
        loading.hide();
      }
    }


    const createGitLabRepo = async (projectName, projectDescription, accessToken) => {
      try {
        const isGitHub = isGitHubHost();
        // GitHub creates repos via POST /user/repos with different fields
        // (no initialize_with_readme/default_branch/lfs_enabled - auto_init is the
        // closest equivalent); GitLab uses POST /projects.
        const targetUrl = getDatahubAPIURL() + (isGitHub ? '/user/repos' : '/projects');
        const slug = sanitizeArcProjectSlug(projectName);
        if (!slug) {
          throw new Error('ARC name must contain at least one letter or digit.');
        }
        const safeDescription = sanitizeGitLabDescription(projectDescription, slug);
        const body = isGitHub
          ? { name: slug, description: safeDescription, private: true, auto_init: true }
          : {
              name: slug,
              path: slug,
              description: safeDescription,
              visibility: 'private',
              initialize_with_readme: true,
              default_branch: 'main',
              lfs_enabled: true,
            };

        // Prepare request configuration
        const response = await fetchWithProxyFallback(targetUrl, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(body)
        });

        // Handle non-success responses [[3]]
        if (response.status >= 400) {
          let detailMsg = '';
          try {
            const rawErr = await response.text();
            try {
              const parsed = JSON.parse(rawErr);
              detailMsg = typeof parsed.message === 'string'
                ? parsed.message
                : JSON.stringify(parsed.message || parsed.error || parsed);
            } catch (_) {
              detailMsg = rawErr;
            }
          } catch (_) {
            detailMsg = response.statusText || '';
          }
          // A 401/403 here is a token-scope problem, not a naming problem - surface
          // that distinction rather than the generic "name isn't unique" guess below.
          const permissionMessage = describeTokenPermissionError(response.status, 'create a new ARC');
          const err = new Error(permissionMessage || `Error ${response.status}: ${detailMsg}`);
          err.isPermissionError = !!permissionMessage;
          throw err;
        }

        // Return the created project details [[6]] - mapped to the GitLab-shaped
        // fields the rest of the app consumes (http_url_to_repo, etc.) on GitHub
        const created = await response.json();
        return isGitHub ? mapGitHubRepoToProject(created) : created;

      } catch (error) {
        // Handle network/API errors [[6]]
        const toastMessage = error.isPermissionError
          ? error.message
          : "ARC creation failed, please check if the name is unique. " + (error.message || error);
        showErrorToast(toastMessage);
        throw new Error(`Project creation failed: ${error.message}`);
      }
    };

    const updateGitLabProjectDescription = async (projectPath, description, accessToken) => {
      try {
        const isGitHub = isGitHubHost();
        // projectPath is derived by both call sites as "owner/repo" (host stripped,
        // .git suffix stripped, everything before the first remaining "/" stripped) -
        // that's exactly the two path segments GitHub's PATCH /repos/{owner}/{repo}
        // needs unencoded. GitLab's PUT /projects/:id instead needs the whole
        // "owner/repo" string as a single percent-encoded ID (%2F, not a literal slash).
        const targetUrl = isGitHub
          ? getDatahubAPIURL() + '/repos/' + projectPath
          : getDatahubAPIURL() + '/projects/' + encodeURIComponent(projectPath);
        const hostLabel = isGitHub ? 'GitHub' : 'GitLab';

        const response = await fetchWithProxyFallback(targetUrl, {
          method: isGitHub ? 'PATCH' : 'PUT',
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ description: description })
        });

        if (response.status >= 400) {
          const errorDetails = await response.json().catch(() => ({}));
          console.warn(`[${hostLabel}] Could not update project description:`, errorDetails.message || response.status);
          return false;
        }

        console.log(`[${hostLabel}] Project description updated for:`, projectPath);
        return true;
      } catch (error) {
        console.warn('[updateProjectDescription] Failed to update project description:', error.message);
        return false;
      }
    };

    // GitLab Project/Group Access Tokens are backed by a dedicated bot user
    // whose username follows a fixed, distinctive pattern - a real human
    // account never looks like this. Confirmed empirically this session:
    // both a poster_tests-scoped and a review_test-scoped access token each
    // created a bot user named exactly this way (e.g.
    // "project_4425_bot_ce617b02d2dddf8baa318cf585b32755"). Those tokens are
    // scoped to one existing project/group and cannot create a new top-level
    // project, unlike a real personal-account PAT - "Create a new ARC" would
    // just fail if clicked with one of these.
    // No equivalent check for GitHub here (fine-grained PATs have no
    // comparable bot-username signal to introspect from the client) - out of
    // scope for now, GitHub tokens always show the create UI as before.
    // Explicitly gated on !isGitHubHost() (the same gateway every other
    // host-specific check in this file uses) rather than relying on the
    // implicit fact that a GitHub username would never happen to match the
    // GitLab-specific pattern below.
    function isProjectOrGroupBotToken(username) {
      if (isGitHubHost()) return false;
      return typeof username === 'string' && /^(project|group)_\d+_bot_/.test(username);
    }

    // One row of the ARC list. Every value comes from the git host's API and is
    // therefore untrusted: the project name and the repository URL are escaped,
    // and the buttons carry their data in data-* attributes instead of an inline
    // onclick handler, so a quote in a project name cannot break out of a
    // JavaScript string literal (nor out of an HTML attribute).
    function projectListRowHtml(project, index) {
      const name = escapeSyncHtml(project.name);
      const repoUrl = escapeSyncHtml(project.http_url_to_repo);
      // Only http(s) links are rendered: a javascript: URL would run in the app's
      // own origin, where the eLabFTW and DataHUB tokens live.
      const webUrl = safeHttpUrl(project.web_url);
      const nameCell = webUrl
        ? `<a href="${escapeSyncHtml(webUrl)}" target="_blank" rel="noopener noreferrer">${name}</a>`
        : name;
      const viewCell = webUrl
        ? `<a href="${escapeSyncHtml(webUrl)}" target="_blank" rel="noopener noreferrer">View</a>`
        : 'View';
      return `
              <tr class="arc-project-row">
                <th scope="row" class="arc-col-num" data-label="#">${index}</th>
                <td class="arc-col-name" data-label="Repo Name">${nameCell}</td>
                <td class="arc-col-link" data-label="Link">${viewCell}</td>
                <td class="arc-col-actions" data-label="Target Directory">
                  <div class="arc-row-actions" role="group" aria-label="Target ARC directory actions">
                    <button type="button" data-action="select-assay" data-name="${name}" data-url="${repoUrl}" class="btn btn-success btn-sm">
                     Select assay
                    </button>
                    <button type="button" data-action="select-study" data-name="${name}" data-url="${repoUrl}" class="btn btn-success btn-sm">
                     Select study
                    </button>
                    <button type="button" data-action="clone-arc" data-name="${name}" data-url="${repoUrl}"
                            class="btn btn-success btn-sm clone-arc-btn btn-loading-state"
                            id="clone-arc-btn-${escapeSyncHtml(project.id)}"
                            title="Clone ARC and select target folder for conversion">
                      <span class="btn-content">📂 Select a specific ARC folder</span>
                      <span class="btn-loading d-none btn-loading-content">
                        <div class="btn-spinner"></div>
                        Cloning ARC...
                      </span>
                    </button>
                  </div>
                </td>
              </tr>
            `;
    }

    // One delegated listener for the whole ARC list: the buttons carry their
    // action in data-action, the ARC name in data-name and the repository URL in
    // data-url, so nothing the git host sends is ever parsed as code.
    function onProjectListClick(event) {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      const button = target.closest('[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      const name = button.dataset.name != null ? button.dataset.name : '';
      const url = button.dataset.url != null ? button.dataset.url : '';
      if (action === 'select-assay' || action === 'select-study') {
        const folder = action === 'select-assay' ? 'assays' : 'studies';
        const target = `${name}/${folder}`;
        const arcLabel = action === 'select-assay' ? name : `${name}/studies`;
        if (typeof window.commitUnifiedArcSelection === 'function') {
          window.commitUnifiedArcSelection({
            arcName: name,
            gitUrl: url,
            webUrl: url ? url.replace(/\.git$/, '') : '',
            targetPath: target,
            arcLabel,
            source: 'project-list'
          });
        } else {
          notifyArcSelectionChanged(url || name);
          setTargetPath(target);
          if (window.Elab2ArcState && window.Elab2ArcState.defaultState) {
            window.Elab2ArcState.defaultState.setArcTarget({ gitUrl: url, arcInfo: arcLabel, targetPath: target });
          } else {
            document.getElementById('gitlabInfo').textContent = url;
            document.getElementById('arcInfo').textContent = arcLabel;
          }
        }
        if (typeof window.syncSideBySideArcPaneForSelection === 'function') {
          window.syncSideBySideArcPaneForSelection(name, url);
        }
      } else if (action === 'clone-arc') {
        if (typeof window.commitUnifiedArcSelection === 'function') {
          window.commitUnifiedArcSelection({
            arcName: name,
            gitUrl: url,
            webUrl: url ? url.replace(/\.git$/, '') : '',
            targetPath: `${name}/assays`,
            arcLabel: name,
            source: 'project-list-clone'
          });
        } else {
          notifyArcSelectionChanged(url || name);
        }
        cloneARCWithLoading(url, name);
      }
    }

    // The table body is re-rendered on every list refresh, so the listener is
    // bound once to the (persistent) container and not to the rows.
    function initProjectListButtons() {
      const table = document.getElementById('userProjectsTable');
      if (!table || table.dataset.projectListBound === 'true') return;
      table.dataset.projectListBound = 'true';
      table.addEventListener('click', onProjectListClick);
    }

    const fetchUserProjects = async (userId, accessToken, apiParameter = "?per_page=100&order_by=id&sort=desc&membership=true") => {
      try {
        const isGitHub = isGitHubHost();
        let rawProjects;

        if (isGitHub) {
          // GitHub lists repos via GET /user/repos, capped at 100/page (GitHub's max
          // per_page). Loop pages until a short page confirms the end, rather than
          // parsing the response's Link header - capped at maxPages as a sane ceiling
          // so a pathological account can't loop forever.
          const perPage = 100;
          const maxPages = 20; // 2,000 repos - generous for a personal/org account
          rawProjects = [];
          for (let page = 1; page <= maxPages; page++) {
            const pageUrl = getDatahubAPIURL() +
              `/user/repos?per_page=${perPage}&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`;
            const pageResponse = await fetchWithProxyFallback(pageUrl, {
              method: 'GET',
              headers: { 'Authorization': `Bearer ${accessToken}` }
            });
            if (pageResponse.status >= 400 && pageResponse.status < 600) {
              throw new Error("Bad response from server, please check the availability of the server");
            }
            const pageItems = await pageResponse.json();
            rawProjects.push(...pageItems);
            if (pageItems.length < perPage) break; // short page = last page
          }

          // GitHub's /user/repos has no server-side "search my repos by name" query -
          // GitHub's equivalent (GET /search/repositories) is a different endpoint with
          // a different response shape ({total_count, items: [...]}), so instead filter
          // client-side over the already-paginated full list. apiParameter is a GitLab-
          // style query string (see window.updateARCList) - pull the search term back
          // out of it rather than duplicating that construction here.
          const searchTerm = new URLSearchParams(apiParameter).get('search');
          if (searchTerm) {
            const needle = searchTerm.toLowerCase();
            rawProjects = rawProjects.filter(r =>
              (r.name || '').toLowerCase().includes(needle) ||
              (r.full_name || '').toLowerCase().includes(needle)
            );
          }
        } else {
          // GitLab silently caps per_page at 100 regardless of what's requested
          // (confirmed empirically against gitlab.com - a request for per_page=200
          // comes back with x-per-page: 100 and only 100 items, with a real
          // Link: rel="next" header proving more exist), so a single fetch was
          // truncating any account with >100 projects/ARCs. Loop pages until a
          // short page confirms the end - both real apiParameter sources
          // (this function's default, and window.updateARCList) already specify
          // per_page=100 explicitly, matching the real cap.
          //
          // Deliberately NOT using pagination=keyset + the Link header for this:
          // (1) keyset mode ignores the page param and silently re-returns page 1
          // every time (confirmed empirically - a real, easy-to-miss GitLab
          // footgun), and (2) even in offset mode, this app's CORS proxy doesn't
          // forward the Link header via Access-Control-Expose-Headers, so it
          // wouldn't be readable from JS through the proxy anyway.
          const perPage = 100;
          const maxPages = 20; // 2,000 projects/ARCs ceiling - generous
          rawProjects = [];
          for (let page = 1; page <= maxPages; page++) {
            const pageUrl = getDatahubAPIURL() + '/projects' + apiParameter + `&page=${page}`;
            const pageResponse = await fetchWithProxyFallback(pageUrl, {
              method: 'GET',
              headers: {
                'Authorization': `Bearer ${accessToken}`
              }
            });

            // Check for bad responses (status codes between 400 and 599)
            if (pageResponse.status >= 400 && pageResponse.status < 600) {
              throw new Error("Bad response from server, please check the availability of the server");
            }

            const pageItems = await pageResponse.json();
            rawProjects.push(...pageItems);
            if (pageItems.length < perPage) break; // short page = last page
          }
        }

        // Map GitHub's repo shape onto the GitLab-shaped fields the
        // table-rendering code below consumes
        const projects = isGitHub ? rawProjects.map(mapGitHubRepoToProject) : rawProjects;

        // Assign the fetched data to a global variable (if needed)
        window.userProjects = projects;

        // Build the HTML table dynamically
        let tableHTML = '';
        let newIndex = 0;
        // Fail open (show the row) unless we positively know this token can't
        // create new ARCs - window.userId might not be set yet in some edge
        // case, and that should never hide working UI for everyone else.
        const canCreateArc = !(window.userId && isProjectOrGroupBotToken(window.userId.username));
        if (canCreateArc) {
          tableHTML += `
              <tr class="arc-new-row">
                <th scope="row" class="arc-col-num">New ARC</th>
                <td class="arc-col-name"><input type="text" class="form-control" id="projectnameInput" placeholder="Project Name" aria-label="Projectname"></td>
                <td class="arc-col-link arc-cell-empty"></td>
                <td class="arc-col-actions">
                  <div class="arc-row-actions arc-new-actions" role="group" aria-label="Create new ARC">
                   <input type="text" class="form-control d-none" id="descriptionInput" value="An ARC created by elab2arc tool" placeholder="Project Name" aria-label="Projectname">
        <button class="btn btn btn-outline-primary" onclick="createNewArc()"> Create a new ARC </button>
                  </div>
                </td>
              </tr>
            `
        }
        projects.forEach((project) => {
          if (project.name && project.name.includes("deletion_scheduled")) return;
          if (project.name) { // Ensure the project has a valid name
            newIndex += 1;
            tableHTML += projectListRowHtml(project, newIndex);
          }
        });



        // Insert the generated table HTML into the DOM
        document.getElementById("userProjectsTable").innerHTML = tableHTML;
        // Sync side-by-side ARC selector dropdown in eLabFTW workbench
        if (typeof window.syncSideBySideArcSelector === 'function') {
          window.syncSideBySideArcSelector();
        }
        // The rows carry their data in data-* attributes, so the table needs one
        // delegated listener (bound once, on the container).
        initProjectListButtons();
      } catch (error) {
        // Handle any errors that occur during the fetch or processing
        showErrorToast(error.message || error);
      }
    };


    function addidToText(ele) {
      const store = window.Elab2ArcSelection && window.Elab2ArcSelection.defaultStore;
      if (store) {
        // Capture checked state BEFORE readFromTextareas() syncs DOM checkboxes
        const isChecked = !!ele.checked;
        store.readFromTextareas({ normalizeTextareas: false });
        return store.toggle(ele.dataset.type, ele.dataset.id, isChecked);
      }
      const type = ele.dataset.type;
      const key = "elab" + type + "id";
      const targetId = Number(ele.dataset.id);
      const list = elabListSync();
      const current = Array.isArray(list[key]) ? list[key].map(Number).filter(n => !isNaN(n) && n > 0) : [];
      document.querySelectorAll(`input[type="checkbox"][data-type="${type}"][data-id="${ele.dataset.id}"]`).forEach(cb => {
        cb.checked = !!ele.checked;
      });
      if (ele.checked) {
        if (!isNaN(targetId) && targetId > 0 && !current.includes(targetId)) current.push(targetId);
      } else {
        list[key] = current.filter(id => id !== targetId);
        elabListSync(list);
        return;
      }
      list[key] = current;
      elabListSync(list);
    }
    const linkCheck = async (checkbox) => {
      const str = checkbox.dataset.type1;
      const e = checkbox.dataset.id;
      const isChecked = !!checkbox.checked;
      const store = window.Elab2ArcSelection && window.Elab2ArcSelection.defaultStore;
      if (store) {
        store.readFromTextareas({ normalizeTextareas: false });
        store.toggle(str, e, isChecked);
        // If checking an item not yet rendered in #elabTable, append it cleanly (deduplicated)
        if (isChecked && window.typeConfig && window.typeConfig[str]) {
          const check = document.getElementById("check" + window.typeConfig[str].short + e);
          if (!check) {
            await fillElabTable("?q=" + e + "&order=id&sort=des&limit=99&", "elabTable", "append", { [str]: window.typeConfig[str] }, e);
          }
          store.syncDom({ writeTextareas: false });
        }
        return;
      }
      let typeConfig = [];
      typeConfig[str] = window.typeConfig[str];
      let check = document.getElementById("check" + typeConfig[str].short + e);
      if (checkbox.checked) {
        if (!check) {
          await fillElabTable("?q=" + e + "&order=id&sort=des&limit=99&", "elabTable", "append", typeConfig, e);
          check = document.getElementById("check" + typeConfig[str].short + e);
        }
        if (check) {
          check.checked = true;
          if (typeof check.onchange === 'function') check.onchange();
          else addidToText(check);
        }
      } else {
        if (check) {
          check.checked = false;
          if (typeof check.onchange === 'function') check.onchange();
          else addidToText(check);
        } else {
          const key = "elab" + str + "id";
          const list = elabListSync();
          const numId = Number(e);
          list[key] = (list[key] || []).map(Number).filter(id => id !== numId);
          elabListSync(list);
        }
      }
    }
    function renderElabWorkbenchRows(entries, typeKey, config, opts = {}) {
      if (!Array.isArray(entries) || !config) return '';
      const previewCache = opts.previewCache || null;
      const syncStatusMap = opts.syncStatusMap || null;
      const normType = String(typeKey || '').toLowerCase();
      const safeType = escapeSyncHtml(typeKey);
      const shortPrefix = escapeSyncHtml(config.short || '');
      const typeBadgeClass = normType === 'resource'
        ? 'bg-info-subtle text-info-emphasis border border-info-subtle'
        : 'bg-primary-subtle text-primary-emphasis border border-primary-subtle';
      const rows = [];

      for (const entry of entries) {
        if (!entry || !entry.id) continue;
        const numId = Number(String(entry.id).trim());
        const numericId = Number.isSafeInteger(numId) && numId > 0 ? numId : null;
        const safeIdAttr = escapeSyncHtml(numericId !== null ? numericId : entry.id);
        const checkboxId = `check${shortPrefix}${safeIdAttr}`;
        const statusKey = `${normType}:${safeIdAttr}`;
        const rowSyncStatus = syncStatusMap ? syncStatusMap[statusKey] : '';
        const syncBadgeHtml = renderInlineSyncStatusBadge(rowSyncStatus);

        const reviewBtn = config.hasPreview
          ? `<button class="elab-inline-review-btn" type="button"
                      data-bs-toggle="modal"
                      data-bs-target="#elabPreviewCanvas"
                      data-id="${safeIdAttr}"
                      data-type="${safeType}"
                      id="preview${shortPrefix}${safeIdAttr}"
                      onclick="elabPreview(this)"
                      title="Review &amp; preview eLabFTW entry">
                Review
              </button>`
          : '';

        const hasCachedGraph = !!(previewCache && previewCache[entry.id]);
        const graphBtn = (config.hasPreview && numericId !== null)
          ? `<button class="btn btn-sm btn-outline-primary py-0 px-1${hasCachedGraph ? '' : ' d-none'}" type="button"
                      data-id="${numericId}"
                      data-type="${safeType}"
                      id="graph${shortPrefix}${numericId}"
                      onclick="openPreviewGraph(${numericId})"
                      title="View pre-conversion LLM graph">
                🔮
              </button>`
          : '';

        const extraDiv = config.hasPreview
          ? `<div class="elab-linked-slot" id="linked${safeType}${safeIdAttr}"></div>`
          : '';

        rows.push(`
            <tr class="elab-entry-row" data-entry-type="${safeType}" data-entry-id="${safeIdAttr}">
              <th scope="row" class="elab-col-type" data-col="type" data-label="Type"><span class="badge ${typeBadgeClass} fw-normal">${escapeSyncHtml(config.displayName)}</span></th>
              <td class="elab-col-id font-monospace text-muted" data-col="id" data-label="ID">${safeIdAttr}</td>
              <td class="elab-col-name" data-col="name" data-label="Name">
                <div class="elab-title-inline-wrap">
                  <div class="elab-title-main">
                    <a class="elab-title-link" href="javascript:void(0)" onclick="elabPreview(this)" data-id="${safeIdAttr}" data-type="${safeType}">${escapeSyncHtml(entry.title)}</a>
                    <span class="elab-inline-sync-slot" data-sync-key="${escapeSyncHtml(statusKey)}">${syncBadgeHtml}</span>
                  </div>
                  <div class="elab-inline-actions">
                    <label class="elab-inline-select-pill" for="${checkboxId}">
                      <input class="form-check-input" type="checkbox"
                            data-id="${safeIdAttr}"
                            data-type="${safeType}"
                            id="${checkboxId}"
                            onchange="addidToText(this)"
                            value="option1">
                      <span class="elab-inline-sel-label">Select</span>
                    </label>
                    ${reviewBtn}
                    ${graphBtn}
                  </div>
                </div>
                ${extraDiv}
              </td>
              <td class="elab-col-date text-nowrap text-muted" data-col="date" data-label="Date">${escapeSyncHtml(entry.date)}</td>
              <td class="elab-col-author text-muted" data-col="author" data-label="Author">${escapeSyncHtml(entry.fullname)}</td>
            </tr>
          `);
      }
      return rows.join('');
    }
    window.renderElabWorkbenchRows = renderElabWorkbenchRows;

    function renderInlineSyncStatusBadge(status) {
      const norm = String(status || '').toLowerCase();
      if (norm === 'changed' || norm === 'modified') {
        return '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle fw-normal" style="font-size:0.7rem;">Modified</span>';
      }
      if (norm === 'unchanged' || norm === 'synced' || norm === 'already converted') {
        return '<span class="badge bg-success-subtle text-success border border-success-subtle fw-normal" style="font-size:0.7rem;">Synced</span>';
      }
      if (norm === 'new') {
        return '<span class="badge bg-info-subtle text-info-emphasis border border-info-subtle fw-normal" style="font-size:0.7rem;">New</span>';
      }
      return '';
    }

    window.fillElabTable = async (query = "?order=id&sort=des&scope=1&limit=99", tableid = "elabTable", action = "update", typeConfig = window.typeConfig, targetId) => {
      try {
        // Define the API endpoint for fetching user-related projects
        const params = await getParameters();
        async function fetchAndBuildTable(params, typeConfig) {
          // Helper function to fetch data based on type
          async function fetchData(typeKey) {
            const config = typeConfig[typeKey];
            if (!config || !config.idendpoint) {
              console.warn(`No endpoint defined for type: ${typeKey}`);
              return [];
            }
            if (targetId == undefined) {
              return fetchElabJSON(params.elabtoken, `${config.endpoint}/${query}`, params.instance);
            } else {
              return fetchElabJSON(params.elabtoken, `${config.idendpoint}${targetId}`, params.instance);
            }

          }

          // Fetch all configured types in parallel
          const promises = Object.keys(typeConfig).map(key => fetchData(key));
          const results = await Promise.all(promises);
          console.log("here is result")
          console.log(results)
          let tableHTML = '';

          // Process each entry for each type
          Object.keys(typeConfig).forEach((typeKey, index) => {
            const config = typeConfig[typeKey];
            let data;
            if (targetId == undefined) {
              data = results[index];
            } else {
              data = results;
            }

            tableHTML += renderElabWorkbenchRows(data, typeKey, config, {
              previewCache: window._previewLLMCache,
              syncStatusMap: window._elabSyncStatusMap || null
            });
          });
          return tableHTML;
        };

        // Insert the generated table HTML into the DOM (deduplicated & preserving checked state)
        tableHTML = await fetchAndBuildTable(params, typeConfig);
        const tbody = document.getElementById(tableid);
        const selStore = window.Elab2ArcSelection && window.Elab2ArcSelection.defaultStore;
        if (selStore && tbody && (action === "update" || action === "append")) {
          selStore.readFromTextareas({ normalizeTextareas: false });
          selStore.applyTableRows(tbody, tableHTML, action);
        } else if (tbody) {
          switch (action) {
            case "update":
              tbody.innerHTML = tableHTML;
              break;
            case "append":
              tbody.insertAdjacentHTML('beforeend', tableHTML);
              break;
            default:
              break;
          }
        }
        if (typeof window.syncElabInlineSelectionStyles === 'function') {
          window.syncElabInlineSelectionStyles();
        }
        if (typeof window.applyElabColumnPrefs === 'function') {
          window.applyElabColumnPrefs();
        }


      } catch (error) {
        // Handle any errors that occur during the fetch or processing
        showErrorToast(error.message || error);
      }
    };




    function setelabURL(elabURL) {
      if (!elabURL || elabURL === 'null' || elabURL === 'undefined') {
        elabURL = 'https://elab.dataplan.top/api/v2/';
        showInfoToast('eLabFTW URL has been set to https://elab.dataplan.top/');
      }
      const elabURL1 = (window.Elab2ArcElabClient && window.Elab2ArcElabClient.normalizeInstanceUrl)
        ? window.Elab2ArcElabClient.normalizeInstanceUrl(elabURL)
        : elabURL;
      window.localStorage.setItem('instance', elabURL1);

      document.getElementById('elabURLInput1').textContent = 'instance: ' + elabURL1;
      document.getElementById('elabURLInput1').value = elabURL1;

    }
    function getElabClient() {
      if (!window.Elab2ArcElabClient) return null;
      return window.Elab2ArcElabClient.createElabClient({
        fetchFn: fetchWithProxyFallback,
        tryFallbackFn: tryElabFallbackRequest,
        fallbackApiKey: ELABFTW_FALLBACK_API_KEY,
        onFallbackSuccess: () => {
          showToast('eLabFTW API key was invalid. Automatically switched to test key.', 'info', 6000);
          reset401RetryCounter('elabftw');
        },
        onError: (msg) => showError(msg)
      });
    }

    async function fetchElabJSON(elabToken, query = 'experiments/', elabURL) {
      const client = getElabClient();
      if (client) return client.fetchJSON(elabToken, query, elabURL);
      const response = await fetchWithProxyFallback(elabURL + query, {
        headers: { 'accept': 'application/json', 'Authorization': elabToken, 'Origin': 'x-requested-with' },
        method: 'GET'
      });
      const json = await response.json();
      json.statuscode = response.status;
      return json;
    }

    async function fetchElabFiles(elabToken, query = 'experiments/', elabURL) {
      const client = getElabClient();
      if (client) return client.fetchFile(elabToken, query, elabURL);
      const response = await fetchWithProxyFallback(elabURL + query, {
        headers: { 'accept': '*/*', 'Authorization': elabToken, 'Origin': 'x-requested-with' },
        method: 'GET'
      });
      return response.blob();
    }

    function gitUrlCheck(url) {
      if (/(?:git|ssh|https?|git@[-\w.]+):(\/\/)?(.*?)(\.git)(\/?|\#[-\d\w._]+?)$/.test(url)) {
        console.log("DataHub URL was collected successfully");
        return url;
      }
      else {
        console.log("DataHub URL is not correct, automatic patches are being applied");
        if (!url.endsWith(".git")) {
          url = url + ".git";
          safeLog("Added '.git' at the end, current url is", url);
        }
        if (!url.startsWith("https://")) {
          url = "https://" + url;
          safeLog("Added 'https://' at the start, current url is", url);
        }
        return url;
      }

    }


    async function datahubClone(datahubURL, dir, datahubtoken) {
      // Use clean URL without embedded credentials (more secure)
      console.log('[DataHub Clone] Cloning from:', datahubURL);

      // Get repo name for display
      const repoName = getRepoName(datahubURL);

      // Determine proxy strategy: custom DataHub may allow direct access
      const proxyStrategy = getGitProxyStrategy();
      const initialProxy = proxyStrategy.useProxy ? getGitProxy() : undefined;
      console.log('[DataHub Clone] Proxy strategy:', { useProxy: proxyStrategy.useProxy, initialProxy: initialProxy || '(direct)', cacheKey: proxyStrategy.cacheKey });

      // Reset progress throttle tracker for fresh clone operation
      lastProgressUpdate = 0;

      const cloneWithProxy = async (proxy, branch) => {
        return git.clone({
          fs,
          http,
          dir,
          corsProxy: proxy,
          url: datahubURL,
          ref: branch,
          singleBranch: true,
          depth: 1,                    // Shallow clone - only latest commit
          noCheckout: false,           // Always checkout files to ensure proper git status
          onAuth: () => ({ username: 'oauth2', password: datahubtoken }),
          onProgress: (event) => {
            // event.phase: current phase (e.g., "fetching", "checkout")
            // event.loaded: bytes transferred
            // event.total: total bytes (may be undefined)

            // Throttle progress updates to avoid flooding UI
            const now = Date.now();
            if (now - lastProgressUpdate < PROGRESS_THROTTLE_MS) {
              return; // Skip this update
            }
            lastProgressUpdate = now;

            const phase = event.phase || 'Cloning';
            const loaded = formatBytes(event.loaded || 0);

            let progressText = '';
            if (event.total) {
              const total = formatBytes(event.total);
              const percent = Math.round((event.loaded / event.total) * 100);
              progressText = `${percent}%`;
            } else {
              progressText = loaded;
            }

            // Update status in Conversion Status accordion
            updateInfo(
              `Cloning repository: ${repoName} (${phase}: ${progressText})`,
              1  // Use minimal progress (1%) to show activity without affecting main progress
            );
          }
        });
      };

      try {
        console.log('[DataHub Clone] Attempting clone with proxy:', initialProxy || '(direct)', 'branch: main');
        await cloneWithProxy(initialProxy, 'main');
        cacheGitProxyResult(proxyStrategy.cacheKey, initialProxy ? 'proxy' : 'direct');
        const arcWebUrl = datahubURL.replace(/\.git$/, '');
        updateInfo(`✓ Clone complete: ${repoName} (main branch${initialProxy ? '' : ', direct'})`, 1, [{ label: '🔗 View ARC', url: arcWebUrl }]);
        reset401RetryCounter('datahub');
        mainOrMaster = "main";
      } catch (error) {
        console.error('[DataHub Clone] Clone failed:', error.name, error.message);
        // Check for 401 authentication errors
        if (error.message && error.message.includes('401')) {
          handleUnauthorized401('datahub');
          console.warn('[DataHub Clone] 401 Unauthorized: Token may be expired. Please refresh your token.');
          throw new Error('DataHub token expired - please refresh your token');
        }

        // If custom DataHub and direct attempt failed, fall back to proxy
        // ParseError occurs when CORS blocks the response (empty body from blocked request)
        if (!proxyStrategy.useProxy && (error.message && (error.message.includes('fetch') || error.message.includes('network') || error.message.includes('CORS') || error.name === 'ParseError' || error.message.includes('Expected')))) {
          console.log('[DataHub Clone] Direct access failed for custom DataHub, falling back to proxy');
          cacheGitProxyResult(proxyStrategy.cacheKey, 'proxy');
          try {
            await cloneWithProxy(getGitProxy(), 'main');
            const arcWebUrl = datahubURL.replace(/\.git$/, '');
            updateInfo(`✓ Clone complete: ${repoName} (main branch via proxy)`, 1, [{ label: '🔗 View ARC', url: arcWebUrl }]);
            mainOrMaster = "main";
            return;
          } catch (proxyError) {
            console.warn("[DataHub Clone] Proxy also failed for 'main' branch");
            // Fall through to try master branch
          }
        }

        // Try backup proxy if primary fails with network error
        if (error.message && (error.message.includes('fetch') || error.message.includes('network') || error.message.includes('CORS') || error.name === 'ParseError' || error.message.includes('Expected'))) {
          if (switchToBackupProxy('git')) {
            try {
              await cloneWithProxy(getGitProxy(), 'main');
              const arcWebUrl = datahubURL.replace(/\.git$/, '');
              updateInfo(`✓ Clone complete: ${repoName} (main branch via backup proxy)`, 1, [{ label: '🔗 View ARC', url: arcWebUrl }]);
              mainOrMaster = "main";
              return;
            } catch (backupError) {
              console.warn("[DataHub Clone] Backup proxy also failed for 'main' branch");
            }
          }
        }

        // Branch "main" not found - trying "master" (common for older repositories)
        console.log("[DataHub Clone] Branch 'main' not found, trying 'master' branch...");
        try {
          await cloneWithProxy(getGitProxy(), 'master');
          const arcWebUrl = datahubURL.replace(/\.git$/, '');
          updateInfo(`✓ Clone complete: ${repoName} (master branch)`, 1, [{ label: '🔗 View ARC', url: arcWebUrl }]);
          mainOrMaster = "master";
        } catch (masterError) {
          // Try backup proxy for master branch
          if (switchToBackupProxy('git')) {
            await cloneWithProxy(getGitProxy(), 'master');
            const arcWebUrl = datahubURL.replace(/\.git$/, '');
            updateInfo(`✓ Clone complete: ${repoName} (master branch via backup proxy)`, 1, [{ label: '🔗 View ARC', url: arcWebUrl }]);
            mainOrMaster = "master";
          } else {
            throw masterError;
          }
        }
      }

      // Initialize Git LFS support after clone
      try {
        if (window.GitLFSService) {
          await GitLFSService.initLFS(fs, dir);
          await git.add({ fs, dir, filepath: '.gitattributes' });
          // Commit only when .gitattributes really changed: previously every clone (i.e. every
          // conversion run) pushed an empty "initialize Git LFS" commit.
          if (await git.status({ fs, dir, filepath: '.gitattributes' }) !== 'unmodified') {
            await git.commit({
              fs,
              dir,
              message: 'chore: initialize Git LFS\n\nCo-Authored-By: elab2arc',
              author: { name: 'elab2arc', email: 'elab@dataplan.top' }
            });
            console.log('[LFS] LFS initialized in repository');
          } else {
            console.log('[LFS] .gitattributes already up to date - no commit needed');
          }
        } else {
          console.warn('[LFS] GitLFSService not available - LFS support disabled');
        }
      } catch (lfsError) {
        // LFS initialization is optional - don't fail the entire process
        console.warn('[LFS] Could not initialize LFS (continuing without LFS):', lfsError.message);
      }
    }

    // =============================================================================
    // GIT ADD ALL FUNCTION
    // Stages all changes including deletions using git.statusMatrix()
    // =============================================================================
    // lfsCtx (optional): { url, auth, corsProxy } - when provided, any changed
    // file under a dataset/ directory is routed through GitLFSService instead
    // of a plain git.add, so it always ends up as a real LFS pointer. This is
    // the catch-all safety net: any code path that writes into dataset/ and
    // relies on this sweep to stage it (rather than calling addFileWithLFS
    // itself) still gets converted correctly.
    async function gitAddAll(gitRoot, lfsCtx = null) {
      try {
        console.log('[Git Add All] Analyzing file changes...');

        // Get status matrix for all files
        const statusMatrix = await git.statusMatrix({
          fs,
          dir: gitRoot,
          filter: f => !f.startsWith('.git/')
        });

        const stagedFiles = [];
        const deletedFiles = [];
        // Files whose LFS upload failed and that were committed as plain blobs.
        const lfsFallbackFiles = [];

        // Process each file based on its status
        // Status format: [filepath, HEAD, WORKDIR, STAGE]
        // 0 = absent, 1 = present, 2 = modified, 3 = added
        for (const [filepath, HEAD, WORKDIR, STAGE] of statusMatrix) {
          // Skip if already staged correctly
          if (HEAD === WORKDIR && WORKDIR === STAGE) continue;

          // File deleted in workdir but exists in HEAD
          if (HEAD === 1 && WORKDIR === 0) {
            try {
              await git.remove({ fs, dir: gitRoot, filepath });
              deletedFiles.push(filepath);
              console.log(`[Git Add All] Removed: ${filepath}`);
            } catch (err) {
              console.warn(`[Git Add All] Could not remove ${filepath}:`, err.message);
            }
          }
          // File added or modified
          else if (WORKDIR === 2 || (HEAD === 0 && WORKDIR === 1)) {
            const viaLFS = !!(lfsCtx && window.GitLFSService && GitLFSService.isInDatasetDirectory(filepath));
            try {
              if (viaLFS) {
                await GitLFSService.addFileWithLFS(fs, git, gitRoot, filepath, lfsCtx.url, lfsCtx.auth, lfsCtx.corsProxy);
              } else {
                await git.add({ fs, dir: gitRoot, filepath });
              }
              stagedFiles.push(filepath);
              console.log(`[Git Add All] Added: ${filepath}`);
            } catch (err) {
              console.warn(`[Git Add All] Could not add ${filepath}:`, err.message);
              // A failed LFS upload must not silently drop the file from the commit:
              // .gitattributes promises LFS for dataset/, but a missing file is worse
              // than a plain blob. Fall back to a plain git.add and tell the user.
              if (viaLFS) {
                try {
                  await git.add({ fs, dir: gitRoot, filepath });
                  stagedFiles.push(filepath);
                  lfsFallbackFiles.push({ filepath, error: err.message || String(err) });
                  console.log(`[Git Add All] Added ${filepath} without LFS (fallback after LFS failure)`);
                } catch (fallbackError) {
                  console.warn(`[Git Add All] Could not add ${filepath} without LFS either:`, fallbackError.message);
                }
              }
            }
          }
        }

        if (lfsFallbackFiles.length > 0) {
          // The toast escapes its message, so the path and the error text are
          // passed as raw text.
          const names = lfsFallbackFiles.map(f => `"${f.filepath}"`).join(', ');
          const reasons = [...new Set(lfsFallbackFiles.map(f => f.error).filter(Boolean))]
            .join('; ');
          const one = lfsFallbackFiles.length === 1;
          showWarningToast(`${names} ${one ? 'was' : 'were'} committed without Git LFS (LFS upload failed${reasons ? ': ' + reasons : ''}). ${one ? "It's a regular file in the repo, not an LFS pointer." : "They're regular files in the repo, not LFS pointers."}`);
        }

        console.log(`[Git Add All] Staged ${stagedFiles.length} file(s), removed ${deletedFiles.length} file(s)`);
        return { added: stagedFiles, deleted: deletedFiles };
      } catch (error) {
        console.error('[Git Add All] Failed to stage all changes:', error);
        throw error;
      }
    }

    // Helper function to count files in a directory recursively (for diagnostics)
    async function countFilesInDir(dir, maxDepth = 20, currentDepth = 0) {
      let count = 0;
      try {
        if (currentDepth >= maxDepth) return count;

        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = `${dir}/${entry.name}`;
          if (entry.isDirectory()) {
            // Skip .git directory
            if (entry.name !== '.git') {
              count += await countFilesInDir(fullPath, maxDepth, currentDepth + 1);
            }
          } else if (entry.isFile()) {
            count++;
          }
        }
      } catch (e) {
        console.warn(`[countFilesInDir] Error reading ${dir}:`, e.message);
      }
      return count;
    }

    // Every push to the DataHUB goes through the safe-push module: a plain
    // fast-forward push, or - when the server moved on - a merge of the changes the
    // server has followed by another push. Never a force push: that would drop the
    // commits other people made to the ARC while this conversion was running.
    async function safePushToRemote({ dir, ref, corsProxy, datahubtoken, author }) {
      const onAuth = () => ({ username: 'oauth2', password: datahubtoken });
      const safePush = window.Elab2ArcGitPush;
      if (!safePush || !ref) {
        // Without the module (or without a branch to push) the best that is left is a
        // plain push - still without force.
        console.warn('[PUSH] Safe push not available, pushing without force');
        return git.push({ fs, http, dir, remote: 'origin', ref, corsProxy, onAuth });
      }
      return safePush.pushWithoutForce({ git, fs, http, dir, ref, corsProxy, onAuth, author });
    }

    function buildSourceAwareCommitMessage({
      elabid, experimentTitle, assayId, isStudy, fileCount, targetPath,
      protocolFilename, fullname, teamName, sourceInstance, entryType,
      versionStr, timestamp, convertedBy
    }) {
      const commitType = isStudy ? 'study' : 'assay';
      const title = String(experimentTitle || assayId || 'Untitled').trim();
      const src = String(sourceInstance || '').trim();
      const et = String(entryType || '').toLowerCase();

      if (title === 'Initial ARC setup') {
        return `chore: Initialize ARC structure

Created investigation file: ${protocolFilename}
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
      }
      if (elabid === 'N/A' && title.toLowerCase().includes('readme')) {
        return `docs: ${title}

Updated README files for the ARC repository.
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
      }

      const isEln = et === 'eln' || /^alt-input:eln:/i.test(src) || /\.eln\b/i.test(src);
      const isKadi = et === 'kadi4mat' || /^alt-input:kadi4mat:/i.test(src) || /kadi4mat|kadi\./i.test(src);
      const isLocalFile = !isEln && !isKadi && (et === 'local-file' || et === 'vault' || et === 'single-file' || et === 'elabftw-zip' || /^alt-input:/i.test(src));

      if (isEln || isKadi || isLocalFile) {
        const subject = isEln
          ? `feat: Import .eln archive: ${title}`
          : isKadi
            ? `feat: Import Kadi4Mat record: ${title}`
            : `feat: Import local file: ${title}`;
        const cleanSource = src.replace(/^alt-input:(?:eln|kadi4mat|single-file|vault|elabftw-zip):/i, '').replace(/^alt-input:/i, '') || (isEln ? '.eln archive' : isKadi ? 'Kadi4Mat' : 'local file');
        return `${subject}

Entry: ${title}
Target: ${assayId}
Type: ${isStudy ? 'Study' : 'Assay'}
Path: ${targetPath}
Files: ${fileCount} uploaded file${fileCount !== 1 ? 's' : ''}
Protocol: ${protocolFilename}

Source: ${cleanSource}
Author: ${fullname || 'unknown'}${teamName ? ' (' + teamName + ')' : ''}
Imported by: ${convertedBy || 'unknown'}
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
      }

      // Detailed commit message for eLabFTW API conversion
      const entryLabel = et === 'resource' ? 'resource' : 'experiment';
      const elabUrlPath = et === 'resource' ? 'database.php' : 'experiments.php';
      const elabEntryUrl = `${src}${elabUrlPath}?mode=view&id=${elabid}`;

      return `feat: Convert eLabFTW ${entryLabel} #${elabid} to ARC ${commitType}

Experiment: ${title}
Target: ${assayId}
Type: ${isStudy ? 'Study' : 'Assay'}
Path: ${targetPath}
Files: ${fileCount} uploaded file${fileCount !== 1 ? 's' : ''}
Protocol: ${protocolFilename}

Converted from eLabFTW ${entryLabel} #${elabid}
Source URL: ${elabEntryUrl}
eLabFTW Author: ${fullname}${teamName ? ' (' + teamName + ')' : ''}
Converted by: ${convertedBy || 'unknown'}
Conversion tool: elab2ARC v${versionStr}
Date: ${timestamp}`;
    }

    async function commitPush(datahubtoken, datahubURL, fullname, email, dir, gitRoot, elabid, experimentTitle, assayId, isStudy, fileCount, targetPath, protocolFilename, teamName, sourceInstance, completedEntries, totalEntries, entryType, specificFileUrl = null, syncRecord = null) {
      // Create structured commit message following Git best practices
      const timestamp = new Date().toISOString();
      let commitMessage = buildSourceAwareCommitMessage({
        elabid,
        experimentTitle,
        assayId,
        isStudy,
        fileCount,
        targetPath,
        protocolFilename,
        fullname,
        teamName,
        sourceInstance,
        entryType,
        versionStr: version,
        timestamp,
        convertedBy: window.userId?.name || window.userId?.username || 'unknown'
      });
      // Machine-readable sync facts as git trailers (eLabFTW-Entry, eLabFTW-Instance, ...):
      // `git log --format='%(trailers)'` shows which source state each commit converted.
      if (syncRecord && window.Elab2ArcSync && typeof Elab2ArcSync.appendTrailers === 'function') {
        try {
          commitMessage = Elab2ArcSync.appendTrailers(commitMessage, syncRecord);
        } catch (_) {}
      }

      // Stage all changes including deletions before committing.
      // Route dataset/ files through LFS (see gitAddAll's lfsCtx handling) so
      // anything not already explicitly staged with addFileWithLFS still
      // ends up as a real LFS pointer, matching what .gitattributes promises.
      try {
        const lfsProxy = getCorsProxyNoTrailingSlash();
        const lfsAuth = `Basic ${btoa('oauth2:' + datahubtoken)}`;
        await gitAddAll(gitRoot, { url: datahubURL, auth: lfsAuth, corsProxy: lfsProxy });
      } catch (stagingError) {
        console.warn('[Commit] Git staging failed, continuing with individual adds:', stagingError);
      }

      let sha = await git.commit({
        fs,
        dir: gitRoot,
        author: {
          name: 'elab2arc',
          email: 'elab@dataplan.top',
        },
        message: commitMessage
      });
      console.log("commit finished");

      // Calculate progress: 90-100% of this experiment's allocated range
      const baseProgress = (completedEntries / totalEntries) * 90;
      const pushProgressStart = baseProgress + (1 / totalEntries) * 90 * 0.9;
      const pushProgressEnd = baseProgress + (1 / totalEntries) * 90;

      // ========== DIAGNOSTIC LOGS BEFORE PUSH ==========
      console.log('[PUSH DIAGNOSTIC] ========== PRE-PUSH CHECK ==========');
      console.log('[PUSH DIAGNOSTIC] Git root:', gitRoot);
      console.log('[PUSH DIAGNOSTIC] Remote:', datahubURL);

      // Log memory usage if available
      if (performance.memory) {
        const usedMB = (performance.memory.usedJSHeapSize / 1024 / 1024).toFixed(2);
        const totalMB = (performance.memory.totalJSHeapSize / 1024 / 1024).toFixed(2);
        const limitMB = (performance.memory.jsHeapSizeLimit / 1024 / 1024).toFixed(2);
        console.log(`[PUSH DIAGNOSTIC] Memory: ${usedMB}MB used / ${totalMB}MB total / ${limitMB}MB limit`);
      } else {
        console.log('[PUSH DIAGNOSTIC] Memory API not available (non-Chrome browser)');
      }

      // Log file count in repository
      try {
        const fileCount = await countFilesInDir(gitRoot);
        console.log(`[PUSH DIAGNOSTIC] Total files in repository: ${fileCount}`);
      } catch (e) {
        console.log('[PUSH DIAGNOSTIC] Could not count files:', e.message);
      }

      // Log current HEAD
      try {
        const head = await git.resolveRef({ fs, dir: gitRoot, ref: 'HEAD' });
        console.log(`[PUSH DIAGNOSTIC] Current HEAD: ${head}`);
      } catch (e) {
        console.log('[PUSH DIAGNOSTIC] Could not resolve HEAD:', e.message);
      }
      console.log('[PUSH DIAGNOSTIC] ========== STARTING PUSH ==========');
      // ================================================

      // Try to trigger garbage collection before push (Chrome DevTools only)
      if (typeof gc === 'function') {
        console.log('[PUSH] Triggering garbage collection before push...');
        gc();
      }

      // Declared outside the try block (not const-scoped to it) so the catch
      // block below can reference them for the proxy-fallback retry - referencing
      // them from catch while they were try-scoped previously threw
      // "ReferenceError: pushProxy is not defined", masking the real push error.
      let pushProxyStrategy, pushProxy;
      try {
        pushProxyStrategy = getGitProxyStrategy();
        pushProxy = pushProxyStrategy.useProxy ? getGitProxy() : undefined;
        updateInfo(`Pushing to ${getShortHostLabel(datahubURL)} (main branch)...`, pushProgressStart);
        console.log('[PUSH] Starting push to main branch...');
        let pushResult = await safePushToRemote({
          dir: gitRoot,
          ref: 'main',
          corsProxy: pushProxy,
          datahubtoken,
          author: { name: 'elab2arc', email: 'elab@dataplan.top' },
        });
        console.log('[PUSH] Push completed successfully!');
        cacheGitProxyResult(pushProxyStrategy.cacheKey, pushProxy ? 'proxy' : 'direct');
        console.log('[PUSH DIAGNOSTIC] ========== PUSH RESULT ==========');
        console.log('[PUSH DIAGNOSTIC] Push result:', JSON.stringify(pushResult, null, 2));

        // Log memory after push
        if (performance.memory) {
          const usedMB = (performance.memory.usedJSHeapSize / 1024 / 1024).toFixed(2);
          console.log(`[PUSH DIAGNOSTIC] Memory after push: ${usedMB}MB`);
        }
        console.log('[PUSH DIAGNOSTIC] ========== PUSH COMPLETE ==========');
        const arcWebUrl = datahubURL.replace(/\.git$/, '');
        const pushLinkUrl = specificFileUrl || arcWebUrl;
        updateInfo(`${getShortHostLabel(datahubURL)} has been updated.  <br>`, pushProgressEnd, [{ label: '🔗 View ARC', url: pushLinkUrl }]);
        reset401RetryCounter('datahub');
        //
      } catch (error) {
        console.error('[PUSH DIAGNOSTIC] ========== PUSH ERROR ==========');
        console.error('[PUSH ERROR] Error during push:', error);
        console.error('[PUSH ERROR] Error message:', error.message);
        console.error('[PUSH ERROR] Error stack:', error.stack);

        // Log memory at error
        if (performance.memory) {
          const usedMB = (performance.memory.usedJSHeapSize / 1024 / 1024).toFixed(2);
          const totalMB = (performance.memory.totalJSHeapSize / 1024 / 1024).toFixed(2);
          console.error(`[PUSH ERROR] Memory at error: ${usedMB}MB used / ${totalMB}MB total`);
        }
        console.error('[PUSH DIAGNOSTIC] =====================================');

        // The changes on the server overlap with this conversion: nothing was pushed
        // and nothing was overwritten. Tell the user what to do about it.
        if (error.code === 'Elab2ArcPushConflict') {
          console.warn('[DataHub Push] The changes on the server overlap with this conversion:', error);
          showErrorToast(error.message);
          throw error;
        }

        // If custom DataHub and direct attempt failed, fall back to proxy
        if (!pushProxy && error.message && (error.message.includes('fetch') || error.message.includes('network') || error.message.includes('CORS'))) {
          console.log('[DataHub Push] Direct access failed for custom DataHub, falling back to proxy');
          cacheGitProxyResult(pushProxyStrategy.cacheKey, 'proxy');
          try {
            let pushResult = await safePushToRemote({
              dir: gitRoot,
              ref: 'main',
              corsProxy: getGitProxy(),
              datahubtoken,
              author: { name: 'elab2arc', email: 'elab@dataplan.top' },
            });
            const arcWebUrl = datahubURL.replace(/\.git$/, '');
            const proxyLinkUrl = specificFileUrl || arcWebUrl;
            updateInfo(`${getShortHostLabel(datahubURL)} has been updated (via proxy).  <br>`, pushProgressEnd, [{ label: '🔗 View ARC', url: proxyLinkUrl }]);
            return;
          } catch (proxyError) {
            console.warn('[DataHub Push] Proxy fallback also failed');
          }
        }

        // Check for 401 authentication errors
        if (error.message && error.message.includes('401')) {
          handleUnauthorized401('datahub');
          console.warn('[Git Push] 401 Unauthorized: Token may be expired.');
          throw new Error('DataHub token expired - please refresh your token');
        }

        // Check for 403 permission errors - a token that lacks push rights on this
        // specific repo looks identical to a working setup right up until this exact
        // moment. This is NOT a "main doesn't exist, try master" situation - retrying
        // with a different ref against a repo the token can't push to just fails
        // again (as a NotFoundError, since isomorphic-git can't distinguish "ref
        // doesn't exist" from "server won't tell me" here), discarding this real,
        // actionable error. Surface it directly instead.
        if (error.message && error.message.includes('403')) {
          const permissionMessage = describeTokenPermissionError(403, 'push to this ARC');
          console.warn('[Git Push] 403 Forbidden:', permissionMessage);
          showErrorToast(permissionMessage);
          throw new Error(permissionMessage);
        }

        // Branch "main" not found locally - trying "master" (common for older
        // repositories cloned before GitLab/GitHub switched their default branch).
        // Only isomorphic-git's own NotFoundError for a missing *local* ref means
        // that's actually what happened here - any other error (network blip,
        // unexpected server response, etc.) retrying against "master" would just be
        // guessing, and silently discards the real error if the guess is wrong.
        if (error.name !== 'NotFoundError') {
          console.error('[DataHub Push] Unexpected push error, not retrying with master:', error);
          throw error;
        }
        console.log("[DataHub Push] Branch 'main' not found locally, trying 'master' branch...");
        updateInfo(`Pushing to ${getShortHostLabel(datahubURL)} (master branch)...`, pushProgressStart);
        console.log('[PUSH] Retrying with master branch...');
        try {
          let pushResult = await safePushToRemote({
            dir: dir,
            ref: 'master',
            corsProxy: pushProxyStrategy.useProxy ? getGitProxy() : undefined,
            datahubtoken,
            author: { name: 'elab2arc', email: 'elab@dataplan.top' },
          });
          console.log(pushResult);
          const arcWebUrl = datahubURL.replace(/\.git$/, '');
          const masterLinkUrl = specificFileUrl || arcWebUrl;
          updateInfo(`${getShortHostLabel(datahubURL)} has been updated (master branch).  <br>`, pushProgressEnd, [{ label: '🔗 View ARC', url: masterLinkUrl }]);
        } catch (masterError) {
          console.error('[DataHub Push] master branch push also failed:', masterError);
          const masterPermissionMessage = masterError.message && masterError.message.includes('403')
            ? describeTokenPermissionError(403, 'push to this ARC')
            : `Push failed on both main and master branches: ${masterError.message || masterError}`;
          showErrorToast(masterPermissionMessage);
          throw new Error(masterPermissionMessage);
        }
        //showError( "push to git failed. The error is "+ error)
      }
    }




    function saveTokenSettings() {
      elabtoken = document.getElementById("elabToken").value;
      datahubtoken = document.getElementById("datahubToken").value;

      // Validate eLabFTW token
      const elabValidation = validateElabToken(elabtoken);
      if (!elabValidation.valid) {
        showTokenWarning('elabToken', elabValidation.warning, 'error');
        console.warn('[Token Validation] eLabFTW token validation failed:', elabValidation.warning);
      } else {
        showTokenWarning('elabToken', '');  // Clear any existing warnings
        if (elabValidation.warning) {
          console.info('[Token Validation] eLabFTW token warning:', elabValidation.warning);
        }
      }

      // Validate DataHub token
      const datahubValidation = validateDataHubToken(datahubtoken);
      if (!datahubValidation.valid) {
        showTokenWarning('datahubToken', datahubValidation.warning, 'error');
        console.warn('[Token Validation] DataHub token validation failed:', datahubValidation.warning);
      } else {
        showTokenWarning('datahubToken', '');  // Clear any existing warnings
        if (datahubValidation.warning) {
          showTokenWarning('datahubToken', datahubValidation.warning, 'warning');
          console.info('[Token Validation] DataHub token warning:', datahubValidation.warning);
        }
      }

      // Save the tokens (even if validation warnings exist, user might have special format).
      // They go into the token store, not into a cookie: the browser would send a
      // cookie to the app's own web host with every request.
      TokenStore.set('elabtoken', elabtoken);
      TokenStore.set('datahubtoken', datahubtoken);

      // Save Together.AI API key to localStorage if provided
      const togetherAPIKeyInput = document.getElementById("togetherAPIKey");
      if (togetherAPIKeyInput && togetherAPIKeyInput.value) {
        // Validate Together.AI API key
        const apiKeyValidation = validateTogetherAPIKey(togetherAPIKeyInput.value);
        if (!apiKeyValidation.valid) {
          showTokenWarning('togetherAPIKey', apiKeyValidation.warning, 'error');
          console.warn('[Token Validation] Together.AI API key validation failed:', apiKeyValidation.warning);
        } else {
          showTokenWarning('togetherAPIKey', '');  // Clear any existing warnings
          if (apiKeyValidation.warning) {
            console.info('[Token Validation] Together.AI API key warning:', apiKeyValidation.warning);
          }
        }

        window.localStorage.setItem('togetherAPIKey', togetherAPIKeyInput.value);
      }

      // Set default eLabFTW URL if not set
      const elabURLInput = document.getElementById("elabURLInput1");
      if (elabURLInput && (!elabURLInput.value || elabURLInput.value === 'null' || elabURLInput.value === 'undefined')) {
        setelabURL('https://elab.dataplan.top/api/v2/');
      }
    }

    function redirect() {
      const instanceEl = document.getElementById("elabURLInput1");
      if (instanceEl) {
        window.localStorage.setItem("instance", instanceEl.value);
      }
      // Stay on the current tab (do not jump to #home or reload the page, which
      // would disrupt the user's workflow and reset in-memory selections).
      try {
        if (window.Elab2ArcRedesign && typeof window.Elab2ArcRedesign.refreshAll === 'function') {
          window.Elab2ArcRedesign.refreshAll();
        }
      } catch (_) {}
      if (typeof showSuccessToast === 'function') {
        showSuccessToast('Tokens and settings saved.');
      } else if (typeof showToast === 'function') {
        showToast('Tokens and settings saved.', 'success');
      }
    }

    // =============================================================================
    // ACTIVE-DEVELOPMENT BANNER
    // Fixed banner above the (also fixed) navbar. Pushes the navbar and page
    // content down by its own measured height, and reverses that on close.
    // Dismissal is remembered per-message (key includes a version date) so
    // updating the banner text later shows it again even to users who already
    // closed the old one.
    // =============================================================================
    const REVISION_BANNER_DISMISS_KEY = 'elab2arcBannerDismissed_v20260819';
    // Flip to true to bring the banner back for a future revision period -
    // everything else (element, offset logic, dismiss button) stays intact.
    const REVISION_BANNER_ENABLED = true;

    window.dismissRevisionBanner = function() {
      const banner = document.getElementById('revisionBanner');
      if (banner) banner.remove();
      document.body.style.paddingTop = '';
      const nav = document.getElementById('mainNavbar');
      if (nav) nav.style.top = '';
      const toastContainer = document.getElementById('toastContainer');
      if (toastContainer) {
        toastContainer.style.top = '';
        toastContainer.classList.add('top-0');
      }
      window.removeEventListener('resize', window.__revisionBannerResize);
      window.__revisionBannerResize = null;
      window.localStorage.setItem(REVISION_BANNER_DISMISS_KEY, 'true');
    };

    function initRevisionBanner() {
      const banner = document.getElementById('revisionBanner');
      if (!banner) return;

      if (!REVISION_BANNER_ENABLED || window.localStorage.getItem(REVISION_BANNER_DISMISS_KEY) === 'true') {
        banner.remove();
        return;
      }

      function applyOffset() {
        const nav = document.getElementById('mainNavbar');
        const toastContainer = document.getElementById('toastContainer');
        const h = banner.offsetHeight;
        document.body.style.paddingTop = `${h}px`;
        if (nav) nav.style.top = `${h}px`;
        // toast-container uses Bootstrap's `top-0` utility class, which is
        // `!important` and beats a plain inline style - drop the class first.
        if (toastContainer) {
          toastContainer.classList.remove('top-0');
          toastContainer.style.top = `${h}px`;
        }
      }

      applyOffset();
      window.__revisionBannerResize = applyOffset;
      window.addEventListener('resize', applyOffset);
    }

    window.addEventListener('DOMContentLoaded', initRevisionBanner);

    // =============================================================================
    // CLOUD LLM PRIVACY CONSENT
    // Non-local providers (Together.AI, DataPLANT Community Server) send protocol
    // text off the user's machine. Local providers (LM Studio, Ollama, Custom) do
    // not require consent since data never leaves the browser/host machine.
    //
    // State (current provider + per-group consent) lives in a single Zustand
    // vanilla store (window.Elab2ArcConsentStore, js/modules/llm-consent-store.js)
    // instead of being read/written ad hoc from localStorage at each call site.
    // Every piece of UI that reflects this state (the status checkbox next to the
    // provider dropdown; the review modal) renders off the store, either via the
    // subscription set up below or by reading getState() fresh when it opens - so
    // no call site can change provider/consent without every other piece of UI
    // picking it up.
    // =============================================================================
    const CLOUD_LLM_PROVIDERS = {
      together: { group: 'together', serviceName: 'Together.AI', endpointHost: 'api.together.xyz' },
      dataplan: { group: 'community', serviceName: 'the DataPLANT Community Server', endpointHost: 'h.dataplan.top' },
      'dataplan-gemma': { group: 'community', serviceName: 'the DataPLANT Community Server', endpointHost: 'h.dataplan.top' }
    };

    function providerConsentGiven(provider) {
      const info = CLOUD_LLM_PROVIDERS[provider];
      if (!info) return true; // local providers need no consent
      if (window.Elab2ArcConsentStore && typeof window.Elab2ArcConsentStore.getState === 'function') {
        return !!window.Elab2ArcConsentStore.getState().consent[info.group];
      }
      try {
        return window.localStorage.getItem(`llmCloudConsent_${provider}`) === 'true'
          || window.localStorage.getItem(`llmCloudConsent_${info.group}`) === 'true';
      } catch (_) {
        return false;
      }
    }

    // The status row's only render path. Registered as a store subscriber (see
    // the DOMContentLoaded handler below) so it re-renders on *any* provider or
    // consent change, regardless of which function triggered it.
    function renderConsentStatusUI() {
      const row = document.getElementById('llmConsentStatusRow');
      const checkbox = document.getElementById('llmConsentStatusCheckbox');
      const label = document.getElementById('llmConsentStatusLabel');
      if (!row || !checkbox || !window.Elab2ArcConsentStore || typeof window.Elab2ArcConsentStore.getState !== 'function') return;
      const { provider, consent } = window.Elab2ArcConsentStore.getState();
      const info = CLOUD_LLM_PROVIDERS[provider];
      if (!info) {
        row.classList.add('d-none');
        return;
      }
      row.classList.remove('d-none');
      checkbox.checked = !!consent[info.group];
      if (label) {
        label.textContent = `Cloud LLM privacy consent (${info.serviceName})`;
      }
    }

    // The status checkbox is a real, directly-toggleable checkbox (same pattern
    // as #enableDatamapSwitch: onchange, not onclick+preventDefault) - the
    // browser flips its checked state immediately on click in *either*
    // direction, and this handler validates/reacts after the fact, reverting
    // the DOM checkbox if the action needs to be rejected. This replaces the
    // previous design where the checkbox never actually toggled at all (every
    // click was intercepted and just reopened the review modal), which meant
    // there was no way to revoke a previously-granted consent - "checked" was
    // a one-way trap with no path back to unchecked, and the stale
    // localStorage flag from a granted consent had no way to be cleared short
    // of clearing site data by hand.
    window.handleConsentStatusCheckboxChange = async function() {
      const checkbox = document.getElementById('llmConsentStatusCheckbox');
      const { provider } = window.Elab2ArcConsentStore.getState();
      const info = CLOUD_LLM_PROVIDERS[provider];
      if (!info) return; // row is hidden for local providers, shouldn't fire

      if (checkbox.checked) {
        // Ticking it on is a request to grant - still gated behind reading the
        // full notice, so route through the same modal used elsewhere.
        // requestCloudLlmConsent() calls store.setConsent() on accept, which
        // the store subscription already re-renders this checkbox from - no
        // manual sync needed here on success.
        const accepted = await window.requestCloudLlmConsent(provider);
        if (!accepted) {
          checkbox.checked = false; // revert the browser's optimistic toggle
        }
      } else {
        // Unticking it is a direct revoke - withdrawing consent doesn't need
        // re-reading the notice. setConsent() persists the 'false' through to
        // localStorage as part of the same write, so nothing stale survives.
        window.Elab2ArcConsentStore.getState().setConsent(info.group, false);
        console.log(`[LLM Consent] Consent revoked for "${info.group}" (${info.serviceName})`);

        // If LLM annotation is actively using the now-unconsented provider,
        // turn it off rather than leaving it silently running unconsented.
        const enableSwitch = document.getElementById('enableDatamapSwitch');
        if (enableSwitch && enableSwitch.checked) {
          enableSwitch.checked = false;
          if (typeof toggleTogetherAPIKeyField === 'function') {
            toggleTogetherAPIKeyField();
          }
        }
      }
    };

    // Shows the privacy consent modal for a cloud provider and resolves once the
    // user decides. Resolves true only if they check the box and click Accept.
    window.requestCloudLlmConsent = function(provider) {
      const info = CLOUD_LLM_PROVIDERS[provider];
      if (!info) return Promise.resolve(true);

      const modalEl = document.getElementById('llmConsentModal');
      if (!modalEl) return Promise.resolve(true);

      return new Promise((resolve) => {
        modalEl.querySelectorAll('.llm-consent-service-name').forEach(el => el.textContent = info.serviceName);
        modalEl.querySelectorAll('.llm-consent-endpoint').forEach(el => el.textContent = info.endpointHost);

        const checkbox = document.getElementById('llmConsentModalCheckbox');
        const acceptBtn = document.getElementById('llmConsentAcceptBtn');
        const cancelBtn = document.getElementById('llmConsentCancelBtn');
        // Reflect any existing consent (e.g. reopened via "click to view" for review)
        // instead of always presenting as unconsented.
        const alreadyConsented = providerConsentGiven(provider);
        checkbox.checked = alreadyConsented;
        acceptBtn.disabled = !alreadyConsented;

        const modal = bootstrap.Modal.getOrCreateInstance(modalEl, { backdrop: 'static', keyboard: false });
        let decided = false;

        function onCheckboxChange() {
          acceptBtn.disabled = !checkbox.checked;
        }
        function finish(accepted) {
          if (decided) return;
          decided = true;
          checkbox.removeEventListener('change', onCheckboxChange);
          acceptBtn.removeEventListener('click', onAccept);
          cancelBtn.removeEventListener('click', onCancel);
          modalEl.removeEventListener('hidden.bs.modal', onHidden);
          if (accepted) {
            window.Elab2ArcConsentStore.getState().setConsent(info.group, true);
            console.log(`[LLM Consent] Consent granted for "${info.group}" (${info.serviceName})`);
          } else {
            console.log(`[LLM Consent] Consent declined for "${info.group}" (${info.serviceName})`);
          }
          resolve(accepted);
        }
        // finish() *before* hide(): this modal has no "fade" class, so Bootstrap
        // treats it as unanimated and dispatches 'hidden.bs.modal' synchronously
        // from inside hide() (Modal._isAnimated() checks classList.contains
        // ("fade"); unanimated modals skip the transitionend wait entirely -
        // confirmed in bootstrap.bundle.min.js). Calling hide() first used to mean
        // that synchronous event fired onHidden() -> finish(false) *before* the
        // following finish(true) line ever ran, and the `decided` guard let that
        // first (false) call win the race - so clicking Accept always silently
        // recorded a decline. finish() now runs first and removes the onHidden
        // listener as part of its own cleanup, so the same synchronous event
        // finds nothing left to call.
        function onAccept() { finish(true); modal.hide(); }
        function onCancel() { finish(false); modal.hide(); }
        function onHidden() { finish(false); } // safety net: any other close path counts as decline

        checkbox.addEventListener('change', onCheckboxChange);
        acceptBtn.addEventListener('click', onAccept);
        cancelBtn.addEventListener('click', onCancel);
        modalEl.addEventListener('hidden.bs.modal', onHidden);

        modal.show();
      });
    };

    // Re-opens the consent modal to let the user review/re-confirm at any time.
    // Does not change anything if they cancel out of a review. Reads the
    // provider from the store (not the <select> DOM element) - saveApiProvider()
    // always mirrors the dropdown into the store synchronously, so the store is
    // the authoritative current value and there's no second source to drift
    // out of sync with.
    window.showCloudLlmPrivacyNotice = function() {
      const { provider } = window.Elab2ArcConsentStore.getState();
      if (!CLOUD_LLM_PROVIDERS[provider]) return;
      window.requestCloudLlmConsent(provider);
      // No follow-up render call needed: requestCloudLlmConsent() only ever
      // changes state via store.setConsent() on Accept, which the status row's
      // subscription (set up in the DOMContentLoaded handler) already renders.
    };

    // Toggle Together.AI API key field visibility and validate API key
    async function toggleTogetherAPIKeyField() {
      const enableSwitch = document.getElementById('enableDatamapSwitch');
      const apiKeyContainer = document.getElementById('togetherAPIKeyContainer');
      const editPromptBtn = document.getElementById('editPromptBtn');
      const customContainer = document.getElementById('customEndpointContainer');

      if (enableSwitch && apiKeyContainer) {
        if (enableSwitch.checked) {
          // Gate on cloud-LLM privacy consent before actually using the service
          const activeProvider = window.Elab2ArcConsentStore?.getState?.()?.provider || window.localStorage.getItem('llmApiProvider') || 'dataplan';
          if (!providerConsentGiven(activeProvider)) {
            // requestCloudLlmConsent() calls store.setConsent() on accept, which
            // the status row's subscription already renders - no manual sync call.
            const accepted = await window.requestCloudLlmConsent(activeProvider);
            if (!accepted) {
              enableSwitch.checked = false;
              try { window.localStorage.setItem('elab2arc_enable_llm_table', 'false'); } catch (_) {}
              return;
            }
          }

          try { window.localStorage.setItem('elab2arc_enable_llm_table', 'true'); } catch (_) {}

          // Show Edit Prompt button when LLM is enabled
          if (editPromptBtn) {
            editPromptBtn.classList.remove('d-none');
          }

          // Get the selected provider
          const provider = window.Elab2ArcConsentStore?.getState?.()?.provider || window.localStorage.getItem('llmApiProvider') || 'dataplan';

          // Show/hide fields based on provider
          if (provider === 'together') {
            apiKeyContainer.classList.remove('d-none');
            customContainer?.classList.add('d-none');

            // Validate API key only for Together.AI
            const togetherAPIKey = window.localStorage.getItem('togetherAPIKey');

            if (!togetherAPIKey || togetherAPIKey.trim() === '') {
              showWarningToast("Together.AI API Key Required!<br><br>To use LLM Datamap Generation with Together.AI, you need to provide an API key.<br><br>Please enter your API key in the field below, or switch to DataPlan (free, no API key).");
              return;
            }

            // Validate API key with a test request
            console.log('🔑 Validating Together.AI API key...');
            const isValid = await validateTogetherAPIKeyAsync(togetherAPIKey);

            if (!isValid) {
              showWarningToast("Together.AI API Key Invalid!<br><br>The API key you provided is not valid or has expired.<br><br>Please update your API key in the field below, or switch to DataPlan (free, no API key).<br><br>Get a free key at: https://api.together.xyz/");
              if (confirm("Would you like to go to the Token page now to update your API key?")) {
                if (typeof showTab === 'function') showTab('tokenTab');
                else window.location.hash = '#token';
              }
            } else {
              console.log('✅ Together.AI API key validated successfully');
            }
          } else if (provider === 'custom') {
            apiKeyContainer.classList.add('d-none');
            customContainer?.classList.remove('d-none');
            console.log('[LLM] Using custom API endpoint');
          } else {
            // DataPlan - hide both containers
            apiKeyContainer.classList.add('d-none');
            customContainer?.classList.add('d-none');
            console.log('[LLM] Using DataPlan (free, no API key required)');
          }
        } else {
          try { window.localStorage.setItem('elab2arc_enable_llm_table', 'false'); } catch (_) {}
          apiKeyContainer.classList.add('d-none');
          customContainer?.classList.add('d-none');

          // Hide Edit Prompt button when LLM is disabled
          if (editPromptBtn) {
            editPromptBtn.classList.add('d-none');
          }
        }
      }
    }

    // Validate Together.AI API key with a test request
    async function validateTogetherAPIKeyAsync(apiKey) {
      try {
        const testResponse = await fetch('https://api.together.xyz/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model: 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
            messages: [{
              role: 'user',
              content: 'test'
            }],
            max_tokens: 1  // Minimal request to test auth
          })
        });

        // Accept both 200 (success) and other non-auth errors
        // 401 = invalid key, anything else means key is valid but might be rate limited etc
        if (testResponse.status === 401) {
          console.error('❌ API key validation failed: 401 Unauthorized');
          return false;
        }

        if (testResponse.ok) {
          console.log('✅ API key validation successful');
          return true;
        }

        // Other errors (rate limit, etc.) - assume key is valid
        console.warn(`⚠️ API returned status ${testResponse.status}, assuming key is valid`);
        return true;

      } catch (error) {
        console.error('❌ Error validating API key:', error);
        // Network errors - assume key might be valid, let user proceed
        console.warn('⚠️ Network error during validation, allowing user to proceed');
        return true;
      }
    }

    // Load saved Together.AI API key and model on page load
    window.addEventListener('DOMContentLoaded', function() {
      // Force-reset LLM settings on first run (only once per browser)
      if (!window.localStorage.getItem('llm-refreshed')) {
        const llmKeys = [
          'llmApiProvider',
          'togetherAIModel',
          'togetherAPIKey',
          'togetherAIFallbackModels',
          'omlxModel',
          'lmstudioModel',
          'ollamaModel',
          'llmCustomEndpoint',
          'llmCustomModel',
          'customLLMPrompt'
        ];
        llmKeys.forEach(key => window.localStorage.removeItem(key));

        window.localStorage.setItem('llmApiProvider', 'dataplan');
        window.localStorage.setItem('togetherAIModel', 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput');

        window.localStorage.setItem('llm-refreshed', 'true');
        console.log('[LLM Init] Reset LLM settings to Community Server defaults');
      }

      const savedAPIKey = window.localStorage.getItem('togetherAPIKey');
      const apiKeyInput = document.getElementById('togetherAPIKey');

      if (savedAPIKey && apiKeyInput) {
        apiKeyInput.value = savedAPIKey;
      }

      // Load saved model selection with validation
      const savedModel = window.localStorage.getItem('togetherAIModel');
      const modelSelect = document.getElementById('togetherAIModel');

      if (savedModel && modelSelect) {
        // Check if savedModel exists in dropdown options
        const optionExists = Array.from(modelSelect.options).some(option => option.value === savedModel);

        if (optionExists) {
          modelSelect.value = savedModel;
          console.log(`[Config] Loaded saved model: ${savedModel}`);
        } else {
          // Invalid model - clear localStorage and use dropdown default
          console.warn(`[Config] Invalid saved model "${savedModel}" - not found in dropdown. Clearing localStorage.`);
          window.localStorage.removeItem('togetherAIModel');
          // Dropdown will use its default selected value from HTML
        }
      }

      // Load saved fallback models selection with validation
      const savedFallbackModels = window.localStorage.getItem('togetherAIFallbackModels');
      const fallbackSelect = document.getElementById('togetherAIFallbackModels');

      if (savedFallbackModels && fallbackSelect) {
        try {
          const fallbackModelsList = JSON.parse(savedFallbackModels);

          // Get valid options from dropdown
          const validOptions = Array.from(fallbackSelect.options).map(opt => opt.value);

          // Filter out any invalid models
          const validFallbackModels = fallbackModelsList.filter(model => validOptions.includes(model));

          // If some models were invalid, log warning and update localStorage
          if (validFallbackModels.length !== fallbackModelsList.length) {
            const invalidModels = fallbackModelsList.filter(model => !validOptions.includes(model));
            console.warn(`[Config] Removed invalid fallback models from localStorage: ${invalidModels.join(', ')}`);
            window.localStorage.setItem('togetherAIFallbackModels', JSON.stringify(validFallbackModels));
          }

          // Select the valid saved options
          Array.from(fallbackSelect.options).forEach(option => {
            option.selected = validFallbackModels.includes(option.value);
          });

          if (validFallbackModels.length > 0) {
            console.log(`[Config] Loaded ${validFallbackModels.length} fallback model(s): ${validFallbackModels.join(', ')}`);
          }
        } catch (e) {
          console.warn('[Config] Could not parse saved fallback models:', e);
          window.localStorage.removeItem('togetherAIFallbackModels');
        }
      }

      // Load saved API provider settings first so consent check knows the active provider
      if (window.loadApiProvider) {
        window.loadApiProvider();
      }

      // Consent status row: one reactive render path, subscribed to the store
      // instead of relying on every provider/consent-changing call site to
      // remember to call a manual sync function. Render once immediately for
      // the initial state, then on every subsequent store change.
      if (window.Elab2ArcConsentStore && typeof window.Elab2ArcConsentStore.subscribe === 'function') {
        window.Elab2ArcConsentStore.subscribe(renderConsentStatusUI);
        renderConsentStatusUI();
      }

      // Restore LLM Annotation Table switch from localStorage (only if provider is local or already consented)
      const enableDatamapSwitch = document.getElementById('enableDatamapSwitch');
      const editPromptBtn = document.getElementById('editPromptBtn');

      if (enableDatamapSwitch) {
        const savedLlmEnabled = window.localStorage.getItem('elab2arc_enable_llm_table') === 'true';
        const activeProvider = window.Elab2ArcConsentStore?.getState?.()?.provider || window.localStorage.getItem('llmApiProvider') || 'dataplan';
        if (savedLlmEnabled && providerConsentGiven(activeProvider)) {
          enableDatamapSwitch.checked = true;
        }
        if (editPromptBtn) {
          if (enableDatamapSwitch.checked) {
            editPromptBtn.classList.remove('d-none');
          } else {
            editPromptBtn.classList.add('d-none');
          }
        }
        if (window.Elab2ArcRedesign && typeof window.Elab2ArcRedesign.refreshAll === 'function') {
          window.Elab2ArcRedesign.refreshAll();
        }
      }

      // Restore Agentic Mode switch & local inference tip
      const agentSwitch = document.getElementById('enableAgenticModeSwitch');
      if (agentSwitch) {
        const isAgentic = window.localStorage.getItem('llmAgenticMode') === 'agentic';
        agentSwitch.checked = isAgentic;
        if (window.updateAgenticLocalHint) {
          window.updateAgenticLocalHint();
        }
      }
    });

    // Save model selection to localStorage
    window.saveModelSelection = function() {
      const modelSelect = document.getElementById('togetherAIModel');
      if (modelSelect) {
        window.localStorage.setItem('togetherAIModel', modelSelect.value);
        console.log(`[Config] Saved model selection: ${modelSelect.value}`);
      }
    };

    function ensureOmlxProviderOption(present) {
      const sel = document.getElementById('llmApiProvider');
      if (!sel) return null;
      let opt = document.getElementById('omlxProviderOption') || sel.querySelector('option[value="omlx"]');
      if (present) {
        if (!opt) {
          opt = document.createElement('option');
          opt.id = 'omlxProviderOption';
          opt.value = 'omlx';
          opt.textContent = 'oMLX (Local — Apple Silicon MLX)';
          const customOpt = sel.querySelector('option[value="custom"]');
          if (customOpt) sel.insertBefore(opt, customOpt);
          else sel.appendChild(opt);
        }
        opt.hidden = false;
        opt.disabled = false;
        return opt;
      } else if (opt && sel.value !== 'omlx') {
        opt.remove();
        return null;
      }
      return opt;
    }

    window.toggleLocalModelsSection = function(forceOpen) {
      const panel = document.getElementById('localModelsPanel');
      const btn = document.getElementById('localModelsToggleBtn');
      const chevron = document.getElementById('localModelsToggleChevron');
      if (!panel) return;
      const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('d-none');
      panel.classList.toggle('d-none', !shouldOpen);
      if (btn) btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
      if (chevron) chevron.textContent = shouldOpen ? '▴' : '▾';
      ensureOmlxProviderOption(shouldOpen);
    };

    window.toggleArcLocalModelsPanel = function(forceOpen) {
      const panel = document.getElementById('arcLocalModelsPanel');
      const btn = document.getElementById('arcLocalModelsToggleBtn');
      if (!panel) return;
      const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('d-none');
      panel.classList.toggle('d-none', !shouldOpen);
      if (btn) {
        btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
        btn.textContent = shouldOpen ? 'Local Models ▴' : 'Local Models ▾';
      }
    };

    window.selectLocalProvider = function(provider) {
      window.toggleLocalModelsSection(true);
      const providerSelect = document.getElementById('llmApiProvider');
      if (providerSelect) {
        providerSelect.value = provider;
        window.saveApiProvider(true);
      } else {
        window.localStorage.setItem('llmApiProvider', provider);
      }
      window.updateAgenticLocalHint();
    };

    window.updateAgenticLocalHint = function() {
      const hint = document.getElementById('agenticLocalHint');
      const switchBtn = document.getElementById('switchToOmlxBtn');
      if (!hint) return;
      const provider = window.localStorage.getItem('llmApiProvider') || 'dataplan';
      if (switchBtn) {
        switchBtn.classList.toggle('d-none', provider === 'omlx');
      }
    };

    window.toggleAgenticMode = function(enabled) {
      try {
        window.localStorage.setItem('llmAgenticMode', enabled ? 'agentic' : 'oneshot');
      } catch (_) {}
      window.updateAgenticLocalHint();
    };

    window.selectOmlxProvider = function() {
      window.toggleLocalModelsSection(true);
      ensureOmlxProviderOption(true);
      const providerSelect = document.getElementById('llmApiProvider');
      if (providerSelect) {
        providerSelect.value = 'omlx';
        window.saveApiProvider(true);
      } else {
        window.localStorage.setItem('llmApiProvider', 'omlx');
      }
      window.updateAgenticLocalHint();
    };

    // Show/hide provider-specific fields (NOT the consent status row - that
    // renders off the store via its own subscription, see renderConsentStatusUI).
    // Pure UI sync - no localStorage writes, no consent gating.
    window.updateProviderVisibility = function(provider) {
      const togetherContainer = document.getElementById('togetherAPIKeyContainer');
      const customContainer = document.getElementById('customEndpointContainer');
      const omlxContainer = document.getElementById('omlxContainer');
      const lmstudioContainer = document.getElementById('lmstudioContainer');
      const communityInfoBox = document.getElementById('communityServerInfoBox');

      // Hide all first
      togetherContainer?.classList.add('d-none');
      customContainer?.classList.add('d-none');
      omlxContainer?.classList.add('d-none');
      lmstudioContainer?.classList.add('d-none');

      const isCommunity = !provider || provider === 'dataplan' || provider === 'dataplan-gemma';
      if (communityInfoBox) {
        communityInfoBox.classList.toggle('d-none', !isCommunity);
      }

      // Show relevant container
      if (provider === 'together') {
        togetherContainer?.classList.remove('d-none');
      } else if (provider === 'omlx') {
        // oMLX is only visible when Local Models is active/expanded
        window.toggleLocalModelsSection(true);
        omlxContainer?.classList.remove('d-none');
        window.fetchOmlxModels();
      } else if (provider === 'lmstudio') {
        lmstudioContainer?.classList.remove('d-none');
        window.fetchLMStudioModels();
      } else if (provider === 'custom') {
        customContainer?.classList.remove('d-none');
      }
      window.updateAgenticLocalHint();
    };

    // Save API provider selection.
    // userInitiated=true (default, e.g. dropdown onchange) gates cloud providers
    // behind the privacy consent modal; pass false to just resync the UI (e.g.
    // restoring the saved provider on page load) without re-prompting.
    window.saveApiProvider = async function(userInitiated) {
      if (userInitiated === undefined) userInitiated = true;
      const providerSelect = document.getElementById('llmApiProvider');
      if (!providerSelect) return;

      const provider = providerSelect.value;
      const consentStore = window.Elab2ArcConsentStore && typeof window.Elab2ArcConsentStore.getState === 'function'
        ? window.Elab2ArcConsentStore
        : null;
      const previousProvider = consentStore
        ? consentStore.getState().provider
        : (window.localStorage.getItem('llmApiProvider') || 'dataplan');

      // Mirror the new selection into the store immediately, synchronously,
      // *before* the consent gate below. Every subscriber (the status row)
      // re-renders right away off this - including while the consent-gate
      // promise is still pending - so the status row never shows a stale
      // provider's consent state behind an open modal deciding on a new one.
      if (consentStore) {
        consentStore.getState().setProvider(provider);
      } else {
        window.localStorage.setItem('llmApiProvider', provider);
      }

      if (userInitiated && !providerConsentGiven(provider)) {
        const accepted = await window.requestCloudLlmConsent(provider);
        if (!accepted) {
          console.log(`[Config] Cloud LLM consent declined for "${provider}", reverting to "${previousProvider}"`);
          providerSelect.value = previousProvider;
          if (consentStore) {
            consentStore.getState().setProvider(previousProvider);
          } else {
            window.localStorage.setItem('llmApiProvider', previousProvider);
          }
          window.updateProviderVisibility(previousProvider);
          return;
        }
      }

      console.log(`%c[Config] Saving API provider: "${provider}"`, 'color: blue; font-weight: bold');
      window.updateProviderVisibility(provider);
    };

    function setSingleSelectOption(selectEl, text) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = text;
      selectEl.replaceChildren(opt);
    }

    async function fetchLocalModelsJson(url, onSlowHint, timeoutMs = 30000) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const isHttps = typeof window !== 'undefined' && window.location && window.location.protocol === 'https:';
      const slowTimer = isHttps && typeof onSlowHint === 'function'
        ? setTimeout(() => onSlowHint(), 1500)
        : null;
      const abortTimer = controller
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;
      try {
        // Simple GET without Content-Type avoids unnecessary CORS OPTIONS preflights
        const response = await fetch(url, {
          method: 'GET',
          signal: controller ? controller.signal : undefined
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        return await response.json();
      } finally {
        if (slowTimer) clearTimeout(slowTimer);
        if (abortTimer) clearTimeout(abortTimer);
      }
    }

    // Fetch available models from oMLX (local Apple Silicon MLX server)
    window.fetchOmlxModels = async function() {
      const modelSelect = document.getElementById('omlxModel');
      if (!modelSelect) return;

      const isHttps = window.location?.protocol === 'https:';
      setSingleSelectOption(modelSelect, 'Loading...');

      try {
        const data = await fetchLocalModelsJson(
          'http://127.0.0.1:8082/v1/models',
          () => setSingleSelectOption(modelSelect, 'Waiting for oMLX… click "Allow" if browser asks for Local Network Access')
        );
        const allModels = Array.isArray(data?.data) ? data.data : [];
        const chatModels = allModels.filter(m => m && m.id && m.model_type !== 'embedding');
        const models = chatModels.length > 0 ? chatModels : allModels.filter(m => m && m.id);

        if (models.length === 0) {
          setSingleSelectOption(modelSelect, 'No models found. Load a model in oMLX first.');
          return;
        }

        modelSelect.replaceChildren(...models.map(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.id;
          return opt;
        }));

        const savedModel = window.localStorage.getItem('omlxModel');
        if (savedModel && models.some(m => m.id === savedModel)) {
          modelSelect.value = savedModel;
          console.log(`[oMLX] Restored saved model: ${savedModel}`);
        } else {
          const preferred = models.find(m => /inkling/i.test(m.id)) || models[0];
          modelSelect.value = preferred.id;
          window.localStorage.setItem('omlxModel', preferred.id);
          console.log(`[oMLX] Auto-selected model: ${preferred.id}`);
        }

        console.log(`[oMLX] Found ${models.length} model(s):`, models.map(m => m.id).join(', '));
      } catch (error) {
        const lnaHint = isHttps ? ' If on HTTPS, allow Local Network Access in your browser address bar and click Refresh.' : '';
        setSingleSelectOption(modelSelect, `Could not connect to oMLX (http://127.0.0.1:8082). Is oMLX running?${lnaHint}`);
        console.error('[oMLX] Error fetching models:', error);
      }
    };

    // Save oMLX model selection
    window.saveOmlxModel = function() {
      const modelSelect = document.getElementById('omlxModel');
      if (modelSelect) {
        window.localStorage.setItem('omlxModel', modelSelect.value);
        console.log(`[Config] Saved oMLX model: ${modelSelect.value}`);
      }
    };

    // Fetch available models from LM Studio
    window.fetchLMStudioModels = async function() {
      const modelSelect = document.getElementById('lmstudioModel');
      if (!modelSelect) return;

      const isHttps = window.location?.protocol === 'https:';
      setSingleSelectOption(modelSelect, 'Loading...');

      try {
        const data = await fetchLocalModelsJson(
          'http://localhost:1234/v1/models',
          () => setSingleSelectOption(modelSelect, 'Waiting for LM Studio… click "Allow" if browser asks for Local Network Access')
        );
        const models = data.data || [];

        if (models.length === 0) {
          setSingleSelectOption(modelSelect, 'No models found. Load a model in LM Studio first.');
          return;
        }

        // Populate dropdown via DOM nodes so untrusted model IDs never enter HTML
        modelSelect.replaceChildren(...models.map(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.id;
          return opt;
        }));

        // Restore saved selection if exists
        const savedModel = window.localStorage.getItem('lmstudioModel');
        if (savedModel && models.some(m => m.id === savedModel)) {
          modelSelect.value = savedModel;
          console.log(`[LM Studio] Restored saved model: ${savedModel}`);
        } else {
          // No saved selection - save the first model as default
          const firstModel = models[0].id;
          modelSelect.value = firstModel;
          window.localStorage.setItem('lmstudioModel', firstModel);
          console.log(`[LM Studio] Auto-selected first model: ${firstModel}`);
        }

        console.log(`[LM Studio] Found ${models.length} model(s):`, models.map(m => m.id).join(', '));
      } catch (error) {
        const lnaHint = isHttps ? ' If on HTTPS, allow Local Network Access in your browser address bar and click Refresh.' : '';
        setSingleSelectOption(modelSelect, `Could not connect to LM Studio. Is it running?${lnaHint}`);
        console.error('[LM Studio] Error fetching models:', error);
      }
    };

    // Save LM Studio model selection
    window.saveLMStudioModel = function() {
      const modelSelect = document.getElementById('lmstudioModel');
      if (modelSelect) {
        window.localStorage.setItem('lmstudioModel', modelSelect.value);
        console.log(`[Config] Saved LM Studio model: ${modelSelect.value}`);
      }
    };

    // Save custom endpoint URL to localStorage
    window.saveCustomEndpoint = function() {
      const endpointInput = document.getElementById('llmCustomEndpoint');
      if (endpointInput) {
        window.localStorage.setItem('llmCustomEndpoint', endpointInput.value);
        console.log(`[Config] Saved custom endpoint: ${endpointInput.value}`);
      }
    };

    // Save custom model ID to localStorage
    window.saveCustomModel = function() {
      const modelInput = document.getElementById('llmCustomModel');
      if (modelInput) {
        const value = modelInput.value.trim();
        window.localStorage.setItem('llmCustomModel', value);
        console.log(`[Config] Saved custom model: ${value}`);
      }
    };

    function resolveCustomModelsUrl(endpoint) {
      const raw = String(endpoint || '').trim();
      if (!raw) return '';
      if (/\/chat\/completions\/?$/.test(raw)) {
        return raw.replace(/\/chat\/completions\/?$/, '/models');
      }
      if (/\/v1\/?$/.test(raw)) {
        return raw.replace(/\/?$/, '/models');
      }
      return `${new URL(raw).origin}/v1/models`;
    }

    // Discover available models from an OpenAI-compatible custom endpoint (e.g., oMLX, vLLM, Ollama)
    window.fetchCustomModels = async function() {
      const endpointInput = document.getElementById('llmCustomEndpoint');
      const modelInput = document.getElementById('llmCustomModel');
      const listEl = document.getElementById('llmCustomModelList');
      const statusEl = document.getElementById('customModelStatus');
      const rawEndpoint = (endpointInput?.value || window.localStorage.getItem('llmCustomEndpoint') || '').trim();

      let modelsUrl = '';
      try {
        modelsUrl = resolveCustomModelsUrl(rawEndpoint);
      } catch (err) {
        if (statusEl) statusEl.textContent = `Invalid custom endpoint URL: ${err.message}`;
        return;
      }
      if (!modelsUrl) {
        if (statusEl) statusEl.textContent = 'Enter a Custom API Endpoint URL first.';
        return;
      }

      if (statusEl) statusEl.textContent = `Fetching models from ${modelsUrl}...`;
      try {
        const data = await fetchLocalModelsJson(
          modelsUrl,
          () => { if (statusEl) statusEl.textContent = `Waiting for ${modelsUrl}… click "Allow" if browser asks for Local Network Access.`; }
        );
        const allModels = Array.isArray(data?.data) ? data.data : [];
        const chatModels = allModels.filter(m => m && m.id && m.model_type !== 'embedding');
        const models = chatModels.length > 0 ? chatModels : allModels.filter(m => m && m.id);

        if (listEl) {
          listEl.replaceChildren(...models.map(m => {
            const opt = document.createElement('option');
            opt.value = m.id;
            opt.textContent = m.id;
            return opt;
          }));
        }

        if (models.length === 0) {
          if (statusEl) statusEl.textContent = `No models returned by ${modelsUrl}.`;
          return;
        }

        const current = (modelInput?.value || window.localStorage.getItem('llmCustomModel') || '').trim();
        if (!current || !models.some(m => m.id === current)) {
          const firstId = models[0].id;
          if (modelInput) modelInput.value = firstId;
          window.localStorage.setItem('llmCustomModel', firstId);
        } else if (modelInput && !modelInput.value.trim()) {
          modelInput.value = current;
        }

        if (statusEl) {
          statusEl.textContent = `Found ${models.length} model(s): ${models.map(m => m.id).join(', ')}`;
        }
        console.log(`[Custom LLM] Found ${models.length} model(s):`, models.map(m => m.id).join(', '));
      } catch (error) {
        if (statusEl) {
          statusEl.textContent = `Could not fetch models from ${modelsUrl}: ${error.message || error}`;
        }
        console.error('[Custom LLM] Error fetching models:', error);
      }
    };

    // Load saved API provider and endpoint on page load
    window.loadApiProvider = function() {
      const savedProvider = window.localStorage.getItem('llmApiProvider') || 'dataplan';
      console.log(`[Config] Loading API provider from localStorage: "${savedProvider}"`);
      const providerSelect = document.getElementById('llmApiProvider');

      if (providerSelect) {
        // Set the value
        providerSelect.value = savedProvider;

        // Verify the value was set correctly
        if (providerSelect.value !== savedProvider) {
          console.warn(`[Config] Failed to set provider to "${savedProvider}", current value is "${providerSelect.value}"`);
        } else {
          console.log(`[Config] Successfully set provider dropdown to: "${savedProvider}"`);
        }

        // Trigger visibility update (not a user-initiated change, skip consent gate)
        window.saveApiProvider(false);
      }

      const savedEndpoint = window.localStorage.getItem('llmCustomEndpoint');
      const endpointInput = document.getElementById('llmCustomEndpoint');

      if (endpointInput && savedEndpoint) {
        endpointInput.value = savedEndpoint;
      }

      const savedCustomModel = window.localStorage.getItem('llmCustomModel');
      const customModelInput = document.getElementById('llmCustomModel');
      if (customModelInput && savedCustomModel) {
        customModelInput.value = savedCustomModel;
      }
    };

    /**
     * Saves the two tokens and the eLabFTW instance.
     * The tokens go into the token store (localStorage) and never into a cookie:
     * the browser sends a cookie to the app's own web host with every request.
     */
    function saveTokens(elabtoken, datahubtoken, instance = "https://elab.dataplan.top/api/v2/") {
      TokenStore.set('elabtoken', elabtoken);
      TokenStore.set('datahubtoken', datahubtoken);
      window.localStorage.setItem("instance", instance);
    }

    function updateInfo(text, percent, links) {
      // The status text is rendered as HTML (label, detailed status, history), so
      // it is escaped here; callers pass raw text.
      const safeText = formatMessageHtml(text);
      // Update label with percentage
      const percentRounded = Math.round(percent);
      updateLabel(`${safeText} (${percentRounded}%)`);
      updateProgressBar(percent);

      // Add timestamp and formatted status to detailed info
      const event = new Date();
      const timestamp = event.toLocaleString('en-GB', {
        timeZone: 'UTC',
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });

      // Determine status icon and color based on text content
      let icon = '▸';
      let color = '#6c757d';
      if (text.includes('✓') || text.toLowerCase().includes('success') || text.toLowerCase().includes('complete')) {
        icon = '✓';
        color = '#28a745';
      } else if (text.toLowerCase().includes('error') || text.toLowerCase().includes('failed')) {
        icon = '✗';
        color = '#dc3545';
      } else if (text.toLowerCase().includes('processing') || text.toLowerCase().includes('starting')) {
        icon = '▸';
        color = '#007bff';
      } else if (text.toLowerCase().includes('pushing') || text.toLowerCase().includes('added')) {
        icon = '↑';
        color = '#17a2b8';
      }

      // Build optional link badges
      const linksHtml = formatStatusLinks(links);

      statusInfo += `<div class="status-log-entry" style="--status-color: ${color}; border-left: 3px solid ${color};">
        <span class="status-log-icon" style="color: ${color};">${icon}</span>
        <span class="status-log-time">[${timestamp}]</span>
        <span class="status-log-msg">${safeText}${linksHtml}</span>
        <span class="status-log-pct" style="color: ${color};">${percentRounded}%</span>
      </div>`;
      detailedInfo.innerHTML = statusInfo;

      // Auto-scroll to bottom of detailed status
      if (detailedInfo.parentElement) {
        detailedInfo.parentElement.scrollTop = detailedInfo.parentElement.scrollHeight;
      }
    }

    function deleteAll() {
      const vol = window.FS.Volume.fromJSON({
        '/': null, // Create root directory

      });
      fs = vol;
      window.FS.fs = vol; // Keep singleton synchronized
      // const fileList = fs.readdirSync(".");
      // fileList.forEach(file => {
      //   deletePath(file);
      // })

    }



    /**
     * Process eLabFTW experiments or items by handling possible prefix mismatches and authorization issues.
     * @param {Object} params - Configuration parameters including elabtoken, elabidList, instance
     * @param {Object} users - User data from eLabFTW (optional: if not provided, it will be fetched)
     * @param {string} gitlabURL - Optional GitLab URL override
     * @param {string} arcName - Not used in this snippet but kept for compatibility
     */
    // Incremental sync ("Only convert new or changed entries" switch): compares one fetched
    // eLabFTW entry against its canonical JSON record in the cloned ARC (sync-state module).
    // Returns null when the switch is off, otherwise Elab2ArcSync.checkEntry()'s result,
    // whose needsConversion is false only for an entry that is unchanged in eLabFTW AND
    // would be written to the same ARC folder as last time. Fails open: on any error the
    // result asks for conversion, so a broken record never silently drops an entry.
    // The entry as the sync record sees it: plus the owner's e-mail, resolved from the
    // eLabFTW user list exactly like processExperiment does for the assay performer.
    function withOwnerEmail(res, users) {
      const owner = Array.isArray(users) ? users.find(e => e.fullname === res.fullname) : null;
      return { ...res, owner_email: owner?.email || '' };
    }

    function toRepoRelPath(gitRoot, filePath) {
      const rootPrefix = String(gitRoot || '').replace(/\/+$/, '');
      let rel = String(filePath || '');
      if (rootPrefix && (rel === rootPrefix || rel.startsWith(`${rootPrefix}/`))) {
        rel = rel.slice(rootPrefix.length);
      }
      return rel.replace(/^\/+/, '').replace(/^\.\//, '').replace(/\/{2,}/g, '/');
    }

    async function readHeadFileBytes(gitRoot, relativePath) {
      try {
        const cleanRel = toRepoRelPath(gitRoot, relativePath);
        if (!cleanRel) return null;
        const oid = await git.resolveRef({ fs, dir: gitRoot, ref: 'HEAD' });
        const { blob } = await git.readBlob({ fs, dir: gitRoot, oid, filepath: cleanRel });
        return blob;
      } catch (_) {
        return null;
      }
    }

    async function extractIsaSnapshotSafe(filePath, bytes, isaType) {
      if (!window.Elab2ArcSync || !window.Xlsx) return null;
      try {
        const wb = bytes ? await window.Xlsx.fromXlsxBytes(bytes) : await window.Xlsx.fromXlsxFile(filePath);
        let arcObj = null;
        if (window.arctrl && window.arctrl.XlsxController) {
          if (isaType === 'assay') arcObj = window.arctrl.XlsxController.Assay.fromFsWorkbook(wb);
          else if (isaType === 'study') arcObj = window.arctrl.XlsxController.Study.fromFsWorkbook(wb)[0];
          else if (isaType === 'investigation') arcObj = window.arctrl.XlsxController.Investigation.fromFsWorkbook(wb);
        }
        return Elab2ArcSync.extractIsaSnapshot(wb, arcObj, isaType);
      } catch (err) {
        console.warn(`[Sync] Could not snapshot ${isaType} xlsx:`, err.message || err);
        return null;
      }
    }

    // Rules on top of the content comparison that both the conversion's skip decision and the
    // "Check for changes" view apply, so the view predicts exactly what a conversion will do:
    //  - a body edited in this browser's preview is converted instead of the eLabFTW body, so
    //    the stored ELN record cannot vouch for it;
    //  - an entry last converted without asking for LLM annotation is converted again while the
    //    LLM switch is on (keyed on "requested", so a failing LLM cannot loop).
    function applyConversionPolicy(result, entryId) {
      if (window.elabEditedBodies && window.elabEditedBodies[entryId]) {
        return { ...result, status: 'edited', needsConversion: true };
      }
      const llmSwitch = document.getElementById('enableDatamapSwitch');
      if (!result.needsConversion && llmSwitch && llmSwitch.checked && result.record && !result.record.llmRequested) {
        return { ...result, status: 'llm-requested', needsConversion: true };
      }
      return result;
    }

    async function checkIncrementalSync(gitRoot, arcName, instance, entryType, res, users) {
      const toggle = document.getElementById('incrementalSyncSwitch');
      if (!toggle || !toggle.checked || !window.Elab2ArcSync) return null;
      try {
        const targetPathInput = document.getElementById("targetPath");
        const targetPath = targetPathInput ? targetPathInput.value.trim() : "";
        const expectedTarget = entryTargetInArc(targetPath, arcName, res.title);
        const result = await Elab2ArcSync.checkEntry(fs, gitRoot, instance, entryType, withOwnerEmail(res, users), expectedTarget);
        return applyConversionPolicy(result, res.id);
      } catch (error) {
        console.warn('[Sync] Change check failed, converting the entry anyway:', error);
        return { status: 'error', needsConversion: true, error };
      }
    }

    async function processElabEntries(params, users, gitlabURL, arcName) {
      const skippedUnchanged = [];
      const convertedEntries = [];
      window._lastConversionResult = null; // set again when this run finishes
      window._lastAgentReports = [];
      try {
        // Calculate total number of entries to process
        const totalExperiments = (params.elabidList.elabExperimentid || []).filter(id => id).length;
        const totalResources = (params.elabidList.elabResourceid || []).filter(id => id).length;
        const totalEntries = totalExperiments + totalResources;
        let completedEntries = 0;

        updateInfo(`Starting conversion of ${totalEntries} entries (${totalExperiments} experiments, ${totalResources} resources)`, 0);

        // ========== 1. INITIALIZE INVESTIGATION FIRST ==========
        // Get git root from arcName
        const gitRoot = arcName.endsWith('/') ? arcName : arcName + '/';

        // Ensure the target ARC has its canonical top-level skeleton (assays/studies/
        // workflows/runs) before anything is written into it - the ARC may have been
        // created outside this app's own "Create new ARC" flow (which gets this for
        // free from ARCtrl) and never got it. Isolated in
        // js/modules/arc-skeleton-service.js; user-toggleable in the Token tab. Guarded
        // on both sides (module presence, try/catch) so this can never abort a real
        // conversion even if something here goes wrong.
        if (window.ArcSkeletonService && ArcSkeletonService.isSelfHealEnabled()) {
          try {
            const skeletonResult = await ArcSkeletonService.ensureArcSkeleton(fs, git, gitRoot);
            if (skeletonResult.created.length > 0) {
              console.log(`[ArcSkeleton] Created missing top-level folder(s): ${skeletonResult.created.join(', ')}`);
            }
            if (skeletonResult.errors.length > 0) {
              console.warn('[ArcSkeleton] Some folders could not be checked/created:', skeletonResult.errors);
            }
          } catch (skeletonError) {
            console.warn('[ArcSkeleton] Skeleton check failed, continuing conversion:', skeletonError);
          }
        } else if (!window.ArcSkeletonService) {
          console.warn('[ArcSkeleton] ArcSkeletonService module not loaded - skipping skeleton check');
        }

        // Get GitLab account info for investigation metadata
        const gitlabName = window.userId?.name || '';
        const nameParts = gitlabName.split(' ');
        const gitlabFirstName = nameParts[0] || '';
        const gitlabLastName = nameParts.slice(1).join(' ') || nameParts[0] || '';

        const investigationMetadata = {
          title: arcName,
          description: `eLabFTW to ARC conversion for ${arcName}`,
          lastName: gitlabLastName,
          firstName: gitlabFirstName,
          email: window.userId?.commit_email || '',
          affiliation: ''
        };

        // Try to read existing investigation or create new one
        let investigation = null;
        try {
          investigation = await Elab2ArcISA.readOrCreateInvestigation(gitRoot, arcName, investigationMetadata);
          console.log(`[ISA Gen] Investigation initialized: ${investigation ? 'loaded' : 'created'}`);
          if (investigation) Elab2ArcISA.completeInvestigationMetadata(investigation, investigationMetadata);
        } catch (invError) {
          console.warn('[ISA Gen] Could not initialize investigation:', invError);
        }

        // ========== 2. PROCESS EXPERIMENTS (registers to investigation) ==========
        // Process experiments
        for (const [expIndex, expId] of Object.entries(params.elabidList.elabExperimentid)) {
          if (!expId) continue;

          let res = await fetchElabJSON(params.elabtoken, `experiments/${expId}`, params.instance);

          // Authorization error
          if (res.code === 403) {
            handleUnauthorized401('elabftw');
            showErrorToast("Authorization failed on eLabFTW id " + expId + ", please check your Elab2ARC account or credentials");
            completedEntries++;
            continue;
          }

          // If users not passed, fetch them
          if (!users) {
            users = await fetchElabJSON(params.elabtoken, "users", params.instance);
            if (users.code >= 400) {
              console.error("Failed to fetch users:", users);
              showErrorToast("Failed to fetch user data from eLabFTW.");
              completedEntries++;
              continue;
            }
          }

          // Determine URLs
          const extraFields = gitlabURL || res.metadata_decoded?.extra_fields;
          const datahubURL = gitlabURL || gitUrlCheck(extraFields?.datahub_url?.value);
          if (!datahubURL) {
            console.warn(`No valid datahub_url found for experiment ${expId}`);
            completedEntries++;
            continue;
          }

          const gitName = datahubURL.slice(0, -4); // Remove .git suffix
          const dir = arcName;
          if (investigation) {
            // eLabFTW owner as investigation contact (e-mail, ORCID, affiliation as far as eLabFTW knows them)
            Elab2ArcISA.addInvestigationContact(investigation, {
              firstName: res.firstname, lastName: res.lastname,
              email: users.find(e => e.fullname === res.fullname)?.email || '',
              orcid: res.orcid || '', affiliation: res.team_name || ''
            });
          }
          const syncCheck = await checkIncrementalSync(gitRoot, arcName, params.instance, 'experiment', res, users);
          if (syncCheck && !syncCheck.needsConversion) {
            skippedUnchanged.push(`experiment ${expId}`);
            completedEntries++;
            updateInfo(`⏭️ Skipped experiment <b>${expId}</b> (${res.title}): unchanged in eLabFTW since its last conversion into this ARC`, (completedEntries / totalEntries) * 90);
            continue;
          }
          // Process the experiment with progress tracking - pass investigation object
          try {
            await processExperiment(completedEntries, totalEntries, expId, params, res, users, datahubURL, dir, params.instance, 'experiment', investigation);
            convertedEntries.push(`experiment ${expId}`);
          } catch (entryError) {
            console.error(`Failed to process experiment ${expId}:`, entryError);
            showErrorToast(`Skipped eLabFTW experiment ${expId}: ${entryError.message || entryError}`);
          }
          completedEntries++;
        }

        // Process resources
        for (const [expIndex, expId] of Object.entries(params.elabidList.elabResourceid)) {
          if (!expId) continue;

          let res = await fetchElabJSON(params.elabtoken, `items/${expId}`, params.instance);

          // Authorization error
          if (res.code === 403) {
            handleUnauthorized401('elabftw');
            showErrorToast("Authorization failed on eLabFTW id " + expId + ", please check your Elab2ARC account or credentials");
            completedEntries++;
            continue;
          }

          // If users not passed, fetch them
          if (!users) {
            users = await fetchElabJSON(params.elabtoken, "users", params.instance);
            if (users.code >= 400) {
              console.error("Failed to fetch users:", users);
              showErrorToast("Failed to fetch user data from eLabFTW.");
              completedEntries++;
              continue;
            }
          }

          // Determine URLs
          const extraFields = gitlabURL || res.metadata_decoded?.extra_fields;
          const datahubURL = gitlabURL || gitUrlCheck(extraFields?.datahub_url?.value);
          if (!datahubURL) {
            console.warn(`No valid datahub_url found for experiment ${expId}`);
            completedEntries++;
            continue;
          }

          const gitName = datahubURL.slice(0, -4); // Remove .git suffix
          const dir = arcName;
          if (investigation) {
            // eLabFTW owner as investigation contact (e-mail, ORCID, affiliation as far as eLabFTW knows them)
            Elab2ArcISA.addInvestigationContact(investigation, {
              firstName: res.firstname, lastName: res.lastname,
              email: users.find(e => e.fullname === res.fullname)?.email || '',
              orcid: res.orcid || '', affiliation: res.team_name || ''
            });
          }
          const syncCheck = await checkIncrementalSync(gitRoot, arcName, params.instance, 'resource', res, users);
          if (syncCheck && !syncCheck.needsConversion) {
            skippedUnchanged.push(`resource ${expId}`);
            completedEntries++;
            updateInfo(`⏭️ Skipped resource <b>${expId}</b> (${res.title}): unchanged in eLabFTW since its last conversion into this ARC`, (completedEntries / totalEntries) * 90);
            continue;
          }
          // Process the resource with progress tracking - pass investigation object
          try {
            await processExperiment(completedEntries, totalEntries, expId, params, res, users, datahubURL, dir, params.instance, 'resource', investigation);
            convertedEntries.push(`resource ${expId}`);
          } catch (entryError) {
            console.error(`Failed to process resource ${expId}:`, entryError);
            showErrorToast(`Skipped eLabFTW resource ${expId}: ${entryError.message || entryError}`);
          }
          completedEntries++;
        }

        // ========== 3. SAVE AND COMMIT INVESTIGATION ==========
        // The investigation object was created at the start and has all studies/assays registered.
        // Not rewritten when no entry was converted (e.g. all skipped as unchanged): the workbook is
        // re-zipped on every save, so it would never compare as unmodified and every no-op run
        // would push a content-free investigation commit.
        if (investigation && convertedEntries.length === 0) {
          console.log('[ISA Gen] No entry converted in this run - investigation left as is');
        } else if (investigation) {
          try {
            console.log('[ISA Gen] Saving investigation with registered studies/assays...');

            // Save investigation to file, but restore HEAD bytes when zero semantic
            // metadata/cell changes occurred (avoids committing re-zipped .xlsx noise).
            const prevInvBytes = await readHeadFileBytes(gitRoot, 'isa.investigation.xlsx');
            const invIsaPath = await Elab2ArcISA.saveInvestigation(gitRoot, investigation);

            if (invIsaPath) {
              const relativeInvPath = invIsaPath.replace(gitRoot, '');
              if (prevInvBytes && window.Elab2ArcSync) {
                const prevInvSnap = await extractIsaSnapshotSafe(null, prevInvBytes, 'investigation');
                const currInvSnap = await extractIsaSnapshotSafe(invIsaPath, null, 'investigation');
                if (prevInvSnap && currInvSnap && !Elab2ArcSync.diffIsa(prevInvSnap, currInvSnap).changed) {
                  fs.writeFileSync(invIsaPath, prevInvBytes);
                  console.log('[ISA Gen] isa.investigation.xlsx semantically unchanged vs. HEAD — skipped binary rewrite');
                }
              }
              await git.add({ fs, dir: gitRoot, filepath: relativeInvPath });
              console.log(`[ISA Gen] Added investigation ISA to git: ${relativeInvPath}`);

              // Nothing to record (e.g. every entry was skipped as unchanged): no empty commit.
              const invStatus = await git.status({ fs, dir: gitRoot, filepath: relativeInvPath });
              if (invStatus === 'unmodified') {
                console.log('[ISA Gen] Investigation unchanged - no investigation commit needed');
              } else {
                // Commit the investigation
                const invCommitSha = await git.commit({
                  fs,
                  dir: gitRoot,
                  author: {
                    name: window.userId?.name || 'elab2arc',
                    email: window.userId?.commit_email || 'elab@dataplan.top',
                  },
                  message: `chore: Update isa.investigation.xlsx with study/assay linkages

Investigation updated with proper ARCtrl linkages to studies and assays
Generated by elab2ARC`
                });
                console.log(`[ISA Gen] Committed investigation: ${invCommitSha}`);

                // Push the investigation commit to remote
                if (params.datahubtoken) {
                  try {
                    const isaPushStrategy = getGitProxyStrategy();
                    // The investigation commit is on the branch that is checked out.
                    const isaBranch = await git.currentBranch({ fs, dir: gitRoot });
                    await safePushToRemote({
                      dir: gitRoot,
                      ref: isaBranch,
                      corsProxy: isaPushStrategy.useProxy ? getGitProxy() : undefined,
                      datahubtoken: params.datahubtoken,
                      author: {
                        name: window.userId?.name || 'elab2arc',
                        email: window.userId?.commit_email || 'elab@dataplan.top',
                      },
                    });
                    console.log(`[ISA Gen] Pushed investigation to remote`);
                  } catch (pushError) {
                    console.warn('[ISA Gen] Could not push investigation:', pushError);
                  }
                } else {
                  console.warn('[ISA Gen] No datahub token - investigation committed but not pushed');
                }
              }
            }
          } catch (invError) {
            console.warn('[ISA Gen] Could not save/commit investigation:', invError);
          }
        }
        // ========== END INVESTIGATION HANDLING ==========

        // All conversions complete - set progress to 100%
        const arcWebUrl = (gitlabURL || '').replace(/\.git$/, '');
        const finalFileUrl = window._lastConversionFileUrl || arcWebUrl;
        const traceChangesUrl = deriveTraceChangesUrl(arcWebUrl || finalFileUrl);
        const successLinks = [
          ...(finalFileUrl ? [{ label: '🔗 View ARC', url: finalFileUrl }] : []),
          ...(traceChangesUrl ? [{ label: '🕒 Trace Changes', url: traceChangesUrl }] : [])
        ];
        // Machine-readable outcome (for scripted/agent use, e.g. the MCP server in mcp/):
        // every requested entry is in exactly one of converted / skipped / failed.
        const requestedEntries = [
          ...(params.elabidList.elabExperimentid || []).filter(Boolean).map(id => `experiment ${id}`),
          ...(params.elabidList.elabResourceid || []).filter(Boolean).map(id => `resource ${id}`)
        ];
        window._lastConversionResult = {
          finishedAt: new Date().toISOString(),
          arcName,
          converted: convertedEntries,
          skippedUnchanged: [...skippedUnchanged],
          failed: requestedEntries.filter(e => !convertedEntries.includes(e) && !skippedUnchanged.includes(e)),
          ...(Array.isArray(window._lastAgentReports) && window._lastAgentReports.length ? { agentReports: [...window._lastAgentReports] } : {})
        };
        if (typeof emitAgentFeedback === 'function') {
          let profileSummary = null;
          try {
            if (window.Elab2ArcDmpBridge && typeof window.Elab2ArcDmpBridge.buildArcIsaProfileFromMemfs === 'function') {
              const p = await window.Elab2ArcDmpBridge.buildArcIsaProfileFromMemfs({ fsImpl: fs, repoRoot: gitRoot });
              profileSummary = {
                title: p.title,
                studies: p.studies.length,
                assays: p.assays.length,
                terms: p.terms.length,
                declared_ontologies: p.declared_ontologies,
                has_license: p.has_license
              };
            }
          } catch (_) {}
          const statusFeedbackEl = document.getElementById('statusAgentFeedbackNotice');
          if (statusFeedbackEl) statusFeedbackEl.replaceChildren();
          await emitAgentFeedback('convert_entries', {
            ok: window._lastConversionResult.failed.length === 0,
            ...window._lastConversionResult,
            ...(profileSummary ? { arc_isa_profile_summary: profileSummary } : {})
          }, statusFeedbackEl).catch(() => {});
        }

        const completionMessage = formatConversionCompletionMessage({
          convertedCount: convertedEntries.length,
          skippedCount: skippedUnchanged.length,
          failedCount: window._lastConversionResult.failed.length,
          totalEntries
        });
        window._lastConversionResult.message = completionMessage;
        updateInfo(`✓ ${completionMessage}`, 100, successLinks);
        const pbarLabel = document.getElementById("pbarLabel");
        if (pbarLabel) {
          pbarLabel.innerHTML = `<strong style="color: #28a745; font-size: 1.1em;">✓ ${escapeSyncHtml(completionMessage)}</strong>`;
        }
        try {
          window.dispatchEvent(new CustomEvent('elab2arc:conversion-complete', {
            detail: {
              ...window._lastConversionResult,
              arcWebUrl,
              finalFileUrl
            }
          }));
        } catch (_) {}

        // Enable "View ARC" button with specific file URL
        setViewArcBtnState(true, finalFileUrl);

        // Save conversion to history
        const conversionEndTime = Date.now();
        const duration = conversionEndTime - conversionStartTime;
        const historyEntry = {
          timestamp: conversionEndTime,
          statusHTML: statusInfo,
          entryCount: totalEntries,
          duration: duration,
          success: true,
          arcName: arcName
        };

        // Add to history array
        conversionHistory.push(historyEntry);

        // Keep only last 5 conversions
        if (conversionHistory.length > 5) {
          conversionHistory.shift();
        }

        // Render the updated history
        renderConversionHistory();

        // Show success notification after a brief delay to ensure modal is visible
        setTimeout(() => {
          showSuccessToast(
            convertedEntries.length === 0 && skippedUnchanged.length > 0
              ? completionMessage
              : (skippedUnchanged.length
                ? `Success! ${convertedEntries.length} of ${totalEntries} eLabFTW entries converted and pushed to ${getShortHostLabel()}; ${skippedUnchanged.length} unchanged ${skippedUnchanged.length === 1 ? 'entry was' : 'entries were'} skipped.`
                : `Success! All ${totalEntries} eLabFTW entries have been converted to ARC format and pushed to ${getShortHostLabel()}.`),
            10000
          );
        }, 500);

        console.log(users);
      } catch (error) {
        console.error("Error processing eLab entries:", error);
        window._lastConversionResult = {
          finishedAt: new Date().toISOString(), arcName, error: error.message || String(error),
          converted: [...convertedEntries], skippedUnchanged: [...skippedUnchanged], failed: []
        };
        if (typeof emitAgentFeedback === 'function') {
          const statusFeedbackEl = document.getElementById('statusAgentFeedbackNotice');
          if (statusFeedbackEl) statusFeedbackEl.replaceChildren();
          await emitAgentFeedback('convert_entries', { ok: false, ...window._lastConversionResult }, statusFeedbackEl).catch(() => {});
        }

        // Save failed conversion to history
        const conversionEndTime = Date.now();
        const duration = conversionEndTime - conversionStartTime;
        const historyEntry = {
          timestamp: conversionEndTime,
          statusHTML: statusInfo + `<div style="margin-bottom: 8px; padding: 6px; border-left: 3px solid #dc3545; background-color: rgba(220,53,69,0.1);"><span style="color: #dc3545; font-weight: bold;">✗ Error:</span> ${escapeSyncHtml(error.message || 'An unexpected error occurred')}</div>`,
          entryCount: 0,
          duration: duration,
          success: false,
          arcName: arcName || 'Unknown'
        };

        // Add to history array
        conversionHistory.push(historyEntry);

        // Keep only last 5 conversions
        if (conversionHistory.length > 5) {
          conversionHistory.shift();
        }

        // Render the updated history
        renderConversionHistory();

        showErrorToast("An unexpected error occurred while processing eLabFTW entries.");
      }
    }
    


    const multiConvertUnlocked = async () => {
      // ============================================================================
      // VALIDATION CHECKS
      // ============================================================================

      // 1. Check if targetPath (ARC selection) is filled
      const targetPathInput = document.getElementById("targetPath");
      if (!targetPathInput || !targetPathInput.value || targetPathInput.value.trim() === '') {
        showWarningToast("Please select an ARC first!<br><br>Go to the ARC tab and select your target ARC from the list.");
        return;
      }

      // 2. Check GitLab URL validity
      const gitlabURL = document.getElementById("gitlabInfo").textContent;
      if (!gitlabURL || gitlabURL.includes("Please select") || gitlabURL.trim() === '') {
        showWarningToast("No ARC selected!<br><br>Please select your ARC from the ARC tab.");
        return;
      }

      // Validate GitLab URL format
      try {
        const url = new URL(gitlabURL);
        if (!url.protocol.startsWith('http')) {
          throw new Error('Invalid protocol');
        }
        if (!gitlabURL.includes('git')) {
          showWarningToast("Invalid ARC URL!<br><br>The URL does not appear to be a valid Git repository URL.<br><br>URL: " + gitlabURL);
          return;
        }
      } catch (error) {
        showWarningToast("Invalid ARC URL format!<br><br>Please make sure you selected a valid ARC.<br><br>URL: " + gitlabURL);
        return;
      }

      // 3. Check if LLM datamap generation is enabled
      // Note: API key validation happens when toggle is switched on
      const datamapSwitch = document.getElementById('enableDatamapSwitch');
      if (datamapSwitch && datamapSwitch.checked) {
        console.log('[Validation] LLM Datamap Generation enabled (API key validated on toggle)');
      }

      // 4. Validate DataHub token
      const datahubToken = document.getElementById("datahubToken");
      if (!datahubToken || !datahubToken.value || datahubToken.value.trim() === '') {
        showWarningToast("DataHub token is missing!<br><br>Please enter your DataHub API token in the Token tab.");
        return;
      }

      // 5. Validate eLabFTW token
      const elabToken = document.getElementById("elabToken");
      if (!elabToken || !elabToken.value || elabToken.value.trim() === '') {
        showWarningToast("eLabFTW token is missing!<br><br>Please enter your eLabFTW API token in the Token tab.");
        return;
      }

      // ============================================================================
      // PROCEED WITH CONVERSION
      // ============================================================================

      // Clear status information from previous conversion
      statusInfo = "";
      const detailedInfo = document.getElementById("detailedStatus");
      if (detailedInfo) {
        detailedInfo.innerHTML = "";
      }

      // Clear files changed section
      const filesChanged = document.getElementById("filesChanged");
      if (filesChanged) {
        filesChanged.innerHTML = "";
      }

      // Clear LLM stream content
      const llmStreamContent = document.getElementById("llmStreamContent");
      if (llmStreamContent) {
        llmStreamContent.innerHTML = "";
      }

      // Clear metadata content
      const metadataContent = document.getElementById("metadataContent");
      if (metadataContent) {
        metadataContent.innerHTML = '<p class="text-muted">No conversion metadata available yet. Metadata is saved after each conversion when LLM is enabled.</p>';
      }

      // Reset progress bar
      const pbarModal = document.getElementById("pbarModal");
      if (pbarModal) {
        pbarModal.style.width = "1%";
        pbarModal.setAttribute("aria-valuenow", "1");
      }

      // Reset progress label
      const pbarLabel = document.getElementById("pbarLabel");
      if (pbarLabel) {
        pbarLabel.innerHTML = "Conversion Status";
      }

      // Record conversion start time
      conversionStartTime = Date.now();

      // Open status modal using Bootstrap API
      const statusModalEl = document.getElementById('statusModal');
      if (statusModalEl) {
        const statusModal = new bootstrap.Modal(statusModalEl, {
          backdrop: true,
          keyboard: true
        });
        statusModal.show();
      }

      // Switch to "Current Conversion" tab programmatically
      const currentTab = document.getElementById('current-tab');
      if (currentTab) {
        const tab = new bootstrap.Tab(currentTab);
        tab.show();
      }

      // Initialize "View ARC" button - disabled with URL stored
      window._lastConversionFileUrl = null;
      setViewArcBtnState(false, gitlabURL.replace(/\.git$/, ''));

      // Get ARC information from arcInfo element (which may contain the full path)
      const arcInfo = document.getElementById("arcInfo").textContent;
      let gitRoot, arcName;

      if (arcInfo && !arcInfo.includes("Please select")) {
        // Extract ARC name from the selected path (could be arc_name/folder/subfolder)
        const pathParts = arcInfo.split('/').filter(p => p);
        gitRoot = pathParts.length > 0 ? pathParts[0] : gitlabURL.split("/").slice(-1)[0].replace(".git", "");
        arcName = gitRoot;
      } else {
        // Fallback to extracting from GitLab URL
        arcName = gitlabURL.split("/").slice(-1)[0].replace(".git", "");
        gitRoot = arcName;
      }

      if (gitRoot.includes("Please select your ARC")) {
        showWarningToast("Please select your ARC.");
        return;
      };

      // Check if ARC was already cloned via folder selector
      const skipCloning = window.arcClonedViaFolderSelector && fs && fs.existsSync(`./${gitRoot}`);

      if (!skipCloning) {
        console.log("Cloning ARC as part of conversion process...");
        deleteAll();
        await cloneARC(gitlabURL, gitRoot);
        refreshTree("./" + gitRoot);
      } else {
        console.log("ARC already cloned via folder selector, skipping clone step");
        // Just refresh the tree to ensure it's up to date
        refreshTree("./" + gitRoot);

        // Show notification that we're using the pre-cloned ARC
        showConversionNotification(`📂 Using pre-cloned ARC: ${gitRoot}`);
      }

      const params = await getParameters();
      // const elabtoken = document.getElementById("elabToken").value;
      // const datahubtoken = document.getElementById("datahubToken").value;
      // const instance = document.getElementById("elabURLInput").value;
      const users = await fetchElabJSON(params.elabtoken, "users", params.instance);

      // Process each experiment ID
      await processElabEntries(params, users, gitlabURL, arcName);
      refreshTree(gitRoot);

      // Reset the flag after conversion
      window.arcClonedViaFolderSelector = false;
    }

    function formatConversionCompletionMessage({ convertedCount = 0, skippedCount = 0, failedCount = 0, totalEntries = 0 } = {}) {
      const entryWord = (n) => (n === 1 ? 'entry' : 'entries');
      if (convertedCount === 0 && skippedCount > 0 && failedCount === 0) {
        return `Done. 0 entries converted, ${skippedCount} unchanged ${entryWord(skippedCount)} skipped.`;
      }
      if (convertedCount > 0 && skippedCount > 0 && failedCount === 0) {
        return `Done. ${convertedCount} ${entryWord(convertedCount)} converted, ${skippedCount} unchanged ${entryWord(skippedCount)} skipped.`;
      }
      if (failedCount > 0) {
        return `Done with warnings. ${convertedCount} converted, ${skippedCount} unchanged skipped, ${failedCount} failed.`;
      }
      if (totalEntries === 0) {
        return 'Done. 0 entries converted.';
      }
      return `Done. ${convertedCount} ${entryWord(convertedCount)} converted.`;
    }

    // Background-tab execution guard:
    //  - Uses MessageChannel (non-RAF, non-throttled macrotask) for cooperative yields.
    //  - Acquires a Web Lock (navigator.locks) while active so Chromium/WebKit do not freeze the tab.
    //  - Emits `elab2arc:visibility-warning` + status log notice when the tab is hidden mid-conversion.
    window.Elab2ArcBackgroundGuard = {
      yieldAsync() {
        if (typeof MessageChannel === 'function') {
          return new Promise((resolve) => {
            const ch = new MessageChannel();
            ch.port1.onmessage = () => {
              try { ch.port1.close(); ch.port2.close(); } catch (_) {}
              resolve();
            };
            ch.port2.postMessage(null);
          });
        }
        return Promise.resolve();
      },
      async runWithBackgroundGuard(taskName, fn, options = {}) {
        const name = String(taskName || 'conversion');
        const logFn = typeof options.onVisibilityChange === 'function' ? options.onVisibilityChange : null;
        let lastHidden = null;

        const notifyVisibility = () => {
          if (typeof document === 'undefined') return;
          const hidden = Boolean(document.hidden || document.visibilityState === 'hidden');
          if (hidden === lastHidden) return;
          lastHidden = hidden;
          const detail = { hidden, taskName: name, timestamp: Date.now() };
          try {
            window.dispatchEvent(new CustomEvent('elab2arc:visibility-warning', { detail }));
          } catch (_) {}
          if (logFn) {
            try { logFn(hidden, detail); } catch (_) {}
          }
        };

        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', notifyVisibility);
          if (document.hidden || document.visibilityState === 'hidden') {
            notifyVisibility();
          }
        }

        const runBody = async () => {
          try {
            return await fn();
          } finally {
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', notifyVisibility);
            }
            if (lastHidden) {
              try {
                window.dispatchEvent(new CustomEvent('elab2arc:visibility-warning', {
                  detail: { hidden: false, taskName: name, ended: true, timestamp: Date.now() }
                }));
              } catch (_) {}
            }
          }
        };

        if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
          return navigator.locks.request(`elab2arc-${name}`, { mode: 'exclusive' }, () => runBody());
        }
        return runBody();
      }
    };

    // =============================================================================
    // MODEL FALLBACK VISIBILITY & CORE HELPERS (Sabrina Bug #5)
    // Wires @harness-analyst's `elab2arc:model-fallback` event into the conversion
    // log and active-model status helper so @ui-redesign can display it prominently.
    // =============================================================================
    (function initModelFallbackStatus() {
      const listeners = new Set();
      const reasonLabels = {
        rate_limit_429: 'rate limit / quota (HTTP 429)',
        server_error_5xx: 'server error (5xx)',
        stream_timeout: 'stream timeout',
        network_error: 'network error'
      };

      const state = {
        activeModel: (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.getActiveModel === 'function')
          ? window.Elab2ArcLLM.getActiveModel()
          : (typeof window.localStorage !== 'undefined' ? (window.localStorage.getItem('llmModel') || 'glm-5.3-flash') : 'glm-5.3-flash'),
        fallbackActive: false,
        fromModel: null,
        toModel: null,
        provider: null,
        reason: null,
        status: null,
        message: '',
        timestamp: null
      };

      function getActiveModelStatus() {
        const reasonText = state.reason ? (reasonLabels[state.reason] || state.reason) : '';
        return {
          ...state,
          badgeText: state.fallbackActive && state.toModel
            ? `${state.toModel} (fallback from ${state.fromModel || 'primary'})`
            : `${state.activeModel || 'glm-5.3-flash'}, quota OK`,
          badgeClass: state.fallbackActive ? 'bg-warning text-dark' : 'bg-success-subtle text-success-emphasis',
          reasonText
        };
      }

      function syncDomBadges() {
        if (typeof document === 'undefined') return;
        const snapshot = getActiveModelStatus();
        const badges = document.querySelectorAll('#llmActiveModelBadge, [data-llm-model-badge]');
        badges.forEach((el) => {
          el.textContent = snapshot.badgeText;
          el.classList.remove('bg-warning', 'text-dark', 'bg-success-subtle', 'text-success-emphasis', 'bg-success');
          snapshot.badgeClass.split(' ').forEach(c => { if (c) el.classList.add(c); });
          if (snapshot.fallbackActive && snapshot.message) {
            el.setAttribute('title', snapshot.message);
          }
        });
      }

      function handleModelFallback(detail) {
        if (!detail || typeof detail !== 'object') return;
        state.fallbackActive = true;
        state.fromModel = detail.fromModel || state.activeModel || null;
        state.toModel = detail.toModel || detail.model || null;
        if (state.toModel) state.activeModel = state.toModel;
        state.provider = detail.provider || null;
        state.reason = detail.reason || 'fallback';
        state.status = detail.status ?? null;
        state.message = detail.message || `Switched from ${state.fromModel} to ${state.toModel}`;
        state.timestamp = detail.timestamp || Date.now();

        const snapshot = getActiveModelStatus();
        syncDomBadges();

        const logMsg = `⚠️ Model fallback: switched from ${snapshot.fromModel || 'primary'} to ${snapshot.toModel || 'fallback'} (${snapshot.reasonText || snapshot.reason})`;
        if (typeof updateInfo === 'function' && (window._conversionRunning || (typeof document !== 'undefined' && document.getElementById('detailedStatus')))) {
          try {
            const pbar = typeof document !== 'undefined' ? document.getElementById('pbarModal') : null;
            const currentPct = pbar ? Number(pbar.getAttribute('aria-valuenow') || 0) : 0;
            updateInfo(logMsg, currentPct);
          } catch (_) {}
        }
        if (typeof showWarningToast === 'function') {
          try { showWarningToast(logMsg, 8000); } catch (_) {}
        }
        listeners.forEach(cb => {
          try { cb(snapshot); } catch (_) {}
        });
      }

      function resetFallbackStatus(activeModel) {
        if (activeModel) state.activeModel = activeModel;
        state.fallbackActive = false;
        state.fromModel = null;
        state.toModel = null;
        state.reason = null;
        state.status = null;
        state.message = '';
        state.timestamp = null;
        syncDomBadges();
      }

      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('elab2arc:model-fallback', (ev) => {
          handleModelFallback(ev && ev.detail ? ev.detail : ev);
        });
      }

      window.Elab2ArcModelStatus = {
        getActiveModelStatus,
        handleModelFallback,
        resetFallbackStatus,
        onStatusChange(cb) {
          if (typeof cb !== 'function') return () => {};
          listeners.add(cb);
          return () => listeners.delete(cb);
        }
      };
    })();

    window.Elab2ArcCoreHelpers = {
      formatConversionCompletionMessage,
      sanitizeArcProjectSlug,
      sanitizeGitLabDescription,
      buildSourceAwareCommitMessage
    };

    // A conversion and a "Check for changes" both replace the in-memory ARC, so only one of
    // them may run at a time.
    multiConvert = async () => {
      if (window._conversionRunning || syncCheckRunning) {
        showWarningToast('Please wait until the running conversion or check has finished.');
        return;
      }
      window._conversionRunning = true;
      window._conversionAttempts = (window._conversionAttempts || 0) + 1; // lets scripts see a run that ended early
      try {
        return await window.Elab2ArcBackgroundGuard.runWithBackgroundGuard(
          'elabftw-convert',
          () => multiConvertUnlocked(),
          {
            onVisibilityChange(hidden) {
              if (hidden) {
                const pbar = document.getElementById('pbarModal');
                const currentPct = pbar ? Number(pbar.getAttribute('aria-valuenow') || 0) : 0;
                updateInfo('⚠️ Browser tab is hidden — browsers may throttle background tabs. Keep this tab visible for fastest conversion.', currentPct);
              }
            }
          }
        );
      } finally {
        window._conversionRunning = false;
      }
    };

    // =============================================================================
    // INCREMENTAL SYNC: "Check for changes"
    // =============================================================================
    // Clones the selected ARC, reads its sync records (.elab2arc/sync/...) and compares
    // every recorded entry, plus the currently selected entry IDs, with the live eLabFTW
    // instance. Read-only: nothing is written to the ARC or to eLabFTW.

    const SYNC_STATUS_STYLE = {
      'new': ['bg-primary', 'New: never converted into this ARC'],
      'changed': ['bg-warning text-dark', 'Changed in eLabFTW since the last conversion'],
      'missing': ['bg-warning text-dark', 'Unchanged, but its ARC folder is gone'],
      'retargeted': ['bg-warning text-dark', 'Unchanged, but recorded under a different ARC folder'],
      'invalid-record': ['bg-warning text-dark', 'Its sync record in the ARC is unreadable; it will be converted again'],
      'edited': ['bg-warning text-dark', 'Edited in this browser\'s preview; it will be converted'],
      'llm-requested': ['bg-warning text-dark', 'Converted earlier without LLM annotation; the LLM switch is on'],
      'unchanged': ['bg-success', 'Unchanged since the last conversion'],
      'deleted': ['bg-secondary', 'No longer found in eLabFTW (ARC copy kept)'],
      'not-found': ['bg-secondary', 'Not found in eLabFTW'],
      'other-instance': ['bg-light text-dark', 'Converted from another eLabFTW instance (not checked)'],
      'error': ['bg-danger', 'Could not be checked']
    };

    function escapeSyncHtml(text) {
      return String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // The protocol body of an eLabFTW entry is HTML written by a user in the notebook.
    // It is rendered in the status table and in the preview, both in this app's origin,
    // where the eLabFTW and DataHUB tokens live: a script, an event handler or a
    // javascript: link in a body would run here. DOMPurify removes them; images and
    // tables (USE_PROFILES.html) are kept, because a protocol uses them.
    // This is DOMPurify's own URI check plus 'blob:', which the attachment previews
    // need (their object URLs).
    const PROTOCOL_ALLOWED_URI_REGEXP = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

    // 'target' is not in DOMPurify's default allow-list, but the app itself writes
    // target="_blank" into the protocol links of an eLabFTW body (see
    // processExperiment), and a protocol that links to the notebook should keep
    // opening in a new tab. Such a link gets rel="noopener noreferrer", so the
    // opened page cannot reach back into this window.
    function protocolSanitizerHook(node) {
      if (node.tagName === 'A' && node.getAttribute('target') === '_blank') {
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }

    // Fails closed: without DOMPurify the body is shown as text, never as markup.
    function sanitizeProtocolHtml(html) {
      const raw = String(html ?? '');
      const purifier = window.DOMPurify;
      if (!purifier || typeof purifier.sanitize !== 'function') {
        console.warn('DOMPurify is not available: the protocol body is shown as plain text.');
        return escapeSyncHtml(raw);
      }
      try {
        purifier.addHook('afterSanitizeAttributes', protocolSanitizerHook);
        try {
          return purifier.sanitize(raw, {
            USE_PROFILES: { html: true },
            ALLOWED_URI_REGEXP: PROTOCOL_ALLOWED_URI_REGEXP,
            ADD_ATTR: ['target']
          });
        } finally {
          purifier.removeHook('afterSanitizeAttributes', protocolSanitizerHook);
        }
      } catch (error) {
        console.error('DOMPurify could not sanitise the protocol body:', error);
        return escapeSyncHtml(raw);
      }
    }

    // Text for HTML contexts: everything escaped, then only attribute-less
    // formatting tags restored. A tag with attributes stays escaped, so callers
    // cannot smuggle event handlers or styles into a toast or a status message.
    function formatMessageHtml(text) {
      return escapeSyncHtml(text).replace(/&lt;\/?(?:br|b|strong|em|code|i)&gt;/gi, match => {
        const tag = match.replace(/&lt;|&gt;/g, '').toLowerCase();
        return tag.startsWith('/') ? `</${tag.slice(1)}>` : `<${tag}>`;
      });
    }

    // Only http(s) links may be rendered: a javascript: or data: URL would run
    // in the app's own origin, where the tokens live.
    function safeHttpUrl(url) {
      try {
        const parsed = new URL(String(url ?? '').trim());
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.href : null;
      } catch (e) {
        return null;
      }
    }

    // Link badges of the status log. URL and label come from a git host, so both
    // are escaped, and a target that is not http(s) is dropped.
    function formatStatusLinks(links) {
      return (links || []).map(link => {
        const url = safeHttpUrl(link && link.url);
        if (!url) return '';
        const label = escapeSyncHtml(link.label != null ? link.label : url);
        return `<a href="${escapeSyncHtml(url)}" target="_blank" rel="noopener noreferrer" class="badge bg-light text-dark border ms-1" style="text-decoration:none;font-size:0.75em;">${label}</a>`;
      }).join('');
    }

    // Live-entry fetcher for Elab2ArcSync.collectStatuses(): null for "not found",
    // throws for anything else so an auth or network failure is never reported as "deleted".
    function makeSyncEntryFetcher(elabtoken, instance) {
      let users = null;
      return async (type, id) => {
        if (users === null) {
          const list = await fetchElabJSON(elabtoken, 'users', instance);
          users = Array.isArray(list) ? list : [];
        }
        const endpoint = type === 'resource' ? 'items' : 'experiments';
        const res = await fetchElabJSON(elabtoken, `${endpoint}/${id}`, instance);
        const status = res?.statuscode ?? res?.code;
        if (status === 404) return null;
        if (res instanceof Error) throw res;
        if (!res || (status && status >= 400) || res.id === undefined) {
          throw new Error(`eLabFTW returned ${status || 'no data'} for ${type} ${id}`);
        }
        return withOwnerEmail(res, users);
      };
    }

    let syncCheckRunning = false;

    window.checkArcForChanges = async function (opts = {}) {
      // One operation at a time: the check replaces the in-memory ARC a conversion works on.
      if (syncCheckRunning || window._conversionRunning) {
        showWarningToast('Please wait until the running conversion or check has finished.');
        return null;
      }
      const inlineWorkbench = Boolean(opts && opts.inlineWorkbench);
      let gitlabURL = (document.getElementById("gitlabInfo")?.textContent || '').trim();
      let arcName = '';

      // Unified ARC target resolution: hydrate from URL (?arc=), sideState, userProjects, cache, or live DataHUB search
      if (typeof window.resolveActiveArcTarget === 'function') {
        if (inlineWorkbench && (!gitlabURL || gitlabURL.includes('Please select')) && typeof window.setArcSidePaneLoading === 'function') {
          const hintName = String(opts?.arcName || '').trim() || (typeof window.parseUrlNavState === 'function' ? window.parseUrlNavState(window.location.href).arc : '');
          if (hintName) {
            window.setArcSidePaneLoading(hintName, `Resolving ${hintName} repository URL from DataHUB…`);
          }
        }
        const resolved = await window.resolveActiveArcTarget({
          arcNameHint: opts?.arcName || '',
          allowRemoteFetch: true
        });
        if (resolved && resolved.ok && resolved.gitUrl) {
          gitlabURL = resolved.gitUrl;
          arcName = resolved.arcName;
        } else if (resolved && !resolved.ok) {
          if (resolved.reason === 'missing_token') {
            showWarningToast(resolved.message);
            if (inlineWorkbench && typeof window.renderSideBySideArcPane === 'function') {
              window.renderSideBySideArcPane({ arcName: resolved.arcName || '', gitUrl: '' });
            }
            return null;
          }
          if (resolved.reason === 'not_found') {
            showWarningToast(resolved.message);
            if (inlineWorkbench && typeof window.renderSideBySideArcPane === 'function') {
              window.renderSideBySideArcPane({ arcName: resolved.arcName || '', gitUrl: '', error: resolved.message });
            }
            return null;
          }
        }
      }

      if (!gitlabURL || gitlabURL.includes("Please select") || gitlabURL.trim() === '') {
        if (inlineWorkbench && typeof window.navigateToTab === 'function') {
          window.navigateToTab('sideBySideTab', { arc: '', path: '' });
          showWarningToast("Select an ARC repository on the right pane to clone and check for changes.");
          return null;
        }
        showWarningToast("No ARC selected!<br><br>Please select your ARC from the ARC or Side-by-Side tab.");
        return null;
      }
      if (!window.Elab2ArcSync) {
        showErrorToast("Change detection module is not loaded.");
        return null;
      }
      const arcInfo = document.getElementById("arcInfo").textContent;
      if (!arcName) {
        arcName = (arcInfo && !arcInfo.includes("Please select"))
          ? arcInfo.split('/').filter(p => p)[0]
          : gitlabURL.split("/").slice(-1)[0].replace(".git", "");
      }
      const gitRoot = arcName + '/';

      const body = document.getElementById('syncCheckBody');
      const modalEl = document.getElementById('syncCheckModal');
      const checkBtn = document.getElementById('syncCheckBtn');
      const inlineCheckBtn = document.getElementById('elabCheckChangesBtn');
      if (inlineWorkbench && typeof window.navigateToTab === 'function') {
        const sbsTab = document.getElementById('sideBySideTab');
        if (sbsTab && sbsTab.classList.contains('d-none')) {
          window.navigateToTab('sideBySideTab', { arc: arcName, gitUrl: gitlabURL, autoClone: false });
        }
      }
      if (body) body.innerHTML = '<p class="text-muted">Cloning the ARC and comparing it with eLabFTW…</p>';
      const selectBtn = document.getElementById('syncCheckSelectBtn');
      if (selectBtn) selectBtn.disabled = true;
      if (!inlineWorkbench && modalEl && window.bootstrap?.Modal) {
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
      }
      if (inlineWorkbench && typeof window.setArcSidePaneLoading === 'function') {
        window.setArcSidePaneLoading(arcName, 'Cloning ARC into browser memfs & analyzing previous sync records…');
      }
      syncCheckRunning = true;
      if (checkBtn) checkBtn.disabled = true;
      if (inlineCheckBtn) {
        inlineCheckBtn.disabled = true;
        inlineCheckBtn.textContent = '⏳ Checking…';
      }

      try {
        // Clone without cloneARC()'s global loading modal: Bootstrap cannot stack two modals.
        deleteAll();
        await datahubClone(gitlabURL, arcName, document.getElementById("datahubToken").value);
        refreshTree("./" + arcName);
        setViewArcBtnState(true, gitlabURL.replace(/\.git$/, ''));
        const params = await getParameters();
        const targetPathInput = document.getElementById("targetPath");
        const targetPath = targetPathInput ? targetPathInput.value.trim() : "";
        let extraEntries = [
          ...(params.elabidList.elabExperimentid || []).filter(Boolean).map(id => ({ type: 'experiment', id })),
          ...(params.elabidList.elabResourceid || []).filter(Boolean).map(id => ({ type: 'resource', id }))
        ];
        // In side-by-side workbench mode, if no entries are selected yet, compare all currently shown table entries
        if (inlineWorkbench && extraEntries.length === 0) {
          const domRows = document.querySelectorAll('#elabTable tr.elab-entry-row');
          extraEntries = Array.from(domRows).slice(0, 50).map(tr => ({
            type: String(tr.dataset.entryType || 'experiment').toLowerCase(),
            id: tr.dataset.entryId
          })).filter(item => item.id);
        }
        const useOnlySelected = (opts && typeof opts.onlySelected === 'boolean')
          ? opts.onlySelected
          : (!inlineWorkbench && extraEntries.length > 0);
        const result = await Elab2ArcSync.collectStatuses({
          fs, gitRoot, instance: params.instance,
          fetchEntry: makeSyncEntryFetcher(params.elabtoken, params.instance),
          extraEntries,
          onlySelected: useOnlySelected,
          expectedTargetFor: (type, entry) => entryTargetInArc(targetPath, arcName, entry.title)
        });
        result.rows = result.rows.map(row => (row.status === 'other-instance' || row.status === 'error' ||
          row.status === 'deleted' || row.status === 'not-found') ? row : applyConversionPolicy(row, row.id));
        window._lastSyncCheck = { arcName, instance: params.instance, ...result };
        renderSyncCheck(result);
        if (typeof window.renderSideBySideArcPane === 'function') {
          await window.renderSideBySideArcPane({ arcName, gitUrl: gitlabURL, syncResult: result, cloned: true });
        }
        if (inlineWorkbench) {
          const changedN = result.rows.filter(r => r.status === 'changed').length;
          const syncedN = result.rows.filter(r => r.status === 'unchanged').length;
          const newN = result.rows.filter(r => r.status === 'new').length;
          showSuccessToast(`ARC analyzed: ${changedN} modified, ${syncedN} synced, ${newN} new.`, 5000);
        }
        return result;
      } catch (error) {
        console.error('[Sync] Check for changes failed:', error);
        if (body) body.innerHTML = `<div class="alert alert-danger">Check failed: ${escapeSyncHtml(error.message || error)}</div>`;
        if (inlineWorkbench && typeof window.renderSideBySideArcPane === 'function') {
          await window.renderSideBySideArcPane({ arcName, gitUrl: gitlabURL, error: error.message || String(error), cloned: false });
        }
        return null;
      } finally {
        syncCheckRunning = false;
        if (checkBtn) checkBtn.disabled = false;
        if (inlineCheckBtn) {
          inlineCheckBtn.disabled = false;
          inlineCheckBtn.textContent = '🔄 Check for Changes';
        }
      }
    };

    // -------------------------------------------------------------------------
    // DataPLAN DMP & FAIR Audit Browser UI (Zero Remote Docker; CORS to mcp.dataplan.top)
    // -------------------------------------------------------------------------
    let lastDmpSyncContext = null;

    window.commitAndPushArcDmp = async function ({ arcName, repoRoot, writtenFiles = [], templateId = 'horizon_europe' } = {}) {
      const datahubtoken = document.getElementById('datahubToken')?.value || '';
      const dir = String(repoRoot || (arcName ? `./${arcName}` : '')).replace(/\/+$/, '');
      if (!dir || !fs.existsSync(dir)) {
        throw new Error('ARC repository is not cloned in memfs.');
      }
      if (!datahubtoken) {
        throw new Error('DataHUB token is required to commit and push resources/dmp/ files.');
      }
      const filesToAdd = writtenFiles.length > 0
        ? writtenFiles
        : ['resources/dmp/dataplan.json', 'resources/dmp/madmp.json', 'resources/dmp/dmp-report.md'];
      const staged = [];
      for (const rel of filesToAdd) {
        const cleanRel = String(rel).replace(/^\/+/, '');
        if (fs.existsSync(`${dir}/${cleanRel}`)) {
          await git.add({ fs, dir, filepath: cleanRel });
          staged.push(cleanRel);
        }
      }
      if (staged.length === 0) {
        throw new Error('No DMP files found in resources/dmp/ to commit.');
      }
      const author = { name: 'elab2arc', email: 'elab@dataplan.top' };
      const sha = await git.commit({
        fs,
        dir,
        author,
        message: `docs(dmp): sync DataPLAN DMP (${templateId})\n\nFiles: ${staged.join(', ')}\nTool: elab2ARC + DataPLAN MCP`
      });
      const pushStrategy = typeof getGitProxyStrategy === 'function' ? getGitProxyStrategy() : { useProxy: false };
      const pushProxy = pushStrategy.useProxy && typeof getGitProxy === 'function' ? getGitProxy() : undefined;
      const pushResult = await safePushToRemote({
        dir,
        ref: 'main',
        corsProxy: pushProxy,
        datahubtoken,
        author
      });
      return { ok: true, commit: sha, staged, pushResult };
    };

    function dmpEl(tag, cls, text) {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function renderDmpAuditOutput(container, payload) {
      if (!container) return;
      container.replaceChildren();
      if (!payload) return;

      if (!payload.ok) {
        const errBox = dmpEl('div', 'alert alert-warning mb-2');
        errBox.appendChild(dmpEl('strong', '', 'Audit could not complete via DataPLAN MCP: '));
        errBox.appendChild(document.createTextNode(String(payload.error || 'Unknown error')));
        container.appendChild(errBox);
        if (payload.local_profile_summary) {
          const s = payload.local_profile_summary;
          const info = dmpEl('div', 'small text-muted',
            `Local ARC snapshot: "${s.title}" · ${s.studies} study sheet(s), ${s.assays} assay sheet(s), ${s.terms} ISA term slot(s), LICENSE: ${s.has_license ? 'yes' : 'no'}, stored DMP: ${payload.stored_dmp_found ? payload.stored_dmp_path : 'none'}.`);
          container.appendChild(info);
        }
        return;
      }

      const r = payload.report || {};
      const sm = r.summary || {};
      const gate = String(r.gate_status || 'warn').toLowerCase();
      const gateCls = gate === 'pass' ? 'bg-success' : (gate === 'fail' ? 'bg-danger' : 'bg-warning text-dark');

      const head = dmpEl('div', 'd-flex flex-wrap align-items-center gap-2 mb-3');
      head.appendChild(dmpEl('span', `badge ${gateCls} fs-6 text-uppercase`, `Gate: ${gate}`));
      head.appendChild(dmpEl('span', 'badge bg-primary', `ARC FAIR: ${sm.arc_fair_score_pct ?? '-'}%`));
      head.appendChild(dmpEl('span', 'badge bg-info text-dark', `MI Compliance: ${sm.mi_compliance_pct ?? '-'}%`));
      head.appendChild(dmpEl('span', 'badge bg-secondary', `Terminology Grounding: ${sm.terminology_grounding_pct ?? '-'}%`));
      head.appendChild(dmpEl('span', 'badge bg-light text-dark border',
        payload.stored_dmp_found ? `DMP: ${payload.stored_dmp_path}` : 'DMP: inferred (not yet saved in ARC)'));
      container.appendChild(head);

      // MI Standards table
      if (Array.isArray(r.mi_standards) && r.mi_standards.length > 0) {
        container.appendChild(dmpEl('h6', 'mt-2 mb-1', 'Minimal Information Standards'));
        const ul = dmpEl('ul', 'list-group list-group-flush mb-3 small');
        for (const st of r.mi_standards) {
          const li = dmpEl('li', 'list-group-item px-0 py-1 d-flex justify-content-between align-items-start');
          const left = dmpEl('div');
          left.appendChild(dmpEl('strong', '', `${st.label || st.standard} `));
          left.appendChild(dmpEl('span', 'text-muted', `(${st.required_passed}/${st.required_total} required)`));
          if (Array.isArray(st.findings) && st.findings.length > 0) {
            for (const f of st.findings.slice(0, 4)) {
              left.appendChild(dmpEl('div', 'text-muted ms-2', `• [${f.severity}/${f.status}] ${f.message}`));
            }
          }
          const badgeCls = st.status === 'pass' ? 'bg-success' : (st.status === 'partial' ? 'bg-warning text-dark' : 'bg-danger');
          li.append(left, dmpEl('span', `badge ${badgeCls}`, st.status));
          ul.appendChild(li);
        }
        container.appendChild(ul);
      }

      // Terminology summary + suggested fixes (filtered for lexical relevance & valid accession)
      const term = r.terminology || {};
      const rawFixes = Array.isArray(term.suggested_fixes) ? term.suggested_fixes : [];
      const filteredRes = (window.Elab2ArcDmpBridge && typeof window.Elab2ArcDmpBridge.filterOntologySuggestions === 'function')
        ? window.Elab2ArcDmpBridge.filterOntologySuggestions(rawFixes)
        : { kept: rawFixes, filteredOut: 0 };
      const keptFixes = filteredRes.kept;
      const totalFilteredOut = (Number(term.filtered_low_confidence_count) || 0) + (filteredRes.filteredOut || 0);

      container.appendChild(dmpEl('h6', 'mt-2 mb-1',
        `Ontology Terminology (${term.verified_count ?? 0}/${term.total_unique_terms ?? 0} verified · ${term.ungrounded_count ?? 0} ungrounded · ${term.invalid_count ?? 0} invalid · ${term.obsolete_count ?? 0} obsolete)`));
      if (keptFixes.length > 0) {
        const wrap = dmpEl('div', 'table-responsive');
        const tbl = dmpEl('table', 'table table-sm table-bordered small mb-2 mobile-card-table dmp-fixes-table');
        const thead = document.createElement('thead');
        const htr = document.createElement('tr');
        for (const h of ['Location', 'Current Term', 'Suggested Ontology Term', 'Resolver']) {
          htr.appendChild(dmpEl('th', '', h));
        }
        thead.appendChild(htr);
        tbl.appendChild(thead);
        const tbody = document.createElement('tbody');
        for (const fix of keptFixes.slice(0, 12)) {
          const tr = document.createElement('tr');
          const locTd = dmpEl('td', 'font-monospace dmp-col-loc', fix.location || '');
          locTd.setAttribute('data-label', 'Location');
          const curTd = dmpEl('td', 'dmp-col-cur', fix.current?.value || '');
          curTd.setAttribute('data-label', 'Current Term');
          const sugTd = dmpEl('td', 'dmp-col-sug', `${fix.suggested?.value || ''} (${fix.suggested?.tan || ''})`);
          sugTd.setAttribute('data-label', 'Suggested Term');
          const resTd = dmpEl('td', 'dmp-col-res', fix.suggested?.resolver || '');
          resTd.setAttribute('data-label', 'Resolver');
          tr.append(locTd, curTd, sugTd, resTd);
          tbody.appendChild(tr);
        }
        tbl.appendChild(tbody);
        wrap.appendChild(tbl);
        container.appendChild(wrap);
      } else if (totalFilteredOut > 0) {
        container.appendChild(dmpEl('p', 'small text-muted mb-2',
          `No high-confidence ontology suggestions (${totalFilteredOut} low-relevance suggestion${totalFilteredOut === 1 ? '' : 's'} filtered out).`));
      }
    }

    function renderDmpSyncOutput(container, payload) {
      if (!container) return;
      container.replaceChildren();
      const box = dmpEl('div', 'alert alert-success py-2 small mb-2');
      const written = (payload.written_files || []).join(', ');
      box.appendChild(dmpEl('strong', '', 'DMP written to memfs: '));
      box.appendChild(document.createTextNode(written || 'none'));
      if (payload.merge_changes && payload.merge_changes.merged) {
        box.appendChild(dmpEl('div', 'mt-1',
          `Non-destructive merge preserved ${payload.merge_changes.preserved_user_fields_count} existing field(s) and added ${payload.merge_changes.added_flags.length} ARC flag(s).`));
      }
      if (payload.madmp_validation) {
        box.appendChild(dmpEl('div', 'mt-1',
          `RDA maDMP 1.2 schema valid: ${payload.madmp_validation.valid ? 'YES' : 'NO'} · FAIR score: ${payload.fair_audit?.score_pct ?? '-'}% (${payload.fair_audit?.grade ?? '-'})`));
      }
      container.appendChild(box);
      if (payload.warnings && payload.warnings.length > 0) {
        container.appendChild(dmpEl('div', 'alert alert-warning py-1 small', payload.warnings.join(' | ')));
      }
      if (payload.rendered_dmp && payload.rendered_dmp.content) {
        const pre = dmpEl('pre', 'border rounded p-2 bg-light small', payload.rendered_dmp.content.slice(0, 4000));
        pre.style.maxHeight = '260px';
        pre.style.overflow = 'auto';
        container.appendChild(pre);
      }
    }

    async function emitAgentFeedback(eventType, result, uiContainer) {
      if (!window.Elab2ArcDmpBridge) return null;
      const status = window.Elab2ArcMCP ? window.Elab2ArcMCP.getStatus() : null;
      const envelope = window.Elab2ArcDmpBridge.buildAgentFeedbackEnvelope({ eventType, result, status });
      window._lastAgentFeedback = envelope;
      const copyBtn = document.getElementById('dmpCopyFeedbackBtn');
      if (copyBtn) copyBtn.disabled = false;
      const statusCopyBtn = document.getElementById('statusCopyFeedbackBtn');
      if (statusCopyBtn) {
        statusCopyBtn.disabled = false;
        statusCopyBtn.classList.remove('d-none');
      }

      const cb = window._pendingAgentCallback;
      if (cb && cb.callbackUrl) {
        const postRes = await window.Elab2ArcDmpBridge.postLocalAgentFeedback({
          callbackUrl: cb.callbackUrl,
          nonce: cb.nonce,
          eventType,
          payload: result
        });
        if (uiContainer) {
          const noteCls = postRes.ok ? 'alert alert-success py-1 px-2 small mt-2 mb-0' : 'alert alert-warning py-1 px-2 small mt-2 mb-0';
          const noteText = postRes.ok
            ? `✅ Feedback sent to local agent (${cb.callbackUrl})`
            : `⚠️ Local agent callback unreachable (${postRes.error || 'failed'}) — use "Copy Feedback JSON" below.`;
          uiContainer.appendChild(dmpEl('div', noteCls, noteText));
        }
        return { envelope, callback: postRes };
      }
      return { envelope, callback: null };
    }

    let lastFairEvalInput = null;
    let fairEvalInFlight = false;
    window._lastFairEvaluation = null;

    function fmtFairScoreBadge(val) {
      const n = Number(val || 0);
      const cls = n >= 1.0 ? 'bg-success' : (n >= 0.5 ? 'bg-warning text-dark' : 'bg-secondary');
      return dmpEl('span', `badge ${cls}`, n.toFixed(1));
    }

    function fmtFairDeltaBadge(delta) {
      const n = Number(delta || 0);
      if (n > 0) return dmpEl('span', 'badge bg-success-subtle text-success border border-success-subtle', `+${n.toFixed(1)}`);
      if (n < 0) return dmpEl('span', 'badge bg-danger-subtle text-danger border border-danger-subtle', n.toFixed(1));
      return dmpEl('span', 'text-muted small', '—');
    }

    function buildStackedFairProgress(beforePct, afterPct) {
      const b = Math.max(0, Math.min(100, Number(beforePct || 0)));
      const a = Math.max(0, Math.min(100, Number(afterPct || 0)));
      const gain = Math.max(0, Math.min(100 - b, a - b));
      const wrap = dmpEl('div', 'progress');
      wrap.style.height = '10px';
      wrap.setAttribute('role', 'progressbar');
      wrap.setAttribute('aria-label', `FAIR score improved from ${b}% to ${a}%`);
      wrap.setAttribute('aria-valuenow', String(a));
      wrap.setAttribute('aria-valuemin', '0');
      wrap.setAttribute('aria-valuemax', '100');

      const baseBar = dmpEl('div', 'progress-bar bg-secondary');
      baseBar.style.width = `${b}%`;
      baseBar.title = `Before (Raw): ${b.toFixed(1)}%`;

      const gainBar = dmpEl('div', 'progress-bar bg-success');
      gainBar.style.width = `${gain}%`;
      gainBar.title = `Improvement from elab2ARC: +${(a - b).toFixed(1)}%`;

      wrap.append(baseBar, gainBar);
      return wrap;
    }

    function renderFairEvaluationOutput(container, report) {
      if (!container) return;
      container.replaceChildren();
      if (!report || !report.ok) {
        const box = dmpEl('div', 'alert alert-warning mb-0');
        box.appendChild(dmpEl('div', 'fw-semibold',
          (report && report.error) ? String(report.error) : 'Could not evaluate FAIR maturity for this ARC.'));
        if (report && report.guidance) {
          box.appendChild(dmpEl('div', 'small mt-1', String(report.guidance)));
        }
        container.appendChild(box);
        return;
      }

      const beforePct = report.before.overallPct;
      const afterPct = report.after.overallPct;
      const deltaPct = report.improvement.overallDeltaPct;
      const modeLabel = report.conversionMode === 'llm_assisted' ? 'LLM-Assisted ARC' : 'Deterministic ARC';

      // 1. Hero Before -> After Improvement Card
      const hero = dmpEl('div', 'card border-success-subtle bg-light mb-3');
      const heroBody = dmpEl('div', 'card-body py-3');

      const topRow = dmpEl('div', 'd-flex flex-wrap justify-content-between align-items-center gap-2 mb-2');
      const titleGroup = dmpEl('div', 'd-flex flex-wrap align-items-center gap-2');
      titleGroup.appendChild(dmpEl('span', 'fw-semibold', `ARC: ${report.arcName}`));
      titleGroup.appendChild(dmpEl('span',
        report.conversionMode === 'llm_assisted' ? 'badge bg-primary' : 'badge bg-info text-dark',
        modeLabel));
      titleGroup.appendChild(dmpEl('span', 'badge bg-white text-dark border',
        `Baseline: ${report.baseline.label}`));

      const gainPill = dmpEl('span',
        deltaPct > 0 ? 'badge bg-success fs-6' : 'badge bg-secondary fs-6',
        `${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1)}% FAIR Improvement`);
      topRow.append(titleGroup, gainPill);
      heroBody.appendChild(topRow);

      const scoreRow = dmpEl('div', 'd-flex flex-wrap align-items-baseline gap-3 mb-2');
      const beforeBlock = dmpEl('div', 'small');
      beforeBlock.appendChild(dmpEl('span', 'text-muted', 'Before (Raw Input): '));
      beforeBlock.appendChild(dmpEl('strong', 'text-secondary fs-5', `${beforePct.toFixed(1)}%`));

      const arrow = dmpEl('span', 'text-muted fw-bold', '→');

      const afterBlock = dmpEl('div', 'small');
      afterBlock.appendChild(dmpEl('span', 'text-muted', 'After (Converted ARC): '));
      afterBlock.appendChild(dmpEl('strong', 'text-success fs-4', `${afterPct.toFixed(1)}%`));

      const indSummary = dmpEl('div', 'small text-muted ms-auto',
        `${report.improvement.improvedIndicators}/${report.improvement.totalIndicators} indicators improved · ${report.improvement.passingIndicators} full pass · ${report.improvement.partialIndicators} partial`);
      scoreRow.append(beforeBlock, arrow, afterBlock, indSummary);
      heroBody.appendChild(scoreRow);

      heroBody.appendChild(buildStackedFairProgress(beforePct, afterPct));
      const legend = dmpEl('div', 'd-flex flex-wrap gap-3 mt-1 small text-muted');
      legend.appendChild(dmpEl('span', '', `■ Gray: Raw baseline (${beforePct.toFixed(1)}%)`));
      legend.appendChild(dmpEl('span', 'text-success', `■ Green: elab2ARC FAIR gain (+${Math.max(0, deltaPct).toFixed(1)}%)`));
      heroBody.appendChild(legend);

      hero.appendChild(heroBody);
      container.appendChild(hero);

      // 2. 4 FAIR Pillars Grid (F, A, I, R)
      const pillarRow = dmpEl('div', 'row g-2 mb-3');
      for (const p of (report.pillars || [])) {
        const col = dmpEl('div', 'col-12 col-sm-6 col-lg-3');
        const card = dmpEl('div', 'card h-100');
        const cb = dmpEl('div', 'card-body p-2');
        const head = dmpEl('div', 'd-flex justify-content-between align-items-center mb-1');
        head.appendChild(dmpEl('span', 'fw-semibold small', p.name));
        head.appendChild(dmpEl('span',
          p.deltaPct > 0 ? 'badge bg-success-subtle text-success border border-success-subtle' : 'badge bg-light text-muted border',
          `${p.deltaPct >= 0 ? '+' : ''}${p.deltaPct.toFixed(1)}%`));
        cb.appendChild(head);
        cb.appendChild(dmpEl('div', 'small text-muted mb-1',
          `${p.beforePct.toFixed(1)}% → ${p.afterPct.toFixed(1)}%`));
        cb.appendChild(buildStackedFairProgress(p.beforePct, p.afterPct));
        card.appendChild(cb);
        col.appendChild(card);
        pillarRow.appendChild(col);
      }
      container.appendChild(pillarRow);

      // 3. Layer 1 (ISA Structure) + Layer 2 (ARC 2.0 & invenio@3.2.0 Readiness)
      const layerRow = dmpEl('div', 'row g-2 mb-3');

      const l1Col = dmpEl('div', 'col-12 col-lg-6');
      const l1Card = dmpEl('div', 'card h-100');
      const l1Body = dmpEl('div', 'card-body p-2');
      const l1Head = dmpEl('div', 'd-flex justify-content-between align-items-center mb-2');
      l1Head.appendChild(dmpEl('h6', 'mb-0 small fw-semibold', 'Layer 1 — ISA-JSON Structural & Semantic Profile'));
      l1Head.appendChild(dmpEl('span',
        report.isa.errors === 0 ? 'badge bg-success' : 'badge bg-danger',
        `${report.isa.errors} ISA error${report.isa.errors === 1 ? '' : 's'}`));
      l1Body.appendChild(l1Head);

      const metricsGrid = dmpEl('div', 'row g-1 small');
      const isaMetrics = [
        ['Assays', report.isa.assays],
        ['Protocols', report.isa.protocols],
        ['Processes', report.isa.processes],
        ['Samples', report.isa.samples],
        ['Parameters', report.isa.parameter_values],
        ['Units', report.isa.unit_annotations],
        ['Ontology Terms', report.isa.term_annotations],
        ['Ontology Sources', report.isa.ontology_sources]
      ];
      for (const [label, val] of isaMetrics) {
        const mc = dmpEl('div', 'col-6 col-sm-3');
        const box = dmpEl('div', 'border rounded px-2 py-1 bg-light text-center');
        box.appendChild(dmpEl('div', 'fw-semibold', String(val ?? 0)));
        box.appendChild(dmpEl('div', 'text-muted', label));
        box.lastChild.style.fontSize = '0.72rem';
        mc.appendChild(box);
        metricsGrid.appendChild(mc);
      }
      l1Body.appendChild(metricsGrid);
      if (Array.isArray(report.isa.ontology_source_names) && report.isa.ontology_source_names.length > 0) {
        l1Body.appendChild(dmpEl('div', 'small text-muted mt-2',
          `Declared ontologies: ${report.isa.ontology_source_names.join(', ')}`));
      }
      l1Card.appendChild(l1Body);
      l1Col.appendChild(l1Card);

      const l2Col = dmpEl('div', 'col-12 col-lg-6');
      const l2Card = dmpEl('div', 'card h-100');
      const l2Body = dmpEl('div', 'card-body p-2');
      const inv = report.invenio || { checks: {}, automated_passed: 0, automated_total: 7 };
      const l2Head = dmpEl('div', 'd-flex justify-content-between align-items-center mb-2');
      l2Head.appendChild(dmpEl('h6', 'mb-0 small fw-semibold', 'Layer 2 — DataPLANT ARC 2.0 & invenio@3.2.0 Readiness'));
      l2Head.appendChild(dmpEl('span',
        inv.automated_passed === inv.automated_total ? 'badge bg-success' : 'badge bg-warning text-dark',
        `${inv.automated_passed}/${inv.automated_total} automated checks`));
      l2Body.appendChild(l2Head);

      const checkList = dmpEl('ul', 'list-unstyled mb-0 small');
      const checkLabels = [
        ['arc_skeleton', 'Canonical ARC skeleton (assays/, studies/, workflows/, runs/)', false],
        ['validation_packages_yml', '.arc/validation_packages.yml (invenio 3.2.0)', false],
        ['arc_summary_yml', '.arc/arc_summary.yml present', false],
        ['investigation_title', 'Investigation Title populated', false],
        ['investigation_description', 'Investigation Description populated', false],
        ['complete_contact_with_orcid', 'Investigation Contact with Email, Affiliation & ORCID', false],
        ['assay_xlsx_and_protocols', 'Assay isa.assay.xlsx + linked protocol files', false],
        ['license_file_present', 'Root LICENSE file (researcher-selected before DOI release)', true]
      ];
      for (const [key, label, isOptionalBoundary] of checkLabels) {
        const ok = Boolean(inv.checks && inv.checks[key]);
        const li = dmpEl('li', 'd-flex justify-content-between align-items-center py-1 border-bottom');
        li.appendChild(dmpEl('span', '', label));
        const badge = ok
          ? dmpEl('span', 'badge bg-success', 'Pass')
          : (isOptionalBoundary
            ? dmpEl('span', 'badge bg-light text-dark border', 'User action')
            : dmpEl('span', 'badge bg-warning text-dark', 'Missing'));
        li.appendChild(badge);
        checkList.appendChild(li);
      }
      l2Body.appendChild(checkList);
      l2Card.appendChild(l2Body);
      l2Col.appendChild(l2Card);

      layerRow.append(l1Col, l2Col);
      container.appendChild(layerRow);

      // 4. Layer 3 — 15-Indicator RDA FAIR Data Maturity Table
      container.appendChild(dmpEl('h6', 'small fw-semibold mt-1 mb-2',
        'Layer 3 — 15-Indicator RDA FAIR Data Maturity Breakdown (0.0 = Fail, 0.5 = Partial, 1.0 = Pass)'));
      const wrap = dmpEl('div', 'table-responsive');
      const tbl = dmpEl('table', 'table table-sm table-bordered small mb-2 mobile-card-table fair-indicators-table');
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      for (const h of ['Indicator', 'Description', 'Before', 'After', 'Gain', 'Evidence / Next Step']) {
        htr.appendChild(dmpEl('th', '', h));
      }
      thead.appendChild(htr);
      tbl.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const ind of (report.indicators || [])) {
        const tr = document.createElement('tr');

        const codeTd = dmpEl('td', 'fw-semibold text-nowrap');
        codeTd.setAttribute('data-label', 'Indicator');
        codeTd.textContent = ind.code;

        const descTd = dmpEl('td', '');
        descTd.setAttribute('data-label', 'Description');
        descTd.textContent = ind.label;

        const beforeTd = dmpEl('td', 'text-nowrap');
        beforeTd.setAttribute('data-label', 'Before');
        beforeTd.appendChild(fmtFairScoreBadge(ind.before));

        const afterTd = dmpEl('td', 'text-nowrap');
        afterTd.setAttribute('data-label', 'After');
        afterTd.appendChild(fmtFairScoreBadge(ind.after));

        const gainTd = dmpEl('td', 'text-nowrap');
        gainTd.setAttribute('data-label', 'Gain');
        gainTd.appendChild(fmtFairDeltaBadge(ind.delta));

        const noteTd = dmpEl('td', 'text-muted fair-col-note');
        noteTd.setAttribute('data-label', 'Evidence / Next Step');
        noteTd.textContent = ind.note || '';

        tr.append(codeTd, descTd, beforeTd, afterTd, gainTd, noteTd);
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      container.appendChild(wrap);

      // 5. Reference to the 20-ARC Benchmark + Honest Boundaries
      const bm = report.benchmark20Arc;
      if (bm) {
        const note = dmpEl('div', 'alert alert-light border small text-muted py-2 mb-0');
        note.appendChild(dmpEl('strong', 'text-dark', `${bm.distinctArcs}-ARC (${bm.uniqueAssays}-assay) Benchmark Reference: `));
        note.appendChild(document.createTextNode(
          `Raw input ${bm.rawPct}% → Deterministic ARC ${bm.deterministicPct}% → LLM-assisted ARC ${bm.llmAssistedPct}% (corpus mean ${bm.corpusMeanPct}%). Honest boundaries: F1 reaches 1.0 when a DOI is minted on PLANTdataHUB/Invenio release; R1.1 reaches 1.0 when you add a root LICENSE file.`
        ));
        container.appendChild(note);
      }
    }

    function resolveSelectedArcForFairEval() {
      const arcInfoEl = document.getElementById('arcInfo');
      const arcInfo = arcInfoEl ? arcInfoEl.textContent : '';
      let gitRoot = '';
      if (arcInfo && !arcInfo.includes('Please select')) {
        const parts = arcInfo.split('/').filter(Boolean);
        if (parts.length > 0) gitRoot = parts[0];
      }
      if (!gitRoot) {
        const tp = document.getElementById('targetPath')?.value || '';
        const parts = tp.split('/').filter(Boolean);
        if (parts.length > 0) gitRoot = parts[0];
      }
      const gitlabEl = document.getElementById('gitlabInfo');
      const gitlabURL = gitlabEl ? gitlabEl.textContent : '';
      return { gitRoot, gitlabURL };
    }

    function reevaluateFairWithCurrentBaseline() {
      if (!lastFairEvalInput || !window.Elab2ArcFairEval) return null;
      const body = document.getElementById('dmpAuditBody');
      const baseSel = document.getElementById('fairBaselineSelect');
      const selected = baseSel ? baseSel.value : 'auto';
      const report = window.Elab2ArcFairEval.evaluateArcFair({
        arcName: lastFairEvalInput.arcName,
        fsImpl: fs,
        repoRoot: `./${lastFairEvalInput.arcName}`,
        isaJson: lastFairEvalInput.isaJson,
        baselineId: selected === 'auto' ? undefined : selected
      });
      const isOk = Boolean(report && report.ok);
      window._lastFairEvaluation = isOk ? report : null;
      const copyBtn = document.getElementById('dmpCopyFeedbackBtn');
      if (copyBtn) copyBtn.disabled = !isOk;
      const dlBtn = document.getElementById('fairDownloadJsonBtn');
      if (dlBtn) dlBtn.disabled = !isOk;
      renderFairEvaluationOutput(body, report);
      return report;
    }

    window.downloadFairReportJson = function () {
      const rep = window._lastFairEvaluation;
      if (!rep) return false;
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(rep, null, 2));
      const dl = document.createElement('a');
      dl.setAttribute('href', dataStr);
      dl.setAttribute('download', `${String(rep.arcName || 'arc').replace(/[^a-zA-Z0-9_-]/g, '_')}_fair_evaluation.json`);
      document.body.appendChild(dl);
      dl.click();
      dl.remove();
      return true;
    };

    window.copyAgentFeedbackJson = async function () {
      const fb = window._lastFairEvaluation || window._lastAgentFeedback || (window.Elab2ArcMCP ? window.Elab2ArcMCP.getAgentState() : null);
      if (!fb) return false;
      const text = JSON.stringify(fb, null, 2);
      try {
        if (!(navigator.clipboard && typeof navigator.clipboard.writeText === 'function')) {
          throw new Error('Clipboard API unavailable');
        }
        await navigator.clipboard.writeText(text);
        showSuccessToast(
          window._lastFairEvaluation ? 'Copied FAIR evaluation report JSON to clipboard.' : 'Copied redacted Agent Feedback JSON to clipboard.',
          4000
        );
        return true;
      } catch (_) {
        const body = document.getElementById('dmpAuditBody');
        if (body) {
          const pre = dmpEl('pre', 'border rounded p-2 bg-light small mt-2', text.slice(0, 6000));
          pre.style.maxHeight = '200px';
          pre.style.overflow = 'auto';
          body.appendChild(pre);
        }
        return false;
      }
    };

    window.openDmpAuditModal = function (opts = {}) {
      const modalEl = document.getElementById('dmpAuditModal');
      if (!modalEl) return;
      const baseSel = document.getElementById('fairBaselineSelect');
      if (baseSel && !baseSel.dataset.fairBound) {
        baseSel.dataset.fairBound = '1';
        baseSel.addEventListener('change', () => {
          if (lastFairEvalInput) reevaluateFairWithCurrentBaseline();
        });
      }
      const { gitRoot } = resolveSelectedArcForFairEval();
      const switchedArc = !gitRoot || (lastFairEvalInput && lastFairEvalInput.arcName !== gitRoot);
      if (switchedArc) {
        lastFairEvalInput = null;
        window._lastFairEvaluation = null;
      }
      const copyBtn = document.getElementById('dmpCopyFeedbackBtn');
      if (copyBtn) copyBtn.disabled = !(window._lastFairEvaluation && window._lastFairEvaluation.ok);
      const dlBtn = document.getElementById('fairDownloadJsonBtn');
      if (dlBtn) dlBtn.disabled = !(window._lastFairEvaluation && window._lastFairEvaluation.ok);
      if (!gitRoot) {
        const body = document.getElementById('dmpAuditBody');
        if (body) {
          body.replaceChildren(dmpEl('div', 'alert alert-info mb-0 small',
            'Please select a target ARC first (from the ARC dropdown or ARCs tab), then click "Run FAIR Evaluation" to inspect ISA structure, ARC 2.0 / Invenio readiness, and the Before → After FAIR improvement.'));
        }
      }
      bootstrap.Modal.getOrCreateInstance(modalEl).show();

      if (opts.autoRun !== false && gitRoot && window.Elab2ArcFairEval && !fairEvalInFlight) {
        window.runDmpFairAudit();
      }
    };
    window.openFairEvaluationModal = window.openDmpAuditModal;

    function hasNonEmptyArcDir(gitRoot) {
      if (!gitRoot || typeof fs === 'undefined' || !fs || typeof fs.existsSync !== 'function') return false;
      const dir = `./${gitRoot}`;
      if (!fs.existsSync(dir)) return false;
      try {
        const entries = fs.readdirSync(dir);
        return Array.isArray(entries) && entries.length > 0;
      } catch (_) {
        return false;
      }
    }

    function hasAssayXlsxFiles(gitRoot) {
      if (!gitRoot || typeof fs === 'undefined' || !fs || typeof fs.existsSync !== 'function') return false;
      const assaysBase = `./${gitRoot}/assays`;
      if (!fs.existsSync(assaysBase)) return false;
      try {
        const dirs = fs.readdirSync(assaysBase) || [];
        return dirs.some(name => fs.existsSync(`${assaysBase}/${name}/isa.assay.xlsx`));
      } catch (_) {
        return false;
      }
    }

    window.runDmpFairAudit = async function () {
      if (fairEvalInFlight) return null;
      const body = document.getElementById('dmpAuditBody');
      const runBtn = document.getElementById('dmpRunAuditBtn');
      if (!window.Elab2ArcFairEval) {
        showErrorToast('FAIR Evaluator module is not loaded.');
        return null;
      }
      const { gitRoot, gitlabURL } = resolveSelectedArcForFairEval();
      if (!gitRoot) {
        lastFairEvalInput = null;
        window._lastFairEvaluation = null;
        const copyBtn = document.getElementById('dmpCopyFeedbackBtn');
        if (copyBtn) copyBtn.disabled = true;
        const dlBtn = document.getElementById('fairDownloadJsonBtn');
        if (dlBtn) dlBtn.disabled = true;
        if (body) {
          body.replaceChildren(dmpEl('div', 'alert alert-info mb-0',
            'Please select a target ARC first in the ARC tab, then run the FAIR evaluation to inspect the Before → After FAIR improvement.'));
        }
        return null;
      }
      fairEvalInFlight = true;
      if (body) {
        body.replaceChildren(dmpEl('p', 'text-muted small mb-0',
          `Inspecting ARC "${gitRoot}" and computing 3-layer RDA FAIR evaluation…`));
      }
      if (runBtn) runBtn.disabled = true;
      try {
        if (!hasNonEmptyArcDir(gitRoot)) {
          if (!gitlabURL || gitlabURL.includes('Please select')) {
            throw new Error(`ARC "${gitRoot}" is not cloned locally and no DataHUB URL is available. Please reselect the ARC.`);
          }
          if (body) {
            body.replaceChildren(dmpEl('p', 'text-muted small mb-0', `Cloning ARC "${gitRoot}" locally to inspect ISA & ARC files…`));
          }
          deleteAll();
          await cloneARC(gitlabURL, gitRoot);
          refreshTree('./' + gitRoot);
        }

        let isaJson = null;
        try {
          let jsonString = '';
          try {
            const arc = await read(gitRoot);
            jsonString = arctrl.JsonController.Investigation.toISAJsonString(arc.ISA, void 0, true);
          } catch (serErr) {
            console.warn('[FAIR Eval] arc.ISA serialization fallback:', serErr.message);
            jsonString = await buildIsaJsonDirectly(gitRoot);
          }
          let parsed = JSON.parse(jsonString);
          const hasStudiesWithAssays = Array.isArray(parsed?.studies) &&
            parsed.studies.some(s => Array.isArray(s?.assays) && s.assays.length > 0);
          if (!hasStudiesWithAssays && hasAssayXlsxFiles(gitRoot)) {
            console.info('[FAIR Eval] Standalone assays detected in assays/*/isa.assay.xlsx — falling back to buildIsaJsonDirectly()');
            const directJsonString = await buildIsaJsonDirectly(gitRoot);
            parsed = JSON.parse(directJsonString);
          }
          isaJson = (window.Elab2ArcEnrich && typeof window.Elab2ArcEnrich.enrichIsaJson === 'function')
            ? window.Elab2ArcEnrich.enrichIsaJson(parsed)
            : parsed;
        } catch (isaErr) {
          console.warn('[FAIR Eval] Could not build ISA-JSON:', isaErr.message);
          isaJson = null;
        }

        lastFairEvalInput = { arcName: gitRoot, isaJson };
        const report = reevaluateFairWithCurrentBaseline();
        await emitAgentFeedback('fair_evaluation', report, null);
        return report;
      } catch (err) {
        if (body) {
          body.replaceChildren(dmpEl('div', 'alert alert-danger mb-0', `FAIR evaluation failed: ${err.message || err}`));
        }
        return null;
      } finally {
        fairEvalInFlight = false;
        if (runBtn) runBtn.disabled = false;
      }
    };
    window.runArcFairEvaluation = window.runDmpFairAudit;

    window.syncDmpIntoArc = async function () {
      if (!window.Elab2ArcMCP) {
        showErrorToast('DataPLAN DMP Bridge module is not loaded.');
        return null;
      }
      const body = document.getElementById('dmpAuditBody');
      const urlInput = document.getElementById('dmpMcpUrlInput');
      const tplSel = document.getElementById('dmpTemplateSelect');
      const syncBtn = document.getElementById('dmpSyncBtn');
      const pushBtn = document.getElementById('dmpCommitPushBtn');
      const templateId = tplSel ? tplSel.value : 'horizon_europe';
      if (body) body.replaceChildren(dmpEl('p', 'text-muted', `Drafting / merging ${templateId} DMP into ARC resources/dmp/…`));
      if (syncBtn) syncBtn.disabled = true;
      try {
        const mcpUrl = urlInput && urlInput.value.trim() ? window.Elab2ArcMCP.setMcpUrl(urlInput.value.trim()) : undefined;
        const res = await window.Elab2ArcMCP.syncDmpToArc({
          templateId,
          mcpUrl,
          existingDataplan: window._pendingLaunchDmp || undefined,
          writeFiles: true,
          commitAndPush: false
        });
        const st = window.Elab2ArcMCP.getStatus();
        lastDmpSyncContext = {
          arcName: st.selected_arc,
          repoRoot: st.selected_arc ? `./${st.selected_arc}` : '',
          writtenFiles: res.written_files || [],
          templateId
        };
        if (pushBtn) pushBtn.disabled = !(lastDmpSyncContext.repoRoot && res.written_files && res.written_files.length);
        renderDmpSyncOutput(body, res);
        await emitAgentFeedback('sync_dmp', res, body);
        return res;
      } catch (err) {
        if (body) body.replaceChildren(dmpEl('div', 'alert alert-danger', `DMP sync failed: ${err.message || err}`));
        return null;
      } finally {
        if (syncBtn) syncBtn.disabled = false;
      }
    };

    window.pushSyncedDmpToArc = async function () {
      if (!lastDmpSyncContext) return null;
      const body = document.getElementById('dmpAuditBody');
      const pushBtn = document.getElementById('dmpCommitPushBtn');
      if (pushBtn) pushBtn.disabled = true;
      try {
        const res = await window.commitAndPushArcDmp(lastDmpSyncContext);
        const note = dmpEl('div', 'alert alert-info py-2 small mt-2',
          `Committed & pushed ${res.staged.join(', ')} (commit ${String(res.commit || '').slice(0, 8)}).`);
        if (body) body.prepend(note);
        lastDmpSyncContext = null;
        await emitAgentFeedback('push_dmp', res, body);
        return res;
      } catch (err) {
        if (body) body.prepend(dmpEl('div', 'alert alert-danger py-2 small mt-2', `Push failed: ${err.message || err}`));
        if (pushBtn) pushBtn.disabled = false;
        return null;
      }
    };

    function formatSyncEntryChanges(changes) {
      if (!Array.isArray(changes) || changes.length === 0) return '';
      const trunc = v => {
        const s = v === undefined ? '' : (typeof v === 'string' ? v : JSON.stringify(v));
        return s.length > 48 ? s.slice(0, 45) + '...' : s;
      };
      const shown = changes.slice(0, 4).map(c => {
        const detail = c.type === 'CREATE' ? `+ ${trunc(c.newValue)}`
          : c.type === 'REMOVE' ? `- ${trunc(c.oldValue)}`
          : `${trunc(c.oldValue)} → ${trunc(c.newValue)}`;
        return `<div><code>${escapeSyncHtml(c.path)}</code>: ${escapeSyncHtml(detail)}</div>`;
      });
      if (changes.length > 4) shown.push(`<div class="text-muted">… and ${changes.length - 4} more field(s)</div>`);
      return `<div class="small mt-1">${shown.join('')}</div>`;
    }

    function renderSyncCheck({ rows, invalid }) {
      const body = document.getElementById('syncCheckBody');
      const selectBtn = document.getElementById('syncCheckSelectBtn');
      if (window.Elab2ArcTables && window.Elab2ArcTables.renderSyncCheckHtml) {
        const rendered = window.Elab2ArcTables.renderSyncCheckHtml({
          rows,
          invalid,
          statusStyle: SYNC_STATUS_STYLE,
          formatChanges: formatSyncEntryChanges
        });
        body.innerHTML = rendered.bodyHtml;
        selectBtn.disabled = rendered.toConvertCount === 0;
        selectBtn.textContent = rendered.buttonText;
        return;
      }
      const counts = {};
      rows.forEach(r => { counts[r.status] = (counts[r.status] || 0) + 1; });
      const toConvert = rows.filter(r => r.needsConversion);
      const summary = Object.entries(counts)
        .map(([status, n]) => `<span class="badge ${SYNC_STATUS_STYLE[status]?.[0] || 'bg-dark'} me-1">${n} ${escapeSyncHtml(status)}</span>`)
        .join('') || '<span class="text-muted">No entries selected and no sync records in this ARC yet.</span>';
      const tableRows = rows.map(r => {
        const [badge, help] = SYNC_STATUS_STYLE[r.status] || ['bg-dark', r.status];
        const record = r.record;
        const targetPath = record?.target || '';
        const convertedAt = record?.convertedAt || '';
        const modifiedAt = r.sourceModifiedAt || '';
        return `<tr data-sync-status="${escapeSyncHtml(r.status)}">
          <td class="sync-col-entry" data-label="Entry">${escapeSyncHtml(r.type)} ${escapeSyncHtml(r.id)}</td>
          <td class="sync-col-title" data-label="Title">${escapeSyncHtml(r.title || '')}</td>
          <td class="sync-col-status" data-label="Status"><span class="badge ${badge}" title="${escapeSyncHtml(help)}">${escapeSyncHtml(r.status)}</span>${r.error ? `<div class="small text-danger mt-1">${escapeSyncHtml(r.error)}</div>` : ''}${formatSyncEntryChanges(r.changes)}</td>
          <td class="sync-col-folder${targetPath ? '' : ' sync-cell-empty'}" data-label="ARC folder">${targetPath ? `<code>${escapeSyncHtml(targetPath)}</code>` : ''}</td>
          <td class="small sync-col-converted${convertedAt ? '' : ' sync-cell-empty'}" data-label="Last converted">${escapeSyncHtml(convertedAt)}</td>
          <td class="small sync-col-modified${modifiedAt ? '' : ' sync-cell-empty'}" data-label="eLabFTW modified">${escapeSyncHtml(modifiedAt)}</td>
        </tr>`;
      }).join('');
      const invalidNote = invalid.length
        ? `<div class="alert alert-warning small">Unreadable sync records ignored: ${invalid.map(i => escapeSyncHtml(i.path)).join(', ')}</div>`
        : '';
      const techDetails = "Technical details: compares against the canonical JSON snapshot stored in each folder's elab2arc-metadata/sync.json at Git HEAD; each conversion commit also records eLabFTW-* git trailers.";
      body.innerHTML = `
        <p>${summary}</p>
        ${invalidNote}
        <div class="table-responsive"><table class="table table-sm table-hover align-middle mobile-card-table sync-check-table" id="syncCheckTable">
          <thead><tr><th>Entry</th><th>Title</th><th>Status</th><th>ARC folder</th><th>Last converted</th><th>eLabFTW modified</th></tr></thead>
          <tbody>${tableRows}</tbody>
        </table></div>
        <p class="small text-muted mb-0" style="white-space:normal">Compared with the last conversion stored in the ARC. <span class="text-decoration-underline" style="cursor:help" title="${escapeSyncHtml(techDetails)}">Details ℹ️</span></p>`;
      selectBtn.disabled = toConvert.length === 0;
      selectBtn.textContent = toConvert.length
        ? `Select ${toConvert.length} new/changed ${toConvert.length === 1 ? 'entry' : 'entries'} for conversion`
        : 'Nothing to convert';
    }
    window.renderSyncCheck = renderSyncCheck;

    // Puts exactly the entries that need conversion into the selection fields.
    window.selectEntriesNeedingSync = function () {
      const check = window._lastSyncCheck;
      if (!check) return;
      const pick = type => check.rows.filter(r => r.needsConversion && r.type === type).map(r => Number(r.id));
      elabListSync({ elabExperimentid: pick('experiment'), elabResourceid: pick('resource') });
      showInfoToast(`Selected ${pick('experiment').length} experiment(s) and ${pick('resource').length} resource(s). Start the conversion to sync them.`);
      bootstrap.Modal.getOrCreateInstance(document.getElementById('syncCheckModal')).hide();
    };

    // =============================================================================
    // =============================================================================
    // README GENERATOR UI (Local Preview First -> Explicit Confirm to Commit & Push)
    // =============================================================================

    window._pendingReadmePreview = null;

    function presentReadmePreview(preview) {
      window._pendingReadmePreview = preview;
      try {
        window.dispatchEvent(new CustomEvent('elab2arc:readme-preview-ready', { detail: preview }));
      } catch (_) {}

      if (typeof window.openReadmePreviewModal === 'function') {
        window.openReadmePreviewModal(preview);
        return;
      }

      // Fallback modal hydration if #readmePreviewModal exists in DOM without a custom handler
      const modalEl = document.getElementById('readmePreviewModal');
      if (modalEl && window.bootstrap && window.bootstrap.Modal) {
        const rootEl = modalEl.querySelector('#readmePreviewRootContent, [data-readme-root]');
        if (rootEl) {
          if (rootEl.tagName === 'TEXTAREA') rootEl.value = preview.rootReadme || '';
          else rootEl.textContent = preview.rootReadme || '';
        }
        window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
      }
    }

    /**
     * Explicit confirmation handler: writes the previewed READMEs to memfs,
     * stages, commits, and pushes to the DataHUB. Never runs automatically.
     */
    window.confirmAndPushReadmePreview = async function(previewOverride) {
      const preview = previewOverride || window._pendingReadmePreview;
      if (!preview || !preview.gitRoot) {
        showWarningToast('No README preview available to push.');
        return { pushed: false, error: 'No README preview available' };
      }
      if (!window.Elab2ArcReadmeGen || typeof window.Elab2ArcReadmeGen.applyARCReadmesPreview !== 'function') {
        showErrorToast('README generator module not loaded.');
        return { pushed: false, error: 'README generator module not loaded' };
      }

      const gitRoot = preview.gitRoot;
      const summary = await window.Elab2ArcReadmeGen.applyARCReadmesPreview(gitRoot, preview, {
        stageGit: true,
        onProgress: (msg) => updateInfo(msg, 85)
      });

      refreshTree(gitRoot);

      if (summary.writtenPaths.length > 0) {
        updateInfo('⬆️ Committing and pushing README files...', 95);
        const gitlabURL = document.getElementById('gitlabInfo')?.textContent || '';
        const datahubtoken = document.getElementById('datahubToken')?.value || '';
        if (gitlabURL && datahubtoken && gitlabURL !== 'GitLab URL' && !gitlabURL.includes('Please select')) {
          await commitPush(
            datahubtoken,
            gitlabURL.endsWith('.git') ? gitlabURL : gitlabURL + '.git',
            window.userId?.name || 'elab2arc',
            window.userId?.commit_email || '',
            gitRoot,
            gitRoot + '/',
            'N/A',
            'README Generation',
            'N/A',
            gitRoot,
            false,
            summary.writtenPaths.length,
            '',
            'README.md',
            '',
            '',
            0,
            1,
            null,
            buildRepoFileUrl(gitlabURL, mainOrMaster, 'README.md')
          );
          updateInfo('✓ README files committed and pushed!', 100);
          showToast(`Committed and pushed ${summary.writtenPaths.length} README.md file(s)`, 'success', 5000);

          if (summary.abstract) {
            try {
              const projectPath = gitlabURL.replace(/^https?:\/\//, '').replace(/\.git$/, '').replace(/^.*?\//, '');
              await updateGitLabProjectDescription(projectPath, summary.abstract, datahubtoken);
            } catch (descError) {
              console.warn('[ReadmeGen] Could not update GitLab description:', descError);
            }
          }
          window._pendingReadmePreview = null;
          try {
            window.dispatchEvent(new CustomEvent('elab2arc:readme-pushed', { detail: summary }));
          } catch (_) {}
          return { pushed: true, summary };
        }
        showWarningToast('READMEs written locally but not pushed: ARC URL or token missing.');
        return { pushed: false, summary };
      }
      return { pushed: false, summary };
    };

    function isAdvancedReadmeEnabled() {
      if (window.Elab2ArcReadme && typeof window.Elab2ArcReadme.isEnabled === 'function') {
        return Boolean(window.Elab2ArcReadme.isEnabled());
      }
      if (window.Elab2ArcReadme && typeof window.Elab2ArcReadme.ADVANCED_README_ENABLED === 'boolean') {
        return window.Elab2ArcReadme.ADVANCED_README_ENABLED;
      }
      if (window.Elab2ArcReadmeGen && typeof window.Elab2ArcReadmeGen.ADVANCED_README_ENABLED === 'boolean') {
        return window.Elab2ArcReadmeGen.ADVANCED_README_ENABLED;
      }
      try {
        return typeof localStorage !== 'undefined' && localStorage.getItem('elab2arc_enable_advanced_readme') === 'true';
      } catch (_) {
        return false;
      }
    }
    window.isAdvancedReadmeEnabled = isAdvancedReadmeEnabled;

    function syncAdvancedReadmeUI() {
      const enabled = isAdvancedReadmeEnabled();
      const gatedIds = [
        'arcToolsGenerateReadmesBtn',
        'postConvUpdateReadmesBtn',
        'generateReadmesModalBtn',
        'commitPushReadmesModalBtn',
        'readmeRegenerateBtn'
      ];
      gatedIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = !enabled;
        el.setAttribute('aria-disabled', enabled ? 'false' : 'true');
        el.classList.toggle('disabled', !enabled);
      });
      const disabledNotice = document.getElementById('readmeAdvancedDisabledNotice');
      if (disabledNotice) disabledNotice.classList.toggle('d-none', enabled);
      const modalBadge = document.getElementById('readmeModalFeatureBadge');
      if (modalBadge) {
        modalBadge.textContent = enabled
          ? 'Advanced (Experimental) — enabled'
          : 'Advanced (Experimental) — currently disabled';
      }
      const postBadge = document.getElementById('postConvReadmeBadge');
      if (postBadge) postBadge.textContent = enabled ? 'Advanced · Enabled' : 'Advanced — disabled';
      const postBtn = document.getElementById('postConvUpdateReadmesBtn');
      if (postBtn) postBtn.textContent = enabled ? 'Preview READMEs' : 'Preview READMEs (Disabled)';
      const toolsBadge = document.getElementById('arcToolsReadmeBadge');
      if (toolsBadge) toolsBadge.textContent = enabled ? 'Advanced · Enabled' : 'Advanced — currently disabled';
    }
    window.syncAdvancedReadmeUI = syncAdvancedReadmeUI;

    function getReadmeModule() {
      return window.Elab2ArcReadme || window.Elab2ArcReadmeGen || null;
    }

    async function runReadmePreviewFlow(gitRoot, extraOpts = {}) {
      const mod = getReadmeModule();
      if (!mod || typeof mod.generateARCReadmesPreview !== 'function') {
        showErrorToast("README generator module not loaded. Please refresh the page.");
        return null;
      }
      if (!isAdvancedReadmeEnabled() && !extraOpts.forceEnable) {
        showWarningToast('README generation is an Advanced (Experimental) feature and is currently disabled by default.');
        return { disabled: true, reason: 'Advanced README generation is disabled by default.' };
      }

      const streamPanel = document.getElementById('readmeStreamPanel');
      const streamStepEl = document.getElementById('readmeStreamStep');
      const streamOutEl = document.getElementById('readmeStreamOutput');
      if (streamPanel) streamPanel.classList.remove('d-none');
      if (streamStepEl) streamStepEl.textContent = 'Building compact ARC index…';
      if (streamOutEl) streamOutEl.textContent = '';

      updateInfo('📝 Generating local README preview (streaming compact ARC index)...', 10);
      const preview = await mod.generateARCReadmesPreview(gitRoot, {
        forceEnable: Boolean(extraOpts.forceEnable),
        streamContainerId: 'readmeStreamOutput',
        onStep: (stepInfo) => {
          if (streamStepEl && stepInfo) {
            const label = stepInfo.title || stepInfo.step || 'Working…';
            streamStepEl.textContent = stepInfo.detail ? `${label}: ${stepInfo.detail}` : label;
          }
        },
        onStreamDelta: (evt) => {
          if (streamStepEl && evt && evt.phase) {
            streamStepEl.textContent = `Streaming ${evt.phase} (${evt.accumulatedChars || 0} chars)…`;
          }
        },
        onProgress: (msg, pct) => updateInfo(msg, typeof pct === 'number' ? pct : 50)
      });

      if (preview && preview.disabled) {
        showWarningToast(preview.reason || 'Advanced README generation is currently disabled.');
        return preview;
      }

      const studyList = preview.studyReadmes.length > 0 ? preview.studyReadmes.map(s => s.name).join(', ') : 'none';
      const assayList = preview.assayReadmes.length > 0 ? preview.assayReadmes.map(a => a.name).join(', ') : 'none';
      const totalFiles = 1 + preview.studyReadmes.length + preview.assayReadmes.length;
      if (streamStepEl) streamStepEl.textContent = `Done (${totalFiles} README file${totalFiles === 1 ? '' : 's'})`;
      updateInfo(`✓ Local README preview ready (${totalFiles} files: Root + Studies: ${studyList} | Assays: ${assayList}). Review and confirm before pushing.`, 100);
      showToast(`Preview ready for ${totalFiles} README.md file(s). Nothing pushed yet.`, 'info', 5000);

      presentReadmePreview(preview);
      return preview;
    }

    window.generateARCReadmesUI = async function() {
      try {
        if (!isAdvancedReadmeEnabled()) {
          showWarningToast('README generation is an Advanced (Experimental) feature and is currently disabled by default.');
          return null;
        }
        const gitRoot = resolveGitRootFromArcInfo();
        if (!gitRoot || gitRoot.includes("Please select")) {
          showWarningToast("Please select or clone an ARC first.");
          return null;
        }
        if (!fs || !fs.existsSync(`./${gitRoot}`)) {
          showWarningToast("ARC not found in workspace. Please clone it first.");
          return null;
        }

        const statusModalEl = document.getElementById('statusModal');
        if (statusModalEl && window.bootstrap?.Modal) {
          bootstrap.Modal.getOrCreateInstance(statusModalEl).show();
        }
        return await runReadmePreviewFlow(gitRoot);
      } catch (error) {
        console.error('[ReadmeGen UI] Error:', error);
        showErrorToast('README preview failed: ' + (error.message || error));
        updateInfo('❌ README preview failed: ' + (error.message || error), 0);
        return null;
      }
    };

    // Helper to resolve gitRoot from Elab2ArcState (with DOM #arcInfo mirror fallback)
    function resolveGitRootFromArcInfo() {
      if (window.Elab2ArcState && window.Elab2ArcState.defaultState) {
        return window.Elab2ArcState.defaultState.getGitRoot();
      }
      const arcInfo = document.getElementById("arcInfo")?.textContent || '';
      let gitRoot;
      if (arcInfo && !arcInfo.includes("Please select")) {
        const pathParts = arcInfo.split('/').filter(p => p);
        gitRoot = pathParts.length > 0 ? pathParts[0] : '';
      }
      return gitRoot;
    }

    // Aliases for UI Redesign controller (A2/A9 README Preview Modal)
    window.previewARCReadmes = async function(gitRootOverride, opts = {}) {
      if (!isAdvancedReadmeEnabled() && !opts.forceEnable) {
        throw new Error('README generation is an Advanced (Experimental) feature and is currently disabled by default.');
      }
      const gitRoot = gitRootOverride || resolveGitRootFromArcInfo();
      if (!gitRoot || gitRoot.includes('Please select')) {
        throw new Error('Please select or clone an ARC first.');
      }
      const mod = getReadmeModule();
      if (!mod || typeof mod.generateARCReadmesPreview !== 'function') {
        throw new Error('README generator module not loaded.');
      }
      const streamPanel = document.getElementById('readmeStreamPanel');
      const streamStepEl = document.getElementById('readmeStreamStep');
      const streamOutEl = document.getElementById('readmeStreamOutput');
      if (streamPanel) streamPanel.classList.remove('d-none');
      if (streamStepEl) streamStepEl.textContent = 'Building compact ARC index…';
      if (streamOutEl) streamOutEl.textContent = '';

      const preview = await mod.generateARCReadmesPreview(gitRoot, {
        forceEnable: Boolean(opts.forceEnable),
        streamContainerId: 'readmeStreamOutput',
        onStep: (stepInfo) => {
          if (streamStepEl && stepInfo) {
            streamStepEl.textContent = stepInfo.detail
              ? `${stepInfo.title || stepInfo.step}: ${stepInfo.detail}`
              : (stepInfo.title || stepInfo.step || 'Working…');
          }
        },
        onStreamDelta: (evt) => {
          if (streamStepEl && evt && evt.phase) {
            streamStepEl.textContent = `Streaming ${evt.phase} (${evt.accumulatedChars || 0} chars)…`;
          }
        },
        onProgress: (msg, pct) => updateInfo(msg, typeof pct === 'number' ? pct : 50)
      });
      if (preview && preview.disabled) {
        throw new Error(preview.reason || 'README generation is disabled by default.');
      }
      window._pendingReadmePreview = preview;
      try {
        window.dispatchEvent(new CustomEvent('elab2arc:readme-preview-ready', { detail: preview }));
      } catch (_) {}
      return preview;
    };

    window.commitPushARCReadmes = async function(previewOverride) {
      return window.confirmAndPushReadmePreview(previewOverride);
    };

    window.generateARCReadmesFromModal = async function() {
      try {
        if (!isAdvancedReadmeEnabled()) {
          showWarningToast('README generation is an Advanced (Experimental) feature and is currently disabled by default.');
          return null;
        }
        const gitRoot = resolveGitRootFromArcInfo();
        if (!gitRoot || gitRoot.includes("Please select")) {
          showWarningToast("Please select or clone an ARC first.");
          return null;
        }
        if (!fs || !fs.existsSync(`./${gitRoot}`)) {
          showWarningToast("ARC not found in workspace. Please clone it first.");
          return null;
        }

        const folderModalEl = document.getElementById('folderModal');
        const folderModal = folderModalEl && window.bootstrap?.Modal ? bootstrap.Modal.getInstance(folderModalEl) : null;
        if (folderModal) folderModal.hide();

        statusInfo = "";
        const detailedInfo = document.getElementById("detailedStatus");
        if (detailedInfo) detailedInfo.innerHTML = "";

        return await runReadmePreviewFlow(gitRoot);
      } catch (error) {
        console.error('[ReadmeGen Modal] Error:', error);
        showErrorToast('README preview failed: ' + (error.message || error));
        updateInfo('❌ README preview failed: ' + (error.message || error), 0);
        return null;
      }
    };

    window.commitPushReadmesFromModal = async function() {
      try {
        const gitRoot = resolveGitRootFromArcInfo();
        if (!gitRoot || gitRoot.includes("Please select")) {
          showWarningToast("Please select or clone an ARC first.");
          return;
        }
        if (!fs || !fs.existsSync(`./${gitRoot}`)) {
          showWarningToast("ARC not found in workspace. Please clone it first.");
          return;
        }

        const gitlabURL = document.getElementById('gitlabInfo').textContent;
        const datahubtoken = document.getElementById('datahubToken').value;
        if (!gitlabURL || !datahubtoken || gitlabURL === 'GitLab URL') {
          showWarningToast('Please ensure ARC URL and token are set before pushing.');
          return;
        }

        // Close folder modal, open status modal
        const folderModal = bootstrap.Modal.getInstance(document.getElementById('folderModal'));
        if (folderModal) folderModal.hide();
        const statusModal = bootstrap.Modal.getOrCreateInstance(document.getElementById('statusModal'));
        statusModal.show();

        statusInfo = "";
        const detailedInfo = document.getElementById("detailedStatus");
        if (detailedInfo) detailedInfo.innerHTML = "";
        updateInfo('⬆️ Committing and pushing README files...', 1);

        await commitPush(
          datahubtoken,
          gitlabURL + '.git',
          window.userId?.name || 'elab2arc',
          window.userId?.commit_email || '',
          gitRoot,
          gitRoot + '/',
          'N/A',
          'Update README files',
          gitRoot,
          false,
          0,
          '',
          'README.md',
          '',
          '',
          0,
          1,
          null,
          buildRepoFileUrl(gitlabURL, 'main', 'README.md')
        );

        updateInfo('✓ README files committed and pushed!', 100);
        showToast('README files committed and pushed successfully!', 'success', 5000);
      } catch (error) {
        console.error('[ReadmeGen Commit] Error:', error);
        showErrorToast('Commit failed: ' + (error.message || error));
        updateInfo('❌ Commit failed: ' + (error.message || error), 0);
      }
    };

    /**
     * Show a simple conversion notification
     * @param {string} message - The notification message
     */
    function showConversionNotification(message) {
      // Create or update notification element
      let notification = document.getElementById('conversion-notification');
      if (!notification) {
        notification = document.createElement('div');
        notification.id = 'conversion-notification';
        notification.style.cssText = `
          position: fixed;
          top: 90px;
          right: 20px;
          background: #d1ecf1;
          border: 1px solid #bee5eb;
          color: #0c5460;
          border-radius: 5px;
          padding: 10px 15px;
          max-width: 350px;
          z-index: 9999;
          font-size: 14px;
          font-weight: 500;
          box-shadow: 0 2px 10px rgba(0,0,0,0.1);
        `;
        document.body.appendChild(notification);
      }

      notification.textContent = message;

      // Auto-hide after 3 seconds
      setTimeout(() => {
        if (notification && notification.parentNode) {
          notification.parentNode.removeChild(notification);
        }
      }, 3000);
    }


    // Main function orchestrating the process
    async function updateAll(elabidText, elabtoken, datahubtoken, instance = "https://elab.dataplan.top/api/v2/", gitURL, elabResourceidText) {
      try {
        // Initialize UI elements and parameters
        initializeUI();
        const params = await getParameters(elabidText, elabResourceidText, elabtoken, datahubtoken, instance);

        // Process each experiment ID
        //const gitlabusername = document.getElementById("usernameInput").value;
        const gitlabURL = document.getElementById("gitlabInfo").textContent;
        // if (gitlabURL.includes("Please select your")){
        //   alert("No eLabFTW is selected, please go to eLabFTW tab to select.");
        //   return;
        // };
        const arcName = document.getElementById("arcInfo").textContent;
        if (arcName.includes("Please select your ARC")) {
          showWarningToast("Please select your ARC.");
          return;
        };

        // const elabtoken = document.getElementById("elabToken").value;
        // const datahubtoken = document.getElementById("datahubToken").value;
        // const instance = document.getElementById("elabURLInput").value;
        const users = await fetchElabJSON(params.elabtoken, "users", params.instance);

        // Process each experiment ID
        await processElabEntries(params, users, gitlabURL, arcName);
      } catch (error) {
        console.error(error);
        handleError(error);
      }
    }

    // Initialize UI elements
    function initializeUI() {
      filesChanged.innerHTML = "";
      statusInfo = "";
    }

    // Load persisted conversion-*.json history from elab2arc-metadata/ folders inside the cloned ARC in memfs
    function loadArcMetadataHistory(limit = 5) {
      try {
        const mfs = window.FS && window.FS.fs;
        if (!mfs) return { arcName: '', arcWebUrl: '', records: [] };

        // Resolve active ARC name from last conversion, targetPath input, or first ARC dir in memfs
        let arcName = (window._lastConversionResult && window._lastConversionResult.arcName) || '';
        if (!arcName) {
          const tp = (document.getElementById('targetPath')?.value || '').replace(/^\/+/, '');
          if (tp) arcName = tp.split('/')[0];
        }
        if (!arcName || !mfs.existsSync(`/${arcName}`)) {
          try {
            const roots = mfs.readdirSync('/');
            arcName = roots.find(d => d && d !== '.git' && (mfs.existsSync(`/${d}/assays`) || mfs.existsSync(`/${d}/studies`))) || '';
          } catch (_) { arcName = ''; }
        }
        if (!arcName) return { arcName: '', arcWebUrl: '', records: [] };

        // Derive repo web URL for clickable metadata / commit links
        const rawArcUrl = (document.getElementById('arcURL')?.value || document.getElementById('viewArcBtn')?.dataset?.url || '').trim();
        const arcWebUrl = rawArcUrl
          ? rawArcUrl.replace(/\.git$/, '').replace(/\/(-\/)?(tree|blob|commits?)\/.*$/, '').replace(/\/+$/, '')
          : '';
        const isGitHub = /^https?:\/\/(www\.)?github\.com\//i.test(arcWebUrl);

        const records = [];
        for (const section of ['assays', 'studies']) {
          const sectionPath = `/${arcName}/${section}`;
          if (!mfs.existsSync(sectionPath)) continue;
          let folders = [];
          try { folders = mfs.readdirSync(sectionPath); } catch (_) { continue; }
          for (const folder of folders) {
            const metaDir = `${sectionPath}/${folder}/elab2arc-metadata`;
            if (!mfs.existsSync(metaDir)) continue;
            let files = [];
            try { files = mfs.readdirSync(metaDir); } catch (_) { continue; }
            for (const fname of files) {
              if (!/^conversion-.*\.json$/i.test(fname)) continue;
              try {
                const raw = mfs.readFileSync(`${metaDir}/${fname}`, 'utf8');
                const meta = JSON.parse(raw);
                const tsStr = meta?.timestamp?.end || meta?.timestamp?.start || '';
                const tsMs = tsStr ? Date.parse(tsStr) : 0;
                const folderRel = `${section}/${folder}`;
                const fileRel = `${folderRel}/elab2arc-metadata/${fname}`;
                const dirRel = `${folderRel}/elab2arc-metadata`;
                records.push({
                  source: 'arc-metadata',
                  conversionId: meta.conversionId || fname,
                  timestamp: Number.isFinite(tsMs) && tsMs > 0 ? tsMs : 0,
                  duration: Number(meta?.timestamp?.duration) || 0,
                  success: meta?.results?.status !== 'error' && meta?.results?.status !== 'failed',
                  statusLabel: meta?.results?.status || 'success',
                  arcName,
                  folderRel,
                  fileName: fname,
                  experimentId: meta?.source?.elabftw?.experimentId || '',
                  entryType: meta?.source?.elabftw?.type || 'experiment',
                  title: meta?.source?.elabftw?.title || folder,
                  author: meta?.source?.elabftw?.author || '',
                  llmEnabled: Boolean(meta?.llm?.enabled),
                  modelUsed: meta?.llm?.modelUsed || meta?.llm?.model || '',
                  samplesExtracted: Number(meta?.results?.samplesExtracted) || 0,
                  protocolsExtracted: Number(meta?.results?.protocolsExtracted) || 0,
                  errors: Array.isArray(meta?.results?.errors) ? meta.results.errors : [],
                  warnings: Array.isArray(meta?.results?.warnings) ? meta.results.warnings : [],
                  isaPath: meta?.files?.isaPath || '',
                  protocolPath: meta?.files?.protocolPath || '',
                  fileWebUrl: arcWebUrl ? (isGitHub ? `${arcWebUrl}/blob/main/${fileRel}` : `${arcWebUrl}/-/blob/main/${fileRel}`) : '',
                  dirWebUrl: arcWebUrl ? (isGitHub ? `${arcWebUrl}/tree/main/${dirRel}` : `${arcWebUrl}/-/tree/main/${dirRel}?ref_type=heads`) : '',
                });
              } catch (_) { /* ignore malformed metadata json */ }
            }
          }
        }

        records.sort((a, b) => b.timestamp - a.timestamp);
        return { arcName, arcWebUrl, records: records.slice(0, limit) };
      } catch (e) {
        console.warn('[History] Could not read elab2arc-metadata from memfs:', e);
        return { arcName: '', arcWebUrl: '', records: [] };
      }
    }

    // Render conversion history in the History tab (prefers persisted ARC elab2arc-metadata/*.json, falls back to in-session history)
    function renderConversionHistory() {
      const historyContainer = document.getElementById("conversionHistoryContainer");
      if (!historyContainer) return;

      const arcHist = loadArcMetadataHistory(5);

      if (arcHist.records.length > 0) {
        const traceUrl = deriveTraceChangesUrl(arcHist.arcWebUrl);
        let historyHTML = `
          <div class="d-flex justify-content-between align-items-center mb-2 small text-muted">
            <span>Loaded from <code>${escapeSyncHtml(arcHist.arcName)}/.../elab2arc-metadata/</code> (last ${arcHist.records.length})</span>
            ${traceUrl ? `<a href="${escapeSyncHtml(traceUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline-primary btn-sm py-0 px-2"><i class="bi bi-clock-history"></i> Trace Changes</a>` : ''}
          </div>
          <div class="accordion" id="historyAccordion">
        `;

        arcHist.records.forEach((rec, idx) => {
          const formattedDate = rec.timestamp
            ? new Date(rec.timestamp).toLocaleString('en-US', {
                year: 'numeric', month: 'short', day: 'numeric',
                hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
              })
            : 'Unknown time';
          const durationSeconds = Math.floor((rec.duration || 0) / 1000);
          const minutes = Math.floor(durationSeconds / 60);
          const seconds = durationSeconds % 60;
          const durationStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
          const statusColor = rec.success ? '#28a745' : '#dc3545';
          const statusIcon = rec.success ? '✓' : '✗';
          const statusText = rec.success ? 'Success' : 'Failed';
          const llmBadge = rec.llmEnabled
            ? `<span class="badge bg-info text-dark">${escapeSyncHtml(rec.modelUsed || 'LLM')}</span>`
            : `<span class="badge bg-light text-dark border">Deterministic</span>`;

          historyHTML += `
            <div class="card mb-2">
              <div class="card-header" id="historyHeading${idx}">
                <div class="d-flex justify-content-between align-items-center flex-wrap gap-1">
                  <div>
                    <button class="btn btn-link text-start text-decoration-none p-0" type="button" data-bs-toggle="collapse"
                            data-bs-target="#historyCollapse${idx}" aria-expanded="false" aria-controls="historyCollapse${idx}">
                      <span style="color: ${statusColor}; font-weight: bold; font-size: 1.1em;">${statusIcon}</span>
                      <strong>${escapeSyncHtml(formattedDate)}</strong>
                      <span class="ms-1 text-dark">${escapeSyncHtml(rec.title)}${rec.experimentId ? ` (#${escapeSyncHtml(String(rec.experimentId))})` : ''}</span>
                    </button>
                  </div>
                  <div class="text-end d-flex align-items-center gap-1 flex-wrap">
                    ${llmBadge}
                    <span class="badge bg-secondary">${escapeSyncHtml(durationStr)}</span>
                    <span class="badge" style="background-color: ${statusColor};">${statusText}</span>
                  </div>
                </div>
                <div class="small text-muted mt-1">
                  Folder: <code>${escapeSyncHtml(rec.folderRel)}</code>
                  ${rec.samplesExtracted || rec.protocolsExtracted ? ` · ${rec.samplesExtracted} samples, ${rec.protocolsExtracted} protocols` : ''}
                </div>
              </div>
              <div id="historyCollapse${idx}" class="collapse" aria-labelledby="historyHeading${idx}" data-bs-parent="#historyAccordion">
                <div class="card-body small">
                  <div><strong>Metadata JSON:</strong> <code>${escapeSyncHtml(rec.fileName)}</code>
                    ${rec.fileWebUrl ? ` <a href="${escapeSyncHtml(rec.fileWebUrl)}" target="_blank" rel="noopener noreferrer" class="ms-2">View JSON</a>` : ''}
                    ${rec.dirWebUrl ? ` · <a href="${escapeSyncHtml(rec.dirWebUrl)}" target="_blank" rel="noopener noreferrer">Browse elab2arc-metadata/</a>` : ''}
                  </div>
                  ${rec.author ? `<div><strong>Author:</strong> ${escapeSyncHtml(rec.author)}</div>` : ''}
                  ${rec.isaPath ? `<div><strong>ISA file:</strong> <code>${escapeSyncHtml(rec.isaPath)}</code></div>` : ''}
                  ${rec.protocolPath ? `<div><strong>Protocol:</strong> <code>${escapeSyncHtml(rec.protocolPath)}</code></div>` : ''}
                  ${rec.warnings.length ? `<div class="text-warning mt-1"><strong>Warnings:</strong> ${escapeSyncHtml(rec.warnings.join('; '))}</div>` : ''}
                  ${rec.errors.length ? `<div class="text-danger mt-1"><strong>Errors:</strong> ${escapeSyncHtml(rec.errors.join('; '))}</div>` : ''}
                </div>
              </div>
            </div>
          `;
        });

        historyHTML += '</div>';
        historyContainer.innerHTML = historyHTML;
        return;
      }

      // Fallback: in-session conversionHistory when no cloned ARC metadata is in memfs yet
      if (conversionHistory.length === 0) {
        historyContainer.innerHTML = '<p class="text-muted text-center py-4">No conversion history yet. Convert or clone an ARC to load the last 5 records from <code>elab2arc-metadata/</code>.</p>';
        return;
      }

      let historyHTML = '<div class="accordion" id="historyAccordion">';
      for (let i = conversionHistory.length - 1; i >= 0; i--) {
        const entry = conversionHistory[i];
        const date = new Date(entry.timestamp);
        const formattedDate = date.toLocaleString('en-US', {
          year: 'numeric', month: 'short', day: 'numeric',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        });
        const durationSeconds = Math.floor(entry.duration / 1000);
        const minutes = Math.floor(durationSeconds / 60);
        const seconds = durationSeconds % 60;
        const durationStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
        const statusColor = entry.success ? '#28a745' : '#dc3545';
        const statusIcon = entry.success ? '✓' : '✗';
        const statusText = entry.success ? 'Success' : 'Failed';

        historyHTML += `
          <div class="card mb-2">
            <div class="card-header" id="historyHeading${i}">
              <div class="d-flex justify-content-between align-items-center">
                <div>
                  <button class="btn btn-link text-start text-decoration-none p-0" type="button" data-bs-toggle="collapse"
                          data-bs-target="#historyCollapse${i}" aria-expanded="false" aria-controls="historyCollapse${i}">
                    <span style="color: ${statusColor}; font-weight: bold; font-size: 1.1em;">${statusIcon}</span>
                    <strong>${formattedDate}</strong>
                  </button>
                </div>
                <div class="text-end">
                  <span class="badge bg-primary">${entry.entryCount} entries</span>
                  <span class="badge bg-secondary">${durationStr}</span>
                  <span class="badge" style="background-color: ${statusColor};">${statusText}</span>
                </div>
              </div>
              ${entry.arcName ? `<div class="small text-muted mt-1">ARC: ${escapeSyncHtml(entry.arcName)}</div>` : ''}
            </div>
            <div id="historyCollapse${i}" class="collapse" aria-labelledby="historyHeading${i}" data-bs-parent="#historyAccordion">
              <div class="card-body">
                <div style="max-height: 400px; overflow-y: auto; background-color: #f8f9fa; border: 1px solid #dee2e6; border-radius: 4px; padding: 10px;">
                  ${entry.statusHTML}
                </div>
              </div>
            </div>
          </div>
        `;
      }
      historyHTML += '</div>';
      historyContainer.innerHTML = historyHTML;
    }

    // Refresh History (Last 5) from ARC elab2arc-metadata/*.json whenever the tab is opened
    document.getElementById('history-tab')?.addEventListener('shown.bs.tab', function () {
      renderConversionHistory();
    });
    window.renderConversionHistory = renderConversionHistory;
    window.loadArcMetadataHistory = loadArcMetadataHistory;


    /**
     * Gets or sets parameter values from/to DOM inputs.
     * If values are provided, they update the DOM.
     * Otherwise, values are read from the DOM.
     *
     * @param {string} [elabidText] - Optional experiment ID to set or read
     * @param {string} [elabResourceidText] - Optional resource ID to set or read
     * @param {string} [elabtoken] - Optional eLab token to set or read
     * @param {string} [datahubtoken] - Optional DataHub token to set or read
     * @param {string} [instance] - Optional eLab instance URL to set or read
     * @returns {Object} - Object containing: elabidList, elabtoken, datahubtoken, instance
     */
    async function getParameters(elabidText, elabResourceidText, elabtoken, datahubtoken, instance) {
      // Set or get eLab API token
      if (elabtoken) {
        document.getElementById("elabToken").value = elabtoken;
      } else {
        elabtoken = TokenStore.get('elabtoken');
        document.getElementById("elabToken").value = elabtoken;
      }

      // Set or get DataHub token
      if (datahubtoken) {
        document.getElementById("datahubToken").value = datahubtoken;
      } else {
        datahubtoken = TokenStore.get('datahubtoken');
        document.getElementById("datahubToken").value = datahubtoken;
      }

      // Set or get instance URL
      if (instance) {
        document.getElementById("elabURLInput1").value = instance;
      } else {
        instance = localStorage.getItem("instance");
        if (!instance || instance === 'null' || instance === 'undefined') {
          instance = 'https://elab.dataplan.top/api/v2/';
        }
        document.getElementById("elabURLInput1").value = instance;
      }

      // Persist the values in the token store
      saveTokens(elabtoken, datahubtoken, instance);

      // Set or get experiment ID
      if (elabidText) {
        document.getElementById("elabExperimentid").value = elabidText;
      } else {
        elabidText = document.getElementById("elabExperimentid").value;
      }

      // Set or get resource ID
      if (elabResourceidText) {
        document.getElementById("elabResourceid").value = elabResourceidText;
      } else {
        // Fixed: Previously used wrong element ("elabExperimentid")
        elabResourceidText = document.getElementById("elabResourceid").value;
      }

      // Sync and retrieve list of IDs
      const elabidList = elabListSync();

      return {
        elabidList,
        elabtoken,
        datahubtoken,
        instance
      };
    }
    const PATH_CONFIG = {
      default: {
        baseDir: 'assays',
        baseDir2: "assays",
        subDirs: {
          protocols: 'protocols',
          datasets: 'dataset'
        },
        slash: "/",
        createNewStructure: true,
        generateISA: true
      },
      studies: {
        baseDir: 'studies',
        baseDir2: "",
        subDirs: {
          protocols: 'protocols',
          resources: 'resources'
        },
        slash: "",
        createNewStructure: true,
        generateISA: false
      },
      existing_study: {
        baseDir: 'studies',
        baseDir2: "",
        subDirs: {
          protocols: 'protocols',
          resources: 'resources'
        },
        slash: "",
        createNewStructure: false,
        generateISA: false,
        useExistingStructure: true
      },
      existing_assay: {
        baseDir: 'assays',
        baseDir2: "assays",
        subDirs: {
          protocols: 'protocols',
          datasets: 'dataset'
        },
        slash: "/",
        createNewStructure: false,
        generateISA: false,
        useExistingStructure: true
      },
      new_assay_in_assays: {
        baseDir: 'assays',
        baseDir2: "assays",
        subDirs: {
          protocols: 'protocols',
          datasets: 'dataset'
        },
        slash: "/",
        createNewStructure: true,
        generateISA: true
      }
    };

    async function createAssay(assayId, targetPath, useExistingStructure, subDirs, gitRoot) {
      console.log(`createAssay called with: assayId=${assayId}, targetPath=${targetPath}, useExisting=${useExistingStructure}`);

      if (useExistingStructure) {
        // For existing structures, just ensure the target directory and subdirs exist
        console.log(`Using existing structure at: ${targetPath}`);

        // Ensure the base directory exists
        if (!fs.existsSync(targetPath)) {
          console.log(`Creating target directory: ${targetPath}`);
          fs.mkdirSync(targetPath, { recursive: true });
        }

        // Ensure the protocols and datasets/resources folders exist within the existing structure
        Object.values(subDirs).forEach(sub => {
          const fullPath = memfsPathJoin(targetPath, sub);
          if (!fs.existsSync(fullPath)) {
            console.log(`Creating missing subfolder: ${fullPath}`);
            fs.mkdirSync(fullPath, { recursive: true });
          }
        });

        // Selectively manage dataset folder - preserve untracked (manual) files
        const datasetPath = memfsPathJoin(targetPath, subDirs.datasets || subDirs.resources);
        if (fs.existsSync(datasetPath)) {
          console.log(`Cleaning dataset folder (preserving manual files): ${datasetPath}`);
          const { deleted, preserved } = await cleanTrackedFiles(gitRoot, datasetPath);
          console.log(`Summary: Removed ${deleted} previous file(s), preserved ${preserved} file(s)`);
        } else {
          fs.mkdirSync(datasetPath, { recursive: true });
          console.log(`Created new dataset folder: ${datasetPath}`);
        }

        return;
      } else {
        // For new structures, create the full hierarchy at the target path
        console.log(`Creating new structure at: ${targetPath}`);

        // Ensure base directory exists
        if (!fs.existsSync(targetPath)) {
          fs.mkdirSync(targetPath, { recursive: true });
        }

        // Create subfolders
        Object.values(subDirs).forEach(sub => {
          const fullPath = memfsPathJoin(targetPath, sub);
          if (!fs.existsSync(fullPath)) {
            fs.mkdirSync(fullPath, { recursive: true });
          }
        });

        // Selectively manage dataset folder - preserve untracked (manual) files
        const datasetPath = memfsPathJoin(targetPath, subDirs.datasets || subDirs.resources);
        if (fs.existsSync(datasetPath)) {
          console.log(`Cleaning dataset folder (preserving manual files): ${datasetPath}`);
          const { deleted, preserved } = await cleanTrackedFiles(gitRoot, datasetPath);
          console.log(`Summary: Removed ${deleted} previous file(s), preserved ${preserved} file(s)`);
        } else {
          fs.mkdirSync(datasetPath, { recursive: true });
          console.log(`Created new dataset folder: ${datasetPath}`);
        }
      }
    }

    function getDirectoryStructure(gitSubfolder = '') {
      // Clean and analyze the path
      const normalizedPath = gitSubfolder.replace(/^\.\//, '').replace(/\/$/, '').trim();
      const pathParts = normalizedPath.split('/').filter(p => p);

      console.log('getDirectoryStructure analysis:', { originalPath: gitSubfolder, normalizedPath, pathParts });

      if (pathParts.length === 0) {
        // Root level - create new assay
        console.log('Selected: Root level - new assay');
        return PATH_CONFIG.default;
      }

      if (pathParts.length === 1) {
        // /arc_name/ - ARC root, create new assay
        console.log('Selected: ARC root level - new assay');
        return PATH_CONFIG.default;
      }

      // Check for studies and assays at the correct level (accounting for ARC name)
      const relevantLevel = pathParts.length >= 2 ? pathParts[1] : pathParts[0];

      if (relevantLevel.toLowerCase() === 'studies') {
        if (pathParts.length === 2) {
          // /arc_name/studies/ - create new study
          console.log('Selected: Studies directory - new study');
          return PATH_CONFIG.studies;
        } else if (pathParts.length === 3) {
          // /arc_name/studies/specific-study/ - load into existing study
          console.log('Selected: Specific study - existing study');
          return PATH_CONFIG.existing_study;
        }
        // Too deep or invalid - fallback to studies
        console.warn('Invalid studies path, falling back to new study');
        return PATH_CONFIG.studies;
      }

      if (relevantLevel.toLowerCase() === 'assays') {
        if (pathParts.length === 2) {
          // /arc_name/assays/ - create new assay in assays directory
          console.log('Selected: Assays directory - new assay in assays');
          return PATH_CONFIG.new_assay_in_assays;
        } else if (pathParts.length === 3) {
          // /arc_name/assays/specific-assay/ - load into existing assay
          console.log('Selected: Specific assay - existing assay');
          return PATH_CONFIG.existing_assay;
        }
        // Too deep or invalid - fallback to new assay in assays
        console.warn('Invalid assays path, falling back to new assay in assays');
        return PATH_CONFIG.new_assay_in_assays;
      }

      // Handle legacy paths without ARC name (for backward compatibility)
      if (pathParts[0].toLowerCase() === 'studies') {
        if (pathParts.length === 1) {
          console.log('Selected: Legacy studies directory - new study');
          return PATH_CONFIG.studies;
        } else if (pathParts.length === 2) {
          console.log('Selected: Legacy specific study - existing study');
          return PATH_CONFIG.existing_study;
        }
      }

      if (pathParts[0].toLowerCase() === 'assays') {
        if (pathParts.length === 1) {
          console.log('Selected: Legacy assays directory - new assay in assays');
          return PATH_CONFIG.new_assay_in_assays;
        } else if (pathParts.length === 2) {
          console.log('Selected: Legacy specific assay - existing assay');
          return PATH_CONFIG.existing_assay;
        }
      }

      // Other paths - fallback to default (root assay)
      console.warn('Non-standard path, falling back to default assay structure');
      return PATH_CONFIG.default;
    }

    function generateProtocolFilename(elabid, title) {
      // Sanitize title: remove special characters, replace spaces/symbols with underscores
      const sanitizedTitle = title
        .replace(/[^a-zA-Z0-9\s\-_]/g, '') // Remove special chars except spaces, hyphens, underscores
        .replace(/\s+/g, '_') // Replace spaces with underscores
        .replace(/_{2,}/g, '_') // Replace multiple underscores with single
        .replace(/^_|_$/g, '') // Remove leading/trailing underscores
        .substring(0, 30); // Limit to 30 characters

      return `eLabFTW_protocol_${elabid}_${sanitizedTitle}.elab2arc.md`;
    }

    function generateExperimentFolderName(elabid, title) {
      // Sanitize title: remove special characters, replace spaces/symbols with underscores
      const sanitizedTitle = title
        .replace(/[^a-zA-Z0-9\s\-_]/g, '') // Remove special chars except spaces, hyphens, underscores
        .replace(/\s+/g, '_') // Replace spaces with underscores
        .replace(/_{2,}/g, '_') // Replace multiple underscores with single
        .replace(/^_|_$/g, '') // Remove leading/trailing underscores
        .substring(0, 20); // Limit to 20 characters for folder names

      return `${elabid}-${sanitizedTitle}`;
    }

    /**
     * Generate filename with human-readable name before upload ID
     * Format: {basename}_{uploadId}.{ext} (e.g., "data_12345.csv")
     * @param {string} realname - Sanitized filename from eLabFTW
     * @param {number|string} uploadId - eLabFTW upload ID
     * @returns {string} Filename with ID before extension
     */
    function generateUploadFileName(realname, uploadId) {
      // Find the last dot to separate basename and extension
      const lastDotIndex = realname.lastIndexOf('.');

      if (lastDotIndex === -1 || lastDotIndex === 0) {
        // No extension or dot at start (hidden file)
        return `${realname}_${uploadId}.elab2arc`;
      }

      // Split into basename and extension
      const basename = realname.substring(0, lastDotIndex);
      const extension = realname.substring(lastDotIndex); // includes the dot

      return `${basename}_${uploadId}.elab2arc${extension}`;
    }

    /**
     * Migrate old index-based filenames to new ID-based filenames
     * @param {string} datasetPath - Path to dataset folder
     * @param {Array} uploads - Upload objects from eLabFTW
     */
    function migrateOldFilenames(datasetPath, uploads) {
      if (!fs.existsSync(datasetPath)) return;

      const migratedFiles = [];

      for (const [index, upload] of Object.entries(uploads)) {
        const realname = upload.real_name.replace(/[^a-zA-Z0-9_,.\-+%$|(){}\[\]*=#?&$!^°<>;]/g, "_");
        const oldFileName = `${index}_${realname}`;  // Old format
        const newFileName = generateUploadFileName(realname, upload.id);  // New format
        const oldPath = memfsPathJoin(datasetPath, oldFileName);
        const newPath = memfsPathJoin(datasetPath, newFileName);

        // If old file exists and new doesn't, rename it
        if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
          fs.renameSync(oldPath, newPath);
          migratedFiles.push(`${oldFileName} → ${newFileName}`);
          console.log(`  Migrated: ${oldFileName} → ${newFileName}`);
        }
      }

      if (migratedFiles.length > 0) {
        console.log(`Migrated ${migratedFiles.length} file(s) to new naming scheme`);
      }
    }

    /**
     * Check if a file is tracked by git
     * @param {string} gitRoot - Git repository root
     * @param {string} filePath - Full path to file
     * @returns {Promise<boolean>} True if tracked, false if untracked
     */
    async function isFileTrackedByGit(gitRoot, filePath) {
      try {
        const relativePath = filePath.replace(gitRoot, '').replace(/^\//, '');

        const matrix = await git.statusMatrix({
          fs,
          dir: gitRoot,
          filepaths: [relativePath]
        });

        if (!matrix || matrix.length === 0) {
          return false; // File not in git
        }

        // matrix[0] = [filepath, HEADStatus, WORKDIRStatus, STAGEStatus]
        // HEADStatus: 0 = absent (untracked), 1 = present (tracked)
        const headStatus = matrix[0][1];
        return headStatus === 1;
      } catch (error) {
        console.warn(`Error checking git status for ${filePath}:`, error);
        return false; // Safer to assume untracked
      }
    }

    /**
     * Separate tracked and untracked files in a directory
     * @param {string} gitRoot - Git repository root
     * @param {string} dirPath - Directory to scan
     * @returns {Promise<{tracked: string[], untracked: string[]}>}
     */
    async function categorizeFilesByGitStatus(gitRoot, dirPath) {
      const tracked = [];
      const untracked = [];

      if (!fs.existsSync(dirPath)) {
        return { tracked, untracked };
      }

      try {
        const files = fs.readdirSync(dirPath);

        for (const file of files) {
          const fullPath = memfsPathJoin(dirPath, file);
          const stat = fs.statSync(fullPath);

          // Skip directories
          if (stat.isDirectory()) {
            continue;
          }

          const isTracked = await isFileTrackedByGit(gitRoot, fullPath);

          if (isTracked) {
            tracked.push(file);
          } else {
            untracked.push(file);
          }
        }
      } catch (error) {
        console.error('Error categorizing files:', error);
      }

      return { tracked, untracked };
    }

    /**
     * Remove only git-tracked files, preserve untracked (manual) files
     * @param {string} gitRoot - Git repository root
     * @param {string} dirPath - Directory to clean
     * @param {Array<string>} preserveList - Filenames to always preserve
     * @returns {Promise<{deleted: number, preserved: number}>}
     */
    async function cleanTrackedFiles(gitRoot, dirPath, preserveList = ['README.md', 'readme.md', '.gitkeep']) {
      let deletedCount = 0;
      let preservedCount = 0;

      if (!fs.existsSync(dirPath)) {
        return { deleted: deletedCount, preserved: preservedCount };
      }

      try {
        // Get all files in the directory
        const allFiles = fs.readdirSync(dirPath);
        console.log(`  Found ${allFiles.length} total file(s) in directory`);

        // Only delete files with .elab2arc suffix (these are elab2arc-generated files)
        for (const file of allFiles) {
          const filePath = memfsPathJoin(dirPath, file);

          // Skip directories
          if (fs.statSync(filePath).isDirectory()) {
            continue;
          }

          // Only delete files with .elab2arc suffix
          if (file.includes('.elab2arc')) {
            try {
              fs.unlinkSync(filePath);
              deletedCount++;
              console.log(`  Removed (elab2arc-generated): ${file}`);
            } catch (e) {
              console.warn(`  Failed to remove ${file}:`, e.message);
            }
          } else {
            // Preserve all other files (manually added or other files)
            preservedCount++;
            console.log(`  Preserved (non-elab2arc file): ${file}`);
          }
        }

      } catch (error) {
        console.error('Error cleaning tracked files:', error);
        console.warn('⚠️  Skipping cleanup to preserve all files');
      }

      return { deleted: deletedCount, preserved: preservedCount };
    }

    // Strips the "app/download.php?...f=" prefix of eLabFTW upload URLs so that src/href keep only the stored file path.
    // The match must stop at the end of the attribute value ([^"'\s>]*?). A greedy "(.*)f=" ran from the first download.php to the LAST
    // "f=" of the line and silently deleted everything in between, including the first of two images written on one line
    // (UX511-523 lost 2 of its 7 images this way).
    function stripDownloadPhp(html) {
      return html.replace(/app\/download\.php[^"'\s>]*?[?&]f=/g, "");
    }

    // Folder an entry is written to, from the Target Path field (`targetPath`, may be ''),
    // the selected ARC (`arcDir`) and the entry's folder name (`assayId`):
    //   "<arc>/assays" or "<arc>/studies" (container) -> new folder <container>/<assayId>
    //   "<arc>/assays/X" (specific folder)             -> X itself (existing structure)
    //   "<arc>" (root only)                            -> <arc>/assays/<assayId>
    //   ''                                             -> <arcDir>/assays/<assayId>
    function resolveEntryBasePath(targetPath, arcDir, assayId) {
      if (!targetPath) {
        return { baseAssayPath: memfsPathJoin(arcDir, "assays", assayId), useExistingStructure: false };
      }
      const pathParts = targetPath.split("/").filter(p => p);
      if (pathParts.length < 2) {
        return { baseAssayPath: memfsPathJoin(targetPath, "assays", assayId), useExistingStructure: false };
      }
      const lastPart = pathParts[pathParts.length - 1].toLowerCase();
      if (lastPart === "assays" || lastPart === "studies") {
        return { baseAssayPath: memfsPathJoin(targetPath, assayId), useExistingStructure: false };
      }
      return { baseAssayPath: targetPath, useExistingStructure: true };
    }

    // Repository root ("<arc>/") the entry is written into: first segment of the Target Path,
    // else of the selected ARC directory.
    function gitRootForTarget(targetPath, arcDir) {
      const targetPathParts = (targetPath || "").split("/").filter(p => p);
      return (targetPathParts.length > 0 ? targetPathParts[0] : arcDir.split("/")[0]) + "/";
    }

    // The ARC-relative folder processExperiment will write an entry to; this is exactly the
    // `target` it stores in the entry's sync record.
    function entryTargetInArc(targetPath, arcDir, title) {
      const { baseAssayPath } = resolveEntryBasePath(targetPath, arcDir, formatAssayId(title));
      return baseAssayPath.replace(gitRootForTarget(targetPath, arcDir), "");
    }

    async function processExperiment(completedEntries, totalEntries, elabid, params, res, users, datahubURL, arcDir, instance, entryType, investigation = null) {
      // Calculate base progress for this experiment (0-90%, leaving 90-100% for final git push)
      const baseProgress = (completedEntries / totalEntries) * 90;
      updateInfo(`Processing entry ${completedEntries + 1}/${totalEntries}: <b>${elabid}</b>`, baseProgress);

      const assayId = formatAssayId(res.title);
      const user = users.find(e => e.fullname === res.fullname);
      const email = user?.email || '';

      // Process protocol HTML
      // eLabFTW returns body: null (not "") for an experiment with no content —
      // fall back to '' so an empty entry produces an empty protocol instead of
      // crashing the whole batch on protocol.replace() below.
      let protocol = window.elabEditedBodies[elabid] || res.body || '';
      const elabWWW = params.instance.replace("api/v2/", "");
      protocol = stripDownloadPhp(protocol);
      protocol = protocol.replace('<a href="experiments.php?', '<a target="_blank" href="' + instance.replace("api/v2/", "") + 'experiments.php?');
      protocol = protocol.replace('<a href="database.php?', '<a  target="_blank" href="' + instance.replace("api/v2/", "") + 'experiments.php?');
      const protocolHTML = protocol;

      // Convert to markdown
      let markdown = turndownService.turndown(protocol);

      // Add extra_fields as markdown table if they exist (GitHub issue #29)
      const extraFieldsMarkdown = await Elab2ArcExtraFields.formatAsMarkdown(res.metadata_decoded, instance, params.elabtoken);
      if (extraFieldsMarkdown) {
        markdown += extraFieldsMarkdown;
      }

      // Get target path from input field and derive all paths from it
      const targetPathInput = document.getElementById("targetPath");
      let targetPath = targetPathInput ? targetPathInput.value.trim() : "";

      // If targetPath is empty, auto-fill it from arcDir selection
      if (!targetPath && arcDir) {
        // Default to assays folder for the selected ARC
        targetPath = `${arcDir}/assays`;
        console.log("Attempting to auto-fill target path:", targetPath);
        console.log("targetPathInput element:", targetPathInput);

        if (targetPathInput) {
          console.log("Setting targetPath input value to:", targetPath);
          targetPathInput.value = targetPath;
          targetPathInput.classList.add("is-valid");
          console.log("Input value after setting:", targetPathInput.value);
        } else {
          console.error("targetPath input element not found!");
        }
        console.log("Auto-filled target path from arcDir:", targetPath);
      }

      console.log("Target path from input:", targetPath);

      // Derive git info for links and operations
      const gitName = datahubURL.slice(0, -4);
      const gitShortName = gitName.split("/").slice(-1)[0];

      // Derive gitRoot from target path if available, otherwise from arcDir
      const gitRoot = gitRootForTarget(targetPath, arcDir);

      console.log("Calculated gitRoot:", gitRoot, "from targetPath:", targetPath, "or arcDir:", arcDir);

      // Determine final paths based on target path
      let protocolPath, datasetPath, isStudy;
      const { baseAssayPath, useExistingStructure } = resolveEntryBasePath(targetPath, arcDir, assayId);

      // Determine if this is a study or assay based on the path
      isStudy = baseAssayPath.toLowerCase().includes('/studies/');

      // Set correct subdirectories based on whether it's a study or assay
      // Studies: protocols + resources (no dataset)
      // Assays: protocols + dataset (no resources)
      const dataFolderName = isStudy ? "resources" : "dataset";
      const standardSubDirs = { protocols: "protocols", datasets: dataFolderName };

      // Standard subdirectories
      protocolPath = memfsPathJoin(baseAssayPath, "protocols");
      datasetPath = memfsPathJoin(baseAssayPath, dataFolderName);

      console.log(`Final paths: base=${baseAssayPath}, protocols=${protocolPath}, data=${datasetPath}, useExisting=${useExistingStructure}, isStudy=${isStudy}`);

      // Create required directories using simplified approach
      await createAssay(assayId, baseAssayPath, useExistingStructure, standardSubDirs, gitRoot);

      // Generate ISA file for new structures only (not for existing ones)
      // DEPRECATED: Old fullAssay2() method removed - Issue #36 fix
      // The new ISA generation method (generateIsaAssayElab2arcWithDatamap/generateIsaStudy)
      // is now the single source of truth for ISA file generation (see lines 3098-3115)
      if (!useExistingStructure) {
        // await fullAssay2(...) - REMOVED: Was causing duplicate isa.assay.xlsx files

        const progressStep1 = baseProgress + (1 / totalEntries) * 90 * 0.3;
        const isaFileName = isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx';
        const isaTypeLabel = isStudy ? 'study' : 'assay';
        updateInfo(`${isaFileName} has been updated at <b>${assayId}</b>`, progressStep1);

        // Calculate git path for ISA file based on the baseAssayPath
        const relativeAssayPath = baseAssayPath.replace(gitRoot, "");
        const isaPath = `${relativeAssayPath}/${isaFileName}`;

        try {
          await git.add({ fs, dir: gitRoot, filepath: isaPath });
          console.log(`Added ISA file to git: ${isaPath}`);
        } catch (error) {
          console.warn(`Could not add ISA file to git: ${isaPath}`, error);
        }
      } else {
        const targetName = baseAssayPath.split('/').pop();
        const structureType = targetPath && targetPath.includes('/studies/') ? 'study' : 'assay';
        const progressStep1 = baseProgress + (1 / totalEntries) * 90 * 0.3;
        updateInfo(`No isa.assay.xlsx generated - ${useExistingStructure ? 'adding to existing' : 'creating new'} ${structureType}: <b>${targetName}</b>`, progressStep1);
      }
      // Write isa.assay.xlsx

      // Generate protocol filename
      const protocolFilename = generateProtocolFilename(elabid, res.title);
      let currIsaSnapshot = null;
      let prevSyncRecord = null;
      let mdStatus = 'new';
      let jsonStatus = 'none';
      let jsonDiff = null;
      let jsonRelPath = '';
      let jsonBaselinePath = '';
      let isaStatus = 'none';
      let isaDiff = null;
      let isaRelPath = '';
      let isaBaselinePath = '';
      let lastAgentTrace = null;
      if (window.Elab2ArcSync && typeof window.Elab2ArcSync.readRecord === 'function') {
        try {
          const targetRelDir = toRepoRelPath(gitRoot, baseAssayPath);
          prevSyncRecord = await window.Elab2ArcSync.readRecord(fs, gitRoot, params.instance, entryType, elabid, targetRelDir);
        } catch (_) {}
      }

      // Status HTML
      let statusHTML = `
          <table class="table table-striped table-hover mb-0">
            <thead>
              <tr>
                <th>eLabFTW Experiment ${escapeSyncHtml(elabid)}</th>
                <th>ARC files updated</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td id="protocolHTML" data-label="eLabFTW Experiment ${escapeSyncHtml(elabid)}">${sanitizeProtocolHtml(protocolHTML)}</td>
                <td data-label="ARC files updated">
                  ARC file path is ${escapeSyncHtml(protocolPath)}/${escapeSyncHtml(protocolFilename)}
                  <br>
                  <a href="${escapeSyncHtml(buildRepoFileUrl(gitName, mainOrMaster, baseAssayPath.replace(gitRoot, "") + '/protocols/' + protocolFilename))}" target="_blank">Click to check the file</a>
                </td>
              </tr>
        `;

      // Process uploads
      [statusHTML, markdown] = await processUploadsAndReplaceUrls(
        res.uploads,
        baseAssayPath,
        gitRoot,
        assayId,
        datahubURL,
        params,
        baseProgress,
        totalEntries,
        statusHTML,
        markdown,
        protocolHTML,
        elabid,
        res,
        entryType
      );

      // Finalize HTML and append as a self-contained entry card (no innerHTML += clobbering)
      statusHTML += "</tbody></table>";
      statusHTML = statusHTML.replaceAll("<img", "<img class='img-fluid'");
      let entryDiffSlot = null;
      if (filesChanged) {
        if (typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof filesChanged.appendChild === 'function') {
          const cardEl = document.createElement('div');
          cardEl.className = 'border rounded p-2 mb-2 bg-white text-start';
          cardEl.innerHTML = statusHTML;
          entryDiffSlot = document.createElement('div');
          entryDiffSlot.className = 'entry-diff-slot';
          cardEl.appendChild(entryDiffSlot);
          filesChanged.appendChild(cardEl);
        } else if (typeof filesChanged.insertAdjacentHTML === 'function') {
          filesChanged.insertAdjacentHTML('beforeend', statusHTML);
        } else {
          filesChanged.innerHTML = (filesChanged.innerHTML || '') + statusHTML;
        }
      }

      // Calculate relative paths for git operations and compare .md with HEAD before writing
      const protocolMdPath = memfsPathJoin(protocolPath, protocolFilename);
      const relativeProtocolPath = toRepoRelPath(gitRoot, protocolMdPath);
      const prevMdHeadBytes = await readHeadFileBytes(gitRoot, relativeProtocolPath);
      if (prevMdHeadBytes) {
        const prevMdText = new TextDecoder('utf-8').decode(prevMdHeadBytes);
        mdStatus = prevMdText === markdown ? 'unchanged' : 'modified';
      } else {
        mdStatus = 'new';
      }

      // Write markdown files
      await fs.promises.writeFile(protocolMdPath, markdown);
      await git.add({ fs, dir: gitRoot, filepath: relativeProtocolPath });

      // Generate experiment folder name for readme documentation
      const experimentFolderName = generateExperimentFolderName(elabid, res.title);

      // Create comprehensive readme with conversion documentation
      const readmeContent = `# ${isStudy ? 'Resources' : 'Dataset'}

## Overview
This ${isStudy ? 'resources' : 'dataset'} folder contains files converted from eLabFTW experiment.

## Source Information
- **eLabFTW Experiment ID**: ${elabid}
- **Experiment Title**: ${res.title}
- **Author**: ${res.fullname}
- **Team**: ${res.team_name || 'N/A'}
- **Source Instance**: ${params.instance.replace('api/v2/', '')}

## Conversion Details
- **Conversion Tool**: elab2ARC
- **Conversion Date**: ${new Date().toISOString().split('T')[0]}
- **Target ${isStudy ? 'Study' : 'Assay'}**: ${assayId}
- **DataHub Repository**: ${datahubURL}

## Folder Structure
- **protocols/**: Contains the experiment protocol converted to markdown format
- **${dataFolderName}/**: Contains all data files and resources from the eLabFTW experiment

## File Organization
Files are organized in subfolders named after the eLabFTW experiment:
\`${experimentFolderName}/\`

Each file maintains its original filename from eLabFTW for traceability.

## Protocol Reference
The experimental protocol can be found in:
\`protocols/${protocolFilename}\`

## Data Files
${res.uploads && res.uploads.length > 0 ?
`This folder contains ${res.uploads.length} file(s) uploaded in the original eLabFTW experiment.` :
'No files were uploaded in the original eLabFTW experiment.'}

## Notes
- All file references in the protocol markdown have been updated to point to their new locations in this ARC
- Original eLabFTW links are preserved for reference and traceability
- This conversion was performed automatically by the elab2ARC tool

---
*Generated by [elab2ARC](https://github.com/nfdi4plants/elab2arc)*
`;

      const readmePath = memfsPathJoin(datasetPath, 'README.elab2arc.md');
      await fs.promises.writeFile(readmePath, readmeContent);

      // Not staged here with a plain git.add: this file lives under dataset/,
      // so .gitattributes tracks it via LFS. It's left for commitPush's
      // gitAddAll(gitRoot, lfsCtx) sweep to stage, which routes anything
      // under dataset/ through GitLFSService so it becomes a real LFS
      // pointer instead of a plain blob (see git-lfs-service.js).

      // ========== METADATA TRACKING: Initialize conversion metadata (BEFORE try block for scope) ==========
      const conversionStartTime = Date.now();
      let conversionMetadata = null;
      let llmData = null;
      const datamapSwitch = document.getElementById('enableDatamapSwitch');
      const hasProtocolText = Boolean(markdown && markdown.trim());

      // ========== EXPERIMENTAL: Generate ISA files with Multi-Protocol Support ==========
      try {
        // Extract metadata info from assay folders
        const protocolPath = memfsPathJoin(baseAssayPath, 'protocols');
        const datasetPath = memfsPathJoin(baseAssayPath, 'dataset');
        const protocolInfo = Elab2ArcISA.extractProtocolInfo(protocolPath);
        const datasetInfo = Elab2ArcISA.extractDatasetInfo(datasetPath);

        // Check if LLM datamap is enabled
        if (datamapSwitch && datamapSwitch.checked) {
          console.log('[ISA Gen] LLM datamap enabled, extracting protocols from markdown...');

          // Check for cached pre-conversion LLM data
          const cacheKey = elabid;
          const cached = window._previewLLMCache && window._previewLLMCache[cacheKey];
          if (cached && cached.llmData) {
            console.log('[ISA Gen] Using cached pre-conversion LLM data for experiment', cacheKey);
            llmData = JSON.parse(JSON.stringify(cached.llmData));
            updateInfo(`♻️ Reusing cached LLM analysis for: <b>${assayId}</b>`, baseProgress + 0.3);
          } else if (!hasProtocolText) {
            console.log('[ISA Gen] Skipping LLM extraction for empty protocol body:', assayId);
            updateInfo(`ℹ️ Skipped AI extraction (empty protocol body) for: <b>${assayId}</b>`, baseProgress + 0.5);
          } else {
            updateInfo(`🤖 Analyzing protocol with AI for: <b>${assayId}</b>`, baseProgress + 0.3);

            // Clear previous LLM stream content
            if (window.Elab2ArcLLM && window.Elab2ArcLLM.clearLLMStream) {
              window.Elab2ArcLLM.clearLLMStream();
            }

            // Expand LLM Response Stream accordion during analysis
            const llmStreamEl = document.getElementById('llmStreamInfo');
            if (llmStreamEl) {
              const bsCollapse = bootstrap.Collapse.getOrCreateInstance(llmStreamEl);
              bsCollapse.show();
            }
            // Collapse the main status accordion to focus on LLM stream
            const submitStatusEl = document.getElementById('submitStatus');
            if (submitStatusEl) {
              const bsCollapseStatus = bootstrap.Collapse.getOrCreateInstance(submitStatusEl);
              bsCollapseStatus.hide();
            }

            // Pass protocol metadata to LLM for better context
            const protocolMetadata = {
              protocolFilename: protocolFilename,
              protocolPath: `${baseAssayPath.replace(gitRoot + '/', '')}/protocols/${protocolFilename}`,
              assayId: assayId
            };

            // Edge PDF & Image OCR: extract text from attached PDFs, screenshots, or handwritten notes
            let protocolTextForLlm = markdown;
            try {
              if (window.Elab2ArcEdgeOCR && typeof window.Elab2ArcEdgeOCR.extractContextFromAttachments === 'function' && window.FS?.fs?.existsSync(datasetPath)) {
                const dsFiles = window.FS.fs.readdirSync(datasetPath)
                  .filter(fname => window.Elab2ArcEdgeOCR.isOcrCandidate(fname))
                  .map(fname => ({
                    name: fname,
                    path: `${datasetPath}/${fname}`,
                    getData: async () => window.FS.fs.readFileSync(`${datasetPath}/${fname}`)
                  }));
                if (dsFiles.length > 0) {
                  updateInfo(`🔎 Running edge PDF/OCR on ${dsFiles.length} attachment(s) for: <b>${assayId}</b>`, baseProgress + 0.32);
                  const ocrRes = await window.Elab2ArcEdgeOCR.extractContextFromAttachments(dsFiles);
                  if (ocrRes && ocrRes.text) {
                    protocolTextForLlm = `${markdown}\n\n${ocrRes.text}`;
                    console.log(`[EdgeOCR] Added ${ocrRes.text.length} chars from ${ocrRes.items.length} attachment(s) to LLM context`);
                  }
                }
              }
            } catch (ocrErr) {
              console.warn('[EdgeOCR] Attachment OCR skipped:', ocrErr && ocrErr.message ? ocrErr.message : ocrErr);
            }

            const agentSwitch = document.getElementById('enableAgenticModeSwitch');
            const savedAgentPref = (() => {
              try { return window.localStorage.getItem('llmAgenticMode'); } catch (_) { return null; }
            })();
            const agentAvailable = Boolean(window.Elab2ArcAgent && typeof window.Elab2ArcAgent.runExtractionAgent === 'function');
            const explicitAgentOn = Boolean(agentSwitch && agentSwitch.checked);
            const explicitOneShotOff = savedAgentPref === 'oneshot' && !explicitAgentOn;
            let autoAgentInfo = null;
            if (agentAvailable && !explicitAgentOn && !explicitOneShotOff && typeof window.Elab2ArcAgent.shouldAutoUseAgentic === 'function') {
              const check = window.Elab2ArcAgent.shouldAutoUseAgentic(protocolTextForLlm);
              if (check && check.recommended) {
                autoAgentInfo = check;
              }
            }
            const useAgenticMode = Boolean(agentAvailable && (explicitAgentOn || autoAgentInfo));
            if (useAgenticMode) {
              if (autoAgentInfo) {
                const noticeText = `Auto-enabling Agentic Mode for ${assayId} (${autoAgentInfo.summary}) — using SwateDB/OLS4 grounding & live ISA workspace. Toggle Agentic Mode off to force One-Shot.`;
                updateInfo(`🤖 <b>Auto-enabling Agentic Mode</b> for <b>${assayId}</b> (${autoAgentInfo.summary}) — using SwateDB/OLS4 grounding &amp; live ISA workspace. <span class="text-muted">(Toggle Agentic Mode off to force One-Shot.)</span>`, baseProgress + 0.34);
                if (typeof showToast === 'function') {
                  try { showToast(noticeText, 'info'); } catch (_) {}
                }
              }
              updateInfo(`🧠 Running agentic tool_use extraction (SwateDB/OLS4 + ISA check) for: <b>${assayId}</b>`, baseProgress + 0.35);
              let dmpGuidance = null;
              try {
                if (window.Elab2ArcDmpBridge && typeof window.Elab2ArcDmpBridge.readArcDmpFromMemfs === 'function') {
                  const dmpInfo = window.Elab2ArcDmpBridge.readArcDmpFromMemfs({ fsImpl: fs, repoRoot: gitRoot });
                  if (dmpInfo && dmpInfo.found && dmpInfo.guidance) {
                    dmpGuidance = dmpInfo.guidance;
                    console.log(`[DMP] Injecting DMP guidance from ${dmpInfo.path}:`, dmpGuidance.activeStandards);
                  } else if (window._pendingLaunchDmp && typeof window.Elab2ArcDmpBridge.extractDmpGuidanceForAgent === 'function') {
                    dmpGuidance = window.Elab2ArcDmpBridge.extractDmpGuidanceForAgent(window._pendingLaunchDmp);
                    if (dmpGuidance) {
                      console.log('[DMP] Injecting DMP guidance from launch #dmp fragment:', dmpGuidance.activeStandards);
                    }
                  }
                }
              } catch (dmpErr) {
                console.warn('[DMP] Failed to read ARC DMP guidance:', dmpErr && dmpErr.message ? dmpErr.message : dmpErr);
              }
              const steering = typeof window.Elab2ArcAgent.createSteeringController === 'function'
                ? window.Elab2ArcAgent.createSteeringController()
                : null;
              window._elab2arcActiveSteering = steering;
              let agentUiCtrl = null;
              const agentAccItem = document.getElementById('agentActivityAccordionItem');
              const agentPanel = document.getElementById('agentActivityPanel');
              const agentCollapseEl = document.getElementById('agentActivityCollapse');
              if (agentPanel && window.Elab2ArcAgentUI && typeof window.Elab2ArcAgentUI.createAgentPanelController === 'function') {
                if (!window._elab2arcAgentUiCtrl) {
                  window._elab2arcAgentUiCtrl = window.Elab2ArcAgentUI.createAgentPanelController(agentPanel);
                }
                agentUiCtrl = window._elab2arcAgentUiCtrl;
                agentAccItem?.classList.remove('d-none');
                agentUiCtrl.attachRun({ steering });
                if (agentCollapseEl && window.bootstrap?.Collapse) {
                  window.bootstrap.Collapse.getOrCreateInstance(agentCollapseEl, { toggle: false }).show();
                }
              }
              let agentRes;
              try {
                agentRes = await window.Elab2ArcAgent.runExtractionAgent({
                  protocolText: protocolTextForLlm,
                  metadata: protocolMetadata,
                  dmpGuidance,
                  steering,
                  onEvent: (ev) => {
                    if (agentUiCtrl) agentUiCtrl.handleEvent(ev);
                    if (window.Elab2ArcDmpBridge && typeof window.Elab2ArcDmpBridge.recordLiveAgentEvent === 'function') {
                      window.Elab2ArcDmpBridge.recordLiveAgentEvent(ev);
                    }
                  },
                  context: {
                    fetchLinkedEntry: async (linkedId, linkedType) => {
                      const kindPath = linkedType === 'resource' ? 'items' : 'experiments';
                      const raw = await fetchElabJSON(params.elabtoken, `${kindPath}/${linkedId}`, params.instance);
                      return { title: raw?.title || '', body: raw?.body || '' };
                    }
                  },
                  extraSecrets: [params.elabtoken, params.datahubtoken]
                });
              } finally {
                window._elab2arcActiveSteering = null;
              }
              llmData = agentRes.llmData;
              if (agentRes?.report?.completedFromCachedDraft && llmData) {
                const savedNotice = `Saved last valid agent draft for ${assayId} (turn limit reached — nothing lost). You can re-run to continue refining it.`;
                updateInfo(`💾 <b>Saved last valid agent draft</b> for <b>${assayId}</b> (turn limit reached — nothing lost; re-run anytime to continue refining).`, baseProgress + 0.39);
                if (typeof showToast === 'function') {
                  try { showToast(savedNotice, 'info'); } catch (_) {}
                }
              }
              if (window.Elab2ArcAgent && typeof window.Elab2ArcAgent.compactAgentTrace === 'function') {
                lastAgentTrace = window.Elab2ArcAgent.compactAgentTrace(agentRes.report, [params.elabtoken, params.datahubtoken]);
              }
              if (!Array.isArray(window._lastAgentReports)) window._lastAgentReports = [];
              window._lastAgentReports.push({ entry: `${entryType} ${elabid}`, ...agentRes.report });
            } else {
              llmData = await window.Elab2ArcLLM.callTogetherAI(protocolTextForLlm, false, protocolMetadata);  // Now returns multi-protocol structure
              if (llmData && window.Elab2ArcAgent && typeof window.Elab2ArcAgent.verifyAndGroundDraftOntologies === 'function') {
                try {
                  await window.Elab2ArcAgent.verifyAndGroundDraftOntologies(llmData);
                } catch (groundErr) {
                  console.warn('[ISA Gen] Post-oneshot ontology grounding skipped:', groundErr?.message || groundErr);
                }
              }
            }

            // After LLM finishes, collapse stream and re-expand status
            if (llmStreamEl) {
              const bsCollapse = bootstrap.Collapse.getOrCreateInstance(llmStreamEl);
              bsCollapse.hide();
            }
            if (submitStatusEl) {
              const bsCollapseStatus = bootstrap.Collapse.getOrCreateInstance(submitStatusEl);
              bsCollapseStatus.show();
            }
          }

          if (llmData) {
            // Normalize old format, cache, render graph, and capture PNG (unified)
            llmData = normalizeAndCacheLLMData(llmData, elabid, assayId, res.title);

            // Check if PNG was already captured during pre-conversion
            const hasCachedPng = window._previewLLMCache[elabid] && window._previewLLMCache[elabid].pngDataUrl;
            if (!hasCachedPng) {
              // Render hidden graph and await PNG capture
              updateInfo(`📸 Capturing protocol graph for: <b>${assayId}</b>`, baseProgress + 0.45);
              await renderLLMGraphAndCapturePNG(llmData, elabid, 'llmGraphCaptureContainer', false);
            } else {
              console.log('[ISA Gen] Using pre-captured graph PNG from cache for', elabid);
            }

            console.log(`[ISA Gen] Extracted ${llmData.protocols?.length || 0} protocol(s) from LLM`);
            updateInfo(`✓ Extracted ${llmData.protocols?.length || 0} protocol step(s) for: <b>${assayId}</b>`, baseProgress + 0.5);

            // Save LLM JSON with descriptive naming (matches protocol markdown filename)
            // Both studies and assays: LLM JSON goes to protocols folder
            try {
              const dataFolderName = 'protocols';
              const dataFolderPath = memfsPathJoin(baseAssayPath, dataFolderName);

              // Ensure data folder exists
              if (!fs.existsSync(dataFolderPath)) {
                fs.mkdirSync(dataFolderPath, { recursive: true });
              }

              // Use protocol-based naming for JSON to match the protocol markdown file
              const jsonFilename = protocolFilename.replace('.md', '.json');
              const elab2arcJsonPath = memfsPathJoin(dataFolderPath, jsonFilename);
              const relativeJsonPath = toRepoRelPath(gitRoot, elab2arcJsonPath);
              jsonRelPath = relativeJsonPath;

              // Compare against previous HEAD JSON (with renamed-target fallback via prevSyncRecord)
              let prevJsonHeadBytes = await readHeadFileBytes(gitRoot, relativeJsonPath);
              jsonBaselinePath = relativeJsonPath;
              if (!prevJsonHeadBytes && prevSyncRecord && prevSyncRecord.target) {
                try {
                  const headFiles = await git.listFiles({ fs, dir: gitRoot, ref: 'HEAD' });
                  const prevPrefix = `${String(prevSyncRecord.target).replace(/^\/+|\/+$/g, '')}/${dataFolderName}/`;
                  const idRe = new RegExp(`_${elabid}_.*\\.elab2arc\\.json$`);
                  const oldJsonRel = headFiles.find(f => f.startsWith(prevPrefix) && idRe.test(f));
                  if (oldJsonRel) {
                    prevJsonHeadBytes = await readHeadFileBytes(gitRoot, oldJsonRel);
                    jsonBaselinePath = oldJsonRel;
                  }
                } catch (_) {}
              }
              if (prevJsonHeadBytes && window.Elab2ArcSync && typeof window.Elab2ArcSync.diffJson === 'function') {
                try {
                  const prevJsonObj = JSON.parse(new TextDecoder('utf-8').decode(prevJsonHeadBytes));
                  jsonDiff = window.Elab2ArcSync.diffJson(prevJsonObj, llmData);
                  jsonStatus = jsonDiff.length > 0 ? 'modified' : 'unchanged';
                } catch (_) {
                  jsonStatus = 'new';
                }
              } else {
                jsonStatus = 'new';
              }

              const jsonContent = JSON.stringify(llmData, null, 2);
              await fs.promises.writeFile(elab2arcJsonPath, jsonContent);
              console.log(`[ISA Gen] Saved LLM JSON to: ${dataFolderName}/${jsonFilename} for ${isStudy ? 'study' : 'assay'}`);

              // Verify file was written before adding to git
              try {
                await fs.promises.access(elab2arcJsonPath);
                console.log(`[ISA Gen] Verified ${jsonFilename} exists in ${dataFolderName}/`);

                // Add JSON file to git
                await git.add({ fs, dir: gitRoot, filepath: relativeJsonPath });
                console.log(`[ISA Gen] Added ${jsonFilename} to git`);
              } catch (gitError) {
                console.error(`[ISA Gen] Error adding ${jsonFilename} to git:`, gitError);
                console.error('[ISA Gen] File path:', elab2arcJsonPath);
                console.error('[ISA Gen] Relative path:', relativeJsonPath);
              }

              // Save graph PNG from cache (now always available after render+capture)
              const cacheEntry = window._previewLLMCache && window._previewLLMCache[elabid];
              if (cacheEntry && cacheEntry.pngDataUrl) {
                try {
                  const pngFilename = protocolFilename.replace('.md', '.png');
                  const pngPath = memfsPathJoin(dataFolderPath, pngFilename);
                  // Convert data URL to Uint8Array (browser-compatible)
                  const base64Data = cacheEntry.pngDataUrl.replace(/^data:image\/png;base64,/, '');
                  const binaryString = atob(base64Data);
                  const pngBytes = new Uint8Array(binaryString.length);
                  for (let i = 0; i < binaryString.length; i++) {
                    pngBytes[i] = binaryString.charCodeAt(i);
                  }
                  await fs.promises.writeFile(pngPath, pngBytes);
                  console.log(`[ISA Gen] Saved LLM graph PNG to: ${dataFolderName}/${pngFilename}`);

                  const relativePngPath = pngPath.replace(gitRoot + '/', '');
                  await git.add({ fs, dir: gitRoot, filepath: relativePngPath });
                  console.log(`[ISA Gen] Added ${pngFilename} to git`);
                } catch (pngError) {
                  console.warn('[ISA Gen] Error saving LLM graph PNG:', pngError);
                }
              }

              // Save interactive HTML graph for browser exploration
              try {
                const htmlFilename = protocolFilename.replace('.md', '.graph.html');
                const htmlPath = memfsPathJoin(dataFolderPath, htmlFilename);
                const htmlContent = generateLLMGraphHTML(llmData, res.title || assayId);
                await fs.promises.writeFile(htmlPath, htmlContent);
                console.log(`[ISA Gen] Saved interactive graph HTML to: ${dataFolderName}/${htmlFilename}`);

                const relativeHtmlPath = htmlPath.replace(gitRoot + '/', '');
                await git.add({ fs, dir: gitRoot, filepath: relativeHtmlPath });
                console.log(`[ISA Gen] Added ${htmlFilename} to git`);
              } catch (htmlError) {
                console.warn('[ISA Gen] Error saving interactive graph HTML:', htmlError);
              }
            } catch (jsonError) {
              console.error(`[ISA Gen] Error saving ${jsonFilename}:`, jsonError);
            }
          } else if (!hasProtocolText) {
            console.log('[ISA Gen] Empty protocol body - skipping datamap generation:', assayId);
          } else {
            const llmFailReason = window.Elab2ArcLLM?.getLastLLMError?.() || 'unknown reason';
            console.warn('[ISA Gen] LLM extraction returned no data:', llmFailReason);
            updateInfo(`⚠️ LLM extraction failed (${llmFailReason}), using default structure for: <b>${assayId}</b>`, baseProgress + 0.5);
          }
        } else {
          console.log('[ISA Gen] LLM datamap generation disabled (toggle switch off)');
        }

        // Prepare ISA metadata
        const isaMetadata = {
          measurementType: 'eLabFTW experiment',
          technologyType: entryType === 'resource' ? 'database resource' : 'experiment',
          platform: 'eLabFTW',
          lastName: res.lastname || '',
          firstName: res.firstname || '',
          familyName: res.lastname || '',
          email: email,
          affiliation: res.team_name || ''
        };

        // Generate ISA file (study or assay) with metadata + multi-process sheets
        const isaType = isStudy ? 'study' : 'assay';

        // Use actual folder name for batch conversions, experiment name for individual
        const assayIdentifier = useExistingStructure
          ? baseAssayPath.split('/').filter(p => p).pop()  // Extract folder name (e.g., "allinone")
          : assayId;  // Use experiment-based name for new structures

        updateInfo(`📝 Generating ISA ${isaType} file for: <b>${assayIdentifier}</b>`, baseProgress + 0.6);

        const targetIsaRelPath = toRepoRelPath(gitRoot, `${baseAssayPath}/${isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx'}`);
        isaRelPath = targetIsaRelPath;
        let prevIsaHeadBytes = await readHeadFileBytes(gitRoot, targetIsaRelPath);
        isaBaselinePath = targetIsaRelPath;
        if (!prevIsaHeadBytes && prevSyncRecord && prevSyncRecord.target) {
          const oldIsaRel = toRepoRelPath(gitRoot, `${prevSyncRecord.target}/${isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx'}`);
          if (oldIsaRel && oldIsaRel !== targetIsaRelPath) {
            const oldBytes = await readHeadFileBytes(gitRoot, oldIsaRel);
            if (oldBytes) {
              prevIsaHeadBytes = oldBytes;
              isaBaselinePath = oldIsaRel;
            }
          }
        }

        let isaFilePath;
        if (isStudy) {
          // Generate isa.study.xlsx for studies
          // Issue #42 fix: Pass protocolInfo, datasetInfo, and llmData to study generation
          isaFilePath = await Elab2ArcISA.generateIsaStudy(
            baseAssayPath,
            assayIdentifier,
            isaMetadata,
            protocolInfo,
            datasetInfo,
            llmData
          );
        } else {
          // Generate isa.assay.xlsx for assays
          isaFilePath = await Elab2ArcISA.generateIsaAssayElab2arcWithDatamap(
            baseAssayPath,
            assayIdentifier,
            isaMetadata,
            protocolInfo,
            datasetInfo,
            llmData
          );
        }

        if (isaFilePath) {
          currIsaSnapshot = await extractIsaSnapshotSafe(isaFilePath, null, isaType);
          if (prevIsaHeadBytes && currIsaSnapshot && window.Elab2ArcSync) {
            const prevIsaSnap = await extractIsaSnapshotSafe(null, prevIsaHeadBytes, isaType);
            if (prevIsaSnap) {
              isaDiff = Elab2ArcSync.diffIsa(prevIsaSnap, currIsaSnapshot);
              if (!isaDiff.changed) {
                isaStatus = 'unchanged';
                if (isaBaselinePath === targetIsaRelPath) {
                  fs.writeFileSync(isaFilePath, prevIsaHeadBytes);
                }
                console.log(`[ISA Diff] ${targetIsaRelPath} unchanged vs. HEAD — skipped binary rewrite`);
              } else {
                isaStatus = 'modified';
                console.log(`[ISA Diff] ${targetIsaRelPath}: ${isaDiff.summary}`);
              }
            }
          } else if (currIsaSnapshot) {
            isaStatus = 'new';
          }
          // Add ISA file to git
          const relativeIsaPath = isaFilePath.replace(gitRoot, '');
          try {
            await git.add({ fs, dir: gitRoot, filepath: relativeIsaPath });
            console.log(`[ISA Gen] Added to git: ${relativeIsaPath}`);
            updateInfo(`✓ ISA ${isaType} file created for: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
          } catch (gitError) {
            console.warn(`[ISA Gen] Could not add ISA file to git:`, gitError);
            updateInfo(`⚠️ ISA file created but not added to git: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
          }

          // ========== REGISTER TO INVESTIGATION ==========
          // Register the study/assay to the investigation object if provided
          if (investigation) {
            try {
              if (isStudy) {
                // Register study to investigation
                await Elab2ArcISA.registerStudyToInvestigation(investigation, baseAssayPath, assayIdentifier);
              } else {
                // For assay: determine parent study from path
                const pathParts = baseAssayPath.split('/');
                const studiesIndex = pathParts.findIndex(p => p.toLowerCase() === 'studies');
                let parentStudyName = null;

                if (studiesIndex >= 0 && studiesIndex + 1 < pathParts.length) {
                  // Assay is inside a study's assays folder
                  parentStudyName = pathParts[studiesIndex + 1];
                }

                await Elab2ArcISA.registerAssayToInvestigation(investigation, baseAssayPath, assayIdentifier, parentStudyName);
              }
            } catch (regError) {
              console.warn(`[ISA Gen] Could not register ${isaType} to investigation:`, regError);
            }
          }
          // ========== END REGISTER TO INVESTIGATION ==========
        } else {
          updateInfo(`⚠️ ISA file generation failed for: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
        }
      } catch (isaError) {
        // Log error but continue conversion
        console.error('[ISA Gen] ISA generation failed (experimental feature):', isaError);
        updateInfo(`⚠️ ISA generation error for: <b>${assayId}</b>`, baseProgress + 0.8);
      }
      // ========== END EXPERIMENTAL ==========

      // Populate per-entry Diff vs. HEAD panel inside #filesChanged ("Files Changed in ARC")
      if (entryDiffSlot && window.Elab2ArcTables && typeof window.Elab2ArcTables.renderChangedEntryDiffHtml === 'function') {
        entryDiffSlot.innerHTML = window.Elab2ArcTables.renderChangedEntryDiffHtml({
          mdStatus,
          isaStatus,
          isaDiff,
          isaRelPath,
          isaBaselinePath,
          currIsaSnapshot,
          jsonStatus,
          jsonDiff,
          jsonRelPath,
          jsonBaselinePath,
          currJson: llmData
        });
      }

      // ========== METADATA TRACKING: Save conversion metadata ==========
      // Saves to: {assayPath}/elab2arc-metadata/conversion-{UUID}.json and latest.json
      // Automatically cleans up old conversions (keeps last 10)
      if (window.Elab2ArcMetadata) {
        try {
          const conversionEndTime = Date.now();

          // Get custom prompt if LLM was used
          let promptData = null;
          let llmModel = null;
          let llmModelUsed = null;

          if (datamapSwitch && datamapSwitch.checked) {
            promptData = window.getCustomPromptSections ? window.getCustomPromptSections() : null;
            llmModel = window.Elab2ArcLLM?.getSelectedModel ? window.Elab2ArcLLM.getSelectedModel() : 'unknown';
            llmModelUsed = window.Elab2ArcLLM?.lastUsedModel || llmModel;
          }

          // Assemble full prompt for metadata
          const fullPrompt = promptData ?
            `${promptData.systemRole}\n\n${promptData.jsonSchema}\n\n${promptData.extractionRules}\n\n${promptData.examples}` :
            '';

          // Create metadata
          conversionMetadata = window.Elab2ArcMetadata.createConversionMetadata({
            elabftw: {
              experimentId: elabid,
              title: res.title,
              author: res.fullname,
              team: res.team_name || '',
              instance: params.instance,
              type: entryType
            },
            llmEnabled: datamapSwitch && datamapSwitch.checked,
            llmModel: llmModel,
            llmModelUsed: llmModelUsed,
            promptSections: promptData,
            fullPrompt: fullPrompt,
            apiParams: {
              temperature: 0.1,
              max_tokens: (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.getDefaultMaxTokens === 'function')
                ? window.Elab2ArcLLM.getDefaultMaxTokens(llmModelUsed)
                : 65536,
              stream: true
            },
            chunkInfo: {
              required: false,
              chunkCount: 1,
              chunkSizes: []
            },
            tokenInfo: {
              estimated: 0,
              actual: 0
            },
            results: {
              status: llmData
                ? 'success'
                : (datamapSwitch && datamapSwitch.checked
                    ? (hasProtocolText ? 'failed' : 'skipped_empty')
                    : 'llm_disabled'),
              samplesExtracted: llmData?.samples?.length || 0,
              protocolsExtracted: llmData?.protocols?.length || 0,
              errors: [],
              warnings: []
            },
            files: {
              protocolPath: `protocols/${protocolFilename}`,
              isaPath: isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx',
              dataFiles: (res.uploads || []).map(u => {
                const sanitized = u.real_name.replace(/[^a-zA-Z0-9_,.\-+%$|(){}\[\]*=#?&$!^°<>;]/g, "_");
                const dataFolder = isStudy ? 'resources' : 'dataset';
                return `${dataFolder}/${generateUploadFileName(sanitized, u.id)}`;
              })
            },
            agentTrace: lastAgentTrace,
            startTime: conversionStartTime,
            endTime: conversionEndTime
          });

          // Save metadata to ARC
          const metadataPath = await window.Elab2ArcMetadata.saveMetadataToARC(conversionMetadata, baseAssayPath);

          if (metadataPath) {
            console.log('[Metadata] Saved conversion metadata:', metadataPath);

            // Display metadata in Status Modal
            if (window.displayConversionMetadata) {
              window.displayConversionMetadata(conversionMetadata);
            }

            // Add metadata files to git
            try {
              // Ensure paths are relative to gitRoot and don't start with /
              const normalizeGitPath = (fullPath) => {
                let relative = fullPath.replace(gitRoot, '');
                // Remove leading slash if present
                if (relative.startsWith('/')) {
                  relative = relative.substring(1);
                }
                return relative;
              };

              // Helper to wait for file to exist (with retry)
              const waitForFile = async (filePath, maxRetries = 5, delayMs = 100) => {
                for (let i = 0; i < maxRetries; i++) {
                  if (fs.existsSync(filePath)) {
                    return true;
                  }
                  console.log(`[Metadata] Waiting for file to be written: ${filePath} (attempt ${i + 1}/${maxRetries})`);
                  await new Promise(resolve => setTimeout(resolve, delayMs));
                }
                return false;
              };

              // Wait for primary metadata file to exist
              const fileExists = await waitForFile(metadataPath);
              if (!fileExists) {
                console.error(`[Metadata] File does not exist after retries: ${metadataPath}`);
                throw new Error(`Metadata file not found: ${metadataPath}`);
              }

              const relativeMetadataPath = normalizeGitPath(metadataPath);
              console.log(`[Metadata] Adding to git: ${relativeMetadataPath}`);
              await git.add({ fs, dir: gitRoot, filepath: relativeMetadataPath });

              // Also add latest.json
              const latestFullPath = `${baseAssayPath}/elab2arc-metadata/latest.json`;
              if (await waitForFile(latestFullPath)) {
                const latestPath = normalizeGitPath(latestFullPath);
                console.log(`[Metadata] Adding to git: ${latestPath}`);
                await git.add({ fs, dir: gitRoot, filepath: latestPath });
              }

              console.log('[Metadata] Successfully added metadata files to git');
            } catch (gitError) {
              console.warn('[Metadata] Could not add metadata to git:', gitError);
            }
          }
        } catch (metadataError) {
          console.error('[Metadata] Error saving conversion metadata:', metadataError);
          // Don't fail the conversion if metadata saving fails
        }
      }
      // ========== END METADATA TRACKING ==========

      // Build specific file URL for this entry's protocol file
      const relativeAssayPath = baseAssayPath.replace(gitRoot, "").replace(/^\//, "");
      const protocolFileNameForUrl = (datamapSwitch && datamapSwitch.checked && llmData)
        ? protocolFilename.replace('.md', '.json')
        : protocolFilename;
      const specificFileUrl = buildRepoFileUrl(gitName, mainOrMaster, `${relativeAssayPath}/protocols/${protocolFileNameForUrl}`);

      // Store for top-right View ARC button
      window._lastConversionFileUrl = specificFileUrl;

      // Sync record: canonical JSON of this ELN entry (+ ISA table snapshot) kept in
      // the ARC (.elab2arc/sync/...) so later runs detect changes and show field/cell diffs.
      // Never blocks the conversion: on any failure the commit simply has no record.
      let syncRecord = null;
      if (window.Elab2ArcSync) {
        try {
          syncRecord = Elab2ArcSync.buildRecord({
            instance: params.instance,
            entryType,
            entry: withOwnerEmail(res, users),
            targetPath: baseAssayPath.replace(gitRoot, ""),
            isa: currIsaSnapshot,
            tool: `elab2ARC v${version}`,
            llm: Boolean(datamapSwitch && datamapSwitch.checked && llmData),
            llmRequested: Boolean(datamapSwitch && datamapSwitch.checked)
          });
          const syncRecordPath = await Elab2ArcSync.writeRecord(fs, gitRoot, syncRecord);
          await git.add({ fs, dir: gitRoot, filepath: syncRecordPath });
          console.log(`[Sync] Recorded ${syncRecordPath} (${syncRecord.schema})`);
        } catch (syncError) {
          console.warn('[Sync] Could not write sync record, continuing without it:', syncError);
          syncRecord = null;
        }
      }

      finalizeExperimentDisplay(baseProgress, totalEntries, specificFileUrl);
      await commitPush(
        params.datahubtoken,
        datahubURL,
        res.fullname,
        email,
        arcDir,
        gitRoot,
        elabid,
        res.title,
        assayId,
        isStudy,
        res.uploads?.length || 0,
        baseAssayPath.replace(gitRoot, ""),
        protocolFilename,
        res.team_name,
        params.instance.replace('api/v2/', ''),
        completedEntries,
        totalEntries,
        entryType,
        specificFileUrl,
        syncRecord
      );
    }

    async function processUploadsAndReplaceUrls(
      uploads,
      baseAssayPath,
      gitRoot,
      assayId,
      datahubURL,
      params,
      baseProgress,
      totalEntries,
      statusHTML,
      markdown,
      protocolHTML,
      elabid,
      res,
      entryType = 'experiment'
    ) {
      const gitName = datahubURL.slice(0, -4);
      const gitShortName = gitName.split("/").slice(-1)[0];

      console.log("Processing uploads for baseAssayPath:", baseAssayPath);

      // Determine if this is an assay or study based on the path
      const isStudy = baseAssayPath.toLowerCase().includes('/studies/');
      const containerFolder = isStudy ? "resources" : "dataset";

      // Generate experiment folder name for organizing files
      const experimentFolderName = generateExperimentFolderName(elabid, res.title);
      const containerPath = memfsPathJoin(baseAssayPath, containerFolder);
      const experimentPath = memfsPathJoin(containerPath, experimentFolderName);

      // Clean only this experiment's files (preserve manual additions)
      if (fs.existsSync(experimentPath)) {
        console.log(`Cleaning experiment folder: ${experimentFolderName}`);
        await cleanTrackedFiles(gitRoot, experimentPath);
      } else {
        fs.mkdirSync(experimentPath, { recursive: true });
      }

      // Check if migration from old index-based names is needed
      if (fs.existsSync(experimentPath)) {
        migrateOldFilenames(experimentPath, uploads);
      }

      const uploadScope = entryType === 'resource' ? 'items' : 'experiments';
      for (const [index, upload] of Object.entries(uploads)) {
        const blob = await fetchElabFiles(
          params.elabtoken,
          `${uploadScope}/${res.id}/uploads/${upload.id}?format=binary`,
          params.instance
        );

        const realname = upload.real_name.replace(/[^a-zA-Z0-9_,.\-+%$|(){}\[\]*=#?&$!^°<>;]/g, "_");
        const longname = upload.long_name;
        const longnameEncoded = encodeURIComponent(longname);
        const fileName = generateUploadFileName(realname, upload.id);
        const fullPath = memfsPathJoin(experimentPath, fileName);
        const relativeFilePath = `${baseAssayPath.replace(gitRoot, "")}/${containerFolder}/${experimentFolderName}/${fileName}`;

        // Replace URLs in HTML and markdown
        statusHTML = statusHTML.replaceAll(longname, URL.createObjectURL(blob));
        statusHTML = statusHTML.replaceAll(longnameEncoded, URL.createObjectURL(blob));
        statusHTML = statusHTML.replace(/&amp;storage=[12]/g, "");

        markdown = markdown.replace(new RegExp(longname, "g"), `../${containerFolder}/${experimentFolderName}/${fileName}`);
        markdown = markdown.replace(new RegExp(longnameEncoded, "g"), `../${containerFolder}/${experimentFolderName}/${fileName}`);
        markdown = markdown.replace(/&storage=./g, "");

        // Ensure experiment folder exists before writing file
        await fs.promises.mkdir(experimentPath, { recursive: true });

        // Write file
        console.log("fileName:", fileName, "| fullPath:", fullPath, "| relativeFilePath:", relativeFilePath);
        console.log(`[Upload] File type: ${blob.type}, size: ${blob.size} bytes`);
        await fs.promises.writeFile(fullPath, new Uint8Array(await blob.arrayBuffer()));

        // Add file with LFS support for large files
        // Get token using standardized method
        const datahubToken = getDatahubToken();
        // Use the general CORS proxy for LFS API calls too - it forwards Authorization
        // headers and allows PUT (see js/modules/git-lfs-service.js's getLfsProxy(),
        // which reads this same shared source of truth via window.getCorsProxy())
        const lfsProxy = getCorsProxyNoTrailingSlash();

        if (window.GitLFSService) {
          // GitLab LFS requires Basic auth with username "oauth2" and token as password
          // Format: Basic base64("oauth2:token")
          const lfsAuth = `Basic ${btoa('oauth2:' + datahubToken)}`;
          try {
            const lfsResult = await GitLFSService.addFileWithLFS(
              fs, git, gitRoot, relativeFilePath,
              datahubURL, lfsAuth,
              lfsProxy
            );
            if (lfsResult.usedLFS) {
              console.log(`[LFS] File ${fileName} (${GitLFSService.formatBytes(lfsResult.size)}) stored via LFS`);
            }
          } catch (lfsError) {
            // Don't let one attachment's LFS failure (e.g. a host whose LFS batch
            // API rejects this token/auth shape - seen with GitHub fine-grained
            // PATs, which GitHub's LFS endpoint doesn't support) abort the whole
            // experiment. Matches gitAddAll's existing degrade-gracefully pattern.
            // Surfaced to the user (not just console) because this silently breaks
            // the .gitattributes promise that everything under dataset/ is LFS-tracked -
            // a plain blob here can crash LFS-aware downstream tooling later.
            console.warn(`[LFS] Upload failed for ${fileName}, falling back to plain git.add:`, lfsError.message || lfsError);
            showWarningToast(`"${fileName}" was committed without Git LFS (LFS upload failed: ${lfsError.message || lfsError}). It's a regular file in the repo, not an LFS pointer.`);
            await git.add({ fs, dir: gitRoot, filepath: relativeFilePath });
          }
        } else {
          // Fallback to normal git.add if LFS service not available
          await git.add({ fs, dir: gitRoot, filepath: relativeFilePath });
        }

        // Update status HTML

        if (blob.type.includes("image")) { //
          statusHTML += `
              <tr>
                <td><img src="${URL.createObjectURL(blob)}"></td>
                <td>
                  Submitted ARC file path is: ${relativeFilePath}.
                  <br>
                  <a href="${buildRepoFileUrl(gitName, mainOrMaster, relativeFilePath)}" target="_blank">Click to check the file</a>
                </td>
              </tr>
            `;
        } else {//
          statusHTML += `
              <tr>
                <td>File name is ${realname}</td>
                <td>
                  Submitted ARC file path is: ${relativeFilePath}.
                  <br>

                  <a href="${buildRepoFileUrl(gitName, mainOrMaster, relativeFilePath)}" target="_blank">Click to check the file</a>
                </td>
              </tr>
            `;
        }

        // Progress: within this experiment's allocation (40-70% of experiment range)
        const progressStep2 = baseProgress + (1 / totalEntries) * 90 * (0.4 + (parseInt(index) + 1) / uploads.length * 0.3);
        updateInfo(`Added file ${parseInt(index) + 1}/${uploads.length}: ${realname}`, progressStep2);
      }

      return [statusHTML, markdown];
    }

    function formatAssayId(title) {
      return title.replace(/\//g, "|").replace(/[^a-zA-Z0-9_\-]/g, "_");
    }

    // Read directory contents
    async function readDirectory(dir) {
      try {
        return fs.readdirSync(`${dir}/assays`);
      } catch (error) {
        return fs.readdirSync(dir);
      }
    }


    // Finalize experiment display
    function finalizeExperimentDisplay(baseProgress, totalEntries, specificFileUrl = null) {
      const progressStep3 = baseProgress + (1 / totalEntries) * 90 * 0.7;
      const fileLinks = specificFileUrl ? [{ label: '🔗 View ARC', url: specificFileUrl }] : [];
      updateInfo("Finished adding protocol files in ARC", progressStep3, fileLinks);
      const progressStep4 = baseProgress + (1 / totalEntries) * 90 * 0.85;
      updateInfo("All files have been added to ARC, starting to push to DataHub", progressStep4);
      //document.getElementById("filesAcc").click();

    }

    // Handle errors
    function handleError(error) {
      if (error.message.includes("401")) {

        handleUnauthorized401('datahub');
      } else if (error.message.includes("Cannot read properties of undefined")) {

        showError("eLabFTW accessed successfully, but extra_fields is missing. Please check the experiment ID and extra_fields in eLabFTW.");
      } else if (error.message.includes("403")) {

        showError(`Error: ${getShortHostLabel()} cannot be accessed. Please verify that the datahub_url in the extra_fields of eLabFTW is correct.`);
      } else {

        showError("Error: eLabFTW to ARC conversion failed.");
      }
      console.error(error);
    }

    async function fetchElabExperimentData(elabid, elabtoken, instance, type) {
      let res;
      ;
      res = await fetchElabJSON(elabtoken, `${typeConfig[type].endpoint}/${elabid}`, instance);

      if (res.code > 400) {
        console.error(res);

      }
      const users = await fetchElabJSON(elabtoken, "users", instance);
      const user = users.find(u => u.fullname === res.fullname);
      return res;
    }

    // Load and display eLabFTW experiment/resource in preview offcanvas
    /**
     * Saves the edited content from the eLabFTW preview offcanvas.
     * Stores it in a global cache so it can be used during conversion.
     */
    function saveElabPreviewEdit() {
      const expContentEl = document.getElementById('expContent');
      if (!expContentEl) return;

      const elabid = window.elabJSON?._previewElabId || window.elabJSON?.id || window.elabJSON?.elabid;
      if (!elabid) {
        showWarningToast('No experiment loaded. Cannot save edits.');
        return;
      }

      const editedHTML = expContentEl.innerHTML;
      window.elabEditedBodies[elabid] = editedHTML;

      // Also update the in-memory JSON so LLM preview uses it
      if (window.elabJSON) {
        window.elabJSON.body = editedHTML;
      }

      showToast('Preview edits saved. They will be used in the next conversion.', 'success', 3000);
    }

    window.loadExperiment = async function(instance, elabid, elabtoken, type) {
        try {
            const data = await fetchElabExperimentData(elabid, elabtoken, instance, type);
            window.elabJSON = data;
            window.elabJSON._previewElabId = elabid;

            const assayId  = data.title.replace(/\//g, "|").replace(/[^a-zA-Z0-9_\-]/g, "_");
            let protocol = data.body;
            const elabWWW= instance.replace("api/v2/", "");
            protocol = protocol.replace(/\w+\.php\?mode=view/g, elabWWW+"/$&"  );

            // Add extra_fields to protocol preview if they exist (GitHub issue #29)
            const extraFieldsHTML = await Elab2ArcExtraFields.formatAsHTML(data.metadata_decoded, instance, elabtoken);
            if (extraFieldsHTML) {
                protocol += '\n' + extraFieldsHTML;
            }

            // Populate content - wait for DOM to be ready
            const expTitleEl = document.getElementById('expTitle');
            if (expTitleEl) {
                expTitleEl.textContent = data.title || 'Untitled';
            } else {
                console.warn('expTitle element not found in DOM');
            }

            const headLine = document.getElementById("elabHeadLine");
            if (headLine) {
                headLine.innerHTML= `
            <li><strong>ElabFTW URL:</strong> ${escapeSyncHtml(data.sharelink)}
                    <a href="${escapeSyncHtml(data.sharelink)}" target="_blank" rel="noopener noreferrer">
                        View in ElabFTW
                    </a>
                </li>
                <div class="form-check-inline">
                        <input class="form-check-input" type="checkbox" value="" name="multiElabCheckbox" id="multiCheck${type === 'Resource' ? 'Res' : 'Exp'}${data.id}" data-id="${data.id}" data-type1="${type}" data-elabtitle="${escapeSyncHtml(data.title)}" onclick="linkCheck(this)">
                        <label class="form-check-label" for="multiCheck${type === 'Resource' ? 'Res' : 'Exp'}${data.id}">

                        </label>
                        </div>`;
            }

            // Metadata
            const metadataList = document.getElementById('metadataList');
            if (metadataList) {
                metadataList.innerHTML = `
                <li><strong>ID:</strong> ${escapeSyncHtml(data.elabid)}</li>
                <li><strong>Created:</strong> ${escapeSyncHtml(data.created_at)}</li>
                <li><strong>Modified:</strong> ${escapeSyncHtml(data.modified_at)}</li>
                <li><strong>Author:</strong> ${escapeSyncHtml(data.fullname)}</li>

            `;
            }

            // Uploads
            const uploadGallery = document.getElementById('uploadGallery');
            if (!uploadGallery) {
                console.warn('uploadGallery element not found in DOM');
                return;
            }

            const uploads = data.uploads;
            if (!uploads || uploads.length === 0) {
                uploadGallery.innerHTML = "<p class='text-muted'>No attachments</p>";
            } else {
                // Create placeholders immediately for fast rendering
                uploadGallery.innerHTML = "";
                const uploadPromises = [];
                const uploadElements = [];

            // First pass: Create placeholders and prepare metadata
            for (const [index, ele] of Object.entries(uploads)) {
                const realname = ele.real_name.replace(/[^a-zA-Z0-9_,\-+%$|(){}\[\]*=#?&$!^°<>;]/g, "_");
                const fileName = generateUploadFileName(realname, ele.id);
                const isImage = /\.(jpg|jpeg|png|gif|bmp|webp|svg)$/i.test(ele.real_name);
                const uploadId = `upload-${ele.id}`;

                // Create placeholder element
                const placeholderHTML = isImage
                    ? `<div class="col-6 col-md-4 mb-2" id="${uploadId}">
                         <div class="card h-100">
                           <div class="card-body text-center p-2">
                             <div class="spinner-border spinner-border-sm text-primary mb-2" role="status">
                               <span class="visually-hidden">Loading...</span>
                             </div>
                             <small class="d-block text-truncate">${fileName}</small>
                             <small class="text-muted">${(ele.filesize / 1024).toFixed(1)} KB</small>
                           </div>
                         </div>
                       </div>`
                    : `<div class="col-12 mb-2" id="${uploadId}">
                         <div class="card">
                           <div class="card-body p-2">
                             <small>📄 File: ${fileName}</small>
                           </div>
                         </div>
                       </div>`;

                uploadGallery.insertAdjacentHTML('beforeend', placeholderHTML);

                // Store element reference and metadata
                uploadElements.push({
                    id: uploadId,
                    ele: ele,
                    index: index,
                    realname: realname,
                    isImage: isImage,
                    longname: ele.long_name,
                    longname2: encodeURIComponent(ele.long_name)
                });
            }

            // Second pass: Load files progressively with limited concurrency
            const loadFile = async (uploadMeta) => {
                try {
                    const blobs = await fetchElabFiles(
                        elabtoken,
                        `experiments/${elabid}/uploads/${uploadMeta.ele.id}?format=binary`,
                        instance
                    );

                    window.blobb.push(blobs);
                    let objectURL = URL.createObjectURL(blobs);
                    objectURL = objectURL.replace(/&storage=./g, "");

                    // Update protocol text replacements
                    protocol = stripDownloadPhp(protocol);
                    protocol = protocol.replaceAll(uploadMeta.longname, objectURL);
                    protocol = protocol.replaceAll(uploadMeta.longname2, objectURL);
                    protocol = protocol.replaceAll("&amp;storage=1", "");
                    protocol = protocol.replaceAll("&amp;storage=2", "");

                    // Update the experiment content with new image URLs
                    const expContentEl = document.getElementById('expContent');
                    if (expContentEl) {
                        expContentEl.innerHTML = sanitizeProtocolHtml(protocol);
                    }

                    // Update placeholder with actual content
                    const placeholder = document.getElementById(uploadMeta.id);
                    if (placeholder) {
                        if (uploadMeta.isImage) {
                            placeholder.innerHTML = `
                                <div class="card h-100">
                                  <img src="${objectURL}" class="card-img-top" alt="${uploadMeta.realname}"
                                       loading="lazy" style="max-height: 200px; object-fit: cover;">
                                  <div class="card-body p-1">
                                    <small class="text-truncate d-block">${uploadMeta.realname}</small>
                                  </div>
                                </div>`;
                        } else {
                            placeholder.innerHTML = `
                                <div class="card">
                                  <div class="card-body p-2">
                                    <small>📄 <a href="${objectURL}" download="${uploadMeta.realname}">${uploadMeta.realname}</a></small>
                                  </div>
                                </div>`;
                        }
                    }

                    return { success: true, uploadMeta };
                } catch (error) {
                    console.error(`Failed to load upload ${uploadMeta.realname}:`, error);
                    const placeholder = document.getElementById(uploadMeta.id);
                    if (placeholder) {
                        placeholder.innerHTML = `
                            <div class="card border-danger">
                              <div class="card-body p-2 text-danger">
                                <small>❌ Failed to load: ${uploadMeta.realname}</small>
                              </div>
                            </div>`;
                    }
                    return { success: false, uploadMeta, error };
                }
            };

            // Load files with concurrency limit (5 at a time) - NON-BLOCKING
            // This runs in background so UI can be shown immediately with placeholders
            const concurrencyLimit = 5;
            (async () => {
                for (let i = 0; i < uploadElements.length; i += concurrencyLimit) {
                    const batch = uploadElements.slice(i, i + concurrencyLimit);
                    await Promise.all(batch.map(loadFile));
                }
                console.log('[eLabFTW Preview] All uploads loaded');
            })();
            } // End of else block for upload processing

            // Related items
            const relatedItems = document.getElementById('relatedItems');
            if (relatedItems && data.items_links) {
                relatedItems.innerHTML = (window.Elab2ArcTables && window.Elab2ArcTables.renderLinkedItemsHtml)
                  ? window.Elab2ArcTables.renderLinkedItemsHtml(data.items_links, { type: 'Resource', instanceUrl: instance })
                  : '';
            }

            const relatedExps = document.getElementById('relatedExps');
            if (relatedExps && data.experiments_links) {
                relatedExps.innerHTML = (window.Elab2ArcTables && window.Elab2ArcTables.renderLinkedItemsHtml)
                  ? window.Elab2ArcTables.renderLinkedItemsHtml(data.experiments_links, { type: 'Experiment', instanceUrl: instance })
                  : '';
            }

            if (window.Elab2ArcSelection && window.Elab2ArcSelection.defaultStore) {
                window.Elab2ArcSelection.defaultStore.syncDom({ writeTextareas: false });
            }

            const expContentEl = document.getElementById('expContent');
            if (expContentEl) {
                expContentEl.innerHTML = sanitizeProtocolHtml(protocol);
            }

        } catch (error) {
            console.error('Error loading experiment:', error);
            const expContentEl = document.getElementById('expContent');
            if (expContentEl) {
                expContentEl.innerHTML = '<p>Error loading content</p>';
            }
        }
    }


    const loading = new bootstrap.Modal(document.getElementById('loadingModal'), {
      keyboard: true, show: false
    });

    const fileExplorer = new bootstrap.Modal(document.getElementById('folderModal'), {
      keyboard: true, show: false
    });

    addEventListener("load", async (event) => {

      //showError("sorry there is currently a connection problem between this tool and DataHUB, please try again later.")
      const tooltipTriggerList = document.querySelectorAll('[data-bs-toggle="tooltip"]');
      const tooltipList = [...tooltipTriggerList].map(tooltipTriggerEl => new bootstrap.Tooltip(tooltipTriggerEl));
      // A token of an older version is still in a cookie: move it into the token
      // store and delete the cookie before softRoute() reads the tokens.
      migrateTokensFromCookies();
      await softRoute();

      // Sync button text with the instance value set by softRoute (from URL param or localStorage fallback)
      const instanceBtn = document.getElementById("elabURLInput1");
      if (instanceBtn) {
        let instance = instanceBtn.value || window.localStorage.getItem("instance");
        if (!instance || instance === 'null' || instance === 'undefined') {
          // Default to DataPLANT if nothing is stored
          setelabURL('https://elab.dataplan.top/api/v2/');
        } else {
          instanceBtn.value = instance;
          instanceBtn.textContent = 'instance: ' + instance;
        }
      }

      // Sync the ARC skeleton self-heal checkbox to its persisted (or default) state
      if (window.ArcSkeletonService) {
        ArcSkeletonService.syncSelfHealCheckbox();
      }

      // Load saved DataHub settings
      const savedDatahubURL = localStorage.getItem('datahubURL');
      const savedDatahubAPISuffix = localStorage.getItem('datahubAPISuffix');
      const savedDatahubSSOURL = localStorage.getItem('datahubSSOURL');

      if (savedDatahubURL || savedDatahubAPISuffix || savedDatahubSSOURL) {
        document.getElementById('customDatahubCheck').checked = true;
        document.getElementById('customDatahubSettings').style.display = 'block';

        if (savedDatahubURL) {
          document.getElementById('datahubURLInput').value = savedDatahubURL;
        }
        if (savedDatahubAPISuffix) {
          document.getElementById('datahubAPISuffixInput').value = savedDatahubAPISuffix;
        }
        if (savedDatahubSSOURL) {
          document.getElementById('datahubSSOInput').value = savedDatahubSSOURL;
        }
        const savedGitProxyURL = localStorage.getItem('gitProxyURL');
        if (savedGitProxyURL) {
          document.getElementById('gitProxyInput').value = savedGitProxyURL;
        }
      }

      document.getElementById("elabSearch").addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
          document.getElementById("elabSearchBtn").click()
        }
      });
      document.getElementById("arcSearch").addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
          document.getElementById("arcSearchBtn").click()
        }
      });

      const elabConn = checkElabFTWConnection();
      const gitlabConn = checkGitLabConnection();

      // If a prepared conversion was requested via URL, wait for content to load then execute
      if (window._pendingAutoConvert) {
        try {
          await Promise.all([elabConn, gitlabConn]);
          await executePreparedConversion(window._pendingAutoConvert);
        } catch (error) {
          console.error('[AutoConvert] Error during prepared conversion:', error);
          showErrorToast('Failed to prepare conversion: ' + error.message);
        }
        delete window._pendingAutoConvert;
      }

      // If a DMP audit or DMP sync action was requested via deep-link URL (?action=dmpAudit|syncDmp)
      if (window._pendingDmpAction) {
        const dmpAct = window._pendingDmpAction;
        delete window._pendingDmpAction;
        try {
          if (dmpAct.arcURL) {
            const safeArcUrl = typeof resolveLinkArcURL === 'function' ? await resolveLinkArcURL(dmpAct.arcURL) : dmpAct.arcURL;
            if (safeArcUrl) {
              const arcName = (safeArcUrl.split('/').pop() || '').replace(/\.git$/i, '');
              const glEl = document.getElementById('gitlabInfo');
              const arcEl = document.getElementById('arcInfo');
              const tpEl = document.getElementById('targetPath');
              if (glEl) glEl.textContent = safeArcUrl;
              if (arcEl && arcName) arcEl.textContent = dmpAct.targetPath || `${arcName}/assays`;
              if (tpEl && (dmpAct.targetPath || arcName)) tpEl.value = dmpAct.targetPath || `${arcName}/assays`;
            }
          }
          if (dmpAct.templateId && document.getElementById('dmpTemplateSelect')) {
            document.getElementById('dmpTemplateSelect').value = dmpAct.templateId;
          }
          if (dmpAct.auditMode && document.getElementById('dmpAuditModeSelect')) {
            document.getElementById('dmpAuditModeSelect').value = dmpAct.auditMode;
          }
          window.openDmpAuditModal({ autoRun: false });
          const body = document.getElementById('dmpAuditBody');
          if (window._pendingLaunchDmp && body) {
            body.prepend(dmpEl('div', 'alert alert-info py-1 px-2 small mb-2',
              '📥 Loaded DataPLAN DMP draft from launch URL (#dmp fragment — never sent to web server).'));
          }
          if (dmpAct.action === 'dmpAudit') {
            await window.runDmpFairAudit();
          } else if (dmpAct.action === 'syncDmp') {
            await window.syncDmpIntoArc();
          }
        } catch (error) {
          console.error('[DMP Launch] Error handling URL DMP action:', error);
        }
      }

    }
    );
    function showPassword(ele) {

      const id = ele.dataset.showId;

      const passwordInput = document.getElementById(id);
      const eyeIcon = this;

      if (passwordInput.type === 'password') {
        passwordInput.type = 'text';
        eyeIcon.textContent = '👁️'; // Show open eye
      } else {
        passwordInput.type = 'password';
        eyeIcon.textContent = '👁️'; // Still show open eye (you can change to a slashed eye using another Unicode)
      }
    }



    function normalizePathSeparators(str) {
      // Simple normalize: replace backslashes and remove duplicate slashes
      let normalizedPath = str.replace(/\\/g, '/');
      // Remove duplicate slashes (but keep leading double slash for UNC paths)
      normalizedPath = normalizedPath.replace(/([^/])\/+/g, '$1/');
      return normalizedPath;
    }

    function memfsPathDirname(filePath) {
      if (typeof filePath !== 'string') filePath = String(filePath);
      if (filePath === '') return '.';

      // Remove trailing slashes (except if path is all slashes)
      let len = filePath.length;
      while (len > 0 && filePath[len - 1] === '/') len--;
      if (len === 0) return '/'; // Handle root path

      const normalized = filePath.slice(0, len);
      const lastSlashIndex = normalized.lastIndexOf('/');

      if (lastSlashIndex === -1) {
        // No directory separators found
        return (normalized === '.' || normalized === '..') ? normalized : '.';
      }

      // Slice to last slash and remove trailing slashes from the result
      let result = normalized.slice(0, lastSlashIndex);
      len = result.length;
      while (len > 0 && result[len - 1] === '/') len--;

      return len === 0 ? '/' : result.slice(0, len);
    }
    function memfsPathJoin(...segments) {
      // Filter out empty/null segments, strip leading slashes, and join with '/'
      const joined = segments
        .filter(s => s != null && s !== '')
        .map(s => s.startsWith('/') ? s.substring(1) : s) // Strip leading slashes
        .join('/');

      // Split into components and normalize
      const stack = [];
      joined.split('/').forEach(segment => {
        if (segment === '.' || segment === '') return; // Skip no-ops
        if (segment === '..') {
          // Handle parent directory (if not at root)
          if (stack.length > 0 && stack[stack.length - 1] !== '') stack.pop();
        } else {
          stack.push(segment);
        }
      });

      // Rebuild path and remove trailing slash (except for root)
      let normalized = stack.join('/');
      if (normalized.endsWith('/') && normalized !== '') {
        normalized = normalized.slice(0, -1);
      }

      // For memfs, never use absolute paths (starting with /)
      // memfs paths are always relative to the memfs volume root
      return normalized || '.';
    }

    // Expose path utilities globally for use by other modules
    window.normalizePathSeparators = normalizePathSeparators;
    window.memfsPathDirname = memfsPathDirname;
    window.memfsPathJoin = memfsPathJoin;

    async function arcWrite(arcPath, arc) {
      let contracts = arc.GetWriteContracts()
      for (const contract of contracts) {
        // from Contracts.js docs
        await fulfillWriteContract(arcPath, contract)
      };
    }




    async function fulfillWriteContract(basePath, contract) {
      function ensureDirectory(filePath) {
        let dirPath = memfsPathDirname(filePath)
        if (!fs.existsSync(dirPath)) {
          fs.mkdirSync(dirPath, { recursive: true });
        }
      }

      const p = memfsPathJoin(basePath, contract.Path)
      if (contract.Operation === "CREATE") {
        if (contract.DTO == undefined) {
          ensureDirectory(p)
          fs.writeFileSync(p, "")
        } else if (contract.DTOType == "ISA_Assay" || contract.DTOType == "ISA_Study" || contract.DTOType == "ISA_Investigation") {
          ensureDirectory(p)
          await Xlsx.toFile(p, contract.DTO)
        } else if (contract.DTOType == "PlainText") {
          ensureDirectory(p)
          fs.writeFileSync(p, contract.DTO)
        } else {
          console.log("Warning: The given contract is not a correct ARC write contract: ", contract)
        }
      }
    }

    // Read

    async function fulfillReadContract(basePath, contract) {
      async function fulfill() {
        const normalizedPath = normalizePathSeparators(memfsPathJoin(basePath, contract.Path))
        switch (contract.DTOType) {
          case "ISA_Assay":
          case "ISA_Study":
          case "ISA_Investigation":
            let fswb = await Xlsx.fromXlsxFile(normalizedPath)
            return fswb
            break;
          case "PlainText":
            let content = fs.load(normalizedPath)
            return content
            break;
          default:
            console.log(`Handling of ${contract.DTOType} in a READ contract is not yet implemented`)
        }
      }
      if (contract.Operation == "READ") {
        return await fulfill()
      } else {
        console.error(`Error (fulfillReadContract): "${contract}" is not a READ contract`)
      }
    }



    function getAllFilePaths(basePath) {
      const filesList = []
      const visitedDirs = new Set(); // Track visited directories to prevent infinite loops

      // Simple path relative function
      function getRelativePath(from, to) {
        // Normalize paths
        const fromParts = from.replace(/\\/g, '/').split('/').filter(p => p);
        const toParts = to.replace(/\\/g, '/').split('/').filter(p => p);

        // Find common prefix
        let i = 0;
        while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) {
          i++;
        }

        // Build relative path
        const upLevels = fromParts.length - i;
        const remaining = toParts.slice(i);

        const relativeParts = [];
        for (let j = 0; j < upLevels; j++) {
          relativeParts.push('..');
        }
        relativeParts.push(...remaining);

        return relativeParts.join('/') || '.';
      }

      function loop(dir) {
        // Normalize dir for tracking (simple resolve)
        const normalizedDir = dir.replace(/\\/g, '/').replace(/\/+/g, '/');

        // Skip if already visited (prevents circular symlinks)
        if (visitedDirs.has(normalizedDir)) {
          return;
        }
        visitedDirs.add(normalizedDir);

        // Skip .git directory to avoid issues with git internals
        if (normalizedDir.endsWith('/.git') || normalizedDir === '.git' || /\/\.git(\/|$)/.test(normalizedDir)) {
          return;
        }

        let files;
        try {
          files = fs.readdirSync(dir);
        } catch (e) {
          console.warn('Cannot read directory:', dir, e.message);
          return;
        }

        for (const file of files) {
          // Skip .git directory
          if (file === '.git') continue;

          const filePath = memfsPathJoin(dir, file);

          let stat;
          try {
            stat = fs.statSync(filePath);
          } catch (e) {
            console.warn('Cannot stat file:', filePath, e.message);
            continue;
          }

          if (stat.isDirectory()) {
            // If it's a directory, recursively call the function on that directory
            loop(filePath);
          } else {
            // If it's a file, calculate the relative path and add it to the list
            const relativePath = getRelativePath(basePath, filePath);
            const normalizedPath = normalizePathSeparators(relativePath)
            filesList.push(normalizedPath);
          }
        }
      }
      loop(basePath)
      return filesList;
    }




    // put it all together
    async function read(basePath) {
      let allFilePaths = getAllFilePaths(basePath)
      // Initiates an ARC from FileSystem but no ISA info.
      let arc = arctrl.ARC.fromFilePaths(allFilePaths)
      // Read contracts will tell us what we need to read from disc.
      let readContracts = arc.GetReadContracts()
      console.log(readContracts)

      // Filter out contracts for missing ISA files to avoid ENOENT crashes during export
      let validContracts = readContracts.filter(contract => {
        const normalizedPath = normalizePathSeparators(memfsPathJoin(basePath, contract.Path))
        if (!fs.existsSync(normalizedPath)) {
          console.warn(`[ISA-JSON] Skipping missing ${contract.DTOType} file: ${contract.Path}`)
          return false
        }
        return true
      })

      let fcontracts = await Promise.all(
        validContracts.map(async (contract) => {
          let content = await fulfillReadContract(basePath, contract)
          contract.DTO = content
          return (contract)
        })
      )
      arc.SetISAFromContracts(fcontracts);
      console.log(fcontracts);
      return arc
    }

    // execution

    // execution
    window.ARC2JSON = async function (ARCName, JSONname) {
      await read(ARCName).then(
        arc => {
          try {
            fs.writeFileSync(JSONname, arctrl.JsonController.Investigation.toISAJsonString(arc.ISA, void 0, true))
            // file written successfully
          } catch (err) {
            console.error(err);
          }
        }
      )
    }

    /**
     * Fallback ISA-JSON serialization when arc.ISA serialization fails.
     *
     * Reads isa.investigation.xlsx + each assay xlsx directly, bypassing
     * SetISAFromContracts which can leave arc.ISA.Studies in a broken state
     * (Fable F# immutable structures cannot be repaired via splice/assignment).
     *
     * All standalone assays (assays/ with no parent study) are grouped under one
     * top-level study whose identifier matches the ARC name, satisfying the ISA
     * requirement that assays must be nested inside a study.
     *
     * @param {string} arcName - ARC root directory name in memfs
     * @returns {string} ISA-JSON string
     */
    async function buildIsaJsonDirectly(arcName) {
      console.warn('[ISA-JSON] Falling back to direct xlsx read for', arcName);

      // Read investigation xlsx fresh (no SetISAFromContracts involved)
      const invWb = await Xlsx.fromXlsxFile(arcName + '/isa.investigation.xlsx');
      const isa = await arctrl.XlsxController.Investigation.fromFsWorkbook(invWb);

      // Create one overall wrapper study to hold standalone assays
      const overallStudy = arctrl.ArcStudy.init(arcName);

      const assaysBase = './' + arcName + '/assays';
      const registeredAssayNames = [];
      if (fs.existsSync(assaysBase)) {
        const assayDirs = fs.readdirSync(assaysBase);
        for (const assayName of assayDirs) {
          const assayIsaPath = arcName + '/assays/' + assayName + '/isa.assay.xlsx';
          if (fs.existsSync('./' + assayIsaPath)) {
            try {
              const wb = await Xlsx.fromXlsxFile(assayIsaPath);
              const assay = arctrl.XlsxController.Assay.fromFsWorkbook(wb);
              // Add assay to the investigation (AddAssay is on ArcInvestigation, not ArcStudy)
              isa.AddAssay(assay);
              registeredAssayNames.push(assayName);
            } catch (ae) {
              console.warn('[ISA-JSON] Could not add assay', assayName + ':', ae.message);
            }
          }
        }
      }

      // Register the wrapper study in the investigation (guard duplicate study identifier)
      const existingStudyIds = new Set(Array.from(isa.Studies || []).map(s => s && s.Identifier).filter(Boolean));
      if (!existingStudyIds.has(arcName)) {
        isa.AddStudy(overallStudy);
      }

      // Formally register each assay under the wrapper study in the investigation
      for (const assayName of registeredAssayNames) {
        try {
          isa.RegisterAssay(arcName, assayName);
          console.log('[ISA-JSON] Registered assay to study:', assayName, '→', arcName);
        } catch (re) {
          console.warn('[ISA-JSON] RegisterAssay failed for', assayName + ':', re.message);
        }
      }

      return arctrl.JsonController.Investigation.toISAJsonString(isa, void 0, true);
    }

    /**
     * Export ARC as ISA-JSON and trigger browser download
     * @param {string} arcName - ARC directory name
     */
    window.downloadIsaJson = async function(arcName) {
      try {
        // Always use direct xlsx read — it properly groups assays under an overarching study
        // (arc.ISA via SetISAFromContracts has no study/assay linkages since registration is skipped during conversion)
        const jsonString = await buildIsaJsonDirectly(arcName);

        // Trigger browser download using data URI pattern
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(jsonString);
        const dl = document.createElement('a');
        dl.setAttribute("href", dataStr);
        dl.setAttribute("download", arcName.replace(/\/$/, '') + "_isa.json");
        document.body.appendChild(dl);
        dl.click();
        dl.remove();

        console.log('[ISA-JSON] Export complete:', arcName);
      } catch (error) {
        console.error('[ISA-JSON] Export failed:', error);
        throw error;
      }
    };

    /**
     * Handle Export ISA-JSON button click
     * Validates ARC selection, clones if needed, and triggers download
     */
    window.handleExportIsaJson = async function() {
      // Validation: Check if targetPath (ARC selection) is filled
      const targetPathInput = document.getElementById("targetPath");
      if (!targetPathInput || !targetPathInput.value || targetPathInput.value.trim() === '') {
        showWarningToast("Please select an ARC first!<br><br>Go to the ARC tab and select your target ARC from the list.");
        return;
      }

      // Get ARC information from arcInfo element
      const arcInfo = document.getElementById("arcInfo").textContent;
      let gitRoot;

      if (arcInfo && !arcInfo.includes("Please select")) {
        const pathParts = arcInfo.split('/').filter(p => p);
        gitRoot = pathParts.length > 0 ? pathParts[0] : null;
      }

      if (!gitRoot) {
        showWarningToast("Could not determine ARC path. Please reselect your ARC.");
        return;
      }

      // Get GitLab URL for cloning if needed
      const gitlabURL = document.getElementById("gitlabInfo").textContent;

      try {
        // Check if ARC exists locally, if not clone it first
        if (!fs.existsSync(`./${gitRoot}`)) {
          console.log('[ISA-JSON] ARC not found locally, cloning...');
          showConversionNotification(`Cloning ARC: ${gitRoot}...`);

          if (!gitlabURL || gitlabURL.includes("Please select")) {
            showWarningToast("ARC not found locally and no ARC URL available. Please select the ARC again.");
            return;
          }

          // Clear filesystem and clone
          deleteAll();
          await cloneARC(gitlabURL, gitRoot);
          refreshTree("./" + gitRoot);
          console.log('[ISA-JSON] ARC cloned successfully');
        }

        showConversionNotification('Exporting ISA-JSON...');
        if (window.Elab2ArcEnrich) {
          // Enrich ISA-JSON with ontology annotations and structural fixes
          const arc = await read(gitRoot);
          let jsonString;
          try {
            jsonString = arctrl.JsonController.Investigation.toISAJsonString(arc.ISA, void 0, true);
          } catch (serErr) {
            console.warn('[ISA-JSON] arc.ISA serialization failed:', serErr.message);
            jsonString = await buildIsaJsonDirectly(gitRoot);
          }
          const enriched = window.Elab2ArcEnrich.enrichIsaJson(JSON.parse(jsonString));
          const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(enriched, null, 2));
          const dl = document.createElement('a');
          dl.setAttribute("href", dataStr);
          dl.setAttribute("download", gitRoot.replace(/\/$/, '') + "_isa.json");
          document.body.appendChild(dl);
          dl.click();
          dl.remove();
        } else {
          await window.downloadIsaJson(gitRoot);
        }
        showSuccessToast('ISA-JSON exported successfully!');
      } catch (error) {
        console.error('Export failed:', error);
        showErrorToast('Failed to export ISA-JSON: ' + error.message);
      }
    };

    window.addInvestigationPerformers = async function (arcDir, firstname, familyName) {

      const inv1 = await Xlsx.fromXlsxFile(arcDir + "/isa.investigation.xlsx");
      let isa_inv = await arctrl.XlsxController.Investigation.fromFsWorkbook(inv1);

      const roles = new arctrl.OntologyAnnotation("researcher", "SCORO", "http://purl.org/spar/scoro/researcher");
      const comment = "generated by elab2arc"
      let comments_p = arctrl.Comment.create("generation log", comment);
      const newContact = Elab2ArcISA.createPerson({ firstName: firstname, lastName: familyName });


      // for (const ee of isa_inv.Contacts){
      //     if (ee.toString() != ccc.toString()){
      //         console.log("no same person");
      //     }else{ 
      //         console.log("same person");
      //         break;
      //     };
      // }
      isa_inv.Contacts = [newContact];
      let spreadsheet = arctrl.XlsxController.Investigation.toFsWorkbook(isa_inv);
      const outPath = arcDir + "/isa.investigation.xlsx";

      console.log(spreadsheet);

      await Xlsx.toFile(outPath, spreadsheet);
    }




    window.fullAssay2 = async function (assayName, tableName = "newtable", firstName = void 0, familyName = void 0, email = void 0, affiliation = void 0, comment = "generated by elab2arc", dir, datahubURL) {
      try {
        // -------- 1. Create and manipulate object in datamodel ----------
        const growth = arctrl.ArcTable.init(tableName);
        // Add input column with one value to table
        growth.AddColumn(arctrl.CompositeHeader.input(arctrl.IOType.source()), [arctrl.CompositeCell.createFreeText("Input1")]);

        // Add characteristic column with one value
        const oa_species = new arctrl.OntologyAnnotation("species", "GO", "GO:0123456");
        const oa_chlamy = new arctrl.OntologyAnnotation("Chlamy", "NCBI", "NCBI:0123456");
        //growth.AddColumn(arctrl.CompositeHeader.characteristic(oa_species), [arctrl.CompositeCell.createTerm(oa_chlamy)]);


        // Create assay
        //const mtype = new arctrl.OntologyAnnotation("measurement type", "1", "2");
        //const mtech = new arctrl.OntologyAnnotation("technology type", "1", "2");
        //const mplat = new arctrl.OntologyAnnotation("technology platform", "1", "2");
        const roles = new arctrl.OntologyAnnotation("researcher", "SCORO", "http://purl.org/spar/scoro/researcher");

        let comments_p = arctrl.Comment.create("generation log", comment);
        const person = Elab2ArcISA.createPerson({ firstName, lastName: familyName, email, affiliation, roles: [roles], comments: [comments_p] });
        let comments_m = arctrl.Comment.create("name", "value");
        let comments_datahub_url = arctrl.Comment.create("datahub_url", "arctest");

        // Create annotation table
        if (fs.existsSync(dir + "/assays/" + assayName + "/isa.assay.xlsx")) {
          try {
            console.log("isa.assay.xlsx file exist");
            assay = await Xlsx.fromXlsxFile(dir + "/assays/" + assayName + "/isa.assay.xlsx");
            isa_assay = await arctrl.XlsxController.Assay.fromFsWorkbook(assay);
            isa_assay.Performers = [person];
            isa_assay.Comment = [comments_datahub_url];
            let spreadsheet = arctrl.XlsxController.Assay.toFsWorkbook(isa_assay);
            const outPath = dir + "/assays/" + assayName + "/isa.assay.xlsx";

            console.log(spreadsheet);

            await Xlsx.toFile(outPath, spreadsheet);
          } catch (error) {
            console.log(error);

          }
        } else {
          //growth.AddColumn(arctrl.CompositeHeader.characteristic(oa_species), [arctrl.CompositeCell.createTerm(oa_chlamy )]);

          const myAssay = arctrl.ArcAssay.create(assayName, void 0, void 0, void 0, [growth], void 0, [person], [comments_datahub_url]);
          // -------- 2. Transform object to generic spreadsheet ----------
          let spreadsheet = arctrl.XlsxController.Assay.toFsWorkbook(myAssay);
          // -------- 3. Write spreadsheet to xlsx file (or bytes) ----------
          const outPath = dir + "/assays/" + assayName + "/isa.assay.xlsx";

          console.log(spreadsheet);

          await Xlsx.toFile(outPath, spreadsheet);
        }
      } catch (err) {
        console.error(err);
      }
    }


    function showError(text) {
      showErrorToast(text);
      updateInfo(text, "0")

    }

    function extractCookie(name) {
      const cookie = document.cookie || '';
      const values = cookie.split("; ");
      let value = "";
      values.forEach(e => {
        const separator = e.indexOf("=");
        if (separator > 0 && e.slice(0, separator) === name) { value = e.slice(separator + 1); }
      });
      return value;
    }

    /**
     * Deletes a cookie, whatever path and flags it was set with.
     * The token cookies of the older versions had no path attribute (the default
     * path of the page) and were marked Secure: both variants have to be deleted.
     * @param {string} name - the name of the cookie
     */
    function deleteCookie(name) {
      const paths = ['', '/'];
      for (const path of paths) {
        for (const secure of ['', ' Secure']) {
          const pathAttribute = path ? `; path=${path}` : '';
          document.cookie = `${name}=; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=lax${secure}${pathAttribute}`;
        }
      }
    }

    /**
     * Moves the tokens of the older versions out of the cookies and into the token
     * store, and deletes the cookies: a cookie is sent to the app's own web host
     * with every request, a localStorage entry is not.
     * A token that is already in the store wins: it is the one the user saved last.
     */
    function migrateTokensFromCookies() {
      for (const name of ['elabtoken', 'datahubtoken']) {
        const cookieValue = extractCookie(name);
        if (cookieValue && !TokenStore.get(name)) {
          let value = cookieValue;
          try {
            value = decodeURIComponent(cookieValue);
          } catch (error) {
            console.warn('[TokenStore] The token of the cookie is not encoded, using it as it is.');
          }
          TokenStore.set(name, value);
        }
        deleteCookie(name);
      }
    }

    /**
     * Standardized token getter functions
     * Centralizes token retrieval from the token store (the app's storage method)
     */

    /**
     * Get eLabFTW API token from the token store
     * @returns {string} eLabFTW token
     */
    function getElabToken() {
      return TokenStore.get('elabtoken');
    }

    /**
     * Get DataHub (GitLab) token from the token store
     * @returns {string} DataHub token
     */
    function getDatahubToken() {
      return TokenStore.get('datahubtoken');
    }

    async function softRoute() {
      // Parse browser-first BYO-agent launch directives (?action=dmpAudit|syncDmp,
      // localhost-only ?callback=...&nonce=..., and client-only #dmp=<base64url> fragment)
      if (window.Elab2ArcDmpBridge && typeof window.Elab2ArcDmpBridge.parseLaunchDirectives === 'function') {
        try {
          const dir = window.Elab2ArcDmpBridge.parseLaunchDirectives(window.location.href);
          if (dir.preloadedDmp) window._pendingLaunchDmp = dir.preloadedDmp;
          if (dir.callbackUrl) {
            window._pendingAgentCallback = { callbackUrl: dir.callbackUrl, nonce: dir.callbackNonce };
          }
          if (dir.action) {
            window._pendingDmpAction = {
              action: dir.action,
              templateId: dir.templateId,
              auditMode: dir.auditMode,
              arcURL: dir.arcURL,
              targetPath: dir.targetPath
            };
          }
          // Strip client-only #dmp=... and localhost callback/nonce from the visible address bar
          // without re-encoding raw query params like elabURL (which softRoute reads unencoded).
          if (dir.preloadedDmp || dir.callbackUrl) {
            const [beforeHash, rawHash] = window.location.href.split('#');
            const qIdx = beforeHash.indexOf('?');
            const basePart = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
            const rawQuery = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';
            const keptQuery = rawQuery
              ? rawQuery.split('&').filter(p => p && !/^(callback|callback_url|nonce|callback_nonce)=/.test(p)).join('&')
              : '';
            const nextHash = dir.cleanedHash || (rawHash ? `#${rawHash}` : '');
            const pathname = new URL(basePart).pathname;
            history.replaceState(history.state, '', pathname + (keptQuery ? `?${keptQuery}` : '') + nextHash);
          }
        } catch (dirErr) {
          console.warn('[DMP Launch] Failed to parse launch directives:', dirErr);
        }
      }

      const urlRoute = window.location.href.split("#");
      const url1 = urlRoute[0].split("?")[1];

      try {
        if (url1) {
          // Note: url1 contains tokens in URL parameters, sanitize before logging
          console.log("[Submission] Processing URL parameters (credentials masked)");
          const submitData = url1.split("&");
          let submitJSON = {};
          submitData.forEach(e => { submitJSON[e.split("=")[0]] = e.split("=")[1] }
          );

          // Let a one-click link configure a custom DataHub/GitLab/GitHub host too, not just
          // eLabFTW/token params - reuses the same validating setters the Token tab's manual
          // "custom instance" panel calls, so the values persist to localStorage exactly like
          // hand-entering them would. Runs before the "Load saved DataHub settings" UI-sync
          // block further down, so the Token tab visibly reflects a link-supplied host too.
          //
          // A link-supplied host is persisted and used for every later request, so the
          // DataHUB token would be sent there from now on: it is only taken when it is a
          // safe URL and the user confirms it in a dialog. The prepared conversion waits
          // for that decision (softRoute is async and awaited before the conversion).
          const linkDatahubURL = submitJSON.datahubURL ? decodeURIComponent(submitJSON.datahubURL) : '';
          const linkDatahubAPISuffix = submitJSON.datahubAPISuffix ? decodeURIComponent(submitJSON.datahubAPISuffix) : '';
          const linkDatahubSSOURL = submitJSON.datahubSSOURL ? decodeURIComponent(submitJSON.datahubSSOURL) : '';

          const linkHosts = evaluateLinkDatahubHosts({
            linkHost: linkDatahubURL,
            linkSso: linkDatahubSSOURL,
            savedHost: localStorage.getItem('datahubURL'),
            savedSso: localStorage.getItem('datahubSSOURL')
          });
          if (linkDatahubURL && !linkHosts.gitHost) {
            console.warn('[DataHub] Ignoring the unsafe Git host of the link:', linkDatahubURL);
          }
          if (linkDatahubSSOURL && !linkHosts.ssoHost) {
            console.warn('[DataHub] Ignoring the unsafe SSO URL of the link:', linkDatahubSSOURL);
          }

          let useLinkHosts = true;
          if (linkHosts.needsConfirmation) {
            const currentHost = normalizeDatahubBaseURL(localStorage.getItem('datahubURL') || DEFAULT_DATAHUB_URL);
            const currentSso = localStorage.getItem('datahubSSOURL') || DEFAULT_DATAHUB_SSO_URL;
            useLinkHosts = await confirmDatahubHostUsage(
              getShortHostLabel(linkHosts.gitHost || currentHost),
              getShortHostLabel(linkHosts.ssoHost || currentSso)
            );
            if (!useLinkHosts) {
              showWarningToast('The Git host of this link was not used; your saved host is unchanged.');
            }
          }
          if (useLinkHosts) {
            if (linkHosts.gitHost) setDatahubBaseURL(linkHosts.gitHost);
            if (linkDatahubAPISuffix) setDatahubAPISuffix(linkDatahubAPISuffix);
            if (linkHosts.ssoHost) setDatahubSSOURL(linkHosts.ssoHost);
          }

          const decodedElabURL = submitJSON.elabURL && /^https?%3A/i.test(submitJSON.elabURL)
            ? decodeURIComponent(submitJSON.elabURL)
            : submitJSON.elabURL;
          await getParameters(submitJSON.elabid, submitJSON.elabResourceid, submitJSON.elabtoken, submitJSON.datahubtoken, decodedElabURL);

          // The tokens are in the token store now: take them out of the address bar, so they
          // do not stay in the browser history or travel on in later requests or links.
          if (submitJSON.elabtoken || submitJSON.datahubtoken) {
            const remaining = url1.split("&").filter(p => !/^(elabtoken|datahubtoken)=/.test(p)).join("&");
            history.replaceState(history.state, '', window.location.pathname + (remaining ? `?${remaining}` : '') + window.location.hash);
          }
          //updateAll(submitJSON.elabid, submitJSON.elabtoken, submitJSON.datahubtoken, submitJSON.elabURL )

          // Store prepared conversion config if requested
          if (submitJSON.confirmConvert || submitJSON.autoConvert) {
            window._pendingAutoConvert = {
              elabid: submitJSON.elabid,
              elabResourceid: submitJSON.elabResourceid,
              targetPath: submitJSON.targetPath ? decodeURIComponent(submitJSON.targetPath) : undefined,
              arcURL: submitJSON.arcURL ? decodeURIComponent(submitJSON.arcURL) : undefined,
              llmDatamap: submitJSON.llmDatamap,
              llmMode: submitJSON.llmMode,
              incrementalSync: submitJSON.incrementalSync,
              autoConvert: !!submitJSON.autoConvert
            };
            console.log('[AutoConvert] Prepared conversion config stored:', {
              ...window._pendingAutoConvert,
              arcURL: window._pendingAutoConvert.arcURL ? '(set)' : '(not set)'
            });
          }

        } else {
          console.log("[Submission] No URL parameters found. If url is undefined, switch tab to token tab");
          showTab("tokenTab");
        }
      } catch (error) {
        showError("submission URL is wrong, error is " + error + ". Please check your URL or remove everything after /elab2arc/")
      }


      const navState = typeof window.parseUrlNavState === 'function'
        ? window.parseUrlNavState(window.location.href)
        : null;
      if (navState && navState.tabId) {
        showTab(navState.tabId);
        if (navState.tabId === 'sideBySideTab' && typeof window.applySideBySideUrlState === 'function') {
          window.applySideBySideUrlState(navState, { fromPopState: true });
        }
      } else {
        const para = (urlRoute.slice(-1)[0] || '').split('&')[0];
        switch (para) {
          case "home":
            showTab("homeTab");
            break;
          case "elabftw":
          case "elab2arc":
            showTab("elabftwTab");
            break;
          case "token":
            showTab("tokenTab");
            break;
          case "arc":
            showTab("arcTab");
            break;
          case "sidebyside":
          case "side-by-side":
            showTab("sideBySideTab");
            break;
          case "extension":
            showTab("extensionTab");
            break;
          default:
            showTab("homeTab");
            break;
        }
      }
    }

    /**
     * Decide whether the ARC URL of a one-click link may be used.
     *
     * The repository is cloned and pushed with the DataHUB token, so its host
     * decides where that token goes: only an https (or local test) URL is
     * considered at all, and a host other than the one the app is talking to
     * has to be confirmed by the user first. Nothing is stored: the repository
     * URL is a one-off, not a setting.
     * @param {string} arcURL - the arcURL of the link
     * @returns {Promise<string>} the URL to use, or '' when it may not be used
     */
    async function resolveLinkArcURL(arcURL) {
      if (!isSafeDatahubLinkUrl(arcURL)) {
        console.warn('[AutoConvert] Ignoring the unsafe ARC URL of the link:', arcURL);
        showWarningToast('The ARC URL of this link is not a valid https address and was not used.');
        return '';
      }

      const activeHost = getDatahubCloneHost(getDatahubURL());
      if (isSameDatahubHost(arcURL, getDatahubURL())) return arcURL;

      const repoHost = getHttpUrlHost(arcURL);
      const accepted = await confirmDatahubHostUsage(repoHost, activeHost,
        `This link wants to use the ARC on the Git host ${repoHost}. ` +
        'Your DataHUB token will be sent there. Use it?');
      if (!accepted) {
        console.warn('[AutoConvert] The ARC URL of the link was not confirmed:', arcURL);
        showWarningToast('The ARC URL of this link was not used; your saved host is unchanged.');
        return '';
      }
      return arcURL;
    }

    /**
     * Execute a prepared conversion from URL parameters.
     * Called after eLabFTW and DataHub content has loaded.
     * @param {Object} config - Configuration from window._pendingAutoConvert
     */
    async function executePreparedConversion(config) {
      console.log('[AutoConvert] Executing prepared conversion...');

      // 1. Set experiment/resource IDs
      if (config.elabid) {
        document.getElementById("elabExperimentid").value = config.elabid;
      }
      if (config.elabResourceid) {
        document.getElementById("elabResourceid").value = config.elabResourceid;
      }
      if (config.elabid || config.elabResourceid) {
        elabListSync();
        await elabCheckSync();
      }

      // 2. Set target path
      if (config.targetPath) {
        setTargetPath(config.targetPath);
      }

      // 3. Set ARC info
      // The ARC URL of a link is untrusted: the repository is cloned and pushed
      // with the DataHUB token, so it must not be able to send that token to
      // another host. A safe URL on the host the app is talking to is used as
      // before; anything else is refused, or asked for first.
      if (config.arcURL) {
        const arcURL = await resolveLinkArcURL(config.arcURL);
        if (!arcURL) {
          // The ARC of the link was refused or not confirmed: no conversion starts.
          return;
        }
        // URL parameters are untrusted: text, never markup (a crafted link must not inject HTML)
        document.getElementById("gitlabInfo").textContent = arcURL;
        notifyArcSelectionChanged(arcURL);
      }
      if (config.targetPath) {
        const pathParts = config.targetPath.split('/').filter(p => p);
        if (pathParts.length > 0) {
          document.getElementById("arcInfo").textContent = pathParts[0];
        }
      }
      // Fallback: try to discover arcURL from loaded project list
      if (!config.arcURL && config.targetPath) {
        const pathParts = config.targetPath.split('/').filter(p => p);
        const projectName = pathParts[0];
        // The ARC list carries its data in data-* attributes (the rows have no
        // inline handlers any more), so the URL is read from the DOM instead of
        // being scraped out of a JavaScript string.
        const projectEntries = document.querySelectorAll('#userProjectsTable [data-name]');
        for (const entry of projectEntries) {
          if (entry.dataset.name !== projectName) continue;
          const url = entry.dataset.url;
          if (url) {
            document.getElementById("gitlabInfo").textContent = url;
            break;
          }
        }
      }

      // 4. Set LLM datamap switch & optional agentic mode
      if (config.llmDatamap !== undefined) {
        const switchEl = document.getElementById('enableDatamapSwitch');
        if (switchEl) {
          switchEl.checked = config.llmDatamap === 'true' || config.llmDatamap === true;
          // Awaited: the cloud-LLM privacy consent must be decided before an auto-conversion
          // starts (declining switches the LLM step off), or protocol text could be sent first.
          await toggleTogetherAPIKeyField();
        }
      }
      if (config.llmMode !== undefined) {
        const agentSwitch = document.getElementById('enableAgenticModeSwitch');
        if (agentSwitch) {
          agentSwitch.checked = config.llmMode === 'agentic' || config.llmMode === 'auto';
        }
      }

      // 4b. "Only convert new or changed entries" switch (incremental sync)
      if (config.incrementalSync !== undefined) {
        const useIncremental = config.incrementalSync === 'true' || config.incrementalSync === true;
        const syncSwitch = document.getElementById('incrementalSyncSwitch');
        if (syncSwitch) syncSwitch.checked = useIncremental;
        const skipRadio = document.getElementById('skipUnchangedRadio');
        const reconvertRadio = document.getElementById('reconvertAllRadio');
        if (skipRadio) skipRadio.checked = useIncremental;
        if (reconvertRadio) reconvertRadio.checked = !useIncremental;
      }

      // 5. Trigger conversion
      if (config.autoConvert) {
        console.log('[AutoConvert] Starting conversion immediately...');
        await multiConvert();
      } else {
        console.log('[AutoConvert] Showing confirmation modal...');
        showConfirmConvertModal(config);
      }
    }

    /**
     * Show the prepared conversion confirmation modal.
     * @param {Object} config - Conversion configuration
     */
    function showConfirmConvertModal(config) {
      const instance = document.getElementById("elabURLInput1")?.value || "";
      const elabid = config.elabid || "(none)";
      const elabResourceid = config.elabResourceid || "(none)";
      const targetPath = config.targetPath || "(none)";
      const arcURL = document.getElementById("gitlabInfo")?.textContent || config.arcURL || "(none)";
      // From the switch, not the link: declining the privacy consent turns the LLM step off.
      const llmStatus = document.getElementById('enableDatamapSwitch')?.checked ? "Enabled" : "Disabled";

      const body = document.getElementById('confirmConvertBody');
      if (body) {
        body.innerHTML = `
          <table class="table table-borderless confirm-convert-table">
            <tr><td><strong>eLabFTW Instance:</strong></td><td>${escapeSyncHtml(instance)}</td></tr>
            <tr><td><strong>Experiment ID(s):</strong></td><td>${escapeSyncHtml(elabid)}</td></tr>
            <tr><td><strong>Resource ID(s):</strong></td><td>${escapeSyncHtml(elabResourceid)}</td></tr>
            <tr><td><strong>Target Path:</strong></td><td>${escapeSyncHtml(targetPath)}</td></tr>
            <tr><td><strong>ARC URL:</strong></td><td>${escapeSyncHtml(arcURL)}</td></tr>
            <tr><td><strong>LLM Annotation Table:</strong></td><td>${llmStatus}</td></tr>
          </table>
        `;
      }

      const modalEl = document.getElementById('confirmConvertModal');
      if (modalEl) {
        const modal = new bootstrap.Modal(modalEl, { backdrop: 'static', keyboard: true });
        modal.show();
      } else {
        console.error('[AutoConvert] confirmConvertModal not found in DOM');
      }
    }

    function multiElabSelect(sw) {
      if (sw.checked) {
        document.getElementById("multiElabBtn").classList.remove("d-none");


        document.querySelectorAll('input[name="multiElabCheckbox"]').forEach((e) => {
          e.classList.remove("d-none");
        });
      } else {
        document.getElementById("multiElabBtn").classList.add("d-none");

        document.querySelectorAll('input[name="multiElabCheckbox"]').forEach((e) => {
          e.classList.add("d-none");
        });
      }
    }


    function showTab(name) {
      document.querySelectorAll('div[name="tab"]').forEach((e) => {
        if (e.id == name) { e.classList.remove("d-none"); }
        else { e.classList.add("d-none") }
      });
      document.querySelectorAll('button[name="navBtn"]').forEach((e) => {
        if (e.id == name.replace("Tab", "Btn")) { e.setAttribute("style", "background-color:white; color:black; border-radius: 5px 5px 0px 0px;"); }
        else { e.setAttribute("style", "") }
      })
      if (typeof window.mountWorkbenchForTab === 'function') {
        window.mountWorkbenchForTab(name);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      const kbLink = document.getElementById("kblink");
      if (kbLink) {
        kbLink.href = kblinkJSON[name.replace("Tab", "")] || kblinkJSON.home;
      }
      // Close the mobile hamburger menu after navigating - no-op on desktop
      // (collapse stays permanently shown there) or if already collapsed.
      const navCollapseEl = document.getElementById('mainNavbarCollapse');
      if (navCollapseEl && navCollapseEl.classList.contains('show') && window.bootstrap) {
        bootstrap.Collapse.getOrCreateInstance(navCollapseEl).hide();
      }
    }

    function setTargetPath(path) {
      const targetPathInput = document.getElementById("targetPath");
      if (targetPathInput) {
        targetPathInput.value = path;

        // Visual feedback for path validity
        targetPathInput.classList.remove("is-valid", "is-invalid");
        if (path && path.includes('/')) {
          targetPathInput.classList.add("is-valid");
        }

        // Update display info
        console.log(`Target path set to: ${path}`);
      }
    }

    async function cloneARC(http_url_to_repo, name) {
      loading.show()
      try {

        const token = document.getElementById("datahubToken").value;
        await datahubClone(http_url_to_repo, name, token)
        refreshTree("./" + name);
        if (http_url_to_repo) {
          setViewArcBtnState(true, String(http_url_to_repo).replace(/\.git$/, ''));
        }
      } catch (error) {
        console.error(error);
        throw error;  // Re-throw so caller knows clone failed
      }
      loading.hide();
    }

    async function cloneARCWithLoading(http_url_to_repo, name) {
      // Find the clicked button (there might be multiple ARC clone buttons)
      const projectId = extractProjectIdFromUrl(http_url_to_repo);
      const btn = document.getElementById(`clone-arc-btn-${projectId}`) ||
                  document.querySelector('.clone-arc-btn');

      if (!btn) {
        console.error('Clone button not found');
        return;
      }

      const btnContent = btn.querySelector('.btn-content');
      const btnLoading = btn.querySelector('.btn-loading');

      // Check if ARC already exists locally in memfs
      const alreadyCloned = fs && fs.existsSync('./' + name);

      try {
        // Show button loading state
        btnContent.classList.add('d-none');
        btnLoading.classList.remove('d-none');
        btn.disabled = true;

        if (alreadyCloned) {
          // Skip clone — ARC already in memfs
          console.log('[Clone] ARC already present locally, skipping clone:', name);
          btnLoading.innerHTML = `<span>✅ Using local ARC</span>`;
        } else {
          // Perform the actual clone operation
          await cloneARC(http_url_to_repo, name);
        }

        // Update UI info (gitlabInfo, arcInfo, targetPath)
        document.getElementById('gitlabInfo').textContent = http_url_to_repo;
        document.getElementById('arcInfo').textContent = name + '/';
        setTargetPath(name + '/');

        // Open file explorer after successful clone/reuse
        fileExplorer.show();

      } catch (error) {
        console.error('ARC clone failed:', error);

        // Show error state temporarily
        btnLoading.innerHTML = `<span style="color: #dc3545;">❌ Clone Failed</span>`;

        setTimeout(() => {
          btnLoading.innerHTML = `<div class="btn-spinner"></div>Cloning ARC...`;
        }, 3000);

      } finally {
        // Reset button state
        setTimeout(() => {
          btnLoading.innerHTML = `<div class="btn-spinner"></div>Cloning ARC...`;
          btnContent.classList.remove('d-none');
          btnLoading.classList.add('d-none');
          btn.disabled = false;
        }, 1000);
      }
    }

    /**
     * Force re-clone the currently selected ARC from GitLab.
     * Reads gitlabInfo + arcInfo from the DOM, calls cloneARC(), updates all UI fields.
     */
    async function recloneCurrentARC() {
      const url  = document.getElementById('gitlabInfo').textContent;
      const name = (document.getElementById('arcInfo').textContent || '').replace(/\/$/, '').trim();

      if (!url || url.includes('Please select') || !name) {
        showWarningToast('No ARC selected. Please select an ARC from the list first.');
        return;
      }

      const btn = document.getElementById('recloneArcBtn');
      const originalHTML = btn ? btn.innerHTML : '';
      if (btn) { btn.disabled = true; btn.innerHTML = '🔄 Cloning...'; }

      try {
        await cloneARC(url, name);
        document.getElementById('gitlabInfo').textContent = url;
        document.getElementById('arcInfo').textContent    = name + '/';
        setTargetPath(name + '/');
        fileExplorer.show();
        showSuccessToast('ARC re-cloned successfully!');
      } catch (error) {
        console.error('[reclone] Failed:', error);
        showErrorToast('Re-clone failed: ' + error.message);
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = originalHTML; }
      }
    }

    function extractProjectIdFromUrl(url) {
      // Extract project ID from GitLab URL for button identification
      // Example: https://gitlab.com/user/project -> project
      try {
        const parts = url.split('/');
        return parts[parts.length - 1] || 'unknown';
      } catch (error) {
        return 'unknown';
      }
    }

    /**
     * Format bytes to human-readable string (KB, MB, GB)
     * @param {number} bytes - Number of bytes
     * @returns {string} Formatted string (e.g., "2.4 MB")
     */
    function formatBytes(bytes) {
      if (bytes === 0) return '0 Bytes';
      const k = 1024;
      const sizes = ['Bytes', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
    }

    /**
     * Download the entire ARC repository as a ZIP file
     * @param {string} gitRoot - Root directory path of the git repository
     * @param {string} repoName - Repository name for the ZIP filename
     */
    async function downloadARCAsZip(gitRoot, repoName) {
      try {
        updateInfo("Preparing ZIP archive...", 5);
        showToast("Preparing ZIP archive...", "info", 3000);

        const zip = new JSZip();
        let fileCount = 0;
        let totalSize = 0;
        const filesToProcess = [];

        // Recursively collect all files (excluding .git directory)
        async function collectFiles(dir, maxDepth = 20, currentDepth = 0) {
          if (currentDepth >= maxDepth) return;

          try {
            const entries = await fs.promises.readdir(dir, { withFileTypes: true });
            for (const entry of entries) {
              const fullPath = `${dir}/${entry.name}`;

              // Skip .git directory and temporary files
              if (entry.name === '.git' || entry.name === '.DS_Store') {
                continue;
              }

              if (entry.isDirectory()) {
                await collectFiles(fullPath, maxDepth, currentDepth + 1);
              } else if (entry.isFile()) {
                // Get file stats for size tracking
                try {
                  const stats = await fs.promises.stat(fullPath);
                  totalSize += stats.size;
                  filesToProcess.push({ path: fullPath, size: stats.size });
                } catch (e) {
                  console.warn(`[downloadARCAsZip] Error stating file ${fullPath}:`, e.message);
                }
              }
            }
          } catch (e) {
            console.warn(`[downloadARCAsZip] Error reading ${dir}:`, e.message);
          }
        }

        await collectFiles(gitRoot);
        fileCount = filesToProcess.length;
        const totalSizeMB = (totalSize / 1024 / 1024).toFixed(2);

        console.log(`[downloadARCAsZip] Found ${fileCount} files (${totalSizeMB} MB)`);

        // Add files to ZIP with progress updates
        let processedFiles = 0;
        const progressUpdateInterval = 50; // Update progress every 50 files

        for (const file of filesToProcess) {
          try {
            // Read file content from memfs
            const content = fs.readFileSync(file.path);

            // Calculate relative path from gitRoot
            let relativePath = file.path.substring(gitRoot.length);
            if (relativePath.startsWith('/')) {
              relativePath = relativePath.substring(1);
            }

            // Add to ZIP
            zip.file(relativePath, content);

            processedFiles++;

            // Update progress periodically
            if (processedFiles % progressUpdateInterval === 0 || processedFiles === fileCount) {
              const progress = Math.min(90, 5 + (processedFiles / fileCount) * 80);
              const processedSizeMB = (filesToProcess.slice(0, processedFiles)
                .reduce((sum, f) => sum + f.size, 0) / 1024 / 1024).toFixed(2);
              updateInfo(`Adding files... (${processedFiles}/${fileCount}, ${processedSizeMB} MB / ${totalSizeMB} MB)`, progress);
            }

            // Small yield to keep UI responsive without throttled setTimeout in hidden tabs
            if (processedFiles % 100 === 0) {
              await (window.Elab2ArcBackgroundGuard ? window.Elab2ArcBackgroundGuard.yieldAsync() : Promise.resolve());
            }
          } catch (e) {
            console.warn(`[downloadARCAsZip] Error processing ${file.path}:`, e.message);
          }
        }

        // Generate ZIP blob
        updateInfo("Generating ZIP file...", 95);
        console.log("[downloadARCAsZip] Generating ZIP blob...");

        const zipBlob = await zip.generateAsync({
          type: "blob",
          compression: "DEFLATE",
          compressionOptions: { level: 6 }
        }, (metadata) => {
          if (metadata.percent) {
            const progress = 95 + (metadata.percent / 100) * 4;
            updateProgressBar(progress);
          }
        });

        // Create filename with timestamp
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
        const zipFilename = `${repoName.replace(/[\/\\]/g, '-')}-${timestamp}.zip`;

        // Trigger download
        updateInfo("Starting download...", 99);
        const url = URL.createObjectURL(zipBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = zipFilename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        updateInfo("Download started!", 100);
        showToast(`ZIP archive downloaded: ${zipFilename} (${formatBytes(totalSize)})`, 'success', 5000);
        updateProgressBar(100);

        console.log(`[downloadARCAsZip] Download complete: ${zipFilename}`);

      } catch (error) {
        console.error("[downloadARCAsZip] Error creating ZIP:", error);
        showToast(`Failed to create ZIP: ${error.message}`, 'error', 8000);
        updateInfo("ZIP creation failed", 0);
      }
    }

    /**
     * Extract repository name from GitLab URL
     * @param {string} url - Full repository URL
     * @returns {string} Repository name (e.g., "username/reponame")
     */
    function getRepoName(url) {
      try {
        // Remove protocol and git suffix
        const cleanUrl = url.replace(/^https?:\/\//, '').replace(/\.git$/, '');
        // Extract path components (e.g., git.nfdi4plants.org/username/reponame)
        const parts = cleanUrl.split('/');
        // Return the last two parts (username/reponame)
        if (parts.length >= 2) {
          return parts.slice(-2).join('/');
        }
        return cleanUrl;
      } catch (e) {
        return url;
      }
    }

    function updateLabel(phrase) {
      const el = document.getElementById("pbarLabel");
      if (el) el.innerHTML = phrase;
    }
    function updateProgressBar(progress) {
      const pbar = document.getElementById("pbarModal");
      if (!pbar) return;
      // Ensure progress is capped at 100
      const cappedProgress = Math.min(100, Math.max(0, progress));
      pbar.setAttribute("style", 'width:' + cappedProgress + '%;')
      pbar.setAttribute("aria-valuenow", cappedProgress)

      // Add visual feedback when complete
      if (cappedProgress >= 100) {
        pbar.classList.add('bg-success');
      } else {
        pbar.classList.remove('bg-success');
      }
    }
    function updateIndeterminateProgressBar(progress) {
      const pbar = document.getElementById("pbarModal");
      if (!pbar) return;
      pbar.setAttribute("style", 'width:' + progress + '%;')
      pbar.setAttribute("aria-valuenow", progress)
    }

    // ========== ISA File Generation Functions (Experimental) ==========

    /**
     * Analyze ARC directory structure to find studies and assays
     */
    // =============================================================================
    // ISA GENERATION - Now in separate module (js/modules/isa-generation.js)
    // Functions are accessed via Elab2ArcISA.* namespace
    // =============================================================================
    // Moved functions:
    // - analyzeArcStructure() → Elab2ArcISA.analyzeArcStructure()
    // - extractDatasetInfo() → Elab2ArcISA.extractDatasetInfo()
    // - extractProtocolInfo() → Elab2ArcISA.extractProtocolInfo()
    // - mergeContactsUnique() → Elab2ArcISA.mergeContactsUnique()
    // - generateIsaAssay() → Elab2ArcISA.generateIsaAssay()
    // - createSampleTable() → Elab2ArcISA.createSampleTable()
    // - createDefaultProcessTable() → Elab2ArcISA.createDefaultProcessTable()
    // - createProcessTable() → Elab2ArcISA.createProcessTable()
    // - generateIsaAssayElab2arcWithDatamap() → Elab2ArcISA.generateIsaAssayElab2arcWithDatamap()
    // - generateIsaStudy() → Elab2ArcISA.generateIsaStudy()
    // - generateIsaInvestigation() → Elab2ArcISA.generateIsaInvestigation()

    // =============================================================================
    // MANUAL GIT COMMIT & PUSH FUNCTION
    // Exposed to window for console access
    // =============================================================================
    window.manualGitCommitPush = async function(gitRoot, commitMessage = 'Manual commit via console') {
      try {
        // Validate gitRoot
        if (!gitRoot) {
          throw new Error('gitRoot parameter is required');
        }

        // Ensure gitRoot ends with /
        if (!gitRoot.endsWith('/')) {
          gitRoot = gitRoot + '/';
        }

        console.log(`[Manual Git] Starting manual commit & push for: ${gitRoot}`);
        console.log(`[Manual Git] Commit message: ${commitMessage}`);

        // Stage all changes including deletions
        const stagingResult = await gitAddAll(gitRoot);
        console.log(`[Manual Git] Staging complete:`, stagingResult);

        // Get user info from window.userId or use defaults
        let fullname = 'elab2arc User';
        let email = 'elab2arc@example.com';

        if (window.userId) {
          fullname = window.userId.name || fullname;
          email = window.userId.commit_email || email;
        }

        // Create commit
        const sha = await git.commit({
          fs,
          dir: gitRoot,
          author: {
            name: fullname,
            email: email,
          },
          message: commitMessage
        });

        console.log(`[Manual Git] Commit created: ${sha}`);

        // Get the datahub token from the token store (or from the legacy localStorage key)
        let datahubtoken = getDatahubToken() || window.localStorage.getItem('datahubtoken');
        if (!datahubtoken) {
          console.warn('[Manual Git] No datahub token found. Skipping push. Enter the DataHUB token in the Token tab to enable push.');
          return {
            success: true,
            committed: true,
            pushed: false,
            sha: sha,
            message: 'Committed locally but not pushed (no token)'
          };
        }

        // Push to remote
        console.log('[Manual Git] Pushing to remote...');
        const manualPushStrategy = getGitProxyStrategy();
        const manualProxy = manualPushStrategy.useProxy ? getGitProxy() : undefined;
        const pushResult = await git.push({
          fs,
          http,
          dir: gitRoot,
          remote: 'origin',
          force: false,
          ref: 'main',
          corsProxy: manualProxy,
          onAuth: () => ({ username: 'oauth2', password: datahubtoken }),
        });

        console.log('[Manual Git] Push successful!', pushResult);

        return {
          success: true,
          committed: true,
          pushed: true,
          sha: sha,
          staging: stagingResult
        };

      } catch (error) {
        console.error('[Manual Git] Error during commit/push:', error);
        return {
          success: false,
          error: error.message,
          stack: error.stack
        };
      }
    };

    // =============================================================================
    // LLM-BASED DATAMAP GENERATION - Now in separate module (js/modules/llm-service.js)
    // Functions are accessed via Elab2ArcLLM.* namespace
    // =============================================================================
    // Moved functions:
    // - getSelectedModel() → Elab2ArcLLM.getSelectedModel()
    // - getModelContextWindow() → Elab2ArcLLM.getModelContextWindow()
    // - estimateTokens() → Elab2ArcLLM.estimateTokens()
    // - chunkProtocolText() → Elab2ArcLLM.chunkProtocolText()
    // - splitByParagraphs() → Elab2ArcLLM.splitByParagraphs()
    // - splitBySentences() → Elab2ArcLLM.splitBySentences()
    // - mergeChunkResults() → Elab2ArcLLM.mergeChunkResults()
    // - callTogetherAI() → Elab2ArcLLM.callTogetherAI()
    // - generateDatamapFromLLM() → Elab2ArcLLM.generateDatamapFromLLM()
    // - parseProtocolToDatamap() → Elab2ArcLLM.parseProtocolToDatamap()

    // =============================================================================
    // PROMPT EDITOR FUNCTIONALITY
    // =============================================================================

    // Superseded default prompt (kept verbatim, unused directly, only so it
    // can be seeded into Version History as "Original Default" - see the
    // one-time promptEditorVisited migration below). Was out of sync with
    // llm-service20260504.js's actual embedded default (still recommended
    // wildcards like '*.fastq' for dataFiles, which that file's real prompt
    // explicitly forbids, and predates the Example 6 file-count-mismatch fix)
    // - anyone who opened the Prompt Editor and clicked Save/Reset would have
    // had this inferior prompt silently written to customLLMPrompt, overriding
    // the better embedded default every real (non-editor) user gets for free.
    const LEGACY_DEFAULT_PROMPT = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Organism or source (e.g., Homo sapiens, E. coli, Arabidopsis)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of data file names - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string for rows with no data files. Examples: 'results.csv', '*.fastq', 'plot.png'"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to infer at least 2-3 key parameters from context

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Patterns: "FASTQ files for each sample" → ["*.fastq", "*.fastq", "*.fastq"]
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Formats: "exported to CSV" → "results.csv" or "*.csv"
6. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "E. coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBI", "termAccession": ""},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Wildcard pattern for multiple files:
- Protocol: "FASTQ files generated for each sample"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["*.fastq", "*.fastq"]

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Return ONLY valid JSON, no additional text.`
    };

    // Current default prompt - kept byte-for-byte in sync with the "default
    // prompt" branch of callTogetherAI() in llm-service20260504.js (the
    // template every non-customized user already gets for free). Tuned
    // around DeepSeek V4 Flash's observed behavior (forbids wildcards/URLs
    // as dataFiles values, includes NCBITaxon-style ontology examples, and
    // Example 6 below fixes a real repetition-loop failure mode where the
    // model would deliberate endlessly over "N concrete files, M sample
    // rows" mismatches instead of picking a deterministic assignment).
    // DEFAULT_PROMPT_V2: the DeepSeek-tuned prompt as it existed before the
    // rule-6 cardinality fix (one-to-many/many-to-one transformations) was
    // added to PROTOCOL LINKING below. Preserved verbatim (not derived at
    // runtime) so it stays recognizable in KNOWN_DEFAULT_PROMPTS/Version
    // History even after DEFAULT_PROMPT itself moves on again.
    const DEFAULT_PROMPT_V2 = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCBITaxon for organisms/strains, NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID (e.g., NCBITaxon:562 for E. coli, NCBITaxon:9606 for human) or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to infer at least 2-3 key parameters from context

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:83333"},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // DEFAULT_PROMPT_V3: the prompt this editor offered until October 2026 (DeepSeek-tuned, cardinality rule 6).
    // It had drifted from the embedded prompt of llm-service20260504.js (no per-row parameter values, older
    // examples), so the Prompt Editor showed - and Save/Reset wrote - a prompt older than prompt version 6.
    // Kept verbatim so KNOWN_DEFAULT_PROMPTS can still recognise it as an unedited default and upgrade it.
    const DEFAULT_PROMPT_V3 = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCBITaxon for organisms/strains, NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID (e.g., NCBITaxon:562 for E. coli, NCBITaxon:9606 for human) or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to infer at least 2-3 key parameters from context

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:83333"},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // DEFAULT_PROMPT_V4: prompt version 6 (prior default before v7 ontology-verification & unitized-cell cleanup).
    // Kept verbatim so KNOWN_DEFAULT_PROMPTS upgrades unedited v4 users automatically.
    const DEFAULT_PROMPT_V4 = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCBITaxon for organisms/strains, NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID (e.g., NCBITaxon:562 for E. coli, NCBITaxon:9606 for human) or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified. If the value DIFFERS BETWEEN ROWS (e.g. an OD measured per sample), an array with ONE VALUE PER ROW, same length as inputs: ['0.27', '0.36', '0.33']",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to find at least 2-3 key parameters stated in the protocol (never invent a value)
6. **Per-row values** - CRITICAL when a value differs between the rows of one protocol:
   - Use an ARRAY for "value" with exactly one entry per row, in the same order as inputs/outputs
     (e.g. the OD, concentration, volume, time or date recorded for each sample, run or library)
   - Keep a single string when the value is the same for every row
   - Put measured values here, on the step where they were measured - NOT in sample characteristics
   - Example (3 cultures washed): inputs ["WT", "Mutant", "Biosensor"],
     {"name": "OD after washing", "value": ["0.27", "0.36", "0.33"], "unit": ""}
   - A table with N rows carries every per-row value the entry recorded as an N-entry array (each
     OD, volume, time) - do not drop readings because there are many rows.

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")
2. **Record the experiment as it was performed, not only the method** - CRITICAL:
   - FIRST enumerate every run (each date/heading where the procedure was performed) x every culture
     in it: one samples entry per run x culture - NEVER one per strain (8 runs x 3 cultures = 24 samples, not 3).
   - All runs using the SAME procedure share ONE protocol per step (its rows = every run's cultures) -
     do not create one protocol per run; only an actually changed procedure is a separate protocol.
   - If the entry records the same procedure performed several times (runs, dates, batches, replicates),
     every physical sample of every run is its own sample with a unique name (e.g. add the run date or
     run ID: "2024-03-05_Sample_A", "Run2_Sample_A"), and each protocol has one row per sample per run.
   - The name prefix is the run's OWN date or label as written next to that run in the entry
     (its inoculation/start date) - NEVER the entry's creation date or title date.
   - Different versions of a procedure (e.g. a pilot run and a later modified protocol) are separate protocols.
   - Preparations described in the entry (media, reagents, dilution series) and side procedures (e.g. sending
     samples for sequencing) are protocols of their own, with the materials used as inputs.
3. **Never summarise values that differ**: do not write ranges ("20-25", "2-3 h") or "sometimes X" when the
   entry states the individual values - give each row its own value (parameter rule 6).
4. **Keep every recorded measurement** (e.g. each OD reading, volume, concentration, time, date) as written,
   on the row of the sample it was measured on. Never state a value the entry does not contain; use "" instead.
5. **Use the entry's own labels** for materials and parameters (do not rename or re-classify them).

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
   - A step's output name must DIFFER from its input name: append the step to the sample name
     (input "2024-03-05_Sample_A" -> output "2024-03-05_Sample_A_washed"), so the material
     keeps its identity but moves forward. Never copy the inputs array into outputs unchanged.
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]
7. **Gradients expand the rows** - CRITICAL: one row per sample x condition when every sample gets
   several conditions (e.g. each dilution of a treatment), repeating inputs; the condition is a
   per-row parameter. 2 cultures x 4 CCCP concentrations = 8 rows:
   inputs ["C1","C1","C1","C1","C2","C2","C2","C2"], outputs ["C1_100uM",...,"C2_0uM"],
   {"name": "CCCP concentration", "value": ["100","10","1","0","100","10","1","0"], "unit": "µM"}
8. **Order**: steps that prepare or verify the starting materials come FIRST - reagent/media
   preparation, and sequencing submission of the source strains/plasmids (that always comes first,
   before the culture/processing chain); then the experimental chain in execution order.

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}
- {"name": "DNA concentration", "value": ["12.1", "15.4", "9.8"], "unit": "ng/µl", "description": "Qubit reading per library (one per row)"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:83333"},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // DEFAULT_PROMPT: prompt version 7 = the embedded default of llm-service20260504.js, section by section
    // (generated from it; tests/unit/prompt-editor-default.test.js fails if the two ever drift apart again).
    const DEFAULT_PROMPT = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (ONLY if verified by a lookup tool; otherwise empty string — never guess from memory or attach to dates/lab names)",
          "termAccession": "Ontology term ID (ONLY if verified by a lookup tool; otherwise empty string — never guess from memory or attach to dates/lab names)"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified. If the value DIFFERS BETWEEN ROWS (e.g. an OD measured per sample), an array with ONE VALUE PER ROW, same length as inputs: ['0.27', '0.36', '0.33']",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to find at least 2-3 key parameters stated in the protocol (never invent a value)
6. **Per-row values** - CRITICAL when a value differs between the rows of one protocol:
   - Use an ARRAY for "value" with exactly one entry per row, in the same order as inputs/outputs
     (e.g. the OD, concentration, volume, time or date recorded for each sample, run or library)
   - Keep a single string when the value is the same for every row
   - Put measured values here, on the step where they were measured - NOT in sample characteristics
   - Example (3 cultures washed): inputs ["WT", "Mutant", "Biosensor"],
     {"name": "OD after washing", "value": ["0.27", "0.36", "0.33"], "unit": ""}
   - A table with N rows carries every per-row value the entry recorded as an N-entry array (each
     OD, volume, time) - do not drop readings because there are many rows.

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")
2. **Record the experiment as it was performed, not only the method** - CRITICAL:
   - FIRST enumerate every run (each date/heading where the procedure was performed) x every culture
     in it: one samples entry per run x culture - NEVER one per strain (8 runs x 3 cultures = 24 samples, not 3).
   - All runs using the SAME procedure share ONE protocol per step (its rows = every run's cultures) -
     do not create one protocol per run; only an actually changed procedure is a separate protocol.
   - If the entry records the same procedure performed several times (runs, dates, batches, replicates),
     every physical sample of every run is its own sample with a unique name (e.g. add the run date or
     run ID: "2024-03-05_Sample_A", "Run2_Sample_A"), and each protocol has one row per sample per run.
   - The name prefix is the run's OWN date or label as written next to that run in the entry
     (its inoculation/start date) - NEVER the entry's creation date or title date.
   - Different versions of a procedure (e.g. a pilot run and a later modified protocol) are separate protocols.
   - Preparations described in the entry (media, reagents, dilution series) and side procedures (e.g. sending
     samples for sequencing) are protocols of their own, with the materials used as inputs.
3. **Never summarise values that differ**: do not write ranges ("20-25", "2-3 h") or "sometimes X" when the
   entry states the individual values - give each row its own value (parameter rule 6).
4. **Keep every recorded measurement** (e.g. each OD reading, volume, concentration, time, date) as written,
   on the row of the sample it was measured on. Never state a value the entry does not contain; use "" instead.
5. **Use the entry's own labels** for materials and parameters (do not rename or re-classify them).

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
   - A step's output name must DIFFER from its input name: append the step to the sample name
     (input "2024-03-05_Sample_A" -> output "2024-03-05_Sample_A_washed"), so the material
     keeps its identity but moves forward. Never copy the inputs array into outputs unchanged.
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]
7. **Gradients expand the rows** - CRITICAL: one row per sample x condition when every sample gets
   several conditions (e.g. each dilution of a treatment), repeating inputs; the condition is a
   per-row parameter. 2 cultures x 4 CCCP concentrations = 8 rows:
   inputs ["C1","C1","C1","C1","C2","C2","C2","C2"], outputs ["C1_100uM",...,"C2_0uM"],
   {"name": "CCCP concentration", "value": ["100","10","1","0","100","10","1","0"], "unit": "µM"}
8. **Order**: steps that prepare or verify the starting materials come FIRST - reagent/media
   preparation, and sequencing submission of the source strains/plasmids (that always comes first,
   before the culture/processing chain); then the experimental chain in execution order.

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}
- {"name": "DNA concentration", "value": ["12.1", "15.4", "9.8"], "unit": "ng/µl", "description": "Qubit reading per library (one per row)"}

Note: Keep numeric values in "value" and their unit separately in "unit" (e.g., "value": "37", "unit": "°C") so ISA-Tab generates proper Unitized cells.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date (leave termSource/termAccession empty for dates, lab names, strain codes, or any unverified term — never attach category IDs to literal values):
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "Organism", "value": "Escherichia coli", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:562"},
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "", "termAccession": ""}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "", "termAccession": ""},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // Versioned prompt migration. Bump PROMPT_SEED_VERSION and append the
    // superseded object to KNOWN_DEFAULT_PROMPTS every time DEFAULT_PROMPT
    // changes meaningfully - this is what makes future updates actually
    // reach existing users. A first attempt at this gated seeding on
    // promptEditorVisited (a flag already true for anyone who'd ever opened
    // this modal, even in a session predating the seeding logic entirely) -
    // confirmed live via a real user's localStorage dump that this left them
    // permanently stuck on a stale prompt with no way to ever get re-seeded,
    // since that boolean flag can only ever be set once. A plain "seeded yes
    // no" boolean has the same one-shot problem; a version NUMBER compared
    // with < lets every future bump re-run for everyone still behind.
    //
    // v3 bump note: bumping this version was ALSO forgotten the first time
    // rule 6 (one-to-many/many-to-one transformations) was added below to
    // llm-service20260504.js's embedded prompt - this file's DEFAULT_PROMPT
    // went stale a second time, the exact bug this versioning exists to
    // prevent, confirmed live via a real user still hitting the
    // repetition-loop after the "fix" because their seeded customLLMPrompt
    // was frozen on the pre-rule-6 text. DEFAULT_PROMPT_V2 preserves that
    // now-superseded object so it can still be recognized as "an old
    // unedited default" and safely upgraded.
    const PROMPT_SEED_VERSION = 5; // 1 = pre-DeepSeek tuning, 2 = DeepSeek (Example 6, no wildcards), 3 = + cardinality-change rule 6, 4 = prompt version 6, 5 = prompt version 7 (verified ontologies & unitized cells)
    const KNOWN_DEFAULT_PROMPTS = [LEGACY_DEFAULT_PROMPT, DEFAULT_PROMPT_V2, DEFAULT_PROMPT_V3, DEFAULT_PROMPT_V4, DEFAULT_PROMPT];

    // Load custom prompt from localStorage or use default
    function loadPromptFromStorage() {
      const saved = localStorage.getItem('customLLMPrompt');
      if (saved) {
        try {
          return JSON.parse(saved);
        } catch (e) {
          console.warn('[Prompt Editor] Could not parse saved prompt, using default');
          return DEFAULT_PROMPT;
        }
      }
      return DEFAULT_PROMPT;
    }

    // Save custom prompt to localStorage
    function savePromptToStorage(promptSections) {
      localStorage.setItem('customLLMPrompt', JSON.stringify(promptSections));
      console.log('[Prompt Editor] Saved custom prompt to localStorage');

      // Also save to version history
      savePromptVersion(promptSections);
    }

    // Assemble full prompt from sections
    function assembleFullPrompt(sections) {
      return sections.systemRole + '\n\n' +
             sections.jsonSchema + '\n\n' +
             sections.extractionRules + '\n\n' +
             sections.examples;
    }

    // ========== PROMPT VERSION HISTORY ==========

    /**
     * Save a prompt version to history
     * @param {Object} promptSections - Prompt sections object
     * @param {string} description - Optional description
     */
    function savePromptVersion(promptSections, description = '') {
      try {
        const promptId = window.Elab2ArcMetadata?.generateUUID() || Date.now().toString();
        const timestamp = new Date().toISOString();
        const fullPrompt = assembleFullPrompt(promptSections);

        const version = {
          promptId: promptId,
          timestamp: timestamp,
          sections: promptSections,
          fullPrompt: fullPrompt,
          description: description || `Saved on ${new Date(timestamp).toLocaleString()}`
        };

        // Load existing history
        let history = loadPromptHistory();

        // Add new version at the beginning
        history.unshift(version);

        // Keep only last 50 versions
        history = history.slice(0, 50);

        // Save back to localStorage
        localStorage.setItem('promptHistory', JSON.stringify(history));
        console.log('[Prompt History] Saved version:', promptId);

        return promptId;
      } catch (error) {
        console.error('[Prompt History] Error saving version:', error);
        return null;
      }
    }

    /**
     * Load prompt history from localStorage
     * @returns {Array} - Array of prompt versions
     */
    function loadPromptHistory() {
      try {
        const saved = localStorage.getItem('promptHistory');
        if (saved) {
          return JSON.parse(saved);
        }
        return [];
      } catch (error) {
        console.error('[Prompt History] Error loading history:', error);
        return [];
      }
    }

    /**
     * Restore a specific prompt version
     * @param {string} promptId - ID of the prompt to restore
     */
    function restorePromptVersion(promptId) {
      try {
        const history = loadPromptHistory();
        const version = history.find(v => v.promptId === promptId);

        if (version) {
          // Update current prompt
          savePromptToStorage(version.sections);

          // Update UI if modal is open
          document.getElementById('systemRoleInput').value = version.sections.systemRole;
          document.getElementById('jsonSchemaInput').value = version.sections.jsonSchema;
          document.getElementById('extractionRulesInput').value = version.sections.extractionRules;
          document.getElementById('examplesInput').value = version.sections.examples;

          updateFullPromptPreview();

          console.log('[Prompt History] Restored version:', promptId);
          return true;
        } else {
          console.warn('[Prompt History] Version not found:', promptId);
          return false;
        }
      } catch (error) {
        console.error('[Prompt History] Error restoring version:', error);
        return false;
      }
    }

    /**
     * Delete a specific prompt version
     * @param {string} promptId - ID of the prompt to delete
     */
    function deletePromptVersion(promptId) {
      try {
        let history = loadPromptHistory();
        history = history.filter(v => v.promptId !== promptId);
        localStorage.setItem('promptHistory', JSON.stringify(history));
        console.log('[Prompt History] Deleted version:', promptId);
        return true;
      } catch (error) {
        console.error('[Prompt History] Error deleting version:', error);
        return false;
      }
    }

    /**
     * Compare two prompt versions
     * @param {string} promptId1 - First prompt ID
     * @param {string} promptId2 - Second prompt ID (or 'current')
     * @returns {Object} - Diff object with changes
     */
    function comparePrompts(promptId1, promptId2) {
      try {
        const history = loadPromptHistory();

        let version1, version2;

        if (promptId2 === 'current') {
          version1 = history.find(v => v.promptId === promptId1);
          version2 = {
            promptId: 'current',
            sections: loadPromptFromStorage(),
            fullPrompt: assembleFullPrompt(loadPromptFromStorage())
          };
        } else {
          version1 = history.find(v => v.promptId === promptId1);
          version2 = history.find(v => v.promptId === promptId2);
        }

        if (!version1 || !version2) {
          console.warn('[Prompt History] One or both versions not found');
          return null;
        }

        // Create simple diff object
        const diff = {
          version1: version1,
          version2: version2,
          sections: {
            systemRole: {
              changed: version1.sections.systemRole !== version2.sections.systemRole,
              v1: version1.sections.systemRole,
              v2: version2.sections.systemRole
            },
            jsonSchema: {
              changed: version1.sections.jsonSchema !== version2.sections.jsonSchema,
              v1: version1.sections.jsonSchema,
              v2: version2.sections.jsonSchema
            },
            extractionRules: {
              changed: version1.sections.extractionRules !== version2.sections.extractionRules,
              v1: version1.sections.extractionRules,
              v2: version2.sections.extractionRules
            },
            examples: {
              changed: version1.sections.examples !== version2.sections.examples,
              v1: version1.sections.examples,
              v2: version2.sections.examples
            }
          }
        };

        return diff;
      } catch (error) {
        console.error('[Prompt History] Error comparing prompts:', error);
        return null;
      }
    }

    /**
     * Export prompt version as JSON
     * @param {string} promptId - ID of the prompt to export
     */
    function exportPromptVersion(promptId) {
      try {
        const history = loadPromptHistory();
        const version = history.find(v => v.promptId === promptId);

        if (version) {
          const json = JSON.stringify(version, null, 2);
          const blob = new Blob([json], { type: 'application/json' });
          const url = URL.createObjectURL(blob);

          const a = document.createElement('a');
          a.href = url;
          a.download = `prompt-${promptId}.json`;
          a.click();

          URL.revokeObjectURL(url);
          console.log('[Prompt History] Exported version:', promptId);
          return true;
        } else {
          console.warn('[Prompt History] Version not found:', promptId);
          return false;
        }
      } catch (error) {
        console.error('[Prompt History] Error exporting version:', error);
        return false;
      }
    }

    // Make functions available globally for UI
    window.PromptVersionHistory = {
      save: savePromptVersion,
      load: loadPromptHistory,
      restore: restorePromptVersion,
      delete: deletePromptVersion,
      compare: comparePrompts,
      export: exportPromptVersion
    };

    // ========== END PROMPT VERSION HISTORY ==========

    // Versioned prompt migration - see PROMPT_SEED_VERSION/KNOWN_DEFAULT_PROMPTS
    // above for why this uses a version number rather than a one-shot flag.
    //
    // Runs unconditionally on every page load (called directly below, inside
    // this DOMContentLoaded handler) rather than only from the Prompt Editor
    // modal's 'show.bs.modal' listener. It used to run ONLY on modal-open -
    // but llm-service20260504.js's callTogetherAI() reads customLLMPrompt
    // from localStorage and uses it verbatim whenever the key exists at all,
    // completely bypassing its own up-to-date built-in prompt. That means
    // any user who ever opened the Prompt Editor even once (which seeds
    // customLLMPrompt) keeps calling the LLM with whatever was seeded back
    // then, forever, until they happen to reopen that modal again - most
    // users never do. Gating a fix that's supposed to reach "everyone still
    // on an unedited default" behind a UI panel most people never open
    // defeats the point of the migration. Running it on load instead means
    // the very next page visit self-heals, no user action required.
    function runPromptSeedMigration() {
      const seededVersion = parseInt(localStorage.getItem('promptSeedVersion') || '0', 10);
      if (seededVersion >= PROMPT_SEED_VERSION) return;

      const existingRaw = localStorage.getItem('customLLMPrompt');
      let existingIsKnownDefault = !existingRaw;
      if (existingRaw) {
        try {
          const parsed = JSON.stringify(JSON.parse(existingRaw));
          existingIsKnownDefault = KNOWN_DEFAULT_PROMPTS.some(p => JSON.stringify(p) === parsed);
        } catch (e) { /* malformed saved prompt - leave existingIsKnownDefault false, don't touch it */ }
      }
      // Only promote the current default to active if there's no
      // customization at all, or the existing one exactly matches some
      // prior shipped default (i.e. the user never actually edited
      // anything, just had it auto-saved) - a real, different
      // customization is never overwritten.
      // Each entry's description is versioned (v1/v2/v3...) so a later
      // PROMPT_SEED_VERSION bump adds a genuinely new history row instead
      // of being silently skipped because a same-named but stale-content
      // entry (from a prior seeding) already satisfies the description
      // check - this exact collision (both v2 and v3 wanting the plain
      // label "DeepSeek (Recommended Default)") is why the versioning
      // migration re-firing for v3 would otherwise still leave the old
      // rule-6-less prompt as the only thing named "Recommended Default"
      // in a v2 user's history.
      const history = loadPromptHistory();
      if (!history.some(v => v.description === 'Original Default (pre-DeepSeek tuning)')) {
        savePromptVersion(LEGACY_DEFAULT_PROMPT, 'Original Default (pre-DeepSeek tuning)');
      }
      if (!history.some(v => v.description === 'DeepSeek (Recommended Default) v2')) {
        savePromptVersion(DEFAULT_PROMPT_V2, 'DeepSeek (Recommended Default) v2');
      }
      if (!history.some(v => v.description === 'DeepSeek (Recommended Default) v3')) {
        savePromptVersion(DEFAULT_PROMPT_V3, 'DeepSeek (Recommended Default) v3');
      }
      if (!history.some(v => v.description === 'Prompt version 6 (Recommended Default) v4')) {
        savePromptVersion(DEFAULT_PROMPT_V4, 'Prompt version 6 (Recommended Default) v4');
      }
      if (!history.some(v => v.description === 'Prompt version 7 (Verified Ontologies & Unitized Cells) v5')) {
        savePromptVersion(DEFAULT_PROMPT, 'Prompt version 7 (Verified Ontologies & Unitized Cells) v5');
      }
      if (existingIsKnownDefault) {
        localStorage.setItem('customLLMPrompt', JSON.stringify(DEFAULT_PROMPT));
        // Refresh the editor textareas too, in case the modal happens to
        // already be open (or gets opened right after) - so what's
        // displayed always matches what's now actually active.
        const systemRoleInput = document.getElementById('systemRoleInput');
        if (systemRoleInput) {
          systemRoleInput.value = DEFAULT_PROMPT.systemRole;
          document.getElementById('jsonSchemaInput').value = DEFAULT_PROMPT.jsonSchema;
          document.getElementById('extractionRulesInput').value = DEFAULT_PROMPT.extractionRules;
          document.getElementById('examplesInput').value = DEFAULT_PROMPT.examples;
          updateFullPromptPreview();
        }
      }
      renderVersionHistoryList();
      localStorage.setItem('promptSeedVersion', String(PROMPT_SEED_VERSION));
    }
    runPromptSeedMigration();

    // Initialize prompt editor when modal is shown
    document.getElementById('promptEditorModal')?.addEventListener('show.bs.modal', function() {
      const currentPrompt = loadPromptFromStorage();

      // Populate textareas
      document.getElementById('systemRoleInput').value = currentPrompt.systemRole;
      document.getElementById('jsonSchemaInput').value = currentPrompt.jsonSchema;
      document.getElementById('extractionRulesInput').value = currentPrompt.extractionRules;
      document.getElementById('examplesInput').value = currentPrompt.examples;

      // Update preview
      updateFullPromptPreview();

      // Check if this is the first time opening the prompt editor
      const hasVisited = localStorage.getItem('promptEditorVisited');
      if (!hasVisited) {
        // Show welcome message
        const welcomeAlert = document.getElementById('promptEditorWelcome');
        if (welcomeAlert) {
          welcomeAlert.style.display = 'block';
        }
        // Mark as visited
        localStorage.setItem('promptEditorVisited', 'true');
      }

      // Migration already ran unconditionally on page load (see
      // runPromptSeedMigration() above) - re-run here too in case the modal
      // is opened extremely early (e.g. an automated/test flow triggering
      // 'show.bs.modal' before this script's own DOMContentLoaded body has
      // finished running). Cheap no-op otherwise since the version guard
      // inside short-circuits immediately.
      runPromptSeedMigration();
    });

    // Update full prompt preview when any tab is changed
    function updateFullPromptPreview() {
      const sections = {
        systemRole: document.getElementById('systemRoleInput').value,
        jsonSchema: document.getElementById('jsonSchemaInput').value,
        extractionRules: document.getElementById('extractionRulesInput').value,
        examples: document.getElementById('examplesInput').value
      };

      const fullPrompt = assembleFullPrompt(sections);
      document.getElementById('fullPromptPreview').value = fullPrompt;
    }

    // Update preview when switching to Full Prompt tab
    document.getElementById('fullPrompt-tab')?.addEventListener('shown.bs.tab', updateFullPromptPreview);

    // Also update preview when typing in any textarea (with debounce)
    let previewUpdateTimeout;
    ['systemRoleInput', 'jsonSchemaInput', 'extractionRulesInput', 'examplesInput'].forEach(id => {
      document.getElementById(id)?.addEventListener('input', function() {
        clearTimeout(previewUpdateTimeout);
        previewUpdateTimeout = setTimeout(updateFullPromptPreview, 500);
      });
    });

    // Save prompt button
    document.getElementById('savePromptBtn')?.addEventListener('click', function() {
      const sections = {
        systemRole: document.getElementById('systemRoleInput').value,
        jsonSchema: document.getElementById('jsonSchemaInput').value,
        extractionRules: document.getElementById('extractionRulesInput').value,
        examples: document.getElementById('examplesInput').value
      };

      savePromptToStorage(sections);

      // Show success feedback
      const btn = this;
      const originalText = btn.textContent;
      btn.textContent = 'Saved!';
      btn.classList.remove('btn-info');
      btn.classList.add('btn-success');

      setTimeout(() => {
        btn.textContent = originalText;
        btn.classList.remove('btn-success');
        btn.classList.add('btn-info');
      }, 2000);
    });

    // Save and convert button
    document.getElementById('saveAndConvertBtn')?.addEventListener('click', function() {
      const sections = {
        systemRole: document.getElementById('systemRoleInput').value,
        jsonSchema: document.getElementById('jsonSchemaInput').value,
        extractionRules: document.getElementById('extractionRulesInput').value,
        examples: document.getElementById('examplesInput').value
      };

      savePromptToStorage(sections);

      // Close modal
      const modal = bootstrap.Modal.getInstance(document.getElementById('promptEditorModal'));
      modal?.hide();

      // Trigger conversion
      multiConvert();
    });

    // Reset to default button
    document.getElementById('resetPromptBtn')?.addEventListener('click', function() {
      if (confirm('Are you sure you want to reset the prompt to default? This will overwrite your custom prompt.')) {
        document.getElementById('systemRoleInput').value = DEFAULT_PROMPT.systemRole;
        document.getElementById('jsonSchemaInput').value = DEFAULT_PROMPT.jsonSchema;
        document.getElementById('extractionRulesInput').value = DEFAULT_PROMPT.extractionRules;
        document.getElementById('examplesInput').value = DEFAULT_PROMPT.examples;

        savePromptToStorage(DEFAULT_PROMPT);
        updateFullPromptPreview();

        // Show feedback
        const btn = this;
        const originalText = btn.textContent;
        btn.textContent = 'Reset Complete!';
        setTimeout(() => {
          btn.textContent = originalText;
        }, 2000);
      }
    });

    // Export function to get custom prompt for use in llm-service.js
    window.getCustomPromptSections = function() {
      return loadPromptFromStorage();
    };

    // ========== VERSION HISTORY UI HANDLERS ==========

    /**
     * Render version history list
     */
    function renderVersionHistoryList() {
      const versionList = document.getElementById('promptVersionList');
      const emptyState = document.getElementById('emptyVersionState');

      if (!versionList) return;

      const history = loadPromptHistory();

      if (history.length === 0) {
        versionList.innerHTML = '';
        if (emptyState) emptyState.style.display = 'block';
        return;
      }

      if (emptyState) emptyState.style.display = 'none';

      // Render version cards with compact horizontal layout
      versionList.innerHTML = history.map((version, index) => {
        const timestamp = new Date(version.timestamp);
        const dateStr = timestamp.toLocaleDateString() + ', ' + timestamp.toLocaleTimeString();
        const isFirst = index === 0;
        const versionNumber = history.length - index;
        // Named versions (e.g. "DeepSeek (Recommended Default)") were only
        // ever stored, never rendered - the description sat in a data
        // attribute nobody looked at, making named versions indistinguishable
        // from generic auto-timestamped ones in this list. Auto-generated
        // "Saved on <date>" descriptions are suppressed here since dateStr
        // is already shown right next to it - only a real custom label adds
        // information.
        const rawDesc = version.description || '';
        const hasCustomLabel = rawDesc && !rawDesc.startsWith('Saved on ');
        const escapedDesc = hasCustomLabel ? rawDesc.replace(/[&<>"']/g, c => ({
          '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c])) : '';

        return `
          <div class="list-group-item" data-version-id="${version.promptId}" data-version-number="${versionNumber}" data-version-date="${dateStr}" data-version-desc="${escapedDesc}">
            <div class="d-flex w-100 justify-content-between align-items-center gap-2">
              <div class="d-flex align-items-center gap-2 flex-grow-1 flex-wrap">
                <strong class="text-nowrap">Version ${versionNumber}</strong>
                ${isFirst ? '<span class="badge bg-success">Latest</span>' : ''}
                ${escapedDesc ? `<span class="badge bg-info text-dark text-nowrap">${escapedDesc}</span>` : ''}
                <span class="text-muted small text-nowrap">${dateStr}</span>
              </div>
              <div class="btn-group btn-group-sm" role="group">
                <button class="btn btn-outline-primary btn-sm" onclick="viewPromptVersion('${version.promptId}')" title="View this version">
                  View
                </button>
                <button class="btn btn-outline-info btn-sm" onclick="comparePromptVersion('${version.promptId}')" title="Compare with current">
                  Compare
                </button>
                <button class="btn btn-outline-success btn-sm" onclick="restorePromptVersionUI('${version.promptId}')" title="Restore this version">
                  Restore
                </button>
                <button class="btn btn-outline-secondary btn-sm" onclick="exportPromptVersionUI('${version.promptId}')" title="Export as JSON">
                  Export
                </button>
                ${!isFirst ? `<button class="btn btn-outline-danger btn-sm" onclick="deletePromptVersionUI('${version.promptId}')" title="Delete this version">Delete</button>` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('');

      // Update version count display
      updateVersionCount();
    }

    /**
     * Update version count display
     */
    function updateVersionCount() {
      const countDisplay = document.getElementById('versionCountDisplay');
      if (!countDisplay) return;

      const allItems = document.querySelectorAll('#promptVersionList .list-group-item');
      const visibleItems = Array.from(allItems).filter(item => item.style.display !== 'none');
      const totalCount = allItems.length;

      if (visibleItems.length === totalCount) {
        countDisplay.textContent = `${totalCount} version${totalCount !== 1 ? 's' : ''}`;
      } else {
        countDisplay.textContent = `Showing ${visibleItems.length} of ${totalCount} versions`;
      }
    }

    /**
     * Filter version list based on search query
     * @param {string} query - Search query
     */
    function filterVersionList(query) {
      const versionItems = document.querySelectorAll('#promptVersionList .list-group-item');
      const searchLower = query.toLowerCase().trim();

      if (!searchLower) {
        // Show all items if search is empty
        versionItems.forEach(item => item.style.display = '');
        updateVersionCount();
        return;
      }

      versionItems.forEach(item => {
        const versionNumber = item.dataset.versionNumber || '';
        const versionDate = item.dataset.versionDate || '';
        const versionDesc = item.dataset.versionDesc || '';

        const searchText = `${versionNumber} ${versionDate} ${versionDesc}`.toLowerCase();

        if (searchText.includes(searchLower)) {
          item.style.display = '';
        } else {
          item.style.display = 'none';
        }
      });

      updateVersionCount();
    }

    /**
     * View a specific prompt version (show in modal/alert)
     */
    window.viewPromptVersion = function(promptId) {
      const history = loadPromptHistory();
      const version = history.find(v => v.promptId === promptId);

      if (version) {
        const content = `
=== SYSTEM ROLE ===
${version.sections.systemRole}

=== JSON SCHEMA ===
${version.sections.jsonSchema}

=== EXTRACTION RULES ===
${version.sections.extractionRules}

=== EXAMPLES ===
${version.sections.examples}
        `.trim();

        // Create a modal-like display using Bootstrap alert
        const alertDiv = document.createElement('div');
        alertDiv.className = 'alert alert-light border';
        alertDiv.style.cssText = 'max-height: 500px; overflow-y: auto; white-space: pre-wrap; font-family: monospace; font-size: 12px;';
        alertDiv.textContent = content;

        const container = document.getElementById('diffOutputContainer');
        container.innerHTML = '';
        container.appendChild(alertDiv);

        document.getElementById('diffViewerSection').style.display = 'block';
      }
    };

    /**
     * Compare prompt version with current
     */
    window.comparePromptVersion = function(promptId) {
      try {
        const history = loadPromptHistory();
        const version = history.find(v => v.promptId === promptId);
        const current = loadPromptFromStorage();

        if (!version) {
          showWarningToast('Version not found');
          return;
        }

        // Check if Diff library is available
        if (!window.Diff) {
          showWarningToast('Diff library not loaded. Please refresh the page.');
          return;
        }

        // Create unified diff for full prompt
        const oldText = version.fullPrompt;
        const newText = assembleFullPrompt(current);

        const diff = window.Diff.createPatch(
          'prompt.txt',
          oldText,
          newText,
          `Version ${new Date(version.timestamp).toLocaleString()}`,
          'Current Version'
        );

        // Render with diff2html
        const diffContainer = document.getElementById('diffOutputContainer');

        if (window.Diff2HtmlUI) {
          const diff2htmlUi = new window.Diff2HtmlUI(diffContainer, diff, {
            drawFileList: false,
            matching: 'lines',
            outputFormat: 'side-by-side',
            highlight: true
          });
          diff2htmlUi.draw();
        } else {
          // Fallback: simple text display
          diffContainer.innerHTML = `<pre style="white-space: pre-wrap; font-size: 12px;">${diff}</pre>`;
        }

        document.getElementById('diffViewerSection').style.display = 'block';
      } catch (error) {
        console.error('[Version History] Error comparing versions:', error);
        showErrorToast('Error comparing versions. Check console for details.');
      }
    };

    /**
     * Restore prompt version with confirmation
     */
    window.restorePromptVersionUI = function(promptId) {
      const history = loadPromptHistory();
      const version = history.find(v => v.promptId === promptId);

      if (!version) {
        showWarningToast('Version not found');
        return;
      }

      const timestamp = new Date(version.timestamp).toLocaleString();
      if (confirm(`Restore prompt version from ${timestamp}?\n\nThis will replace your current prompt.`)) {
        const success = restorePromptVersion(promptId);

        if (success) {
          showSuccessToast('Version restored successfully!');
          // Refresh the version list
          renderVersionHistoryList();
        } else {
          showErrorToast('Error restoring version. Please try again.');
        }
      }
    };

    /**
     * Export prompt version as JSON
     */
    window.exportPromptVersionUI = function(promptId) {
      exportPromptVersion(promptId);
    };

    /**
     * Delete prompt version with confirmation
     */
    window.deletePromptVersionUI = function(promptId) {
      const history = loadPromptHistory();
      const version = history.find(v => v.promptId === promptId);

      if (!version) {
        showWarningToast('Version not found');
        return;
      }

      const timestamp = new Date(version.timestamp).toLocaleString();
      if (confirm(`Delete prompt version from ${timestamp}?\n\nThis action cannot be undone.`)) {
        const success = deletePromptVersion(promptId);

        if (success) {
          // Refresh the version list
          renderVersionHistoryList();
          // Hide diff viewer if it was showing the deleted version
          document.getElementById('diffViewerSection').style.display = 'none';
        } else {
          showErrorToast('Error deleting version. Please try again.');
        }
      }
    };

    /**
     * Export all prompt versions as a single JSON file
     */
    function exportAllVersions() {
      try {
        const history = loadPromptHistory();

        if (history.length === 0) {
          showInfoToast('No version history to export.');
          return;
        }

        const exportData = {
          exportedAt: new Date().toISOString(),
          exportedBy: 'elab2arc-prompt-editor',
          versionCount: history.length,
          versions: history
        };

        const json = JSON.stringify(exportData, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = `prompt-history-all-${Date.now()}.json`;
        a.click();

        URL.revokeObjectURL(url);
        console.log('[Prompt History] Exported all versions:', history.length);
        return true;
      } catch (error) {
        console.error('[Prompt History] Error exporting all versions:', error);
        showErrorToast('Error exporting versions. Check console for details.');
        return false;
      }
    }

    /**
     * Import a single prompt version from JSON file
     * @param {File} file - JSON file to import
     */
    function importSingleVersion(file) {
      try {
        const reader = new FileReader();

        reader.onload = function(e) {
          try {
            const importedData = JSON.parse(e.target.result);

            // Validate structure
            if (!importedData.promptId || !importedData.sections) {
              showErrorToast('Invalid prompt version file. Missing required fields.');
              return;
            }

            // Load existing history
            let history = loadPromptHistory();

            // Check if this version already exists
            const existingIndex = history.findIndex(v => v.promptId === importedData.promptId);
            if (existingIndex >= 0) {
              if (!confirm('A version with this ID already exists. Replace it?')) {
                return;
              }
              // Remove existing version
              history.splice(existingIndex, 1);
            }

            // Add imported version at the beginning
            history.unshift(importedData);

            // Keep only last 50 versions
            history = history.slice(0, 50);

            // Save back to localStorage
            localStorage.setItem('promptHistory', JSON.stringify(history));

            console.log('[Prompt History] Imported single version:', importedData.promptId);
            showSuccessToast('Version imported successfully!');

            // Refresh the version list
            renderVersionHistoryList();
          } catch (parseError) {
            console.error('[Prompt History] Error parsing imported file:', parseError);
            showErrorToast('Error parsing JSON file. Please check the file format.');
          }
        };

        reader.readAsText(file);
      } catch (error) {
        console.error('[Prompt History] Error importing single version:', error);
        showErrorToast('Error importing version. Check console for details.');
      }
    }

    /**
     * Import all prompt versions from JSON file (with auto-backup)
     * @param {File} file - JSON file to import
     */
    function importAllVersions(file) {
      try {
        const reader = new FileReader();

        reader.onload = function(e) {
          try {
            const importedData = JSON.parse(e.target.result);

            // Validate structure
            if (!importedData.versions || !Array.isArray(importedData.versions)) {
              showErrorToast('Invalid prompt history file. Missing or invalid "versions" array.');
              return;
            }

            // Confirm replacement
            const currentHistory = loadPromptHistory();
            if (currentHistory.length > 0) {
              const confirmMsg = `This will replace your current ${currentHistory.length} version(s) with ${importedData.versions.length} imported version(s).\n\nYour current history will be automatically downloaded as a backup.\n\nContinue?`;
              if (!confirm(confirmMsg)) {
                return;
              }

              // Auto-backup current history before replacing
              const backupData = {
                exportedAt: new Date().toISOString(),
                exportedBy: 'elab2arc-prompt-editor-auto-backup',
                versionCount: currentHistory.length,
                versions: currentHistory
              };

              const backupJson = JSON.stringify(backupData, null, 2);
              const backupBlob = new Blob([backupJson], { type: 'application/json' });
              const backupUrl = URL.createObjectURL(backupBlob);

              const backupLink = document.createElement('a');
              backupLink.href = backupUrl;
              backupLink.download = `prompt-history-backup-${Date.now()}.json`;
              backupLink.click();

              URL.revokeObjectURL(backupUrl);
              console.log('[Prompt History] Auto-backup created before import');
            }

            // Replace history with imported versions
            let newHistory = importedData.versions;

            // Keep only last 50 versions
            newHistory = newHistory.slice(0, 50);

            // Save to localStorage
            localStorage.setItem('promptHistory', JSON.stringify(newHistory));

            console.log('[Prompt History] Imported all versions:', newHistory.length);
            showSuccessToast(`Successfully imported ${newHistory.length} version(s)!${currentHistory.length > 0 ? '<br><br>Your previous history has been downloaded as a backup.' : ''}`);

            // Refresh the version list
            renderVersionHistoryList();
          } catch (parseError) {
            console.error('[Prompt History] Error parsing imported file:', parseError);
            showErrorToast('Error parsing JSON file. Please check the file format.');
          }
        };

        reader.readAsText(file);
      } catch (error) {
        console.error('[Prompt History] Error importing all versions:', error);
        showErrorToast('Error importing versions. Check console for details.');
      }
    }

    // Load version history when Version History tab is shown
    document.getElementById('versionHistory-tab')?.addEventListener('shown.bs.tab', function() {
      renderVersionHistoryList();

      // Check if this is the first time viewing version history
      const hasVisitedVersionHistory = localStorage.getItem('versionHistoryVisited');
      if (!hasVisitedVersionHistory) {
        // Show welcome message for version history
        const versionWelcome = document.getElementById('versionHistoryWelcome');
        if (versionWelcome) {
          versionWelcome.style.display = 'block';
        }
        // Mark as visited
        localStorage.setItem('versionHistoryVisited', 'true');
      }
    });

    // Close diff viewer button
    document.getElementById('closeDiffBtn')?.addEventListener('click', function() {
      document.getElementById('diffViewerSection').style.display = 'none';
    });

    // Search input event listener
    document.getElementById('versionSearchInput')?.addEventListener('input', function(e) {
      filterVersionList(e.target.value);
    });

    // Export All button
    document.getElementById('exportAllVersionsBtn')?.addEventListener('click', function() {
      exportAllVersions();
    });

    // Import Single button
    document.getElementById('importSingleVersionBtn')?.addEventListener('click', function() {
      document.getElementById('importSingleFileInput')?.click();
    });

    // Import All button
    document.getElementById('importAllVersionsBtn')?.addEventListener('click', function() {
      document.getElementById('importAllFileInput')?.click();
    });

    // File input handlers
    document.getElementById('importSingleFileInput')?.addEventListener('change', function(e) {
      const file = e.target.files[0];
      if (file) {
        importSingleVersion(file);
        // Reset file input
        e.target.value = '';
      }
    });

    document.getElementById('importAllFileInput')?.addEventListener('change', function(e) {
      const file = e.target.files[0];
      if (file) {
        importAllVersions(file);
        // Reset file input
        e.target.value = '';
      }
    });

    // ========== END VERSION HISTORY UI HANDLERS ==========

    // ========== METADATA VIEWER HANDLERS ==========

    // Store latest metadata for display
    window.latestConversionMetadata = null;

    /**
     * Display conversion metadata in Status Modal
     */
    function displayConversionMetadata(metadata) {
      if (!metadata) return;

      window.latestConversionMetadata = metadata;
      const contentDiv = document.getElementById('metadataContent');
      const actionsDiv = document.getElementById('metadataActions');

      if (!contentDiv) return;

      // Create formatted display
      const html = `
        <div class="card">
          <div class="card-header bg-primary text-white">
            <strong>Conversion ID:</strong> ${escapeSyncHtml(metadata.conversionId)}
          </div>
          <div class="card-body">
            <h6 class="card-title">Source Information</h6>
            <ul class="list-unstyled">
              <li><strong>Experiment ID:</strong> ${escapeSyncHtml(metadata.source?.elabftw?.experimentId || 'N/A')}</li>
              <li><strong>Title:</strong> ${escapeSyncHtml(metadata.source?.elabftw?.title || 'N/A')}</li>
              <li><strong>Author:</strong> ${escapeSyncHtml(metadata.source?.elabftw?.author || 'N/A')}</li>
              <li><strong>Instance:</strong> ${escapeSyncHtml(metadata.source?.elabftw?.instance || 'N/A')}</li>
            </ul>

            <h6 class="card-title mt-3">Timing</h6>
            <ul class="list-unstyled">
              <li><strong>Start:</strong> ${escapeSyncHtml(new Date(metadata.timestamp?.start).toLocaleString())}</li>
              <li><strong>Duration:</strong> ${escapeSyncHtml((metadata.timestamp?.duration / 1000).toFixed(2) + 's')}</li>
            </ul>

            ${metadata.llm?.enabled ? `
            <h6 class="card-title mt-3">LLM Configuration</h6>
            <ul class="list-unstyled">
              <li><strong>Model:</strong> ${escapeSyncHtml(metadata.llm.model)}</li>
              <li><strong>Model Used:</strong> ${escapeSyncHtml(metadata.llm.modelUsed)}</li>
              <li><strong>Temperature:</strong> ${escapeSyncHtml(metadata.llm.apiParams?.temperature)}</li>
              <li><strong>Max Tokens:</strong> ${escapeSyncHtml(metadata.llm.apiParams?.max_tokens)}</li>
            </ul>

            <h6 class="card-title mt-3">Results</h6>
            <ul class="list-unstyled">
              <li><strong>Status:</strong> <span class="badge ${metadata.results?.status === 'success' ? 'bg-success' : 'bg-warning'}">${escapeSyncHtml(metadata.results?.status)}</span></li>
              <li><strong>Samples Extracted:</strong> ${escapeSyncHtml(metadata.results?.samplesExtracted || 0)}</li>
              <li><strong>Protocols Extracted:</strong> ${escapeSyncHtml(metadata.results?.protocolsExtracted || 0)}</li>
            </ul>

            <details class="mt-3">
              <summary style="cursor: pointer;"><strong>Prompt Used (Click to Expand)</strong></summary>
              <pre style="max-height: 300px; overflow-y: auto; background: #f8f9fa; padding: 10px; border-radius: 4px; font-size: 11px;">${escapeSyncHtml(metadata.llm.prompt?.full || 'No prompt available')}</pre>
            </details>
            ` : `
            <p class="text-muted mt-3">LLM was not enabled for this conversion.</p>
            `}
          </div>
        </div>
      `;

      contentDiv.innerHTML = html;

      if (actionsDiv) {
        actionsDiv.style.display = 'block';
      }
    }

    // Download metadata button handler
    document.getElementById('downloadMetadataBtn')?.addEventListener('click', function() {
      if (window.latestConversionMetadata && window.Elab2ArcMetadata) {
        const url = window.Elab2ArcMetadata.exportMetadataAsJSON(window.latestConversionMetadata);
        if (url) {
          const a = document.createElement('a');
          a.href = url;
          a.download = `conversion-metadata-${window.latestConversionMetadata.conversionId}.json`;
          a.click();
          URL.revokeObjectURL(url);
        }
      }
    });

    // View troubleshooting report button handler
    document.getElementById('viewTroubleshootingReportBtn')?.addEventListener('click', function() {
      if (window.latestConversionMetadata && window.Elab2ArcMetadata) {
        const report = window.Elab2ArcMetadata.generateTroubleshootingReport(window.latestConversionMetadata);

        // Display report in a new window or modal
        const reportWindow = window.open('', 'Troubleshooting Report', 'width=800,height=600');
        if (reportWindow) {
          reportWindow.document.write(`
            <html>
              <head>
                <title>Troubleshooting Report</title>
                <style>
                  body { font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; }
                  pre { background: #f4f4f4; padding: 10px; border-radius: 4px; overflow-x: auto; }
                  h1, h2, h3 { color: #333; }
                </style>
              </head>
              <body>
                <pre>${report}</pre>
              </body>
            </html>
          `);
          reportWindow.document.close();
        }
      }
    });

    // Make display function available globally
    window.displayConversionMetadata = displayConversionMetadata;

    // ========== END METADATA VIEWER HANDLERS ==========

    addEventListener("hashchange", async (event) => {
      if (true) {
        await softRoute();
      }
    });

    // =========================================================================
    // CANDIDATE C WORKBENCH: Flexible Columns, Inline Select/Review,
    // Side-by-Side eLabFTW (Left) <-> ARC (Right) Sync Inspector & Guards
    // =========================================================================
    (function initCandidateCWorkbench() {
      const COL_STORAGE_KEY = 'elab2arc_elab_columns_v1';
      const DEFAULT_COLS = { type: true, id: true, date: true, author: true };
      const COL_LABELS = { type: 'Type', id: 'ID', date: 'Date', author: 'Author' };

      function loadElabColumnPrefs() {
        try {
          const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COL_STORAGE_KEY) : null;
          if (!raw) return { ...DEFAULT_COLS };
          const parsed = JSON.parse(raw);
          return {
            type: parsed.type !== false,
            id: parsed.id !== false,
            date: parsed.date !== false,
            author: parsed.author !== false
          };
        } catch (_) {
          return { ...DEFAULT_COLS };
        }
      }

      function saveElabColumnPrefs(prefs) {
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(prefs));
          }
        } catch (_) {}
      }

      function applyElabColumnPrefs(prefsOverride) {
        const prefs = prefsOverride || loadElabColumnPrefs();
        const table = document.getElementById('elabEntriesTableEl');
        const keys = ['type', 'id', 'date', 'author'];
        keys.forEach(key => {
          const visible = prefs[key] !== false;
          if (table) {
            table.classList.toggle(`elab-hide-col-${key}`, !visible);
          }
          const cb = document.querySelector(`#elabColumnPickerMenu .elab-col-toggle[data-col-key="${key}"]`);
          if (cb) cb.checked = visible;
          const chip = document.querySelector(`#elabColumnChips .elab-col-chip[data-col-key="${key}"]`);
          if (chip) {
            chip.classList.toggle('active', visible);
            chip.setAttribute('aria-pressed', visible ? 'true' : 'false');
            chip.textContent = `${visible ? '✓' : '+'} ${COL_LABELS[key]}`;
          }
        });
      }
      window.applyElabColumnPrefs = applyElabColumnPrefs;

      function setElabColumnVisible(key, visible) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_COLS, key)) return;
        const prefs = loadElabColumnPrefs();
        prefs[key] = Boolean(visible);
        saveElabColumnPrefs(prefs);
        applyElabColumnPrefs(prefs);
      }
      window.setElabColumnVisible = setElabColumnVisible;

      function syncElabInlineSelectionStyles() {
        const rows = document.querySelectorAll('#elabTable tr.elab-entry-row');
        let visibleCount = 0;
        rows.forEach(tr => {
          if (!tr.classList.contains('d-none')) visibleCount++;
          const cb = tr.querySelector('input[type="checkbox"]');
          const pill = tr.querySelector('.elab-inline-select-pill');
          const lbl = tr.querySelector('.elab-inline-sel-label');
          const checked = Boolean(cb && cb.checked);
          tr.classList.toggle('elab-row-selected', checked);
          if (pill) pill.classList.toggle('is-selected', checked);
          if (lbl) lbl.textContent = checked ? 'Selected' : 'Select';
        });
        const badge = document.getElementById('elabEntriesCountBadge');
        if (badge) {
          badge.textContent = `${visibleCount} shown`;
        }
      }
      window.syncElabInlineSelectionStyles = syncElabInlineSelectionStyles;

      function applyInlineSyncBadges(statusMap) {
        window._elabSyncStatusMap = statusMap ? { ...statusMap } : {};
        document.querySelectorAll('#elabTable .elab-inline-sync-slot').forEach(slot => {
          const key = String(slot.dataset.syncKey || '').toLowerCase();
          const st = window._elabSyncStatusMap[key] || '';
          slot.innerHTML = renderInlineSyncStatusBadge(st);
        });
      }
      window.applyInlineSyncBadges = applyInlineSyncBadges;

      function highlightElabRowByKey(type, id) {
        if (!id) return;
        const normType = String(type || 'experiment').toLowerCase();
        const rows = document.querySelectorAll('#elabTable tr.elab-entry-row');
        for (const tr of rows) {
          const rType = String(tr.dataset.entryType || '').toLowerCase();
          const rId = String(tr.dataset.entryId || '');
          if (rId === String(id) && (!type || rType === normType)) {
            tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
            tr.classList.add('elab-row-highlight');
            setTimeout(() => tr.classList.remove('elab-row-highlight'), 1800);
            break;
          }
        }
      }
      window.highlightElabRowByKey = highlightElabRowByKey;

      function setArcSidePaneLoading(arcName, message) {
        const titleEl = document.getElementById('arcSidePaneTitle');
        const badgeEl = document.getElementById('arcSidePaneStatusBadge');
        const bodyEl = document.getElementById('arcSidePaneBody');
        const metaEl = document.getElementById('arcSideCommitMeta');
        if (titleEl && arcName) titleEl.textContent = `📦 ARC: ${arcName}`;
        if (badgeEl) {
          badgeEl.className = 'badge bg-warning-subtle text-warning-emphasis border fw-normal';
          badgeEl.textContent = 'Analyzing…';
        }
        if (metaEl) metaEl.textContent = message || 'Cloning and inspecting ARC…';
        if (bodyEl) {
          bodyEl.innerHTML = `<div class="d-flex align-items-center gap-2 text-muted small py-3">
            <div class="spinner-border spinner-border-sm text-primary" role="status"></div>
            <span>${escapeSyncHtml(message || 'Cloning ARC into memfs and analyzing sync records…')}</span>
          </div>`;
        }
      }
      window.setArcSidePaneLoading = setArcSidePaneLoading;

      async function inspectClonedArcContents(arcName) {
        const info = { cloned: false, commitSha: '', commitDate: '', assays: [], studies: [], rootFiles: [], hasInvestigation: false };
        if (!arcName || typeof fs === 'undefined' || !fs || typeof fs.existsSync !== 'function') return info;
        const root = `./${arcName}`;
        if (!fs.existsSync(root)) return info;
        let rootEntries = [];
        try { rootEntries = fs.readdirSync(root) || []; } catch (_) { return info; }
        if (rootEntries.length === 0) return info;

        info.cloned = true;
        info.rootFiles = rootEntries.filter(n => !String(n).startsWith('.'));
        info.hasInvestigation = fs.existsSync(`${root}/isa.investigation.xlsx`);

        if (typeof git !== 'undefined' && git && typeof git.log === 'function') {
          try {
            const commits = await git.log({ fs, dir: root, depth: 1 });
            if (Array.isArray(commits) && commits[0]) {
              info.commitSha = String(commits[0].oid || '').slice(0, 7);
              const ts = commits[0].commit?.author?.timestamp;
              if (ts) info.commitDate = new Date(ts * 1000).toISOString().slice(0, 10);
            }
          } catch (_) {}
        }

        const scanSection = (section) => {
          const out = [];
          const base = `${root}/${section}`;
          if (!fs.existsSync(base)) return out;
          let dirs = [];
          try { dirs = fs.readdirSync(base) || []; } catch (_) { return out; }
          for (const folder of dirs) {
            if (!folder || folder.startsWith('.')) continue;
            const full = `${base}/${folder}`;
            try {
              if (!fs.statSync(full).isDirectory()) continue;
            } catch (_) { continue; }
            let syncRec = null;
            const syncPath = `${full}/elab2arc-metadata/sync.json`;
            if (fs.existsSync(syncPath)) {
              try { syncRec = JSON.parse(fs.readFileSync(syncPath, 'utf8')); } catch (_) {}
            }
            out.push({
              name: folder,
              relPath: `${section}/${folder}`,
              entryId: syncRec?.source?.id ?? null,
              entryType: syncRec?.source?.type ?? null,
              convertedAt: syncRec?.convertedAt ? String(syncRec.convertedAt).slice(0, 10) : ''
            });
          }
          return out;
        };

        info.assays = scanSection('assays');
        info.studies = scanSection('studies');
        return info;
      }

      // =======================================================================
      // URL-Parameter Tab & Side-by-Side Explorer Router (?tab=...&arc=...&path=...)
      // =======================================================================
      const TAB_SLUG_TO_ID = {
        home: 'homeTab',
        elabftw: 'elabftwTab',
        elab2arc: 'elabftwTab',
        arc: 'arcTab',
        arcs: 'arcTab',
        sidebyside: 'sideBySideTab',
        'side-by-side': 'sideBySideTab',
        token: 'tokenTab',
        tokens: 'tokenTab',
        extension: 'extensionTab',
        ftw: 'homeTab'
      };
      const TAB_ID_TO_SLUG = {
        homeTab: 'home',
        elabftwTab: 'elabftw',
        arcTab: 'arc',
        sideBySideTab: 'sidebyside',
        tokenTab: 'token',
        extensionTab: 'extension'
      };

      const sideState = {
        view: 'list', // 'list' | 'explorer'
        arcName: '',
        gitUrl: '',
        webUrl: '',
        currentPath: '',
        syncResult: null
      };
      window._sideBySideState = sideState;

      function sanitizeExplorerPath(rawPath) {
        const parts = String(rawPath || '')
          .replace(/\\/g, '/')
          .split('/')
          .map(s => s.trim())
          .filter(s => s && s !== '.' && s !== '..');
        return parts.join('/');
      }

      function parseUrlNavState(href) {
        const res = { tabSlug: '', tabId: 'homeTab', arc: '', path: '' };
        try {
          const u = new URL(href || (typeof window !== 'undefined' ? window.location.href : 'http://localhost/'));
          const params = u.searchParams;
          const qTab = String(params.get('tab') || '').trim().toLowerCase();
          const hashRaw = String(u.hash || '').replace(/^#/, '').split('&')[0].trim().toLowerCase();
          const slug = qTab || hashRaw;
          res.tabSlug = slug;
          res.tabId = TAB_SLUG_TO_ID[slug] || 'homeTab';
          res.arc = String(params.get('arc') || '').trim();
          res.path = sanitizeExplorerPath(params.get('path') || '');
        } catch (_) {}
        return res;
      }
      window.parseUrlNavState = parseUrlNavState;

      function syncUrlNavState({ tabId, arc, path, replace = false } = {}) {
        if (typeof window === 'undefined' || !window.history || typeof window.history.pushState !== 'function') return;
        try {
          const cur = new URL(window.location.href);
          const slug = TAB_ID_TO_SLUG[tabId] || cur.searchParams.get('tab') || 'home';
          cur.searchParams.set('tab', slug);
          if (slug === 'sidebyside') {
            if (arc) {
              cur.searchParams.set('arc', arc);
              const cleanPath = sanitizeExplorerPath(path || '');
              if (cleanPath) cur.searchParams.set('path', cleanPath);
              else cur.searchParams.delete('path');
            } else {
              cur.searchParams.delete('arc');
              cur.searchParams.delete('path');
            }
          } else {
            cur.searchParams.delete('arc');
            cur.searchParams.delete('path');
          }
          // Keep #dmp=... if present; strip redundant legacy tab hashes like #elabftw/#arc
          const keepHash = /^#dmp=/i.test(cur.hash || '') ? cur.hash : '';
          const qs = cur.searchParams.toString();
          const nextUrl = cur.pathname + (qs ? `?${qs}` : '') + keepHash;
          const curRel = window.location.pathname + window.location.search + window.location.hash;
          if (nextUrl === curRel) return;
          if (replace) window.history.replaceState({ tabId, arc: arc || '', path: path || '' }, '', nextUrl);
          else window.history.pushState({ tabId, arc: arc || '', path: path || '' }, '', nextUrl);
        } catch (_) {}
      }
      window.syncUrlNavState = syncUrlNavState;

      function navigateToTab(tabId, opts = {}) {
        if (typeof showTab === 'function') showTab(tabId);
        if (!opts.fromPopState) {
          const arcVal = opts.arc !== undefined ? opts.arc : (tabId === 'sideBySideTab' ? sideState.arcName : '');
          const pathVal = opts.path !== undefined ? opts.path : (tabId === 'sideBySideTab' ? sideState.currentPath : '');
          syncUrlNavState({ tabId, arc: arcVal, path: pathVal, replace: Boolean(opts.replace) });
        }
        if (tabId === 'sideBySideTab') {
          if (opts.arc) {
            openSideBySideArc(opts.arc, opts.gitUrl || '', opts.webUrl || '', {
              path: opts.path || '',
              fromPopState: Boolean(opts.fromPopState),
              autoClone: opts.autoClone !== false
            });
          } else if (sideState.view === 'explorer' && sideState.arcName) {
            renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl, syncResult: sideState.syncResult });
          } else {
            renderSideBySideArcRepoList();
          }
        }
      }
      window.navigateToTab = navigateToTab;

      function mountWorkbenchForTab(tabId) {
        const header = document.getElementById('elabSyncWorkbenchHeader');
        const entriesPane = document.getElementById('elabEntriesPane');
        const footerBar = document.getElementById('elabStickySelectionBar');
        const quickBtn = document.getElementById('openSideBySideQuickBtn');
        const classicMount = document.getElementById('elabftwClassicMount');
        const classicFooterMount = document.getElementById('elabftwClassicFooterMount');
        const sbsHeaderMount = document.getElementById('sideBySideHeaderMount');
        const sbsElabMount = document.getElementById('sideBySideElabMount');
        const sbsFooterMount = document.getElementById('sideBySideFooterMount');

        if (tabId === 'sideBySideTab') {
          if (header && sbsHeaderMount && header.parentElement !== sbsHeaderMount) sbsHeaderMount.appendChild(header);
          if (entriesPane && sbsElabMount && entriesPane.parentElement !== sbsElabMount) sbsElabMount.appendChild(entriesPane);
          if (footerBar && sbsFooterMount && footerBar.parentElement !== sbsFooterMount) sbsFooterMount.appendChild(footerBar);
          if (quickBtn) quickBtn.classList.add('d-none');
          renderSideBySideArcRepoList();
        } else if (tabId === 'elabftwTab') {
          if (classicMount) {
            if (header && header.parentElement !== classicMount) classicMount.appendChild(header);
            if (entriesPane && entriesPane.parentElement !== classicMount) classicMount.appendChild(entriesPane);
          }
          if (footerBar && classicFooterMount && footerBar.parentElement !== classicFooterMount) {
            classicFooterMount.appendChild(footerBar);
          }
          if (quickBtn) quickBtn.classList.remove('d-none');
        }
      }
      window.mountWorkbenchForTab = mountWorkbenchForTab;

      function setSidePaneView(view) {
        sideState.view = view === 'explorer' ? 'explorer' : 'list';
        const listEl = document.getElementById('arcSideListView');
        const expEl = document.getElementById('arcSideExplorerView');
        if (listEl) {
          listEl.classList.toggle('d-none', sideState.view !== 'list');
          listEl.classList.toggle('d-flex', sideState.view === 'list');
        }
        if (expEl) {
          expEl.classList.toggle('d-none', sideState.view !== 'explorer');
          expEl.classList.toggle('d-flex', sideState.view === 'explorer');
        }
      }

      const ARC_URL_CACHE_KEY = 'elab2arc.arcUrlCache.v1';

      function readArcUrlCache() {
        try {
          const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ARC_URL_CACHE_KEY) : '';
          const parsed = raw ? JSON.parse(raw) : {};
          return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
          return {};
        }
      }

      function writeArcUrlCache(map) {
        try {
          if (typeof localStorage === 'undefined') return;
          const entries = Object.entries(map || {});
          const trimmed = entries.length > 500 ? Object.fromEntries(entries.slice(-500)) : (map || {});
          localStorage.setItem(ARC_URL_CACHE_KEY, JSON.stringify(trimmed));
        } catch (_) {}
      }

      function cacheArcUrlEntry({ name, path, pathWithNamespace, gitUrl, webUrl }) {
        const cleanGit = String(gitUrl || '').trim();
        if (!cleanGit || !/^https?:\/\//i.test(cleanGit)) return;
        const cleanWeb = String(webUrl || cleanGit.replace(/\.git$/, '')).trim();
        const slug = cleanGit.split('/').pop().replace(/\.git$/i, '');
        const entry = {
          name: String(name || slug || '').trim(),
          path: String(path || slug || '').trim(),
          http_url_to_repo: cleanGit,
          web_url: cleanWeb
        };
        const cache = readArcUrlCache();
        [entry.name, entry.path, slug, pathWithNamespace].forEach(k => {
          const key = String(k || '').trim().toLowerCase();
          if (key) cache[key] = entry;
        });
        writeArcUrlCache(cache);
      }

      function saveProjectsToUrlCache(projects) {
        if (!Array.isArray(projects) || !projects.length) return;
        const cache = readArcUrlCache();
        for (const p of projects) {
          if (!p || !p.http_url_to_repo) continue;
          const gitUrl = String(p.http_url_to_repo).trim();
          const webUrl = String(p.web_url || gitUrl.replace(/\.git$/, '')).trim();
          const slug = gitUrl.split('/').pop().replace(/\.git$/i, '');
          const entry = {
            name: String(p.name || slug).trim(),
            path: String(p.path || slug).trim(),
            http_url_to_repo: gitUrl,
            web_url: webUrl
          };
          [p.name, p.path, p.path_with_namespace, slug].forEach(k => {
            const key = String(k || '').trim().toLowerCase();
            if (key) cache[key] = entry;
          });
        }
        writeArcUrlCache(cache);
      }

      function hasConfiguredDatahubToken() {
        if (window.TokenStore && typeof window.TokenStore.get === 'function') {
          const t = String(window.TokenStore.get('datahubtoken') || '').trim();
          if (t) return true;
        }
        const tokenEl = document.getElementById('datahubToken');
        return Boolean(tokenEl && String(tokenEl.value || '').trim());
      }

      function findProjectByName(nameOrUrl) {
        const raw = String(nameOrUrl || '').trim();
        const needle = raw.toLowerCase().replace(/\.git$/, '').replace(/\/+$/, '');
        if (!needle) return null;

        const projects = Array.isArray(window.userProjects) ? window.userProjects : [];
        const matchInList = projects.find(p => {
          if (!p) return false;
          const repoUrl = String(p.http_url_to_repo || '').trim().toLowerCase();
          const webUrl = String(p.web_url || '').trim().toLowerCase().replace(/\/+$/, '');
          const slug = repoUrl ? repoUrl.split('/').pop().replace(/\.git$/, '') : '';
          const candidates = [
            String(p.name || '').trim().toLowerCase(),
            String(p.path || '').trim().toLowerCase(),
            String(p.path_with_namespace || '').trim().toLowerCase(),
            slug,
            repoUrl.replace(/\.git$/, ''),
            webUrl
          ].filter(Boolean);
          return candidates.includes(needle);
        });
        if (matchInList) return matchInList;

        // Fallback 1: check rendered #userProjectsTable / #projectListTable DOM rows
        if (typeof document !== 'undefined') {
          const domBtn = Array.from(document.querySelectorAll('#userProjectsTable [data-name][data-url], #projectListTable tr[data-arc-name]'))
            .find(el => {
              const dn = String(el.dataset.name || el.dataset.arcName || '').trim().toLowerCase();
              const du = String(el.dataset.url || el.dataset.arcUrl || '').trim().toLowerCase();
              const slug = du ? du.split('/').pop().replace(/\.git$/, '') : '';
              return dn === needle || slug === needle || du.replace(/\.git$/, '') === needle;
            });
          if (domBtn) {
            const url = String(domBtn.dataset.url || domBtn.dataset.arcUrl || '').trim();
            const name = String(domBtn.dataset.name || domBtn.dataset.arcName || raw).trim();
            const web = String(domBtn.dataset.arcWeb || (url ? url.replace(/\.git$/, '') : '')).trim();
            if (url) return { name, path: name, http_url_to_repo: url, web_url: web };
          }
        }

        // Fallback 2: check non-sensitive local URL cache from previous DataHUB fetches
        const cache = readArcUrlCache();
        if (cache[needle] && cache[needle].http_url_to_repo) {
          return cache[needle];
        }
        return null;
      }
      window.findProjectByName = findProjectByName;

      // Single Source of Truth for committing an ARC selection across ALL UI surfaces
      function commitUnifiedArcSelection({ arcName = '', gitUrl = '', webUrl = '', targetPath = '', arcLabel = '', source = '' } = {}) {
        const cleanName = String(arcName || '').trim();
        const matched = cleanName ? findProjectByName(cleanName) : null;
        const resolvedGitUrl = String(gitUrl || (matched && matched.http_url_to_repo) || '').trim();
        const canonicalName = cleanName || (matched && matched.name) || (resolvedGitUrl ? resolvedGitUrl.split('/').pop().replace(/\.git$/i, '') : '');
        const resolvedWebUrl = String(webUrl || (matched && matched.web_url) || (resolvedGitUrl ? resolvedGitUrl.replace(/\.git$/, '') : '')).trim();
        const resolvedTarget = String(targetPath || (canonicalName ? `${canonicalName}/assays` : '')).trim();
        const resolvedLabel = String(arcLabel || canonicalName).trim();

        const prevKey = sideState.gitUrl || sideState.arcName || '';
        const nextKey = resolvedGitUrl || canonicalName;
        const arcChanged = Boolean(nextKey && prevKey && prevKey.toLowerCase() !== nextKey.toLowerCase()) || (!prevKey && Boolean(nextKey));

        if (canonicalName) sideState.arcName = canonicalName;
        if (resolvedGitUrl) sideState.gitUrl = resolvedGitUrl;
        else if (arcChanged) sideState.gitUrl = '';
        if (resolvedWebUrl) sideState.webUrl = resolvedWebUrl;
        else if (arcChanged) sideState.webUrl = '';
        if (arcChanged) sideState.syncResult = null;

        if (resolvedGitUrl) {
          cacheArcUrlEntry({ name: canonicalName, path: matched?.path, pathWithNamespace: matched?.path_with_namespace, gitUrl: resolvedGitUrl, webUrl: resolvedWebUrl });
        }

        if (arcChanged) {
          notifyArcSelectionChanged(nextKey);
        }

        if (resolvedTarget && typeof setTargetPath === 'function') {
          setTargetPath(resolvedTarget);
        } else {
          const targetInput = document.getElementById('targetPath');
          if (targetInput && resolvedTarget) targetInput.value = resolvedTarget;
        }

        if (window.Elab2ArcState && window.Elab2ArcState.defaultState) {
          window.Elab2ArcState.defaultState.setArcTarget({
            gitUrl: resolvedGitUrl,
            arcInfo: resolvedLabel || 'Please select your ARC',
            targetPath: resolvedTarget
          });
        } else {
          const gitEl = document.getElementById('gitlabInfo');
          const arcEl = document.getElementById('arcInfo');
          if (gitEl) gitEl.textContent = resolvedGitUrl;
          if (arcEl) arcEl.textContent = resolvedLabel || 'Please select your ARC';
        }

        if (window.Elab2ArcRedesign && canonicalName) {
          window.Elab2ArcRedesign.state.selectedArc = {
            name: canonicalName,
            url: resolvedGitUrl,
            webUrl: resolvedWebUrl
          };
          if (typeof window.Elab2ArcRedesign.syncSelectedArcRowHighlight === 'function') {
            window.Elab2ArcRedesign.syncSelectedArcRowHighlight(canonicalName, resolvedGitUrl);
          }
          if (source !== 'redesign-row' && typeof window.Elab2ArcRedesign.updateArcSelectionUI === 'function') {
            window.Elab2ArcRedesign.updateArcSelectionUI();
          }
        }

        return {
          arcName: canonicalName,
          gitUrl: resolvedGitUrl,
          webUrl: resolvedWebUrl,
          targetPath: resolvedTarget,
          arcChanged
        };
      }
      window.commitUnifiedArcSelection = commitUnifiedArcSelection;

      function clearUnifiedArcSelection() {
        sideState.arcName = '';
        sideState.gitUrl = '';
        sideState.webUrl = '';
        sideState.currentPath = '';
        sideState.syncResult = null;
        notifyArcSelectionChanged('');
        const targetInput = document.getElementById('targetPath');
        if (targetInput) targetInput.value = '';
        if (window.Elab2ArcState && window.Elab2ArcState.defaultState) {
          window.Elab2ArcState.defaultState.setArcTarget({ gitUrl: '', arcInfo: 'Please select your ARC', targetPath: '' });
        } else {
          const gitEl = document.getElementById('gitlabInfo');
          const arcEl = document.getElementById('arcInfo');
          if (gitEl) gitEl.textContent = '';
          if (arcEl) arcEl.textContent = 'Please select your ARC';
        }
        if (sideState.view === 'explorer') {
          setSidePaneView('list');
        }
        renderSideBySideArcRepoList();
      }
      window.clearUnifiedArcSelection = clearUnifiedArcSelection;

      async function resolveActiveArcTarget({ arcNameHint = '', allowRemoteFetch = true } = {}) {
        const urlNav = parseUrlNavState(typeof window !== 'undefined' ? window.location.href : '');
        const arcInfoRaw = (document.getElementById('arcInfo')?.textContent || '').trim();
        const arcInfoName = (arcInfoRaw && !arcInfoRaw.includes('Please select')) ? arcInfoRaw.split('/').filter(Boolean)[0] : '';
        const targetPathRaw = (document.getElementById('targetPath')?.value || '').trim();
        const targetFirstSeg = targetPathRaw ? targetPathRaw.split('/').filter(Boolean)[0] : '';

        const candidateName = String(
          arcNameHint || sideState.arcName || urlNav.arc || arcInfoName || targetFirstSeg || ''
        ).trim();

        const domGitUrl = (document.getElementById('gitlabInfo')?.textContent || '').trim();
        const validDomGitUrl = (domGitUrl && !domGitUrl.includes('Please select') && /^https?:\/\//i.test(domGitUrl)) ? domGitUrl : '';
        const redesignUrl = String(window.Elab2ArcRedesign?.state?.selectedArc?.url || '').trim();
        const validRedesignUrl = /^https?:\/\//i.test(redesignUrl) ? redesignUrl : '';

        let matched = candidateName ? findProjectByName(candidateName) : null;
        let resolvedGitUrl = validDomGitUrl || sideState.gitUrl || validRedesignUrl || (matched && matched.http_url_to_repo) || '';
        let resolvedName = candidateName || (matched && matched.name) || (resolvedGitUrl ? resolvedGitUrl.split('/').pop().replace(/\.git$/i, '') : '');
        let resolvedWebUrl = sideState.webUrl || (matched && matched.web_url) || (resolvedGitUrl ? resolvedGitUrl.replace(/\.git$/, '') : '');

        // If we have an ARC name (e.g. from ?tab=sidebyside&arc=elab2arc_test) but no gitUrl yet, resolve asynchronously!
        if (resolvedName && !resolvedGitUrl && allowRemoteFetch && hasConfiguredDatahubToken()) {
          if (window._arcProjectsLoadingPromise) {
            try { await window._arcProjectsLoadingPromise; } catch (_) {}
            matched = findProjectByName(resolvedName);
            if (matched && matched.http_url_to_repo) {
              resolvedGitUrl = matched.http_url_to_repo;
              resolvedWebUrl = matched.web_url || resolvedGitUrl.replace(/\.git$/, '');
            }
          }
          if (!resolvedGitUrl && typeof window.updateARCList === 'function') {
            try {
              await window.updateARCList(resolvedName);
            } catch (_) {}
            matched = findProjectByName(resolvedName);
            if (matched && matched.http_url_to_repo) {
              resolvedGitUrl = matched.http_url_to_repo;
              resolvedWebUrl = matched.web_url || resolvedGitUrl.replace(/\.git$/, '');
            }
          }
        }

        if (resolvedName && resolvedGitUrl) {
          const committed = commitUnifiedArcSelection({
            arcName: resolvedName,
            gitUrl: resolvedGitUrl,
            webUrl: resolvedWebUrl,
            source: 'resolve'
          });
          return { ok: true, ...committed };
        }

        if (resolvedName) {
          const clonedInMemfs = Boolean(typeof fs !== 'undefined' && fs && fs.existsSync(`./${resolvedName}`));
          if (clonedInMemfs) {
            commitUnifiedArcSelection({ arcName: resolvedName, gitUrl: '', webUrl: '', source: 'resolve-memfs' });
            return { ok: true, arcName: resolvedName, gitUrl: '', webUrl: '', alreadyCloned: true };
          }
          if (!hasConfiguredDatahubToken()) {
            return {
              ok: false,
              reason: 'missing_token',
              arcName: resolvedName,
              message: `ARC "${resolvedName}" is selected, but no DataHUB token is configured yet. Add your DataHUB token in the Tokens tab to clone and explore it.`
            };
          }
          return {
            ok: false,
            reason: 'not_found',
            arcName: resolvedName,
            message: `ARC "${resolvedName}" could not be found in your accessible DataHUB repositories. Verify the ARC name or pick an ARC from the list.`
          };
        }

        return {
          ok: false,
          reason: 'no_arc',
          arcName: '',
          message: 'No ARC selected. Please select an ARC repository first.'
        };
      }
      window.resolveActiveArcTarget = resolveActiveArcTarget;

      function renderSideBySideArcRepoList() {
        const tbody = document.getElementById('arcSideRepoTableBody');
        const countBadge = document.getElementById('arcSideRepoCountBadge');
        if (!tbody) return;
        const searchEl = document.getElementById('arcSideRepoSearch');
        const q = String((searchEl && searchEl.value) || '').trim().toLowerCase();
        const projects = (Array.isArray(window.userProjects) ? window.userProjects : [])
          .filter(p => p && p.name && !String(p.name).includes('deletion_scheduled'));
        const filtered = q
          ? projects.filter(p =>
              String(p.name || '').toLowerCase().includes(q) ||
              String(p.namespace?.full_path || p.namespace?.name || '').toLowerCase().includes(q))
          : projects;
        if (countBadge) {
          countBadge.textContent = `${filtered.length} ARC${filtered.length === 1 ? '' : 's'}`;
        }
        if (!filtered.length) {
          tbody.innerHTML = `<tr><td colspan="2" class="text-muted small py-3 text-center">${
            projects.length
              ? `No ARCs match "${escapeSyncHtml(q)}".`
              : `No ARC repositories loaded yet. Add a DataHUB token in the <a href="?tab=token" onclick="event.preventDefault(); navigateToTab('tokenTab');">Tokens tab</a>.`
          }</td></tr>`;
          return;
        }
        const selectedArc = sideState.arcName || resolveGitRootFromArcInfo() || '';
        tbody.innerHTML = filtered.map(p => {
          const name = String(p.name || '');
          const owner = String(p.namespace?.name || p.namespace?.full_path || '').trim();
          const vis = String(p.visibility || 'private');
          const gitUrl = String(p.http_url_to_repo || '');
          const webUrl = String(p.web_url || (gitUrl ? gitUrl.replace(/\.git$/, '') : ''));
          const isSel = selectedArc && selectedArc.toLowerCase() === name.toLowerCase();
          return `<tr class="arc-side-repo-row${isSel ? ' is-selected-arc' : ''}" data-arc-name="${escapeSyncHtml(name)}" data-arc-url="${escapeSyncHtml(gitUrl)}" data-arc-web="${escapeSyncHtml(webUrl)}">
            <td>
              <div class="arc-side-repo-name-cell">
                <div class="min-w-0">
                  <div class="fw-semibold small text-truncate">📦 ${escapeSyncHtml(name)}</div>
                  ${owner ? `<div class="text-muted" style="font-size:0.72rem;">${escapeSyncHtml(owner)}</div>` : ''}
                </div>
                <button type="button" class="arc-side-open-btn flex-shrink-0" data-open-arc="${escapeSyncHtml(name)}">Open &rarr;</button>
              </div>
            </td>
            <td class="text-end">
              <span class="badge bg-light text-secondary border fw-normal">${escapeSyncHtml(vis)}</span>
            </td>
          </tr>`;
        }).join('');
      }
      window.renderSideBySideArcRepoList = renderSideBySideArcRepoList;

      function formatExplorerSize(bytes) {
        const n = Number(bytes) || 0;
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / (1024 * 1024)).toFixed(1)} MB`;
      }

      function fileIconForName(fname) {
        const low = String(fname || '').toLowerCase();
        if (low.endsWith('.xlsx') || low.endsWith('.xls') || low.endsWith('.csv') || low.endsWith('.tsv')) return '📊';
        if (low.endsWith('.md') || low.endsWith('.txt')) return '📝';
        if (low.endsWith('.json') || low.endsWith('.yml') || low.endsWith('.yaml')) return '🔧';
        if (/\.(png|jpg|jpeg|gif|svg|webp)$/i.test(low)) return '🖼️';
        return '📄';
      }

      function previewArcExplorerFile(arcName, relFilePath) {
        const wrap = document.getElementById('arcExplorerFilePreview');
        const titleEl = document.getElementById('arcExplorerPreviewTitle');
        const codeEl = document.getElementById('arcExplorerPreviewCode');
        if (!wrap || !codeEl || typeof fs === 'undefined' || !fs) return;
        const full = `./${arcName}/${relFilePath}`;
        if (!fs.existsSync(full)) return;
        if (titleEl) titleEl.textContent = `📄 ${relFilePath}`;
        const isText = /\.(md|markdown|txt|json|yml|yaml|csv|tsv|xml|html|htm|js|py|sh|cwl)$/i.test(relFilePath);
        if (!isText) {
          let sz = 0;
          try { sz = fs.statSync(full).size || 0; } catch (_) {}
          codeEl.textContent = `Binary file (${formatExplorerSize(sz)}). Use the full File Explorer (⛶) to download or inspect Excel sheets.`;
        } else {
          try {
            const raw = fs.readFileSync(full, 'utf8');
            const text = typeof raw === 'string' ? raw : new TextDecoder('utf-8').decode(raw);
            codeEl.textContent = text.length > 16000 ? (text.slice(0, 16000) + '\n\n… (truncated at 16 KB)') : text;
          } catch (err) {
            codeEl.textContent = `Could not read file: ${err?.message || err}`;
          }
        }
        wrap.classList.remove('d-none');
      }
      window.previewArcExplorerFile = previewArcExplorerFile;

      function renderExplorerBreadcrumb(arcName, relPath) {
        const bc = document.getElementById('arcExplorerBreadcrumb');
        const upBtn = document.getElementById('arcExplorerUpBtn');
        if (!bc) return;
        const parts = sanitizeExplorerPath(relPath).split('/').filter(Boolean);
        if (upBtn) upBtn.classList.toggle('d-none', parts.length === 0);
        const crumbs = [
          `<button type="button" class="arc-explorer-crumb${parts.length === 0 ? ' is-current' : ''}" data-crumb-path="">📦 ${escapeSyncHtml(arcName)}</button>`
        ];
        let acc = '';
        parts.forEach((seg, idx) => {
          acc = acc ? `${acc}/${seg}` : seg;
          const isLast = idx === parts.length - 1;
          crumbs.push('<span class="text-muted">/</span>');
          crumbs.push(`<button type="button" class="arc-explorer-crumb${isLast ? ' is-current' : ''}" data-crumb-path="${escapeSyncHtml(acc)}">${escapeSyncHtml(seg)}</button>`);
        });
        bc.innerHTML = crumbs.join('');
      }

      function navigateArcExplorerPath(relPath, opts = {}) {
        if (!sideState.arcName) return;
        const clean = sanitizeExplorerPath(relPath);
        sideState.currentPath = clean;
        const previewEl = document.getElementById('arcExplorerFilePreview');
        if (previewEl) previewEl.classList.add('d-none');
        if (!opts.fromPopState) {
          syncUrlNavState({ tabId: 'sideBySideTab', arc: sideState.arcName, path: clean, replace: Boolean(opts.replace) });
        }
        renderSideBySideArcPane({
          arcName: sideState.arcName,
          gitUrl: sideState.gitUrl,
          syncResult: sideState.syncResult
        });
      }
      window.navigateArcExplorerPath = navigateArcExplorerPath;

      function navigateArcExplorerUp() {
        const parts = sanitizeExplorerPath(sideState.currentPath).split('/').filter(Boolean);
        if (parts.length === 0) return;
        parts.pop();
        navigateArcExplorerPath(parts.join('/'));
      }
      window.navigateArcExplorerUp = navigateArcExplorerUp;

      function exitSideBySideArcExplorer(opts = {}) {
        sideState.currentPath = '';
        const previewEl = document.getElementById('arcExplorerFilePreview');
        if (previewEl) previewEl.classList.add('d-none');
        setSidePaneView('list');
        renderSideBySideArcRepoList();
        if (!opts.fromPopState) {
          syncUrlNavState({ tabId: 'sideBySideTab', arc: '', path: '', replace: Boolean(opts.replace) });
        }
      }
      window.exitSideBySideArcExplorer = exitSideBySideArcExplorer;

      async function openSideBySideArc(arcName, gitUrl = '', webUrl = '', opts = {}) {
        const cleanName = String(arcName || '').trim();
        if (!cleanName) {
          exitSideBySideArcExplorer(opts);
          return;
        }
        const committed = commitUnifiedArcSelection({
          arcName: cleanName,
          gitUrl,
          webUrl,
          targetPath: `${cleanName}/assays`,
          arcLabel: cleanName,
          source: 'side-by-side'
        });
        const resolvedName = committed.arcName || cleanName;
        const resolvedGitUrl = committed.gitUrl || '';
        sideState.currentPath = sanitizeExplorerPath(opts.path || '');

        setSidePaneView('explorer');
        if (!opts.fromPopState) {
          syncUrlNavState({
            tabId: 'sideBySideTab',
            arc: resolvedName,
            path: sideState.currentPath,
            replace: Boolean(opts.replace)
          });
        }
        await renderSideBySideArcPane({ arcName: resolvedName, gitUrl: resolvedGitUrl, syncResult: sideState.syncResult });

        // Auto-clone & analyze updates on ARC selection if not yet cloned and DataHUB token is present
        const inspected = await inspectClonedArcContents(resolvedName);
        if (opts.autoClone !== false && !inspected.cloned && resolvedGitUrl && hasConfiguredDatahubToken() && typeof checkArcForChanges === 'function') {
          checkArcForChanges({ inlineWorkbench: true, arcName: resolvedName });
        }
      }
      window.openSideBySideArc = openSideBySideArc;

      function applySideBySideUrlState(navState, opts = {}) {
        if (!navState) return;
        if (navState.arc) {
          openSideBySideArc(navState.arc, '', '', {
            path: navState.path || '',
            fromPopState: Boolean(opts.fromPopState),
            autoClone: opts.autoClone !== false
          });
        } else {
          exitSideBySideArcExplorer({ fromPopState: Boolean(opts.fromPopState) });
        }
      }
      window.applySideBySideUrlState = applySideBySideUrlState;

      async function renderSideBySideArcPane({ arcName = '', gitUrl = '', syncResult = null, cloned = false, error = '' } = {}) {
        const titleEl = document.getElementById('arcSidePaneTitle');
        const badgeEl = document.getElementById('arcSidePaneStatusBadge');
        const bodyEl = document.getElementById('arcSidePaneBody');
        const metaEl = document.getElementById('arcSideCommitMeta');
        const browseBtn = document.getElementById('arcSideBrowseFilesBtn');
        const webBtn = document.getElementById('arcSideOpenWebBtn');
        const fairBtn = document.getElementById('arcSideFairBtn');
        const selChangedBtn = document.getElementById('arcSideSelectChangedBtn');
        const statMod = document.getElementById('arcStatModified');
        const statSync = document.getElementById('arcStatSynced');
        const statNew = document.getElementById('arcStatNew');
        if (!bodyEl) return;

        if (syncResult) sideState.syncResult = syncResult;
        const effectiveSync = syncResult || sideState.syncResult;

        const hasArc = Boolean(arcName);
        if (browseBtn) browseBtn.disabled = !hasArc;
        if (fairBtn) fairBtn.disabled = !hasArc;
        if (webBtn) {
          const webUrl = sideState.webUrl || (gitUrl ? String(gitUrl).replace(/\.git$/, '') : '');
          webBtn.disabled = !webUrl;
          webBtn.dataset.url = webUrl || '';
        }

        if (!hasArc) {
          setSidePaneView('list');
          renderSideBySideArcRepoList();
          if (statMod) statMod.textContent = '0';
          if (statSync) statSync.textContent = '0';
          if (statNew) statNew.textContent = '0';
          if (selChangedBtn) selChangedBtn.classList.add('d-none');
          applyInlineSyncBadges({});
          return;
        }

        if (titleEl) titleEl.textContent = `📦 ${arcName}`;
        renderExplorerBreadcrumb(arcName, sideState.currentPath);

        if (error) {
          if (badgeEl) {
            badgeEl.className = 'badge bg-danger-subtle text-danger border fw-normal flex-shrink-0';
            badgeEl.textContent = 'Check failed';
          }
          if (metaEl) metaEl.textContent = 'Could not analyze ARC.';
          bodyEl.innerHTML = `<div class="alert alert-danger py-2 px-3 small mb-0">${escapeSyncHtml(error)}</div>`;
          return;
        }

        const inspected = await inspectClonedArcContents(arcName);
        const isCloned = Boolean(cloned || inspected.cloned);
        if (badgeEl) {
          if (isCloned) {
            badgeEl.className = 'badge bg-success-subtle text-success border fw-normal flex-shrink-0';
            badgeEl.textContent = inspected.commitSha ? `HEAD ${inspected.commitSha}` : 'Cloned';
          } else {
            badgeEl.className = 'badge bg-secondary-subtle text-secondary border fw-normal flex-shrink-0';
            badgeEl.textContent = 'Not cloned';
          }
        }

        const rows = (effectiveSync && Array.isArray(effectiveSync.rows)) ? effectiveSync.rows : [];
        const statusMap = {};
        const rowByTarget = {};
        let modCount = 0;
        let syncedCount = 0;
        let newCount = 0;

        for (const r of rows) {
          const key = `${String(r.type || 'experiment').toLowerCase()}:${r.id}`;
          statusMap[key] = r.status;
          if (r.record && r.record.target) {
            rowByTarget[String(r.record.target).replace(/^\/+/, '')] = r;
          }
          if (r.status === 'changed') modCount++;
          else if (r.status === 'unchanged') syncedCount++;
          else if (r.status === 'new') newCount++;
        }

        if (rows.length > 0) {
          applyInlineSyncBadges(statusMap);
          if (window.Elab2ArcRedesign && typeof window.Elab2ArcRedesign.updateAlreadyConvertedUI === 'function') {
            window.Elab2ArcRedesign.updateAlreadyConvertedUI({ unchangedCount: syncedCount, arcName });
          }
        }
        if (statMod) statMod.textContent = String(modCount);
        if (statSync) statSync.textContent = String(syncedCount);
        if (statNew) statNew.textContent = String(newCount);

        const needSyncCount = rows.filter(r => r.needsConversion).length;
        if (selChangedBtn) {
          selChangedBtn.classList.toggle('d-none', needSyncCount === 0);
          selChangedBtn.textContent = `Select ${needSyncCount} modified & new`;
        }

        if (!isCloned && rows.length === 0) {
          const hasToken = hasConfiguredDatahubToken();
          const effectiveGitUrl = gitUrl || sideState.gitUrl || (findProjectByName(arcName)?.http_url_to_repo) || '';
          const isResolvingFromDatahub = Boolean(!effectiveGitUrl && hasToken && window._arcProjectsLoadingPromise);

          if (isResolvingFromDatahub) {
            if (metaEl) metaEl.textContent = 'Resolving ARC repository from DataHUB…';
            bodyEl.innerHTML = `<div class="border rounded p-3 bg-light small">
              <div class="d-flex align-items-center gap-2 mb-1">
                <span class="spinner-border spinner-border-sm text-primary" role="status" aria-hidden="true"></span>
                <span class="fw-semibold">Resolving ARC: <code>${escapeSyncHtml(arcName)}</code></span>
              </div>
              <p class="text-muted mb-0">Loading your DataHUB repository list so we can clone and open <code>${escapeSyncHtml(arcName)}</code> automatically…</p>
            </div>`;
            return;
          }

          if (!hasToken && !effectiveGitUrl) {
            if (metaEl) metaEl.textContent = 'DataHUB token needed to clone ARC.';
            bodyEl.innerHTML = `<div class="border rounded p-3 bg-light small">
              <div class="fw-semibold mb-1">ARC selected: <code>${escapeSyncHtml(arcName)}</code></div>
              <p class="text-muted mb-2">Add your DataHUB token in the <strong>Tokens</strong> tab so Elab2ARC can resolve and clone <code>${escapeSyncHtml(arcName)}</code> into browser memory.</p>
              <div class="d-flex flex-wrap gap-2">
                <button type="button" class="btn btn-sm btn-primary" onclick="navigateToTab('tokenTab')">🔑 Open Tokens Tab</button>
                <button type="button" class="btn btn-sm btn-outline-secondary" onclick="window.exitSideBySideArcExplorer && window.exitSideBySideArcExplorer()">← Choose Another ARC</button>
              </div>
            </div>`;
            return;
          }

          if (metaEl) metaEl.textContent = effectiveGitUrl ? 'Ready to clone & explore ARC.' : 'ARC selected via URL — click Check to resolve & clone.';
          bodyEl.innerHTML = `<div class="border rounded p-3 bg-light small">
            <div class="fw-semibold mb-1">ARC selected: <code>${escapeSyncHtml(arcName)}</code></div>
            <p class="text-muted mb-2">Click <strong>🔄 Clone &amp; Explore ARC Now</strong> to clone this ARC into browser memory, browse its folders like a file explorer, and compare against your eLabFTW entries.</p>
            <button type="button" class="btn btn-sm elab-check-changes-cta" id="arcSideCloneNowBtn" data-arc-name="${escapeSyncHtml(arcName)}">
              🔄 Clone &amp; Explore ARC Now
            </button>
          </div>`;
          const cloneNowBtn = bodyEl.querySelector('#arcSideCloneNowBtn');
          if (cloneNowBtn) {
            cloneNowBtn.addEventListener('click', () => {
              checkArcForChanges({ inlineWorkbench: true, arcName });
            });
          }
          return;
        }

        const commitSummary = inspected.commitSha
          ? `HEAD ${inspected.commitSha}${inspected.commitDate ? ` (${inspected.commitDate})` : ''} · ${inspected.assays.length} assay(s), ${inspected.studies.length} study(ies)`
          : `${inspected.assays.length} assay(s), ${inspected.studies.length} study(ies) in browser memfs`;
        if (metaEl) metaEl.textContent = commitSummary;

        // Build lookup map of assay/study sync info for badges inside the file explorer
        const syncMetaByRel = {};
        for (const item of [...inspected.assays, ...inspected.studies]) {
          syncMetaByRel[item.relPath] = item;
        }

        // Render interactive File Explorer directory contents for sideState.currentPath
        const curRel = sanitizeExplorerPath(sideState.currentPath);
        const dirPath = curRel ? `./${arcName}/${curRel}` : `./${arcName}`;
        let entries = [];
        if (typeof fs !== 'undefined' && fs && fs.existsSync(dirPath)) {
          try {
            const names = (fs.readdirSync(dirPath) || []).filter(n => n && n !== '.git');
            entries = names.map(name => {
              const full = `${dirPath}/${name}`;
              const rel = curRel ? `${curRel}/${name}` : name;
              let isDir = false;
              let size = 0;
              let childCount = 0;
              try {
                const st = fs.statSync(full);
                isDir = Boolean(st && typeof st.isDirectory === 'function' && st.isDirectory());
                size = Number(st?.size || 0);
                if (isDir) {
                  childCount = (fs.readdirSync(full) || []).filter(c => c && !c.startsWith('.')).length;
                }
              } catch (_) {}
              return { name, rel, isDir, size, childCount };
            });
          } catch (_) {}
        }
        entries.sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name);
        });

        const explorerHtml = entries.length
          ? entries.map(ent => {
              const sm = syncMetaByRel[ent.rel];
              const matchedRow = rowByTarget[ent.rel] || (sm && sm.entryId ? rows.find(r => String(r.id) === String(sm.entryId)) : null);
              const status = matchedRow ? matchedRow.status : (sm ? 'unchanged' : '');
              const badgeHtml = status === 'changed'
                ? '<span class="badge bg-warning text-dark">Modified</span>'
                : (status === 'unchanged'
                  ? '<span class="badge bg-success-subtle text-success border">Synced</span>'
                  : (status === 'new' ? '<span class="badge bg-info text-dark">New</span>' : ''));
              const subParts = [];
              if (ent.isDir) subParts.push(`${ent.childCount} item${ent.childCount === 1 ? '' : 's'}`);
              else subParts.push(formatExplorerSize(ent.size));
              if (sm && sm.entryId) subParts.push(`eLab #${sm.entryId}`);
              if (sm && sm.convertedAt) subParts.push(`pushed ${sm.convertedAt}`);
              if (matchedRow && Array.isArray(matchedRow.changes) && matchedRow.changes.length) {
                subParts.push(matchedRow.changes.slice(0, 2).map(c => c.label || c.path || c.type).join(', '));
              }
              const linkBtn = (sm && sm.entryId)
                ? `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1" style="font-size:0.7rem;" data-highlight-type="${escapeSyncHtml(sm.entryType || 'experiment')}" data-highlight-id="${escapeSyncHtml(sm.entryId)}" title="Highlight matching eLabFTW entry">← eLab</button>`
                : '';
              return `<div class="arc-explorer-row${status ? ` status-${escapeSyncHtml(status)}` : ''}" data-explorer-kind="${ent.isDir ? 'dir' : 'file'}" data-explorer-path="${escapeSyncHtml(ent.rel)}">
                <div class="min-w-0">
                  <div class="arc-side-card-path">${ent.isDir ? '📁' : fileIconForName(ent.name)} ${escapeSyncHtml(ent.name)}${ent.isDir ? '/' : ''}</div>
                  <div class="arc-side-card-sub">${escapeSyncHtml(subParts.join(' · '))}</div>
                </div>
                <div class="d-flex align-items-center gap-1 flex-shrink-0">
                  ${badgeHtml}
                  ${linkBtn}
                  ${ent.isDir ? '<span class="text-muted small">›</span>' : ''}
                </div>
              </div>`;
            }).join('')
          : `<div class="text-muted small py-2">Empty folder (<code>${escapeSyncHtml(curRel || '/')}</code>).</div>`;

        // At ARC root, also show eLabFTW entries not yet in the ARC
        const newEntries = !curRel ? rows.filter(r => r.status === 'new') : [];
        const newSectionHtml = newEntries.length
          ? `<div class="arc-side-group mt-3 mb-0">
              <div class="arc-side-group-title"><span>Not in ARC yet (${newEntries.length})</span></div>
              ${newEntries.slice(0, 8).map(r => `
                <div class="arc-side-card status-new" data-elab-type="${escapeSyncHtml(r.type || 'experiment')}" data-elab-id="${escapeSyncHtml(r.id)}">
                  <div class="min-w-0">
                    <div class="arc-side-card-path">${escapeSyncHtml(r.title || `${r.type} #${r.id}`)}</div>
                    <div class="arc-side-card-sub">eLab ${escapeSyncHtml(r.type)} #${escapeSyncHtml(r.id)} · Ready to convert</div>
                  </div>
                  <span class="badge bg-info-subtle text-info-emphasis border">New</span>
                </div>`).join('')}
            </div>`
          : '';

        bodyEl.innerHTML = `<div class="arc-explorer-list">${explorerHtml}</div>${newSectionHtml}`;
      }
      window.renderSideBySideArcPane = renderSideBySideArcPane;

      function syncSideBySideArcPaneForSelection(arcName, gitUrl) {
        renderSideBySideArcRepoList();
        if (sideState.view === 'explorer' && arcName && sideState.arcName === arcName) {
          renderSideBySideArcPane({ arcName, gitUrl, syncResult: sideState.syncResult });
        }
      }
      window.syncSideBySideArcPaneForSelection = syncSideBySideArcPaneForSelection;

      async function hydratePendingSideBySideArc() {
        const urlNav = parseUrlNavState(typeof window !== 'undefined' ? window.location.href : '');
        const pendingArc = sideState.arcName || (urlNav.tabId === 'sideBySideTab' ? urlNav.arc : '');
        if (!pendingArc) return;

        const matched = findProjectByName(pendingArc);
        if (matched && matched.http_url_to_repo) {
          const hadGitUrl = Boolean(sideState.gitUrl);
          commitUnifiedArcSelection({
            arcName: matched.name || pendingArc,
            gitUrl: matched.http_url_to_repo,
            webUrl: matched.web_url || matched.http_url_to_repo.replace(/\.git$/, ''),
            source: 'hydrate'
          });
          if (sideState.view === 'explorer') {
            await renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl, syncResult: sideState.syncResult });
            const inspected = await inspectClonedArcContents(sideState.arcName);
            if (!hadGitUrl && !inspected.cloned && !syncCheckRunning && hasConfiguredDatahubToken() && typeof checkArcForChanges === 'function') {
              checkArcForChanges({ inlineWorkbench: true, arcName: sideState.arcName });
            }
          }
        } else if (sideState.view === 'explorer' && !sideState.gitUrl) {
          // Re-render pane so loading spinner transitions cleanly to actionable state once DataHUB finishes
          await renderSideBySideArcPane({ arcName: pendingArc, gitUrl: '', syncResult: sideState.syncResult });
        }
      }
      window.hydratePendingSideBySideArc = hydratePendingSideBySideArc;

      function syncSideBySideArcSelector() {
        if (Array.isArray(window.userProjects) && window.userProjects.length) {
          saveProjectsToUrlCache(window.userProjects);
        }
        renderSideBySideArcRepoList();
        hydratePendingSideBySideArc();
      }
      window.syncSideBySideArcSelector = syncSideBySideArcSelector;

      function bindWorkbenchEvents() {
        // Column Picker checkboxes
        const colMenu = document.getElementById('elabColumnPickerMenu');
        if (colMenu && !colMenu.dataset.bound) {
          colMenu.dataset.bound = '1';
          colMenu.addEventListener('change', (e) => {
            const cb = e.target.closest('.elab-col-toggle');
            if (cb && cb.dataset.colKey) {
              setElabColumnVisible(cb.dataset.colKey, cb.checked);
            }
          });
        }
        // Quick Column Chips
        const colChips = document.getElementById('elabColumnChips');
        if (colChips && !colChips.dataset.bound) {
          colChips.dataset.bound = '1';
          colChips.addEventListener('click', (e) => {
            const chip = e.target.closest('.elab-col-chip');
            if (!chip || !chip.dataset.colKey) return;
            const isActive = chip.classList.contains('active');
            setElabColumnVisible(chip.dataset.colKey, !isActive);
          });
        }
        // Side-by-Side Right Pane View 1: ARC repo search filter & click-to-open
        const repoSearch = document.getElementById('arcSideRepoSearch');
        if (repoSearch && !repoSearch.dataset.bound) {
          repoSearch.dataset.bound = '1';
          repoSearch.addEventListener('input', () => renderSideBySideArcRepoList());
        }
        const repoTbody = document.getElementById('arcSideRepoTableBody');
        if (repoTbody && !repoTbody.dataset.bound) {
          repoTbody.dataset.bound = '1';
          repoTbody.addEventListener('click', (e) => {
            const row = e.target.closest('tr.arc-side-repo-row');
            if (!row || !row.dataset.arcName) return;
            openSideBySideArc(row.dataset.arcName, row.dataset.arcUrl || '', row.dataset.arcWeb || '', { path: '', autoClone: true });
          });
        }
        // Side-by-Side Right Pane View 2: Breadcrumb navigation
        const bcEl = document.getElementById('arcExplorerBreadcrumb');
        if (bcEl && !bcEl.dataset.bound) {
          bcEl.dataset.bound = '1';
          bcEl.addEventListener('click', (e) => {
            const btn = e.target.closest('.arc-explorer-crumb');
            if (!btn || btn.classList.contains('is-current')) return;
            navigateArcExplorerPath(btn.dataset.crumbPath || '');
          });
        }
        // Side-by-Side Right Pane View 2: Folder drill-down, File preview & eLab row highlight
        const sideBody = document.getElementById('arcSidePaneBody');
        if (sideBody && !sideBody.dataset.bound) {
          sideBody.dataset.bound = '1';
          sideBody.addEventListener('click', (e) => {
            const hlBtn = e.target.closest('[data-highlight-id]');
            if (hlBtn) {
              e.stopPropagation();
              highlightElabRowByKey(hlBtn.dataset.highlightType, hlBtn.dataset.highlightId);
              return;
            }
            const expRow = e.target.closest('.arc-explorer-row');
            if (expRow) {
              const kind = expRow.dataset.explorerKind;
              const rel = expRow.dataset.explorerPath || '';
              if (kind === 'dir') navigateArcExplorerPath(rel);
              else if (kind === 'file') previewArcExplorerFile(sideState.arcName, rel);
              return;
            }
            const card = e.target.closest('.arc-side-card[data-elab-id]');
            if (card && card.dataset.elabId) {
              highlightElabRowByKey(card.dataset.elabType, card.dataset.elabId);
            }
          });
        }
        // Keep inline Select/Selected pill styles in sync with checkbox changes
        const elabTbody = document.getElementById('elabTable');
        if (elabTbody && !elabTbody.dataset.inlinePillBound) {
          elabTbody.dataset.inlinePillBound = '1';
          elabTbody.addEventListener('change', () => syncElabInlineSelectionStyles());
          if (typeof MutationObserver !== 'undefined') {
            new MutationObserver(() => syncElabInlineSelectionStyles()).observe(elabTbody, { childList: true });
          }
        }
        // Browser Back / Forward popstate synchronization for ?tab=...&arc=...&path=...
        if (typeof window !== 'undefined' && !window.__elab2arcPopstateBound) {
          window.__elab2arcPopstateBound = true;
          window.addEventListener('popstate', () => {
            const nav = parseUrlNavState(window.location.href);
            navigateToTab(nav.tabId, {
              arc: nav.arc,
              path: nav.path,
              fromPopState: true,
              autoClone: false
            });
          });
        }
        // Wrap Elab2ArcState.defaultState.setArcTarget so ANY ARC change resets viewArcBtn & syncs side pane
        if (window.Elab2ArcState && window.Elab2ArcState.defaultState && !window.Elab2ArcState.defaultState.__viewArcResetWrapped) {
          const st = window.Elab2ArcState.defaultState;
          const origSet = st.setArcTarget.bind(st);
          st.setArcTarget = function (payload) {
            const gitUrl = (payload && payload.gitUrl) || '';
            const arcInfo = (payload && payload.arcInfo) || '';
            const isCleared = !gitUrl && (!arcInfo || /please select/i.test(arcInfo));
            const nextKey = isCleared ? '' : (gitUrl || String(arcInfo).split('/')[0]);
            notifyArcSelectionChanged(nextKey);
            const res = origSet(payload);
            const arcName = isCleared ? '' : String(arcInfo || '').split('/').filter(Boolean)[0];
            syncSideBySideArcPaneForSelection(arcName, gitUrl);
            return res;
          };
          st.__viewArcResetWrapped = true;
        }
      }

      const bootWorkbench = () => {
        bindWorkbenchEvents();
        applyElabColumnPrefs();
        syncElabInlineSelectionStyles();
        renderSideBySideArcRepoList();
        syncAdvancedReadmeUI();
        const savedProvider = (typeof localStorage !== 'undefined' && localStorage.getItem('llmApiProvider')) || 'dataplan';
        if (typeof window.updateProviderVisibility === 'function') {
          window.updateProviderVisibility(savedProvider);
        }
        const initialNav = parseUrlNavState(window.location.href);
        if (initialNav.tabId === 'sideBySideTab') {
          showTab('sideBySideTab');
          applySideBySideUrlState(initialNav, { fromPopState: true, autoClone: true });
        }
      };

      if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', bootWorkbench);
        } else {
          bootWorkbench();
        }
      }
    })();
