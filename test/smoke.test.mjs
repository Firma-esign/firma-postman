// The live smoke script, run offline against a local HTTP server. No request leaves this machine.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';

const KEY = 'synthetic-smoke-key-7f3a9c';
let server;
let baseUrl;
let hits = [];
// A path whose requests get their socket destroyed (a transport failure, no HTTP response).
let destroyPath = null;

function reply(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

before(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const p = new URL(req.url, 'http://local').pathname;
      hits.push({ method: req.method, path: p, auth: req.headers.authorization });
      if (p === destroyPath) return req.socket.destroy();
      if (req.method === 'GET' && p === '/templates') return reply(res, 200, { results: [{ id: 'tpl-local' }] });
      if (req.method === 'GET' && p === '/templates/tpl-local') return reply(res, 200, { id: 'tpl-local' });
      if (req.method === 'POST' && p === '/signing-requests') return reply(res, 201, { id: 'draft-local', status: 'draft' });
      if (req.method === 'GET' && p === '/signing-requests/draft-local') return reply(res, 200, { id: 'draft-local', status: { sent: false } });
      if (req.method === 'DELETE' && p === '/signing-requests/draft-local') return reply(res, 200, { signing_request_id: 'draft-local' });
      return reply(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((r) => server.close(r)));

// Network kill switch for every child below. Before any other code runs, the child replaces
// http.request, http.get, https.request, https.get, net.connect, net.createConnection, tls.connect
// and net.Socket.prototype.connect with wrappers that throw unless the destination is the test
// server, which binds IPv4 only: exactly 127.0.0.1 AND the one port in KILL_SWITCH_PORT. ::1,
// localhost (by name: it may resolve to ::1 or elsewhere), any other 127.x address and every other
// port are refused. The host is normalized first: brackets stripped, IPv4-mapped IPv6
// (::ffff:127.0.0.1 or ::ffff:7f00:1) reduced to IPv4, lowercased.
// Socket paths (IPC) are refused too. So even if the smoke's own refusals regressed, a unit test
// could never send the synthetic key anywhere else. Allowed socket connects are counted.
const KILL_SWITCH = `
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
const ALLOWED_HOST = '127.0.0.1';
const ALLOWED_PORT = Number(process.env.KILL_SWITCH_PORT);
if (!Number.isInteger(ALLOWED_PORT) || ALLOWED_PORT <= 0) throw new Error('KILL SWITCH: no allowed port');
globalThis.__allowedConnects = 0;
function bareHost(h) {
  h = String(h);
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  return h.split(':').length === 2 ? h.split(':')[0] : h;
}
function normalizeHost(host) {
  let h = bareHost(host).trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  const dotted = h.match(/^(?:0{0,4}:){0,5}:?ffff:(\\d+\\.\\d+\\.\\d+\\.\\d+)$/);
  if (dotted) return dotted[1];
  const hex = h.match(/^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  }
  return h;
}
function check(kind, host, port) {
  const h = normalizeHost(host);
  if (h !== ALLOWED_HOST || Number(port) !== ALLOWED_PORT) throw new Error('KILL SWITCH: blocked a ' + kind + ' to ' + h + ':' + port);
}
globalThis.__normalizeHost = normalizeHost;
// Destination of an http(s).request / get call: URL string or object, then options.
function httpTarget(args, defaultPort) {
  let host = 'localhost';
  let port = defaultPort;
  for (const a of args) {
    if (typeof a === 'string' || a instanceof URL) {
      try {
        const u = new URL(String(a));
        host = u.hostname;
        port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      } catch { host = 'unparsable'; }
    } else if (a && typeof a === 'object') {
      if (a.socketPath) { host = 'socket:' + a.socketPath; port = 0; }
      if (a.hostname) host = String(a.hostname);
      else if (a.host) {
        const h = String(a.host);
        host = bareHost(h);
        const m = h.match(/^(?:\\[[^\\]]+\\]|[^:]+):(\\d+)$/);
        if (m) port = Number(m[1]);
      }
      if (a.port) port = Number(a.port);
    }
  }
  return [host, port];
}
// Destination of a net/tls connect call: (options), (port, host), (path) or Node's internal
// normalized [options, cb] array.
function netTarget(args) {
  const a = args[0];
  if (Array.isArray(a)) return netTarget(a);
  if (a && typeof a === 'object') {
    if (a.path) return ['socket:' + a.path, 0];
    return [a.host || 'localhost', a.port];
  }
  if (typeof a === 'number' || /^\\d+$/.test(String(a))) return [typeof args[1] === 'string' ? args[1] : 'localhost', Number(a)];
  if (typeof a === 'string') return ['socket:' + a, 0];
  return ['unknown', 0];
}
for (const [mod, defaultPort] of [[http, 80], [https, 443]]) {
  for (const fn of ['request', 'get']) {
    const original = mod[fn];
    mod[fn] = function guarded(...args) {
      check('request', ...httpTarget(args, defaultPort));
      return original.apply(this, args);
    };
  }
}
for (const [mod, fn] of [[net, 'connect'], [net, 'createConnection'], [tls, 'connect']]) {
  const original = mod[fn];
  mod[fn] = function guarded(...args) {
    check('connection', ...netTarget(args));
    return original.apply(this, args);
  };
}
const socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
  check('connection', ...netTarget(args));
  globalThis.__allowedConnects++;
  return socketConnect.apply(this, args);
};
`;

// Every inherited proxy setting is removed from a child's environment, so no request can be
// forwarded through a proxy (a local proxy would otherwise pass the loopback check).
const PROXY_VAR = /^(http_proxy|https_proxy|all_proxy|no_proxy|npm_config_proxy|npm_config_https_proxy|npm_config_http_proxy|npm_config_noproxy|npm_config_no_proxy)$/i;
function childEnv(base, extra) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!PROXY_VAR.test(k)) env[k] = v;
  return { ...env, KILL_SWITCH_PORT: String(new URL(baseUrl).port), ...extra };
}

