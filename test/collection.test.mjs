import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import Ajv from 'ajv-draft-04';
import { build, cleanText, replaceEmails, isAccountWideWrite, BASE_URL } from '../scripts/build-collection.mjs';
import { FOLDERS, EXCLUDED_OPERATIONS } from '../scripts/folders.mjs';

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
// Notary operations the owner held back from the collection (2026-12-21). Written out here on
// purpose, independently of scripts/folders.mjs.
const NOTARY_HELD_BACK = [
  'GET /notaries', 'POST /notaries', 'GET /notaries/{id}', 'PATCH /notaries/{id}', 'POST /notaries/{id}/resend',
  'GET /company/notary-settings', 'PUT /company/notary-settings',
  'POST /workspaces/{id}/notaries/{notary_id}', 'DELETE /workspaces/{id}/notaries/{notary_id}',
  'POST /signing-requests/{id}/replace-notary',
];
const includedKeys = specKeys.filter((k) => !NOTARY_HELD_BACK.includes(k));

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
  assert.equal(buildInfo.operations, includedKeys.length);
  for (const k of includedKeys) assert.equal(seen.get(k), 1, `${k} appears ${seen.get(k) || 0} times`);
  assert.equal(seen.size, includedKeys.length);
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
    'PATCH /workspaces/{id}',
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
  assert.equal(listed.length, includedKeys.length);
  for (const k of listed) assert.ok(includedKeys.includes(k), k);
  // build-info.json (written by the build) agrees with the spec and with the collection.
  assert.equal(buildInfo.operations, includedKeys.length);
  const counts = Object.fromEntries(collection.item.map((f) => [f.name, f.item.length]));
  assert.deepEqual(buildInfo.folders, counts);
  const apiRequests = collection.item.slice(1).flatMap((f) => f.item).filter((i) => isApi(i.request));
  assert.equal(apiRequests.length, includedKeys.length);
});

// ---------------------------------------------------------------------------------------------
// API 01.46.01 refresh

const itemByKey = (k) => {
  const found = [...requests(collection.item)].find(({ folder, item }) => folder !== 'Getting started' && isApi(item.request) && keyOf(item.request) === k);
  assert.ok(found, `${k} is in the collection`);
  return found;
};

test('the collection is built from the current spec version', () => {
  assert.equal(buildInfo.spec_version, spec.info.version);
  assert.equal(collection.info.version, spec.info.version);
  assert.match(collection.info.description, new RegExp(`version ${spec.info.version.replace(/\./g, '\\.')}\\.`));
});

test('operations new in 01.46 sit in their folders, and nothing lands in the catch-all', async () => {
  const out = await build({ write: false, log: quiet });
  assert.deepEqual(out.unlisted, []);
  assert.ok(!collection.item.some((f) => f.name === 'New in this API version'));
  const where = {
    'GET /signing-requests/status': 'Signing requests',
    'GET /workspaces/{id}/webhooks/secret-status': 'Webhooks',
    'POST /workspaces/{id}/webhooks/rotate-secret': 'Webhooks',
  };
  for (const [k, folder] of Object.entries(where)) assert.equal(itemByKey(k).folder, folder, k);
  assert.equal(itemByKey('GET /signing-requests/status').item.request.url.query.find((q) => q.key === 'ids').value, '{{signingRequestId}}');
});

