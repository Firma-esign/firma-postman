// Send-safety tests for the collection's scripts, run in the real Postman sandbox (newman)
// against a local HTTP server. No request leaves this machine.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import newman from 'newman';
import { build } from '../scripts/build-collection.mjs';

const { collection } = await build({ write: false, log: { warn: () => {} } });

let server;
let baseUrl;
let hits = [];
let deleteStatus = 200;

function reply(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

before(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://local');
      hits.push({ method: req.method, path: url.pathname, headers: req.headers });
      const p = url.pathname;
      if (req.method === 'POST' && p === '/documents') {
        return reply(res, 201, { document_id: 'doc-local', upload_url: `${baseUrl}/storage/upload?token=t`, upload_token: 't', expires_in: 3600 });
      }
      if (req.method === 'GET' && p === '/templates') return reply(res, 200, { results: [{ id: 'tpl-local' }] });
      if (req.method === 'GET' && p === '/templates/tpl-local') return reply(res, 200, { id: 'tpl-local' });
      if (req.method === 'POST' && p === '/signing-requests') return reply(res, 201, { id: 'draft-local', status: 'draft' });
      if (req.method === 'GET' && p.startsWith('/signing-requests/') && p.split('/').length === 3) {
        return reply(res, 200, { id: p.split('/')[2], status: { sent: false } });
      }
      if (req.method === 'DELETE' && p.startsWith('/signing-requests/') && p.split('/').length === 3) {
        return deleteStatus === 200
          ? reply(res, 200, { signing_request_id: p.split('/')[2] })
          : reply(res, deleteStatus, { error: 'Temporary failure', code: 'INTERNAL' });
      }
      return reply(res, 200, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((r) => server.close(r)));

function run({ folder, envVar = [], presetCollectionVars = {} } = {}) {
  hits = [];
  const c = structuredClone(collection);
  for (const v of c.variable) if (v.key in presetCollectionVars) v.value = presetCollectionVars[v.key];
  const consoleLines = [];
  // summary.collection.variables keeps the values the run started with; the variables the
  // scripts set are on each script execution, so keep the last one.
  let vars = null;
  return new Promise((resolve, reject) => {
    newman
      .run({
        collection: c,
        envVar: [{ key: 'baseUrl', value: baseUrl }, { key: 'apiKey', value: 'local-test-key' }, ...envVar],
        folder,
        reporters: [],
        timeoutRequest: 10000,
      }, (err, summary) => {
        if (err) return reject(err);
        resolve({ summary, consoleLines, vars: vars || summary.collection.variables, hits: hits.slice() });
      })
      .on('console', (err, args) => consoleLines.push(args.messages.join(' ')))
      .on('script', (err, o) => {
        if (o && o.execution && o.execution.collectionVariables) vars = o.execution.collectionVariables;
      });
  });
}

test('a whole-collection run without allowWrites sends no write outside Getting started', async () => {
  const { hits: h, consoleLines, vars, summary } = await run();
  const writes = h.filter((x) => x.method !== 'GET').map(({ method, path }) => ({ method, path }));
  // The only writes are Getting started steps 3 (create the draft) and 5 (delete it).
  assert.deepEqual(writes, [
    { method: 'POST', path: '/signing-requests' },
    { method: 'DELETE', path: '/signing-requests/draft-local' },
  ]);
  // Every non-GET request outside Getting started was skipped with the how-to-enable line.
  const nonGetOutside = [];
  (function walk(items, folder) {
    for (const it of items) {
      if (Array.isArray(it.item)) walk(it.item, it.name);
      else if (folder !== 'Getting started' && it.request.method !== 'GET') nonGetOutside.push(it.name);
    }
  })(collection.item, '');
  assert.ok(nonGetOutside.length > 70, `expected many writes, found ${nonGetOutside.length}`);
  const skipped = consoleLines.filter((l) => l.includes('Skipped') && l.includes('allowWrites'));
  assert.equal(skipped.length, nonGetOutside.length);
  for (const name of nonGetOutside) assert.ok(skipped.some((l) => l.includes(`"${name}"`)), `${name} was not skipped`);
  // GETs did run.
  assert.ok(h.filter((x) => x.method === 'GET').length > 40);
  // Getting started cleaned up after itself and never touched the shared templateId.
  assert.equal(vars.get('draftSigningRequestId') || '', '');
  assert.equal(vars.get('signingRequestId') || '', '');
  assert.equal(vars.get('templateId') || '', '');
  assert.equal(vars.get('gettingStartedTemplateId'), 'tpl-local');
  assert.equal(summary.run.failures.length, 0, JSON.stringify(summary.run.failures.map((f) => f.error && f.error.message)));
});

test('allowWrites "true" lets a write through (the guard is the only thing that stopped it)', async () => {
  const off = await run({ folder: 'Company' });
  assert.equal(off.hits.filter((x) => x.method !== 'GET').length, 0);
  const on = await run({ folder: 'Company', envVar: [{ key: 'allowWrites', value: 'true' }] });
  const writes = on.hits.filter((x) => x.method !== 'GET').map((x) => `${x.method} ${x.path}`);
  assert.ok(writes.includes('PATCH /company'), writes.join(', '));
  assert.ok(writes.includes('PUT /company/settings'), writes.join(', '));
  const other = await run({ folder: 'Company', envVar: [{ key: 'allowWrites', value: 'yes' }] });
  assert.equal(other.hits.filter((x) => x.method !== 'GET').length, 0, 'only the exact value "true" enables writes');
});

test('step 5 keeps the draft id and logs it when the delete fails', async () => {
  deleteStatus = 500;
  try {
    const { vars, consoleLines } = await run({ folder: 'Getting started' });
    assert.equal(vars.get('draftSigningRequestId'), 'draft-local');
    assert.ok(consoleLines.some((l) => l.includes('draft-local') && l.includes('500')), consoleLines.join('\n'));
  } finally {
    deleteStatus = 200;
  }
});

test('step 3 does not create a second draft while one is held', async () => {
  const { hits: h, consoleLines, vars } = await run({
    folder: 'Getting started',
    presetCollectionVars: { draftSigningRequestId: 'held-draft', signingRequestId: 'held-draft' },
  });
  assert.equal(h.filter((x) => x.method === 'POST').length, 0);
  assert.ok(consoleLines.some((l) => l.includes('held-draft') && l.includes('step 5')), consoleLines.join('\n'));
  // Step 5 then deletes the held draft and clears both variables.
  assert.ok(h.some((x) => x.method === 'DELETE' && x.path === '/signing-requests/held-draft'));
  assert.equal(vars.get('draftSigningRequestId') || '', '');
  assert.equal(vars.get('signingRequestId') || '', '');
});

test('step 5 leaves signingRequestId alone when it points at another request', async () => {
  const { vars } = await run({ folder: 'Getting started', presetCollectionVars: { signingRequestId: 'chosen-by-user' } });
  assert.equal(vars.get('draftSigningRequestId') || '', '');
  assert.equal(vars.get('signingRequestId'), 'chosen-by-user');
});

test('Upload a document stores upload_url and document_id, and the byte upload sends no API key', async () => {
  const { vars, hits: h } = await run({ folder: 'Documents upload', envVar: [{ key: 'allowWrites', value: 'true' }] });
  assert.equal(vars.get('documentId'), 'doc-local');
  assert.equal(vars.get('uploadUrl'), `${baseUrl}/storage/upload?token=t`);
  const post = h.find((x) => x.method === 'POST' && x.path === '/documents');
  assert.equal(post.headers.authorization, 'local-test-key');
  const put = h.find((x) => x.method === 'PUT' && x.path === '/storage/upload');
  assert.ok(put, 'the byte upload reached the upload URL');
  assert.equal(put.headers.authorization, undefined, 'no API key on the PUT to the upload URL');
  assert.equal(put.headers['content-type'], 'application/pdf');
});
