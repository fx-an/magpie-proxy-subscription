import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { coreDownloader } from '../plugin/src/core-download.mjs';
import { coreReleases } from '../plugin/src/core-releases.mjs';

const body = Buffer.from('synthetic official archive'), address = {address:'93.184.216.34',family:4};
const name='mihomo-darwin-arm64-v1.19.35.gz';
const release={version:'1.19.35',archive:{name,size:body.length,sha256:createHash('sha256').update(body).digest('hex'),
  url:`https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/${name}`}};
const cdn='https://release-assets.githubusercontent.com/github-production-release-asset/fixture/archive?signature=private-canary';
function fixture(replies=[{body}]) {
  const calls=[],requests=[],responses=[],hosts=[];
  const send=(options,callback)=>{
    calls.push(options);
    const req=new EventEmitter();
    req.destroy=()=>{req.destroyed=true;};
    req.end=()=>queueMicrotask(()=>{
      const reply=replies[calls.indexOf(options)]??{body};
      if(reply.error){req.emit('error',new Error('remote-private-canary'));return;}
      const res=new PassThrough();responses.push(res);
      res.statusCode=reply.status??200;res.headers={...reply.headers};res.rawHeaders=reply.rawHeaders??Object.entries(res.headers).flat();
      res.complete=reply.complete??true;callback(res);
      if(reply.hang||res.destroyed)return;
      if(reply.aborted){res.emit('aborted');return;}
      res.end(reply.body??Buffer.alloc(0));
    });
    requests.push(req);return req;
  };
  const download=coreDownloader({send,resolve:async host=>{hosts.push(host);return [address];}});
  return {download,send,calls,requests,responses,hosts};
}
test('core download checks exact pinned bytes and keeps TLS identity while connecting to a checked address',async()=>{
  const f=fixture([{body,headers:{'content-length':String(body.length)}}]);
  assert.deepEqual(await f.download(release),body);
  assert.equal(f.calls.length,1);
  const options=f.calls[0];
  assert.equal(options.hostname,address.address);assert.equal(options.servername,'github.com');
  assert.equal(options.rejectUnauthorized,true);assert.equal(options.agent,false);
  assert.equal(options.headers.Host,'github.com');assert.equal(options.headers['Accept-Encoding'],'identity');
  assert.equal(options.headers.Authorization,undefined);assert.equal(options.headers.Cookie,undefined);
  assert.equal(options.headers.Referer,undefined);
});
test('official GitHub asset redirects resolve afresh and do not forward response cookies',async()=>{
  const f=fixture([{status:302,headers:{location:cdn,'set-cookie':'private-cookie'}},{body}]);
  assert.deepEqual(await f.download(release),body);
  assert.deepEqual(f.hosts,['github.com','release-assets.githubusercontent.com']);
  assert.equal(f.calls[1].headers.Host,'release-assets.githubusercontent.com');
  assert.equal(f.calls[1].headers.Cookie,undefined);assert.equal(f.calls[1].headers.Authorization,undefined);
});
test('arbitrary hosts, HTTP, credentials, ports, fragments and non-asset CDN paths cannot be redirects',async()=>{
  for(const location of ['https://evil.invalid/archive',cdn.replace('https:','http:'),cdn.replace('https://','https://u:p@'),
    cdn.replace('.com/','.com:8443/'),`${cdn}#fragment`,'https://release-assets.githubusercontent.com/unrelated',
    'https://github.com/other/project/releases/download/file']){
    const f=fixture([{status:302,headers:{location}}]);
    await assert.rejects(f.download(release),/^Error: CORE_DOWNLOAD_BLOCKED$/);assert.equal(f.calls.length,1);
  }
});
test('redirect count and duplicate Location headers are bounded',async()=>{
  const f=fixture(Array(4).fill({status:302,headers:{location:cdn}}));
  await assert.rejects(f.download(release),/CORE_DOWNLOAD_BLOCKED/);assert.equal(f.calls.length,4);
  const duplicate=fixture([{status:302,headers:{location:cdn},rawHeaders:['Location',cdn,'Location',cdn]}]);
  await assert.rejects(duplicate.download(release),/CORE_DOWNLOAD_BLOCKED/);
});
test('download refuses mixed, local, invalid and oversized DNS answers before opening a connection',async()=>{
  for(const answers of [[],[address,{address:'127.0.0.1',family:4}],[{address:'::1',family:6}],
    [{address:address.address,family:6}],Array(17).fill(address)]){
    let calls=0;const download=coreDownloader({resolve:async()=>answers,send(){calls++;throw Error('unexpected');}});
    await assert.rejects(download(release),/CORE_DOWNLOAD_BLOCKED/);assert.equal(calls,0);
  }
});
test('every redirected host gets the same checked-address policy',async()=>{
  const f=fixture([{status:302,headers:{location:cdn}}]);let lookups=0;
  const download=coreDownloader({send:f.send,resolve:async()=>++lookups===1?[address]:[{address:'127.0.0.1',family:4}]});
  await assert.rejects(download(release),/CORE_DOWNLOAD_BLOCKED/);assert.equal(f.calls.length,1);
});
test('size, content encoding, truncation and digest mismatch fail before bytes are returned',async()=>{
  for(const reply of [{body:Buffer.concat([body,body])},{body:body.subarray(0,-1)},
    {body:Buffer.alloc(body.length,0)},{body,headers:{'content-length':String(body.length+1)}},
    {body,headers:{'content-encoding':'gzip'}},{body,complete:false}]){
    const f=fixture([reply]);await assert.rejects(f.download(release),/^Error: INVALID_CORE_ARCHIVE$/);
  }
});
test('remote and response failures return fixed codes without signed URLs or diagnostic bodies',async()=>{
  for(const reply of [{status:403,body:Buffer.from('private-canary')},{error:true},{aborted:true}]){
    const f=fixture([reply]);await assert.rejects(f.download(release),/^Error: CORE_DOWNLOAD_FAILED$/);
  }
});
test('timeout covers unresolved DNS and cancellation closes an in-flight request',async()=>{
  const timeout=coreDownloader({resolve:()=>new Promise(()=>{}),send(){throw Error('unexpected');}});
  await assert.rejects(timeout(release,{timeoutMs:5}),/CORE_DOWNLOAD_TIMEOUT/);
  const f=fixture([{hang:true}]),controller=new AbortController(),job=f.download(release,{signal:controller.signal});
  await new Promise(resolve=>setTimeout(resolve,5));controller.abort();
  await assert.rejects(job,/CORE_DOWNLOAD_CANCELLED/);assert.equal(f.requests[0].destroyed,true);
  const stopped=new AbortController();stopped.abort();
  const next=fixture();await assert.rejects(next.download(release,{signal:stopped.signal}),/CORE_DOWNLOAD_CANCELLED/);
  assert.equal(next.calls.length,0);
});
test('only fixed release-shaped metadata and bounded archive sizes reach the network',async()=>{
  const f=fixture();
  for(const value of [{...release,archive:{...release.archive,url:'https://evil.invalid/archive'}},
    {...release,archive:{...release.archive,size:33*1024*1024}},
    {...release,archive:{...release.archive,sha256:'invalid'}},
    {...release,archive:{...release.archive,name:'../archive'}}])
    await assert.rejects(f.download(value),/CORE_DOWNLOAD_BLOCKED/);
  for(const timeoutMs of [0,-1,180001,Infinity])await assert.rejects(f.download(release,{timeoutMs}),/INVALID_DOWNLOAD_OPTIONS/);
  assert.equal(f.calls.length,0);
  for(const record of coreReleases){
    const stopped=new AbortController();stopped.abort();
    await assert.rejects(f.download(record,{signal:stopped.signal}),/CORE_DOWNLOAD_CANCELLED/);
  }
});

