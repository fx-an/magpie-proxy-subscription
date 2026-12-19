// DOM/request unit tests. These do not replace the real browser experiments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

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
function fixture(fetch) {
  let timerId = 0;
  const elements = new Map(), timers = new Map();
  function element() {
    return {
      hidden: false, value: '', textContent: '', disabled: false, children: [], handlers: new Map(),
      addEventListener(type, handler) { this.handlers.set(type, handler); },
      replaceChildren(...children) { this.children = children; },
      trigger(type) { return this.handlers.get(type)(); },
    };
  }
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  runInNewContext(app, {
    AbortController, Error, fetch,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    document: { getElementById: get, createElement: element },
  });
  return {
    get, timers,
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
