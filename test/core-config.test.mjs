import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
  symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Database } from 'bun:sqlite';
import initialize, { openProfile, coreBackend } from '../plugin/index.mjs';
import { buildCoreConfig } from '../plugin/src/core-config.mjs';
import { coreConfigChecker, verifyCoreExecutable, coreRelease } from '../plugin/src/core-check.mjs';
const key = new Uint8Array(32).fill(7);
const auth = randomBytes(32).toString('base64url');
const connection = JSON.stringify({server:'proxy.invalid',port:8080,username:'user',password:'synthetic-password'});
const build = (protocol='http',input=connection,options={port:31111,auth}) => buildCoreConfig(protocol,input,options);
async function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'magpie-core-config-'))),handles=[];
  t.after(()=>{for(const handle of handles)handle.close();rmSync(root,{recursive:true});});
  const open=async()=>{const h=await openProfile(join(root,'profile'),key);handles.push(h);return h;};
  const store=await open();
  const source=store.addSource('Synthetic','https://example.invalid/list?token=synthetic-source-secret');
  const publish=(text='http://user:synthetic-password@proxy.invalid:8080#Untrusted%20label')=>store.publishSubscription(store.beginRefresh(source),text);
  const raw=()=>{const h=new Database(join(root,'profile','profile.sqlite'));handles.push(h);return h;};
  const select=()=>{const node=store.view().nodes[0];return {source,revision:node.revision,node:node.id};};
  publish();
  const id=store.createExit('Exit label',select(),21111);
  return {root,open,store,source,publish,raw,select,id};
}
function checker(mode='ok',inspect=()=>{}) {
  let child,stage;
  const check=coreConfigChecker({verify:()=>process.execPath,launch:(binary,args,options)=>{
    stage=args[2];inspect(binary,args,options);
    child=spawn(binary,[fileURLToPath(new URL('./core-check-worker.mjs',import.meta.url)),mode,stage],options);
    return child;
  }});
  return {check,child:()=>child,stage:()=>stage};
}

test('fixed-node config uses one loopback authenticated listener and one explicit proxy rule',()=>{
  for(const protocol of ['http','socks5']) {
    const plan=build(protocol),config=JSON.parse(plan.text);
    assert.equal(Object.isFrozen(plan),true);
    assert.equal(config['mixed-port'],31111);
    assert.equal(config['bind-address'],'127.0.0.1');
    assert.equal(config['allow-lan'],false);
    assert.deepEqual(config.authentication,[`magpie:${auth}`]);
    assert.deepEqual(config['skip-auth-prefixes'],[]);
    assert.deepEqual(config.proxies,[{name:'selected',type:protocol,...JSON.parse(connection),udp:false}]);
    assert.deepEqual(config.rules,['MATCH,selected']);
    assert.deepEqual(config['proxy-groups'],[]);
    assert.deepEqual(config['proxy-providers'],{});
    assert.deepEqual(config['rule-providers'],{});
    assert.equal(config.mode,'rule');
  }
});

test('configuration disables alternate listeners, control endpoints and external resource features',()=>{
  const config=JSON.parse(build().text);
  for(const key of ['port','socks-port','redir-port','tproxy-port'])assert.equal(config[key],0);
  for(const key of ['external-controller','external-controller-tls','external-controller-unix','external-controller-pipe',
    'external-doh-server','external-ui','external-ui-url','external-ui-name','secret'])assert.equal(config[key],'');
  for(const feature of ['dns','tun','ntp','iptables','tuic-server','sniffer'])assert.equal(config[feature].enable,false);
  assert.equal(config['geo-auto-update'],false);
  assert.deepEqual(Object.values(config['geox-url']),['','','','']);
  assert.deepEqual(config.dns.nameserver,[]);
  assert.deepEqual(config.dns['default-nameserver'],['127.0.0.1:1']);
  assert.deepEqual(config.listeners,[]);assert.deepEqual(config.tunnels,[]);
  assert.deepEqual(config.profile,{'store-selected':false,'store-fake-ip':false});
});

test('ambiguous legacy payloads, extra fields and injection strings are refused before generation',()=>{
  for(const input of ['synthetic fixture', 'null','[]',connection.replace('"port":8080','"port":8081,"port":8080'),
    JSON.stringify({...JSON.parse(connection),rules:['MATCH,DIRECT']}),JSON.stringify({...JSON.parse(connection),tls:true}),
    connection.replace('proxy.invalid','bad\\nhost'),connection.replace('"port":8080','"port":"8080"'),
    connection.replace('proxy.invalid','127.1')])assert.throws(()=>build('http',input),/^Error: INVALID_NODE_MATERIAL$/);
  assert.throws(()=>build('direct'),/INVALID_NODE_MATERIAL/);
  for(const port of [0,443,65536,'3000',3000.5])assert.throws(()=>build('http',connection,{port,auth}),/INVALID_INTERNAL_PORT/);
  for(const token of ['', 'a:b','a'.repeat(43),'x'.repeat(44),'a\n'])
    assert.throws(()=>build('http',connection,{port:31111,auth:token}),/INVALID_INTERNAL_AUTH/);
});

