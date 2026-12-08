// Modernized ARC File Explorer (MEMfsGUI) — Agentic-connected, clean & XSS-safe
let currentPath = '.';
let contextMenu = null;
let explorerViewMode = 'list'; // 'list' | 'grid'
let explorerFilterQuery = '';
let explorerShowHidden = false;
let explorerActiveImageBlobUrl = null;
let explorerLastParsedAgenticJson = null;

function escapeExplorerHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeExplorerPath(rawPath) {
    if (!rawPath || rawPath === '.' || rawPath === './' || rawPath === '/') return '.';
    let clean = String(rawPath).replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '').replace(/\/+$/, '');
    return clean || '.';
}

function safeReaddir(dirPath) {
    try {
        if (typeof fs === 'undefined' || !fs || typeof fs.readdirSync !== 'function') return [];
        const target = dirPath || '.';
        if (!fs.existsSync(target)) return [];
        return fs.readdirSync(target).filter(e => e !== '.' && e !== '..');
    } catch (_) {
        return [];
    }
}

function safeStat(filePath) {
    try {
        if (typeof fs === 'undefined' || !fs || typeof fs.statSync !== 'function') return null;
        if (!fs.existsSync(filePath)) return null;
        return fs.statSync(filePath);
    } catch (_) {
        return null;
    }
}

function formatExplorerSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function revokeExplorerImageBlobUrl() {
    if (explorerActiveImageBlobUrl) {
        try { URL.revokeObjectURL(explorerActiveImageBlobUrl); } catch (_) {}
        explorerActiveImageBlobUrl = null;
    }
}

function detectExplorerActiveArcName(pathHint = currentPath) {
    const norm = normalizeExplorerPath(pathHint);
    if (norm !== '.') {
        const first = norm.split('/')[0];
        if (first && safeStat(first)?.isDirectory()) return first;
    }
    const roots = safeReaddir('.').filter(name => !name.startsWith('.') && safeStat(name)?.isDirectory());
    return roots[0] || '';
}

function getExplorerEntryRole(fullPath, entryName, isDir) {
    const lower = String(entryName || '').toLowerCase();
    const norm = normalizeExplorerPath(fullPath).toLowerCase();
    if (isDir) {
        if (lower === 'assays') return { label: 'ARC Assays', cls: 'role-isa' };
        if (lower === 'studies') return { label: 'ARC Studies', cls: 'role-isa' };
        if (lower === 'workflows' || lower === 'runs') return { label: 'CWL / Runs', cls: 'role-provenance' };
        if (lower === 'protocols') return { label: 'Protocols', cls: 'role-agent' };
        if (lower === 'dataset') return { label: 'Dataset', cls: 'role-folder' };
        const parts = norm.split('/');
        if (parts.length === 1) return { label: 'ARC Root', cls: 'role-isa' };
        if (parts.length === 3 && parts[1] === 'assays') return { label: 'Assay', cls: 'role-isa' };
        if (parts.length === 3 && parts[1] === 'studies') return { label: 'Study', cls: 'role-isa' };
        return { label: 'Folder', cls: 'role-folder' };
    }
    if (lower === 'isa.assay.xlsx' || lower.includes('isa.assay.backup')) return { label: 'ISA Assay', cls: 'role-isa' };
    if (lower === 'isa.study.xlsx' || lower.includes('isa.study.backup')) return { label: 'ISA Study', cls: 'role-isa' };
    if (lower === 'isa.investigation.xlsx' || lower.includes('isa.investigation.backup')) return { label: 'Investigation', cls: 'role-isa' };
    if (lower === 'conversion_metadata.json' || lower === 'sync.json' || lower === 'latest.json') return { label: 'Sync Provenance', cls: 'role-provenance' };
    if (lower.includes('dmp') && lower.endsWith('.json')) return { label: 'DMP', cls: 'role-dmp' };
    if (lower.endsWith('.json') && (norm.includes('/protocols/') || lower.includes('extraction') || lower.includes('isa_draft') || lower.includes('llm'))) {
        return { label: 'Agentic JSON', cls: 'role-agent' };
    }
    if (lower === 'readme.md') return { label: 'README', cls: 'role-doc' };
    if (lower.endsWith('.md') && norm.includes('/protocols/')) return { label: 'Protocol Doc', cls: 'role-doc' };
    return null;
}

function getFolderLinkedElabId(folderPath) {
    const candidates = [
        `${folderPath}/conversion_metadata.json`,
        `${folderPath}/sync.json`,
        `${folderPath}/elab2arc-metadata/latest.json`,
        `${folderPath}/elab2arc-metadata/sync.json`,
        `${folderPath}/protocols/conversion_metadata.json`,
        `${folderPath}/protocols/latest.json`
    ];
    for (const c of candidates) {
        try {
            if (fs && fs.existsSync(c)) {
                const parsed = JSON.parse(fs.readFileSync(c, 'utf8'));
                const id = parsed?.source_id || parsed?.elab_id || parsed?.elabId || parsed?.entry_id || parsed?.entryId
                    || parsed?.experiment_id || parsed?.source?.id || parsed?.metadata?.elabid
                    || (Array.isArray(parsed?.entries) && parsed.entries[0]?.id);
                if (id) return String(id);
            }
        } catch (_) {}
    }
    return '';
}

function scanActiveArcIntelligence() {
    const arcName = detectExplorerActiveArcName(currentPath);
    const arcBadge = document.getElementById('explorerArcBadge');
    const targetPill = document.getElementById('explorerTargetPill');
    const intelStrip = document.getElementById('explorerIntelStrip');
    const footerStatus = document.getElementById('explorerFooterStatus');
    const selectBtn = document.getElementById('select-button');

    const validation = validateARCPathForDisplay(currentPath);

    if (arcBadge) {
        if (arcName) {
            arcBadge.textContent = arcName;
            arcBadge.classList.remove('d-none');
        } else {
            arcBadge.classList.add('d-none');
        }
    }

    if (targetPill) {
        if (arcName) {
            const labelMap = {
                new_assay: '🔬 New Assay Target',
                new_assay_in_assays: '🔬 New Assay Target',
                new_study: '📊 New Study Target',
                existing_assay: '🔬+ Existing Assay',
                existing_study: '📊+ Existing Study'
            };
            targetPill.textContent = validation.isValid ? (labelMap[validation.type] || 'Valid ARC Target') : 'Browse Only';
            targetPill.className = `badge explorer-target-pill ${validation.isValid ? 'is-valid' : 'is-warn'}`;
            targetPill.title = validation.message || '';
        } else {
            targetPill.className = 'badge explorer-target-pill d-none';
        }
    }

    if (footerStatus) {
        if (!arcName) {
            footerStatus.innerHTML = '<span class="text-muted small">No cloned ARC in workspace yet — clone an ARC from <strong>ARCs</strong> or <strong>Side-by-Side</strong>.</span>';
        } else if (validation.isValid) {
            footerStatus.innerHTML = `<span class="badge bg-success-subtle text-success border border-success-subtle">Valid Target</span> <span class="text-truncate small"><strong>${escapeExplorerHtml(normalizeExplorerPath(currentPath))}</strong> &mdash; ${escapeExplorerHtml(validation.message)}</span>`;
        } else {
            footerStatus.innerHTML = `<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">Inspect Mode</span> <span class="text-muted small text-truncate">${escapeExplorerHtml(validation.message)}</span>`;
        }
    }

    if (selectBtn) {
        selectBtn.disabled = !arcName;
    }

    if (!intelStrip) return;
    if (!arcName) {
        intelStrip.classList.add('d-none');
        intelStrip.innerHTML = '';
        return;
    }

    // Fast bounded scan of ARC structure for agentic/ISA/DMP pills
    let assayCount = 0;
    let studyCount = 0;
    let isaWorkbooks = 0;
    let agenticJsons = 0;
    let hasDmp = false;
    const linkedElabIds = new Set();

    const walk = (dir, depth) => {
        if (depth > 4) return;
        const items = safeReaddir(dir);
        for (const name of items) {
            if (name === '.git' || name === 'node_modules') continue;
            const full = `${dir}/${name}`;
            const st = safeStat(full);
            if (!st) continue;
            const lower = name.toLowerCase();
            if (st.isDirectory()) {
                if (depth === 1 && dir.endsWith('/assays')) assayCount++;
                if (depth === 1 && dir.endsWith('/studies')) studyCount++;
                walk(full, depth + 1);
            } else {
                if (/^isa\.(assay|study|investigation)\.xlsx$/i.test(lower)) isaWorkbooks++;
                if (lower.includes('dmp') && lower.endsWith('.json')) hasDmp = true;
                if (lower.endsWith('.json')) {
                    if (full.toLowerCase().includes('/protocols/') || lower.includes('extraction') || lower.includes('isa_draft')) {
                        agenticJsons++;
                    }
                    if (lower === 'conversion_metadata.json' || lower === 'sync.json' || lower === 'latest.json') {
                        try {
                            const data = JSON.parse(fs.readFileSync(full, 'utf8'));
                            const id = data?.source_id || data?.elab_id || data?.elabId || data?.entry_id || data?.entryId
                                || data?.experiment_id || data?.source?.id || data?.metadata?.elabid;
                            if (id) linkedElabIds.add(String(id));
                            if (Array.isArray(data?.entries)) {
                                data.entries.forEach(en => { if (en?.id) linkedElabIds.add(String(en.id)); });
                            }
                            if (data?.mappings && typeof data.mappings === 'object') {
                                Object.keys(data.mappings).forEach(k => linkedElabIds.add(String(k)));
                            }
                        } catch (_) {}
                    }
                }
            }
        }
    };
    walk(arcName, 0);

    const pills = [
        `<span class="explorer-intel-pill pill-success">🧪 ${assayCount} Assay${assayCount === 1 ? '' : 's'}</span>`,
        `<span class="explorer-intel-pill pill-info">📊 ${studyCount} Stud${studyCount === 1 ? 'y' : 'ies'}</span>`,
        `<span class="explorer-intel-pill">📑 ${isaWorkbooks} ISA Workbook${isaWorkbooks === 1 ? '' : 's'}</span>`
    ];
    if (agenticJsons > 0) {
        pills.push(`<span class="explorer-intel-pill pill-accent">🤖 ${agenticJsons} Agentic Protocol JSON${agenticJsons === 1 ? '' : 's'}</span>`);
    }
    if (linkedElabIds.size > 0) {
        pills.push(`<span class="explorer-intel-pill pill-info">🔗 ${linkedElabIds.size} Linked eLabFTW Entr${linkedElabIds.size === 1 ? 'y' : 'ies'}</span>`);
    }
    if (hasDmp) {
        pills.push(`<span class="explorer-intel-pill pill-success">📋 DMP Detected</span>`);
    }

    intelStrip.innerHTML = pills.join('');
    intelStrip.classList.remove('d-none');
}

// Agentic Bridge Actions from File Explorer Header
window.openExplorerArcInSideBySide = function () {
    const arcName = detectExplorerActiveArcName(currentPath);
    const norm = normalizeExplorerPath(currentPath);
    let relPath = '';
    if (arcName && norm.startsWith(`${arcName}/`)) {
        relPath = norm.slice(arcName.length + 1);
    }
    const modalEl = document.getElementById('folderModal');
    const modalInst = modalEl && window.bootstrap?.Modal ? bootstrap.Modal.getInstance(modalEl) : null;
    if (modalInst) modalInst.hide();

    if (typeof window.navigateToTab === 'function') {
        window.navigateToTab('sideBySideTab', { arc: arcName || '', path: relPath || '' });
    }
    if (arcName && typeof window.openSideBySideArc === 'function') {
        window.openSideBySideArc(arcName, '', '', { path: relPath, autoClone: false });
    }
};

window.triggerExplorerCheckChanges = function () {
    const modalEl = document.getElementById('folderModal');
    const modalInst = modalEl && window.bootstrap?.Modal ? bootstrap.Modal.getInstance(modalEl) : null;
    if (modalInst) modalInst.hide();
    if (typeof window.checkArcForChanges === 'function') {
        window.checkArcForChanges({ inlineWorkbench: true });
    }
};

window.triggerExplorerFairAudit = function () {
    const modalEl = document.getElementById('folderModal');
    const modalInst = modalEl && window.bootstrap?.Modal ? bootstrap.Modal.getInstance(modalEl) : null;
    if (modalInst) modalInst.hide();
    if (typeof window.openDmpAuditModal === 'function') {
        window.openDmpAuditModal({ autoRun: true });
    }
};

function sortExplorerEntries(entries, basePath) {
    const priorityFolders = { assays: 1, studies: 2, workflows: 3, runs: 4, protocols: 5, dataset: 6 };
    return entries
        .filter(name => explorerShowHidden || !name.startsWith('.'))
        .map(name => {
            const fullPath = basePath === '.' ? name : `${basePath}/${name}`;
            const stat = safeStat(fullPath);
            return { name, fullPath, stat, isDir: Boolean(stat && stat.isDirectory()) };
        })
        .filter(item => item.stat !== null)
        .sort((a, b) => {
            if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
            const pa = priorityFolders[a.name.toLowerCase()] || 99;
            const pb = priorityFolders[b.name.toLowerCase()] || 99;
            if (pa !== pb) return pa - pb;
            return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        });
}

