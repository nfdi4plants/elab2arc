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
          llmTelemetry: window.Elab2ArcLLM?.getLastCallTelemetry?.() || prev?.llmTelemetry || null,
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

    // Lazy wrapper for MEMfsGUI1006.js global refreshTree (safe when core loads without MEMfsGUI in unit tests)
    const safeRefreshTree = (...args) => (
      typeof refreshTree === 'function'
        ? refreshTree(...args)
        : (typeof window !== 'undefined' && typeof window.refreshTree === 'function' ? window.refreshTree(...args) : undefined)
    );

    // DataHUB / GitLab & GitHub Projects UI (delegated to js/modules/datahub-projects-ui.js)
    if (window.Elab2ArcDatahubProjectsUI && typeof window.Elab2ArcDatahubProjectsUI.init === 'function') {
      window.Elab2ArcDatahubProjectsUI.init({
        getFs: () => fs,
        getGit: () => git,
        getLoadingModal: () => loading,
        getFileExplorerModal: () => fileExplorer,
        arcReadmeText,
        getParameters,
        getDatahubURL,
        getDatahubAPIURL,
        isGitHubHost,
        fetchWithProxyFallback,
        mapGitHubRepoToProject,
        describeTokenPermissionError,
        handleUnauthorized401,
        safeHttpUrl,
        notifyArcSelectionChanged,
        setTargetPath,
        resetViewArcButton,
        setViewArcBtnState,
        cleanArcDirectory,
        deleteAll: () => (typeof deleteAll === 'function' ? deleteAll() : undefined),
        datahubClone,
        arcWrite,
        commitPush,
        evictArcRepoCache,
        readLocalHeadOid,
        verifyLocalArcMatchesRemoteHead,
        refreshTree: safeRefreshTree,
        updateInfo,
        updateProgressBar,
        showToast,
        showSuccessToast,
        showWarningToast,
        showErrorToast
      });
    }
    const checkGitLabConnection = (...args) => window.Elab2ArcDatahubProjectsUI.checkGitLabConnection(...args);
    const fetchUser = (...args) => window.Elab2ArcDatahubProjectsUI.fetchUser(...args);
    const createNewArc = (...args) => window.Elab2ArcDatahubProjectsUI.createNewArc(...args);
    const createGitLabRepo = (...args) => window.Elab2ArcDatahubProjectsUI.createGitLabRepo(...args);
    const updateGitLabProjectDescription = (...args) => window.Elab2ArcDatahubProjectsUI.updateGitLabProjectDescription(...args);
    const projectListRowHtml = (...args) => window.Elab2ArcDatahubProjectsUI.projectListRowHtml(...args);
    const initProjectListButtons = (...args) => window.Elab2ArcDatahubProjectsUI.initProjectListButtons(...args);
    const fetchUserProjects = (...args) => window.Elab2ArcDatahubProjectsUI.fetchUserProjects(...args);
    const cloneARC = (...args) => window.Elab2ArcDatahubProjectsUI.cloneARC(...args);
    const cloneARCWithLoading = (...args) => window.Elab2ArcDatahubProjectsUI.cloneARCWithLoading(...args);
    const recloneCurrentARC = (...args) => window.Elab2ArcDatahubProjectsUI.recloneCurrentARC(...args);
    const downloadARCAsZip = (...args) => window.Elab2ArcDatahubProjectsUI.downloadARCAsZip(...args);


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

    // Conversion Pipeline & Batch Orchestrator (delegated to js/modules/conversion-pipeline.js)
    if (window.Elab2ArcConversionPipeline && typeof window.Elab2ArcConversionPipeline.init === 'function') {
      window.Elab2ArcConversionPipeline.init({
        getFs: () => fs,
        getGit: () => git,
        getBranch: () => mainOrMaster,
        getVersion: () => version,
        getTurndownService: () => turndownService,
        getStatusInfo: () => statusInfo,
        setStatusInfo: (v) => { statusInfo = v; },
        getConversionStartTime: () => conversionStartTime,
        setConversionStartTime: (v) => { conversionStartTime = v; },
        getConversionHistory: () => conversionHistory,
        getSyncCheckRunning: () => syncCheckRunning,
        getWorkspaceManager,
        fetchElabJSON,
        fetchElabFiles,
        gitUrlCheck,
        handleUnauthorized401,
        withOwnerEmail,
        checkIncrementalSync,
        readHeadFileBytes,
        extractIsaSnapshotSafe,
        getGitProxyStrategy,
        getGitProxy,
        safePushToRemote,
        deriveTraceChangesUrl,
        emitAgentFeedback: (...args) => window.Elab2ArcDmpFairUI?.emitAgentFeedback(...args),
        formatConversionCompletionMessage,
        setViewArcBtnState,
        renderConversionHistory: () => window.Elab2ArcMetadataUI?.renderConversionHistory(),
        getShortHostLabel,
        verifyLocalArcMatchesRemoteHead,
        cleanArcDirectory,
        cloneARC,
        refreshTree: safeRefreshTree,
        getParameters,
        stripDownloadPhp,
        sanitizeProtocolHtml,
        buildRepoFileUrl,
        toRepoRelPath,
        normalizeAndCacheLLMData,
        commitPush,
        getDatahubToken,
        getCorsProxyNoTrailingSlash,
        updateInfo,
        showToast,
        showInfoToast,
        showSuccessToast,
        showWarningToast,
        showErrorToast,
        showError
      });
    }
    const multiConvert = (...args) => window.Elab2ArcConversionPipeline.multiConvert(...args);
    const updateAll = (...args) => window.Elab2ArcConversionPipeline.updateAll(...args);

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
    // MODEL FALLBACK VISIBILITY & CORE HELPERS
    // Wires the `elab2arc:model-fallback` event into the conversion log and
    // active-model status helper so the UI can display fallback notices prominently.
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
      sanitizeArcProjectSlug: (...args) => window.Elab2ArcDatahubProjectsUI?.sanitizeArcProjectSlug(...args),
      sanitizeGitLabDescription: (...args) => window.Elab2ArcDatahubProjectsUI?.sanitizeGitLabDescription(...args),
      buildSourceAwareCommitMessage
    };

    // A conversion and a "Check for changes" both replace the in-memory ARC, so only one of
    // them may run at a time. (Silent background sync checks use a private memfs Volume and
    // never block or corrupt multiConvert — implemented in js/modules/conversion-pipeline.js.)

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

    function collectSyncCheckEntries({ silent, store, params }) {
      if (silent && store) {
        const sel = store.getState().selection || { experiments: [], resources: [] };
        return [
          ...(sel.experiments || []).filter(Boolean).map(id => ({ type: 'experiment', id })),
          ...(sel.resources || []).filter(Boolean).map(id => ({ type: 'resource', id }))
        ];
      }
      return [
        ...(params.elabidList.elabExperimentid || []).filter(Boolean).map(id => ({ type: 'experiment', id })),
        ...(params.elabidList.elabResourceid || []).filter(Boolean).map(id => ({ type: 'resource', id }))
      ];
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
            if (extraEntries.length === 0) {
              showSuccessToast(`ARC "${arcName}" loaded & indexed. Select eLabFTW entries to see modified, synced, and new items.`, 4500);
            } else {
              const changedN = result.rows.filter(r => r.status === 'changed' || r.status === 'edited' || r.status === 'llm-model-changed' || r.status === 'llm-requested' || r.status === 'missing' || r.status === 'retargeted' || r.status === 'invalid-record').length;
              const syncedN = result.rows.filter(r => r.status === 'unchanged').length;
              const newN = result.rows.filter(r => r.status === 'new').length;
              showSuccessToast(`ARC analyzed (${extraEntries.length} selected): ${newN} new, ${changedN} modified, ${syncedN} synced.`, 5000);
            }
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
        refreshTree: safeRefreshTree,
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
      const modalEl = document.getElementById('syncCheckModal');
      const isModalOpen = Boolean(modalEl && modalEl.classList.contains('show'));
      let rows = [];
      if (!isModalOpen && window.Elab2ArcStore && typeof window.Elab2ArcStore.getState === 'function') {
        const summary = window.Elab2ArcStore.getState().getSelectedSyncSummary({ editedBodies: window.elabEditedBodies });
        rows = Object.values(summary?.entryResults || {});
      }
      if (!rows.length && window._lastSyncCheck && Array.isArray(window._lastSyncCheck.rows)) {
        rows = window._lastSyncCheck.rows;
      }
      if (!rows.length) return;
      const pick = type => rows.filter(r => r.needsConversion && r.type === type).map(r => Number(r.id)).filter(n => Number.isSafeInteger(n) && n > 0);
      const exps = pick('experiment');
      const ress = pick('resource');
      elabListSync({ elabExperimentid: exps, elabResourceid: ress });
      showInfoToast(`Selected ${exps.length} experiment(s) and ${ress.length} resource(s). Start the conversion to sync them.`);
      if (isModalOpen && window.bootstrap?.Modal) {
        bootstrap.Modal.getOrCreateInstance(modalEl).hide();
      }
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
        refreshTree: safeRefreshTree,
        commitPush,
        buildRepoFileUrl,
        updateGitLabProjectDescription,
        showToast,
        showWarningToast,
        showErrorToast
      });
    }
    const syncAdvancedReadmeUI = (...args) => window.Elab2ArcReadmeUI?.syncAdvancedReadmeUI(...args);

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

    // Strips the "app/download.php?...f=" prefix of eLabFTW upload URLs so that src/href keep only the stored file path.
    function stripDownloadPhp(html) {
      return html.replace(/app\/download\.php[^"'\s>]*?[?&]f=/g, "");
    }

    function generateUploadFileName(realname, uploadId) {
      return window.Elab2ArcFsService.generateUploadFileName(realname, uploadId);
    }

    function entryTargetInArc(targetPath, arcDir, title) {
      return window.Elab2ArcFsService.entryTargetInArc(targetPath, arcDir, title);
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
          showInfoToast(`Cloning ARC: ${gitRoot}...`, 3000);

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

        showInfoToast('Exporting ISA-JSON...', 3000);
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

    // cloneARC, cloneARCWithLoading, recloneCurrentARC, and downloadARCAsZip live in js/modules/datahub-projects-ui.js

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
