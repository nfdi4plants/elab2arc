// =============================================================================
// ALTERNATIVE INPUT PARSERS
// Plugin module: detects and normalizes zip/archive-based and standalone inputs:
//   - ELN Consortium .eln (RO-Crate) across ELNs (eLabFTW, RSpace, Kadi4Mat,
//     Labfolder, openBIS, SampleDB, Chemotion, Herbie)
//   - eLabFTW-native export zips (export-elabftw.json)
//   - Generic markdown/HTML note vaults (such as Obsidian)
//   - Standalone .md / .markdown / .html / .htm files (via parseSingleFile)
// Pure parsing only — no DOM, no git, no ISA calls.
// Exposed as window.Elab2ArcAltInputParser in browser and module.exports in Node.
// =============================================================================

(function (root) {
  'use strict';

  const JUNK_PATH_SEGMENTS = ['.obsidian', '.git', '.trash', '__macosx', '.ds_store'];
  const NOTE_EXTENSIONS = ['.md', '.markdown', '.html', '.htm'];
  const SIZE_WARNING_BYTES = 200 * 1024 * 1024;
  const ELN_GENRES = new Set(['experiment', 'resource', 'item', 'protocol', 'record', 'sample']);

  function isJunkPath(path) {
    const segments = path.toLowerCase().split('/');
    return segments.some(seg => JUNK_PATH_SEGMENTS.includes(seg));
  }

  function extOf(path) {
    const lower = String(path || '').toLowerCase();
    const dot = lower.lastIndexOf('.');
    return dot === -1 ? '' : lower.substring(dot);
  }

  function basenameNoExt(path) {
    const base = String(path || '').split('/').pop();
    const dot = base.lastIndexOf('.');
    return dot === -1 ? base : base.substring(0, dot);
  }

  function dirOf(path) {
    const idx = String(path || '').lastIndexOf('/');
    return idx === -1 ? '' : path.substring(0, idx);
  }

  function topFolderOf(relativePath) {
    const idx = String(relativePath || '').indexOf('/');
    return idx === -1 ? '' : relativePath.substring(0, idx);
  }

  function looksLikeHtml(text) {
    return /<[a-z][\s\S]*>/i.test(String(text || ''));
  }

  // Strips a single root folder that JSZip/GitHub archives commonly add
  // (e.g. "my-vault-main/notes/foo.md" -> "notes/foo.md"), only when every
  // entry shares that same single root.
  function stripCommonRoot(paths) {
    if (paths.length === 0) return { strip: '', paths };
    const firstRoot = topFolderOf(paths[0]);
    if (!firstRoot) return { strip: '', paths };
    const allShareRoot = paths.every(p => topFolderOf(p) === firstRoot);
    if (!allShareRoot) return { strip: '', paths };
    return { strip: firstRoot + '/', paths: paths.map(p => p.substring(firstRoot.length + 1)) };
  }

  function parseYamlFrontMatter(markdown) {
    const match = String(markdown || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (!match) return { frontMatter: {}, body: String(markdown || '') };
    const raw = match[1];
    const frontMatter = {};
    raw.split(/\r?\n/).forEach(line => {
      const kv = line.match(/^([A-Za-z0-9_\- ]+):\s*(.*)$/);
      if (!kv) return;
      const key = kv[1].trim().toLowerCase();
      let value = kv[2].trim();
      if (value.startsWith('[') && value.endsWith(']')) {
        value = value.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      } else {
        value = value.replace(/^["']|["']$/g, '');
      }
      frontMatter[key] = value;
    });
    return { frontMatter, body: String(markdown).substring(match[0].length) };
  }

  // Finds attachment references inside markdown/html text: Obsidian wiki
  // embeds ![[name]], standard markdown ![](path), and <img src="...">.
  function findAttachmentRefs(text) {
    const refs = new Set();
    let m;
    const wikiRe = /!\[\[([^\]|]+)(\|[^\]]*)?\]\]/g;
    while ((m = wikiRe.exec(text))) refs.add(m[1].trim());
    const mdRe = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    while ((m = mdRe.exec(text))) {
      try { refs.add(decodeURIComponent(m[1].trim())); } catch (_) { refs.add(m[1].trim()); }
    }
    const imgRe = /<img[^>]+src=["']([^"']+)["']/gi;
    while ((m = imgRe.exec(text))) {
      try { refs.add(decodeURIComponent(m[1].trim())); } catch (_) { refs.add(m[1].trim()); }
    }
    return Array.from(refs).filter(r => !/^https?:\/\//i.test(r));
  }

  function makeAttachment(zip, path, allPaths) {
    let entry = zip.file(path);
    let actualPath = path;
    if (!entry && Array.isArray(allPaths)) {
      let decoded = path;
      try { decoded = decodeURIComponent(path); } catch (_) { /* keep raw */ }
      actualPath = allPaths.find(p => p === path || p === decoded) || path;
      entry = zip.file(actualPath);
    }
    if (!entry) return null;
    return {
      name: actualPath.split('/').pop(),
      path: actualPath,
      getData: () => entry.async('uint8array')
    };
  }

  function resolveAttachmentPath(zip, allPaths, notePath, ref) {
    const cleanRef = ref.split('#')[0];
    const candidate1 = cleanRef.startsWith('/') ? cleanRef.slice(1) : (dirOf(notePath) ? dirOf(notePath) + '/' + cleanRef : cleanRef);
    if (zip.file(candidate1)) return candidate1;
    const targetBase = cleanRef.split('/').pop().toLowerCase();
    const found = allPaths.find(p => p.toLowerCase().endsWith('/' + targetBase) || p.toLowerCase() === targetBase);
    return found || null;
  }

  function splitPersonName(full) {
    const trimmed = String(full || '').trim();
    if (!trimmed) return { firstname: '', lastname: '' };
    const parts = trimmed.split(/\s+/);
    if (parts.length === 1) return { firstname: parts[0], lastname: '' };
    return {
      firstname: parts.slice(0, -1).join(' '),
      lastname: parts[parts.length - 1]
    };
  }

  // -------------------------------------------------------------------------
  // Format detection
  // -------------------------------------------------------------------------

  async function detectFormat(zip) {
    const allPaths = Object.keys(zip.files).filter(p => !zip.files[p].dir);
    const roCratePath = allPaths.find(p => p.endsWith('ro-crate-metadata.json'));
    if (roCratePath) return { format: 'eln', roCratePath, allPaths };

    const elabftwJsonPath = allPaths.find(p => p.endsWith('export-elabftw.json'));
    if (elabftwJsonPath) return { format: 'elabftw-zip', elabftwJsonPath, allPaths };

    const notePaths = allPaths.filter(p => !isJunkPath(p) && NOTE_EXTENSIONS.includes(extOf(p)));
    if (notePaths.length > 0) return { format: 'vault', notePaths, allPaths };

    return { format: null, allPaths };
  }

  // -------------------------------------------------------------------------
  // ELN Consortium RO-Crate (.eln) parser
  // -------------------------------------------------------------------------

  function hasType(node, targetType) {
    if (!node || !node['@type']) return false;
    const t = node['@type'];
    return Array.isArray(t) ? t.includes(targetType) : t === targetType;
  }

  function asArray(val) {
    if (val === undefined || val === null) return [];
    return Array.isArray(val) ? val : [val];
  }

  function normCrateId(id) {
    return String(id || '').replace(/^\.\//, '').replace(/\/$/, '');
  }

  function extractOrcid(personNode) {
    if (!personNode) return '';
    const candidates = [personNode['@id'], personNode.identifier, personNode.orcid];
    for (const c of candidates) {
      const m = String(c || '').match(/\b(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\b/i);
      if (m) return m[1];
    }
    return '';
  }

  async function parseEln(zip, detection, warnings) {
    const metaEntry = zip.file(detection.roCratePath);
    const meta = JSON.parse(await metaEntry.async('string'));
    const graph = meta['@graph'] || [];
    const cratePrefix = dirOf(detection.roCratePath) ? dirOf(detection.roCratePath) + '/' : '';

    const byId = {};
    graph.forEach(node => {
      if (node && node['@id']) byId[node['@id']] = node;
    });

    function lookupNode(refOrObj) {
      if (!refOrObj) return null;
      if (typeof refOrObj === 'string') return byId[refOrObj] || null;
      if (refOrObj['@id'] && Object.keys(refOrObj).length === 1) return byId[refOrObj['@id']] || null;
      if (refOrObj['@id'] && byId[refOrObj['@id']] && !refOrObj['@type']) return byId[refOrObj['@id']];
      return refOrObj;
    }

    function resolveAffiliation(affRef) {
      const affNode = lookupNode(affRef);
      if (typeof affRef === 'string' && !affNode) return affRef;
      if (!affNode) return '';
      return affNode.name || affNode['@id'] || '';
    }

    function resolvePerson(refOrArr) {
      for (const candidate of asArray(refOrArr)) {
        const node = lookupNode(candidate);
        if (!node) continue;
        if (node['@type'] && !hasType(node, 'Person')) continue;
        let first = String(node.givenName || '').trim();
        let last = String(node.familyName || '').trim();
        let full = String(node.name || [first, last].filter(Boolean).join(' ')).trim();
        if ((!first && !last) && full) {
          const split = splitPersonName(full);
          first = split.firstname;
          last = split.lastname;
        }
        return {
          firstname: first,
          lastname: last,
          fullname: full || [first, last].filter(Boolean).join(' '),
          email: String(node.email || '').trim(),
          orcid: extractOrcid(node),
          affiliation: resolveAffiliation(node.affiliation)
        };
      }
      return {};
    }

    function resolveLicense(licRef) {
      for (const item of asArray(licRef)) {
        if (typeof item === 'string') {
          const n = byId[item];
          return (n && (n.name || n.identifier || n['@id'])) || item;
        }
        const n = lookupNode(item);
        if (n) return n.name || n.identifier || n['@id'] || '';
      }
      return '';
    }

    function resolveKeywords(kw) {
      if (Array.isArray(kw)) {
        return kw.map(k => (typeof k === 'string' ? k : (k && k.name) || '')).map(s => s.trim()).filter(Boolean);
      }
      if (typeof kw === 'string') {
        return kw.split(',').map(s => s.trim()).filter(Boolean);
      }
      return [];
    }

    // Identify root entity from ro-crate-metadata.json descriptor
    const descriptor = graph.find(n => n['@id'] === 'ro-crate-metadata.json' || n['@id'] === './ro-crate-metadata.json')
      || graph.find(n => hasType(n, 'CreativeWork') && n.about);
    const rootId = (descriptor && descriptor.about && (descriptor.about['@id'] || descriptor.about)) || './';
    const rootEntity = byId[rootId] || graph.find(n => n['@id'] === './' || n['@id'] === '.') || {};

    // Identify source ELN software
    const softwareRef = rootEntity.sdPublisher || rootEntity.publisher || rootEntity.generator
      || (descriptor && (descriptor.sdPublisher || descriptor.publisher));
    const softwareNode = lookupNode(asArray(softwareRef)[0])
      || graph.find(n => hasType(n, 'SoftwareApplication'));
    const sourceEln = (softwareNode && softwareNode.name) || 'ELN (.eln)';

    // Collect entry Dataset nodes (priority: explicit ELN genre -> root hasPart Dataset -> root fallback)
    const rootPartIds = new Set(asArray(rootEntity.hasPart).map(p => normCrateId(p['@id'] || p)));
    const childDatasets = graph.filter(n => {
      if (!hasType(n, 'Dataset')) return false;
      if (n['@id'] === rootId || n['@id'] === './' || n['@id'] === '.') return false;
      const genre = String(n.genre || '').trim().toLowerCase();
      return ELN_GENRES.has(genre) || rootPartIds.has(normCrateId(n['@id']));
    });

    let entryNodes = childDatasets;
    if (entryNodes.length === 0 && hasType(rootEntity, 'Dataset')) {
      const hasContent = Boolean(rootEntity.name || rootEntity.text || rootEntity.description || asArray(rootEntity.hasPart).length);
      if (hasContent) entryNodes = [rootEntity];
    }

    const experiments = [];

    for (const node of entryNodes) {
      const person = resolvePerson(node.author || node.creator || rootEntity.author || rootEntity.creator);
      const nodeRelDir = node['@id'] === rootId || node['@id'] === './' || node['@id'] === '.'
        ? ''
        : normCrateId(node['@id']);

      const resolvedParts = [];
      for (const part of asArray(node.hasPart)) {
        const partId = part && (part['@id'] || part);
        if (!partId || typeof partId !== 'string') continue;
        const partNode = byId[partId];
        if (partNode && hasType(partNode, 'Dataset')) continue; // nested dataset is not a file attachment
        const rawRel = partId.replace(/^\.\//, '');
        let decodedRel = rawRel;
        try { decodedRel = decodeURIComponent(rawRel); } catch (_) { /* keep raw */ }

        const candidates = [
          cratePrefix + rawRel,
          cratePrefix + decodedRel
        ];
        if (nodeRelDir && !rawRel.startsWith(nodeRelDir + '/')) {
          candidates.push(`${cratePrefix}${nodeRelDir}/${rawRel}`);
          candidates.push(`${cratePrefix}${nodeRelDir}/${decodedRel}`);
        }

        let attachment = null;
        for (const cand of candidates) {
          attachment = makeAttachment(zip, cand, detection.allPaths);
          if (attachment) break;
        }
        if (attachment) {
          if (partNode && partNode.name) attachment.name = partNode.name;
          resolvedParts.push({ attachment, path: attachment.path, name: attachment.name });
        } else {
          warnings.push(`[eln] Could not locate referenced file for ${node.name || node['@id']}: ${rawRel}`);
        }
      }

      // Extract body text: node.text -> note file inside hasPart -> node.description
      let bodyText = node.text ? String(node.text) : '';
      let isHtml = bodyText ? looksLikeHtml(bodyText) : false;
      let attachments = resolvedParts.map(p => p.attachment);

      if (!bodyText.trim()) {
        const noteIdx = resolvedParts.findIndex(p => {
          const base = p.name.toLowerCase();
          if (base === 'ro-crate-preview.html' || base === 'ro-crate-metadata.json') return false;
          return NOTE_EXTENSIONS.includes(extOf(p.name)) || NOTE_EXTENSIONS.includes(extOf(p.path));
        });
        if (noteIdx !== -1) {
          const notePart = resolvedParts[noteIdx];
          const noteExt = extOf(notePart.name) || extOf(notePart.path);
          const rawBytes = await notePart.attachment.getData();
          let noteText = new TextDecoder('utf-8').decode(rawBytes);
          if (noteExt === '.md' || noteExt === '.markdown') {
            noteText = parseYamlFrontMatter(noteText).body;
            isHtml = false;
          } else {
            isHtml = true;
          }
          bodyText = noteText;
          attachments = resolvedParts.filter((_, idx) => idx !== noteIdx).map(p => p.attachment);
        } else if (node.description) {
          bodyText = String(node.description);
          isHtml = looksLikeHtml(bodyText);
        }
      }

      const tags = resolveKeywords(node.keywords || rootEntity.keywords);
      const entryTitle = String(node.name || basenameNoExt(node['@id']) || 'Untitled experiment').trim();

      experiments.push({
        sourceFormat: 'eln',
        sourceEln,
        elabid: node.identifier || node['@id'],
        title: entryTitle,
        tags,
        fullname: person.fullname || '',
        firstname: person.firstname || '',
        lastname: person.lastname || '',
        email: person.email || '',
        orcid: person.orcid || '',
        teamName: person.affiliation || '',
        license: resolveLicense(node.license || rootEntity.license),
        dateModified: node.dateModified || rootEntity.dateModified || null,
        protocolEntries: [{
          title: entryTitle,
          markdownOrHtml: bodyText,
          isHtml,
          attachments
        }],
        datasetFiles: []
      });
    }

    if (experiments.length === 0) {
      warnings.push('[eln] ro-crate-metadata.json found but no entry Dataset nodes were present.');
    }

    return experiments;
  }

  // -------------------------------------------------------------------------
  // eLabFTW-native export zip parser
  // -------------------------------------------------------------------------

  async function parseElabftwZip(zip, detection, warnings) {
    const jsonEntry = zip.file(detection.elabftwJsonPath);
    const exportJson = JSON.parse(await jsonEntry.async('string'));
    const folderPrefix = dirOf(detection.elabftwJsonPath) ? dirOf(detection.elabftwJsonPath) + '/' : '';
    const dataArr = exportJson.data || [];

    const experiments = dataArr.map(res => {
      const referencedNames = new Set((res.uploads || []).map(u => u.real_name || u.realname).filter(Boolean));
      const attachments = (res.uploads || []).map(u => {
        const fileName = u.real_name || u.realname;
        const candidatePath = folderPrefix + fileName;
        const attachment = makeAttachment(zip, candidatePath, detection.allPaths);
        if (!attachment) {
          warnings.push(`[elabftw-zip] Upload "${fileName}" referenced in export-elabftw.json but not found in zip for "${res.title}".`);
          return null;
        }
        return attachment;
      }).filter(Boolean);

      // Note any sibling files not referenced by uploads[] (e.g. eLabFTW's
      // auto-generated PDF snapshot) — informational only, not attached.
      const siblingFiles = detection.allPaths.filter(p => p.startsWith(folderPrefix) && p !== detection.elabftwJsonPath);
      siblingFiles.forEach(p => {
        const name = p.substring(folderPrefix.length);
        if (name.includes('/') || referencedNames.has(name)) return;
        warnings.push(`[elabftw-zip] File "${name}" is not referenced in uploads[] for "${res.title}" (likely an auto-generated snapshot) — skipped as attachment.`);
      });

      const tags = (res.tags_decoded || []).map(t => t.tag).filter(Boolean);

      return {
        sourceFormat: 'elabftw-zip',
        sourceEln: 'eLabFTW',
        elabid: res.elabid || res.id,
        title: res.title || 'Untitled experiment',
        tags,
        fullname: res.fullname || '',
        firstname: res.firstname || '',
        lastname: res.lastname || '',
        email: res.email || '',
        orcid: res.orcid || '',
        teamName: res.team_name || '',
        protocolEntries: [{
          title: res.title || 'Untitled experiment',
          markdownOrHtml: res.body || res.body_html || '',
          isHtml: true,
          attachments
        }],
        datasetFiles: []
      };
    });

    if (experiments.length === 0) {
      warnings.push('[elabftw-zip] export-elabftw.json found but its "data" array was empty.');
    }

    return experiments;
  }

  // -------------------------------------------------------------------------
  // Generic markdown/HTML vault parser (Obsidian-style)
  // -------------------------------------------------------------------------

  async function parseVault(zip, detection, warnings, groupingMode) {
    const { strip, paths: strippedNotePaths } = stripCommonRoot(detection.notePaths);
    const noteOriginalByStripped = {};
    strippedNotePaths.forEach((sp, i) => { noteOriginalByStripped[sp] = detection.notePaths[i]; });

    const notes = [];
    for (const strippedPath of strippedNotePaths) {
      const originalPath = noteOriginalByStripped[strippedPath];
      const entry = zip.file(originalPath);
      let raw;
      try {
        raw = await entry.async('string');
      } catch (e) {
        warnings.push(`[vault] Could not read "${originalPath}" as text — skipped (${e.message}).`);
        continue;
      }

      const isHtml = extOf(originalPath) === '.html' || extOf(originalPath) === '.htm';
      let title = basenameNoExt(strippedPath);
      let tags = [];
      let content = raw;

      if (!isHtml) {
        const { frontMatter, body } = parseYamlFrontMatter(raw);
        content = body;
        if (frontMatter.title) title = frontMatter.title;
        if (frontMatter.tags) tags = Array.isArray(frontMatter.tags) ? frontMatter.tags : [frontMatter.tags];
      }

      const refs = findAttachmentRefs(content);
      const attachments = [];
      refs.forEach(ref => {
        const resolved = resolveAttachmentPath(zip, detection.allPaths, originalPath, ref);
        if (resolved) {
          const att = makeAttachment(zip, resolved, detection.allPaths);
          if (att) attachments.push(att);
        }
      });

      notes.push({ strippedPath, title, tags, isHtml, content, attachments });
    }

    if (notes.length === 0) {
      warnings.push('[vault] No readable note files remained after filtering.');
      return [];
    }

    function toProtocolEntry(note) {
      return { title: note.title, markdownOrHtml: note.content, isHtml: note.isHtml, attachments: note.attachments };
    }

    const mode = groupingMode || 'whole-vault';

    if (mode === 'per-note') {
      return notes.map((note, i) => ({
        sourceFormat: 'vault',
        sourceEln: 'Markdown/HTML vault',
        elabid: `vault-${i + 1}`,
        title: note.title,
        tags: note.tags,
        fullname: '', firstname: '', lastname: '', email: '', orcid: '', teamName: '',
        protocolEntries: [toProtocolEntry(note)],
        datasetFiles: []
      }));
    }

    if (mode === 'top-folder') {
      const groups = {};
      const order = [];
      notes.forEach(note => {
        const folder = topFolderOf(note.strippedPath) || '(root)';
        if (!groups[folder]) { groups[folder] = []; order.push(folder); }
        groups[folder].push(note);
      });
      return order.map((folder, i) => ({
        sourceFormat: 'vault',
        sourceEln: 'Markdown/HTML vault',
        elabid: `vault-folder-${i + 1}`,
        title: folder === '(root)' ? 'Vault root notes' : folder,
        tags: [],
        fullname: '', firstname: '', lastname: '', email: '', orcid: '', teamName: '',
        protocolEntries: groups[folder].map(toProtocolEntry),
        datasetFiles: []
      }));
    }

    // 'whole-vault': everything becomes one experiment, one protocol per note
    return [{
      sourceFormat: 'vault',
      sourceEln: 'Markdown/HTML vault',
      elabid: 'vault-1',
      title: strip ? strip.replace(/\/$/, '') : 'Imported vault',
      tags: [],
      fullname: '', firstname: '', lastname: '', email: '', orcid: '', teamName: '',
      protocolEntries: notes.map(toProtocolEntry),
      datasetFiles: []
    }];
  }

  // -------------------------------------------------------------------------
  // Standalone .md / .markdown / .html / .htm parser
  // -------------------------------------------------------------------------

  function extractHtmlTitle(html) {
    const titleMatch = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const h1Match = String(html || '').match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const raw = (titleMatch && titleMatch[1]) || (h1Match && h1Match[1]) || '';
    return raw.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Parse a single standalone Markdown or HTML file into a PseudoExperiment result.
   */
  function parseSingleFile(fileName, textContent) {
    const ext = extOf(fileName);
    const warnings = [];
    if (!NOTE_EXTENSIONS.includes(ext)) {
      return {
        format: null,
        experiments: [],
        warnings,
        error: `Unsupported standalone file extension "${ext || '(none)'}". Use .md, .markdown, .html, .htm, .eln, or .zip.`
      };
    }

    const isHtml = ext === '.html' || ext === '.htm';
    const raw = String(textContent || '');
    let title = basenameNoExt(fileName) || 'Untitled protocol';
    let tags = [];
    let body = raw;
    let fullname = '';
    let email = '';
    let orcid = '';
    let teamName = '';

    if (isHtml) {
      const htmlTitle = extractHtmlTitle(raw);
      if (htmlTitle) title = htmlTitle;
    } else {
      const parsed = parseYamlFrontMatter(raw);
      const fm = parsed.frontMatter;
      body = parsed.body;
      if (fm.title) title = String(fm.title).trim();
      if (fm.tags) {
        tags = Array.isArray(fm.tags) ? fm.tags : String(fm.tags).split(',').map(s => s.trim()).filter(Boolean);
      }
      if (fm.author) fullname = String(fm.author).trim();
      if (fm.email) email = String(fm.email).trim();
      if (fm.orcid) orcid = String(fm.orcid).trim();
      if (fm.affiliation) teamName = String(fm.affiliation).trim();
    }

    const person = splitPersonName(fullname);

    return {
      format: 'single-file',
      experiments: [{
        sourceFormat: 'single-file',
        sourceEln: isHtml ? 'HTML file' : 'Markdown file',
        elabid: 'file-1',
        title,
        tags,
        fullname,
        firstname: person.firstname,
        lastname: person.lastname,
        email,
        orcid,
        teamName,
        protocolEntries: [{
          title,
          markdownOrHtml: body,
          isHtml,
          attachments: []
        }],
        datasetFiles: []
      }],
      warnings
    };
  }

  // -------------------------------------------------------------------------
  // Public entry point
  // -------------------------------------------------------------------------

  async function detectAndParse(arrayBuffer, options) {
    const opts = options || {};
    const warnings = [];
    const JSZipLib = opts.JSZip || root.JSZip;
    if (!JSZipLib || typeof JSZipLib.loadAsync !== 'function') {
      return { format: null, experiments: [], warnings, error: 'JSZip is not loaded.' };
    }

    let zip;
    try {
      zip = await JSZipLib.loadAsync(arrayBuffer);
    } catch (e) {
      return { format: null, experiments: [], warnings, error: 'Not a valid zip/.eln archive: ' + e.message };
    }

    const totalBytes = Object.values(zip.files).reduce((sum, f) => sum + (f._data && f._data.uncompressedSize || 0), 0);
    if (totalBytes > SIZE_WARNING_BYTES) {
      warnings.push(`Uncompressed content is ${(totalBytes / 1024 / 1024).toFixed(0)}MB — large archives may be slow or hit browser memory limits.`);
    }

    const detection = await detectFormat(zip);

    if (!detection.format) {
      return { format: null, experiments: [], warnings, error: 'No ro-crate-metadata.json, export-elabftw.json, or .md/.html note files found in this archive.' };
    }

    let experiments;
    if (detection.format === 'eln') {
      experiments = await parseEln(zip, detection, warnings);
    } else if (detection.format === 'elabftw-zip') {
      experiments = await parseElabftwZip(zip, detection, warnings);
    } else {
      experiments = await parseVault(zip, detection, warnings, opts.groupingMode);
    }

    return { format: detection.format, experiments, warnings };
  }

  const api = {
    detectAndParse,
    parseSingleFile,
    // exposed for targeted testing / reuse
    _internal: { isJunkPath, extOf, parseYamlFrontMatter, findAttachmentRefs, stripCommonRoot, hasType, extractHtmlTitle }
  };

  root.Elab2ArcAltInputParser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
