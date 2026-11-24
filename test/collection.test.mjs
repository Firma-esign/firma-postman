import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv-draft-04';
import { build, cleanText, replaceExampleEmails, BASE_URL } from '../scripts/build-collection.mjs';
import { FOLDERS } from '../scripts/folders.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'spec/openapi.json'), 'utf8'));
const docsPages = JSON.parse(fs.readFileSync(path.join(ROOT, 'spec/docs-pages.json'), 'utf8')).pages;
const quiet = { warn: () => {} };

const { collection, environment } = await build({ write: false, log: quiet });

function* requests(items, folder = '') {
  for (const it of items) {
    if (Array.isArray(it.item)) yield* requests(it.item, it.name);
    else yield { folder, item: it };
  }
}
const keyOf = (req) =>
  `${req.method} /${req.url.path.map((s) => (s.startsWith(':') ? `{${s.slice(1)}}` : s)).join('/')}`;

const specKeys = [];
for (const [p, ops] of Object.entries(spec.paths))
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) if (ops[m]) specKeys.push(`${m.toUpperCase()} ${p}`);

test('the committed collection file equals a fresh build (rebuild is deterministic)', async () => {
  const again = await build({ write: false, log: quiet });
  assert.deepEqual(again.collection, collection);
  const onDisk = JSON.parse(fs.readFileSync(path.join(ROOT, 'collection/firma-api.postman_collection.json'), 'utf8'));
  assert.deepEqual(onDisk, collection);
});

test('every spec operation appears exactly once outside Getting started', () => {
  const seen = new Map();
  for (const { folder, item } of requests(collection.item)) {
    if (folder === 'Getting started') continue;
    const k = keyOf(item.request);
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  assert.equal(specKeys.length, 124);
  for (const k of specKeys) assert.equal(seen.get(k), 1, `${k} appears ${seen.get(k) || 0} times`);
  assert.equal(seen.size, specKeys.length);
});

test('folders follow the learning order', () => {
  assert.deepEqual(
    collection.item.map((f) => f.name),
    [
      'Getting started',
      'Templates',
      'Signing requests',
      'Documents upload',
      'Webhooks',
      'Workspaces',
      'Company',
      'Email and domains',
      'Seals',
      'Signer terms',
      'Custom fields',
      'Embedding (JWT)',
    ],
  );
});

test('Getting started walks list, get, create draft, read back, delete, with test scripts', () => {
  const gs = collection.item[0].item;
  assert.deepEqual(
    gs.map((i) => `${keyOf(i.request)}`),
    [
      'GET /templates',
      'GET /templates/{id}',
      'POST /signing-requests',
      'GET /signing-requests/{id}',
      'DELETE /signing-requests/{id}',
    ],
  );
  for (const i of gs) {
    const tests = (i.event || []).find((e) => e.listen === 'test');
    assert.ok(tests, `${i.name} has a test script`);
    assert.match(tests.script.exec.join('\n'), /pm\.response\.to\.have\.status\(20[01]\)/);
  }
  assert.match(gs[0].event[0].script.exec.join('\n'), /collectionVariables\.set\('templateId'/);
  assert.match(gs[2].event[0].script.exec.join('\n'), /collectionVariables\.set\('draftSigningRequestId'/);
  assert.equal(JSON.parse(gs[2].request.body.raw).template_id, '{{templateId}}');
  assert.equal(Object.keys(JSON.parse(gs[2].request.body.raw)).sort().join(','), 'name,template_id');
  for (const i of [gs[3], gs[4]]) {
    assert.equal(i.request.url.variable.find((v) => v.key === 'id').value, '{{draftSigningRequestId}}');
  }
  const pre = gs[4].event.find((e) => e.listen === 'prerequest');
  assert.match(pre.script.exec.join('\n'), /skipRequest/);
  // Nothing in Getting started can send.
  for (const i of gs) assert.doesNotMatch(i.request.url.path.join('/'), /send/);
});

test('auth is one collection-level API key in the Authorization header, inherited everywhere', () => {
  assert.equal(collection.auth.type, 'apikey');
  const kv = Object.fromEntries(collection.auth.apikey.map((e) => [e.key, e.value]));
  assert.deepEqual(kv, { key: 'Authorization', value: '{{apiKey}}', in: 'header' });
  for (const { item } of requests(collection.item)) {
    assert.equal(item.request.auth, undefined, `${item.name} overrides auth`);
    for (const h of item.request.header || []) assert.notEqual(h.key.toLowerCase(), 'authorization');
  }
  assert.equal(collection.variable.find((v) => v.key === 'baseUrl').value, BASE_URL);
  assert.equal(collection.variable.find((v) => v.key === 'apiKey'), undefined);
});

test('environment holds baseUrl and an empty secret apiKey only', () => {
  assert.equal(environment.name, 'Firma (production)');
  assert.deepEqual(
    environment.values.map((v) => [v.key, v.value, v.type]),
    [
      ['baseUrl', BASE_URL, 'default'],
      ['apiKey', '', 'secret'],
    ],
  );
});

test('the send requests state the uncertain-outcome and no-double-send rules', () => {
  for (const k of ['POST /signing-requests/create-and-send', 'POST /signing-requests/{id}/send']) {
    const { item } = [...requests(collection.item)].find(({ item }) => keyOf(item.request) === k);
    const d = item.request.description;
    assert.match(d, /may have been created and sent anyway\. Do not send it again/);
    assert.match(d, /List signing requests/);
    assert.match(d, /a retry can never send it a second time/);
    assert.match(d, /SEND_EFFECTS_EXIST/);
  }
});

test('no request body sends to an example.com address', () => {
  for (const { item } of requests(collection.item)) {
    const bodies = [item.request.body, ...item.response.map((r) => r.originalRequest && r.originalRequest.body)];
    for (const b of bodies) {
      if (b && b.raw) assert.doesNotMatch(b.raw, /@example\.com/, item.name);
    }
  }
  assert.equal(replaceExampleEmails('{"a":"x@example.com","b":"y@example.com","c":"x@example.com"}'),
    '{"a":"{{recipientEmail}}","b":"{{recipientEmail2}}","c":"{{recipientEmail}}"}');
});

test('docs links are unique and exist in the docs sitemap snapshot', () => {
  const links = [];
  for (const { folder, item } of requests(collection.item)) {
    if (folder === 'Getting started') continue;
    const m = item.request.description.match(/API reference: (\S+)/);
    assert.ok(m, `${item.name} has a docs link`);
    links.push(m[1]);
  }
  assert.equal(new Set(links).size, links.length);
  for (const l of links) assert.ok(docsPages.includes(l), l);
});

test('no Bearer prefix and no em or en dashes in any shipped text', () => {
  const files = [
    'collection/firma-api.postman_collection.json',
    'environments/firma-production.postman_environment.json',
    'README.md',
    'docs/workspace-overview.md',
    'docs/publishing-guide.md',
  ];
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(text, /Bearer/, `${f} mentions Bearer`);
    assert.doesNotMatch(text, /[\u2013\u2014]/, `${f} has an em or en dash`);
  }
  assert.equal(cleanText('a \u2014 b \u2013 c 1\u20135'), 'a, b, c 1-5');
});

test('schema validation rejects a broken collection (negative control)', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'schema/collection-v2.1.0.json'), 'utf8'));
  const validate = new Ajv({ allErrors: true, strict: false, validateFormats: false }).compile(schema);
  assert.equal(validate(collection), true, JSON.stringify(validate.errors));
  const broken = structuredClone(collection);
  delete broken.info;
  broken.item[0].item[0].request = 42;
  assert.equal(validate(broken), false);
});

