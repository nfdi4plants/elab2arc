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
    // PROXY CONFIGURATION WITH FALLBACK (delegated to pure Elab2ArcHttpProxy)
    // =============================================================================
    const _httpProxyClient = window.Elab2ArcHttpProxy.createHttpProxyClient({
      origin: window.location.origin,
      fetchFn: (url, init) => fetch(url, init),
      getCustomGitProxy: () => {
        try { return localStorage.getItem('gitProxyURL'); } catch (_) { return null; }
      },
      onSwitchToBackup: (proxyType) => {
        showWarningToast(proxyType === 'cors' ? 'Switched to backup CORS proxy' : 'Switched to backup Git proxy');
      }
    });
    const proxyConfig = _httpProxyClient.proxyConfig;

    // Log CORS info message at application startup
    console.info('%c[elab2arc] Note: CORS errors in the console are normal and expected. The application automatically falls back to using a CORS proxy when direct access is blocked.', 'color: #888; font-style: italic;');

    function getCorsProxy() {
      return _httpProxyClient.getCorsProxy();
    }
    // Exposed so git-lfs-service.js (which loads before this file - see
    // index.html's script order) can read the current proxy lazily at call time.
    window.getCorsProxy = getCorsProxy;

    function getCorsProxyNoTrailingSlash() {
      return _httpProxyClient.getCorsProxyNoTrailingSlash();
    }

    function getGitProxy() {
      return _httpProxyClient.getGitProxy();
    }

    function switchToBackupProxy(proxyType) {
      return _httpProxyClient.switchToBackupProxy(proxyType);
    }

    async function fetchWithProxyFallback(url, options = {}) {
      return _httpProxyClient.fetchWithProxyFallback(url, options);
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

    // Convenience functions for different toast types (exposed for modular services)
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
    window.showSuccessToast = showSuccessToast;
    window.showErrorToast = showErrorToast;
    window.showWarningToast = showWarningToast;
    window.showInfoToast = showInfoToast;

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
     * @param {string} cacheKey - Key for caching (composite instance|entryType|id or legacy elabid)
     * @param {string} assayId - Formatted assay ID
     * @param {string} title - Experiment title
     * @param {{ entryType?: string, instance?: string, contentHash?: string, markdown?: string }} [meta] - Entry identity & content hash metadata
     * @returns {Object} Normalized llmData
     */
    function normalizeAndCacheLLMData(llmData, cacheKey, assayId, title, meta = {}) {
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

      // Cache LLM data keyed by instance|entryType|id (stamped with provider+model+aiMode+contentHash
      // so entry types, instances, model switches, and edited entries never reuse stale output).
      // Only preserve an existing pngDataUrl when llmData itself is unchanged; prune LRU to bound RAM.
      if (cacheKey !== undefined && cacheKey !== null && String(cacheKey).trim() !== '') {
        if (!window._previewLLMCache) window._previewLLMCache = {};
        const extMod = window.Elab2ArcEntryExtraction;
        const rawKey = String(cacheKey);
        const effectiveKey = (!rawKey.includes('|') && meta && (meta.entryType || meta.instance) && extMod && typeof extMod.makePreviewCacheKey === 'function')
          ? extMod.makePreviewCacheKey({ id: rawKey, entryType: meta.entryType, instance: meta.instance })
          : rawKey;

        const serializedNext = JSON.stringify(llmData);
        const serializedHash = (extMod && typeof extMod.hashProtocolText === 'function')
          ? extMod.hashProtocolText(serializedNext)
          : `${serializedNext.length}:${serializedNext.slice(0, 64)}`;
        const prev = window._previewLLMCache[effectiveKey];
        let preservedPng = null;
        if (prev && prev.pngDataUrl) {
          const sameData = prev._serializedHash
            ? prev._serializedHash === serializedHash
            : (JSON.stringify(prev.llmData) === serializedNext);
          if (sameData) preservedPng = prev.pngDataUrl;
        }

        const cachedProvider = window.Elab2ArcStore?.getState?.()?.provider || window.Elab2ArcLLM?.getSelectedProvider?.() || '';
        const cachedModel = window.Elab2ArcStore?.getState?.()?.getActiveModel?.() || window.Elab2ArcLLM?.getSelectedModel?.() || '';
        const cachedAiMode = window.Elab2ArcStore?.getState?.()?.aiMode || 'auto';
        const contentHash = meta?.contentHash
          || (typeof meta?.markdown === 'string' && extMod && typeof extMod.hashProtocolText === 'function'
              ? extMod.hashProtocolText(meta.markdown)
              : '');
        const normType = meta?.entryType
          ? (extMod && typeof extMod.normalizeEntryType === 'function' ? extMod.normalizeEntryType(meta.entryType) : String(meta.entryType).toLowerCase())
          : (prev?.entryType || '');
        const normInstance = meta?.instance
          ? (extMod && typeof extMod.normalizeInstanceKey === 'function' ? extMod.normalizeInstanceKey(meta.instance) : String(meta.instance).toLowerCase())
          : (prev?.instance || '');

        window._previewLLMCache[effectiveKey] = {
          llmData: JSON.parse(serializedNext),
          assayId: assayId,
          title: title,
          entryType: normType,
          instance: normInstance,
          contentHash: contentHash,
          _serializedHash: serializedHash,
          provider: cachedProvider,
          model: cachedModel,
          aiMode: cachedAiMode,
          timestamp: Date.now(),
          pngDataUrl: preservedPng
        };

        if (extMod && typeof extMod.prunePreviewCache === 'function') {
          extMod.prunePreviewCache(window._previewLLMCache);
        }
      }

      return llmData;
    }

    // LLM graph visualization lives in js/modules/llm-graph-visualizer.js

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
        const newArcKey = window.Elab2ArcStoreFactory?.normalizeArcKey
          ? window.Elab2ArcStoreFactory.normalizeArcKey(url, projectName)
          : '';
        if (newArcKey) {
          evictArcRepoCache(newArcKey);
          window._clonedArcKey = newArcKey;
          const newHeadOid = await readLocalHeadOid(fs, projectName);
          if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
            window.Elab2ArcStore.getState().setArcSyncCache(newArcKey, {
              arcName: projectName,
              gitUrl: url,
              targetPath: `${projectName}/assays`,
              headOid: newHeadOid || 'INITIAL_ARC',
              rawRows: [],
              arcRecords: [],
              hasFullArcInventory: true,
              coversFullArc: true
            });
          }
        }
        if (typeof window.commitUnifiedArcSelection === 'function') {
          window.commitUnifiedArcSelection({
            arcName: projectName,
            gitUrl: url,
            webUrl: url ? url.replace(/\.git$/i, '') : '',
            targetPath: `${projectName}/assays`,
            arcLabel: projectName,
            source: 'create-new-arc'
          });
        } else if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
          window.Elab2ArcStore.getState().setArcTarget({
            name: projectName,
            gitUrl: url,
            webUrl: url ? url.replace(/\.git$/i, '') : '',
            targetPath: `${projectName}/assays`,
            targetMode: 'assays'
          });
        }
        await checkGitLabConnection();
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
        try {
          window.dispatchEvent(new CustomEvent('elab2arc:projects-rendered', { detail: { count: newIndex } }));
        } catch (_) {}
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
      return window.Elab2ArcTables
        ? window.Elab2ArcTables.renderElabWorkbenchRows(entries, typeKey, config, opts)
        : '';
    }
    window.renderElabWorkbenchRows = renderElabWorkbenchRows;

    function renderInlineSyncStatusBadge(status) {
      return window.Elab2ArcTables
        ? window.Elab2ArcTables.renderInlineSyncStatusBadge(status)
        : '';
    }
    window.renderInlineSyncStatusBadge = renderInlineSyncStatusBadge;

    let _lastElabTableFetchAt = 0;
    let _elabTableRefreshing = false;

    window.fillElabTable = async (query = "?order=id&sort=des&scope=1&limit=99", tableid = "elabTable", action = "update", typeConfig = window.typeConfig, targetId, fetchOpts = {}) => {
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
          const liveEntriesForStore = [];

          // Process each entry for each type
          Object.keys(typeConfig).forEach((typeKey, index) => {
            const config = typeConfig[typeKey];
            let data;
            if (targetId == undefined) {
              data = results[index];
            } else {
              data = results;
            }

            const items = Array.isArray(data) ? data : (data && data.id != null ? [data] : []);
            for (const item of items) {
              if (item && item.id != null) {
                liveEntriesForStore.push({
                  type: typeKey,
                  id: item.id,
                  title: item.title || '',
                  modified_at: item.modified_at || ''
                });
              }
            }

            tableHTML += renderElabWorkbenchRows(data, typeKey, config, {
              previewCache: window._previewLLMCache,
              instance: params.instance,
              syncStatusMap: window._elabSyncStatusMap || null
            });
          });
          return { tableHTML, liveEntriesForStore };
        };

        // Insert the generated table HTML into the DOM (deduplicated & preserving checked state)
        const { tableHTML: builtTableHTML, liveEntriesForStore } = await fetchAndBuildTable(params, typeConfig);
        tableHTML = builtTableHTML;
        _lastElabTableFetchAt = Date.now();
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
        // Reconcile fresh eLabFTW metadata (new entries + modified_at changes) against cached ARCs
        if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function' && liveEntriesForStore.length > 0) {
          const reconciled = window.Elab2ArcStore.getState().reconcileElabLiveEntries(liveEntriesForStore);
          if (window.Elab2ArcRedesign && typeof window.Elab2ArcRedesign.updateTableInArcStatuses === 'function') {
            window.Elab2ArcRedesign.updateTableInArcStatuses();
          }
          if (typeof window.scheduleArcSyncCheck === 'function') {
            const hasEdited = reconciled.changedKeys && reconciled.changedKeys.length > 0;
            window.scheduleArcSyncCheck({ checkFreshness: true, immediate: hasEdited });
          }
        }
        try {
          window.dispatchEvent(new CustomEvent('elab2arc:elab-table-rendered', {
            detail: { count: liveEntriesForStore.length, action }
          }));
        } catch (_) {}


      } catch (error) {
        // Handle any errors that occur during the fetch or processing
        if (!fetchOpts || !fetchOpts.silentOnError) {
          showErrorToast(error.message || error);
        }
      }
    };

    // Lightweight throttled refresh when returning to the browser tab or eLabFTW tab
    // so newly created/edited eLabFTW entries appear automatically without disturbing active searches.
    window.refreshElabTableIfStale = async function ({ minIntervalMs = 20000 } = {}) {
      if (_elabTableRefreshing || window._conversionRunning) return false;
      if (_lastElabTableFetchAt && (Date.now() - _lastElabTableFetchAt) < minIntervalMs) return false;
      const elabToken = (document.getElementById('elabToken')?.value || '').trim();
      if (!elabToken) return false;
      const searchVal = (document.getElementById('elabSearch')?.value || '').trim();
      if (searchVal) return false;
      const tbody = document.getElementById('elabTable');
      if (!tbody || !tbody.querySelector('tr.elab-entry-row')) return false;
      _elabTableRefreshing = true;
      try {
        await window.fillElabTable("?order=id&sort=des&scope=1&limit=99", "elabTable", "update", window.typeConfig, undefined, { silentOnError: true });
        return true;
      } finally {
        _elabTableRefreshing = false;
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


    async function datahubClone(datahubURL, dir, datahubtoken, cloneOpts = {}) {
      const targetFs = cloneOpts.fs || fs;
      const isSilentClone = Boolean(cloneOpts.silent);
      console.log('[DataHub Clone] Cloning from:', datahubURL, isSilentClone ? '(isolated silent check)' : '');

      const repoName = getRepoName(datahubURL);
      const proxyStrategy = getGitProxyStrategy();
      const initialProxy = proxyStrategy.useProxy ? getGitProxy() : undefined;
      console.log('[DataHub Clone] Proxy strategy:', { useProxy: proxyStrategy.useProxy, initialProxy: initialProxy || '(direct)', cacheKey: proxyStrategy.cacheKey });

      if (!isSilentClone) lastProgressUpdate = 0;

      const onProgress = isSilentClone ? undefined : (event) => {
        const now = Date.now();
        if (now - lastProgressUpdate < PROGRESS_THROTTLE_MS) return;
        lastProgressUpdate = now;
        const phase = event.phase || 'Cloning';
        const loaded = formatBytes(event.loaded || 0);
        const progressText = event.total ? `${Math.round((event.loaded / event.total) * 100)}%` : loaded;
        updateInfo(`Cloning repository: ${repoName} (${phase}: ${progressText})`, 1);
      };

      const cloneOutcome = await window.Elab2ArcGitService.cloneRepository({
        fs: targetFs,
        git,
        http,
        gitUrl: datahubURL,
        dir,
        accessToken: datahubtoken,
        initialProxy,
        useProxy: proxyStrategy.useProxy,
        getProxy: () => getGitProxy(),
        switchToBackupProxy: () => switchToBackupProxy('git'),
        onProxyResolved: (mode) => cacheGitProxyResult(proxyStrategy.cacheKey, mode),
        onUnauthorized: () => handleUnauthorized401('datahub'),
        onReset401: () => reset401RetryCounter('datahub'),
        onProgress,
        onInfo: (msg, pct, links) => updateInfo(msg, pct, links),
        allowEmptyRepo: Boolean(cloneOpts.allowEmptyRepo),
        silent: isSilentClone,
        isGitHub: isGitHubHost(),
        apiBase: getDatahubAPIURL(),
        fetchFn: (url, init) => fetchWithProxyFallback(url, init)
      });

      if (!isSilentClone && cloneOutcome && cloneOutcome.branch) {
        mainOrMaster = cloneOutcome.branch;
      }
      if (isSilentClone || (cloneOutcome && cloneOutcome.empty)) {
        return cloneOutcome;
      }

      // Initialize Git LFS support after clone
      try {
        if (window.GitLFSService) {
          const gitFs = (cloneOutcome && cloneOutcome.gitFs) || targetFs;
          await GitLFSService.initLFS(targetFs, dir);
          await git.add({ fs: gitFs, dir, filepath: '.gitattributes' });
          // Commit only when .gitattributes really changed: previously every clone (i.e. every
          // conversion run) pushed an empty "initialize Git LFS" commit.
          if (await git.status({ fs: gitFs, dir, filepath: '.gitattributes' }) !== 'unmodified') {
            await git.commit({
              fs: gitFs,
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
      return window.Elab2ArcGitCommitPush.stageAllChanges({
        fs,
        git,
        gitRoot,
        lfsCtx,
        lfsService: window.GitLFSService || null,
        onWarning: (msg) => showWarningToast(msg)
      });
    }

    async function countFilesInDir(dir, maxDepth = 20, currentDepth = 0) {
      return window.Elab2ArcFsService
        ? window.Elab2ArcFsService.countFilesInDir(fs, dir, maxDepth, currentDepth)
        : 0;
    }

    // Every push to the DataHUB goes through the safe-push module: never a force push.
    async function safePushToRemote({ dir, ref, corsProxy, datahubtoken, author }) {
      const onAuth = () => ({ username: 'oauth2', password: datahubtoken });
      const safePush = window.Elab2ArcGitPush;
      if (!safePush || !ref) {
        console.warn('[PUSH] Safe push not available, pushing without force');
        return git.push({ fs, http, dir, remote: 'origin', ref, corsProxy, onAuth });
      }
      return safePush.pushWithoutForce({ git, fs, http, dir, ref, corsProxy, onAuth, author });
    }

    function buildSourceAwareCommitMessage(opts) {
      return window.Elab2ArcGitCommitPush.buildSourceAwareCommitMessage(opts);
    }

    async function commitPush(datahubtoken, datahubURL, fullname, email, dir, gitRoot, elabid, experimentTitle, assayId, isStudy, fileCount, targetPath, protocolFilename, teamName, sourceInstance, completedEntries, totalEntries, entryType, specificFileUrl = null, syncRecord = null) {
      const timestamp = new Date().toISOString();
      const commitMessage = buildSourceAwareCommitMessage({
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

      const baseProgress = (completedEntries / totalEntries) * 90;
      const pushProgressStart = baseProgress + (1 / totalEntries) * 90 * 0.9;
      const pushProgressEnd = baseProgress + (1 / totalEntries) * 90;

      if (typeof gc === 'function') gc();

      return window.Elab2ArcGitCommitPush.commitAndPush({
        fs,
        git,
        http,
        safePushService: window.Elab2ArcGitPush,
        lfsService: window.GitLFSService,
        syncEngine: window.Elab2ArcSync,
        datahubToken: datahubtoken,
        datahubUrl: datahubURL,
        dir,
        gitRoot,
        commitMessage,
        syncRecord,
        lfsProxy: getCorsProxyNoTrailingSlash(),
        proxyStrategy: getGitProxyStrategy(),
        getGitProxy: () => getGitProxy(),
        onProxyResolved: (cacheKey, mode) => cacheGitProxyResult(cacheKey, mode),
        onUnauthorized: () => handleUnauthorized401('datahub'),
        onReset401: () => reset401RetryCounter('datahub'),
        describePermissionError: (status, ctx) => describeTokenPermissionError(status, ctx),
        onWarning: (msg) => showWarningToast(msg),
        onErrorToast: (msg) => showErrorToast(msg),
        onInfo: (msg, pct, links) => updateInfo(msg, pct, links),
        hostLabel: getShortHostLabel(datahubURL),
        specificFileUrl,
        pushProgressStart,
        pushProgressEnd
      });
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
    // CLOUD LLM PRIVACY CONSENT & PROVIDER/MODEL SETTINGS UI
    // Delegated to js/modules/llm-settings-ui.js
    // =============================================================================
    if (window.Elab2ArcLlmSettingsUI && typeof window.Elab2ArcLlmSettingsUI.init === 'function') {
      window.Elab2ArcLlmSettingsUI.init({
        showWarningToast,
        showTab: typeof showTab === 'function' ? showTab : null
      });
    }
    const toggleTogetherAPIKeyField = (...args) => window.Elab2ArcLlmSettingsUI?.toggleTogetherAPIKeyField(...args);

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
      try {
        window.dispatchEvent(new CustomEvent('elab2arc:conversion-log', {
          detail: { text, percent: percentRounded }
        }));
      } catch (_) {}
    }

    function deleteAll() {
      const vol = window.FS.Volume.fromJSON({
        '/': null, // Create root directory

      });
      fs = vol;
      window.FS.fs = vol; // Keep singleton synchronized
      window._clonedArcKey = '';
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
      return window.Elab2ArcFsService.toRepoRelPath(gitRoot, filePath);
    }

    async function readHeadFileBytes(gitRoot, relativePath) {
      return window.Elab2ArcFsService.readHeadFileBytes({ fs, git, gitRoot, relativePath });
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

    // Rules on top of the content comparison that both the conversion's skip decision and
    // every UI summary/badge apply through the unified Elab2ArcStore selector, so the UI
    // predicts 100% identically what conversion execution will do:
    //  - a body edited in this browser's preview is converted instead of the eLabFTW body;
    //  - an entry last converted without asking for LLM annotation is converted again while LLM is on;
    //  - an entry last converted with a different LLM model/provider (or legacy record after model switch)
    //    is marked 'llm-model-changed' (needsConversion: true) so switching models never silently skips LLM.
    function applyConversionPolicy(result, entryId) {
      return window.Elab2ArcStore.getState().evaluateEntryPolicy(result, entryId, {
        editedBodies: window.elabEditedBodies
      });
    }

    async function checkIncrementalSync(gitRoot, arcName, instance, entryType, res, users) {
      const useIncremental = window.Elab2ArcStore.getState().shouldUseIncrementalSync();
      if (!useIncremental || !window.Elab2ArcSync) return null;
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

    function createUserAbortError(message = 'Conversion stopped by user') {
      const err = new Error(message);
      err.name = 'AbortError';
      err.isUserAbort = true;
      return err;
    }

    function setBatchRunningControls(running) {
      const stopArcBtn = document.getElementById('stopConversionBtn');
      const stopModalBtn = document.getElementById('statusModalStopBtn');
      const startBtn = document.getElementById('startConversionBtn');
      [stopArcBtn, stopModalBtn].forEach(btn => {
        if (!btn) return;
        btn.classList.toggle('d-none', !running);
        btn.disabled = !running;
        btn.textContent = '⏹ Stop Conversion';
      });
      if (startBtn && running) startBtn.disabled = true;
      if (!running && window.Elab2ArcRedesign?.updateStartConversionState) {
        window.Elab2ArcRedesign.updateStartConversionState();
      }
    }

    function hideConversionInterruptedUI() {
      ['conversionInterruptedBanner', 'statusInterruptedBanner'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('d-none');
      });
      ['pbarModal', 'arcInlineProgressBar'].forEach(id => {
        const bar = document.getElementById(id);
        if (bar) {
          bar.classList.remove('bg-warning');
          bar.classList.add('progress-bar-animated');
        }
      });
    }

    function showConversionInterruptedUI({ completedCount = 0, totalEntries = 0, currentEntryLabel = '', reason = '' } = {}) {
      const title = '⏹ Conversion stopped immediately';
      const detailParts = [];
      if (currentEntryLabel) detailParts.push(`Interrupted during ${currentEntryLabel}.`);
      detailParts.push(`${completedCount} of ${totalEntries || '?'} entry(ies) completed before stopping.`);
      if (reason && !/stopped/i.test(reason)) detailParts.push(`Reason: ${reason}.`);
      const details = detailParts.join(' ');

      [
        ['conversionInterruptedBanner', 'conversionInterruptedTitle', 'conversionInterruptedDetails'],
        ['statusInterruptedBanner', 'statusInterruptedTitle', 'statusInterruptedDetails']
      ].forEach(([bannerId, titleId, detailId]) => {
        const banner = document.getElementById(bannerId);
        const tEl = document.getElementById(titleId);
        const dEl = document.getElementById(detailId);
        if (tEl) tEl.textContent = title;
        if (dEl) dEl.textContent = details;
        if (banner) banner.classList.remove('d-none');
      });

      const pbarLabel = document.getElementById('pbarLabel');
      if (pbarLabel) {
        pbarLabel.innerHTML = `<strong style="color: #b45309;">${escapeSyncHtml(title)} — click "Restart Current Batch" to resume</strong>`;
      }
      const pbarModal = document.getElementById('pbarModal');
      if (pbarModal) {
        pbarModal.classList.remove('progress-bar-animated', 'bg-success');
        pbarModal.classList.add('bg-warning');
      }
      const inlineBar = document.getElementById('arcInlineProgressBar');
      if (inlineBar) {
        inlineBar.classList.remove('progress-bar-animated', 'bg-success');
        inlineBar.classList.add('bg-warning');
      }
      const inlineLbl = document.getElementById('arcInlineProgressLabel');
      if (inlineLbl) inlineLbl.textContent = 'Stopped by user — ready to restart batch';
    }

    window.abortActiveConversion = function (reason = 'Stopped by user') {
      const ctx = window._activeBatchContext;
      if (ctx) {
        ctx.aborted = true;
        ctx.abortReason = reason;
      }
      ['stopConversionBtn', 'statusModalStopBtn'].forEach(id => {
        const btn = document.getElementById(id);
        if (btn) {
          btn.disabled = true;
          btn.textContent = '⏹ Stopping…';
        }
      });
      if (window._elab2arcActiveSteering && typeof window._elab2arcActiveSteering.stop === 'function') {
        try { window._elab2arcActiveSteering.stop(); } catch (_) {}
      }
      if (window._activeBatchAbortController && !window._activeBatchAbortController.signal.aborted) {
        try { window._activeBatchAbortController.abort(); } catch (_) {}
      }
      updateInfo(`⏹ Stopping conversion immediately (${escapeSyncHtml(reason)})…`);
    };

    window.restartCurrentBatch = function () {
      if (window._conversionRunning) {
        showWarningToast('Wait a moment for the previous run to finish stopping, then click Restart Current Batch again.');
        return;
      }
      hideConversionInterruptedUI();
      if (typeof multiConvert === 'function') {
        multiConvert();
      }
    };

    function recordBatchHistoryEntry({ statusHTML, entryCount, success, arcName }) {
      const endTime = Date.now();
      conversionHistory.push({
        timestamp: endTime,
        statusHTML,
        entryCount,
        duration: endTime - conversionStartTime,
        success,
        arcName: arcName || 'Unknown'
      });
      if (conversionHistory.length > 5) conversionHistory.shift();
      renderConversionHistory();
    }

    async function ensureBatchSkeletonAndInvestigation(gitRoot, arcName) {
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

      const gitlabName = window.userId?.name || '';
      const nameParts = gitlabName.split(' ');
      const investigationMetadata = {
        title: arcName,
        description: `eLabFTW to ARC conversion for ${arcName}`,
        lastName: nameParts.slice(1).join(' ') || nameParts[0] || '',
        firstName: nameParts[0] || '',
        email: window.userId?.commit_email || '',
        affiliation: ''
      };

      try {
        const investigation = await Elab2ArcISA.readOrCreateInvestigation(gitRoot, arcName, investigationMetadata);
        console.log(`[ISA Gen] Investigation initialized: ${investigation ? 'loaded' : 'created'}`);
        if (investigation) Elab2ArcISA.completeInvestigationMetadata(investigation, investigationMetadata);
        return investigation;
      } catch (invError) {
        console.warn('[ISA Gen] Could not initialize investigation:', invError);
        return null;
      }
    }

    async function saveAndPushBatchInvestigation({ gitRoot, investigation, convertedCount, datahubtoken }) {
      if (!investigation) return;
      if (convertedCount === 0) {
        console.log('[ISA Gen] No entry converted in this run - investigation left as is');
        return;
      }
      try {
        console.log('[ISA Gen] Saving investigation with registered studies/assays...');
        const prevInvBytes = await readHeadFileBytes(gitRoot, 'isa.investigation.xlsx');
        const invIsaPath = await Elab2ArcISA.saveInvestigation(gitRoot, investigation);
        if (!invIsaPath) return;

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

        const invStatus = await git.status({ fs, dir: gitRoot, filepath: relativeInvPath });
        if (invStatus === 'unmodified') {
          console.log('[ISA Gen] Investigation unchanged - no investigation commit needed');
          return;
        }

        const author = {
          name: window.userId?.name || 'elab2arc',
          email: window.userId?.commit_email || 'elab@dataplan.top'
        };
        const invCommitSha = await git.commit({
          fs,
          dir: gitRoot,
          author,
          message: `chore: Update isa.investigation.xlsx with study/assay linkages\n\nInvestigation updated with proper ARCtrl linkages to studies and assays\nGenerated by elab2ARC`
        });
        console.log(`[ISA Gen] Committed investigation: ${invCommitSha}`);

        if (!datahubtoken) {
          console.warn('[ISA Gen] No datahub token - investigation committed but not pushed');
          return;
        }
        try {
          const isaPushStrategy = getGitProxyStrategy();
          const isaBranch = await git.currentBranch({ fs, dir: gitRoot });
          await safePushToRemote({
            dir: gitRoot,
            ref: isaBranch,
            corsProxy: isaPushStrategy.useProxy ? getGitProxy() : undefined,
            datahubtoken,
            author
          });
          console.log('[ISA Gen] Pushed investigation to remote');
        } catch (pushError) {
          console.warn('[ISA Gen] Could not push investigation:', pushError);
        }
      } catch (invError) {
        console.warn('[ISA Gen] Could not save/commit investigation:', invError);
      }
    }

    async function finalizeBatchSuccess({
      params, gitlabURL, arcName, gitRoot, canonicalArcKey,
      totalEntries, completedEntries, convertedEntries, skippedUnchanged, convertedSyncRecords
    }) {
      const arcWebUrl = (gitlabURL || '').replace(/\.git$/, '');
      const finalFileUrl = window._lastConversionFileUrl || arcWebUrl;
      const traceChangesUrl = deriveTraceChangesUrl(arcWebUrl || finalFileUrl);
      const successLinks = [
        ...(finalFileUrl ? [{ label: '🔗 View ARC', url: finalFileUrl }] : []),
        ...(traceChangesUrl ? [{ label: '🕒 Trace Changes', url: traceChangesUrl }] : [])
      ];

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
              title: p.title, studies: p.studies.length, assays: p.assays.length,
              terms: p.terms.length, declared_ontologies: p.declared_ontologies, has_license: p.has_license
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
      const pbarLabel = document.getElementById('pbarLabel');
      if (pbarLabel) {
        pbarLabel.innerHTML = `<strong style="color: #28a745; font-size: 1.1em;">✓ ${escapeSyncHtml(completionMessage)}</strong>`;
      }

      if (window.Elab2ArcConversionRunner && typeof window.Elab2ArcConversionRunner.reconcilePostPushCache === 'function') {
        await window.Elab2ArcConversionRunner.reconcilePostPushCache({
          store: window.Elab2ArcStore,
          workspaceManager: getWorkspaceManager(),
          arcKey: canonicalArcKey,
          arcName,
          fs,
          git,
          convertedSyncRecords,
          convertedCount: convertedEntries.length
        });
      }
      if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
        const st = window.Elab2ArcStore.getState();
        if (typeof st.finishConversionJob === 'function') {
          st.finishConversionJob({
            phase: 'completed',
            completedEntries,
            convertedCount: convertedEntries.length,
            skippedCount: skippedUnchanged.length,
            failedCount: window._lastConversionResult.failed.length
          });
        }
      }
      try {
        window.dispatchEvent(new CustomEvent('elab2arc:conversion-complete', {
          detail: { ...window._lastConversionResult, arcWebUrl, finalFileUrl }
        }));
      } catch (_) {}

      setViewArcBtnState(true, finalFileUrl);
      recordBatchHistoryEntry({ statusHTML: statusInfo, entryCount: totalEntries, success: true, arcName });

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
    }

    async function handleBatchAbortOrFailure({
      error, batchSignal, arcName, canonicalArcKey, totalEntries, completedEntries, convertedEntries, skippedUnchanged
    }) {
      const store = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function' ? window.Elab2ArcStore : null;

      if (error?.isUserAbort || batchSignal?.aborted || window._activeBatchContext?.aborted) {
        const ctx = window._activeBatchContext || {};
        console.info('[Conversion] Batch stopped immediately by user:', ctx);
        const abortReason = ctx.abortReason || error?.message || 'Stopped by user';
        store?.getState().finishConversionJob?.({
          phase: 'aborted',
          completedEntries: convertedEntries.length + skippedUnchanged.length,
          convertedCount: convertedEntries.length,
          skippedCount: skippedUnchanged.length,
          abortReason
        });
        window._lastConversionResult = {
          finishedAt: new Date().toISOString(),
          arcName,
          aborted: true,
          converted: [...convertedEntries],
          skippedUnchanged: [...skippedUnchanged],
          failed: []
        };
        showConversionInterruptedUI({
          completedCount: convertedEntries.length + skippedUnchanged.length,
          totalEntries,
          currentEntryLabel: ctx.currentEntryLabel || '',
          reason: abortReason
        });
        updateInfo(`⏹ Conversion stopped immediately (${convertedEntries.length} converted, ${skippedUnchanged.length} skipped of ${totalEntries}). Click "Restart Current Batch" to resume.`);
        showWarningToast('⏹ Conversion stopped immediately. Your selection is preserved — click "Restart Current Batch" to resume.', 8000);
        return;
      }

      console.error('Error processing eLab entries:', error);
      window._clonedArcKey = '';
      if (store) {
        const stErr = store.getState();
        if (canonicalArcKey) stErr.invalidateArcSyncCache(canonicalArcKey);
        stErr.finishConversionJob?.({
          phase: 'failed',
          completedEntries,
          convertedCount: convertedEntries.length,
          skippedCount: skippedUnchanged.length,
          error: error?.message || String(error)
        });
      }
      window._lastConversionResult = {
        finishedAt: new Date().toISOString(), arcName, error: error.message || String(error),
        converted: [...convertedEntries], skippedUnchanged: [...skippedUnchanged], failed: []
      };
      if (typeof emitAgentFeedback === 'function') {
        const statusFeedbackEl = document.getElementById('statusAgentFeedbackNotice');
        if (statusFeedbackEl) statusFeedbackEl.replaceChildren();
        await emitAgentFeedback('convert_entries', { ok: false, ...window._lastConversionResult }, statusFeedbackEl).catch(() => {});
      }
      recordBatchHistoryEntry({
        statusHTML: statusInfo + `<div style="margin-bottom: 8px; padding: 6px; border-left: 3px solid #dc3545; background-color: rgba(220,53,69,0.1);"><span style="color: #dc3545; font-weight: bold;">✗ Error:</span> ${escapeSyncHtml(error.message || 'An unexpected error occurred')}</div>`,
        entryCount: 0,
        success: false,
        arcName
      });
      showErrorToast('An unexpected error occurred while processing eLabFTW entries.');
    }

    async function processElabEntries(params, users, gitlabURL, arcName) {
      const skippedUnchanged = [];
      const convertedEntries = [];
      const convertedSyncRecords = [];
      const canonicalArcKey = window.Elab2ArcStoreFactory?.normalizeArcKey
        ? window.Elab2ArcStoreFactory.normalizeArcKey(gitlabURL, arcName)
        : '';
      window._lastConversionResult = null;
      window._lastAgentReports = [];

      const batchAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const batchSignal = batchAbortController ? batchAbortController.signal : null;
      const expIds = Object.values(params.elabidList.elabExperimentid || []).filter(Boolean);
      const resIds = Object.values(params.elabidList.elabResourceid || []).filter(Boolean);
      const totalEntries = expIds.length + resIds.length;
      let completedEntries = 0;

      window._activeBatchAbortController = batchAbortController;
      window._activeBatchContext = {
        totalEntries, completedEntries: 0, currentEntryLabel: '', arcName, aborted: false, abortReason: ''
      };
      hideConversionInterruptedUI();
      setBatchRunningControls(true);

      const assertNotAborted = () => {
        if (batchSignal?.aborted || window._activeBatchContext?.aborted) {
          throw createUserAbortError(window._activeBatchContext?.abortReason || 'Stopped by user');
        }
      };

      const indexUsersByFullname = (list) => {
        const map = new Map();
        if (Array.isArray(list)) {
          for (const u of list) {
            if (u && u.fullname && !map.has(u.fullname)) map.set(u.fullname, u);
          }
        }
        return map;
      };
      let usersByFullname = indexUsersByFullname(users);

      try {
        if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
          const st = window.Elab2ArcStore.getState();
          if (typeof st.beginConversionJob === 'function') {
            st.beginConversionJob({ arcKey: canonicalArcKey, arcName, totalEntries, phase: 'converting' });
          } else {
            st.setConversionActive(true);
          }
        }
        updateInfo(`Starting conversion of ${totalEntries} entries (${expIds.length} experiments, ${resIds.length} resources)`, 0);

        const gitRoot = arcName.endsWith('/') ? arcName : arcName + '/';
        const investigation = await ensureBatchSkeletonAndInvestigation(gitRoot, arcName);

        const batchQueue = [
          ...expIds.map(id => ({ entryType: 'experiment', endpoint: 'experiments', id })),
          ...resIds.map(id => ({ entryType: 'resource', endpoint: 'items', id }))
        ];

        for (const { entryType, endpoint, id: entryId } of batchQueue) {
          assertNotAborted();
          if (window._activeBatchContext) {
            window._activeBatchContext.currentEntryLabel = `${entryType} #${entryId} (${completedEntries + 1}/${totalEntries})`;
          }

          const res = await fetchElabJSON(params.elabtoken, `${endpoint}/${entryId}`, params.instance);
          assertNotAborted();

          if (res.code === 403) {
            handleUnauthorized401('elabftw');
            showErrorToast(`Authorization failed on eLabFTW ${entryType} id ${entryId}, please check your Elab2ARC account or credentials`);
            completedEntries++;
            continue;
          }

          if (!users) {
            users = await fetchElabJSON(params.elabtoken, 'users', params.instance);
            assertNotAborted();
            if (users.code >= 400) {
              console.error('Failed to fetch users:', users);
              showErrorToast('Failed to fetch user data from eLabFTW.');
              completedEntries++;
              continue;
            }
            usersByFullname = indexUsersByFullname(users);
          }

          const extraFields = gitlabURL || res.metadata_decoded?.extra_fields;
          const datahubURL = gitlabURL || gitUrlCheck(extraFields?.datahub_url?.value);
          if (!datahubURL) {
            console.warn(`No valid datahub_url found for ${entryType} ${entryId}`);
            completedEntries++;
            continue;
          }

          if (investigation) {
            Elab2ArcISA.addInvestigationContact(investigation, {
              firstName: res.firstname,
              lastName: res.lastname,
              email: usersByFullname.get(res.fullname)?.email || '',
              orcid: res.orcid || '',
              affiliation: res.team_name || ''
            });
          }

          const syncCheck = await checkIncrementalSync(gitRoot, arcName, params.instance, entryType, res, users);
          assertNotAborted();
          if (syncCheck && !syncCheck.needsConversion) {
            skippedUnchanged.push(`${entryType} ${entryId}`);
            completedEntries++;
            updateInfo(`⏭️ Skipped ${entryType} <b>${entryId}</b> (${res.title}): unchanged in eLabFTW since its last conversion into this ARC`, (completedEntries / totalEntries) * 90);
            continue;
          }

          try {
            const pushedRec = await processExperiment(completedEntries, totalEntries, entryId, params, res, users, datahubURL, arcName, params.instance, entryType, investigation);
            assertNotAborted();
            convertedEntries.push(`${entryType} ${entryId}`);
            if (pushedRec) convertedSyncRecords.push({ record: pushedRec, title: res.title });
          } catch (entryError) {
            if (entryError?.isUserAbort || batchSignal?.aborted) throw entryError;
            console.error(`Failed to process ${entryType} ${entryId}:`, entryError);
            showErrorToast(`Skipped eLabFTW ${entryType} ${entryId}: ${entryError.message || entryError}`);
          }
          completedEntries++;
          if (window._activeBatchContext) window._activeBatchContext.completedEntries = completedEntries;
        }
        assertNotAborted();

        await saveAndPushBatchInvestigation({
          gitRoot,
          investigation,
          convertedCount: convertedEntries.length,
          datahubtoken: params.datahubtoken
        });

        await finalizeBatchSuccess({
          params, gitlabURL, arcName, gitRoot, canonicalArcKey,
          totalEntries, completedEntries, convertedEntries, skippedUnchanged, convertedSyncRecords
        });
      } catch (error) {
        await handleBatchAbortOrFailure({
          error, batchSignal, arcName, canonicalArcKey,
          totalEntries, completedEntries, convertedEntries, skippedUnchanged
        });
      } finally {
        window._activeBatchAbortController = null;
        window._activeBatchContext = null;
        setBatchRunningControls(false);
        if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
          window.Elab2ArcStore.getState().setConversionActive(false);
        }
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

      // Clear LLM stream content (flush/reset throttled buffer so stale text is never resurrected)
      if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.clearLLMStream === 'function') {
        window.Elab2ArcLLM.clearLLMStream('llmStreamContent');
      }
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
        try {
          window.dispatchEvent(new CustomEvent('elab2arc:conversion-progress', { detail: { progress: 1 } }));
        } catch (_) {}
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

      // Check if ARC was already cloned via folder selector AND still matches active ARC & remote HEAD
      const convertArcKey = window.Elab2ArcStoreFactory?.normalizeArcKey
        ? window.Elab2ArcStoreFactory.normalizeArcKey(gitlabURL, arcName)
        : '';
      const wsMgr = getWorkspaceManager();
      let skipCloning = Boolean(
        window.arcClonedViaFolderSelector &&
        window.Elab2ArcWorkspace?.hasGitRepo(fs, gitRoot) &&
        (!convertArcKey || !window._clonedArcKey || window._clonedArcKey === convertArcKey)
      );
      if (skipCloning) {
        const tokenForProbe = (document.getElementById("datahubToken")?.value || '').trim();
        const headCheck = await verifyLocalArcMatchesRemoteHead(fs, gitRoot, gitlabURL, tokenForProbe);
        if (headCheck.behind) {
          console.log('[Convert] Pre-cloned ARC is behind remote HEAD; cloning fresh:', gitRoot);
          skipCloning = false;
        }
      }

      const runConvert = async () => {
        if (!skipCloning) {
          console.log("Cloning ARC as part of conversion process...");
          cleanArcDirectory(fs, gitRoot);
          await cloneARC(gitlabURL, gitRoot);
          window._clonedArcKey = convertArcKey;
          refreshTree("./" + gitRoot);
        } else {
          console.log("ARC already cloned via folder selector, skipping clone step");
          refreshTree("./" + gitRoot);
          showConversionNotification(`📂 Using pre-cloned ARC: ${gitRoot}`);
        }

        const params = await getParameters();
        const users = await fetchElabJSON(params.elabtoken, "users", params.instance);
        await processElabEntries(params, users, gitlabURL, arcName);
        refreshTree(gitRoot);
        window.arcClonedViaFolderSelector = false;
      };

      if (wsMgr && convertArcKey) {
        await wsMgr.withWriteLock(convertArcKey, 'conversion', runConvert);
      } else {
        await runConvert();
      }
    }

    function formatConversionCompletionMessage(counts = {}) {
      return window.Elab2ArcConversionRunner.formatCompletionMessage(counts);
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
          : (typeof window.localStorage !== 'undefined' ? (window.localStorage.getItem('llmModel') || 'MiniMax-M3.1-Flash') : 'MiniMax-M3.1-Flash'),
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
            : `${state.activeModel || 'MiniMax-M3.1-Flash'}, quota OK`,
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
    // them may run at a time. (Silent background sync checks use a private memfs Volume and
    // never block or corrupt multiConvert.)
    multiConvert = async () => {
      if (typeof window.cancelPendingArcSyncCheck === 'function') {
        window.cancelPendingArcSyncCheck();
      }
      if (window._conversionRunning || syncCheckRunning) {
        showWarningToast('Please wait until the running conversion or check has finished.');
        return;
      }
      window._conversionRunning = true;
      window._clonedArcKey = '';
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
        if (window._pendingArcSyncCheck && typeof window.scheduleArcSyncCheck === 'function') {
          const pendingOpts = typeof window._pendingArcSyncCheck === 'object' ? window._pendingArcSyncCheck : {};
          window._pendingArcSyncCheck = null;
          setTimeout(() => window.scheduleArcSyncCheck(pendingOpts), 100);
        }
      }
    };

    // =============================================================================
    // INCREMENTAL SYNC: "Check for changes"
    // =============================================================================
    // Clones the selected ARC, reads its sync records (<assays|studies>/<folder>/elab2arc-metadata/sync.json) and compares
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
      'llm-model-changed': ['bg-warning text-dark', 'Converted earlier with a different LLM model or provider; will re-run with the active model'],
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
    let silentSyncCheckRunning = false;
    let _arcSyncCheckTimer = null;
    const ARC_SYNC_FRESHNESS_TTL_MS = 15000;

    function getWorkspaceManager() {
      return window.Elab2ArcWorkspace && window.Elab2ArcWorkspace.defaultManager
        ? window.Elab2ArcWorkspace.defaultManager
        : null;
    }

    function getArcRepoCache(arcKey) {
      const mgr = getWorkspaceManager();
      return mgr ? mgr.getCached(arcKey) : null;
    }

    function evictArcRepoCache(arcKey) {
      const mgr = getWorkspaceManager();
      if (mgr) mgr.evict(arcKey);
    }

    function cleanArcDirectory(fsImpl, dir) {
      if (window.Elab2ArcWorkspace && typeof window.Elab2ArcWorkspace.cleanDirectory === 'function') {
        return window.Elab2ArcWorkspace.cleanDirectory(fsImpl, dir);
      }
      return false;
    }

    async function readLocalHeadOid(fsImpl, dir) {
      if (window.Elab2ArcWorkspace && typeof window.Elab2ArcWorkspace.readHeadOid === 'function') {
        return window.Elab2ArcWorkspace.readHeadOid(fsImpl, dir, typeof git !== 'undefined' ? git : null);
      }
      return '';
    }

    // Lightweight remote HEAD commit SHA probe (delegates to pure Elab2ArcGitService):
    // detects empty brand-new ARCs instantly and skips re-cloning whenever HEAD hasn't moved.
    async function probeRemoteArcHead(gitlabURL, accessToken) {
      if (!window.Elab2ArcGitService || typeof window.Elab2ArcGitService.probeRemoteArcHead !== 'function') {
        return { ok: false };
      }
      return window.Elab2ArcGitService.probeRemoteArcHead({
        gitUrl: gitlabURL,
        accessToken,
        apiBase: getDatahubAPIURL(),
        isGitHub: isGitHubHost(),
        fetchFn: (url, init) => fetchWithProxyFallback(url, init)
      });
    }

    async function verifyLocalArcMatchesRemoteHead(fsImpl, dir, gitlabURL, accessToken) {
      if (!window.Elab2ArcGitService || typeof window.Elab2ArcGitService.verifyLocalMatchesRemoteHead !== 'function') {
        return { probe: { ok: false }, localHead: '', matches: false, behind: false, empty: false };
      }
      return window.Elab2ArcGitService.verifyLocalMatchesRemoteHead({
        fs: fsImpl,
        git,
        dir,
        gitUrl: gitlabURL,
        accessToken,
        apiBase: getDatahubAPIURL(),
        isGitHub: isGitHubHost(),
        fetchFn: (url, init) => fetchWithProxyFallback(url, init)
      });
    }

    window.cancelPendingArcSyncCheck = function () {
      if (_arcSyncCheckTimer) {
        clearTimeout(_arcSyncCheckTimer);
        _arcSyncCheckTimer = null;
      }
      window._pendingArcSyncCheck = null;
    };

    // Debounced, silent background sync check triggered when the user switches ARCs,
    // changes selection, refreshes eLabFTW entries, or returns to the tab.
    // Uses remote HEAD-SHA probe + private per-ARC repo LRU cache so repeated checks
    // run frequently AND efficiently without touching global `fs` or blocking conversion.
    window.scheduleArcSyncCheck = function (opts = {}) {
      if (_arcSyncCheckTimer) {
        clearTimeout(_arcSyncCheckTimer);
        _arcSyncCheckTimer = null;
      }
      const force = Boolean(opts && (opts.force || opts.forceRefresh));
      const immediate = Boolean(opts && opts.immediate);
      const checkFreshness = Boolean(opts && opts.checkFreshness);
      const store = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function'
        ? window.Elab2ArcStore
        : null;
      if (!store || !window.Elab2ArcSync) return;

      const s = store.getState();
      if (!s.arc?.key) return;
      const totalSelected = (s.selection?.experiments?.length || 0) + (s.selection?.resources?.length || 0);
      const hasTableRows = typeof document !== 'undefined' && Boolean(document.querySelector('#elabTable tr.elab-entry-row'));
      if (totalSelected === 0 && !hasTableRows) return;

      if (window.Elab2ArcSyncRunner && typeof window.Elab2ArcSyncRunner.shouldSkipScheduledCheck === 'function') {
        if (window.Elab2ArcSyncRunner.shouldSkipScheduledCheck({
          storeState: s,
          arcKey: s.arc.key,
          force,
          freshnessTtlMs: ARC_SYNC_FRESHNESS_TTL_MS,
          editedBodies: window.elabEditedBodies
        })) {
          return;
        }
      }

      if (silentSyncCheckRunning || syncCheckRunning || window._conversionRunning) {
        window._pendingArcSyncCheck = {
          force: Boolean(force || (window._pendingArcSyncCheck && window._pendingArcSyncCheck.force)),
          checkFreshness: Boolean(checkFreshness || (window._pendingArcSyncCheck && window._pendingArcSyncCheck.checkFreshness))
        };
        return;
      }

      // Skip silent background check if credentials are missing and ARC isn't already cached/cloned
      const datahubToken = (document.getElementById('datahubToken')?.value || TokenStore.get('datahubtoken') || '').trim();
      const elabToken = (document.getElementById('elabToken')?.value || TokenStore.get('elabtoken') || '').trim();
      const hasLocalRepo = Boolean(
        getArcRepoCache(s.arc.key) ||
        (window._clonedArcKey && window._clonedArcKey === s.arc.key && s.arc.name && fs && typeof fs.existsSync === 'function' && fs.existsSync(`./${s.arc.name}/.git`))
      );
      if (!elabToken || (!datahubToken && !hasLocalRepo)) {
        return;
      }

      const delay = immediate ? 0 : 180;
      _arcSyncCheckTimer = setTimeout(() => {
        _arcSyncCheckTimer = null;
        window.checkArcForChanges({ silent: true, force, checkFreshness });
      }, delay);
    };

    async function resolveCheckArcTarget({ opts, store, silent, inlineWorkbench }) {
      const storeArc = store ? store.getState().arc : null;
      const requestedArcName = String(opts?.arcName || '').trim();
      const storeMatchesRequest = Boolean(
        storeArc?.gitUrl &&
        (!requestedArcName || (storeArc.name && storeArc.name.toLowerCase() === requestedArcName.toLowerCase()))
      );

      let gitlabURL = storeMatchesRequest
        ? storeArc.gitUrl.trim()
        : (!requestedArcName ? (document.getElementById('gitlabInfo')?.textContent || '').trim() : '');
      let arcName = storeMatchesRequest ? (storeArc.name || requestedArcName) : requestedArcName;

      if ((!gitlabURL || gitlabURL.includes('Please select')) && typeof window.resolveActiveArcTarget === 'function') {
        if (inlineWorkbench && typeof window.setArcSidePaneLoading === 'function') {
          const hintName = requestedArcName || (typeof window.parseUrlNavState === 'function' ? window.parseUrlNavState(window.location.href).arc : '');
          if (hintName) window.setArcSidePaneLoading(hintName, `Resolving ${hintName} repository URL from DataHUB…`);
        }
        const resolved = await window.resolveActiveArcTarget({
          arcNameHint: requestedArcName || arcName || '',
          allowRemoteFetch: !silent
        });
        if (resolved && resolved.ok && resolved.gitUrl) {
          gitlabURL = resolved.gitUrl;
          arcName = resolved.arcName;
        } else if (resolved && !resolved.ok) {
          if (silent) return null;
          if (resolved.reason === 'missing_token' || resolved.reason === 'not_found') {
            showWarningToast(resolved.message);
            if (inlineWorkbench && typeof window.renderSideBySideArcPane === 'function') {
              window.renderSideBySideArcPane({
                arcName: resolved.arcName || '',
                gitUrl: '',
                ...(resolved.reason === 'not_found' ? { error: resolved.message } : {})
              });
            }
            return null;
          }
        }
      }

      if (!gitlabURL || gitlabURL.includes('Please select') || gitlabURL.trim() === '') {
        if (silent) return null;
        if (inlineWorkbench && typeof window.navigateToTab === 'function') {
          window.navigateToTab('sideBySideTab', { arc: '', path: '' });
          showWarningToast('Select an ARC repository on the right pane to clone and check for changes.');
          return null;
        }
        showWarningToast('No ARC selected!<br><br>Please select your ARC from the ARC or Side-by-Side tab.');
        return null;
      }

      if (!arcName) {
        const arcInfo = document.getElementById('arcInfo')?.textContent || '';
        arcName = (arcInfo && !arcInfo.includes('Please select'))
          ? arcInfo.split('/').filter(Boolean)[0]
          : gitlabURL.split('/').slice(-1)[0].replace('.git', '');
      }
      const canonicalArcKey = window.Elab2ArcStoreFactory?.normalizeArcKey
        ? window.Elab2ArcStoreFactory.normalizeArcKey(gitlabURL, arcName)
        : '';
      const targetPathNow = (document.getElementById('targetPath')?.value || storeArc?.targetPath || '').trim();
      return { gitlabURL, arcName, canonicalArcKey, targetPathNow };
    }

    function collectSyncCheckEntries({ silent, inlineWorkbench, store, params }) {
      if (silent && store) {
        const sel = store.getState().selection || { experiments: [], resources: [] };
        return [
          ...(sel.experiments || []).filter(Boolean).map(id => ({ type: 'experiment', id })),
          ...(sel.resources || []).filter(Boolean).map(id => ({ type: 'resource', id }))
        ];
      }
      const extraEntries = [
        ...(params.elabidList.elabExperimentid || []).filter(Boolean).map(id => ({ type: 'experiment', id })),
        ...(params.elabidList.elabResourceid || []).filter(Boolean).map(id => ({ type: 'resource', id }))
      ];
      if (inlineWorkbench && extraEntries.length === 0) {
        const domRows = document.querySelectorAll('#elabTable tr.elab-entry-row');
        return Array.from(domRows).slice(0, 50).map(tr => ({
          type: String(tr.dataset.entryType || 'experiment').toLowerCase(),
          id: tr.dataset.entryId
        })).filter(item => item.id);
      }
      return extraEntries;
    }

    function setSyncCheckUiBusy({ inlineWorkbench, arcName, gitlabURL, body, modalEl, checkBtn, inlineCheckBtn }) {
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
      if (checkBtn) checkBtn.disabled = true;
      if (inlineCheckBtn) {
        inlineCheckBtn.disabled = true;
        inlineCheckBtn.textContent = '⏳ Checking…';
      }
    }

    window.checkArcForChanges = async function (opts = {}) {
      const silent = Boolean(opts && opts.silent);
      const force = Boolean(opts && (opts.force || opts.forceRefresh));

      // Acquire lock synchronously BEFORE any await so concurrent calls cannot race.
      if (silent) {
        if (silentSyncCheckRunning || syncCheckRunning || window._conversionRunning) {
          window._pendingArcSyncCheck = {
            force: Boolean(force || (window._pendingArcSyncCheck && window._pendingArcSyncCheck.force))
          };
          return null;
        }
        silentSyncCheckRunning = true;
      } else {
        if (syncCheckRunning || window._conversionRunning) {
          showWarningToast('Please wait until the running conversion or check has finished.');
          return null;
        }
        syncCheckRunning = true;
        window._syncCheckRunning = true;
      }

      const inlineWorkbench = !silent && Boolean(opts && opts.inlineWorkbench);
      const store = window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function' ? window.Elab2ArcStore : null;
      const body = document.getElementById('syncCheckBody');
      const modalEl = document.getElementById('syncCheckModal');
      const checkBtn = document.getElementById('syncCheckBtn');
      const inlineCheckBtn = document.getElementById('elabCheckChangesBtn');

      let arcName = '';
      let gitlabURL = '';

      try {
        const target = await resolveCheckArcTarget({ opts, store, silent, inlineWorkbench });
        if (!target) return null;
        ({ gitlabURL, arcName } = target);
        const { canonicalArcKey, targetPathNow } = target;

        if (!window.Elab2ArcSync) {
          if (!silent) showErrorToast('Change detection module is not loaded.');
          return null;
        }

        if (!silent) {
          setSyncCheckUiBusy({ inlineWorkbench, arcName, gitlabURL, body, modalEl, checkBtn, inlineCheckBtn });
        }

        const params = await getParameters();
        const datahubTokenVal = (params.datahubtoken || document.getElementById('datahubToken')?.value || TokenStore.get('datahubtoken') || '').trim();
        const targetPathInput = document.getElementById('targetPath');
        const targetPath = targetPathInput ? targetPathInput.value.trim() : targetPathNow;
        const extraEntries = collectSyncCheckEntries({ silent, inlineWorkbench, store, params });

        const outcome = await window.Elab2ArcSyncRunner.runSyncCheck({
          silent,
          force,
          onlySelected: (opts && typeof opts.onlySelected === 'boolean') ? opts.onlySelected : undefined,
          inlineWorkbench,
          canonicalArcKey,
          arcName,
          gitUrl: gitlabURL,
          targetPath,
          instance: params.instance,
          datahubToken: datahubTokenVal,
          extraEntries,
          store,
          workspaceManager: getWorkspaceManager(),
          syncEngine: Elab2ArcSync,
          storeFactory: window.Elab2ArcStoreFactory,
          globalFs: fs,
          clonedArcKey: window._clonedArcKey || '',
          onGlobalCloned: () => {
            window._clonedArcKey = canonicalArcKey;
            refreshTree('./' + arcName);
          },
          probeRemoteHead: (url, tok) => probeRemoteArcHead(url, tok),
          cloneRepo: ({ fs: cloneFs, gitUrl: u, dir: d, token: t, silent: sFlag, allowEmptyRepo }) =>
            datahubClone(u, d, t, { fs: cloneFs, silent: sFlag, allowEmptyRepo }),
          fetchEntry: makeSyncEntryFetcher(params.elabtoken, params.instance),
          expectedTargetFor: (type, entry) => entryTargetInArc(targetPath, arcName, entry.title),
          applyPolicy: (rawRow, id) => applyConversionPolicy(rawRow, id),
          freshnessTtlMs: ARC_SYNC_FRESHNESS_TTL_MS,
          concurrency: 4
        });

        if (!silent) {
          window._clonedArcKey = canonicalArcKey;
          setViewArcBtnState(true, gitlabURL.replace(/\.git$/, ''));
        }
        const result = outcome ? outcome.result : null;
        if (!result) return null;

        if (!silent) {
          window._lastSyncCheck = { arcName, instance: params.instance, ...result };
          renderSyncCheck(result);
          if (typeof window.renderSideBySideArcPane === 'function') {
            await window.renderSideBySideArcPane({ arcName, gitUrl: gitlabURL, syncResult: result, cloned: true });
          }
          if (inlineWorkbench) {
            const changedN = result.rows.filter(r => r.status === 'changed' || r.status === 'llm-model-changed' || r.status === 'llm-requested').length;
            const syncedN = result.rows.filter(r => r.status === 'unchanged').length;
            const newN = result.rows.filter(r => r.status === 'new').length;
            showSuccessToast(`ARC analyzed: ${changedN} modified, ${syncedN} synced, ${newN} new.`, 5000);
          }
        }
        return result;
      } catch (error) {
        console.error('[Sync] Check for changes failed:', error);
        if (!silent) {
          if (body) body.innerHTML = `<div class="alert alert-danger">Check failed: ${escapeSyncHtml(error.message || error)}</div>`;
          if (inlineWorkbench && typeof window.renderSideBySideArcPane === 'function') {
            await window.renderSideBySideArcPane({ arcName, gitUrl: gitlabURL, error: error.message || String(error), cloned: false });
          }
        }
        return null;
      } finally {
        if (silent) {
          silentSyncCheckRunning = false;
        } else {
          syncCheckRunning = false;
          window._syncCheckRunning = false;
          if (checkBtn) checkBtn.disabled = false;
          if (inlineCheckBtn) {
            inlineCheckBtn.disabled = false;
            inlineCheckBtn.textContent = '🔄 Check for Changes';
          }
        }
        if (window._pendingArcSyncCheck && !window._conversionRunning) {
          const pendingOpts = typeof window._pendingArcSyncCheck === 'object' ? window._pendingArcSyncCheck : {};
          window._pendingArcSyncCheck = null;
          setTimeout(() => window.scheduleArcSyncCheck(pendingOpts), 50);
        }
      }
    };

    // -------------------------------------------------------------------------
    // DataPLAN DMP & FAIR Audit Browser UI (delegated to js/modules/dmp-fair-ui.js)
    // -------------------------------------------------------------------------
    if (window.Elab2ArcDmpFairUI && typeof window.Elab2ArcDmpFairUI.init === 'function') {
      window.Elab2ArcDmpFairUI.init({
        getFs: () => fs,
        getGit: () => git,
        getGitProxyStrategy,
        getGitProxy,
        safePushToRemote,
        showSuccessToast,
        showErrorToast,
        cleanArcDirectory,
        cloneARC,
        refreshTree,
        readArc: read,
        buildIsaJsonDirectly
      });
    }
    const dmpEl = (...args) => window.Elab2ArcDmpFairUI.dmpEl(...args);
    const emitAgentFeedback = (...args) => window.Elab2ArcDmpFairUI.emitAgentFeedback(...args);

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
      const rendered = window.Elab2ArcTables.renderSyncCheckHtml({
        rows,
        invalid,
        statusStyle: SYNC_STATUS_STYLE,
        formatChanges: formatSyncEntryChanges
      });
      body.innerHTML = rendered.bodyHtml;
      selectBtn.disabled = rendered.toConvertCount === 0;
      selectBtn.textContent = rendered.buttonText;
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
    // README GENERATOR UI (delegated to js/modules/readme-ui-controller.js)
    // =============================================================================
    if (window.Elab2ArcReadmeUI && typeof window.Elab2ArcReadmeUI.init === 'function') {
      window.Elab2ArcReadmeUI.init({
        getFs: () => fs,
        getBranch: () => mainOrMaster,
        resetStatusInfo: () => { statusInfo = ''; },
        updateInfo,
        refreshTree,
        commitPush,
        buildRepoFileUrl,
        updateGitLabProjectDescription,
        showToast,
        showWarningToast,
        showErrorToast
      });
    }
    const syncAdvancedReadmeUI = (...args) => window.Elab2ArcReadmeUI?.syncAdvancedReadmeUI(...args);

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

    // Conversion Metadata History & Viewer UI (delegated to js/modules/metadata-history-ui.js)
    if (window.Elab2ArcMetadataUI && typeof window.Elab2ArcMetadataUI.init === 'function') {
      window.Elab2ArcMetadataUI.init({
        deriveTraceChangesUrl,
        getSessionHistory: () => conversionHistory
      });
    }
    const renderConversionHistory = () => window.Elab2ArcMetadataUI?.renderConversionHistory();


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

    function generateProtocolFilename(elabid, title) {
      return window.Elab2ArcFsService.generateProtocolFilename(elabid, title);
    }

    function generateExperimentFolderName(elabid, title) {
      return window.Elab2ArcFsService.generateExperimentFolderName(elabid, title);
    }

    function generateUploadFileName(realname, uploadId) {
      return window.Elab2ArcFsService.generateUploadFileName(realname, uploadId);
    }

    function migrateOldFilenames(datasetPath, uploads) {
      const migrated = window.Elab2ArcFsService.migrateOldFilenames(fs, datasetPath, uploads);
      if (migrated.length > 0) {
        console.log(`Migrated ${migrated.length} file(s) to new naming scheme`);
      }
    }

    async function cleanTrackedFiles(gitRoot, dirPath) {
      return window.Elab2ArcFsService.cleanElab2ArcFiles(fs, dirPath);
    }

    // Strips the "app/download.php?...f=" prefix of eLabFTW upload URLs so that src/href keep only the stored file path.
    function stripDownloadPhp(html) {
      return html.replace(/app\/download\.php[^"'\s>]*?[?&]f=/g, "");
    }

    function resolveEntryBasePath(targetPath, arcDir, assayId) {
      return window.Elab2ArcFsService.resolveEntryBasePath(targetPath, arcDir, assayId);
    }

    function gitRootForTarget(targetPath, arcDir) {
      return window.Elab2ArcFsService.gitRootForTarget(targetPath, arcDir);
    }

    function entryTargetInArc(targetPath, arcDir, title) {
      return window.Elab2ArcFsService.entryTargetInArc(targetPath, arcDir, title);
    }

    function buildEntryDatasetReadme({ isStudy, elabid, res, params, assayId, datahubURL, dataFolderName, experimentFolderName, protocolFilename }) {
      const folderTitle = isStudy ? 'Resources' : 'Dataset';
      const folderLower = isStudy ? 'resources' : 'dataset';
      const filesDesc = res.uploads && res.uploads.length > 0
        ? `This folder contains ${res.uploads.length} file(s) uploaded in the original eLabFTW experiment.`
        : 'No files were uploaded in the original eLabFTW experiment.';
      return `# ${folderTitle}

## Overview
This ${folderLower} folder contains files converted from eLabFTW experiment.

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
${filesDesc}

## Notes
- All file references in the protocol markdown have been updated to point to their new locations in this ARC
- Original eLabFTW links are preserved for reference and traceability
- This conversion was performed automatically by the elab2ARC tool

---
*Generated by [elab2ARC](https://github.com/nfdi4plants/elab2arc)*
`;
    }

    /**
     * Stage 1 of processExperiment: prepare protocol HTML/Markdown, create ARC folders,
     * download/rewrite uploads, render status card, and write protocol .md + README.elab2arc.md.
     */
    async function prepareExperimentProtocolAndFiles({ totalEntries, elabid, params, res, datahubURL, arcDir, instance, entryType, assayId, baseProgress }) {
      // eLabFTW returns body: null for an empty entry — fall back to '' before string operations
      let protocol = window.elabEditedBodies[elabid] || res.body || '';
      const elabBase = instance.replace("api/v2/", "");
      protocol = stripDownloadPhp(protocol);
      const cleanedRawProtocolBody = protocol;
      protocol = protocol.replaceAll('<a href="experiments.php?', `<a target="_blank" href="${elabBase}experiments.php?`);
      protocol = protocol.replaceAll('<a href="database.php?', `<a target="_blank" href="${elabBase}database.php?`);
      const protocolHTML = protocol;

      let markdown = turndownService.turndown(protocol);
      const extraFieldsMarkdown = await Elab2ArcExtraFields.formatAsMarkdown(res.metadata_decoded, instance, params.elabtoken);
      if (extraFieldsMarkdown) markdown += extraFieldsMarkdown;

      const targetPathInput = document.getElementById("targetPath");
      let targetPath = targetPathInput ? targetPathInput.value.trim() : "";
      if (!targetPath && arcDir) {
        targetPath = `${arcDir}/assays`;
        if (targetPathInput) {
          targetPathInput.value = targetPath;
          targetPathInput.classList.add("is-valid");
        }
      }

      const gitName = datahubURL.slice(0, -4);
      const gitRoot = gitRootForTarget(targetPath, arcDir);
      const { baseAssayPath, useExistingStructure } = resolveEntryBasePath(targetPath, arcDir, assayId);
      const isStudy = baseAssayPath.toLowerCase().includes('/studies/');
      const dataFolderName = isStudy ? "resources" : "dataset";
      const protocolPath = memfsPathJoin(baseAssayPath, "protocols");
      const datasetPath = memfsPathJoin(baseAssayPath, dataFolderName);

      await createAssay(assayId, baseAssayPath, useExistingStructure, { protocols: "protocols", datasets: dataFolderName }, gitRoot);

      const progressStep1 = baseProgress + (1 / totalEntries) * 90 * 0.3;
      if (!useExistingStructure) {
        const isaFileName = isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx';
        updateInfo(`${isaFileName} has been updated at <b>${assayId}</b>`, progressStep1);
        const isaPath = `${baseAssayPath.replace(gitRoot, "")}/${isaFileName}`;
        try { await git.add({ fs, dir: gitRoot, filepath: isaPath }); } catch (error) {
          console.warn(`Could not add ISA file to git: ${isaPath}`, error);
        }
      } else {
        const targetName = baseAssayPath.split('/').pop();
        const structureType = targetPath && targetPath.includes('/studies/') ? 'study' : 'assay';
        updateInfo(`No isa.assay.xlsx generated - adding to existing ${structureType}: <b>${targetName}</b>`, progressStep1);
      }

      const protocolFilename = generateProtocolFilename(elabid, res.title);
      let prevSyncRecord = null;
      if (window.Elab2ArcSync && typeof window.Elab2ArcSync.readRecord === 'function') {
        try {
          prevSyncRecord = await window.Elab2ArcSync.readRecord(fs, gitRoot, params.instance, entryType, elabid, toRepoRelPath(gitRoot, baseAssayPath));
        } catch (_) {}
      }

      let statusHTML = `
          <table class="table table-striped table-hover mb-0">
            <thead><tr><th>eLabFTW Experiment ${escapeSyncHtml(elabid)}</th><th>ARC files updated</th></tr></thead>
            <tbody>
              <tr>
                <td id="protocolHTML" data-label="eLabFTW Experiment ${escapeSyncHtml(elabid)}">${sanitizeProtocolHtml(protocolHTML)}</td>
                <td data-label="ARC files updated">
                  ARC file path is ${escapeSyncHtml(protocolPath)}/${escapeSyncHtml(protocolFilename)}<br>
                  <a href="${escapeSyncHtml(buildRepoFileUrl(gitName, mainOrMaster, baseAssayPath.replace(gitRoot, "") + '/protocols/' + protocolFilename))}" target="_blank">Click to check the file</a>
                </td>
              </tr>`;

      [statusHTML, markdown] = await processUploadsAndReplaceUrls(
        res.uploads, baseAssayPath, gitRoot, assayId, datahubURL, params,
        baseProgress, totalEntries, statusHTML, markdown, protocolHTML, elabid, res, entryType
      );
      statusHTML = (statusHTML + "</tbody></table>").replaceAll("<img", "<img class='img-fluid'");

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

      const protocolMdPath = memfsPathJoin(protocolPath, protocolFilename);
      const relativeProtocolPath = toRepoRelPath(gitRoot, protocolMdPath);
      const mdBaseline = await window.Elab2ArcFsService.resolveHeadBaseline({
        fs, git, gitRoot, targetRelPath: relativeProtocolPath, prevSyncRecord,
        fallbackSubdir: 'protocols', fallbackPattern: new RegExp(`_${elabid}_.*\\.elab2arc\\.md$`)
      });
      const mdStatus = window.Elab2ArcFsService.classifyTextAgainstHead({ baseline: mdBaseline, nextText: markdown }).status;

      await fs.promises.writeFile(protocolMdPath, markdown);
      await git.add({ fs, dir: gitRoot, filepath: relativeProtocolPath });

      // Left unstaged here so commitPush's gitAddAll(gitRoot, lfsCtx) routes dataset/ via GitLFSService
      const experimentFolderName = generateExperimentFolderName(elabid, res.title);
      const readmeContent = buildEntryDatasetReadme({ isStudy, elabid, res, params, assayId, datahubURL, dataFolderName, experimentFolderName, protocolFilename });
      await fs.promises.writeFile(memfsPathJoin(datasetPath, 'README.elab2arc.md'), readmeContent);

      return {
        markdown, cleanedRawProtocolBody, gitName, gitRoot, baseAssayPath, useExistingStructure,
        isStudy, dataFolderName, protocolPath, datasetPath, protocolFilename, prevSyncRecord, mdStatus, entryDiffSlot
      };
    }

    /**
     * Stage 2b of processExperiment: cache normalized LLM data, capture & save graph PNG
     * (immediately releasing base64 RAM), save .elab2arc.json (classified vs HEAD), and save .graph.html.
     */
    async function persistExperimentLlmArtifacts({
      llmData, previewCacheKey, baseAssayPath, gitRoot, protocolFilename, prevSyncRecord,
      elabid, assayId, res, baseProgress, entryType, entryInstance, entryContentHash
    }) {
      const normalizedData = normalizeAndCacheLLMData(llmData, previewCacheKey, assayId, res.title, {
        entryType, instance: entryInstance, contentHash: entryContentHash
      });

      const hasCachedPng = Boolean(window._previewLLMCache?.[previewCacheKey]?.pngDataUrl);
      if (!hasCachedPng) {
        updateInfo(`📸 Capturing protocol graph for: <b>${assayId}</b>`, baseProgress + 0.45);
        await renderLLMGraphAndCapturePNG(normalizedData, previewCacheKey, 'llmGraphCaptureContainer', false);
      } else {
        console.log('[ISA Gen] Using pre-captured graph PNG from cache for', previewCacheKey);
      }
      updateInfo(`✓ Extracted ${normalizedData.protocols?.length || 0} protocol step(s) for: <b>${assayId}</b>`, baseProgress + 0.5);

      let jsonStatus = 'none';
      let jsonDiff = null;
      let jsonRelPath = '';
      let jsonBaselinePath = '';
      const protoFolderPath = memfsPathJoin(baseAssayPath, 'protocols');
      const jsonFilename = protocolFilename.replace('.md', '.json');

      try {
        if (!fs.existsSync(protoFolderPath)) fs.mkdirSync(protoFolderPath, { recursive: true });
        const elab2arcJsonPath = memfsPathJoin(protoFolderPath, jsonFilename);
        jsonRelPath = toRepoRelPath(gitRoot, elab2arcJsonPath);

        const jsonBaseline = await window.Elab2ArcFsService.resolveHeadBaseline({
          fs, git, gitRoot, targetRelPath: jsonRelPath, prevSyncRecord,
          fallbackSubdir: 'protocols', fallbackPattern: new RegExp(`_${elabid}_.*\\.elab2arc\\.json$`)
        });
        const jsonClassified = window.Elab2ArcFsService.classifyJsonAgainstHead({
          baseline: jsonBaseline, nextJson: normalizedData, diffJson: window.Elab2ArcSync?.diffJson
        });
        jsonStatus = jsonClassified.status;
        jsonDiff = jsonClassified.diff;
        jsonBaselinePath = jsonClassified.baselinePath;

        await fs.promises.writeFile(elab2arcJsonPath, JSON.stringify(normalizedData, null, 2));
        try {
          await fs.promises.access(elab2arcJsonPath);
          await git.add({ fs, dir: gitRoot, filepath: jsonRelPath });
        } catch (gitError) {
          console.error(`[ISA Gen] Error adding ${jsonFilename} to git:`, gitError);
        }

        const cacheEntry = window._previewLLMCache?.[previewCacheKey];
        if (cacheEntry && cacheEntry.pngDataUrl) {
          try {
            const pngPath = memfsPathJoin(protoFolderPath, protocolFilename.replace('.md', '.png'));
            const binaryString = atob(cacheEntry.pngDataUrl.replace(/^data:image\/png;base64,/, ''));
            const pngBytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) pngBytes[i] = binaryString.charCodeAt(i);
            await fs.promises.writeFile(pngPath, pngBytes);
            await git.add({ fs, dir: gitRoot, filepath: toRepoRelPath(gitRoot, pngPath) });
          } catch (pngError) {
            console.warn('[ISA Gen] Error saving LLM graph PNG:', pngError);
          } finally {
            // Release multi-MB PNG base64 after writing to memfs so 70+ entry batches stay lean
            cacheEntry.pngDataUrl = null;
          }
        }

        try {
          const htmlPath = memfsPathJoin(protoFolderPath, protocolFilename.replace('.md', '.graph.html'));
          await fs.promises.writeFile(htmlPath, generateLLMGraphHTML(normalizedData, res.title || assayId));
          await git.add({ fs, dir: gitRoot, filepath: toRepoRelPath(gitRoot, htmlPath) });
        } catch (htmlError) {
          console.warn('[ISA Gen] Error saving interactive graph HTML:', htmlError);
        }
      } catch (jsonError) {
        console.error(`[ISA Gen] Error saving ${jsonFilename}:`, jsonError);
      }

      return { llmData: normalizedData, jsonStatus, jsonDiff, jsonRelPath, jsonBaselinePath };
    }

    /**
     * Stage 3 of processExperiment: generate isa.study.xlsx or isa.assay.xlsx, reconcile unchanged
     * bytes against HEAD, stage to git, and register to the investigation workbook if provided.
     */
    async function generateAndReconcileExperimentIsa({
      baseAssayPath, gitRoot, assayId, useExistingStructure, isStudy, entryType, res, email,
      protocolInfo, datasetInfo, llmData, prevSyncRecord, investigation, baseProgress
    }) {
      const isaMetadata = {
        measurementType: 'eLabFTW experiment',
        technologyType: entryType === 'resource' ? 'database resource' : 'experiment',
        platform: 'eLabFTW',
        lastName: res.lastname || '',
        firstName: res.firstname || '',
        familyName: res.lastname || '',
        email,
        affiliation: res.team_name || ''
      };
      const isaType = isStudy ? 'study' : 'assay';
      const assayIdentifier = useExistingStructure ? baseAssayPath.split('/').filter(Boolean).pop() : assayId;
      updateInfo(`📝 Generating ISA ${isaType} file for: <b>${assayIdentifier}</b>`, baseProgress + 0.6);

      const isaFileName = isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx';
      const isaRelPath = toRepoRelPath(gitRoot, `${baseAssayPath}/${isaFileName}`);
      const isaBaseline = await window.Elab2ArcFsService.resolveHeadBaseline({
        fs, git, gitRoot, targetRelPath: isaRelPath, prevSyncRecord,
        fallbackRelPath: prevSyncRecord?.target ? `${prevSyncRecord.target}/${isaFileName}` : ''
      });

      const isaFilePath = isStudy
        ? await Elab2ArcISA.generateIsaStudy(baseAssayPath, assayIdentifier, isaMetadata, protocolInfo, datasetInfo, llmData)
        : await Elab2ArcISA.generateIsaAssayElab2arcWithDatamap(baseAssayPath, assayIdentifier, isaMetadata, protocolInfo, datasetInfo, llmData);

      if (!isaFilePath) {
        updateInfo(`⚠️ ISA file generation failed for: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
        return { currIsaSnapshot: null, isaStatus: 'none', isaDiff: null, isaRelPath, isaBaselinePath: isaBaseline.baselinePath };
      }

      const currIsaSnapshot = await extractIsaSnapshotSafe(isaFilePath, null, isaType);
      const isaClassified = await window.Elab2ArcFsService.classifyAndReconcileIsaAgainstHead({
        fs, isaFilePath, targetRelPath: isaRelPath, baseline: isaBaseline, currSnapshot: currIsaSnapshot,
        extractPrevSnapshot: (bytes) => extractIsaSnapshotSafe(null, bytes, isaType),
        diffIsa: window.Elab2ArcSync?.diffIsa
      });
      if (isaClassified.restoredHeadBytes) {
        console.log(`[ISA Diff] ${isaRelPath} unchanged vs. HEAD — skipped binary rewrite`);
      } else if (isaClassified.status === 'modified' && isaClassified.diff) {
        console.log(`[ISA Diff] ${isaRelPath}: ${isaClassified.diff.summary}`);
      }

      try {
        await git.add({ fs, dir: gitRoot, filepath: toRepoRelPath(gitRoot, isaFilePath) });
        updateInfo(`✓ ISA ${isaType} file created for: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
      } catch (gitError) {
        console.warn(`[ISA Gen] Could not add ISA file to git:`, gitError);
        updateInfo(`⚠️ ISA file created but not added to git: <b>${assayIdentifier}</b>`, baseProgress + 0.8);
      }

      if (investigation) {
        try {
          if (isStudy) {
            await Elab2ArcISA.registerStudyToInvestigation(investigation, baseAssayPath, assayIdentifier);
          } else {
            const pathParts = baseAssayPath.split('/');
            const studiesIndex = pathParts.findIndex(p => p.toLowerCase() === 'studies');
            const parentStudyName = (studiesIndex >= 0 && studiesIndex + 1 < pathParts.length) ? pathParts[studiesIndex + 1] : null;
            await Elab2ArcISA.registerAssayToInvestigation(investigation, baseAssayPath, assayIdentifier, parentStudyName);
          }
        } catch (regError) {
          console.warn(`[ISA Gen] Could not register ${isaType} to investigation:`, regError);
        }
      }

      return {
        currIsaSnapshot,
        isaStatus: isaClassified.status,
        isaDiff: isaClassified.diff,
        isaRelPath,
        isaBaselinePath: isaClassified.baselinePath
      };
    }

    /**
     * Stage 4 of processExperiment: persist conversion metadata (elab2arc-metadata/),
     * compute specificFileUrl, and write/stage the canonical elab2arc-metadata/sync.json record.
     */
    async function saveExperimentMetadataAndSyncRecord({
      elabid, res, users, params, entryType, isStudy, baseAssayPath, gitRoot, gitName,
      protocolFilename, llmConfig, llmData, hasProtocolText, lastAgentTrace, currIsaSnapshot, conversionStartTime
    }) {
      const llmRequestedNow = Boolean(llmConfig.enabled);
      const llmModel = llmRequestedNow
        ? (llmConfig.modelRequested || window.Elab2ArcLLM?.getSelectedModel?.() || 'unknown')
        : null;
      const llmModelUsed = llmRequestedNow ? (window.Elab2ArcLLM?.lastUsedModel || llmModel) : null;

      if (window.Elab2ArcMetadata) {
        try {
          const promptData = llmRequestedNow && window.getCustomPromptSections ? window.getCustomPromptSections() : null;
          const fullPrompt = promptData
            ? `${promptData.systemRole}\n\n${promptData.jsonSchema}\n\n${promptData.extractionRules}\n\n${promptData.examples}`
            : '';
          const conversionMetadata = window.Elab2ArcMetadata.createConversionMetadata({
            elabftw: { experimentId: elabid, title: res.title, author: res.fullname, team: res.team_name || '', instance: params.instance, type: entryType },
            llmEnabled: llmRequestedNow,
            llmModel,
            llmModelUsed,
            promptSections: promptData,
            fullPrompt,
            apiParams: {
              temperature: 0.1,
              max_tokens: window.Elab2ArcLLM?.getDefaultMaxTokens ? window.Elab2ArcLLM.getDefaultMaxTokens(llmModelUsed) : 65536,
              stream: true
            },
            chunkInfo: { required: false, chunkCount: 1, chunkSizes: [] },
            tokenInfo: { estimated: 0, actual: 0 },
            results: {
              status: llmData ? 'success' : (llmRequestedNow ? (hasProtocolText ? 'failed' : 'skipped_empty') : 'llm_disabled'),
              samplesExtracted: llmData?.samples?.length || 0,
              protocolsExtracted: llmData?.protocols?.length || 0,
              errors: [],
              warnings: []
            },
            files: {
              protocolPath: `protocols/${protocolFilename}`,
              isaPath: isStudy ? 'isa.study.xlsx' : 'isa.assay.xlsx',
              dataFiles: (res.uploads || []).map(u => {
                const sanitized = u.real_name.replace(/[^a-zA-Z0-9_,.\-+%$|(){}[\]*=#?&$!^°<>;]/g, "_");
                return `${isStudy ? 'resources' : 'dataset'}/${generateUploadFileName(sanitized, u.id)}`;
              })
            },
            agentTrace: lastAgentTrace,
            startTime: conversionStartTime,
            endTime: Date.now()
          });

          const metadataPath = await window.Elab2ArcMetadata.saveMetadataToARC(conversionMetadata, baseAssayPath);
          if (metadataPath) {
            if (window.displayConversionMetadata) window.displayConversionMetadata(conversionMetadata);
            try {
              const waitForFile = async (filePath, maxRetries = 5, delayMs = 100) => {
                for (let i = 0; i < maxRetries; i++) {
                  if (fs.existsSync(filePath)) return true;
                  await new Promise(resolve => setTimeout(resolve, delayMs));
                }
                return false;
              };
              if (!(await waitForFile(metadataPath))) throw new Error(`Metadata file not found: ${metadataPath}`);
              await git.add({ fs, dir: gitRoot, filepath: toRepoRelPath(gitRoot, metadataPath) });
              const latestFullPath = `${baseAssayPath}/elab2arc-metadata/latest.json`;
              if (await waitForFile(latestFullPath)) {
                await git.add({ fs, dir: gitRoot, filepath: toRepoRelPath(gitRoot, latestFullPath) });
              }
            } catch (gitError) {
              console.warn('[Metadata] Could not add metadata to git:', gitError);
            }
          }
        } catch (metadataError) {
          console.error('[Metadata] Error saving conversion metadata:', metadataError);
        }
      }

      const relativeAssayPath = toRepoRelPath(gitRoot, baseAssayPath);
      const protocolFileNameForUrl = (llmRequestedNow && llmData) ? protocolFilename.replace('.md', '.json') : protocolFilename;
      const specificFileUrl = buildRepoFileUrl(gitName, mainOrMaster, `${relativeAssayPath}/protocols/${protocolFileNameForUrl}`);
      window._lastConversionFileUrl = specificFileUrl;

      let syncRecord = null;
      if (window.Elab2ArcSync) {
        try {
          const syncLlmModel = llmRequestedNow ? (llmModelUsed || llmModel || llmConfig.modelRequested || '') : '';
          syncRecord = Elab2ArcSync.buildRecord({
            instance: params.instance,
            entryType,
            entry: withOwnerEmail(res, users),
            targetPath: baseAssayPath.replace(gitRoot, ""),
            isa: currIsaSnapshot,
            tool: `elab2ARC v${version}`,
            llm: Boolean(llmRequestedNow && llmData),
            llmRequested: llmRequestedNow,
            llmModel: syncLlmModel || undefined,
            llmModelRequested: (llmRequestedNow ? llmConfig.modelRequested : '') || undefined,
            llmProvider: (llmRequestedNow ? llmConfig.provider : '') || undefined
          });
          const syncRecordPath = await Elab2ArcSync.writeRecord(fs, gitRoot, syncRecord);
          await git.add({ fs, dir: gitRoot, filepath: syncRecordPath });
          console.log(`[Sync] Recorded ${syncRecordPath} (${syncRecord.schema})`);
        } catch (syncError) {
          console.warn('[Sync] Could not write sync record, continuing without it:', syncError);
          syncRecord = null;
        }
      }

      return { syncRecord, specificFileUrl };
    }

    async function processExperiment(completedEntries, totalEntries, elabid, params, res, users, datahubURL, arcDir, instance, entryType, investigation = null) {
      const baseProgress = (completedEntries / totalEntries) * 90;
      updateInfo(`Processing entry ${completedEntries + 1}/${totalEntries}: <b>${elabid}</b>`, baseProgress);

      const assayId = formatAssayId(res.title);
      const user = users.find(e => e.fullname === res.fullname);
      const email = user?.email || '';

      // Stage 1: protocol HTML/Markdown, directory setup, uploads, status card, .md + README.elab2arc.md
      const prep = await prepareExperimentProtocolAndFiles({
        totalEntries, elabid, params, res, datahubURL, arcDir, instance, entryType, assayId, baseProgress
      });
      const {
        markdown, cleanedRawProtocolBody, gitName, gitRoot, baseAssayPath, useExistingStructure,
        isStudy, dataFolderName, protocolPath, datasetPath, protocolFilename, prevSyncRecord, mdStatus, entryDiffSlot
      } = prep;

      const conversionStartTime = Date.now();
      // Capture ONE immutable LLM execution config snapshot at entry start so the LLM gate,
      // _previewLLMCache match, aiMode flags, and sync.json record can NEVER diverge mid-run.
      const llmConfig = window.Elab2ArcStore.getState().getLlmExecutionConfig();
      const hasProtocolText = Boolean(markdown && markdown.trim());

      let llmData = null;
      let lastAgentTrace = null;
      let jsonStatus = 'none', jsonDiff = null, jsonRelPath = '', jsonBaselinePath = '';
      let currIsaSnapshot = null, isaStatus = 'none', isaDiff = null, isaRelPath = '', isaBaselinePath = '';

      // Stages 2 & 3: AI extraction, graph/JSON persistence, and ISA-Tab workbook generation
      try {
        const isaProtocolPath = protocolPath || memfsPathJoin(baseAssayPath, 'protocols');
        const isaDataPath = datasetPath || memfsPathJoin(baseAssayPath, dataFolderName);
        const protocolInfo = Elab2ArcISA.extractProtocolInfo(isaProtocolPath);
        const datasetInfo = Elab2ArcISA.extractDatasetInfo(isaDataPath);

        if (llmConfig.enabled) {
          const llmStreamEl = document.getElementById('llmStreamInfo');
          const submitStatusEl = document.getElementById('submitStatus');
          let agentUiCtrl = null;
          const extMod = window.Elab2ArcEntryExtraction;
          const entryInstance = params.instance || instance || '';
          const entryContentHash = extMod?.computeEntryContentHash ? extMod.computeEntryContentHash(cleanedRawProtocolBody, res.metadata_decoded) : '';
          const previewCacheKey = extMod?.makePreviewCacheKey ? extMod.makePreviewCacheKey({ id: elabid, entryType, instance: entryInstance }) : String(elabid);
          const cachedPreviewMatch = extMod?.findPreviewCacheEntry
            ? extMod.findPreviewCacheEntry(window._previewLLMCache, { id: elabid, entryType, instance: entryInstance })
            : (window._previewLLMCache?.[elabid] ? { key: String(elabid), entry: window._previewLLMCache[elabid] } : null);

          const extractionRes = await window.Elab2ArcEntryExtraction.runEntryExtraction({
            llmConfig, markdown, assayId, elabid, entryType,
            instance: entryInstance, contentHash: entryContentHash, requireContentHash: true,
            protocolMetadata: { protocolFilename, protocolPath: `${toRepoRelPath(gitRoot, baseAssayPath)}/protocols/${protocolFilename}`, assayId },
            gitRoot, datasetPath: isaDataPath, baseProgress,
            cachedPreview: cachedPreviewMatch ? cachedPreviewMatch.entry : null,
            fs, edgeOcr: window.Elab2ArcEdgeOCR || null, agent: window.Elab2ArcAgent || null,
            llm: window.Elab2ArcLLM || null, dmpBridge: window.Elab2ArcDmpBridge || null,
            pendingLaunchDmp: window._pendingLaunchDmp || null,
            signal: window._activeBatchAbortController ? window._activeBatchAbortController.signal : null,
            createAbortError: createUserAbortError,
            fetchLinkedEntry: async (linkedId, linkedType) => {
              const raw = await fetchElabJSON(params.elabtoken, `${linkedType === 'resource' ? 'items' : 'experiments'}/${linkedId}`, params.instance);
              return { title: raw?.title || '', body: raw?.body || '' };
            },
            extraSecrets: [params.elabtoken, params.datahubtoken],
            onInfo: (msg, pct) => updateInfo(msg, pct),
            onToast: (msg, level) => { if (typeof showToast === 'function') showToast(msg, level); },
            onBeforeLlm: () => {
              if (llmStreamEl) bootstrap.Collapse.getOrCreateInstance(llmStreamEl).show();
              if (submitStatusEl) bootstrap.Collapse.getOrCreateInstance(submitStatusEl).hide();
            },
            onAfterLlm: () => {
              if (llmStreamEl) bootstrap.Collapse.getOrCreateInstance(llmStreamEl).hide();
              if (submitStatusEl) bootstrap.Collapse.getOrCreateInstance(submitStatusEl).show();
            },
            onAgentStart: ({ steering }) => {
              window._elab2arcActiveSteering = steering;
              const agentPanel = document.getElementById('agentActivityPanel');
              if (agentPanel && window.Elab2ArcAgentUI?.createAgentPanelController) {
                if (!window._elab2arcAgentUiCtrl) window._elab2arcAgentUiCtrl = window.Elab2ArcAgentUI.createAgentPanelController(agentPanel);
                agentUiCtrl = window._elab2arcAgentUiCtrl;
                document.getElementById('agentActivityAccordionItem')?.classList.remove('d-none');
                agentUiCtrl.attachRun({ steering });
                const agentCollapseEl = document.getElementById('agentActivityCollapse');
                if (agentCollapseEl && window.bootstrap?.Collapse) window.bootstrap.Collapse.getOrCreateInstance(agentCollapseEl, { toggle: false }).show();
              }
            },
            onAgentEnd: () => { window._elab2arcActiveSteering = null; },
            onAgentEvent: (ev) => { if (agentUiCtrl) agentUiCtrl.handleEvent(ev); }
          });

          llmData = extractionRes.llmData;
          if (extractionRes.agentTrace) lastAgentTrace = extractionRes.agentTrace;
          if (extractionRes.agentReport) {
            if (!Array.isArray(window._lastAgentReports)) window._lastAgentReports = [];
            window._lastAgentReports.push({ entry: `${entryType} ${elabid}`, ...extractionRes.agentReport });
          }

          if (llmData) {
            const persisted = await persistExperimentLlmArtifacts({
              llmData, previewCacheKey, baseAssayPath, gitRoot, protocolFilename, prevSyncRecord,
              elabid, assayId, res, baseProgress, entryType, entryInstance, entryContentHash
            });
            ({ llmData, jsonStatus, jsonDiff, jsonRelPath, jsonBaselinePath } = persisted);
          } else if (hasProtocolText) {
            const llmFailReason = extractionRes.failReason || 'unknown reason';
            console.warn('[ISA Gen] LLM extraction returned no data:', llmFailReason);
            updateInfo(`⚠️ LLM extraction failed (${llmFailReason}), using default structure for: <b>${assayId}</b>`, baseProgress + 0.5);
          }
        }

        const isaRes = await generateAndReconcileExperimentIsa({
          baseAssayPath, gitRoot, assayId, useExistingStructure, isStudy, entryType, res, email,
          protocolInfo, datasetInfo, llmData, prevSyncRecord, investigation, baseProgress
        });
        ({ currIsaSnapshot, isaStatus, isaDiff, isaRelPath, isaBaselinePath } = isaRes);
      } catch (isaError) {
        // Never swallow user cancellation (Stop button) inside the experimental ISA catch block
        if (isaError && (isaError.isUserAbort || isaError.name === 'AbortError')) {
          throw isaError;
        }
        console.error('[ISA Gen] ISA generation failed (experimental feature):', isaError);
        updateInfo(`⚠️ ISA generation error for: <b>${assayId}</b>`, baseProgress + 0.8);
      }

      if (entryDiffSlot && window.Elab2ArcTables?.renderChangedEntryDiffHtml) {
        entryDiffSlot.innerHTML = window.Elab2ArcTables.renderChangedEntryDiffHtml({
          mdStatus, isaStatus, isaDiff, isaRelPath, isaBaselinePath, currIsaSnapshot,
          jsonStatus, jsonDiff, jsonRelPath, jsonBaselinePath, currJson: llmData
        });
      }

      // Stage 4: conversion metadata, specificFileUrl, and canonical sync record
      const { syncRecord, specificFileUrl } = await saveExperimentMetadataAndSyncRecord({
        elabid, res, users, params, entryType, isStudy, baseAssayPath, gitRoot, gitName,
        protocolFilename, llmConfig, llmData, hasProtocolText, lastAgentTrace, currIsaSnapshot, conversionStartTime
      });

      finalizeExperimentDisplay(baseProgress, totalEntries, specificFileUrl);
      await commitPush(
        params.datahubtoken, datahubURL, res.fullname, email, arcDir, gitRoot, elabid, res.title,
        assayId, isStudy, res.uploads?.length || 0, baseAssayPath.replace(gitRoot, ""),
        protocolFilename, res.team_name, params.instance.replace('api/v2/', ''),
        completedEntries, totalEntries, entryType, specificFileUrl, syncRecord
      );
      return syncRecord;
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
      const uploadList = Array.isArray(uploads) ? uploads : Object.values(uploads || {});
      const gitName = datahubURL.slice(0, -4);
      const isStudy = baseAssayPath.toLowerCase().includes('/studies/');
      const containerFolder = isStudy ? 'resources' : 'dataset';
      const experimentFolderName = generateExperimentFolderName(elabid, res.title);
      const containerPath = memfsPathJoin(baseAssayPath, containerFolder);
      const experimentPath = memfsPathJoin(containerPath, experimentFolderName);

      // Clean only this experiment's files (preserve manual additions)
      if (fs.existsSync(experimentPath)) {
        await cleanTrackedFiles(gitRoot, experimentPath);
        migrateOldFilenames(experimentPath, uploadList);
      } else {
        fs.mkdirSync(experimentPath, { recursive: true });
      }

      if (uploadList.length === 0) return [statusHTML, markdown];

      await fs.promises.mkdir(experimentPath, { recursive: true });
      const uploadScope = entryType === 'resource' ? 'items' : 'experiments';
      const datahubToken = getDatahubToken();
      const lfsProxy = getCorsProxyNoTrailingSlash();
      const lfsAuth = window.GitLFSService ? `Basic ${btoa('oauth2:' + datahubToken)}` : '';
      const baseRelDir = `${baseAssayPath.replace(gitRoot, '')}/${containerFolder}/${experimentFolderName}`;

      // Fetch attachment binaries with bounded concurrency (4x faster on multi-file entries)
      const fetchedBlobs = new Array(uploadList.length);
      const concurrency = Math.min(4, uploadList.length);
      let nextIdx = 0;
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (nextIdx < uploadList.length) {
          const i = nextIdx++;
          const upload = uploadList[i];
          fetchedBlobs[i] = await fetchElabFiles(
            params.elabtoken,
            `${uploadScope}/${res.id}/uploads/${upload.id}?format=binary`,
            params.instance
          );
        }
      }));

      // Write, stage, and rewrite URLs in deterministic upload order (single Blob URL per upload)
      const htmlRows = [];
      for (let i = 0; i < uploadList.length; i++) {
        const upload = uploadList[i];
        const blob = fetchedBlobs[i];
        const realname = upload.real_name.replace(/[^a-zA-Z0-9_,.\-+%$|(){}[\]*=#?&$!^°<>;]/g, '_');
        const longname = upload.long_name;
        const longnameEncoded = encodeURIComponent(longname);
        const fileName = generateUploadFileName(realname, upload.id);
        const fullPath = memfsPathJoin(experimentPath, fileName);
        const relativeFilePath = `${baseRelDir}/${fileName}`;
        const objectUrl = URL.createObjectURL(blob);

        statusHTML = statusHTML
          .replaceAll(longname, objectUrl)
          .replaceAll(longnameEncoded, objectUrl)
          .replace(/&amp;storage=[12]/g, '');

        const mdTarget = `../${containerFolder}/${experimentFolderName}/${fileName}`;
        markdown = markdown
          .replaceAll(longname, mdTarget)
          .replaceAll(longnameEncoded, mdTarget)
          .replace(/&storage=./g, '');

        await fs.promises.writeFile(fullPath, new Uint8Array(await blob.arrayBuffer()));

        if (window.GitLFSService) {
          try {
            const lfsResult = await GitLFSService.addFileWithLFS(
              fs, git, gitRoot, relativeFilePath, datahubURL, lfsAuth, lfsProxy
            );
            if (lfsResult.usedLFS) {
              console.log(`[LFS] File ${fileName} (${GitLFSService.formatBytes(lfsResult.size)}) stored via LFS`);
            }
          } catch (lfsError) {
            console.warn(`[LFS] Upload failed for ${fileName}, falling back to plain git.add:`, lfsError.message || lfsError);
            showWarningToast(`"${fileName}" was committed without Git LFS (LFS upload failed: ${lfsError.message || lfsError}). It's a regular file in the repo, not an LFS pointer.`);
            await git.add({ fs, dir: gitRoot, filepath: relativeFilePath });
          }
        } else {
          await git.add({ fs, dir: gitRoot, filepath: relativeFilePath });
        }

        const repoLink = buildRepoFileUrl(gitName, mainOrMaster, relativeFilePath);
        const leftCell = blob.type.includes('image')
          ? `<img src="${objectUrl}">`
          : `File name is ${escapeSyncHtml(realname)}`;
        htmlRows.push(`
          <tr>
            <td>${leftCell}</td>
            <td>
              Submitted ARC file path is: ${escapeSyncHtml(relativeFilePath)}.<br>
              <a href="${escapeSyncHtml(repoLink)}" target="_blank">Click to check the file</a>
            </td>
          </tr>`);

        const progressStep2 = baseProgress + (1 / totalEntries) * 90 * (0.4 + ((i + 1) / uploadList.length) * 0.3);
        updateInfo(`Added file ${i + 1}/${uploadList.length}: ${realname}`, progressStep2);
      }

      if (htmlRows.length > 0) statusHTML += htmlRows.join('');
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

    // Experiment Preview & Inline Edit UI (delegated to js/modules/experiment-preview-ui.js)
    if (window.Elab2ArcPreviewUI && typeof window.Elab2ArcPreviewUI.init === 'function') {
      window.Elab2ArcPreviewUI.init({
        typeConfig,
        fetchElabJSON,
        fetchElabFiles,
        generateUploadFileName,
        stripDownloadPhp,
        sanitizeProtocolHtml,
        showToast,
        showWarningToast
      });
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



    // Path, ARCtrl contract, and direct ISA-JSON utilities delegate to pure Elab2ArcFsService
    function normalizePathSeparators(str) {
      return window.Elab2ArcFsService.normalizePathSeparators(str);
    }

    function memfsPathDirname(filePath) {
      return window.Elab2ArcFsService.memfsPathDirname(filePath);
    }

    function memfsPathJoin(...segments) {
      return window.Elab2ArcFsService.memfsPathJoin(...segments);
    }

    window.normalizePathSeparators = normalizePathSeparators;
    window.memfsPathDirname = memfsPathDirname;
    window.memfsPathJoin = memfsPathJoin;

    async function arcWrite(arcPath, arc) {
      return window.Elab2ArcFsService.arcWrite({ fs, Xlsx, arcPath, arc });
    }

    async function fulfillWriteContract(basePath, contract) {
      return window.Elab2ArcFsService.fulfillWriteContract({ fs, Xlsx, basePath, contract });
    }

    async function fulfillReadContract(basePath, contract) {
      return window.Elab2ArcFsService.fulfillReadContract({ fs, Xlsx, basePath, contract });
    }

    function getAllFilePaths(basePath) {
      return window.Elab2ArcFsService.getAllFilePaths(fs, basePath);
    }

    async function read(basePath) {
      return window.Elab2ArcFsService.readArc({ fs, Xlsx, arctrl, basePath });
    }

    async function buildIsaJsonDirectly(arcName) {
      console.warn('[ISA-JSON] Falling back to direct xlsx read for', arcName);
      return window.Elab2ArcFsService.buildIsaJsonDirectly({ fs, Xlsx, arctrl, arcName });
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

          // Clean only target ARC directory and clone
          cleanArcDirectory(fs, gitRoot);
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
        const mappedMode = config.llmMode === 'oneshot' ? 'fast' : (config.llmMode === 'agentic' ? 'thorough' : 'auto');
        const agentSwitch = document.getElementById('enableAgenticModeSwitch');
        if (agentSwitch) {
          agentSwitch.checked = mappedMode === 'thorough';
        }
        if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
          window.Elab2ArcStore.getState().setAiMode(mappedMode, { persist: false });
        }
      }

      // 4b. "Only convert new or changed entries" switch (incremental sync)
      if (config.incrementalSync !== undefined) {
        const useIncremental = config.incrementalSync === 'true' || config.incrementalSync === true;
        if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
          window.Elab2ArcStore.getState().setUnchangedHandling(useIncremental ? 'skip' : 'all', { userExplicit: true });
        }
        const syncSwitch = document.getElementById('incrementalSyncSwitch');
        if (syncSwitch) syncSwitch.checked = useIncremental;
        const skipRadio = document.getElementById('skipUnchangedRadio');
        const reconvertRadio = document.getElementById('reconvertAllRadio');
        if (skipRadio) skipRadio.checked = useIncremental;
        if (reconvertRadio) reconvertRadio.checked = !useIncremental;
      }

      // 5. Trigger conversion
      if (config.autoConvert) {
        if (typeof window.cancelPendingArcSyncCheck === 'function') {
          window.cancelPendingArcSyncCheck();
        }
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
      loading.show();
      try {
        // Ensure a clean target directory in memfs without wiping sibling ARCs
        if (fs && name && !cleanArcDirectory(fs, name) && typeof fs.existsSync === 'function' && fs.existsSync('./' + name)) {
          deleteAll();
        }
        const token = document.getElementById("datahubToken").value;
        await datahubClone(http_url_to_repo, name, token);
        const clonedKey = window.Elab2ArcStoreFactory?.normalizeArcKey
          ? window.Elab2ArcStoreFactory.normalizeArcKey(http_url_to_repo, name)
          : '';
        if (clonedKey) window._clonedArcKey = clonedKey;
        refreshTree("./" + name);
        if (http_url_to_repo) {
          setViewArcBtnState(true, String(http_url_to_repo).replace(/\.git$/, ''));
        }
      } catch (error) {
        console.error(error);
        throw error;  // Re-throw so caller knows clone failed
      } finally {
        loading.hide();
      }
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
      const arcKey = window.Elab2ArcStoreFactory?.normalizeArcKey
        ? window.Elab2ArcStoreFactory.normalizeArcKey(http_url_to_repo, name)
        : '';

      // Check if ARC already exists locally in memfs AND matches remote HEAD
      let alreadyCloned = Boolean(window.Elab2ArcWorkspace?.hasGitRepo(fs, name));
      if (alreadyCloned) {
        const token = (document.getElementById("datahubToken")?.value || '').trim();
        const headCheck = await verifyLocalArcMatchesRemoteHead(fs, name, http_url_to_repo, token);
        if (headCheck.behind) {
          console.log('[Clone] Remote ARC has newer commits, re-cloning:', name);
          alreadyCloned = false;
        }
      }

      try {
        // Show button loading state
        btnContent.classList.add('d-none');
        btnLoading.classList.remove('d-none');
        btn.disabled = true;

        if (alreadyCloned) {
          // Skip clone — ARC already in memfs and up to date
          console.log('[Clone] ARC already present locally, skipping clone:', name);
          btnLoading.innerHTML = `<span>✅ Using local ARC</span>`;
        } else {
          // Perform the actual clone operation
          if (arcKey) evictArcRepoCache(arcKey);
          await cloneARC(http_url_to_repo, name);
        }

        // Update UI info + unified store (gitlabInfo, arcInfo, targetPath)
        document.getElementById('gitlabInfo').textContent = http_url_to_repo;
        document.getElementById('arcInfo').textContent = name + '/';
        setTargetPath(name + '/');
        if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
          window.Elab2ArcStore.getState().setArcTarget({
            name,
            gitUrl: http_url_to_repo,
            webUrl: http_url_to_repo ? String(http_url_to_repo).replace(/\.git$/i, '') : '',
            targetPath: name + '/assays'
          });
        }
        if (typeof window.scheduleArcSyncCheck === 'function') {
          window.scheduleArcSyncCheck({ checkFreshness: true });
        }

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
        const arcKey = window.Elab2ArcStoreFactory?.normalizeArcKey
          ? window.Elab2ArcStoreFactory.normalizeArcKey(url, name)
          : '';
        if (arcKey) {
          evictArcRepoCache(arcKey);
          if (window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
            window.Elab2ArcStore.getState().invalidateArcSyncCache(arcKey);
          }
        }
        await cloneARC(url, name);
        document.getElementById('gitlabInfo').textContent = url;
        document.getElementById('arcInfo').textContent    = name + '/';
        setTargetPath(name + '/');
        if (typeof window.scheduleArcSyncCheck === 'function') {
          window.scheduleArcSyncCheck({ forceRefresh: true, immediate: true });
        }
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

    function formatBytes(bytes) {
      return window.Elab2ArcGitCommitPush ? window.Elab2ArcGitCommitPush.formatBytes(bytes) : `${bytes} Bytes`;
    }

    async function downloadARCAsZip(gitRoot, repoName) {
      try {
        updateInfo("Preparing ZIP archive...", 5);
        showToast("Preparing ZIP archive...", "info", 3000);
        const { blob, filename, totalSize } = await window.Elab2ArcGitCommitPush.buildZipArchive({
          fs,
          JSZip,
          gitRoot,
          repoName,
          yieldAsync: () => (window.Elab2ArcBackgroundGuard ? window.Elab2ArcBackgroundGuard.yieldAsync() : Promise.resolve()),
          onProgress: (msg, progress) => updateInfo(msg, progress)
        });
        updateInfo("Starting download...", 99);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        updateInfo("Download started!", 100);
        showToast(`ZIP archive downloaded: ${filename} (${formatBytes(totalSize)})`, 'success', 5000);
        updateProgressBar(100);
      } catch (error) {
        console.error("[downloadARCAsZip] Error creating ZIP:", error);
        showToast(`Failed to create ZIP: ${error.message}`, 'error', 8000);
        updateInfo("ZIP creation failed", 0);
      }
    }

    function getRepoName(url) {
      return window.Elab2ArcGitCommitPush ? window.Elab2ArcGitCommitPush.getRepoName(url) : url;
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
      try {
        window.dispatchEvent(new CustomEvent('elab2arc:conversion-progress', {
          detail: { progress: cappedProgress }
        }));
      } catch (_) {}
    }

    // Prompt Editor lives in js/modules/prompt-editor-service.js
    // Metadata Viewer & History live in js/modules/metadata-history-ui.js

    addEventListener("hashchange", async () => {
      await softRoute();
    });

    // URL router, unified ARC selection, and Side-by-Side workbench live in js/modules/side-by-side-workbench.js
