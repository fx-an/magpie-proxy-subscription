import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proxyProbe, nodeTester } from '../plugin/src/node-test.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { openProfile } from '../plugin/index.mjs';
import { validatePageOperation, requiresOperatingScope } from '../plugin/src/page-operations.mjs';

const selected = { source: 's', revision: 1, node: 'n' };
function probeFixture({ status = 200, head = Buffer.alloc(0), response = 'HTTP/1.1 204 No Content\r\n\r\n', tlsError, wait = false } = {}) {
  const request = new EventEmitter(), socket = new EventEmitter(), secure = new EventEmitter();
  let options, tlsOptions, sent, destroyed = 0;
  for (const stream of [request, socket, secure]) stream.destroy = () => { destroyed++; };
  request.end = () => queueMicrotask(() => request.emit('connect', { statusCode: status }, socket, head));
  secure.write = data => { sent = data; if (!wait) queueMicrotask(() => secure.emit('data', Buffer.from(response))); };
  const probe = proxyProbe({
    requestFor(value) { options = value; return request; },
    connectTLS(value) { tlsOptions = value; queueMicrotask(() => secure.emit(tlsError ? 'error' : 'secureConnect', new Error('private-canary'))); return secure; },
    timeoutMs: 30,
  });
  return { probe, get options() { return options; }, get tlsOptions() { return tlsOptions; }, get sent() { return sent; },
    get destroyed() { return destroyed; }, request, socket, secure };
}

test('latency verifies an authenticated tunnel, TLS and an exact fixed HTTPS response', async () => {
  const f = probeFixture();
  const latency = await f.probe({ port: 12345, auth: 'local-canary' });
  assert(latency >= 1);
  assert.equal(f.options.host, '127.0.0.1');
  assert.equal(f.options.port, 12345);
  assert.equal(f.options.path, 'www.gstatic.com:443');
  assert.equal(f.options.headers['Proxy-Authorization'], `Basic ${Buffer.from('magpie:local-canary').toString('base64')}`);
  assert.equal(f.tlsOptions.servername, 'www.gstatic.com');
  assert.equal(f.tlsOptions.rejectUnauthorized, true);
  assert.equal(f.tlsOptions.socket, f.socket);
  assert.match(f.sent, /^GET \/generate_204 HTTP\/1.1\r\nHost: www.gstatic.com\r\n/);
  assert.equal(f.sent.includes('local-canary'), false);
  assert.equal(f.destroyed, 3);
});

test('proxy failures, redirects, certificate errors and oversized responses never count as available', async () => {
  for (const [options, code] of [
    [{ status: 407 }, 'TEST_CONNECTION_FAILED'],
    [{ head: Buffer.from('unexpected') }, 'TEST_CONNECTION_FAILED'],
    [{ tlsError: true }, 'TEST_TLS_FAILED'],
    [{ response: 'HTTP/1.1 302 Found\r\nLocation: https://example.invalid/\r\n\r\n' }, 'TEST_RESPONSE_INVALID'],
    [{ response: 'x'.repeat(17000) }, 'TEST_RESPONSE_INVALID'],
    [{ wait: true }, 'TEST_TIMEOUT'],
  ]) {
    const f = probeFixture(options);
    await assert.rejects(f.probe({ port: 12345, auth: 'secret' }), new RegExp(`^Error: ${code}$`));
    assert(f.destroyed >= 2);
  }
});

test('pre-abort and in-flight cancellation destroy owned connections without sending another request', async () => {
  for (const pre of [true, false]) {
    const f = probeFixture({ wait: true }), controller = new AbortController();
    if (pre) controller.abort();
    const job = f.probe({ port: 12345, auth: 'secret', signal: controller.signal });
    if (!pre) { await new Promise(resolve => setImmediate(resolve)); controller.abort(); }
    await assert.rejects(job, /TEST_CANCELLED/);
    assert(f.destroyed >= 1);
  }
});

test('an unstarted node test leaves exits and bindings unchanged and removes only its owned runtime', async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-node-test-');
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(9));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const source = store.addSource('test', 'https://example.invalid/');
  store.publishSubscription(store.beginRefresh(source), JSON.stringify({ proxies: [{ name: 'N', type: 'socks5', server: 'proxy.invalid', port: 1080 }] }));
  const node = store.view().nodes[0], before = store.view();
  const calls = [];
  const run = nodeTester({ attach: value => value, runtimeFor({ store: isolated }) {
    assert.equal(isolated.view().exits[0].enabled, true);
    const plan = isolated.prepareCoreConfig('probe', 1, {port: 31111, auth: Buffer.alloc(32, 1).toString('base64url')});
    assert.equal(JSON.parse(plan.plan.text).proxies[0].server, 'proxy.invalid');
    return { async start() { calls.push('start'); }, async close() { calls.push('close'); } };
  }, probe: async ({port, auth}) => { assert(port >= 1024); assert.equal(auth.length, 43); return 53; } });
  const result = await run({ directory: root, store, selected: { source, revision: node.revision, node: node.id }, registry: {} });
  assert.equal(result, 53);
  assert.deepEqual(calls, ['start', 'close']);
  assert.deepEqual(store.view(), before);
  assert.equal(readdirSync(root).some(name => name.startsWith('node-test-')), false);
  assert.throws(() => store.prepareNodeTestConfig({ source, revision: node.revision + 1, node: node.id }, {port:31111,auth:Buffer.alloc(32, 1).toString('base64url')}), /STALE_CATALOG/);
});

test('failed or cancelled node startup is drained before its temporary directory is removed', async t => {
  for (const cancel of [false, true]) {
    const root = temporaryPrivateDirectory(tmpdir(), 'mps-node-cancel-');
    t.after(() => rmSync(root, {recursive:true,force:true}));
    const controller = new AbortController(); let closed = 0;
    const run=nodeTester({attach:value=>value,runtimeFor:()=>({
      async start(){if(cancel)controller.abort();throw Error('RUNTIME_STOPPED');},
      async close(){closed++;},
    }),probe:async()=>assert.fail('must not probe')});
    await assert.rejects(run({directory:root,selected,signal:controller.signal}),/RUNTIME_STOPPED/);
    assert.equal(closed,1);
    assert.deepEqual(readdirSync(root),[]);
  }
});

test('test commands require operating permission and reject arbitrary URLs and launch fields', () => {
  for (const [action, data] of [['node.test',{selected}],['exit.test',{exit:'e',generation:1}]]) {
    const command={operation:'a'.repeat(32),action,data};
    assert.equal(requiresOperatingScope(action),true);
    assert.equal(validatePageOperation(command),command);
    for(const field of ['url','executable','timeoutMs','auth','port'])
      assert.throws(()=>validatePageOperation({...command,data:{...data,[field]:'canary'}}),/INVALID_OPERATION/);
  }
});