function buildTree(parentElement, path) {
    if (!parentElement) return;
    const normBase = normalizeExplorerPath(path);
    const items = sortExplorerEntries(safeReaddir(normBase), normBase);
    const activeNorm = normalizeExplorerPath(currentPath);

    items.forEach(item => {
        if (!item.isDir && normBase === '.') return; // Keep root tree clean with ARC folders
        const node = document.createElement('div');
        node.className = `tree-node ${item.isDir ? 'folder' : 'file'}`;
        node.dataset.path = item.fullPath;

        const row = document.createElement('div');
        row.className = 'tree-row node-content';
        if (normalizeExplorerPath(item.fullPath) === activeNorm) {
            row.classList.add('is-active');
        }

        const chevron = document.createElement('span');
        chevron.className = 'tree-chevron';
        chevron.textContent = item.isDir ? '▸' : '';

        const icon = document.createElement('span');
        icon.className = 'tree-icon';
        if (item.isDir) {
            const low = item.name.toLowerCase();
            icon.textContent = low === 'assays' ? '🧪' : low === 'studies' ? '📊' : low === 'protocols' ? '📋' : '📁';
        } else {
            const ext = item.name.includes('.') ? item.name.split('.').pop().toLowerCase() : '';
            icon.textContent = getFileIcon(ext);
        }

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = item.name;
        label.title = item.fullPath;

        row.appendChild(chevron);
        row.appendChild(icon);
        row.appendChild(label);

        if (item.isDir) {
            const parts = normalizeExplorerPath(item.fullPath).split('/');
            if (parts.length === 3 && (parts[1] === 'assays' || parts[1] === 'studies')) {
                const elabId = getFolderLinkedElabId(item.fullPath);
                if (elabId) {
                    const pill = document.createElement('span');
                    pill.className = 'tree-mini-pill pill-elab';
                    pill.textContent = `#${elabId}`;
                    pill.title = `Linked to eLabFTW entry #${elabId}`;
                    row.appendChild(pill);
                }
            }
        }

        const childrenContainer = document.createElement('div');
        childrenContainer.className = 'children';
        childrenContainer.style.display = 'none';

        if (item.isDir) {
            row.addEventListener('click', (e) => {
                e.stopPropagation();
                const isClosed = childrenContainer.style.display === 'none';
                if (isClosed) {
                    if (childrenContainer.children.length === 0) {
                        buildTree(childrenContainer, item.fullPath);
                    }
                    childrenContainer.style.display = 'block';
                    chevron.textContent = '▾';
                } else if (normalizeExplorerPath(currentPath) === normalizeExplorerPath(item.fullPath)) {
                    childrenContainer.style.display = 'none';
                    chevron.textContent = '▸';
                }
                selectPath(item.fullPath);
            });
        } else {
            row.addEventListener('click', (e) => {
                e.stopPropagation();
                const parentDir = memfsPathDirname(item.fullPath);
                if (normalizeExplorerPath(parentDir) !== normalizeExplorerPath(currentPath)) {
                    selectPath(parentDir);
                }
                showFilePreview(item.fullPath);
            });
        }

        node.appendChild(row);
        node.appendChild(childrenContainer);
        parentElement.appendChild(node);
    });
}

function updateActiveTreeHighlight() {
    const activeNorm = normalizeExplorerPath(currentPath);
    document.querySelectorAll('#fileTree .tree-row.is-active').forEach(el => el.classList.remove('is-active'));
    document.querySelectorAll('#fileTree .tree-node').forEach(node => {
        if (normalizeExplorerPath(node.dataset.path) === activeNorm) {
            const row = node.querySelector(':scope > .tree-row');
            if (row) row.classList.add('is-active');
        }
    });
}

function refreshTree(targetPath = '.') {
    const treeDiv = document.getElementById('fileTree');
    if (!treeDiv) return;
    const normTarget = normalizeExplorerPath(targetPath);
    if (normTarget !== '.' && safeStat(normTarget)?.isDirectory()) {
        currentPath = normTarget;
    } else if (normTarget === '.') {
        currentPath = '.';
    }

    treeDiv.innerHTML = '';
    buildTree(treeDiv, '.');

    if (normTarget !== '.') {
        const segments = normTarget.split('/').filter(Boolean);
        let acc = '';
        segments.forEach(segment => {
            acc = acc ? `${acc}/${segment}` : segment;
            const node = Array.from(treeDiv.querySelectorAll('.tree-node.folder'))
                .find(n => normalizeExplorerPath(n.dataset.path) === acc);
            if (node) {
                const children = node.querySelector(':scope > .children');
                const chevron = node.querySelector(':scope > .tree-row > .tree-chevron');
                if (children) {
                    if (children.children.length === 0) buildTree(children, acc);
                    children.style.display = 'block';
                    if (chevron) chevron.textContent = '▾';
                }
            }
        });
    }

    updateActiveTreeHighlight();
    refreshMainArea();
}

function navigateBack() {
    const norm = normalizeExplorerPath(currentPath);
    if (norm === '.') return;
    const parentPath = memfsPathDirname(norm);
    if (parentPath && safeStat(parentPath)?.isDirectory()) {
        navigateTo(parentPath);
    } else {
        navigateTo('.');
    }
}

// Initialize Explorer
document.addEventListener('DOMContentLoaded', () => {
    refreshTree('.');
    setupEventListeners();
});

function setupEventListeners() {
    const selectBtn = document.getElementById('select-button');
    if (selectBtn) {
        selectBtn.addEventListener('click', () => {
            const input = document.getElementById('current-path');
            finalPath(input ? input.value : currentPath);
        });
    }
    const backBtn = document.getElementById('back-button');
    if (backBtn) backBtn.addEventListener('click', navigateBack);

    const newFolderBtn = document.getElementById('new-folder-button');
    if (newFolderBtn) newFolderBtn.addEventListener('click', createNewFolder);

    const refreshBtn = document.getElementById('explorer-refresh-btn');
    if (refreshBtn) refreshBtn.addEventListener('click', () => refreshTree(currentPath));

    const filterInput = document.getElementById('explorer-filter-input');
    if (filterInput) {
        filterInput.addEventListener('input', (e) => {
            explorerFilterQuery = String(e.target.value || '').trim().toLowerCase();
            refreshMainArea();
        });
    }

    const showHiddenToggle = document.getElementById('explorerShowHiddenToggle');
    if (showHiddenToggle) {
        showHiddenToggle.addEventListener('change', (e) => {
            explorerShowHidden = Boolean(e.target.checked);
            refreshTree(currentPath);
        });
    }

    const listBtn = document.getElementById('explorerViewListBtn');
    const gridBtn = document.getElementById('explorerViewGridBtn');
    const setViewMode = (mode) => {
        explorerViewMode = mode;
        const mainArea = document.getElementById('main-area');
        if (mainArea) {
            mainArea.classList.toggle('explorer-view-list', mode === 'list');
            mainArea.classList.toggle('explorer-view-grid', mode === 'grid');
        }
        if (listBtn) listBtn.classList.toggle('active', mode === 'list');
        if (gridBtn) gridBtn.classList.toggle('active', mode === 'grid');
        refreshMainArea();
    };
    if (listBtn) listBtn.addEventListener('click', () => setViewMode('list'));
    if (gridBtn) gridBtn.addEventListener('click', () => setViewMode('grid'));

    // Refresh explorer whenever #folderModal opens so ARC intel & breadcrumbs are always fresh
    const folderModalEl = document.getElementById('folderModal');
    if (folderModalEl) {
        folderModalEl.addEventListener('shown.bs.modal', () => {
            const norm = normalizeExplorerPath(currentPath);
            const fallback = (norm !== '.' && safeStat(norm)?.isDirectory()) ? norm : (detectExplorerActiveArcName('.') || '.');
            refreshTree(fallback);
        });
        folderModalEl.addEventListener('hidden.bs.modal', () => {
            revokeExplorerImageBlobUrl();
        });
    }

    // Preview panel events
    const closePreviewBtn = document.getElementById('close-preview');
    if (closePreviewBtn) closePreviewBtn.addEventListener('click', closePreview);
    const dlBtn = document.getElementById('download-file');
    if (dlBtn) dlBtn.addEventListener('click', downloadCurrentFile);
    const saveBtn = document.getElementById('save-file');
    if (saveBtn) saveBtn.addEventListener('click', saveCurrentFile);
    const fsPreviewBtn = document.getElementById('fullscreen-preview');
    if (fsPreviewBtn) fsPreviewBtn.addEventListener('click', showOffcanvasPreview);

    // Offcanvas events
    const offDl = document.getElementById('offcanvas-download');
    if (offDl) offDl.addEventListener('click', downloadCurrentFile);
    const offSave = document.getElementById('offcanvas-save');
    if (offSave) offSave.addEventListener('click', saveCurrentFile);
    const compactBtn = document.getElementById('compact-preview');
    if (compactBtn) compactBtn.addEventListener('click', showCompactPreview);

    // Close context menu on any click
    document.addEventListener('click', (e) => {
        if (contextMenu && !contextMenu.contains(e.target)) {
            contextMenu.remove();
            contextMenu = null;
        }
    });

    // Clean single-click interaction: click file -> immediate preview; click folder -> open folder
    const mainArea = document.getElementById('main-area');
    if (mainArea) {
        mainArea.addEventListener('click', (e) => {
            const item = e.target && e.target.closest ? e.target.closest('.folder-item, .file-item') : null;
            if (!item) return;
            mainArea.querySelectorAll('.is-selected').forEach(el => el.classList.remove('is-selected'));
            item.classList.add('is-selected');
            if (item.classList.contains('folder-item')) {
                navigateTo(item.dataset.path);
            } else if (item.classList.contains('file-item')) {
                showFilePreview(item.dataset.path);
            }
        });

        mainArea.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const folderItem = e.target.closest('.folder-item');
            const fileItem = e.target.closest('.file-item');
            if (folderItem) {
                showFolderContextMenu(e, folderItem.dataset.path);
            } else if (fileItem) {
                showFileContextMenu(e, fileItem.dataset.path);
            } else {
                showMainAreaContextMenu(e);
            }
        });
    }
}

function renderExplorerBreadcrumbs() {
    const crumbsEl = document.getElementById('explorer-breadcrumbs');
    const backBtn = document.getElementById('back-button');
    const norm = normalizeExplorerPath(currentPath);

    if (backBtn) backBtn.disabled = norm === '.';
    if (!crumbsEl) return;

    crumbsEl.innerHTML = '';
    const rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.className = `explorer-crumb${norm === '.' ? ' active' : ''}`;
    rootBtn.textContent = 'Workspace';
    rootBtn.addEventListener('click', () => navigateTo('.'));
    crumbsEl.appendChild(rootBtn);

    if (norm !== '.') {
        const parts = norm.split('/').filter(Boolean);
        let acc = '';
        parts.forEach((seg, idx) => {
            acc = acc ? `${acc}/${seg}` : seg;
            const sep = document.createElement('span');
            sep.className = 'explorer-crumb-sep';
            sep.textContent = '/';
            crumbsEl.appendChild(sep);

            const target = acc;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `explorer-crumb${idx === parts.length - 1 ? ' active' : ''}`;
            btn.textContent = seg;
            btn.title = target;
            btn.addEventListener('click', () => navigateTo(target));
            crumbsEl.appendChild(btn);
        });
    }
}

function refreshMainArea() {
    const mainArea = document.getElementById('main-area');
    if (!mainArea) return;
    mainArea.innerHTML = '';

    const normPath = normalizeExplorerPath(currentPath);
    const pathInput = document.getElementById('current-path');
    if (pathInput) pathInput.value = normPath;

    renderExplorerBreadcrumbs();
    scanActiveArcIntelligence();

    const allItems = sortExplorerEntries(safeReaddir(normPath), normPath);
    const filtered = explorerFilterQuery
        ? allItems.filter(it => it.name.toLowerCase().includes(explorerFilterQuery))
        : allItems;

    if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'explorer-empty-state';
        if (explorerFilterQuery) {
            empty.innerHTML = `
                <div class="explorer-empty-icon">🔍</div>
                <div class="fw-semibold text-dark mb-1">No matching files</div>
                <div class="small">No items match <code>${escapeExplorerHtml(explorerFilterQuery)}</code> in this folder.</div>
            `;
        } else if (normPath === '.') {
            empty.innerHTML = `
                <div class="explorer-empty-icon">📦</div>
                <div class="fw-semibold text-dark mb-1">No ARC cloned in browser workspace yet</div>
                <div class="small mb-3">Select or clone an ARC repository to inspect ISA workbooks, agentic extraction JSONs, and sync provenance here.</div>
                <div class="d-flex gap-2 flex-wrap justify-content-center">
                  <button type="button" class="btn btn-sm btn-primary" id="explorerEmptyOpenSbsBtn">⇄ Open Side-by-Side</button>
                  <button type="button" class="btn btn-sm btn-outline-secondary" id="explorerEmptyOpenArcsBtn">📦 Browse ARCs Tab</button>
                </div>
            `;
            const sbsBtn = empty.querySelector('#explorerEmptyOpenSbsBtn');
            const arcsBtn = empty.querySelector('#explorerEmptyOpenArcsBtn');
            if (sbsBtn) sbsBtn.addEventListener('click', () => window.openExplorerArcInSideBySide());
            if (arcsBtn) {
                arcsBtn.addEventListener('click', () => {
                    const m = bootstrap.Modal.getInstance(document.getElementById('folderModal'));
                    if (m) m.hide();
                    if (typeof window.navigateToTab === 'function') window.navigateToTab('arcTab');
                });
            }
        } else {
            empty.innerHTML = `
                <div class="explorer-empty-icon">📂</div>
                <div class="fw-semibold text-dark mb-1">Empty folder</div>
                <div class="small">Use <strong>+ Folder</strong> or right-click to create files or subfolders.</div>
            `;
        }
        mainArea.appendChild(empty);
        return;
    }

    if (explorerViewMode === 'list') {
        const header = document.createElement('div');
        header.className = 'explorer-list-header';
        header.innerHTML = '<span>Name</span><span>Type / Agentic Role</span><span class="text-end">Size</span>';
        mainArea.appendChild(header);
    }

    filtered.forEach(entry => {
        const item = document.createElement('div');
        item.className = entry.isDir ? 'folder-item' : 'file-item';
        item.dataset.path = entry.fullPath;
        if (currentPreviewFile && normalizeExplorerPath(currentPreviewFile) === normalizeExplorerPath(entry.fullPath)) {
            item.classList.add('is-selected');
        }

        const ext = entry.isDir ? '' : (entry.name.includes('.') ? entry.name.split('.').pop().toLowerCase() : '');
        if (!entry.isDir) item.dataset.extension = ext;

        const iconChar = entry.isDir
            ? (entry.name.toLowerCase() === 'assays' ? '🧪' : entry.name.toLowerCase() === 'studies' ? '📊' : entry.name.toLowerCase() === 'protocols' ? '📋' : '📁')
            : getFileIcon(ext);
        const role = getExplorerEntryRole(entry.fullPath, entry.name, entry.isDir);
        const elabId = entry.isDir ? getFolderLinkedElabId(entry.fullPath) : '';

        if (explorerViewMode === 'list') {
            const mainWrap = document.createElement('div');
            mainWrap.className = 'explorer-item-main';
            const iconEl = document.createElement('span');
            iconEl.className = 'explorer-item-icon';
            iconEl.textContent = iconChar;
            const nameEl = document.createElement('span');
            nameEl.className = 'explorer-item-name';
            nameEl.textContent = entry.name;
            nameEl.title = entry.fullPath;
            mainWrap.appendChild(iconEl);
            mainWrap.appendChild(nameEl);

            const badgeWrap = document.createElement('div');
            badgeWrap.className = 'd-flex align-items-center gap-1 justify-content-end';
            if (elabId) {
                const elabPill = document.createElement('span');
                elabPill.className = 'explorer-role-pill role-dmp';
                elabPill.textContent = `eLab #${elabId}`;
                badgeWrap.appendChild(elabPill);
            }
            if (role) {
                const rolePill = document.createElement('span');
                rolePill.className = `explorer-role-pill ${role.cls}`;
                rolePill.textContent = role.label;
                badgeWrap.appendChild(rolePill);
            }

            const sizeEl = document.createElement('span');
            sizeEl.className = 'explorer-item-size';
            if (entry.isDir) {
                const count = safeReaddir(entry.fullPath).filter(n => explorerShowHidden || !n.startsWith('.')).length;
                sizeEl.textContent = `${count} item${count === 1 ? '' : 's'}`;
            } else {
                sizeEl.textContent = formatExplorerSize(entry.stat.size);
            }

            item.appendChild(mainWrap);
            item.appendChild(badgeWrap);
            item.appendChild(sizeEl);
        } else {
            const iconEl = document.createElement('div');
            iconEl.className = 'explorer-item-icon';
            iconEl.textContent = iconChar;
            const nameEl = document.createElement('div');
            nameEl.className = 'explorer-item-name';
            nameEl.textContent = entry.name;
            nameEl.title = entry.fullPath;
            item.appendChild(iconEl);
            item.appendChild(nameEl);
            if (role) {
                const rolePill = document.createElement('span');
                rolePill.className = `explorer-role-pill ${role.cls}`;
                rolePill.textContent = role.label;
                item.appendChild(rolePill);
            }
        }

        mainArea.appendChild(item);
    });
}

