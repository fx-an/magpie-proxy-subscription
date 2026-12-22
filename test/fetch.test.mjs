import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:https';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { subscriptionFetcher, publicAddress } from '../plugin/src/fetch.mjs';
import { openProfile } from '../plugin/index.mjs';

const body = 'http://user:synthetic-password@proxy.invalid:80#A';
const address = { address: '93.184.216.34', family: 4 };
const url = 'https://fixture.invalid/list?token=synthetic-url-secret';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function fixture(t, handler = (req, res) => res.end(body)) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-fetch-')));
  const handles = [], sockets = new Set(), requests = [], connections = [], resolutions = [];
  let server;
  t.after(async () => {
    for (const h of handles) h.close();
    for (const socket of sockets) socket.destroy();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true });
  });
  writeFileSync(join(root,'cert.cnf'), '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=fixture.invalid\n[ext]\nsubjectAltName=DNS:fixture.invalid\n', {mode:0o600});
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
    '-nodes', '-days', '1', '-keyout', 'key', '-out', 'cert', '-config', 'cert.cnf'], { cwd: root, stdio: 'ignore' });
  const ca = readFileSync(join(root, 'cert'));
  server = createServer({ key: readFileSync(join(root, 'key')), cert: ca }, (req, res) => {
    requests.push({ path: req.url, headers: req.headers, method: req.method });
    handler(req, res);
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const transport = (options, callback) => {
    connections.push(options);
    return request({ ...options, hostname: '127.0.0.1', port: server.address().port, ca }, callback);
  };
  const resolve = async host => { resolutions.push(host); return [address]; };
  const fetcher = subscriptionFetcher({ resolve, send: transport });
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(7));
  handles.push(store);
  const source = store.addSource('Demo', url);
  const open = async () => { const h = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(7)); handles.push(h); return h; };
  const refresh = (options = {}, selectedFetcher = fetcher) => {
    const generation = options?.generation ?? store.view().sources.find(row => row.id === source)?.generation;
    return store.refreshSource(source, { ...options, generation }, selectedFetcher);
  };
  return { root, store, source, requests, connections, resolutions, fetcher, transport, resolve, ca, server, open, refresh };
}

// This assertion deliberately checks a fixed public-address policy without
// opening sockets. Test transports below map checked addresses to loopback.
test('destination addresses reject local, special, documentation and IPv4-mapped ranges', () => {
  for (const ip of ['0.0.0.0','10.1.2.3','100.64.0.1','127.0.0.1','169.254.169.254','172.16.1.1',
    '192.0.0.9','192.0.2.1','192.168.1.2','192.88.99.1','198.18.1.1','198.51.100.1','203.0.113.1',
    '224.0.0.1','255.255.255.255','::','::1','::ffff:8.8.8.8','64:ff9b::808:808','fc00::1','fe80::1',
    'ff02::1','2001::1','2001:db8::1','2002:808:808::1','3fff::1','bad']) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8','1.1.1.1','93.184.216.34','2606:4700:4700::1111']) assert.equal(publicAddress(ip), true, ip);
});

test('unsafe sources and mixed DNS answers cannot reach the transport', async () => {
  let sends = 0;
  const send = () => { sends++; throw new Error('should not connect'); };
  const fetcher = subscriptionFetcher({ send, resolve: async () => [address] });
  for (const source of ['http://fixture.invalid/', 'file:///tmp/list','https://127.0.0.1/',
    'https://[::1]/', 'https://2130706433/', 'https://localhost/', 'https://u:p@fixture.invalid/',
    'https://fixture.invalid/#secret']) await assert.rejects(fetcher(source), /DESTINATION_BLOCKED/);
  for (const answers of [[], [address, { address:'127.0.0.1',family:4 }], [{ address:'::1',family:6 }],
    [{ address:address.address, family:6 }], Array(17).fill(address)])
    await assert.rejects(subscriptionFetcher({ send, resolve: async () => answers })(url), /DESTINATION_BLOCKED/);
  assert.equal(sends, 0);
});

