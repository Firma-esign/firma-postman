#!/usr/bin/env node
// Runs the Getting started folder with newman against the real Firma API.
//
//   FIRMA_API_KEY=<your key> npm run smoke
//
// The key is read from the environment only and never written anywhere. The folder lists
// templates, creates one DRAFT signing request from a template, reads it and deletes it.
// Nothing is sent. Set FIRMA_TEMPLATE_ID to pick the template (default: the newest one); it
// becomes gettingStartedTemplateId, the folder's own variable.

import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import newman from 'newman';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiKey = process.env.FIRMA_API_KEY;
if (!apiKey) {
  console.error('Set FIRMA_API_KEY in the environment (a test-mode key is recommended).');
  process.exit(2);
}

const collection = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'collection/firma-api.postman_collection.json'), 'utf8'),
);
const folder = collection.item.find((f) => f.name === 'Getting started');
// Guard: the folder must never contain a request that sends.
for (const it of folder.item) {
  const p = it.request.url.path.join('/');
  if (/send|resend/.test(p) || !['GET', 'POST', 'DELETE'].includes(it.request.method)) {
    console.error(`Refusing to run: unexpected request in Getting started: ${it.request.method} ${p}`);
    process.exit(2);
  }
}

const envVar = [{ key: 'apiKey', value: apiKey }];
if (process.env.FIRMA_TEMPLATE_ID) envVar.push({ key: 'gettingStartedTemplateId', value: process.env.FIRMA_TEMPLATE_ID });

// summary.collection.variables keeps the values the run started with; the values the scripts
// set (draftSigningRequestId) are on each script execution, so keep the last one.
let runVariables = null;
newman.run(
  {
    collection,
    environment: path.join(ROOT, 'environments/firma-production.postman_environment.json'),
    envVar,
    folder: 'Getting started',
    reporters: ['cli'],
    timeoutRequest: 60000,
  },
  (err, summary) => {
    if (err) {
      console.error(err.message);
      process.exit(1);
    }
    const failures = summary.run.failures.length;
    const leftover = (runVariables || summary.collection.variables).get('draftSigningRequestId');
    if (leftover) console.error(`WARNING: draft ${leftover} was not deleted; delete it in the Firma dashboard.`);
    process.exit(failures || leftover ? 1 : 0);
  },
).on('script', (err, o) => {
  if (o && o.execution && o.execution.collectionVariables) runVariables = o.execution.collectionVariables;
});
