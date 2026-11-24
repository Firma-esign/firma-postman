#!/usr/bin/env node
// Validates the built collection against the Postman Collection v2.1.0 JSON schema
// (schema/collection-v2.1.0.json, a copy of https://schema.getpostman.com/json/collection/v2.1.0/collection.json)
// and checks the environment file shape.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv-draft-04';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

const schema = read('schema/collection-v2.1.0.json');
const collection = read('collection/firma-api.postman_collection.json');
const environment = read('environments/firma-production.postman_environment.json');

const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
const validate = ajv.compile(schema);
let failed = false;
if (validate(collection)) {
  console.log('collection: valid against Postman Collection v2.1.0 schema');
} else {
  failed = true;
  console.log(`collection: INVALID (${validate.errors.length} errors)`);
  for (const e of validate.errors.slice(0, 30)) console.log(`  ${e.instancePath} ${e.message}`);
}

const envProblems = [];
if (typeof environment.name !== 'string') envProblems.push('name missing');
if (environment._postman_variable_scope !== 'environment') envProblems.push('_postman_variable_scope is not "environment"');
if (!Array.isArray(environment.values)) envProblems.push('values is not an array');
const apiKey = (environment.values || []).find((v) => v.key === 'apiKey');
if (!apiKey || apiKey.type !== 'secret' || apiKey.value !== '') envProblems.push('apiKey must be an empty secret');
if (envProblems.length) {
  failed = true;
  console.log(`environment: INVALID: ${envProblems.join('; ')}`);
} else {
  console.log(`environment: valid ("${environment.name}", ${environment.values.length} variables, apiKey empty secret)`);
}
process.exit(failed ? 1 : 0);
