// =============================================================================
// ELN SOURCE ADAPTER REGISTRY & KADI4MAT REST API CONNECTOR
// =============================================================================
// Provides a uniform source-adapter interface so elab2ARC is not tied solely to
// the built-in eLabFTW API:
//   - elabftw: built-in eLabFTW v2 connector (metadata descriptor for registry)
//   - kadi4mat: direct Kadi4Mat REST API v1 connector (connection check, record
//     listing/search, typed extra-metadata -> Markdown, file download, and
//     normalization to the PseudoExperiment + Elab2ArcSync shapes)
//
// Pure functions + injected fetch (window.fetchWithProxyFallback / window.fetch
// in the browser, Node fetch / mock fetch in unit tests).
// Exposed as window.Elab2ArcElnAdapter in the browser and module.exports in Node.
// =============================================================================

(function (root) {
  'use strict';

  const ADAPTERS = {
    elabftw: {
      id: 'elabftw',
      name: 'eLabFTW',
      apiVersion: 'v2',
      transport: 'rest-api',
      description: 'Direct eLabFTW REST API v2 integration (built into the main workflow).'
    },
    kadi4mat: {
      id: 'kadi4mat',
      name: 'Kadi4Mat',
      apiVersion: 'v1',
      transport: 'rest-api',
      description: 'Direct Kadi4Mat REST API v1 integration (records, typed extras, attachments).'
    }
  };

  function isLoopbackHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  }

  /**
   * Validate and normalize a Kadi4Mat instance base URL.
   * Accepts https URLs or loopback http URLs for local testing; rejects embedded
   * credentials, query strings, fragments, and trailing /api(/v1).
   */
  function normalizeBaseUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      throw new Error('Kadi4Mat instance URL is required');
    }
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      throw new Error(`Invalid Kadi4Mat URL: ${trimmed}`);
    }
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
    if (!isHttps && !isLocalHttp) {
      throw new Error('Kadi4Mat URL must use https:// (http:// is allowed only on localhost/127.0.0.1)');
    }
    if (parsed.username || parsed.password) {
      throw new Error('Kadi4Mat URL must not contain embedded credentials');
    }
    if (parsed.search || parsed.hash) {
      throw new Error('Kadi4Mat URL must not contain query parameters or fragments');
    }
    let pathname = parsed.pathname.replace(/\/+$/, '');
    pathname = pathname.replace(/\/api(?:\/v1)?$/i, '');
    return `${parsed.protocol}//${parsed.host}${pathname}`;
  }

  function authHeaders(token) {
    const headers = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${String(token).trim()}`;
    }
    return headers;
  }

  async function parseJsonResponse(response, context) {
    const status = response ? response.status : 0;
    if (!response || !response.ok) {
      let detail = '';
      try {
        const text = await response.text();
        if (text) {
          try {
            const parsed = JSON.parse(text);
            detail = parsed.description || parsed.message || parsed.error || text;
          } catch (_) {
            detail = text.slice(0, 200);
          }
        }
      } catch (_) {
        // Ignore body read error after non-OK status
      }
      throw new Error(`${context} failed (HTTP ${status}${detail ? ': ' + detail : ''})`);
    }
    return response.json();
  }

  function splitCreatorName(creator) {
    if (!creator || typeof creator !== 'object') {
      return { fullname: '', firstname: '', lastname: '' };
    }
    const display = String(creator.displayname || creator.name || '').trim();
    const first = String(creator.firstname || creator.given_name || '').trim();
    const last = String(creator.lastname || creator.family_name || '').trim();
    if (first || last) {
      return {
        fullname: display || [first, last].filter(Boolean).join(' '),
        firstname: first,
        lastname: last
      };
    }
    if (!display) {
      const fallback = String(creator.username || '').trim();
      return { fullname: fallback, firstname: fallback, lastname: '' };
    }
    const parts = display.split(/\s+/);
    if (parts.length === 1) {
      return { fullname: display, firstname: display, lastname: '' };
    }
    return {
      fullname: display,
      firstname: parts.slice(0, -1).join(' '),
      lastname: parts[parts.length - 1]
    };
  }

  function normalizeTags(tags) {
    if (!Array.isArray(tags)) return [];
    return tags
      .map(t => (typeof t === 'string' ? t : (t && (t.name || t.tag || t.label)) || ''))
      .map(s => String(s).trim())
      .filter(Boolean);
  }

  function formatExtraItem(item, depth) {
    const indent = '  '.repeat(depth);
    if (!item || typeof item !== 'object') {
      return `${indent}- ${String(item)}`;
    }
    const key = item.key != null && item.key !== '' ? String(item.key) : '(item)';
    const type = String(item.type || '').toLowerCase();
    if (Array.isArray(item.value)) {
      const header = `${indent}- **${key}**${type ? ` _(${type})_` : ''}:`;
      const children = item.value.map(child => formatExtraItem(child, depth + 1)).filter(Boolean);
      return [header, ...children].join('\n');
    }
    const unit = item.unit ? ` ${item.unit}` : '';
    const valText = item.value === null || item.value === undefined ? '' : String(item.value);
    return `${indent}- **${key}**: ${valText}${unit}`;
  }

  /**
   * Convert Kadi4Mat typed extra metadata (list of {key, type, value, unit} or
   * plain key-value object) into Markdown sections for protocol archiving.
   */
  function convertKadiExtrasToMarkdown(extras, depth = 0) {
    if (!extras) return '';
    let lines = [];
    if (Array.isArray(extras)) {
      if (extras.length === 0) return '';
      lines = extras.map(item => formatExtraItem(item, depth)).filter(Boolean);
    } else if (typeof extras === 'object') {
      const entries = Object.entries(extras);
      if (entries.length === 0) return '';
      lines = entries.map(([k, v]) => {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const nested = convertKadiExtrasToMarkdown(v, depth + 1);
          return `${'  '.repeat(depth)}- **${k}**:\n${nested}`;
        }
        return `${'  '.repeat(depth)}- **${k}**: ${Array.isArray(v) ? JSON.stringify(v) : String(v ?? '')}`;
      });
    }
    if (lines.length === 0) return '';
    return depth === 0 ? `## Metadata (Kadi4Mat Extras)\n\n${lines.join('\n')}` : lines.join('\n');
  }

  /**
   * Check Kadi4Mat API connectivity and token validity.
   */
  async function checkConnection(fetchFn, baseUrl, token) {
    const base = normalizeBaseUrl(baseUrl);
    const headers = authHeaders(token);
    const meRes = await fetchFn(`${base}/api/v1/users/me`, { method: 'GET', headers });
    if (meRes && meRes.status === 404) {
      const listRes = await fetchFn(`${base}/api/v1/records?per_page=1`, { method: 'GET', headers });
      const data = await parseJsonResponse(listRes, 'Kadi4Mat connection check');
      return { ok: true, status: listRes.status, user: null, data };
    }
    const user = await parseJsonResponse(meRes, 'Kadi4Mat connection check');
    return { ok: true, status: meRes.status, user };
  }

  /**
   * List/search records visible to the Kadi4Mat token.
   */
  async function listRecords(fetchFn, baseUrl, token, options = {}) {
    const base = normalizeBaseUrl(baseUrl);
    const page = Number(options.page || 1);
    const perPage = Number(options.perPage || 50);
    const query = String(options.query || '').trim();
    const qs = new URLSearchParams({
      per_page: String(perPage),
      page: String(page)
    });
    if (query) qs.set('query', query);

    const res = await fetchFn(`${base}/api/v1/records?${qs.toString()}`, {
      method: 'GET',
      headers: authHeaders(token)
    });
    const payload = await parseJsonResponse(res, 'Kadi4Mat record listing');
    const items = Array.isArray(payload) ? payload : (Array.isArray(payload.items) ? payload.items : []);
    return items.map(rec => {
      const person = splitCreatorName(rec.creator);
      return {
        id: rec.id,
        identifier: rec.identifier || String(rec.id),
        title: rec.title || rec.identifier || `Record ${rec.id}`,
        created_at: rec.created_at || null,
        modified_at: rec.last_modified || rec.modified_at || null,
        fullname: person.fullname,
        firstname: person.firstname,
        lastname: person.lastname,
        email: (rec.creator && rec.creator.email) || '',
        orcid: (rec.creator && rec.creator.orcid) || '',
        tags: normalizeTags(rec.tags),
        sourceType: 'kadi4mat'
      };
    });
  }

  function buildCombinedMarkdown(record) {
    const desc = String(record.description || '').trim();
    const extrasMd = convertKadiExtrasToMarkdown(record.extras);
    return [desc, extrasMd].filter(Boolean).join('\n\n');
  }

  /**
   * Build an entry object compatible with Elab2ArcSync.normalizeEntry().
   */
  function kadiRecordToSyncEntry(record, files = []) {
    const person = splitCreatorName(record.creator);
    const creator = record.creator || {};
    return {
      id: record.id,
      elabid: record.identifier || String(record.id),
      title: (record.title || record.identifier || 'Untitled Kadi4Mat record').trim(),
      body: buildCombinedMarkdown(record),
      metadata: record.extras || null,
      fullname: person.fullname || null,
      firstname: person.firstname || null,
      lastname: person.lastname || null,
      orcid: creator.orcid || null,
      owner_email: creator.email || '',
      team_name: creator.affiliation || null,
      modified_at: record.last_modified || record.modified_at || null,
      uploads: (files || []).map(f => ({
        id: f.id ?? f.name ?? null,
        real_name: f.name ?? null,
        long_name: f.name ?? null,
        hash: f.checksum ?? null,
        hash_algorithm: f.checksum ? 'md5' : null,
        filesize: f.size ?? null
      }))
    };
  }

  /**
   * Normalize a Kadi4Mat record and its files into the PseudoExperiment shape
   * consumed by Elab2ArcAltInputConvert.
   */
  function normalizeKadiRecordToExperiment(record, files = [], downloadFn = null, baseUrl = '') {
    const person = splitCreatorName(record.creator);
    const creator = record.creator || {};
    const title = (record.title || record.identifier || 'Untitled Kadi4Mat record').trim();
    const combinedMd = buildCombinedMarkdown(record);
    const attachments = (files || []).map(f => ({
      id: f.id,
      name: f.name || `file-${f.id}`,
      path: f.name || `file-${f.id}`,
      size: f.size ?? null,
      checksum: f.checksum ?? null,
      mimetype: f.mimetype || null,
      getData: async () => {
        if (typeof downloadFn !== 'function') {
          throw new Error(`No download handler provided for Kadi4Mat file ${f.name}`);
        }
        return downloadFn(record.id, f);
      }
    }));

    return {
      sourceFormat: 'kadi4mat',
      sourceEln: 'Kadi4Mat',
      sourceInstance: baseUrl || '',
      elabid: String(record.id),
      numericId: record.id,
      identifier: record.identifier || String(record.id),
      title,
      tags: normalizeTags(record.tags),
      fullname: person.fullname,
      firstname: person.firstname,
      lastname: person.lastname,
      email: creator.email || '',
      orcid: creator.orcid || '',
      teamName: creator.affiliation || '',
      license: record.license || '',
      dateModified: record.last_modified || record.modified_at || null,
      protocolEntries: [{
        title,
        markdownOrHtml: combinedMd,
        isHtml: false,
        attachments
      }],
      datasetFiles: [],
      toSyncEntry: () => kadiRecordToSyncEntry(record, files)
    };
  }

  function resolveDownloadUrl(base, recordId, file) {
    const raw = file && file._links && file._links.download;
    if (raw) {
      try {
        const u = new URL(raw, base + '/');
        if (u.origin === new URL(base).origin) {
          return u.href;
        }
      } catch (_) {
        // Fall through to canonical REST path
      }
    }
    return `${base}/api/v1/records/${encodeURIComponent(recordId)}/files/${encodeURIComponent(file.id)}/download`;
  }

  /**
   * Fetch a single Kadi4Mat record, its file metadata, and normalized experiment
   * and sync objects.
   */
  async function fetchRecord(fetchFn, baseUrl, token, recordId) {
    const base = normalizeBaseUrl(baseUrl);
    const headers = authHeaders(token);
    const recRes = await fetchFn(`${base}/api/v1/records/${encodeURIComponent(recordId)}`, {
      method: 'GET',
      headers
    });
    const record = await parseJsonResponse(recRes, `Kadi4Mat record #${recordId}`);

    let files = [];
    const filesRes = await fetchFn(`${base}/api/v1/records/${encodeURIComponent(recordId)}/files?per_page=100`, {
      method: 'GET',
      headers
    });
    if (filesRes && filesRes.status !== 404) {
      const filesPayload = await parseJsonResponse(filesRes, `Kadi4Mat record #${recordId} files`);
      files = Array.isArray(filesPayload) ? filesPayload : (Array.isArray(filesPayload.items) ? filesPayload.items : []);
    }

    const downloadFn = async (recId, file) => {
      const dlUrl = resolveDownloadUrl(base, recId, file);
      const res = await fetchFn(dlUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${String(token || '').trim()}`, Accept: '*/*' }
      });
      if (!res || !res.ok) {
        throw new Error(`Kadi4Mat file download failed for ${file.name} (HTTP ${res ? res.status : 0})`);
      }
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    };

    const experiment = normalizeKadiRecordToExperiment(record, files, downloadFn, base);
    const syncEntry = kadiRecordToSyncEntry(record, files);
    return { record, files, experiment, syncEntry };
  }

  function listAdapters() {
    return Object.values(ADAPTERS);
  }

  function getAdapter(id) {
    return ADAPTERS[String(id || '').toLowerCase()] || null;
  }

  const api = {
    adapters: ADAPTERS,
    listAdapters,
    getAdapter,
    kadi4mat: {
      normalizeBaseUrl,
      authHeaders,
      checkConnection,
      listRecords,
      fetchRecord,
      convertKadiExtrasToMarkdown,
      normalizeKadiRecordToExperiment,
      kadiRecordToSyncEntry
    }
  };

  root.Elab2ArcElnAdapter = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