test('notary operations are held back: excluded by name, absent from the collection, and never mentioned', async () => {
  assert.deepEqual([...EXCLUDED_OPERATIONS].sort(), [...NOTARY_HELD_BACK].sort());
  for (const k of NOTARY_HELD_BACK) assert.ok(specKeys.includes(k), `${k} is in the spec (the exclusion list matches the spec)`);
  const out = await build({ write: false, log: quiet });
  assert.deepEqual(out.unlisted, []);
  assert.equal(buildInfo.excluded_operations, NOTARY_HELD_BACK.length);
  assert.equal(buildInfo.operations + buildInfo.excluded_operations, specKeys.length);
  for (const { item } of requests(collection.item)) {
    if (!isApi(item.request)) continue;
    assert.ok(!NOTARY_HELD_BACK.includes(keyOf(item.request)), keyOf(item.request));
    assert.doesNotMatch(item.request.url.raw, /notar/i, item.name);
  }
  assert.ok(!collection.item.some((f) => /notar/i.test(f.name)));
  for (const k of ['notaryId', 'notaryEmail', 'idempotencyKey']) assert.equal(collection.variable.find((v) => v.key === k), undefined, k);
  // Text written for this collection never mentions notaries.
  const authored = [
    collection.info.description,
    environment.description,
    ...collection.item.map((f) => f.description),
    ...collection.variable.map((v) => v.description),
    fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'docs/workspace-overview.md'), 'utf8'),
  ];
  for (const t of authored) assert.doesNotMatch(t || '', /notar/i);
  // Nor does anything the spec contributes to the operations that stay (descriptions, query
  // parameters, saved examples, sample bodies).
  const all = JSON.stringify(collection);
  assert.doesNotMatch(all, /notar/i, (all.match(/.{0,80}notar.{0,80}/i) || [''])[0]);
  assert.doesNotMatch(JSON.stringify(environment), /notar/i);
});

// The account-wide operations of the changelog's v1.45.1 entry, plus the two later operations the
// spec documents with 403 PROTECTED_KEY_REQUIRED (template copy). Held-back notary operations are not in the collection.
const ADMIN_KEY_ALWAYS = [
  'POST /workspaces',
  'PUT /company', 'PATCH /company', 'POST /company/logo', 'DELETE /company/logo', 'GET /company/settings', 'PUT /company/settings',
  'GET /company/email-templates', 'PUT /company/email-templates/{email_type}', 'DELETE /company/email-templates/{email_type}',
  'GET /company/signer-terms', 'PUT /company/signer-terms/{language}', 'DELETE /company/signer-terms/{language}',
  'GET /company/domains', 'POST /company/domains', 'GET /company/domains/{id}', 'DELETE /company/domains/{id}',
  'POST /company/domains/{id}/verify-ownership', 'POST /company/domains/{id}/verify-dns',
  'POST /company/domains/{id}/finalize', 'POST /company/domains/{id}/set-primary',
  'POST /webhooks/rotate-secret', 'GET /webhooks/secret-status',
  'POST /templates/{id}/copy',
];
const ADMIN_KEY_SEAL_SWAP = ['PATCH /signing-requests/{id}'];
const ADMIN_KEY_COMPANY_WEBHOOK = ['GET /webhooks', 'POST /webhooks', 'GET /webhooks/{id}', 'PUT /webhooks/{id}', 'DELETE /webhooks/{id}', 'POST /webhooks/{id}/test'];