test('runtime transport retains host proxy handling, manual redirects and strict TLS without exposing credentials',async()=>{
  const calls=[];
  const download=coreDownloader({resolve:async()=>[address],fetcher:async(url,options)=>{
    calls.push({url,options});
    return calls.length===1?new Response(null,{status:302,headers:{location:cdn,'set-cookie':'private-canary'}}):
      new Response(body,{headers:{'content-length':String(body.length)}});
  }});
  assert.deepEqual(await download(release),body);assert.equal(calls.length,2);
  for(const {options} of calls){
    assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');
    assert.equal(options.tls.rejectUnauthorized,true);assert.equal(options.proxy,undefined);
    assert.equal(options.headers.Cookie,undefined);assert.equal(options.headers.Authorization,undefined);
    assert.equal(options.headers.Referer,undefined);
  }
});
test('Magpie proxy presence selects the host fetch wrapper without copying its proxy into requests',()=>{
  for(const name of ['MAGPIE_HTTPS_PROXY','MAGPIE_https_proxy']){
    const env={...process.env};
    for(const key of Object.keys(env))if(/^(MAGPIE_)?(HTTPS?|ALL)_PROXY$/i.test(key))delete env[key];
    env[name]='synthetic-host-proxy-canary';
    const code=`
      import assert from 'node:assert/strict';
      import {coreDownloader} from ${JSON.stringify(new URL('../plugin/src/core-download.mjs',import.meta.url).href)};
      const bytes=Buffer.from(${JSON.stringify(body.toString())});
      let calls=0;
      globalThis.fetch=async(url,options)=>{
        calls++;
        assert.equal(url,${JSON.stringify(release.archive.url)});
        assert.equal(options.proxy,undefined);
        assert.equal(options.redirect,'manual');
        assert.equal(options.tls.rejectUnauthorized,true);
        assert(!JSON.stringify(options).includes('synthetic-host-proxy-canary'));
        return new Response(bytes);
      };
      const download=coreDownloader({resolve:async()=>[${JSON.stringify(address)}]});
      assert.deepEqual(await download(${JSON.stringify(release)}),bytes);
      assert.equal(calls,1);
    `;
    const result=spawnSync(process.execPath,['-e',code],{env,encoding:'utf8',timeout:10000});
    assert.equal(result.status,0,result.stderr);
  }
});
test('runtime transport enforces the same size, hash, encoding and response policy',async()=>{
  for(const response of [()=>new Response(Buffer.concat([body,body])),()=>new Response(body.subarray(0,-1)),
    ()=>new Response(Buffer.alloc(body.length)),()=>new Response(body,{headers:{'content-encoding':'gzip'}}),
    ()=>new Response(body,{headers:{'content-length':'99999'}})]){
    const download=coreDownloader({resolve:async()=>[address],fetcher:async()=>response()});
    await assert.rejects(download(release),/INVALID_CORE_ARCHIVE/);
  }
  for(const response of [()=>new Response('private-canary',{status:403}),
    ()=>new Response(null,{status:302,headers:{location:'https://evil.invalid/archive'}})]){
    const download=coreDownloader({resolve:async()=>[address],fetcher:async()=>response()});
    await assert.rejects(download(release),/CORE_DOWNLOAD_(FAILED|BLOCKED)/);
  }
});
test('cancelling a pending runtime body releases its reader and returns a fixed code',async()=>{
  let started,cancelled=false;const entered=new Promise(resolve=>{started=resolve;});
  const controller=new AbortController();
  const download=coreDownloader({resolve:async()=>[address],fetcher:async()=>{
    started();return new Response(new ReadableStream({cancel(){cancelled=true;}}));
  }});
  const job=download(release,{signal:controller.signal});await entered;
  await new Promise(resolve=>setTimeout(resolve,5));controller.abort();
  await assert.rejects(job,/CORE_DOWNLOAD_CANCELLED/);assert.equal(cancelled,true);
});
