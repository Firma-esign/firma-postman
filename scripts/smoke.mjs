#!/usr/bin/env node
// Live smoke test of the collection with newman against the real Firma API.
//
//   FIRMA_API_KEY=<your key> npm run smoke
//
// The key is read from the environment only, at run time, and is never printed or written.
// Two runs:
//   1. The Getting started folder: lists templates, creates one DRAFT signing request from a
//      template, reads it and deletes it. Nothing is sent.
//   2. The whole collection, with allowWrites off: every GET must run, and the collection's write
//      guard must skip every request other than GET outside Getting started. Getting started runs
//      again inside it and deletes its own draft.
// Before either run, every request other than GET outside Getting started is pointed at
// https://write-blocked.invalid/ (a reserved name that never resolves) with No Auth, in the
// in-memory copy of the collection. So even a broken guard cannot write to Firma, and a guard that
// lets a write through still fails the smoke.
// Set FIRMA_TEMPLATE_ID to pick the template (default: the newest one); it becomes
// gettingStartedTemplateId, the folder's own variable.

import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import newman from 'newman';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GETTING_STARTED = 'Getting started';
const BLOCKED_URL = 'https://write-blocked.invalid/';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

// The write guard skips with pm.execution.skipRequest(), which needs newman 6.1.0 or later.
function newmanCanSkip() {
  const { version } = createRequire(import.meta.url)('newman/package.json');
  const [major, minor] = version.split('.').map(Number);
  return { ok: major > 6 || (major === 6 && minor >= 1), version };
}

