// =============================================================================
// ARC FILE EXPLORER RICH PREVIEW ENGINE
// =============================================================================
// Renders upgraded previews inside ARC File Explorer (both docked #preview-panel
// and expanded #preview-offcanvas):
//   - Images (PNG, JPG, GIF, WebP, BMP, SVG): zoom/pan/fit/100%/rotate/backdrop,
//     dimensions + size telemetry, and SVG -> PNG export
//   - HTML / HTM (.graph.html & web pages): Rendered (sandboxed iframe without
//     allow-same-origin) + editable Source toggle
//   - Markdown & Docs with HTML tables (.md, .docx): DOMPurify-sanitized HTML
//     <table> blocks + Markdown pipe tables + relative memfs images + .docx XML
//     Word table parser via JSZip
//   - Agentic JSON Visualizations:
//       * ISA Extraction JSON (.elab2arc.json): Workflow flow diagram, live
//         multi-sheet ISA Table preview, Samples & Ontologies explorer, inline
//         vis-network graph toggle, and Raw JSON editor
//       * Conversion Metadata JSON (latest.json / conversion-*.json): telemetry
//         cards, token bar, warnings/errors, turn-by-turn Agent Trace timeline,
//         user refinement instructions
//       * Project Memory JSON (project-memory.json): rule cards + warning badges
//       * Sync Record JSON (sync.json) & DMP JSON (dataplan.json)
//       * Generic JSON: searchable collapsible JSON Tree Explorer + Raw JSON
//
// Exposed as window.Elab2ArcExplorerPreview (browser) and module.exports (Node).
// =============================================================================