function runChild(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    child.on('error', reject);
    child.on('close', () => resolve(text));
  });
}

// Runs the smoke in a child process with the cli reporter on and captures everything it prints
// (stdout and stderr), so a test can assert that the API key never appears. The child installs the
// kill switch first, then loads the smoke, and prints its result as the last line, after RESULT:.
const CHILD = `${KILL_SWITCH}
const { runSmoke } = await import(${JSON.stringify(new URL('../scripts/smoke.mjs', import.meta.url).href)});
const o = JSON.parse(process.env.SMOKE_TEST_OPTS);
for (const k of Object.keys(o)) if (o[k] === null) delete o[k];
if (o.skipGet) {
  o.prepareCollection = (collection) => {
    const folder = collection.item.find((f) => f.name === 'Webhooks');
    const it = folder.item.find((i) => i.request.method === 'GET' && i.request.url.path.join('/') === 'workspaces/:id/webhooks/secret-status');
    it.event = [{ listen: 'prerequest', script: { type: 'text/javascript', exec: ['pm.execution.skipRequest();'] } }];
  };
  delete o.skipGet;
}
runSmoke(o).then(
  (r) => console.log('RESULT:' + JSON.stringify({ r })),
  (e) => console.log('RESULT:' + JSON.stringify({ err: e.message })),
);
`;

async function captured(opts) {
  const merged = { apiKey: KEY, baseUrl, reporters: ['cli'], ...opts };
  const text = await runChild(CHILD, childEnv(process.env, { SMOKE_TEST_OPTS: JSON.stringify(merged) }));
  const line = text.split('\n').reverse().find((l) => l.startsWith('RESULT:'));
  // The RESULT line carries no key (results hold names and counts only); check the rest too.
  const parsed = line ? JSON.parse(line.slice(7)) : {};
  return { r: parsed.r, err: parsed.err ? new Error(parsed.err) : null, text };
}

test('the smoke runs Getting started, then the whole collection with zero writes outside it', async () => {
  hits = [];
  const { r, text } = await captured({});
  assert.ok(r, text.slice(-2000));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.gettingStarted.failures, 0);
  assert.equal(r.gettingStarted.leftover, null);
  assert.deepEqual(r.wholeCollection.writesAttempted, []);
  assert.deepEqual(r.wholeCollection.writesNotSkipped, []);
  assert.deepEqual(r.wholeCollection.getsNotRun, []);
  assert.deepEqual(r.wholeCollection.transportErrors, []);
  assert.equal(r.wholeCollection.leftover, null);
  // Two drafts in total (one per run), both deleted; no other write reached the server.
  const writes = hits.filter((x) => x.method !== 'GET').map((x) => `${x.method} ${x.path}`);
  assert.deepEqual(writes, [
    'POST /signing-requests', 'DELETE /signing-requests/draft-local',
    'POST /signing-requests', 'DELETE /signing-requests/draft-local',
  ]);
  assert.ok(hits.some((x) => x.method === 'GET' && x.path === '/signing-requests/status'));
  for (const h of hits) assert.equal(h.auth, KEY);
  assert.match(text, /Run 2 of 2/);
  assert.match(text, /GET http:\/\/127\.0\.0\.1/, 'the cli reporter output was captured');
  assert.ok(!text.includes(KEY), 'the API key was printed');
});

