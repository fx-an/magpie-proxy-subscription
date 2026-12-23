// Disposable acceptance server. Synthetic keys live only inside the supplied
// private test directory. Product entry points never import this file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createMagpieProfileManager } from '../../plugin/src/magpie-profile.mjs';
import { startMagpiePageHost } from '../../plugin/src/page-host.mjs';
import { createBindingOperations } from '../../plugin/src/binding-operations.mjs';
import { pageBackend } from '../../plugin/src/page-backend.mjs';
import { runNodeWorkers } from '../../plugin/src/node-test.mjs';
import { createMagpieAdmin } from '../../plugin/src/magpie-admin.mjs';
import { modernSubscription, vlessNode, hysteria2Node, anytlsNode } from './modern-subscription.mjs';
const [root, port = '0'] = process.argv.slice(2);
const keyFile = join(root, 'synthetic-keys.json');
const provider = {
  async read(id) { const values = existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')) : {}; return values[id] ? Buffer.from(values[id], 'base64url') : null; },
  async create(id, key) {
    const values = existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')) : {};
    if (values[id]) throw new Error('TEST_KEY_EXISTS');
    values[id] = key.toString('base64url'); writeFileSync(keyFile, JSON.stringify(values), { mode: 0o600 });
  },
};
const accountFile = join(root, 'synthetic-account-key.json');
const readAccount = () => existsSync(accountFile) ? JSON.parse(readFileSync(accountFile, 'utf8')) : null;
const accountConnector = process.env.MPS_AUTH_TEST_ACCOUNTS === '1' ? {
  async prepare() { return { name: `mps-subscription-${randomBytes(16).toString('hex')}`, adminKey: randomBytes(32).toString('base64url'),
    baseUrl: 'http://127.0.0.1:3425', id: 'synthetic-browser-key', before: [] }; },
  async connect(intent) { if (readAccount()) throw new Error('TEST_DUPLICATE_KEY'); writeFileSync(accountFile, JSON.stringify(intent), { mode: 0o600 }); return intent; },
  async verify(intent) { if (readAccount()?.adminKey !== intent.adminKey) throw new Error('ADMIN_UNAUTHORIZED'); return { baseUrl: intent.baseUrl }; },
  async remove(intent) { if (readAccount()?.id !== intent.id) throw new Error('TEST_KEY_MISMATCH'); writeFileSync(accountFile, 'null', { mode: 0o600 }); },
} : undefined;
const stateFile=join(root,'synthetic-providers.json');
if(!existsSync(stateFile))writeFileSync(stateFile,JSON.stringify({providers:[{id:'codex',name:'Codex',chosen:[],streamOnly:true,accountProxies:{},account:{agent:'codex',logins:[
  {user:'browser-test@example.invalid · Team',agent:'codex',on:true,active:true},
  {user:'paused@example.invalid',agent:'codex',on:true,paused:true},
]}}],saves:0}),{mode:0o600});
const coreStateFile=join(root,'synthetic-core.json');
const coreState=()=>existsSync(coreStateFile)?JSON.parse(readFileSync(coreStateFile,'utf8')):{generation:0,artifact:null,imported:false};
const downloadFile=join(root,'synthetic-download.json');
let activeTests=0,maxActiveTests=0;
const syntheticNodeTest=async({store,selected,group,signal})=>{
    store.nodeTestURL(selected,group);
    activeTests++;maxActiveTests=Math.max(maxActiveTests,activeTests);
    const saveStats=()=>writeFileSync(join(root,'synthetic-test-concurrency.json'),JSON.stringify({active:activeTests,max:maxActiveTests}),{mode:0o600});
    saveStats();
    try {
    const traceFile=join(root,'synthetic-node-tests.json');
    const trace=existsSync(traceFile)?JSON.parse(readFileSync(traceFile,'utf8')):[];
    trace.push({...selected,...(group===undefined?{}:{group}),startedAt:Date.now()});writeFileSync(traceFile,JSON.stringify(trace),{mode:0o600});
    const delayFile=join(root,'synthetic-node-delay.json');
    const delays=existsSync(delayFile)?JSON.parse(readFileSync(delayFile,'utf8')):{delay:180};
    const node=store.view().nodes.find(row=>row.id===selected.node);
    await new Promise(resolve=>{
      const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};
      const timer=setTimeout(done,delays.byName?.[node?.name]??delays.delay);signal.addEventListener('abort',done,{once:true});
      if(signal.aborted)done();
    });
    if(signal.aborted)throw Error('TEST_CANCELLED');
    if(node?.name.includes('Tokyo')||delays.errorsByName?.[node?.name]==='TEST_TIMEOUT')throw Error('TEST_TIMEOUT');
    return delays.latencyByName?.[node?.name]??(node?.name.includes('Node 119')?31:127);
    } finally {activeTests--;saveStats();}
  };