function navigateTo(path) {
    currentPath = normalizeExplorerPath(path);
    explorerFilterQuery = '';
    const filterInput = document.getElementById('explorer-filter-input');
    if (filterInput) filterInput.value = '';
    refreshTree(currentPath);
}

// Revised Context Menu Function
function showContextMenu(e, targetPath) {
    if (contextMenu) contextMenu.remove();
    
    contextMenu = document.createElement('div');
    contextMenu.className = 'context-menu';
    contextMenu.style.left = `${e.pageX}px`;
    contextMenu.style.top = `${e.pageY}px`;
    
    const menuItems = [
        { 
            text: 'New Folder', 
            action: () => {
                const filename = prompt('Enter new folder name:');
                if (filename) {
                    const fullPath = `${targetPath}/${filename}`;
                    fs.mkdirSync(fullPath);
                    refreshTree(targetPath);
                    refreshMainArea();
                }
            }
        },
        { 
            text: 'Delete', 
            action: () => {
                if (confirm(`Delete ${targetPath.split('/').pop()}?`)) {
                    deletePath(targetPath);
                    // Navigate up if deleting current folder
                    if (currentPath.startsWith(targetPath)) {
                        navigateTo(memfsPathDirname(targetPath));
                    }
                    refreshMainArea();
                }
            }
        },
        { 
            text: 'Select', 
            action: () => {
                selectPath(targetPath);
                refreshMainArea();
            }
        }
    ];
    
    menuItems.forEach(item => {
        const div = document.createElement('div');
        div.className = 'context-menu-item';
        div.textContent = item.text;
        div.addEventListener('click', item.action);
        contextMenu.appendChild(div);
    });
    
    document.body.appendChild(contextMenu);
}

// Modified existing functions to maintain tree sync
function createFile(parentPath) {
    const filename = prompt('Enter new folder name:');
    if (filename) {
        try {
            const fullPath = parentPath === '.' ? filename : `${parentPath}/${filename}`;
            fs.mkdirSync(fullPath);
            refreshTree(fullPath);
            refreshMainArea();
        } catch (e) {
            console.error('Error: ' + e.message);
        }
    }
}

// Modified Delete Function
function deletePath(targetPath) {
    try {
        if (!fs.existsSync(targetPath)) {
            console.error(`Error: Path "${targetPath}" does not exist.`);
            return;
        }

        const stats = fs.statSync(targetPath);
        const deletedPaths = [];

        if (stats.isFile()) {
            fs.unlinkSync(targetPath);
            deletedPaths.push(targetPath);
        } else {
            const contents = fs.readdirSync(targetPath);
            contents.forEach(entry => {
                const entryPath = `${targetPath}/${entry}`;
                deletePath(entryPath);
            });
            fs.rmdirSync(targetPath);
            deletedPaths.push(targetPath);
        }

        // Attempt to stage deletions in git if inside a git repo
        stageFileDeletions(deletedPaths);

        refreshTree(memfsPathDirname(targetPath));
        refreshMainArea();
    } catch (error) {
        if (error.code === 'ENOENT') {
            console.error(`Deletion failed: ${error.message}`);
        }else{
            console.error(`Deletion failed: ${error.message}`);
        }


    }
}

// Helper function to stage file deletions in git
async function stageFileDeletions(deletedPaths) {
    try {
        // Find the git root by traversing up from deleted path
        let gitRoot = null;
        const firstPath = deletedPaths[0];

        // Try to find git root by checking parent directories
        let testPath = memfsPathDirname(firstPath);
        while (testPath && testPath !== '/' && testPath !== '.') {
            const gitDir = `${testPath}/.git`;
            if (fs.existsSync(gitDir)) {
                gitRoot = testPath.endsWith('/') ? testPath : testPath + '/';
                break;
            }
            testPath = memfsPathDirname(testPath);
        }

        if (!gitRoot) {
            console.log('[Git Delete] Not inside a git repository, skipping git staging');
            return;
        }

        // Stage each deletion
        for (const deletedPath of deletedPaths) {
            try {
                const relativePath = deletedPath.replace(gitRoot, '');
                if (relativePath && !relativePath.startsWith('.git/')) {
                    await git.remove({ fs, dir: gitRoot, filepath: relativePath });
                    console.log(`[Git Delete] Staged deletion: ${relativePath}`);
                }
            } catch (gitError) {
                // File might not be tracked in git, silently continue
                console.debug(`[Git Delete] Could not stage ${deletedPath}:`, gitError.message);
            }
        }

    } catch (error) {
        console.warn('[Git Delete] Error during git staging:', error);
    }
}

// Keep existing tree functions synchronized with breadcrumbs, highlight, and main area
function selectPath(targetPath) {
    currentPath = normalizeExplorerPath(targetPath);
    const input = document.getElementById('current-path');
    if (input) input.value = currentPath;
    updateActiveTreeHighlight();
    refreshMainArea();
}

async function finalPath(targetPath){
    // Validate and analyze the selected path
    const validationResult = validateARCPath(targetPath);

    if (validationResult.isValid) {
        // Update the arcInfo to indicate ARC cloning is in progress
        document.getElementById("arcInfo").innerHTML = `${targetPath} (preparing...)`;

        // Show user feedback about what will happen
        showPathSelectionFeedback(validationResult);

        // Clone the ARC if it hasn't been cloned already
        const cloneSuccess = await cloneARCIfNeeded(targetPath);

        if (cloneSuccess) {
            // Update arcInfo to show the selected path
            document.getElementById("arcInfo").innerHTML = targetPath;

            // Update the target path input field
            if (typeof setTargetPath === 'function') {
                setTargetPath(targetPath);
            } else {
                console.warn('setTargetPath function not available');
            }

            // Mark that ARC has been cloned via folder selector
            window.arcClonedViaFolderSelector = true;

            // Show success feedback
            showARCCloneSuccessNotification(targetPath);
        } else {
            // Revert arcInfo on failure
            document.getElementById("arcInfo").innerHTML = "Please select your ARC";
        }

        fileExplorer.hide();
    } else {
        // Show warning for invalid path
        alert(validationResult.message);
    }
}

/**
 * Clone the ARC repository if it hasn't been cloned already
 * @param {string} targetPath - The selected folder path
 * @returns {boolean} Success status
 */
async function cloneARCIfNeeded(targetPath) {
    try {
        // Get GitLab URL from the UI
        const gitlabURL = document.getElementById("gitlabInfo").innerHTML;

        if (!gitlabURL || gitlabURL.includes("Please select") || gitlabURL.includes("GitLab URL")) {
            alert("Error: No GitLab repository URL found. Please select an ARC repository first.");
            return false;
        }

        // Extract ARC name from the path or URL
        const pathParts = targetPath.split('/').filter(p => p);
        const arcName = pathParts.length > 0 ? pathParts[0] : gitlabURL.split("/").slice(-1)[0].replace(".git", "");

        // Check if ARC is already cloned
        if (fs && fs.existsSync(`./${arcName}`)) {
            console.log(`ARC ${arcName} already exists, skipping clone`);
            showARCExistsNotification(arcName);
            return true;
        }

        // Show loading notification
        showARCCloningNotification(arcName);

        // Delete any existing files first
        if (typeof deleteAll === 'function') {
            deleteAll();
        }

        // Clone the ARC
        if (typeof cloneARC === 'function') {
            await cloneARC(gitlabURL, arcName);
            console.log(`Successfully cloned ARC: ${arcName}`);

            // Refresh the file tree to show the cloned ARC
            if (typeof refreshTree === 'function') {
                refreshTree(`./${arcName}`);
            }

            return true;
        } else {
            throw new Error("cloneARC function not available");
        }
    } catch (error) {
        console.error("Failed to clone ARC:", error);
        alert(`Failed to clone ARC: ${error.message || error}`);
        return false;
    }
}

/**
 * Show notification that ARC is being cloned
 */
function showARCCloningNotification(arcName) {
    showNotification(`🔄 Cloning ARC repository: ${arcName}...`, 'info', 0); // Don't auto-hide
}

/**
 * Show notification that ARC already exists
 */
function showARCExistsNotification(arcName) {
    showNotification(`✅ ARC repository ${arcName} already exists`, 'success', 3000);
}

/**
 * Show notification that ARC has been successfully cloned and is ready
 */
function showARCCloneSuccessNotification(targetPath) {
    const pathParts = targetPath.split('/').filter(p => p);
    const arcName = pathParts.length > 0 ? pathParts[0] : 'ARC';
    showNotification(`✅ ARC repository ${arcName} cloned successfully! Ready for conversion.`, 'success', 5000);
}

/**
 * Generic notification function
 */
function showNotification(message, type = 'info', autoHideMs = 5000) {
    // Remove any existing notification
    const existingNotification = document.getElementById('arc-clone-notification');
    if (existingNotification) {
        existingNotification.remove();
    }

    const notification = document.createElement('div');
    notification.id = 'arc-clone-notification';

    const colors = {
        info: { bg: '#d1ecf1', border: '#bee5eb', text: '#0c5460' },
        success: { bg: '#d4edda', border: '#c3e6cb', text: '#155724' },
        error: { bg: '#f8d7da', border: '#f5c6cb', text: '#721c24' }
    };

    const color = colors[type] || colors.info;

    notification.style.cssText = `
        position: fixed;
        top: 80px;
        right: 20px;
        background: ${color.bg};
        border: 1px solid ${color.border};
        color: ${color.text};
        border-radius: 5px;
        padding: 15px 20px;
        max-width: 400px;
        z-index: 10000;
        font-size: 14px;
        font-weight: 500;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        animation: slideInFromRight 0.3s ease-out;
    `;

    notification.innerHTML = `
        <div style="display: flex; align-items: center; gap: 10px;">
            <div style="flex: 1;">${message}</div>
            <button onclick="this.parentElement.parentElement.remove()"
                    style="background: none; border: none; color: ${color.text};
                           font-size: 18px; cursor: pointer; padding: 0; opacity: 0.7;">×</button>
        </div>
    `;

    document.body.appendChild(notification);

    // Auto-hide after specified time
    if (autoHideMs > 0) {
        setTimeout(() => {
            if (notification && notification.parentNode) {
                notification.style.animation = 'slideOutToRight 0.3s ease-in';
                setTimeout(() => {
                    if (notification && notification.parentNode) {
                        notification.parentNode.removeChild(notification);
                    }
                }, 300);
            }
        }, autoHideMs);
    }

    // Add CSS animations if not already present
    if (!document.getElementById('notification-styles')) {
        const style = document.createElement('style');
        style.id = 'notification-styles';
        style.textContent = `
            @keyframes slideInFromRight {
                from { transform: translateX(100%); opacity: 0; }
                to { transform: translateX(0); opacity: 1; }
            }
            @keyframes slideOutToRight {
                from { transform: translateX(0); opacity: 1; }
                to { transform: translateX(100%); opacity: 0; }
            }
        `;
        document.head.appendChild(style);
    }
}

/**
 * Validates if the selected path is appropriate for ARC conversion
 * @param {string} path - The selected folder path
 * @returns {Object} Validation result with isValid, type, and message
 */
