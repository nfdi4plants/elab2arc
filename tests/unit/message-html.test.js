// Phase B: notifications and status messages must not render untrusted HTML.
//
// The real core script is loaded here (with a minimal window/document stub, the way
// the browser loads it) so the test exercises the shipped helpers, not a copy of
// them: showToast()/updateInfo() escape centrally, so a title, an error message or
// a link that comes from eLabFTW or from a git host can no longer inject markup.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

// --- load the app the way the browser does -----------------------------------
function fakeElement() {
  return {
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    remove() {},
    focus() {},
    click() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    insertAdjacentHTML(position, html) { this.innerHTML += html; },
    parentElement: null,
  };
}

const elements = {
  toastContainer: fakeElement(),
  detailedStatus: fakeElement(),
  pbarLabel: fakeElement(),
  pbarModal: fakeElement(),
};
elements.detailedStatus.parentElement = { scrollTop: 0, scrollHeight: 0 };

globalThis.window = globalThis; // the core reads window.FS, window.GitLFSService, ...
globalThis.self = globalThis;
globalThis.location = { origin: 'http://localhost:8080', href: 'http://localhost:8080/' };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
globalThis.document = {
  addEventListener() {},
  removeEventListener() {},
  getElementById: (id) => {
    if (elements[id]) return elements[id];
    // the toast element is created with a generated id
    if (String(id).startsWith('toast-')) {
      elements[id] = fakeElement();
      return elements[id];
    }
    return null;
  },
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => fakeElement(),
  body: { appendChild() {}, classList: { add() {} } },
  documentElement: { style: {} },
};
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
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'elab2arc-core20260504.js'), 'utf8'));
console.log = realLog;
console.info = realInfo;
console.warn = realWarn;

const formatMessageHtml = globalThis.formatMessageHtml;
const formatStatusLinks = globalThis.formatStatusLinks;
const showToast = globalThis.showToast;
const updateInfo = globalThis.updateInfo;
assert.strictEqual(typeof formatMessageHtml, 'function', 'the core script exposes formatMessageHtml()');
assert.strictEqual(typeof formatStatusLinks, 'function', 'the core script exposes formatStatusLinks()');
assert.strictEqual(typeof showToast, 'function', 'the core script exposes showToast()');
assert.strictEqual(typeof updateInfo, 'function', 'the core script exposes updateInfo()');

// --- helpers -----------------------------------------------------------------

// Everything that is left after removing the tags the app is allowed to use must
// be text: no tag can survive, so no attribute and no event handler can survive.
function assertInert(html, what) {
  const allowed = /<\/?(?:br|b|strong|em|code|i)>/gi;
  const withoutAllowed = html.replace(allowed, '');
  assert.ok(!withoutAllowed.includes('<'), `${what}: no tag survives (got ${JSON.stringify(html)})`);
  assert.ok(!withoutAllowed.includes('>'), `${what}: no tag survives (got ${JSON.stringify(html)})`);
}

