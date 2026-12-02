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
      for (const item of asArray(affRef)) {
        const affNode = lookupNode(item);
        if (affNode && (affNode.name || affNode['@id'])) return String(affNode.name || affNode['@id']).trim();
        if (typeof item === 'string' && item.trim()) return item.trim();
        if (item && typeof item === 'object' && item['@id']) return String(item['@id']).trim();
      }
      return '';
    }

    function resolveText(val, depth = 0) {
      if (val === null || val === undefined || depth > 4) return '';
      if (typeof val === 'string') return val;
      if (typeof val === 'number' || typeof val === 'boolean') return String(val);
      if (Array.isArray(val)) {
        return val.map(v => resolveText(v, depth + 1)).filter(Boolean).join('\n\n');
      }
      if (typeof val === 'object') {
        const node = lookupNode(val);
        if (node && node !== val) return resolveText(node, depth + 1);
        if (val.text !== undefined) return resolveText(val.text, depth + 1);
        if (val.description !== undefined) return resolveText(val.description, depth + 1);
        if (val.value !== undefined) return resolveText(val.value, depth + 1);
        if (val.name !== undefined) return String(val.name);
      }
      return '';
    }

    function resolvePersons(refOrArr) {
      const seen = new Set();
      const out = [];
      for (const candidate of asArray(refOrArr)) {
        const node = lookupNode(candidate);
        if (!node) continue;
        if (node['@type'] && !hasType(node, 'Person')) continue;
        let first = String(node.givenName || '').trim();
        let last = String(node.familyName || '').trim();
        let full = String(node.name || [first, last].filter(Boolean).join(' ')).trim();
        const email = String(node.email || '').trim();
        const orcid = extractOrcid(node);
        if ((!first && !last) && full) {
          const split = splitPersonName(full);
          first = split.firstname;
          last = split.lastname;
        }
        if (!full && email) {
          full = email;
          if (!first && !last) first = email.split('@')[0];
        }
        const key = (orcid || email || full).toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({
          firstname: first,
          lastname: last,
          fullname: full || [first, last].filter(Boolean).join(' '),
          email,
          orcid,
          affiliation: resolveAffiliation(node.affiliation)
        });
      }
      return out;
    }

    function resolveLicense(licRef) {
      for (const item of asArray(licRef)) {
        if (typeof item === 'string' && item.trim()) {
          const n = byId[item];
          return (n && (n.name || n.identifier || n['@id'])) || item.trim();
        }
        const n = lookupNode(item);
        if (n && (n.name || n.identifier || n['@id'])) return String(n.name || n.identifier || n['@id']).trim();
        if (item && typeof item === 'object' && item['@id']) return String(item['@id']).trim();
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

    function resolveMeasurementType(mtRef) {
      for (const item of asArray(mtRef)) {
        const node = lookupNode(item);
        const iri = (node && (node['@id'] || node.termCode)) || (typeof item === 'string' ? item : (item && item['@id']) || '');
        const name = (node && (node.name || node.description)) || (typeof item === 'string' ? item : '');
        if (!name && !iri) continue;
        let termSource = '';
        let termAccession = '';
        const oboMatch = String(iri).match(/\/obo\/([A-Za-z]+)_(\d+)/i);
        if (oboMatch) {
          termSource = oboMatch[1].toUpperCase();
          termAccession = `${termSource}:${oboMatch[2]}`;
        } else if (node && node.inDefinedTermSet) {
          const ts = lookupNode(node.inDefinedTermSet);
          termSource = (ts && (ts.name || ts['@id'])) || String(node.inDefinedTermSet['@id'] || node.inDefinedTermSet || '');
          termAccession = String(node.termCode || iri || '');
        } else if (/^https?:\/\//i.test(String(iri))) {
          termAccession = String(iri);
        }
        return {
          name: String(name || termAccession || iri).trim(),
          termSource: String(termSource).trim(),
          termAccession: String(termAccession).trim()
        };
      }
      return null;
    }

    function extractStructuredFromNode(node, collected) {
      if (!node || typeof node !== 'object') return;
      // 1. variableMeasured (PropertyValue)
      for (const pvRef of asArray(node.variableMeasured)) {
        const pv = lookupNode(pvRef);
        if (!pv || typeof pv !== 'object') continue;
        const name = String(pv.name || pv.propertyID || '').trim();
        let val = pv.value !== undefined ? pv.value : (pv.description || '');
        // Unpack eLabFTW JSON-encoded extra_fields metadata if present
        if (name === 'elabftw_metadata' && typeof val === 'string' && val.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(val);
            const ef = parsed && parsed.extra_fields;
            if (ef && typeof ef === 'object') {
              for (const [k, field] of Object.entries(ef)) {
                const fv = field && typeof field === 'object' ? (field.value ?? '') : field;
                const fu = field && typeof field === 'object' ? (field.units || field.unit || '') : '';
                if (fv !== '' && fv !== null && fv !== undefined) {
                  collected.properties.push({ name: k, value: String(fv), unit: String(fu || '') });
                }
              }
              continue;
            }
          } catch (_) { /* fall through */ }
        }
        const unit = String(pv.unitText || pv.unitCode || '').trim();
        if (name || (val !== '' && val !== null && val !== undefined)) {
          collected.properties.push({
            name: name || 'Property',
            value: typeof val === 'object' ? JSON.stringify(val) : String(val ?? ''),
            unit
          });
        }
      }
      // 2. HowToStep / HowToDirection (eLabFTW steps)
      for (const stepRef of asArray(node.step)) {
        const step = lookupNode(stepRef);
        if (!step) continue;
        const parts = [];
        if (step.name) parts.push(String(step.name).trim());
        if (step.text) parts.push(resolveText(step.text).trim());
        for (const dirRef of asArray(step.itemListElement)) {
          const dir = lookupNode(dirRef);
          if (dir) {
            const dt = resolveText(dir.text || dir.name || dir.description).trim();
            if (dt) parts.push(dt);
          }
        }
        const line = parts.filter(Boolean).join(': ');
        if (line) collected.steps.push(line);
      }
      // 3. Comments attached to node
      for (const cRef of asArray(node.comment)) {
        const c = lookupNode(cRef);
        if (!c) continue;
        const ct = resolveText(c.text || c.description || c.name).trim();
        if (ct) collected.comments.push(ct);
      }
      // 4. Mentions / linked entities (e.g. MolecularEntity, ChemicalSubstance, compounds)
      for (const mRef of [...asArray(node.mentions), ...asArray(node.compounds_links)]) {
        const m = lookupNode(mRef);
        if (!m) continue;
        const mName = String(m.name || m.alternateName || m['@id'] || '').trim();
        const idStr = asArray(m.identifier).map(id => {
          if (id === null || id === undefined) return '';
          if (typeof id === 'object') {
            const idNode = lookupNode(id) || id;
            if (idNode.name && idNode.value !== undefined) return `${idNode.name}: ${idNode.value}`;
            if (idNode.propertyID && idNode.value !== undefined) return `${idNode.propertyID}: ${idNode.value}`;
            return String(idNode.value || idNode.name || idNode['@id'] || '');
          }
          return String(id);
        }).filter(Boolean).join(', ');
        const extra = [m.molecularFormula, m.inChIKey, m.casNumber, idStr].filter(Boolean).join(', ');
        if (mName) collected.links.push(extra ? `${mName} (${extra})` : mName);
      }
    }

    function parseRspaceXmlToMarkdown(xmlText) {
      const decode = s => String(s || '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
      const stripTags = s => decode(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const lines = [];
      const docName = (xmlText.match(/<name>([\s\S]*?)<\/name>/i) || [])[1];
      if (docName) lines.push(`# ${stripTags(docName)}`);
      const fieldRe = /<field\b[^>]*>([\s\S]*?)<\/field>/gi;
      let fm;
      while ((fm = fieldRe.exec(xmlText)) !== null) {
        const block = fm[1];
        const fn = (block.match(/<name>([\s\S]*?)<\/name>/i) || [])[1];
        const fc = (block.match(/<content>([\s\S]*?)<\/content>/i) || [])[1];
        const cleanC = fc ? stripTags(fc) : '';
        if (cleanC) {
          lines.push(fn ? `### ${stripTags(fn)}\n${cleanC}` : cleanC);
        }
      }
      if (lines.length === 0) {
        const fallback = stripTags(xmlText);
        if (fallback) lines.push(fallback);
      }
      return lines.join('\n\n').trim();
    }

    function parseDatalabMetadataJsonToMarkdown(jsonText) {
      try {
        const obj = JSON.parse(jsonText);
        if (!obj || typeof obj !== 'object') return '';
        const lines = [];
        if (obj.name || obj.item_id) lines.push(`# ${obj.name || obj.item_id}`);
        const scalarKeys = ['type', 'item_id', 'refcode', 'chemform', 'date', 'status', 'location', 'description'];
        for (const k of scalarKeys) {
          if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') {
            const val = typeof obj[k] === 'object' ? JSON.stringify(obj[k]) : String(obj[k]).trim();
            lines.push(`- **${k}**: ${val}`);
          }
        }
        if (Array.isArray(obj.synthesis_constituents) && obj.synthesis_constituents.length) {
          lines.push('\n## Synthesis Constituents');
          for (const c of obj.synthesis_constituents) {
            const cname = (c.item && (c.item.name || c.item.item_id)) || c.name || 'Constituent';
            const qty = c.quantity !== undefined && c.quantity !== null ? `${c.quantity}${c.unit ? ' ' + c.unit : ''}` : '';
            lines.push(`- **${cname}**${qty ? `: ${qty}` : ''}`);
          }
        }
        return lines.join('\n').trim();
      } catch (_) {
        return '';
      }
    }

    function formatStructuredMarkdown(collected) {
      const sections = [];
      if (collected.steps.length) {
        sections.push('## Protocol Steps\n' + collected.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'));
      }
      if (collected.properties.length) {
        sections.push('## Structured Metadata\n' + collected.properties.map(p => `- **${p.name}**: ${p.value}${p.unit ? ' ' + p.unit : ''}`).join('\n'));
      }
      if (collected.comments.length) {
        sections.push('## Comments\n' + collected.comments.map(c => `- ${c}`).join('\n'));
      }
      if (collected.links.length) {
        sections.push('## Linked Entities\n' + collected.links.map(l => `- ${l}`).join('\n'));
      }
      if (collected.externalLinks.length) {
        sections.push('## External References\n' + collected.externalLinks.map(u => `- ${u}`).join('\n'));
      }
      return sections.join('\n\n');
    }

    // Identify root entity from ro-crate-metadata.json descriptor
    const descriptor = graph.find(n => n['@id'] === 'ro-crate-metadata.json' || n['@id'] === './ro-crate-metadata.json')
      || graph.find(n => hasType(n, 'CreativeWork') && n.about);
    const rootId = (descriptor && descriptor.about && (descriptor.about['@id'] || descriptor.about)) || './';
    const rootEntity = byId[rootId] || graph.find(n => n['@id'] === './' || n['@id'] === '.') || {};

    // Identify source ELN software (ELN spec 1.2: prefer non-Person sdPublisher/generator/publisher)
    const softwareCandidates = [
      ...asArray(descriptor && descriptor.sdPublisher),
      ...asArray(rootEntity.sdPublisher),
      ...asArray(rootEntity.generator),
      ...asArray(rootEntity.publisher),
      ...asArray(descriptor && descriptor.publisher)
    ];
    let sourceEln = '';
    for (const ref of softwareCandidates) {
      const candNode = lookupNode(ref);
      if (candNode && hasType(candNode, 'Person')) continue;
      if (candNode && candNode.name) { sourceEln = String(candNode.name).trim(); break; }
      const rawSoft = typeof ref === 'string' ? ref : (ref && ref['@id'] ? String(ref['@id']) : '');
      if (rawSoft && !/orcid\.org/i.test(rawSoft)) {
        sourceEln = rawSoft.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
        break;
      }
    }
    if (!sourceEln) {
      const appNode = graph.find(n => hasType(n, 'SoftwareApplication'));
      sourceEln = (appNode && appNode.name) || 'ELN (.eln)';
    }

    // Collect entry Dataset nodes (priority: explicit ELN genre -> root hasPart Dataset -> root fallback)
    const rootPartIds = new Set(asArray(rootEntity.hasPart).map(p => normCrateId(p['@id'] || p)));
    const childDatasets = graph.filter(n => {
      if (!hasType(n, 'Dataset')) return false;
      if (n['@id'] === rootId || n['@id'] === './' || n['@id'] === '.') return false;
      // Skip RSpace shared technical "./resources" folder
      const nid = normCrateId(n['@id']).toLowerCase();
      if (nid === 'resources' && /common resources shared|shared among exported/i.test(resolveText(n.text || n.description))) {
        return false;
      }
      const genre = String(n.genre || '').trim().toLowerCase();
      return ELN_GENRES.has(genre) || rootPartIds.has(normCrateId(n['@id']));
    });

    let entryNodes = childDatasets;
    // Preserve Dataset containment (e.g. PASTA-ELN project -> task -> subtask/sample/device):
    // if a childDataset is already referenced inside another childDataset's hasPart, fold it into
    // its parent via recursive collection instead of emitting flat duplicate assays.
    if (entryNodes.length > 1) {
      const containedByParentDataset = new Set();
      for (const ds of entryNodes) {
        const dsNorm = normCrateId(ds['@id']);
        for (const p of asArray(ds.hasPart)) {
          const pNorm = normCrateId(p && (p['@id'] || p));
          if (pNorm && pNorm !== dsNorm) containedByParentDataset.add(pNorm);
        }
      }
      const topLevelEntries = entryNodes.filter(ds => !containedByParentDataset.has(normCrateId(ds['@id'])));
      if (topLevelEntries.length > 0) entryNodes = topLevelEntries;
    }
    if (entryNodes.length === 0 && hasType(rootEntity, 'Dataset')) {
      const hasContent = Boolean(rootEntity.name || rootEntity.text || rootEntity.description || asArray(rootEntity.hasPart).length);
      if (hasContent) entryNodes = [rootEntity];
    }

    const entryIdSet = new Set(entryNodes.map(n => normCrateId(n['@id'])));
    const createActions = graph.filter(n => hasType(n, 'CreateAction'));
    const allComments = graph.filter(n => hasType(n, 'Comment'));
    const allCreativeWorks = graph.filter(n => hasType(n, 'CreativeWork') && n !== descriptor);

    const experiments = [];

    for (const node of entryNodes) {
      const nodeIdNorm = normCrateId(node['@id']);
      // Resolve authors (support author, authors plural, creator, and CreateAction.agent fallback for datalab)
      let authors = resolvePersons([
        ...asArray(node.author),
        ...asArray(node.authors),
        ...asArray(node.creator),
        ...asArray(rootEntity.author),
        ...asArray(rootEntity.authors),
        ...asArray(rootEntity.creator)
      ]);
      if (authors.length === 0) {
        const matchingActions = createActions.filter(ca => {
          const targets = [...asArray(ca.result), ...asArray(ca.object)].map(x => normCrateId(x && (x['@id'] || x)));
          return targets.includes(nodeIdNorm) || targets.includes(normCrateId(rootId));
        });
        for (const ca of matchingActions) {
          authors = resolvePersons(ca.agent);
          if (authors.length > 0) break;
        }
      }
      if (authors.length === 0) {
        // Last resort: any CreateAction agent or graph Person if single-author crate
        const allGraphPersons = resolvePersons(graph.filter(n => hasType(n, 'Person')));
        if (allGraphPersons.length > 0 && entryNodes.length === 1) authors = allGraphPersons;
      }
      const person = authors[0] || {};
      const nodeRelDir = node['@id'] === rootId || node['@id'] === './' || node['@id'] === '.'
        ? ''
        : nodeIdNorm;

      const resolvedParts = [];
      const seenPartPaths = new Set();
      const nestedTexts = [];
      const nestedTags = [];
      const collected = { properties: [], steps: [], comments: [], links: [], externalLinks: [] };

      extractStructuredFromNode(node, collected);
      if (node !== rootEntity) {
        // Also collect root-level comments referencing this node
        for (const cm of allComments) {
          const aboutId = normCrateId(cm.about && (cm.about['@id'] || cm.about));
          const partOfId = normCrateId(cm.isPartOf && (cm.isPartOf['@id'] || cm.isPartOf));
          if (aboutId === nodeIdNorm || partOfId === nodeIdNorm) {
            const ct = resolveText(cm.text || cm.description).trim();
            if (ct && !collected.comments.includes(ct)) collected.comments.push(ct);
          }
        }
      }

      // Collect parts recursively from nested non-entry Datasets (e.g. SciLog Message/Comment, SampleDB versions/0/)
      const visitedDatasets = new Set([nodeIdNorm]);
      function collectPartsFromDataset(dsNode, relDir) {
        for (const part of asArray(dsNode.hasPart)) {
          const partId = part && (part['@id'] || part);
          if (!partId || typeof partId !== 'string') continue;
          if (/^https?:\/\//i.test(partId)) {
            if (!collected.externalLinks.includes(partId)) collected.externalLinks.push(partId);
            continue;
          }
          const partNode = byId[partId];
          const partNorm = normCrateId(partId);
          if (partNode && hasType(partNode, 'Dataset')) {
            if (!entryIdSet.has(partNorm) && !visitedDatasets.has(partNorm)) {
              visitedDatasets.add(partNorm);
              const subTitle = String(partNode.name || '').trim();
              const subText = resolveText(partNode.text || partNode.description).trim();
              if (subText) nestedTexts.push(subTitle ? `### ${subTitle}\n${subText}` : subText);
              nestedTags.push(...resolveKeywords(partNode.keywords));
              extractStructuredFromNode(partNode, collected);
              collectPartsFromDataset(partNode, partNorm);
            }
            continue;
          }
          const rawRel = partId.replace(/^\.\//, '');
          let decodedRel = rawRel;
          try { decodedRel = decodeURIComponent(rawRel); } catch (_) { /* keep raw */ }

          const candidates = [
            cratePrefix + rawRel,
            cratePrefix + decodedRel
          ];
          if (relDir && !rawRel.startsWith(relDir + '/')) {
            candidates.push(`${cratePrefix}${relDir}/${rawRel}`);
            candidates.push(`${cratePrefix}${relDir}/${decodedRel}`);
          }

          let attachment = null;
          for (const cand of candidates) {
            attachment = makeAttachment(zip, cand, detection.allPaths);
            if (attachment) break;
          }
          if (attachment) {
            if (partNode && partNode.name) attachment.name = partNode.name;
            if (!seenPartPaths.has(attachment.path)) {
              seenPartPaths.add(attachment.path);
              resolvedParts.push({ attachment, path: attachment.path, name: attachment.name });
            }
          } else {
            warnings.push(`[eln] Could not locate referenced file for ${dsNode.name || dsNode['@id']}: ${rawRel}`);
          }
        }
      }
      collectPartsFromDataset(node, nodeRelDir);

      // Include BenchLineage-style CreativeWork nodes linked via isPartOf or #study-/#calibration-
      for (const cw of allCreativeWorks) {
        const partOfIds = asArray(cw.isPartOf).map(x => normCrateId(x && (x['@id'] || x)));
        const isLinked = partOfIds.includes(nodeIdNorm) ||
          (entryNodes.length === 1 && /^#(study|calibration)-/i.test(String(cw['@id'] || '')));
        if (isLinked) {
          const cwText = resolveText(cw.text || cw.description).trim();
          if (cwText) {
            nestedTexts.push(cw.name ? `### ${cw.name}\n${cwText}` : cwText);
          }
          nestedTags.push(...resolveKeywords(cw.keywords));
        }
      }

      // Extract body text: node.text -> note file inside hasPart -> dialect files (RSpace XML / datalab metadata.json / dataset_description.txt) -> node.description
      let bodyText = resolveText(node.text).trim();
      let isHtml = bodyText ? looksLikeHtml(bodyText) : false;
      let attachments = resolvedParts.map(p => p.attachment);

      if (!bodyText) {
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
        } else {
          // Dialect-specific external content files: RSpace doc_*.xml, datalab metadata.json, PASTA dataset_description.txt
          const rspaceXmlPart = resolvedParts.find(p => /(?:^|\/)(?:doc_.*|.*_form)\.xml$/i.test(p.path) || /\.xml$/i.test(p.name));
          const datalabMetaPart = resolvedParts.find(p => /(?:^|\/)metadata\.json$/i.test(p.path) || p.name.toLowerCase() === 'metadata.json');
          const descTxtPath = nodeRelDir
            ? detection.allPaths.find(p => p.toLowerCase() === `${cratePrefix}${nodeRelDir}/dataset_description.txt`.toLowerCase())
            : null;

          if (rspaceXmlPart) {
            const xmlText = new TextDecoder('utf-8').decode(await rspaceXmlPart.attachment.getData());
            bodyText = parseRspaceXmlToMarkdown(xmlText);
            isHtml = false;
          } else if (datalabMetaPart) {
            const jsonText = new TextDecoder('utf-8').decode(await datalabMetaPart.attachment.getData());
            bodyText = parseDatalabMetadataJsonToMarkdown(jsonText);
            isHtml = false;
          } else if (descTxtPath) {
            const txtEntry = zip.file(descTxtPath);
            if (txtEntry) {
              bodyText = (await txtEntry.async('string')).trim();
              isHtml = false;
            }
          }
          if (!bodyText && node.description) {
            bodyText = resolveText(node.description).trim();
            isHtml = looksLikeHtml(bodyText);
          }
        }
      }

      // Append nested Dataset texts (e.g. SciLog Messages/Comments, BenchLineage studies) & structured metadata
      const extraBlocks = [...nestedTexts];
      const structMd = formatStructuredMarkdown(collected);
      if (structMd) extraBlocks.push(structMd);
      if (extraBlocks.length > 0) {
        const joinedExtra = extraBlocks.join('\n\n');
        bodyText = bodyText ? `${bodyText}\n\n${joinedExtra}` : joinedExtra;
      }

      const tags = Array.from(new Set([...resolveKeywords(node.keywords || rootEntity.keywords), ...nestedTags]));
      const entryTitle = String(node.name || basenameNoExt(node['@id']) || 'Untitled experiment').trim();
      const measurementType = resolveMeasurementType(node.measurementTechnique || rootEntity.measurementTechnique);
      const entryGenre = String(node.genre || '').trim();

      experiments.push({
        sourceFormat: 'eln',
        sourceEln,
        elabid: node.identifier || node['@id'],
        title: entryTitle,
        genre: entryGenre,
        tags,
        authors,
        fullname: person.fullname || '',
        firstname: person.firstname || '',
        lastname: person.lastname || '',
        email: person.email || '',
        orcid: person.orcid || '',
        teamName: person.affiliation || '',
        license: resolveLicense(node.license || rootEntity.license),
        dateModified: node.dateModified || rootEntity.dateModified || null,
        measurementType,
        structuredMetadata: collected,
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
