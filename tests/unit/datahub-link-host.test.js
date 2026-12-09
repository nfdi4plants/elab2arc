// Phase E: a one-click link must not silently retarget the Git host.
//
// The real core script is loaded here (with a minimal window/document stub, the way
// the browser loads it), so the test exercises the shipped helpers: a host that
// comes from a link is only taken when it is a safe URL and the user confirms it.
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

// A localStorage that really stores, so the tests can put a host in it.
const store = new Map();
const localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: (key) => { store.delete(key); },
  clear: () => { store.clear(); },
};

globalThis.window = globalThis; // the core reads window.FS, window.GitLFSService, ...
globalThis.self = globalThis;
globalThis.location = { origin: 'http://localhost:8080', href: 'http://localhost:8080/' };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = localStorage;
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

const isSafeDatahubLinkUrl = globalThis.isSafeDatahubLinkUrl;
const evaluateLinkDatahubHosts = globalThis.evaluateLinkDatahubHosts;
const handleGetTokenClick = globalThis.handleGetTokenClick;
assert.strictEqual(typeof isSafeDatahubLinkUrl, 'function', 'the core script exposes isSafeDatahubLinkUrl()');
assert.strictEqual(typeof evaluateLinkDatahubHosts, 'function', 'the core script exposes evaluateLinkDatahubHosts()');
assert.strictEqual(typeof handleGetTokenClick, 'function', 'the core script exposes handleGetTokenClick()');

const DEFAULT_HOST = 'https://git.nfdi4plants.org';
const DEFAULT_SSO = 'https://datahublogin.dataplan.top/auth/gitlab';

// --- tests -------------------------------------------------------------------
const tests = [
  ['only https: is a safe host', () => {
    assert.strictEqual(isSafeDatahubLinkUrl('https://git.nfdi4plants.org'), true);
    assert.strictEqual(isSafeDatahubLinkUrl('https://git.nfdi4plants.org/api/v4'), true);
  }],

  ['http: is only allowed on the loopback addresses the tests use', () => {
    assert.strictEqual(isSafeDatahubLinkUrl('http://127.0.0.1:8776'), true);
    assert.strictEqual(isSafeDatahubLinkUrl('http://localhost:8776'), true);
    assert.strictEqual(isSafeDatahubLinkUrl('http://[::1]:8776'), true);
    assert.strictEqual(isSafeDatahubLinkUrl('http://evil.example'), false);
    assert.strictEqual(isSafeDatahubLinkUrl('http://127.0.0.1.evil.example'), false);
  }],

  ['a URL that is not http(s) is never safe', () => {
    assert.strictEqual(isSafeDatahubLinkUrl('javascript:alert(1)'), false);
    assert.strictEqual(isSafeDatahubLinkUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.strictEqual(isSafeDatahubLinkUrl('file:///etc/passwd'), false);
    assert.strictEqual(isSafeDatahubLinkUrl('ftp://git.example'), false);
    assert.strictEqual(isSafeDatahubLinkUrl('not a url'), false);
    assert.strictEqual(isSafeDatahubLinkUrl(''), false);
    assert.strictEqual(isSafeDatahubLinkUrl(null), false);
  }],

  ['a URL with credentials is never safe', () => {
    assert.strictEqual(isSafeDatahubLinkUrl('https://user:pw@git.example'), false);
    assert.strictEqual(isSafeDatahubLinkUrl('http://user:pw@127.0.0.1:8776'), false);
  }],

  ['the default host and the saved host are taken over silently', () => {
    const withDefault = evaluateLinkDatahubHosts({
      linkHost: DEFAULT_HOST, linkSso: '', savedHost: '', savedSso: ''
    });
    assert.strictEqual(withDefault.needsConfirmation, false);
    assert.strictEqual(withDefault.gitHost, DEFAULT_HOST);

    const withSaved = evaluateLinkDatahubHosts({
      linkHost: 'http://127.0.0.1:8776', linkSso: '', savedHost: 'http://127.0.0.1:8776', savedSso: ''
    });
    assert.strictEqual(withSaved.needsConfirmation, false);
    assert.strictEqual(withSaved.gitHost, 'http://127.0.0.1:8776');

    const withSavedSso = evaluateLinkDatahubHosts({
      linkHost: '', linkSso: DEFAULT_SSO, savedHost: '', savedSso: DEFAULT_SSO
    });
    assert.strictEqual(withSavedSso.needsConfirmation, false);
  }],

  ['another host has to be confirmed', () => {
    const other = evaluateLinkDatahubHosts({
      linkHost: 'https://evil.example', linkSso: '', savedHost: '', savedSso: ''
    });
    assert.strictEqual(other.needsConfirmation, true);
    assert.strictEqual(other.gitHost, 'https://evil.example');

    const otherSso = evaluateLinkDatahubHosts({
      linkHost: '', linkSso: 'https://sso.evil.example/auth', savedHost: DEFAULT_HOST, savedSso: DEFAULT_SSO
    });
    assert.strictEqual(otherSso.needsConfirmation, true);
    assert.strictEqual(otherSso.ssoHost, 'https://sso.evil.example/auth');
  }],

  ['an unsafe host is dropped, confirmed or not', () => {
    const unsafe = evaluateLinkDatahubHosts({
      linkHost: 'javascript:alert(1)', linkSso: 'javascript:alert(2)', savedHost: '', savedSso: ''
    });
    assert.strictEqual(unsafe.gitHost, '');
    assert.strictEqual(unsafe.ssoHost, '');
    assert.strictEqual(unsafe.needsConfirmation, false);
  }],

  ['the token button does not open an unsafe SSO URL', () => {
    store.clear();
    localStorage.setItem('datahubSSOURL', 'javascript:window.__xss=1');
    elements.toastContainer.innerHTML = '';
    globalThis.location = { origin: 'http://localhost:8080', href: 'http://localhost:8080/' };
    handleGetTokenClick();
    assert.strictEqual(globalThis.location.href, 'http://localhost:8080/', 'the browser did not follow the URL');
    assert.ok(elements.toastContainer.innerHTML.includes('not a valid https address'),
      `an error is shown (got ${elements.toastContainer.innerHTML})`);
  }],

  ['the token button still opens an https SSO URL', () => {
    store.clear();
    localStorage.setItem('datahubSSOURL', 'https://sso.example.test/auth');
    elements.toastContainer.innerHTML = '';
    globalThis.location = { origin: 'http://localhost:8080', href: 'http://localhost:8080/' };
    handleGetTokenClick();
    assert.strictEqual(globalThis.location.href, 'https://sso.example.test/auth', 'the browser follows the SSO URL');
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