function validateARCPath(path) {
    // Clean and normalize the path
    const normalizedPath = path.replace(/^\.\//, '').replace(/\/$/, '');
    const pathParts = normalizedPath.split('/').filter(p => p);

    if (pathParts.length === 0) {
        // Root level - valid, will create new assay
        return {
            isValid: true,
            type: 'new_assay',
            message: 'Will create new assay in ARC root directory',
            behavior: 'Creates new assay structure with isa.assay.xlsx'
        };
    }

    if (pathParts.length === 1) {
        // /arc_name/ - ARC root level, will create new assay
        return {
            isValid: true,
            type: 'new_assay',
            message: `Will create new assay in ARC root: ${pathParts[0]}`,
            behavior: 'Creates new assay structure with isa.assay.xlsx'
        };
    }

    if (pathParts.length === 2) {
        const arcName = pathParts[0];
        const secondLevel = pathParts[1];

        if (secondLevel === 'studies') {
            // /arc_name/studies/ - valid, will create new study
            return {
                isValid: true,
                type: 'new_study',
                message: `Will create new study in ${arcName}/studies/`,
                behavior: 'Creates new study structure (no isa.assay.xlsx)'
            };
        } else if (secondLevel === 'assays') {
            // /arc_name/assays/ - valid, will create new assay in assays directory
            return {
                isValid: true,
                type: 'new_assay_in_assays',
                message: `Will create new assay in ${arcName}/assays/`,
                behavior: 'Creates new assay structure with isa.assay.xlsx'
            };
        } else {
            // Other second-level directories
            return {
                isValid: false,
                type: 'unmapped',
                message: `Path "${normalizedPath}" is not a standard ARC structure. In ARC "${arcName}", please select:\n- /${arcName}/ for new assay in root\n- /${arcName}/studies/ for new study\n- /${arcName}/assays/ for new assay in assays\n- /${arcName}/studies/study-name/ for existing study\n- /${arcName}/assays/assay-name/ for existing assay`,
                behavior: 'Requires standard ARC folder selection'
            };
        }
    }

    if (pathParts.length === 3) {
        const arcName = pathParts[0];
        const secondLevel = pathParts[1];
        const thirdLevel = pathParts[2];

        if (secondLevel === 'studies') {
            // /arc_name/studies/specific-study/ - valid, will load into existing study
            return {
                isValid: true,
                type: 'existing_study',
                message: `Will add protocols and resources to existing study: ${arcName}/studies/${thirdLevel}`,
                behavior: 'Adds content to existing study (no new structure created)'
            };
        } else if (secondLevel === 'assays') {
            // /arc_name/assays/specific-assay/ - valid, will load into existing assay
            return {
                isValid: true,
                type: 'existing_assay',
                message: `Will add protocols and datasets to existing assay: ${arcName}/assays/${thirdLevel}`,
                behavior: 'Adds content to existing assay (no new isa.assay.xlsx)'
            };
        } else {
            // Invalid second level with third level
            return {
                isValid: false,
                type: 'invalid',
                message: `Invalid ARC structure. "${secondLevel}" is not a standard ARC folder. Please select studies or assays.`,
                behavior: 'Cannot process this path'
            };
        }
    }

    if (pathParts.length > 3) {
        const arcName = pathParts[0];
        const secondLevel = pathParts[1];

        if (secondLevel === 'studies') {
            return {
                isValid: false,
                type: 'invalid',
                message: `Too deep in studies hierarchy. Please select either /${arcName}/studies/ or /${arcName}/studies/study-name/`,
                behavior: 'Cannot process this path'
            };
        } else if (secondLevel === 'assays') {
            return {
                isValid: false,
                type: 'invalid',
                message: `Too deep in assays hierarchy. Please select /${arcName}/assays/assay-name/`,
                behavior: 'Cannot process this path'
            };
        }
    }

    // Fallback for any other cases
    return {
        isValid: false,
        type: 'unmapped',
        message: `Path "${normalizedPath}" is not a standard ARC structure. Please select:\n- /arc-name/ for new assay in root\n- /arc-name/studies/ for new study\n- /arc-name/studies/study-name/ for existing study\n- /arc-name/assays/assay-name/ for existing assay`,
        behavior: 'Requires proper ARC folder selection'
    };
}

/**
 * Show user feedback about the selected path and its behavior
 * @param {Object} validationResult - Result from validateARCPath
 */
function showPathSelectionFeedback(validationResult) {
    // Create or update feedback display
    let feedbackElement = document.getElementById('path-selection-feedback');
    if (!feedbackElement) {
        feedbackElement = document.createElement('div');
        feedbackElement.id = 'path-selection-feedback';
        feedbackElement.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background: #d4edda;
            border: 1px solid #c3e6cb;
            border-radius: 5px;
            padding: 10px 15px;
            max-width: 300px;
            z-index: 9999;
            font-size: 14px;
            box-shadow: 0 2px 10px rgba(0,0,0,0.1);
        `;
        document.body.appendChild(feedbackElement);
    }

    feedbackElement.innerHTML = `
        <div style="font-weight: bold; color: #155724; margin-bottom: 5px;">
            ✓ Valid ARC Path Selected
        </div>
        <div style="color: #155724;">
            ${validationResult.behavior}
        </div>
    `;

    // Auto-hide after 5 seconds
    setTimeout(() => {
        if (feedbackElement && feedbackElement.parentNode) {
            feedbackElement.parentNode.removeChild(feedbackElement);
        }
    }, 5000);
}

/**
 * Add visual indicators to folder nodes based on ARC structure compliance
 * @param {HTMLElement} node - The folder node element
 * @param {string} fullPath - The full path to the folder
 */
function addARCStructureIndicators(node, fullPath) {
    const pathValidation = validateARCPathForDisplay(fullPath);
    const contentSpan = node.querySelector('.node-content');

    if (!contentSpan) return;

    // Remove any existing indicators
    const existingIndicator = contentSpan.querySelector('.arc-indicator');
    if (existingIndicator) {
        existingIndicator.remove();
    }

    // Add new indicator based on validation result
    const indicator = document.createElement('span');
    indicator.className = 'arc-indicator';
    indicator.style.marginLeft = '8px';
    indicator.style.fontSize = '12px';
    indicator.style.fontWeight = 'bold';

    if (pathValidation.isValid) {
        switch (pathValidation.type) {
            case 'new_assay':
                indicator.textContent = '🔬 New Assay';
                indicator.style.color = '#28a745';
                indicator.title = 'Will create new assay structure';
                break;
            case 'new_study':
                indicator.textContent = '📊 New Study';
                indicator.style.color = '#007bff';
                indicator.title = 'Will create new study structure';
                break;
            case 'existing_study':
                indicator.textContent = '📊+ Existing Study';
                indicator.style.color = '#17a2b8';
                indicator.title = 'Will add content to existing study';
                break;
            case 'existing_assay':
                indicator.textContent = '🔬+ Existing Assay';
                indicator.style.color = '#20c997';
                indicator.title = 'Will add content to existing assay';
                break;
            case 'new_assay_in_assays':
                indicator.textContent = '🔬 New Assay';
                indicator.style.color = '#28a745';
                indicator.title = 'Will create new assay in assays directory';
                break;
        }
        node.style.backgroundColor = '#f8fff8';
        node.style.border = '1px solid #d4edda';
    } else {
        indicator.textContent = '⚠️ Invalid';
        indicator.style.color = '#dc3545';
        indicator.title = pathValidation.message;
        node.style.backgroundColor = '#fff8f8';
        node.style.border = '1px solid #f5c6cb';
    }

    contentSpan.appendChild(indicator);
}

/**
 * Simplified version of validateARCPath for display purposes
 * @param {string} path - The folder path to validate
 * @returns {Object} Validation result for display
 */
function validateARCPathForDisplay(path) {
    const normalizedPath = path.replace(/^\.\//, '').replace(/\/$/, '');
    const pathParts = normalizedPath.split('/').filter(p => p);

    if (pathParts.length === 0) {
        return { isValid: true, type: 'new_assay', message: 'Root level - will create new assay' };
    }

    if (pathParts.length === 1) {
        return { isValid: true, type: 'new_assay', message: `ARC root (${pathParts[0]}) - will create new assay` };
    }

    if (pathParts.length === 2) {
        const secondLevel = pathParts[1];
        const arcName = pathParts[0];

        if (secondLevel === 'studies') {
            return { isValid: true, type: 'new_study', message: `${arcName}/studies - will create new study` };
        } else if (secondLevel === 'assays') {
            return { isValid: true, type: 'new_assay_in_assays', message: `${arcName}/assays - will create new assay` };
        }
        return { isValid: false, type: 'unmapped', message: `Non-standard folder in ${arcName}` };
    }

    if (pathParts.length === 3) {
        const secondLevel = pathParts[1];
        const thirdLevel = pathParts[2];

        if (secondLevel === 'studies') {
            return { isValid: true, type: 'existing_study', message: `Existing study (${thirdLevel}) - will add content` };
        } else if (secondLevel === 'assays') {
            return { isValid: true, type: 'existing_assay', message: `Existing assay (${thirdLevel}) - will add content` };
        }
        return { isValid: false, type: 'invalid', message: 'Invalid structure' };
    }

    // Too deep
    if (pathParts.length > 3) {
        const secondLevel = pathParts[1];
        if (secondLevel === 'studies' || secondLevel === 'assays') {
            return { isValid: false, type: 'invalid', message: `Too deep in ${secondLevel} hierarchy` };
        }
    }

    return { isValid: false, type: 'unmapped', message: 'Non-standard ARC structure' };
}

// New Functions for Enhanced UI

// Global variables for preview functionality
let currentPreviewFile = null;
let originalFileContent = null;

// New Folder Creation
function createNewFolder() {
    const folderName = prompt('Enter new folder name:');
    if (folderName && folderName.trim()) {
        const newFolderPath = currentPath === '.' ? folderName.trim() : `${currentPath}/${folderName.trim()}`;
        try {
            fs.mkdirSync(newFolderPath);
            refreshMainArea();
            refreshTree(currentPath);
        } catch (error) {
            alert(`Failed to create folder: ${error.message}`);
        }
    }
}

// Enhanced Context Menu Functions
function showMainAreaContextMenu(e) {
    if (contextMenu) contextMenu.remove();

    contextMenu = document.createElement('div');
    contextMenu.className = 'context-menu';
    contextMenu.style.left = `${e.pageX}px`;
    contextMenu.style.top = `${e.pageY}px`;

    const menuItems = [
        {
            text: '📁 Select Current Folder',
            action: () => {
                selectPath(currentPath);
                refreshMainArea();
            }
        },
        { separator: true },
        {
            text: '📁 Create New Folder',
            action: createNewFolder
        },
        {
            text: '📄 Create New File',
            action: createNewFile
        }
    ];

    createContextMenuItems(contextMenu, menuItems);
    document.body.appendChild(contextMenu);
}

function showFolderContextMenu(e, targetPath) {
    if (contextMenu) contextMenu.remove();

    contextMenu = document.createElement('div');
    contextMenu.className = 'context-menu';
    contextMenu.style.left = `${e.pageX}px`;
    contextMenu.style.top = `${e.pageY}px`;

    const menuItems = [
        {
            text: '📂 Open',
            action: () => navigateTo(targetPath)
        },
        {
            text: '✅ Select',
            action: () => {
                selectPath(targetPath);
                refreshMainArea();
            }
        },
        { separator: true },
        {
            text: '📁 New Folder',
            action: () => {
                const filename = prompt('Enter new folder name:');
                if (filename) {
                    const fullPath = `${targetPath}/${filename}`;
                    try {
                        fs.mkdirSync(fullPath);
                        refreshMainArea();
                        refreshTree(currentPath);
                    } catch (error) {
                        alert(`Failed to create folder: ${error.message}`);
                    }
                }
            }
        },
        {
            text: '🗑️ Delete',
            action: () => {
                if (confirm(`Delete folder "${targetPath.split('/').pop()}"?`)) {
                    deletePath(targetPath);
                    if (currentPath.startsWith(targetPath)) {
                        navigateTo(memfsPathDirname(targetPath));
                    }
                    refreshMainArea();
                }
            }
        }
    ];

    createContextMenuItems(contextMenu, menuItems);
    document.body.appendChild(contextMenu);
}

function showFileContextMenu(e, targetPath) {
    if (contextMenu) contextMenu.remove();

    contextMenu = document.createElement('div');
    contextMenu.className = 'context-menu';
    contextMenu.style.left = `${e.pageX}px`;
    contextMenu.style.top = `${e.pageY}px`;

    const menuItems = [
        {
            text: '👁️ Open Preview',
            action: () => showFilePreview(targetPath)
        },
        {
            text: '💾 Download',
            action: () => downloadFile(targetPath)
        },
        { separator: true },
        {
            text: '✏️ Rename',
            action: () => renameFile(targetPath)
        },
        {
            text: '🗑️ Delete',
            action: () => {
                if (confirm(`Delete file "${targetPath.split('/').pop()}"?`)) {
                    try {
                        fs.unlinkSync(targetPath);
                        refreshMainArea();
                        if (currentPreviewFile === targetPath) {
                            closePreview();
                        }
                    } catch (error) {
                        alert(`Failed to delete file: ${error.message}`);
                    }
                }
            }
        }
    ];

    createContextMenuItems(contextMenu, menuItems);
    document.body.appendChild(contextMenu);
}

function createContextMenuItems(menu, items) {
    items.forEach(item => {
        if (item.separator) {
            const separator = document.createElement('div');
            separator.className = 'context-menu-separator';
            menu.appendChild(separator);
        } else {
            const menuItem = document.createElement('div');
            menuItem.className = 'context-menu-item';
            menuItem.textContent = item.text;
            menuItem.onclick = (e) => {
                e.stopPropagation();
                item.action();
                menu.remove();
                contextMenu = null;
            };
            menu.appendChild(menuItem);
        }
    });
}

// File Operations
function createNewFile() {
    const fileName = prompt('Enter new file name:');
    if (fileName && fileName.trim()) {
        const newFilePath = currentPath === '.' ? fileName.trim() : `${currentPath}/${fileName.trim()}`;
        try {
            fs.writeFileSync(newFilePath, '');
            refreshMainArea();
        } catch (error) {
            alert(`Failed to create file: ${error.message}`);
        }
    }
}

function renameFile(filePath) {
    const currentName = filePath.split('/').pop();
    const newName = prompt('Enter new file name:', currentName);
    if (newName && newName.trim() && newName !== currentName) {
        const newPath = filePath.replace(currentName, newName.trim());
        try {
            const content = fs.readFileSync(filePath);
            fs.writeFileSync(newPath, content);
            fs.unlinkSync(filePath);
            refreshMainArea();
            if (currentPreviewFile === filePath) {
                currentPreviewFile = newPath;
                document.getElementById('preview-title').textContent = `Preview: ${newName}`;
            }
        } catch (error) {
            alert(`Failed to rename file: ${error.message}`);
        }
    }
}

function downloadFile(filePath) {
    try {
        const content = fs.readFileSync(filePath);
        const fileName = filePath.split('/').pop();

        // Create a blob and download link
        const blob = new Blob([content], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (error) {
        alert(`Failed to download file: ${error.message}`);
    }
}

// File Preview & Agentic Inspector Functions
function showFilePreview(filePath) {
    revokeExplorerImageBlobUrl();
    currentPreviewFile = filePath;
    explorerLastParsedAgenticJson = null;

    const fileName = filePath.split('/').pop();
    const extension = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
    const stat = safeStat(filePath);

    // Show preview panel
    const previewPanel = document.getElementById('preview-panel');
    const mainContent = document.querySelector('.main-content');

    if (previewPanel) previewPanel.style.display = 'flex';
    if (mainContent) mainContent.classList.add('with-preview');

    // Update title, role badge, and metadata
    const titleEl = document.getElementById('preview-title');
    if (titleEl) titleEl.textContent = fileName;

    const roleBadgeEl = document.getElementById('preview-role-badge');
    const role = getExplorerEntryRole(filePath, fileName, false);
    if (roleBadgeEl) {
        if (role) {
            roleBadgeEl.textContent = role.label;
            roleBadgeEl.className = `badge explorer-role-pill ${role.cls}`;
        } else {
            roleBadgeEl.className = 'badge d-none';
        }
    }

    const metaEl = document.getElementById('preview-meta');
    if (metaEl) {
        const sizeLabel = stat ? formatExplorerSize(stat.size) : '';
        metaEl.textContent = sizeLabel ? `${normalizeExplorerPath(filePath)} · ${sizeLabel}` : normalizeExplorerPath(filePath);
    }

    // Clear navigation and stale Excel state when switching to a non-Excel file
    const navigation = document.getElementById('preview-navigation');
    if (!isExcelFile(extension)) {
        if (navigation) navigation.innerHTML = '';
        currentWorkbook = null;
        currentExcelFilePath = null;
        currentIsaType = null;
        currentArcObject = null;
        cellChanges = {};
    }

    // Load content based on file type
    const previewContent = document.getElementById('preview-content');
    if (!previewContent) return;
    previewContent.innerHTML = '<div class="p-3 text-muted small"><span class="loading-spinner"></span>Loading preview…</div>';

    try {
        if (isTextFile(extension)) {
            previewTextFile(filePath, previewContent);
        } else if (isImageFile(extension)) {
            previewImageFile(filePath, previewContent);
        } else if (isExcelFile(extension)) {
            previewExcelFile(filePath, previewContent);
        } else if (isTableFile(extension)) {
            previewTableFile(filePath, previewContent);
        } else {
            previewContent.innerHTML = '';
            const box = document.createElement('div');
            box.className = 'explorer-empty-state';
            box.innerHTML = `
                <div class="explorer-empty-icon">${getFileIcon(extension)}</div>
                <div class="fw-semibold text-dark mb-1">${escapeExplorerHtml(fileName)}</div>
                <div class="small mb-3">Binary or unsupported preview format${stat ? ` (${escapeExplorerHtml(formatExplorerSize(stat.size))})` : ''}.</div>
            `;
            const dlBtn = document.createElement('button');
            dlBtn.type = 'button';
            dlBtn.className = 'btn btn-sm btn-primary';
            dlBtn.textContent = '⬇ Download File';
            dlBtn.addEventListener('click', () => downloadFile(filePath));
            box.appendChild(dlBtn);
            previewContent.appendChild(box);
            const saveBtn = document.getElementById('save-file');
            if (saveBtn) saveBtn.style.display = 'none';
        }
    } catch (error) {
        previewContent.innerHTML = `
            <div class="alert alert-danger m-2 small">
                <strong>Error loading preview:</strong> ${escapeExplorerHtml(error.message || String(error))}
            </div>
        `;
    }
}

function isTextFile(extension) {
    const textExtensions = ['txt', 'md', 'json', 'css', 'js', 'html', 'xml', 'log', 'cfg', 'conf', 'ini', 'yml', 'yaml', 'cwl', 'sh', 'py'];
    return !extension || textExtensions.includes(extension);
}

function isImageFile(extension) {
    const imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'svg', 'webp'];
    return imageExtensions.includes(extension);
}

function isTableFile(extension) {
    const tableExtensions = ['csv', 'tsv'];
    return tableExtensions.includes(extension);
}

function isExcelFile(extension) {
    const excelExtensions = ['xlsx', 'xls'];
    return excelExtensions.includes(extension);
}

function countOntologyAccessionsInJson(obj) {
    const seen = new Set();
    const visit = (node, depth = 0) => {
        if (!node || depth > 8) return;
        if (typeof node === 'string') {
            if (/^[A-Z][A-Za-z0-9_]{1,12}:[A-Za-z0-9_.-]+$/.test(node.trim())) seen.add(node.trim());
            return;
        }
        if (Array.isArray(node)) {
            node.forEach(item => visit(item, depth + 1));
            return;
        }
        if (typeof node === 'object') {
            for (const [k, v] of Object.entries(node)) {
                if ((k === 'accession' || k === 'termAccession' || k === 'unitAccession' || k === 'tan') && typeof v === 'string' && v.trim()) {
                    seen.add(v.trim());
                } else {
                    visit(v, depth + 1);
                }
            }
        }
    };
    visit(obj, 0);
    return seen.size;
}

function buildAgenticJsonInspectorCard(filePath, fileName, parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    const lower = String(fileName || '').toLowerCase();

    // Case 1: Agentic Protocol / ISA Extraction JSON ({ samples, protocols })
    const hasProtocols = Array.isArray(parsed.protocols);
    const hasSamples = Array.isArray(parsed.samples);
    if (hasProtocols || hasSamples) {
        explorerLastParsedAgenticJson = parsed;
        const samples = hasSamples ? parsed.samples : [];
        const protocols = hasProtocols ? parsed.protocols : [];
        const paramCount = protocols.reduce((acc, p) => acc + (Array.isArray(p?.parameters) ? p.parameters.length : 0), 0);
        const ontoCount = countOntologyAccessionsInJson(parsed);

        const card = document.createElement('div');
        card.className = 'explorer-agent-card';

        const stepsHtml = protocols.slice(0, 12).map((p, idx) => {
            const name = p?.name || p?.protocol_name || p?.title || `Step ${idx + 1}`;
            return `<span class="explorer-step-chip">${idx + 1}. ${escapeExplorerHtml(name)}</span>`;
        }).join('');

        card.innerHTML = `
            <div class="explorer-agent-card-header">
                <div class="explorer-agent-title">🤖 Agentic ISA Extraction</div>
                <div class="d-flex gap-1 flex-wrap">
                    <button type="button" class="btn btn-sm btn-primary" id="explorerOpenProcessGraphBtn">🔮 Visualize Process Graph</button>
                    <button type="button" class="btn btn-sm btn-outline-success" id="explorerCardFairBtn">📊 FAIR Audit</button>
                </div>
            </div>
            <div class="explorer-stat-grid">
                <div class="explorer-stat-box"><div class="explorer-stat-val">${samples.length}</div><div class="explorer-stat-lbl">Samples</div></div>
                <div class="explorer-stat-box"><div class="explorer-stat-val">${protocols.length}</div><div class="explorer-stat-lbl">Protocols</div></div>
                <div class="explorer-stat-box"><div class="explorer-stat-val">${paramCount}</div><div class="explorer-stat-lbl">Parameters</div></div>
                <div class="explorer-stat-box"><div class="explorer-stat-val">${ontoCount}</div><div class="explorer-stat-lbl">Ontology IDs</div></div>
            </div>
            ${stepsHtml ? `<div class="small text-muted fw-semibold mb-1">Process Flow</div><div class="explorer-step-chain">${stepsHtml}</div>` : ''}
        `;

        const graphBtn = card.querySelector('#explorerOpenProcessGraphBtn');
        if (graphBtn) {
            graphBtn.addEventListener('click', () => {
                if (typeof window.openLlmProcessGraphFromData === 'function') {
                    window.openLlmProcessGraphFromData(parsed, fileName);
                }
            });
        }
        const fairBtn = card.querySelector('#explorerCardFairBtn');
        if (fairBtn) {
            fairBtn.addEventListener('click', () => window.triggerExplorerFairAudit && window.triggerExplorerFairAudit());
        }
        return card;
    }

    // Case 2: Provenance / Sync / Conversion Metadata / DMP JSON
    const isProvenance = lower === 'conversion_metadata.json' || lower === 'sync.json' || lower === 'latest.json'
        || parsed.source_id || parsed.elab_id || parsed.elabId || parsed.conversion_timestamp || parsed.mappings;
    const isDmp = lower.includes('dmp') || parsed.dmp || parsed.projectTitle || parsed.funding;

    if (isProvenance || isDmp) {
        const card = document.createElement('div');
        card.className = 'explorer-agent-card';

        const rows = [];
        const pushRow = (k, v) => {
            if (v !== undefined && v !== null && String(v).trim() !== '') {
                rows.push(`<div class="explorer-kv-key">${escapeExplorerHtml(k)}</div><div class="explorer-kv-val">${escapeExplorerHtml(String(v))}</div>`);
            }
        };

        if (isDmp) {
            pushRow('Document', 'Data Management Plan (DMP)');
            pushRow('Title', parsed.title || parsed.projectTitle || parsed.dmp?.title);
            pushRow('Funder / Grant', parsed.funder || parsed.funding?.name || parsed.dmp?.project?.[0]?.funding?.[0]?.name);
            pushRow('Updated', parsed.modified || parsed.updated_at || parsed.dmp?.modified);
        } else {
            pushRow('Source ELN', parsed.source_eln || parsed.eln || (parsed.elab_id || parsed.elabId || parsed.source_id ? 'eLabFTW' : ''));
            pushRow('Entry ID', parsed.source_id || parsed.elab_id || parsed.elabId || parsed.entry_id || parsed.experiment_id);
            pushRow('Title', parsed.title || parsed.entry_title || parsed.experiment_title);
            pushRow('LLM / Agent', parsed.model || parsed.llm_model || parsed.agent_mode || parsed.mode);
            pushRow('Converted At', parsed.converted_at || parsed.conversion_timestamp || parsed.timestamp || parsed.last_synced);
            if (Array.isArray(parsed.entries)) pushRow('Tracked Entries', `${parsed.entries.length} entries`);
            if (parsed.mappings && typeof parsed.mappings === 'object') pushRow('Synced Mappings', `${Object.keys(parsed.mappings).length} mapped entries`);
        }

        card.innerHTML = `
            <div class="explorer-agent-card-header">
                <div class="explorer-agent-title">${isDmp ? '📋 Data Management Plan (DMP)' : '🔗 Conversion & Sync Provenance'}</div>
                <div class="d-flex gap-1 flex-wrap">
                    <button type="button" class="btn btn-sm btn-outline-warning" id="explorerCardSyncBtn">🔄 Check Changes</button>
                    <button type="button" class="btn btn-sm btn-outline-success" id="explorerCardFairBtn">📊 FAIR Audit</button>
                </div>
            </div>
            <div class="explorer-kv-list">${rows.join('') || '<div class="text-muted small">Structured JSON metadata detected.</div>'}</div>
        `;
        const syncBtn = card.querySelector('#explorerCardSyncBtn');
        if (syncBtn) syncBtn.addEventListener('click', () => window.triggerExplorerCheckChanges && window.triggerExplorerCheckChanges());
        const fairBtn = card.querySelector('#explorerCardFairBtn');
        if (fairBtn) fairBtn.addEventListener('click', () => window.triggerExplorerFairAudit && window.triggerExplorerFairAudit());
        return card;
    }

    return null;
}

function previewTextFile(filePath, container) {
    const content = fs.readFileSync(filePath, 'utf8');
    originalFileContent = content;
    const fileName = filePath.split('/').pop();
    const extension = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';

    container.innerHTML = '';

    if (extension === 'md') {
        const renderedHtml = renderMarkdown(content);
        const wrapper = document.createElement('div');
        wrapper.className = 'markdown-preview-container';
        wrapper.innerHTML = `
            <div class="d-flex gap-2 mb-2">
                <button type="button" class="btn btn-sm btn-primary" onclick="toggleMarkdownView('rendered')">📄 Rendered</button>
                <button type="button" class="btn btn-sm btn-outline-secondary" onclick="toggleMarkdownView('source')">📝 Source</button>
            </div>
            <div id="markdown-rendered" class="markdown-preview">${renderedHtml}</div>
        `;
        const textarea = document.createElement('textarea');
        textarea.className = 'text-preview-editor d-none';
        textarea.id = 'text-editor';
        textarea.value = content;
        wrapper.appendChild(textarea);
        container.appendChild(wrapper);
    } else {
        if (extension === 'json') {
            try {
                const parsed = JSON.parse(content);
                const agenticCard = buildAgenticJsonInspectorCard(filePath, fileName, parsed);
                if (agenticCard) container.appendChild(agenticCard);
            } catch (_) {}

            const toolbar = document.createElement('div');
            toolbar.className = 'd-flex align-items-center gap-2 mb-2 flex-wrap';
            toolbar.innerHTML = `
                <button type="button" class="btn btn-outline-secondary btn-sm" onclick="showFileDiffVsHead()">🔍 Diff vs. HEAD</button>
                <button type="button" class="btn btn-outline-secondary btn-sm" id="explorerFormatJsonBtn">✨ Format JSON</button>
            `;
            container.appendChild(toolbar);

            const diffPanel = document.createElement('div');
            diffPanel.id = 'head-diff-panel';
            diffPanel.className = 'mb-3';
            diffPanel.style.display = 'none';
            container.appendChild(diffPanel);
        }

        const textarea = document.createElement('textarea');
        textarea.className = 'text-preview-editor';
        textarea.id = 'text-editor';
        textarea.value = content;
        container.appendChild(textarea);

        const formatBtn = container.querySelector('#explorerFormatJsonBtn');
        if (formatBtn) {
            formatBtn.addEventListener('click', () => {
                try {
                    textarea.value = JSON.stringify(JSON.parse(textarea.value), null, 2);
                } catch (_) {}
            });
        }
    }

    const saveBtn = document.getElementById('save-file');
    if (saveBtn) saveBtn.style.display = 'inline-block';
}

function renderMarkdown(markdown) {
    const safeUrl = (raw) => {
        const u = String(raw || '').trim();
        if (/^(https?:\/\/|mailto:|#|\/|\.)/i.test(u)) return u;
        return '#';
    };

    // Escape raw HTML first to prevent XSS, then apply lightweight markdown transforms
    let html = escapeExplorerHtml(markdown || '')
        .replace(/```(\w+)?\n([\s\S]*?)```/g, '<pre class="p-2 rounded bg-light border small overflow-auto"><code>$2</code></pre>')
        .replace(/^### (.*$)/gim, '<h6 class="mt-2 mb-1 fw-bold">$1</h6>')
        .replace(/^## (.*$)/gim, '<h5 class="mt-3 mb-1 fw-bold">$1</h5>')
        .replace(/^# (.*$)/gim, '<h4 class="mt-2 mb-2 fw-bold">$1</h4>')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/__(.+?)__/g, '<strong>$1</strong>')
        .replace(/\*(.+?)\*/g, '<em>$1</em>')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`)
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/^\* (.+)$/gim, '<li>$1</li>')
        .replace(/^- (.+)$/gim, '<li>$1</li>')
        .replace(/^\d+\. (.+)$/gim, '<li>$1</li>')
        .replace(/\n\n/g, '</p><p>')
        .replace(/\n/g, '<br>');

    html = html.replace(/(<li>[\s\S]*?<\/li>)/, '<ul>$1</ul>');
    return `<p>${html}</p>`;
}

