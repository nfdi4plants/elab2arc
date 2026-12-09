// @ts-check
/**
 * Pure DOM-free HTTP & Git Proxy Fallback Service (Phase 5).
 *
 * Centralizes:
 * - Production vs. self-hosted Docker proxy config (`createProxyConfig`)
 * - CORS error & mutating-method classification (`isCorsError`, `isMutatingMethod`)
 * - Direct-first `fetchWithProxyFallback` with primary -> backup CORS proxy failover
 *   and strict non-replay of HTTP 4xx/5xx mutating requests (POST/PUT/PATCH/DELETE)
 *
 * Strict invariants:
 * - Zero `document.*` / `localStorage` access
 * - Injectable `fetchFn` for 100% deterministic Node unit testing
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcHttpProxy = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const PRODUCTION_ORIGINS = [
    'https://nfdi4plants.org',
    'https://nfdi4plants.github.io',
    'http://localhost:8080'
  ];

  const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  /**
   * @typedef {Object} ProxyConfig
   * @property {{ primary: string, backup: string, current: string, tryDirectFirst: boolean }} corsProxy
   * @property {{ primary: string, backup: string, current: string }} gitProxy
   */

  /**
   * Build proxy configuration for the given browser origin.
   * Known production origins use the dual-host wb-e.com proxies; all other origins
   * (including self-hosted Docker deployments) use same-origin `/_corsproxy/` & `/_gitproxy`.
   * @param {string} origin
   * @returns {ProxyConfig}
   */
  function createProxyConfig(origin) {
    const cleanOrigin = String(origin || '').replace(/\/+$/, '');
    const isProd = PRODUCTION_ORIGINS.includes(cleanOrigin);
    if (isProd) {
      return {
        corsProxy: {
          primary: 'https://proxy.wb-e.com/',
          backup: 'https://proxy2.wb-e.com/',
          current: 'https://proxy.wb-e.com/',
          tryDirectFirst: true
        },
        gitProxy: {
          primary: 'https://gitproxy.wb-e.com',
          backup: 'https://gitproxy2.wb-e.com',
          current: 'https://gitproxy.wb-e.com'
        }
      };
    }
    return {
      corsProxy: {
        primary: `${cleanOrigin}/_corsproxy/`,
        backup: `${cleanOrigin}/_corsproxy/`,
        current: `${cleanOrigin}/_corsproxy/`,
        tryDirectFirst: true
      },
      gitProxy: {
        primary: `${cleanOrigin}/_gitproxy`,
        backup: `${cleanOrigin}/_gitproxy`,
        current: `${cleanOrigin}/_gitproxy`
      }
    };
  }

  /**
   * Detect browser CORS fetch failures (manifest as `TypeError`).
   * @param {any} error
   * @returns {boolean}
   */
  function isCorsError(error) {
    return Boolean(error && error.name === 'TypeError');
  }

  /**
   * Detect non-idempotent / mutating HTTP methods that must NOT be replayed through
   * a proxy after receiving a real HTTP 4xx/5xx directly from the target server.
   * @param {string | undefined} method
   * @returns {boolean}
   */
  function isMutatingMethod(method) {
    return MUTATING_METHODS.has(String(method || 'GET').toUpperCase());
  }

  /**
   * Create a stateful HTTP/Git proxy client with injectable `fetchFn` and origin.
   * @param {Object} [opts]
   * @param {string} [opts.origin='']
   * @param {typeof fetch} [opts.fetchFn]
   * @param {() => string | null | undefined} [opts.getCustomGitProxy]
   * @param {(proxyType: 'cors' | 'git', nextUrl: string) => void} [opts.onSwitchToBackup]
   */
  function createHttpProxyClient(opts) {
    const {
      origin = '',
      fetchFn = (typeof fetch === 'function' ? fetch : undefined),
      getCustomGitProxy = null,
      onSwitchToBackup = null
    } = opts || {};

    const cleanOrigin = String(origin || '').replace(/\/+$/, '');
    const proxyConfig = createProxyConfig(cleanOrigin);

    function getCorsProxy() {
      return proxyConfig.corsProxy.current;
    }

    function getCorsProxyNoTrailingSlash() {
      return getCorsProxy().replace(/\/$/, '');
    }

    function getGitProxy() {
      if (typeof getCustomGitProxy === 'function') {
        const custom = getCustomGitProxy();
        if (custom) return custom;
      }
      return proxyConfig.gitProxy.current;
    }

    /**
     * Switch `'cors'` or `'git'` proxy from primary to backup (returns false if already on backup
     * or if primary and backup are identical in self-host mode).
     * @param {'cors' | 'git'} proxyType
     * @returns {boolean}
     */
    function switchToBackupProxy(proxyType) {
      if (
        proxyType === 'cors' &&
        proxyConfig.corsProxy.current === proxyConfig.corsProxy.primary &&
        proxyConfig.corsProxy.backup !== proxyConfig.corsProxy.primary
      ) {
        proxyConfig.corsProxy.current = proxyConfig.corsProxy.backup;
        console.warn('[Proxy] Switched CORS proxy to backup:', proxyConfig.corsProxy.current);
        if (typeof onSwitchToBackup === 'function') {
          onSwitchToBackup('cors', proxyConfig.corsProxy.current);
        }
        return true;
      }
      if (
        proxyType === 'git' &&
        proxyConfig.gitProxy.current === proxyConfig.gitProxy.primary &&
        proxyConfig.gitProxy.backup !== proxyConfig.gitProxy.primary
      ) {
        proxyConfig.gitProxy.current = proxyConfig.gitProxy.backup;
        console.warn('[Proxy] Switched Git proxy to backup:', proxyConfig.gitProxy.current);
        if (typeof onSwitchToBackup === 'function') {
          onSwitchToBackup('git', proxyConfig.gitProxy.current);
        }
        return true;
      }
      return false;
    }

    /**
     * Fetch `url` direct-first, falling back to primary then backup CORS proxy on CORS block
     * or non-OK read responses — while NEVER replaying HTTP 4xx/5xx mutating requests.
     * @param {string} url
     * @param {RequestInit} [options]
     * @returns {Promise<Response>}
     */
    async function fetchWithProxyFallback(url, options = {}) {
      if (typeof fetchFn !== 'function') {
        throw new Error('fetchFn is not available');
      }
      const isMutating = isMutatingMethod(options && options.method);

      // Step 1: Try direct fetch (no proxy) when enabled
      if (proxyConfig.corsProxy.tryDirectFirst) {
        try {
          console.log('[fetchWithProxyFallback] Trying direct access:', url);
          const response = await fetchFn(url, options);
          if (response.ok) {
            console.log('[fetchWithProxyFallback] Direct access succeeded');
            return response;
          }
          // A real HTTP 4xx/5xx from a mutating request (e.g. POST /projects) means the
          // server WAS reached (no CORS block). Never replay it through the proxy.
          if (isMutating && response.status >= 400) {
            console.log('[fetchWithProxyFallback] Direct mutating request returned HTTP', response.status, '- returning directly without replay');
            return response;
          }
          console.log('[fetchWithProxyFallback] Direct fetch returned non-OK status:', response.status);
        } catch (directError) {
          if (!isCorsError(directError)) {
            console.error('[fetchWithProxyFallback] Non-CORS error on direct fetch:', directError);
            throw directError;
          }
          console.log('[fetchWithProxyFallback] Direct access blocked (CORS), using proxy');
        }
      }

      // Step 2: Try primary CORS proxy
      const corsProxy = getCorsProxy();
      const fullUrl = corsProxy + url;
      const baseHeaders = (options && options.headers && typeof options.headers === 'object')
        ? options.headers
        : {};
      /** @type {RequestInit} */
      const proxyOptions = {
        ...options,
        headers: {
          .../** @type {Record<string, string>} */ (baseHeaders),
          ...(cleanOrigin ? { Origin: cleanOrigin } : {})
        }
      };

      try {
        console.log('[fetchWithProxyFallback] Trying primary proxy:', fullUrl);
        const response = await fetchFn(fullUrl, proxyOptions);
        if (!response.ok && response.status === 0) {
          throw new Error('CORS proxy failed');
        }
        return response;
      } catch (error) {
        // Step 3: Try backup CORS proxy (when distinct from primary)
        if (switchToBackupProxy('cors')) {
          const backupUrl = getCorsProxy() + url;
          console.log('[fetchWithProxyFallback] Retrying with backup proxy:', backupUrl);
          return fetchFn(backupUrl, proxyOptions);
        }
        throw error;
      }
    }

    return {
      proxyConfig,
      getCorsProxy,
      getCorsProxyNoTrailingSlash,
      getGitProxy,
      switchToBackupProxy,
      fetchWithProxyFallback
    };
  }

  return {
    PRODUCTION_ORIGINS,
    createProxyConfig,
    isCorsError,
    isMutatingMethod,
    createHttpProxyClient
  };
});
