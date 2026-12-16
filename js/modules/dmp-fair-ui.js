/**
 * DataPLAN DMP & 3-Layer RDA FAIR Audit Browser UI Controller.
 * Extracted from elab2arc-core20260504.js to keep core thin and modular.
 *
 * Exposes `window.Elab2ArcDmpFairUI` and binds the global modal/action handlers:
 *   commitAndPushArcDmp, downloadFairReportJson, copyAgentFeedbackJson,
 *   openDmpAuditModal, openFairEvaluationModal, runDmpFairAudit,
 *   runArcFairEvaluation, syncDmpIntoArc, pushSyncedDmpToArc.
 */
(function (root) {
  'use strict';

  /** @type {Record<string, any>} */
  let deps = {};
  let lastDmpSyncContext = null;
  let lastFairEvalInput = null;
  let fairEvalInFlight = false;

  function getFs() {
    return deps.getFs ? deps.getFs() : root.FS?.fs;
  }

  function getGit() {
    return deps.getGit ? deps.getGit() : root.git;
  }

  function dmpEl(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function fmtFairScoreBadge(val) {
    const n = Number(val || 0);
    let cls = 'bg-secondary';
    if (n >= 1.0) cls = 'bg-success';
    else if (n >= 0.75) cls = 'bg-primary';
    else if (n >= 0.50) cls = 'bg-info text-dark';
    else if (n >= 0.25) cls = 'bg-warning text-dark';
    return dmpEl('span', `badge ${cls}`, n.toFixed(2));
  }

  function fmtFairDeltaBadge(delta) {
    const n = Number(delta || 0);
    if (n > 0) return dmpEl('span', 'badge bg-success-subtle text-success border border-success-subtle', `+${n.toFixed(2)}`);
    if (n < 0) return dmpEl('span', 'badge bg-danger-subtle text-danger border border-danger-subtle', n.toFixed(2));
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
    if (!root.Elab2ArcDmpBridge) return null;
    const status = root.Elab2ArcMCP ? root.Elab2ArcMCP.getStatus() : null;
    const envelope = root.Elab2ArcDmpBridge.buildAgentFeedbackEnvelope({ eventType, result, status });
    root._lastAgentFeedback = envelope;
    const copyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpCopyFeedbackBtn'));
    if (copyBtn) copyBtn.disabled = false;
    const statusCopyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('statusCopyFeedbackBtn'));
    if (statusCopyBtn) {
      statusCopyBtn.disabled = false;
      statusCopyBtn.classList.remove('d-none');
    }

    const cb = root._pendingAgentCallback;
    if (cb && cb.callbackUrl) {
      const postRes = await root.Elab2ArcDmpBridge.postLocalAgentFeedback({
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

  function buildFairHeroCard(report) {
    const beforePct = report.before.overallPct;
    const afterPct = report.after.overallPct;
    const deltaPct = report.improvement.overallDeltaPct;
    const beforeInt = Number(report.before?.intrinsicPct ?? beforePct);
    const afterInt = Number(report.after?.intrinsicPct ?? afterPct);
    const deltaInt = Number(report.improvement?.intrinsicDeltaPct ?? deltaPct);
    const isLive = report.deployment === 'live';
    const modeLabel = report.conversionMode === 'llm_assisted' ? 'LLM-Assisted ARC' : 'Deterministic ARC';
    const deployLabel = isLive ? 'Live DataHUB ARC' : 'Local ARC';

    const hero = dmpEl('div', 'card border-success-subtle bg-light mb-3');
    const heroBody = dmpEl('div', 'card-body py-3');

    const topRow = dmpEl('div', 'd-flex flex-wrap justify-content-between align-items-center gap-2 mb-2');
    const titleGroup = dmpEl('div', 'd-flex flex-wrap align-items-center gap-2');
    titleGroup.appendChild(dmpEl('span', 'fw-semibold', `ARC: ${report.arcName}`));
    titleGroup.appendChild(dmpEl('span',
      report.conversionMode === 'llm_assisted' ? 'badge bg-primary' : 'badge bg-info text-dark',
      modeLabel));
    titleGroup.appendChild(dmpEl('span',
      isLive ? 'badge bg-success' : 'badge bg-secondary',
      deployLabel));
    titleGroup.appendChild(dmpEl('span', 'badge bg-white text-dark border',
      `Baseline: ${report.baseline.label}`));

    const gainPill = dmpEl('span',
      deltaInt > 0 ? 'badge bg-success fs-6' : 'badge bg-secondary fs-6',
      `Intrinsic ${deltaInt >= 0 ? '+' : ''}${deltaInt.toFixed(1)}% · Full ${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1)}%`);
    topRow.append(titleGroup, gainPill);
    heroBody.appendChild(topRow);

    const scoreRow = dmpEl('div', 'd-flex flex-wrap align-items-baseline gap-3 mb-2');
    const beforeBlock = dmpEl('div', 'small');
    beforeBlock.appendChild(dmpEl('span', 'text-muted', 'Before (Raw Full-15): '));
    beforeBlock.appendChild(dmpEl('strong', 'text-secondary fs-5', `${beforePct.toFixed(1)}%`));

    const arrow = dmpEl('span', 'text-muted fw-bold', '→');

    const afterBlock = dmpEl('div', 'small');
    afterBlock.appendChild(dmpEl('span', 'text-muted', 'After (ARC Full-15): '));
    afterBlock.appendChild(dmpEl('strong', 'text-success fs-4', `${afterPct.toFixed(1)}%`));

    const intrinsicBlock = dmpEl('div', 'small');
    intrinsicBlock.appendChild(dmpEl('span', 'text-muted', 'Intrinsic Content (9 ind.): '));
    intrinsicBlock.appendChild(dmpEl('strong', 'text-primary', `${beforeInt.toFixed(1)}% → ${afterInt.toFixed(1)}%`));

    const indSummary = dmpEl('div', 'small text-muted ms-auto',
      `${report.improvement.improvedIndicators}/${report.improvement.totalIndicators} indicators improved · ${report.improvement.passingIndicators} full pass · ${report.improvement.partialIndicators} partial`);
    scoreRow.append(beforeBlock, arrow, afterBlock, intrinsicBlock, indSummary);
    heroBody.appendChild(scoreRow);

    heroBody.appendChild(buildStackedFairProgress(beforePct, afterPct));
    const legend = dmpEl('div', 'd-flex flex-wrap gap-3 mt-1 small text-muted');
    legend.appendChild(dmpEl('span', '', `■ Gray: Raw baseline (${beforePct.toFixed(1)}%)`));
    if (deltaPct >= 0) {
      legend.appendChild(dmpEl('span', 'text-success', `■ Green: elab2ARC FAIR gain (+${deltaPct.toFixed(1)}%)`));
    } else {
      legend.appendChild(dmpEl('span', 'text-primary',
        `■ Content +${Math.max(0, deltaInt).toFixed(1)}% (Full-15 ${deltaPct.toFixed(1)}% locally until pushed to DataHUB)`));
    }
    heroBody.appendChild(legend);

    hero.appendChild(heroBody);
    return hero;
  }

  function buildFairPillarsGrid(pillars) {
    const pillarRow = dmpEl('div', 'row g-2 mb-3');
    for (const p of (pillars || [])) {
      const col = dmpEl('div', 'col-12 col-sm-6 col-lg-3');
      const card = dmpEl('div', 'card h-100');
      const cb = dmpEl('div', 'card-body p-2');
      const head = dmpEl('div', 'd-flex justify-content-between align-items-center mb-1');
      head.appendChild(dmpEl('span', 'fw-semibold small', p.name));
      head.appendChild(dmpEl('span',
        p.deltaPct > 0 ? 'badge bg-success-subtle text-success border border-success-subtle' : 'badge bg-light text-muted border',
        `${p.deltaPct >= 0 ? '+' : ''}${p.deltaPct.toFixed(1)}%`));
      cb.appendChild(head);
      cb.appendChild(dmpEl('div', 'small text-muted mb-1', `${p.beforePct.toFixed(1)}% → ${p.afterPct.toFixed(1)}%`));
      cb.appendChild(buildStackedFairProgress(p.beforePct, p.afterPct));
      card.appendChild(cb);
      col.appendChild(card);
      pillarRow.appendChild(col);
    }
    return pillarRow;
  }

  function buildFairLayersGrid(report) {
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
      const lbl = dmpEl('div', 'text-muted', label);
      lbl.style.fontSize = '0.72rem';
      box.appendChild(lbl);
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
    /** @type {Array<[string, string, boolean]>} */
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
    return layerRow;
  }

  function buildFairIndicatorsTable(indicators) {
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
    for (const ind of (indicators || [])) {
      const tr = document.createElement('tr');
      const codeTd = dmpEl('td', 'fw-semibold text-nowrap', ind.code);
      codeTd.setAttribute('data-label', 'Indicator');
      const descTd = dmpEl('td', '', ind.label);
      descTd.setAttribute('data-label', 'Description');
      const beforeTd = dmpEl('td', 'text-nowrap');
      beforeTd.setAttribute('data-label', 'Before');
      beforeTd.appendChild(fmtFairScoreBadge(ind.before));
      const afterTd = dmpEl('td', 'text-nowrap');
      afterTd.setAttribute('data-label', 'After');
      afterTd.appendChild(fmtFairScoreBadge(ind.after));
      const gainTd = dmpEl('td', 'text-nowrap');
      gainTd.setAttribute('data-label', 'Gain');
      gainTd.appendChild(fmtFairDeltaBadge(ind.delta));
      const noteTd = dmpEl('td', 'text-muted fair-col-note', ind.note || '');
      noteTd.setAttribute('data-label', 'Evidence / Next Step');
      tr.append(codeTd, descTd, beforeTd, afterTd, gainTd, noteTd);
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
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

    container.appendChild(buildFairHeroCard(report));
    container.appendChild(buildFairPillarsGrid(report.pillars));
    container.appendChild(buildFairLayersGrid(report));
    container.appendChild(dmpEl('h6', 'small fw-semibold mt-1 mb-2',
      'Layer 3 — 15-Indicator RDA FAIR Data Maturity Breakdown (0.00 = None, 0.25 = Basic, 0.50 = Partial, 0.75 = Substantial, 1.00 = Full)'));
    container.appendChild(buildFairIndicatorsTable(report.indicators));

    const bm = report.benchmark20Arc;
    if (bm) {
      const note = dmpEl('div', 'alert alert-light border small text-muted py-2 mb-0');
      note.appendChild(dmpEl('strong', 'text-dark', `${bm.distinctArcs}-ARC (${bm.uniqueAssays}-assay) Symmetric 5-Level Reference: `));
      const rawInt = Number(bm.rawIntrinsicPct ?? bm.rawPct);
      const detInt = Number(bm.deterministicIntrinsicPct ?? bm.deterministicPct);
      const llmInt = Number(bm.llmAssistedIntrinsicPct ?? bm.llmAssistedPct);
      note.appendChild(document.createTextNode(
        `Intrinsic (9 content ind.): Raw ${rawInt}% → Det ARC ${detInt}% → LLM ARC ${llmInt}% (Curated v8: ${bm.curatedV8LiveIntrinsicPct ?? llmInt}%). Full 15-ind. (Live DataHUB): Raw ${bm.rawPct}% → Det ${bm.deterministicPct}% → LLM ${bm.llmAssistedPct}% (corpus mean ${bm.corpusMeanPct}%). Honest boundaries: F1 reaches 1.00 on DataHUB DOI release; R1.1 reaches 1.00 with a root LICENSE file.`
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
      const tp = /** @type {HTMLInputElement | null} */ (document.getElementById('targetPath'))?.value || '';
      const parts = tp.split('/').filter(Boolean);
      if (parts.length > 0) gitRoot = parts[0];
    }
    const gitlabEl = document.getElementById('gitlabInfo');
    const gitlabURL = gitlabEl ? gitlabEl.textContent : '';
    return { gitRoot, gitlabURL };
  }

  function hasNonEmptyArcDir(gitRoot) {
    const fs = getFs();
    if (!gitRoot || !fs || typeof fs.existsSync !== 'function') return false;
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
    const fs = getFs();
    if (!gitRoot || !fs || typeof fs.existsSync !== 'function') return false;
    const assaysBase = `./${gitRoot}/assays`;
    if (!fs.existsSync(assaysBase)) return false;
    try {
      const dirs = fs.readdirSync(assaysBase) || [];
      return dirs.some(name => fs.existsSync(`${assaysBase}/${name}/isa.assay.xlsx`));
    } catch (_) {
      return false;
    }
  }

  function reevaluateFairWithCurrentBaseline() {
    if (!lastFairEvalInput || !root.Elab2ArcFairEval) return null;
    const body = document.getElementById('dmpAuditBody');
    const baseSel = /** @type {HTMLSelectElement | null} */ (document.getElementById('fairBaselineSelect'));
    const selected = baseSel ? baseSel.value : 'auto';
    const report = root.Elab2ArcFairEval.evaluateArcFair({
      arcName: lastFairEvalInput.arcName,
      fsImpl: getFs(),
      repoRoot: `./${lastFairEvalInput.arcName}`,
      isaJson: lastFairEvalInput.isaJson,
      isLive: Boolean(lastFairEvalInput.isLive),
      baselineId: selected === 'auto' ? undefined : selected
    });
    const isOk = Boolean(report && report.ok);
    root._lastFairEvaluation = isOk ? report : null;
    const copyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpCopyFeedbackBtn'));
    if (copyBtn) copyBtn.disabled = !isOk;
    const dlBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('fairDownloadJsonBtn'));
    if (dlBtn) dlBtn.disabled = !isOk;
    renderFairEvaluationOutput(body, report);
    return report;
  }

  async function commitAndPushArcDmp({ arcName, repoRoot, writtenFiles = [], templateId = 'horizon_europe' } = {}) {
    const fs = getFs();
    const git = getGit();
    const datahubtoken = /** @type {HTMLInputElement | null} */ (document.getElementById('datahubToken'))?.value || '';
    const dir = String(repoRoot || (arcName ? `./${arcName}` : '')).replace(/\/+$/, '');
    if (!dir || !fs || !fs.existsSync(dir)) {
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
    const pushStrategy = typeof deps.getGitProxyStrategy === 'function' ? deps.getGitProxyStrategy() : { useProxy: false };
    const pushProxy = pushStrategy.useProxy && typeof deps.getGitProxy === 'function' ? deps.getGitProxy() : undefined;
    const pushResult = await deps.safePushToRemote({
      dir,
      ref: 'main',
      corsProxy: pushProxy,
      datahubtoken,
      author
    });
    return { ok: true, commit: sha, staged, pushResult };
  }

  function downloadFairReportJson() {
    const rep = root._lastFairEvaluation;
    if (!rep) return false;
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(rep, null, 2));
    const dl = document.createElement('a');
    dl.setAttribute('href', dataStr);
    dl.setAttribute('download', `${String(rep.arcName || 'arc').replace(/[^a-zA-Z0-9_-]/g, '_')}_fair_evaluation.json`);
    document.body.appendChild(dl);
    dl.click();
    dl.remove();
    return true;
  }

  async function copyAgentFeedbackJson() {
    const fb = root._lastFairEvaluation || root._lastAgentFeedback || (root.Elab2ArcMCP ? root.Elab2ArcMCP.getAgentState() : null);
    if (!fb) return false;
    const text = JSON.stringify(fb, null, 2);
    try {
      if (!(navigator.clipboard && typeof navigator.clipboard.writeText === 'function')) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(text);
      if (typeof deps.showSuccessToast === 'function') {
        deps.showSuccessToast(
          root._lastFairEvaluation ? 'Copied FAIR evaluation report JSON to clipboard.' : 'Copied redacted Agent Feedback JSON to clipboard.',
          4000
        );
      }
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
  }

  function openDmpAuditModal(opts = {}) {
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
      root._lastFairEvaluation = null;
    }
    const copyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpCopyFeedbackBtn'));
    if (copyBtn) copyBtn.disabled = !(root._lastFairEvaluation && root._lastFairEvaluation.ok);
    const dlBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('fairDownloadJsonBtn'));
    if (dlBtn) dlBtn.disabled = !(root._lastFairEvaluation && root._lastFairEvaluation.ok);
    if (!gitRoot) {
      const body = document.getElementById('dmpAuditBody');
      if (body) {
        body.replaceChildren(dmpEl('div', 'alert alert-info mb-0 small',
          'Please select a target ARC first (from the ARC dropdown or ARCs tab), then click "Run FAIR Evaluation" to inspect ISA structure, ARC 2.0 / Invenio readiness, and the Before → After FAIR improvement.'));
      }
    }
    if (root.bootstrap?.Modal) root.bootstrap.Modal.getOrCreateInstance(modalEl).show();

    if (opts.autoRun !== false && gitRoot && root.Elab2ArcFairEval && !fairEvalInFlight) {
      runDmpFairAudit();
    }
  }

  async function runDmpFairAudit() {
    if (fairEvalInFlight) return null;
    const body = document.getElementById('dmpAuditBody');
    const runBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpRunAuditBtn'));
    if (!root.Elab2ArcFairEval) {
      if (typeof deps.showErrorToast === 'function') deps.showErrorToast('FAIR Evaluator module is not loaded.');
      return null;
    }
    const { gitRoot, gitlabURL } = resolveSelectedArcForFairEval();
    if (!gitRoot) {
      lastFairEvalInput = null;
      root._lastFairEvaluation = null;
      const copyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpCopyFeedbackBtn'));
      if (copyBtn) copyBtn.disabled = true;
      const dlBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('fairDownloadJsonBtn'));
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
        if (typeof deps.cleanArcDirectory === 'function') deps.cleanArcDirectory(getFs(), gitRoot);
        if (typeof deps.cloneARC === 'function') await deps.cloneARC(gitlabURL, gitRoot);
        if (typeof deps.refreshTree === 'function') deps.refreshTree('./' + gitRoot);
      }

      let isaJson = null;
      try {
        let jsonString = '';
        try {
          const arc = await deps.readArc(gitRoot);
          jsonString = root.arctrl.JsonController.Investigation.toISAJsonString(arc.ISA, void 0, true);
        } catch (serErr) {
          console.warn('[FAIR Eval] arc.ISA serialization fallback:', serErr.message);
          jsonString = await deps.buildIsaJsonDirectly(gitRoot);
        }
        let parsed = JSON.parse(jsonString);
        const hasStudiesWithAssays = Array.isArray(parsed?.studies) &&
          parsed.studies.some(s => Array.isArray(s?.assays) && s.assays.length > 0);
        if (!hasStudiesWithAssays && hasAssayXlsxFiles(gitRoot)) {
          console.info('[FAIR Eval] Standalone assays detected in assays/*/isa.assay.xlsx — falling back to buildIsaJsonDirectly()');
          const directJsonString = await deps.buildIsaJsonDirectly(gitRoot);
          parsed = JSON.parse(directJsonString);
        }
        isaJson = (root.Elab2ArcEnrich && typeof root.Elab2ArcEnrich.enrichIsaJson === 'function')
          ? root.Elab2ArcEnrich.enrichIsaJson(parsed)
          : parsed;
      } catch (isaErr) {
        console.warn('[FAIR Eval] Could not build ISA-JSON:', isaErr.message);
        isaJson = null;
      }

      const isLive = Boolean(gitlabURL && /^https?:\/\//i.test(gitlabURL.trim()));
      lastFairEvalInput = { arcName: gitRoot, isaJson, isLive };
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
  }

  async function syncDmpIntoArc() {
    if (!root.Elab2ArcMCP) {
      if (typeof deps.showErrorToast === 'function') deps.showErrorToast('DataPLAN DMP Bridge module is not loaded.');
      return null;
    }
    const body = document.getElementById('dmpAuditBody');
    const urlInput = /** @type {HTMLInputElement | null} */ (document.getElementById('dmpMcpUrlInput'));
    const tplSel = /** @type {HTMLSelectElement | null} */ (document.getElementById('dmpTemplateSelect'));
    const syncBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpSyncBtn'));
    const pushBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpCommitPushBtn'));
    const templateId = tplSel ? tplSel.value : 'horizon_europe';
    if (body) body.replaceChildren(dmpEl('p', 'text-muted', `Drafting / merging ${templateId} DMP into ARC resources/dmp/…`));
    if (syncBtn) syncBtn.disabled = true;
    try {
      const mcpUrl = urlInput && urlInput.value.trim() ? root.Elab2ArcMCP.setMcpUrl(urlInput.value.trim()) : undefined;
      const res = await root.Elab2ArcMCP.syncDmpToArc({
        templateId,
        mcpUrl,
        existingDataplan: root._pendingLaunchDmp || undefined,
        writeFiles: true,
        commitAndPush: false
      });
      const st = root.Elab2ArcMCP.getStatus();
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
  }

  async function pushSyncedDmpToArc() {
    if (!lastDmpSyncContext) return null;
    const body = document.getElementById('dmpAuditBody');
    const pushBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('dmpCommitPushBtn'));
    if (pushBtn) pushBtn.disabled = true;
    try {
      const res = await root.commitAndPushArcDmp(lastDmpSyncContext);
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
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
    root._lastFairEvaluation = root._lastFairEvaluation ?? null;
    root.commitAndPushArcDmp = commitAndPushArcDmp;
    root.downloadFairReportJson = downloadFairReportJson;
    root.copyAgentFeedbackJson = copyAgentFeedbackJson;
    root.openDmpAuditModal = openDmpAuditModal;
    root.openFairEvaluationModal = openDmpAuditModal;
    root.runDmpFairAudit = runDmpFairAudit;
    root.runArcFairEvaluation = runDmpFairAudit;
    root.syncDmpIntoArc = syncDmpIntoArc;
    root.pushSyncedDmpToArc = pushSyncedDmpToArc;
  }

  const api = {
    init,
    dmpEl,
    emitAgentFeedback,
    renderDmpSyncOutput,
    renderFairEvaluationOutput,
    commitAndPushArcDmp,
    downloadFairReportJson,
    copyAgentFeedbackJson,
    openDmpAuditModal,
    runDmpFairAudit,
    syncDmpIntoArc,
    pushSyncedDmpToArc
  };

  root.Elab2ArcDmpFairUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
