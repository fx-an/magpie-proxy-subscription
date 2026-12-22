import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseSubscription } from '../plugin/src/subscription.mjs';
import { canonicalConnection } from '../plugin/src/connection.mjs';
import { buildCoreConfig } from '../plugin/src/core-config.mjs';
import { openStore } from '../plugin/src/store.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { pageOperationError } from '../plugin/src/page-operations.mjs';
import { publicState } from '../plugin/src/public-state.mjs';
import { defaultLatencyURL } from '../plugin/src/latency-policy.mjs';
import { createManagedProfile, openManagedProfile, backupProfile, restoreProfile } from '../plugin/src/managed.mjs';
import { vlessNode, hysteria2Node, anytlsNode, modernSubscription } from './fixtures/modern-subscription.mjs';

const options = { port: 31111, auth: randomBytes(32).toString('base64url') };
test('full Clash profiles import VLESS Reality and Hysteria2 without inheriting host-wide settings', () => {
  const result = parseSubscription(modernSubscription());
  assert.deepEqual(result.nodes.map(node => node.protocol), ['vless', 'hysteria2']);
  assert.equal(result.groups.length, 1);
  assert.deepEqual(result.groups[0].members.at(-1), { builtin: 'DIRECT' });
  for (const [index, node] of result.nodes.entries()) {
    const config = JSON.parse(buildCoreConfig(node.protocol, node.connection, options).text);
    const original = [vlessNode, hysteria2Node][index];
    assert.equal(config.proxies[0].type, original.type);
    for (const key of Object.keys(original).filter(key => !['name', 'type', 'udp'].includes(key)))
      assert.deepEqual(config.proxies[0][key], original[key]);
    assert.equal(config.proxies[0].name, 'selected');
    assert.equal(config.proxies[0].udp, false);
    assert.equal(config['allow-lan'], false);
    assert.equal(config['mixed-port'], options.port);
    assert.equal(config['external-controller'], '');
    assert.equal(config.tun.enable, false);
    assert.equal(config.dns.enable, false);
    assert.deepEqual(config.rules, ['MATCH,selected']);
  }
});

test('modern node validation rejects extra execution fields, unsafe TLS, malformed credentials and options', () => {
  for (const edit of [
    { uuid: 'invalid' }, { network: 'unsupported' }, { tls: false },
    { 'reality-opts': { 'public-key': 'invalid' } },
    { 'reality-opts': { ...vlessNode['reality-opts'], 'short-id': 'abc' } },
    { 'reality-opts': { ...vlessNode['reality-opts'], file: '/private/canary' } },
    { 'reality-opts': { ...vlessNode['reality-opts'], 'support-x25519mlkem768': 'true' } },
    { 'skip-cert-verify': true }, { certificate: '/private/canary' },
    { 'dialer-proxy': 'DIRECT' }, { 'interface-name': 'en0' }, { udp: 'true' },
    { alpn: ['h2\ninjected'] },
  ]) assert.throws(() => parseSubscription(modernSubscription([{ ...vlessNode, ...edit }])));
  for (const edit of [
    { password: '' }, { obfs: 'unsupported' }, { 'obfs-password': '' },
    { 'skip-cert-verify': true }, { 'private-key': '/private/canary' }, { alpn: 'h3' },
  ]) assert.throws(() => parseSubscription(modernSubscription([{ ...hysteria2Node, ...edit }])));
  assert.throws(() => canonicalConnection('vmess', { server: 'proxy.invalid', port: 443 }), /UNSUPPORTED_PROTOCOL/);
});

test('ignored profile sections remain inert while duplicate keys, aliases and tags stay rejected', () => {
  const baseline = parseSubscription(modernSubscription());
  const doc = JSON.parse(modernSubscription());
  doc['proxy-providers'] = { remote: { type: 'http', url: 'https://private.invalid/canary', path: '/private/canary' } };
  doc['rule-providers'] = doc['proxy-providers'];
  assert.deepEqual(parseSubscription(JSON.stringify(doc)), baseline);
  for (const input of [
    modernSubscription().replace('"rules":', '"rules":[],"rules":'),
    'proxies: &nodes []\nrules: *nodes',
    'proxies: []\nrules: !!str canary',
    modernSubscription().replace('"rules":', '"__proto__":{},"rules":'),
  ]) assert.throws(() => parseSubscription(input));
});