test('every account-wide request says it needs the account admin API key', () => {
  for (const k of ADMIN_KEY_ALWAYS) {
    const d = itemByKey(k).item.request.description;
    assert.match(d, /needs the account admin API key/, k);
    assert.match(d, /403 PROTECTED_KEY_REQUIRED/, k);
  }
  for (const k of ADMIN_KEY_COMPANY_WEBHOOK) {
    const d = itemByKey(k).item.request.description;
    assert.match(d, /company webhook/i, k);
    assert.match(d, /needs the account admin API key/, k);
    assert.match(d, /403 PROTECTED_KEY_REQUIRED/, k);
    assert.match(d, /`workspace_id`/, k);
  }
  for (const k of ADMIN_KEY_SEAL_SWAP) {
    const d = itemByKey(k).item.request.description;
    assert.match(d, /seal swap/, k);
    assert.match(d, /`swap_to_seal_id`/, k);
    assert.match(d, /needs the account admin API key/, k);
    assert.match(d, /403 PROTECTED_KEY_REQUIRED/, k);
  }
  assert.ok(JSON.stringify(spec.paths['/signing-requests/{id}'].patch).includes('swap_to_seal_id'), 'the spec names swap_to_seal_id');
  const company = itemByKey('GET /company').item.request.description;
  assert.match(company, /account admin API key/);
  assert.match(company, /only `id`, `name` and `language`/);
  // No other request carries the note.
  const noted = new Set([...ADMIN_KEY_ALWAYS, ...ADMIN_KEY_COMPANY_WEBHOOK, ...ADMIN_KEY_SEAL_SWAP]);
  for (const { folder, item } of requests(collection.item)) {
    if (folder === 'Getting started' || !isApi(item.request)) continue;
    const k = keyOf(item.request);
    assert.equal(/needs the account admin API key/.test(item.request.description), noted.has(k), k);
  }
  // Exhaustive against the spec: every operation documented with PROTECTED_KEY_REQUIRED is noted.
  for (const k of includedKeys) {
    const [m, p] = k.split(' ');
    if (!JSON.stringify(spec.paths[p][m.toLowerCase()]).includes('PROTECTED_KEY_REQUIRED')) continue;
    assert.ok(noted.has(k), `${k} documents PROTECTED_KEY_REQUIRED but has no note`);
  }
});

test('the two key kinds are explained in the collection, the overview and the environment, with one auth scheme', () => {
  const overview = fs.readFileSync(path.join(ROOT, 'docs/workspace-overview.md'), 'utf8');
  for (const [where, text] of [['collection', collection.info.description], ['overview', overview], ['environment', environment.description]]) {
    assert.equal(typeof text, 'string', where);
    assert.match(text, /account admin API key/, where);
    assert.match(text, /protected workspace/, where);
    assert.match(text, /403 PROTECTED_KEY_REQUIRED/, where);
  }
  assert.equal(collection.auth.type, 'apikey');
  for (const { item } of requests(collection.item)) if (isApi(item.request)) assert.equal(item.request.auth, undefined);
});

test('polling guidance: webhooks or the status list, and READ_LIMIT_EXCEEDED is never retried', () => {
  const gs = collection.item.find((f) => f.name === 'Getting started');
  for (const [where, text] of [['collection', collection.info.description], ['Getting started', gs.description]]) {
    assert.match(text, /webhooks/i, where);
    assert.match(text, /`GET \/signing-requests\/status`/, where);
    assert.match(text, /429 READ_LIMIT_EXCEEDED/, where);
    assert.match(text, /[Dd]o not retry|[Nn]ever retry/, where);
    // The daily allowance is counted separately on the two read routes; the status list has its own limit.
    assert.match(text, /`GET \/signing-requests\/\{id\}`/, where);
    assert.match(text, /separately/, where);
    assert.match(text, /`GET \/signing-requests\/\{id\}\/users`/, where);
    assert.match(text, /60 calls per minute/, where);
  }
});

test('no sample secret value in any request header or body', () => {
  const SECRETISH = /(secret|password|token|api_?key|idempotency)/i;
  const ok = (v) => v === '' || /^\{\{[A-Za-z0-9$]+\}\}$/.test(v);
  const walkJson = (v, onPair, k = '') => {
    if (Array.isArray(v)) v.forEach((x) => walkJson(x, onPair, k));
    else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) walkJson(vv, onPair, kk);
    else onPair(k, v);
  };
  for (const { item } of requests(collection.item)) {
    if (!isApi(item.request)) continue;
    for (const r of [item.request, ...item.response.map((x) => x.originalRequest).filter(Boolean)]) {
      for (const h of r.header || []) if (SECRETISH.test(h.key)) assert.ok(ok(h.value), `${item.name} header ${h.key}=${h.value}`);
      if (!r.body || !r.body.raw) continue;
      walkJson(JSON.parse(r.body.raw), (k, v) => {
        if (!SECRETISH.test(k) || typeof v !== 'string' || /^(key_type)$/.test(k)) return;
        assert.ok(ok(v), `${item.name} body ${k}=${v}`);
      });
    }
  }
});

