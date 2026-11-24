import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv-draft-04';
import { build, cleanText, replaceEmails, isAccountWideWrite, BASE_URL } from '../scripts/build-collection.mjs';
import { FOLDERS } from '../scripts/folders.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'spec/openapi.json'), 'utf8'));
const docsPages = JSON.parse(fs.readFileSync(path.join(ROOT, 'spec/docs-pages.json'), 'utf8')).pages;
const quiet = { warn: () => {} };

const { collection, environment } = await build({ write: false, log: quiet });
const buildInfo = JSON.parse(fs.readFileSync(path.join(ROOT, 'spec/build-info.json'), 'utf8'));

function* requests(items, folder = '') {
  for (const it of items) {
    if (Array.isArray(it.item)) yield* requests(it.item, it.name);
    else yield { folder, item: it };
  }
}
const keyOf = (req) =>
  `${req.method} /${req.url.path.map((s) => (s.startsWith(':') ? `{${s.slice(1)}}` : s)).join('/')}`;
// Requests to the Firma API (the byte upload goes to the presigned storage URL instead).
const isApi = (req) => req.url.raw.startsWith('{{baseUrl}}');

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
    if (folder === 'Getting started' || !isApi(item.request)) continue;
    const k = keyOf(item.request);
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  assert.equal(buildInfo.operations, specKeys.length);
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
  const script = (i, listen) => (i.event || []).find((e) => e.listen === listen).script.exec.join('\n');
  assert.match(script(gs[0], 'test'), /collectionVariables\.set\('gettingStartedTemplateId'/);
  assert.match(script(gs[2], 'test'), /collectionVariables\.set\('draftSigningRequestId'/);
  assert.match(script(gs[2], 'prerequest'), /skipRequest/);
  assert.match(script(gs[4], 'test'), /if \(pm\.response\.code === 200\)/);
  assert.equal(JSON.parse(gs[2].request.body.raw).template_id, '{{gettingStartedTemplateId}}');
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
    if (!isApi(item.request)) {
      // The byte upload to the presigned URL must not carry the API key.
      assert.deepEqual(item.request.auth, { type: 'noauth' }, `${item.name} must use No Auth`);
      continue;
    }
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

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

test('no literal email address in any request body, query or saved-example originalRequest', () => {
  let checked = 0;
  for (const { item } of requests(collection.item)) {
    const reqs = [item.request, ...item.response.map((r) => r.originalRequest).filter(Boolean)];
    for (const r of reqs) {
      const b = r.body || {};
      const texts = [
        b.raw,
        ...(b.formdata || []).map((f) => f.value),
        ...(b.urlencoded || []).map((f) => f.value),
        ...((r.url && r.url.query) || []).map((q) => q.value),
        ...((r.url && r.url.variable) || []).map((v) => v.value),
      ].filter((t) => typeof t === 'string');
      for (const t of texts) {
        checked++;
        assert.doesNotMatch(t, EMAIL, `${item.name}: ${t.match(EMAIL) && t.match(EMAIL)[0]}`);
      }
    }
  }
  assert.ok(checked > 100);
  assert.equal(
    replaceEmails('{"a":"x@example.com","b":"jane@acme.com","c":"x@example.com","d":"{{recipientEmail}}"}'),
    '{"a":"{{recipientEmail}}","b":"{{recipientEmail2}}","c":"{{recipientEmail}}","d":"{{recipientEmail}}"}',
  );
});

test('company updates never set the account owner email', () => {
  for (const k of ['PUT /company', 'PATCH /company']) {
    const { item } = [...requests(collection.item)].find(({ item }) => isApi(item.request) && keyOf(item.request) === k);
    for (const r of [item.request, ...item.response.map((x) => x.originalRequest)]) {
      if (r.body && r.body.raw) assert.equal(JSON.parse(r.body.raw).account_owner_email, undefined, `${k} ${item.name}`);
    }
  }
});

test('a collection-level guard skips every write outside Getting started unless allowWrites is "true"', () => {
  const pre = (collection.event || []).find((e) => e.listen === 'prerequest');
  assert.ok(pre, 'collection has a pre-request script');
  const code = pre.script.exec.join('\n');
  assert.match(code, /pm\.execution\.skipRequest\(\)/);
  assert.match(code, /allowWrites/);
  assert.match(code, /'Getting started'/);
  assert.match(code, /console\.log\(/);
  const v = collection.variable.find((x) => x.key === 'allowWrites');
  assert.ok(v, 'allowWrites collection variable');
  assert.equal(v.value, '');
  assert.match(collection.info.description, /Never run the whole collection/);
  assert.match(collection.info.description, /allowWrites/);
});

test('every script that skips fails closed when the runner has no pm.execution', () => {
  // Collect every script in the collection (collection, folders, requests).
  const scripts = [];
  (function walk(node, where) {
    for (const e of node.event || []) scripts.push({ where: `${where} (${e.listen})`, code: e.script.exec.join('\n') });
    for (const child of node.item || []) walk(child, child.name);
  })(collection, 'collection');
  const skipping = scripts.filter((s) => /skipRequest/.test(s.code));
  // The collection guard plus Getting started steps 3 and 5.
  assert.deepEqual(skipping.map((s) => s.where).sort(), [
    '3. Create a draft signing request (prerequest)',
    '5. Delete the draft (prerequest)',
    'collection (prerequest)',
  ]);
  for (const s of scripts) {
    // pm.execution is only ever read behind a presence check.
    const uses = s.code.match(/pm\.execution\.[A-Za-z]+/g) || [];
    for (const u of uses) {
      assert.ok(['pm.execution.location', 'pm.execution.skipRequest'].includes(u), `${s.where}: ${u}`);
    }
    if (!/skipRequest/.test(s.code)) continue;
    assert.match(s.code, /if \(pm\.execution && typeof pm\.execution\.skipRequest === 'function'\) \{\n\s*pm\.execution\.skipRequest\(\);\n\s*\} else \{/, s.where);
    assert.match(s.code, /pm\.request\.url\.update\('https:\/\/write-blocked\.invalid\/'\)/, s.where);
    assert.equal((s.code.match(/skipRequest\(\)/g) || []).length, 1, `${s.where}: one guarded call only`);
  }
  assert.match(collection.info.description, /newman 6\.1\.0 or later/);
});

test('Getting started uses its own template variable; the shared templateId stays empty', () => {
  const gs = collection.item[0].item;
  for (const i of gs) {
    for (const e of i.event || []) assert.doesNotMatch(e.script.exec.join('\n'), /set\('templateId'/, i.name);
  }
  assert.equal(gs[1].request.url.variable.find((v) => v.key === 'id').value, '{{gettingStartedTemplateId}}');
  for (const r of gs[1].response) assert.equal(r.originalRequest.url.variable.find((v) => v.key === 'id').value, '{{gettingStartedTemplateId}}');
  assert.equal(JSON.parse(gs[2].request.body.raw).template_id, '{{gettingStartedTemplateId}}');
  assert.equal(collection.variable.find((v) => v.key === 'templateId').value, '');
  assert.ok(collection.variable.find((v) => v.key === 'gettingStartedTemplateId'));
});

test('every account-wide write says it changes the live account', () => {
  const must = [
    'PATCH /company', 'PUT /company', 'PUT /company/settings', 'POST /company/logo', 'DELETE /company/logo',
    'PUT /company/email-templates/{email_type}', 'DELETE /company/email-templates/{email_type}',
    'PUT /company/signer-terms/{language}', 'DELETE /company/signer-terms/{language}',
    'PUT /workspace/{workspace_id}/settings', 'PUT /workspace/{workspace_id}/email-templates/{email_type}',
    'PUT /workspace/{workspace_id}/signer-terms/{language}', 'POST /webhooks/rotate-secret',
    'POST /workspaces/{id}/webhooks/rotate-secret', 'POST /workspaces/{id}/api-key/regenerate',
    'POST /workspaces/{id}/api-key/expire', 'POST /workspaces/{id}/logo', 'DELETE /workspaces/{id}/logo',
  ];
  for (const k of must) assert.ok(isAccountWideWrite(k), k);
  let n = 0;
  for (const { folder, item } of requests(collection.item)) {
    if (folder === 'Getting started' || !isApi(item.request)) continue;
    const k = keyOf(item.request);
    const has = /^\*\*This request changes your live Firma account/.test(item.request.description);
    assert.equal(has, isAccountWideWrite(k), k);
    if (has) n++;
  }
  assert.ok(n >= must.length);
});

test('Documents upload: the POST stores upload_url and document_id; a No Auth PUT uploads the bytes', () => {
  const folder = collection.item.find((f) => f.name === 'Documents upload');
  const [post, put] = folder.item;
  const t = post.event.find((e) => e.listen === 'test').script.exec.join('\n');
  assert.match(t, /to\.have\.status\(201\)/);
  assert.match(t, /collectionVariables\.set\('uploadUrl', body\.upload_url\)/);
  assert.match(t, /collectionVariables\.set\('documentId', body\.document_id\)/);
  assert.equal(put.name, 'Upload the file bytes');
  assert.equal(put.request.method, 'PUT');
  assert.equal(put.request.url.raw, '{{uploadUrl}}');
  assert.deepEqual(put.request.auth, { type: 'noauth' });
  assert.equal(put.request.body.mode, 'file');
  const ct = put.request.header.find((h) => h.key === 'Content-Type').value;
  assert.equal(ct, JSON.parse(post.request.body.raw).content_type);
  assert.match(folder.description, /Upload the file bytes/);
  assert.match(folder.description, /`document_id`/);
  assert.ok(collection.variable.find((v) => v.key === 'uploadUrl'));
});

test('docs links are unique and exist in the docs sitemap snapshot', () => {
  const links = [];
  for (const { folder, item } of requests(collection.item)) {
    if (folder === 'Getting started' || !isApi(item.request)) continue;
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

test('folders.mjs lists every spec operation (counts come from the spec, not a constant)', () => {
  const listed = FOLDERS.flatMap((f) => f.ops.map(([k]) => k));
  assert.equal(listed.length, specKeys.length);
  for (const k of listed) assert.ok(specKeys.includes(k), k);
  // build-info.json (written by the build) agrees with the spec and with the collection.
  assert.equal(buildInfo.operations, specKeys.length);
  const counts = Object.fromEntries(collection.item.map((f) => [f.name, f.item.length]));
  assert.deepEqual(buildInfo.folders, counts);
  const apiRequests = collection.item.slice(1).flatMap((f) => f.item).filter((i) => isApi(i.request));
  assert.equal(apiRequests.length, specKeys.length);
});
