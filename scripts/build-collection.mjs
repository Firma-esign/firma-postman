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
import { FOLDERS, pathVariableFor, COLLECTION_VARIABLES } from './folders.mjs';
import { makeResolver } from './examples.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = path.join(ROOT, 'spec/openapi.json');
const DOCS_PAGES_PATH = path.join(ROOT, 'spec/docs-pages.json');
const OUT_COLLECTION = path.join(ROOT, 'collection/firma-api.postman_collection.json');
const OUT_ENVIRONMENT = path.join(ROOT, 'environments/firma-production.postman_environment.json');
const OUT_BUILD_INFO = path.join(ROOT, 'spec/build-info.json');

export const BASE_URL = 'https://api.firma.dev/functions/v1/signing-request-api';
const DOCS = 'https://docs.firma.dev';
const NEW_FOLDER = 'New in this API version';

// ---------------------------------------------------------------------------------------------
// Deterministic helpers

function stableId(...parts) {
  const h = crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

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

// Writes that change the live account for every later request: company and workspace
// profile, settings, branding, domains, email templates, signer terms, custom fields, API
// keys, webhook registrations and secrets, and organization seals.
export function isAccountWideWrite(key) {
  const [method, p] = key.split(' ');
  if (method === 'GET') return false;
  return (
    /^\/company(\/|$)/.test(p) ||
    /^\/workspaces?(\/|$)/.test(p) ||
    /^\/webhooks(\/rotate-secret|\/\{id\})?$/.test(p) ||
    /^\/seals(\/|$)/.test(p)
  );
}

const ACCOUNT_WIDE_LINE =
  '**This request changes your live Firma account** (settings that every later signing request, email or webhook uses). Send it only on purpose: like every write outside Getting started, it runs only when the variable `allowWrites` is `true`.';

function jsonBody(obj) {
  return {
    mode: 'raw',
    raw: JSON.stringify(obj, null, 2),
    options: { raw: { language: 'json', headerFamily: 'json' } },
  };
}

// ---------------------------------------------------------------------------------------------
// Request-specific text and bodies

const UNCERTAIN_SEND_RULES = [
  '**Send once. Read this before you retry.**',
  '',
  '- If this request answers with a 5xx status (500, 502, 504 or any other), times out, or fails with a network error, the signing request may have been created and sent anyway. Do not send it again. Run **List signing requests** (or check the Firma dashboard) first and look for it.',
  '- Only a 4xx answer (except the 409 codes below), a 429, or a 503 with code `ANCHOR_DISABLED_EDGE` or `SEALS_DISABLED` proves that nothing was created.',
  '- A 409 with code `ALREADY_SENT`, `SEND_EFFECTS_EXIST` or `SEND_IN_PROGRESS` can include `signing_request_id`: read that signing request instead of sending a new one.',
  '- If you automate this call (collection runner, monitors, scripts, or a workflow engine that retries failed steps), make sure a retry can never send it a second time: record that the send is about to happen before the call, and refuse a second send for the same record.',
].join('\n');

const OVERRIDES = {
  'POST /signing-requests': {
    body: {
      template_id: '{{templateId}}',
      name: 'Service agreement',
    },
    note: [
      'Creates a **draft**: nothing is emailed until you call **Send a draft signing request**. Provide exactly one document source: `template_id`, `document` (base64 PDF or DOCX), `document_id` (from **Upload a document**) or `document_ids`. With `template_id`, the template recipients and fields are copied; add `recipients` (matched by `template_user_id`) to fill in names and emails.',
    ].join('\n'),
  },
  'POST /signing-requests/create-and-send': {
    body: {
      template_id: '{{templateId}}',
      name: 'Service agreement',
      recipients: [
        {
          template_user_id: '{{templateUserId}}',
          first_name: 'Jane',
          last_name: 'Doe',
          email: '{{recipientEmail}}',
          designation: 'Signer',
          order: 1,
        },
      ],
    },
    note: [
      UNCERTAIN_SEND_RULES,
      '',
      '**Recipients.** Every template recipient (role) needs a recipient in this body: match each one by `template_user_id` (from **List template recipients**); it keeps that role\'s designation and order. Set the collection variables `templateUserId` and `recipientEmail` before you send. `settings.send_signing_email: false` in the response means no invitation email was sent.',
    ].join('\n'),
  },
  'POST /signing-requests/{id}/send': { note: UNCERTAIN_SEND_RULES },
  'POST /signing-requests/{id}/resend': {
    note: 'Resends the invitation to the recipients listed in `recipient_ids` (required). As with sending, do not repeat this request after a 5xx, a timeout or a network error without checking the signing request first.',
  },
  'GET /signing-requests/{id}/download': {
    note: 'Returns JSON with a short-lived `download_url`, not the PDF itself. A 409 right after the last signer finishes means the signed PDF is still being produced: retry shortly.',
  },
  'GET /signing-requests': {
    note: 'Paginated (up to 200 per page with `page_size`). Read every page before you act on "not found". `sort_by` accepts `created_on`, not `created_at`.',
  },
};

// ---------------------------------------------------------------------------------------------
// Item construction

function buildDescription({ summary, specDescription, docsUrl, note, accountWide }) {
  const parts = [];
  if (accountWide) parts.push(ACCOUNT_WIDE_LINE);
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
      if (p) q.value = stringValue(resolver.paramValue(p));
      if (q.description) q.description = cleanText(q.description);
    }
  };
  fixPathVars(req.url.variable);
  fixQuery(req.url.query);
  req.url = withRaw(req.url);
  for (const h of req.header || []) {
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

function testEvent(lines) {
  return { listen: 'test', script: { type: 'text/javascript', exec: lines } };
}
function prerequestEvent(lines) {
  return { listen: 'prerequest', script: { type: 'text/javascript', exec: lines } };
}

// Point the `id` path variable of a request (and of its saved examples) at another variable.
function useIdVariable(it, variable) {
  const swap = (vars) => (vars || []).map((v) => (v.key === 'id' ? { ...v, value: `{{${variable}}}` } : v));
  it.request.url.variable = swap(it.request.url.variable);
  for (const r of it.response) if (r.originalRequest) r.originalRequest.url.variable = swap(r.originalRequest.url.variable);
}
const useDraftId = (it) => useIdVariable(it, 'draftSigningRequestId');

// Skip the current request, failing closed. pm.execution.skipRequest() exists from newman 6.1.0
// (postman-sandbox 4.3.0); an older runner has no pm.execution, and a script error there does not
// stop the request (postman-runtime sends it anyway unless the run bails). So when the runner cannot
// skip, the request is pointed at a reserved .invalid host (RFC 6761: never resolves) and fails
// without reaching Firma. url is a request property a pre-request script may change in every
// postman-runtime version (auth is not in 7.29, the runtime of newman 5.3.2), so the URL is what
// we change.
const BLOCKED_URL = 'https://write-blocked.invalid/';
function skipRequestLines(indent) {
  return [
    "if (pm.execution && typeof pm.execution.skipRequest === 'function') {",
    '  pm.execution.skipRequest();',
    '} else {',
    `  console.log('This runner cannot skip requests (that needs newman 6.1.0 or later, the Postman CLI or a current Postman app), so "' + pm.info.requestName + '" goes to ${BLOCKED_URL} instead: a reserved name that never resolves, so the request fails and never reaches Firma.');`,
    `  pm.request.url.update('${BLOCKED_URL}');`,
    '}',
  ].map((l) => indent + l);
}

// Collection-level pre-request guard. A run of the whole collection (Collection Runner,
// newman, a monitor) must not change the account or send: every request other than GET
// outside the Getting started folder is skipped unless the variable allowWrites is "true".
// A runner without pm.execution cannot tell where a request lives, so there every request
// other than GET (Getting started included) is blocked unless allowWrites is "true".
const WRITE_GUARD = [
  '// Write guard: requests other than GET outside the Getting started folder run only when the',
  '// variable allowWrites is "true". Never run the whole collection with allowWrites on.',
  "var firmaLocation = (pm.execution && pm.execution.location) || [];",
  "if (pm.request.method !== 'GET' && firmaLocation.indexOf('Getting started') === -1 && pm.variables.get('allowWrites') !== 'true') {",
  "  console.log('Skipped \"' + pm.info.requestName + '\": it can change your Firma account or send email. Requests other than GET outside Getting started run only when the variable allowWrites is \"true\". To send this one request, set allowWrites to true in your environment, send it, then clear allowWrites again.');",
  ...skipRequestLines('  '),
  '}',
];

function gettingStartedFolder(byKey) {
  const pick = (key, name, mutate) => {
    const base = structuredClone(byKey.get(key));
    base.id = stableId('getting-started', key);
    base.name = name;
    for (const r of base.response) r.id = stableId('getting-started-response', key, r.id);
    mutate(base);
    return base;
  };

  const listTemplates = pick('GET /templates', '1. List templates', (it) => {
    it.request.description =
      'Lists the templates in the workspace of your API key, newest first. The test script saves the first template id in the collection variable `gettingStartedTemplateId`, which only this folder uses (to walk through another template, set `gettingStartedTemplateId` in your environment). The shared `templateId` used by the Templates folder is never set for you.\n\n' +
      it.request.description;
    it.event = [
      testEvent([
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'const body = pm.response.json();',
        "pm.test('Response has a results array', () => pm.expect(body.results).to.be.an('array'));",
        "pm.test('The workspace has at least one template (create one in the Firma dashboard first)', () => pm.expect(body.results.length).to.be.above(0));",
        "if (pm.environment.get('gettingStartedTemplateId')) {",
        "  console.log('Using gettingStartedTemplateId from the environment');",
        '} else if (body.results && body.results.length > 0) {',
        "  pm.collectionVariables.set('gettingStartedTemplateId', body.results[0].id);",
        '}',
      ]),
    ];
  });

  const getTemplate = pick('GET /templates/{id}', '2. Get a template', (it) => {
    useIdVariable(it, 'gettingStartedTemplateId');
    it.request.description =
      'Reads the template saved in step 1, including its recipients (roles) and fields.\n\n' + it.request.description;
    it.event = [
      testEvent([
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'const body = pm.response.json();',
        "pm.test('Returns the requested template', () => pm.expect(body.id).to.eql(pm.variables.get('gettingStartedTemplateId')));",
      ]),
    ];
  });

  const createDraft = pick('POST /signing-requests', '3. Create a draft signing request', (it) => {
    const body = { template_id: '{{gettingStartedTemplateId}}', name: 'Postman getting started draft' };
    it.request.body = jsonBody(body);
    for (const r of it.response) if (r.originalRequest) r.originalRequest.body = jsonBody(body);
    it.request.description =
      'Creates a **draft** signing request from the template. A draft is not sent: no email goes out. Step 5 deletes it. The test script saves its id in `draftSigningRequestId` (and in `signingRequestId` when that is empty). While a draft from an earlier run is still held in `draftSigningRequestId`, this request is skipped: run step 5 first, so no draft is left behind.\n\n' +
      it.request.description;
    it.event = [
      prerequestEvent([
        "const held = pm.collectionVariables.get('draftSigningRequestId');",
        'if (held) {',
        "  console.log('Draft ' + held + ' from an earlier step 3 is still held in draftSigningRequestId. Run step 5 first to delete it (or clear the variable if you deleted it yourself). Skipping step 3 so that no second draft is created.');",
        ...skipRequestLines('  '),
        '}',
      ]),
      testEvent([
        "pm.test('Status is 201', () => pm.response.to.have.status(201));",
        'const body = pm.response.json();',
        "pm.test('The signing request is a draft', () => pm.expect(body.status).to.eql('draft'));",
        "pm.test('Returns an id', () => pm.expect(body.id).to.be.a('string').and.not.empty);",
        'if (body && body.id) {',
        "  pm.collectionVariables.set('draftSigningRequestId', body.id);",
        "  if (!pm.collectionVariables.get('signingRequestId')) pm.collectionVariables.set('signingRequestId', body.id);",
        '}',
      ]),
    ];
  });

  const readBack = pick('GET /signing-requests/{id}', '4. Read the draft back', (it) => {
    useDraftId(it);
    it.request.description =
      'Reads the draft created in step 3. `status.sent` is `false` until the request is sent.\n\n' +
      it.request.description;
    it.event = [
      testEvent([
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'const body = pm.response.json();',
        "pm.test('Returns the draft from step 3', () => pm.expect(body.id).to.eql(pm.collectionVariables.get('draftSigningRequestId')));",
        "pm.test('The draft has not been sent', () => pm.expect(body.status.sent).to.eql(false));",
      ]),
    ];
  });

  const deleteDraft = pick('DELETE /signing-requests/{id}', '5. Delete the draft', (it) => {
    useDraftId(it);
    it.request.description =
      'Deletes the draft created in step 3 (only unsent drafts can be deleted; a sent request answers 409 `ALREADY_SENT`, use cancel instead). The request is skipped when step 3 did not create a draft in this collection. Only a 200 answer clears `draftSigningRequestId` (and `signingRequestId` when it names the same draft); after any other answer the id stays, and the console says which draft is still there.\n\n' +
      it.request.description;
    it.event = [
      prerequestEvent([
        "if (!pm.collectionVariables.get('draftSigningRequestId')) {",
        "  console.log('No draft from step 3: skipping the delete');",
        ...skipRequestLines('  '),
        '}',
      ]),
      testEvent([
        "const draftId = pm.collectionVariables.get('draftSigningRequestId');",
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'if (pm.response.code === 200) {',
        '  let body = {};',
        '  try { body = pm.response.json(); } catch (e) { body = {}; }',
        "  pm.test('Deleted the draft from step 3', () => pm.expect(body.signing_request_id).to.eql(draftId));",
        "  pm.collectionVariables.unset('draftSigningRequestId');",
        "  if (pm.collectionVariables.get('signingRequestId') === draftId) pm.collectionVariables.unset('signingRequestId');",
        '} else {',
        "  console.log('The delete answered ' + pm.response.code + ': draft ' + draftId + ' is still kept in draftSigningRequestId. Send step 5 again, or delete the draft in the Firma dashboard and clear the variable.');",
        '}',
      ]),
    ];
  });

  return {
    id: stableId('folder', 'Getting started'),
    name: 'Getting started',
    description: [
      'Five requests that walk the basic flow. Run them in order (or run the folder with the Collection Runner):',
      '',
      '1. List templates (saves a template id)',
      '2. Get a template',
      '3. Create a draft signing request (a draft sends no email)',
      '4. Read the draft back',
      '5. Delete the draft',
      '',
      'Before you start: select the **Firma (production)** environment and paste your API key into `apiKey` (Firma dashboard: Workspace Settings > API). The workspace needs at least one template.',
      '',
      'This folder uses its own variable `gettingStartedTemplateId`; it never sets the shared `templateId`, so the Templates folder never acts on a template you did not choose. Steps 3 and 5 are the only writes that run without `allowWrites`.',
      '',
      'Guide: https://docs.firma.dev/guides/complete-setup-guide',
    ].join('\n'),
    item: [listTemplates, getTemplate, createDraft, readBack, deleteDraft],
  };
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

const COLLECTION_DESCRIPTION = (version) =>
  [
    'Firma is an e-signature API: send documents for legally binding electronic signature from your own product, with templates, embedded editors and signing, webhooks, custom email domains and white labeling.',
    '',
    '## Authentication',
    '',
    'Every request sends your workspace API key, as is, in the `Authorization` header. The collection does this for you from the `apiKey` variable.',
    '',
    '1. In the Firma dashboard, open **Workspace Settings > API** and copy the API key.',
    '2. Select the **Firma (production)** environment and paste the key into `apiKey` (a secret variable).',
    '',
    '## Start here',
    '',
    'Run the **Getting started** folder: it lists templates, reads one, creates a draft signing request, reads it back and deletes it. Nothing is sent.',
    '',
    '## Never run the whole collection',
    '',
    'Run single requests, or the Getting started folder. The other folders act on your live account: they create, change and delete templates, webhooks, settings and email templates, and they send signing requests. To protect you, a collection-level script skips every request other than GET outside Getting started unless the variable `allowWrites` is `true`; the console names each skipped request. Set `allowWrites` to `true` only while you send the one request you mean to send, then clear it again.',
    '',
    'Skipping needs the Postman app or the Postman CLI, or newman 6.1.0 or later. An older runner cannot skip: there the script sends each request other than GET (Getting started included) to `https://write-blocked.invalid/` instead, a reserved name that never resolves, so the request fails and never reaches Firma. Update the runner rather than relying on that.',
    '',
    '## Good to know',
    '',
    '- Base URL: `{{baseUrl}}` = ' + BASE_URL,
    '- Rate limits are listed on each endpoint and in the guide: https://docs.firma.dev/guides/rate-limits',
    '- Errors answer with a JSON body that carries an `error` message and, for most errors, a machine-readable `code`.',
    '- Webhooks need the Enable Webhooks switch in the dashboard (see the Webhooks folder).',
    '',
    '## Links',
    '',
    '- Documentation: https://docs.firma.dev',
    '- Authentication guide: https://docs.firma.dev/guides/authentication',
    '- Privacy policy: https://firma.dev/legal/privacy-policy',
    '- Terms and conditions: https://firma.dev/legal/terms-conditions',
    '- Support: support@firma.dev',
    '',
    `Generated from the Firma OpenAPI document version ${version}.`,
  ].join('\n');

// ---------------------------------------------------------------------------------------------

export async function build({ specPath = SPEC_PATH, docsPagesPath = DOCS_PAGES_PATH, write = true, log = console } = {}) {
  const specText = fs.readFileSync(specPath, 'utf8');
  const spec = JSON.parse(specText);
  const specSha256 = crypto.createHash('sha256').update(specText).digest('hex');
  const docsPages = fs.existsSync(docsPagesPath) ? JSON.parse(fs.readFileSync(docsPagesPath, 'utf8')).pages : [];
  const matchDocs = makeDocsMatcher(docsPages);
  const resolver = makeResolver(spec);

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
  const unlisted = specOps.filter(({ key }) => !listed.has(key));
  for (const { key } of unlisted) log.warn(`warning: ${key} is not in scripts/folders.mjs; placed in "${NEW_FOLDER}"`);

  const docsMissing = [];
  const byKey = new Map();
  const opByKey = new Map(specOps.map((o) => [o.key, o.op]));
  const curate = (key, name) => {
    const op = opByKey.get(key);
    const docsUrl = matchDocs(op.summary || '', (op.tags || [])[0]);
    if (!docsUrl) docsMissing.push(key);
    const item = curateItem(rawByKey.get(key), key, cleanText(name || op.summary || key), docsUrl, spec, resolver);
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
    operations: specOps.length,
    folders: counts,
    docs_links: specOps.length - docsMissing.length,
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