test('HTTPS uses a checked IP, original Host and verified TLS identity without URL secrets in output', async t => {
  const f = await fixture(t);
  const revision = await f.refresh();
  assert.equal(revision, 1);
  assert.equal(f.store.view().sources[0].status, 'ready');
  assert.equal(f.connections[0].hostname, address.address);
  assert.equal(f.connections[0].servername, 'fixture.invalid');
  assert.equal(f.connections[0].rejectUnauthorized, true);
  assert.equal(f.connections[0].agent, false);
  assert.equal(f.requests[0].path, '/list?token=synthetic-url-secret');
  assert.equal(f.requests[0].headers.host, 'fixture.invalid');
  assert.equal(f.requests[0].headers['accept-encoding'], 'identity');
  for (const key of ['authorization','cookie','referer']) assert.equal(f.requests[0].headers[key], undefined);
  const view = JSON.stringify(f.store.view());
  for (const value of ['synthetic-url-secret','synthetic-password','proxy.invalid']) assert.ok(!view.includes(value));
});

test('TLS rejects a mismatched domain and an untrusted certificate', async t => {
  const f = await fixture(t);
  await assert.rejects(f.fetcher('https://other.invalid/'), /^Error: FETCH_FAILED$/);
  const untrusted = subscriptionFetcher({ resolve: f.resolve, send: (options, cb) => request({ ...options,
    hostname:'127.0.0.1',port:f.server.address().port }, cb) });
  await assert.rejects(untrusted(url), /^Error: FETCH_FAILED$/);
  assert.equal(f.requests.length, 0);
});

test('same-origin redirects resolve every hop and drop response cookies and metadata', async t => {
  const f = await fixture(t, (req, res) => {
    if (req.url.startsWith('/list')) { res.writeHead(302, { Location:'/next', 'Set-Cookie':'synthetic-cookie' }); res.end(); }
    else res.end(body);
  });
  assert.equal((await f.fetcher(url)).toString(), body);
  assert.deepEqual(f.resolutions, ['fixture.invalid','fixture.invalid']);
  assert.deepEqual(f.requests.map(r=>r.path), ['/list?token=synthetic-url-secret','/next']);
  assert.equal(f.requests[1].headers.cookie, undefined);
});

test('redirects to other origins, HTTP, credentials, fragments and local IPs stop before a second request', async t => {
  let target;
  const f = await fixture(t, (_, res) => { res.writeHead(302, { Location:target }); res.end('synthetic-body-secret'); });
  for (target of ['https://other.invalid/', 'http://fixture.invalid/', 'https://u:p@fixture.invalid/',
    'https://127.0.0.1/', 'https://fixture.invalid/#secret', 'https://fixture.invalid:444/']) {
    const count = f.requests.length;
    await assert.rejects(f.fetcher(url), /^Error: REDIRECT_BLOCKED$/);
    assert.equal(f.requests.length, count+1);
  }
});

test('a DNS rebind at a same-origin redirect is rejected without connecting again', async t => {
  const f = await fixture(t, (_, res) => { res.writeHead(302, {Location:'/next'}); res.end(); });
  let calls = 0;
  const fetcher = subscriptionFetcher({ send:f.transport, resolve: async () => ++calls === 1 ? [address] : [{address:'127.0.0.1',family:4}] });
  await assert.rejects(fetcher(url), /DESTINATION_BLOCKED/);
  assert.equal(calls, 2);
  assert.equal(f.requests.length, 1);
});

test('redirect loops and missing Location headers fail with bounded requests', async t => {
  let missing = false;
  const f = await fixture(t, (_, res) => { res.writeHead(302, missing ? {} : { Location:'/list' }); res.end(); });
  await assert.rejects(f.fetcher(url), /REDIRECT_LIMIT/);
  assert.equal(f.requests.length, 4);
  missing = true;
  await assert.rejects(f.fetcher(url), /REDIRECT_BLOCKED/);
});

