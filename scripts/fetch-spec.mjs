#!/usr/bin/env node
// Downloads the live Firma OpenAPI document and the list of docs.firma.dev API reference pages.
//
//   npm run fetch-spec            # https://app.firma.dev/openapi.json
//   npm run fetch-spec -- <url>   # another source
//
// Writes spec/openapi.json and spec/docs-pages.json, then prints the spec version and sha256.
// Run `npm run build` afterwards.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_URL = process.argv[2] || 'https://app.firma.dev/openapi.json';
const SITEMAP_URL = 'https://docs.firma.dev/sitemap.xml';

async function get(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'firma-postman-build' } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

const specText = await get(SPEC_URL);
const spec = JSON.parse(specText);
if (!spec.openapi || !spec.paths) throw new Error('The downloaded file is not an OpenAPI document');
fs.writeFileSync(path.join(ROOT, 'spec/openapi.json'), specText);

const sitemap = await get(SITEMAP_URL);
const pages = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)]
  .map((m) => m[1].trim())
  .filter((u) => /^https:\/\/docs\.firma\.dev\/api-reference\/[^/]+\/[^/]+$/.test(u))
  .sort();
fs.writeFileSync(
  path.join(ROOT, 'spec/docs-pages.json'),
  JSON.stringify({ source: SITEMAP_URL, pages }, null, 2) + '\n',
);

const sha = crypto.createHash('sha256').update(specText).digest('hex');
console.log(`spec ${spec.info.version} sha256 ${sha}`);
console.log(`docs api-reference pages: ${pages.length}`);