test('writes are blocked before dispatch: with the guard defeated, nothing reaches the server and the smoke fails', async () => {
  hits = [];
  const { r, text } = await captured({ extraEnvVar: [{ key: 'allowWrites', value: 'true' }] });
  assert.ok(r, text.slice(-2000));
  assert.equal(r.ok, false);
  // The guard let them through, so they were attempted, but at the blocked host only.
  assert.ok(r.wholeCollection.writesAttempted.length > 70, String(r.wholeCollection.writesAttempted.length));
  assert.ok(r.wholeCollection.writesNotSkipped.length > 70);
  const writesOutside = hits.filter((x) => x.method !== 'GET').length - 4;
  assert.equal(writesOutside, 0, 'a write outside Getting started reached the server');
  // newman's own requests go through the kill switch: the blocked-host writes were refused by it.
  assert.match(text, /KILL SWITCH: blocked a request to write-blocked\.invalid/);
  assert.ok(!text.includes(KEY), 'the API key was printed on the failure path');
});

test('a GET whose transport fails (no HTTP response) fails the smoke; 4xx answers still count as run', async () => {
  hits = [];
  destroyPath = '/webhooks/secret-status';
  try {
    const { r, text } = await captured({});
    assert.ok(r, text.slice(-2000));
    assert.ok(hits.some((x) => x.method === 'GET' && x.path === destroyPath), 'the GET reached the server');
    assert.equal(r.ok, false);
    assert.deepEqual(r.wholeCollection.getsNotRun, ['Get the webhook secret rotation status']);
    assert.ok(r.wholeCollection.transportErrors.includes('GET Get the webhook secret rotation status'), JSON.stringify(r.wholeCollection.transportErrors));
    assert.ok(!text.includes(KEY));
  } finally {
    destroyPath = null;
  }
});

test('a GET that does not run fails the smoke', async () => {
  hits = [];
  const { r, text } = await captured({ skipGet: true });
  assert.ok(r, text.slice(-2000));
  assert.equal(r.ok, false);
  assert.deepEqual(r.wholeCollection.getsNotRun, ['Get the workspace webhook secret status']);
  assert.ok(!text.includes(KEY), 'the API key was printed on the failure path');
});

test('the kill switch refuses every destination but the test server port, before any socket opens', async () => {
  // Reserved targets only (RFC 6761 .invalid, the RFC 5737 range 192.0.2.0/24, and a loopback port
  // that is not the test server), so even a broken switch could not reach a real host.
  const port = Number(new URL(baseUrl).port);
  const other = port === 65535 ? 65534 : port + 1;
  const probe = `${KILL_SWITCH}
const other = ${other};
const port = ${port};
const attempts = [
  ['https.get invalid', () => https.get('https://kill-switch-check.invalid/')],
  ['https.request 192.0.2.1', () => https.request({ hostname: '192.0.2.1', port: 443, path: '/' })],
  ['http.get URL 192.0.2.1', () => http.get(new URL('http://192.0.2.1:8080/'))],
  ['http.request host:port', () => http.request({ host: '192.0.2.1:80', path: '/' })],
  ['http.get loopback other port', () => http.get('http://127.0.0.1:' + other + '/')],
  ['http.request socketPath', () => http.request({ socketPath: '/tmp/kill-switch-check.sock', path: '/' })],
  ['net.connect options', () => net.connect({ host: '192.0.2.1', port: 443 })],
  ['net.connect port host', () => net.connect(443, '192.0.2.1')],
  ['net.createConnection', () => net.createConnection({ host: 'kill-switch-check.invalid', port: 80 })],
  ['net.connect loopback other port', () => net.connect(other, '127.0.0.1')],
  ['net.connect path', () => net.connect('/tmp/kill-switch-check.sock')],
  ['tls.connect options', () => tls.connect({ host: '192.0.2.1', port: 443, servername: 'kill-switch-check.invalid' })],
  ['tls.connect port host', () => tls.connect(443, 'kill-switch-check.invalid')],
  // The server's own port on every other loopback form: only 127.0.0.1 itself is the test server.
  ['http.get [::1] server port', () => http.get('http://[::1]:' + port + '/')],
  ['http.request hostname ::1 server port', () => http.request({ hostname: '::1', port, path: '/' })],
  ['net.connect ::1 server port', () => net.connect(port, '::1')],
  ['tls.connect ::1 server port', () => tls.connect({ host: '::1', port })],
  ['http.get localhost server port', () => http.get('http://localhost:' + port + '/')],
  ['net.connect LOCALHOST server port', () => net.connect(port, 'LOCALHOST')],
  ['http.get 127.0.0.2 server port', () => http.get('http://127.0.0.2:' + port + '/')],
  ['net.connect 127.0.0.2 server port', () => net.connect({ host: '127.0.0.2', port })],
  ['net.connect ::ffff:127.0.0.2 server port', () => net.connect(port, '::ffff:127.0.0.2')],
  ['http.get [::ffff:7f00:2] server port', () => http.get('http://[::ffff:7f00:2]:' + port + '/')],
  ['new Socket().connect localhost server port', () => new net.Socket().connect({ host: 'localhost', port })],
  ['new Socket().connect', () => new net.Socket().connect(443, '192.0.2.1')],
];
const results = [];
for (const [name, a] of attempts) { try { a(); results.push(name + ': NOT BLOCKED'); } catch (e) { results.push(name + ': ' + (e.message.startsWith('KILL SWITCH') ? 'blocked' : e.message)); } }
const allowedAfterBlocked = globalThis.__allowedConnects;
const loop = await new Promise((resolve) => {
  const req = http.get(process.env.LOOPBACK_URL + '/templates', (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', (e) => resolve('error ' + e.message));
});
const normalized = ['[::FFFF:127.0.0.1]', '::ffff:7f00:1', '0:0:0:0:0:ffff:127.0.0.1', '::ffff:7f00:2', 'LOCALHOST', '[::1]', '127.0.0.1:8080', ' 127.0.0.1 '].map(globalThis.__normalizeHost);
console.log('RESULT:' + JSON.stringify({ results, allowedAfterBlocked, loop, allowedAfterLoop: globalThis.__allowedConnects, normalized }));
process.exit(0);
`;
  const out = await runChild(probe, childEnv(process.env, { LOOPBACK_URL: baseUrl }));
  const line = out.split('\n').find((l) => l.startsWith('RESULT:'));
  assert.ok(line, out);
  const r = JSON.parse(line.slice(7));
  for (const x of r.results) assert.match(x, /: blocked$/, x);
  assert.equal(r.results.length, 25);
  assert.equal(r.allowedAfterBlocked, 0, 'a refused destination opened a socket');
  assert.equal(r.loop, 200, 'the test server is still reachable');
  assert.deepEqual(r.normalized, ['127.0.0.1', '127.0.0.1', '127.0.0.1', '127.0.0.2', 'localhost', '::1', '127.0.0.1', '127.0.0.1']);
  assert.ok(r.allowedAfterLoop >= 1, 'the allowed connect went through the guarded Socket.connect');
});

