// Unit tests for js/modules/eln-adapter-20261201.js (Elab2ArcElnAdapter):
// URL normalization, Kadi4Mat typed extra-metadata -> Markdown, live local mock
// REST API v1 client (auth, listing/search, record+file fetch), and SyncState fingerprinting.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');

const APP_JS = path.resolve(__dirname, '..', '..', 'js');
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'vendor', 'daff.min.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'vendor', 'microdiff.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'eln-adapter-20261201.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(APP_JS, 'modules', 'sync-state-20261130.js'), 'utf8'));
const Adapter = globalThis.Elab2ArcElnAdapter;
const Sync = globalThis.Elab2ArcSync;
const kadi = Adapter.kadi4mat;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('normalizeBaseUrl accepts https and loopback http, strips /api/v1, rejects unsafe URLs', () => {
  assert.strictEqual(kadi.normalizeBaseUrl('https://kadi4mat.iam.kit.edu/'), 'https://kadi4mat.iam.kit.edu');
  assert.strictEqual(kadi.normalizeBaseUrl('https://kadi.example.org/sub/api/v1/'), 'https://kadi.example.org/sub');
  assert.strictEqual(kadi.normalizeBaseUrl('http://127.0.0.1:9000/api/v1'), 'http://127.0.0.1:9000');
  assert.strictEqual(kadi.normalizeBaseUrl('http://localhost:8080/'), 'http://localhost:8080');

  for (const bad of ['', 'javascript:alert(1)', 'http://kadi.example.org', 'https://u:p@kadi.example.org', 'https://kadi.example.org?a=1', 'https://kadi.example.org#x']) {
    assert.throws(() => kadi.normalizeBaseUrl(bad), /Invalid|must|required/);
  }
});

test('convertKadiExtrasToMarkdown renders nested typed extras with units and plain dicts', () => {
  const extras = [
    { key: 'Instrument', type: 'str', value: 'Bruker D8' },
    { key: 'Temperature', type: 'float', value: 37.0, unit: '°C' },
    {
      key: 'Conditions',
      type: 'dict',
      value: [
        { key: 'Atmosphere', type: 'str', value: 'N2' },
        { key: 'Cycles', type: 'int', value: 5 }
      ]
    }
  ];
  const md = kadi.convertKadiExtrasToMarkdown(extras);
  assert.ok(md.startsWith('## Metadata (Kadi4Mat Extras)'));
  assert.ok(md.includes('- **Instrument**: Bruker D8'));
  assert.ok(md.includes('- **Temperature**: 37 °C'));
  assert.ok(md.includes('- **Conditions** _(dict)_:'));
  assert.ok(md.includes('  - **Atmosphere**: N2'));
  assert.ok(md.includes('  - **Cycles**: 5'));
  assert.strictEqual(kadi.convertKadiExtrasToMarkdown([]), '');
});

test('registry exposes elabftw and kadi4mat adapters', () => {
  const ids = Adapter.listAdapters().map(a => a.id);
  assert.deepStrictEqual(ids.sort(), ['elabftw', 'kadi4mat']);
  assert.strictEqual(Adapter.getAdapter('KADI4MAT').name, 'Kadi4Mat');
  assert.strictEqual(Adapter.getAdapter('missing'), null);
});

