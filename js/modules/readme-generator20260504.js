// =============================================================================
// README GENERATOR MODULE (Advanced / Streaming / Compact ARC-Index Workflow)
// Analyzes a cloned ARC repository using a compact structural ARC index
// (<= 600 chars/entry) and streams LLM documentation via Elab2ArcLLM.chatCompletion()
// with clean fallback to callTogetherAI or deterministic local Markdown.
// =============================================================================

(function(window) {
  'use strict';

  const MODULE_VERSION = '20261208-001';
  const MAX_FILE_CONTENT = 2000;
  const MAX_JSON_READ_CHARS = 524288;
  const MAX_ENTRY_SUMMARY_CHARS = 600;
  const MAX_INVESTIGATION_SUMMARY_CHARS = 600;
  const MAX_ABSTRACT_ENTRY_CHARS = 280;
  const DEFAULT_BATCH_SIZE = 4;
  const SINGLE_BATCH_THRESHOLD = 6;
  const ADVANCED_README_STORAGE_KEY = 'elab2arc_enable_advanced_readme';
  const NO_DOM_STREAM_SENTINEL = '__elab2arc_readme_no_dom__';

  const TEXT_EXTENSIONS = ['.md', '.txt', '.csv', '.tsv', '.json', '.xml', '.html'];
  const PROTOCOL_DOC_EXTENSIONS = ['.md', '.txt', '.html'];
  const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.bmp', '.webp'];

  // Shared mutable feature flag — disabled by default as an Advanced feature.
  let advancedReadmeEnabled = false;

  // ===========================================================================
  // FEATURE FLAG HELPERS
  // ===========================================================================

  function readLocalStorageFlag() {
    try {
      if (window.localStorage && typeof window.localStorage.getItem === 'function') {
        return window.localStorage.getItem(ADVANCED_README_STORAGE_KEY) === 'true';
      }
    } catch (_) {
      // ignore storage access errors in restricted contexts
    }
    return false;
  }

  function isAdvancedReadmeEnabled(options) {
    if (options && options.forceEnable === true) return true;
    if (advancedReadmeEnabled === true) return true;
    if (readLocalStorageFlag()) return true;
    return false;
  }

  function setAdvancedReadmeEnabled(enabled, options = {}) {
    advancedReadmeEnabled = Boolean(enabled);
    if (options && options.persist) {
      try {
        if (window.localStorage) {
          if (advancedReadmeEnabled) {
            window.localStorage.setItem(ADVANCED_README_STORAGE_KEY, 'true');
          } else {
            window.localStorage.removeItem(ADVANCED_README_STORAGE_KEY);
          }
        }
      } catch (_) {
        // ignore storage access errors
      }
    }
    return advancedReadmeEnabled;
  }

  function getDisabledReason() {
    return 'Advanced AI README generation is currently disabled by default. Enable it via Advanced Settings, localStorage ("' +
      ADVANCED_README_STORAGE_KEY + '" = "true"), or opts.forceEnable = true.';
  }

  // ===========================================================================
  // FILE & STRING HELPERS
  // ===========================================================================

  function getExtension(filename) {
    const idx = String(filename || '').lastIndexOf('.');
    return idx >= 0 ? String(filename).slice(idx).toLowerCase() : '';
  }

  function isTextFile(filename) {
    return TEXT_EXTENSIONS.includes(getExtension(filename));
  }

  function isProtocolDocFile(filename) {
    return PROTOCOL_DOC_EXTENSIONS.includes(getExtension(filename));
  }

  function isImageFile(filename) {
    return IMAGE_EXTENSIONS.includes(getExtension(filename));
  }

  function memfsPathJoin(...segments) {
    const joined = segments.filter(s => s != null && s !== '').join('/');
    const stack = [];
    joined.split('/').forEach(segment => {
      if (segment === '.' || segment === '') return;
      if (segment === '..') {
        if (stack.length > 0 && stack[stack.length - 1] !== '') stack.pop();
      } else {
        stack.push(segment);
      }
    });
    let normalized = stack.join('/');
    if (normalized.endsWith('/') && normalized !== '') {
      normalized = normalized.slice(0, -1);
    }
    const isAbsolute = joined.startsWith('/');
    return isAbsolute ? `/${normalized}` : normalized || '.';
  }

  function getMemfs() {
    return (window.FS && window.FS.fs) || null;
  }

  function readTruncatedFile(filePath, maxChars = MAX_FILE_CONTENT) {
    try {
      const fs = getMemfs();
      if (!fs || !fs.existsSync(filePath)) return null;
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return null;

      const content = fs.readFileSync(filePath, 'utf8');
      if (typeof content !== 'string') return '';
      if (maxChars > 0 && content.length > maxChars) {
        return content.slice(0, maxChars) + '\n... [truncated]';
      }
      return content;
    } catch (e) {
      console.warn('[ReadmeGen] Could not read file:', filePath, e.message);
      return null;
    }
  }

  function readRawFileSize(filePath) {
    try {
      const fs = getMemfs();
      if (!fs || !fs.existsSync(filePath)) return 0;
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return 0;
      if (typeof stat.size === 'number' && stat.size >= 0) return stat.size;
      const content = fs.readFileSync(filePath, 'utf8');
      return typeof content === 'string' ? content.length : 0;
    } catch (_) {
      return 0;
    }
  }

  function readJsonSafe(filePath, maxChars = MAX_JSON_READ_CHARS) {
    try {
      const fs = getMemfs();
      if (!fs || !fs.existsSync(filePath)) return null;
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return null;
      if (typeof stat.size === 'number' && stat.size > maxChars * 4) {
        return null;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw || raw.length > maxChars) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function listDirectory(dirPath) {
    try {
      const fs = getMemfs();
      if (!fs || !fs.existsSync(dirPath)) return [];
      const stat = fs.statSync(dirPath);
      if (!stat.isDirectory()) return [];
      return fs.readdirSync(dirPath).filter(e => e !== '.' && e !== '..' && !String(e).startsWith('.'));
    } catch (_) {
      return [];
    }
  }

  function encodeRelativeMarkdownPath(relPath) {
    return String(relPath || '')
      .replace(/^\/+/, '')
      .split('/')
      .filter(Boolean)
      .map(seg => encodeURIComponent(seg).replace(/\(/g, '%28').replace(/\)/g, '%29'))
      .join('/');
  }

  function escapeMarkdownLinkText(text) {
    return String(text || '').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  }

  function normalizeLookupKey(name) {
    return String(name || '')
      .trim()
      .replace(/^(\.\/)?(assays|studies)\//i, '')
      .replace(/\/README\.md$/i, '')
      .replace(/\/+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  }

  function cleanInlineText(text, maxLen = 180) {
    const cleaned = String(text || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length <= maxLen) return cleaned;
    return cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
  }

  function hardCapText(text, maxChars) {
    const str = String(text || '');
    if (str.length <= maxChars) return str;
    if (maxChars <= 1) return str.slice(0, maxChars);
    return str.slice(0, maxChars - 1).trimEnd() + '…';
  }

  function reconcileChildReadmeMap(expectedNames, llmMap) {
    const out = {};
    const matchedLlmKeys = new Set();
    const rawMap = (llmMap && typeof llmMap === 'object') ? llmMap : {};
    const llmKeys = Object.keys(rawMap);

    for (const expected of expectedNames) {
      if (typeof rawMap[expected] === 'string' && rawMap[expected].trim()) {
        out[expected] = rawMap[expected];
        matchedLlmKeys.add(expected);
        continue;
      }
      const normExpected = normalizeLookupKey(expected);
      const foundKey = llmKeys.find(k => !matchedLlmKeys.has(k) && normalizeLookupKey(k) === normExpected);
      if (foundKey && typeof rawMap[foundKey] === 'string' && rawMap[foundKey].trim()) {
        out[expected] = rawMap[foundKey];
        matchedLlmKeys.add(foundKey);
      }
    }
    return out;
  }

  /**
   * Recursively collect all image files under a directory tree.
   * Returns array of { name, path, relPath } where relPath is relative to baseRoot.
   */
  function collectImagesRecursive(dirPath, baseRoot, excludeDirs) {
    const images = [];
    const fs = getMemfs();
    if (!fs || !fs.existsSync(dirPath)) return images;

    const exclusions = new Set(excludeDirs || []);
    const base = memfsPathJoin(baseRoot);

    function walk(currentPath) {
      const entries = listDirectory(currentPath);
      entries.forEach(entry => {
        if (exclusions.has(entry)) return;
        const entryPath = memfsPathJoin(currentPath, entry);
        try {
          const stat = fs.statSync(entryPath);
          if (stat.isDirectory()) {
            walk(entryPath);
          } else if (stat.isFile() && isImageFile(entry)) {
            let relPath = entryPath;
            if (entryPath.startsWith(base + '/')) {
              relPath = entryPath.slice(base.length + 1);
            }
            relPath = relPath.replace(/^\/+/, '');
            images.push({ name: entry, path: entryPath, relPath });
          }
        } catch (_) {
          // skip unreadable entries
        }
      });
    }

    walk(dirPath);
    return images;
  }

  function collectFolderContents(folderPath, options = {}) {
    const includeContent = options.includeContent !== false;
    const maxChars = options.maxChars || MAX_FILE_CONTENT;
    const result = {
      textFiles: [],
      images: [],
      otherFiles: [],
      rawTextChars: 0
    };
    const fs = getMemfs();
    if (!fs) return result;
    const files = listDirectory(folderPath);
    files.forEach(file => {
      const fullPath = memfsPathJoin(folderPath, file);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) return;
        if (isTextFile(file)) {
          const rawSize = readRawFileSize(fullPath);
          result.rawTextChars += rawSize;
          const content = includeContent ? (readTruncatedFile(fullPath, maxChars) || '') : '';
          result.textFiles.push({ name: file, path: fullPath, content, rawSize });
        } else if (isImageFile(file)) {
          result.images.push({ name: file, path: fullPath });
        } else {
          result.otherFiles.push({ name: file, path: fullPath, ext: getExtension(file) });
        }
      } catch (_) {
        // skip
      }
    });
    return result;
  }

  // ===========================================================================
  // COMPACT ARC-INDEX EXTRACTION (TOKEN-SAVING STRUCTURAL SUMMARIZER)
  // ===========================================================================

  function extractConversionMetaSummary(folderPath) {
    const candidates = [
      memfsPathJoin(folderPath, 'conversion_metadata.json'),
      memfsPathJoin(folderPath, 'elab2arc-metadata', 'latest.json'),
      memfsPathJoin(folderPath, 'elab2arc-metadata', 'conversion_metadata.json')
    ];
    for (const p of candidates) {
      const parsed = readJsonSafe(p);
      if (!parsed || typeof parsed !== 'object') continue;
      const elab = parsed.source?.elabftw || parsed.elabftw || {};
      const res = parsed.results || {};
      const title = cleanInlineText(elab.title || parsed.title || parsed.experimentTitle || '', 90);
      const author = cleanInlineText(elab.author || parsed.author || '', 50);
      const experimentId = elab.experimentId || parsed.experimentId || '';
      const entryType = elab.type || parsed.type || '';
      const samplesExtracted = Number(res.samplesExtracted || parsed.samplesExtracted || 0) || 0;
      const protocolsExtracted = Number(res.protocolsExtracted || parsed.protocolsExtracted || 0) || 0;
      const dataFiles = Array.isArray(parsed.files?.dataFiles) ? parsed.files.dataFiles.filter(Boolean).slice(0, 6) : [];
      return {
        path: p,
        title,
        author,
        experimentId: String(experimentId || ''),
        entryType: String(entryType || ''),
        samplesExtracted,
        protocolsExtracted,
        dataFiles
      };
    }
    return null;
  }

  function extractInvestigationMeta(gitRoot) {
    const fs = getMemfs();
    const info = {
      hasInvestigationXlsx: Boolean(fs && fs.existsSync(memfsPathJoin(gitRoot, 'isa.investigation.xlsx'))),
      title: '',
      identifier: '',
      description: '',
      people: [],
      submissionDate: '',
      conversionMeta: extractConversionMetaSummary(gitRoot)
    };

    const jsonCandidates = [
      memfsPathJoin(gitRoot, 'isa.investigation.json'),
      memfsPathJoin(gitRoot, 'investigation.json')
    ];
    for (const p of jsonCandidates) {
      const obj = readJsonSafe(p);
      if (!obj || typeof obj !== 'object') continue;
      info.title = cleanInlineText(obj.title || obj.Title || '', 100);
      info.identifier = cleanInlineText(obj.identifier || obj.Identifier || '', 60);
      info.description = cleanInlineText(obj.description || obj.Description || '', 220);
      info.submissionDate = cleanInlineText(obj.submissionDate || obj.SubmissionDate || '', 30);
      const peopleArr = obj.people || obj.contacts || obj.Contacts || [];
      if (Array.isArray(peopleArr)) {
        info.people = peopleArr.slice(0, 5).map(person => {
          if (typeof person === 'string') return cleanInlineText(person, 40);
          const fn = person.firstName || person.FirstName || '';
          const ln = person.lastName || person.LastName || '';
          return cleanInlineText(`${fn} ${ln}`.trim() || person.name || '', 40);
        }).filter(Boolean);
      }
      break;
    }

    if (!info.title && info.conversionMeta?.title) {
      info.title = info.conversionMeta.title;
    }
    return info;
  }

  function formatParamValue(val) {
    if (Array.isArray(val)) {
      const uniq = Array.from(new Set(val.map(v => String(v ?? '').trim()).filter(Boolean)));
      if (uniq.length === 0) return '';
      if (uniq.length <= 3) return uniq.join('/');
      return `${uniq.slice(0, 2).join('/')}…(${uniq.length})`;
    }
    if (val && typeof val === 'object') {
      return cleanInlineText(val.annotationValue || val.value || val.name || '', 32);
    }
    return cleanInlineText(String(val ?? ''), 32);
  }

  function extractProtocolJsonSummary(jsonObj) {
    const out = {
      stepNames: [],
      topParams: [],
      organisms: [],
      sampleCount: 0,
      measurementType: '',
      technologyType: ''
    };
    if (!jsonObj || typeof jsonObj !== 'object') return out;

    const seenSteps = new Set();
    const seenParams = new Set();
    const seenOrganisms = new Set();

    const addStep = (name) => {
      const clean = cleanInlineText(name, 48);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!seenSteps.has(key) && out.stepNames.length < 8) {
        seenSteps.add(key);
        out.stepNames.push(clean);
      }
    };

    const addParam = (name, value, unit) => {
      const pName = cleanInlineText(name, 32);
      if (!pName) return;
      const pVal = formatParamValue(value);
      const pUnit = cleanInlineText(
        (unit && typeof unit === 'object') ? (unit.annotationValue || unit.name || '') : (unit || ''),
        16
      );
      const label = pVal ? `${pName}=${pVal}${pUnit ? ' ' + pUnit : ''}` : pName;
      const key = pName.toLowerCase();
      if (!seenParams.has(key) && out.topParams.length < 8) {
        seenParams.add(key);
        out.topParams.push(label);
      }
    };

    const addOrganism = (org) => {
      const clean = cleanInlineText(org, 48);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!seenOrganisms.has(key) && out.organisms.length < 4) {
        seenOrganisms.add(key);
        out.organisms.push(clean);
      }
    };

    // Measurement / technology hints
    const mt = jsonObj.measurementType?.annotationValue || jsonObj.measurementType || jsonObj.MeasurementType || '';
    const tt = jsonObj.technologyType?.annotationValue || jsonObj.technologyType || jsonObj.TechnologyType || '';
    if (mt) out.measurementType = cleanInlineText(mt, 48);
    if (tt) out.technologyType = cleanInlineText(tt, 48);

    // Samples
    const samples = Array.isArray(jsonObj.samples) ? jsonObj.samples : [];
    if (samples.length > 0) {
      out.sampleCount = Math.max(out.sampleCount, samples.length);
      for (const s of samples) {
        if (s && s.organism) addOrganism(s.organism);
        if (Array.isArray(s?.characteristics)) {
          for (const ch of s.characteristics) {
            if (/organism|species|strain/i.test(String(ch?.category || '')) && ch?.value) {
              addOrganism(ch.value);
            }
          }
        }
      }
    }

    // Shape A: elab2ARC LLM / extraction JSON { protocols: [{ name, parameters: [...] }] }
    const protocols = Array.isArray(jsonObj.protocols)
      ? jsonObj.protocols
      : (Array.isArray(jsonObj.steps) ? jsonObj.steps : (Array.isArray(jsonObj) ? jsonObj : []));

    for (const p of protocols) {
      if (!p) continue;
      if (typeof p === 'string') {
        addStep(p);
        continue;
      }
      addStep(p.name || p.title || p.step || p.protocolName);
      const params = Array.isArray(p.parameters) ? p.parameters : (Array.isArray(p.parameterValues) ? p.parameterValues : []);
      for (const param of params) {
        if (!param) continue;
        const pName = param.name || param.category?.parameterName?.annotationValue || param.category?.name || '';
        const pVal = param.value !== undefined ? param.value : param.val;
        const pUnit = param.unit || '';
        addParam(pName, pVal, pUnit);
      }
    }

    // Shape B: ISA processSequence
    if (Array.isArray(jsonObj.processSequence)) {
      for (const proc of jsonObj.processSequence) {
        if (!proc) continue;
        addStep(proc.executesProtocol?.name || proc.name);
        if (Array.isArray(proc.parameterValues)) {
          for (const pv of proc.parameterValues) {
            const pName = pv?.category?.parameterName?.annotationValue || pv?.category?.name || pv?.name || '';
            addParam(pName, pv?.value, pv?.unit);
          }
        }
      }
    }

    // Shape C: single protocol object at root
    if (out.stepNames.length === 0 && (jsonObj.name || jsonObj.title)) {
      addStep(jsonObj.name || jsonObj.title);
    }
    if (Array.isArray(jsonObj.parameters)) {
      for (const param of jsonObj.parameters) {
        if (param) addParam(param.name, param.value, param.unit);
      }
    }

    return out;
  }

  function extractProtocolTextDigest(text, maxLen = 180) {
    if (!text) return '';
    const stripped = String(text)
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/```[\s\S]*?```/g, ' ');
    const lines = stripped.split('\n').map(l => l.trim()).filter(Boolean);
    const picked = [];
    let len = 0;
    for (const line of lines) {
      // Skip markdown table divider rows and pure URLs
      if (/^\|?[-:\s|]+\|?$/.test(line)) continue;
      if (/^https?:\/\/\S+$/.test(line)) continue;
      const clean = line.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '').replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      if (len + clean.length + 2 > maxLen) {
        const rem = maxLen - len;
        if (rem > 20) picked.push(clean.slice(0, rem - 1).trimEnd() + '…');
        break;
      }
      picked.push(clean);
      len += clean.length + 2;
      if (picked.length >= 4) break;
    }
    return picked.join('; ');
  }

  function formatCompactFileList(names, maxItems = 6) {
    if (!names || names.length === 0) return '';
    if (names.length <= maxItems) return names.join(', ');
    return `${names.slice(0, maxItems).join(', ')} (+${names.length - maxItems} more)`;
  }

  /**
   * Build a strictly budgeted <= maxChars (default 600) summary for a single study or assay.
   * Priority order:
   *   1. Header/metadata (title, author, sample count, measurement/tech)
   *   2. Protocol steps & top parameters (from protocols/*.json)
   *   3. Exact image relative paths (required for accurate inline image links)
   *   4. Protocol & dataset/resource filenames
   *   5. Compact protocol text digest (only if space remains)
   */
  function formatCompactEntrySummary(kind, entry, maxChars = MAX_ENTRY_SUMMARY_CHARS) {
    const budget = Math.max(120, Number(maxChars) || MAX_ENTRY_SUMMARY_CHARS);
    const dataLabel = kind === 'study' ? 'Resources' : 'Dataset';
    const parts = [];

    // 1. Metadata line
    const metaBits = [];
    if (entry.conversionMeta?.title && entry.conversionMeta.title.toLowerCase() !== entry.name.toLowerCase()) {
      metaBits.push(`Title: ${entry.conversionMeta.title}`);
    }
    if (entry.conversionMeta?.author) metaBits.push(`Author: ${entry.conversionMeta.author}`);
    if (entry.protocolSummary.organisms.length > 0) {
      metaBits.push(`Organism: ${entry.protocolSummary.organisms.slice(0, 2).join(', ')}`);
    }
    const sampleCount = entry.protocolSummary.sampleCount || entry.conversionMeta?.samplesExtracted || 0;
    if (sampleCount > 0) metaBits.push(`Samples: ${sampleCount}`);
    if (entry.protocolSummary.measurementType) metaBits.push(`Measurement: ${entry.protocolSummary.measurementType}`);
    if (entry.protocolSummary.technologyType) metaBits.push(`Tech: ${entry.protocolSummary.technologyType}`);
    if (metaBits.length > 0) {
      parts.push(metaBits.join(' | '));
    }

    // 2. Steps & top parameters from protocols/*.json
    if (entry.protocolSummary.stepNames.length > 0) {
      parts.push(`Steps: ${entry.protocolSummary.stepNames.slice(0, 6).join(' -> ')}`);
    }
    if (entry.protocolSummary.topParams.length > 0) {
      parts.push(`Params: ${entry.protocolSummary.topParams.slice(0, 6).join(', ')}`);
    }

    // 3. Files & exact images
    const protoNames = [
      ...entry.protocols.textFiles.map(f => f.name),
      ...entry.protocols.otherFiles.map(f => f.name)
    ];
    if (protoNames.length > 0) {
      parts.push(`Protocols: ${formatCompactFileList(protoNames, 5)}`);
    }
    const dataBucket = kind === 'study' ? entry.resources : entry.dataset;
    const dataNames = [
      ...(dataBucket.textFiles || []).map(f => f.name),
      ...(dataBucket.otherFiles || []).map(f => f.name)
    ];
    if (dataNames.length > 0) {
      parts.push(`${dataLabel}: ${formatCompactFileList(dataNames, 6)}`);
    }
    if (entry.allImages && entry.allImages.length > 0) {
      const imgPaths = entry.allImages.slice(0, 5).map(img => `./${img.relPath}`);
      const more = entry.allImages.length > 5 ? ` (+${entry.allImages.length - 5} more)` : '';
      parts.push(`Images: ${imgPaths.join(', ')}${more}`);
    }

    let summary = parts.join('\n');

    // 4. Add concise text digest ONLY when structured JSON steps are absent and room remains in budget
    if (entry.protocolSummary.stepNames.length === 0 && entry.protocolTextDigest && summary.length + 14 < budget) {
      const avail = budget - summary.length - 10;
      if (avail >= 24) {
        const snippet = hardCapText(entry.protocolTextDigest, avail);
        summary = summary ? `${summary}\nNotes: ${snippet}` : `Notes: ${snippet}`;
      }
    }

    if (!summary) {
      summary = `${kind === 'study' ? 'Study' : 'Assay'} folder "${entry.name}" (no protocol metadata found).`;
    }

    return hardCapText(summary, budget);
  }

  function inspectArcEntry(kind, name, entryPath, maxCharsPerEntry) {
    const fs = getMemfs();
    const dataFolderName = kind === 'study' ? 'resources' : 'dataset';
    const protocolsDir = memfsPathJoin(entryPath, 'protocols');
    const dataDir = memfsPathJoin(entryPath, dataFolderName);

    // Do NOT read raw CSV/TSV dataset bodies — only filenames + raw sizes for metrics
    const protocols = collectFolderContents(protocolsDir, { includeContent: false });
    const dataBucket = collectFolderContents(dataDir, { includeContent: false });
    const allImages = collectImagesRecursive(entryPath, entryPath, ['.git']);
    const conversionMeta = extractConversionMetaSummary(entryPath);

    // Aggregate structured info from protocols/*.json and compact snippets from protocols/*.md|txt|html
    const aggSummary = {
      stepNames: [],
      topParams: [],
      organisms: [],
      sampleCount: 0,
      measurementType: '',
      technologyType: ''
    };
    const seenSteps = new Set();
    const seenParams = new Set();
    const seenOrganisms = new Set();
    const textDigests = [];

    for (const tf of protocols.textFiles) {
      const ext = getExtension(tf.name);
      if (ext === '.json') {
        const parsed = readJsonSafe(tf.path);
        if (parsed) {
          const s = extractProtocolJsonSummary(parsed);
          for (const st of s.stepNames) {
            if (!seenSteps.has(st.toLowerCase()) && aggSummary.stepNames.length < 8) {
              seenSteps.add(st.toLowerCase());
              aggSummary.stepNames.push(st);
            }
          }
          for (const pr of s.topParams) {
            const pKey = pr.split('=')[0].toLowerCase();
            if (!seenParams.has(pKey) && aggSummary.topParams.length < 8) {
              seenParams.add(pKey);
              aggSummary.topParams.push(pr);
            }
          }
          for (const org of s.organisms) {
            if (!seenOrganisms.has(org.toLowerCase()) && aggSummary.organisms.length < 4) {
              seenOrganisms.add(org.toLowerCase());
              aggSummary.organisms.push(org);
            }
          }
          aggSummary.sampleCount = Math.max(aggSummary.sampleCount, s.sampleCount);
          if (!aggSummary.measurementType && s.measurementType) aggSummary.measurementType = s.measurementType;
          if (!aggSummary.technologyType && s.technologyType) aggSummary.technologyType = s.technologyType;
        }
      } else if (isProtocolDocFile(tf.name) && textDigests.length < 2) {
        // Read only a small prefix (<= 1600 chars) to extract headings/key lines
        const prefix = readTruncatedFile(tf.path, 1600);
        const digest = extractProtocolTextDigest(prefix, 180);
        if (digest) textDigests.push(digest);
      }
    }

    // Track raw size of conversion metadata files as well
    let metaRawChars = 0;
    if (conversionMeta?.path) {
      metaRawChars += readRawFileSize(conversionMeta.path);
    }

    const entry = {
      kind,
      name,
      path: entryPath,
      protocols,
      [dataFolderName]: dataBucket,
      allImages,
      conversionMeta,
      protocolSummary: aggSummary,
      protocolTextDigest: textDigests.join(' | '),
      hasIsaXlsx: Boolean(fs && fs.existsSync(memfsPathJoin(entryPath, kind === 'study' ? 'isa.study.xlsx' : 'isa.assay.xlsx'))),
      hasDatamapXlsx: kind === 'assay' && Boolean(fs && fs.existsSync(memfsPathJoin(entryPath, 'isa.datamap.xlsx'))),
      rawTextChars: protocols.rawTextChars + dataBucket.rawTextChars + metaRawChars
    };

    entry.compactSummary = formatCompactEntrySummary(kind, entry, maxCharsPerEntry);
    return entry;
  }

  /**
   * Build a compact structural ARC index from memfs without dumping raw protocol text.
   * Every study and assay compactSummary is strictly budgeted to <= maxCharsPerEntry (default 600).
   */
  async function buildCompactArcIndex(gitRoot, options = {}) {
    const fs = getMemfs();
    if (!fs) throw new Error('MEMfs not available');

    const maxCharsPerEntry = Math.max(120, Number(options.maxCharsPerEntry) || MAX_ENTRY_SUMMARY_CHARS);
    const arcName = String(gitRoot || '').replace(/\/$/, '').split('/').pop() || 'ARC Project';

    const rootFolder = collectFolderContents(gitRoot, { includeContent: false });
    const rootAllImages = collectImagesRecursive(gitRoot, gitRoot, ['.git']);
    const investigation = extractInvestigationMeta(gitRoot);

    const studies = {};
    const studiesPath = memfsPathJoin(gitRoot, 'studies');
    if (fs.existsSync(studiesPath)) {
      for (const studyName of listDirectory(studiesPath)) {
        const studyPath = memfsPathJoin(studiesPath, studyName);
        try {
          if (!fs.statSync(studyPath).isDirectory()) continue;
        } catch (_) { continue; }
        studies[studyName] = inspectArcEntry('study', studyName, studyPath, maxCharsPerEntry);
      }
    }

    const assays = {};
    const assaysPath = memfsPathJoin(gitRoot, 'assays');
    if (fs.existsSync(assaysPath)) {
      for (const assayName of listDirectory(assaysPath)) {
        const assayPath = memfsPathJoin(assaysPath, assayName);
        try {
          if (!fs.statSync(assayPath).isDirectory()) continue;
        } catch (_) { continue; }
        assays[assayName] = inspectArcEntry('assay', assayName, assayPath, maxCharsPerEntry);
      }
    }

    const studyNames = Object.keys(studies);
    const assayNames = Object.keys(assays);

    // Compact investigation summary (<= 600 chars)
    const invLines = [
      `ARC: ${arcName}`,
      `Tree: ${studyNames.length} study(ies) [${studyNames.join(', ') || 'none'}], ${assayNames.length} assay(s) [${assayNames.join(', ') || 'none'}]`
    ];
    if (investigation.title) invLines.push(`Investigation: ${investigation.title}`);
    if (investigation.description) invLines.push(`Description: ${investigation.description}`);
    if (investigation.people.length > 0) invLines.push(`People: ${investigation.people.join(', ')}`);
    if (investigation.hasInvestigationXlsx) invLines.push('Metadata: isa.investigation.xlsx present');
    const investigationSummary = hardCapText(invLines.join('\n'), MAX_INVESTIGATION_SUMMARY_CHARS);

    let rawRepoTextChars = rootFolder.rawTextChars;
    let compactIndexChars = investigationSummary.length;
    for (const s of Object.values(studies)) {
      rawRepoTextChars += s.rawTextChars;
      compactIndexChars += s.compactSummary.length;
    }
    for (const a of Object.values(assays)) {
      rawRepoTextChars += a.rawTextChars;
      compactIndexChars += a.compactSummary.length;
    }

    const savedChars = Math.max(0, rawRepoTextChars - compactIndexChars);
    const savedPct = rawRepoTextChars > 0 ? Math.round((savedChars / rawRepoTextChars) * 100) : 0;

    return {
      gitRoot,
      arcName,
      maxCharsPerEntry,
      investigation,
      investigationSummary,
      root: {
        path: gitRoot,
        textFiles: rootFolder.textFiles,
        images: rootFolder.images,
        otherFiles: rootFolder.otherFiles,
        allImages: rootAllImages
      },
      studies,
      assays,
      metrics: {
        studyCount: studyNames.length,
        assayCount: assayNames.length,
        rawRepoTextChars,
        compactIndexChars,
        estimatedRawTokens: Math.ceil(rawRepoTextChars / 4),
        estimatedCompactTokens: Math.ceil(compactIndexChars / 4),
        savedChars,
        savedPct
      }
    };
  }

  /**
   * Backwards-compatible repo data collector (now properly truncates files!).
   */
  async function collectRepoData(gitRoot) {
    const fs = getMemfs();
    if (!fs) throw new Error('MEMfs not available');

    const data = {
      root: { path: gitRoot, files: [], textFiles: [], images: [], otherFiles: [] },
      studies: {},
      assays: {}
    };

    const rootItems = listDirectory(gitRoot);
    rootItems.forEach(item => {
      const itemPath = memfsPathJoin(gitRoot, item);
      try {
        const stat = fs.statSync(itemPath);
        if (stat.isFile()) {
          if (isTextFile(item)) {
            const content = readTruncatedFile(itemPath, MAX_FILE_CONTENT);
            data.root.textFiles.push({ name: item, content: content || '' });
          } else if (isImageFile(item)) {
            data.root.images.push({ name: item, relPath: itemPath.startsWith(gitRoot + '/') ? itemPath.slice(gitRoot.length + 1) : item });
          } else {
            data.root.otherFiles.push({ name: item, ext: getExtension(item) });
          }
        }
      } catch (_) { /* skip */ }
    });

    data.root.allImages = collectImagesRecursive(gitRoot, gitRoot, ['.git']);

    const studiesPath = memfsPathJoin(gitRoot, 'studies');
    if (fs.existsSync(studiesPath)) {
      listDirectory(studiesPath).forEach(studyName => {
        const studyPath = memfsPathJoin(studiesPath, studyName);
        try {
          if (!fs.statSync(studyPath).isDirectory()) return;
        } catch (_) { return; }

        const studyData = {
          name: studyName,
          path: studyPath,
          protocols: collectFolderContents(memfsPathJoin(studyPath, 'protocols')),
          resources: collectFolderContents(memfsPathJoin(studyPath, 'resources')),
          isaStudy: null,
          allImages: collectImagesRecursive(studyPath, studyPath, ['.git'])
        };
        const isaStudyPath = memfsPathJoin(studyPath, 'isa.study.xlsx');
        if (fs.existsSync(isaStudyPath)) {
          studyData.isaStudy = { present: true, path: isaStudyPath };
        }
        data.studies[studyName] = studyData;
      });
    }

    const assaysPath = memfsPathJoin(gitRoot, 'assays');
    if (fs.existsSync(assaysPath)) {
      listDirectory(assaysPath).forEach(assayName => {
        const assayPath = memfsPathJoin(assaysPath, assayName);
        try {
          if (!fs.statSync(assayPath).isDirectory()) return;
        } catch (_) { return; }

        const assayData = {
          name: assayName,
          path: assayPath,
          protocols: collectFolderContents(memfsPathJoin(assayPath, 'protocols')),
          dataset: collectFolderContents(memfsPathJoin(assayPath, 'dataset')),
          isaAssay: null,
          allImages: collectImagesRecursive(assayPath, assayPath, ['.git'])
        };
        const isaAssayPath = memfsPathJoin(assayPath, 'isa.assay.xlsx');
        if (fs.existsSync(isaAssayPath)) {
          assayData.isaAssay = { present: true, path: isaAssayPath };
        }
        data.assays[assayName] = assayData;
      });
    }

    return data;
  }

  // ===========================================================================
  // COMPACT PROMPT BUILDERS
  // ===========================================================================

  const SYSTEM_PROMPT_ENTRIES =
    'You are a scientific documentation assistant for ARC (Annotated Research Context) repositories. ' +
    'Given a compact structural ARC index, write concise, accurate README.md files for each listed study and assay. ' +
    'Return ONLY a valid RFC 8259 JSON object with top-level keys "studies" and "assays" mapping exact folder names to Markdown strings. ' +
    'Never wrap in markdown fences or add commentary. Never invent files or paths.';

  const SYSTEM_PROMPT_ABSTRACT =
    'You are a scientific documentation assistant for ARC repositories. ' +
    'Given compact study and assay digests, write a concise 2-3 sentence scientific abstract and a 1-sentence dataOverview. ' +
    'Return ONLY a valid RFC 8259 JSON object: {"abstract":"...","dataOverview":"..."}. No extra text.';

  function buildCompactPrompt(arcIndex, subsetEntries) {
    const studiesList = subsetEntries
      ? subsetEntries.filter(e => e.kind === 'study')
      : Object.values(arcIndex.studies || {});
    const assaysList = subsetEntries
      ? subsetEntries.filter(e => e.kind === 'assay')
      : Object.values(arcIndex.assays || {});

    let prompt = `## Compact ARC Index\n${arcIndex.investigationSummary || `ARC: ${arcIndex.arcName || 'ARC'}`}\n`;

    if (studiesList.length > 0) {
      prompt += `\n## Studies (${studiesList.length})\n`;
      for (const s of studiesList) {
        const body = s.compactSummary || formatCompactEntrySummary('study', s, arcIndex.maxCharsPerEntry);
        prompt += `\n### Study: ${s.name}\n${body}\n`;
      }
    }

    if (assaysList.length > 0) {
      prompt += `\n## Assays (${assaysList.length})\n`;
      for (const a of assaysList) {
        const body = a.compactSummary || formatCompactEntrySummary('assay', a, arcIndex.maxCharsPerEntry);
        prompt += `\n### Assay: ${a.name}\n${body}\n`;
      }
    }

    const expectedKeys = {
      studies: studiesList.map(s => s.name),
      assays: assaysList.map(a => a.name)
    };

    prompt += `\n## Output Format (STRICT JSON ONLY)
Return ONLY one JSON object matching these exact folder keys:
${JSON.stringify({
  studies: Object.fromEntries(expectedKeys.studies.map(n => [n, `# ${n}\\n...`])),
  assays: Object.fromEntries(expectedKeys.assays.map(n => [n, `# ${n}\\n...`]))
}, null, 2)}

