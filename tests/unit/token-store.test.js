// Phase F: the tokens must not travel in cookies.
//
// The real core script is loaded here (in jsdom, so document.cookie and
// localStorage are the real ones), the way the browser loads it: the test
// exercises the shipped token store and the shipped migration, not a copy of
// them. A cookie is sent to the app's own web host with every request, so a
// token in a cookie leaves the page; the token store (localStorage) does not.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');

// --- load the app the way the browser does -----------------------------------
function loadApp() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://elab.example.test/index.html',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  window.FS = { fs: {} };
  window.bootstrap = {
    Modal: class { constructor() {} static getOrCreateInstance() { return new this(); } show() {} hide() {} },
    Offcanvas: class { static getOrCreateInstance() { return new this(); } show() {} hide() {} },
    Tooltip: class {},
    Toast: class { show() {} hide() {} },
    Dropdown: class {},
  };
  window.TurndownService = class {
    constructor() {}
    turndown() { return ''; }
    keep() {}
    remove() {}
    addRule() {}
  };
  // The app's own load handler starts the whole app; the tests call the
  // functions they are about themselves.
  window.addEventListener = () => {};
  window.removeEventListener = () => {};
  const quiet = { log: console.log, info: console.info, warn: console.warn };
  console.log = () => {};
  console.info = () => {};
  console.warn = () => {};
  try {
    window.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'http-proxy-service.js'), 'utf8'));
    window.eval(fs.readFileSync(path.join(APP_JS, 'elab2arc-core20260504.js'), 'utf8'));
  } finally {
    Object.assign(console, quiet);
  }
  return window;
}

const app = loadApp();
for (const name of ['TokenStore', 'saveTokens', 'migrateTokensFromCookies', 'getElabToken', 'getDatahubToken']) {
  assert.ok(app[name], `the core script exposes ${name}()`);
}

// --- tests -------------------------------------------------------------------
const tests = [
  ['the tokens are kept in localStorage, not in a cookie', () => {
    const window = loadApp();
    window.saveTokens('elab-token-value', 'datahub-token-value', 'https://elab.dataplan.top/api/v2/');

    assert.strictEqual(window.TokenStore.get('elabtoken'), 'elab-token-value');
    assert.strictEqual(window.TokenStore.get('datahubtoken'), 'datahub-token-value');
    assert.strictEqual(window.localStorage.getItem('elab2arc_elabtoken'), 'elab-token-value');
    assert.strictEqual(window.localStorage.getItem('elab2arc_datahubtoken'), 'datahub-token-value');
    assert.strictEqual(window.localStorage.getItem('instance'), 'https://elab.dataplan.top/api/v2/');

    assert.strictEqual(window.document.cookie, '', 'no cookie is written at all');
  }],

  ['a token of an older version is moved out of the cookie and the cookie is deleted', () => {
    const window = loadApp();
    window.document.cookie = `elabtoken=${encodeURIComponent('1-old elab token')}; path=/`;
    window.document.cookie = `datahubtoken=${encodeURIComponent('old datahub token')}; path=/`;
    assert.ok(window.document.cookie.includes('elabtoken'), 'the cookie is there before the migration');

    window.migrateTokensFromCookies();

    assert.strictEqual(window.TokenStore.get('elabtoken'), '1-old elab token', 'the token is decoded');
    assert.strictEqual(window.TokenStore.get('datahubtoken'), 'old datahub token', 'the token is decoded');
    assert.ok(!window.document.cookie.includes('elabtoken'), 'the cookie is gone');
    assert.ok(!window.document.cookie.includes('datahubtoken'), 'the cookie is gone');
    assert.strictEqual(window.document.cookie, '', 'nothing is left in the cookies');
  }],

  ['a Secure cookie of an older version is deleted as well', () => {
    const window = loadApp();
    window.document.cookie = 'elabtoken=secure-token; path=/; Secure';
    assert.ok(window.document.cookie.includes('elabtoken'), 'the cookie is there before the migration');

    window.migrateTokensFromCookies();

    assert.strictEqual(window.TokenStore.get('elabtoken'), 'secure-token');
    assert.ok(!window.document.cookie.includes('elabtoken'), 'the cookie is gone');
  }],

  ['the token of the store wins over the one of the cookie, and the cookie is deleted', () => {
    const window = loadApp();
    window.TokenStore.set('elabtoken', 'the token of the store');
    window.document.cookie = 'elabtoken=the-token-of-the-cookie; path=/';

    window.migrateTokensFromCookies();

    assert.strictEqual(window.TokenStore.get('elabtoken'), 'the token of the store');
    assert.ok(!window.document.cookie.includes('elabtoken'), 'the cookie is gone');
  }],

  ['a token with an "=" in it survives the migration', () => {
    const window = loadApp();
    window.document.cookie = 'elabtoken=abc=def; path=/';

    window.migrateTokensFromCookies();

    assert.strictEqual(window.TokenStore.get('elabtoken'), 'abc=def');
  }],

  ['the store round-trips a token and clears it again', () => {
    const window = loadApp();
    assert.strictEqual(window.TokenStore.get('elabtoken'), '', 'there is no token at first');

    window.TokenStore.set('elabtoken', 'a token');
    assert.strictEqual(window.TokenStore.get('elabtoken'), 'a token');
    assert.strictEqual(window.getElabToken(), 'a token', 'the app reads it back');
    assert.strictEqual(window.localStorage.getItem('elab2arc_elabtoken'), 'a token');

    window.TokenStore.clear('elabtoken');
    assert.strictEqual(window.TokenStore.get('elabtoken'), '', 'the token is gone');
    assert.strictEqual(window.localStorage.getItem('elab2arc_elabtoken'), null);
  }],

  ['the datahub token is read from the store too', () => {
    const window = loadApp();
    window.TokenStore.set('datahubtoken', 'dh token');
    assert.strictEqual(window.getDatahubToken(), 'dh token');
    assert.strictEqual(window.document.cookie, '', 'and not from a cookie');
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
