(function (root) {
  'use strict';

  const GRAPH_OPTIONS = {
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
        centralGravity: 0,
        springLength: 150,
        springConstant: 0.01,
        nodeDistance: 150,
        damping: 0.09
      },
      solver: 'hierarchicalRepulsion'
    },
    interaction: { hover: true, tooltipDelay: 100, zoomView: true, dragView: true },
    nodes: { borderWidth: 2, shadow: true },
    edges: {
      width: 2,
      shadow: true,
      smooth: { type: 'cubicBezier', forceDirection: 'horizontal', roundness: 0.4 }
    }
  };

  function escapeHtml(value) {
    if (root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(value);
    }
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatParamValue(param) {
    const raw = Array.isArray(param.value)
      ? `${param.value.join(' | ')} (per row)`
      : (param.value || '-');
    return `${raw}${param.unit ? ' ' + param.unit : ''}`;
  }

  function buildProcessGraphModel(llmData, { htmlTooltips = false } = {}) {
    const sep = htmlTooltips ? '<br>' : '\n';
    const nodes = [];
    const edges = [];
    const sampleNodeIds = {};
    const outputNodeIds = {};
    const adHocNodeIds = {};
    let nextId = 0;

    for (const [idx, sample] of (llmData?.samples || []).entries()) {
      const id = `sample_${idx}`;
      sampleNodeIds[sample.name] = id;
      const tip = [];
      if (sample.organism) tip.push(`Organism: ${sample.organism}`);
      if (Array.isArray(sample.characteristics) && sample.characteristics.length) {
        const items = sample.characteristics.map(c => `• ${c.category}: ${c.value}${c.unit ? ' ' + c.unit : ''}`);
        tip.push(`Characteristics:${sep}${items.join(sep)}`);
      }
      nodes.push({
        id,
        label: sample.name || 'Sample',
        shape: 'dot',
        color: { background: '#28a745', border: '#1e7e34' },
        font: { color: '#212529', size: 14, bold: true },
        title: tip.join(sep) || undefined,
        size: 20
      });
    }

    const protocols = Array.isArray(llmData?.protocols) ? llmData.protocols : [];
    const resolvedInputs = (root.Elab2ArcISA && typeof root.Elab2ArcISA.resolveProtocolInputs === 'function')
      ? root.Elab2ArcISA.resolveProtocolInputs(llmData)
      : null;

    protocols.forEach((protocol, pIdx) => {
      const pid = `protocol_${pIdx}`;
      const linked = resolvedInputs ? { ...protocol, inputs: resolvedInputs[pIdx] } : protocol;
      const io = (root.Elab2ArcISA && typeof root.Elab2ArcISA.reconcileProtocolIO === 'function')
        ? root.Elab2ArcISA.reconcileProtocolIO(linked)
        : { rowCount: 0, inputs: linked.inputs || [], outputs: linked.outputs || [] };

      const params = Array.isArray(protocol.parameters) ? protocol.parameters : [];
      const paramLines = params.map(p => `${p.name}: ${formatParamValue(p)}`);
      const titleLines = params.map(p => `• ${p.name}: ${formatParamValue(p)}`);
      const label = paramLines.length
        ? [protocol.name || 'Protocol', '──────────', ...paramLines].join('\n')
        : (protocol.name || 'Protocol');

      nodes.push({
        id: pid,
        label,
        shape: 'box',
        color: { background: '#dbeafe', border: '#93c5fd' },
        font: { color: '#212529', size: 13, bold: true, multi: true },
        title: titleLines.length ? `Parameters:${sep}${titleLines.join(sep)}` : undefined,
        margin: { top: 12, right: 15, bottom: 12, left: 15 },
        widthConstraint: { maximum: 320 }
      });

      const resolveSource = (name) => sampleNodeIds[name] || outputNodeIds[name] || adHocNodeIds[name];

      for (const inputName of io.inputs) {
        let sourceId = resolveSource(inputName);
        if (!sourceId) {
          sourceId = `input_${nextId++}`;
          adHocNodeIds[inputName] = sourceId;
          nodes.push({
            id: sourceId,
            label: inputName,
            shape: 'ellipse',
            color: { background: '#6f42c1', border: '#59359a' },
            font: { color: '#212529', size: 12 }
          });
        }
        edges.push({
          from: sourceId,
          to: pid,
          label: 'input',
          arrows: 'to',
          color: { color: '#6c757d' },
          font: { color: '#212529', size: 10 }
        });
      }

      if (protocol.outputs) {
        for (const outputName of io.outputs) {
          let oid = outputNodeIds[outputName];
          if (!oid) {
            oid = `output_${nextId++}`;
            outputNodeIds[outputName] = oid;
            nodes.push({
              id: oid,
              label: outputName,
              shape: 'diamond',
              color: { background: '#fd7e14', border: '#e56b0a' },
              font: { color: '#212529', size: 12 },
              size: 18
            });
          }
          edges.push({
            from: pid,
            to: oid,
            label: 'output',
            arrows: 'to',
            color: { color: '#6c757d' },
            font: { color: '#212529', size: 10 }
          });
        }
      }

      for (let i = 0; i < io.rowCount; i++) {
        const inputName = io.inputs[i];
        const outputName = io.outputs[i];
        if (!inputName || !outputName) continue;
        const sourceId = resolveSource(inputName);
        const targetId = outputNodeIds[outputName];
        if (sourceId && targetId && sourceId !== targetId) {
          edges.push({
            from: sourceId,
            to: targetId,
            dashes: true,
            arrows: 'to',
            color: { color: '#adb5bd', opacity: 0.55 },
            width: 1,
            smooth: { type: 'curvedCW', roundness: 0.12 + (i % 4) * 0.06 },
            title: `Row ${i + 1} via "${protocol.name || 'Protocol'}": ${inputName} → ${outputName}`
          });
        }
      }
    });

    return { nodes, edges };
  }

  function generateLLMGraphHTML(llmData, title) {
    const { nodes, edges } = buildProcessGraphModel(llmData, { htmlTooltips: false });
    const safeTitle = escapeHtml(title || 'Protocol Graph');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeTitle} — Protocol Graph</title>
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
<h1>🔮 ${safeTitle}</h1>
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
  const nodes = new vis.DataSet(${JSON.stringify(nodes)});
  const edges = new vis.DataSet(${JSON.stringify(edges)});
  new vis.Network(document.getElementById('graph'), { nodes, edges }, ${JSON.stringify(GRAPH_OPTIONS)});
</script>
</body>
</html>`;
  }

  function renderLLMGraph(llmData, targetContainerId = 'llmGraphContainer') {
    const container = document.getElementById(targetContainerId);
    if (!container || typeof vis === 'undefined') return null;

    const model = buildProcessGraphModel(llmData, { htmlTooltips: true });
    const data = {
      nodes: new vis.DataSet(model.nodes),
      edges: new vis.DataSet(model.edges)
    };

    container.innerHTML = '';
    const network = new vis.Network(container, data, GRAPH_OPTIONS);

    const loadingEl = document.getElementById('llmGraphLoading');
    if (loadingEl) loadingEl.classList.add('d-none');
    container.style.display = 'block';
    const legendEl = document.getElementById('llmGraphLegend');
    if (legendEl) legendEl.classList.remove('d-none');

    return network;
  }

  function renderLLMGraphAndCapturePNG(llmData, cacheKey, containerId) {
    return new Promise((resolve) => {
      if (!llmData) { resolve(null); return; }
      const container = document.getElementById(containerId);
      if (!container) { resolve(null); return; }

      container.style.display = 'block';
      const network = renderLLMGraph(llmData, containerId);
      let settled = false;

      const capture = (reason) => {
        if (settled) return;
        settled = true;
        try {
          if (network && typeof network.redraw === 'function') network.redraw();
          const canvas = container.querySelector('canvas');
          if (!canvas || canvas.width < 10 || canvas.height < 10) { resolve(null); return; }
          const pngDataUrl = canvas.toDataURL('image/png');
          if (cacheKey && root._previewLLMCache && root._previewLLMCache[cacheKey]) {
            root._previewLLMCache[cacheKey].pngDataUrl = pngDataUrl;
          }
          resolve(pngDataUrl);
        } catch (err) {
          console.warn(`[LLM Graph] PNG capture failed (${reason}):`, err);
          resolve(null);
        }
      };

      if (typeof document !== 'undefined' && document.hidden) {
        const yieldFn = root.Elab2ArcBackgroundGuard?.yieldAsync || (() => Promise.resolve());
        yieldFn().then(() => capture('hidden-tab'));
        setTimeout(() => capture('hidden-fallback'), 2000);
      } else {
        if (network && typeof network.once === 'function') {
          network.once('stabilizationIterationsDone', () => capture('stabilized'));
        }
        setTimeout(() => capture('timeout'), 15000);
      }
    });
  }

  function setGraphModalElements({ loading = false, error = '', showStream = false, showGraph = false }) {
    const loadingEl = document.getElementById('llmGraphLoading');
    const errorEl = document.getElementById('llmGraphError');
    const streamEl = document.getElementById('llmGraphStream');
    const containerEl = document.getElementById('llmGraphContainer');
    const legendEl = document.getElementById('llmGraphLegend');

    if (loadingEl) loadingEl.classList.toggle('d-none', !loading);
    if (errorEl) {
      errorEl.classList.toggle('d-none', !error);
      if (error) errorEl.textContent = error;
    }
    if (streamEl) streamEl.style.display = showStream ? 'block' : 'none';
    if (containerEl) containerEl.style.display = showGraph ? 'block' : 'none';
    if (legendEl) legendEl.classList.toggle('d-none', !showGraph);
  }

  async function runPreviewLLM() {
    if (typeof root.saveElabPreviewEdit === 'function') root.saveElabPreviewEdit();

    const btn = document.getElementById('preConvertLLMBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Analyzing...';
    }

    try {
      const data = root.elabJSON;
      if (!data) {
        if (typeof root.showWarningToast === 'function') root.showWarningToast('No experiment loaded. Please open an experiment preview first.');
        return;
      }

      const datamapSwitch = document.getElementById('enableDatamapSwitch');
      if (datamapSwitch && typeof root.toggleTogetherAPIKeyField === 'function') {
        datamapSwitch.checked = true;
        await root.toggleTogetherAPIKeyField();
        if (!datamapSwitch.checked) {
          if (typeof root.showInfoToast === 'function') root.showInfoToast('LLM preview cancelled: no consent for the selected cloud LLM provider.');
          return;
        }
      }

      const markdown = typeof root.turndownService !== 'undefined'
        ? root.turndownService.turndown(data.body || '')
        : String(data.body || '');
      const assayId = (data.title || 'untitled').replace(/\//g, '|').replace(/[^a-zA-Z0-9_\-]/g, '_');
      const metadata = { assayId, protocolPath: `protocols/${assayId}.md` };

      const graphModalEl = document.getElementById('llmGraphModal');
      const graphModal = bootstrap.Modal.getOrCreateInstance(graphModalEl);
      setGraphModalElements({ loading: true, showStream: true, showGraph: false });

      const graphStream = document.getElementById('llmGraphStream');
      if (graphStream) graphStream.textContent = '';
      if (root.Elab2ArcLLM?.clearLLMStream) root.Elab2ArcLLM.clearLLMStream('llmGraphStream');
      graphModal.show();

      let llmData = null;
      if (root.Elab2ArcAgent?.runExtractionAgent) {
        const agentRes = await root.Elab2ArcAgent.runExtractionAgent({
          protocolText: markdown,
          metadata,
          streamContainerId: 'llmGraphStream'
        });
        llmData = agentRes?.llmData || null;
      } else {
        if (!root.Elab2ArcLLM?.callTogetherAI) throw new Error('LLM service not available');
        llmData = await root.Elab2ArcLLM.callTogetherAI(markdown, false, metadata, { streamContainerId: 'llmGraphStream' });
        if (llmData && root.Elab2ArcAgent?.verifyAndGroundDraftOntologies) {
          try { await root.Elab2ArcAgent.verifyAndGroundDraftOntologies(llmData); } catch (_) {}
        }
      }
      if (!llmData) throw new Error('LLM extraction returned no data');

      if (typeof root.normalizeAndCacheLLMData === 'function') {
        llmData = root.normalizeAndCacheLLMData(llmData, data.id, assayId, data.title);
      }
      await renderLLMGraphAndCapturePNG(llmData, data.id, 'llmGraphContainer');

      if (data.id) {
        const graphBtn = document.getElementById(`graphExp${data.id}`) || document.getElementById(`graphRes${data.id}`);
        if (graphBtn) graphBtn.classList.remove('d-none');
      }
      if (graphStream) graphStream.style.display = 'none';
    } catch (error) {
      console.error('[Preview LLM] Error:', error);
      setGraphModalElements({ loading: false, error: `LLM extraction failed: ${error.message || error}`, showStream: false, showGraph: false });
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '🔮 Pre-conversion with LLM';
      }
    }
  }

  function openLlmProcessGraphFromData(llmData, titleLabel = '') {
    if (!llmData || typeof llmData !== 'object') {
      if (typeof root.showWarningToast === 'function') root.showWarningToast('Invalid agentic extraction JSON for process graph.');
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
    setGraphModalElements({ loading: false, showStream: false, showGraph: true });

    const folderModalEl = document.getElementById('folderModal');
    const folderInst = folderModalEl && root.bootstrap?.Modal ? root.bootstrap.Modal.getInstance(folderModalEl) : null;
    if (folderInst) folderInst.hide();

    root.bootstrap.Modal.getOrCreateInstance(graphModalEl).show();
    setTimeout(() => {
      try {
        renderLLMGraph(llmData);
      } catch (err) {
        console.error('[Process Graph] Render failed:', err);
        setGraphModalElements({ loading: false, error: `Could not render process graph: ${err.message || err}`, showGraph: false });
      }
    }, 150);
  }

  async function openPreviewGraph(experimentId) {
    if (!root._previewLLMCache || !root._previewLLMCache[experimentId]) {
      if (typeof root.showWarningToast === 'function') {
        root.showWarningToast('No pre-conversion graph available. Please preview the experiment first and run LLM analysis.');
      }
      return;
    }
    openLlmProcessGraphFromData(root._previewLLMCache[experimentId].llmData);
  }

  root.Elab2ArcGraph = {
    buildProcessGraphModel,
    generateLLMGraphHTML,
    renderLLMGraph,
    renderLLMGraphAndCapturePNG,
    runPreviewLLM,
    openPreviewGraph,
    openLlmProcessGraphFromData
  };
  root.generateLLMGraphHTML = generateLLMGraphHTML;
  root.renderLLMGraph = renderLLMGraph;
  root.renderLLMGraphAndCapturePNG = renderLLMGraphAndCapturePNG;
  root.runPreviewLLM = runPreviewLLM;
  root.openPreviewGraph = openPreviewGraph;
  root.openLlmProcessGraphFromData = openLlmProcessGraphFromData;
})(typeof window !== 'undefined' ? window : globalThis);