test('modern connections survive encrypted storage, frozen selection and reopening without leaking to views', () => {
  const root = temporaryPrivateDirectory(tmpdir(), 'modern-subscription-'), key = randomBytes(32);
  let store;
  try {
    store = openStore(root, key);
    const source = store.addSource('Synthetic', 'https://source.invalid/subscription');
    const revision = store.publishSubscription(store.beginRefresh(source), modernSubscription());
    const nodes = store.view().nodes;
    assert.equal(nodes.length, 2);
    assert.deepEqual(store.view().groups[0].members.at(-1), { builtin: 'DIRECT' });
    assert(!JSON.stringify(store.view()).includes(hysteria2Node.password));
    const exits = nodes.map((node, index) => store.createExit(`Exit ${index}`,
      { source, revision, node: node.id }, 21111 + index));
    const plans = exits.map(exit => store.prepareCoreConfig(exit, 1, options));
    store.close(); store = openStore(root, key, true);
    assert.deepEqual(store.view().groups[0].members.at(-1), { builtin: 'DIRECT' });
    for (const [index, exit] of exits.entries()) assert.deepEqual(store.prepareCoreConfig(exit, 1, options), plans[index]);
    const disk = readFileSync(join(root, 'profile.sqlite')).toString('latin1');
    for (const value of [hysteria2Node.password, hysteria2Node['obfs-password'], vlessNode.uuid])
      assert.equal(disk.includes(value), false);
  } finally { store?.close(); key.fill(0); rmSync(root, { recursive: true, force: true }); }
});

test('subscription failures preserve safe diagnostic codes at the page boundary', () => {
  for (const code of ['INVALID_DOCUMENT', 'UNSUPPORTED_PROTOCOL', 'UNSUPPORTED_FIELD', 'INVALID_NODE_OPTION',
    'INVALID_SUBSCRIPTION', 'INVALID_URI', 'INVALID_CREDENTIALS', 'UNSUPPORTED_TLS_POLICY'])
    assert.equal(pageOperationError(new Error(code)), code);
  assert.equal(pageOperationError(new Error('private-canary.invalid/token')), 'OPERATION_FAILED');
});

test('managed backup and restore preserve modern nodes and inert builtin group members', async () => {
  const root = temporaryPrivateDirectory(tmpdir(), 'modern-backup-'), keys = new Map(), stores = [];
  const provider = {
    async read(id) { return Buffer.from(keys.get(id)); },
    async create(id, value) { keys.set(id, Buffer.from(value)); },
  };
  try {
    const store = await createManagedProfile(root, 'main', provider); stores.push(store);
    const source = store.addSource('Synthetic', 'https://source.invalid/subscription');
    store.publishSubscription(store.beginRefresh(source), modernSubscription());
    const expected = store.view();
    const file = await backupProfile(root, 'main', provider, root);
    await restoreProfile(root, 'restored', provider, file);
    const restored = await openManagedProfile(root, 'restored', provider); stores.push(restored);
    assert.deepEqual(restored.view(), expected);
    assert.deepEqual(restored.view().groups[0].members.at(-1), { builtin: 'DIRECT' });
  } finally {
    for (const store of stores) store.close();
    for (const key of keys.values()) key.fill(0);
    rmSync(root, { recursive: true, force: true });
  }
});