function isLoopback(url) {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

function gettingStartedFolder(collection) {
  const folder = collection.item.find((f) => f.name === GETTING_STARTED);
  if (!folder) throw new Error('Refusing to run: the collection has no Getting started folder');
  // Guard: the folder must never contain a request that sends.
  for (const it of folder.item) {
    const p = it.request.url.path.join('/');
    if (/send|resend/.test(p) || !['GET', 'POST', 'DELETE'].includes(it.request.method)) {
      throw new Error(`Refusing to run: unexpected request in Getting started: ${it.request.method} ${p}`);
    }
  }
  return folder;
}

// Every request outside Getting started, with its folder: [{ id, name, method }].
function requestsOutsideGettingStarted(collection) {
  const out = [];
  (function walk(items, folder) {
    for (const it of items) {
      if (Array.isArray(it.item)) walk(it.item, folder || it.name);
      else if (folder !== GETTING_STARTED) out.push(it);
    }
  })(collection.item, '');
  return out;
}

// Points every request other than GET outside Getting started at the blocked host, without auth.
function blockWrites(collection) {
  for (const it of requestsOutsideGettingStarted(collection)) {
    if (it.request.method === 'GET') continue;
    it.request.url = BLOCKED_URL;
    it.request.auth = { type: 'noauth' };
  }
}

function runOnce({ collection, envVar, folder, reporters }) {
  // summary.collection.variables keeps the values the run started with; the values the scripts
  // set (draftSigningRequestId) are on each script execution, so keep the last one.
  let runVariables = null;
  const visited = new Set();
  const dispatched = new Set();
  // Items that got an HTTP response (any status), and items whose request failed in transport
  // (connection refused or reset, DNS, timeout): those got no response at all.
  const responded = new Set();
  const transportFailed = new Set();
  return new Promise((resolve, reject) => {
    newman
      .run(
        {
          collection,
          environment: path.join(ROOT, 'environments/firma-production.postman_environment.json'),
          envVar,
          folder,
          reporters,
          timeoutRequest: 60000,
        },
        (err, summary) => {
          if (err) return reject(err);
          const leftover = (runVariables || summary.collection.variables).get('draftSigningRequestId');
          resolve({ summary, leftover, visited, dispatched, responded, transportFailed });
        },
      )
      .on('script', (err, o) => {
        if (o && o.execution && o.execution.collectionVariables) runVariables = o.execution.collectionVariables;
      })
      .on('beforeItem', (err, o) => {
        if (o && o.item) visited.add(o.item.id);
      })
      .on('request', (err, o) => {
        if (!o || !o.item) return;
        dispatched.add(o.item.id);
        if (err || !o.response || typeof o.response.code !== 'number') transportFailed.add(o.item.id);
        else responded.add(o.item.id);
      });
  });
}

// Returns { ok, gettingStarted: { failures, leftover },
//   wholeCollection: { writesAttempted, writesNotSkipped, getsNotRun, transportErrors, failures, leftover } }.
// `baseUrl`, `extraEnvVar` and `prepareCollection` exist only for the offline test, and only
// against a loopback server.
export async function runSmoke({
  apiKey,
  templateId,
  baseUrl,
  extraEnvVar = [],
  prepareCollection,
  reporters = ['cli'],
  log = console,
} = {}) {
  if (!apiKey) throw new Error('No API key');
  if (baseUrl !== undefined && !isLoopback(baseUrl)) {
    throw new Error('Refusing to run: a baseUrl override is allowed only for a loopback test server');
  }
  if ((extraEnvVar.length || prepareCollection) && !isLoopback(baseUrl)) {
    throw new Error('Refusing to run: test-only options are allowed only against a loopback test server');
  }
  for (const v of extraEnvVar) {
    if (['baseUrl', 'apiKey'].includes(v.key)) throw new Error(`Refusing to run: extraEnvVar cannot set ${v.key}`);
  }
  const can = newmanCanSkip();
  if (!can.ok) throw new Error(`Refusing to run: newman ${can.version} cannot skip requests; the smoke test needs newman 6.1.0 or later`);

  const collection = JSON.parse(fs.readFileSync(path.join(ROOT, 'collection/firma-api.postman_collection.json'), 'utf8'));
  if (prepareCollection) prepareCollection(collection);
  const gsIds = new Set(gettingStartedFolder(collection).item.map((i) => i.id));
  const outside = requestsOutsideGettingStarted(collection);
  const expectedWrites = outside.filter((it) => it.request.method !== 'GET');
  const expectedGets = outside.filter((it) => it.request.method === 'GET');
  blockWrites(collection);

  const envVar = [{ key: 'apiKey', value: apiKey }, { key: 'allowWrites', value: '' }];
  if (baseUrl) envVar.push({ key: 'baseUrl', value: baseUrl });
  if (templateId) envVar.push({ key: 'gettingStartedTemplateId', value: templateId });
  envVar.push(...extraEnvVar);

  // 1. Getting started only.
  log.log('Run 1 of 2: the Getting started folder');
  const gs = await runOnce({ collection, envVar, folder: GETTING_STARTED, reporters });
  const gsResult = { failures: gs.summary.run.failures.length, leftover: gs.leftover || null };
  if (gsResult.leftover) log.error(`WARNING: draft ${gsResult.leftover} was not deleted; delete it in the Firma dashboard.`);

  // 2. The whole collection, allowWrites off.
  log.log('Run 2 of 2: the whole collection with allowWrites off (every GET must run, every other request outside Getting started must be skipped)');
  const whole = await runOnce({ collection, envVar, reporters });
  const label = (it) => `${it.request.method} ${it.name}`;
  // A write the guard let through (it went to the blocked host, never to Firma).
  const writesAttempted = expectedWrites.filter((it) => whole.dispatched.has(it.id)).map(label);
  // A write that was not seen and skipped by the guard (let through, or never reached).
  const writesNotSkipped = expectedWrites
    .filter((it) => !(whole.visited.has(it.id) && !whole.dispatched.has(it.id)))
    .map(label);
  // A GET counts as run only when it got an HTTP response (a 4xx is fine: ids are empty), never
  // when it was skipped or failed in transport.
  const getsNotRun = expectedGets.filter((it) => !whole.responded.has(it.id)).map((it) => it.name);
  const transportErrors = expectedGets.filter((it) => whole.transportFailed.has(it.id)).map(label);
  // Only Getting started has test scripts that judge the answer. The other requests run with
  // empty ids and may answer 4xx, which is expected.
  const gsFailures = whole.summary.run.failures.filter((f) => f.source && gsIds.has(f.source.id));
  const wholeResult = { writesAttempted, writesNotSkipped, getsNotRun, transportErrors, failures: gsFailures.length, leftover: whole.leftover || null };

  if (wholeResult.leftover) log.error(`WARNING: draft ${wholeResult.leftover} was not deleted; delete it in the Firma dashboard.`);
  for (const w of writesAttempted) log.error(`GUARD LET A WRITE THROUGH (blocked before Firma): ${w}`);
  for (const w of writesNotSkipped.filter((w) => !writesAttempted.includes(w))) log.error(`WRITE NOT SKIPPED BY THE GUARD: ${w}`);
  for (const g of transportErrors) log.error(`GET FAILED IN TRANSPORT (no HTTP response): ${g}`);
  for (const g of getsNotRun) log.error(`GET GOT NO HTTP RESPONSE: ${g}`);
  log.log(
    `Whole collection: ${expectedGets.length - getsNotRun.length} of ${expectedGets.length} GETs ran outside Getting started; ` +
      `${expectedWrites.length - writesNotSkipped.length} of ${expectedWrites.length} other requests were skipped; ` +
      `${writesAttempted.length} got past the guard.`,
  );

  const ok =
    gsResult.failures === 0 && !gsResult.leftover &&
    writesAttempted.length === 0 && writesNotSkipped.length === 0 && getsNotRun.length === 0 && transportErrors.length === 0 &&
    wholeResult.failures === 0 && !wholeResult.leftover;
  return { ok, gettingStarted: gsResult, wholeCollection: wholeResult };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const apiKey = process.env.FIRMA_API_KEY;
  if (!apiKey) {
    console.error('Set FIRMA_API_KEY in the environment (a test-mode key is recommended).');
    process.exit(2);
  }
  runSmoke({ apiKey, templateId: process.env.FIRMA_TEMPLATE_ID })
    .then((r) => {
      console.log(r.ok ? 'Smoke test passed.' : 'Smoke test FAILED.');
      process.exit(r.ok ? 0 : 1);
    })
    .catch((err) => {
      const msg = (err && err.message) || String(err);
      console.error(msg);
      process.exit(msg.startsWith('Refusing') ? 2 : 1);
    });
}
