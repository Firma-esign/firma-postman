// Deterministic example values from an OpenAPI 3.0 document.
//
// Order of preference: an explicit `example` / `examples` in the spec, then the schema
// `example`, `default` or first `enum` value, then a plain placeholder for the type and
// format. $ref, allOf, oneOf, anyOf and nullable are resolved; recursion stops at a fixed
// depth or on a cycle.

const MAX_DEPTH = 8;

const FORMAT_PLACEHOLDERS = {
  uuid: '123e4567-e89b-12d3-a456-426614174000',
  'date-time': '2026-01-15T10:30:00Z',
  date: '2026-01-15',
  email: 'jane.doe@example.com',
  uri: 'https://example.com',
  url: 'https://example.com',
  byte: 'JVBERi0xLjQK',
  binary: '',
  ipv4: '192.0.2.1',
  hostname: 'mail.example.com',
};

// Merges the sample of one allOf part into another. A later part that names the same property
// adds to it instead of replacing it: nested objects merge key by key, and arrays merge element by
// element, recursively at every depth. So a part that only adds a field to `recipients` items
// keeps the items' other fields. Returns a new value and never changes its inputs.
export function deepMerge(base, extra) {
  return mergeValues(base, extra);
}

const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const copy = (v) => (v && typeof v === 'object' ? structuredClone(v) : v);

function mergeValues(cur, v) {
  if (v === undefined) return copy(cur);
  if (isPlain(cur) && isPlain(v)) {
    const out = {};
    for (const k of new Set([...Object.keys(cur), ...Object.keys(v)])) out[k] = mergeValues(cur[k], v[k]);
    return out;
  }
  if (Array.isArray(cur) && Array.isArray(v)) {
    return Array.from({ length: Math.max(cur.length, v.length) }, (_, i) => mergeValues(cur[i], v[i]));
  }
  return copy(v);
}

export function makeResolver(spec) {
  function deref(obj) {
    let cur = obj;
    const seen = new Set();
    while (cur && typeof cur === 'object' && typeof cur.$ref === 'string') {
      if (seen.has(cur.$ref)) throw new Error(`$ref cycle at ${cur.$ref}`);
      seen.add(cur.$ref);
      if (!cur.$ref.startsWith('#/')) throw new Error(`External $ref not supported: ${cur.$ref}`);
      cur = cur.$ref
        .slice(2)
        .split('/')
        .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
        .reduce((o, k) => (o == null ? undefined : o[k]), spec);
      if (cur === undefined) throw new Error(`Unresolved $ref ${[...seen].pop()}`);
    }
    return cur;
  }

  function sample(schemaIn, depth = 0, stack = []) {
    if (!schemaIn) return null;
    const ref = schemaIn.$ref;
    if (ref && stack.includes(ref)) return ref.endsWith('Array') ? [] : {};
    const nextStack = ref ? [...stack, ref] : stack;
    const schema = deref(schemaIn);
    if (!schema || typeof schema !== 'object') return null;
    if (schema.example !== undefined) return schema.example;
    if (depth > MAX_DEPTH) return schema.type === 'array' ? [] : schema.type === 'object' ? {} : null;

    if (Array.isArray(schema.allOf)) {
      let merged = {};
      let scalar;
      for (const part of schema.allOf) {
        const v = sample(part, depth + 1, nextStack);
        if (v && typeof v === 'object' && !Array.isArray(v)) merged = deepMerge(merged, v);
        else if (v !== null && v !== undefined) scalar = v;
      }
      if (schema.properties) merged = deepMerge(merged, sampleObject(schema, depth, nextStack));
      return Object.keys(merged).length || scalar === undefined ? merged : scalar;
    }
    if (Array.isArray(schema.oneOf) && schema.oneOf.length) return sample(schema.oneOf[0], depth + 1, nextStack);
    if (Array.isArray(schema.anyOf) && schema.anyOf.length) return sample(schema.anyOf[0], depth + 1, nextStack);

    if (schema.default !== undefined) return schema.default;
    if (Array.isArray(schema.enum) && schema.enum.length) {
      const first = schema.enum.find((v) => v !== null);
      return first === undefined ? null : first;
    }

    const type = schema.type || (schema.properties ? 'object' : schema.items ? 'array' : undefined);
    switch (type) {
      case 'object':
        return sampleObject(schema, depth, nextStack);
      case 'array':
        return schema.items ? [sample(schema.items, depth + 1, nextStack)] : [];
      case 'integer':
        return typeof schema.minimum === 'number' ? Math.max(schema.minimum, 1) : 1;
      case 'number':
        return typeof schema.minimum === 'number' ? Math.max(schema.minimum, 1) : 1.5;
      case 'boolean':
        return true;
      case 'string':
        if (schema.format && FORMAT_PLACEHOLDERS[schema.format] !== undefined) return FORMAT_PLACEHOLDERS[schema.format];
        return 'string';
      default:
        return schema.nullable ? null : {};
    }
  }

  function sampleObject(schema, depth, stack) {
    const out = {};
    for (const [k, v] of Object.entries(schema.properties || {})) out[k] = sample(v, depth + 1, stack);
    return out;
  }

  // Examples for one media type object: [{ name, value }].
  function mediaExamples(media) {
    if (!media) return [];
    if (media.example !== undefined) return [{ name: null, value: media.example }];
    if (media.examples && typeof media.examples === 'object') {
      const list = Object.entries(media.examples).map(([key, ex]) => {
        const e = deref(ex);
        return { name: e.summary || key, value: e.value };
      });
      if (list.length) return list;
    }
    if (media.schema) return [{ name: null, value: sample(media.schema) }];
    return [];
  }

  function paramValue(param) {
    const p = deref(param);
    if (p.example !== undefined) return p.example;
    if (p.examples) {
      const first = Object.values(p.examples)[0];
      if (first) return deref(first).value;
    }
    return sample(p.schema);
  }

  return { deref, sample, mediaExamples, paramValue };
}