test('the download note explains the 409 of a document still being produced, without notary codes', () => {
  const d = itemByKey('GET /signing-requests/{id}/download').item.request.description;
  const note = d.split('\n\n')[0];
  assert.match(note, /409/);
  assert.match(note, /`no_document_available`/);
  assert.match(note, /still being (produced|generated)/);
  assert.match(note, /retry shortly/);
  assert.match(note, /not sent yet/);
  assert.doesNotMatch(note, /NOTAR|notar/);
  // The code the note names is one the spec documents for this operation.
  assert.ok(JSON.stringify(spec.paths['/signing-requests/{id}/download'].get.responses['409']).includes('no_document_available'));
});

test('List workspaces says which workspaces each key kind sees', () => {
  const d = itemByKey('GET /workspaces').item.request.description;
  assert.match(d, /account admin API key/);
  assert.match(d, /every workspace/);
  assert.match(d, /only (its|that key's) own workspace/);
});

test('an excluded operation that leaves the spec fails the build', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firma-postman-'));
  const older = structuredClone(spec);
  delete older.paths['/notaries/{id}/resend'];
  fs.writeFileSync(path.join(dir, 'openapi.json'), JSON.stringify(older));
  await assert.rejects(
    build({ specPath: path.join(dir, 'openapi.json'), write: false, log: quiet }),
    /POST \/notaries\/\{id\}\/resend is in EXCLUDED_OPERATIONS \(scripts\/folders\.mjs\) but is not in the spec/,
  );
  fs.unlinkSync(path.join(dir, 'openapi.json'));
  fs.rmdirSync(dir);
});

// ---------------------------------------------------------------------------------------------
// Regression against the 01.45.00 build (commit 16f52f7, the reviewed collection before this
// refresh): no example body may lose a key or turn real fields into a {} or [] placeholder.

// Differences that come from the spec itself between 01.45.00 and 01.46.01, each checked by hand.
const SPEC_CHANGED = [
  // v1.45.1: the reminder examples' date keys now match the API (created_at, updated_at).
  'Templates/List template reminders [200 OK: Template reminders retrieved successfully][0].created_date missing',
  'Templates/List template reminders [200 OK: Template reminders retrieved successfully][0].updated_date missing',
  'Signing requests/List signing request reminders [200 OK: Signing request reminders retrieved successfully][0].date_created missing',
  'Signing requests/List signing request reminders [200 OK: Signing request reminders retrieved successfully][0].date_changed missing',
  // v1.45.1: the two JWT revoke examples now match the API (no revoked_at).
  'Embedding (JWT)/Revoke a template editor token [200 OK: JWT revoked successfully].revoked_at missing',
  'Embedding (JWT)/Revoke a signing request editor token [200 OK: JWT revoked successfully].revoked_at missing',
  // 01.46: the create-and-send 500 has its own schema (error, code, signing_request_id) instead of Error.
  'Signing requests/Create and send a signing request [500 Internal Server Error].errors missing',
  'Signing requests/Create and send a signing request [500 Internal Server Error].message missing',
  'Signing requests/Create and send a signing request [500 Internal Server Error].details missing',
];

function lostFields(o, n, p, out) {
  const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (plain(o)) {
    if (!plain(n)) return out.push(`${p} not an object`);
    if (Object.keys(o).length && !Object.keys(n).length) return out.push(`${p} became {}`);
    for (const k of Object.keys(o)) {
      if (!(k in n)) out.push(`${p}.${k} missing`);
      else lostFields(o[k], n[k], `${p}.${k}`, out);
    }
  } else if (Array.isArray(o)) {
    if (!Array.isArray(n)) return out.push(`${p} not an array`);
    if (o.length && !n.length) return out.push(`${p} became []`);
    if (o.length && n.length) lostFields(o[0], n[0], `${p}[0]`, out);
  }
}

test('no example body lost fields against the 01.45.00 build', () => {
  const baseline = JSON.parse(execFileSync('git', ['-C', ROOT, 'show', '16f52f7:collection/firma-api.postman_collection.json'], { maxBuffer: 1 << 26 }));
  const index = (c) => {
    const m = new Map();
    for (const g of c.item) for (const i of g.item) m.set(`${g.name}/${i.name}`, i);
    return m;
  };
  const parse = (t) => {
    try { return JSON.parse(t); } catch { return undefined; }
  };
  const oldItems = index(baseline);
  const newItems = index(collection);
  const lost = [];
  let compared = 0;
  for (const [k, oi] of oldItems) {
    const ni = newItems.get(k);
    if (!ni) continue;
    const ob = oi.request.body && parse(oi.request.body.raw);
    const nb = ni.request.body && parse(ni.request.body.raw);
    if (ob !== undefined && nb !== undefined) { lostFields(ob, nb, `${k} [request]`, lost); compared++; }
    for (const r of oi.response) {
      const nr = ni.response.find((x) => x.name === r.name);
      const a = parse(r.body);
      const b = nr && parse(nr.body);
      if (a !== undefined && b !== undefined) { lostFields(a, b, `${k} [${r.name}]`, lost); compared++; }
    }
  }
  assert.ok(compared > 300, `compared ${compared} bodies`);
  assert.deepEqual(lost.filter((l) => !SPEC_CHANGED.includes(l)), []);
});

test('ordinary recipients and fields keep their properties in the example bodies', () => {
  const body = (k, code) => JSON.parse(itemByKey(k).item.response.find((r) => r.code === code).body);
  const template = body('GET /templates/{id}', 200);
  for (const f of ['id', 'first_name', 'last_name', 'email', 'designation', 'order']) assert.ok(f in template.recipients[0], `template recipient ${f}`);
  const draft = body('POST /signing-requests', 201);
  for (const f of ['id', 'first_name', 'last_name', 'email', 'designation', 'order']) assert.ok(f in draft.recipients[0], `draft recipient ${f}`);
  for (const f of ['id', 'type', 'recipient_id', 'page_number', 'x_position', 'y_position', 'width', 'height']) assert.ok(f in draft.fields[0], `draft field ${f}`);
  const gs = collection.item[0].item;
  assert.ok('first_name' in JSON.parse(gs[1].response[0].body).recipients[0]);
  assert.ok('type' in JSON.parse(gs[2].response.find((r) => r.code === 201).body).fields[0]);
});

test('notary-only refusal reasons and the notary-only download answers are not in the collection', () => {
  const all = JSON.stringify(collection);
  for (const v of ['paused_by_firma', 'not_set_up', 'same_notary', 'not_suspended', 'not_assigned_to_workspace', 'request_not_sent']) {
    assert.ok(!all.includes(v), v);
  }
  // `suspended` is an ordinary word, so check it only as a `reason` value in every body.
  const reasons = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'reason') reasons.push(x); walk(x); }
  };
  for (const { item } of requests(collection.item)) {
    for (const r of item.response) { try { walk(JSON.parse(r.body)); } catch { /* not JSON */ } }
    if (item.request.body && item.request.body.raw) { try { walk(JSON.parse(item.request.body.raw)); } catch { /* not JSON */ } }
  }
  // Every value of the spec's notary refusal reason enum, `suspended` included.
  const notaryReasons = spec.components.schemas.NotaryRefusalReason.enum;
  assert.ok(notaryReasons.includes('paused_by_firma') && notaryReasons.includes('suspended'));
  assert.ok(reasons.length > 0, 'ordinary reason fields (for example a cancel reason) are still walked');
  assert.deepEqual(reasons.filter((r) => notaryReasons.includes(r)), []);
  const download = itemByKey('GET /signing-requests/{id}/download').item;
  assert.deepEqual(download.response.filter((r) => r.code === 400 || r.code === 403).map((r) => r.name), []);
});
