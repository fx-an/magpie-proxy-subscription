import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proxyProbe, nodeTester, controllerProbe } from '../plugin/src/node-test.mjs';
import { defaultLatencyURL, latencyURL } from '../plugin/src/latency-policy.mjs';
import { requireGeneratedConfig } from '../plugin/src/core-config.mjs';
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

test('account probe verifies an authenticated tunnel, TLS and an exact fixed HTTPS response', async () => {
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
  }, probe: async ({port, auth, controllerPort, controllerSecret, url}) => {
    assert(port >= 1024); assert.equal(auth.length, 43);
    assert(controllerPort >= 1024); assert.notEqual(controllerPort, port);
    assert.equal(controllerSecret.length, 43); assert.notEqual(controllerSecret, auth);
    assert.equal(url, defaultLatencyURL); return 53;
  } });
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
    await assert.rejects(run({directory:root,store:{nodeTestURL:()=>defaultLatencyURL},selected,signal:controller.signal}),
      cancel ? /TEST_CANCELLED/ : /RUNTIME_STOPPED/);
    assert.equal(closed,1);
    assert.deepEqual(readdirSync(root),[]);
  }
});

function controllerFixture({ status = 200, body = '{"delay":87}', wait = false, length } = {}) {
  let options, calls = 0, destroyed = 0;
  const requestFor = (value, receive) => {
    options = value; calls++;
    const request = new EventEmitter(), response = new EventEmitter();
    request.destroy = response.destroy = () => { destroyed++; };
    response.headers = { 'content-length': length ?? Buffer.byteLength(body) };
    response.statusCode = status;
    request.end = () => { if (!wait) queueMicrotask(() => {
      receive(response); response.emit('data', Buffer.from(body)); response.emit('end');
    }); };
    return request;
  };
  return { probe: controllerProbe({ requestFor, timeoutMs: 25 }),
    get options() { return options; }, get calls() { return calls; }, get destroyed() { return destroyed; } };
}
const controllerInput = { controllerPort: 32000, controllerSecret: 'private-secret', url: defaultLatencyURL };
test('node latency returns the core measurement and uses only the private authenticated fixed endpoint', async () => {
  const f = controllerFixture();
  assert.equal(await f.probe(controllerInput), 87);
  assert.equal(f.options.host, '127.0.0.1'); assert.equal(f.options.agent, false);
  assert.equal(f.options.port, 32000); assert.equal(f.options.method, 'GET');
  assert.deepEqual(f.options.headers, { Authorization: 'Bearer private-secret' });
  const url = new URL(f.options.path, 'http://127.0.0.1');
  assert.equal(url.pathname, '/proxies/selected/delay');
  assert.equal(url.searchParams.get('timeout'), '8000');
  assert.equal(url.searchParams.get('url'), defaultLatencyURL);
  assert.equal(f.calls, 1); assert.equal(f.destroyed, 2);
});
test('batch controller selects the fixed internal node tag directly and rejects paths or externally supplied names',async()=>{
  const f=controllerFixture();
  assert.equal(await f.probe({...controllerInput,tag:'probe-17'}),87);
  assert.equal(new URL(f.options.path,'http://127.0.0.1').pathname,'/proxies/probe-17/delay');
  for(const tag of ['../selected','probe/17','proxy?secret=x','', 'x'.repeat(81)])
    assert.throws(()=>f.probe({...controllerInput,tag}),/INVALID_OPERATION/);
  assert.equal(f.calls,1);
});
test('core errors, redirects, malformed or oversized results never retry a node or expose upstream data', async () => {
  for (const [options, code] of [
    [{status:504}, 'TEST_TIMEOUT'], [{status:408}, 'TEST_TIMEOUT'],
    [{status:302}, 'TEST_CONNECTION_FAILED'], [{status:503,body:'credential-canary'}, 'TEST_CONNECTION_FAILED'],
    ...['{}','null','{"delay":0}','{"delay":65536}','{"delay":2.5}','{"delay":"87"}','private-canary'].map(body=>[{body},'TEST_RESPONSE_INVALID']),
    [{length:8193},'TEST_RESPONSE_INVALID'], [{body:' '.repeat(8193)},'TEST_RESPONSE_INVALID'],
    [{wait:true},'TEST_TIMEOUT'],
  ]) {
    const f=controllerFixture(options);
    await assert.rejects(f.probe(controllerInput),new RegExp(`^Error: ${code}$`));
    assert.equal(f.calls,1);
  }
});
test('controller pre-abort and cancellation stop the owned request without replay', async () => {
  for (const pre of [false,true]) {
    const f=controllerFixture({wait:true}),controller=new AbortController();
    if(pre)controller.abort();
    const job=f.probe({...controllerInput,signal:controller.signal});
    if(!pre)controller.abort();
    await assert.rejects(job,/TEST_CANCELLED/);
    assert.equal(f.calls,pre?0:1);
  }
});
test('test URL validation permits bounded HTTP and HTTPS and rejects credentials and non-HTTP schemes', () => {
  assert.equal(latencyURL(),defaultLatencyURL);
  assert.equal(latencyURL('https://example.invalid/204?key=private-canary'),'https://example.invalid/204?key=private-canary');
  for(const value of ['',null,'file:///tmp/x','https://u:p@example.invalid/','https://example.invalid/#x',
    'http://example.invalid/\n','http:\\\\example.invalid','http://'+ 'a'.repeat(2050)])
    assert.throws(()=>latencyURL(value),/INVALID_TEST_URL/);
});
test('isolated node controller enables unified delay while default account configuration remains disabled', async t => {
  const root=temporaryPrivateDirectory(tmpdir(),'mps-latency-config-');
  const store=await openProfile(join(root,'profile'),new Uint8Array(32).fill(8));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const source=store.addSource('test','https://example.invalid/');
  store.publishSubscription(store.beginRefresh(source),'socks5://proxy.invalid:1080#N');
  const node=store.view().nodes[0],selected={source,revision:node.revision,node:node.id};
  const options={port:31111,auth:Buffer.alloc(32,1).toString('base64url'),
    controllerPort:31112,controllerSecret:Buffer.alloc(32,2).toString('base64url')};
  const plan=store.prepareNodeTestConfig(selected,options),config=JSON.parse(plan.text);
  requireGeneratedConfig(plan);
  assert.equal(config['unified-delay'],true);assert.equal(config['external-controller'],'127.0.0.1:31112');
  assert.equal(config.secret,options.controllerSecret);assert.deepEqual(config['external-controller-cors']['allow-origins'],[]);
  assert.deepEqual(config.rules,['MATCH,selected']);assert.equal(config.tun.enable,false);
  assert.equal(JSON.parse(store.prepareNodeTestConfig(selected,options).text).proxies.length,1);
  assert.equal(JSON.parse(store.prepareNodeTestConfig(selected,{port:31111,auth:options.auth}).text)['external-controller'],'');
  assert.throws(()=>store.prepareNodeTestConfig(selected,{...options,controllerPort:31111}),/INVALID_TEST_CONTROLLER/);
  assert.throws(()=>store.prepareNodeTestConfig(selected,{...options,controllerSecret:options.auth}),/INVALID_TEST_CONTROLLER/);
});
test('ten-second node deadline cancels startup and drains its runtime before removing evidence', async t => {
  const root=temporaryPrivateDirectory(tmpdir(),'mps-latency-deadline-');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let finish,closed=false;
  const run=nodeTester({totalMs:20,attach:value=>value,runtimeFor:()=>({
    start:()=>new Promise(resolve=>{finish=resolve;}),
    close:async()=>{closed=true;finish();},
  }),probe:async()=>assert.fail('deadline must prevent measurement')});
  await assert.rejects(run({directory:root,store:{nodeTestURL:()=>defaultLatencyURL},selected}),/TEST_TIMEOUT/);
  assert(closed);assert.deepEqual(readdirSync(root),[]);
});
test('node batch command is bounded to 5000 unique nodes from one revision and optional group context', () => {
  const command={operation:'a'.repeat(32),action:'node.batch',data:{selected:[selected,{...selected,node:'n2'}],group:0}};
  assert.equal(validatePageOperation(command),command);assert(requiresOperatingScope(command.action));
  assert.equal(validatePageOperation({...command,data:{selected:Array.from({length:5000},(_,i)=>({...selected,node:`n${i}`}))}}).action,'node.batch');
  for(const data of [{selected:[]},{selected:Array.from({length:5001},(_,i)=>({...selected,node:`n${i}`}))},{selected:[selected,selected]},
    {selected:[selected,{...selected,node:'n2',revision:2}]},{...command.data,group:-1},{...command.data,url:'http://evil.invalid'}])
    assert.throws(()=>validatePageOperation({...command,data}),/INVALID_OPERATION/);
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
