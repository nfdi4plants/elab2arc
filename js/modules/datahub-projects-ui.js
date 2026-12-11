/**
 * DataHUB / GitLab & GitHub Projects UI Controller.
 * Extracted from elab2arc-core20260504.js: handles API connection probing,
 * paginated repo listing, ARC creation, cloning / re-cloning, and ZIP export.
 *
 * Exposes `window.Elab2ArcDatahubProjectsUI` and binds the global handlers:
 *   updateARCList, checkGitLabConnection, fetchUser, createNewArc, createGitLabRepo,
 *   updateGitLabProjectDescription, projectListRowHtml, initProjectListButtons,
 *   fetchUserProjects, cloneARC, cloneARCWithLoading, recloneCurrentARC, downloadARCAsZip.
 */
(function (root) {
  'use strict';

  let deps = {};

  function getFs() {
    return deps.getFs ? deps.getFs() : root.FS?.fs;
  }

  function getGit() {
    return deps.getGit ? deps.getGit() : root.git;
  }

  function escapeHtml(s) {
    if (root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(s);
    }
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function sanitizeArcProjectSlug(rawName) {
    return String(rawName || '')
      .trim()
      .replace(/[^a-zA-Z0-9_\-.]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[\-._]+|[\-._]+$/g, '')
      .replace(/\.(git|atom)$/i, '')
      .replace(/^[\-._]+|[\-._]+$/g, '');
  }

  function sanitizeGitLabDescription(rawDesc, projectName) {
    const cleaned = String(rawDesc || '')
      .replace(/^#+\s*/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.includes('[Your Project Title]')) {
      return `ARC repository "${projectName}" created with elab2ARC.`;
    }
    return cleaned.slice(0, 250);
  }

  function isProjectOrGroupBotToken(username) {
    if (typeof deps.isGitHubHost === 'function' && deps.isGitHubHost()) return false;
    return typeof username === 'string' && /^(project|group)_\d+_bot_/.test(username);
  }

  function extractProjectIdFromUrl(url) {
    try {
      const parts = String(url || '').split('/');
      return parts[parts.length - 1] || 'unknown';
    } catch (_) {
      return 'unknown';
    }
  }

  function formatBytes(bytes) {
    return root.Elab2ArcGitCommitPush ? root.Elab2ArcGitCommitPush.formatBytes(bytes) : `${bytes} Bytes`;
  }

  async function fetchUser(accessToken) {
    try {
      const targetUrl = deps.getDatahubAPIURL() + '/user';
      const response = await deps.fetchWithProxyFallback(targetUrl, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${accessToken}` }
      });
      if (response.status == 401) {
        deps.getLoadingModal?.()?.hide();
        throw new Error(' Unauthorized, the DataHUB token is wrong or expired. Or a project-token has been used for step by step conversion. Please use a personal-token with correct rights ');
      } else if (response.status >= 400 && response.status < 500) {
        throw new Error(' Unauthorized, the DataHUB token is wrong or expired. Or a project-token has been used for step by step conversion. Please use a personal-token with correct rights  ');
      } else if (response.status >= 500 && response.status < 600) {
        throw new Error('Bad response from server, please check the availability of the server. ');
      }

      const userJSON = await response.json();
      if (deps.isGitHubHost()) {
        userJSON.username = userJSON.login;
        userJSON.commit_email = userJSON.email || `${userJSON.id}+${userJSON.login}@users.noreply.github.com`;
        userJSON.name = userJSON.name || userJSON.login;
      }
      root.userId = userJSON;
      return userJSON;
    } catch (error) {
      if (error && error.message && error.message.includes('Unauthorized')) {
        deps.handleUnauthorized401?.('datahub');
      } else {
        deps.showErrorToast?.(error?.message || error);
      }
    }
  }

  async function fetchPaginatedRepos(buildPageUrl, accessToken, perPage = 100, maxPages = 20) {
    const items = [];
    for (let page = 1; page <= maxPages; page++) {
      const pageResponse = await deps.fetchWithProxyFallback(buildPageUrl(page, perPage), {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${accessToken}` }
      });
      if (pageResponse.status >= 400 && pageResponse.status < 600) {
        throw new Error('Bad response from server, please check the availability of the server');
      }
      const pageItems = await pageResponse.json();
      items.push(...pageItems);
      if (pageItems.length < perPage) break;
    }
    return items;
  }

  function projectListRowHtml(project, index) {
    const name = escapeHtml(project.name);
    const repoUrl = escapeHtml(project.http_url_to_repo);
    const webUrl = typeof deps.safeHttpUrl === 'function' ? deps.safeHttpUrl(project.web_url) : '';
    const nameCell = webUrl
      ? `<a href="${escapeHtml(webUrl)}" target="_blank" rel="noopener noreferrer">${name}</a>`
      : name;
    const viewCell = webUrl
      ? `<a href="${escapeHtml(webUrl)}" target="_blank" rel="noopener noreferrer">View</a>`
      : 'View';
    return `
      <tr class="arc-project-row">
        <th scope="row" class="arc-col-num" data-label="#">${index}</th>
        <td class="arc-col-name" data-label="Repo Name">${nameCell}</td>
        <td class="arc-col-link" data-label="Link">${viewCell}</td>
        <td class="arc-col-actions" data-label="Target Directory">
          <div class="arc-row-actions" role="group" aria-label="Target ARC directory actions">
            <button type="button" data-action="select-assay" data-name="${name}" data-url="${repoUrl}" class="btn btn-success btn-sm">
             Select assay
            </button>
            <button type="button" data-action="select-study" data-name="${name}" data-url="${repoUrl}" class="btn btn-success btn-sm">
             Select study
            </button>
            <button type="button" data-action="clone-arc" data-name="${name}" data-url="${repoUrl}"
                    class="btn btn-success btn-sm clone-arc-btn btn-loading-state"
                    id="clone-arc-btn-${escapeHtml(project.id)}"
                    title="Clone ARC and select target folder for conversion">
              <span class="btn-content">📂 Select a specific ARC folder</span>
              <span class="btn-loading d-none btn-loading-content">
                <div class="btn-spinner"></div>
                Cloning ARC...
              </span>
            </button>
          </div>
        </td>
      </tr>
    `;
  }

  function onProjectListClick(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    const name = button.dataset.name != null ? button.dataset.name : '';
    const url = button.dataset.url != null ? button.dataset.url : '';

    if (action === 'select-assay' || action === 'select-study') {
      const folder = action === 'select-assay' ? 'assays' : 'studies';
      const targetPath = `${name}/${folder}`;
      const arcLabel = action === 'select-assay' ? name : `${name}/studies`;
      if (typeof root.commitUnifiedArcSelection === 'function') {
        root.commitUnifiedArcSelection({
          arcName: name,
          gitUrl: url,
          webUrl: url ? url.replace(/\.git$/, '') : '',
          targetPath,
          arcLabel,
          source: 'project-list'
        });
      } else {
        deps.notifyArcSelectionChanged?.(url || name);
        deps.setTargetPath?.(targetPath);
        if (root.Elab2ArcState && root.Elab2ArcState.defaultState) {
          root.Elab2ArcState.defaultState.setArcTarget({ gitUrl: url, arcInfo: arcLabel, targetPath });
        } else {
          const glEl = document.getElementById('gitlabInfo');
          const arcEl = document.getElementById('arcInfo');
          if (glEl) glEl.textContent = url;
          if (arcEl) arcEl.textContent = arcLabel;
        }
      }
      if (typeof root.syncSideBySideArcPaneForSelection === 'function') {
        root.syncSideBySideArcPaneForSelection(name, url);
      }
    } else if (action === 'clone-arc') {
      if (typeof root.commitUnifiedArcSelection === 'function') {
        root.commitUnifiedArcSelection({
          arcName: name,
          gitUrl: url,
          webUrl: url ? url.replace(/\.git$/, '') : '',
          targetPath: `${name}/assays`,
          arcLabel: name,
          source: 'project-list-clone'
        });
      } else {
        deps.notifyArcSelectionChanged?.(url || name);
      }
      const cloneFn = typeof root.cloneARCWithLoading === 'function' ? root.cloneARCWithLoading : cloneARCWithLoading;
      cloneFn(url, name);
    }
  }

  function initProjectListButtons() {
    const table = document.getElementById('userProjectsTable');
    if (!table || table.dataset.projectListBound === 'true') return;
    table.dataset.projectListBound = 'true';
    table.addEventListener('click', onProjectListClick);
  }

  async function fetchUserProjects(userId, accessToken, apiParameter = '?per_page=100&order_by=id&sort=desc&membership=true') {
    try {
      const isGitHub = deps.isGitHubHost();
      let rawProjects;
      if (isGitHub) {
        rawProjects = await fetchPaginatedRepos(
          (page, perPage) => `${deps.getDatahubAPIURL()}/user/repos?per_page=${perPage}&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`,
          accessToken
        );
        const searchTerm = new URLSearchParams(apiParameter).get('search');
        if (searchTerm) {
          const needle = searchTerm.toLowerCase();
          rawProjects = rawProjects.filter(r =>
            (r.name || '').toLowerCase().includes(needle) ||
            (r.full_name || '').toLowerCase().includes(needle)
          );
        }
      } else {
        rawProjects = await fetchPaginatedRepos(
          (page) => `${deps.getDatahubAPIURL()}/projects${apiParameter}&page=${page}`,
          accessToken
        );
      }

      const projects = isGitHub ? rawProjects.map(deps.mapGitHubRepoToProject) : rawProjects;
      root.userProjects = projects;

      const rows = [];
      let newIndex = 0;
      const canCreateArc = !(root.userId && isProjectOrGroupBotToken(root.userId.username));
      if (canCreateArc) {
        rows.push(`
          <tr class="arc-new-row">
            <th scope="row" class="arc-col-num">New ARC</th>
            <td class="arc-col-name"><input type="text" class="form-control" id="projectnameInput" placeholder="Project Name" aria-label="Projectname"></td>
            <td class="arc-col-link arc-cell-empty"></td>
            <td class="arc-col-actions">
              <div class="arc-row-actions arc-new-actions" role="group" aria-label="Create new ARC">
               <input type="text" class="form-control d-none" id="descriptionInput" value="An ARC created by elab2arc tool" placeholder="Project Name" aria-label="Projectname">
               <button class="btn btn btn-outline-primary" onclick="createNewArc()"> Create a new ARC </button>
              </div>
            </td>
          </tr>
        `);
      }
      projects.forEach((project) => {
        if (project.name && project.name.includes('deletion_scheduled')) return;
        if (project.name) {
          newIndex += 1;
          rows.push(projectListRowHtml(project, newIndex));
        }
      });

      const tableEl = document.getElementById('userProjectsTable');
      if (tableEl) tableEl.innerHTML = rows.join('');
      if (typeof root.syncSideBySideArcSelector === 'function') {
        root.syncSideBySideArcSelector();
      }
      initProjectListButtons();
      try {
        root.dispatchEvent(new CustomEvent('elab2arc:projects-rendered', { detail: { count: newIndex } }));
      } catch (_) {}
    } catch (error) {
      deps.showErrorToast?.(error?.message || error);
    }
  }

  async function updateARCList(search) {
    const { datahubtoken } = await deps.getParameters();
    const id = await fetchUser(datahubtoken);
    const apiParameter = '?per_page=100&order_by=id&sort=desc&membership=true&search_namespaces=true&search=' + (search ?? '');
    if (id) {
      await fetchUserProjects(id.username, datahubtoken, apiParameter);
      const checkEl = document.getElementById('arcCheck');
      if (checkEl) checkEl.innerHTML = '&#127760;';
      console.log('✅ Successfully connected to DataHUB API');
      return true;
    }
    console.error('🚨 DataHUB API can be accessed but the user information could not be fetched. Please check your credentials.');
  }

  async function checkGitLabConnection() {
    const run = (async () => {
      const { datahubtoken } = await deps.getParameters();
      if (!datahubtoken) return false;

      if (deps.isGitHubHost()) {
        try {
          const id = await fetchUser(datahubtoken);
          if (id) {
            await fetchUserProjects(id.username, datahubtoken);
            const checkEl = document.getElementById('arcCheck');
            if (checkEl) checkEl.innerHTML = '&#127760;';
            console.log('✅ Successfully connected to GitHub API');
            return true;
          }
          console.error('🚨 GitHub API can be accessed but the user information could not be fetched. Please check your credentials.');
          return false;
        } catch (error) {
          const checkEl = document.getElementById('arcCheck');
          if (checkEl) checkEl.innerHTML = '&#128680;';
          console.error('🚨 Failed to connect to GitHub API:', error.message);
          return false;
        }
      }

      const targetUrl = deps.getDatahubAPIURL() + '/projects';
      try {
        const response = await deps.fetchWithProxyFallback(targetUrl, { method: 'GET' });
        console.log('GitLab API Status Code:', response.status);
        if (response.status === 404) {
          console.warn('⚠️ GitLab API endpoint not found (404)');
          return false;
        }
        if (response.ok) {
          const id = await fetchUser(datahubtoken);
          if (id) {
            await fetchUserProjects(id.username, datahubtoken);
            const checkEl = document.getElementById('arcCheck');
            if (checkEl) checkEl.innerHTML = '&#127760;';
            console.log('✅ Successfully connected to DataHUB API');
            return true;
          }
          console.error('🚨 DataHUB API can be accessed but the user information could not be fetched. Please check your credentials.');
          return;
        }
        const checkEl = document.getElementById('arcCheck');
        if (checkEl) checkEl.innerHTML = '&#10060;';
        console.error('❌ DataHUB API returned an error:', response.statusText);
        return false;
      } catch (error) {
        const checkEl = document.getElementById('arcCheck');
        if (checkEl) checkEl.innerHTML = '&#128680;';
        console.error('🚨 Failed to connect to DataHUB API:', error.message);
        return false;
      }
    })();

    root._arcProjectsLoadingPromise = run;
    try {
      return await run;
    } finally {
      if (root._arcProjectsLoadingPromise === run) root._arcProjectsLoadingPromise = null;
      root._arcProjectsLoadedOnce = true;
      if (typeof root.hydratePendingSideBySideArc === 'function') {
        root.hydratePendingSideBySideArc();
      }
    }
  }

  async function createGitLabRepo(projectName, projectDescription, accessToken) {
    try {
      const isGitHub = deps.isGitHubHost();
      const targetUrl = deps.getDatahubAPIURL() + (isGitHub ? '/user/repos' : '/projects');
      const slug = sanitizeArcProjectSlug(projectName);
      if (!slug) throw new Error('ARC name must contain at least one letter or digit.');
      const safeDescription = sanitizeGitLabDescription(projectDescription, slug);
      const body = isGitHub
        ? { name: slug, description: safeDescription, private: true, auto_init: true }
        : {
            name: slug,
            path: slug,
            description: safeDescription,
            visibility: 'private',
            initialize_with_readme: true,
            default_branch: 'main',
            lfs_enabled: true
          };

      const response = await deps.fetchWithProxyFallback(targetUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      });

      if (response.status >= 400) {
        let detailMsg = '';
        try {
          const rawErr = await response.text();
          try {
            const parsed = JSON.parse(rawErr);
            detailMsg = typeof parsed.message === 'string'
              ? parsed.message
              : JSON.stringify(parsed.message || parsed.error || parsed);
          } catch (_) {
            detailMsg = rawErr;
          }
        } catch (_) {
          detailMsg = response.statusText || '';
        }
        const permissionMessage = deps.describeTokenPermissionError?.(response.status, 'create a new ARC');
        const err = new Error(permissionMessage || `Error ${response.status}: ${detailMsg}`);
        err.isPermissionError = !!permissionMessage;
        throw err;
      }

      const created = await response.json();
      return isGitHub ? deps.mapGitHubRepoToProject(created) : created;
    } catch (error) {
      const toastMessage = error.isPermissionError
        ? error.message
        : 'ARC creation failed, please check if the name is unique. ' + (error.message || error);
      deps.showErrorToast?.(toastMessage);
      throw new Error(`Project creation failed: ${error.message}`);
    }
  }

  async function updateGitLabProjectDescription(projectPath, description, accessToken) {
    try {
      const isGitHub = deps.isGitHubHost();
      const targetUrl = isGitHub
        ? deps.getDatahubAPIURL() + '/repos/' + projectPath
        : deps.getDatahubAPIURL() + '/projects/' + encodeURIComponent(projectPath);
      const hostLabel = isGitHub ? 'GitHub' : 'GitLab';
      const response = await deps.fetchWithProxyFallback(targetUrl, {
        method: isGitHub ? 'PATCH' : 'PUT',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ description })
      });
      if (response.status >= 400) {
        const errorDetails = await response.json().catch(() => ({}));
        console.warn(`[${hostLabel}] Could not update project description:`, errorDetails.message || response.status);
        return false;
      }
      return true;
    } catch (error) {
      console.warn('[updateProjectDescription] Failed to update project description:', error.message);
      return false;
    }
  }

  async function cloneARC(http_url_to_repo, name) {
    deps.getLoadingModal?.()?.show();
    try {
      const fs = getFs();
      if (fs && name && !deps.cleanArcDirectory(fs, name) && typeof fs.existsSync === 'function' && fs.existsSync('./' + name)) {
        deps.deleteAll?.();
      }
      const token = document.getElementById('datahubToken')?.value || '';
      await deps.datahubClone(http_url_to_repo, name, token);
      const clonedKey = root.Elab2ArcStoreFactory?.normalizeArcKey
        ? root.Elab2ArcStoreFactory.normalizeArcKey(http_url_to_repo, name)
        : '';
      if (clonedKey) root._clonedArcKey = clonedKey;
      deps.refreshTree?.('./' + name);
      if (http_url_to_repo) {
        deps.setViewArcBtnState?.(true, String(http_url_to_repo).replace(/\.git$/, ''));
      }
    } catch (error) {
      console.error(error);
      throw error;
    } finally {
      deps.getLoadingModal?.()?.hide();
    }
  }

  async function createNewArcUnlocked() {
    try {
      deps.resetViewArcButton?.();
      deps.getLoadingModal?.()?.show();
      const rawInput = document.getElementById('projectnameInput')?.value || '';
      const projectName = sanitizeArcProjectSlug(rawInput);
      if (!projectName) {
        deps.showWarningToast?.('Please enter a valid ARC name (letters, numbers, hyphens, or underscores).');
        return;
      }
      const projectDescription = sanitizeGitLabDescription(deps.arcReadmeText || '', projectName);
      const username = root.userId.username;
      const accessToken = document.getElementById('datahubToken').value;
      const createdRepo = await createGitLabRepo(projectName, projectDescription, accessToken);
      const url = createdRepo?.http_url_to_repo || `${deps.getDatahubURL()}/${username}/${projectName}.git`;

      const bgSleep = (ms) => {
        const g = root && root.Elab2ArcBackgroundGuard;
        return (g && typeof g.sleep === 'function') ? g.sleep(ms) : new Promise((r) => setTimeout(r, ms));
      };
      const cloneBackoffsMs = [400, 800, 1500, 2500];
      let lastCloneErr = null;
      for (let attempt = 0; attempt <= cloneBackoffsMs.length; attempt++) {
        try {
          await cloneARC(url, projectName);
          lastCloneErr = null;
          break;
        } catch (cloneErr) {
          lastCloneErr = cloneErr;
          if (attempt < cloneBackoffsMs.length) {
            console.warn(`[createNewArc] Initial clone attempt ${attempt + 1} failed (${cloneErr.message || cloneErr}); retrying after ${cloneBackoffsMs[attempt]}ms...`);
            await bgSleep(cloneBackoffsMs[attempt]);
          }
        }
      }
      if (lastCloneErr) throw lastCloneErr;

      const fs = getFs();
      const git = getGit();
      const name = root.userId.name;
      const inv = root.arctrl.ArcInvestigation.init(projectName);
      inv.Title = projectName;
      inv.Description = '';
      inv.SubmissionDate = new Date().toISOString().split('T')[0];
      const nameParts = (name || '').split(' ');
      inv.Contacts = [root.Elab2ArcISA.createPerson({
        firstName: nameParts[0] || '',
        lastName: nameParts.slice(1).join(' ') || nameParts[0] || '',
        email: root.userId.commit_email || ''
      })];
      const newARC = root.arctrl.ARC.fromArcInvestigation(inv);

      await deps.arcWrite(projectName, newARC);
      fs.mkdirSync(projectName + '/.arc', { recursive: true });
      await fs.promises.writeFile(projectName + '/.arc/validation_packages.yml',
        'arc_specification: 2.0.0-draft\nvalidation_packages:\n  - name: invenio\n    version: 3.2.0\n');
      await fs.promises.writeFile(projectName + '/.arc/arc_summary.yml', '');
      await git.add({ fs, dir: projectName, filepath: '.' });

      await deps.commitPush(
        accessToken, url, 'elab2arcTool', '', projectName, projectName + '/',
        'N/A', 'Initial ARC setup', projectName, false, 0, '',
        'isa.investigation.xlsx', '', '', 0, 1, null
      );

      const newArcKey = root.Elab2ArcStoreFactory?.normalizeArcKey
        ? root.Elab2ArcStoreFactory.normalizeArcKey(url, projectName)
        : '';
      if (newArcKey) {
        deps.evictArcRepoCache?.(newArcKey);
        root._clonedArcKey = newArcKey;
        const newHeadOid = await deps.readLocalHeadOid(fs, projectName);
        if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
          root.Elab2ArcStore.getState().setArcSyncCache(newArcKey, {
            arcName: projectName,
            gitUrl: url,
            targetPath: `${projectName}/assays`,
            headOid: newHeadOid || 'INITIAL_ARC',
            rawRows: [],
            arcRecords: [],
            hasFullArcInventory: true,
            coversFullArc: true
          });
        }
      }
      if (typeof root.commitUnifiedArcSelection === 'function') {
        root.commitUnifiedArcSelection({
          arcName: projectName,
          gitUrl: url,
          webUrl: url ? url.replace(/\.git$/i, '') : '',
          targetPath: `${projectName}/assays`,
          arcLabel: projectName,
          source: 'create-new-arc'
        });
      } else if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
        root.Elab2ArcStore.getState().setArcTarget({
          name: projectName,
          gitUrl: url,
          webUrl: url ? url.replace(/\.git$/i, '') : '',
          targetPath: `${projectName}/assays`,
          targetMode: 'assays'
        });
      }
      await checkGitLabConnection();
      deps.showToast?.('ARC created successfully!', 'success', 5000);
    } catch (error) {
      console.error('Error creating new ARC:', error);
      deps.showErrorToast?.(`Failed to create new ARC: ${error.message || error}`, 10000);
    } finally {
      deps.getLoadingModal?.()?.hide();
    }
  }

  async function createNewArc() {
    const guard = root && root.Elab2ArcBackgroundGuard;
    if (guard && typeof guard.runWithBackgroundGuard === 'function') {
      return guard.runWithBackgroundGuard('create-new-arc', createNewArcUnlocked);
    }
    return createNewArcUnlocked();
  }

  async function cloneARCWithLoading(http_url_to_repo, name) {
    const projectId = extractProjectIdFromUrl(http_url_to_repo);
    const btn = document.getElementById(`clone-arc-btn-${projectId}`) || document.querySelector('.clone-arc-btn');
    if (!btn) {
      console.error('Clone button not found');
      return;
    }

    const fs = getFs();
    const btnContent = btn.querySelector('.btn-content');
    const btnLoading = btn.querySelector('.btn-loading');
    const arcKey = root.Elab2ArcStoreFactory?.normalizeArcKey
      ? root.Elab2ArcStoreFactory.normalizeArcKey(http_url_to_repo, name)
      : '';

    let alreadyCloned = Boolean(root.Elab2ArcWorkspace?.hasGitRepo(fs, name));
    if (alreadyCloned) {
      const token = (document.getElementById('datahubToken')?.value || '').trim();
      const headCheck = await deps.verifyLocalArcMatchesRemoteHead(fs, name, http_url_to_repo, token);
      if (headCheck.behind) {
        console.log('[Clone] Remote ARC has newer commits, re-cloning:', name);
        alreadyCloned = false;
      }
    }

    try {
      btnContent.classList.add('d-none');
      btnLoading.classList.remove('d-none');
      btn.disabled = true;

      if (alreadyCloned) {
        btnLoading.innerHTML = '<span>✅ Using local ARC</span>';
      } else {
        if (arcKey) deps.evictArcRepoCache?.(arcKey);
        await cloneARC(http_url_to_repo, name);
      }

      document.getElementById('gitlabInfo').textContent = http_url_to_repo;
      document.getElementById('arcInfo').textContent = name + '/';
      deps.setTargetPath?.(name + '/');
      if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
        root.Elab2ArcStore.getState().setArcTarget({
          name,
          gitUrl: http_url_to_repo,
          webUrl: http_url_to_repo ? String(http_url_to_repo).replace(/\.git$/i, '') : '',
          targetPath: name + '/assays'
        });
      }
      if (typeof root.scheduleArcSyncCheck === 'function') {
        root.scheduleArcSyncCheck({ checkFreshness: true });
      }
      deps.getFileExplorerModal?.()?.show();
    } catch (error) {
      console.error('ARC clone failed:', error);
      btnLoading.innerHTML = '<span style="color: #dc3545;">❌ Clone Failed</span>';
      setTimeout(() => { btnLoading.innerHTML = '<div class="btn-spinner"></div>Cloning ARC...'; }, 3000);
    } finally {
      setTimeout(() => {
        btnLoading.innerHTML = '<div class="btn-spinner"></div>Cloning ARC...';
        btnContent.classList.remove('d-none');
        btnLoading.classList.add('d-none');
        btn.disabled = false;
      }, 1000);
    }
  }

  async function recloneCurrentARC() {
    const url = document.getElementById('gitlabInfo')?.textContent || '';
    const name = (document.getElementById('arcInfo')?.textContent || '').replace(/\/$/, '').trim();
    if (!url || url.includes('Please select') || !name) {
      deps.showWarningToast?.('No ARC selected. Please select an ARC from the list first.');
      return;
    }

    const btn = document.getElementById('recloneArcBtn');
    const originalHTML = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '🔄 Cloning...'; }

    try {
      const arcKey = root.Elab2ArcStoreFactory?.normalizeArcKey
        ? root.Elab2ArcStoreFactory.normalizeArcKey(url, name)
        : '';
      if (arcKey) {
        deps.evictArcRepoCache?.(arcKey);
        if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
          root.Elab2ArcStore.getState().invalidateArcSyncCache(arcKey);
        }
      }
      await cloneARC(url, name);
      document.getElementById('gitlabInfo').textContent = url;
      document.getElementById('arcInfo').textContent = name + '/';
      deps.setTargetPath?.(name + '/');
      if (typeof root.scheduleArcSyncCheck === 'function') {
        root.scheduleArcSyncCheck({ forceRefresh: true, immediate: true });
      }
      deps.getFileExplorerModal?.()?.show();
      deps.showSuccessToast?.('ARC re-cloned successfully!');
    } catch (error) {
      console.error('[reclone] Failed:', error);
      deps.showErrorToast?.('Re-clone failed: ' + error.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = originalHTML; }
    }
  }

  async function downloadARCAsZip(gitRoot, repoName) {
    const runZip = async () => {
      try {
        deps.updateInfo?.('Preparing ZIP archive...', 5);
        deps.showToast?.('Preparing ZIP archive...', 'info', 3000);
        const { blob, filename, totalSize } = await root.Elab2ArcGitCommitPush.buildZipArchive({
          fs: getFs(),
          JSZip: root.JSZip,
          gitRoot,
          repoName,
          yieldAsync: () => (root.Elab2ArcBackgroundGuard ? root.Elab2ArcBackgroundGuard.yieldAsync() : Promise.resolve()),
          onProgress: (msg, progress) => deps.updateInfo?.(msg, progress)
        });
        deps.updateInfo?.('Starting download...', 99);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        deps.updateInfo?.('Download started!', 100);
        deps.showToast?.(`ZIP archive downloaded: ${filename} (${formatBytes(totalSize)})`, 'success', 5000);
        deps.updateProgressBar?.(100);
      } catch (error) {
        console.error('[downloadARCAsZip] Error creating ZIP:', error);
        deps.showToast?.(`Failed to create ZIP: ${error.message}`, 'error', 8000);
        deps.updateInfo?.('ZIP creation failed', 0);
      }
    };
    const guard = root && root.Elab2ArcBackgroundGuard;
    if (guard && typeof guard.runWithBackgroundGuard === 'function') {
      return guard.runWithBackgroundGuard('download-arc-zip', runZip);
    }
    return runZip();
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
    root.updateARCList = updateARCList;
    root.checkGitLabConnection = checkGitLabConnection;
    root.fetchUser = fetchUser;
    root.createNewArc = createNewArc;
    root.createGitLabRepo = createGitLabRepo;
    root.updateGitLabProjectDescription = updateGitLabProjectDescription;
    root.projectListRowHtml = projectListRowHtml;
    root.initProjectListButtons = initProjectListButtons;
    root.fetchUserProjects = fetchUserProjects;
    root.cloneARC = cloneARC;
    root.cloneARCWithLoading = cloneARCWithLoading;
    root.recloneCurrentARC = recloneCurrentARC;
    root.downloadARCAsZip = downloadARCAsZip;
  }

  const api = {
    init,
    sanitizeArcProjectSlug,
    sanitizeGitLabDescription,
    isProjectOrGroupBotToken,
    extractProjectIdFromUrl,
    updateARCList,
    checkGitLabConnection,
    fetchUser,
    createNewArc,
    createGitLabRepo,
    updateGitLabProjectDescription,
    projectListRowHtml,
    onProjectListClick,
    initProjectListButtons,
    fetchUserProjects,
    cloneARC,
    cloneARCWithLoading,
    recloneCurrentARC,
    downloadARCAsZip
  };

  root.Elab2ArcDatahubProjectsUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
