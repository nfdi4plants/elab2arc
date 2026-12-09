// Phase E2: the ARC URL of a one-click link must not send the DataHUB token to
// an unvetted host.
//
// The real core script is loaded here (with a minimal window/document stub, the way
// the browser loads it), so the test exercises the shipped helpers: the repository
// a link names is only used when it is a safe URL on the host the app is talking
// to, or when the user confirms that host.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

// --- load the app the way the browser does -----------------------------------
// The elements of the confirmation dialog really listen for clicks here: the
// dialog is part of the decision this test is about.
function fakeElement() {
  const listeners = new Map();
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
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    click() {
      for (const fn of [...(listeners.get('click') || [])]) fn({ type: 'click' });
    },
    appendChild() {},
    remove() {},
    focus() {},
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
  datahubHostConfirmModal: fakeElement(),
  datahubHostConfirmBody: fakeElement(),
  datahubHostAcceptBtn: fakeElement(),
  datahubHostDeclineBtn: fakeElement(),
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
globalThis.bootstrap = {
  Modal: class {
    constructor() {}
    static getOrCreateInstance(el) { return new this(el); }
    show() {}
    hide() {}
  },
  Tooltip: class {},
  Toast: class { show() {} hide() {} },
};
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

const getHttpUrlHost = globalThis.getHttpUrlHost;
const getDatahubCloneHost = globalThis.getDatahubCloneHost;
const isSameDatahubHost = globalThis.isSameDatahubHost;
const resolveLinkArcURL = globalThis.resolveLinkArcURL;
assert.strictEqual(typeof getHttpUrlHost, 'function', 'the core script exposes getHttpUrlHost()');
assert.strictEqual(typeof getDatahubCloneHost, 'function', 'the core script exposes getDatahubCloneHost()');
assert.strictEqual(typeof isSameDatahubHost, 'function', 'the core script exposes isSameDatahubHost()');
assert.strictEqual(typeof resolveLinkArcURL, 'function', 'the core script exposes resolveLinkArcURL()');

const DEFAULT_HOST = 'https://git.nfdi4plants.org';

// --- tests -------------------------------------------------------------------
const tests = [
  ['the host of an http(s) URL is read with its port', () => {
    assert.strictEqual(getHttpUrlHost('https://git.nfdi4plants.org'), 'git.nfdi4plants.org');
    assert.strictEqual(getHttpUrlHost('http://127.0.0.1:8776/syncarc.git'), '127.0.0.1:8776');
    assert.strictEqual(getHttpUrlHost('  https://git.nfdi4plants.org/x.git  '), 'git.nfdi4plants.org');
  }],

  ['the host is compared case-insensitively', () => {
    assert.strictEqual(getHttpUrlHost('HTTPS://Git.NFDI4Plants.ORG/x.git'), 'git.nfdi4plants.org');
    assert.strictEqual(isSameDatahubHost('https://GIT.NFDI4PLANTS.ORG/x.git', DEFAULT_HOST), true);
  }],

  ['a URL that is not http(s) has no host', () => {
    assert.strictEqual(getHttpUrlHost('javascript:alert(1)'), '');
    assert.strictEqual(getHttpUrlHost('data:text/html,<script>alert(1)</script>'), '');
    assert.strictEqual(getHttpUrlHost('file:///etc/passwd'), '');
    assert.strictEqual(getHttpUrlHost('not a url'), '');
    assert.strictEqual(getHttpUrlHost(''), '');
    assert.strictEqual(getHttpUrlHost(null), '');
  }],

  ["GitHub's API base means the clone host github.com", () => {
    assert.strictEqual(getDatahubCloneHost('https://api.github.com'), 'github.com');
    assert.strictEqual(getDatahubCloneHost('https://api.github.com/api/v4'), 'github.com');
    assert.strictEqual(getDatahubCloneHost('https://github.com'), 'github.com');
    assert.strictEqual(getDatahubCloneHost(DEFAULT_HOST), 'git.nfdi4plants.org');
    assert.strictEqual(getDatahubCloneHost('http://127.0.0.1:8776'), '127.0.0.1:8776');
  }],

  ['a repository on the active host is the same host', () => {
    assert.strictEqual(isSameDatahubHost('https://git.nfdi4plants.org/group/arc.git', DEFAULT_HOST), true);
    // the API suffix of the base URL does not change its host
    assert.strictEqual(isSameDatahubHost('https://git.nfdi4plants.org/group/arc.git', 'https://git.nfdi4plants.org/api/v4'), true);
    // the GitHub API base is mapped to the host the repositories live on
    assert.strictEqual(isSameDatahubHost('https://github.com/owner/arc.git', 'https://api.github.com'), true);
    assert.strictEqual(isSameDatahubHost('https://github.com/owner/arc.git', 'https://github.com'), true);
  }],

  ['the port belongs to the host', () => {
    assert.strictEqual(isSameDatahubHost('http://127.0.0.1:8776/syncarc.git', 'http://127.0.0.1:8776'), true);
    assert.strictEqual(isSameDatahubHost('http://127.0.0.1:9999/syncarc.git', 'http://127.0.0.1:8776'), false);
    assert.strictEqual(isSameDatahubHost('http://127.0.0.1/syncarc.git', 'http://127.0.0.1:8776'), false);
  }],

  ['a repository on another host is not the active host', () => {
    assert.strictEqual(isSameDatahubHost('https://evil.example/x.git', DEFAULT_HOST), false);
    assert.strictEqual(isSameDatahubHost('https://api.github.com/owner/arc.git', DEFAULT_HOST), false);
  }],

  ['an unsafe repository URL is never on the active host', () => {
    assert.strictEqual(isSameDatahubHost('javascript:alert(1)', DEFAULT_HOST), false);
    assert.strictEqual(isSameDatahubHost('http://evil.example/x.git', DEFAULT_HOST), false);
    assert.strictEqual(isSameDatahubHost('file:///etc/passwd', DEFAULT_HOST), false);
  }],

  ['a repository on the active host is used without asking', async () => {
    store.clear();
    localStorage.setItem('datahubURL', 'http://127.0.0.1:8776');
    elements.toastContainer.innerHTML = '';
    elements.datahubHostConfirmBody.textContent = '';
    const used = await resolveLinkArcURL('http://127.0.0.1:8776/syncarc.git');
    assert.strictEqual(used, 'http://127.0.0.1:8776/syncarc.git');
    assert.strictEqual(elements.datahubHostConfirmBody.textContent, '', 'nobody was asked');
  }],

  ['an unsafe repository URL is ignored with a warning', async () => {
    store.clear();
    localStorage.setItem('datahubURL', 'http://127.0.0.1:8776');
    elements.toastContainer.innerHTML = '';
    const used = await resolveLinkArcURL('javascript:alert(1)');
    assert.strictEqual(used, '', 'the URL is not used');
    assert.ok(elements.toastContainer.innerHTML.includes('not a valid https address'),
      `a warning is shown (got ${elements.toastContainer.innerHTML})`);
  }],

  ['a repository on another host is only used after a confirmation', async () => {
    store.clear();
    localStorage.setItem('datahubURL', 'http://127.0.0.1:8776');
    elements.toastContainer.innerHTML = '';
    elements.datahubHostConfirmBody.textContent = '';

    // declined
    const declined = resolveLinkArcURL('https://evil.example/x.git');
    elements.datahubHostDeclineBtn.click();
    assert.strictEqual(await declined, '', 'the URL is not used');
    assert.ok(elements.datahubHostConfirmBody.textContent.includes('evil.example'),
      `the dialog names the host of the repository (got ${elements.datahubHostConfirmBody.textContent})`);
    assert.ok(elements.toastContainer.innerHTML.includes('not used'),
      `a warning is shown (got ${elements.toastContainer.innerHTML})`);

    // accepted
    const accepted = resolveLinkArcURL('https://evil.example/x.git');
    elements.datahubHostAcceptBtn.click();
    assert.strictEqual(await accepted, 'https://evil.example/x.git', 'the URL is used');
    // a one-off repository URL is never stored
    assert.strictEqual(localStorage.getItem('datahubURL'), 'http://127.0.0.1:8776');
    assert.strictEqual(localStorage.getItem('datahubSSOURL'), null);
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
