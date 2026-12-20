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

// A runner without pm.execution (newman before 6.1.0, postman-sandbox before 4.3.0) cannot skip.
// Simulate it in the real sandbox: every pre-request script sees a pm without execution.
const NO_EXECUTION = 'var pm = Object.assign(Object.create(Object.getPrototypeOf(this.pm || {})), { request: this.pm.request, variables: this.pm.variables, collectionVariables: this.pm.collectionVariables, environment: this.pm.environment, info: this.pm.info, execution: undefined });';

function withoutExecution(c) {
  (function walk(node) {
    for (const e of node.event || []) if (e.listen === 'prerequest') e.script.exec = [NO_EXECUTION, ...e.script.exec];
    for (const child of node.item || []) walk(child);
  })(c);
  return c;
}

test('on a runner without pm.execution the guard fails closed: no write reaches the API', async () => {
  hits = [];
  const c = withoutExecution(structuredClone(collection));
  const consoleLines = [];
  const sentTo = [];
  const summary = await new Promise((resolve, reject) => {
    newman
      .run({
        collection: c,
        envVar: [{ key: 'baseUrl', value: baseUrl }, { key: 'apiKey', value: 'local-test-key' }],
        reporters: [],
        timeoutRequest: 10000,
      }, (err, s) => (err ? reject(err) : resolve(s)))
      .on('console', (err, args) => consoleLines.push(args.messages.join(' ')))
      .on('beforeRequest', (err, o) => sentTo.push({ method: o.request.method, host: o.request.url.getHost(), name: o.item.name }));
  });
  // The shadow really removed pm.execution: the old code throws on it.
  const writes = hits.filter((x) => x.method !== 'GET').map((x) => `${x.method} ${x.path}`);
  assert.deepEqual(writes, [], 'writes reached the server');
  // Every non-GET request went to the reserved unreachable host instead, with the reason in the console.
  const nonGet = sentTo.filter((x) => x.method !== 'GET');
  assert.ok(nonGet.length > 80, `expected every write to be attempted, found ${nonGet.length}`);
  for (const x of nonGet) assert.equal(x.host, 'write-blocked.invalid', `${x.method} ${x.name}`);
  const blocked = consoleLines.filter((l) => l.includes('cannot skip requests') && l.includes('write-blocked.invalid'));
  assert.ok(blocked.length >= nonGet.length, `${blocked.length} console lines for ${nonGet.length} blocked writes`);
  // No script error: the guard no longer calls a missing pm.execution.
  const scriptErrors = summary.run.failures.filter((f) => f.error && /skipRequest|execution/.test(f.error.message));
  assert.deepEqual(scriptErrors.map((f) => f.error.message), []);
  // GETs still ran against the API.
  assert.ok(hits.filter((x) => x.method === 'GET').length > 40);
});

test('on a runner without pm.execution the Getting started skips fail closed too (allowWrites "true")', async () => {
  const runOld = (presetCollectionVars) => {
    hits = [];
    const c = withoutExecution(structuredClone(collection));
    for (const v of c.variable) if (v.key in presetCollectionVars) v.value = presetCollectionVars[v.key];
    c.item = c.item.filter((f) => f.name === 'Getting started');
    const consoleLines = [];
    return new Promise((resolve, reject) => {
      newman
        .run({
          collection: c,
          envVar: [{ key: 'baseUrl', value: baseUrl }, { key: 'apiKey', value: 'local-test-key' }, { key: 'allowWrites', value: 'true' }],
          reporters: [],
          timeoutRequest: 10000,
        }, (err) => (err ? reject(err) : resolve({ hits: hits.slice(), consoleLines })))
        .on('console', (err, args) => consoleLines.push(args.messages.join(' ')));
    });
  };
  // Step 3 with a held draft must not create a second one; step 5 then deletes the held draft.
  const held = await runOld({ draftSigningRequestId: 'held-draft' });
  assert.equal(held.hits.filter((x) => x.method === 'POST').length, 0, 'step 3 created a draft while one was held');
  assert.ok(held.consoleLines.some((l) => l.includes('"3. Create a draft signing request"') && l.includes('write-blocked.invalid')));
  assert.ok(held.hits.some((x) => x.method === 'DELETE' && x.path === '/signing-requests/held-draft'));
});

test('the routes new in 01.46 are covered by the write guard', async () => {
  const names = (keys) => {
    const out = [];
    (function walk(items, folder) {
      for (const it of items) {
        if (Array.isArray(it.item)) walk(it.item, it.name);
        else if (folder !== 'Getting started' && it.request.url.path) {
          const k = `${it.request.method} /${it.request.url.path.map((s) => (s.startsWith(':') ? `{${s.slice(1)}}` : s)).join('/')}`;
          if (keys.includes(k)) out.push(it.name);
        }
      }
    })(collection.item, '');
    assert.equal(out.length, keys.length, keys.join(', '));
    return out;
  };
  const writes = ['PATCH /workspaces/{id}', 'POST /workspaces/{id}/webhooks/rotate-secret'];
  const { hits: h, consoleLines } = await run();
  for (const name of names(writes)) {
    assert.ok(consoleLines.some((l) => l.includes('Skipped') && l.includes(`"${name}"`)), `${name} was not skipped`);
  }
  assert.ok(!h.some((x) => x.method !== 'GET' && x.path.startsWith('/workspaces')), 'a workspace write reached the server');
  // The new read runs: the status list.
  assert.ok(h.some((x) => x.method === 'GET' && x.path === '/signing-requests/status'));
  // With allowWrites "true", the Workspaces folder writes do go through (the guard was the only stop).
  const on = await run({ folder: 'Workspaces', envVar: [{ key: 'allowWrites', value: 'true' }] });
  assert.ok(on.hits.some((x) => x.method === 'PATCH' && x.path.startsWith('/workspaces/')));
});