test('special credential punctuation remains JSON data and cannot introduce rules or endpoints',()=>{
  const data={server:'2001:db8::1',port:1080,username:'u@host',password:'p:/# " {rules: MATCH,DIRECT}'};
  const config=JSON.parse(build('socks5',JSON.stringify(data)).text);
  assert.equal(config.proxies[0].password,data.password);
  assert.deepEqual(config.rules,['MATCH,selected']);
  assert.equal(config['external-controller'],'');
});

test('generated config stays bound to the frozen snapshot through refresh, address changes and reopen',async t=>{
  const f=await fixture(t);
  const options={port:31111,auth};
  const before=f.store.prepareCoreConfig(f.id,1,options),material=f.store.material(f.id,1);
  f.publish('socks5://new.invalid:1080#Updated');
  f.store.updateSource(f.source,1,'Changed','https://other.invalid/list');
  assert.deepEqual(f.store.prepareCoreConfig(f.id,1,options),before);
  assert.deepEqual((await f.open()).prepareCoreConfig(f.id,1,options),before);
  assert.equal(JSON.parse(before.plan.text).proxies[0].server,'proxy.invalid');
  assert.ok(!before.plan.text.includes(material.auth));
  const view=JSON.stringify(f.store.view());
  for(const secret of [auth,'synthetic-password','proxy.invalid','synthetic-source-secret'])assert.ok(!view.includes(secret));
});

test('explicit replacement changes config digest and stale or retired exits cannot prepare material',async t=>{
  const f=await fixture(t),options={port:31111,auth};
  const first=f.store.prepareCoreConfig(f.id,1,options);
  f.publish('socks5://new.invalid:1080#Updated');
  f.store.replaceSnapshot(f.id,1,f.select());
  assert.throws(()=>f.store.prepareCoreConfig(f.id,1,options),/STALE_EXIT/);
  const next=f.store.prepareCoreConfig(f.id,2,options);
  assert.notEqual(next.plan.digest,first.plan.digest);
  assert.equal(JSON.parse(next.plan.text).proxies[0].type,'socks5');
  f.store.retireUnbound(f.id,2);
  assert.throws(()=>f.store.prepareCoreConfig(f.id,3,options),/STALE_EXIT/);
});

test('internal port cannot reuse an active, disabled or permanently reserved exit port',async t=>{
  const f=await fixture(t);
  const other=f.store.createExit('Other',f.select(),21112);
  f.store.retireUnbound(other,1);f.store.pruneHistory();
  for(const port of [21111,21112])assert.throws(()=>f.store.prepareCoreConfig(f.id,1,{port,auth}),/PORT_RESERVED/);
  assert.equal(JSON.parse(f.store.prepareCoreConfig(f.id,1,{port:31111,auth}).plan.text)['mixed-port'],31111);
});

test('corrupt encrypted snapshots fail before any core configuration is returned',async t=>{
  const f=await fixture(t),raw=f.raw();
  raw.exec("UPDATE nodes SET payload='tampered'");
  assert.throws(()=>f.store.prepareCoreConfig(f.id,1,{port:31111,auth}),/PROTECTED_DATA_UNAVAILABLE/);
});

test('offline check uses private files, isolated environment, fixed flags and removes material after exit',async t=>{
  const f=await fixture(t),plan=build();
  const {check,stage,child}=checker('ok',(binary,args,options)=>{
    assert.equal(binary,process.execPath);assert.equal(args[0],'-t');assert.equal(args[1],'-d');assert.equal(args[3],'-f');
    assert.equal(statSync(args[2]).mode & 0o777,0o700);assert.equal(statSync(args[4]).mode & 0o777,0o600);
    assert.equal(readFileSync(args[4],'utf8'),plan.text);
    assert.equal(options.cwd,args[2]);assert.deepEqual(options.stdio,['ignore','pipe','pipe']);
    assert.equal(Object.keys(options.env).length,6);
    assert.ok(!Object.keys(options.env).some(k=>/CLASH|PROXY|DYLD|PATH/.test(k)));
  });
  const result=await check(plan,{directory:f.root,executable:'trusted fixture'});
  assert.deepEqual(result,{valid:true,coreVersion:'1.19.35',configDigest:plan.digest});
  assert.equal(child().exitCode,0);assert.ok(!existsSync(stage()));
  for(const secret of [auth,'synthetic-password','proxy.invalid'])assert.ok(!JSON.stringify(result).includes(secret));
});