test('declared and streamed bodies are bounded and compressed responses are refused', async t => {
  let mode = 'length';
  const f = await fixture(t, (_, res) => {
    if (mode === 'length') { res.writeHead(200, {'Content-Length':4*1024*1024+1}); res.end(); }
    else if (mode === 'encoding') { res.writeHead(200, {'Content-Encoding':'gzip'}); res.end('compressed'); }
    else { res.writeHead(200); res.write(Buffer.alloc(2*1024*1024)); res.end(Buffer.alloc(2*1024*1024+1)); }
  });
  await assert.rejects(f.fetcher(url), /RESPONSE_TOO_LARGE/);
  mode = 'stream'; await assert.rejects(f.fetcher(url), /RESPONSE_TOO_LARGE/);
  mode = 'encoding'; await assert.rejects(f.fetcher(url), /UNSUPPORTED_ENCODING/);
});

test('one deadline covers stalled DNS, headers and body, and cancellation stops a pending request', async t => {
  let mode = 'headers';
  const f = await fixture(t, (_, res) => { if (mode === 'body') {res.writeHead(200); res.write(body);} });
  const stalled = subscriptionFetcher({resolve: () => new Promise(()=>{}),send:f.transport});
  await assert.rejects(stalled(url,{timeoutMs:30}), /FETCH_TIMEOUT/);
  assert.equal(f.requests.length, 0);
  await assert.rejects(f.fetcher(url,{timeoutMs:60}), /FETCH_TIMEOUT/);
  mode='body'; await assert.rejects(f.fetcher(url,{timeoutMs:60}), /FETCH_TIMEOUT/);
  const controller = new AbortController();
  const operation = f.fetcher(url, {signal:controller.signal});
  controller.abort(new Error('synthetic-abort-secret'));
  await assert.rejects(operation, /^Error: FETCH_CANCELLED$/);
});

test('HTTP and parsing failures preserve the full prior catalog and frozen exit', async t => {
  let mode = 'valid';
  const f = await fixture(t, (_, res) => {
    if (mode === 'status') {res.writeHead(503);res.end('synthetic-server-secret');}
    else res.end(mode === 'parse' ? 'invalid: synthetic-parse-secret' : body);
  });
  await f.refresh();
  const selected = f.store.view().nodes[0];
  const id = f.store.createExit('A', {source:f.source,revision:1,node:selected.id}, 20555);
  const before = f.store.view(), material = f.store.material(id,1);
  for (mode of ['status','parse']) {
    await assert.rejects(f.refresh(), error =>
      /^[A-Z_]+$/.test(error.message) && !error.stack.includes('synthetic-'));
    assert.deepEqual(f.store.view().nodes,before.nodes);
    assert.deepEqual(f.store.view().exits,before.exits);
    assert.deepEqual(f.store.material(id,1),material);
    assert.equal(f.store.view().sources[0].last_error,mode === 'status' ? 'HTTP_FAILED' : 'INVALID_NODE_COUNT');
  }
});

test('another connection can commit during a slow fetch and late success cannot overwrite it', async t => {
  const arrived = deferred(), release = deferred();
  const f = await fixture(t, async (_, res) => { arrived.resolve(); await release.promise; res.end(body); });
  const pending = assert.rejects(f.refresh(), /STALE_REFRESH/);
  await arrived.promise;
  const other = await f.open();
  other.publishSubscription(other.beginRefresh(f.source),'socks5://other.invalid:1080#Latest');
  const current = other.view();
  release.resolve();
  await pending;
  assert.deepEqual(f.store.view(), current);
});

test('a late fetch failure cannot change a newer successful catalog', async t => {
  const arrived = deferred(), release = deferred();
  const f = await fixture(t, async (_, res) => { arrived.resolve(); await release.promise; res.writeHead(503);res.end(); });
  const pending = assert.rejects(f.refresh(), /STALE_REFRESH/);
  await arrived.promise;
  f.store.publishSubscription(f.store.beginRefresh(f.source), body);
  const before = f.store.view();
  release.resolve(); await pending;
  assert.deepEqual(f.store.view(), before);
});