test('Kadi4Mat client connects, lists/searches, fetches records/files, enforces Bearer auth, and integrates with Elab2ArcSync', async () => {
  const TOKEN = 'kadi_pat_secret_12345';
  const RECORDS = new Map([
    [101, {
      id: 101,
      identifier: 'bio-cultivation-01',
      title: 'E. coli Cultivation',
      description: 'Grown in M9 glucose medium.',
      license: 'CC-BY-4.0',
      tags: [{ name: 'ecoli' }, 'cultivation'],
      last_modified: '2026-11-30T10:00:00Z',
      creator: { id: 7, displayname: 'Jane Doe', email: 'jane@kit.test', orcid: '0000-0002-1825-0097', affiliation: 'KIT' },
      extras: [{ key: 'Medium', type: 'str', value: 'M9' }, { key: 'OD600', type: 'float', value: 0.85, unit: 'AU' }]
    }],
    [102, {
      id: 102,
      identifier: 'raman-scan-02',
      title: 'Raman Spectrum Scan',
      description: '785 nm laser scan.',
      tags: ['spectroscopy'],
      last_modified: '2026-11-30T11:00:00Z',
      creator: { id: 8, username: 'bob' },
      extras: []
    }]
  ]);
  const FILES = {
    101: [{ id: 'f1', name: 'growth.csv', size: 17, checksum: 'abc123md5', mimetype: 'text/csv' }],
    102: []
  };
  const FILE_BYTES = { f1: Buffer.from('t,od\n0,0.05\n1,0.85\n') };
  const authSeen = [];

  const server = http.createServer((req, res) => {
    authSeen.push(req.headers.authorization || '');
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ description: 'Unauthorized' }));
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/api/v1/users/me') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: 7, displayname: 'Jane Doe' }));
    }
    if (u.pathname === '/api/v1/records') {
      const q = (u.searchParams.get('query') || '').toLowerCase();
      let items = [...RECORDS.values()];
      if (q) items = items.filter(r => r.title.toLowerCase().includes(q) || r.identifier.toLowerCase().includes(q));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items, _pagination: { total_items: items.length } }));
    }
    const mRec = u.pathname.match(/^\/api\/v1\/records\/(\d+)$/);
    if (mRec) {
      const rec = RECORDS.get(Number(mRec[1]));
      if (!rec) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ description: 'Record not found' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(rec));
    }
    const mFiles = u.pathname.match(/^\/api\/v1\/records\/(\d+)\/files$/);
    if (mFiles) {
      const items = FILES[Number(mFiles[1])] || [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items }));
    }
    const mDl = u.pathname.match(/^\/api\/v1\/records\/(\d+)\/files\/([^/]+)\/download$/);
    if (mDl) {
      const data = FILE_BYTES[mDl[2]];
      if (!data) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(data);
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    // 401 rejected cleanly
    await assert.rejects(() => kadi.checkConnection(fetch, baseUrl, 'wrong_token'), /HTTP 401/);

    // Valid connection & listing
    const conn = await kadi.checkConnection(fetch, baseUrl, TOKEN);
    assert.strictEqual(conn.ok, true);
    assert.strictEqual(conn.user.displayname, 'Jane Doe');

    const all = await kadi.listRecords(fetch, baseUrl, TOKEN);
    assert.strictEqual(all.length, 2);

    const filtered = await kadi.listRecords(fetch, baseUrl, TOKEN, { query: 'raman' });
    assert.strictEqual(filtered.length, 1);
    assert.strictEqual(filtered[0].id, 102);

    // Fetch record 101 + file bytes
    const fetched = await kadi.fetchRecord(fetch, baseUrl, TOKEN, 101);
    assert.strictEqual(fetched.experiment.sourceFormat, 'kadi4mat');
    assert.strictEqual(fetched.experiment.firstname, 'Jane');
    assert.strictEqual(fetched.experiment.lastname, 'Doe');
    assert.strictEqual(fetched.experiment.email, 'jane@kit.test');
    assert.strictEqual(fetched.experiment.orcid, '0000-0002-1825-0097');
    assert.ok(fetched.experiment.protocolEntries[0].markdownOrHtml.includes('Grown in M9 glucose medium.'));
    assert.ok(fetched.experiment.protocolEntries[0].markdownOrHtml.includes('- **OD600**: 0.85 AU'));
    const dl = await fetched.experiment.protocolEntries[0].attachments[0].getData();
    assert.strictEqual(Buffer.from(dl).toString('utf8'), 't,od\n0,0.05\n1,0.85\n');

    // SyncState integration: canonical diff detects extras/checksum change, ignores timestamp-only update
    const sameContentNewTime = { ...fetched.syncEntry, modified_at: '2026-12-01T00:00:00Z' };
    assert.deepStrictEqual(Sync.diffEntry(fetched.syncEntry, sameContentNewTime), []);

    const editedExtras = { ...fetched.syncEntry, metadata: [{ key: 'Medium', type: 'str', value: 'LB' }] };
    assert.ok(Sync.diffEntry(fetched.syncEntry, editedExtras).some(d => d.path.startsWith('metadata')));

    const editedFile = { ...fetched.syncEntry, uploads: [{ ...fetched.syncEntry.uploads[0], hash: 'changed_md5' }] };
    assert.ok(Sync.diffEntry(fetched.syncEntry, editedFile).some(d => d.path.includes('uploads') && d.path.endsWith('.hash')));

    // 404 record error
    await assert.rejects(() => kadi.fetchRecord(fetch, baseUrl, TOKEN, 999), /HTTP 404/);
    assert.ok(authSeen.some(h => h === `Bearer ${TOKEN}`));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL ${name}\n`, err);
      process.exitCode = 1;
    }
  }
  console.log(`\n${passed}/${tests.length} passed`);
})();
