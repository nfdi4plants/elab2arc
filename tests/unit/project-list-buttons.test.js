// Phase D: the ARC-list buttons must not carry inline handlers.
//
// The project list is filled from the git host's API, so a project name and a
// repository URL are untrusted input. They used to be interpolated straight into
// an onclick="..." attribute, where a quote in the name broke out of the string.
// The rows now carry their data in data-* attributes and one delegated listener
// on the table container acts on them.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

// --- load the app the way the browser does -----------------------------------
const dom = new JSDOM(`<!DOCTYPE html><body>
  <span id="gitlabInfo"></span>
  <span id="arcInfo"></span>
  <input type="text" id="targetPath" />
  <table><tbody id="userProjectsTable"></tbody></table>
</body>`);

globalThis.window = globalThis; // the core reads window.FS, window.DOMPurify, ...
globalThis.self = globalThis;
globalThis.location = { origin: 'http://localhost:8080', href: 'http://localhost:8080/' };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
globalThis.document = dom.window.document;
globalThis.bootstrap = { Modal: class { constructor() {} show() {} hide() {} }, Tooltip: class {}, Toast: class { show() {} hide() {} } };
globalThis.TurndownService = class {
  constructor() {}
  turndown() { return ''; }
  keep() {}
  remove() {}
  addRule() {}
};
globalThis.FS = { fs: {} };

const realLog = console.log;
const realInfo = console.info;
const realWarn = console.warn;
console.log = () => {};
console.info = () => {};
console.warn = () => {};
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'http-proxy-service.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'datahub-projects-ui.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'conversion-pipeline.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'elab2arc-core20260504.js'), 'utf8'));
console.log = realLog;
console.info = realInfo;
console.warn = realWarn;

const projectListRowHtml = globalThis.projectListRowHtml;
const initProjectListButtons = globalThis.initProjectListButtons;
const executePreparedConversion = globalThis.executePreparedConversion;
assert.strictEqual(typeof projectListRowHtml, 'function', 'the core script exposes projectListRowHtml()');
assert.strictEqual(typeof initProjectListButtons, 'function', 'the core script exposes initProjectListButtons()');
assert.strictEqual(typeof executePreparedConversion, 'function', 'the core script exposes executePreparedConversion()');

// --- helpers -----------------------------------------------------------------
const table = dom.window.document.getElementById('userProjectsTable');

function renderRows(projects) {
  table.innerHTML = projects
    .map((project, index) => projectListRowHtml(project, index + 1))
    .join('');
  initProjectListButtons();
}