Rules:
- Keep each README concise (title, 1 short paragraph summary, bullet steps if known, Protocols & Dataset/Resources file links, inline images using exact listed ./paths).
- Link ONLY files and images explicitly listed above. Do NOT invent files.
- Do NOT generate a root README.`;

    return prompt;
  }

  /**
   * Backwards-compatible buildPrompt accepting either a compactArcIndex or legacy repoData.
   */
  function buildPrompt(repoDataOrIndex) {
    if (repoDataOrIndex && typeof repoDataOrIndex.investigationSummary === 'string') {
      return buildCompactPrompt(repoDataOrIndex);
    }
    // Convert legacy collectRepoData shape into compact summaries on the fly
    const studies = {};
    for (const [name, s] of Object.entries(repoDataOrIndex?.studies || {})) {
      const textDigest = (s.protocols?.textFiles || [])
        .slice(0, 2)
        .map(tf => extractProtocolTextDigest(tf.content, 160))
        .filter(Boolean)
        .join(' | ');
      const entry = {
        kind: 'study',
        name,
        protocols: s.protocols || { textFiles: [], otherFiles: [] },
        resources: s.resources || { textFiles: [], otherFiles: [] },
        allImages: s.allImages || [],
        conversionMeta: null,
        protocolSummary: { stepNames: [], topParams: [], organisms: [], sampleCount: 0, measurementType: '', technologyType: '' },
        protocolTextDigest: textDigest
      };
      entry.compactSummary = formatCompactEntrySummary('study', entry, MAX_ENTRY_SUMMARY_CHARS);
      studies[name] = entry;
    }
    const assays = {};
    for (const [name, a] of Object.entries(repoDataOrIndex?.assays || {})) {
      const textDigest = (a.protocols?.textFiles || [])
        .slice(0, 2)
        .map(tf => extractProtocolTextDigest(tf.content, 160))
        .filter(Boolean)
        .join(' | ');
      const entry = {
        kind: 'assay',
        name,
        protocols: a.protocols || { textFiles: [], otherFiles: [] },
        dataset: a.dataset || { textFiles: [], otherFiles: [] },
        allImages: a.allImages || [],
        conversionMeta: null,
        protocolSummary: { stepNames: [], topParams: [], organisms: [], sampleCount: 0, measurementType: '', technologyType: '' },
        protocolTextDigest: textDigest
      };
      entry.compactSummary = formatCompactEntrySummary('assay', entry, MAX_ENTRY_SUMMARY_CHARS);
      assays[name] = entry;
    }
    const arcName = String(repoDataOrIndex?.root?.path || 'ARC Project').replace(/\/$/, '').split('/').pop() || 'ARC Project';
    return buildCompactPrompt({
      arcName,
      maxCharsPerEntry: MAX_ENTRY_SUMMARY_CHARS,
      investigationSummary: `ARC: ${arcName}\nStudies: ${Object.keys(studies).join(', ') || 'none'}\nAssays: ${Object.keys(assays).join(', ') || 'none'}`,
      studies,
      assays
    });
  }

  function buildCompactAbstractPrompt(arcIndex, childReadmes) {
    let prompt = `ARC: ${arcIndex?.arcName || 'ARC Project'}\n`;
    if (arcIndex?.investigation?.title) {
      prompt += `Investigation: ${arcIndex.investigation.title}\n`;
    }
    prompt += `\n### Studies\n`;
    const studyEntries = Object.entries(childReadmes.studies || {});
    if (studyEntries.length === 0) {
      prompt += `(none)\n`;
    } else {
      for (const [name, content] of studyEntries) {
        const digest = extractProtocolTextDigest(content, MAX_ABSTRACT_ENTRY_CHARS);
        prompt += `- ${name}: ${digest}\n`;
      }
    }

    prompt += `\n### Assays\n`;
    const assayEntries = Object.entries(childReadmes.assays || {});
    if (assayEntries.length === 0) {
      prompt += `(none)\n`;
    } else {
      for (const [name, content] of assayEntries) {
        const digest = extractProtocolTextDigest(content, MAX_ABSTRACT_ENTRY_CHARS);
        prompt += `- ${name}: ${digest}\n`;
      }
    }

    prompt += `\nReturn ONLY JSON: {"abstract": "2-3 sentence scientific summary", "dataOverview": "1 sentence overview of measurements, technologies, and file types"}.`;
    return prompt;
  }

  // ===========================================================================
  // DETERMINISTIC LOCAL MARKDOWN GENERATORS (OFFLINE / FALLBACK)
  // ===========================================================================

  function buildFallbackEntryReadme(kind, name, entryData) {
    const label = kind === 'study' ? 'Study' : 'Assay';
    const dataFolder = kind === 'study' ? 'resources' : 'dataset';
    const dataBucket = kind === 'study' ? entryData?.resources : entryData?.dataset;
    const meta = entryData?.conversionMeta || null;
    const pSum = entryData?.protocolSummary || null;

    let md = `# ${name}\n\n`;
    const introBits = [];
    if (meta?.title && meta.title.toLowerCase() !== String(name).toLowerCase()) {
      introBits.push(`${label} derived from **${meta.title}**${meta.author ? ` (author: ${meta.author})` : ''}.`);
    } else {
      introBits.push(`${label} folder in this ARC repository${meta?.author ? ` (author: ${meta.author})` : ''}.`);
    }
    if (pSum?.organisms?.length > 0) {
      introBits.push(`Organism(s): ${pSum.organisms.join(', ')}.`);
    }
    if (pSum?.measurementType || pSum?.technologyType) {
      const mt = [pSum.measurementType, pSum.technologyType].filter(Boolean).join(' / ');
      introBits.push(`Measurement / Technology: ${mt}.`);
    }
    md += introBits.join(' ') + '\n\n';

    if (pSum && (pSum.stepNames.length > 0 || pSum.topParams.length > 0)) {
      md += `## Protocol Summary\n\n`;
      for (const step of pSum.stepNames) {
        md += `- ${step}\n`;
      }
      if (pSum.topParams.length > 0) {
        md += `\nKey parameters: ${pSum.topParams.join(', ')}.\n`;
      }
      md += `\n`;
    } else if (entryData?.protocolTextDigest) {
      md += `## Summary\n\n${entryData.protocolTextDigest}\n\n`;
    }

    const protoFiles = [
      ...((entryData?.protocols?.textFiles || []).map(f => f.name)),
      ...((entryData?.protocols?.otherFiles || []).map(f => f.name))
    ];
    if (protoFiles.length > 0) {
      md += `## Protocols\n\n`;
      for (const fname of protoFiles) {
        md += `- [${escapeMarkdownLinkText(fname)}](./${encodeRelativeMarkdownPath(`protocols/${fname}`)})\n`;
      }
      md += `\n`;
    }

    const dataFiles = [
      ...((dataBucket?.textFiles || []).map(f => f.name)),
      ...((dataBucket?.otherFiles || []).map(f => f.name))
    ];
    if (dataFiles.length > 0) {
      md += `## ${kind === 'study' ? 'Resources' : 'Dataset'}\n\n`;
      for (const fname of dataFiles) {
        md += `- [${escapeMarkdownLinkText(fname)}](./${encodeRelativeMarkdownPath(`${dataFolder}/${fname}`)})\n`;
      }
      md += `\n`;
    }

    const imgs = entryData?.allImages || [];
    if (imgs.length > 0) {
      md += `## Images\n\n`;
      for (const img of imgs) {
        md += `![${escapeMarkdownLinkText(img.name)}](./${encodeRelativeMarkdownPath(img.relPath)})\n\n`;
      }
    }
    return md;
  }

  function buildDeterministicAbstract(arcIndex) {
    const studies = Object.values(arcIndex?.studies || {});
    const assays = Object.values(arcIndex?.assays || {});
    const organisms = new Set();
    const steps = new Set();
    const extensions = new Set();

    for (const e of [...studies, ...assays]) {
      for (const org of (e.protocolSummary?.organisms || [])) organisms.add(org);
      for (const st of (e.protocolSummary?.stepNames || [])) {
        if (steps.size < 5) steps.add(st);
      }
      const bucket = e.kind === 'study' ? e.resources : e.dataset;
      for (const f of [...(bucket?.textFiles || []), ...(bucket?.otherFiles || [])]) {
        const ext = getExtension(f.name);
        if (ext) extensions.add(ext);
      }
    }

    const titlePart = arcIndex?.investigation?.title || arcIndex?.arcName || 'This ARC repository';
    const orgPart = organisms.size > 0 ? ` investigating ${Array.from(organisms).slice(0, 3).join(', ')}` : '';
    const stepPart = steps.size > 0 ? ` Key workflow steps include ${Array.from(steps).join(', ')}.` : '';
    const abstract = `${titlePart} organizes ${studies.length} study(ies) and ${assays.length} assay(s)${orgPart}.${stepPart}`;
    const extPart = extensions.size > 0 ? ` Data artifacts include ${Array.from(extensions).slice(0, 6).join(', ')} files.` : '';
    const dataOverview = `Structured ISA-ARC repository containing ${studies.length} study folder(s) and ${assays.length} assay folder(s).${extPart}`;
    return { abstract, dataOverview };
  }

  // ===========================================================================
  // STREAMING SINK & LLM ENGINE (chatCompletion -> callTogetherAI -> local)
  // ===========================================================================

  function createStreamSink(opts) {
    const containerId = typeof opts.streamContainerId === 'string' && opts.streamContainerId.trim()
      ? opts.streamContainerId.trim()
      : null;
    const onStreamDelta = typeof opts.onStreamDelta === 'function' ? opts.onStreamDelta : null;
    let expectedDomLen = 0;
    let totalStreamedChars = 0;

    function getEl() {
      if (!containerId || !window.document || typeof window.document.getElementById !== 'function') {
        return null;
      }
      return window.document.getElementById(containerId);
    }

    function clear() {
      const el = getEl();
      if (el && opts.clearStream !== false) {
        if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.clearLLMStream === 'function') {
          window.Elab2ArcLLM.clearLLMStream(containerId);
        } else {
          el.textContent = '';
        }
        expectedDomLen = 0;
      } else if (el) {
        if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.flushLLMStream === 'function') {
          window.Elab2ArcLLM.flushLLMStream(containerId);
        }
        expectedDomLen = String(el.textContent || '').length;
      }
    }

    function appendBanner(text) {
      if (!text) return;
      if (containerId && window.Elab2ArcLLM && typeof window.Elab2ArcLLM.flushLLMStream === 'function') {
        window.Elab2ArcLLM.flushLLMStream(containerId);
      }
      const el = getEl();
      if (el) {
        el.textContent = String(el.textContent || '') + text;
        expectedDomLen = el.textContent.length;
        try { el.scrollTop = el.scrollHeight; } catch (_) {}
      }
    }

    function syncDomLen() {
      if (containerId && window.Elab2ArcLLM && typeof window.Elab2ArcLLM.flushLLMStream === 'function') {
        window.Elab2ArcLLM.flushLLMStream(containerId);
      }
      const el = getEl();
      expectedDomLen = el ? String(el.textContent || '').length : 0;
    }

    function emitDelta(payload) {
      const delta = String(payload?.delta || '');
      if (!delta) return;
      totalStreamedChars += delta.length;

      const el = getEl();
      if (el) {
        const llmBuffered = Boolean(
          containerId &&
          window.Elab2ArcLLM &&
          typeof window.Elab2ArcLLM.hasPendingLLMStream === 'function' &&
          window.Elab2ArcLLM.hasPendingLLMStream(containerId)
        );
        const currentLen = String(el.textContent || '').length;
        // Avoid double-append if Elab2ArcLLM.chatCompletion already wrote (or buffered) via appendToLLMStream
        if (!llmBuffered && currentLen === expectedDomLen) {
          el.textContent = String(el.textContent || '') + delta;
        }
        expectedDomLen = String(el.textContent || '').length;
        try { el.scrollTop = el.scrollHeight; } catch (_) {}
      }

      if (onStreamDelta) {
        try {
          onStreamDelta({
            kind: payload.kind || 'content',
            delta,
            phase: payload.phase || 'entries',
            batchIndex: payload.batchIndex || 0,
            batchCount: payload.batchCount || 1,
            accumulatedChars: totalStreamedChars
          });
        } catch (_) {
          // isolate user callback errors
        }
      }
    }

    return {
      containerId,
      clear,
      appendBanner,
      syncDomLen,
      emitDelta,
      getTotalStreamedChars: () => totalStreamedChars
    };
  }

  function isNonRetryableProviderError(msg) {
    return /privacy consent|missing .*api key|quota.*exhausted|daily .*token pool/i.test(String(msg || ''));
  }

  async function invokeStreamingLLM({
    systemPrompt,
    userPrompt,
    phase,
    taskName,
    maxTokens,
    temperature = 0.3,
    batchIndex = 0,
    batchCount = 1,
    signal = null,
    streamSink = null
  }) {
    const llm = window.Elab2ArcLLM;
    if (!llm) {
      return { text: '', mode: 'deterministic', model: null, usage: null, error: 'LLM service not available' };
    }

    // 1. Primary path: Elab2ArcLLM.chatCompletion() with real-time streaming
    if (typeof llm.chatCompletion === 'function') {
      let receivedContentDeltas = 0;
      if (streamSink) streamSink.syncDomLen();

      const res = await llm.chatCompletion({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        maxTokens,
        temperature,
        mode: 'oneshot',
        signal: signal || undefined,
        streamContainerId: streamSink?.containerId || NO_DOM_STREAM_SENTINEL,
        onStreamDelta: (evt) => {
          const delta = typeof evt === 'string' ? evt : (evt?.delta || '');
          const kind = (evt && typeof evt === 'object' && evt.kind) ? evt.kind : 'content';
          if (kind === 'content' && delta) receivedContentDeltas += delta.length;
          if (streamSink && delta) {
            streamSink.emitDelta({ kind, delta, phase, batchIndex, batchCount });
          }
        }
      });

      if (res?.aborted || signal?.aborted) {
        const err = new Error(res?.error || 'README generation cancelled by user');
        err.name = 'AbortError';
        err.isUserAbort = true;
        throw err;
      }

      const content = typeof res?.content === 'string' ? res.content : '';
      // If chatCompletion answered with a non-streaming JSON response, emit a synthetic delta
      if (content && receivedContentDeltas === 0 && streamSink) {
        streamSink.emitDelta({ kind: 'content', delta: content, phase, batchIndex, batchCount });
      }

      if (content.trim()) {
        return {
          text: content,
          mode: 'chatCompletion',
          model: res?.model || null,
          usage: res?.usage || null,
          error: null
        };
      }

      const chatErr = res?.error || 'Empty response from chatCompletion';
      if (isNonRetryableProviderError(chatErr) || typeof llm.callTogetherAI !== 'function') {
        return {
          text: '',
          mode: 'deterministic',
          model: res?.model || null,
          usage: res?.usage || null,
          error: chatErr
        };
      }
      // Fall through to callTogetherAI fallback when chatCompletion failed transiently and callTogetherAI exists
      console.warn('[ReadmeGen] chatCompletion failed, trying callTogetherAI fallback:', chatErr);
    }

    // 2. Fallback path: Elab2ArcLLM.callTogetherAI (backwards-compatible with older mocks/providers)
    if (typeof llm.callTogetherAI === 'function') {
      if (streamSink) streamSink.syncDomLen();
      const metadata = { task: taskName || (phase === 'abstract' ? 'readme_abstract_generation' : 'readme_generation') };
      const options = {
        streamContainerId: streamSink?.containerId || NO_DOM_STREAM_SENTINEL,
        rawPrompt: true,
        temperature,
        maxTokens
      };
      const result = await llm.callTogetherAI(userPrompt, false, metadata, options);
      const text = typeof result === 'string'
        ? result
        : (result && typeof result === 'object' ? JSON.stringify(result) : '');
      if (text && streamSink) {
        streamSink.emitDelta({ kind: 'content', delta: text, phase, batchIndex, batchCount });
      }
      if (text.trim()) {
        return {
          text,
          mode: 'callTogetherAI',
          model: null,
          usage: null,
          error: null
        };
      }
      return {
        text: '',
        mode: 'deterministic',
        model: null,
        usage: null,
        error: (typeof llm.getLastLLMError === 'function' && llm.getLastLLMError()) || 'Empty response from callTogetherAI'
      };
    }

    return { text: '', mode: 'deterministic', model: null, usage: null, error: 'No LLM method available' };
  }

  // ===========================================================================
  // JSON EXTRACTION (THINKING-BLOCK & REPAIR AWARE)
  // ===========================================================================

  function stripThinking(text) {
    if (!text) return '';
    let s = String(text);
    if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.stripThinkingBlocks === 'function') {
      try { s = window.Elab2ArcLLM.stripThinkingBlocks(s); } catch (_) {}
    }
    return s
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/<think>[\s\S]*$/gi, '')
      .trim();
  }

  function extractJSONFromResponse(text) {
    if (!text) return null;
    if (typeof text === 'object') return text;

    const cleaned = stripThinking(text);
    if (!cleaned) return null;

    // 1. Direct parse
    try {
      return JSON.parse(cleaned);
    } catch (_) {}

    // 2. Reuse Elab2ArcLLM.tryParseJsonResponse when available (includes repairJSON & truncated recovery)
    if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.tryParseJsonResponse === 'function') {
      try {
        const res = window.Elab2ArcLLM.tryParseJsonResponse(cleaned, ' readme');
        if (res && res.parsed && typeof res.parsed === 'object') {
          return res.parsed;
        }
      } catch (_) {}
    }

    // 3. Markdown code fence
    const fenceMatch = cleaned.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
    if (fenceMatch) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch (_) {}
    }

    // 4. First { ... } block + optional repairJSON
    const braceMatch = cleaned.match(/\{[\s\S]*\}/);
    if (braceMatch) {
      try {
        return JSON.parse(braceMatch[0]);
      } catch (_) {
        if (window.Elab2ArcLLM && typeof window.Elab2ArcLLM.repairJSON === 'function') {
          try {
            const repaired = window.Elab2ArcLLM.repairJSON(braceMatch[0]);
            if (repaired) return JSON.parse(repaired);
          } catch (_) {}
        }
      }
    }

    return null;
  }

  // ===========================================================================
  // ROOT README BUILDER
  // ===========================================================================

  function extractTitle(markdown) {
    const match = String(markdown || '').match(/^#\s+(.+)$/m);
    return match ? match[1].trim() : '';
  }

  function extractSteps(markdown) {
    if (!markdown) return [];
    const steps = [];
    const lines = String(markdown).split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);
      if (bulletMatch) {
        steps.push(bulletMatch[1]);
        continue;
      }
      const numMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (numMatch) {
        steps.push(numMatch[1]);
      }
    }
    return steps;
  }

  function findImagesForEntry(allImages, entryType, entryName) {
    if (!allImages) return [];
    const prefix = `${entryType}/${entryName}/`;
    return allImages.filter(img => img.relPath.startsWith(prefix));
  }

  function buildRootReadmeMarkdown(arcName, abstract, dataOverview, childReadmes, allImages) {
    let md = `# ${arcName}\n\n`;

    if (abstract) {
      md += `## Abstract\n\n${abstract}\n\n`;
    }

    md += `## ARC Structure\n\n`;

    const studyNames = Object.keys(childReadmes.studies || {});
    const assayNames = Object.keys(childReadmes.assays || {});

    if (studyNames.length > 0) {
      md += `### Studies\n\n`;
      for (const name of studyNames) {
        const content = childReadmes.studies[name];
        const title = escapeMarkdownLinkText(extractTitle(content) || name);
        const studyLink = `./${encodeRelativeMarkdownPath(`studies/${name}/README.md`)}`;
        md += `#### [${title}](${studyLink})\n\n`;

        const steps = extractSteps(content);
        if (steps.length > 0) {
          for (const step of steps) {
            md += `- ${step}\n`;
          }
          md += `\n`;
        }

        const entryImages = findImagesForEntry(allImages, 'studies', name);
        for (const img of entryImages) {
          md += `![${escapeMarkdownLinkText(img.name)}](./${encodeRelativeMarkdownPath(img.relPath)})\n\n`;
        }
      }
    }

    if (assayNames.length > 0) {
      md += `### Assays\n\n`;
      for (const name of assayNames) {
        const content = childReadmes.assays[name];
        const title = escapeMarkdownLinkText(extractTitle(content) || name);
        const assayLink = `./${encodeRelativeMarkdownPath(`assays/${name}/README.md`)}`;
        md += `#### [${title}](${assayLink})\n\n`;

        const steps = extractSteps(content);
        if (steps.length > 0) {
          for (const step of steps) {
            md += `- ${step}\n`;
          }
          md += `\n`;
        }

        const entryImages = findImagesForEntry(allImages, 'assays', name);
        for (const img of entryImages) {
          md += `![${escapeMarkdownLinkText(img.name)}](./${encodeRelativeMarkdownPath(img.relPath)})\n\n`;
        }
      }
    }

    if (dataOverview) {
      md += `## Data Overview\n\n${dataOverview}\n\n`;
    }

    md += `## License\n\nThis project is licensed under CC BY 4.0 unless otherwise specified.\n\n`;
    md += `---\n\n*This ARC documentation was generated by [elab2ARC](https://github.com/nfdi4plants/elab2arc)*\n`;

    return md;
  }

  // ===========================================================================
  // FILE WRITING & GIT STAGING
  // ===========================================================================

  async function writeReadmeFiles(gitRoot, readmeData) {
    const fs = getMemfs();
    if (!fs) throw new Error('MEMfs not available');

    const written = [];

    if (readmeData.root) {
      const rootPath = memfsPathJoin(gitRoot, 'README.md');
      await fs.promises.writeFile(rootPath, readmeData.root);
      const verifyRoot = fs.readFileSync(rootPath, 'utf8');
      console.log('[ReadmeGen] Wrote root README:', rootPath, '| chars:', verifyRoot.length);
      written.push(rootPath);
    }

    if (readmeData.studies) {
      for (const [studyName, content] of Object.entries(readmeData.studies)) {
        if (!content) continue;
        const studyDir = memfsPathJoin(gitRoot, 'studies', studyName);
        if (!fs.existsSync(studyDir)) {
          fs.mkdirSync(studyDir, { recursive: true });
        }
        const studyReadmePath = memfsPathJoin(studyDir, 'README.md');
        await fs.promises.writeFile(studyReadmePath, content);
        written.push(studyReadmePath);
      }
    }

    if (readmeData.assays) {
      for (const [assayName, content] of Object.entries(readmeData.assays)) {
        if (!content) continue;
        const assayDir = memfsPathJoin(gitRoot, 'assays', assayName);
        if (!fs.existsSync(assayDir)) {
          fs.mkdirSync(assayDir, { recursive: true });
        }
        const assayReadmePath = memfsPathJoin(assayDir, 'README.md');
        await fs.promises.writeFile(assayReadmePath, content);
        written.push(assayReadmePath);
      }
    }

    return written;
  }

  async function stageReadmeFiles(gitRoot, filePaths) {
    if (!window.git || !window.git.add) {
      console.warn('[ReadmeGen] git not available, skipping staging');
      return;
    }
    const fs = getMemfs();
    for (const filePath of filePaths) {
      try {
        const relativePath = filePath.replace(gitRoot, '').replace(/^\//, '');
        await window.git.add({ fs, dir: gitRoot, filepath: relativePath });
      } catch (e) {
        console.warn('[ReadmeGen] Could not stage file:', filePath, e.message);
      }
    }
  }

  // ===========================================================================
  // CORE WORKFLOW IMPLEMENTATION
  // ===========================================================================

  function chunkEntriesForBatches(entries, batchSize) {
    if (entries.length <= SINGLE_BATCH_THRESHOLD) {
      return entries.length > 0 ? [entries] : [];
    }
    const size = Math.max(1, Number(batchSize) || DEFAULT_BATCH_SIZE);
    const batches = [];
    for (let i = 0; i < entries.length; i += size) {
      batches.push(entries.slice(i, i + size));
    }
    return batches;
  }

  async function runGenerateARCReadmesPreview(gitRoot, options = {}, defaultEnforceFlag = true) {
    const opts = Object.assign({
      onProgress: null,
      onStep: null,
      onStreamDelta: null,
      streamContainerId: null,
      clearStream: true,
      forceEnable: false,
      enforceFeatureFlag: defaultEnforceFlag,
      throwIfDisabled: false,
      useLLM: true,
      maxCharsPerEntry: MAX_ENTRY_SUMMARY_CHARS,
      batchSize: DEFAULT_BATCH_SIZE,
      signal: null
    }, options);

    if (!gitRoot) {
      throw new Error('gitRoot is required');
    }

    const arcName = String(gitRoot).replace(/\/$/, '').split('/').pop() || 'ARC Project';
    const steps = [];
    const warnings = [];
    const TOTAL_STEPS = 5;

    const emitStep = (step, index, status, title, detail, progress, meta) => {
      const evt = {
        step,
        index,
        total: TOTAL_STEPS,
        status,
        title,
        detail: detail || '',
        progress: typeof progress === 'number' ? progress : 0,
        timestamp: Date.now(),
        ...(meta ? { meta } : {})
      };
      steps.push(evt);
      if (typeof opts.onStep === 'function') {
        try { opts.onStep(evt); } catch (_) {}
      }
      if (typeof opts.onProgress === 'function') {
        try { opts.onProgress(detail ? `${title}: ${detail}` : title, evt.progress); } catch (_) {}
      }
      return evt;
    };

    // Feature flag gate (disabled by default for Advanced README API)
    if (opts.enforceFeatureFlag && !isAdvancedReadmeEnabled(opts)) {
      const reason = getDisabledReason();
      warnings.push(reason);
      emitStep('disabled', 0, 'disabled', 'Advanced README generation is disabled', reason, 0, {
        storageKey: ADVANCED_README_STORAGE_KEY
      });
      if (opts.throwIfDisabled) {
        const err = new Error(reason);
        err.code = 'ADVANCED_README_DISABLED';
        throw err;
      }
      return {
        disabled: true,
        reason,
        gitRoot,
        arcName,
        rootReadme: '',
        assayReadmes: [],
        studyReadmes: [],
        abstract: '',
        dataOverview: '',
        warnings,
        steps,
        metrics: {
          llmMode: 'disabled',
          streamedChars: 0,
          promptChars: 0
        }
      };
    }

    const streamSink = createStreamSink(opts);
    streamSink.clear();

    console.log('[ReadmeGen] v' + MODULE_VERSION + ' building compact streaming README preview for:', gitRoot);

    // STEP 1: Build compact structural ARC index
    emitStep('index', 1, 'running', 'Indexing ARC structure', 'Scanning investigation, studies, assays, and compact protocol metadata...', 10);
    const arcIndex = await buildCompactArcIndex(gitRoot, { maxCharsPerEntry: opts.maxCharsPerEntry });
    const expectedStudies = Object.keys(arcIndex.studies);
    const expectedAssays = Object.keys(arcIndex.assays);
    const allEntries = [
      ...Object.values(arcIndex.studies),
      ...Object.values(arcIndex.assays)
    ];

    emitStep(
      'index',
      1,
      'completed',
      'Indexed ARC structure',
      `${expectedStudies.length} study(ies), ${expectedAssays.length} assay(s) | compact index ${arcIndex.metrics.compactIndexChars} chars (${arcIndex.metrics.savedPct}% smaller than ${arcIndex.metrics.rawRepoTextChars} raw chars)`,
      20,
      arcIndex.metrics
    );
    streamSink.appendBanner(`[Step 1/${TOTAL_STEPS}] Indexed ${expectedStudies.length} study(ies), ${expectedAssays.length} assay(s) (compact: ${arcIndex.metrics.compactIndexChars} chars)\n`);

    // STEP 2: Plan hierarchical execution
    const hasLLM = Boolean(
      opts.useLLM !== false &&
      window.Elab2ArcLLM &&
      (typeof window.Elab2ArcLLM.chatCompletion === 'function' || typeof window.Elab2ArcLLM.callTogetherAI === 'function')
    );
    const plannedEngine = !hasLLM
      ? 'deterministic'
      : (typeof window.Elab2ArcLLM.chatCompletion === 'function' ? 'chatCompletion' : 'callTogetherAI');
    const batches = chunkEntriesForBatches(allEntries, opts.batchSize);

    emitStep(
      'plan',
      2,
      'completed',
      'Planned hierarchical README workflow',
      hasLLM
        ? `Using ${plannedEngine} (${batches.length || 0} batch(es), <= ${arcIndex.maxCharsPerEntry} chars/entry)`
        : 'LLM unavailable; using deterministic local Markdown generator',
      28,
      { engine: plannedEngine, batchCount: batches.length, maxCharsPerEntry: arcIndex.maxCharsPerEntry }
    );

    // STEP 3: Generate study & assay READMEs (batched + real-time streaming)
    let llmReadmeData = { studies: {}, assays: {} };
    let actualLlmMode = hasLLM ? plannedEngine : 'deterministic';
    let modelUsed = null;
    let totalPromptChars = 0;
    const usageTotals = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

    const recordUsage = (u) => {
      if (!u || typeof u !== 'object') return;
      usageTotals.prompt_tokens += Number(u.prompt_tokens || 0);
      usageTotals.completion_tokens += Number(u.completion_tokens || 0);
      usageTotals.total_tokens += Number(u.total_tokens || 0);
    };

    if (batches.length > 0 && hasLLM) {
      emitStep('entries', 3, 'running', 'Generating study & assay READMEs', `Streaming ${allEntries.length} folder(s) across ${batches.length} batch(es)...`, 35);
      let anyBatchSucceeded = false;

      for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        if (opts.signal?.aborted) {
          const err = new Error('README generation cancelled by user');
          err.name = 'AbortError';
          err.isUserAbort = true;
          throw err;
        }
        const batch = batches[bIdx];
        const batchPrompt = buildCompactPrompt(arcIndex, batch);
        totalPromptChars += batchPrompt.length;

        streamSink.appendBanner(`\n[Step 3/${TOTAL_STEPS}] Streaming batch ${bIdx + 1}/${batches.length} (${batch.map(e => e.name).join(', ')})...\n`);

        try {
          const batchMaxTokens = Math.min(3072, Math.max(900, batch.length * 480));
          const llmRes = await invokeStreamingLLM({
            systemPrompt: SYSTEM_PROMPT_ENTRIES,
            userPrompt: batchPrompt,
            phase: 'entries',
            taskName: 'readme_generation',
            maxTokens: batchMaxTokens,
            temperature: 0.3,
            batchIndex: bIdx,
            batchCount: batches.length,
            signal: opts.signal,
            streamSink
          });

          if (llmRes.model) modelUsed = llmRes.model;
          recordUsage(llmRes.usage);

          if (llmRes.text) {
            actualLlmMode = llmRes.mode;
            const parsed = extractJSONFromResponse(llmRes.text);
            if (parsed && typeof parsed === 'object') {
              anyBatchSucceeded = true;
              if (parsed.studies && typeof parsed.studies === 'object') {
                Object.assign(llmReadmeData.studies, parsed.studies);
              }
              if (parsed.assays && typeof parsed.assays === 'object') {
                Object.assign(llmReadmeData.assays, parsed.assays);
              }
            } else {
              warnings.push(`Batch ${bIdx + 1}: AI response could not be parsed as JSON; using deterministic READMEs for omitted folders.`);
            }
          } else {
            warnings.push(`AI README generation returned empty (${llmRes.error || 'no output'}); using deterministic READMEs.`);
            if (isNonRetryableProviderError(llmRes.error)) {
              actualLlmMode = 'deterministic';
              break;
            }
          }
        } catch (llmErr) {
          if (llmErr?.name === 'AbortError' || llmErr?.isUserAbort) {
            emitStep('entries', 3, 'error', 'README generation cancelled', llmErr.message, 0);
            throw llmErr;
          }
          warnings.push(`AI README generation failed (${llmErr.message || llmErr}); generated deterministic READMEs.`);
          if (isNonRetryableProviderError(llmErr?.message)) {
            actualLlmMode = 'deterministic';
            break;
          }
        }
      }

      if (!anyBatchSucceeded) {
        actualLlmMode = 'deterministic';
      }
      emitStep(
        'entries',
        3,
        anyBatchSucceeded ? 'completed' : 'fallback',
        anyBatchSucceeded ? 'Generated study & assay READMEs' : 'Used deterministic study & assay READMEs',
        `Processed ${expectedStudies.length} study(ies) and ${expectedAssays.length} assay(s)`,
        68,
        { mode: actualLlmMode, model: modelUsed }
      );
    } else {
      if (!hasLLM && allEntries.length > 0) {
        warnings.push('LLM unavailable; generated deterministic local Markdown READMEs.');
        streamSink.appendBanner(`\n[Step 3/${TOTAL_STEPS}] LLM unavailable — generating deterministic local Markdown...\n`);
      }
      emitStep(
        'entries',
        3,
        allEntries.length === 0 ? 'skipped' : 'fallback',
        allEntries.length === 0 ? 'No studies or assays found' : 'Generated deterministic study & assay READMEs',
        `${expectedStudies.length} study(ies), ${expectedAssays.length} assay(s)`,
        68,
        { mode: 'deterministic' }
      );
    }

    // Reconcile LLM keys to exact folder names and guarantee every discovered study/assay gets a README
    const matchedStudies = reconcileChildReadmeMap(expectedStudies, llmReadmeData.studies);
    const matchedAssays = reconcileChildReadmeMap(expectedAssays, llmReadmeData.assays);

    const childReadmes = { studies: {}, assays: {} };
    const studyReadmes = [];
    for (const name of expectedStudies) {
      let content = matchedStudies[name];
      if (!content) {
        content = buildFallbackEntryReadme('study', name, arcIndex.studies[name]);
        if (actualLlmMode !== 'deterministic') {
          warnings.push(`Study "${name}" was omitted by AI; filled with deterministic README.`);
        }
      }
      childReadmes.studies[name] = content;
      studyReadmes.push({ path: `studies/${name}/README.md`, name, content });
    }

    const assayReadmes = [];
    for (const name of expectedAssays) {
      let content = matchedAssays[name];
      if (!content) {
        content = buildFallbackEntryReadme('assay', name, arcIndex.assays[name]);
        if (actualLlmMode !== 'deterministic') {
          warnings.push(`Assay "${name}" was omitted by AI; filled with deterministic README.`);
        }
      }
      childReadmes.assays[name] = content;
      assayReadmes.push({ path: `assays/${name}/README.md`, name, content });
    }

    // STEP 4: Synthesize project abstract & dataOverview (hierarchical bottom-up)
    let abstract = '';
    let dataOverview = '';
    const hasChildren = studyReadmes.length > 0 || assayReadmes.length > 0;
    if (hasChildren) {
      if (hasLLM && actualLlmMode !== 'deterministic') {
        emitStep('abstract', 4, 'running', 'Synthesizing project abstract', 'Streaming root abstract & data overview from compact digests...', 76);
        streamSink.appendBanner(`\n[Step 4/${TOTAL_STEPS}] Synthesizing project abstract...\n`);
        try {
          const abstractPrompt = buildCompactAbstractPrompt(arcIndex, childReadmes);
          totalPromptChars += abstractPrompt.length;
          const absRes = await invokeStreamingLLM({
            systemPrompt: SYSTEM_PROMPT_ABSTRACT,
            userPrompt: abstractPrompt,
            phase: 'abstract',
            taskName: 'readme_abstract_generation',
            maxTokens: 600,
            temperature: 0.3,
            batchIndex: 0,
            batchCount: 1,
            signal: opts.signal,
            streamSink
          });
          if (absRes.model && !modelUsed) modelUsed = absRes.model;
          recordUsage(absRes.usage);

          const abstractData = extractJSONFromResponse(absRes.text);
          if (abstractData && typeof abstractData === 'object') {
            abstract = String(abstractData.abstract || '').trim();
            dataOverview = String(abstractData.dataOverview || '').trim();
          }
        } catch (absErr) {
          if (absErr?.name === 'AbortError' || absErr?.isUserAbort) {
            emitStep('abstract', 4, 'error', 'README generation cancelled', absErr.message, 0);
            throw absErr;
          }
          warnings.push(`Abstract generation skipped (${absErr.message || absErr}).`);
        }
      }

      if (!abstract || !dataOverview) {
        const det = buildDeterministicAbstract(arcIndex);
        if (!abstract) abstract = det.abstract;
        if (!dataOverview) dataOverview = det.dataOverview;
      }

      emitStep('abstract', 4, 'completed', 'Synthesized project abstract', abstract.slice(0, 100), 88);
    } else {
      emitStep('abstract', 4, 'skipped', 'Skipped abstract synthesis', 'No studies or assays to summarize', 88);
    }

    // STEP 5: Assemble root README
    emitStep('assemble', 5, 'running', 'Assembling root README', `Linking ${studyReadmes.length} study(ies) and ${assayReadmes.length} assay(s)...`, 94);
    const rootReadme = buildRootReadmeMarkdown(
      arcName,
      abstract,
      dataOverview,
      childReadmes,
      arcIndex.root.allImages
    );

    if (actualLlmMode === 'deterministic' && streamSink.getTotalStreamedChars() === 0) {
      streamSink.emitDelta({
        kind: 'content',
        delta: rootReadme,
        phase: 'assemble',
        batchIndex: 0,
        batchCount: 1
      });
    }

    const metrics = Object.assign({}, arcIndex.metrics, {
      llmMode: actualLlmMode,
      modelUsed,
      promptChars: totalPromptChars,
      streamedChars: streamSink.getTotalStreamedChars(),
      batchCount: batches.length,
      usage: usageTotals.total_tokens > 0 ? usageTotals : null
    });

    emitStep(
      'assemble',
      5,
      'completed',
      'README preview ready',
      `Built ${1 + studyReadmes.length + assayReadmes.length} README file(s) via ${actualLlmMode}`,
      100,
      metrics
    );
    streamSink.appendBanner(`\n[Done] Preview ready (${1 + studyReadmes.length + assayReadmes.length} README file(s), mode: ${actualLlmMode})\n`);

    return {
      disabled: false,
      gitRoot,
      arcName,
      rootReadme,
      assayReadmes,
      studyReadmes,
      abstract,
      dataOverview,
      warnings,
      steps,
      metrics,
      compactIndex: arcIndex
    };
  }

  /**
   * Persist a previously generated (and optionally user-edited) preview into memfs
   * and stage it in git when requested.
   */
  async function applyARCReadmesPreview(gitRoot, preview, options = {}) {
    const opts = Object.assign({ stageGit: true, onProgress: null }, options);
    const targetRoot = gitRoot || preview?.gitRoot;
    if (!targetRoot) throw new Error('gitRoot is required');
    if (!preview) throw new Error('preview is required');

    const readmeData = {
      root: preview.rootReadme || '',
      studies: {},
      assays: {}
    };
    for (const s of (preview.studyReadmes || [])) {
      if (s && s.name && s.content) readmeData.studies[s.name] = s.content;
    }
    for (const a of (preview.assayReadmes || [])) {
      if (a && a.name && a.content) readmeData.assays[a.name] = a.content;
    }

    if (opts.onProgress) opts.onProgress('Writing README.md files...');
    const allWritten = await writeReadmeFiles(targetRoot, readmeData);

    if (opts.stageGit && allWritten.length > 0) {
      if (opts.onProgress) opts.onProgress('Staging README files in git...');
      await stageReadmeFiles(targetRoot, allWritten);
    }

    return {
      root: Boolean(readmeData.root),
      rootMarkdown: readmeData.root,
      abstract: preview.abstract || '',
      dataOverview: preview.dataOverview || '',
      studies: Object.keys(readmeData.studies),
      assays: Object.keys(readmeData.assays),
      writtenPaths: allWritten
    };
  }

  async function runGenerateARCReadmes(gitRoot, options = {}, defaultEnforceFlag = true) {
    const opts = Object.assign({
      stageGit: true,
      dryRun: false,
      onProgress: null
    }, options);

    const preview = await runGenerateARCReadmesPreview(gitRoot, opts, defaultEnforceFlag);
    if (preview.disabled) {
      return {
        disabled: true,
        reason: preview.reason,
        root: false,
        rootMarkdown: '',
        abstract: '',
        dataOverview: '',
        studies: [],
        assays: [],
        writtenPaths: [],
        preview
      };
    }
    if (opts.dryRun) {
      return preview;
    }
    const summary = await applyARCReadmesPreview(gitRoot, preview, opts);
    summary.preview = preview;
    return summary;
  }

  // ===========================================================================
  // PUBLIC EXPORTS
  // ===========================================================================

  function attachSharedProperties(target, defaultEnforceFlag) {
    Object.defineProperty(target, 'ADVANCED_README_ENABLED', {
      enumerable: true,
      configurable: true,
      get() { return advancedReadmeEnabled; },
      set(val) { advancedReadmeEnabled = Boolean(val); }
    });
    target.MODULE_VERSION = MODULE_VERSION;
    target.STORAGE_KEY = ADVANCED_README_STORAGE_KEY;
    target.MAX_ENTRY_SUMMARY_CHARS = MAX_ENTRY_SUMMARY_CHARS;
    target.isEnabled = isAdvancedReadmeEnabled;
    target.isAdvancedReadmeEnabled = isAdvancedReadmeEnabled;
    target.setEnabled = setAdvancedReadmeEnabled;
    target.setAdvancedReadmeEnabled = setAdvancedReadmeEnabled;
    target.generateARCReadmesPreview = (gitRoot, options) => runGenerateARCReadmesPreview(gitRoot, options, defaultEnforceFlag);
    target.generateARCReadmes = (gitRoot, options) => runGenerateARCReadmes(gitRoot, options, defaultEnforceFlag);
    target.applyARCReadmesPreview = applyARCReadmesPreview;
    target.buildCompactArcIndex = buildCompactArcIndex;
    target.buildCompactPrompt = buildCompactPrompt;
    target.buildRootReadme = buildRootReadmeMarkdown;
    target.collectRepoData = collectRepoData;
    target.buildPrompt = buildPrompt;
    target.encodeRelativeMarkdownPath = encodeRelativeMarkdownPath;
    target.reconcileChildReadmeMap = reconcileChildReadmeMap;
    target.extractJSONFromResponse = extractJSONFromResponse;
    return target;
  }

  // Primary Advanced README API (enforces ADVANCED_README_ENABLED = false by default)
  window.Elab2ArcReadme = attachSharedProperties({}, true);

  // Backwards-compatible legacy API (shares ADVANCED_README_ENABLED, keeps legacy callers working unless enforceFeatureFlag: true)
  window.Elab2ArcReadmeGen = attachSharedProperties({}, false);

})(window);