test('AnyTLS raw and Base64 links preserve password, explicit port, labels and TLS options', () => {
  const password='synthetic:anytls@password/#?+%中';
  const uri=`anytls://${encodeURIComponent(password)}@EDGE.invalid:443/?type=tcp&insecure=0&fp=chrome&sni=sni.invalid&alpn=h2%2Chttp%2F1.1#%E8%8A%82%E7%82%B9%20A`;
  const expected=parseSubscription(JSON.stringify({proxies:[{name:'节点 A',type:'anytls',server:'edge.invalid',port:443,
    password,sni:'sni.invalid',alpn:['h2','http/1.1'],'skip-cert-verify':false,'client-fingerprint':'chrome'}]}));
  const encoded=Buffer.from(uri).toString('base64');
  for(const input of [uri,encoded,encoded.replace(/=+$/,''),encoded.slice(0,48)+'\r\n'+encoded.slice(48)])
    assert.deepEqual(parseSubscription(input),expected);
  assert.equal(JSON.parse(parseSubscription('anytls://secret@node.invalid').nodes[0].connection).port,443);
  assert.equal(JSON.parse(parseSubscription('anytls://user:secret@[2001:db8::1]:8443/#IPv6').nodes[0].connection).password,'secret');
  assert.equal(parseSubscription('anytls://secret@node.invalid').nodes[0].name,'Node 1');
});

test('an 83-node AnyTLS subscription imports with fixed TLS verification and no discarded nodes', () => {
  const lines=Array.from({length:83},(_,i)=>`anytls://synthetic-secret@node${i}.invalid:443?type=tcp&insecure=0&fp=chrome#Node%20${i}`);
  const result=parseSubscription(Buffer.from(lines.join('\r\n')).toString('base64'));
  assert.equal(result.nodes.length,83);assert.deepEqual(result.groups,[]);
  for(const node of result.nodes){
    assert.equal(node.protocol,'anytls');
    const connection=JSON.parse(node.connection),config=JSON.parse(buildCoreConfig(node.protocol,node.connection,options).text);
    assert.equal(connection['skip-cert-verify'],false);assert.equal(connection['client-fingerprint'],'chrome');
    assert.equal(config.proxies[0].type,'anytls');assert.equal(config.proxies[0].password,'synthetic-secret');
    assert.equal(config.proxies[0].udp,false);assert.deepEqual(config.rules,['MATCH,selected']);
    assert.equal(config['external-controller'],'');assert.equal(config.tun.enable,false);
  }
});

test('AnyTLS rejects malformed credentials, ambiguous query values, unknown options and unsafe TLS', () => {
  for(const [input,code] of [
    ['anytls://secret@node.invalid:0','INVALID_PORT'],
    ['anytls://secret@node.invalid:65536','INVALID_PORT'],
    ['anytls://@node.invalid:443','INVALID_URI'],
    ['anytls://secret@127.1:443','INVALID_SERVER'],
    ['anytls://secret@[192.0.2.1]:443','INVALID_SERVER'],
    ['anytls://secret@node.invalid/path','INVALID_URI'],
    ['anytls://secret%XX@node.invalid','INVALID_URI'],
    ['anytls://secret@node.invalid#%FF','INVALID_URI'],
    ['anytls://secret@node.invalid?insecure=1','UNSUPPORTED_TLS_POLICY'],
    ['anytls://secret@node.invalid?insecure=true','INVALID_NODE_OPTION'],
    ['anytls://secret@node.invalid?insecure=0&insecure=1','INVALID_NODE_OPTION'],
    ['anytls://secret@node.invalid?type=ws','UNSUPPORTED_TRANSPORT'],
    ['anytls://secret@node.invalid?fp=chrome%0Ainjected','INVALID_NODE_OPTION'],
    ['anytls://secret@node.invalid?certificate=%2Fprivate%2Fcanary','UNSUPPORTED_FIELD'],
    ['anytls://secret@node.invalid?dialer-proxy=DIRECT','UNSUPPORTED_FIELD'],
    ['anytls://secret@node.invalid?fp=%FF','INVALID_URI'],
    ['anytls://secret@node.invalid?insecure','INVALID_URI'],
  ])assert.throws(()=>parseSubscription(input),new RegExp(`^Error: ${code}$`));
  for(const edit of [{password:''},{'skip-cert-verify':true},{tls:false},{network:'tcp'},
    {certificate:'/private/canary'},{'dialer-proxy':'DIRECT'},{'idle-session-timeout':0}]){
    assert.throws(()=>parseSubscription(modernSubscription([{...anytlsNode,...edit}])));
  }
});

