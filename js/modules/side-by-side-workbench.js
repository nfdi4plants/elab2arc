(function (root) {
  'use strict';

  const COL_STORAGE_KEY = 'elab2arc_elab_columns_v1';
  const ARC_URL_CACHE_KEY = 'elab2arc.arcUrlCache.v1';
  const DEFAULT_COLS = { type: true, id: true, date: true, author: true };
  const COL_LABELS = { type: 'Type', id: 'ID', date: 'Date', author: 'Author' };

  const TAB_SLUG_TO_ID = {
    home: 'homeTab',
    elabftw: 'elabftwTab',
    elab2arc: 'elabftwTab',
    arc: 'arcTab',
    arcs: 'arcTab',
    sidebyside: 'sideBySideTab',
    'side-by-side': 'sideBySideTab',
    token: 'tokenTab',
    tokens: 'tokenTab',
    extension: 'extensionTab',
    ftw: 'homeTab'
  };

  const TAB_ID_TO_SLUG = {
    homeTab: 'home',
    elabftwTab: 'elabftw',
    arcTab: 'arc',
    sideBySideTab: 'sidebyside',
    tokenTab: 'token',
    extensionTab: 'extension'
  };

  const sideState = {
    view: 'list',
    arcName: '',
    gitUrl: '',
    webUrl: '',
    currentPath: '',
    syncResult: null,
    expandedSections: { assays: true, studies: true }
  };
  root._sideBySideState = sideState;

  function escapeHtml(value) {
    if (root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(value);
    }
    return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function sanitizeExplorerPath(rawPath) {
    return String(rawPath || '')
      .replace(/\\/g, '/')
      .split('/')
      .map(s => s.trim())
      .filter(s => s && s !== '.' && s !== '..')
      .join('/');
  }

  function formatExplorerSize(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function fileIconForName(name) {
    const ext = String(name || '').split('.').pop().toLowerCase();
    if (typeof root.getFileIcon === 'function') return root.getFileIcon(ext);
    return '📄';
  }

  // ---- Flexible eLabFTW Columns & Inline Selection Styles ----

  function loadElabColumnPrefs() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COL_STORAGE_KEY) : null;
      if (!raw) return { ...DEFAULT_COLS };
      const p = JSON.parse(raw);
      return { type: p.type !== false, id: p.id !== false, date: p.date !== false, author: p.author !== false };
    } catch (_) {
      return { ...DEFAULT_COLS };
    }
  }

  function saveElabColumnPrefs(prefs) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(prefs));
    } catch (_) {}
  }

  function applyElabColumnPrefs(prefsOverride) {
    const prefs = prefsOverride || loadElabColumnPrefs();
    const table = document.getElementById('elabEntriesTableEl');
    for (const key of Object.keys(DEFAULT_COLS)) {
      const visible = prefs[key] !== false;
      if (table) table.classList.toggle(`elab-hide-col-${key}`, !visible);
      const cb = document.querySelector(`#elabColumnPickerMenu .elab-col-toggle[data-col-key="${key}"]`);
      if (cb) cb.checked = visible;
      const chip = document.querySelector(`#elabColumnChips .elab-col-chip[data-col-key="${key}"]`);
      if (chip) {
        chip.classList.toggle('active', visible);
        chip.setAttribute('aria-pressed', visible ? 'true' : 'false');
        chip.textContent = `${visible ? '✓' : '+'} ${COL_LABELS[key]}`;
      }
    }
  }

  function setElabColumnVisible(key, visible) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_COLS, key)) return;
    const prefs = loadElabColumnPrefs();
    prefs[key] = Boolean(visible);
    saveElabColumnPrefs(prefs);
    applyElabColumnPrefs(prefs);
  }

  function syncElabInlineSelectionStyles() {
    const rows = document.querySelectorAll('#elabTable tr.elab-entry-row');
    let visibleCount = 0;
    rows.forEach(tr => {
      if (!tr.classList.contains('d-none')) visibleCount++;
      const cb = tr.querySelector('input[type="checkbox"]');
      const pill = tr.querySelector('.elab-inline-select-pill');
      const lbl = tr.querySelector('.elab-inline-sel-label');
      const checked = Boolean(cb && cb.checked);
      tr.classList.toggle('elab-row-selected', checked);
      if (pill) pill.classList.toggle('is-selected', checked);
      if (lbl) lbl.textContent = checked ? 'Selected' : 'Select';
    });
    const badge = document.getElementById('elabEntriesCountBadge');
    if (badge) badge.textContent = `${visibleCount} shown`;
  }

  function applyInlineSyncBadges(statusMap) {
    root._elabSyncStatusMap = statusMap ? { ...statusMap } : {};
    document.querySelectorAll('#elabTable .elab-inline-sync-slot').forEach(slot => {
      const key = String(slot.dataset.syncKey || '').toLowerCase();
      const st = root._elabSyncStatusMap[key] || '';
      slot.innerHTML = typeof root.renderInlineSyncStatusBadge === 'function'
        ? root.renderInlineSyncStatusBadge(st)
        : '';
    });
  }

  function highlightElabRowByKey(type, id) {
    if (!id) return;
    const normType = String(type || 'experiment').toLowerCase();
    for (const tr of document.querySelectorAll('#elabTable tr.elab-entry-row')) {
      const rType = String(tr.dataset.entryType || '').toLowerCase();
      if (String(tr.dataset.entryId || '') === String(id) && (!type || rType === normType)) {
        tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
        tr.classList.add('elab-row-highlight');
        setTimeout(() => tr.classList.remove('elab-row-highlight'), 1800);
        break;
      }
    }
  }

  // ---- Bidirectional URL Parameter Router ----

  function parseUrlNavState(href) {
    const res = { tabSlug: '', tabId: 'homeTab', arc: '', path: '' };
    try {
      const u = new URL(href || root.location.href);
      const qTab = String(u.searchParams.get('tab') || '').trim().toLowerCase();
      const hashRaw = String(u.hash || '').replace(/^#/, '').split('&')[0].trim().toLowerCase();
      const slug = qTab || hashRaw;
      res.tabSlug = slug;
      res.tabId = TAB_SLUG_TO_ID[slug] || 'homeTab';
      res.arc = String(u.searchParams.get('arc') || '').trim();
      res.path = sanitizeExplorerPath(u.searchParams.get('path') || '');
    } catch (_) {}
    return res;
  }

  function syncUrlNavState({ tabId, arc, path, replace = false } = {}) {
    if (!root.history || typeof root.history.pushState !== 'function') return;
    try {
      const cur = new URL(root.location.href);
      const slug = TAB_ID_TO_SLUG[tabId] || cur.searchParams.get('tab') || 'home';
      cur.searchParams.set('tab', slug);
      if (slug === 'sidebyside' && arc) {
        cur.searchParams.set('arc', arc);
        const cleanPath = sanitizeExplorerPath(path || '');
        if (cleanPath) cur.searchParams.set('path', cleanPath);
        else cur.searchParams.delete('path');
      } else {
        cur.searchParams.delete('arc');
        cur.searchParams.delete('path');
      }
      const keepHash = /^#dmp=/i.test(cur.hash || '') ? cur.hash : '';
      const qs = cur.searchParams.toString();
      const nextUrl = cur.pathname + (qs ? `?${qs}` : '') + keepHash;
      const curRel = root.location.pathname + root.location.search + root.location.hash;
      if (nextUrl === curRel) return;
      const stateObj = { tabId, arc: arc || '', path: path || '' };
      if (replace) root.history.replaceState(stateObj, '', nextUrl);
      else root.history.pushState(stateObj, '', nextUrl);
    } catch (_) {}
  }

  function mountWorkbenchForTab(tabId) {
    const header = document.getElementById('elabSyncWorkbenchHeader');
    const entriesPane = document.getElementById('elabEntriesPane');
    const footerBar = document.getElementById('elabStickySelectionBar');
    const quickBtn = document.getElementById('openSideBySideQuickBtn');
    const classicMount = document.getElementById('elabftwClassicMount');
    const classicFooter = document.getElementById('elabftwClassicFooterMount');
    const sbsHeader = document.getElementById('sideBySideHeaderMount');
    const sbsElab = document.getElementById('sideBySideElabMount');
    const sbsFooter = document.getElementById('sideBySideFooterMount');

    if (tabId === 'sideBySideTab') {
      if (header && sbsHeader && header.parentElement !== sbsHeader) sbsHeader.appendChild(header);
      if (entriesPane && sbsElab && entriesPane.parentElement !== sbsElab) sbsElab.appendChild(entriesPane);
      if (footerBar && sbsFooter && footerBar.parentElement !== sbsFooter) sbsFooter.appendChild(footerBar);
      if (quickBtn) quickBtn.classList.add('d-none');
      renderSideBySideArcRepoList();
    } else if (tabId === 'elabftwTab') {
      if (classicMount) {
        if (header && header.parentElement !== classicMount) classicMount.appendChild(header);
        if (entriesPane && entriesPane.parentElement !== classicMount) classicMount.appendChild(entriesPane);
      }
      if (footerBar && classicFooter && footerBar.parentElement !== classicFooter) classicFooter.appendChild(footerBar);
      if (quickBtn) quickBtn.classList.remove('d-none');
    }
  }

  function navigateToTab(tabId, opts = {}) {
    if (typeof root.showTab === 'function') root.showTab(tabId);
    if (!opts.fromPopState) {
      const arcVal = opts.arc !== undefined ? opts.arc : (tabId === 'sideBySideTab' ? sideState.arcName : '');
      const pathVal = opts.path !== undefined ? opts.path : (tabId === 'sideBySideTab' ? sideState.currentPath : '');
      syncUrlNavState({ tabId, arc: arcVal, path: pathVal, replace: Boolean(opts.replace) });
    }
    if (tabId === 'sideBySideTab') {
      if (opts.arc) {
        openSideBySideArc(opts.arc, opts.gitUrl || '', opts.webUrl || '', {
          path: opts.path || '',
          fromPopState: Boolean(opts.fromPopState),
          autoClone: opts.autoClone !== false
        });
      } else if (sideState.view === 'explorer' && sideState.arcName) {
        renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl, syncResult: sideState.syncResult });
      } else {
        renderSideBySideArcRepoList();
      }
    }
  }

  // ---- Unified ARC Selection Single Source of Truth ----

  function readArcUrlCache() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ARC_URL_CACHE_KEY) : '';
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeArcUrlCache(map) {
    try {
      if (typeof localStorage === 'undefined') return;
      const entries = Object.entries(map || {});
      const trimmed = entries.length > 500 ? Object.fromEntries(entries.slice(-500)) : (map || {});
      localStorage.setItem(ARC_URL_CACHE_KEY, JSON.stringify(trimmed));
    } catch (_) {}
  }

  function cacheArcUrlEntry({ name, path, pathWithNamespace, gitUrl, webUrl }) {
    const cleanGit = String(gitUrl || '').trim();
    if (!cleanGit || !/^https?:\/\//i.test(cleanGit)) return;
    const cleanWeb = String(webUrl || cleanGit.replace(/\.git$/, '')).trim();
    const slug = cleanGit.split('/').pop().replace(/\.git$/i, '');
    const entry = { name: String(name || slug).trim(), path: String(path || slug).trim(), http_url_to_repo: cleanGit, web_url: cleanWeb };
    const cache = readArcUrlCache();
    [entry.name, entry.path, slug, pathWithNamespace].forEach(k => {
      const key = String(k || '').trim().toLowerCase();
      if (key) cache[key] = entry;
    });
    writeArcUrlCache(cache);
  }

  function saveProjectsToUrlCache(projects) {
    if (!Array.isArray(projects) || !projects.length) return;
    const cache = readArcUrlCache();
    for (const p of projects) {
      if (!p || !p.http_url_to_repo) continue;
      const gitUrl = String(p.http_url_to_repo).trim();
      const webUrl = String(p.web_url || gitUrl.replace(/\.git$/, '')).trim();
      const slug = gitUrl.split('/').pop().replace(/\.git$/i, '');
      const entry = { name: String(p.name || slug).trim(), path: String(p.path || slug).trim(), http_url_to_repo: gitUrl, web_url: webUrl };
      [p.name, p.path, p.path_with_namespace, slug].forEach(k => {
        const key = String(k || '').trim().toLowerCase();
        if (key) cache[key] = entry;
      });
    }
    writeArcUrlCache(cache);
  }

  function hasConfiguredDatahubToken() {
    if (root.TokenStore && typeof root.TokenStore.get === 'function') {
      if (String(root.TokenStore.get('datahubtoken') || '').trim()) return true;
    }
    const tokenEl = document.getElementById('datahubToken');
    return Boolean(tokenEl && String(tokenEl.value || '').trim());
  }

  function findProjectByName(nameOrUrl) {
    const raw = String(nameOrUrl || '').trim();
    const needle = raw.toLowerCase().replace(/\.git$/, '').replace(/\/+$/, '');
    if (!needle) return null;

    const projects = Array.isArray(root.userProjects) ? root.userProjects : [];
    const matched = projects.find(p => {
      if (!p) return false;
      const repoUrl = String(p.http_url_to_repo || '').trim().toLowerCase();
      const webUrl = String(p.web_url || '').trim().toLowerCase().replace(/\/+$/, '');
      const slug = repoUrl ? repoUrl.split('/').pop().replace(/\.git$/, '') : '';
      return [
        String(p.name || '').trim().toLowerCase(),
        String(p.path || '').trim().toLowerCase(),
        String(p.path_with_namespace || '').trim().toLowerCase(),
        slug,
        repoUrl.replace(/\.git$/, ''),
        webUrl
      ].includes(needle);
    });
    if (matched) return matched;

    const domEl = Array.from(document.querySelectorAll('#userProjectsTable [data-name][data-url], #projectListTable tr[data-arc-name]'))
      .find(el => {
        const dn = String(el.dataset.name || el.dataset.arcName || '').trim().toLowerCase();
        const du = String(el.dataset.url || el.dataset.arcUrl || '').trim().toLowerCase();
        const slug = du ? du.split('/').pop().replace(/\.git$/, '') : '';
        return dn === needle || slug === needle || du.replace(/\.git$/, '') === needle;
      });
    if (domEl) {
      const url = String(domEl.dataset.url || domEl.dataset.arcUrl || '').trim();
      const name = String(domEl.dataset.name || domEl.dataset.arcName || raw).trim();
      if (url) return { name, path: name, http_url_to_repo: url, web_url: String(domEl.dataset.arcWeb || url.replace(/\.git$/, '')).trim() };
    }

    const cache = readArcUrlCache();
    return (cache[needle] && cache[needle].http_url_to_repo) ? cache[needle] : null;
  }

  function commitUnifiedArcSelection({ arcName = '', gitUrl = '', webUrl = '', targetPath = '', arcLabel = '', source = '' } = {}) {
    const cleanName = String(arcName || '').trim();
    const matched = cleanName ? findProjectByName(cleanName) : null;
    const resolvedGitUrl = String(gitUrl || (matched && matched.http_url_to_repo) || '').trim();
    const canonicalName = cleanName || (matched && matched.name) || (resolvedGitUrl ? resolvedGitUrl.split('/').pop().replace(/\.git$/i, '') : '');
    const resolvedWebUrl = String(webUrl || (matched && matched.web_url) || (resolvedGitUrl ? resolvedGitUrl.replace(/\.git$/, '') : '')).trim();
    const resolvedTarget = String(targetPath || (canonicalName ? `${canonicalName}/assays` : '')).trim();
    const resolvedLabel = String(arcLabel || canonicalName).trim();

    const prevKey = sideState.gitUrl || sideState.arcName || '';
    const nextKey = resolvedGitUrl || canonicalName;
    const arcChanged = Boolean(nextKey && prevKey && prevKey.toLowerCase() !== nextKey.toLowerCase()) || (!prevKey && Boolean(nextKey));

    if (canonicalName) sideState.arcName = canonicalName;
    if (resolvedGitUrl) sideState.gitUrl = resolvedGitUrl;
    else if (arcChanged) sideState.gitUrl = '';
    if (resolvedWebUrl) sideState.webUrl = resolvedWebUrl;
    else if (arcChanged) sideState.webUrl = '';
    if (arcChanged) {
      sideState.syncResult = null;
      sideState.expandedSections = { assays: true, studies: true };
    }

    if (resolvedGitUrl) {
      cacheArcUrlEntry({ name: canonicalName, path: matched?.path, pathWithNamespace: matched?.path_with_namespace, gitUrl: resolvedGitUrl, webUrl: resolvedWebUrl });
    }
    if (arcChanged && typeof root.notifyArcSelectionChanged === 'function') {
      root.notifyArcSelectionChanged(nextKey);
    }

    if (resolvedTarget && typeof root.setTargetPath === 'function') {
      root.setTargetPath(resolvedTarget);
    } else {
      const targetInput = document.getElementById('targetPath');
      if (targetInput && resolvedTarget) targetInput.value = resolvedTarget;
    }

    if (root.Elab2ArcState?.defaultState) {
      root.Elab2ArcState.defaultState.setArcTarget({
        gitUrl: resolvedGitUrl,
        arcInfo: resolvedLabel || 'Please select your ARC',
        targetPath: resolvedTarget
      });
    } else {
      const gitEl = document.getElementById('gitlabInfo');
      const arcEl = document.getElementById('arcInfo');
      if (gitEl) gitEl.textContent = resolvedGitUrl;
      if (arcEl) arcEl.textContent = resolvedLabel || 'Please select your ARC';
    }

    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().setArcTarget({
        name: canonicalName,
        gitUrl: resolvedGitUrl,
        webUrl: resolvedWebUrl,
        targetPath: resolvedTarget
      });
    }

    if (root.Elab2ArcRedesign && canonicalName) {
      root.Elab2ArcRedesign.state.selectedArc = { name: canonicalName, url: resolvedGitUrl, webUrl: resolvedWebUrl };
      if (typeof root.Elab2ArcRedesign.syncSelectedArcRowHighlight === 'function') {
        root.Elab2ArcRedesign.syncSelectedArcRowHighlight(canonicalName, resolvedGitUrl);
      }
      if (source !== 'redesign-row' && typeof root.Elab2ArcRedesign.updateArcSelectionUI === 'function') {
        root.Elab2ArcRedesign.updateArcSelectionUI();
      }
    }

    return { arcName: canonicalName, gitUrl: resolvedGitUrl, webUrl: resolvedWebUrl, targetPath: resolvedTarget, arcChanged };
  }

  function clearUnifiedArcSelection() {
    sideState.arcName = '';
    sideState.gitUrl = '';
    sideState.webUrl = '';
    sideState.currentPath = '';
    sideState.syncResult = null;
    if (typeof root.notifyArcSelectionChanged === 'function') root.notifyArcSelectionChanged('');
    const targetInput = document.getElementById('targetPath');
    if (targetInput) targetInput.value = '';
    if (root.Elab2ArcState?.defaultState) {
      root.Elab2ArcState.defaultState.setArcTarget({ gitUrl: '', arcInfo: 'Please select your ARC', targetPath: '' });
    } else {
      const gitEl = document.getElementById('gitlabInfo');
      const arcEl = document.getElementById('arcInfo');
      if (gitEl) gitEl.textContent = '';
      if (arcEl) arcEl.textContent = 'Please select your ARC';
    }
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().clearArcTarget();
    }
    if (sideState.view === 'explorer') setSidePaneView('list');
    renderSideBySideArcRepoList();
  }

  async function resolveActiveArcTarget({ arcNameHint = '', allowRemoteFetch = true } = {}) {
    const urlNav = parseUrlNavState(root.location.href);
    const arcInfoRaw = (document.getElementById('arcInfo')?.textContent || '').trim();
    const arcInfoName = (arcInfoRaw && !arcInfoRaw.includes('Please select')) ? arcInfoRaw.split('/').filter(Boolean)[0] : '';
    const targetFirstSeg = (document.getElementById('targetPath')?.value || '').trim().split('/').filter(Boolean)[0] || '';
    const candidateName = String(arcNameHint || sideState.arcName || urlNav.arc || arcInfoName || targetFirstSeg || '').trim();

    const domGit = (document.getElementById('gitlabInfo')?.textContent || '').trim();
    const validDomGit = /^https?:\/\//i.test(domGit) ? domGit : '';
    const redesignUrl = String(root.Elab2ArcRedesign?.state?.selectedArc?.url || '').trim();
    const validRedesignUrl = /^https?:\/\//i.test(redesignUrl) ? redesignUrl : '';

    let matched = candidateName ? findProjectByName(candidateName) : null;
    let resolvedGitUrl = validDomGit || sideState.gitUrl || validRedesignUrl || (matched && matched.http_url_to_repo) || '';
    let resolvedName = candidateName || (matched && matched.name) || (resolvedGitUrl ? resolvedGitUrl.split('/').pop().replace(/\.git$/i, '') : '');
    let resolvedWebUrl = sideState.webUrl || (matched && matched.web_url) || (resolvedGitUrl ? resolvedGitUrl.replace(/\.git$/, '') : '');

    if (resolvedName && !resolvedGitUrl && allowRemoteFetch && hasConfiguredDatahubToken()) {
      if (root._arcProjectsLoadingPromise) {
        try { await root._arcProjectsLoadingPromise; } catch (_) {}
        matched = findProjectByName(resolvedName);
        if (matched?.http_url_to_repo) {
          resolvedGitUrl = matched.http_url_to_repo;
          resolvedWebUrl = matched.web_url || resolvedGitUrl.replace(/\.git$/, '');
        }
      }
      if (!resolvedGitUrl && typeof root.updateARCList === 'function') {
        try { await root.updateARCList(resolvedName); } catch (_) {}
        matched = findProjectByName(resolvedName);
        if (matched?.http_url_to_repo) {
          resolvedGitUrl = matched.http_url_to_repo;
          resolvedWebUrl = matched.web_url || resolvedGitUrl.replace(/\.git$/, '');
        }
      }
    }

    if (resolvedName && resolvedGitUrl) {
      return { ok: true, ...commitUnifiedArcSelection({ arcName: resolvedName, gitUrl: resolvedGitUrl, webUrl: resolvedWebUrl, source: 'resolve' }) };
    }
    if (resolvedName) {
      const fsImpl = root.FS?.fs || root.fs;
      if (fsImpl && typeof fsImpl.existsSync === 'function' && fsImpl.existsSync(`./${resolvedName}`)) {
        commitUnifiedArcSelection({ arcName: resolvedName, gitUrl: '', webUrl: '', source: 'resolve-memfs' });
        return { ok: true, arcName: resolvedName, gitUrl: '', webUrl: '', alreadyCloned: true };
      }
      if (!hasConfiguredDatahubToken()) {
        return {
          ok: false,
          reason: 'missing_token',
          arcName: resolvedName,
          message: `ARC "${resolvedName}" is selected, but no DataHUB token is configured yet. Add your DataHUB token in the Tokens tab to clone and explore it.`
        };
      }
      return {
        ok: false,
        reason: 'not_found',
        arcName: resolvedName,
        message: `ARC "${resolvedName}" could not be found in your accessible DataHUB repositories. Verify the ARC name or pick an ARC from the list.`
      };
    }
    return { ok: false, reason: 'no_arc', arcName: '', message: 'No ARC selected. Please select an ARC repository first.' };
  }

  // ---- Side-by-Side Right Pane (View 1 Repo List <-> View 2 Explorer) ----

  function setSidePaneView(view) {
    sideState.view = view === 'explorer' ? 'explorer' : 'list';
    const listEl = document.getElementById('arcSideListView');
    const expEl = document.getElementById('arcSideExplorerView');
    if (listEl) {
      listEl.classList.toggle('d-none', sideState.view !== 'list');
      listEl.classList.toggle('d-flex', sideState.view === 'list');
    }
    if (expEl) {
      expEl.classList.toggle('d-none', sideState.view !== 'explorer');
      expEl.classList.toggle('d-flex', sideState.view === 'explorer');
    }
  }

  function setArcSidePaneLoading(arcName, message) {
    const titleEl = document.getElementById('arcSidePaneTitle');
    const badgeEl = document.getElementById('arcSidePaneStatusBadge');
    const bodyEl = document.getElementById('arcSidePaneBody');
    const metaEl = document.getElementById('arcSideCommitMeta');
    if (titleEl && arcName) titleEl.textContent = `📦 ARC: ${arcName}`;
    if (badgeEl) {
      badgeEl.className = 'badge bg-warning-subtle text-warning-emphasis border fw-normal';
      badgeEl.textContent = 'Analyzing…';
    }
    if (metaEl) metaEl.textContent = message || 'Cloning and inspecting ARC…';
    if (bodyEl) {
      bodyEl.innerHTML = `<div class="d-flex align-items-center gap-2 text-muted small py-3">
        <div class="spinner-border spinner-border-sm text-primary" role="status"></div>
        <span>${escapeHtml(message || 'Cloning ARC into memfs and analyzing sync records…')}</span>
      </div>`;
    }
  }

  function resolveArcReadFs(arcName, arcKey = '') {
    const globalFs = root.FS?.fs || root.fs;
    if (arcName && globalFs && typeof globalFs.existsSync === 'function') {
      try {
        if (globalFs.existsSync(`./${arcName}`)) return globalFs;
      } catch (_) {}
    }
    const wsMgr = root.Elab2ArcWorkspace && root.Elab2ArcWorkspace.defaultManager;
    if (wsMgr && typeof wsMgr.getCached === 'function') {
      const candidateKey = arcKey || (root.Elab2ArcStoreFactory?.normalizeArcKey
        ? root.Elab2ArcStoreFactory.normalizeArcKey(sideState.gitUrl, arcName)
        : '');
      const cached = candidateKey ? wsMgr.getCached(candidateKey) : null;
      if (cached && cached.vol && typeof cached.vol.existsSync === 'function') {
        try {
          if (cached.vol.existsSync(`./${arcName}`)) return cached.vol;
        } catch (_) {}
      }
    }
    return globalFs || null;
  }

  async function inspectClonedArcContents(arcName, arcKey = '') {
    const info = { cloned: false, commitSha: '', commitDate: '', assays: [], studies: [], rootFiles: [], hasInvestigation: false };
    const fsImpl = resolveArcReadFs(arcName, arcKey);
    if (!arcName || !fsImpl || typeof fsImpl.existsSync !== 'function') return info;
    const dir = `./${arcName}`;
    if (!fsImpl.existsSync(dir)) return info;
    let rootEntries = [];
    try { rootEntries = fsImpl.readdirSync(dir) || []; } catch (_) { return info; }
    if (!rootEntries.length) return info;

    info.cloned = true;
    info.rootFiles = rootEntries.filter(n => !String(n).startsWith('.'));
    info.hasInvestigation = fsImpl.existsSync(`${dir}/isa.investigation.xlsx`);

    if (root.git && typeof root.git.log === 'function') {
      try {
        const commits = await root.git.log({ fs: fsImpl, dir, depth: 1 });
        if (Array.isArray(commits) && commits[0]) {
          info.commitSha = String(commits[0].oid || '').slice(0, 7);
          const ts = commits[0].commit?.author?.timestamp;
          if (ts) info.commitDate = new Date(ts * 1000).toISOString().slice(0, 10);
        }
      } catch (_) {}
    }

    const scanSection = (section) => {
      const out = [];
      const base = `${dir}/${section}`;
      if (!fsImpl.existsSync(base)) return out;
      let dirs = [];
      try { dirs = fsImpl.readdirSync(base) || []; } catch (_) { return out; }
      for (const folder of dirs) {
        if (!folder || folder.startsWith('.')) continue;
        const full = `${base}/${folder}`;
        try { if (!fsImpl.statSync(full).isDirectory()) continue; } catch (_) { continue; }
        let syncRec = null;
        const syncPath = `${full}/elab2arc-metadata/sync.json`;
        if (fsImpl.existsSync(syncPath)) {
          try { syncRec = JSON.parse(fsImpl.readFileSync(syncPath, 'utf8')); } catch (_) {}
        }
        out.push({
          name: folder,
          relPath: `${section}/${folder}`,
          entryId: syncRec?.source?.id ?? null,
          entryType: syncRec?.source?.type ?? null,
          convertedAt: syncRec?.convertedAt ? String(syncRec.convertedAt).slice(0, 10) : '',
          syncRec
        });
      }
      return out;
    };

    info.assays = scanSection('assays');
    info.studies = scanSection('studies');
    return info;
  }

  function renderSideBySideArcRepoList() {
    const tbody = document.getElementById('arcSideRepoTableBody');
    const countBadge = document.getElementById('arcSideRepoCountBadge');
    if (!tbody) return;

    const q = String(document.getElementById('arcSideRepoSearch')?.value || '').trim().toLowerCase();
    const projects = (Array.isArray(root.userProjects) ? root.userProjects : [])
      .filter(p => p && p.name && !String(p.name).includes('deletion_scheduled'));
    const filtered = q
      ? projects.filter(p =>
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.namespace?.full_path || p.namespace?.name || '').toLowerCase().includes(q))
      : projects;

    if (countBadge) countBadge.textContent = `${filtered.length} ARC${filtered.length === 1 ? '' : 's'}`;
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="2" class="text-muted small py-3 text-center">${
        projects.length
          ? `No ARCs match "${escapeHtml(q)}".`
          : `No ARC repositories loaded yet. Add a DataHUB token in the <a href="?tab=token" onclick="event.preventDefault(); navigateToTab('tokenTab');">Tokens tab</a>.`
      }</td></tr>`;
      return;
    }

    const selectedArc = sideState.arcName || (typeof root.resolveGitRootFromArcInfo === 'function' ? root.resolveGitRootFromArcInfo() : '') || '';
    tbody.innerHTML = filtered.map(p => {
      const name = String(p.name || '');
      const owner = String(p.namespace?.name || p.namespace?.full_path || '').trim();
      const vis = String(p.visibility || 'private');
      const gitUrl = String(p.http_url_to_repo || '');
      const webUrl = String(p.web_url || (gitUrl ? gitUrl.replace(/\.git$/, '') : ''));
      const isSel = selectedArc && selectedArc.toLowerCase() === name.toLowerCase();
      return `<tr class="arc-side-repo-row${isSel ? ' is-selected-arc' : ''}" data-arc-name="${escapeHtml(name)}" data-arc-url="${escapeHtml(gitUrl)}" data-arc-web="${escapeHtml(webUrl)}">
        <td>
          <div class="arc-side-repo-name-cell">
            <div class="min-w-0">
              <div class="fw-semibold small text-truncate">📦 ${escapeHtml(name)}</div>
              ${owner ? `<div class="text-muted" style="font-size:0.72rem;">${escapeHtml(owner)}</div>` : ''}
            </div>
            <button type="button" class="arc-side-open-btn flex-shrink-0" data-open-arc="${escapeHtml(name)}">Open &rarr;</button>
          </div>
        </td>
        <td class="text-end"><span class="badge bg-light text-secondary border fw-normal">${escapeHtml(vis)}</span></td>
      </tr>`;
    }).join('');
  }

  function renderExplorerBreadcrumb(arcName, relPath) {
    const bc = document.getElementById('arcExplorerBreadcrumb');
    const upBtn = document.getElementById('arcExplorerUpBtn');
    if (!bc) return;
    const parts = sanitizeExplorerPath(relPath).split('/').filter(Boolean);
    if (upBtn) upBtn.classList.toggle('d-none', parts.length === 0);
    const crumbs = [`<button type="button" class="arc-explorer-crumb${parts.length === 0 ? ' is-current' : ''}" data-crumb-path="">📦 ${escapeHtml(arcName)}</button>`];
    let acc = '';
    parts.forEach((seg, idx) => {
      acc = acc ? `${acc}/${seg}` : seg;
      crumbs.push('<span class="text-muted">/</span>');
      crumbs.push(`<button type="button" class="arc-explorer-crumb${idx === parts.length - 1 ? ' is-current' : ''}" data-crumb-path="${escapeHtml(acc)}">${escapeHtml(seg)}</button>`);
    });
    bc.innerHTML = crumbs.join('');
  }

  function previewArcExplorerFile(arcName, relFilePath) {
    const wrap = document.getElementById('arcExplorerFilePreview');
    const titleEl = document.getElementById('arcExplorerPreviewTitle');
    const codeEl = document.getElementById('arcExplorerPreviewCode');
    const arcKey = root.Elab2ArcStoreFactory?.normalizeArcKey
      ? root.Elab2ArcStoreFactory.normalizeArcKey(sideState.gitUrl, arcName)
      : '';
    const fsImpl = resolveArcReadFs(arcName, arcKey);
    if (!wrap || !codeEl || !fsImpl) return;
    const full = `./${arcName}/${relFilePath}`;
    if (!fsImpl.existsSync(full)) return;
    if (titleEl) titleEl.textContent = `📄 ${relFilePath}`;

    const isText = /\.(md|markdown|txt|json|yml|yaml|csv|tsv|xml|html|htm|js|py|sh|cwl)$/i.test(relFilePath);
    if (!isText) {
      let sz = 0;
      try { sz = fsImpl.statSync(full).size || 0; } catch (_) {}
      codeEl.textContent = `Binary file (${formatExplorerSize(sz)}). Use the full File Explorer (⛶) to download or inspect Excel sheets.`;
    } else {
      try {
        const raw = fsImpl.readFileSync(full, 'utf8');
        const text = typeof raw === 'string' ? raw : new TextDecoder('utf-8').decode(raw);
        codeEl.textContent = text.length > 16000 ? `${text.slice(0, 16000)}\n\n… (truncated at 16 KB)` : text;
      } catch (err) {
        codeEl.textContent = `Could not read file: ${err?.message || err}`;
      }
    }
    wrap.classList.remove('d-none');
  }

  function navigateArcExplorerPath(relPath, opts = {}) {
    if (!sideState.arcName) return;
    sideState.currentPath = sanitizeExplorerPath(relPath);
    const previewEl = document.getElementById('arcExplorerFilePreview');
    if (previewEl) previewEl.classList.add('d-none');
    if (!opts.fromPopState) {
      syncUrlNavState({ tabId: 'sideBySideTab', arc: sideState.arcName, path: sideState.currentPath, replace: Boolean(opts.replace) });
    }
    renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl, syncResult: sideState.syncResult });
  }

  function navigateArcExplorerUp() {
    const parts = sanitizeExplorerPath(sideState.currentPath).split('/').filter(Boolean);
    if (!parts.length) return;
    parts.pop();
    navigateArcExplorerPath(parts.join('/'));
  }

  function exitSideBySideArcExplorer(opts = {}) {
    sideState.currentPath = '';
    const previewEl = document.getElementById('arcExplorerFilePreview');
    if (previewEl) previewEl.classList.add('d-none');
    setSidePaneView('list');
    renderSideBySideArcRepoList();
    if (!opts.fromPopState) {
      syncUrlNavState({ tabId: 'sideBySideTab', arc: '', path: '', replace: Boolean(opts.replace) });
    }
  }

  async function openSideBySideArc(arcName, gitUrl = '', webUrl = '', opts = {}) {
    const cleanName = String(arcName || '').trim();
    if (!cleanName) {
      exitSideBySideArcExplorer(opts);
      return;
    }
    const committed = commitUnifiedArcSelection({
      arcName: cleanName,
      gitUrl,
      webUrl,
      targetPath: `${cleanName}/assays`,
      arcLabel: cleanName,
      source: 'side-by-side'
    });
    const resolvedName = committed.arcName || cleanName;
    const resolvedGitUrl = committed.gitUrl || '';
    sideState.currentPath = sanitizeExplorerPath(opts.path || '');

    setSidePaneView('explorer');
    if (!opts.fromPopState) {
      syncUrlNavState({ tabId: 'sideBySideTab', arc: resolvedName, path: sideState.currentPath, replace: Boolean(opts.replace) });
    }
    await renderSideBySideArcPane({ arcName: resolvedName, gitUrl: resolvedGitUrl, syncResult: sideState.syncResult });

    const inspected = await inspectClonedArcContents(resolvedName);
    if (opts.autoClone !== false && !inspected.cloned && resolvedGitUrl && hasConfiguredDatahubToken() && typeof root.checkArcForChanges === 'function') {
      root.checkArcForChanges({ inlineWorkbench: true, arcName: resolvedName });
    } else if (inspected.cloned && resolvedGitUrl && typeof root.scheduleArcSyncCheck === 'function') {
      root.scheduleArcSyncCheck({ checkFreshness: true });
    }
  }

  function applySideBySideUrlState(navState, opts = {}) {
    if (!navState) return;
    if (navState.arc) {
      openSideBySideArc(navState.arc, '', '', {
        path: navState.path || '',
        fromPopState: Boolean(opts.fromPopState),
        autoClone: opts.autoClone !== false
      });
    } else {
      exitSideBySideArcExplorer({ fromPopState: Boolean(opts.fromPopState) });
    }
  }

  function normalizeEntryKey(type, id) {
    if (root.Elab2ArcStoreFactory && typeof root.Elab2ArcStoreFactory.entryCacheKey === 'function') {
      return root.Elab2ArcStoreFactory.entryCacheKey(type, id);
    }
    const t = String(type || 'experiment').trim().toLowerCase();
    const normT = (t === 'resource' || t === 'resources' || t === 'item' || t === 'items') ? 'resource' : 'experiment';
    return `${normT}:${String(id).trim()}`;
  }

  function isSupportedElabType(type) {
    const t = String(type || '').trim().toLowerCase();
    return t === 'experiment' || t === 'experiments' || t === 'resource' || t === 'resources' || t === 'item' || t === 'items';
  }

  function lookupElabTitle(type, id, storeState) {
    const normT = String(type || 'experiment').trim().toLowerCase() === 'resource' ? 'resource' : 'experiment';
    const idStr = String(id).trim();
    if (typeof document !== 'undefined') {
      for (const tr of document.querySelectorAll('#elabTable tr.elab-entry-row')) {
        const rType = String(tr.dataset.entryType || '').trim().toLowerCase();
        if (String(tr.dataset.entryId || '').trim() === idStr && (rType === normT || rType.startsWith(normT.slice(0, 3)))) {
          const link = tr.querySelector('.elab-title-link, .elab-col-name a');
          const txt = link ? link.textContent.trim() : '';
          if (txt) return txt;
        }
      }
    }
    const k = normalizeEntryKey(normT, idStr);
    const meta = storeState?.elabLiveMetaByKey?.[k];
    if (meta && meta.title) return meta.title;
    return `${normT === 'resource' ? 'Resource' : 'Experiment'} #${idStr}`;
  }

  function getSelectedElabEntries(storeApi) {
    const storeState = storeApi ? storeApi.getState() : null;
    let expIds = [];
    let resIds = [];
    if (storeState && storeState.selection) {
      expIds = Array.isArray(storeState.selection.experiments) ? storeState.selection.experiments : [];
      resIds = Array.isArray(storeState.selection.resources) ? storeState.selection.resources : [];
    } else if (root.Elab2ArcSelection?.defaultStore) {
      const snap = root.Elab2ArcSelection.defaultStore.get();
      expIds = Array.isArray(snap?.elabExperimentid) ? snap.elabExperimentid : [];
      resIds = Array.isArray(snap?.elabResourceid) ? snap.elabResourceid : [];
    } else if (typeof document !== 'undefined') {
      document.querySelectorAll('#elabTable tr.elab-entry-row input[type="checkbox"]:checked').forEach((cb) => {
        const t = String(cb.dataset.type || '').toLowerCase();
        if (t === 'resource') resIds.push(String(cb.dataset.id));
        else if (cb.dataset.id) expIds.push(String(cb.dataset.id));
      });
    }
    const seen = new Set();
    const out = [];
    const pushItem = (type, rawId) => {
      const id = String(rawId ?? '').trim();
      if (!id) return;
      const key = normalizeEntryKey(type, id);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ type, id, key, title: lookupElabTitle(type, id, storeState) });
    };
    for (const id of expIds) pushItem('experiment', id);
    for (const id of resIds) pushItem('resource', id);
    return out;
  }

  function classifySideStatus(status) {
    const norm = String(status || '').toLowerCase();
    if (norm === 'new') {
      return { bucket: 'new', rank: 0, label: 'New', badgeCls: 'bg-info text-dark', rowCls: 'status-new' };
    }
    if (norm === 'llm-model-changed') {
      return { bucket: 'modified', rank: 1, label: 'Model changed', badgeCls: 'bg-warning text-dark', rowCls: 'status-changed' };
    }
    if (norm === 'llm-requested') {
      return { bucket: 'modified', rank: 1, label: 'Needs AI', badgeCls: 'bg-warning text-dark', rowCls: 'status-changed' };
    }
    if (norm === 'changed' || norm === 'modified' || norm === 'edited' || norm === 'missing' || norm === 'retargeted' || norm === 'invalid-record') {
      return { bucket: 'modified', rank: 1, label: 'Modified', badgeCls: 'bg-warning text-dark', rowCls: 'status-changed' };
    }
    if (norm === 'unchanged' || norm === 'synced' || norm === 'already converted') {
      return { bucket: 'synced', rank: 2, label: 'Synced', badgeCls: 'bg-success-subtle text-success border', rowCls: 'status-unchanged' };
    }
    if (norm === 'checking') {
      return { bucket: 'checking', rank: 3, label: 'Checking…', badgeCls: 'bg-light text-muted border', rowCls: '' };
    }
    return { bucket: 'other', rank: 4, label: '', badgeCls: '', rowCls: '' };
  }

  function resolveTargetSectionForEntry(relPath, targetPath) {
    const cleanRel = String(relPath || '').replace(/^\/+/, '');
    if (cleanRel.startsWith('studies/')) return 'studies';
    if (cleanRel.startsWith('assays/')) return 'assays';
    const tp = String(targetPath || '').trim();
    if (/(?:^|\/)studies(?:\/|$)/i.test(tp)) return 'studies';
    return 'assays';
  }

  function computeSelectedSideItems({ selectedEntries, storeApi, normArcKey, fallbackRows, targetPath, inspected, isCloned }) {
    const storeState = storeApi ? storeApi.getState() : null;
    const cache = (storeState && normArcKey && typeof storeState.getArcSyncCache === 'function')
      ? storeState.getArcSyncCache(normArcKey)
      : null;
    const summary = (storeState && normArcKey && storeState.arc?.key === normArcKey && typeof storeState.getSelectedSyncSummary === 'function')
      ? storeState.getSelectedSyncSummary({ editedBodies: root.elabEditedBodies })
      : null;

    const fallbackByKey = {};
    for (const r of (Array.isArray(fallbackRows) ? fallbackRows : [])) {
      if (!r || r.id == null || r.status === 'other-instance') continue;
      const k = normalizeEntryKey(r.type, r.id);
      fallbackByKey[k] = storeState && typeof storeState.evaluateEntryPolicy === 'function'
        ? storeState.evaluateEntryPolicy(r, r.id, { editedBodies: root.elabEditedBodies })
        : r;
    }

    const inspectedByKey = {};
    for (const item of [...(inspected?.assays || []), ...(inspected?.studies || [])]) {
      if (item.entryId != null && isSupportedElabType(item.entryType) && /^[1-9]\d*$/.test(String(item.entryId).trim())) {
        inspectedByKey[normalizeEntryKey(item.entryType, item.entryId)] = item;
      }
    }

    const items = [];
    const byTarget = {};
    const bySection = { assays: [], studies: [] };
    let modCount = 0, syncedCount = 0, newCount = 0, needSyncCount = 0;

    for (const sel of selectedEntries) {
      const sumRow = summary?.entryResults?.[sel.key] || null;
      const rawCacheRow = cache?.rowsByEntryKey?.[sel.key] || null;
      const evalCacheRow = rawCacheRow && storeState && typeof storeState.evaluateEntryPolicy === 'function'
        ? storeState.evaluateEntryPolicy(rawCacheRow, sel.id, { editedBodies: root.elabEditedBodies })
        : rawCacheRow;
      const fbRow = fallbackByKey[sel.key] || null;
      const arcRec = sumRow?.record || evalCacheRow?.record || fbRow?.record || cache?.arcRecordsByKey?.[sel.key] || inspectedByKey[sel.key]?.syncRec || null;
      const matchedRow = (sumRow && sumRow.status !== 'unchecked' && sumRow.status !== 'error')
        ? sumRow
        : (evalCacheRow || fbRow || sumRow || null);

      const inspectedFolder = inspectedByKey[sel.key] || null;
      let status = matchedRow?.status || '';
      if ((!status || status === 'unchecked') && arcRec && storeState && typeof storeState.evaluateEntryPolicy === 'function') {
        const synthetic = { type: sel.type, id: Number(sel.id) || sel.id, status: 'unchanged', needsConversion: false, record: arcRec, changes: [] };
        status = storeState.evaluateEntryPolicy(synthetic, sel.id, { editedBodies: root.elabEditedBodies }).status;
      } else if ((!status || status === 'unchecked') && !arcRec && !inspectedFolder && (cache?.hasFullArcInventory || isCloned)) {
        status = 'new';
      } else if (status === 'error' && cache?.status === 'error') {
        status = arcRec ? 'unchanged' : (isCloned ? 'new' : '');
      } else if ((!status || status === 'unchecked') && cache?.status === 'checking') {
        status = 'checking';
      }

      const relPath = String(arcRec?.target || inspectedFolder?.relPath || '').replace(/^\/+/, '');
      const existsInArc = Boolean(relPath && (inspectedFolder || arcRec));
      const section = resolveTargetSectionForEntry(relPath, targetPath);
      const folderName = existsInArc
        ? (inspectedFolder?.name || relPath.split('/').pop() || sel.title)
        : sel.title;
      const meta = classifySideStatus(status);
      const needsConversion = Boolean(matchedRow?.needsConversion || meta.bucket === 'new' || meta.bucket === 'modified');

      if (meta.bucket === 'new') newCount++;
      else if (meta.bucket === 'modified') modCount++;
      else if (meta.bucket === 'synced') syncedCount++;
      if (needsConversion) needSyncCount++;

      const entryItem = {
        type: sel.type,
        id: sel.id,
        key: sel.key,
        title: matchedRow?.title || sel.title,
        section,
        status,
        meta,
        existsInArc,
        folderName,
        relPath,
        convertedAt: inspectedFolder?.convertedAt || (arcRec?.convertedAt ? String(arcRec.convertedAt).slice(0, 10) : ''),
        changes: Array.isArray(matchedRow?.changes) ? matchedRow.changes : [],
        needsConversion
      };
      items.push(entryItem);
      if (relPath) byTarget[relPath] = entryItem;
      bySection[section].push(entryItem);
    }

    const sortItems = (list) => list.sort((a, b) => (
      (a.meta.rank - b.meta.rank) || String(a.folderName || '').localeCompare(String(b.folderName || ''))
    ));
    sortItems(bySection.assays);
    sortItems(bySection.studies);

    return { items, byTarget, bySection, modCount, syncedCount, newCount, needSyncCount };
  }

  function renderSelectedSubfolderRow(item, fsImpl, arcName) {
    const badgeHtml = item.meta.label
      ? `<span class="badge ${item.meta.badgeCls}">${escapeHtml(item.meta.label)}</span>`
      : '';
    const linkBtn = `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1" style="font-size:0.7rem;" data-highlight-type="${escapeHtml(item.type)}" data-highlight-id="${escapeHtml(item.id)}" title="Highlight matching eLabFTW entry">← eLab</button>`;

    if (!item.existsInArc) {
      return `<div class="arc-explorer-row arc-explorer-subrow ${item.meta.rowCls}" data-elab-type="${escapeHtml(item.type)}" data-elab-id="${escapeHtml(item.id)}">
        <div class="min-w-0">
          <div class="arc-side-card-path">✨ ${escapeHtml(item.title)}</div>
          <div class="arc-side-card-sub">eLab ${escapeHtml(item.type)} #${escapeHtml(item.id)} · Not in ARC yet · Ready to convert</div>
        </div>
        <div class="d-flex align-items-center gap-1 flex-shrink-0">${badgeHtml}${linkBtn}</div>
      </div>`;
    }

    let childCount = 0;
    if (fsImpl && item.relPath) {
      try {
        const full = `./${arcName}/${item.relPath}`;
        if (fsImpl.existsSync(full)) {
          childCount = (fsImpl.readdirSync(full) || []).filter(c => c && !c.startsWith('.')).length;
        }
      } catch (_) {}
    }
    const subParts = [];
    if (childCount > 0) subParts.push(`${childCount} item${childCount === 1 ? '' : 's'}`);
    subParts.push(`eLab #${item.id}`);
    if (item.convertedAt) subParts.push(`pushed ${item.convertedAt}`);
    if (item.changes.length) {
      subParts.push(item.changes.slice(0, 2).map(c => c.label || c.path || c.type).join(', '));
    }

    return `<div class="arc-explorer-row arc-explorer-subrow ${item.meta.rowCls}" data-explorer-kind="dir" data-explorer-path="${escapeHtml(item.relPath)}">
      <div class="min-w-0">
        <div class="arc-side-card-path">📁 ${escapeHtml(item.folderName)}/</div>
        <div class="arc-side-card-sub">${escapeHtml(subParts.join(' · '))}</div>
      </div>
      <div class="d-flex align-items-center gap-1 flex-shrink-0">${badgeHtml}${linkBtn}<span class="text-muted small">›</span></div>
    </div>`;
  }

  function renderAutoExpandedSectionHtml({ sectionName, items, totalOnDisk, selectedTotal, targetSection, fsImpl, arcName }) {
    const expanded = sideState.expandedSections[sectionName] !== false;
    const newN = items.filter(i => i.meta.bucket === 'new').length;
    const modN = items.filter(i => i.meta.bucket === 'modified').length;
    const syncN = items.filter(i => i.meta.bucket === 'synced').length;
    const shownExistingCount = items.filter(i => i.existsInArc).length;
    const hiddenExistingCount = Math.max(0, totalOnDisk - shownExistingCount);

    const pills = [];
    if (newN > 0) pills.push(`<span class="badge bg-info text-dark">${newN} new</span>`);
    if (modN > 0) pills.push(`<span class="badge bg-warning text-dark">${modN} modified</span>`);
    if (syncN > 0) pills.push(`<span class="badge bg-success-subtle text-success border">${syncN} synced</span>`);
    if (pills.length === 0) {
      pills.push(`<span class="badge bg-light text-secondary border fw-normal">${selectedTotal > 0 ? '0 selected' : `${totalOnDisk} in ARC`}</span>`);
    }

    let childrenHtml = '';
    if (expanded) {
      if (items.length > 0) {
        childrenHtml = items.map(it => renderSelectedSubfolderRow(it, fsImpl, arcName)).join('');
      } else if (selectedTotal === 0 && sectionName === targetSection) {
        childrenHtml = '<div class="arc-explorer-section-empty">Select eLabFTW entries on the left to see New, Modified, and Synced subfolders here.</div>';
      } else {
        childrenHtml = `<div class="arc-explorer-section-empty">No selected entries in <code>${escapeHtml(sectionName)}/</code>.</div>`;
      }
      if (hiddenExistingCount > 0) {
        childrenHtml += `<div class="arc-explorer-hidden-note"><span>${hiddenExistingCount} unselected folder${hiddenExistingCount === 1 ? '' : 's'} not shown</span><button type="button" class="btn btn-link btn-sm p-0" data-browse-section="${escapeHtml(sectionName)}">Browse all →</button></div>`;
      }
    }

    return `<div class="arc-explorer-section" data-arc-section="${escapeHtml(sectionName)}">
      <div class="arc-explorer-section-header${expanded ? ' is-expanded' : ''}">
        <button type="button" class="arc-explorer-toggle-btn" data-toggle-section="${escapeHtml(sectionName)}" aria-expanded="${expanded ? 'true' : 'false'}" title="${expanded ? 'Collapse' : 'Expand'} ${escapeHtml(sectionName)}/">${expanded ? '▾' : '▸'}</button>
        <div class="arc-explorer-section-title min-w-0" data-explorer-kind="dir" data-explorer-path="${escapeHtml(sectionName)}">
          <span class="arc-side-card-path">${expanded ? '📂' : '📁'} ${escapeHtml(sectionName)}/</span>
        </div>
        <div class="d-flex align-items-center gap-1 flex-shrink-0">${pills.join('')}</div>
      </div>
      ${expanded ? `<div class="arc-explorer-section-children">${childrenHtml}</div>` : ''}
    </div>`;
  }

  function renderRootExplorerHtml({ entries, selectedData, selectedTotal, targetSection, inspected, fsImpl, arcName }) {
    const entryByName = {};
    for (const ent of entries) entryByName[ent.name] = ent;

    const sectionParts = [];
    for (const sec of ['assays', 'studies']) {
      const hasOnDisk = Boolean(entryByName[sec] && entryByName[sec].isDir);
      const secItems = selectedData.bySection[sec] || [];
      if (!hasOnDisk && secItems.length === 0) continue;
      const totalOnDisk = sec === 'assays' ? (inspected.assays?.length || 0) : (inspected.studies?.length || 0);
      sectionParts.push(renderAutoExpandedSectionHtml({
        sectionName: sec,
        items: secItems,
        totalOnDisk,
        selectedTotal,
        targetSection,
        fsImpl,
        arcName
      }));
    }

    const otherEntries = entries.filter(ent => !(ent.isDir && (ent.name === 'assays' || ent.name === 'studies')));
    const otherHtml = otherEntries.map(ent => {
      const subText = ent.isDir ? `${ent.childCount} item${ent.childCount === 1 ? '' : 's'}` : formatExplorerSize(ent.size);
      return `<div class="arc-explorer-row arc-explorer-row-compact" data-explorer-kind="${ent.isDir ? 'dir' : 'file'}" data-explorer-path="${escapeHtml(ent.rel)}">
        <div class="min-w-0">
          <div class="arc-side-card-path">${ent.isDir ? '📁' : fileIconForName(ent.name)} ${escapeHtml(ent.name)}${ent.isDir ? '/' : ''}</div>
          <div class="arc-side-card-sub">${escapeHtml(subText)}</div>
        </div>
        <div class="d-flex align-items-center gap-1 flex-shrink-0">${ent.isDir ? '<span class="text-muted small">›</span>' : ''}</div>
      </div>`;
    }).join('');

    return `<div class="arc-explorer-list">${sectionParts.join('')}${otherHtml}</div>`;
  }

  function renderDrilldownExplorerHtml({ curRel, entries, selectedData, syncMetaByRel, fsImpl, arcName }) {
    const isIsaSectionRoot = curRel === 'assays' || curRel === 'studies';
    const newItemsHtml = isIsaSectionRoot
      ? (selectedData.bySection[curRel] || [])
          .filter(it => !it.existsInArc)
          .map(it => renderSelectedSubfolderRow(it, fsImpl, arcName))
          .join('')
      : '';

    const decorated = entries.map(ent => {
      const selItem = selectedData.byTarget[ent.rel] || null;
      const sm = syncMetaByRel[ent.rel] || null;
      const rank = selItem ? selItem.meta.rank : 5;
      return { ent, selItem, sm, rank };
    });
    if (isIsaSectionRoot) {
      decorated.sort((a, b) => (a.rank - b.rank) || a.ent.name.localeCompare(b.ent.name));
    }

    const rowsHtml = decorated.map(({ ent, selItem, sm }) => {
      const badgeHtml = selItem && selItem.meta.label
        ? `<span class="badge ${selItem.meta.badgeCls}">${escapeHtml(selItem.meta.label)}</span>`
        : '';
      const subParts = [ent.isDir ? `${ent.childCount} item${ent.childCount === 1 ? '' : 's'}` : formatExplorerSize(ent.size)];
      if (sm?.entryId) subParts.push(`eLab #${sm.entryId}`);
      if (sm?.convertedAt) subParts.push(`pushed ${sm.convertedAt}`);
      if (selItem?.changes?.length) subParts.push(selItem.changes.slice(0, 2).map(c => c.label || c.path || c.type).join(', '));
      const linkBtn = sm?.entryId && isSupportedElabType(sm.entryType)
        ? `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1" style="font-size:0.7rem;" data-highlight-type="${escapeHtml(sm.entryType || 'experiment')}" data-highlight-id="${escapeHtml(sm.entryId)}" title="Highlight matching eLabFTW entry">← eLab</button>`
        : '';
      const statusCls = selItem?.meta?.rowCls ? ` ${selItem.meta.rowCls}` : '';
      return `<div class="arc-explorer-row${statusCls}" data-explorer-kind="${ent.isDir ? 'dir' : 'file'}" data-explorer-path="${escapeHtml(ent.rel)}">
        <div class="min-w-0">
          <div class="arc-side-card-path">${ent.isDir ? '📁' : fileIconForName(ent.name)} ${escapeHtml(ent.name)}${ent.isDir ? '/' : ''}</div>
          <div class="arc-side-card-sub">${escapeHtml(subParts.join(' · '))}</div>
        </div>
        <div class="d-flex align-items-center gap-1 flex-shrink-0">${badgeHtml}${linkBtn}${ent.isDir ? '<span class="text-muted small">›</span>' : ''}</div>
      </div>`;
    }).join('');

    if (!newItemsHtml && !rowsHtml) {
      return `<div class="text-muted small py-2">Empty folder (<code>${escapeHtml(curRel || '/')}</code>).</div>`;
    }
    return `<div class="arc-explorer-list">${newItemsHtml}${rowsHtml}</div>`;
  }

  async function renderSideBySideArcPane({ arcName = '', gitUrl = '', syncResult = null, cloned = false, error = '' } = {}) {
    const titleEl = document.getElementById('arcSidePaneTitle');
    const badgeEl = document.getElementById('arcSidePaneStatusBadge');
    const bodyEl = document.getElementById('arcSidePaneBody');
    const metaEl = document.getElementById('arcSideCommitMeta');
    const browseBtn = document.getElementById('arcSideBrowseFilesBtn');
    const webBtn = document.getElementById('arcSideOpenWebBtn');
    const fairBtn = document.getElementById('arcSideFairBtn');
    const selChangedBtn = document.getElementById('arcSideSelectChangedBtn');
    const statMod = document.getElementById('arcStatModified');
    const statSync = document.getElementById('arcStatSynced');
    const statNew = document.getElementById('arcStatNew');
    if (!bodyEl) return;

    if (syncResult) sideState.syncResult = syncResult;
    const effectiveSync = syncResult || sideState.syncResult;
    const hasArc = Boolean(arcName);
    if (browseBtn) browseBtn.disabled = !hasArc;
    if (fairBtn) fairBtn.disabled = !hasArc;
    if (webBtn) {
      const webUrl = sideState.webUrl || (gitUrl ? String(gitUrl).replace(/\.git$/, '') : '');
      webBtn.disabled = !webUrl;
      webBtn.dataset.url = webUrl || '';
    }

    if (!hasArc) {
      setSidePaneView('list');
      renderSideBySideArcRepoList();
      if (statMod) statMod.textContent = '0';
      if (statSync) statSync.textContent = '0';
      if (statNew) statNew.textContent = '0';
      if (selChangedBtn) selChangedBtn.classList.add('d-none');
      applyInlineSyncBadges({});
      return;
    }

    if (titleEl) titleEl.textContent = `📦 ${arcName}`;
    renderExplorerBreadcrumb(arcName, sideState.currentPath);

    const storeApi = root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function' ? root.Elab2ArcStore : null;
    const normArcKey = root.Elab2ArcStoreFactory && typeof root.Elab2ArcStoreFactory.normalizeArcKey === 'function'
      ? root.Elab2ArcStoreFactory.normalizeArcKey(gitUrl || sideState.gitUrl, arcName)
      : '';
    const storeCache = (storeApi && normArcKey) ? storeApi.getState().getArcSyncCache(normArcKey) : null;

    if (error) {
      if (badgeEl) {
        badgeEl.className = 'badge bg-danger-subtle text-danger border fw-normal flex-shrink-0';
        badgeEl.textContent = 'Check failed';
      }
      if (metaEl) metaEl.textContent = 'Could not analyze ARC.';
      bodyEl.innerHTML = `<div class="alert alert-danger py-2 px-3 small mb-0">${escapeHtml(error)}</div>`;
      return;
    }

    const inspected = await inspectClonedArcContents(arcName, normArcKey);
    const isCloned = Boolean(cloned || inspected.cloned || (storeCache && storeCache.headOid === 'EMPTY_REPO'));
    if (badgeEl) {
      if (storeCache && storeCache.status === 'checking') {
        badgeEl.className = 'badge bg-warning-subtle text-warning-emphasis border fw-normal flex-shrink-0';
        badgeEl.textContent = 'Checking…';
      } else if (isCloned) {
        badgeEl.className = 'badge bg-success-subtle text-success border fw-normal flex-shrink-0';
        badgeEl.textContent = inspected.commitSha ? `HEAD ${inspected.commitSha}` : (storeCache?.headOid === 'EMPTY_REPO' ? 'Empty ARC' : 'Cloned');
      } else {
        badgeEl.className = 'badge bg-secondary-subtle text-secondary border fw-normal flex-shrink-0';
        badgeEl.textContent = 'Not cloned';
      }
    }

    const selectedEntries = getSelectedElabEntries(storeApi);
    const fallbackRows = Array.isArray(effectiveSync?.rawRows)
      ? effectiveSync.rawRows
      : (Array.isArray(effectiveSync?.rows) ? effectiveSync.rows : []);
    const targetPath = (document.getElementById('targetPath')?.value || storeApi?.getState()?.arc?.targetPath || `${arcName}/assays`).trim();
    const targetSection = resolveTargetSectionForEntry('', targetPath);

    const selectedData = computeSelectedSideItems({
      selectedEntries,
      storeApi,
      normArcKey,
      fallbackRows,
      targetPath,
      inspected,
      isCloned
    });

    if (storeApi && root.Elab2ArcRedesign?.updateTableInArcStatuses) {
      root.Elab2ArcRedesign.updateTableInArcStatuses();
    } else if (!storeApi && selectedData.items.length > 0) {
      const statusMap = {};
      for (const it of selectedData.items) statusMap[it.key] = it.status;
      applyInlineSyncBadges(statusMap);
      if (root.Elab2ArcRedesign?.updateAlreadyConvertedUI) {
        root.Elab2ArcRedesign.updateAlreadyConvertedUI({ unchangedCount: selectedData.syncedCount, arcName });
      }
    }

    if (statMod) statMod.textContent = String(selectedData.modCount);
    if (statSync) statSync.textContent = String(selectedData.syncedCount);
    if (statNew) statNew.textContent = String(selectedData.newCount);

    if (selChangedBtn) {
      const showNarrowBtn = selectedData.needSyncCount > 0 && selectedData.syncedCount > 0;
      selChangedBtn.classList.toggle('d-none', !showNarrowBtn);
      selChangedBtn.textContent = `Keep ${selectedData.needSyncCount} modified & new`;
    }

    if (!isCloned && selectedData.items.length === 0) {
      const hasToken = hasConfiguredDatahubToken();
      const effectiveGitUrl = gitUrl || sideState.gitUrl || (findProjectByName(arcName)?.http_url_to_repo) || '';

      if (!effectiveGitUrl && hasToken && root._arcProjectsLoadingPromise) {
        if (metaEl) metaEl.textContent = 'Resolving ARC repository from DataHUB…';
        bodyEl.innerHTML = `<div class="border rounded p-3 bg-light small">
          <div class="d-flex align-items-center gap-2 mb-1">
            <span class="spinner-border spinner-border-sm text-primary" role="status" aria-hidden="true"></span>
            <span class="fw-semibold">Resolving ARC: <code>${escapeHtml(arcName)}</code></span>
          </div>
          <p class="text-muted mb-0">Loading your DataHUB repository list so we can clone and open <code>${escapeHtml(arcName)}</code> automatically…</p>
        </div>`;
        return;
      }

      if (!hasToken && !effectiveGitUrl) {
        if (metaEl) metaEl.textContent = 'DataHUB token needed to clone ARC.';
        bodyEl.innerHTML = `<div class="border rounded p-3 bg-light small">
          <div class="fw-semibold mb-1">ARC selected: <code>${escapeHtml(arcName)}</code></div>
          <p class="text-muted mb-2">Add your DataHUB token in the <strong>Tokens</strong> tab so Elab2ARC can resolve and clone <code>${escapeHtml(arcName)}</code> into browser memory.</p>
          <div class="d-flex flex-wrap gap-2">
            <button type="button" class="btn btn-sm btn-primary" onclick="navigateToTab('tokenTab')">🔑 Open Tokens Tab</button>
            <button type="button" class="btn btn-sm btn-outline-secondary" onclick="window.exitSideBySideArcExplorer && window.exitSideBySideArcExplorer()">← Choose Another ARC</button>
          </div>
        </div>`;
        return;
      }

      if (metaEl) metaEl.textContent = effectiveGitUrl ? 'Ready to clone & explore ARC.' : 'ARC selected via URL — click Check to resolve & clone.';
      bodyEl.innerHTML = `<div class="border rounded p-3 bg-light small">
        <div class="fw-semibold mb-1">ARC selected: <code>${escapeHtml(arcName)}</code></div>
        <p class="text-muted mb-2">Click <strong>🔄 Clone &amp; Explore ARC Now</strong> to clone this ARC into browser memory, browse its folders like a file explorer, and compare against your selected eLabFTW entries.</p>
        <button type="button" class="btn btn-sm elab-check-changes-cta" id="arcSideCloneNowBtn" data-arc-name="${escapeHtml(arcName)}">
          🔄 Clone &amp; Explore ARC Now
        </button>
      </div>`;
      const cloneNowBtn = bodyEl.querySelector('#arcSideCloneNowBtn');
      if (cloneNowBtn) {
        cloneNowBtn.addEventListener('click', () => {
          if (typeof root.checkArcForChanges === 'function') {
            root.checkArcForChanges({ inlineWorkbench: true, force: true, arcName });
          }
        });
      }
      return;
    }

    if (metaEl) {
      const selSuffix = selectedEntries.length > 0
        ? ` · showing ${selectedEntries.length} selected`
        : ' · select eLabFTW entries to compare';
      metaEl.textContent = inspected.commitSha
        ? `HEAD ${inspected.commitSha}${inspected.commitDate ? ` (${inspected.commitDate})` : ''}${selSuffix}`
        : `${inspected.assays.length} assay(s), ${inspected.studies.length} study(ies)${selSuffix}`;
    }

    const syncMetaByRel = {};
    for (const item of [...inspected.assays, ...inspected.studies]) syncMetaByRel[item.relPath] = item;

    const fsImpl = resolveArcReadFs(arcName, normArcKey);
    const curRel = sanitizeExplorerPath(sideState.currentPath);
    const dirPath = curRel ? `./${arcName}/${curRel}` : `./${arcName}`;
    let entries = [];
    if (fsImpl && fsImpl.existsSync(dirPath)) {
      try {
        entries = (fsImpl.readdirSync(dirPath) || [])
          .filter(n => n && n !== '.git')
          .map(name => {
            const full = `${dirPath}/${name}`;
            const rel = curRel ? `${curRel}/${name}` : name;
            let isDir = false, size = 0, childCount = 0;
            try {
              const st = fsImpl.statSync(full);
              isDir = Boolean(st?.isDirectory?.());
              size = Number(st?.size || 0);
              if (isDir) childCount = (fsImpl.readdirSync(full) || []).filter(c => c && !c.startsWith('.')).length;
            } catch (_) {}
            return { name, rel, isDir, size, childCount };
          })
          .sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
      } catch (_) {}
    }

    if (!curRel) {
      bodyEl.innerHTML = renderRootExplorerHtml({
        entries,
        selectedData,
        selectedTotal: selectedEntries.length,
        targetSection,
        inspected,
        fsImpl,
        arcName
      });
    } else {
      bodyEl.innerHTML = renderDrilldownExplorerHtml({
        curRel,
        entries,
        selectedData,
        syncMetaByRel,
        fsImpl,
        arcName
      });
    }
  }

  async function hydratePendingSideBySideArc() {
    const urlNav = parseUrlNavState(root.location.href);
    const pendingArc = sideState.arcName || (urlNav.tabId === 'sideBySideTab' ? urlNav.arc : '');
    if (!pendingArc) return;

    const matched = findProjectByName(pendingArc);
    if (matched?.http_url_to_repo) {
      const hadGitUrl = Boolean(sideState.gitUrl);
      commitUnifiedArcSelection({
        arcName: matched.name || pendingArc,
        gitUrl: matched.http_url_to_repo,
        webUrl: matched.web_url || matched.http_url_to_repo.replace(/\.git$/, ''),
        source: 'hydrate'
      });
      if (sideState.view === 'explorer') {
        await renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl, syncResult: sideState.syncResult });
        const inspected = await inspectClonedArcContents(sideState.arcName);
        if (!hadGitUrl && !inspected.cloned && !root._syncCheckRunning && hasConfiguredDatahubToken() && typeof root.checkArcForChanges === 'function') {
          root.checkArcForChanges({ inlineWorkbench: true, arcName: sideState.arcName });
        }
      }
    } else if (sideState.view === 'explorer' && !sideState.gitUrl) {
      await renderSideBySideArcPane({ arcName: pendingArc, gitUrl: '', syncResult: sideState.syncResult });
    }
  }

  function syncSideBySideArcPaneForSelection(arcName, gitUrl) {
    renderSideBySideArcRepoList();
    if (sideState.view === 'explorer' && arcName && sideState.arcName === arcName) {
      renderSideBySideArcPane({ arcName, gitUrl, syncResult: sideState.syncResult });
    }
  }

  function syncSideBySideArcSelector() {
    if (Array.isArray(root.userProjects) && root.userProjects.length) {
      saveProjectsToUrlCache(root.userProjects);
    }
    renderSideBySideArcRepoList();
    hydratePendingSideBySideArc();
  }

  // ---- Event Wiring & Bootstrap ----

  function bindWorkbenchEvents() {
    const colMenu = document.getElementById('elabColumnPickerMenu');
    if (colMenu && !colMenu.dataset.bound) {
      colMenu.dataset.bound = '1';
      colMenu.addEventListener('change', (e) => {
        const cb = e.target.closest('.elab-col-toggle');
        if (cb?.dataset.colKey) setElabColumnVisible(cb.dataset.colKey, cb.checked);
      });
    }

    const colChips = document.getElementById('elabColumnChips');
    if (colChips && !colChips.dataset.bound) {
      colChips.dataset.bound = '1';
      colChips.addEventListener('click', (e) => {
        const chip = e.target.closest('.elab-col-chip');
        if (chip?.dataset.colKey) setElabColumnVisible(chip.dataset.colKey, !chip.classList.contains('active'));
      });
    }

    const repoSearch = document.getElementById('arcSideRepoSearch');
    if (repoSearch && !repoSearch.dataset.bound) {
      repoSearch.dataset.bound = '1';
      repoSearch.addEventListener('input', () => renderSideBySideArcRepoList());
    }

    const repoTbody = document.getElementById('arcSideRepoTableBody');
    if (repoTbody && !repoTbody.dataset.bound) {
      repoTbody.dataset.bound = '1';
      repoTbody.addEventListener('click', (e) => {
        const row = e.target.closest('tr.arc-side-repo-row');
        if (row?.dataset.arcName) {
          openSideBySideArc(row.dataset.arcName, row.dataset.arcUrl || '', row.dataset.arcWeb || '', { path: '', autoClone: true });
        }
      });
    }

    const bcEl = document.getElementById('arcExplorerBreadcrumb');
    if (bcEl && !bcEl.dataset.bound) {
      bcEl.dataset.bound = '1';
      bcEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.arc-explorer-crumb');
        if (btn && !btn.classList.contains('is-current')) navigateArcExplorerPath(btn.dataset.crumbPath || '');
      });
    }

    const sideBody = document.getElementById('arcSidePaneBody');
    if (sideBody && !sideBody.dataset.bound) {
      sideBody.dataset.bound = '1';
      sideBody.addEventListener('click', (e) => {
        const hlBtn = e.target.closest('[data-highlight-id]');
        if (hlBtn) {
          e.stopPropagation();
          highlightElabRowByKey(hlBtn.dataset.highlightType, hlBtn.dataset.highlightId);
          return;
        }
        const toggleBtn = e.target.closest('[data-toggle-section]');
        if (toggleBtn) {
          e.stopPropagation();
          const sec = toggleBtn.dataset.toggleSection;
          if (sec) {
            sideState.expandedSections[sec] = sideState.expandedSections[sec] === false;
            renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl, syncResult: sideState.syncResult });
          }
          return;
        }
        const browseSecBtn = e.target.closest('[data-browse-section]');
        if (browseSecBtn) {
          e.stopPropagation();
          const sec = browseSecBtn.dataset.browseSection;
          if (sec) navigateArcExplorerPath(sec);
          return;
        }
        const secTitle = e.target.closest('.arc-explorer-section-title[data-explorer-path]');
        if (secTitle) {
          navigateArcExplorerPath(secTitle.dataset.explorerPath || '');
          return;
        }
        const expRow = e.target.closest('.arc-explorer-row');
        if (expRow) {
          const kind = expRow.dataset.explorerKind;
          const rel = expRow.dataset.explorerPath || '';
          if (kind === 'dir') navigateArcExplorerPath(rel);
          else if (kind === 'file') previewArcExplorerFile(sideState.arcName, rel);
          else if (expRow.dataset.elabId) highlightElabRowByKey(expRow.dataset.elabType, expRow.dataset.elabId);
          return;
        }
        const card = e.target.closest('.arc-side-card[data-elab-id]');
        if (card?.dataset.elabId) highlightElabRowByKey(card.dataset.elabType, card.dataset.elabId);
      });
    }

    const elabTbody = document.getElementById('elabTable');
    if (elabTbody && !elabTbody.dataset.inlinePillBound) {
      elabTbody.dataset.inlinePillBound = '1';
      elabTbody.addEventListener('change', () => {
        syncElabInlineSelectionStyles();
        if (sideState.view === 'explorer' && sideState.arcName) {
          renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl, syncResult: sideState.syncResult });
        }
      });
      root.addEventListener('elab2arc:elab-table-rendered', () => syncElabInlineSelectionStyles());
    }

    if (!root.__elab2arcPopstateBound) {
      root.__elab2arcPopstateBound = true;
      root.addEventListener('popstate', () => {
        const nav = parseUrlNavState(root.location.href);
        navigateToTab(nav.tabId, { arc: nav.arc, path: nav.path, fromPopState: true, autoClone: false });
      });
    }

    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.subscribe === 'function' && !root.__elab2arcSideStoreSub) {
      root.__elab2arcSideStoreSub = true;
      let prevSig = '';
      let prevSelSig = '';
      let prevCacheRef = null;
      root.Elab2ArcStore.subscribe((st) => {
        const curCacheRef = st.arc.key ? (st.syncCacheByArc[st.arc.key] || null) : null;
        const expSig = Array.isArray(st.selection?.experiments) ? st.selection.experiments.join(',') : '';
        const resSig = Array.isArray(st.selection?.resources) ? st.selection.resources.join(',') : '';
        const selSig = `${expSig}|${resSig}`;
        if (selSig !== prevSelSig) {
          prevSelSig = selSig;
          syncElabInlineSelectionStyles();
        }
        const sig = `${st.arc.key}|${st.arc.targetPath || ''}|${selSig}|${st.provider}|${st.getActiveModel()}|${st.isLlmActive ? st.isLlmActive() : st.llmEnabled}|${st.modelChangedAt || ''}|${st.editedBodiesVersion || 0}|${curCacheRef?.status || ''}`;
        if (sig === prevSig && curCacheRef === prevCacheRef) return;
        prevSig = sig;
        prevCacheRef = curCacheRef;
        const sideKey = root.Elab2ArcStoreFactory?.normalizeArcKey
          ? root.Elab2ArcStoreFactory.normalizeArcKey(sideState.gitUrl, sideState.arcName)
          : '';
        if (sideState.view === 'explorer' && sideKey && st.arc.key && sideKey === st.arc.key) {
          renderSideBySideArcPane({ arcName: sideState.arcName, gitUrl: sideState.gitUrl || st.arc.gitUrl });
        }
      });
    }

    if (root.Elab2ArcState?.defaultState && !root.Elab2ArcState.defaultState.__viewArcResetWrapped) {
      const st = root.Elab2ArcState.defaultState;
      const origSet = st.setArcTarget.bind(st);
      st.setArcTarget = function (payload) {
        const gitUrl = payload?.gitUrl || '';
        const arcInfo = payload?.arcInfo || '';
        const isCleared = !gitUrl && (!arcInfo || /please select/i.test(arcInfo));
        const nextKey = isCleared ? '' : (gitUrl || String(arcInfo).split('/')[0]);
        if (typeof root.notifyArcSelectionChanged === 'function') root.notifyArcSelectionChanged(nextKey);
        const res = origSet(payload);
        const arcName = isCleared ? '' : String(arcInfo || '').split('/').filter(Boolean)[0];
        syncSideBySideArcPaneForSelection(arcName, gitUrl);
        return res;
      };
      st.__viewArcResetWrapped = true;
    }
  }

  function bootWorkbench() {
    bindWorkbenchEvents();
    applyElabColumnPrefs();
    syncElabInlineSelectionStyles();
    renderSideBySideArcRepoList();
    if (typeof root.syncAdvancedReadmeUI === 'function') root.syncAdvancedReadmeUI();
    const savedProvider = (typeof localStorage !== 'undefined' && localStorage.getItem('llmApiProvider')) || 'dataplan';
    if (typeof root.updateProviderVisibility === 'function') root.updateProviderVisibility(savedProvider);
    const initialNav = parseUrlNavState(root.location.href);
    if (initialNav.tabId === 'sideBySideTab') {
      if (typeof root.showTab === 'function') root.showTab('sideBySideTab');
      applySideBySideUrlState(initialNav, { fromPopState: true, autoClone: true });
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootWorkbench);
    else bootWorkbench();
  }

  // Expose unified public API
  Object.assign(root, {
    applyElabColumnPrefs,
    setElabColumnVisible,
    syncElabInlineSelectionStyles,
    applyInlineSyncBadges,
    highlightElabRowByKey,
    setArcSidePaneLoading,
    parseUrlNavState,
    syncUrlNavState,
    navigateToTab,
    mountWorkbenchForTab,
    findProjectByName,
    commitUnifiedArcSelection,
    clearUnifiedArcSelection,
    resolveActiveArcTarget,
    renderSideBySideArcRepoList,
    previewArcExplorerFile,
    navigateArcExplorerPath,
    navigateArcExplorerUp,
    exitSideBySideArcExplorer,
    openSideBySideArc,
    applySideBySideUrlState,
    renderSideBySideArcPane,
    hydratePendingSideBySideArc,
    syncSideBySideArcPaneForSelection,
    syncSideBySideArcSelector
  });
})(typeof window !== 'undefined' ? window : globalThis);
