// DOM/request unit tests. These do not replace the real browser experiments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

const app = readFileSync(new URL('../plugin/service/app.js', import.meta.url), 'utf8');
const json = value => ({ ok: true, json: async () => value });
const token = 'x'.repeat(43);
const view = name => ({ profile: 'default', runtimeObserved: false,
  sources: [{ name, status: 'ready' }], nodes: [], groups: [], exits: [], runtime: [] });
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function fixture(fetch, authorization) {
  let timerId = 0;
  const elements = new Map(), timers = new Map(), delays = new Map();
  function element() {
    return {
      checked: false, hidden: false, value: '', textContent: '', disabled: false, children: [], handlers: new Map(),
      addEventListener(type, handler) { this.handlers.set(type, handler); },
      replaceChildren(...children) { this.children = children; },
      trigger(type) { return this.handlers.get(type)(); },
    };
  }
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const context = {
    AbortController, Error, fetch, crypto: webcrypto, Uint8Array, mpsAuthorization: authorization,
    setTimeout(callback,ms) { timers.set(++timerId, callback); delays.set(timerId,ms); return timerId; },
    clearTimeout(id) { timers.delete(id); delays.delete(id); },
    document: { getElementById: get, createElement: element },
  };
  runInNewContext(app, context);
  return {
    get, timers, delays, api: context.mpsPage,
    async connect() { get('code').value = 'c'.repeat(43); return get('connect').trigger('click'); },
    refresh() { return get('refresh').trigger('click'); },
  };
}

test('page request timeout covers response JSON and clears the session and old display', async () => {
  const waiting = deferred();
  let signal;
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    signal = options.signal;
    return { ok: true, json: () => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      waiting.promise.then(resolve);
    }) };
  });
  const connection = f.connect();
  await flush();
  assert.equal(f.timers.size, 1);
  const [abort] = f.timers.values();
  abort();
  await connection;
  assert.equal(signal.aborted, true);
  assert.equal(f.timers.size, 0);
  assert.equal(f.get('pair-form').hidden, false);
  assert.equal(f.get('profile').hidden, true);
  assert.match(f.get('status').textContent, /读取失败/);
  assert.equal(f.get('code').value, '');
  assert.equal(f.get('sources').children.length, 0);
});

test('late profile response cannot replace the view from a newer explicit read', async () => {
  const reads = [];
  let initial = true;
  const f = fixture(async path => {
    if (path === 'api/pair') return json({ token });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (initial) { initial = false; return json(view('Initial')); }
    const read = deferred();
    reads.push(read);
    return { ok: true, json: () => read.promise };
  });
  await f.connect();
  const first = f.refresh();
  await flush();
  const second = f.refresh();
  await flush();
  assert.equal(reads.length, 2);
  reads[1].resolve(view('New'));
  await second;
  reads[0].resolve(view('Old'));
  await first;
  assert.equal(f.get('sources').children[0].textContent, 'New · ready');
  assert.equal(f.get('profile').hidden, false);
  assert.equal(f.timers.size, 0);
});

test('disconnect clears displayed data and ignores an in-flight profile response', async () => {
  const pending = deferred();
  let initial = true;
  const f = fixture(async path => {
    if (path === 'api/pair') return json({ token });
    if (path === 'api/session') return json({ disconnected: true });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (initial) { initial = false; return json(view('Initial')); }
    return { ok: true, json: () => pending.promise };
  });
  await f.connect();
  const read = f.refresh();
  await flush();
  await f.get('disconnect').trigger('click');
  pending.resolve(view('Too late'));
  await read;
  assert.equal(f.get('profile').hidden, true);
  assert.equal(f.get('sources').children.length, 0);
  assert.match(f.get('status').textContent, /已断开/);
  assert.equal(f.timers.size, 0);
});