const backendFactory=pageBackend({
  attach:value=>value,
  nodeTest:syntheticNodeTest,
  nodeBatch:async options=>{
    options.store.prepareNodeTestBatchConfig(options.selected,{group:options.group,port:31111,auth:Buffer.alloc(32,1).toString('base64url'),
      controllerPort:31112,controllerSecret:Buffer.alloc(32,2).toString('base64url')});
    const file=join(root,'synthetic-test-cores.json');
    const stats=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{starts:0,stops:0,active:0,maxActive:0};
    stats.starts++;stats.active++;stats.maxActive=Math.max(stats.maxActive,stats.active);writeFileSync(file,JSON.stringify(stats),{mode:0o600});
    try{return await runNodeWorkers(options.selected,async selected=>{
      try{return {selected,latencyMs:await syntheticNodeTest({...options,selected}),error:null};}
      catch(error){if(options.signal.aborted)return;return {selected,latencyMs:null,error:error.message};}
    },options);}finally{stats.active--;stats.stops++;writeFileSync(file,JSON.stringify(stats),{mode:0o600});}
  },
  exitProbe:async()=>82,
  download:async()=>{
    const state=existsSync(downloadFile)?JSON.parse(readFileSync(downloadFile,'utf8')):{attempts:0,fail:false};
    writeFileSync(downloadFile,JSON.stringify({...state,attempts:state.attempts+1}),{mode:0o600});
    if(state.fail)throw new Error('CORE_DOWNLOAD_FAILED');
    return Buffer.from('test');
  },
  releaseFor:()=>({version:'1.19.35',platform:process.platform,arch:process.arch,archive:{name:'synthetic.gz',size:4,sha256:'1'.repeat(64),url:'https://example.invalid/synthetic.gz'}}),
  registryFor:()=>({active:()=>{const {generation,artifact}=coreState();return {generation,artifact};},list:()=>coreState().imported?[{id:'synthetic-core',version:'1.19.35',platform:process.platform,arch:process.arch,active:Boolean(coreState().artifact)}]:[],
    importArchive(path){if(readFileSync(path,'utf8')!=='test')throw new Error('INVALID_CORE_ARCHIVE');writeFileSync(coreStateFile,JSON.stringify({...coreState(),imported:true}),{mode:0o600});return {id:'synthetic-core'};},
    activate(id,generation){if(id!=='synthetic-core'||generation!==coreState().generation)throw new Error('STALE_CORE_SELECTION');writeFileSync(coreStateFile,JSON.stringify({...coreState(),generation:generation+1,artifact:id}),{mode:0o600});return generation+1;},close(){}}),
  runtimeFor:({store})=>{const states=new Map();return {async start(exit,generation){states.set(exit,{exit,generation,state:'running',ingress:'forwarding'});},async stop(exit,generation){states.set(exit,{exit,generation,state:'stopped',ingress:'rejecting'});},async switchSnapshot(exit,generation,selected){const next=store.switchSnapshot(exit,generation,selected);states.set(exit,{exit,generation:next,state:'running',ingress:'forwarding'});},status:()=>[...states.values()],async close(){}};},
});
const defaultFile=join(root,'synthetic-default-proxy.json');
if(!existsSync(defaultFile))writeFileSync(defaultFile,JSON.stringify({value:'direct',writes:0}),{mode:0o600});
const defaultConnector={
 async readDefaultProxy(){return JSON.parse(readFileSync(defaultFile,'utf8')).value;},
 async writeDefaultProxy(value){const current=JSON.parse(readFileSync(defaultFile,'utf8'));writeFileSync(defaultFile,JSON.stringify({value,writes:current.writes+1}),{mode:0o600});},
};
const manager=createMagpieProfileManager({configDirectory:root,provider});
const host = await startMagpiePageHost({ configDirectory: root, port: Number(port), authorizationProvider: provider,backendFactory:async store=>{const backend=backendFactory({root:manager.root,store,defaultConnector});await backend.initialize();return backend;},
  accountConnector, bindingFactory: accountConnector ? ({ store, baseUrl, adminKey }) => createBindingOperations({ store,
    admin: createMagpieAdmin({ baseUrl, adminKey, request: async (url,options) => {
      const state=JSON.parse(readFileSync(stateFile,'utf8'));
      if(url.endsWith('/providers'))return {providers:state.providers};
      if(!url.endsWith('/provider/save'))throw new Error('UNEXPECTED_TEST_WRITE');
      const index=state.providers.findIndex(row=>row.id===options.body.id);if(index<0)throw new Error('TEST_PROVIDER_UNKNOWN');
      state.saves++;
      if(state.rejectSaves){writeFileSync(stateFile,JSON.stringify(state),{mode:0o600});throw Object.assign(new Error('synthetic rejected save'),{code:'ADMIN_SAVE_REJECTED'});}
      state.providers[index]={...state.providers[index],...options.body};
      writeFileSync(stateFile,JSON.stringify(state),{mode:0o600});return {ok:true};
    } }) }) : undefined,
  profileManager: {async open(){const store=await manager.open();return {...store,async refreshSource(source,options){
    const modeFile=join(root,'synthetic-subscription-mode.json');
    const mode=existsSync(modeFile)?JSON.parse(readFileSync(modeFile,'utf8')).mode:'legacy';
    if(mode.startsWith('revision-')){
      const original={name:'West Coast renamed',type:'socks5',server:'proxy.invalid',port:1080,username:'user',password:'node-private-canary'};
      const other={name:'Tokyo 01',type:'http',server:'tokyo.invalid',port:8080};
      return store.publishSubscription(store.beginRefresh(source,options.generation),JSON.stringify({proxies:
        mode==='revision-removed'?[other]:
        mode==='revision-ambiguous'?[{...original,port:1082},{...original,port:1083},other]:
        [{...original,...(mode==='revision-changed'?{port:1081}:{})},other]}));
    }
    if(mode==='title')return store.refreshSource(source,options,async()=>({bytes:'socks5://proxy.invalid:1080#West%20Coast%2002\nhttp://tokyo.invalid:8080#Tokyo%2001',title:'自动机场名称'}));
    if(mode==='anytls')return store.publishSubscription(store.beginRefresh(source,options.generation),Buffer.from(
      Array.from({length:83},(_,i)=>`anytls://synthetic-anytls-canary@node${i}.invalid:443?type=tcp&insecure=0&fp=chrome#AnyTLS%20${i}`).join('\n')).toString('base64'));
    if(mode==='partial')return store.publishSubscription(store.beginRefresh(source,options.generation),JSON.stringify({
      proxies:[vlessNode,{...hysteria2Node,name:'Skipped',type:'trojan'},hysteria2Node,
        {...anytlsNode,port:0},{...vlessNode,name:'Duplicate alias'}],
      'proxy-groups':[{name:'Manual',type:'select',proxies:['Skipped','Duplicate alias',hysteria2Node.name]},
        {name:'Automatic',type:'url-test',proxies:[vlessNode.name],url:'https://synthetic-canary.invalid/private',interval:300}],
    }));
    if(mode==='uri-unsupported')return store.publishSubscription(store.beginRefresh(source,options.generation),
      Buffer.from('trojan://synthetic-uri-canary@node.invalid:443#Unsupported').toString('base64'));
    if(mode==='large'){
      const proxies=Array.from({length:120},(_,index)=>({name:`Node ${String(index).padStart(3,'0')} 长名称测试`,type:'socks5',server:'large.invalid',port:10000+index}));
      return store.publishSubscription(store.beginRefresh(source,options.generation),JSON.stringify({proxies,
        'proxy-groups':[{name:'分区 A',type:'select',proxies:proxies.slice(0,60).map(row=>row.name)},{name:'分区 B',type:'select',proxies:proxies.slice(60).map(row=>row.name)}]}));
    }
    if(mode==='modern'||mode==='unsupported')return store.publishSubscription(store.beginRefresh(source,options.generation),
      mode==='modern'?modernSubscription():modernSubscription([{...vlessNode,type:'trojan'}]));
    return store.publishSubscription(store.beginRefresh(source,options.generation),JSON.stringify({proxies:[
      {name:'West Coast 02',type:'socks5',server:'proxy.invalid',port:1080,username:'user',password:'node-private-canary'},
      {name:'Tokyo 01',type:'http',server:'tokyo.invalid',port:8080},
    ]}));
  }};}} });
writeFileSync(join(root, 'server.json'), JSON.stringify({ url: host.url, handoff: host.handoffPath }), { mode: 0o600 });
process.on('SIGTERM', () => host.close().then(() => process.exit(0)));
