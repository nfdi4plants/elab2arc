(function (root) {
  'use strict';

  const LARGE_GRAPH_NODE_THRESHOLD = 35;
  const LARGE_GRAPH_EDGE_THRESHOLD = 70;
  const MAX_DETAIL_MATERIALS = 40;
  const MAX_DETAIL_TOTAL_ROWS = 60;
  const MAX_DETAIL_PROTOCOLS = 20;
  const MAX_PROTOCOL_NODES = 60;
  const MAX_STEP_FANOUT = 8;
  const MAX_TOTAL_GRAPH_NODES = 120;
  const MAX_TOTAL_GRAPH_EDGES = 240;
  const MAX_PARAM_PREVIEW_VALUES = 4;
  const MAX_PARAM_LINES_IN_NODE = 8;

  const activeNetworks = new Map();
  let activePreviewAbortController = null;
  let activePreviewSteering = null;

  function safeJsonForScript(value) {
    return JSON.stringify(value)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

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
    return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
    // vis-network v9+ renders string `title` values as plain text (literal "<br>" if HTML is passed),
    // so use newline separators consistently across live and exported graphs.
    void htmlTooltips;
    const sep = '\n';
    const nodes = [];
    const edges = [];
    const sampleNodeIds = Object.create(null);
    const outputNodeIds = Object.create(null);
    const adHocNodeIds = Object.create(null);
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

    const shownProtocols = reconciledProtocols.slice(0, MAX_PROTOCOL_NODES);
    const omittedProtocolCount = Math.max(0, reconciledProtocols.length - shownProtocols.length);
    const compactMode = uniqueMaterialSet.size > MAX_DETAIL_MATERIALS ||
      totalRows > MAX_DETAIL_TOTAL_ROWS ||
      protocols.length > MAX_DETAIL_PROTOCOLS;

    const sampleNodeBudget = Math.max(4, MAX_TOTAL_GRAPH_NODES - shownProtocols.length - (omittedProtocolCount ? 3 : 2));
    if (compactMode && (samples.length > MAX_STEP_FANOUT || samples.length > sampleNodeBudget)) {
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
        if (nodes.length >= sampleNodeBudget) break;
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
    let lastProtocolNodeId = null;

    shownProtocols.forEach(({ protocol, pIdx, io }, stepIdx) => {
      const pid = `protocol_${pIdx}`;
      lastProtocolNodeId = pid;
      const remainingSteps = shownProtocols.length - stepIdx;
      const reservedEdgeHeadroom = Math.max(8, remainingSteps * 2);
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
        const shouldGroupAdHoc = (compactMode && uniqueUnresolved.length > MAX_STEP_FANOUT) ||
          (uniqueUnresolved.length > 1 && (
            nodes.length + uniqueUnresolved.length > MAX_TOTAL_GRAPH_NODES - remainingSteps - 2 ||
            edges.length + uniqueUnresolved.length > MAX_TOTAL_GRAPH_EDGES - reservedEdgeHeadroom
          ));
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
        const shouldGroupOutputs = (compactMode && newUniqueOutputs.length > MAX_STEP_FANOUT) ||
          (newUniqueOutputs.length > 1 && (
            nodes.length + newUniqueOutputs.length > MAX_TOTAL_GRAPH_NODES - remainingSteps - 2 ||
            edges.length + newUniqueOutputs.length > MAX_TOTAL_GRAPH_EDGES - reservedEdgeHeadroom
          ));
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

    if (omittedProtocolCount > 0) {
      const moreId = 'protocol_more_summary';
      const omittedNames = reconciledProtocols.slice(MAX_PROTOCOL_NODES).map(x => String(x.protocol?.name || 'Protocol'));
      nodes.push({
        id: moreId,
        label: `… +${omittedProtocolCount} more protocol(s)`,
        shape: 'box',
        color: { background: '#f1f5f9', border: '#94a3b8' },
        font: { color: '#334155', size: 12 },
        title: buildPoolTooltip('Additional Protocols', omittedNames, sep)
      });
      if (lastProtocolNodeId) addSolidEdge(lastProtocolNodeId, moreId, 'next');
    }

    // Strip internal counter before returning JSON-safe graph data
    for (const e of edges) {
      if ('_count' in e) delete e._count;
    }

    return { nodes, edges, summarized: compactMode || omittedProtocolCount > 0 };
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
<script src="https://unpkg.com/vis-network@10.1.6/standalone/umd/vis-network.min.js" integrity="sha384-EJkqVnPh2r+2Z4iaaRebKjAckBtIWGv8YLDuCjShRmrYXK4iVhY4S/7Bl+zMQPGB" crossorigin="anonymous"></script>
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
  const nodes = new vis.DataSet(${safeJsonForScript(nodes)});
  const edges = new vis.DataSet(${safeJsonForScript(edges)});
  const net = new vis.Network(document.getElementById('graph'), { nodes, edges }, ${safeJsonForScript(options)});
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

  function bgSetTimeout(fn, ms) {
    const guard = root && root.Elab2ArcBackgroundGuard;
    if (guard && typeof guard.setTimeout === 'function') {
      return guard.setTimeout(fn, ms);
    }
    return setTimeout(fn, ms);
  }

  function bgClearTimeout(id) {
    if (id == null) return;
    const guard = root && root.Elab2ArcBackgroundGuard;
    if (guard && typeof guard.clearTimeout === 'function') {
      guard.clearTimeout(id);
      return;
    }
    clearTimeout(id);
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
      let drawTimer = null;
      let eventTimer = null;
      let onVisibilityHide = null;

      const scheduleCaptureOnce = (reason, delayMs) => {
        if (settled) return;
        if (eventTimer !== null) {
          bgClearTimeout(eventTimer);
          eventTimer = null;
        }
        eventTimer = bgSetTimeout(() => {
          eventTimer = null;
          capture(reason);
        }, delayMs);
      };

      const capture = (reason) => {
        if (settled) return;
        settled = true;
        if (fallbackTimer !== null) {
          bgClearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        if (drawTimer !== null) {
          bgClearTimeout(drawTimer);
          drawTimer = null;
        }
        if (eventTimer !== null) {
          bgClearTimeout(eventTimer);
          eventTimer = null;
        }
        if (onVisibilityHide && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibilityHide);
          onVisibilityHide = null;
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

      const isHidden = typeof document !== 'undefined' && Boolean(document.hidden || document.visibilityState === 'hidden');
      const physicsEnabled = Boolean(network.__elab2arcPhysicsEnabled);
      if (isHidden || !physicsEnabled) {
        if (typeof network.once === 'function') {
          network.once('afterDrawing', () => {
            // Defer outside vis-network's own draw stack so destroy() never runs re-entrantly.
            scheduleCaptureOnce(physicsEnabled ? 'hidden-drawn' : 'static-drawn', 0);
          });
        }
        // Trigger a synchronous draw so hidden tabs (where requestAnimationFrame is 0 FPS)
        // paint immediately and capture via the unthrottled Web Worker timer.
        try {
          if (typeof network.fit === 'function') network.fit({ animation: false });
          if (typeof network.redraw === 'function') network.redraw();
        } catch (_) {}
        drawTimer = bgSetTimeout(() => capture(physicsEnabled ? 'hidden-bg-timer' : 'static-bg-timer'), 25);
        fallbackTimer = bgSetTimeout(() => capture('static-fallback'), 1500);
      } else {
        if (typeof network.once === 'function') {
          network.once('stabilizationIterationsDone', () => {
            scheduleCaptureOnce('stabilized', 0);
          });
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          onVisibilityHide = () => {
            if (document.hidden || document.visibilityState === 'hidden') {
              scheduleCaptureOnce('hidden-mid-stabilization', 10);
            }
          };
          document.addEventListener('visibilitychange', onVisibilityHide);
        }
        fallbackTimer = bgSetTimeout(() => capture('timeout'), 4000);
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

  function abortActivePreviewExtraction() {
    if (activePreviewSteering && typeof activePreviewSteering.stop === 'function') {
      try { activePreviewSteering.stop(); } catch (_) {}
    }
    if (activePreviewAbortController) {
      try { activePreviewAbortController.abort(); } catch (_) {}
    }
    activePreviewSteering = null;
    activePreviewAbortController = null;
  }

  async function runPreviewLLM() {
    if (typeof root.saveElabPreviewEdit === 'function') root.saveElabPreviewEdit();

    // Cancel any previous in-flight preview extraction before starting a new one
    abortActivePreviewExtraction();

    const btn = document.getElementById('preConvertLLMBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Analyzing...';
    }

    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activePreviewAbortController = abortController;
    const signal = abortController ? abortController.signal : null;
    const graphModalEl = document.getElementById('llmGraphModal');
    const onModalHiddenAbort = () => {
      if (activePreviewAbortController === abortController) {
        abortActivePreviewExtraction();
      }
    };
    if (graphModalEl) {
      graphModalEl.addEventListener('hidden.bs.modal', onModalHiddenAbort, { once: true });
    }

    const runPreviewBody = async () => {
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

        const rawBody = data.body || '';
        const cleanedBody = typeof root.stripDownloadPhp === 'function' ? root.stripDownloadPhp(rawBody) : rawBody;
        const markdown = typeof root.turndownService !== 'undefined'
          ? root.turndownService.turndown(cleanedBody)
          : String(cleanedBody);
        const assayId = (data.title || 'untitled').replace(/\//g, '|').replace(/[^a-zA-Z0-9_\-]/g, '_');
        const metadata = { assayId, protocolPath: `protocols/${assayId}.md` };
        const entryId = data._previewElabId || data.id || data.elabid;
        const entryType = data._previewEntryType || 'experiment';
        const instance = data._previewInstance || '';
        const extMod = root.Elab2ArcEntryExtraction;
        const contentHash = extMod && typeof extMod.computeEntryContentHash === 'function'
          ? extMod.computeEntryContentHash(cleanedBody, data.metadata_decoded)
          : '';
        const cacheKey = (extMod && typeof extMod.makePreviewCacheKey === 'function' && entryId != null)
          ? extMod.makePreviewCacheKey({ id: entryId, entryType, instance })
          : entryId;

        const graphModal = bootstrap.Modal.getOrCreateInstance(graphModalEl);
        setGraphModalElements({ loading: true, showStream: true, showGraph: false });

        const graphStream = document.getElementById('llmGraphStream');
        if (graphStream) graphStream.textContent = '';
        if (root.Elab2ArcLLM?.clearLLMStream) root.Elab2ArcLLM.clearLLMStream('llmGraphStream');
        graphModal.show();

        const llmCfg = root.Elab2ArcStore?.getState?.()?.getLlmExecutionConfig?.() || null;
        const forceOneShot = Boolean(llmCfg?.aiFlags?.explicitOneShotOff);
        const agentAvailable = Boolean(root.Elab2ArcAgent?.runExtractionAgent);

        let llmData = null;
        if (agentAvailable && !forceOneShot) {
          const steering = typeof root.Elab2ArcAgent.createSteeringController === 'function'
            ? root.Elab2ArcAgent.createSteeringController()
            : null;
          activePreviewSteering = steering;
          const agentRes = await root.Elab2ArcAgent.runExtractionAgent({
            protocolText: markdown,
            metadata,
            steering,
            signal,
            streamContainerId: 'llmGraphStream'
          });
          if ((signal && signal.aborted) || agentRes?.report?.aborted) return;
          llmData = agentRes?.llmData || null;
        } else {
          if (!root.Elab2ArcLLM?.callTogetherAI) throw new Error('LLM service not available');
          llmData = await root.Elab2ArcLLM.callTogetherAI(markdown, false, metadata, {
            streamContainerId: 'llmGraphStream',
            signal
          });
          if (signal && signal.aborted) return;
          if (llmData && root.Elab2ArcAgent?.verifyAndGroundDraftOntologies) {
            try { await root.Elab2ArcAgent.verifyAndGroundDraftOntologies(llmData); } catch (_) {}
          }
        }
        if (signal && signal.aborted) return;
        if (!llmData) throw new Error('LLM extraction returned no data');

        if (typeof root.normalizeAndCacheLLMData === 'function') {
          llmData = root.normalizeAndCacheLLMData(llmData, cacheKey, assayId, data.title, {
            entryType,
            instance,
            contentHash
          });
        }
        await renderLLMGraphAndCapturePNG(llmData, cacheKey, 'llmGraphContainer');

        if (entryId) {
          const normType = extMod && typeof extMod.normalizeEntryType === 'function'
            ? extMod.normalizeEntryType(entryType)
            : (/res|item/i.test(String(entryType || '')) ? 'resource' : 'experiment');
          const btnId = normType === 'resource' ? `graphRes${entryId}` : `graphExp${entryId}`;
          const graphBtn = document.getElementById(btnId) || document.getElementById(`graphExp${entryId}`) || document.getElementById(`graphRes${entryId}`);
          if (graphBtn) graphBtn.classList.remove('d-none');
        }
        if (graphStream) graphStream.style.display = 'none';
      } catch (error) {
        if ((signal && signal.aborted) || error?.name === 'AbortError' || error?.isUserAbort) {
          console.log('[Preview LLM] Cancelled because graph modal was closed.');
          return;
        }
        console.error('[Preview LLM] Error:', error);
        setGraphModalElements({ loading: false, error: `LLM extraction failed: ${error.message || error}`, showStream: false, showGraph: false });
      } finally {
        if (graphModalEl) {
          graphModalEl.removeEventListener('hidden.bs.modal', onModalHiddenAbort);
        }
        if (activePreviewAbortController === abortController) {
          activePreviewAbortController = null;
          activePreviewSteering = null;
        }
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = '🔮 Pre-conversion with LLM';
        }
      }
    };

    const guard = root && root.Elab2ArcBackgroundGuard;
    if (guard && typeof guard.runWithBackgroundGuard === 'function') {
      return guard.runWithBackgroundGuard('preview-llm', runPreviewBody);
    }
    return runPreviewBody();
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

  async function openPreviewGraph(experimentId, entryType = '') {
    const extMod = root.Elab2ArcEntryExtraction;
    const found = (extMod && typeof extMod.findPreviewCacheEntry === 'function')
      ? extMod.findPreviewCacheEntry(root._previewLLMCache, { id: experimentId, entryType })
      : (root._previewLLMCache && root._previewLLMCache[experimentId]
          ? { key: String(experimentId), entry: root._previewLLMCache[experimentId] }
          : null);
    if (!found || !found.entry || !found.entry.llmData) {
      if (typeof root.showWarningToast === 'function') {
        root.showWarningToast('No pre-conversion graph available. Please preview the experiment first and run LLM analysis.');
      }
      return;
    }
    openLlmProcessGraphFromData(found.entry.llmData, found.entry.title || '');
  }

  if (typeof document !== 'undefined') {
    const bindModalCleanup = () => {
      const modalEl = document.getElementById('llmGraphModal');
      if (modalEl && !modalEl.dataset.graphCleanupBound) {
        modalEl.dataset.graphCleanupBound = '1';
        modalEl.addEventListener('hidden.bs.modal', () => {
          abortActivePreviewExtraction();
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
    safeJsonForScript,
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