test('read pairing has no management controls and cannot dispatch a write', async () => {
  const paths = [];
  const f = fixture(async path => {
    paths.push(path);
    if (path === 'api/pair') return json({ token, scope: 'read' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    return json(view('Read only'));
  });
  await f.connect();
  assert.equal(f.get('management').hidden, true);
  await f.get('source-add').trigger('click');
  assert.equal(paths.includes('api/operations'), false);
});

test('manage submit uses one random receipt, clears secret inputs and reloads the sanitized view', async () => {
  const writes = [];
  let f;
  f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'manage' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json(view('Managed'));
    writes.push(JSON.parse(options.body));
    assert.equal(f.get('source-url').value, '');
    assert.equal(f.get('source-input').value, '');
    assert.equal(f.get('source-add').disabled, true);
    return json({ ...writes[0], outcome: 'completed', result: { id: 'source' } });
  });
  await f.connect();
  assert.equal(f.get('management').hidden, false);
  f.get('source-name').value = 'Added';
  f.get('source-url').value = 'https://catalog.invalid/?token=secret-canary';
  f.get('source-input').value = 'private-offline-input';
  await f.get('source-add').trigger('click');
  assert.equal(writes.length, 1);
  assert.match(writes[0].operation, /^[a-f0-9]{32}$/);
  assert.equal(writes[0].action, 'source.add');
  assert.equal(writes[0].data.url, 'https://catalog.invalid/?token=secret-canary');
  assert.equal(f.get('operation-recovery').hidden, true);
  assert.equal(f.get('source-add').disabled, false);
  assert.equal(f.get('status').textContent, '操作已完成。');
});

test('transport failure blocks further writes and reconciles the receipt without replay', async () => {
  let writes = 0, operation;
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'manage' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json(view('Already added'));
    if (path === 'api/operations') {
      writes++;
      operation = JSON.parse(options.body).operation;
      throw new Error('private network diagnostic');
    }
    assert.equal(path, 'api/operations/status');
    assert.deepEqual(JSON.parse(options.body), { operation });
    return json({ operation, action: 'source.add', outcome: 'completed', result: { id: 'source' } });
  });
  await f.connect();
  f.get('source-name').value = 'Added';
  f.get('source-url').value = 'https://catalog.invalid';
  await f.get('source-add').trigger('click');
  assert.equal(f.get('source-add').disabled, true);
  assert.match(f.get('status').textContent, /未知/);
  await f.get('source-add').trigger('click');
  assert.equal(writes, 1);
  await f.get('operation-check').trigger('click');
  assert.equal(writes, 1);
  assert.equal(f.get('source-add').disabled, false);
  assert.equal(f.get('operation-recovery').hidden, true);
});

test('unknown receipt survives re-pair and requires a fresh view and explicit acknowledgement', async () => {
  let writes = 0, operation, reads = 0;
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'manage' });
    if (path === 'api/session') return json({ disconnected: true });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') { reads++; return json(view('Current')); }
    if (path === 'api/operations') {
      writes++;
      operation = JSON.parse(options.body).operation;
      throw new Error('lost response');
    }
    return json({ operation, outcome: 'unknown' });
  });
  await f.connect();
  await f.get('source-add').trigger('click');
  await f.get('disconnect').trigger('click');
  assert.equal(f.get('source-add').disabled, true);
  await f.connect();
  assert.equal(f.get('source-add').disabled, true);
  const before = reads;
  await f.get('operation-check').trigger('click');
  assert.equal(reads, before + 1);
  assert.equal(f.get('operation-review').hidden, false);
  await f.get('operation-dismiss').trigger('click');
  assert.equal(f.get('source-add').disabled, true);
  f.get('operation-reviewed').checked = true;
  await f.get('operation-dismiss').trigger('click');
  assert.equal(f.get('source-add').disabled, false);
  assert.equal(writes, 1);
});

