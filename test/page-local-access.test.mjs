import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createPageAuthorization } from '../plugin/src/page-authorization.mjs';
import { openAuthorizationStore } from '../plugin/src/page-auth-store.mjs';
import { startPageService } from '../plugin/src/page-service.mjs';
import { startMagpiePageHost } from '../plugin/src/page-host.mjs';
const timeout = {timeout:120000};
function fixture(t, extra = {}) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-local-access-'), keys = new Map(), handles = [], closers = [];
  let time = 1000000, creates = 0;
  const provider = {async read(id) { return keys.has(id) ? Buffer.from(keys.get(id)) : null; },
    async create(id, value) { creates++; assert(!keys.has(id)); keys.set(id, Buffer.from(value)); }};
  const open = (options = {}) => { const auth = createPageAuthorization({root, provider, localAccess:true, now:()=>time, ...extra, ...options}); handles.push(auth); return auth; };
  t.after(async () => {for (const close of closers.reverse()) await close(); for (const auth of handles) await auth.close(); rmSync(root, {recursive:true, force:true});});
  return {root, provider, open, own(close) {closers.push(close);}, advance(ms) {time += ms;}, get creates() {return creates;}};
}
const openPage = (auth, transport = 'embedded') => auth.openPage(auth.issuePage(transport).code, transport);
function request(base, path, {method='GET', headers={}, json, deadline=10000}={}) {
  const body = json === undefined ? undefined : JSON.stringify(json);
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(path, base), {method, headers:{...headers, ...(body === undefined ? {} : {'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(body)})}}, res => {
      let text=''; res.on('data', data => {text+=data;}); res.on('end', () => resolve({status:res.statusCode, headers:res.headers, text, json:()=>JSON.parse(text)})); res.on('error',reject);
    });
    req.on('error', reject); req.setTimeout(deadline,()=>req.destroy(new Error('test_timeout'))); req.end(body);
  });
}
async function serverFixture(t, extra = {}) {
  const f=fixture(t, extra), auth=f.open(), service=await startPageService({authorization:auth});
  f.own(()=>service.close());
  const call=(path, options)=>request(service.url,path,options);
  async function navigate(browser=false) {
    const prefix=browser ? '/browser' : '', document=await call(`${prefix}/`);
    assert.equal(document.status,200,document.text);
    const ticket=document.text.match(/name="mps-page-ticket" content="([A-Za-z0-9_-]{43})"/)[1];
    const response=await call(`${prefix}/api/auth/open`,{method:'POST',headers:{Origin:browser ? service.url : 'null'},json:{ticket}});
    assert.equal(response.status,200,response.text);
    return {...response.json(), cookie:response.headers['set-cookie']?.[0]?.split(';')[0], response, ticket};
  }
  return {...f, auth, service, call, navigate};
}
test('passwordless status and navigation issuance do not create credentials or a business profile', timeout, async t=>{
  const f=fixture(t), auth=f.open();
  assert.equal(auth.status().passwordless,true); auth.issuePage('embedded');
  assert.equal(f.creates,0); assert.equal(existsSync(join(f.root,'authorization')),false);
  await assert.rejects(auth.openPage('x'.repeat(43),'embedded'),{code:'invalid_page_ticket'});
  await assert.rejects(auth.authenticate('x'.repeat(43),'browser'),{code:'unauthorized'});
  assert.equal(f.creates,0);
  assert.throws(()=>auth.issueSetup(),{code:'password_removed'});
  await assert.rejects(auth.login('1','embedded'),{code:'password_removed'});
  await assert.rejects(auth.initialize('x','1'),{code:'password_removed'});
  const session=await openPage(auth); assert.equal(f.creates,1);
  assert(!session.capabilities.includes('accounts.bind')); assert.equal(existsSync(join(f.root,'profile.sqlite')),false);
});
test('document tickets are single use, expire and are separated by transport', timeout, async t=>{
  const f=fixture(t), auth=f.open(), ticket=auth.issuePage('embedded');
  await assert.rejects(auth.openPage(ticket.code,'browser'),{code:'invalid_page_ticket'});
  const results=await Promise.allSettled([auth.openPage(ticket.code,'embedded'),auth.openPage(ticket.code,'embedded')]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const expired=auth.issuePage('browser'); f.advance(60000);
  await assert.rejects(auth.openPage(expired.code,'browser'),{code:'invalid_page_ticket'});
  const browser=await openPage(auth,'browser'); assert.equal(browser.remember,false); assert.equal(browser.token,undefined);
});
test('outstanding navigation tickets are bounded and expired tickets free the allowance', timeout, async t=>{
  const f=fixture(t), auth=f.open();
  for(let i=0;i<128;i++) auth.issuePage('embedded');
  assert.throws(()=>auth.issuePage('browser'),{code:'page_open_rate_limit'});
  f.advance(60000); assert(auth.issuePage('browser').code); assert.equal(f.creates,0);
});
test('password migration retires old sessions and retains account state, preferences and installation identity', timeout, async t=>{
  const f=fixture(t), old=f.open({localAccess:false});
  await old.initialize(old.issueSetup().code,'1'); const previous=await old.login('1','browser',true), oldEmbedded=await old.login('1','embedded'); await old.preferences(previous.id,true); await old.close();
  const db=await openAuthorizationStore({root:f.root,provider:f.provider});
  const admin={name:'synthetic-existing',adminKey:'synthetic-private',baseUrl:'http://127.0.0.1:3425'}, pending={name:'synthetic-pending'};
  db.mutate(record=>{record.admin=admin;record.provisioning=pending;}); const before=db.read();db.close();
  const auth=f.open({accountConnector:{}});
  await assert.rejects(auth.authenticate(previous.renewal,'browser'),{code:'unauthorized'});
  await assert.rejects(auth.renew(oldEmbedded.renewal),{code:'unauthorized'});
  assert.equal(auth.sessionActive(previous.id),false);
  const session=await openPage(auth);
  assert.equal(session.openInBrowser,true); assert.equal(session.installation,previous.installation); assert(session.capabilities.includes('accounts.bind'));
  await assert.rejects(auth.authenticate(previous.renewal,'browser'),{code:'unauthorized'}); await auth.close();
  const migrated=await openAuthorizationStore({root:f.root,provider:f.provider}); const after=migrated.read(); migrated.close();
  assert.equal(after.password,null); assert.equal(after.localAccess,true); assert.equal(after.epoch,before.epoch+1);
  assert.deepEqual(after.admin,admin); assert.deepEqual(after.provisioning,pending);
  const reopened=f.open({accountConnector:{}}); assert.equal((await openPage(reopened)).epoch,after.epoch); assert.equal(f.creates,1);
});
test('repeated navigation retires the oldest sessions without locking out fresh pages', timeout, async t=>{
  const f=fixture(t), auth=f.open(), first=await openPage(auth); let last;
  for(let i=0;i<70;i++) last=await openPage(auth);
  assert.equal(auth.sessionActive(first.id),false); assert.equal(auth.sessionActive(last.id),true);
  await assert.rejects(auth.authenticate(first.token,'embedded'),{code:'unauthorized'});
  assert.equal((await auth.authenticate(last.token,'embedded')).id,last.id);
  const db=await openAuthorizationStore({root:f.root,provider:f.provider}); assert.equal(db.read().sessions.length,64); db.close();
});
test('document responses with navigation tickets cannot be read by opaque-origin fetches', timeout, async t=>{
  const f=await serverFixture(t);
  const document=await f.call('/',{headers:{Origin:'null'}});
  assert.equal(document.status,200); assert.match(document.text,/name="mps-page-ticket" content="[A-Za-z0-9_-]{43}"/);
  assert.equal(document.headers['access-control-allow-origin'],undefined); assert.equal(document.headers['cache-control'],'no-store');
  const head=await f.call('/',{method:'HEAD',headers:{Origin:'null'}}); assert.equal(head.text,'');
  for(const path of ['/auth-client.js','/app.js','/style.css']) assert.equal((await f.call(path,{headers:{Origin:'null'}})).headers['access-control-allow-origin'],undefined);
  assert.equal((await f.call('/api/auth/status',{headers:{Origin:'null'}})).headers['access-control-allow-origin'],'null');
  assert.equal((await f.call('/api/state',{headers:{Origin:'null'}})).status,401);
  assert.equal((await f.call('/browser/',{headers:{Origin:'https://outside.invalid'}})).status,403);
  assert.equal((await f.call('/',{headers:{Origin:'https://outside.invalid'}})).status,403);
});
test('automatic browser sessions use HttpOnly cookies and exact Origin plus CSRF for writes', timeout, async t=>{
  const f=await serverFixture(t), session=await f.navigate(true);
  assert.equal(session.renewal,undefined); assert.equal(session.token,undefined);
  assert.match(session.response.headers['set-cookie'][0],/HttpOnly; SameSite=Strict$/);
  const headers={Origin:f.service.url,Cookie:session.cookie,'X-MPS-CSRF':session.csrf};
  for(const bad of [{Cookie:session.cookie},{...headers,Origin:'null'},{...headers,'X-MPS-CSRF':''}])
    assert.equal((await f.call('/browser/api/auth/preferences',{method:'POST',headers:bad,json:{openInBrowser:true}})).status,403);
  assert.equal((await f.call('/browser/api/auth/preferences',{method:'POST',headers,json:{openInBrowser:true}})).status,200);
  assert.equal((await f.call('/api/auth/session',{headers:{Cookie:session.cookie,Origin:'null'}})).status,401);
  assert.equal((await f.call('/browser/api/auth/open',{method:'POST',headers:{Origin:f.service.url},json:{ticket:session.ticket}})).status,401);
});
test('account authorization and global disconnect still require an active session and explicit consent', timeout, async t=>{
  let writes=0; const connector={async prepare(){return {name:'synthetic',adminKey:'synthetic-private'};},async connect(intent){writes++;return intent;},async verify(){},async remove(){}};
  const f=await serverFixture(t,{accountConnector:connector,canDisconnectAccounts:async()=>true}), session=await f.navigate();
  const headers={Origin:'null',Authorization:`Bearer ${session.token}`};
  assert(!session.capabilities.includes('accounts.bind'));
  for(const body of [{}, {confirm:false}, {password:'1',confirm:true}]) assert.equal((await f.call('/api/auth/accounts/connect',{method:'POST',headers,json:body})).status,400);
  assert.equal(writes,0);
  assert.equal((await f.call('/api/auth/accounts/connect',{method:'POST',headers,json:{confirm:true}})).status,200); assert.equal(writes,1);
  const upgraded=await f.call('/api/auth/session',{headers}); assert(upgraded.json().capabilities.includes('accounts.bind'));
  assert.equal((await f.call('/api/auth/logout-all',{method:'POST',headers,json:{}})).status,400);
  assert.equal((await f.call('/api/auth/logout-all',{method:'POST',headers,json:{confirm:true}})).status,200);
  assert.equal((await f.call('/api/auth/session',{headers})).status,401);
  assert((await f.navigate()).capabilities.includes('accounts.bind'));
});
test('product host grants only capabilities corresponding to enabled backend features', timeout, async t=>{
  const f=fixture(t); const host=await startMagpiePageHost({configDirectory:f.root,port:0,authorizationProvider:f.provider});
  f.own(()=>host.close());
  const document=await request(host.url,'/'), ticket=document.text.match(/name="mps-page-ticket" content="([A-Za-z0-9_-]{43})"/)[1];
  const response=await request(host.url,'/api/auth/open',{method:'POST',headers:{Origin:'null'},json:{ticket}});
  assert.equal(response.status,200,response.text); assert.deepEqual(response.json().capabilities,['profile.read']);
});

test('retired page sessions cannot receive a profile that was still opening during repeated navigation', timeout, async t=>{
  const f=fixture(t), auth=f.open(); let release, entered;
  const gate=new Promise(resolve=>{release=resolve;}), started=new Promise(resolve=>{entered=resolve;});
  const store={view:()=>({sources:[],nodes:[],groups:[],exits:[]}),close(){}};
  const service=await startPageService({authorization:auth,profileManager:{async open(){entered();await gate;return store;}}});
  f.own(()=>{release();return service.close();});
  const first=await openPage(auth);
  // This response is intentionally held while 64 authenticated requests each
  // perform Windows ACL checks. Its deadline must cover that whole sequence.
  const pending=request(service.url,'/api/profile',{headers:{Origin:'null',Authorization:`Bearer ${first.token}`},deadline:120000});
  await started;
  for(let i=0;i<64;i++) {
    const result=await request(service.url,'/api/auth/open',{method:'POST',headers:{Origin:'null'},json:{ticket:auth.issuePage('embedded').code}});
    assert.equal(result.status,200,result.text);
  }
  release(); assert.equal((await pending).status,401); assert.equal(auth.sessionActive(first.id),false);
});

test('a cookie left by an older installation does not prevent first automatic connection', timeout, async t=>{
  const f=await serverFixture(t), port=new URL(f.service.url).port;
  const cookie=`mps_browser_${port}=${'x'.repeat(43)}`;
  assert.equal((await f.call('/browser/api/auth/session',{headers:{Cookie:cookie}})).status,401);
  assert.equal(existsSync(join(f.root,'authorization')),false);
  const session=await f.navigate(true); assert.equal(session.transport,'browser'); assert.notEqual(session.cookie,cookie);
});
test('a retained password-era browser cookie is rejected so navigation can migrate without a password prompt', timeout, async t=>{
  const f=fixture(t), old=f.open({localAccess:false});
  await old.initialize(old.issueSetup().code,'1'); const previous=await old.login('1','browser',true); await old.close();
  const auth=f.open(), service=await startPageService({authorization:auth}); f.own(()=>service.close());
  const cookie=`mps_browser_${new URL(service.url).port}=${previous.renewal}`;
  assert.equal((await request(service.url,'/browser/api/auth/session',{headers:{Cookie:cookie}})).status,401);
  const document=await request(service.url,'/browser/'), ticket=document.text.match(/name="mps-page-ticket" content="([A-Za-z0-9_-]{43})"/)[1];
  const response=await request(service.url,'/browser/api/auth/open',{method:'POST',headers:{Origin:service.url,Cookie:cookie},json:{ticket}});
  assert.equal(response.status,200,response.text); assert.notEqual(response.json().id,previous.id);
  assert.equal((await request(service.url,'/browser/api/auth/session',{headers:{Cookie:response.headers['set-cookie'][0].split(';')[0]}})).status,200);
});
