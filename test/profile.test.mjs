import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Database } from 'bun:sqlite';
import initialize, { openProfile } from '../plugin/index.mjs';

const key = new Uint8Array(32).fill(7);
const url = 'https://example.invalid/catalog?token=synthetic-url-canary';
const node = { name: 'North', protocol: 'http', connection: 'synthetic-node-canary' };
const other = { ...node, connection: 'different-node' };
async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-p1-')));
  t.after(() => rmSync(root, { recursive: true }));
  const open = async () => {
    const store = await openProfile(root, key);
    t.after(() => store.close());
    return store;
  };
  const store = await open();
  const source = store.addSource('Demo', url);
  const publish = (items = [node]) => store.publish(store.beginRefresh(source), items);
  const select = (index = 0) => {
    const { id, revision } = store.view().nodes[index];
    return { source, revision, node: id };
  };
  return { root, open, store, source, publish, select, file: join(root, 'profile.sqlite') };
}

test('explicitly disabled host stays inert and the private manifest references real assets', async () => {
  assert.deepEqual(await initialize.server({}, { experimentalPageService: false }), {});
  const manifest = JSON.parse(readFileSync(new URL('../plugin/package.json', import.meta.url)));
  assert.equal(manifest.private, true);
  assert.equal(manifest.magpie.page.service.option, 'port');
  assert.ok(Number.isInteger(manifest.magpie.page.service.port) &&
    manifest.magpie.page.service.port >= 1024 && manifest.magpie.page.service.port <= 65535);
  for (const file of [manifest.main, manifest.magpie.page.file]) assert.ok(statSync(new URL('../plugin/'+file, import.meta.url)).isFile());
});

test('old success and failure cannot supersede a newer request on another connection', async t => {
  const { store, source, open } = await fixture(t);
  const second = await open();
  const first = store.beginRefresh(source);
  const latest = second.beginRefresh(source);
  assert.throws(() => store.publish(first, [node]), /STALE_REFRESH/);
  second.publish(latest, [other]);
  assert.throws(() => store.failRefresh(first), /STALE_REFRESH/);
  assert.throws(() => second.publish(latest, [node]), /STALE_REFRESH/);
  assert.equal(store.view().sources[0].revision, latest.attempt);
  assert.equal(store.view().sources[0].status, 'ready');
});

test('the profile control identity is elected once, encrypted, and stable across backend handles', async t => {
  const { store, open, file } = await fixture(t);
  const entry = new URL('../plugin/index.mjs', import.meta.url).href;
  const script = `import { openProfile } from ${JSON.stringify(entry)}; const s = await openProfile(process.env.ROOT, Buffer.from(process.env.KEY, 'hex')); console.log(s.controlToken()); s.close();`;
  const launch = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, ROOT: dirname(file), KEY: Buffer.from(key).toString('hex') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', value => { stdout += value; });
    child.stderr.setEncoding('utf8').on('data', value => { stderr += value; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr || `worker exited ${code}`)));
  });
  const [firstToken, secondToken] = await Promise.all([launch(), launch()]);
  assert.match(firstToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(secondToken, firstToken);
  const second = await open();
  assert.equal(JSON.stringify(store.view()).includes(firstToken), false);

  const raw = new Database(file);
  try {
    const sealed = raw.query('SELECT token FROM control_identity WHERE id=1').get().token;
    assert.notEqual(sealed, firstToken);
    assert.equal(raw.query('SELECT count(*) AS n FROM control_identity').get().n, 1);
  } finally { raw.close(); }

  store.close();
  const reopened = await open();
  assert.equal(reopened.controlToken(), firstToken);
});

test('failed and empty refreshes retain the last complete catalog', async t => {
  const { store, source, publish } = await fixture(t);
  publish();
  const before = store.view();
  for (const items of [[], [node, node], [node, { ...other, protocol: 'direct' }], [node, null]]) {
    assert.throws(() => publish(items), /INVALID_CATALOG|DUPLICATE_NODE|INVALID_NODE/);
    assert.deepEqual(store.view().nodes, before.nodes);
    assert.equal(store.view().sources[0].last_error, 'INVALID_CATALOG');
  }
  store.failRefresh(store.beginRefresh(source));
  assert.equal(store.view().sources[0].last_error, 'FETCH_FAILED');
  assert.deepEqual(store.view().nodes, before.nodes);
  publish([other]);
  assert.equal(store.view().sources[0].last_error, null);
});

