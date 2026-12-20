// Unit tests of the allOf sample merge in scripts/examples.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deepMerge } from '../scripts/examples.mjs';

test('deepMerge merges nested arrays of objects element by element', () => {
  assert.deepEqual(deepMerge({ rows: [[{ a: 1 }]] }, { rows: [[{ b: 2 }]] }), { rows: [[{ a: 1, b: 2 }]] });
  assert.deepEqual(
    deepMerge({ recipients: [{ id: 'r1', email: 'x' }], n: 1 }, { recipients: [{ extra: true }], m: 2 }),
    { recipients: [{ id: 'r1', email: 'x', extra: true }], n: 1, m: 2 },
  );
  // Objects inside arrays inside objects inside arrays.
  assert.deepEqual(
    deepMerge({ a: [{ b: [{ c: 1 }] }] }, { a: [{ b: [{ d: 2 }] }] }),
    { a: [{ b: [{ c: 1, d: 2 }] }] },
  );
  // Longer arrays keep their extra elements; a scalar in the later part wins.
  assert.deepEqual(deepMerge({ xs: [1, 2, 3] }, { xs: [9] }), { xs: [9, 2, 3] });
  assert.deepEqual(deepMerge({ v: 'old' }, { v: 'new' }), { v: 'new' });
});

test('deepMerge does not mutate its inputs', () => {
  const a = { rows: [[{ a: 1 }]], obj: { k: [{ p: 1 }] } };
  const b = { rows: [[{ b: 2 }]], obj: { k: [{ q: 2 }] } };
  const aCopy = structuredClone(a);
  const bCopy = structuredClone(b);
  const out = deepMerge(a, b);
  assert.deepEqual(a, aCopy);
  assert.deepEqual(b, bCopy);
  assert.deepEqual(out, { rows: [[{ a: 1, b: 2 }]], obj: { k: [{ p: 1, q: 2 }] } });
  // The result shares no container with the inputs that a later merge could change.
  assert.notEqual(out, a);
  assert.notEqual(out.rows, a.rows);
  assert.notEqual(out.rows[0], a.rows[0]);
  assert.notEqual(out.obj.k[0], b.obj.k[0]);
  deepMerge(out, { rows: [[{ c: 3 }]] });
  assert.deepEqual(a, aCopy);
  assert.deepEqual(b, bCopy);
});
