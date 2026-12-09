(function (root) {
  'use strict';

  const LARGE_GRAPH_NODE_THRESHOLD = 35;
  const LARGE_GRAPH_EDGE_THRESHOLD = 70;
  const MAX_DETAIL_MATERIALS = 40;
  const MAX_DETAIL_TOTAL_ROWS = 60;
  const MAX_STEP_FANOUT = 8;
  const MAX_TOTAL_GRAPH_NODES = 120;
  const MAX_TOTAL_GRAPH_EDGES = 240;
  const MAX_PARAM_PREVIEW_VALUES = 4;
  const MAX_PARAM_LINES_IN_NODE = 8;

  const activeNetworks = new Map();

  function getGraphOptions(nodeCount = 0, edgeCount = 0) {
    const isLarge = nodeCount > LARGE_GRAPH_NODE_THRESHOLD || edgeCount > LARGE_GRAPH_EDGE_THRESHOLD;
    return {
      layout: {
        hierarchical: {
          direction: 'LR',
          sortMethod: 'directed',
          levelSeparation: isLarge ? 220 : 200,
          nodeSpacing: isLarge ? 120 : 150,
          blockShifting: !isLarge,
          edgeMinimization: !isLarge,
          parentCentralization: !isLarge
        }
      },
      physics: isLarge
        ? { enabled: false }
        : {
            enabled: true,
            hierarchicalRepulsion: {
              centralGravity: 0,
              springLength: 150,
              springConstant: 0.01,
              nodeDistance: 150,
              damping: 0.09
            },
            solver: 'hierarchicalRepulsion',
            stabilization: {
              enabled: true,
              iterations: 100,
              updateInterval: 25,
              onlyDynamicEdges: false,
              fit: true
            }
          },
      interaction: { hover: true, tooltipDelay: 100, zoomView: true, dragView: true },
      nodes: { borderWidth: 2, shadow: !isLarge },
      edges: {
        width: 2,
        shadow: !isLarge,
        smooth: isLarge
          ? false
          : { type: 'cubicBezier', forceDirection: 'horizontal', roundness: 0.4 }
      }
    };
  }

  const GRAPH_OPTIONS = getGraphOptions(0, 0);

  function destroyNetworkForContainer(containerId) {
    if (!containerId) return;
    const prev = activeNetworks.get(containerId);
    if (prev) {
      activeNetworks.delete(containerId);
      try {
        if (typeof prev.destroy === 'function') prev.destroy();
      } catch (_) {}
    }
  }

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
    let raw;
    if (Array.isArray(param?.value)) {
      const vals = param.value.map(v => String(v ?? '').trim()).filter(Boolean);
      const uniqueVals = Array.from(new Set(vals));
      if (uniqueVals.length === 1 && vals.length > 1) {
        raw = `${uniqueVals[0]} (${vals.length} rows)`;
      } else if (vals.length > MAX_PARAM_PREVIEW_VALUES) {
        raw = `${vals.slice(0, MAX_PARAM_PREVIEW_VALUES).join(' | ')} | … (${vals.length} rows)`;
      } else {
        raw = `${vals.join(' | ')} (per row)`;
      }
    } else {
      const str = String(param?.value ?? '-');
      raw = str.length > 64 ? `${str.slice(0, 61)}…` : str;
    }
    return `${raw}${param?.unit ? ' ' + param.unit : ''}`;
  }

  function clipLabel(text, maxLen = 42) {
    const s = String(text ?? '');
    return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
  }

  function buildPoolTooltip(heading, names, sep) {
    const shown = names.slice(0, 20).map(n => `• ${n}`);
    const more = names.length > 20 ? [`… +${names.length - 20} more`] : [];
    return `${heading} (${names.length} items):${sep}${[...shown, ...more].join(sep)}`;
  }

  function buildProcessGraphModel(llmData, { htmlTooltips = false } = {}) {
    const sep = htmlTooltips ? '<br>' : '\n';
    const nodes = [];
    const edges = [];
    const sampleNodeIds = {};
    const outputNodeIds = {};
    const adHocNodeIds = {};
    const solidEdgeMap = new Map(); // `${from}|${to}|${kind}` -> edge object + count
    let nextId = 0;

    const addSolidEdge = (from, to, kind) => {
      if (!from || !to || from === to) return;
      const key = `${from}|${to}|${kind}`;
      const existing = solidEdgeMap.get(key);
      if (existing) {
        existing._count++;
        existing.label = `${kind} (×${existing._count})`;
        return;
      }
      if (edges.length >= MAX_TOTAL_GRAPH_EDGES) return;
      const edge = {
        from,
        to,
        label: kind,
        arrows: 'to',
        color: { color: '#6c757d' },
        font: { color: '#212529', size: 10 },
        _count: 1
      };
      solidEdgeMap.set(key, edge);
      edges.push(edge);
    };

    const samples = Array.isArray(llmData?.samples) ? llmData.samples : [];
    const protocols = Array.isArray(llmData?.protocols) ? llmData.protocols : [];
    const resolvedInputs = (root.Elab2ArcISA && typeof root.Elab2ArcISA.resolveProtocolInputs === 'function')
      ? root.Elab2ArcISA.resolveProtocolInputs(llmData)
      : null;

    const reconciledProtocols = protocols.map((protocol, pIdx) => {
      const linked = resolvedInputs ? { ...protocol, inputs: resolvedInputs[pIdx] } : protocol;
      const io = (root.Elab2ArcISA && typeof root.Elab2ArcISA.reconcileProtocolIO === 'function')
        ? root.Elab2ArcISA.reconcileProtocolIO(linked)
        : {
            rowCount: Math.max((linked.inputs || []).length, (linked.outputs || []).length, 1),
            inputs: linked.inputs || [],
            outputs: linked.outputs || []
          };
      return { protocol, pIdx, io };
    });

    const uniqueMaterialSet = new Set();
    let totalRows = 0;
    for (const s of samples) {
      if (s && s.name) uniqueMaterialSet.add(String(s.name));
    }
    for (const item of reconciledProtocols) {
      totalRows += item.io.rowCount || 0;
      for (const n of (item.io.inputs || [])) if (n) uniqueMaterialSet.add(String(n));
      for (const n of (item.io.outputs || [])) if (n) uniqueMaterialSet.add(String(n));
    }

    const compactMode = uniqueMaterialSet.size > MAX_DETAIL_MATERIALS || totalRows > MAX_DETAIL_TOTAL_ROWS;

    if (compactMode && samples.length > MAX_STEP_FANOUT) {
      const sampleNames = samples.map(s => String(s?.name || 'Sample'));
      const poolId = 'sample_pool_0';
      for (const name of sampleNames) sampleNodeIds[name] = poolId;
      const firstLabel = clipLabel(sampleNames[0] || 'Sample', 28);
      nodes.push({
        id: poolId,
        label: `${samples.length} Samples\n(${firstLabel}, +${samples.length - 1} more)`,
        shape: 'dot',
        color: { background: '#28a745', border: '#1e7e34' },
        font: { color: '#212529', size: 13, bold: true },
        title: buildPoolTooltip('Samples', sampleNames, sep),
        size: 24
      });
    } else {
      for (const [idx, sample] of samples.entries()) {
        if (nodes.length >= MAX_TOTAL_GRAPH_NODES - protocols.length - 2) break;
        const id = `sample_${idx}`;
        sampleNodeIds[sample.name] = id;
        const tip = [];
        if (sample.organism) tip.push(`Organism: ${sample.organism}`);
        if (Array.isArray(sample.characteristics) && sample.characteristics.length) {
          const items = sample.characteristics.slice(0, 15).map(c => `• ${c.category}: ${c.value}${c.unit ? ' ' + c.unit : ''}`);
          tip.push(`Characteristics:${sep}${items.join(sep)}`);
        }
        nodes.push({
          id,
          label: clipLabel(sample.name || 'Sample', 48),
          shape: 'dot',
          color: { background: '#28a745', border: '#1e7e34' },
          font: { color: '#212529', size: 14, bold: true },
          title: tip.join(sep) || undefined,
          size: 20
        });
      }
    }

    const resolveSource = (name) => sampleNodeIds[name] || outputNodeIds[name] || adHocNodeIds[name];

    reconciledProtocols.forEach(({ protocol, pIdx, io }) => {
      const pid = `protocol_${pIdx}`;
      const params = Array.isArray(protocol.parameters) ? protocol.parameters : [];
      const factors = Array.isArray(protocol.factors) ? protocol.factors : [];
      const allLines = [
        ...params.map(p => `${p.name}: ${formatParamValue(p)}`),
        ...factors.map(f => `[Factor] ${f.name}: ${formatParamValue(f)}`)
      ];
      const shownLines = allLines.slice(0, MAX_PARAM_LINES_IN_NODE);
      if (allLines.length > MAX_PARAM_LINES_IN_NODE) {
        shownLines.push(`… +${allLines.length - MAX_PARAM_LINES_IN_NODE} more`);
      }
      const titleLines = allLines.slice(0, 24).map(l => `• ${l}`);
      if (allLines.length > 24) titleLines.push(`… +${allLines.length - 24} more`);
      const rowBadge = io.rowCount > 1 ? ` (${io.rowCount} rows)` : '';
      const headerLine = `${clipLabel(protocol.name || 'Protocol', 48)}${rowBadge}`;
      const label = shownLines.length
        ? [headerLine, '──────────', ...shownLines].join('\n')
        : headerLine;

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

      const unresolvedInputs = [];
      for (const inputName of (io.inputs || [])) {
        if (!inputName) continue;
        const sourceId = resolveSource(inputName);
        if (sourceId) {
          addSolidEdge(sourceId, pid, 'input');
        } else {
          unresolvedInputs.push(inputName);
        }
      }

      if (unresolvedInputs.length > 0) {
        const uniqueUnresolved = Array.from(new Set(unresolvedInputs));
        const shouldGroupAdHoc = compactMode && (
          uniqueUnresolved.length > MAX_STEP_FANOUT ||
          nodes.length + uniqueUnresolved.length > MAX_TOTAL_GRAPH_NODES - 4
        );
        if (shouldGroupAdHoc) {
          const poolId = `input_pool_${nextId++}`;
          for (const name of uniqueUnresolved) adHocNodeIds[name] = poolId;
          const first = clipLabel(uniqueUnresolved[0], 26);
          nodes.push({
            id: poolId,
            label: `${uniqueUnresolved.length} Inputs\n(${first}, +${uniqueUnresolved.length - 1} more)`,
            shape: 'ellipse',
            color: { background: '#6f42c1', border: '#59359a' },
            font: { color: '#212529', size: 12 },
            title: buildPoolTooltip(`Inputs for ${protocol.name || 'Protocol'}`, uniqueUnresolved, sep)
          });
          for (let k = 0; k < unresolvedInputs.length; k++) {
            addSolidEdge(poolId, pid, 'input');
          }
        } else {
          for (const inputName of unresolvedInputs) {
            let sourceId = adHocNodeIds[inputName];
            if (!sourceId && nodes.length < MAX_TOTAL_GRAPH_NODES) {
              sourceId = `input_${nextId++}`;
              adHocNodeIds[inputName] = sourceId;
              nodes.push({
                id: sourceId,
                label: clipLabel(inputName, 44),
                shape: 'ellipse',
                color: { background: '#6f42c1', border: '#59359a' },
                font: { color: '#212529', size: 12 }
              });
            }
            if (sourceId) addSolidEdge(sourceId, pid, 'input');
          }
        }
      }

      if (protocol.outputs && (io.outputs || []).length > 0) {
        const outList = io.outputs.filter(Boolean);
        const newUniqueOutputs = Array.from(new Set(outList)).filter(n => !outputNodeIds[n]);
        const shouldGroupOutputs = compactMode && (
          newUniqueOutputs.length > MAX_STEP_FANOUT ||
          nodes.length + newUniqueOutputs.length > MAX_TOTAL_GRAPH_NODES - 4
        );
        if (shouldGroupOutputs && newUniqueOutputs.length > 0) {
          const poolId = `output_pool_${nextId++}`;
          for (const outName of newUniqueOutputs) outputNodeIds[outName] = poolId;
          const first = clipLabel(newUniqueOutputs[0], 26);
          nodes.push({
            id: poolId,
            label: `${newUniqueOutputs.length} Outputs\n(${first}, +${newUniqueOutputs.length - 1} more)`,
            shape: 'diamond',
            color: { background: '#fd7e14', border: '#e56b0a' },
            font: { color: '#212529', size: 12 },
            title: buildPoolTooltip(`Outputs of ${protocol.name || 'Protocol'}`, newUniqueOutputs, sep),
            size: 22
          });
          for (const outName of outList) {
            const oid = outputNodeIds[outName];
            if (oid) addSolidEdge(pid, oid, 'output');
          }
        } else {
          for (const outputName of outList) {
            let oid = outputNodeIds[outputName];
            if (!oid && nodes.length < MAX_TOTAL_GRAPH_NODES) {
              oid = `output_${nextId++}`;
              outputNodeIds[outputName] = oid;
              nodes.push({
                id: oid,
                label: clipLabel(outputName, 44),
                shape: 'diamond',
                color: { background: '#fd7e14', border: '#e56b0a' },
                font: { color: '#212529', size: 12 },
                size: 18
              });
            }
            if (oid) addSolidEdge(pid, oid, 'output');
          }
        }
      }

      // Per-row dashed bypass traces are only legible and fast on small workflows
      if (!compactMode && totalRows <= 40) {
        for (let i = 0; i < io.rowCount; i++) {
          if (edges.length >= MAX_TOTAL_GRAPH_EDGES) break;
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
      }
    });

    // Strip internal counter before returning JSON-safe graph data
    for (const e of edges) {
      if ('_count' in e) delete e._count;
    }

    return { nodes, edges, summarized: compactMode };
  }

  function generateLLMGraphHTML(llmData, title) {
    const { nodes, edges } = buildProcessGraphModel(llmData, { htmlTooltips: false });
    const options = getGraphOptions(nodes.length, edges.length);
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
  const net = new vis.Network(document.getElementById('graph'), { nodes, edges }, ${JSON.stringify(options)});
  net.once('stabilizationIterationsDone', function () { try { net.setOptions({ physics: false }); } catch (_) {} });
</script>
</body>
</html>`;
  }

  function renderLLMGraph(llmData, targetContainerId = 'llmGraphContainer') {
    const container = document.getElementById(targetContainerId);
    if (!container || typeof vis === 'undefined') return null;

    destroyNetworkForContainer(targetContainerId);

    const model = buildProcessGraphModel(llmData, { htmlTooltips: true });
    const options = getGraphOptions(model.nodes.length, model.edges.length);
    const data = {
      nodes: new vis.DataSet(model.nodes),
      edges: new vis.DataSet(model.edges)
    };

    container.innerHTML = '';
    const network = new vis.Network(container, data, options);
    network.__elab2arcPhysicsEnabled = Boolean(options.physics && options.physics.enabled);
    activeNetworks.set(targetContainerId, network);

    if (options.physics && options.physics.enabled && typeof network.once === 'function') {
      network.once('stabilizationIterationsDone', () => {
        try { network.setOptions({ physics: false }); } catch (_) {}
      });
    }

    const loadingEl = document.getElementById('llmGraphLoading');
    if (loadingEl) loadingEl.classList.add('d-none');
    container.style.display = 'block';
    const legendEl = document.getElementById('llmGraphLegend');
    if (legendEl) legendEl.classList.remove('d-none');

    return network;
  }

  function renderLLMGraphAndCapturePNG(llmData, cacheKey, containerId, keepNetworkAlive) {
    return new Promise((resolve) => {
      if (!llmData) { resolve(null); return; }
      const container = document.getElementById(containerId);
      if (!container) { resolve(null); return; }

      const shouldDestroyAfter = keepNetworkAlive === false || containerId === 'llmGraphCaptureContainer';
      container.style.display = 'block';
      const network = renderLLMGraph(llmData, containerId);
      if (!network) { resolve(null); return; }

      let settled = false;
      let fallbackTimer = null;

      const capture = (reason) => {
        if (settled) return;
        settled = true;
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        let pngDataUrl = null;
        try {
          if (typeof network.fit === 'function') network.fit({ animation: false });
          if (typeof network.redraw === 'function') network.redraw();
          const canvas = container.querySelector('canvas');
          if (canvas && canvas.width >= 10 && canvas.height >= 10) {
            pngDataUrl = canvas.toDataURL('image/png');
            if (cacheKey && root._previewLLMCache && root._previewLLMCache[cacheKey]) {
              root._previewLLMCache[cacheKey].pngDataUrl = pngDataUrl;
            }
          }
        } catch (err) {
          console.warn(`[LLM Graph] PNG capture failed (${reason}):`, err);
        } finally {
          if (shouldDestroyAfter) {
            destroyNetworkForContainer(containerId);
            container.innerHTML = '';
            container.style.display = 'none';
          }
        }
        resolve(pngDataUrl);
      };

      const physicsEnabled = Boolean(network.__elab2arcPhysicsEnabled);
      if ((typeof document !== 'undefined' && document.hidden) || !physicsEnabled) {
        if (typeof network.once === 'function') {
          network.once('afterDrawing', () => capture(physicsEnabled ? 'hidden-drawn' : 'static-drawn'));
        }
        const schedule = typeof requestAnimationFrame === 'function'
          ? (fn) => requestAnimationFrame(() => setTimeout(fn, 20))
          : (fn) => setTimeout(fn, 30);
        schedule(() => capture(physicsEnabled ? 'hidden-raf' : 'static-raf'));
        fallbackTimer = setTimeout(() => capture('static-fallback'), 1500);
      } else {
        if (typeof network.once === 'function') {
          network.once('stabilizationIterationsDone', () => capture('stabilized'));
        }
        fallbackTimer = setTimeout(() => capture('timeout'), 4000);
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

  if (typeof document !== 'undefined') {
    const bindModalCleanup = () => {
      const modalEl = document.getElementById('llmGraphModal');
      if (modalEl && !modalEl.dataset.graphCleanupBound) {
        modalEl.dataset.graphCleanupBound = '1';
        modalEl.addEventListener('hidden.bs.modal', () => {
          destroyNetworkForContainer('llmGraphContainer');
        });
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindModalCleanup);
    else bindModalCleanup();
  }

  root.Elab2ArcGraph = {
    getGraphOptions,
    destroyNetworkForContainer,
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
