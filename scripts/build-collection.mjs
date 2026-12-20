#!/usr/bin/env node
// Builds the curated Firma Postman collection and environment from spec/openapi.json.
//
//   npm run fetch-spec   # optional: download the live openapi.json and the docs page list
//   npm run build        # writes collection/, environments/ and spec/build-info.json
//
// The raw conversion is done by openapi-to-postmanv2. This script then regroups the requests
// into the folders in scripts/folders.mjs, renames them, links their docs.firma.dev pages,
// points path variables at collection variables, adds the Getting started folder with test
// scripts, and makes the output deterministic (stable ids and seeded example values) so a
// rebuild from the same spec produces the same files.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { FOLDERS, EXCLUDED_OPERATIONS, pathVariableFor, COLLECTION_VARIABLES } from './folders.mjs';
import { makeResolver } from './examples.mjs';
import { withoutNotary, withoutNotarySpec } from './held-back.mjs';
import { stableId, jsonBody, prerequestEvent, testEvent } from './helpers.mjs';
import { gettingStartedFolder, WRITE_GUARD } from './getting-started.mjs';
import {
  BASE_URL,
  ACCOUNT_WIDE_LINE,
  OVERRIDES,
  COLLECTION_DESCRIPTION,
  ENVIRONMENT_DESCRIPTION,
  adminKeyNote,
  isAccountWideWrite,
} from './descriptions.mjs';

export { BASE_URL, isAccountWideWrite };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = path.join(ROOT, 'spec/openapi.json');
const DOCS_PAGES_PATH = path.join(ROOT, 'spec/docs-pages.json');
const OUT_COLLECTION = path.join(ROOT, 'collection/firma-api.postman_collection.json');
const OUT_ENVIRONMENT = path.join(ROOT, 'environments/firma-production.postman_environment.json');
const OUT_BUILD_INFO = path.join(ROOT, 'spec/build-info.json');

const DOCS = 'https://docs.firma.dev';
const NEW_FOLDER = 'New in this API version';

// The converter fills values that have no spec example with random fake data. Seeding
// Math.random keeps those values identical between builds.
function seedRandom(seed) {
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Firma docs style: no em or en dashes, and the API key never carries a "Bearer" prefix.
export function cleanText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\s+[\u2014\u2013]\s+/g, ', ')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/Bearer prefix is optional but not required\.?/gi, '')
    .replace(/\bBearer\s+/g, '');
}

function slugify(s) {
  return s
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ---------------------------------------------------------------------------------------------
// Docs links: only pages that exist in the docs sitemap snapshot (spec/docs-pages.json).

function makeDocsMatcher(pages) {
  const bySlug = new Map();
  for (const url of pages) bySlug.set(url.split('/').pop(), url);
  const used = new Set();
  const tokens = (s) => new Set(s.split('-').filter((t) => t && !['a', 'an', 'the', 'to', 's'].includes(t)));
  return function match(summary, tag) {
    const slug = slugify(summary);
    const exact = bySlug.get(slug);
    if (exact && !used.has(exact)) {
      used.add(exact);
      return exact;
    }
    const want = tokens(slug);
    const tagSlug = slugify(tag || '');
    let best = null;
    let bestScore = 0;
    for (const url of pages) {
      if (used.has(url)) continue;
      const have = tokens(url.split('/').pop());
      const inter = [...want].filter((t) => have.has(t)).length;
      let score = inter / new Set([...want, ...have]).size;
      // A page slug that is a shortened form of the summary (every page token is in it).
      if (have.size >= 3 && inter === have.size) score = Math.max(score, 0.5);
      if (url.includes(`/${tagSlug}/`)) score += 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = url;
      }
    }
    if (best && bestScore >= 0.5) {
      used.add(best);
      return best;
    }
    return null;
  };
}

// ---------------------------------------------------------------------------------------------
// Conversion

function convert(specText) {
  const require = createRequire(path.join(ROOT, 'package.json'));
  const Converter = require('openapi-to-postmanv2');
  const options = {
    folderStrategy: 'Tags',
    parametersResolution: 'Example',
    enableOptionalParameters: false,
    alwaysInheritAuthentication: true,
    includeAuthInfoInExample: false,
    stackLimit: 12,
  };
  return new Promise((resolve, reject) => {
    Converter.convert({ type: 'string', data: specText }, options, (err, res) => {
      if (err) return reject(err);
      if (!res.result) return reject(new Error(`Conversion failed: ${res.reason}`));
      resolve(res.output[0].data);
    });
  });
}