test('a newer refresh cancels an older job and close aborts outstanding work', async t => {
  let calls=0;
  const arrived = deferred();
  const f = await fixture(t, (_, res) => {if (++calls===1) arrived.resolve(); else res.end(body);});
  const first = assert.rejects(f.refresh(), /STALE_REFRESH/);
  await arrived.promise;
  await f.refresh();
  await first;
  assert.equal(f.store.view().sources[0].status, 'ready');
  const closing = assert.rejects(f.refresh({}, subscriptionFetcher({resolve:()=>new Promise(()=>{})})), /PROFILE_CLOSED/);
  f.store.close();
  await closing;
});

test('process proxy variables cannot reroute the HTTPS transport', async t => {
  const { createServer: httpServer } = await import('node:http');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const f = await fixture(t);
  let proxyCalls = 0;
  const proxy = httpServer((_, res) => { proxyCalls++; res.writeHead(403); res.end(); });
  proxy.on('connect', (_, socket) => { proxyCalls++; socket.destroy(); });
  proxy.listen(0, '127.0.0.1'); await once(proxy, 'listening');
  t.after(() => new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); }));
  const env = {...process.env, NO_PROXY:'',no_proxy:''};
  for (const name of ['HTTP_PROXY','http_proxy','HTTPS_PROXY','https_proxy','ALL_PROXY','all_proxy'])
    env[name] = `http://127.0.0.1:${proxy.address().port}`;
  const child = spawn(process.execPath,[fileURLToPath(new URL('./fetch-worker.mjs',import.meta.url)),
    String(f.server.address().port),join(f.root,'cert')], {env,stdio:['ignore','pipe','pipe'],timeout:5000});
  let output = '';
  child.stdout.on('data', chunk=> {output += chunk;});
  const closed = once(child,'close');
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  assert.equal((await closed)[0], 0);
  assert.equal(output,'direct\n');
  assert.equal(proxyCalls,0);
  assert.equal(f.requests.length,1);
});

test('truncated bodies and oversized headers fail without exposing remote diagnostics', async t => {
  let mode = 'truncated';
  const f = await fixture(t, (_, res) => {
    if (mode === 'header') { res.setHeader('X-Secret', 's'.repeat(18000)); res.end(body); }
    else { res.writeHead(200, {'Content-Length':2000}); res.write(body); setImmediate(()=>res.destroy()); }
  });
  for (mode of ['truncated','header']) await assert.rejects(f.fetcher(url), /^Error: FETCH_FAILED$/);
});

test('source edits and deletion invalidate in-flight network results', async t => {
  const arrived = [deferred(),deferred()], release = [deferred(),deferred()];
  let index=0;
  const f = await fixture(t, async (_, res) => {const i=index++; arrived[i].resolve();await release[i].promise;res.end(body);});
  let operation = assert.rejects(f.refresh(), /STALE_REFRESH/);
  await arrived[0].promise;
  f.store.updateSource(f.source,1,'Changed','https://fixture.invalid/new');
  release[0].resolve(); await operation;
  assert.equal(f.store.view().sources[0].status,'idle');
  operation = assert.rejects(f.refresh(), /STALE_REFRESH/);
  await arrived[1].promise;
  f.store.removeSource(f.source,2);
  release[1].resolve(); await operation;
  assert.deepEqual(f.store.view(),{sources:[],nodes:[],groups:[],exits:[]});
});