function toggleMarkdownView(view) {
    const rendered = document.getElementById('markdown-rendered');
    const source = document.getElementById('text-editor');
    const buttons = document.querySelectorAll('.markdown-preview-container button');
    if (!rendered || !source || buttons.length < 2) return;

    if (view === 'rendered') {
        rendered.innerHTML = renderMarkdown(source.value);
        rendered.classList.remove('d-none');
        source.classList.add('d-none');
        buttons[0].classList.remove('btn-outline-primary');
        buttons[0].classList.add('btn-primary');
        buttons[1].classList.remove('btn-secondary');
        buttons[1].classList.add('btn-outline-secondary');
    } else {
        rendered.classList.add('d-none');
        source.classList.remove('d-none');
        buttons[0].classList.remove('btn-primary');
        buttons[0].classList.add('btn-outline-primary');
        buttons[1].classList.remove('btn-outline-secondary');
        buttons[1].classList.add('btn-secondary');
    }
}

function previewImageFile(filePath, container) {
    revokeExplorerImageBlobUrl();
    const content = fs.readFileSync(filePath);
    const ext = (filePath.split('.').pop() || '').toLowerCase();
    const mimeMap = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        svg: 'image/svg+xml'
    };
    const blob = new Blob([content], { type: mimeMap[ext] || 'application/octet-stream' });
    explorerActiveImageBlobUrl = URL.createObjectURL(blob);

    container.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'image-preview';
    const img = document.createElement('img');
    img.src = explorerActiveImageBlobUrl;
    img.alt = filePath.split('/').pop();
    img.id = 'preview-image';
    wrap.appendChild(img);
    container.appendChild(wrap);

    const saveBtn = document.getElementById('save-file');
    if (saveBtn) saveBtn.style.display = 'none';
}