test('source and exit deletion require explicit confirmations before any request', async () => {
  let writes = 0;
  const f = fixture(async path => {
    if (path === 'api/pair') return json({ token, scope: 'manage' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/operations') writes++;
    return json({ ...view('Source'), sources: [{ id: 's', generation: 3, name: 'Source', status: 'ready' }],
      exits: [{ id: 'e', generation: 2, name: 'Exit' }] });
  });
  await f.connect();
  await f.get('source-delete').trigger('click');
  await f.get('exit-delete').trigger('click');
  assert.equal(writes, 0);
  assert.match(f.get('status').textContent, /确认/);
});

test('state reads preserve the selected record by identity when source order changes', async () => {
  const writes = [];
  let reordered = false;
  const sources = [{ id: 'a', generation: 1, name: 'A', status: 'ready' },
    { id: 'b', generation: 7, name: 'B', status: 'ready' }];
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'manage' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json({ ...view(''), sources: reordered ? [...sources].reverse() : sources });
    const command = JSON.parse(options.body);
    writes.push(command);
    return json({ operation: command.operation, action: command.action,
      outcome: 'completed', result: { id: 'b' } });
  });
  await f.connect();
  f.get('source-select').value = 'b';
  reordered = true;
  await f.refresh();
  assert.equal(f.get('source-select').value, 'b');
  f.get('source-name').value = 'B renamed';
  await f.get('source-rename').trigger('click');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].data, { source: 'b', generation: 7, name: 'B renamed' });
});

test('configuration management cannot dispatch the separately authorized runtime buttons', async () => {
  let writes = 0;
  const f = fixture(async path => {
    if (path === 'api/pair') return json({ token, scope: 'manage' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/operations') writes++;
    return json(view('Read runtime only'));
  });
  await f.connect();
  await f.get('exit-enable').trigger('click');
  await f.get('schedule-start').trigger('click');
  assert.equal(writes, 0);
  assert.equal(f.get('runtime-management').hidden, true);
});

const runtimeView = () => ({ ...view('With backend'), runtimeObserved: true,
  runtime: [], exits: [{ id: 'e', generation: 1, name: 'Exit', enabled: false }],
  backend: { core: { version: '1.19.35', platform: 'test', arch: 'test',
    archive: { name: 'test.gz', size: 4, sha256: '1'.repeat(64) },
    active: { generation: 0, artifact: null }, artifacts: [] }, scheduler: { running: false } },
});

test('partial runtime operation never renders as a confirmed successful activation', async () => {
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'operate' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json(runtimeView());
    const command = JSON.parse(options.body);
    assert.equal(command.action, 'exit.enable');
    return json({ operation: command.operation, action: command.action, outcome: 'completed',
      result: { id: 'e', outcome: 'partial', consistency: 'mismatch', error: 'NO_ACTIVE_CORE' } });
  });
  await f.connect();
  assert.equal(f.get('runtime-management').hidden, false);
  f.get('runtime-confirm').checked = true;
  await f.get('exit-enable').trigger('click');
  assert.match(f.get('status').textContent, /尚未确认一致/);
  assert.notEqual(f.get('status').textContent, '操作已完成。');
});

const accountView = () => ({ ...view('Accounts'), accountsAvailable: true,
  exits: [{ id: 'exit', generation: 1, name: 'Exit', port: 29111, enabled: false }] });
const bindingView = (extra = {}) => ({ id: 'binding', binding: 'binding', generation: 1,
  phase: 'draft', pending: false, needsReview: false, ...extra });