(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcExplorerPreview = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp', 'svg', 'webp', 'ico']);
  const HTML_EXTENSIONS = new Set(['html', 'htm']);
  const DOCX_EXTENSIONS = new Set(['docx']);
  const MIME_BY_EXT = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    bmp: 'image/bmp',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    ico: 'image/x-icon'
  };

  const containerBlobUrls = new WeakMap();

  function getDoc(container) {
    return (container && container.ownerDocument) || (typeof document !== 'undefined' ? document : null);
  }

  function el(tag, className, text, doc) {
    const ownerDoc = doc || (typeof document !== 'undefined' ? document : null);
    const node = ownerDoc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function escapeHtml(s) {
    if (root && root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(s);
    }
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function registerBlobUrl(container, url) {
    if (!container || !url) return;
    let list = containerBlobUrls.get(container);
    if (!list) {
      list = [];
      containerBlobUrls.set(container, list);
    }
    list.push(url);
  }

  function revokeContainerBlobUrls(container) {
    if (!container) return;
    const list = containerBlobUrls.get(container);
    if (!list) return;
    for (const u of list) {
      try { URL.revokeObjectURL(u); } catch (_) {}
    }
    containerBlobUrls.delete(container);
  }

  function safeUrl(raw) {
    const u = String(raw || '').trim();
    if (!u) return '#';
    if (/^(https?:\/\/|mailto:|blob:|data:image\/(png|jpeg|jpg|gif|webp);base64,|#|\/|\.)/i.test(u)) {
      return u;
    }
    return '#';
  }

  const SAFE_URI_REGEXP = /^(?:(?:https?|mailto|blob):|data:image\/(?:png|jpeg|jpg|gif|webp);base64,|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i;

  function sanitizeHtml(dirtyHtml) {
    const html = String(dirtyHtml || '');
    const purifier = (root && root.DOMPurify) || (typeof DOMPurify !== 'undefined' ? DOMPurify : null);
    if (purifier && typeof purifier.sanitize === 'function') {
      return purifier.sanitize(html, {
        USE_PROFILES: { html: true },
        ALLOWED_URI_REGEXP: SAFE_URI_REGEXP,
        FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'meta', 'link', 'base'],
        FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'style'],
        ADD_ATTR: ['target', 'rel', 'colspan', 'rowspan', 'scope']
      });
    }
    // Lightweight fallback sanitizer when DOMPurify is absent (Node unit tests)
    return html
      .replace(/<\s*(script|style|iframe|object|embed|form|meta|link|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      .replace(/<\s*(script|style|iframe|object|embed|meta|link|base)\b[^>]*\/?>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/javascript\s*:/gi, 'blocked:');
  }

  function resolveMemfsRelativeAsset(filePath, relRef, fsImpl, container) {
    const ref = String(relRef || '').trim();
    if (!ref || /^(https?:\/\/|data:|blob:|mailto:|#)/i.test(ref)) return safeUrl(ref);
    if (!fsImpl || !filePath || typeof fsImpl.readFileSync !== 'function') return '#';

    const cleanRef = ref.split('#')[0].split('?')[0];
    const dirParts = String(filePath).replace(/\/+$/, '').split('/');
    dirParts.pop();
    const refParts = cleanRef.split('/');
    const resolved = cleanRef.startsWith('/') ? [] : dirParts.slice();
    for (const seg of refParts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (resolved.length > 0) resolved.pop();
      } else {
        resolved.push(seg);
      }
    }
    const candidates = [
      (String(filePath).startsWith('/') ? '/' : '') + resolved.filter(Boolean).join('/'),
      resolved.filter(Boolean).join('/')
    ];
    const ext = (cleanRef.split('.').pop() || '').toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) return '#';

    for (const cand of candidates) {
      try {
        if (typeof fsImpl.existsSync === 'function' && !fsImpl.existsSync(cand)) continue;
        const bytes = fsImpl.readFileSync(cand);
        if (!bytes) continue;
        const blob = new Blob([bytes], { type: mime });
        const url = URL.createObjectURL(blob);
        registerBlobUrl(container, url);
        return url;
      } catch (_) {}
    }
    return '#';
  }

  // ===========================================================================
  // 1. MARKDOWN + EMBEDDED HTML TABLES + PIPE TABLES RENDERER
  // ===========================================================================

  function parseMarkdownPipeTableLines(lines) {
    const splitRow = (line) => {
      let s = line.trim();
      if (s.startsWith('|')) s = s.slice(1);
      if (s.endsWith('|')) s = s.slice(0, -1);
      return s.split('|').map((c) => c.trim());
    };
    const headers = splitRow(lines[0]);
    const sepCells = splitRow(lines[1]);
    const aligns = sepCells.map((c) => {
      const t = c.trim();
      if (t.startsWith(':') && t.endsWith(':')) return 'center';
      if (t.endsWith(':')) return 'right';
      return 'left';
    });
    const rows = lines.slice(2).map(splitRow);
    const thead = `<thead><tr>${headers.map((h, i) => `<th style="text-align:${aligns[i] || 'left'}">${formatInlineMarkdown(h)}</th>`).join('')}</tr></thead>`;
    const tbody = `<tbody>${rows.map((r) => `<tr>${headers.map((_, i) => `<td style="text-align:${aligns[i] || 'left'}">${formatInlineMarkdown(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
    return `<div class="explorer-doc-table-wrap"><table class="explorer-doc-table">${thead}${tbody}</table></div>`;
  }

  function isPipeTableSeparator(line) {
    const s = String(line || '').trim();
    if (!s.includes('|') || !s.includes('-')) return false;
    const stripped = s.replace(/^\|/, '').replace(/\|$/, '');
    const cells = stripped.split('|').map((c) => c.trim());
    return cells.length >= 1 && cells.every((c) => /^:?-{2,}:?$/.test(c));
  }

  function formatInlineMarkdown(escapedLine, assetResolver) {
    let s = String(escapedLine || '');
    // Images: ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
      const resolved = typeof assetResolver === 'function' ? assetResolver(url) : safeUrl(url);
      if (!resolved || resolved === '#') return `<span class="badge bg-light text-muted border">[image: ${alt || url}]</span>`;
      return `<img src="${resolved}" alt="${alt}" class="explorer-doc-inline-img" loading="lazy">`;
    });
    // Links: [label](url)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      const target = safeUrl(url);
      return `<a href="${target}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__(.+?)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    return s;
  }

  function rewriteRelativeImagesInHtmlTable(tableHtml, assetResolver) {
    if (typeof assetResolver !== 'function') return tableHtml;
    return String(tableHtml).replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi, (full, pre, src, post) => {
      const next = assetResolver(src);
      return `${pre}${next}${post}`;
    });
  }

  function renderMarkdownToSafeHtml(markdown, { assetResolver = null } = {}) {
    const source = String(markdown || '').replace(/\r\n?/g, '\n');
    const tokens = [];
    const putToken = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000EXPLORER_TOKEN_${idx}\u0000`;
    };

    // 1. Preserve fenced code blocks
    let work = source.replace(/```([\w+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const langCls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      return putToken(`<pre class="explorer-doc-code"><code${langCls}>${escapeHtml(code)}</code></pre>`);
    });

    // 2. Preserve raw HTML <table>...</table> blocks (common in eLabFTW exports!) and sanitize them
    work = work.replace(/<table\b[\s\S]*?<\/table>/gi, (rawTable) => {
      const withImgs = rewriteRelativeImagesInHtmlTable(rawTable, assetResolver);
      const cleanTable = sanitizeHtml(withImgs).replace(/<table\b([^>]*)>/i, (_, attrs) => {
        if (/\bclass=/i.test(attrs)) {
          return `<table${attrs.replace(/\bclass=(["'])/i, 'class=$1explorer-doc-table ')}>`;
        }
        return `<table class="explorer-doc-table"${attrs}>`;
      });
      return `\n\n${putToken(`<div class="explorer-doc-table-wrap">${cleanTable}</div>`)}\n\n`;
    });

    // 3. Preserve standalone sanitized HTML <img> tags
    work = work.replace(/<img\b[^>]*>/gi, (rawImg) => {
      const withImg = rewriteRelativeImagesInHtmlTable(rawImg, assetResolver);
      const cleanImg = sanitizeHtml(withImg);
      return cleanImg ? putToken(cleanImg) : '';
    });

    // 4. Process block-by-block lines: headings, pipe tables, lists, blockquotes, paragraphs
    const lines = work.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Placeholder token on its own line
      if (/^\u0000EXPLORER_TOKEN_\d+\u0000$/.test(trimmed)) {
        out.push(trimmed);
        i += 1;
        continue;
      }

      // Markdown pipe table (header + separator + >=0 rows)
      if (trimmed.includes('|') && i + 1 < lines.length && isPipeTableSeparator(lines[i + 1])) {
        const tblLines = [escapeHtml(lines[i]), lines[i + 1]];
        i += 2;
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          tblLines.push(escapeHtml(lines[i]));
          i += 1;
        }
        out.push(parseMarkdownPipeTableLines(tblLines));
        continue;
      }

      // Headings
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const level = Math.min(6, hMatch[1].length + 2); // h3..h6 for crisp inspector scale
        out.push(`<h${level} class="explorer-doc-h${hMatch[1].length}">${formatInlineMarkdown(escapeHtml(hMatch[2]), assetResolver)}</h${level}>`);
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^([-*_]){3,}$/.test(trimmed)) {
        out.push('<hr class="my-2">');
        i += 1;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          qLines.push(formatInlineMarkdown(escapeHtml(lines[i].trim().replace(/^>\s?/, '')), assetResolver));
          i += 1;
        }
        out.push(`<blockquote class="explorer-doc-quote">${qLines.join('<br>')}</blockquote>`);
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(escapeHtml(lines[i].trim().replace(/^[-*+]\s+/, '')), assetResolver)}</li>`);
          i += 1;
        }
        out.push(`<ul class="explorer-doc-list">${items.join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(escapeHtml(lines[i].trim().replace(/^\d+\.\s+/, '')), assetResolver)}</li>`);
          i += 1;
        }
        out.push(`<ol class="explorer-doc-list">${items.join('')}</ol>`);
        continue;
      }

      // Paragraph (accumulate until blank line or block starter)
      const pLines = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (!cur) break;
        if (/^\u0000EXPLORER_TOKEN_\d+\u0000$/.test(cur)) break;
        if (/^(#{1,4}\s+|[-*+]\s+|\d+\.\s+|>\s?|([-*_]){3,}$)/.test(cur)) break;
        if (cur.includes('|') && i + 1 < lines.length && isPipeTableSeparator(lines[i + 1])) break;
        pLines.push(formatInlineMarkdown(escapeHtml(lines[i]), assetResolver));
        i += 1;
      }
      if (pLines.length > 0) {
        out.push(`<p class="explorer-doc-p">${pLines.join('<br>')}</p>`);
      }
    }

    let html = out.join('\n');
    html = html.replace(/\u0000EXPLORER_TOKEN_(\d+)\u0000/g, (_, idxStr) => tokens[Number(idxStr)] || '');
    return sanitizeHtml(html);
  }

  // ===========================================================================
  // 2. DOCX (WORD DOCUMENT + WORD TABLES) PARSER VIA JSZIP
  // ===========================================================================

  function extractXmlLocalName(node) {
    return String(node?.localName || node?.nodeName || '').replace(/^.*:/, '').toLowerCase();
  }

  function renderDocxParagraphNode(pNode) {
    const children = Array.from(pNode.childNodes || []);
    let styleVal = '';
    let isListItem = false;
    const parts = [];

    for (const child of children) {
      const name = extractXmlLocalName(child);
      if (name === 'ppr') {
        for (const prop of Array.from(child.childNodes || [])) {
          const pName = extractXmlLocalName(prop);
          if (pName === 'pstyle') {
            styleVal = String(prop.getAttribute?.('w:val') || prop.getAttribute?.('val') || '');
          } else if (pName === 'numpr') {
            isListItem = true;
          }
        }
      } else if (name === 'r') {
        let bold = false;
        let italic = false;
        let underline = false;
        let runText = '';
        for (const rc of Array.from(child.childNodes || [])) {
          const rName = extractXmlLocalName(rc);
          if (rName === 'rpr') {
            for (const rp of Array.from(rc.childNodes || [])) {
              const rpName = extractXmlLocalName(rp);
              const v = rp.getAttribute?.('w:val') || rp.getAttribute?.('val');
              if (rpName === 'b' && v !== '0' && v !== 'false') bold = true;
              if (rpName === 'i' && v !== '0' && v !== 'false') italic = true;
              if (rpName === 'u' && v !== 'none') underline = true;
            }
          } else if (rName === 't') {
            runText += rc.textContent || '';
          } else if (rName === 'tab') {
            runText += '    ';
          } else if (rName === 'br') {
            runText += '\n';
          }
        }
        if (runText) {
          let frag = escapeHtml(runText).replace(/\n/g, '<br>');
          if (bold) frag = `<strong>${frag}</strong>`;
          if (italic) frag = `<em>${frag}</em>`;
          if (underline) frag = `<u>${frag}</u>`;
          parts.push(frag);
        }
      } else if (name === 'hyperlink') {
        const txt = String(child.textContent || '').trim();
        if (txt) parts.push(`<span>${escapeHtml(txt)}</span>`);
      }
    }

    const inner = parts.join('').trim();
    if (!inner) return { html: '', text: '', isListItem: false };
    const plain = String(pNode.textContent || '').trim();

    if (/^title$/i.test(styleVal) || /^heading\s*1$/i.test(styleVal)) {
      return { html: `<h3 class="explorer-doc-h1">${inner}</h3>`, text: plain, isListItem: false };
    }
    if (/^heading\s*2$/i.test(styleVal)) {
      return { html: `<h4 class="explorer-doc-h2">${inner}</h4>`, text: plain, isListItem: false };
    }
    if (/^heading\s*[3-6]$/i.test(styleVal)) {
      return { html: `<h5 class="explorer-doc-h3">${inner}</h5>`, text: plain, isListItem: false };
    }
    if (isListItem) {
      return { html: `<li>${inner}</li>`, text: plain, isListItem: true };
    }
    return { html: `<p class="explorer-doc-p">${inner}</p>`, text: plain, isListItem: false };
  }

  function renderDocxTableNode(tblNode) {
    const trNodes = Array.from(tblNode.childNodes || []).filter((n) => extractXmlLocalName(n) === 'tr');
    if (trNodes.length === 0) return '';
    const rowsHtml = [];
    trNodes.forEach((tr, rowIdx) => {
      let isHeaderRow = rowIdx === 0;
      const trChildren = Array.from(tr.childNodes || []);
      const trPr = trChildren.find((n) => extractXmlLocalName(n) === 'trpr');
      if (trPr && Array.from(trPr.childNodes || []).some((n) => extractXmlLocalName(n) === 'tblheader')) {
        isHeaderRow = true;
      }
      const tcNodes = trChildren.filter((n) => extractXmlLocalName(n) === 'tc');
      const cellTag = isHeaderRow ? 'th' : 'td';
      const cells = tcNodes.map((tc) => {
        let colSpan = 1;
        const tcChildren = Array.from(tc.childNodes || []);
        const tcPr = tcChildren.find((n) => extractXmlLocalName(n) === 'tcpr');
        if (tcPr) {
          const spanNode = Array.from(tcPr.childNodes || []).find((n) => extractXmlLocalName(n) === 'gridspan');
          if (spanNode) {
            const parsedSpan = parseInt(spanNode.getAttribute?.('w:val') || spanNode.getAttribute?.('val') || '1', 10);
            if (parsedSpan > 1) colSpan = parsedSpan;
          }
        }
        const cellPs = tcChildren
          .filter((n) => extractXmlLocalName(n) === 'p')
          .map((p) => renderDocxParagraphNode(p).html.replace(/^<p[^>]*>|<\/p>$/g, ''))
          .filter(Boolean);
        const spanAttr = colSpan > 1 ? ` colspan="${colSpan}"` : '';
        return `<${cellTag}${spanAttr}>${cellPs.join('<br>') || '&nbsp;'}</${cellTag}>`;
      });
      rowsHtml.push(`<tr>${cells.join('')}</tr>`);
    });
    const head = rowsHtml[0] ? `<thead>${rowsHtml[0]}</thead>` : '';
    const body = rowsHtml.length > 1 ? `<tbody>${rowsHtml.slice(1).join('')}</tbody>` : '';
    return `<div class="explorer-doc-table-wrap"><table class="explorer-doc-table">${head}${body}</table></div>`;
  }

  async function parseDocxBytesToHtml(bytes, opts = {}) {
    const JSZipCtor = opts.JSZip || root?.JSZip || (typeof JSZip !== 'undefined' ? JSZip : null);
    const ParserCtor = opts.DOMParser || root?.DOMParser || (typeof DOMParser !== 'undefined' ? DOMParser : null);
    if (!JSZipCtor || !ParserCtor) {
      throw new Error('DOCX preview requires JSZip and DOMParser');
    }
    const zip = await JSZipCtor.loadAsync(bytes);
    const docEntry = zip.file('word/document.xml');
    if (!docEntry) {
      throw new Error('Archive does not contain word/document.xml');
    }
    const xmlStr = await docEntry.async('string');
    const xmlDoc = new ParserCtor().parseFromString(xmlStr, 'application/xml');
    const body = Array.from(xmlDoc.getElementsByTagName('*')).find((n) => extractXmlLocalName(n) === 'body');
    if (!body) {
      throw new Error('Could not locate Word document body');
    }

    const blocks = [];
    let listBuf = [];
    let paragraphCount = 0;
    let tableCount = 0;
    let wordCount = 0;

    const flushList = () => {
      if (listBuf.length > 0) {
        blocks.push(`<ul class="explorer-doc-list">${listBuf.join('')}</ul>`);
        listBuf = [];
      }
    };

    for (const child of Array.from(body.childNodes || [])) {
      const name = extractXmlLocalName(child);
      if (name === 'p') {
        const res = renderDocxParagraphNode(child);
        if (res.html) {
          paragraphCount += 1;
          wordCount += res.text ? res.text.split(/\s+/).filter(Boolean).length : 0;
          if (res.isListItem) {
            listBuf.push(res.html);
          } else {
            flushList();
            blocks.push(res.html);
          }
        }
      } else if (name === 'tbl') {
        flushList();
        const tblHtml = renderDocxTableNode(child);
        if (tblHtml) {
          tableCount += 1;
          blocks.push(tblHtml);
        }
      }
    }
    flushList();

    return {
      html: sanitizeHtml(blocks.join('\n')),
      paragraphCount,
      tableCount,
      wordCount
    };
  }

  // ===========================================================================
  // 3. ENHANCED IMAGE VIEWER (ZOOM, PAN, ROTATE, BACKDROP, METADATA, SVG->PNG)
  // ===========================================================================

  function exportSvgBlobToPngDownload(imgEl, fileName, doc) {
    try {
      const w = Math.max(imgEl.naturalWidth || 1200, 400);
      const h = Math.max(imgEl.naturalHeight || 800, 300);
      const canvas = doc.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(imgEl, 0, 0, w, h);
      const pngUrl = canvas.toDataURL('image/png');
      const a = doc.createElement('a');
      a.href = pngUrl;
      a.download = String(fileName || 'diagram.svg').replace(/\.svg$/i, '.png');
      a.click();
    } catch (_) {}
  }

  function renderImagePreview({ filePath, bytes, container }) {
    const doc = getDoc(container);
    revokeContainerBlobUrls(container);
    const fileName = String(filePath || 'image').split('/').pop();
    const ext = (fileName.split('.').pop() || '').toLowerCase();
    const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
    const blob = new Blob([bytes], { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    registerBlobUrl(container, blobUrl);

    const state = { zoom: 1, fit: true, rotation: 0, bg: 'checker' };
    const rootWrap = el('div', 'explorer-image-viewer', null, doc);

    // Toolbar
    const toolbar = el('div', 'explorer-preview-toolbar', null, doc);
    const leftBtns = el('div', 'd-flex align-items-center gap-1 flex-wrap', null, doc);
    const zoomOutBtn = el('button', 'btn btn-outline-secondary btn-xs', '−', doc);
    zoomOutBtn.type = 'button';
    zoomOutBtn.title = 'Zoom out';
    const zoomLabel = el('span', 'explorer-zoom-label badge bg-light text-dark border', 'Fit', doc);
    const zoomInBtn = el('button', 'btn btn-outline-secondary btn-xs', '+', doc);
    zoomInBtn.type = 'button';
    zoomInBtn.title = 'Zoom in';
    const fitBtn = el('button', 'btn btn-outline-primary btn-xs active', 'Fit', doc);
    fitBtn.type = 'button';
    const actualBtn = el('button', 'btn btn-outline-secondary btn-xs', '100%', doc);
    actualBtn.type = 'button';
    const rotateBtn = el('button', 'btn btn-outline-secondary btn-xs', '↻ 90°', doc);
    rotateBtn.type = 'button';
    rotateBtn.title = 'Rotate 90 degrees';
    const bgBtn = el('button', 'btn btn-outline-secondary btn-xs', '▦ Checker', doc);
    bgBtn.type = 'button';
    bgBtn.title = 'Cycle background (checkerboard / light / dark)';

    leftBtns.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, actualBtn, rotateBtn, bgBtn);
    if (ext === 'svg') {
      const svgPngBtn = el('button', 'btn btn-outline-success btn-xs', '⬇ Export PNG', doc);
      svgPngBtn.type = 'button';
      svgPngBtn.title = 'Convert this SVG diagram to PNG and download';
      svgPngBtn.addEventListener('click', () => exportSvgBlobToPngDownload(img, fileName, doc));
      leftBtns.appendChild(svgPngBtn);
    }

    const metaBadge = el('span', 'small text-muted ms-auto', `${ext.toUpperCase()} · ${formatBytes(bytes?.byteLength ?? bytes?.length ?? 0)}`, doc);
    toolbar.append(leftBtns, metaBadge);

    // Viewport stage
    const stage = el('div', 'explorer-image-stage bg-checker', null, doc);
    const img = el('img', 'explorer-image-el mode-fit', null, doc);
    img.src = blobUrl;
    img.alt = fileName;
    img.id = 'preview-image';
    img.draggable = false;
    stage.appendChild(img);

    const applyTransform = () => {
      img.classList.toggle('mode-fit', state.fit);
      fitBtn.classList.toggle('active', state.fit);
      actualBtn.classList.toggle('active', !state.fit && Math.abs(state.zoom - 1) < 0.01);
      if (state.fit) {
        img.style.width = '';
        img.style.transform = state.rotation ? `rotate(${state.rotation}deg)` : '';
        zoomLabel.textContent = 'Fit';
      } else {
        const natW = img.naturalWidth || 600;
        img.style.width = `${Math.round(natW * state.zoom)}px`;
        img.style.transform = state.rotation ? `rotate(${state.rotation}deg)` : '';
        zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
      }
      stage.classList.toggle('is-zoomed', !state.fit);
    };

    img.addEventListener('load', () => {
      const dims = img.naturalWidth && img.naturalHeight ? `${img.naturalWidth} × ${img.naturalHeight} px · ` : '';
      metaBadge.textContent = `${dims}${ext.toUpperCase()} · ${formatBytes(bytes?.byteLength ?? bytes?.length ?? 0)}`;
      applyTransform();
    });

    zoomInBtn.addEventListener('click', () => {
      state.zoom = state.fit ? 1.25 : Math.min(5, +(state.zoom * 1.25).toFixed(2));
      state.fit = false;
      applyTransform();
    });
    zoomOutBtn.addEventListener('click', () => {
      state.zoom = state.fit ? 0.75 : Math.max(0.2, +(state.zoom / 1.25).toFixed(2));
      state.fit = false;
      applyTransform();
    });
    fitBtn.addEventListener('click', () => {
      state.fit = true;
      state.zoom = 1;
      applyTransform();
    });
    actualBtn.addEventListener('click', () => {
      state.fit = false;
      state.zoom = 1;
      applyTransform();
    });
    rotateBtn.addEventListener('click', () => {
      state.rotation = (state.rotation + 90) % 360;
      applyTransform();
    });
    bgBtn.addEventListener('click', () => {
      const order = ['checker', 'light', 'dark'];
      const labels = { checker: '▦ Checker', light: '☀ Light', dark: '☾ Dark' };
      state.bg = order[(order.indexOf(state.bg) + 1) % order.length];
      stage.classList.remove('bg-checker', 'bg-light-stage', 'bg-dark-stage');
      stage.classList.add(state.bg === 'checker' ? 'bg-checker' : (state.bg === 'light' ? 'bg-light-stage' : 'bg-dark-stage'));
      bgBtn.textContent = labels[state.bg];
    });
    img.addEventListener('dblclick', () => {
      state.fit = !state.fit;
      if (!state.fit) state.zoom = 1;
      applyTransform();
    });

    // Click-drag pan on zoomed stage
    let dragStart = null;
    stage.addEventListener('mousedown', (e) => {
      if (state.fit) return;
      dragStart = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
      stage.classList.add('is-dragging');
    });
    const endDrag = () => {
      dragStart = null;
      stage.classList.remove('is-dragging');
    };
    stage.addEventListener('mousemove', (e) => {
      if (!dragStart) return;
      stage.scrollLeft = dragStart.left - (e.clientX - dragStart.x);
      stage.scrollTop = dragStart.top - (e.clientY - dragStart.y);
    });
    stage.addEventListener('mouseup', endDrag);
    stage.addEventListener('mouseleave', endDrag);

    rootWrap.append(toolbar, stage);
    container.replaceChildren(rootWrap);
  }

  // ===========================================================================
  // 4. SANDBOXED HTML PREVIEW (RENDERED + SOURCE TOGGLE)
  // ===========================================================================

  function buildSourceTextarea(content, { doc, isPrimary, onChange }) {
    const textarea = el('textarea', 'text-preview-editor explorer-source-textarea', null, doc);
    if (isPrimary) textarea.id = 'text-editor';
    textarea.value = content;
    if (typeof onChange === 'function') {
      textarea.addEventListener('input', () => onChange(textarea.value));
    }
    return textarea;
  }

  function renderHtmlPreview({ filePath, content, container, isPrimary = true, onSourceSync = null }) {
    const doc = getDoc(container);
    revokeContainerBlobUrls(container);
    const fileName = String(filePath || 'page.html').split('/').pop();
    const isGraphHtml = /\.graph\.html$/i.test(fileName);
    let scriptsAllowed = isGraphHtml; // Local .graph.html needs vis-network script, ALWAYS without allow-same-origin!
    let mode = 'rendered';

    const wrap = el('div', 'explorer-html-viewer', null, doc);
    const toolbar = el('div', 'explorer-preview-toolbar', null, doc);
    const leftBtns = el('div', 'd-flex align-items-center gap-1 flex-wrap', null, doc);

    const renderedBtn = el('button', 'btn btn-sm btn-primary', '🌐 Rendered', doc);
    renderedBtn.type = 'button';
    const sourceBtn = el('button', 'btn btn-sm btn-outline-secondary', '📝 Source', doc);
    sourceBtn.type = 'button';
    const scriptToggleBtn = el(
      'button',
      `btn btn-xs ${scriptsAllowed ? 'btn-outline-info' : 'btn-outline-secondary'}`,
      scriptsAllowed ? '⚡ Scripts: On (isolated)' : '🔒 Scripts: Off (strict)',
      doc
    );
    scriptToggleBtn.type = 'button';
    scriptToggleBtn.title = 'Iframe is always sandboxed without allow-same-origin so it can never access app tokens or storage';
    leftBtns.append(renderedBtn, sourceBtn, scriptToggleBtn);

    const badge = el('span', 'small text-muted ms-auto', isGraphHtml ? 'Interactive Protocol Graph' : 'Sandboxed HTML Preview', doc);
    toolbar.append(leftBtns, badge);

    const frameWrap = el('div', 'explorer-html-frame-wrap', null, doc);
    const textarea = buildSourceTextarea(content, { doc, isPrimary, onChange: onSourceSync });
    textarea.classList.add('d-none');

    const mountIframe = () => {
      const iframe = el('iframe', 'explorer-html-iframe', null, doc);
      iframe.title = `Sandboxed preview of ${fileName}`;
      // NEVER include allow-same-origin — iframe gets opaque null origin and cannot read tokens/storage!
      iframe.setAttribute('sandbox', scriptsAllowed ? 'allow-scripts' : '');
      iframe.setAttribute('referrerpolicy', 'no-referrer');
      iframe.srcdoc = scriptsAllowed ? textarea.value : sanitizeHtml(textarea.value);
      frameWrap.replaceChildren(iframe);
    };

    const syncMode = () => {
      const isRendered = mode === 'rendered';
      renderedBtn.className = `btn btn-sm ${isRendered ? 'btn-primary' : 'btn-outline-secondary'}`;
      sourceBtn.className = `btn btn-sm ${isRendered ? 'btn-outline-secondary' : 'btn-primary'}`;
      frameWrap.classList.toggle('d-none', !isRendered);
      textarea.classList.toggle('d-none', isRendered);
      if (isRendered) mountIframe();
    };

    renderedBtn.addEventListener('click', () => { mode = 'rendered'; syncMode(); });
    sourceBtn.addEventListener('click', () => { mode = 'source'; syncMode(); });
    scriptToggleBtn.addEventListener('click', () => {
      scriptsAllowed = !scriptsAllowed;
      scriptToggleBtn.className = `btn btn-xs ${scriptsAllowed ? 'btn-outline-info' : 'btn-outline-secondary'}`;
      scriptToggleBtn.textContent = scriptsAllowed ? '⚡ Scripts: On (isolated)' : '🔒 Scripts: Off (strict)';
      if (mode === 'rendered') mountIframe();
    });

    wrap.append(toolbar, frameWrap, textarea);
    container.replaceChildren(wrap);
    syncMode();
  }

  // ===========================================================================
  // 5. MARKDOWN + DOCX DOCUMENT VIEWERS (WITH HTML & WORD TABLES)
  // ===========================================================================

  function renderMarkdownPreview({ filePath, content, container, fsImpl = null, isPrimary = true, onSourceSync = null }) {
    const doc = getDoc(container);
    revokeContainerBlobUrls(container);
    const assetResolver = (ref) => resolveMemfsRelativeAsset(filePath, ref, fsImpl, container);

    const wrap = el('div', 'markdown-preview-container explorer-doc-viewer', null, doc);
    const toolbar = el('div', 'explorer-preview-toolbar', null, doc);
    const leftBtns = el('div', 'd-flex align-items-center gap-1 flex-wrap', null, doc);
    const renderedBtn = el('button', 'btn btn-sm btn-primary', '📄 Rendered', doc);
    renderedBtn.type = 'button';
    const sourceBtn = el('button', 'btn btn-sm btn-outline-secondary', '📝 Source', doc);
    sourceBtn.type = 'button';
    leftBtns.append(renderedBtn, sourceBtn);

    const statsEl = el('span', 'small text-muted ms-auto', '', doc);
    toolbar.append(leftBtns, statsEl);

    const renderedDiv = el('div', 'markdown-preview explorer-doc-body', null, doc);
    if (isPrimary) renderedDiv.id = 'markdown-rendered';
    const textarea = buildSourceTextarea(content, { doc, isPrimary, onChange: onSourceSync });
    textarea.classList.add('d-none');

    const updateRendered = () => {
      renderedDiv.innerHTML = renderMarkdownToSafeHtml(textarea.value, { assetResolver });
      const tblCount = renderedDiv.querySelectorAll('table').length;
      const imgCount = renderedDiv.querySelectorAll('img').length;
      const words = textarea.value.trim() ? textarea.value.trim().split(/\s+/).length : 0;
      const parts = [`${words} words`];
      if (tblCount > 0) parts.push(`${tblCount} table${tblCount === 1 ? '' : 's'}`);
      if (imgCount > 0) parts.push(`${imgCount} image${imgCount === 1 ? '' : 's'}`);
      statsEl.textContent = parts.join(' · ');
    };

    renderedBtn.addEventListener('click', () => {
      updateRendered();
      renderedDiv.classList.remove('d-none');
      textarea.classList.add('d-none');
      renderedBtn.className = 'btn btn-sm btn-primary';
      sourceBtn.className = 'btn btn-sm btn-outline-secondary';
    });
    sourceBtn.addEventListener('click', () => {
      renderedDiv.classList.add('d-none');
      textarea.classList.remove('d-none');
      renderedBtn.className = 'btn btn-sm btn-outline-secondary';
      sourceBtn.className = 'btn btn-sm btn-primary';
    });

    updateRendered();
    wrap.append(toolbar, renderedDiv, textarea);
    container.replaceChildren(wrap);
  }

  async function renderDocxPreview({ filePath, bytes, container }) {
    const doc = getDoc(container);
    revokeContainerBlobUrls(container);
    const fileName = String(filePath || 'document.docx').split('/').pop();
    const loading = el('div', 'p-3 small text-muted', `Parsing Word document (${fileName})…`, doc);
    container.replaceChildren(loading);

    try {
      const parsed = await parseDocxBytesToHtml(bytes);
      const wrap = el('div', 'explorer-doc-viewer', null, doc);
      const toolbar = el('div', 'explorer-preview-toolbar', null, doc);
      toolbar.appendChild(el('span', 'fw-semibold small', '📄 Word Document Preview (.docx)', doc));
      const parts = [`${parsed.wordCount} words`, `${parsed.paragraphCount} paragraphs`];
      if (parsed.tableCount > 0) parts.push(`${parsed.tableCount} table${parsed.tableCount === 1 ? '' : 's'}`);
      toolbar.appendChild(el('span', 'small text-muted ms-auto', parts.join(' · '), doc));

      const body = el('div', 'markdown-preview explorer-doc-body', null, doc);
      body.innerHTML = parsed.html || '<p class="text-muted small">Document appears empty.</p>';
      wrap.append(toolbar, body);
      container.replaceChildren(wrap);
    } catch (err) {
      const errBox = el('div', 'alert alert-warning m-2 small', `Could not preview .docx (${err?.message || err}). Use Download to open locally.`, doc);
      container.replaceChildren(errBox);
    }
  }

  // ===========================================================================
  // 6. RICH AGENTIC JSON VISUALIZATIONS
  // ===========================================================================

  function collectOntologiesFromJson(obj) {
    const map = new Map();
    const record = (acc, label = '', source = '') => {
      const cleanAcc = String(acc || '').trim();
      if (!cleanAcc || !/^[A-Za-z][A-Za-z0-9_.-]{1,15}:[A-Za-z0-9_.-]+$/.test(cleanAcc)) return;
      const prefix = source || cleanAcc.split(':')[0];
      if (!map.has(cleanAcc)) {
        map.set(cleanAcc, { accession: cleanAcc, label: String(label || '').trim(), source: prefix });
      } else if (label && !map.get(cleanAcc).label) {
        map.get(cleanAcc).label = String(label).trim();
      }
    };

    const visit = (node, depth = 0) => {
      if (!node || depth > 8) return;
      if (Array.isArray(node)) {
        node.forEach((it) => visit(it, depth + 1));
        return;
      }
      if (typeof node === 'object') {
        const lbl = node.value || node.name || node.label || node.category || '';
        const src = node.termSource || node.unitTermSource || node.ontology || '';
        if (typeof node.termAccession === 'string') record(node.termAccession, lbl, src);
        if (typeof node.accession === 'string') record(node.accession, lbl, src);
        if (typeof node.unitAccession === 'string') record(node.unitAccession, node.unit || lbl, node.unitTermSource || '');
        if (typeof node.tan === 'string') record(node.tan, lbl, src);
        for (const v of Object.values(node)) {
          if (v && typeof v === 'object') visit(v, depth + 1);
        }
      }
    };
    visit(obj, 0);
    return Array.from(map.values());
  }

  function classifyAgenticJson(fileName, parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'generic';
    const lower = String(fileName || '').toLowerCase();
    if (Array.isArray(parsed.protocols) || Array.isArray(parsed.samples)) return 'isa_draft';
    if (parsed.schema === 'elab2arc-project-memory/1' || lower === 'project-memory.json') return 'project_memory';
    if (parsed.conversionId || parsed.schema === 'elab2arc-metadata/1' || (parsed.llm && parsed.results)) return 'conversion_metadata';
    if (lower === 'sync.json' || String(parsed.schema || '').startsWith('elab2arc-sync') || parsed.mappings || (parsed.source && parsed.isa)) return 'sync_record';
    if (lower.includes('dmp') || parsed.dmp || parsed.projectTitle || parsed.funding) return 'dmp';
    return 'generic';
  }

  function createStatGrid(stats, doc) {
    const grid = el('div', 'explorer-stat-grid', null, doc);
    stats.forEach(({ value, label, accent }) => {
      const box = el('div', `explorer-stat-box${accent ? ` accent-${accent}` : ''}`, null, doc);
      box.append(
        el('div', 'explorer-stat-val', String(value), doc),
        el('div', 'explorer-stat-lbl', label, doc)
      );
      grid.appendChild(box);
    });
    return grid;
  }

  function buildInteractiveWorkflowPane(parsed, doc, fileName) {
    const pane = el('div', 'explorer-json-workflow-pane', null, doc);
    const samples = Array.isArray(parsed.samples) ? parsed.samples : [];
    const protocols = Array.isArray(parsed.protocols) ? parsed.protocols : [];

    // Sample source bar
    if (samples.length > 0) {
      const sampleBox = el('div', 'explorer-flow-stage explorer-flow-samples', null, doc);
      const sHead = el('div', 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-1', null, doc);
      sHead.append(
        el('span', 'fw-semibold small', `🧬 Biological Sources / Samples (${samples.length})`, doc),
        el('span', 'badge bg-success-subtle text-success-emphasis border', `${samples.length} row${samples.length === 1 ? '' : 's'}`, doc)
      );
      const chips = el('div', 'd-flex flex-wrap gap-1', null, doc);
      samples.slice(0, 12).forEach((s) => {
        chips.appendChild(el('span', 'explorer-flow-chip chip-sample', String(s?.name || 'Sample'), doc));
      });
      if (samples.length > 12) {
        chips.appendChild(el('span', 'explorer-flow-chip chip-muted', `+${samples.length - 12} more`, doc));
      }
      sampleBox.append(sHead, chips);
      pane.appendChild(sampleBox);
    }

    // Protocol step pipeline cards
    const detailDrawer = el('div', 'explorer-step-detail d-none mt-2', null, doc);
    if (protocols.length === 0) {
      pane.appendChild(el('div', 'small text-muted p-2', 'No protocol steps in this JSON.', doc));
    } else {
      const chainWrap = el('div', 'explorer-flow-pipeline', null, doc);
      protocols.forEach((proto, idx) => {
        if (idx > 0 || samples.length > 0) {
          chainWrap.appendChild(el('div', 'explorer-flow-arrow', '↓', doc));
        }
        const params = Array.isArray(proto?.parameters) ? proto.parameters : [];
        const factors = Array.isArray(proto?.factors) ? proto.factors : [];
        const inputs = Array.isArray(proto?.inputs) ? proto.inputs : [];
        const outputs = Array.isArray(proto?.outputs) ? proto.outputs : [];
        const dataFiles = Array.isArray(proto?.dataFiles) ? proto.dataFiles.filter((f) => String(f || '').trim()) : [];

        const stepCard = el('button', 'explorer-flow-step-card text-start', null, doc);
        stepCard.type = 'button';
        stepCard.dataset.stepIndex = String(idx);

        const top = el('div', 'd-flex flex-wrap align-items-center justify-content-between gap-1', null, doc);
        top.append(
          el('span', 'fw-semibold small text-dark', `${idx + 1}. ${proto?.name || proto?.title || `Step ${idx + 1}`}`, doc),
          el('span', 'badge bg-light text-secondary border', `${inputs.length || samples.length} in → ${outputs.length || inputs.length || samples.length} out`, doc)
        );
        stepCard.appendChild(top);

        const chipBar = el('div', 'd-flex flex-wrap gap-1 mt-1', null, doc);
        factors.slice(0, 4).forEach((f) => {
          const val = Array.isArray(f?.value) ? `${f.value.length} levels` : String(f?.value ?? '');
          const lbl = `${f?.name || 'Factor'}${val ? `: ${val}` : ''}${f?.unit ? ` ${f.unit}` : ''}`;
          chipBar.appendChild(el('span', 'explorer-flow-chip chip-factor', `★ ${lbl}`, doc));
        });
        params.slice(0, 5).forEach((p) => {
          const val = Array.isArray(p?.value) ? `${p.value.length} vals` : String(p?.value ?? '');
          const lbl = `${p?.name || 'Param'}${val ? `: ${val}` : ''}${p?.unit ? ` ${p.unit}` : ''}`;
          chipBar.appendChild(el('span', 'explorer-flow-chip chip-param', lbl, doc));
        });
        if (params.length > 5) {
          chipBar.appendChild(el('span', 'explorer-flow-chip chip-muted', `+${params.length - 5} params`, doc));
        }
        if (dataFiles.length > 0) {
          chipBar.appendChild(el('span', 'explorer-flow-chip chip-file', `📎 ${dataFiles.length} file${dataFiles.length === 1 ? '' : 's'}`, doc));
        }
        if (chipBar.children.length > 0) stepCard.appendChild(chipBar);

        stepCard.addEventListener('click', () => {
          chainWrap.querySelectorAll('.explorer-flow-step-card.active').forEach((n) => n.classList.remove('active'));
          stepCard.classList.add('active');
          renderStepDetailDrawer(detailDrawer, proto, idx, doc);
        });
        chainWrap.appendChild(stepCard);
      });
      pane.append(chainWrap, detailDrawer);
    }

    // Inline vis-network live graph toggle (when vis-network is loaded)
    if (typeof root?.renderLLMGraph === 'function' && typeof root?.vis !== 'undefined') {
      const liveGraphWrap = el('div', 'mt-2', null, doc);
      const toggleBtn = el('button', 'btn btn-outline-primary btn-xs', '🕸️ Show Interactive Graph Inline', doc);
      toggleBtn.type = 'button';
      const canvasHost = el('div', 'explorer-inline-vis-host d-none mt-2', null, doc);
      canvasHost.id = `explorerInlineVis_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
      let rendered = false;
      toggleBtn.addEventListener('click', () => {
        const willShow = canvasHost.classList.contains('d-none');
        canvasHost.classList.toggle('d-none', !willShow);
        toggleBtn.textContent = willShow ? '🕸️ Hide Interactive Graph' : '🕸️ Show Interactive Graph Inline';
        if (willShow && !rendered) {
          rendered = true;
          try {
            root.renderLLMGraph(parsed, canvasHost.id);
          } catch (_) {
            canvasHost.textContent = `Could not render inline vis-network graph for ${fileName}.`;
          }
        }
      });
      liveGraphWrap.append(toggleBtn, canvasHost);
      pane.appendChild(liveGraphWrap);
    }

    return pane;
  }

  function renderStepDetailDrawer(drawer, proto, idx, doc) {
    drawer.classList.remove('d-none');
    const title = el('div', 'fw-semibold small mb-1', `Step ${idx + 1} Details: ${proto?.name || `Step ${idx + 1}`}`, doc);
    const items = [title];
    if (proto?.description) {
      items.push(el('div', 'small text-muted mb-1', proto.description, doc));
    }
    const buildKvTable = (heading, arr) => {
      if (!Array.isArray(arr) || arr.length === 0) return null;
      const box = el('div', 'mt-1', null, doc);
      box.appendChild(el('div', 'small fw-semibold text-secondary mb-1', heading, doc));
      const tbl = el('table', 'explorer-doc-table explorer-mini-table', null, doc);
      const tbody = doc.createElement('tbody');
      arr.forEach((it) => {
        const tr = doc.createElement('tr');
        const val = Array.isArray(it?.value) ? it.value.slice(0, 6).join(', ') + (it.value.length > 6 ? '…' : '') : String(it?.value ?? '');
        tr.append(
          el('td', 'fw-medium', String(it?.name || ''), doc),
          el('td', '', val || '—', doc),
          el('td', 'text-muted', String(it?.unit || ''), doc),
          el('td', 'text-muted', String(it?.termAccession || it?.unitAccession || ''), doc)
        );
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody);
      box.appendChild(tbl);
      return box;
    };
    const fTbl = buildKvTable('Experimental Factors', proto?.factors);
    const pTbl = buildKvTable('Protocol Parameters', proto?.parameters);
    if (fTbl) items.push(fTbl);
    if (pTbl) items.push(pTbl);
    drawer.replaceChildren(...items);
  }

  function buildSamplesAndOntologiesPane(parsed, ontologies, doc) {
    const pane = el('div', 'explorer-json-onto-pane', null, doc);

    // Verified ontology accessions grouped by source
    const ontoHead = el('div', 'small fw-semibold text-dark mb-1', `Ontology Accessions (${ontologies.length})`, doc);
    pane.appendChild(ontoHead);
    if (ontologies.length === 0) {
      pane.appendChild(el('div', 'small text-muted mb-2', 'No ontology accessions recorded in this JSON.', doc));
    } else {
      const chipWrap = el('div', 'd-flex flex-wrap gap-1 mb-3', null, doc);
      ontologies.slice(0, 60).forEach((o) => {
        const chip = el('span', 'explorer-onto-pill', `${o.label ? `${o.label} · ` : ''}${o.accession}`, doc);
        chip.title = `Source: ${o.source} (${o.accession})`;
        chipWrap.appendChild(chip);
      });
      pane.appendChild(chipWrap);
    }

    // Filterable sample cards
    const samples = Array.isArray(parsed.samples) ? parsed.samples : [];
    const sampleHead = el('div', 'd-flex align-items-center justify-content-between gap-2 mb-1', null, doc);
    sampleHead.appendChild(el('span', 'small fw-semibold text-dark', `Samples (${samples.length})`, doc));
    const filterInput = el('input', 'form-control form-control-sm', null, doc);
    filterInput.type = 'search';
    filterInput.placeholder = 'Filter samples…';
    filterInput.style.maxWidth = '180px';
    sampleHead.appendChild(filterInput);
    pane.appendChild(sampleHead);

    const listEl = el('div', 'explorer-sample-list', null, doc);
    const renderSamples = (needle) => {
      const q = String(needle || '').trim().toLowerCase();
      const matched = samples.filter((s) => {
        if (!q) return true;
        return JSON.stringify(s || {}).toLowerCase().includes(q);
      });
      if (matched.length === 0) {
        listEl.replaceChildren(el('div', 'small text-muted', 'No matching samples.', doc));
        return;
      }
      const cards = matched.slice(0, 40).map((s) => {
        const row = el('div', 'explorer-sample-row', null, doc);
        row.appendChild(el('div', 'fw-semibold small text-dark', String(s?.name || 'Sample'), doc));
        const chars = Array.isArray(s?.characteristics) ? s.characteristics : [];
        if (chars.length > 0) {
          const cWrap = el('div', 'd-flex flex-wrap gap-1 mt-1', null, doc);
          chars.forEach((c) => {
            const val = `${c?.category || 'Char'}: ${c?.value ?? ''}${c?.unit ? ` ${c.unit}` : ''}${c?.termAccession ? ` [${c.termAccession}]` : ''}`;
            cWrap.appendChild(el('span', 'explorer-flow-chip chip-param', val, doc));
          });
          row.appendChild(cWrap);
        }
        return row;
      });
      if (matched.length > 40) {
        cards.push(el('div', 'small text-muted mt-1', `Showing 40 of ${matched.length} samples.`, doc));
      }
      listEl.replaceChildren(...cards);
    };
    filterInput.addEventListener('input', () => renderSamples(filterInput.value));
    renderSamples('');
    pane.appendChild(listEl);
    return pane;
  }

  function buildConversionMetadataDashboard(parsed, doc) {
    const wrap = el('div', 'explorer-meta-dashboard', null, doc);
    const llm = parsed.llm || {};
    const res = parsed.results || {};
    const ts = parsed.timestamp || {};
    const tokens = llm.tokens || {};

    const status = String(res.status || 'unknown');
    const statusCls = status === 'success' || status === 'refined'
      ? 'bg-success'
      : (status === 'failed' ? 'bg-danger' : 'bg-warning text-dark');

    const head = el('div', 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-2', null, doc);
    const titleWrap = el('div', 'd-flex align-items-center gap-2 flex-wrap', null, doc);
    titleWrap.append(
      el('span', 'explorer-agent-title', 'Agent Conversion Telemetry', doc),
      el('span', `badge ${statusCls}`, status, doc)
    );
    if (llm.modelUsed || llm.model) {
      titleWrap.appendChild(el('span', 'badge bg-light text-dark border', String(llm.modelUsed || llm.model), doc));
    }
    if (llm.mode) {
      titleWrap.appendChild(el('span', 'badge bg-info-subtle text-info-emphasis border', String(llm.mode), doc));
    }
    head.appendChild(titleWrap);
    wrap.appendChild(head);

    const durSec = typeof ts.duration === 'number' ? `${(ts.duration / 1000).toFixed(1)}s` : '—';
    const totalTok = tokens.total || ((tokens.prompt || 0) + (tokens.completion || 0)) || tokens.estimatedInput || '—';
    const warnCount = Array.isArray(res.warnings) ? res.warnings.length : 0;
    const errCount = Array.isArray(res.errors) ? res.errors.length : 0;

    wrap.appendChild(createStatGrid([
      { value: res.samplesExtracted ?? '—', label: 'Samples' },
      { value: res.protocolsExtracted ?? '—', label: 'Protocols' },
      { value: durSec, label: 'Duration' },
      { value: typeof totalTok === 'number' ? totalTok.toLocaleString() : totalTok, label: 'Tokens' },
      { value: warnCount, label: 'Warnings', accent: warnCount > 0 ? 'warn' : 'ok' },
      { value: errCount, label: 'Errors', accent: errCount > 0 ? 'err' : 'ok' }
    ], doc));

    // Token split bar
    if (tokens.prompt > 0 || tokens.completion > 0) {
      const pTok = Number(tokens.prompt) || 0;
      const cTok = Number(tokens.completion) || 0;
      const sum = Math.max(1, pTok + cTok);
      const barWrap = el('div', 'mb-2', null, doc);
      barWrap.appendChild(el('div', 'small text-muted mb-1', `Token split: ${pTok.toLocaleString()} prompt (${Math.round(pTok * 100 / sum)}%) + ${cTok.toLocaleString()} completion (${Math.round(cTok * 100 / sum)}%)`, doc));
      const bar = el('div', 'progress explorer-token-bar', null, doc);
      const pBar = el('div', 'progress-bar bg-primary', '', doc);
      pBar.style.width = `${Math.round(pTok * 100 / sum)}%`;
      const cBar = el('div', 'progress-bar bg-info', '', doc);
      cBar.style.width = `${Math.round(cTok * 100 / sum)}%`;
      bar.append(pBar, cBar);
      barWrap.appendChild(bar);
      wrap.appendChild(barWrap);
    }

    // Warnings & errors list
    if (warnCount > 0 || errCount > 0) {
      const alertBox = el('div', 'mb-2', null, doc);
      (res.errors || []).slice(0, 6).forEach((e) => {
        alertBox.appendChild(el('div', 'alert alert-danger py-1 px-2 mb-1 small', `✗ ${typeof e === 'string' ? e : (e?.message || JSON.stringify(e))}`, doc));
      });
      (res.warnings || []).slice(0, 8).forEach((w) => {
        alertBox.appendChild(el('div', 'alert alert-warning py-1 px-2 mb-1 small', `⚠ ${typeof w === 'string' ? w : (w?.message || JSON.stringify(w))}`, doc));
      });
      wrap.appendChild(alertBox);
    }

    // Agent trace timeline
    const events = Array.isArray(parsed.agentTrace?.events) ? parsed.agentTrace.events : [];
    if (events.length > 0) {
      wrap.appendChild(el('div', 'small fw-semibold text-dark mt-2 mb-1', `Agent Execution Trace (${events.length} step${events.length === 1 ? '' : 's'})`, doc));
      const traceList = el('div', 'explorer-trace-list', null, doc);
      events.slice(0, 30).forEach((ev) => {
        const row = el('div', 'explorer-trace-row', null, doc);
        const turnLbl = ev.turn !== undefined ? `T${ev.turn}` : '•';
        const label = ev.tool || ev.event || ev.type || 'step';
        const detail = ev.summary || ev.text || ev.error || '';
        row.append(
          el('span', 'badge bg-light text-dark border flex-shrink-0', turnLbl, doc),
          el('span', 'fw-semibold small', label, doc),
          detail ? el('span', 'small text-muted text-truncate', detail, doc) : el('span', '', '', doc)
        );
        traceList.appendChild(row);
      });
      wrap.appendChild(traceList);
    }

    // User refinement instructions
    const instrs = Array.isArray(parsed.userInstructions) ? parsed.userInstructions : [];
    if (instrs.length > 0) {
      wrap.appendChild(el('div', 'small fw-semibold text-dark mt-2 mb-1', `User Refinement History (${instrs.length})`, doc));
      instrs.slice(0, 10).forEach((m) => {
        const text = typeof m === 'string' ? m : (m?.text || '');
        if (text) wrap.appendChild(el('div', 'explorer-sample-row small', `💬 ${text}`, doc));
      });
    }

    return wrap;
  }

  function buildProjectMemoryDashboard(parsed, doc) {
    const wrap = el('div', 'explorer-memory-dashboard', null, doc);
    const rules = Array.isArray(parsed.rules) ? parsed.rules : [];
    const head = el('div', 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-2', null, doc);
    head.appendChild(el('span', 'explorer-agent-title', `Project ARC Memory (${rules.length} rule${rules.length === 1 ? '' : 's'})`, doc));
    const editBtn = el('button', 'btn btn-outline-primary btn-xs', 'Edit in Prompt Editor', doc);
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => {
      if (typeof root?.Elab2ArcPromptEditor?.openPromptEditorMemoryTab === 'function') {
        root.Elab2ArcPromptEditor.openPromptEditorMemoryTab();
      } else if (typeof root?.openPromptEditorMemoryTab === 'function') {
        root.openPromptEditorMemoryTab();
      }
    });
    head.appendChild(editBtn);
    wrap.appendChild(head);

    if (rules.length === 0) {
      wrap.appendChild(el('div', 'small text-muted', 'No Project ARC memory rules stored yet.', doc));
      return wrap;
    }
    rules.forEach((r) => {
      const row = el('div', 'explorer-sample-row', null, doc);
      const top = el('div', 'd-flex flex-wrap align-items-center gap-1', null, doc);
      top.appendChild(el('span', 'badge bg-success-subtle text-success-emphasis border', 'Project (ARC)', doc));
      if (r.warningNote) {
        top.appendChild(el('span', 'badge bg-info-subtle text-info-emphasis border', String(r.warningNote), doc));
      }
      top.appendChild(el('span', 'small fw-medium text-dark', String(r.instruction || ''), doc));
      row.appendChild(top);
      if (r.entryTitle) {
        row.appendChild(el('div', 'small text-muted mt-1', `From: ${r.entryTitle}`, doc));
      }
      wrap.appendChild(row);
    });
    return wrap;
  }

  function buildJsonTreeNode(keyLabel, value, doc, depth = 0) {
    if (value === null || typeof value !== 'object') {
      const leaf = el('div', 'explorer-jtree-leaf', null, doc);
      if (keyLabel !== null) leaf.appendChild(el('span', 'explorer-jtree-key', `${keyLabel}: `, doc));
      const valCls = typeof value === 'string'
        ? 'val-str'
        : (typeof value === 'number' ? 'val-num' : (typeof value === 'boolean' ? 'val-bool' : 'val-null'));
      const displayVal = typeof value === 'string'
        ? `"${value.length > 140 ? `${value.slice(0, 140)}…` : value}"`
        : String(value);
      leaf.appendChild(el('span', `explorer-jtree-val ${valCls}`, displayVal, doc));
      return leaf;
    }

    const isArr = Array.isArray(value);
    const entries = isArr ? value.map((v, i) => [String(i), v]) : Object.entries(value);
    const det = el('details', 'explorer-jtree-branch', null, doc);
    if (depth < 2 && entries.length <= 12) det.open = true;

    const sum = el('summary', 'explorer-jtree-summary', null, doc);
    if (keyLabel !== null) sum.appendChild(el('span', 'explorer-jtree-key', `${keyLabel}: `, doc));
    sum.appendChild(el('span', 'text-muted', isArr ? `Array(${entries.length})` : `{${entries.length} keys}`, doc));
    det.appendChild(sum);

    const childrenBox = el('div', 'explorer-jtree-children', null, doc);
    if (depth >= 5) {
      childrenBox.appendChild(el('div', 'small text-muted', '… (nested object; inspect in Raw JSON)', doc));
    } else {
      entries.slice(0, 60).forEach(([k, v]) => {
        childrenBox.appendChild(buildJsonTreeNode(k, v, doc, depth + 1));
      });
      if (entries.length > 60) {
        childrenBox.appendChild(el('div', 'small text-muted', `… ${entries.length - 60} more items`, doc));
      }
    }
    det.appendChild(childrenBox);
    return det;
  }

  function buildSearchableJsonTreePane(parsed, doc) {
    const pane = el('div', 'explorer-jtree-pane', null, doc);
    const search = el('input', 'form-control form-control-sm mb-2', null, doc);
    search.type = 'search';
    search.placeholder = 'Search JSON keys or values…';
    const treeHost = el('div', 'explorer-jtree-host', null, doc);

    const renderTree = (needle) => {
      const q = String(needle || '').trim().toLowerCase();
      if (!q) {
        treeHost.replaceChildren(buildJsonTreeNode(null, parsed, doc, 0));
        return;
      }
      const matches = [];
      const walk = (node, pathStr, d = 0) => {
        if (matches.length >= 40 || d > 7) return;
        if (node === null || typeof node !== 'object') {
          if (pathStr.toLowerCase().includes(q) || String(node).toLowerCase().includes(q)) {
            matches.push({ path: pathStr, val: String(node) });
          }
          return;
        }
        for (const [k, v] of Object.entries(node)) {
          const nextPath = Array.isArray(node) ? `${pathStr}[${k}]` : (pathStr ? `${pathStr}.${k}` : k);
          if (k.toLowerCase().includes(q) && (v === null || typeof v !== 'object')) {
            matches.push({ path: nextPath, val: String(v) });
          } else {
            walk(v, nextPath, d + 1);
          }
        }
      };
      walk(parsed, '$', 0);
      if (matches.length === 0) {
        treeHost.replaceChildren(el('div', 'small text-muted', `No keys or values match "${needle}".`, doc));
        return;
      }
      treeHost.replaceChildren(...matches.map((m) => {
        const row = el('div', 'explorer-jtree-leaf', null, doc);
        row.append(
          el('span', 'explorer-jtree-key', `${m.path}: `, doc),
          el('span', 'explorer-jtree-val val-str', m.val.slice(0, 160), doc)
        );
        return row;
      }));
    };
    search.addEventListener('input', () => renderTree(search.value));
    renderTree('');
    pane.append(search, treeHost);
    return pane;
  }

  function buildProvenanceSummaryPane(kind, parsed, doc, callbacks) {
    const wrap = el('div', 'explorer-prov-dashboard', null, doc);
    const head = el('div', 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-2', null, doc);
    head.appendChild(el('span', 'explorer-agent-title', kind === 'dmp' ? '📋 Data Management Plan (DMP)' : '🔗 ARC Sync & Provenance Record', doc));
    const btns = el('div', 'd-flex gap-1 flex-wrap', null, doc);
    const syncBtn = el('button', 'btn btn-outline-warning btn-xs', '🔄 Check Changes', doc);
    syncBtn.type = 'button';
    syncBtn.addEventListener('click', () => callbacks.onCheckChanges?.());
    const fairBtn = el('button', 'btn btn-outline-success btn-xs', '📊 FAIR Audit', doc);
    fairBtn.type = 'button';
    fairBtn.addEventListener('click', () => callbacks.onFairAudit?.());
    btns.append(syncBtn, fairBtn);
    head.appendChild(btns);
    wrap.appendChild(head);

    const kv = el('div', 'explorer-kv-list mb-2', null, doc);
    const addKv = (k, v) => {
      if (v === undefined || v === null || String(v).trim() === '') return;
      kv.append(el('div', 'explorer-kv-key', k, doc), el('div', 'explorer-kv-val', String(v), doc));
    };
    if (kind === 'dmp') {
      addKv('Title', parsed.title || parsed.projectTitle || parsed.dmp?.title);
      addKv('Funder', parsed.funder || parsed.funding?.name || parsed.dmp?.project?.[0]?.funding?.[0]?.name);
      addKv('Modified', parsed.modified || parsed.updated_at || parsed.dmp?.modified);
    } else {
      addKv('Schema', parsed.schema);
      addKv('Source', parsed.source?.instance || parsed.source_eln || parsed.eln);
      addKv('Entry ID', parsed.source?.entryId || parsed.source_id || parsed.elab_id || parsed.elabId);
      addKv('Target Path', parsed.target);
      addKv('LLM Model', parsed.llmModel || parsed.model || parsed.llm_model);
      addKv('Converted At', parsed.convertedAt || parsed.converted_at || parsed.conversion_timestamp);
      if (parsed.mappings && typeof parsed.mappings === 'object') {
        addKv('Mapped Entries', `${Object.keys(parsed.mappings).length}`);
      }
    }
    wrap.append(kv, buildSearchableJsonTreePane(parsed, doc));
    return wrap;
  }

  function renderJsonPreview({
    filePath, content, container, isPrimary = true, onSourceSync = null,
    onOpenGraph = null, onFairAudit = null, onCheckChanges = null, onDiffVsHead = null
  }) {
    const doc = getDoc(container);
    revokeContainerBlobUrls(container);
    const fileName = String(filePath || 'data.json').split('/').pop();
    const callbacks = { onOpenGraph, onFairAudit, onCheckChanges, onDiffVsHead };

    let parsed = null;
    try {
      parsed = JSON.parse(content);
    } catch (_) {}

    const wrap = el('div', 'explorer-json-viewer', null, doc);
    const textarea = buildSourceTextarea(content, { doc, isPrimary, onChange: onSourceSync });

    const diffPanel = el('div', 'mb-2', null, doc);
    if (isPrimary) diffPanel.id = 'head-diff-panel';
    diffPanel.style.display = 'none';

    const buildRawToolbar = () => {
      const bar = el('div', 'd-flex align-items-center gap-1 mb-2 flex-wrap', null, doc);
      const diffBtn = el('button', 'btn btn-outline-secondary btn-xs', '🔍 Diff vs. HEAD', doc);
      diffBtn.type = 'button';
      diffBtn.addEventListener('click', () => {
        if (typeof onDiffVsHead === 'function') onDiffVsHead(diffPanel);
        else if (typeof root?.showFileDiffVsHead === 'function') root.showFileDiffVsHead();
      });
      const fmtBtn = el('button', 'btn btn-outline-secondary btn-xs', '✨ Format JSON', doc);
      fmtBtn.type = 'button';
      fmtBtn.addEventListener('click', () => {
        try {
          textarea.value = JSON.stringify(JSON.parse(textarea.value), null, 2);
          if (typeof onSourceSync === 'function') onSourceSync(textarea.value);
        } catch (_) {}
      });
      bar.append(diffBtn, fmtBtn);
      return bar;
    };

    if (!parsed || typeof parsed !== 'object') {
      wrap.append(buildRawToolbar(), diffPanel, textarea);
      container.replaceChildren(wrap);
      return { parsed: null, kind: 'invalid' };
    }

    const kind = classifyAgenticJson(fileName, parsed);
    const rawPane = el('div', 'explorer-json-raw-pane', null, doc);
    rawPane.append(buildRawToolbar(), diffPanel, textarea);

    const tabs = [];
    if (kind === 'isa_draft') {
      const samples = Array.isArray(parsed.samples) ? parsed.samples : [];
      const protocols = Array.isArray(parsed.protocols) ? parsed.protocols : [];
      const paramCount = protocols.reduce((acc, p) => acc + (Array.isArray(p?.parameters) ? p.parameters.length : 0), 0);
      const factorCount = protocols.reduce((acc, p) => acc + (Array.isArray(p?.factors) ? p.factors.length : 0), 0);
      const fileCount = protocols.reduce((acc, p) => acc + (Array.isArray(p?.dataFiles) ? p.dataFiles.filter((f) => String(f || '').trim()).length : 0), 0);
      const ontologies = collectOntologiesFromJson(parsed);

      const headerCard = el('div', 'explorer-agent-card mb-2', null, doc);
      const top = el('div', 'explorer-agent-card-header', null, doc);
      top.appendChild(el('div', 'explorer-agent-title', 'Agentic ISA Extraction', doc));
      const actions = el('div', 'd-flex gap-1 flex-wrap', null, doc);
      const graphBtn = el('button', 'btn btn-sm btn-primary', '🔮 Full Graph', doc);
      graphBtn.type = 'button';
      graphBtn.id = isPrimary ? 'explorerOpenProcessGraphBtn' : '';
      graphBtn.addEventListener('click', () => callbacks.onOpenGraph?.(parsed, fileName));
      const fairBtn = el('button', 'btn btn-sm btn-outline-success', '📊 FAIR Audit', doc);
      fairBtn.type = 'button';
      fairBtn.id = isPrimary ? 'explorerCardFairBtn' : '';
      fairBtn.addEventListener('click', () => callbacks.onFairAudit?.());
      actions.append(graphBtn, fairBtn);
      top.appendChild(actions);

      headerCard.append(top, createStatGrid([
        { value: samples.length, label: 'Samples' },
        { value: protocols.length, label: 'Protocols' },
        { value: paramCount, label: 'Parameters' },
        { value: factorCount, label: 'Factors' },
        { value: ontologies.length, label: 'Ontology IDs' },
        { value: fileCount, label: 'Data Files' }
      ], doc));
      wrap.appendChild(headerCard);

      const isaTableHost = el('div', 'explorer-json-isa-pane', null, doc);
      let isaRendered = false;
      const ensureIsaRendered = () => {
        if (isaRendered) return;
        isaRendered = true;
        if (root?.Elab2ArcAgentUI && typeof root.Elab2ArcAgentUI.renderDraftTables === 'function') {
          root.Elab2ArcAgentUI.renderDraftTables(isaTableHost, parsed, { activeSheetIndex: 0 });
        } else {
          isaTableHost.replaceChildren(el('div', 'small text-muted p-2', 'ISA table renderer not loaded.', doc));
        }
      };

      tabs.push(
        { id: 'workflow', label: 'Workflow', node: buildInteractiveWorkflowPane(parsed, doc, fileName) },
        { id: 'isa', label: 'ISA Tables', node: isaTableHost, onShow: ensureIsaRendered },
        { id: 'onto', label: `Samples & Ontologies (${ontologies.length})`, node: buildSamplesAndOntologiesPane(parsed, ontologies, doc) },
        { id: 'raw', label: 'Raw JSON', node: rawPane }
      );
    } else if (kind === 'conversion_metadata') {
      tabs.push(
        { id: 'telemetry', label: 'Telemetry & Trace', node: buildConversionMetadataDashboard(parsed, doc) },
        { id: 'tree', label: 'JSON Tree', node: buildSearchableJsonTreePane(parsed, doc) },
        { id: 'raw', label: 'Raw JSON', node: rawPane }
      );
    } else if (kind === 'project_memory') {
      tabs.push(
        { id: 'memory', label: 'Project Memory Rules', node: buildProjectMemoryDashboard(parsed, doc) },
        { id: 'raw', label: 'Raw JSON', node: rawPane }
      );
    } else if (kind === 'sync_record' || kind === 'dmp') {
      tabs.push(
        { id: 'overview', label: kind === 'dmp' ? 'DMP Overview' : 'Provenance', node: buildProvenanceSummaryPane(kind, parsed, doc, callbacks) },
        { id: 'raw', label: 'Raw JSON', node: rawPane }
      );
    } else {
      tabs.push(
        { id: 'tree', label: 'Visual Tree', node: buildSearchableJsonTreePane(parsed, doc) },
        { id: 'raw', label: 'Raw JSON', node: rawPane }
      );
    }

    // Tab strip
    const tabBar = el('div', 'explorer-json-tabs mb-2', null, doc);
    if (typeof tabBar.setAttribute === 'function') tabBar.setAttribute('role', 'tablist');
    const bodyHost = el('div', 'explorer-json-tab-body', null, doc);
    const tabButtons = [];

    const activateTab = (tabId) => {
      tabs.forEach((t, idx) => {
        const active = t.id === tabId;
        tabButtons[idx].classList.toggle('active', active);
        if (typeof tabButtons[idx].setAttribute === 'function') {
          tabButtons[idx].setAttribute('aria-selected', active ? 'true' : 'false');
        }
        t.node.classList.toggle('d-none', !active);
        if (active && typeof t.onShow === 'function') t.onShow();
      });
    };

    tabs.forEach((t) => {
      const btn = el('button', 'explorer-json-tab-btn', t.label, doc);
      btn.type = 'button';
      btn.dataset.jsonTab = t.id;
      if (typeof btn.setAttribute === 'function') btn.setAttribute('role', 'tab');
      btn.addEventListener('click', () => activateTab(t.id));
      tabButtons.push(btn);
      tabBar.appendChild(btn);
      bodyHost.appendChild(t.node);
    });

    activateTab(tabs[0].id);
    wrap.append(tabBar, bodyHost);
    container.replaceChildren(wrap);
    return { parsed, kind };
  }

  return {
    IMAGE_EXTENSIONS,
    HTML_EXTENSIONS,
    DOCX_EXTENSIONS,
    isImageExt: (ext) => IMAGE_EXTENSIONS.has(String(ext || '').toLowerCase()),
    isHtmlExt: (ext) => HTML_EXTENSIONS.has(String(ext || '').toLowerCase()),
    isDocxExt: (ext) => DOCX_EXTENSIONS.has(String(ext || '').toLowerCase()),
    revokeContainerBlobUrls,
    sanitizeHtml,
    renderMarkdownToSafeHtml,
    parseDocxBytesToHtml,
    collectOntologiesFromJson,
    classifyAgenticJson,
    renderImagePreview,
    renderHtmlPreview,
    renderMarkdownPreview,
    renderDocxPreview,
    renderJsonPreview
  };
});