function* walk(items) {
  for (const it of items) {
    if (Array.isArray(it.item)) yield* walk(it.item);
    else yield it;
  }
}

function opKey(method, urlPath) {
  const p = '/' + urlPath.map((seg) => (seg.startsWith(':') ? `{${seg.slice(1)}}` : seg)).join('/');
  return `${method.toUpperCase()} ${p}`;
}

// Replace every distinct literal email address in a request body (any domain, not only
// example.com) with a variable, so that no request in a public collection emails an address
// the user did not choose. The variables are empty, so an unedited request fails validation.
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
export function replaceEmails(raw) {
  if (typeof raw !== 'string') return raw;
  const seen = new Map();
  return raw.replace(EMAIL_RE, (m) => {
    if (!seen.has(m)) seen.set(m, seen.size === 0 ? '{{recipientEmail}}' : `{{recipientEmail${seen.size + 1}}}`);
    return seen.get(m);
  });
}

// Body keys never sent from the collection. `account_owner_email` is where Firma sends the
// account owner's notifications (decline fallback, identity changes, daily summary): a sample
// value would redirect them, and a variable would point them at a signer.
const DROPPED_BODY_KEYS = new Set(['account_owner_email']);
function scrubBody(value) {
  if (Array.isArray(value)) return value.map(scrubBody);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!DROPPED_BODY_KEYS.has(k)) out[k] = scrubBody(v);
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// Item construction

function buildDescription({ summary, specDescription, docsUrl, note, accountWide, keyNote }) {
  const parts = [];
  if (accountWide) parts.push(ACCOUNT_WIDE_LINE);
  if (keyNote) parts.push(keyNote);
  if (note) parts.push(note);
  const d = cleanText(specDescription || '').trim();
  if (d && d !== summary) parts.push(d);
  if (docsUrl) parts.push(`API reference: ${docsUrl}`);
  return parts.join('\n\n');
}

const STATUS_TEXT = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 207: 'Multi-Status',
  400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 409: 'Conflict', 410: 'Gone', 413: 'Payload Too Large', 415: 'Unsupported Media Type',
  422: 'Unprocessable Entity', 423: 'Locked', 429: 'Too Many Requests', 500: 'Internal Server Error',
  502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
};

function withRaw(url) {
  const enabled = (url.query || []).filter((q) => !q.disabled);
  const qs = enabled.length ? '?' + enabled.map((q) => `${q.key}=${q.value}`).join('&') : '';
  const { raw, ...rest } = url;
  return { raw: `${url.host.join('.')}/${url.path.join('/')}${qs}`, ...rest };
}