// --- tests -------------------------------------------------------------------
const tests = [
  ['an image with an event handler comes out inert', () => {
    const payload = '<img src=x onerror="window.__xss=1">';
    const out = formatMessageHtml(payload);
    assertInert(out, 'img payload');
    assert.ok(out.includes('&lt;img'), 'the tag is escaped, not dropped');
    assert.ok(out.includes('&quot;'), 'the quotes are escaped too');
  }],

  ['the formatting tags the app uses itself stay', () => {
    assert.strictEqual(formatMessageHtml('a<br>b'), 'a<br>b');
    assert.strictEqual(formatMessageHtml('<b>x</b>'), '<b>x</b>');
    assert.strictEqual(formatMessageHtml('<strong>x</strong>'), '<strong>x</strong>');
    assert.strictEqual(formatMessageHtml('<em>x</em>'), '<em>x</em>');
    assert.strictEqual(formatMessageHtml('<code>x</code>'), '<code>x</code>');
    assert.strictEqual(formatMessageHtml('<i>x</i>'), '<i>x</i>');
  }],

  ['a tag with an attribute is escaped', () => {
    const out = formatMessageHtml('<b onclick=x>click</b>');
    assertInert(out, 'attribute payload');
    assert.ok(out.includes('&lt;b onclick=x&gt;'), 'the whole tag is escaped');
    assert.ok(!out.includes('<b '), 'no tag with an attribute is restored');
  }],

  ['uppercase and self-closing tags are handled consistently', () => {
    const upper = formatMessageHtml('<BR>');
    assertInert(upper, 'uppercase br');
    assert.ok(upper.includes('<br>'), 'an uppercase br is restored as a br');

    const selfClosing = formatMessageHtml('<BR/>');
    assertInert(selfClosing, 'self-closing br');
    assert.ok(!selfClosing.includes('<br'), 'a self-closing tag is not restored as markup');
  }],

  ['a javascript: link is dropped', () => {
    assert.strictEqual(formatStatusLinks([{ label: 'x', url: 'javascript:alert(1)' }]), '');
    assert.strictEqual(formatStatusLinks([{ label: 'x', url: 'data:text/html,<script>alert(1)</script>' }]), '');
    assert.strictEqual(formatStatusLinks([{ label: 'x', url: 'not a url' }]), '');
    assert.strictEqual(formatStatusLinks([{ label: 'x', url: '' }]), '');
  }],

  ['an http(s) link is rendered with an escaped label', () => {
    const html = formatStatusLinks([{ label: '<b>ARC</b>', url: 'https://arc.example.test/a"b' }]);
    assert.ok(html.includes('href="https://arc.example.test/a%22b"'), `the url is escaped (got ${html})`);
    assert.ok(html.includes('rel="noopener noreferrer"'), 'the link opens safely');
    assert.ok(html.includes('&lt;b&gt;ARC&lt;/b&gt;'), 'the label is escaped');
    assert.ok(!html.includes('<b>'), 'the label brings no tag of its own');
  }],

  ['showToast escapes the message it is given', () => {
    elements.toastContainer.innerHTML = '';
    showToast('<img src=x onerror="window.__xss=1">', 'warning');
    const html = elements.toastContainer.innerHTML;
    assert.ok(html.includes('&lt;img'), 'the message is escaped in the toast');
    assert.ok(!html.includes('<img'), 'the message brings no tag of its own');
  }],

  ['showToast keeps the formatting tags of a message', () => {
    elements.toastContainer.innerHTML = '';
    showToast('first line<br>second <b>line</b>', 'info');
    const html = elements.toastContainer.innerHTML;
    assert.ok(html.includes('<br>'), 'the line break stays');
    assert.ok(html.includes('<b>line</b>'), 'the bold text stays');
  }],

  ['updateInfo escapes the status text and drops unsafe links', () => {
    elements.detailedStatus.innerHTML = '';
    updateInfo('<img src=x onerror="window.__xss=1">', 50, [
      { label: 'bad', url: 'javascript:alert(1)' },
      { label: 'good', url: 'https://arc.example.test/repo' },
    ]);
    const html = elements.detailedStatus.innerHTML;
    assert.ok(!html.includes('<img'), 'the status text is escaped');
    assert.ok(html.includes('&lt;img'), 'the status text is escaped, not dropped');
    assert.ok(!html.includes('javascript:'), 'the javascript link is dropped');
    assert.ok(html.includes('href="https://arc.example.test/repo"'), 'the http link is kept');
    assert.ok(html.includes('rel="noopener noreferrer"'), 'the link opens safely');
    assert.ok(html.includes('50%'), 'the progress is still shown');
  }],

  ['updateInfo keeps the formatting tags of a status text', () => {
    elements.detailedStatus.innerHTML = '';
    updateInfo('Processing entry <b>2026-104</b>', 10);
    const html = elements.detailedStatus.innerHTML;
    assert.ok(html.includes('<b>2026-104</b>'), 'the bold text stays');
    assert.ok(elements.pbarLabel.innerHTML.includes('<b>2026-104</b>'), 'the label keeps the bold text');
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
