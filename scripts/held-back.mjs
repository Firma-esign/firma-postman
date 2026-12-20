// Notary signing is held back from the public collection by the owner (2026-12-21). Its own
// operations are listed in EXCLUDED_OPERATIONS (scripts/folders.mjs); this module removes what the
// spec says about notaries inside the operations that stay: description paragraphs, query
// parameters, saved example responses, and notary fields in sample bodies.

const NOTARY = /notar/i;

// Answers of operations that stay in the collection but are about notary requests only. The
// download 400 is about `artifact` and `document_id` (notary artifacts) and the 403 is
// NOTARY_NOT_ENABLED; both carry no example, so their saved responses would sit under generic names.
export const HELD_BACK_RESPONSES = {
  'GET /signing-requests/{id}/download': ['400', '403'],
};

const notarySchemaRef = (s) => !!(s && typeof s === 'object' && typeof s.$ref === 'string' && NOTARY.test(s.$ref.split('/').pop()));

// True when a schema is only about notaries: a reference to a Notary* schema, an array of them, or
// a composition whose every part is one.
function onlyNotary(s) {
  if (!s || typeof s !== 'object') return false;
  if (notarySchemaRef(s)) return true;
  if (s.type === 'array' && s.items && onlyNotary(s.items)) return true;
  for (const k of ['allOf', 'oneOf', 'anyOf']) {
    if (Array.isArray(s[k]) && s[k].length && s[k].every(onlyNotary)) return true;
  }
  return false;
}

function scrubSchemaTree(node) {
  if (Array.isArray(node)) {
    node.forEach(scrubSchemaTree);
    return;
  }
  if (!node || typeof node !== 'object') return;
  if (node.properties && typeof node.properties === 'object') {
    for (const [k, v] of Object.entries(node.properties)) {
      if (NOTARY.test(k) || onlyNotary(v)) {
        delete node.properties[k];
        if (Array.isArray(node.required)) node.required = node.required.filter((r) => r !== k);
      }
    }
  }
  for (const k of ['allOf', 'oneOf', 'anyOf']) {
    if (Array.isArray(node[k])) node[k] = node[k].filter((part) => !onlyNotary(part));
  }
  if (Array.isArray(node.enum)) node.enum = node.enum.filter((v) => !(typeof v === 'string' && NOTARY.test(v)));
  for (const v of Object.values(node)) scrubSchemaTree(v);
}

// A copy of the spec with the notary contributions removed before any example is generated:
// properties and composition parts that are only about notaries (for example the error `reason`,
// whose values are all notary refusal reasons, and the notary recipient id fields), notary enum
// values, and the HELD_BACK_RESPONSES. Paths are kept; EXCLUDED_OPERATIONS handles those.
export function withoutNotarySpec(spec) {
  const clean = structuredClone(spec);
  scrubSchemaTree(clean.components);
  for (const [key, codes] of Object.entries(HELD_BACK_RESPONSES)) {
    const [method, p] = key.split(' ');
    const op = clean.paths[p] && clean.paths[p][method.toLowerCase()];
    if (!op) throw new Error(`${key} is in HELD_BACK_RESPONSES but is not in the spec`);
    for (const c of codes) delete op.responses[c];
  }
  for (const pathItem of Object.values(clean.paths)) {
    for (const op of Object.values(pathItem)) {
      if (!op || typeof op !== 'object') continue;
      scrubSchemaTree(op.requestBody);
      scrubSchemaTree(op.responses);
    }
  }
  return clean;
}

// Drops every paragraph of a description that mentions notaries.
export function withoutNotaryParagraphs(text) {
  if (typeof text !== 'string' || !NOTARY.test(text)) return text;
  return text
    .split('\n\n')
    .filter((p) => !NOTARY.test(p))
    .join('\n\n');
}

// Drops notary keys from a JSON value, and array entries that still name a notary.
export function withoutNotaryJson(value) {
  if (Array.isArray(value)) {
    return value
      .filter((v) => !(typeof v === 'string' && NOTARY.test(v)))
      .map(withoutNotaryJson)
      .filter((v) => !(v && typeof v === 'object' && NOTARY.test(JSON.stringify(v))));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!NOTARY.test(k)) out[k] = withoutNotaryJson(v);
    return out;
  }
  return value;
}

function rawJson(raw) {
  if (typeof raw !== 'string' || !NOTARY.test(raw)) return raw;
  try {
    return JSON.stringify(withoutNotaryJson(JSON.parse(raw)), null, 2);
  } catch {
    return raw;
  }
}

function scrubRequest(req, rebuildUrl) {
  if (!req) return;
  if (typeof req.description === 'string') req.description = withoutNotaryParagraphs(req.description);
  if (req.url && Array.isArray(req.url.query)) {
    req.url.query = req.url.query.filter((q) => !NOTARY.test(`${q.key} ${q.value} ${q.description || ''}`));
    req.url = rebuildUrl(req.url);
  }
  if (req.body && req.body.mode === 'raw') req.body.raw = rawJson(req.body.raw);
}

// Removes the held-back notary content from one curated request item, in place.
// `rebuildUrl` recomputes url.raw after query parameters are removed.
export function withoutNotary(item, rebuildUrl) {
  scrubRequest(item.request, rebuildUrl);
  item.response = item.response.filter((r) => !NOTARY.test(r.name));
  for (const r of item.response) {
    r.body = rawJson(r.body);
    scrubRequest(r.originalRequest, rebuildUrl);
  }
  return item;
}
