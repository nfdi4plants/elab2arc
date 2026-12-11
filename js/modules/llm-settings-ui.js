/**
 * LLM Provider, Local Model Discovery & Cloud Privacy Consent UI Controller.
 * Extracted from elab2arc-core20260504.js to decouple settings DOM wiring from conversion core.
 *
 * Exposes `window.Elab2ArcLlmSettingsUI` and binds the global handlers used by index.html:
 *   handleConsentStatusCheckboxChange, requestCloudLlmConsent, showCloudLlmPrivacyNotice,
 *   toggleTogetherAPIKeyField, saveModelSelection, toggleLocalModelsSection,
 *   toggleArcLocalModelsPanel, selectLocalProvider, selectOmlxProvider,
 *   updateAgenticLocalHint, toggleAgenticMode, updateProviderVisibility,
 *   saveApiProvider, loadApiProvider, fetchOmlxModels, saveOmlxModel,
 *   fetchLMStudioModels, saveLMStudioModel, saveCustomEndpoint, saveCustomModel, fetchCustomModels.
 */
(function (root) {
  'use strict';

  /** @type {Record<string, any>} */
  let deps = {};
  let domListenerBound = false;

  const CLOUD_LLM_PROVIDERS = {
    together: { group: 'together', serviceName: 'Together.AI', endpointHost: 'api.together.xyz' },
    dataplan: { group: 'community', serviceName: 'the DataPLANT Community Server', endpointHost: 'h.dataplan.top' }
  };

  function getActiveProvider() {
    return root.Elab2ArcStore?.getState?.()?.provider ||
      root.Elab2ArcConsentStore?.getState?.()?.provider ||
      root.localStorage.getItem('llmApiProvider') ||
      'dataplan';
  }

  function providerConsentGiven(provider) {
    const info = CLOUD_LLM_PROVIDERS[provider];
    if (!info) return true;
    return !!root.Elab2ArcConsentStore?.getState?.().consent?.[info.group];
  }

  function renderConsentStatusUI() {
    const row = document.getElementById('llmConsentStatusRow');
    const checkbox = /** @type {HTMLInputElement | null} */ (document.getElementById('llmConsentStatusCheckbox'));
    const label = document.getElementById('llmConsentStatusLabel');
    if (!row || !checkbox || !root.Elab2ArcConsentStore || typeof root.Elab2ArcConsentStore.getState !== 'function') return;
    const { provider, consent } = root.Elab2ArcConsentStore.getState();
    const info = CLOUD_LLM_PROVIDERS[provider];
    if (!info) {
      row.classList.add('d-none');
      return;
    }
    row.classList.remove('d-none');
    checkbox.checked = !!consent[info.group];
    if (label) {
      label.textContent = `Cloud LLM privacy consent (${info.serviceName})`;
    }
  }

  async function handleConsentStatusCheckboxChange() {
    const checkbox = /** @type {HTMLInputElement | null} */ (document.getElementById('llmConsentStatusCheckbox'));
    if (!checkbox) return;
    const { provider } = root.Elab2ArcConsentStore.getState();
    const info = CLOUD_LLM_PROVIDERS[provider];
    if (!info) return;

    if (checkbox.checked) {
      const accepted = await root.requestCloudLlmConsent(provider);
      if (!accepted) checkbox.checked = false;
    } else {
      root.Elab2ArcConsentStore.getState().setConsent(info.group, false);
      console.log(`[LLM Consent] Consent revoked for "${info.group}" (${info.serviceName})`);
      const enableSwitch = /** @type {HTMLInputElement | null} */ (document.getElementById('enableDatamapSwitch'));
      if (enableSwitch && enableSwitch.checked) {
        enableSwitch.checked = false;
        toggleTogetherAPIKeyField();
      }
    }
  }

  function requestCloudLlmConsent(provider) {
    const info = CLOUD_LLM_PROVIDERS[provider];
    if (!info) return Promise.resolve(true);

    const modalEl = document.getElementById('llmConsentModal');
    if (!modalEl) return Promise.resolve(true);

    return new Promise((resolve) => {
      modalEl.querySelectorAll('.llm-consent-service-name').forEach(el => { el.textContent = info.serviceName; });
      modalEl.querySelectorAll('.llm-consent-endpoint').forEach(el => { el.textContent = info.endpointHost; });

      const checkbox = /** @type {HTMLInputElement | null} */ (document.getElementById('llmConsentModalCheckbox'));
      const acceptBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('llmConsentAcceptBtn'));
      const cancelBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('llmConsentCancelBtn'));
      if (!checkbox || !acceptBtn || !cancelBtn) { resolve(true); return; }

      const alreadyConsented = providerConsentGiven(provider);
      checkbox.checked = alreadyConsented;
      acceptBtn.disabled = !alreadyConsented;

      const modal = root.bootstrap.Modal.getOrCreateInstance(modalEl, { backdrop: 'static', keyboard: false });
      let decided = false;

      function onCheckboxChange() {
        acceptBtn.disabled = !checkbox.checked;
      }
      function finish(accepted) {
        if (decided) return;
        decided = true;
        checkbox.removeEventListener('change', onCheckboxChange);
        acceptBtn.removeEventListener('click', onAccept);
        cancelBtn.removeEventListener('click', onCancel);
        modalEl.removeEventListener('hidden.bs.modal', onHidden);
        if (accepted) {
          root.Elab2ArcConsentStore.getState().setConsent(info.group, true);
          console.log(`[LLM Consent] Consent granted for "${info.group}" (${info.serviceName})`);
        } else {
          console.log(`[LLM Consent] Consent declined for "${info.group}" (${info.serviceName})`);
        }
        resolve(accepted);
      }
      // finish() before hide(): unanimated modals fire hidden.bs.modal synchronously inside hide().
      function onAccept() { finish(true); modal.hide(); }
      function onCancel() { finish(false); modal.hide(); }
      function onHidden() { finish(false); }

      checkbox.addEventListener('change', onCheckboxChange);
      acceptBtn.addEventListener('click', onAccept);
      cancelBtn.addEventListener('click', onCancel);
      modalEl.addEventListener('hidden.bs.modal', onHidden);
      modal.show();
    });
  }

  function showCloudLlmPrivacyNotice() {
    const { provider } = root.Elab2ArcConsentStore.getState();
    if (!CLOUD_LLM_PROVIDERS[provider]) return;
    root.requestCloudLlmConsent(provider);
  }

  function setLlmEnabledState(enabled) {
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().setLlmEnabled(enabled);
    } else {
      try { root.localStorage.setItem('elab2arc_enable_llm_table', enabled ? 'true' : 'false'); } catch (_) {}
    }
  }

  async function validateTogetherAPIKeyAsync(apiKey) {
    try {
      const testResponse = await fetch('https://api.together.xyz/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput',
          messages: [{ role: 'user', content: 'test' }],
          max_tokens: 1
        })
      });
      if (testResponse.status === 401) {
        console.error('❌ API key validation failed: 401 Unauthorized');
        return false;
      }
      if (testResponse.ok) {
        console.log('✅ API key validation successful');
        return true;
      }
      console.warn(`⚠️ API returned status ${testResponse.status}, assuming key is valid`);
      return true;
    } catch (error) {
      console.error('❌ Error validating API key:', error);
      return true;
    }
  }

  async function toggleTogetherAPIKeyField() {
    const enableSwitch = /** @type {HTMLInputElement | null} */ (document.getElementById('enableDatamapSwitch'));
    const apiKeyContainer = document.getElementById('togetherAPIKeyContainer');
    const editPromptBtn = document.getElementById('editPromptBtn');
    const customContainer = document.getElementById('customEndpointContainer');
    if (!enableSwitch || !apiKeyContainer) return;

    if (!enableSwitch.checked) {
      setLlmEnabledState(false);
      apiKeyContainer.classList.add('d-none');
      customContainer?.classList.add('d-none');
      if (editPromptBtn) editPromptBtn.classList.add('d-none');
      return;
    }

    const activeProvider = getActiveProvider();
    if (!providerConsentGiven(activeProvider)) {
      const accepted = await root.requestCloudLlmConsent(activeProvider);
      if (!accepted) {
        enableSwitch.checked = false;
        setLlmEnabledState(false);
        return;
      }
    }

    setLlmEnabledState(true);
    if (editPromptBtn) editPromptBtn.classList.remove('d-none');

    const provider = getActiveProvider();
    if (provider === 'together') {
      apiKeyContainer.classList.remove('d-none');
      customContainer?.classList.add('d-none');

      const togetherAPIKey = root.localStorage.getItem('togetherAPIKey');
      if (!togetherAPIKey || togetherAPIKey.trim() === '') {
        if (typeof deps.showWarningToast === 'function') {
          deps.showWarningToast('Together.AI API Key Required!<br><br>To use LLM Datamap Generation with Together.AI, you need to provide an API key.<br><br>Please enter your API key in the field below, or switch to DataPlan (free, no API key).');
        }
        return;
      }

      console.log('🔑 Validating Together.AI API key...');
      const isValid = await validateTogetherAPIKeyAsync(togetherAPIKey);
      if (!isValid) {
        if (typeof deps.showWarningToast === 'function') {
          deps.showWarningToast('Together.AI API Key Invalid!<br><br>The API key you provided is not valid or has expired.<br><br>Please update your API key in the field below, or switch to DataPlan (free, no API key).<br><br>Get a free key at: https://api.together.xyz/');
        }
        if (confirm('Would you like to go to the Token page now to update your API key?')) {
          if (typeof deps.showTab === 'function') deps.showTab('tokenTab');
          else root.location.hash = '#token';
        }
      } else {
        console.log('✅ Together.AI API key validated successfully');
      }
    } else if (provider === 'custom') {
      apiKeyContainer.classList.add('d-none');
      customContainer?.classList.remove('d-none');
    } else {
      apiKeyContainer.classList.add('d-none');
      customContainer?.classList.add('d-none');
    }
  }

  function saveModelSelection() {
    const modelSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('togetherAIModel'));
    if (!modelSelect) return;
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().setModel('together', modelSelect.value, { userInitiated: true });
    } else {
      root.localStorage.setItem('togetherAIModel', modelSelect.value);
    }
    console.log(`[Config] Saved model selection: ${modelSelect.value}`);
  }

  function ensureOmlxProviderOption(present) {
    const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById('llmApiProvider'));
    if (!sel) return null;
    let opt = /** @type {HTMLOptionElement | null} */ (document.getElementById('omlxProviderOption') || sel.querySelector('option[value="omlx"]'));
    if (present) {
      if (!opt) {
        opt = document.createElement('option');
        opt.id = 'omlxProviderOption';
        opt.value = 'omlx';
        opt.textContent = 'oMLX (Local — Apple Silicon MLX)';
        const customOpt = sel.querySelector('option[value="custom"]');
        if (customOpt) sel.insertBefore(opt, customOpt);
        else sel.appendChild(opt);
      }
      opt.hidden = false;
      opt.disabled = false;
      return opt;
    } else if (opt && sel.value !== 'omlx') {
      opt.remove();
      return null;
    }
    return opt;
  }

  function toggleLocalModelsSection(forceOpen) {
    const panel = document.getElementById('localModelsPanel');
    const btn = document.getElementById('localModelsToggleBtn');
    const chevron = document.getElementById('localModelsToggleChevron');
    if (!panel) return;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('d-none');
    panel.classList.toggle('d-none', !shouldOpen);
    if (btn) btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
    if (chevron) chevron.textContent = shouldOpen ? '▴' : '▾';
    ensureOmlxProviderOption(shouldOpen);
  }

  function toggleArcLocalModelsPanel(forceOpen) {
    const panel = document.getElementById('arcLocalModelsPanel');
    const btn = document.getElementById('arcLocalModelsToggleBtn');
    if (!panel) return;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('d-none');
    panel.classList.toggle('d-none', !shouldOpen);
    if (btn) {
      btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
      btn.textContent = shouldOpen ? 'Local Models ▴' : 'Local Models ▾';
    }
  }

  function updateAgenticLocalHint() {
    const hint = document.getElementById('agenticLocalHint');
    const switchBtn = document.getElementById('switchToOmlxBtn');
    if (!hint) return;
    const provider = root.Elab2ArcStore?.getState?.()?.provider || root.localStorage.getItem('llmApiProvider') || 'dataplan';
    if (switchBtn) switchBtn.classList.toggle('d-none', provider === 'omlx');
  }

  function selectLocalProvider(provider) {
    toggleLocalModelsSection(true);
    if (provider === 'omlx') ensureOmlxProviderOption(true);
    const providerSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('llmApiProvider'));
    if (providerSelect) {
      providerSelect.value = provider;
      root.saveApiProvider(true);
    } else if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().setProvider(provider, { userInitiated: true });
    } else {
      root.localStorage.setItem('llmApiProvider', provider);
    }
    updateAgenticLocalHint();
  }

  function toggleAgenticMode(enabled) {
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().setAiMode(enabled ? 'thorough' : 'fast');
    } else {
      try { root.localStorage.setItem('llmAgenticMode', enabled ? 'agentic' : 'oneshot'); } catch (_) {}
    }
    updateAgenticLocalHint();
  }

  function updateProviderVisibility(provider) {
    const togetherContainer = document.getElementById('togetherAPIKeyContainer');
    const customContainer = document.getElementById('customEndpointContainer');
    const omlxContainer = document.getElementById('omlxContainer');
    const lmstudioContainer = document.getElementById('lmstudioContainer');
    const communityInfoBox = document.getElementById('communityServerInfoBox');

    togetherContainer?.classList.add('d-none');
    customContainer?.classList.add('d-none');
    omlxContainer?.classList.add('d-none');
    lmstudioContainer?.classList.add('d-none');

    const isCommunity = !provider || provider === 'dataplan';
    if (communityInfoBox) communityInfoBox.classList.toggle('d-none', !isCommunity);

    if (provider === 'together') {
      togetherContainer?.classList.remove('d-none');
    } else if (provider === 'omlx') {
      toggleLocalModelsSection(true);
      omlxContainer?.classList.remove('d-none');
      root.fetchOmlxModels();
    } else if (provider === 'lmstudio') {
      lmstudioContainer?.classList.remove('d-none');
      root.fetchLMStudioModels();
    } else if (provider === 'custom') {
      customContainer?.classList.remove('d-none');
    }
    updateAgenticLocalHint();
  }

  async function saveApiProvider(userInitiated) {
    if (userInitiated === undefined) userInitiated = true;
    const providerSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('llmApiProvider'));
    if (!providerSelect) return;

    const provider = providerSelect.value;
    const unifiedStore = root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function' ? root.Elab2ArcStore : null;
    const consentStore = root.Elab2ArcConsentStore && typeof root.Elab2ArcConsentStore.getState === 'function' ? root.Elab2ArcConsentStore : null;
    const previousProvider = unifiedStore
      ? unifiedStore.getState().provider
      : (consentStore ? consentStore.getState().provider : (root.localStorage.getItem('llmApiProvider') || 'dataplan'));

    const isUserChange = userInitiated !== false;
    const prevChangeSnap = unifiedStore && typeof unifiedStore.getState().getModelChangeSnapshot === 'function'
      ? unifiedStore.getState().getModelChangeSnapshot()
      : null;

    if (unifiedStore) {
      unifiedStore.getState().setProvider(provider, { userInitiated: isUserChange });
    } else if (consentStore) {
      consentStore.getState().setProvider(provider);
    } else {
      root.localStorage.setItem('llmApiProvider', provider);
    }

    if (isUserChange && !providerConsentGiven(provider)) {
      const accepted = await root.requestCloudLlmConsent(provider);
      if (!accepted) {
        console.log(`[Config] Cloud LLM consent declined for "${provider}", reverting to "${previousProvider}"`);
        providerSelect.value = previousProvider;
        if (unifiedStore) {
          unifiedStore.getState().setProvider(previousProvider, { userInitiated: false });
          if (prevChangeSnap && typeof unifiedStore.getState().restoreModelChangeSnapshot === 'function') {
            unifiedStore.getState().restoreModelChangeSnapshot(prevChangeSnap);
          }
        } else if (consentStore) {
          consentStore.getState().setProvider(previousProvider);
        } else {
          root.localStorage.setItem('llmApiProvider', previousProvider);
        }
        updateProviderVisibility(previousProvider);
        return;
      }
    }

    console.log(`%c[Config] Saving API provider: "${provider}"`, 'color: blue; font-weight: bold');
    updateProviderVisibility(provider);
  }

  function setSingleSelectOption(selectEl, text) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = text;
    selectEl.replaceChildren(opt);
  }

  async function fetchLocalModelsJson(url, onSlowHint, timeoutMs = 30000) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const isHttps = typeof root !== 'undefined' && root.location && root.location.protocol === 'https:';
    const bgGuard = root && root.Elab2ArcBackgroundGuard;
    const scheduleTimer = bgGuard && typeof bgGuard.setTimeout === 'function' ? bgGuard.setTimeout : setTimeout;
    const cancelTimer = bgGuard && typeof bgGuard.clearTimeout === 'function' ? bgGuard.clearTimeout : clearTimeout;
    const slowTimer = isHttps && typeof onSlowHint === 'function' ? scheduleTimer(() => onSlowHint(), 1500) : null;
    const abortTimer = controller ? scheduleTimer(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetch(url, { method: 'GET', signal: controller ? controller.signal : undefined });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      if (slowTimer !== null) cancelTimer(slowTimer);
      if (abortTimer !== null) cancelTimer(abortTimer);
    }
  }

  function persistProviderModel(provider, storageKey, value, userInitiated = true) {
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().setModel(provider, value, { userInitiated });
    } else {
      root.localStorage.setItem(storageKey, value);
    }
  }

  function populateModelOptions(targetEl, models) {
    if (!targetEl) return;
    targetEl.replaceChildren(...models.map(m => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.id;
      return opt;
    }));
  }

  function extractChatModels(data, filterEmbeddings = true) {
    const allModels = Array.isArray(data?.data) ? data.data : [];
    if (!filterEmbeddings) return allModels.filter(m => m && m.id);
    const chatModels = allModels.filter(m => m && m.id && m.model_type !== 'embedding');
    return chatModels.length > 0 ? chatModels : allModels.filter(m => m && m.id);
  }

  async function fetchLocalSelectModels(cfg) {
    const modelSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById(cfg.selectId));
    if (!modelSelect) return;

    const isHttps = root.location?.protocol === 'https:';
    setSingleSelectOption(modelSelect, 'Loading...');
    try {
      const data = await fetchLocalModelsJson(
        cfg.url,
        () => setSingleSelectOption(modelSelect, `Waiting for ${cfg.label}… click "Allow" if browser asks for Local Network Access`)
      );
      const models = extractChatModels(data, cfg.filterEmbeddings !== false);
      if (models.length === 0) {
        setSingleSelectOption(modelSelect, `No models found. Load a model in ${cfg.label} first.`);
        return;
      }

      populateModelOptions(modelSelect, models);
      const savedModel = root.Elab2ArcStore?.getState?.()?.models?.[cfg.provider] || root.localStorage.getItem(cfg.storageKey);
      const chosen = (savedModel && models.some(m => m.id === savedModel))
        ? savedModel
        : (cfg.preferPattern ? (models.find(m => cfg.preferPattern.test(m.id)) || models[0]).id : models[0].id);

      modelSelect.value = chosen;
      persistProviderModel(cfg.provider, cfg.storageKey, chosen, false);
      console.log(`[${cfg.label}] Found ${models.length} model(s), selected: ${chosen}`);
    } catch (error) {
      const lnaHint = isHttps ? ' If on HTTPS, allow Local Network Access in your browser address bar and click Refresh.' : '';
      setSingleSelectOption(modelSelect, `${cfg.connectError}${lnaHint}`);
      console.error(`[${cfg.label}] Error fetching models:`, error);
    }
  }

  function resolveCustomModelsUrl(endpoint) {
    const raw = String(endpoint || '').trim();
    if (!raw) return '';
    if (/\/chat\/completions\/?$/.test(raw)) return raw.replace(/\/chat\/completions\/?$/, '/models');
    if (/\/v1\/?$/.test(raw)) return raw.replace(/\/?$/, '/models');
    return `${new URL(raw).origin}/v1/models`;
  }

  async function fetchCustomModels() {
    const endpointInput = /** @type {HTMLInputElement | null} */ (document.getElementById('llmCustomEndpoint'));
    const modelInput = /** @type {HTMLInputElement | null} */ (document.getElementById('llmCustomModel'));
    const listEl = document.getElementById('llmCustomModelList');
    const statusEl = document.getElementById('customModelStatus');
    const rawEndpoint = (endpointInput?.value || root.localStorage.getItem('llmCustomEndpoint') || '').trim();

    let modelsUrl = '';
    try {
      modelsUrl = resolveCustomModelsUrl(rawEndpoint);
    } catch (err) {
      if (statusEl) statusEl.textContent = `Invalid custom endpoint URL: ${err.message}`;
      return;
    }
    if (!modelsUrl) {
      if (statusEl) statusEl.textContent = 'Enter a Custom API Endpoint URL first.';
      return;
    }

    if (statusEl) statusEl.textContent = `Fetching models from ${modelsUrl}...`;
    try {
      const data = await fetchLocalModelsJson(
        modelsUrl,
        () => { if (statusEl) statusEl.textContent = `Waiting for ${modelsUrl}… click "Allow" if browser asks for Local Network Access.`; }
      );
      const models = extractChatModels(data, true);
      populateModelOptions(listEl, models);

      if (models.length === 0) {
        if (statusEl) statusEl.textContent = `No models returned by ${modelsUrl}.`;
        return;
      }

      const current = (modelInput?.value || root.Elab2ArcStore?.getState?.()?.models?.custom || root.localStorage.getItem('llmCustomModel') || '').trim();
      if (!current || !models.some(m => m.id === current)) {
        const firstId = models[0].id;
        if (modelInput) modelInput.value = firstId;
        persistProviderModel('custom', 'llmCustomModel', firstId, false);
      } else if (modelInput && !modelInput.value.trim()) {
        modelInput.value = current;
      }

      if (statusEl) statusEl.textContent = `Found ${models.length} model(s): ${models.map(m => m.id).join(', ')}`;
    } catch (error) {
      if (statusEl) statusEl.textContent = `Could not fetch models from ${modelsUrl}: ${error.message || error}`;
      console.error('[Custom LLM] Error fetching models:', error);
    }
  }

  function loadApiProvider() {
    const savedProvider = root.localStorage.getItem('llmApiProvider') || 'dataplan';
    console.log(`[Config] Loading API provider from localStorage: "${savedProvider}"`);
    const providerSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('llmApiProvider'));
    if (providerSelect) {
      providerSelect.value = savedProvider;
      if (providerSelect.value !== savedProvider) {
        console.warn(`[Config] Failed to set provider to "${savedProvider}", current value is "${providerSelect.value}"`);
      }
      root.saveApiProvider(false);
    }

    const savedEndpoint = root.localStorage.getItem('llmCustomEndpoint');
    const endpointInput = /** @type {HTMLInputElement | null} */ (document.getElementById('llmCustomEndpoint'));
    if (endpointInput && savedEndpoint) endpointInput.value = savedEndpoint;

    const savedCustomModel = root.localStorage.getItem('llmCustomModel');
    const customModelInput = /** @type {HTMLInputElement | null} */ (document.getElementById('llmCustomModel'));
    if (customModelInput && savedCustomModel) customModelInput.value = savedCustomModel;
  }

  function hydrateLlmSettingsDom() {
    if (!root.localStorage.getItem('llm-refreshed')) {
      [
        'llmApiProvider', 'togetherAIModel', 'togetherAPIKey', 'togetherAIFallbackModels',
        'omlxModel', 'lmstudioModel', 'ollamaModel', 'llmCustomEndpoint', 'llmCustomModel', 'customLLMPrompt'
      ].forEach(key => root.localStorage.removeItem(key));
      root.localStorage.setItem('llmApiProvider', 'dataplan');
      root.localStorage.setItem('togetherAIModel', 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput');
      root.localStorage.setItem('llm-refreshed', 'true');
    }

    const savedAPIKey = root.localStorage.getItem('togetherAPIKey');
    const apiKeyInput = /** @type {HTMLInputElement | null} */ (document.getElementById('togetherAPIKey'));
    if (savedAPIKey && apiKeyInput) apiKeyInput.value = savedAPIKey;

    const savedModel = root.localStorage.getItem('togetherAIModel');
    const modelSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('togetherAIModel'));
    if (savedModel && modelSelect) {
      const optionExists = Array.from(modelSelect.options).some(option => option.value === savedModel);
      if (optionExists) modelSelect.value = savedModel;
      else root.localStorage.removeItem('togetherAIModel');
    }

    const savedFallbackModels = root.localStorage.getItem('togetherAIFallbackModels');
    const fallbackSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('togetherAIFallbackModels'));
    if (savedFallbackModels && fallbackSelect) {
      try {
        const list = JSON.parse(savedFallbackModels);
        const validOptions = Array.from(fallbackSelect.options).map(opt => opt.value);
        const validFallbackModels = list.filter(model => validOptions.includes(model));
        if (validFallbackModels.length !== list.length) {
          root.localStorage.setItem('togetherAIFallbackModels', JSON.stringify(validFallbackModels));
        }
        Array.from(fallbackSelect.options).forEach(option => {
          option.selected = validFallbackModels.includes(option.value);
        });
      } catch (_) {
        root.localStorage.removeItem('togetherAIFallbackModels');
      }
    }

    if (root.loadApiProvider) root.loadApiProvider();

    if (root.Elab2ArcConsentStore && typeof root.Elab2ArcConsentStore.subscribe === 'function') {
      root.Elab2ArcConsentStore.subscribe(renderConsentStatusUI);
      renderConsentStatusUI();
    }

    const enableDatamapSwitch = /** @type {HTMLInputElement | null} */ (document.getElementById('enableDatamapSwitch'));
    const editPromptBtn = document.getElementById('editPromptBtn');
    if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
      root.Elab2ArcStore.getState().hydrateFromStorage();
    }

    if (enableDatamapSwitch) {
      const savedLlmEnabled = root.localStorage.getItem('elab2arc_enable_llm_table') === 'true';
      const shouldEnable = Boolean(savedLlmEnabled && providerConsentGiven(getActiveProvider()));
      enableDatamapSwitch.checked = shouldEnable;
      if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
        root.Elab2ArcStore.getState().setLlmEnabled(shouldEnable, { persist: false });
      }
      if (editPromptBtn) editPromptBtn.classList.toggle('d-none', !enableDatamapSwitch.checked);
      if (root.Elab2ArcRedesign && typeof root.Elab2ArcRedesign.refreshAll === 'function') {
        root.Elab2ArcRedesign.refreshAll();
      }
    }

    const agentSwitch = /** @type {HTMLInputElement | null} */ (document.getElementById('enableAgenticModeSwitch'));
    if (agentSwitch) {
      const isAgentic = root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function'
        ? root.Elab2ArcStore.getState().aiMode === 'thorough'
        : root.localStorage.getItem('llmAgenticMode') === 'agentic';
      agentSwitch.checked = isAgentic;
      updateAgenticLocalHint();
    }
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
    root.handleConsentStatusCheckboxChange = handleConsentStatusCheckboxChange;
    root.requestCloudLlmConsent = requestCloudLlmConsent;
    root.showCloudLlmPrivacyNotice = showCloudLlmPrivacyNotice;
    root.toggleTogetherAPIKeyField = toggleTogetherAPIKeyField;
    root.saveModelSelection = saveModelSelection;
    root.toggleLocalModelsSection = toggleLocalModelsSection;
    root.toggleArcLocalModelsPanel = toggleArcLocalModelsPanel;
    root.selectLocalProvider = selectLocalProvider;
    root.selectOmlxProvider = () => selectLocalProvider('omlx');
    root.updateAgenticLocalHint = updateAgenticLocalHint;
    root.toggleAgenticMode = toggleAgenticMode;
    root.updateProviderVisibility = updateProviderVisibility;
    root.saveApiProvider = saveApiProvider;
    root.loadApiProvider = loadApiProvider;
    root.fetchOmlxModels = () => fetchLocalSelectModels({
      provider: 'omlx', label: 'oMLX', selectId: 'omlxModel', storageKey: 'omlxModel',
      url: 'http://127.0.0.1:8082/v1/models', preferPattern: /inkling/i,
      connectError: 'Could not connect to oMLX (http://127.0.0.1:8082). Is oMLX running?'
    });
    root.saveOmlxModel = () => {
      const el = /** @type {HTMLSelectElement | null} */ (document.getElementById('omlxModel'));
      if (el) persistProviderModel('omlx', 'omlxModel', el.value, true);
    };
    root.fetchLMStudioModels = () => fetchLocalSelectModels({
      provider: 'lmstudio', label: 'LM Studio', selectId: 'lmstudioModel', storageKey: 'lmstudioModel',
      url: 'http://localhost:1234/v1/models', filterEmbeddings: false,
      connectError: 'Could not connect to LM Studio. Is it running?'
    });
    root.saveLMStudioModel = () => {
      const el = /** @type {HTMLSelectElement | null} */ (document.getElementById('lmstudioModel'));
      if (el) persistProviderModel('lmstudio', 'lmstudioModel', el.value, true);
    };
    root.saveCustomEndpoint = () => {
      const endpointInput = /** @type {HTMLInputElement | null} */ (document.getElementById('llmCustomEndpoint'));
      if (!endpointInput) return;
      if (root.Elab2ArcStore && typeof root.Elab2ArcStore.getState === 'function') {
        root.Elab2ArcStore.getState().setCustomEndpoint(endpointInput.value);
      } else {
        root.localStorage.setItem('llmCustomEndpoint', endpointInput.value);
      }
    };
    root.saveCustomModel = () => {
      const el = /** @type {HTMLInputElement | null} */ (document.getElementById('llmCustomModel'));
      if (el) persistProviderModel('custom', 'llmCustomModel', el.value.trim(), true);
    };
    root.fetchCustomModels = fetchCustomModels;

    if (!domListenerBound && typeof root.addEventListener === 'function') {
      domListenerBound = true;
      if (typeof document !== 'undefined' && document.readyState !== 'loading') {
        hydrateLlmSettingsDom();
      } else {
        root.addEventListener('DOMContentLoaded', hydrateLlmSettingsDom);
      }
    }
  }

  const api = {
    init,
    CLOUD_LLM_PROVIDERS,
    providerConsentGiven,
    renderConsentStatusUI,
    toggleTogetherAPIKeyField,
    validateTogetherAPIKeyAsync,
    hydrateLlmSettingsDom,
    resolveCustomModelsUrl,
    extractChatModels
  };

  root.Elab2ArcLlmSettingsUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