test('account UI carries the reviewed provider and clears stale bindings when that provider changes', async () => {
  const commands = [];
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'accounts' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json(accountView());
    const command = JSON.parse(options.body);
    commands.push(command);
    const result = command.action === 'account.observe'
      ? { id: 'account', provider: 'claude', scope: 'a'.repeat(64), currentKind: 'inherit', bindingState: null }
      : command.action === 'binding.previewChange'
        ? bindingView({ preview: 'p'.repeat(32), operation: 'change' }) : bindingView();
    return json({ operation: command.operation, action: command.action, outcome: 'completed', result });
  });
  await f.connect();
  f.get('account-provider').value = 'claude';
  f.get('account-target').value = 'test@example.invalid';
  await f.get('account-observe').trigger('click');
  await f.get('binding-create').trigger('click');
  assert.equal(commands[0].data.provider, 'claude');
  assert.equal(commands[1].data.provider, 'claude');
  await f.get('binding-preview-change').trigger('click');
  assert.equal(f.get('binding-apply').disabled, false);
  f.get('account-provider').value = 'gemini';
  await f.get('account-provider').trigger('input');
  assert.equal(f.get('binding-apply').disabled, true);
  assert.equal(f.get('binding-create').disabled, true);
  assert.equal(f.get('account-preview').textContent, '');
  assert.equal(f.get('account-summary').textContent, '尚未读取账号。');
  f.get('account-confirm').checked = true;
  await f.get('binding-apply').trigger('click');
  assert.equal(commands.length, 3);
});

test('account UI requires a reviewed preview and never renders an unknown binding result as success', async () => {
  const commands = [];
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'accounts' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json(accountView());
    const command = JSON.parse(options.body);
    commands.push(command);
    const result = command.action === 'account.observe'
      ? { id: 'account', scope: 'a'.repeat(64), currentKind: 'inherit', bindingState: null }
      : command.action === 'binding.previewChange'
        ? bindingView({ preview: 'p'.repeat(32), operation: 'change' })
      : command.action === 'binding.apply'
        ? bindingView({ generation: 3, outcome: 'unknown', phase: 'unknown', pending: true })
        : bindingView();
    return json({ operation: command.operation, action: command.action, outcome: 'completed', result });
  });
  await f.connect();
  assert.equal(f.get('account-management').hidden, false);
  assert.equal(f.get('management').hidden, true);
  assert.equal(f.get('binding-apply').disabled, true);
  f.get('account-target').value = 'test@example.invalid · Team';
  await f.get('account-observe').trigger('click');
  await f.get('binding-create').trigger('click');
  await f.get('binding-preview-change').trigger('click');
  assert.match(f.get('account-preview').textContent, /尚未写入/);
  await f.get('binding-apply').trigger('click');
  assert.equal(commands.length, 3);
  f.get('account-confirm').checked = true;
  await f.get('binding-apply').trigger('click');
  assert.equal(commands.length, 4);
  assert.deepEqual(commands[3].data, { preview: 'p'.repeat(32), confirm: true });
  assert.equal(f.get('account-confirm').checked, false);
  assert.match(f.get('status').textContent, /未知或存在冲突/);
  assert.equal(f.get('binding-reconcile').disabled, false);
  assert.equal(f.get('binding-apply').disabled, true);
});

test('configuration and account UI scopes cannot dispatch each other commands', async () => {
  for (const scope of ['read', 'manage', 'operate', 'accounts']) {
    let writes = 0;
    const f = fixture(async path => {
      if (path === 'api/pair') return json({ token, scope });
      if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
      if (path === 'api/operations') { writes++; throw new Error('must not dispatch'); }
      return json(accountView());
    });
    await f.connect();
    if (scope === 'accounts') await f.get('source-add').trigger('click');
    else await f.get('account-observe').trigger('click');
    assert.equal(writes, 0);
  }
});

test('changing the account identity clears its local binding display and preview without a request', async () => {
  let writes = 0;
  const f = fixture(async (path, options) => {
    if (path === 'api/pair') return json({ token, scope: 'accounts' });
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json(accountView());
    writes++;
    const command = JSON.parse(options.body);
    return json({ operation: command.operation, action: command.action, outcome: 'completed',
      result: command.action === 'account.observe'
        ? { id: 'account', scope: 'a'.repeat(64), currentKind: 'proxy', bindingState: bindingView() }
        : bindingView({ preview: 'p'.repeat(32), operation: 'change' }) });
  });
  await f.connect();
  f.get('account-target').value = 'first@example.invalid';
  await f.get('account-observe').trigger('click');
  await f.get('binding-preview-change').trigger('click');
  assert.equal(f.get('binding-apply').disabled, false);
  f.get('account-target').value = 'second@example.invalid';
  await f.get('account-target').trigger('input');
  assert.equal(f.get('binding-apply').disabled, true);
  assert.equal(f.get('account-preview').textContent, '');
  assert.equal(writes, 2);
});