function stringValue(v) {
  if (v === null || v === undefined) return '';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function curateItem(raw, key, name, docsUrl, spec, resolver) {
  const [method, specPath] = key.split(' ');
  const pathItem = spec.paths[specPath];
  const op = pathItem[method.toLowerCase()];
  const override = OVERRIDES[key] || {};
  const req = structuredClone(raw.request);
  delete req.auth;
  delete req.name;
  req.description = buildDescription({
    summary: op.summary,
    specDescription: op.description,
    docsUrl,
    note: override.note,
    accountWide: isAccountWideWrite(key),
    keyNote: adminKeyNote(key),
  });

  const params = [...(pathItem.parameters || []), ...(op.parameters || [])].map((p) => resolver.deref(p));
  const paramOf = (where, name) => params.find((p) => p.in === where && p.name === name);

  // Path variables: collection variables where one fits, otherwise the spec example.
  const fixPathVars = (vars) => {
    for (const v of vars || []) {
      const varName = pathVariableFor(specPath, v.key);
      const p = paramOf('path', v.key);
      if (varName) v.value = `{{${varName}}}`;
      else if (p) v.value = stringValue(resolver.paramValue(p));
      if (v.description) v.description = cleanText(v.description);
      delete v.type;
    }
  };
  const fixQuery = (query) => {
    for (const q of query || []) {
      const p = paramOf('query', q.key);
      if (override.query && q.key in override.query) q.value = override.query[q.key];
      else if (p) q.value = stringValue(resolver.paramValue(p));
      if (q.description) q.description = cleanText(q.description);
    }
  };
  fixPathVars(req.url.variable);
  fixQuery(req.url.query);
  req.url = withRaw(req.url);
  for (const h of req.header || []) {
    if (override.headers && h.key in override.headers) h.value = override.headers[h.key];
    if (h.description) h.description = cleanText(h.description);
  }

  // Request body.
  let requestExamples = [];
  const rb = op.requestBody ? resolver.deref(op.requestBody) : null;
  if (override.body) {
    req.body = jsonBody(override.body);
  } else if (rb && rb.content && rb.content['application/json']) {
    requestExamples = resolver
      .mediaExamples(rb.content['application/json'])
      .map((ex) => ({ ...ex, value: scrubBody(ex.value) }));
    if (requestExamples.length) req.body = jsonBody(requestExamples[0].value);
  } else if (req.body && req.body.mode === 'formdata' && rb && rb.content) {
    const media = rb.content['multipart/form-data'] || Object.values(rb.content)[0];
    const schema = media && media.schema ? resolver.deref(media.schema) : null;
    for (const f of req.body.formdata || []) {
      if (f.type === 'file') continue;
      const prop = schema && schema.properties ? schema.properties[f.key] : null;
      f.value = prop ? stringValue(resolver.sample(prop)) : '';
      if (f.description) f.description = cleanText(f.description);
    }
    for (const f of req.body.formdata || []) if (f.description) f.description = cleanText(f.description);
  }
  // Whatever the source of the body, no literal email address survives.
  if (req.body && req.body.mode === 'raw') req.body.raw = replaceEmails(req.body.raw);
  for (const f of (req.body && (req.body.formdata || req.body.urlencoded)) || []) {
    if (typeof f.value === 'string') f.value = replaceEmails(f.value);
  }
  for (const q of req.url.query || []) if (typeof q.value === 'string') q.value = replaceEmails(q.value);

  // Saved example responses, one per documented status code (and per named example).
  const originalRequest = (body) => {
    const o = structuredClone(req);
    delete o.description;
    if (body !== undefined) o.body = jsonBody(body);
    return o;
  };
  const response = [];
  for (const [code, resIn] of Object.entries(op.responses || {})) {
    const res = resolver.deref(resIn);
    const numeric = Number(code);
    if (!Number.isInteger(numeric)) continue;
    const json = res.content && (res.content['application/json'] || null);
    const other = res.content && !json ? Object.keys(res.content)[0] : null;
    const examples = json ? resolver.mediaExamples(json) : [{ name: null, value: undefined }];
    examples.forEach((ex, i) => {
      const short = (res.description || '').length <= 70 && !/[`\n]/.test(res.description || '') ? res.description : '';
      const base = `${code} ${STATUS_TEXT[numeric] || ''}`.trim();
      const label = cleanText([base, ex.name || short].filter(Boolean).join(': '));
      response.push({
        id: stableId('response', key, code, String(i)),
        name: label,
        originalRequest: originalRequest(),
        status: STATUS_TEXT[numeric] || 'Status',
        code: numeric,
        _postman_previewlanguage: json ? 'json' : 'text',
        header: [{ key: 'Content-Type', value: json ? 'application/json' : other || 'text/plain' }],
        cookie: [],
        body: ex.value === undefined ? '' : JSON.stringify(ex.value, null, 2),
      });
    });
  }
  // Extra request examples documented in the spec (the first one is the request body).
  const success = response.find((r) => r.code >= 200 && r.code < 300);
  requestExamples.slice(1).forEach((ex, i) => {
    const r = structuredClone(success || { status: 'OK', code: 200, header: [], cookie: [], body: '' });
    r.id = stableId('request-example', key, String(i));
    r.name = cleanText(`Request example: ${ex.name}`);
    r.originalRequest = originalRequest(ex.value);
    r.originalRequest.body.raw = replaceEmails(r.originalRequest.body.raw);
    response.push(r);
  });

  return { id: stableId('request', key), name, request: req, response };
}

// Documents upload is two calls: POST /documents (Firma API, API key) answers a presigned
// `upload_url`; the file bytes then go to that URL with a PUT that must not carry the API key
// (send-safety rule 5), so that request sets No Auth instead of inheriting the collection auth.
function addUploadBytesStep(folder) {
  if (!folder) return;
  const post = folder.item.find((i) => i.request.method === 'POST' && i.request.url.path.join('/') === 'documents');
  if (!post) return;
  let contentType = 'application/pdf';
  try {
    contentType = JSON.parse(post.request.body.raw).content_type || contentType;
  } catch {
    // keep the default
  }
  post.event = [
    testEvent([
      "pm.test('Status is 201', () => pm.response.to.have.status(201));",
      'const body = pm.response.json();',
      "pm.test('Returns upload_url and document_id', () => { pm.expect(body.upload_url).to.be.a('string').and.not.empty; pm.expect(body.document_id).to.be.a('string').and.not.empty; });",
      'if (body && body.upload_url && body.document_id) {',
      "  pm.collectionVariables.set('uploadUrl', body.upload_url);",
      "  pm.collectionVariables.set('documentId', body.document_id);",
      '}',
    ]),
  ];
  post.request.description =
    'Step 1 of 2. The test script saves `upload_url` in `uploadUrl` and `document_id` in `documentId`; then send **Upload the file bytes**. `content_type` here must match the file you upload.\n\n' +
    post.request.description;
  folder.item.push({
    id: stableId('request', 'PUT {{uploadUrl}}'),
    name: 'Upload the file bytes',
    request: {
      auth: { type: 'noauth' },
      method: 'PUT',
      header: [{ key: 'Content-Type', value: contentType }],
      body: { mode: 'file', file: { src: '' } },
      url: { raw: '{{uploadUrl}}', host: ['{{uploadUrl}}'] },
      description: [
        `Step 2 of 2. Uploads the file to the presigned \`upload_url\` saved by **Upload a document** (valid for one hour). Choose the file under **Body > binary**; its type must match the \`content_type\` you sent (\`Content-Type\` here is \`${contentType}\`; change both for a DOCX).`,
        '',
        'This request uses **No Auth** on purpose: the upload URL carries its own token, and your Firma API key must never be sent to it.',
        '',
        'Next: create the signing request or template with `"document_id": "{{documentId}}"` (or several ids in `document_ids`) instead of an inline `document`.',
      ].join('\n'),
    },
    response: [],
  });
}

// ---------------------------------------------------------------------------------------------

export async function build({ specPath = SPEC_PATH, docsPagesPath = DOCS_PAGES_PATH, write = true, log = console } = {}) {
  const specText = fs.readFileSync(specPath, 'utf8');
  const spec = JSON.parse(specText);
  const specSha256 = crypto.createHash('sha256').update(specText).digest('hex');
  const docsPages = fs.existsSync(docsPagesPath) ? JSON.parse(fs.readFileSync(docsPagesPath, 'utf8')).pages : [];
  const matchDocs = makeDocsMatcher(docsPages);
  // Examples come from a copy of the spec without its notary contributions (held back by the owner).
  const exampleSpec = withoutNotarySpec(spec);
  const resolver = makeResolver(exampleSpec);

  seedRandom(0xf1a4);
  const raw = await convert(specText);

  // Index every converted request by "METHOD /path".
  const rawByKey = new Map();
  for (const it of walk(raw.item)) {
    const key = opKey(it.request.method, it.request.url.path);
    if (rawByKey.has(key)) throw new Error(`Two converted requests for ${key}`);
    rawByKey.set(key, it);
  }

  // Every operation in the spec.
  const specOps = [];
  for (const [p, ops] of Object.entries(spec.paths)) {
    for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
      if (ops[m]) specOps.push({ key: `${m.toUpperCase()} ${p}`, op: ops[m] });
    }
  }
  for (const { key } of specOps) if (!rawByKey.has(key)) throw new Error(`Converter produced no request for ${key}`);

  const listed = new Map();
  for (const f of FOLDERS) {
    for (const [key, name] of f.ops) {
      if (listed.has(key)) throw new Error(`${key} is listed in two folders`);
      if (!rawByKey.has(key)) throw new Error(`${key} is listed in scripts/folders.mjs but is not in the spec`);
      listed.set(key, name);
    }
  }
  const excluded = new Set(EXCLUDED_OPERATIONS);
  for (const key of excluded) {
    if (!rawByKey.has(key)) throw new Error(`${key} is in EXCLUDED_OPERATIONS (scripts/folders.mjs) but is not in the spec`);
    if (listed.has(key)) throw new Error(`${key} is both listed in a folder and excluded`);
  }
  const unlisted = specOps.filter(({ key }) => !listed.has(key) && !excluded.has(key));
  for (const { key } of unlisted) log.warn(`warning: ${key} is not in scripts/folders.mjs; placed in "${NEW_FOLDER}"`);

  const docsMissing = [];
  const byKey = new Map();
  const opByKey = new Map(specOps.map((o) => [o.key, o.op]));
  const curate = (key, name) => {
    const op = opByKey.get(key);
    const docsUrl = matchDocs(op.summary || '', (op.tags || [])[0]);
    if (!docsUrl) docsMissing.push(key);
    const item = withoutNotary(curateItem(rawByKey.get(key), key, cleanText(name || op.summary || key), docsUrl, exampleSpec, resolver), withRaw);
    byKey.set(key, item);
    return item;
  };

  const folders = FOLDERS.map((f) => ({
    id: stableId('folder', f.name),
    name: f.name,
    description: f.description,
    item: f.ops.map(([key, name]) => curate(key, name)),
  }));
  if (unlisted.length) {
    folders.push({
      id: stableId('folder', NEW_FOLDER),
      name: NEW_FOLDER,
      description: 'Operations added to the API after this collection layout was last updated.',
      item: unlisted.map(({ key }) => curate(key)),
    });
  }
  for (const key of docsMissing) log.warn(`warning: no docs.firma.dev page found for ${key}; no link added`);
  addUploadBytesStep(folders.find((f) => f.name === 'Documents upload'));

  const variable = [
    { key: 'baseUrl', value: BASE_URL, type: 'string', description: 'Firma API base URL' },
    ...COLLECTION_VARIABLES.map(([key, description]) => ({ key, value: '', type: 'string', description })),
    { key: 'allowWrites', value: '', type: 'string', description: 'Requests other than GET outside Getting started are skipped unless this is exactly "true". Set it only while you send one request on purpose, then clear it.' },
    { key: 'gettingStartedTemplateId', value: '', type: 'string', description: 'Template used by the Getting started folder only. Set by its step 1, or set it in your environment.' },
    { key: 'draftSigningRequestId', value: '', type: 'string', description: 'Draft created by Getting started step 3 (cleared by step 5 after a successful delete).' },
    { key: 'uploadUrl', value: '', type: 'string', description: 'Presigned upload URL, set by "Upload a document" and used by "Upload the file bytes".' },
    { key: 'templateUserId', value: '', type: 'string', description: 'Template recipient (role) id, from List template recipients. Used by Create and send.' },
    { key: 'recipientEmail', value: '', type: 'string', description: 'Email address of the recipient used in request bodies.' },
    { key: 'recipientEmail2', value: '', type: 'string', description: 'Email address of a second recipient used in request bodies.' },
  ];

  const collection = {
    info: {
      _postman_id: stableId('collection', 'firma-api'),
      name: 'Firma E-Signature API',
      description: COLLECTION_DESCRIPTION(spec.info.version),
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      version: spec.info.version,
    },
    item: [gettingStartedFolder(byKey), ...folders],
    event: [prerequestEvent(WRITE_GUARD)],
    auth: {
      type: 'apikey',
      apikey: [
        { key: 'key', value: 'Authorization', type: 'string' },
        { key: 'value', value: '{{apiKey}}', type: 'string' },
        { key: 'in', value: 'header', type: 'string' },
      ],
    },
    variable,
  };

  // A body with more than two distinct addresses uses recipientEmail3 and up: declare them too.
  const extra = new Set([...JSON.stringify(collection.item).matchAll(/\{\{recipientEmail(\d+)\}\}/g)].map((m) => Number(m[1])));
  for (const n of [...extra].filter((n) => n > 2).sort((a, b) => a - b)) {
    variable.push({ key: `recipientEmail${n}`, value: '', type: 'string', description: `Email address of recipient ${n} used in request bodies.` });
  }

  const environment = {
    id: stableId('environment', 'firma-production'),
    name: 'Firma (production)',
    description: ENVIRONMENT_DESCRIPTION,
    values: [
      { key: 'baseUrl', value: BASE_URL, type: 'default', enabled: true },
      { key: 'apiKey', value: '', type: 'secret', enabled: true },
    ],
    _postman_variable_scope: 'environment',
  };

  const counts = {};
  for (const f of collection.item) counts[f.name] = f.item.length;
  const buildInfo = {
    spec_version: spec.info.version,
    spec_sha256: specSha256,
    operations: specOps.length - excluded.size,
    excluded_operations: excluded.size,
    folders: counts,
    docs_links: specOps.length - excluded.size - docsMissing.length,
  };

  if (write) {
    fs.mkdirSync(path.dirname(OUT_COLLECTION), { recursive: true });
    fs.mkdirSync(path.dirname(OUT_ENVIRONMENT), { recursive: true });
    fs.writeFileSync(OUT_COLLECTION, JSON.stringify(collection, null, 2) + '\n');
    fs.writeFileSync(OUT_ENVIRONMENT, JSON.stringify(environment, null, 2) + '\n');
    fs.writeFileSync(OUT_BUILD_INFO, JSON.stringify(buildInfo, null, 2) + '\n');
  }
  return { collection, environment, buildInfo, unlisted: unlisted.map((u) => u.key), docsMissing };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  build()
    .then(({ buildInfo }) => {
      console.log(JSON.stringify(buildInfo, null, 2));
    })
    .catch((err) => {
      console.error(err.message || err);
      process.exit(1);
    });
}
