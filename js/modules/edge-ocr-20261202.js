// =============================================================================
// EDGE PDF & IMAGE OCR MODULE — 100% client-side (browser edge, zero backend)
// =============================================================================
// Extracts text from attached or uploaded PDFs (embedded text layer via pdf.js,
// falling back to canvas + Tesseract.js OCR for scanned PDFs) and images /
// screenshots / handwritten notes (via Tesseract.js OCR).
//
// Lazy-loads CDN libraries only when PDF/image extraction is actually invoked,
// enforces strict page/file/char/timeout guardrails, and fails gracefully so
// ARC conversion is never blocked when offline or when OCR yields no text.
//
// Exposed as window.Elab2ArcEdgeOCR (browser) and module.exports (Node).

(function (root) {
  'use strict';

  const PDF_EXTS = ['.pdf'];
  const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff'];
  const DEFAULT_MAX_PAGES = 4;
  const DEFAULT_MAX_FILES = 4;
  const DEFAULT_MAX_CHARS_PER_FILE = 4000;
  const DEFAULT_TIMEOUT_MS = 20000;
  const MIN_EMBEDDED_PDF_CHARS_PER_PAGE = 30;

  let _tesseractPromise = null;
  let _pdfjsPromise = null;

  function extOf(name) {
    const clean = String(name || '').split('?')[0].toLowerCase();
    const dot = clean.lastIndexOf('.');
    return dot >= 0 ? clean.slice(dot) : '';
  }

  function isPdfFilename(name) {
    return PDF_EXTS.includes(extOf(name));
  }

  function isImageFilename(name) {
    return IMAGE_EXTS.includes(extOf(name));
  }

  function isOcrCandidate(name) {
    return isPdfFilename(name) || isImageFilename(name);
  }

  function cleanExtractedText(raw, maxChars = DEFAULT_MAX_CHARS_PER_FILE) {
    const normalized = String(raw || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!normalized) return '';
    return normalized.length > maxChars
      ? normalized.slice(0, maxChars).trimEnd() + '\n... [truncated]'
      : normalized;
  }

  function withTimeout(promise, ms, label) {
    const bgGuard = root && root.Elab2ArcBackgroundGuard;
    const scheduleTimer = bgGuard && typeof bgGuard.setTimeout === 'function'
      ? bgGuard.setTimeout
      : setTimeout;
    const cancelTimer = bgGuard && typeof bgGuard.clearTimeout === 'function'
      ? bgGuard.clearTimeout
      : clearTimeout;
    let timer = null;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = scheduleTimer(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      })
    ]).finally(() => {
      if (timer !== null) cancelTimer(timer);
    });
  }

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      if (typeof document === 'undefined') return reject(new Error('No DOM available'));
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Failed to load ${url}`));
      document.head.appendChild(s);
    });
  }

  async function ensureTesseract(opts = {}) {
    if (opts.tesseractImpl) return opts.tesseractImpl;
    if (root && root.Tesseract && typeof root.Tesseract.recognize === 'function') return root.Tesseract;
    if (!_tesseractPromise) {
      _tesseractPromise = loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js')
        .then(() => {
          if (root && root.Tesseract && typeof root.Tesseract.recognize === 'function') return root.Tesseract;
          throw new Error('Tesseract.js loaded without recognize()');
        })
        .catch(err => {
          _tesseractPromise = null;
          throw err;
        });
    }
    return _tesseractPromise;
  }

  async function ensurePdfJs(opts = {}) {
    if (opts.pdfjsImpl) return opts.pdfjsImpl;
    if (root && root.pdfjsLib && typeof root.pdfjsLib.getDocument === 'function') return root.pdfjsLib;
    if (!_pdfjsPromise) {
      _pdfjsPromise = loadScript('https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js')
        .then(() => {
          const lib = root && (root.pdfjsLib || root['pdfjs-dist/build/pdf']);
          if (!lib || typeof lib.getDocument !== 'function') throw new Error('pdf.js loaded without getDocument()');
          if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) {
            lib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
          }
          return lib;
        })
        .catch(err => {
          _pdfjsPromise = null;
          throw err;
        });
    }
    return _pdfjsPromise;
  }

  /**
   * Extract text from an image (Uint8Array / ArrayBuffer / Blob / Canvas) using
   * an injectable ocrImpl or lazy-loaded Tesseract.js in the browser.
   */
  async function extractTextFromImage(source, opts = {}) {
    const maxChars = opts.maxCharsPerFile || DEFAULT_MAX_CHARS_PER_FILE;
    const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
    const lang = opts.lang || 'eng';

    if (typeof opts.ocrImpl === 'function') {
      const raw = await withTimeout(Promise.resolve(opts.ocrImpl(source, opts)), timeoutMs, 'Edge OCR');
      return { text: cleanExtractedText(raw, maxChars), method: 'image-ocr' };
    }

    const Tesseract = await ensureTesseract(opts);
    let input = source;
    if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
      if (typeof Blob !== 'undefined') input = new Blob([source]);
    }
    const res = await withTimeout(Tesseract.recognize(input, lang), timeoutMs, 'Tesseract OCR');
    const rawText = res && res.data ? res.data.text : (typeof res === 'string' ? res : '');
    return { text: cleanExtractedText(rawText, maxChars), method: 'image-ocr' };
  }

  /**
   * Extract text from a PDF (Uint8Array / ArrayBuffer):
   * 1. Reads embedded text layer per page via pdf.js (fast, accurate).
   * 2. For scanned/handwritten pages with < MIN_EMBEDDED_PDF_CHARS_PER_PAGE chars,
   *    renders to canvas and runs Tesseract.js OCR (when canvas/OCR is available).
   */
  async function extractTextFromPdf(bytes, opts = {}) {
    const maxPages = opts.maxPages || DEFAULT_MAX_PAGES;
    const maxChars = opts.maxCharsPerFile || DEFAULT_MAX_CHARS_PER_FILE;
    const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;

    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const pdfjs = await ensurePdfJs(opts);
    const loadingTask = pdfjs.getDocument({ data: u8 });
    const pdf = await withTimeout(loadingTask.promise, timeoutMs, 'PDF load');
    const numPages = Math.min(pdf.numPages || 0, maxPages);
    const pageTexts = [];
    let usedOcr = false;

    for (let p = 1; p <= numPages; p++) {
      const page = await pdf.getPage(p);
      let text = '';
      try {
        const tc = await page.getTextContent();
        text = (tc && Array.isArray(tc.items))
          ? tc.items.map(it => (it && typeof it.str === 'string' ? it.str : '')).join(' ').trim()
          : '';
      } catch (_) { text = ''; }

      if (text.length < MIN_EMBEDDED_PDF_CHARS_PER_PAGE && opts.enableScannedPageOcr !== false) {
        // Scanned / handwritten page fallback via canvas + OCR
        try {
          if (typeof document !== 'undefined' && typeof page.render === 'function' && typeof page.getViewport === 'function') {
            const viewport = page.getViewport({ scale: 1.5 });
            const canvas = document.createElement('canvas');
            canvas.width = Math.min(viewport.width, 2000);
            canvas.height = Math.min(viewport.height, 2600);
            const ctx2d = canvas.getContext('2d');
            if (ctx2d) {
              await page.render({ canvasContext: ctx2d, viewport }).promise;
              const ocrRes = await extractTextFromImage(canvas, { ...opts, maxCharsPerFile: maxChars });
              if (ocrRes.text && ocrRes.text.length > text.length) {
                text = ocrRes.text;
                usedOcr = true;
              }
            }
          } else if (typeof opts.ocrImpl === 'function') {
            const ocrRes = await extractTextFromImage(u8, { ...opts, pageNumber: p, maxCharsPerFile: maxChars });
            if (ocrRes.text && ocrRes.text.length > text.length) {
              text = ocrRes.text;
              usedOcr = true;
            }
          }
        } catch (ocrErr) {
          console.warn(`[EdgeOCR] Page ${p} OCR fallback skipped:`, ocrErr.message || ocrErr);
        }
      }

      if (text) pageTexts.push(numPages > 1 ? `[Page ${p}]\n${text}` : text);
    }

    return {
      text: cleanExtractedText(pageTexts.join('\n\n'), maxChars),
      method: usedOcr ? 'pdf-ocr' : 'pdf-text',
      pagesProcessed: numPages
    };
  }

  /**
   * Extract combined Markdown context from an array of attachment descriptors:
   * each item may provide `{ name, path, bytes }` or `{ name, path, getData: () => Promise<Uint8Array> }`.
   */
  async function extractContextFromAttachments(attachments, opts = {}) {
    const maxFiles = opts.maxFiles || DEFAULT_MAX_FILES;
    const candidates = (Array.isArray(attachments) ? attachments : [])
      .filter(a => a && isOcrCandidate(a.name || a.path))
      .slice(0, maxFiles);

    const items = [];
    for (const att of candidates) {
      const name = String(att.name || att.path || 'attachment');
      try {
        const rawBytes = att.bytes
          ? att.bytes
          : (typeof att.getData === 'function' ? await att.getData() : null);
        if (!rawBytes || (rawBytes.byteLength !== undefined && rawBytes.byteLength === 0)) continue;

        const res = isPdfFilename(name)
          ? await extractTextFromPdf(rawBytes, opts)
          : await extractTextFromImage(rawBytes, opts);
        if (res && res.text && res.text.trim().length >= 8) {
          items.push({
            name,
            kind: isPdfFilename(name) ? 'pdf' : 'image',
            method: res.method,
            chars: res.text.length,
            text: res.text
          });
        }
      } catch (err) {
        console.warn(`[EdgeOCR] Skipped "${name}":`, err && err.message ? err.message : err);
      }
    }

    if (items.length === 0) return { text: '', items: [] };

    const blocks = items.map(it => `### ${it.name} (${it.method})\n${it.text}`);
    return {
      text: `## Extracted Attachment Context (Edge PDF / OCR)\n\n${blocks.join('\n\n')}`,
      items
    };
  }

  const api = {
    PDF_EXTS,
    IMAGE_EXTS,
    isPdfFilename,
    isImageFilename,
    isOcrCandidate,
    cleanExtractedText,
    extractTextFromPdf,
    extractTextFromImage,
    extractContextFromAttachments
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcEdgeOCR = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
