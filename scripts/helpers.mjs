// Small deterministic helpers shared by the collection build scripts.

import crypto from 'node:crypto';

// A stable UUID-shaped id from the given parts, so a rebuild from the same spec gives the same ids.
export function stableId(...parts) {
  const h = crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function jsonBody(obj) {
  return {
    mode: 'raw',
    raw: JSON.stringify(obj, null, 2),
    options: { raw: { language: 'json', headerFamily: 'json' } },
  };
}

export function testEvent(lines) {
  return { listen: 'test', script: { type: 'text/javascript', exec: lines } };
}

export function prerequestEvent(lines) {
  return { listen: 'prerequest', script: { type: 'text/javascript', exec: lines } };
}
