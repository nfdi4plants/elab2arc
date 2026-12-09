// Phase C: the protocol body of an eLabFTW entry must be sanitised before it is
// rendered.
//
// The body is HTML written by a user in the notebook and it is shown in the status
// table and in the preview, both in the app's own origin, where the eLabFTW and
// DataHUB tokens live. The real core script is loaded here (with the same minimal
// window/document stub the browser gives it, see message-html.test.js) and the real
// DOMPurify (the version index.html pins, see the devDependency) does the
// sanitising, so the test exercises the shipped helper, not a copy of it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');
const createDOMPurify = require('dompurify');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

// --- load the app the way the browser does -----------------------------------
function fakeElement() {
  return {
    innerHTML: '', textContent: '', value: '', checked: false, style: {}, dataset: {},
    classList: { add() {}, remove() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, addEventListener() {}, removeEventListener() {},
    appendChild() {}, remove() {}, focus() {}, click() {},
    querySelector: () => null, querySelectorAll: () => [], insertAdjacentHTML(pos, html) { this.innerHTML += html; },
    parentElement: null,
  };
}

const elements = { detailedStatus: fakeElement(), pbarLabel: fakeElement(), filesChanged: fakeElement() };
elements.detailedStatus.parentElement = { scrollTop: 0, scrollHeight: 0 };

globalThis.window = globalThis; // the core reads window.FS, window.DOMPurify, ...
globalThis.self = globalThis;
globalThis.location = { origin: 'http://localhost:8080', href: 'http://localhost:8080/' };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
globalThis.document = {
  addEventListener() {}, removeEventListener() {},
  getElementById: (id) => elements[id] || null,
  querySelector: () => null, querySelectorAll: () => [],
  createElement: () => fakeElement(),
  body: { appendChild() {}, classList: { add() {} } },
  documentElement: { style: {} },
};
globalThis.bootstrap = { Modal: class { constructor() {} show() {} hide() {} }, Tooltip: class {}, Toast: class { show() {} hide() {} } };
globalThis.TurndownService = class { constructor() {} turndown() { return ''; } keep() {} remove() {} addRule() {} };
globalThis.FS = { fs: {} };

// The DOM DOMPurify sanitises in: the same one the browser builds the page in.
const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.DOMPurify = createDOMPurify(dom.window);

const realLog = console.log, realInfo = console.info, realWarn = console.warn, realError = console.error;
console.log = () => {}; console.info = () => {}; console.warn = () => {}; console.error = () => {};
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'http-proxy-service.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'elab2arc-core20260504.js'), 'utf8'));
console.log = realLog; console.info = realInfo; console.warn = realWarn; console.error = realError;

const sanitizeProtocolHtml = globalThis.sanitizeProtocolHtml;
assert.strictEqual(typeof sanitizeProtocolHtml, 'function', 'the core script exposes sanitizeProtocolHtml()');

// --- helpers -----------------------------------------------------------------
// The rendered body must not contain anything that could run: no script element,
// no event handler attribute, no javascript: URL.
function assertInert(html, what) {
  assert.ok(!/<script/i.test(html), `${what}: no script element (got ${JSON.stringify(html)})`);
  assert.ok(!/\son[a-z]+\s*=/i.test(html), `${what}: no event handler attribute (got ${JSON.stringify(html)})`);
  assert.ok(!/javascript:/i.test(html), `${what}: no javascript: URL (got ${JSON.stringify(html)})`);
}

// --- tests -------------------------------------------------------------------
const tests = [
  ['a script in the body is removed', () => {
    const out = sanitizeProtocolHtml('<p>ok</p><script>window.__xss=1</script>');
    assert.ok(out.includes('<p>ok</p>'), 'the harmless part stays');
    assertInert(out, 'script payload');
  }],

  ['an image with an event handler comes out inert', () => {
    const out = sanitizeProtocolHtml('<img src=x onerror="window.__xss=2">');
    assertInert(out, 'img payload');
    assert.ok(out.includes('<img'), 'the image is kept, without its handler');
  }],

  ['a javascript: link is dropped', () => {
    const out = sanitizeProtocolHtml('<a href="javascript:window.__xss=3">x</a>');
    assertInert(out, 'javascript link');
  }],

  ['an ordinary table is kept', () => {
    const out = sanitizeProtocolHtml('<table><tr><td>cell</td></tr></table>');
    assert.ok(out.includes('<table'), `the table is kept (got ${JSON.stringify(out)})`);
    assert.ok(out.includes('<td>cell</td>'), `the cell is kept (got ${JSON.stringify(out)})`);
  }],

  ['an image link of the notebook is kept', () => {
    const out = sanitizeProtocolHtml('<img src="https://elab.example.test/data/download.php?x=1">');
    assert.ok(out.includes('src="https://elab.example.test/data/download.php?x=1"'), `the src is kept (got ${JSON.stringify(out)})`);
  }],

  ['the object URL of an uploaded attachment is kept', () => {
    // the preview replaces the name of an attachment with URL.createObjectURL()
    const out = sanitizeProtocolHtml('<img src="blob:http://127.0.0.1:8775/1234-5678">');
    assert.ok(out.includes('src="blob:http://127.0.0.1:8775/1234-5678"'), `the blob: src is kept (got ${JSON.stringify(out)})`);
  }],

  ['a link that opens in a new tab keeps that, and gets a safe rel', () => {
    const out = sanitizeProtocolHtml('<a href="https://elab.example.test/experiments.php?mode=view&id=1" target="_blank">e</a>');
    assert.ok(out.includes('target="_blank"'), `the target is kept (got ${JSON.stringify(out)})`);
    assert.ok(out.includes('rel="noopener noreferrer"'), `the rel is added (got ${JSON.stringify(out)})`);
  }],

  ['without DOMPurify the body is shown as text', () => {
    const purifier = globalThis.DOMPurify;
    delete globalThis.DOMPurify;
    try {
      const out = sanitizeProtocolHtml('<img src=x onerror="window.__xss=2">');
      assert.ok(!out.includes('<img'), 'no markup is rendered');
      assert.ok(out.includes('&lt;img'), 'the body is shown as escaped text');
    } finally {
      globalThis.DOMPurify = purifier;
    }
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
