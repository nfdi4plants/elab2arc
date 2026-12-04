/**
 * Pure, DOM-free eLabFTW REST API v2 client for elab2ARC.
 *
 * Handles instance URL normalization, request header construction,
 * JSON & binary file retrieval, optional fallback-key retry, and
 * structured error reporting without touching DOM globals.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcElabClient = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const DEFAULT_INSTANCE_URL = 'https://elab.dataplan.top/api/v2/';

  function normalizeInstanceUrl(rawUrl, fallbackUrl = DEFAULT_INSTANCE_URL) {
    if (!rawUrl || rawUrl === 'null' || rawUrl === 'undefined') {
      return fallbackUrl;
    }
    let url = String(rawUrl).trim();
    try {
      url = decodeURIComponent(url);
    } catch (_) {
      // Keep original string if malformed percent-encoding
    }
    url = url.replace(/login\.php$/i, '');
    if (!url.endsWith('/')) url += '/';
    if (!/\/api\/v\d+\/$/i.test(url)) {
      if (url.split('/api').length === 1) {
        url += 'api/v2/';
      }
    }
    return url;
  }

  function buildTargetUrl(instanceUrl, query = 'experiments/') {
    const base = String(instanceUrl || DEFAULT_INSTANCE_URL);
    const q = String(query == null ? 'experiments/' : query);
    if (base.endsWith('/') && q.startsWith('/')) {
      return base + q.slice(1);
    }
    return base + q;
  }

  function buildHeaders(elabToken, accept = 'application/json') {
    return {
      accept,
      Authorization: elabToken,
      Origin: 'x-requested-with'
    };
  }

  function isAuthLikeError(error) {
    const msg = String(error && error.message ? error.message : error || '');
    return (
      msg.includes('is not valid JSON') ||
      msg.includes('Invalid host') ||
      msg.includes('!DOCTYPE') ||
      msg.includes("Unexpected token 'N'")
    );
  }

  function createElabClient(deps = {}) {
    const fetchFn = deps.fetchFn || (typeof fetch === 'function' ? fetch : null);
    const tryFallbackFn = typeof deps.tryFallbackFn === 'function' ? deps.tryFallbackFn : null;
    const fallbackApiKey = deps.fallbackApiKey || null;
    const onFallbackSuccess = typeof deps.onFallbackSuccess === 'function' ? deps.onFallbackSuccess : null;
    const onError = typeof deps.onError === 'function' ? deps.onError : null;

    async function fetchJSON(elabToken, query = 'experiments/', elabURL = DEFAULT_INSTANCE_URL) {
      if (!fetchFn) throw new Error('No fetch implementation configured');
      const targetUrl = buildTargetUrl(elabURL, query);
      const headers = buildHeaders(elabToken, 'application/json');

      try {
        const response = await fetchFn(targetUrl, { headers, method: 'GET' });

        if ((response.status === 401 || response.status === 403) && tryFallbackFn && elabToken !== fallbackApiKey) {
          const fbResponse = await tryFallbackFn(elabToken, targetUrl, { headers, method: 'GET' });
          if (fbResponse) {
            const fbJson = await fbResponse.json();
            fbJson.statuscode = fbResponse.status;
            if (fbResponse.status === 200 && onFallbackSuccess) onFallbackSuccess();
            return fbJson;
          }
        }

        const json = await response.json();
        json.statuscode = response.status;
        return json;
      } catch (error) {
        if (isAuthLikeError(error)) {
          if (tryFallbackFn && elabToken !== fallbackApiKey) {
            const fbResponse = await tryFallbackFn(elabToken, targetUrl, { headers, method: 'GET' });
            if (fbResponse) {
              try {
                const fbJson = await fbResponse.json();
                fbJson.statuscode = fbResponse.status;
                if (fbResponse.status === 200 && onFallbackSuccess) onFallbackSuccess();
                return fbJson;
              } catch (_) {
                // Fall through to report original error
              }
            }
          }
          if (onError) {
            onError('Access of eLabFTW is not successful, the eLabFTW API key might be wrong, or the elabFTW instance might be wrong. Please first check the eLabFTW instance and then go to the settings of the eLabFTW to create a new API key and use it');
          }
        } else if (onError) {
          onError('Access of eLabFTW is not successful, error message is ' + error);
        }
        return error;
      }
    }

    async function fetchFile(elabToken, query = 'experiments/', elabURL = DEFAULT_INSTANCE_URL) {
      if (!fetchFn) throw new Error('No fetch implementation configured');
      const targetUrl = buildTargetUrl(elabURL, query);
      const headers = buildHeaders(elabToken, '*/*');

      try {
        const response = await fetchFn(targetUrl, { headers, method: 'GET' });

        if (!response.ok && tryFallbackFn && elabToken !== fallbackApiKey) {
          const fbResponse = await tryFallbackFn(elabToken, targetUrl, { headers, method: 'GET' });
          if (fbResponse) {
            const fbBlob = await fbResponse.blob();
            if (fbResponse.ok && onFallbackSuccess) onFallbackSuccess();
            return fbBlob;
          }
        }

        return await response.blob();
      } catch (error) {
        if (isAuthLikeError(error) && tryFallbackFn && elabToken !== fallbackApiKey) {
          const fbResponse = await tryFallbackFn(elabToken, targetUrl, { headers, method: 'GET' });
          if (fbResponse) {
            try {
              const fbBlob = await fbResponse.blob();
              if (fbResponse.ok && onFallbackSuccess) onFallbackSuccess();
              return fbBlob;
            } catch (_) {
              // Fall through to report original error
            }
          }
        }
        if (onError) {
          const msg = String(error && error.message ? error.message : error || '');
          if (msg.includes(`Unexpected token 'N', "No corresp"... is not valid JSON`)) {
            onError('Access of eLabFTW is not successful, the eLabFTW API key might be wrong, please go to settings to create a new API key and use it');
          } else {
            onError('Access of eLabFTW is not successful, error message is ' + error);
          }
        }
        return error;
      }
    }

    return {
      fetchJSON,
      fetchFile
    };
  }

  return {
    DEFAULT_INSTANCE_URL,
    normalizeInstanceUrl,
    buildTargetUrl,
    buildHeaders,
    isAuthLikeError,
    createElabClient
  };
});