function previewTableFile(filePath, container) {
    const content = fs.readFileSync(filePath, 'utf8');
    const extension = (filePath.split('.').pop() || '').toLowerCase();
    const sep = extension === 'tsv' ? '\t' : ',';

    const rows = content
        .split(/\r?\n/)
        .map(row => row.split(sep))
        .filter(row => row.some(cell => cell.trim()));

    const meta = `<div class="small text-muted mb-2">${rows.length} row${rows.length === 1 ? '' : 's'} &middot; ${(rows[0] || []).length} column${(rows[0] || []).length === 1 ? '' : 's'}</div>`;
    let tableHtml = `${meta}<div class="table-preview"><table>`;

    if (rows.length > 0) {
        tableHtml += '<thead><tr>';
        rows[0].forEach(cell => {
            tableHtml += `<th>${escapeExplorerHtml(cell.trim())}</th>`;
        });
        tableHtml += '</tr></thead><tbody>';
        const maxRows = Math.min(rows.length, 101);
        for (let i = 1; i < maxRows; i++) {
            tableHtml += '<tr>';
            rows[i].forEach(cell => {
                tableHtml += `<td>${escapeExplorerHtml(cell.trim())}</td>`;
            });
            tableHtml += '</tr>';
        }
        if (rows.length > 101) {
            tableHtml += `<tr><td colspan="${rows[0].length}" class="text-center fst-italic text-muted">… and ${rows.length - 101} more rows</td></tr>`;
        }
        tableHtml += '</tbody>';
    }

    tableHtml += '</table></div>';
    container.innerHTML = tableHtml;

    const saveBtn = document.getElementById('save-file');
    if (saveBtn) saveBtn.style.display = 'none';
}

function closePreview() {
    revokeExplorerImageBlobUrl();
    const previewPanel = document.getElementById('preview-panel');
    const mainContent = document.querySelector('.main-content');

    if (previewPanel) previewPanel.style.display = 'none';
    if (mainContent) mainContent.classList.remove('with-preview');

    currentPreviewFile = null;
    originalFileContent = null;
    explorerLastParsedAgenticJson = null;
    const saveBtn = document.getElementById('save-file');
    if (saveBtn) saveBtn.style.display = 'none';
}

function downloadCurrentFile() {
    if (currentPreviewFile) {
        downloadFile(currentPreviewFile);
    }
}

function saveCurrentFile() {
    if (currentPreviewFile && originalFileContent !== null) {
        const editor = document.getElementById('text-editor');
        if (editor) {
            try {
                fs.writeFileSync(currentPreviewFile, editor.value);
                originalFileContent = editor.value;
                alert('File saved successfully!');
            } catch (error) {
                alert(`Failed to save file: ${error.message}`);
            }
        }
    }
}

// Excel Preview Functions
let currentWorkbook = null;
let currentActiveSheet = 0;
let currentExcelFilePath = null;
let cellChanges = {}; // Track cell edits: {sheetIndex: {rowCol: newValue}}
let currentIsaType = null; // Track ISA file type: 'assay', 'study', 'investigation', or null
let currentArcObject = null; // Store parsed ARCtrl object (ArcAssay, ArcStudy, or ArcInvestigation)

/**
 * Detect if file is an ISA-Tab file
 * @param {string} filePath - Full file path
 * @returns {string|null} - 'assay', 'study', 'investigation', or null
 */
function detectIsaFileType(filePath) {
    const fileName = filePath.split('/').pop().toLowerCase();

    // Match both new format (isa.assay.xlsx) and backup format (isa.assay.backup.xlsx)
    if ((fileName === 'isa.assay.xlsx' || fileName.includes('isa.assay.backup')) && fileName.endsWith('.xlsx')) {
        return 'assay';
    } else if ((fileName === 'isa.study.xlsx' || fileName.includes('isa.study.backup')) && fileName.endsWith('.xlsx')) {
        return 'study';
    } else if ((fileName === 'isa.investigation.xlsx' || fileName.includes('isa.investigation.backup')) && fileName.endsWith('.xlsx')) {
        return 'investigation';
    }

    return null;
}

async function previewExcelFile(filePath, container) {
    try {
        // Detect if this is an ISA file
        const isaType = detectIsaFileType(filePath);
        currentIsaType = isaType;
        currentExcelFilePath = filePath;
        currentArcObject = null;
        currentActiveSheet = 0;
        cellChanges = {};

        console.log(`[Excel Preview] Loading ${isaType ? 'ISA-' + isaType : 'Excel'} file: ${filePath}`);

        // Load file content
        const content = fs.readFileSync(filePath);

        if (isaType && window.arctrl && window.Xlsx) {
            // Use ARCtrl for ISA files
            await loadIsaFileWithArctrl(filePath, content, isaType, container);
        } else {
            // Fall back to ExcelJS for non-ISA files
            await loadExcelFileWithExcelJS(content, container);
        }

    } catch (error) {
        console.error('Excel preview error:', error);
        container.innerHTML = `
            <div style="text-align: center; padding: 40px; color: red;">
                <div style="font-size: 48px; margin-bottom: 16px;">❌</div>
                <p>Error loading Excel file:</p>
                <p style="font-size: 14px; color: #666;">${error.message}</p>
                <p>Try downloading the file instead.</p>
            </div>
        `;
    }

    // Hide text save button for Excel files
    document.getElementById('save-file').style.display = 'none';
    document.getElementById('offcanvas-save').style.display = 'none';
}

/**
 * Load ISA file using ARCtrl library
 */
async function loadIsaFileWithArctrl(filePath, content, isaType, container) {
    try {
        console.log(`[ARCtrl] Loading ISA file: ${filePath}`);

        // Convert content to FsWorkbook using ARCtrl
        const arrayBuffer = content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength);
        const blob = new Blob([arrayBuffer]);
        const file = new File([blob], filePath.split('/').pop());

        // Use Xlsx.fromXlsxFile to load as FsWorkbook
        const fsWorkbook = await window.Xlsx.fromXlsxFile(filePath);

        console.log(`[ARCtrl] Loaded FsWorkbook:`, fsWorkbook);
        console.log(`[ARCtrl] FsWorkbook type:`, typeof fsWorkbook);
        console.log(`[ARCtrl] FsWorkbook properties:`, Object.keys(fsWorkbook));

        // Check GetWorksheets method
        if (typeof fsWorkbook.GetWorksheets === 'function') {
            const worksheets = fsWorkbook.GetWorksheets();
            console.log(`[ARCtrl] Worksheets count: ${worksheets.length}`);
            console.log(`[ARCtrl] First worksheet:`, worksheets[0]);
        } else {
            console.error('[ARCtrl] GetWorksheets is not a function!');
        }

        // Parse based on ISA type
        let arcObject = null;

        if (isaType === 'assay') {
            arcObject = window.arctrl.XlsxController.Assay.fromFsWorkbook(fsWorkbook);
            console.log(`[ARCtrl] Parsed ArcAssay:`, arcObject);
            console.log(`[ARCtrl] ArcAssay Identifier: ${arcObject.Identifier}`);
        } else if (isaType === 'study') {
            const result = window.arctrl.XlsxController.Study.fromFsWorkbook(fsWorkbook);
            arcObject = result[0]; // First element is ArcStudy, second is assay identifiers
            console.log(`[ARCtrl] Parsed ArcStudy:`, arcObject);
            console.log(`[ARCtrl] ArcStudy Identifier: ${arcObject.Identifier}`);
        } else if (isaType === 'investigation') {
            arcObject = window.arctrl.XlsxController.Investigation.fromFsWorkbook(fsWorkbook);
            console.log(`[ARCtrl] Parsed ArcInvestigation:`, arcObject);
            console.log(`[ARCtrl] ArcInvestigation Identifier: ${arcObject.Identifier}`);
        }

        // Store the parsed ARCtrl object and FsWorkbook
        currentArcObject = arcObject;
        currentWorkbook = fsWorkbook;

        // Render using ARCtrl-aware renderer
        renderIsaPreview(container, fsWorkbook, arcObject, isaType);

    } catch (error) {
        console.error('[ARCtrl] Error loading ISA file:', error);
        console.error('[ARCtrl] Error stack:', error.stack);
        console.log('[ARCtrl] Falling back to ExcelJS');
        // Fallback to ExcelJS if ARCtrl fails
        await loadExcelFileWithExcelJS(content, container);
    }
}

/**
 * Load generic Excel file using ExcelJS
 */
async function loadExcelFileWithExcelJS(content, container) {
    const arrayBuffer = content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength);

    // Use ExcelJS to load the Excel file
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(arrayBuffer);

    if (!workbook.worksheets || workbook.worksheets.length === 0) {
        throw new Error('No worksheets found in Excel file');
    }

    // Store workbook and clear ARCtrl objects
    currentWorkbook = workbook;
    currentArcObject = null;
    currentIsaType = null;

    renderExcelPreview(container, workbook);
}

/**
 * Render ISA file preview using ARCtrl FsWorkbook
 */
function renderIsaPreview(container, fsWorkbook, arcObject, isaType) {
    const worksheets = fsWorkbook.GetWorksheets();

    let html = '<div class="excel-preview isa-preview">';

    // Clean modern ISA file card + agentic actions
    html += `
        <div class="explorer-agent-card">
            <div class="explorer-agent-card-header mb-1">
                <div>
                    <div class="explorer-agent-title">📑 ISA-Tab ${escapeExplorerHtml(isaType.charAt(0).toUpperCase() + isaType.slice(1))} Workbook</div>
                    <div class="small text-muted">ARCtrl parsed &middot; ID: <strong>${escapeExplorerHtml(arcObject?.Identifier || 'Unknown')}</strong> &middot; ${worksheets.length} sheet${worksheets.length === 1 ? '' : 's'}</div>
                </div>
                <div class="d-flex gap-1 flex-wrap">
                    <button type="button" class="btn btn-primary btn-sm" onclick="saveExcelFile()">💾 Save ISA</button>
                    <button type="button" class="btn btn-outline-secondary btn-sm" onclick="showFileDiffVsHead()">🔍 Diff vs. HEAD</button>
                    <button type="button" class="btn btn-outline-success btn-sm" onclick="window.triggerExplorerFairAudit && window.triggerExplorerFairAudit()">📊 FAIR Audit</button>
                </div>
            </div>
        </div>
        <div id="head-diff-panel" class="mb-3" style="display:none;"></div>
    `;

    // Add sheet tabs if multiple sheets
    if (worksheets.length > 1) {
        html += '<div class="sheet-tabs mb-2">';
        worksheets.forEach((sheet, index) => {
            const isActive = index === currentActiveSheet;
            html += `
                <button type="button" class="sheet-tab ${isActive ? 'active' : ''}"
                        onclick="switchExcelSheet(${index})"
                        data-sheet-index="${index}">
                    ${escapeExplorerHtml(sheet.Name || `Sheet ${index + 1}`)}
                </button>
            `;
        });
        html += '</div>';
    }

    // Render current sheet from FsWorkbook
    html += '<div class="excel-sheet-container">';
    html += renderFsWorksheet(worksheets[currentActiveSheet]);
    html += '</div>';

    html += '</div>';
    container.innerHTML = html;
}

/**
 * Render FsWorksheet from ARCtrl
 * Based on FsSpreadsheet transpiled F# code structure
 */