test('source rename preserves a local fetch while URL changes and deletion abort it', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-fetch-cancel-')));
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(9));
  t.after(() => { store.close(); rmSync(root, { recursive: true }); });
  const source = store.addSource('Demo', url);
  function blockedFetch() {
    const started = deferred(), release = deferred();
    let signal;
    const fetcher = async (_url, options) => {
      signal = options.signal;
      started.resolve();
      await Promise.race([
        release.promise,
        new Promise((_, reject) => signal.addEventListener('abort', () => {
          reject(new Error('FETCH_CANCELLED'));
        }, { once: true })),
      ]);
      return body;
    };
    return { fetcher, started, release, get signal() { return signal; } };
  }

  const renamedFetch = blockedFetch();
  const renamed = store.refreshSource(source, { generation: 1 }, renamedFetch.fetcher);
  await renamedFetch.started.promise;
  assert.throws(
    () => store.updateSource(source, 99, 'Stale update', 'https://fixture.invalid/stale'),
    /STALE_SOURCE/,
  );
  assert.equal(renamedFetch.signal.aborted, false);
  store.updateSource(source, 1, 'Renamed', url);
  assert.equal(renamedFetch.signal.aborted, false);
  renamedFetch.release.resolve();
  assert.equal(await renamed, 1);
  assert.equal(store.view().sources[0].status, 'ready');
  assert.equal(store.view().sources[0].generation, 2);

  const changedFetch = blockedFetch();
  const changed = assert.rejects(
    store.refreshSource(source, { generation: 2 }, changedFetch.fetcher), /STALE_REFRESH/,
  );
  await changedFetch.started.promise;
  store.updateSource(source, 2, 'Changed URL', 'https://fixture.invalid/new');
  assert.equal(changedFetch.signal.aborted, true);
  await changed;
  assert.equal(store.view().sources[0].status, 'idle');
  assert.equal(store.view().sources[0].generation, 3);

  const deletedFetch = blockedFetch();
  const deleted = assert.rejects(
    store.refreshSource(source, { generation: 3 }, deletedFetch.fetcher), /STALE_REFRESH/,
  );
  await deletedFetch.started.promise;
  store.removeSource(source, 3);
  assert.equal(deletedFetch.signal.aborted, true);
  await deleted;
  assert.deepEqual(store.view(), { sources: [], nodes: [], groups: [], exits: [] });
});

test('source URL and refresh ticket are acquired under the same database write transaction', async t => {
  const f = await fixture(t);
  const { Database } = await import('bun:sqlite');
  const db = new Database(join(f.root,'profile','profile.sqlite'));
  try {
    db.exec(`CREATE TRIGGER reject_start BEFORE UPDATE OF attempt ON sources
      BEGIN SELECT RAISE(ABORT,'fixture'); END`);
    await assert.rejects(f.refresh(), /fixture/);
    assert.equal(f.requests.length,0);
    assert.equal(f.store.view().sources[0].attempt,0);
    assert.equal(f.store.view().sources[0].status,'idle');
    db.exec('DROP TRIGGER reject_start');
    // The fetch path must use the atomically captured private URL, even when
    // the separately exposed backend accessor is decorated by an adapter.
    f.store.sourceURL = () => { throw new Error('SEPARATE_READ'); };
    await f.refresh();
    assert.equal(f.requests[0].path,'/list?token=synthetic-url-secret');
  } finally {db.close();}
});

test('resolver errors are redacted and invalid refresh options do not leave a pending ticket', async t => {
  const f = await fixture(t);
  const broken = subscriptionFetcher({resolve:()=>{throw new Error('synthetic-dns-secret');},send:f.transport});
  await assert.rejects(broken(url), /^Error: FETCH_FAILED$/);
  const before=f.store.view(), generation=before.sources[0].generation;
  for (const options of [null, {}, {generation,timeoutMs:0}, {generation,timeoutMs:60001},
    {generation,timeoutMs:1.5}, {generation,signal:'secret'}])
    await assert.rejects(f.store.refreshSource(f.source,options,f.fetcher), /INVALID_FETCH_OPTIONS/);
  assert.deepEqual(f.store.view(),before);
  assert.equal(f.requests.length,0);
});