test('unified capability login exposes both configuration and account controls without switching scopes', async () => {
  let notify;
  const auth = { active: true, onChange(fn) { notify = fn; }, async options(_path, options) { return options; } };
  const observed = [];
  const f = fixture(async (path, options) => {
    if (path === 'api/state') return json({ status: 'paired', profileConnected: true });
    if (path === 'api/profile') return json({ ...view('Unified'), accountsAvailable: true });
    observed.push(JSON.parse(options.body));
    return json({ ...observed.at(-1), outcome: 'completed', result: { id: 'account', provider: 'codex', scope: 's'.repeat(64), currentKind: 'inherit' } });
  }, auth);
  notify({ id: token, capabilities: ['profile.read', 'profile.manage', 'accounts.bind'] });
  await flush();
  assert.equal(f.get('management').hidden, false);
  assert.equal(f.get('account-management').hidden, false);
  assert.equal(f.get('account-observe').disabled, false);
  f.get('account-target').value = 'synthetic@example.invalid';
  await f.get('account-observe').trigger('click');
  assert.equal(observed[0].action, 'account.observe');
});

test('unified temporary read failure preserves the session and schedules only a state reconnect', async () => {
  let notify, reads = 0;
  const auth = { active: true, visible: true, onChange(fn) { notify = fn; }, async options(_path, options) { return options; } };
  const f = fixture(async path => {
    assert.equal(path, 'api/state'); reads++; throw new Error('temporary disconnect');
  }, auth);
  notify({ id: token, capabilities: ['profile.read', 'profile.manage'] });
  await flush();
  assert.match(f.get('status').textContent, /正在重连/);
  assert.equal(f.get('refresh').hidden, false);
  assert.equal(f.get('management').hidden, true);
  assert.equal(reads, 1);
  assert.equal(f.timers.size, 1);
});


test('product workflow API uses the same command receipts and rejects partial runtime outcomes',async()=>{
  let requests=0;
  const f=fixture(async(path,options)=>{
    if(path==='api/pair')return json({token,scope:'operate'});
    if(path==='api/state')return json({status:'paired',profileConnected:true});
    if(path==='api/profile')return json({...view('S'),backend:{core:{version:'test',platform:'test',arch:'test',active:{artifact:null},archive:{},artifacts:[]},scheduler:{running:false}}});
    requests++;const command=JSON.parse(options.body);return json({...command,outcome:'completed',result:{id:'exit',outcome:'partial'}});
  });
  await f.connect();await assert.rejects(f.api.run('exit.enable',{exit:'exit',generation:1,confirm:true}),/OPERATION_UNKNOWN/);assert.equal(requests,1);
});
test('workflow API preserves an unknown write receipt and prevents later steps from being sent',async()=>{
  let requests=0;
  const f=fixture(async(path)=>{if(path==='api/pair')return json({token,scope:'manage'});if(path==='api/state')return json({status:'paired',profileConnected:true});if(path==='api/profile')return json(view('S'));requests++;throw new Error('lost');});
  await f.connect();await assert.rejects(f.api.run('source.add',{name:'A',url:'https://example.invalid'}),/OPERATION_UNKNOWN/);
  assert.equal(f.api.blocked,true);await assert.rejects(f.api.run('source.add',{name:'B',url:'https://example.invalid'}),/OPERATION_UNKNOWN/);assert.equal(requests,1);
});
test('a lost read-only account list does not require write recovery or retry itself automatically',async()=>{
  let requests=0;
  const f=fixture(async(path)=>{if(path==='api/pair')return json({token,scope:'accounts'});if(path==='api/state')return json({status:'paired',profileConnected:true});if(path==='api/profile')return json(accountView());requests++;throw new Error('lost');});
  await f.connect();await assert.rejects(f.api.run('account.list',{}),/OPERATION_UNAVAILABLE/);assert.equal(f.api.blocked,false);assert.equal(requests,1);
});