function renderFsWorksheet(fsWorksheet) {
    if (!fsWorksheet) {
        return '<p>Empty worksheet</p>';
    }

    let html = '<div class="excel-sheet">';

    try {
        // Access Rows property (F# transpiled getter)
        const rows = fsWorksheet.Rows;

        if (!rows || rows.length === 0) {
            return '<p>Empty worksheet - no data found</p>';
        }

        console.log(`[ARCtrl] Rendering ${rows.length} rows from FsWorksheet`);

        // Calculate dimensions
        const rowCount = Math.min(rows.length, 500);
        let maxCols = 0;

        // Find max column count by converting Cells iterable to array
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            try {
                const cellsArray = Array.from(row.Cells);
                if (cellsArray.length > maxCols) {
                    maxCols = cellsArray.length;
                }
            } catch (e) {
                console.warn(`[ARCtrl] Error accessing cells in row ${i}:`, e);
            }
        }

        const colCount = Math.min(maxCols, 50);
        console.log(`[ARCtrl] Table dimensions: ${rowCount} rows x ${colCount} cols`);

        // Create table
        html += '<table class="table table-bordered excel-table" id="excel-table-editable">';

        // Generate column headers (A, B, C, etc.)
        html += '<thead><tr><th style="width: 40px;">#</th>';
        for (let col = 1; col <= colCount; col++) {
            const colLetter = numberToExcelColumn(col);
            html += `<th style="min-width: 100px;">${colLetter}</th>`;
        }
        html += '</tr></thead><tbody>';

        // Generate rows from FsWorksheet
        for (let rowIdx = 0; rowIdx < rowCount; rowIdx++) {
            const row = rows[rowIdx];
            html += `<tr><td class="row-header">${row.Index || rowIdx + 1}</td>`;

            try {
                // Get cells as array for indexing
                const cellsArray = Array.from(row.Cells);

                for (let col = 1; col <= colCount; col++) {
                    let cellValue = '';
                    const cellKey = `${rowIdx + 1}-${col}`;

                    try {
                        // Find cell at this column index (FsCell has ColumnNumber property)
                        const cell = cellsArray.find(c => c.ColumnNumber === col);

                        if (cell && cell.Value !== null && cell.Value !== undefined) {
                            cellValue = String(cell.Value);
                        }
                    } catch (error) {
                        // Silent fail for individual cell access
                    }

                    // Check if this cell has been edited
                    const isModified = cellChanges[currentActiveSheet] && cellChanges[currentActiveSheet][cellKey];
                    const modifiedStyle = isModified ? 'background-color: #fff3cd;' : '';

                    html += `<td contenteditable="true"
                                data-row="${rowIdx + 1}"
                                data-col="${col}"
                                style="${modifiedStyle}"
                                onblur="handleCellEdit(this, ${rowIdx + 1}, ${col})"
                                title="${cellValue}">${cellValue}</td>`;
                }
            } catch (rowError) {
                console.error(`[ARCtrl] Error rendering row ${rowIdx}:`, rowError);
                // Fill with empty cells if row fails
                for (let col = 1; col <= colCount; col++) {
                    html += `<td contenteditable="true"></td>`;
                }
            }

            html += '</tr>';
        }

        html += '</tbody></table>';

        // Add info about truncation if applicable
        if (rows.length > 500 || maxCols > 50) {
            html += `
                <div class="excel-info mt-2">
                    <small class="text-muted">
                        Showing ${Math.min(rowCount, 500)} of ${rows.length} rows,
                        ${Math.min(colCount, 50)} of ${maxCols} columns
                    </small>
                </div>
            `;
        }

    } catch (error) {
        console.error('[ARCtrl] Error rendering FsWorksheet:', error);
        console.error('[ARCtrl] Error stack:', error.stack);
        html += `<p class="text-danger">Error rendering worksheet: ${error.message}</p>`;
        html += `<pre class="text-muted">${error.stack}</pre>`;
    }

    html += '</div>';
    return html;
}

function renderExcelPreview(container, workbook) {
    const worksheets = workbook.worksheets;

    let html = '<div class="excel-preview">';

    // Add Save + Diff vs. HEAD buttons
    html += '<div class="mb-3"><button class="btn btn-primary btn-sm" onclick="saveExcelFile()">💾 Save Excel File</button><button class="btn btn-outline-secondary btn-sm ms-2" onclick="showFileDiffVsHead()">🔍 Diff vs. HEAD</button></div><div id="head-diff-panel" class="mb-3" style="display:none;"></div>';

    // Add sheet tabs if multiple sheets
    if (worksheets.length > 1) {
        html += '<div class="sheet-tabs mb-3">';
        worksheets.forEach((sheet, index) => {
            const isActive = index === currentActiveSheet;
            html += `
                <button class="sheet-tab ${isActive ? 'active' : ''}"
                        onclick="switchExcelSheet(${index})"
                        data-sheet-index="${index}">
                    ${sheet.name || `Sheet ${index + 1}`}
                </button>
            `;
        });
        html += '</div>';
    }

    // Render current sheet
    html += '<div class="excel-sheet-container">';
    html += renderExcelSheet(worksheets[currentActiveSheet]);
    html += '</div>';

    html += '</div>';
    container.innerHTML = html;
}

function renderExcelSheet(worksheet) {
    if (!worksheet) {
        return '<p>Empty worksheet</p>';
    }

    let html = '<div class="excel-sheet">';

    // Use ExcelJS API - calculate actual dimensions
    const actualRowCount = worksheet.actualRowCount || worksheet.rowCount || 0;
    const actualColCount = worksheet.actualColumnCount || worksheet.columnCount || 0;

    // If truly empty, show message
    if (actualRowCount === 0 && actualColCount === 0) {
        return '<p>Empty worksheet - no data found</p>';
    }

    const rowCount = Math.min(Math.max(actualRowCount, 1), 500);
    const colCount = Math.min(Math.max(actualColCount, 1), 50);

    // Create table
    html += '<table class="table table-bordered excel-table" id="excel-table-editable">';

    // Generate column headers (A, B, C, etc.)
    html += '<thead><tr><th style="width: 40px;">#</th>';
    for (let col = 1; col <= colCount; col++) {
        const colLetter = numberToExcelColumn(col);
        html += `<th style="min-width: 100px;">${colLetter}</th>`;
    }
    html += '</tr></thead><tbody>';

    // Generate rows using ExcelJS getRow() method
    for (let rowIdx = 1; rowIdx <= rowCount; rowIdx++) {
        html += `<tr><td class="row-header">${rowIdx}</td>`;

        const row = worksheet.getRow(rowIdx);

        for (let col = 1; col <= colCount; col++) {
            let cellValue = '';
            const cellKey = `${rowIdx}-${col}`;

            try {
                const cell = row.getCell(col);

                if (cell && cell.value !== null && cell.value !== undefined) {
                    if (typeof cell.value === 'object' && cell.value.result) {
                        cellValue = String(cell.value.result);
                    } else if (cell.value instanceof Date) {
                        cellValue = cell.value.toLocaleDateString();
                    } else if (typeof cell.value === 'object' && cell.value.richText) {
                        cellValue = cell.value.richText.map(t => t.text).join('');
                    } else {
                        cellValue = String(cell.value);
                    }
                }
            } catch (error) {
                // Silent fail for cell access
            }

            // Check if this cell has been edited
            const isModified = cellChanges[currentActiveSheet] && cellChanges[currentActiveSheet][cellKey];
            const modifiedStyle = isModified ? 'background-color: #fff3cd;' : '';

            html += `<td contenteditable="true"
                        data-row="${rowIdx}"
                        data-col="${col}"
                        style="${modifiedStyle}"
                        onblur="handleCellEdit(this, ${rowIdx}, ${col})"
                        title="${cellValue}">${cellValue}</td>`;
        }
        html += '</tr>';
    }

    html += '</tbody></table>';

    // Add info about truncation if applicable
    if (worksheet.rowCount > 500 || worksheet.columnCount > 50) {
        html += `
            <div class="excel-info mt-2">
                <small class="text-muted">
                    Showing ${Math.min(rowCount, 500)} of ${worksheet.rowCount} rows,
                    ${Math.min(colCount, 50)} of ${worksheet.columnCount} columns
                </small>
            </div>
        `;
    }

    html += '</div>';
    return html;
}

function numberToExcelColumn(num) {
    let result = '';
    while (num > 0) {
        num--;
        result = String.fromCharCode(65 + (num % 26)) + result;
        num = Math.floor(num / 26);
    }
    return result;
}

function switchExcelSheet(sheetIndex) {
    if (!currentWorkbook) return;

    currentActiveSheet = sheetIndex;
    console.log(`[Excel Preview] Switching to sheet ${sheetIndex}`);

    // Update active tab
    document.querySelectorAll('.sheet-tab').forEach((tab, index) => {
        tab.classList.toggle('active', index === sheetIndex);
    });

    // Re-render sheet content in all containers
    const sheetContainers = document.querySelectorAll('.excel-sheet-container');
    console.log(`[Excel Preview] Found ${sheetContainers.length} sheet container(s)`);

    sheetContainers.forEach(sheetContainer => {
        // Check if it's FsWorkbook (ARCtrl) or ExcelJS workbook
        if (currentIsaType && currentWorkbook.GetWorksheets) {
            // ARCtrl FsWorkbook
            const worksheets = currentWorkbook.GetWorksheets();
            console.log(`[Excel Preview] Rendering ARCtrl worksheet ${sheetIndex} with ${worksheets[sheetIndex].Rows.length} rows`);
            sheetContainer.innerHTML = renderFsWorksheet(worksheets[sheetIndex]);
        } else if (currentWorkbook.worksheets) {
            // ExcelJS workbook
            console.log(`[Excel Preview] Rendering ExcelJS worksheet ${sheetIndex}`);
            sheetContainer.innerHTML = renderExcelSheet(currentWorkbook.worksheets[sheetIndex]);
        }
    });
}

function handleCellEdit(cell, row, col) {
    const newValue = cell.textContent.trim();
    const cellKey = `${row}-${col}`;

    // Initialize sheet changes if needed
    if (!cellChanges[currentActiveSheet]) {
        cellChanges[currentActiveSheet] = {};
    }

    // Store the change
    cellChanges[currentActiveSheet][cellKey] = { row, col, value: newValue };

    // Visual feedback - highlight edited cell
    cell.style.backgroundColor = '#fff3cd';
}

async function saveExcelFile() {
    if (!currentWorkbook || !currentExcelFilePath) {
        alert('No Excel file loaded for saving');
        return;
    }

    try {
        console.log(`[Save] Saving ${currentIsaType ? 'ISA-' + currentIsaType : 'Excel'} file: ${currentExcelFilePath}`);

        if (currentIsaType && currentArcObject && window.Xlsx) {
            // Use ARCtrl to save ISA files
            await saveIsaFileWithArctrl();
        } else {
            // Use ExcelJS to save generic Excel files
            await saveExcelFileWithExcelJS();
        }

        // Clear changes tracking
        cellChanges = {};

        // Show success message
        alert(`${currentIsaType ? 'ISA file' : 'Excel file'} saved successfully!`);

        // Reload preview to show saved state
        const container = document.getElementById('preview-content');
        await previewExcelFile(currentExcelFilePath, container);

    } catch (error) {
        console.error('Error saving Excel file:', error);
        alert('Error saving file: ' + error.message);
    }
}

/**
 * Apply pending cell edits onto an ARCtrl FsWorkbook using its indexed SetValueAt API.
 */
function applyArctrlCellChanges(wb, changesBySheet) {
    const worksheets = Array.from((wb && wb.GetWorksheets && wb.GetWorksheets()) || []);
    for (const [sheetIndex, changes] of Object.entries(changesBySheet || {})) {
        const ws = worksheets[parseInt(sheetIndex, 10)];
        if (!ws) continue;
        const rows = Array.from(ws.Rows || []);
        for (const ch of Object.values(changes || {})) {
            const rowObj = rows[ch.row - 1];
            const rowNum = (rowObj && rowObj.Index) ? rowObj.Index : ch.row;
            ws.SetValueAt(ch.value, rowNum, ch.col);
        }
        if (typeof ws.RescanRows === 'function') {
            ws.RescanRows();
        }
    }
}

/**
 * Save ISA file using ARCtrl - applies cell changes and preserves ISA structure
 */
async function saveIsaFileWithArctrl() {
    console.log('[ARCtrl] Saving ISA file with ARCtrl');

    applyArctrlCellChanges(currentWorkbook, cellChanges);

    // Write FsWorkbook back to memfs using Xlsx.toFile
    await window.Xlsx.toFile(currentExcelFilePath, currentWorkbook);
    console.log(`[ARCtrl] Successfully saved ISA file to: ${currentExcelFilePath}`);
}

/**
 * Save generic Excel file using ExcelJS
 */
async function saveExcelFileWithExcelJS() {
    console.log('[ExcelJS] Saving Excel file with ExcelJS');

    // Apply all cell changes to the ExcelJS workbook
    for (const [sheetIndex, changes] of Object.entries(cellChanges)) {
        const worksheet = currentWorkbook.worksheets[parseInt(sheetIndex)];
        if (!worksheet) continue;

        for (const [cellKey, change] of Object.entries(changes)) {
            const cell = worksheet.getRow(change.row).getCell(change.col);
            cell.value = change.value;
        }
    }

    // Generate updated Excel file
    const buffer = await currentWorkbook.xlsx.writeBuffer();
    const uint8Array = new Uint8Array(buffer);

    // Write back to memfs
    fs.writeFileSync(currentExcelFilePath, uint8Array);
    console.log(`[ExcelJS] Successfully saved Excel file to: ${currentExcelFilePath}`);
}

