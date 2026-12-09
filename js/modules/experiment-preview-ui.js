/**
 * eLabFTW Experiment / Resource Preview & Inline Edit UI Controller.
 * Extracted from elab2arc-core20260504.js with performance fixes:
 *   - Removes redundant `/users` network fetch on every preview open.
 *   - Uses `items/` upload scope for resources instead of hardcoding `experiments/`.
 *   - Batches protocol DOM updates per concurrent upload wave instead of per-file thrashing.
 *
 * Exposes `window.Elab2ArcPreviewUI` and binds `window.loadExperiment` + `window.saveElabPreviewEdit`.
 */
(function (root) {
  'use strict';

  /** @type {Record<string, any>} */
  let deps = {};

  function escapeHtml(s) {
    if (root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(s);
    }
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  async function fetchElabExperimentData(elabid, elabtoken, instance, type) {
    const endpoint = deps.typeConfig?.[type]?.endpoint || (String(type || '').toLowerCase() === 'resource' ? 'items' : 'experiments');
    const res = await deps.fetchElabJSON(elabtoken, `${endpoint}/${elabid}`, instance);
    if (res && res.code > 400) console.error(res);
    return res;
  }

  function saveElabPreviewEdit() {
    const expContentEl = document.getElementById('expContent');
    if (!expContentEl) return;

    const elabid = root.elabJSON?._previewElabId || root.elabJSON?.id || root.elabJSON?.elabid;
    if (!elabid) {
      if (typeof deps.showWarningToast === 'function') deps.showWarningToast('No experiment loaded. Cannot save edits.');
      return;
    }

    const editedHTML = expContentEl.innerHTML;
    root.elabEditedBodies = root.elabEditedBodies || {};
    root.elabEditedBodies[elabid] = editedHTML;
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().markEditedBodiesChanged();
    }
    if (root.elabJSON) root.elabJSON.body = editedHTML;
    if (typeof deps.showToast === 'function') {
      deps.showToast('Preview edits saved. They will be used in the next conversion.', 'success', 3000);
    }
  }

  function renderUploadPlaceholders(uploadGallery, uploads) {
    const uploadElements = [];
    const fragments = [];
    for (const [index, ele] of Object.entries(uploads)) {
      const realname = ele.real_name.replace(/[^a-zA-Z0-9_,\-+%$|(){}[\]*=#?&$!^°<>;]/g, '_');
      const fileName = deps.generateUploadFileName(realname, ele.id);
      const isImage = /\.(jpg|jpeg|png|gif|bmp|webp|svg)$/i.test(ele.real_name);
      const uploadId = `upload-${ele.id}`;
      const safeFileName = escapeHtml(fileName);

      fragments.push(isImage
        ? `<div class="col-6 col-md-4 mb-2" id="${uploadId}">
             <div class="card h-100">
               <div class="card-body text-center p-2">
                 <div class="spinner-border spinner-border-sm text-primary mb-2" role="status">
                   <span class="visually-hidden">Loading...</span>
                 </div>
                 <small class="d-block text-truncate">${safeFileName}</small>
                 <small class="text-muted">${((ele.filesize || 0) / 1024).toFixed(1)} KB</small>
               </div>
             </div>
           </div>`
        : `<div class="col-12 mb-2" id="${uploadId}">
             <div class="card">
               <div class="card-body p-2">
                 <small>📄 File: ${safeFileName}</small>
               </div>
             </div>
           </div>`);

      uploadElements.push({
        id: uploadId,
        ele,
        index,
        realname,
        isImage,
        longname: ele.long_name,
        longname2: encodeURIComponent(ele.long_name)
      });
    }
    uploadGallery.innerHTML = fragments.join('');
    return uploadElements;
  }

  function updateUploadCard(uploadMeta, objectURL) {
    const placeholder = document.getElementById(uploadMeta.id);
    if (!placeholder) return;
    const safeName = escapeHtml(uploadMeta.realname);
    if (uploadMeta.isImage) {
      placeholder.innerHTML = `
        <div class="card h-100">
          <img src="${objectURL}" class="card-img-top" alt="${safeName}"
               loading="lazy" style="max-height: 200px; object-fit: cover;">
          <div class="card-body p-1">
            <small class="text-truncate d-block">${safeName}</small>
          </div>
        </div>`;
    } else {
      placeholder.innerHTML = `
        <div class="card">
          <div class="card-body p-2">
            <small>📄 <a href="${objectURL}" download="${safeName}">${safeName}</a></small>
          </div>
        </div>`;
    }
  }

  async function loadExperiment(instance, elabid, elabtoken, type) {
    try {
      const data = await fetchElabExperimentData(elabid, elabtoken, instance, type);
      root.elabJSON = data;
      root.elabJSON._previewElabId = elabid;
      root.elabJSON._previewEntryType = String(type || 'experiment').toLowerCase();
      root.elabJSON._previewInstance = String(instance || '');

      let protocol = data.body || '';
      const elabWWW = instance.replace('api/v2/', '');
      protocol = protocol.replace(/\w+\.php\?mode=view/g, elabWWW + '/$&');

      const extraFieldsHTML = await root.Elab2ArcExtraFields.formatAsHTML(data.metadata_decoded, instance, elabtoken);
      if (extraFieldsHTML) protocol += '\n' + extraFieldsHTML;

      const expTitleEl = document.getElementById('expTitle');
      if (expTitleEl) expTitleEl.textContent = data.title || 'Untitled';

      const headLine = document.getElementById('elabHeadLine');
      if (headLine) {
        const prefix = type === 'Resource' ? 'Res' : 'Exp';
        headLine.innerHTML = `
          <li><strong>ElabFTW URL:</strong> ${escapeHtml(data.sharelink)}
            <a href="${escapeHtml(data.sharelink)}" target="_blank" rel="noopener noreferrer">View in ElabFTW</a>
          </li>
          <div class="form-check-inline">
            <input class="form-check-input" type="checkbox" value="" name="multiElabCheckbox" id="multiCheck${prefix}${data.id}" data-id="${data.id}" data-type1="${escapeHtml(type)}" data-elabtitle="${escapeHtml(data.title)}" onclick="linkCheck(this)">
            <label class="form-check-label" for="multiCheck${prefix}${data.id}"></label>
          </div>`;
      }

      const metadataList = document.getElementById('metadataList');
      if (metadataList) {
        metadataList.innerHTML = `
          <li><strong>ID:</strong> ${escapeHtml(data.elabid)}</li>
          <li><strong>Created:</strong> ${escapeHtml(data.created_at)}</li>
          <li><strong>Modified:</strong> ${escapeHtml(data.modified_at)}</li>
          <li><strong>Author:</strong> ${escapeHtml(data.fullname)}</li>`;
      }

      const uploadGallery = document.getElementById('uploadGallery');
      if (!uploadGallery) return;

      const uploads = data.uploads;
      if (!uploads || uploads.length === 0) {
        uploadGallery.innerHTML = "<p class='text-muted'>No attachments</p>";
      } else {
        const uploadElements = renderUploadPlaceholders(uploadGallery, uploads);
        const uploadScope = String(type || '').toLowerCase() === 'resource' ? 'items' : 'experiments';
        protocol = deps.stripDownloadPhp(protocol);

        const loadFile = async (uploadMeta) => {
          try {
            const blobs = await deps.fetchElabFiles(
              elabtoken,
              `${uploadScope}/${elabid}/uploads/${uploadMeta.ele.id}?format=binary`,
              instance
            );
            if (Array.isArray(root.blobb)) root.blobb.push(blobs);
            const objectURL = URL.createObjectURL(blobs).replace(/&storage=./g, '');
            protocol = protocol
              .replaceAll(uploadMeta.longname, objectURL)
              .replaceAll(uploadMeta.longname2, objectURL)
              .replaceAll('&amp;storage=1', '')
              .replaceAll('&amp;storage=2', '');
            updateUploadCard(uploadMeta, objectURL);
            return true;
          } catch (error) {
            console.error(`Failed to load upload ${uploadMeta.realname}:`, error);
            const placeholder = document.getElementById(uploadMeta.id);
            if (placeholder) {
              placeholder.innerHTML = `
                <div class="card border-danger">
                  <div class="card-body p-2 text-danger">
                    <small>❌ Failed to load: ${escapeHtml(uploadMeta.realname)}</small>
                  </div>
                </div>`;
            }
            return false;
          }
        };

        // Load uploads progressively in waves of 5, updating #expContent once per wave
        const concurrencyLimit = 5;
        (async () => {
          for (let i = 0; i < uploadElements.length; i += concurrencyLimit) {
            const batch = uploadElements.slice(i, i + concurrencyLimit);
            await Promise.all(batch.map(loadFile));
            const expContentEl = document.getElementById('expContent');
            if (expContentEl) expContentEl.innerHTML = deps.sanitizeProtocolHtml(protocol);
          }
        })();
      }

      const relatedItems = document.getElementById('relatedItems');
      if (relatedItems && data.items_links) {
        relatedItems.innerHTML = root.Elab2ArcTables?.renderLinkedItemsHtml
          ? root.Elab2ArcTables.renderLinkedItemsHtml(data.items_links, { type: 'Resource', instanceUrl: instance })
          : '';
      }

      const relatedExps = document.getElementById('relatedExps');
      if (relatedExps && data.experiments_links) {
        relatedExps.innerHTML = root.Elab2ArcTables?.renderLinkedItemsHtml
          ? root.Elab2ArcTables.renderLinkedItemsHtml(data.experiments_links, { type: 'Experiment', instanceUrl: instance })
          : '';
      }

      if (root.Elab2ArcSelection && root.Elab2ArcSelection.defaultStore) {
        root.Elab2ArcSelection.defaultStore.syncDom({ writeTextareas: false });
      }

      const expContentEl = document.getElementById('expContent');
      if (expContentEl) expContentEl.innerHTML = deps.sanitizeProtocolHtml(protocol);
    } catch (error) {
      console.error('Error loading experiment:', error);
      const expContentEl = document.getElementById('expContent');
      if (expContentEl) expContentEl.innerHTML = '<p>Error loading content</p>';
    }
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
    root.loadExperiment = loadExperiment;
    root.saveElabPreviewEdit = saveElabPreviewEdit;
  }

  const api = {
    init,
    loadExperiment,
    saveElabPreviewEdit
  };

  root.Elab2ArcPreviewUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