test('unsupported URI protocols have their own safe error instead of a malformed-link error', () => {
  for(const protocol of ['trojan','ss','vmess','vless','hysteria2'])
    assert.throws(()=>parseSubscription(`${protocol}://private-canary@node.invalid:443`),/UNSUPPORTED_URI_PROTOCOL/);
  assert.equal(pageOperationError(Error('UNSUPPORTED_URI_PROTOCOL')),'UNSUPPORTED_URI_PROTOCOL');
});

test('URI subscriptions merge repeated connections after validation and still enforce input limits', () => {
  const first='anytls://synthetic-secret@NODE.invalid:443?type=tcp&insecure=0&fp=chrome#First';
  const alias=first.replace('NODE','node').replace('#First','#Other');
  const second=first.replace('NODE','other').replace('#First','#Second');
  const result=parseSubscription(Buffer.from([first,alias,second,alias].join('\n')).toString('base64'));
  assert.equal(result.nodes.length,2);assert.deepEqual(result.nodes.map(n=>n.name),['First','Second']);
  assert.throws(()=>parseSubscription(first+'\n'+alias.replace('insecure=0','insecure=1')),/UNSUPPORTED_TLS_POLICY/);
  assert.throws(()=>parseSubscription(Array(5001).fill(first).join('\n')),/INVALID_NODE_COUNT/);
  const legacy='http://user:secret@node.invalid:80#First';
  assert.equal(parseSubscription(legacy+'\n'+legacy.replace('#First','#Alias')).nodes.length,1);
});

test('AnyTLS storage and read-only test preparation retain credentials only in protected material', async () => {
  const root=temporaryPrivateDirectory(tmpdir(),'anytls-profile-'),keys=new Map(),stores=[];
  const provider={async read(id){return Buffer.from(keys.get(id));},async create(id,key){keys.set(id,Buffer.from(key));}};
  try{
    const store=await createManagedProfile(root,'main',provider);stores.push(store);
    const source=store.addSource('AnyTLS','https://source.invalid/anytls');
    const uri='anytls://synthetic-anytls-secret@node.invalid:443?type=tcp&insecure=0&fp=chrome#Synthetic';
    const revision=store.publishSubscription(store.beginRefresh(source),Buffer.from(uri).toString('base64'));
    const node=store.view().nodes[0],selected={source,revision,node:node.id};
    const before=store.view(),plan=store.prepareNodeTestConfig(selected,options);
    assert.equal(JSON.parse(plan.text).proxies[0].password,'synthetic-anytls-secret');
    assert.deepEqual(store.view(),before);assert.equal(before.exits.length,0);
    const exit=store.createExit('Exit',selected,21112),prepared=store.prepareCoreConfig(exit,1,options);
    assert.equal(prepared.plan.text,plan.text);
    const backup=await backupProfile(root,'main',provider,root);
    await restoreProfile(root,'copy',provider,backup);
    const copy=await openManagedProfile(root,'copy',provider);stores.push(copy);
    assert.deepEqual(copy.view(),store.view());assert.equal(copy.prepareCoreConfig(exit,1,options).plan.text,plan.text);
    for(const data of [JSON.stringify(store.view()),readFileSync(join(root,'main','profile.sqlite')).toString('latin1'),readFileSync(backup).toString('latin1')])
      assert.equal(data.includes('synthetic-anytls-secret'),false);
  }finally{for(const store of stores)store.close();for(const key of keys.values())key.fill(0);rmSync(root,{recursive:true,force:true});}
});