test('core download has a bounded longer request deadline and never activates the imported artifact on its own',async()=>{
  const pending=deferred();let received;
  const f=fixture(async(path,options)=>{
    if(path==='api/pair')return json({token,scope:'operate'});
    if(path==='api/state')return json({status:'paired',profileConnected:true});
    if(path==='api/profile')return json({...view('S'),backend:{core:{version:'test',active:{artifact:null},archive:{},artifacts:[]},scheduler:{running:false}}});
    received=JSON.parse(options.body);await pending.promise;
    return json({...received,outcome:'completed',result:{id:'artifact'}});
  });
  await f.connect();const downloading=f.api.run('core.download',{confirm:true});await flush();
  assert.deepEqual([...f.delays.values()],[195000]);assert.equal(received.action,'core.download');
  assert.deepEqual(received.data,{confirm:true});pending.resolve();
  assert.deepEqual(await downloading,{id:'artifact'});assert.equal(f.api.blocked,false);
});

test('configuration-only sessions cannot request a core download',async()=>{
  let writes=0;
  const f=fixture(async path=>{
    if(path==='api/pair')return json({token,scope:'manage'});
    if(path==='api/state')return json({status:'paired',profileConnected:true});
    if(path==='api/profile')return json(view('S'));
    writes++;return json({});
  });
  await f.connect();await assert.rejects(f.api.run('core.download',{confirm:true}),/OPERATION_UNAVAILABLE/);
  assert.equal(writes,0);
});

test('download polling reads the original receipt until completion and never resubmits or activates',async()=>{
  let posts=0,polls=0,command;
  const f=fixture(async(path,options)=>{
    if(path==='api/pair')return json({token,scope:'operate'});
    if(path==='api/state')return json({status:'paired',profileConnected:true});
    if(path==='api/profile')return json({...view('S'),backend:{core:{version:'test',active:{artifact:null},archive:{},artifacts:[]},scheduler:{running:false}}});
    if(path==='api/operations'){
      posts++;command=JSON.parse(options.body);
      return json({operation:command.operation,action:command.action,outcome:'pending'});
    }
    assert.equal(path,'api/operations/status');assert.deepEqual(JSON.parse(options.body),{operation:command.operation});polls++;
    return json(polls===1?{operation:command.operation,outcome:'pending'}:
      {operation:command.operation,action:command.action,outcome:'completed',result:{id:'artifact'}});
  });
  await f.connect();const job=f.api.run('core.download',{confirm:true});await flush();
  for(let count=0;count<2;count++){
    const [id]=[...f.delays].find(([,delay])=>delay===1000);
    const callback=f.timers.get(id);f.timers.delete(id);f.delays.delete(id);callback();await flush();
  }
  assert.deepEqual(await job,{id:'artifact'});assert.equal(posts,1);assert.equal(polls,2);
  assert.equal(f.api.blocked,false);
});

async function advance(f, delay) {
  const timer=[...f.delays].find(([,value])=>value===delay);
  assert(timer,`missing ${delay}ms timer`);
  const [id]=timer,callback=f.timers.get(id);
  f.timers.delete(id);f.delays.delete(id);callback();await flush();
}
const batchSelected=[{source:'s',revision:1,node:'a'},{source:'s',revision:1,node:'b'}];
const batchRows=batchSelected.map(row=>({id:`node/${row.source}/${row.revision}/${row.node}`,
  status:'passed',latencyMs:51,checkedAt:123,error:null}));
