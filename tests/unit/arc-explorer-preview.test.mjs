import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const createDOMPurify = require('dompurify');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PREVIEW_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'arc-explorer-preview.js'), 'utf8');
const AGENT_UI_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'agent-ui.js'), 'utf8');
const JSZip = require(path.join(ROOT, 'js', 'node_modules', 'jszip'));

function createPreviewEnv() {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
    runScripts: 'outside-only',
    url: 'http://127.0.0.1:8785/'
  });
  const w = dom.window;
  w.DOMPurify = createDOMPurify(w);
  w.JSZip = JSZip;
  let blobSeq = 0;
  w.URL.createObjectURL = () => `blob:mock-preview-${++blobSeq}`;
  w.URL.revokeObjectURL = () => {};
  w.eval(AGENT_UI_SRC);
  w.eval(PREVIEW_SRC);
  return { w, doc: w.document, host: w.document.getElementById('host'), mod: w.Elab2ArcExplorerPreview };
}

describe('Elab2ArcExplorerPreview: Images, HTML, Markdown/DOCX HTML tables & Agentic JSON visualizations', () => {
  it('renders Markdown containing BOTH raw HTML <table> and pipe tables with XSS sanitization and relative memfs images', () => {
    const { doc, host, mod } = createPreviewEnv();
    const fakeFs = {
      existsSync: (p) => p.endsWith('workflow.png'),
      readFileSync: () => new Uint8Array([137, 80, 78, 71])
    };
    const md = [
      '# Salt Stress Protocol',
      '',
      '<table><thead><tr><th>Sample</th><th>NaCl</th></tr></thead><tbody><tr><td>Col-0<script>alert(1)</script></td><td onclick="evil()">150 mM</td></tr></tbody></table>',
      '',
      '| Step | Temp | Duration |',
      '| :--- | :---: | ---: |',
      '| Growth | 22 °C | 14 d |',
      '| Harvest | 4 °C | 30 min |',
      '',
      '![Workflow](workflow.png)'
    ].join('\n');

    mod.renderMarkdownPreview({
      filePath: 'myarc/assays/Salt/protocols/protocol.elab2arc.md',
      content: md,
      container: host,
      fsImpl: fakeFs
    });

    const tables = host.querySelectorAll('table.explorer-doc-table');
    assert.equal(tables.length, 2, 'must render both the raw HTML table and the Markdown pipe table');
    assert.equal(host.querySelectorAll('script').length, 0, 'must strip script tags inside HTML tables');
    assert.equal(host.innerHTML.includes('onclick'), false, 'must strip inline event handlers');
    assert.match(tables[0].textContent, /Col-0/);
    assert.match(tables[0].textContent, /150 mM/);
    assert.match(tables[1].textContent, /Growth.*22 °C.*14 d/);

    const img = host.querySelector('img.explorer-doc-inline-img');
    assert.ok(img, 'relative memfs image must resolve');
    assert.match(img.src, /^blob:mock-preview-/);

    // Source toggle reveals #text-editor
    const sourceBtn = Array.from(host.querySelectorAll('button')).find((b) => /Source/.test(b.textContent));
    sourceBtn.click();
    const editor = doc.getElementById('text-editor');
    assert.ok(editor && !editor.classList.contains('d-none'));
  });

  it('parses real .docx zip archives with headings, formatting, lists, and multi-column Word tables', async () => {
    const { host, mod } = createPreviewEnv();
    const zip = new JSZip();
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Enzyme Assay SOP</w:t></w:r></w:p>
          <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Buffer:</w:t></w:r><w:r><w:t> 50 mM Tris pH 7.5</w:t></w:r></w:p>
          <w:tbl>
            <w:tr>
              <w:trPr><w:tblHeader/></w:trPr>
              <w:tc><w:p><w:r><w:t>Reagent</w:t></w:r></w:p></w:tc>
              <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Concentration &amp; Notes</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Tris-HCl</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>50 mM</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>pH 7.5</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>`;
    zip.file('word/document.xml', documentXml);
    const bytes = await zip.generateAsync({ type: 'uint8array' });

    await mod.renderDocxPreview({
      filePath: 'myarc/assays/Enzyme/protocols/SOP.docx',
      bytes,
      container: host
    });

    assert.match(host.textContent, /Enzyme Assay SOP/);
    assert.match(host.textContent, /1 table/);
    const tbl = host.querySelector('table.explorer-doc-table');
    assert.ok(tbl, 'DOCX Word table must render');
    assert.equal(tbl.querySelector('th[colspan="2"]').textContent.trim(), 'Concentration & Notes');
    assert.match(tbl.textContent, /Tris-HCl.*50 mM.*pH 7\.5/);
  });

  it('renders HTML previews in strictly sandboxed iframes (never allow-same-origin) with Rendered/Source toggle', () => {
    const { host, mod } = createPreviewEnv();

    // Generic HTML defaults to strict sandbox=""
    mod.renderHtmlPreview({
      filePath: 'myarc/assays/A1/protocols/report.html',
      content: '<h1>Report</h1><script>localStorage.clear()</script><table><tr><td>OK</td></tr></table>',
      container: host
    });
    const iframe = host.querySelector('iframe.explorer-html-iframe');
    assert.ok(iframe);
    assert.equal(iframe.getAttribute('sandbox'), '', 'untrusted HTML must have strict empty sandbox');
    assert.equal(iframe.srcdoc.includes('<script>'), false, 'strict mode sanitizes scripts before srcdoc');

    // .graph.html gets allow-scripts ONLY (never allow-same-origin!)
    mod.renderHtmlPreview({
      filePath: 'myarc/assays/A1/protocols/exp.graph.html',
      content: '<html><body><div id="graph"></div><script>/* vis */</script></body></html>',
      container: host
    });
    const graphFrame = host.querySelector('iframe.explorer-html-iframe');
    assert.equal(graphFrame.getAttribute('sandbox'), 'allow-scripts');
    assert.equal(graphFrame.getAttribute('sandbox').includes('allow-same-origin'), false);
  });

  it('renders interactive Image Viewer with zoom, Fit/100%, rotate, backdrop cycle, and SVG->PNG export button', () => {
    const { host, mod } = createPreviewEnv();
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"></svg>');
    mod.renderImagePreview({
      filePath: 'myarc/assays/A1/protocols/diagram.svg',
      bytes: svgBytes,
      container: host
    });

    const zoomLabel = host.querySelector('.explorer-zoom-label');
    assert.equal(zoomLabel.textContent, 'Fit');
    const btns = Array.from(host.querySelectorAll('button'));
    const zoomIn = btns.find((b) => b.textContent === '+');
    const rotate = btns.find((b) => /90°/.test(b.textContent));
    const bgBtn = btns.find((b) => /Checker/.test(b.textContent));
    const exportPngBtn = btns.find((b) => /Export PNG/.test(b.textContent));
    assert.ok(exportPngBtn, 'SVG preview must include Export PNG action');

    zoomIn.click();
    assert.equal(zoomLabel.textContent, '125%');
    rotate.click();
    assert.match(host.querySelector('#preview-image').style.transform, /rotate\(90deg\)/);
    bgBtn.click();
    assert.equal(host.querySelector('.explorer-image-stage').classList.contains('bg-light-stage'), true);
  });

  it('renders rich Agentic JSON visualizations for ISA draft, Conversion Metadata, Project Memory, and Generic JSON Tree', () => {
    const { doc, host, mod } = createPreviewEnv();

    // 1. ISA Draft JSON
    const draft = {
      samples: [
        { name: 'Col0_Ctrl', characteristics: [{ category: 'Organism', value: 'Arabidopsis thaliana', termAccession: 'NCBITaxon:3702' }] },
        { name: 'Col0_Salt', characteristics: [{ category: 'Organism', value: 'Arabidopsis thaliana', termAccession: 'NCBITaxon:3702' }] }
      ],
      protocols: [
        {
          name: 'Salt Treatment',
          inputs: ['Col0_Ctrl', 'Col0_Salt'],
          outputs: ['Ctrl_Leaf', 'Salt_Leaf'],
          parameters: [{ name: 'Temperature', value: '22', unit: '°C', termAccession: 'PATO:0000146' }],
          factors: [{ name: 'NaCl', value: ['0', '150'], unit: 'mM', termAccession: 'CHEBI:26710' }],
          dataFiles: ['ctrl.csv', 'salt.csv']
        }
      ]
    };
    const r1 = mod.renderJsonPreview({
      filePath: 'myarc/assays/Salt/protocols/exp.elab2arc.json',
      content: JSON.stringify(draft, null, 2),
      container: host
    });
    assert.equal(r1.kind, 'isa_draft');
    assert.ok(host.querySelector('.explorer-flow-step-card'), 'Workflow tab must render clickable step card');
    host.querySelector('.explorer-flow-step-card').click();
    assert.equal(host.querySelector('.explorer-step-detail').classList.contains('d-none'), false, 'clicking step card opens details');
    assert.match(host.querySelector('.explorer-step-detail').textContent, /CHEBI:26710/);

    // Switch to ISA Tables tab -> renders live multi-sheet ISA table preview!
    host.querySelector('.explorer-json-tab-btn[data-json-tab="isa"]').click();
    assert.ok(host.querySelector('.explorer-json-isa-pane table.excel-table'), 'ISA Tables tab must render live ISA table');

    // Switch to Samples & Ontologies tab
    host.querySelector('.explorer-json-tab-btn[data-json-tab="onto"]').click();
    assert.match(host.querySelector('.explorer-json-onto-pane').textContent, /NCBITaxon:3702/);
    assert.match(host.querySelector('.explorer-json-onto-pane').textContent, /CHEBI:26710/);

    // Raw JSON tab keeps #text-editor intact
    host.querySelector('.explorer-json-tab-btn[data-json-tab="raw"]').click();
    assert.ok(doc.getElementById('text-editor'));

    // 2. Conversion Metadata JSON (latest.json)
    const meta = {
      schema: 'elab2arc-metadata/1',
      conversionId: 'conv-123',
      timestamp: { duration: 4200 },
      llm: { enabled: true, modelUsed: 'MiniMax-M3.1-Flash', mode: 'hybrid_fast', tokens: { prompt: 3000, completion: 1200, total: 4200 } },
      results: { status: 'refined', samplesExtracted: 2, protocolsExtracted: 1, warnings: ['MISSING_UNIT: Check step 2'], errors: [] },
      agentTrace: { events: [{ turn: 1, tool: 'isa_validate_draft', summary: 'Validated 2 samples' }] },
      userInstructions: [{ text: 'Keep NaCl as Factor' }]
    };
    const r2 = mod.renderJsonPreview({
      filePath: 'myarc/assays/Salt/elab2arc-metadata/latest.json',
      content: JSON.stringify(meta, null, 2),
      container: host
    });
    assert.equal(r2.kind, 'conversion_metadata');
    assert.match(host.textContent, /MiniMax-M3\.1-Flash/);
    assert.match(host.textContent, /4,200|4200/);
    assert.match(host.textContent, /MISSING_UNIT/);
    assert.match(host.textContent, /isa_validate_draft/);
    assert.match(host.textContent, /Keep NaCl as Factor/);

    // 3. Project Memory JSON
    const mem = {
      schema: 'elab2arc-project-memory/1',
      rules: [{ id: 'pm_1', instruction: 'Always keep CCCP as a Factor', warningNote: 'Reduced warnings 3→0 (-3)', entryTitle: 'Exp 70' }]
    };
    const r3 = mod.renderJsonPreview({
      filePath: 'myarc/elab2arc-metadata/project-memory.json',
      content: JSON.stringify(mem, null, 2),
      container: host
    });
    assert.equal(r3.kind, 'project_memory');
    assert.match(host.textContent, /Always keep CCCP as a Factor/);
    assert.match(host.textContent, /Reduced warnings 3→0/);

    // 4. Generic JSON searchable tree
    const r4 = mod.renderJsonPreview({
      filePath: 'myarc/custom.json',
      content: JSON.stringify({ experiment: { instrument: 'Orbitrap Exploris 480', repeats: 3 } }),
      container: host
    });
    assert.equal(r4.kind, 'generic');
    const search = host.querySelector('.explorer-jtree-pane input[type="search"]');
    search.value = 'Orbitrap';
    search.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
    assert.match(host.querySelector('.explorer-jtree-host').textContent, /Orbitrap Exploris 480/);
  });
});
