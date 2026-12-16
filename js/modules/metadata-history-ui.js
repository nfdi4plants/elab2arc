/**
 * Conversion Metadata History & Status Modal Metadata Viewer UI.
 * Extracted from elab2arc-core20260504.js to keep core focused on orchestration.
 *
 * Exposes `window.Elab2ArcMetadataUI` and binds:
 *   loadArcMetadataHistory, renderConversionHistory, displayConversionMetadata.
 */
(function (root) {
  'use strict';

  /** @type {Record<string, any>} */
  let deps = {};
  let buttonsBound = false;

  function escapeHtml(s) {
    if (root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(s);
    }
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatDuration(ms) {
    const durationSeconds = Math.floor((ms || 0) / 1000);
    const minutes = Math.floor(durationSeconds / 60);
    const seconds = durationSeconds % 60;
    return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
  }

  function formatTimestamp(ts) {
    if (!ts) return 'Unknown time';
    return new Date(ts).toLocaleString('en-US', {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
  }

  /**
   * Load persisted conversion-*.json history from elab2arc-metadata/ folders inside the cloned ARC in memfs.
   */
  function loadArcMetadataHistory(limit = 5) {
    try {
      const mfs = root.FS && root.FS.fs;
      if (!mfs) return { arcName: '', arcWebUrl: '', records: [] };

      let arcName = (root._lastConversionResult && root._lastConversionResult.arcName) || '';
      if (!arcName) {
        const tp = (/** @type {HTMLInputElement | null} */ (document.getElementById('targetPath'))?.value || '').replace(/^\/+/, '');
        if (tp) arcName = tp.split('/')[0];
      }
      if (!arcName || !mfs.existsSync(`/${arcName}`)) {
        try {
          const roots = mfs.readdirSync('/');
          arcName = roots.find(d => d && d !== '.git' && (mfs.existsSync(`/${d}/assays`) || mfs.existsSync(`/${d}/studies`))) || '';
        } catch (_) { arcName = ''; }
      }
      if (!arcName) return { arcName: '', arcWebUrl: '', records: [] };

      const rawArcUrl = (/** @type {HTMLInputElement | null} */ (document.getElementById('arcURL'))?.value ||
        document.getElementById('viewArcBtn')?.dataset?.url || '').trim();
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
                dirWebUrl: arcWebUrl ? (isGitHub ? `${arcWebUrl}/tree/main/${dirRel}` : `${arcWebUrl}/-/tree/main/${dirRel}?ref_type=heads`) : ''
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

  function renderArcHistoryHtml(arcHist) {
    const traceUrl = typeof deps.deriveTraceChangesUrl === 'function' ? deps.deriveTraceChangesUrl(arcHist.arcWebUrl) : '';
    const cards = arcHist.records.map((rec, idx) => {
      const statusColor = rec.success ? '#28a745' : '#dc3545';
      const statusIcon = rec.success ? '✓' : '✗';
      const statusText = rec.success ? 'Success' : 'Failed';
      const llmBadge = rec.llmEnabled
        ? `<span class="badge bg-info text-dark">${escapeHtml(rec.modelUsed || 'LLM')}</span>`
        : `<span class="badge bg-light text-dark border">Deterministic</span>`;
      return `
        <div class="card mb-2">
          <div class="card-header" id="historyHeading${idx}">
            <div class="d-flex justify-content-between align-items-center flex-wrap gap-1">
              <div>
                <button class="btn btn-link text-start text-decoration-none p-0" type="button" data-bs-toggle="collapse"
                        data-bs-target="#historyCollapse${idx}" aria-expanded="false" aria-controls="historyCollapse${idx}">
                  <span style="color: ${statusColor}; font-weight: bold; font-size: 1.1em;">${statusIcon}</span>
                  <strong>${escapeHtml(formatTimestamp(rec.timestamp))}</strong>
                  <span class="ms-1 text-dark">${escapeHtml(rec.title)}${rec.experimentId ? ` (#${escapeHtml(String(rec.experimentId))})` : ''}</span>
                </button>
              </div>
              <div class="text-end d-flex align-items-center gap-1 flex-wrap">
                ${llmBadge}
                <span class="badge bg-secondary">${escapeHtml(formatDuration(rec.duration))}</span>
                <span class="badge" style="background-color: ${statusColor};">${statusText}</span>
              </div>
            </div>
            <div class="small text-muted mt-1">
              Folder: <code>${escapeHtml(rec.folderRel)}</code>
              ${rec.samplesExtracted || rec.protocolsExtracted ? ` · ${rec.samplesExtracted} samples, ${rec.protocolsExtracted} protocols` : ''}
            </div>
          </div>
          <div id="historyCollapse${idx}" class="collapse" aria-labelledby="historyHeading${idx}" data-bs-parent="#historyAccordion">
            <div class="card-body small">
              <div><strong>Metadata JSON:</strong> <code>${escapeHtml(rec.fileName)}</code>
                ${rec.fileWebUrl ? ` <a href="${escapeHtml(rec.fileWebUrl)}" target="_blank" rel="noopener noreferrer" class="ms-2">View JSON</a>` : ''}
                ${rec.dirWebUrl ? ` · <a href="${escapeHtml(rec.dirWebUrl)}" target="_blank" rel="noopener noreferrer">Browse elab2arc-metadata/</a>` : ''}
              </div>
              ${rec.author ? `<div><strong>Author:</strong> ${escapeHtml(rec.author)}</div>` : ''}
              ${rec.isaPath ? `<div><strong>ISA file:</strong> <code>${escapeHtml(rec.isaPath)}</code></div>` : ''}
              ${rec.protocolPath ? `<div><strong>Protocol:</strong> <code>${escapeHtml(rec.protocolPath)}</code></div>` : ''}
              ${rec.warnings.length ? `<div class="text-warning mt-1"><strong>Warnings:</strong> ${escapeHtml(rec.warnings.join('; '))}</div>` : ''}
              ${rec.errors.length ? `<div class="text-danger mt-1"><strong>Errors:</strong> ${escapeHtml(rec.errors.join('; '))}</div>` : ''}
            </div>
          </div>
        </div>
      `;
    });

    return `
      <div class="d-flex justify-content-between align-items-center mb-2 small text-muted">
        <span>Loaded from <code>${escapeHtml(arcHist.arcName)}/.../elab2arc-metadata/</code> (last ${arcHist.records.length})</span>
        ${traceUrl ? `<a href="${escapeHtml(traceUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline-primary btn-sm py-0 px-2"><i class="bi bi-clock-history"></i> Trace Changes</a>` : ''}
      </div>
      <div class="accordion" id="historyAccordion">${cards.join('')}</div>
    `;
  }

  function renderSessionHistoryHtml(sessionHistory) {
    const cards = [];
    for (let i = sessionHistory.length - 1; i >= 0; i--) {
      const entry = sessionHistory[i];
      const statusColor = entry.success ? '#28a745' : '#dc3545';
      const statusIcon = entry.success ? '✓' : '✗';
      const statusText = entry.success ? 'Success' : 'Failed';
      cards.push(`
        <div class="card mb-2">
          <div class="card-header" id="historyHeading${i}">
            <div class="d-flex justify-content-between align-items-center">
              <div>
                <button class="btn btn-link text-start text-decoration-none p-0" type="button" data-bs-toggle="collapse"
                        data-bs-target="#historyCollapse${i}" aria-expanded="false" aria-controls="historyCollapse${i}">
                  <span style="color: ${statusColor}; font-weight: bold; font-size: 1.1em;">${statusIcon}</span>
                  <strong>${escapeHtml(formatTimestamp(entry.timestamp))}</strong>
                </button>
              </div>
              <div class="text-end">
                <span class="badge bg-primary">${entry.entryCount} entries</span>
                <span class="badge bg-secondary">${escapeHtml(formatDuration(entry.duration))}</span>
                <span class="badge" style="background-color: ${statusColor};">${statusText}</span>
              </div>
            </div>
            ${entry.arcName ? `<div class="small text-muted mt-1">ARC: ${escapeHtml(entry.arcName)}</div>` : ''}
          </div>
          <div id="historyCollapse${i}" class="collapse" aria-labelledby="historyHeading${i}" data-bs-parent="#historyAccordion">
            <div class="card-body">
              <div style="max-height: 400px; overflow-y: auto; background-color: #f8f9fa; border: 1px solid #dee2e6; border-radius: 4px; padding: 10px;">
                ${entry.statusHTML}
              </div>
            </div>
          </div>
        </div>
      `);
    }
    return `<div class="accordion" id="historyAccordion">${cards.join('')}</div>`;
  }

  function renderConversionHistory() {
    const historyContainer = document.getElementById('conversionHistoryContainer');
    if (!historyContainer) return;

    const arcHist = loadArcMetadataHistory(5);
    if (arcHist.records.length > 0) {
      historyContainer.innerHTML = renderArcHistoryHtml(arcHist);
      return;
    }

    const sessionHistory = typeof deps.getSessionHistory === 'function' ? deps.getSessionHistory() : [];
    if (!Array.isArray(sessionHistory) || sessionHistory.length === 0) {
      historyContainer.innerHTML = '<p class="text-muted text-center py-4">No conversion history yet. Convert or clone an ARC to load the last 5 records from <code>elab2arc-metadata/</code>.</p>';
      return;
    }
    historyContainer.innerHTML = renderSessionHistoryHtml(sessionHistory);
  }

  function displayConversionMetadata(metadata) {
    if (!metadata) return;
    root.latestConversionMetadata = metadata;
    const contentDiv = document.getElementById('metadataContent');
    const actionsDiv = document.getElementById('metadataActions');
    if (!contentDiv) return;

    const html = `
      <div class="card">
        <div class="card-header bg-primary text-white">
          <strong>Conversion ID:</strong> ${escapeHtml(metadata.conversionId)}
        </div>
        <div class="card-body">
          <h6 class="card-title">Source Information</h6>
          <ul class="list-unstyled">
            <li><strong>Experiment ID:</strong> ${escapeHtml(metadata.source?.elabftw?.experimentId || 'N/A')}</li>
            <li><strong>Title:</strong> ${escapeHtml(metadata.source?.elabftw?.title || 'N/A')}</li>
            <li><strong>Author:</strong> ${escapeHtml(metadata.source?.elabftw?.author || 'N/A')}</li>
            <li><strong>Instance:</strong> ${escapeHtml(metadata.source?.elabftw?.instance || 'N/A')}</li>
          </ul>

          <h6 class="card-title mt-3">Timing</h6>
          <ul class="list-unstyled">
            <li><strong>Start:</strong> ${escapeHtml(new Date(metadata.timestamp?.start).toLocaleString())}</li>
            <li><strong>Duration:</strong> ${escapeHtml(((metadata.timestamp?.duration || 0) / 1000).toFixed(2) + 's')}</li>
          </ul>

          ${metadata.llm?.enabled ? `
          <h6 class="card-title mt-3">LLM Configuration</h6>
          <ul class="list-unstyled">
            ${metadata.llm.provider ? `<li><strong>Provider:</strong> ${escapeHtml(metadata.llm.provider)}</li>` : ''}
            ${metadata.llm.mode ? `<li><strong>Mode:</strong> ${escapeHtml(metadata.llm.mode)}</li>` : ''}
            <li><strong>Model:</strong> ${escapeHtml(metadata.llm.model)}</li>
            <li><strong>Model Used:</strong> ${escapeHtml(metadata.llm.modelUsed)}</li>
            <li><strong>Temperature:</strong> ${escapeHtml(metadata.llm.apiParams?.temperature ?? 'N/A')}</li>
            ${metadata.llm.apiParams?.top_p !== undefined ? `<li><strong>Top P:</strong> ${escapeHtml(metadata.llm.apiParams.top_p)}</li>` : ''}
            ${metadata.llm.apiParams?.reasoning_effort !== undefined ? `<li><strong>Reasoning Effort:</strong> ${escapeHtml(metadata.llm.apiParams.reasoning_effort)}</li>` : ''}
            <li><strong>Max Tokens:</strong> ${escapeHtml(metadata.llm.apiParams?.max_tokens ?? 'N/A')}${metadata.llm.apiParams?.context_window ? ` <span class="text-muted small">(${metadata.llm.apiParams.max_tokens === Math.floor(metadata.llm.apiParams.context_window / 2) ? `half of ${escapeHtml(metadata.llm.apiParams.context_window)} context` : `of ${escapeHtml(metadata.llm.apiParams.context_window)} context`})</span>` : ''}</li>
            ${(metadata.llm.tokens?.estimated || metadata.llm.tokens?.actual) ? `<li><strong>Tokens:</strong> ${metadata.llm.tokens?.actual > 0
              ? `${escapeHtml(metadata.llm.tokens.actual)} actual${(metadata.llm.tokens.prompt || metadata.llm.tokens.completion) ? ` (${escapeHtml(metadata.llm.tokens.prompt || 0)} prompt + ${escapeHtml(metadata.llm.tokens.completion || 0)} completion)` : ''}${metadata.llm.tokens?.estimated > 0 ? ` · ~${escapeHtml(metadata.llm.tokens.estimated)} est. input` : ''}`
              : `~${escapeHtml(metadata.llm.tokens?.estimated || 0)} estimated input`}</li>` : ''}
          </ul>

          <h6 class="card-title mt-3">Results</h6>
          <ul class="list-unstyled">
            <li><strong>Status:</strong> <span class="badge ${metadata.results?.status === 'success' ? 'bg-success' : 'bg-warning'}">${escapeHtml(metadata.results?.status)}</span></li>
            <li><strong>Samples Extracted:</strong> ${escapeHtml(metadata.results?.samplesExtracted || 0)}</li>
            <li><strong>Protocols Extracted:</strong> ${escapeHtml(metadata.results?.protocolsExtracted || 0)}</li>
          </ul>

          ${Array.isArray(metadata.userInstructions) && metadata.userInstructions.length > 0 ? `
          <h6 class="card-title mt-3">User Instructions &amp; Refinements (${metadata.userInstructions.length})</h6>
          <ul class="small mb-2">
            ${metadata.userInstructions.slice(-10).map(item => {
              const txt = typeof item === 'string' ? item : (item?.text || item?.instruction || '');
              const phase = typeof item === 'object' && item?.phase ? `[${escapeHtml(item.phase)}] ` : '';
              return `<li>${phase}${escapeHtml(txt)}</li>`;
            }).join('')}
          </ul>
          ` : ''}

          <details class="mt-3">
            <summary style="cursor: pointer;"><strong>Prompt Used${metadata.llm.prompt?.source ? ` (${escapeHtml(metadata.llm.prompt.source)})` : ''} (Click to Expand)</strong></summary>
            <pre style="max-height: 300px; overflow-y: auto; background: #f8f9fa; padding: 10px; border-radius: 4px; font-size: 11px;">${escapeHtml(metadata.llm.prompt?.full || 'No prompt available')}</pre>
          </details>
          ` : `
          <p class="text-muted mt-3">LLM was not enabled for this conversion.</p>
          `}
        </div>
      </div>
    `;

    contentDiv.innerHTML = html;
    if (actionsDiv) actionsDiv.style.display = 'block';
  }

  function bindMetadataButtons() {
    if (buttonsBound || typeof document === 'undefined') return;
    buttonsBound = true;

    document.getElementById('history-tab')?.addEventListener('shown.bs.tab', () => {
      renderConversionHistory();
    });

    document.getElementById('downloadMetadataBtn')?.addEventListener('click', () => {
      if (root.latestConversionMetadata && root.Elab2ArcMetadata) {
        const url = root.Elab2ArcMetadata.exportMetadataAsJSON(root.latestConversionMetadata);
        if (url) {
          const a = document.createElement('a');
          a.href = url;
          a.download = `conversion-metadata-${root.latestConversionMetadata.conversionId}.json`;
          a.click();
          URL.revokeObjectURL(url);
        }
      }
    });

    document.getElementById('viewTroubleshootingReportBtn')?.addEventListener('click', () => {
      if (root.latestConversionMetadata && root.Elab2ArcMetadata) {
        const report = root.Elab2ArcMetadata.generateTroubleshootingReport(root.latestConversionMetadata);
        const reportWindow = root.open('', 'Troubleshooting Report', 'width=800,height=600');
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
                <pre>${escapeHtml(report)}</pre>
              </body>
            </html>
          `);
          reportWindow.document.close();
        }
      }
    });
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
    root.latestConversionMetadata = root.latestConversionMetadata ?? null;
    root.loadArcMetadataHistory = loadArcMetadataHistory;
    root.renderConversionHistory = renderConversionHistory;
    root.displayConversionMetadata = displayConversionMetadata;
    bindMetadataButtons();
  }

  const api = {
    init,
    loadArcMetadataHistory,
    renderConversionHistory,
    displayConversionMetadata
  };

  root.Elab2ArcMetadataUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