function findArcRepoRoot(filePath) {
    const clean = String(filePath || '').replace(/\/+$/, '');
    const parts = clean.split('/').filter(Boolean);
    for (let i = parts.length - 1; i >= 1; i--) {
        const candidate = (clean.startsWith('/') ? '/' : '') + parts.slice(0, i).join('/');
        try {
            if (fs.existsSync(`${candidate}/.git`)) {
                return {
                    gitRoot: candidate.replace(/^\.\//, ''),
                    relPath: parts.slice(i).join('/')
                };
            }
        } catch (_) {}
    }
    return null;
}

async function buildCurrentExcelSnapshot() {
    if (!window.Elab2ArcSync) return null;
    if (currentIsaType && currentWorkbook && window.Xlsx) {
        const bytes = await window.Xlsx.toXlsxBytes(currentWorkbook);
        const cloneWb = await window.Xlsx.fromXlsxBytes(bytes);
        applyArctrlCellChanges(cloneWb, cellChanges);
        let arcObj = currentArcObject;
        if (window.arctrl?.XlsxController) {
            if (currentIsaType === 'assay') arcObj = window.arctrl.XlsxController.Assay.fromFsWorkbook(cloneWb);
            else if (currentIsaType === 'study') arcObj = window.arctrl.XlsxController.Study.fromFsWorkbook(cloneWb)[0];
            else if (currentIsaType === 'investigation') arcObj = window.arctrl.XlsxController.Investigation.fromFsWorkbook(cloneWb);
        }
        return Elab2ArcSync.extractIsaSnapshot(cloneWb, arcObj, currentIsaType);
    }
    if (currentWorkbook && currentWorkbook.worksheets) {
        const buf = await currentWorkbook.xlsx.writeBuffer();
        const cloneWb = new ExcelJS.Workbook();
        await cloneWb.xlsx.load(buf);
        for (const [sheetIndex, changes] of Object.entries(cellChanges)) {
            const ws = cloneWb.worksheets[parseInt(sheetIndex, 10)];
            if (!ws) continue;
            for (const ch of Object.values(changes)) {
                ws.getRow(ch.row).getCell(ch.col).value = ch.value;
            }
        }
        return Elab2ArcSync.extractExcelJsSnapshot(cloneWb);
    }
    return null;
}

window.showFileDiffVsHead = async function () {
    const panel = document.getElementById('head-diff-panel');
    if (!panel || !window.Elab2ArcSync || !window.git) return;
    if (panel.style.display === 'block') {
        panel.style.display = 'none';
        return;
    }
    panel.style.display = 'block';
    panel.innerHTML = '<div class="text-muted small">Comparing with last committed version (HEAD)...</div>';
    try {
        const targetPath = currentPreviewFile || currentExcelFilePath;
        const loc = findArcRepoRoot(targetPath);
        if (!loc || !loc.relPath) {
            panel.innerHTML = '<div class="alert alert-info py-2 small mb-0">File is outside a cloned ARC Git repository.</div>';
            return;
        }
        let headBlob;
        try {
            const oid = await window.git.resolveRef({ fs, dir: loc.gitRoot, ref: 'HEAD' });
            headBlob = (await window.git.readBlob({ fs, dir: loc.gitRoot, oid, filepath: loc.relPath })).blob;
        } catch (_) {
            panel.innerHTML = '<div class="alert alert-info py-2 small mb-0">New file — not present in HEAD yet.</div>';
            return;
        }

        if (isExcelFile((targetPath.split('.').pop() || '').toLowerCase())) {
            let prevSnap = null;
            if (currentIsaType && window.Xlsx) {
                const headWb = await window.Xlsx.fromXlsxBytes(headBlob);
                let headObj = null;
                if (window.arctrl?.XlsxController) {
                    if (currentIsaType === 'assay') headObj = window.arctrl.XlsxController.Assay.fromFsWorkbook(headWb);
                    else if (currentIsaType === 'study') headObj = window.arctrl.XlsxController.Study.fromFsWorkbook(headWb)[0];
                    else if (currentIsaType === 'investigation') headObj = window.arctrl.XlsxController.Investigation.fromFsWorkbook(headWb);
                }
                prevSnap = Elab2ArcSync.extractIsaSnapshot(headWb, headObj, currentIsaType);
            } else {
                const headWb = new ExcelJS.Workbook();
                await headWb.xlsx.load(headBlob.buffer.slice(headBlob.byteOffset, headBlob.byteOffset + headBlob.byteLength));
                prevSnap = Elab2ArcSync.extractExcelJsSnapshot(headWb);
            }
            const currSnap = await buildCurrentExcelSnapshot();
            panel.innerHTML = Elab2ArcSync.renderIsaDiffHtml(Elab2ArcSync.diffIsa(prevSnap, currSnap));
        } else if (targetPath.toLowerCase().endsWith('.json')) {
            const headObj = JSON.parse(new TextDecoder('utf-8').decode(headBlob));
            const editor = document.getElementById('text-editor');
            const currObj = JSON.parse(editor ? editor.value : fs.readFileSync(targetPath, 'utf8'));
            panel.innerHTML = Elab2ArcSync.renderJsonDiffHtml(Elab2ArcSync.diffJson(headObj, currObj));
        }
    } catch (err) {
        console.error('[Diff vs HEAD] Failed:', err);
        panel.innerHTML = `<div class="alert alert-danger py-2 small mb-0">Diff failed: ${String(err.message || err).replace(/[<>&]/g, '')}</div>`;
    }
};

// Offcanvas Functions
function showOffcanvasPreview() {
    if (!currentPreviewFile) return;

    const sideContainer = document.getElementById('preview-content');
    const offcanvasContent = document.getElementById('offcanvas-content');
    const offcanvasTitle = document.getElementById('offcanvas-title');
    if (!sideContainer || !offcanvasContent || !offcanvasTitle) return;

    offcanvasTitle.textContent = document.getElementById('preview-title')?.textContent || currentPreviewFile.split('/').pop();
    offcanvasContent.innerHTML = sideContainer.innerHTML;

    // Preserve live textarea content when expanding to offcanvas
    const sideEditor = sideContainer.querySelector('#text-editor');
    const offEditor = offcanvasContent.querySelector('#text-editor');
    if (sideEditor && offEditor) {
        offEditor.value = sideEditor.value;
        offEditor.addEventListener('input', () => { sideEditor.value = offEditor.value; });
    }

    // Re-bind agentic card action buttons inside offcanvas clone
    const offGraphBtn = offcanvasContent.querySelector('#explorerOpenProcessGraphBtn');
    if (offGraphBtn && explorerLastParsedAgenticJson) {
        offGraphBtn.addEventListener('click', () => {
            const off = bootstrap.Offcanvas.getInstance(document.getElementById('preview-offcanvas'));
            if (off) off.hide();
            if (typeof window.openLlmProcessGraphFromData === 'function') {
                window.openLlmProcessGraphFromData(explorerLastParsedAgenticJson, currentPreviewFile.split('/').pop());
            }
        });
    }
    const offFairBtn = offcanvasContent.querySelector('#explorerCardFairBtn');
    if (offFairBtn) {
        offFairBtn.addEventListener('click', () => {
            const off = bootstrap.Offcanvas.getInstance(document.getElementById('preview-offcanvas'));
            if (off) off.hide();
            if (window.triggerExplorerFairAudit) window.triggerExplorerFairAudit();
        });
    }
    const offSyncBtn = offcanvasContent.querySelector('#explorerCardSyncBtn');
    if (offSyncBtn) {
        offSyncBtn.addEventListener('click', () => {
            const off = bootstrap.Offcanvas.getInstance(document.getElementById('preview-offcanvas'));
            if (off) off.hide();
            if (window.triggerExplorerCheckChanges) window.triggerExplorerCheckChanges();
        });
    }

    // Show navigation if it's an Excel file with multiple sheets
    const navigation = document.getElementById('preview-navigation');
    if (currentWorkbook && currentWorkbook.worksheets && currentWorkbook.worksheets.length > 1) {
        navigation.style.display = 'block';
        renderSheetNavigation();
    } else if (navigation) {
        navigation.style.display = 'none';
        navigation.innerHTML = '';
    }

    const offcanvas = bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('preview-offcanvas'));
    offcanvas.show();
}

function showCompactPreview() {
    // Hide the offcanvas and show the side panel
    const offcanvas = bootstrap.Offcanvas.getInstance(document.getElementById('preview-offcanvas'));
    if (offcanvas) {
        offcanvas.hide();
    }

    // Ensure side panel is visible
    if (currentPreviewFile) {
        const previewPanel = document.getElementById('preview-panel');
        const mainContent = document.querySelector('.main-content');
        previewPanel.style.display = 'flex';
        mainContent.classList.add('with-preview');
    }
}

function renderSheetNavigation() {
    if (!currentWorkbook || !currentWorkbook.worksheets) return;

    const navigation = document.getElementById('preview-navigation');
    let html = '<div class="sheet-tabs">';

    currentWorkbook.worksheets.forEach((sheet, index) => {
        const isActive = index === currentActiveSheet;
        html += `
            <button class="sheet-tab ${isActive ? 'active' : ''}"
                    onclick="switchExcelSheetOffcanvas(${index})"
                    data-sheet-index="${index}">
                ${sheet.name || `Sheet ${index + 1}`}
            </button>
        `;
    });

    html += '</div>';
    navigation.innerHTML = html;
}

function switchExcelSheetOffcanvas(sheetIndex) {
    currentActiveSheet = sheetIndex;

    // Update both side panel and offcanvas
    if (currentWorkbook) {
        // Update side panel
        const sideSheetContainer = document.querySelector('#preview-content .excel-sheet-container');
        if (sideSheetContainer) {
            sideSheetContainer.innerHTML = renderExcelSheet(currentWorkbook.worksheets[sheetIndex]);
        }

        // Update offcanvas
        const offcanvasSheetContainer = document.querySelector('#offcanvas-content .excel-sheet-container');
        if (offcanvasSheetContainer) {
            offcanvasSheetContainer.innerHTML = renderExcelSheet(currentWorkbook.worksheets[sheetIndex]);
        }

        // Update navigation
        renderSheetNavigation();

        // Update side panel tabs too
        document.querySelectorAll('.sheet-tab').forEach((tab, index) => {
            tab.classList.toggle('active', index === sheetIndex);
        });
    }
}

// Enhanced File Type Detection
function getFileIcon(extension) {
    const iconMap = {
        // Text files
        'txt': '📝',
        'md': '📝',
        'rtf': '📝',

        // Images
        'jpg': '🖼️',
        'jpeg': '🖼️',
        'png': '🖼️',
        'gif': '🖼️',
        'bmp': '🖼️',
        'svg': '🖼️',
        'webp': '🖼️',
        'ico': '🖼️',

        // Tables and data
        'csv': '📊',
        'tsv': '📊',
        'xlsx': '📊',
        'xls': '📊',

        // Documents
        'pdf': '📕',
        'doc': '📄',
        'docx': '📄',
        'odt': '📄',
        'ppt': '📑',
        'pptx': '📑',

        // Archives
        'zip': '📦',
        'rar': '📦',
        'tar': '📦',
        'gz': '📦',
        '7z': '📦',

        // Code
        'js': '⚙️',
        'html': '🌐',
        'css': '🎨',
        'json': '🔧',
        'xml': '🔧',
        'py': '🐍',
        'java': '☕',
        'cpp': '⚡',
        'c': '⚡',
        'php': '🐘',
        'rb': '💎',
        'go': '🐹',
        'sql': '🗃️',

        // Media
        'mp3': '🎵',
        'wav': '🎵',
        'flac': '🎵',
        'ogg': '🎵',
        'mp4': '🎬',
        'avi': '🎬',
        'mov': '🎬',
        'webm': '🎬',

        // Other
        'log': '📋',
        'cfg': '⚙️',
        'conf': '⚙️',
        'ini': '⚙️',
        'yml': '⚙️',
        'yaml': '⚙️'
    };

    return iconMap[extension] || '📄';
}

// Existing buildTree and refreshTree functions remain but ensure they sync with main area

// =============================================================================
// FILE SYSTEM PATH UTILITIES
// =============================================================================

// Note: MEMfsGUI1006.js loads before elab2arc-core1006c.js, so we need local definitions
// Normalize path separators to forward slashes
function normalizePathSeparators(str) {
    const path = require('path');
    const normalizedPath = path.normalize(str);
    return normalizedPath.replace(/\\/g, '/');
}

// Get directory name from path (like path.dirname)
function memfsPathDirname(filePath) {
    if (typeof filePath !== 'string') filePath = String(filePath);
    if (filePath === '') return '.';

    // Remove trailing slashes (except if path is all slashes)
    let len = filePath.length;
    while (len > 0 && filePath[len - 1] === '/') len--;
    if (len === 0) return '/'; // Handle root path

    const normalized = filePath.slice(0, len);
    const lastSlashIndex = normalized.lastIndexOf('/');

    if (lastSlashIndex === -1) {
        // No directory separators found
        return (normalized === '.' || normalized === '..') ? normalized : '.';
    }

    // Slice to last slash and remove trailing slashes from the result
    let result = normalized.slice(0, lastSlashIndex);
    len = result.length;
    while (len > 0 && result[len - 1] === '/') len--;

    return len === 0 ? '/' : result.slice(0, len);
}

// Join path segments (like path.join)
function memfsPathJoin(...segments) {
    // Filter out empty/null segments and join with '/'
    const joined = segments.filter(s => s != null && s !== '').join('/');

    // Split into components and normalize
    const stack = [];
    joined.split('/').forEach(segment => {
        if (segment === '.' || segment === '') return; // Skip no-ops
        if (segment === '..') {
            // Handle parent directory (if not at root)
            if (stack.length > 0 && stack[stack.length - 1] !== '') stack.pop();
        } else {
            stack.push(segment);
        }
    });

    // Rebuild path and remove trailing slash (except for root)
    let normalized = stack.join('/');
    if (normalized.endsWith('/') && normalized !== '') {
        normalized = normalized.slice(0, -1);
    }

    // Handle absolute paths
    const isAbsolute = joined.startsWith('/');
    return isAbsolute ? `/${normalized}` : normalized || '.';
}

// Read directory contents (async)
async function readDirectory(dir) {
    try {
        const entries = fs.readdirSync(dir);
        return entries;
    } catch (error) {
        console.error('Error reading directory:', error);
        return [];
    }
}

// Get directory structure for UI display
function getDirectoryStructure(gitSubfolder = '') {
    // Clean and analyze the path
    const cleanPath = gitSubfolder.replace(/^\/+|\/+$/g, '');

    if (!cleanPath) {
        return {
            isValid: false,
            type: 'root',
            message: 'Please select a folder from the file browser'
        };
    }

    const parts = cleanPath.split('/').filter(p => p);

    // Check what level we're at
    if (parts.length === 0) {
        return {
            isValid: false,
            type: 'root',
            message: 'Root level selected. Please select a folder (assays/studies/workflows)'
        };
    }

    const firstLevel = parts[0].toLowerCase();
    const secondLevel = parts[1] || null;

    // Determine structure type
    if (firstLevel === 'assays' || firstLevel === 'studies' || firstLevel === 'workflows') {
        if (!secondLevel) {
            // Selected the container folder itself
            return {
                isValid: true,
                type: 'container',
                container: firstLevel,
                message: `Will create new item in ${firstLevel}/`,
                targetPath: cleanPath
            };
        } else {
            // Selected a specific assay/study/workflow
            return {
                isValid: true,
                type: 'specific',
                container: firstLevel,
                itemName: secondLevel,
                message: `Will add to existing: ${firstLevel}/${secondLevel}`,
                targetPath: cleanPath
            };
        }
    } else {
        // Not a standard ARC folder
        return {
            isValid: false,
            type: 'invalid',
            message: 'Please select a folder inside assays/, studies/, or workflows/'
        };
    }
}

// Set target path in UI
function setTargetPath(path) {
    const targetPathInput = document.getElementById("targetPath");
    if (targetPathInput) {
        // Normalize the path
        const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
        targetPathInput.value = normalized;

        // Analyze and show feedback
        const structure = getDirectoryStructure(normalized);

        // Update UI feedback
        const feedbackElement = document.getElementById("pathFeedback");
        if (feedbackElement) {
            if (structure.isValid) {
                feedbackElement.className = "alert alert-success mt-2";
                feedbackElement.textContent = `✓ ${structure.message}`;
                targetPathInput.classList.add("is-valid");
                targetPathInput.classList.remove("is-invalid");
            } else {
                feedbackElement.className = "alert alert-warning mt-2";
                feedbackElement.textContent = structure.message;
                targetPathInput.classList.remove("is-valid");
                targetPathInput.classList.add("is-invalid");
            }
        }
    }
}