test('only original generated plans can be checked, and cancellation before launch leaves no files',async t=>{
  const f=await fixture(t),plan=build();let calls=0;
  const check=coreConfigChecker({verify:()=>{calls++;return process.execPath;}});
  for(const value of [null,plan.text,{...plan},Object.freeze({text:'rules: [MATCH,DIRECT]',digest:plan.digest})])
    await assert.rejects(check(value,{directory:f.root}),/INVALID_CORE_CONFIG/);
  const controller=new AbortController();controller.abort(new Error('secret'));
  await assert.rejects(check(plan,{directory:f.root,signal:controller.signal}),/CORE_CHECK_CANCELLED/);
  assert.equal(calls,0);assert.deepEqual(readdirSync(f.root),['profile']);
});

test('failed checks and excessive diagnostics return fixed errors and clean up after child exit',async t=>{
  const f=await fixture(t);
  for(const mode of ['reject','flood']){
    const {check,stage,child}=checker(mode);
    await assert.rejects(check(build(),{directory:f.root}),error=>error.message==='CORE_CHECK_FAILED'&&!error.stack.includes('synthetic-password'));
    assert.ok(child().exitCode!==null||child().signalCode!==null);assert.ok(!existsSync(stage()));
  }
});

test('cancellation kills only the owned check child and waits for it before removing files',async t=>{
  const f=await fixture(t),controller=new AbortController(),{check,stage,child}=checker('wait');
  const pending=assert.rejects(check(build(),{directory:f.root,signal:controller.signal}),/CORE_CHECK_CANCELLED/);
  await once(child().stdout,'data');
  assert.ok(existsSync(join(stage(),'worker.ready')));controller.abort();await pending;
  assert.equal(child().signalCode,'SIGKILL');assert.ok(!existsSync(stage()));
});

test('the five-second deadline terminates a stalled check and removes its private directory', {timeout:8000},async t=>{
  const f=await fixture(t),{check,stage,child}=checker('wait');
  await assert.rejects(check(build(),{directory:f.root}),/CORE_CHECK_FAILED/);
  assert.equal(child().signalCode,'SIGKILL');assert.ok(!existsSync(stage()));
});

test('unavailable, modified and symlink executables are rejected without execution',async t=>{
  const f=await fixture(t),path=join(f.root,'unverified');
  writeFileSync(path,'synthetic unverified binary',{mode:0o700});
  symlinkSync(path,join(f.root,'link'));
  for(const candidate of [path,join(f.root,'link'),join(f.root,'missing'),'relative'])
    assert.throws(()=>verifyCoreExecutable(candidate),/CORE_UNAVAILABLE/);
  await assert.rejects(coreConfigChecker()(build(),{directory:f.root,executable:path}),/CORE_UNAVAILABLE/);
  truncateSync(path,coreRelease().size); // Exact-size corruption must fail the SHA check.
  assert.throws(()=>verifyCoreExecutable(path),/CORE_UNAVAILABLE/);
  await assert.rejects(coreConfigChecker()(build(),{directory:join(f.root,'missing'),executable:path}),/UNSAFE_CHECK_DIRECTORY/);
  assert.deepEqual(await initialize.server({}, { experimentalPageService: false }),{});
  const backend=await coreBackend();
  assert.equal(typeof backend.checkCoreConfig,'function');
  assert.equal(backend.checkedCore.version,'1.19.35');
});


test('store preparation validates backend port and keeps internal authentication separate from the exit',async t=>{
  const f=await fixture(t);
  for(const port of [undefined,null,'31111',0,65536,1.1])
    assert.throws(()=>f.store.prepareCoreConfig(f.id,1,{port,auth}),/INVALID_INTERNAL_PORT/);
  assert.throws(()=>f.store.prepareCoreConfig(f.id,1,{port:31111,auth:f.store.material(f.id,1).auth}),/INTERNAL_AUTH_REUSE/);
});

test('an executable launch error leaves no child process or private configuration behind',async t=>{
  const f=await fixture(t);
  const check=coreConfigChecker({verify:()=>join(f.root,'missing')});
  await assert.rejects(check(build(),{directory:f.root}),/^Error: CORE_CHECK_FAILED$/);
  assert.deepEqual(readdirSync(f.root),['profile']);
});