function click(el) {
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

const SYNCARC = {
  id: 1,
  name: 'syncarc',
  http_url_to_repo: 'https://host.test/syncarc.git',
  web_url: 'https://host.test/syncarc',
};
// A name with a single quote, a double quote and markup in it: it used to break
// out of the onclick="...'${project.name}'..." string.
const NASTY = {
  id: 2,
  name: `a'b"<i>c`,
  http_url_to_repo: 'https://host.test/a\'b".git',
  web_url: 'https://host.test/a\'b"',
};

// --- tests -------------------------------------------------------------------
const tests = [
  ['a row carries no inline handler', () => {
    const html = projectListRowHtml(SYNCARC, 1);
    assert.ok(!/onclick/i.test(html), `no inline handler (got ${html})`);
    assert.ok(html.includes('data-action="select-assay"'), 'the assay button has its action');
    assert.ok(html.includes('data-action="select-study"'), 'the study button has its action');
    assert.ok(html.includes('data-action="clone-arc"'), 'the clone button has its action');
    assert.ok(html.includes('data-name="syncarc"'), 'the ARC name is in a data attribute');
    assert.ok(html.includes('data-url="https://host.test/syncarc.git"'), 'the repo URL is in a data attribute');
  }],

  ['a name with a quote cannot break out of the attribute', () => {
    const html = projectListRowHtml(NASTY, 1);
    assert.ok(!html.includes(`<i>`), 'the markup of the name is escaped');
    assert.ok(html.includes('data-name="a&#39;b&quot;&lt;i&gt;c"'), `the name is escaped (got ${html})`);
    // ... and the DOM gives the name back unchanged
    renderRows([NASTY]);
    const button = table.querySelector('[data-action="select-assay"]');
    assert.strictEqual(button.dataset.name, `a'b"<i>c`, 'the name survives the round trip');
    assert.strictEqual(button.dataset.url, NASTY.http_url_to_repo, 'the URL survives the round trip');
  }],

  ['a name is never rendered as markup', () => {
    renderRows([NASTY]);
    const cell = table.querySelector('td');
    assert.strictEqual(cell.textContent, `a'b"<i>c`, 'the name is shown as text');
    assert.strictEqual(table.querySelectorAll('i').length, 0, 'the name brings no tag of its own');
  }],

  ['a javascript: web_url is not rendered as a link', () => {
    const html = projectListRowHtml({ ...SYNCARC, web_url: 'javascript:alert(1)' }, 1);
    assert.ok(!html.includes('javascript:'), `the javascript URL is dropped (got ${html})`);
    assert.ok(html.includes('syncarc'), 'the name is still shown');
  }],

  ['clicking Select assay fills the ARC fields', () => {
    renderRows([SYNCARC]);
    click(table.querySelector('[data-action="select-assay"]'));
    assert.strictEqual(dom.window.document.getElementById('targetPath').value, 'syncarc/assays');
    assert.strictEqual(dom.window.document.getElementById('gitlabInfo').textContent, 'https://host.test/syncarc.git');
    assert.strictEqual(dom.window.document.getElementById('arcInfo').textContent, 'syncarc');
  }],

  ['clicking Select study fills the ARC fields', () => {
    renderRows([SYNCARC]);
    click(table.querySelector('[data-action="select-study"]'));
    assert.strictEqual(dom.window.document.getElementById('targetPath').value, 'syncarc/studies');
    assert.strictEqual(dom.window.document.getElementById('gitlabInfo').textContent, 'https://host.test/syncarc.git');
    assert.strictEqual(dom.window.document.getElementById('arcInfo').textContent, 'syncarc/studies');
  }],

  ['clicking Select assay on a name with a quote keeps the name intact', () => {
    renderRows([NASTY]);
    click(table.querySelector('[data-action="select-assay"]'));
    assert.strictEqual(dom.window.document.getElementById('targetPath').value, `a'b"<i>c/assays`);
    assert.strictEqual(dom.window.document.getElementById('arcInfo').textContent, `a'b"<i>c`);
  }],

  ['clicking the clone button clones the ARC', () => {
    const calls = [];
    globalThis.cloneARCWithLoading = (url, name) => calls.push([url, name]);
    renderRows([SYNCARC]);
    click(table.querySelector('[data-action="clone-arc"]'));
    assert.deepStrictEqual(calls, [['https://host.test/syncarc.git', 'syncarc']]);
  }],

  ['the ARC URL is looked up in the list when the link has none', async () => {
    renderRows([SYNCARC, NASTY]);
    dom.window.document.getElementById('gitlabInfo').textContent = '';
    await executePreparedConversion({ targetPath: 'syncarc/assays' });
    assert.strictEqual(dom.window.document.getElementById('gitlabInfo').textContent, 'https://host.test/syncarc.git');
    assert.strictEqual(dom.window.document.getElementById('arcInfo').textContent, 'syncarc');
  }],

  ['an unknown ARC name leaves the URL alone', async () => {
    renderRows([SYNCARC]);
    dom.window.document.getElementById('gitlabInfo').textContent = '';
    await executePreparedConversion({ targetPath: 'nosucharc/assays' });
    assert.strictEqual(dom.window.document.getElementById('gitlabInfo').textContent, '');
  }],
];

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n     ${error.stack}`); }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