const compatible = input => parseSubscription(input, { compatible: true });
test('select group test URLs validate independently of node material and never introduce automatic routing', () => {
  const doc={proxies:[anytlsNode],'proxy-groups':[
    {name:'Pick',type:'select',proxies:[anytlsNode.name],url:'https://example.invalid/204?key=target-canary'}]};
  for(const parse of [parseSubscription,compatible]) {
    const result=parse(JSON.stringify(doc));
    assert.equal(result.groups[0].testURL,doc['proxy-groups'][0].url);
    const plan=buildCoreConfig(result.nodes[0].protocol,result.nodes[0].connection,options);
    assert.equal(plan.text.includes('target-canary'),false);
    assert.deepEqual(JSON.parse(plan.text).rules,['MATCH,selected']);
  }
  doc['proxy-groups'][0].url='file:///tmp/private-canary';
  assert.throws(()=>parseSubscription(JSON.stringify(doc)),/INVALID_TEST_URL/);
  const partial=compatible(JSON.stringify(doc));
  assert.equal(partial.nodes.length,1);assert.deepEqual(partial.groups,[]);
  assert.equal(partial.report.issues[0].code,'INVALID_TEST_URL');
  assert.equal(JSON.stringify(partial.report).includes('private-canary'),false);
});
test('group test targets survive encrypted reopen and backup without appearing in public views or old exit snapshots', async () => {
  const root=temporaryPrivateDirectory(tmpdir(),'group-latency-'),keys=new Map(),stores=[];
  const provider={async read(id){return Buffer.from(keys.get(id));},async create(id,key){keys.set(id,Buffer.from(key));}};
  try {
    const store=await createManagedProfile(root,'main',provider);stores.push(store);
    const source=store.addSource('Group tests','https://source.invalid/');
    const doc={proxies:[anytlsNode,hysteria2Node],'proxy-groups':[
      {name:'Child',type:'select',proxies:[anytlsNode.name],url:'https://example.invalid/204?key=target-canary'},
      {name:'Parent',type:'select',proxies:['Child'],url:'http://example.invalid/204'},
      {name:'Other',type:'select',proxies:[hysteria2Node.name]},
    ]};
    store.publishSubscription(store.beginRefresh(source),JSON.stringify(doc));
    const node=store.view().nodes[0],selected={source,revision:node.revision,node:node.id};
    const exit=store.createExit('Keep',selected,21119),material=store.material(exit,1);
    assert.equal(store.nodeTestURL(selected),defaultLatencyURL);
    assert.equal(store.nodeTestURL(selected,0),doc['proxy-groups'][0].url);
    assert.equal(store.nodeTestURL(selected,1),doc['proxy-groups'][1].url);
    assert.throws(()=>store.nodeTestURL(selected,2),/UNKNOWN_NODE/);
    assert.throws(()=>store.nodeTestURL(selected,3),/UNKNOWN_GROUP/);
    const opened=await openManagedProfile(root,'main',provider);stores.push(opened);
    const backup=await backupProfile(root,'main',provider,root);
    await restoreProfile(root,'restored',provider,backup);
    const copy=await openManagedProfile(root,'restored',provider);stores.push(copy);
    for(const candidate of [opened,copy]) {
      assert.equal(candidate.nodeTestURL(selected,0),doc['proxy-groups'][0].url);
      assert.deepEqual(candidate.material(exit,1),material);
      assert.equal(JSON.stringify(publicState(candidate,{status:()=>[]})).includes('target-canary'),false);
    }
    assert.equal(readFileSync(backup).includes(Buffer.from('target-canary')),false);
    store.publishSubscription(store.beginRefresh(source),JSON.stringify({...doc,
      'proxy-groups':[{...doc['proxy-groups'][0],url:'https://other.invalid/204'}]}));
    assert.throws(()=>store.nodeTestURL(selected,0),/STALE_CATALOG/);
    assert.deepEqual(store.material(exit,1),material);
  }finally{for(const store of stores)store.close();for(const key of keys.values())key.fill(0);rmSync(root,{recursive:true,force:true});}
});
test('compatible import keeps validated nodes and reports unsupported protocols, options and malformed links', () => {
  const input = JSON.stringify({proxies:[vlessNode,
    {...anytlsNode,type:'trojan'}, {...anytlsNode,name:'Bad port',port:0},
    {...hysteria2Node,'skip-cert-verify':true}, hysteria2Node]});
  const result = compatible(input);
  assert.deepEqual(result.nodes.map(n=>n.protocol),['vless','hysteria2']);
  assert.equal(result.report.total,5);assert.equal(result.report.imported,2);assert.equal(result.report.skipped,3);
  assert.deepEqual(result.report.issues.map(i=>i.code),['UNSUPPORTED_PROTOCOL','INVALID_PORT','UNSUPPORTED_TLS_POLICY']);
  const uris='socks5://good.invalid:1080#Good\nvless://private-canary@hidden.invalid:443\nhttp://u:p%XX@bad.invalid:80\nanytls://secret@good.invalid';
  const list=compatible(uris), encoded=compatible(Buffer.from(uris).toString('base64'));
  assert.deepEqual(list,encoded);assert.equal(list.nodes.length,2);assert.equal(list.report.skipped,2);
  assert.deepEqual(list.report.issues.map(i=>i.code),['UNSUPPORTED_URI_PROTOCOL','INVALID_URI']);
  for(const secret of ['private-canary','hidden.invalid','secret'])
    assert.equal(JSON.stringify(list.report).includes(secret),false);
});