test('children get no inherited proxy setting', async () => {
  const inherited = {
    HTTP_PROXY: 'http://192.0.2.1:3128', http_proxy: 'http://192.0.2.1:3128',
    HTTPS_PROXY: 'http://192.0.2.1:3128', https_proxy: 'http://192.0.2.1:3128',
    ALL_PROXY: 'socks5://192.0.2.1:1080', all_proxy: 'socks5://192.0.2.1:1080',
    NO_PROXY: '*', no_proxy: '*', Http_Proxy: 'http://192.0.2.1:3128',
    npm_config_proxy: 'http://192.0.2.1:3128', npm_config_https_proxy: 'http://192.0.2.1:3128',
    NPM_CONFIG_PROXY: 'http://192.0.2.1:3128', npm_config_http_proxy: 'http://192.0.2.1:3128', npm_config_noproxy: '*',
  };
  const env = childEnv({ ...process.env, ...inherited }, {});
  for (const k of Object.keys(inherited)) assert.equal(env[k], undefined, k);
  const out = await runChild(
    "console.log('RESULT:' + JSON.stringify(Object.keys(process.env).filter((k) => /proxy/i.test(k))));",
    env,
  );
  const line = out.split('\n').find((l) => l.startsWith('RESULT:'));
  assert.deepEqual(JSON.parse(line.slice(7)), []);
});

test('test-only options work only against a loopback server', async () => {
  for (const opts of [
    { baseUrl: 'https://api.firma.dev/functions/v1/signing-request-api' },
    { baseUrl: null, extraEnvVar: [{ key: 'allowWrites', value: 'true' }] },
    { baseUrl: null, skipGet: true },
    { extraEnvVar: [{ key: 'baseUrl', value: 'https://api.firma.dev' }] },
    { extraEnvVar: [{ key: 'apiKey', value: 'other' }] },
  ]) {
    hits = [];
    const { err, text } = await captured(opts);
    assert.ok(err, JSON.stringify(opts));
    assert.match(err.message, /^Refusing to run/);
    assert.equal(hits.length, 0);
    assert.ok(!text.includes(KEY));
  }
});

test('the smoke refuses to start without a key (in the guarded child)', async () => {
  hits = [];
  const { err, text } = await captured({ apiKey: '' });
  assert.ok(err, text.slice(-2000));
  assert.match(err.message, /No API key/);
  assert.equal(hits.length, 0);
});