test('failed SQL batch rolls back the entire revision', async t => {
  const { store, file, source, publish } = await fixture(t);
  publish();
  const raw = new Database(file);
  try {
    raw.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON nodes WHEN NEW.name='Stop' BEGIN SELECT RAISE(ABORT,'fixture'); END`);
    const ticket = store.beginRefresh(source);
    assert.throws(() => store.publish(ticket, [node, { ...other, name: 'Stop' }]), /STORAGE_FAILED/);
    assert.equal(store.view().sources[0].last_error, 'STORAGE_FAILED');
    assert.equal(store.view().sources[0].status, 'error');
    assert.equal(raw.query('SELECT count(*) AS n FROM revisions').get().n, 1);
    assert.equal(raw.query('SELECT count(*) AS n FROM nodes').get().n, 1);
    assert.equal(store.view().sources[0].revision, 1);
  } finally { raw.close(); }
});

test('immutable snapshots survive rename, removal, replacement and restart', async t => {
  const { store, open, publish, select } = await fixture(t);
  publish([node, other]);
  const original = select();
  assert.notEqual(original.node, select(1).node);
  const id = store.createExit('A', original, 19111);
  const material = store.material(id, 1);
  publish([{ ...node, name: 'New label' }]);
  assert.equal(select().node, original.node);
  assert.equal(store.view().exits[0].nodeName, 'North');
  publish([other]);
  assert.equal(store.view().exits[0].needsReview, true);
  assert.deepEqual(store.material(id, 1), material);
  assert.throws(() => store.replaceSnapshot(id, 1, original), /STALE_CATALOG/);
  store.replaceSnapshot(id, 1, select());
  assert.throws(() => store.replaceSnapshot(id, 1, select()), /STALE_EXIT/);
  store.close();
  const restored = await open();
  assert.equal(restored.material(id, 2).connection, other.connection);
  assert.equal(restored.material(id, 2).auth, material.auth);
  assert.equal(restored.view().exits[0].port, 19111);
  assert.equal(restored.view().exits[0].needsReview, false);
});

test('backend secrets stay out of view and database plaintext, wrong key is refused', async t => {
  const { store, root, file, source, publish, select, open } = await fixture(t);
  publish();
  const id = store.createExit('A', select(), 19111);
  const auth = store.material(id, 1).auth;
  const view = JSON.stringify(store.view());
  assert.equal(store.sourceURL(source), url);
  store.close();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const secret of ['synthetic-url-canary', node.connection, auth]) {
    assert.ok(!view.includes(secret));
    assert.ok(!readFileSync(file).includes(secret));
  }
  await assert.rejects(openProfile(root, new Uint8Array(32)), /PROTECTED_DATA_UNAVAILABLE/);
  await assert.rejects(openProfile(root), /KEY_REQUIRED/);
  assert.equal((await open()).sourceURL(source), url);
});

test('unsafe permissions and future schema fail closed', async t => {
  const { store, root, file, open } = await fixture(t);
  store.close();
  chmodSync(root, 0o755);
  await assert.rejects(open(), /UNSAFE_DIRECTORY/);
  chmodSync(root, 0o700);
  chmodSync(file, 0o644);
  await assert.rejects(open(), /UNSAFE_DATABASE/);
  chmodSync(file, 0o600);
  const db = new Database(file); db.exec('PRAGMA user_version=77'); db.close();
  await assert.rejects(open(), /UNSUPPORTED_SCHEMA/);
});

test('disabled and retired exits reserve their ports, enabled exits cannot be retired', async t => {
  const { store, publish, select, open } = await fixture(t);
  publish();
  const selected = select();
  const id = store.createExit('A', selected, 20001);
  assert.throws(() => store.createExit('B', selected, 20001), /PORT_RESERVED/);
  store.setEnabled(id, 1, true);
  assert.throws(() => store.retireUnbound(id, 2), /STOP_REQUIRED/);
  assert.throws(() => store.replaceSnapshot(id, 2, selected), /STOP_REQUIRED/);
  store.setEnabled(id, 2, false);
  store.retireUnbound(id, 3);
  assert.deepEqual(store.view().exits, []);
  assert.throws(() => store.material(id, 4), /STALE_EXIT/);
  store.close();
  const reopened = await open();
  assert.throws(() => reopened.createExit('B', selected, 20001), /PORT_RESERVED/);
});

test('two independent Bun processes compete for the fifth slot', { timeout: 10000 }, async t => {
  const { store, publish, select, root } = await fixture(t);
  publish();
  const ids = Array.from({length:6}, (_, i) => store.createExit(`exit ${i}`, select(), 20100+i));
  for (const id of ids.slice(0,4)) store.setEnabled(id, 1, true);
  const writers = ids.slice(4).map(id => {
    const worker = spawn(process.execPath, [fileURLToPath(new URL('./claim.mjs',import.meta.url)),root,id], {
      cwd:root,env:{ HOME:root, PATH:'', BUN_INSTALL_AUTO:'disable' },stdio:['pipe','pipe','inherit'],timeout:6000,
    });
    const done = once(worker, 'close');
    let output = '';
    worker.stdout.on('data', chunk => { output += chunk; });
    const ready = Promise.race([once(worker.stdout,'data'),done.then(() => { throw new Error('EARLY_EXIT'); })]);
    return {worker,ready,done,output:()=>output.trim().split('\n')};
  });
  try {
    await Promise.all(writers.map(w => w.ready));
    for (const w of writers) w.worker.stdin.end('go\n');
    for (const w of writers) assert.equal((await w.done)[0], 0);
    assert.deepEqual(writers.map(w => w.output()[1]).sort(), ['enabled','limit']);
    assert.equal(store.view().exits.filter(e=>e.enabled).length, 5);
  } finally {
    for (const {worker} of writers) if (worker.exitCode===null && worker.signalCode===null) worker.kill();
    await Promise.allSettled(writers.map(w=>w.done));
  }
});

test('changing URL cancels in-flight results and preserves the existing exit', async t => {
  const { store, source, publish, select } = await fixture(t);
  publish();
  const selected = select();
  const id = store.createExit('existing', selected, 20201);
  const old = store.beginRefresh(source);
  store.updateSource(source, 1, 'Updated', 'https://example.invalid/new');
  assert.throws(() => store.publish(old, [other]), /STALE_REFRESH/);
  assert.throws(() => store.updateSource(source, 1, 'Old', url), /STALE_SOURCE/);
  assert.throws(() => store.createExit('stale', selected, 20202), /STALE_CATALOG/);
  assert.deepEqual(store.view().nodes, []);
  assert.equal(store.view().exits[0].needsReview, true);
  assert.equal(store.material(id, 1).connection, node.connection);
  assert.equal(store.sourceURL(source), 'https://example.invalid/new');
  publish([other]);
  assert.equal(store.view().nodes.length, 1);
});

test('substituting encrypted nodes fails before returning material', async t => {
  const { store, file, publish, select } = await fixture(t);
  publish([node,other]);
  const id = store.createExit('A', select(), 20203);
  const db = new Database(file);
  try { db.query('UPDATE nodes SET payload=(SELECT payload FROM nodes WHERE id=?) WHERE id=?').run(select(1).node, select().node); }
  finally { db.close(); }
  assert.throws(() => store.material(id, 1), /PROTECTED_DATA_UNAVAILABLE/);
});

test('URL, labels, protocol and port inputs are bounded', async t => {
  const { store, publish, select } = await fixture(t);
  for (const input of ['http://example.invalid','file:///example','https://u:p@example.invalid','bad'])
    assert.throws(() => store.addSource('invalid', input), /INVALID_SOURCE/);
  assert.throws(() => store.addSource(url,url), /INVALID_NAME/);
  assert.throws(() => publish([{...node, connection: 'a'.repeat(65537)}]), /INVALID_NODE/);
  publish();
  for (const port of [0, 443, 65536, 8000.5]) assert.throws(() => store.createExit('invalid',select(),port), /INVALID_PORT/);
});

test('stale source edits refuse and deleting a source never recycles retired ports', async t => {
  const { store, source, publish, select } = await fixture(t);
  publish();
  store.updateSource(source, 1, 'renamed', url);
  assert.throws(() => store.updateSource(source, 1, 'stale', url), /STALE_SOURCE/);
  const id = store.createExit('A', select(), 20222);
  assert.throws(() => store.removeSource(source, 2), /SOURCE_IN_USE/);
  store.retireUnbound(id, 1);
  const ticket = store.beginRefresh(source);
  store.removeSource(source, 2);
  assert.throws(() => store.publish(ticket, [node]), /STALE_REFRESH/);
  assert.deepEqual(store.view(), { sources: [], nodes: [], groups: [], exits: [] });
  const next = store.addSource('B', url);
  store.publish(store.beginRefresh(next), [node]);
  assert.throws(() => store.createExit('B', { source: next, revision: 1, node: store.view().nodes[0].id }, 20222), /PORT_RESERVED/);
});