test('compatible import deduplicates YAML connections and preserves group aliases to their retained node', () => {
  const doc={proxies:[anytlsNode,{...anytlsNode,name:'Alias'},hysteria2Node],
    'proxy-groups':[{name:'Pick',type:'select',proxies:['Alias',anytlsNode.name,hysteria2Node.name]}]};
  const result=compatible(JSON.stringify(doc));
  assert.equal(result.nodes.length,2);assert.equal(result.nodes[0].name,anytlsNode.name);
  assert.equal(result.report.duplicates,1);assert.equal(result.report.skippedMembers,1);
  assert.deepEqual(result.groups,[{name:'Pick',type:'select',members:[{node:0},{node:1}]}]);
});

test('compatible import omits automatic groups and invalid members without discarding valid manual groups', () => {
  const doc={proxies:[anytlsNode,{...hysteria2Node,type:'trojan'}],
    'proxy-groups':[
      {name:'Auto',type:'url-test',proxies:[anytlsNode.name],url:'https://private-canary.invalid/',interval:300},
      {name:'Pick',type:'select',proxies:['Auto',hysteria2Node.name,anytlsNode.name,'DIRECT','Missing']},
      {name:'Loop',type:'select',proxies:['Loop']},
      {name:'Parent',type:'select',proxies:['Loop',anytlsNode.name]},
    ]};
  const result=compatible(JSON.stringify(doc));
  assert.deepEqual(result.groups.map(g=>g.name),['Pick','Parent']);
  assert.deepEqual(result.groups[0].members,[{node:0},{builtin:'DIRECT'}]);
  assert.deepEqual(result.groups[1].members,[{node:0}]);
  assert.equal(result.report.skipped,1);assert.equal(result.report.skippedGroups,2);
  assert(result.report.issues.some(i=>i.code==='GROUP_CYCLE'));
  assert.equal(JSON.stringify(result).includes('private-canary'),false);
});

test('compatible import never resolves ambiguous node or group names to an arbitrary connection', () => {
  const result=compatible(JSON.stringify({proxies:[anytlsNode,{...hysteria2Node,name:anytlsNode.name}],
    'proxy-groups':[{name:'Pick',type:'select',proxies:[anytlsNode.name,'DIRECT']},
      {name:'Same',type:'select',proxies:['DIRECT']},{name:'Same',type:'select',proxies:['REJECT']},
      {name:'Parent',type:'select',proxies:['Same','DIRECT']}]}));
  assert.equal(result.nodes.length,2);
  assert.deepEqual(result.groups.map(g=>g.name),['Pick','Parent']);
  assert.deepEqual(result.groups.map(g=>g.members),[[{builtin:'DIRECT'}],[{builtin:'DIRECT'}]]);
  assert(result.report.issues.some(i=>i.code==='AMBIGUOUS_MEMBER'));
});