test('manual refresh rejects a stale source generation before starting network work', async t => {
  const f=await fixture(t);
  const staleGeneration=f.store.view().sources[0].generation;
  const peer=await f.open();
  peer.updateSource(f.source,staleGeneration,'Updated','https://fixture.invalid/updated');
  let fetches=0;
  await assert.rejects(
    f.store.refreshSource(f.source,{generation:staleGeneration},async()=>{fetches++;return body;}),
    /STALE_SOURCE/,
  );
  assert.equal(fetches,0);
  assert.equal(f.store.view().sources[0].status,'idle');
  assert.equal(f.store.view().sources[0].generation,staleGeneration+1);
});

test('scheduled jobs use the bounded HTTPS fetch path and postpone a timed-out retry', async t => {
  let stall = false;
  const f = await fixture(t, (_, res) => { if (!stall) res.end(body); });
  const { Database } = await import('bun:sqlite');
  const raw = new Database(join(f.root,'profile','profile.sqlite'));
  const due = () => raw.query('UPDATE sources SET next_refresh_at=? WHERE id=?').run(Date.now()-1,f.source);
  f.store.configureRefresh(f.source,1,60000);
  due();
  const scheduler = f.store.startScheduler({pollMs:60000,timeoutMs:1000},f.fetcher);
  try {
    assert.equal(await scheduler.runOnce(),1);
    assert.equal(f.store.view().sources[0].status,'ready');
    const nodes=f.store.view().nodes;
    stall=true;due();
    assert.equal(await scheduler.runOnce(),1);
    assert.equal(f.store.view().sources[0].last_error,'FETCH_TIMEOUT');
    assert.deepEqual(f.store.view().nodes,nodes);
    assert.equal(await scheduler.runOnce(),0);
    assert.equal(f.requests.length,2);
  } finally { await scheduler.stop();raw.close(); }
});

test('title metadata is opt-in and reaches automatic source names only after successful publication', async t => {
  const f = await fixture(t, (_req, res) => {
    res.setHeader('profile-title', 'base64:' + Buffer.from('测试机场').toString('base64'));
    res.end(body);
  });
  assert.ok(Buffer.isBuffer(await f.fetcher(url)));
  assert.equal((await f.fetcher(url, { metadata: true })).title, '测试机场');
  const id = f.store.addSource('', url);
  assert.equal(f.store.view().sources.find(row => row.id === id).name, 'fixture.invalid');
  const refresh = () => f.store.refreshSource(id, { generation: f.store.view().sources.find(row => row.id === id).generation }, f.fetcher);
  await refresh();
  assert.equal(f.store.view().sources.find(row => row.id === id).name, '测试机场');
  f.store.updateSource(id, 1, '我的名称', url);
  await refresh();
  assert.equal(f.store.view().sources.find(row => row.id === id).name, '我的名称');
  f.store.updateSource(id, 2, '', url);
  await refresh();
  const reopened = await f.open();
  assert.equal(reopened.view().sources.find(row => row.id === id).name, '测试机场');
  assert.equal(reopened.view().sources.find(row => row.id === id).auto_name, 1);
});

test('failed and stale downloads cannot change automatic names or override a concurrent manual rename', async t => {
  const f = await fixture(t);
  const id = f.store.addSource('', url);
  const start = (fetcher, generation = f.store.view().sources.find(row => row.id === id).generation) =>
    f.store.refreshSource(id, { generation }, fetcher);
  await assert.rejects(start(async () => ({ bytes: 'bad content', title: 'Unpublished' })));
  assert.equal(f.store.view().sources.find(row => row.id === id).name, 'fixture.invalid');
  const delay = deferred();
  const first = start(() => delay.promise); first.catch(() => {});
  await start(async () => ({ bytes: body, title: 'Current' }));
  delay.resolve({ bytes: body, title: 'Stale' });
  await assert.rejects(first, /STALE_REFRESH/);
  assert.equal(f.store.view().sources.find(row => row.id === id).name, 'Current');
  const manual = deferred();
  const pending = start(() => manual.promise);
  f.store.updateSource(id, 1, 'Manual', url);
  manual.resolve({ bytes: body, title: 'Remote' }); await pending;
  assert.equal(f.store.view().sources.find(row => row.id === id).name, 'Manual');
});