test('a newer spec with an unlisted operation still builds, into "New in this API version"', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firma-postman-'));
  const newer = structuredClone(spec);
  newer.paths['/brand-new-thing'] = { get: { summary: 'Get a brand new thing', tags: ['Company'], responses: { 200: { description: 'OK' } } } };
  fs.writeFileSync(path.join(dir, 'openapi.json'), JSON.stringify(newer));
  const warnings = [];
  const out = await build({ specPath: path.join(dir, 'openapi.json'), write: false, log: { warn: (m) => warnings.push(m) } });
  const last = out.collection.item.at(-1);
  assert.equal(last.name, 'New in this API version');
  assert.deepEqual(last.item.map((i) => keyOf(i.request)), ['GET /brand-new-thing']);
  assert.ok(warnings.some((w) => w.includes('GET /brand-new-thing is not in scripts/folders.mjs')));
  fs.unlinkSync(path.join(dir, 'openapi.json'));
  fs.rmdirSync(dir);
});

test('a spec that drops a listed operation fails the build', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firma-postman-'));
  const older = structuredClone(spec);
  delete older.paths['/seals/{id}/access-log'];
  fs.writeFileSync(path.join(dir, 'openapi.json'), JSON.stringify(older));
  await assert.rejects(
    build({ specPath: path.join(dir, 'openapi.json'), write: false, log: quiet }),
    /GET \/seals\/\{id\}\/access-log is listed in scripts\/folders\.mjs but is not in the spec/,
  );
  fs.unlinkSync(path.join(dir, 'openapi.json'));
  fs.rmdirSync(dir);
});

test('folders.mjs lists 124 operations, all in the spec', () => {
  const listed = FOLDERS.flatMap((f) => f.ops.map(([k]) => k));
  assert.equal(listed.length, 124);
  for (const k of listed) assert.ok(specKeys.includes(k), k);
});