test('compatible import keeps structural validation, raw input bounds and an explicit all-invalid failure', () => {
  for(const input of [
    '{"proxies":[],"proxies":[]}',
    'proxies: &items []\nrules: *items',
    'proxies:\n - {name: N, type: socks5, server: good.invalid, port: 1080, port: 1081}',
    JSON.stringify({proxies:Array(5001).fill(anytlsNode)}),
    JSON.stringify({proxies:[anytlsNode],'proxy-groups':Array(257).fill({name:'A',type:'select',proxies:['DIRECT']})}),
    'x'.repeat(4*1024*1024+1),
  ]) assert.throws(()=>compatible(input));
  assert.throws(()=>compatible('trojan://secret@hidden.invalid:443'),/UNSUPPORTED_URI_PROTOCOL/);
  assert.throws(()=>compatible(JSON.stringify({proxies:[{...anytlsNode,port:0}]})),/INVALID_PORT/);
  const result=compatible(JSON.stringify({proxies:[anytlsNode,...Array.from({length:4999},()=>({...anytlsNode,type:'trojan'}))]}));
  assert.equal(result.report.skipped,4999);assert.equal(result.report.issues.length,100);assert.equal(result.report.issueCount,4999);
});

test('compatible reports survive reopen and backup while frozen exits and failed-update catalogs remain unchanged', async () => {
  const root=temporaryPrivateDirectory(tmpdir(),'partial-import-'),keys=new Map(),stores=[];
  const provider={async read(id){return Buffer.from(keys.get(id));},async create(id,key){keys.set(id,Buffer.from(key));}};
  try {
    const store=await createManagedProfile(root,'main',provider);stores.push(store);
    const source=store.addSource('Partial','https://source.invalid/private-canary');
    store.publishSubscription(store.beginRefresh(source),modernSubscription([anytlsNode]));
    const node=store.view().nodes[0],exit=store.createExit('Keep',{source,revision:node.revision,node:node.id},21119),material=store.material(exit,1);
    store.publishSubscription(store.beginRefresh(source),modernSubscription([hysteria2Node,{...anytlsNode,type:'trojan'}]));
    const current=store.view(),report=current.sources[0].importReport;
    assert.equal(report.skipped,1);assert.equal(report.imported,1);
    assert.deepEqual(store.material(exit,1),material);assert.equal(current.exits[0].needsReview,true);
    assert.throws(()=>store.publishSubscription(store.beginRefresh(source),'trojan://secret@hidden.invalid:443'),/UNSUPPORTED_URI_PROTOCOL/);
    const after=store.view();assert.deepEqual(after.nodes,current.nodes);assert.deepEqual(after.sources[0].importReport,report);
    assert.deepEqual(store.material(exit,1),material);
    const backup=await backupProfile(root,'main',provider,root);await restoreProfile(root,'copy',provider,backup);
    const copy=await openManagedProfile(root,'copy',provider);stores.push(copy);assert.deepEqual(copy.view(),after);
    const projected=publicState(copy,{status:()=>[]});
    assert.deepEqual(projected.sources[0].importReport,report);
    for(const secret of ['hidden.invalid','secret','private-canary'])
      assert.equal(JSON.stringify(projected).includes(secret),false);
    const fresh=await openManagedProfile(root,'main',provider);stores.push(fresh);
    assert.deepEqual(fresh.view().sources[0].importReport,report);
  } finally {for(const store of stores)store.close();for(const key of keys.values())key.fill(0);rmSync(root,{recursive:true,force:true});}
});