const batchView=()=>({...view('S'),backend:{tests:[],core:{version:'test',active:{artifact:null},archive:{},artifacts:[]},scheduler:{running:false}}});
test('node polling merges incremental results before completion and uses one receipt without replay',async()=>{
  let posts=0,polls=0,command;const progress=[];
  const f=fixture(async(path,options)=>{
    if(path==='api/pair')return json({token,scope:'operate'});
    if(path==='api/state')return json({status:'paired',profileConnected:true});
    if(path==='api/profile')return json(batchView());
    if(path==='api/operations'){
      posts++;command=JSON.parse(options.body);
      return json({operation:command.operation,action:command.action,outcome:'pending'});
    }
    assert.equal(path,'api/operations/status');polls++;
    assert.deepEqual(JSON.parse(options.body),{operation:command.operation,after:polls-1});
    return json(polls===1?{operation:command.operation,action:command.action,outcome:'pending',
      progress:{total:2,after:0,completed:1,results:[batchRows[0]]}}:
      {operation:command.operation,action:command.action,outcome:'completed',
        result:{id:'node-batch',results:batchRows,cancelled:false}});
  });
  await f.connect();
  const job=f.api.run('node.batch',{selected:batchSelected},value=>progress.push(value));await flush();
  await advance(f,200);
  assert.equal(f.api.snapshot.backend.tests[0].id,batchRows[0].id);
  assert.equal(progress[0].completed,1);assert.equal(f.api.busy,true);
  await advance(f,200);
  assert.deepEqual(await job,{id:'node-batch',results:batchRows,cancelled:false});
  assert.equal(posts,1);assert.equal(polls,2);assert.equal(progress.at(-1).completed,2);assert.equal(f.api.blocked,false);
});

test('stop waits for the original batch acknowledgement so a fast click cannot miss its task',async()=>{
  const accepted=deferred();let command,cancels=0;
  const f=fixture(async(path,options)=>{
    if(path==='api/pair')return json({token,scope:'operate'});
    if(path==='api/state')return json({status:'paired',profileConnected:true});
    if(path==='api/profile')return json(batchView());
    if(path==='api/operations'){
      command=JSON.parse(options.body);await accepted.promise;
      return json({operation:command.operation,action:command.action,outcome:'pending'});
    }
    if(path==='api/operations/cancel'){
      cancels++;assert.deepEqual(JSON.parse(options.body),{operation:command.operation});
      return json({operation:command.operation,action:command.action,outcome:'pending'});
    }
    assert.equal(path,'api/operations/status');
    return json({operation:command.operation,action:command.action,outcome:'completed',
      result:{id:'node-batch',results:[],cancelled:true}});
  });
  await f.connect();const job=f.api.run('node.batch',{selected:batchSelected});await flush();
  const stopping=f.api.cancelTest();await flush();assert.equal(cancels,0);
  accepted.resolve();await flush();await stopping;assert.equal(cancels,1);
  await advance(f,200);assert.equal((await job).cancelled,true);assert.equal(f.api.blocked,false);
});

test('lost progress status preserves uncertainty and completed results without resubmitting a batch',async()=>{
  let command,posts=0,polls=0;
  const f=fixture(async(path,options)=>{
    if(path==='api/pair')return json({token,scope:'operate'});
    if(path==='api/state')return json({status:'paired',profileConnected:true});
    if(path==='api/profile')return json(batchView());
    if(path==='api/operations'){
      posts++;command=JSON.parse(options.body);
      return json({operation:command.operation,action:command.action,outcome:'pending'});
    }
    polls++;if(polls>1)throw Error('connection lost');
    return json({operation:command.operation,action:command.action,outcome:'pending',
      progress:{total:2,after:0,completed:1,results:[batchRows[0]]}});
  });
  await f.connect();const job=f.api.run('node.batch',{selected:batchSelected});
  const failed=assert.rejects(job,/OPERATION_UNKNOWN/);await flush();
  await advance(f,200);await advance(f,200);await failed;
  assert.equal(posts,1);assert.equal(f.api.blocked,true);assert.equal(f.api.snapshot.backend.tests.length,1);
});
