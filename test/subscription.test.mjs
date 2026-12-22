import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { profileBackend } from '../plugin/index.mjs';
import { parseSubscription } from '../plugin/src/subscription.mjs';

const backend = await profileBackend();
const north = { name: '北方', type: 'http', server: 'EDGE.invalid', port: 80,
  username: 'user@invalid', password: 'synthetic-canary:/#' };
const west = { name: 'West', type: 'socks5', server: '2001:db8::1', port: 1080 };
const nodes = [north, west];
const group = (name, ...proxies) => ({ name, type: 'select', proxies });
const groups = [group('Main', 'Nested', 'West'), group('Nested', '北方')];
const json = (proxies = nodes, list = groups) => JSON.stringify({ proxies, 'proxy-groups': list });
const yaml = `proxies:
  - name: 北方
    type: http
    server: edge.invalid
    port: 80
    username: user@invalid
    password: 'synthetic-canary:/#'
  - { name: West, type: socks5, server: '2001:db8:0::1', port: 1080 }
`;
const uris = 'http://user%40invalid:synthetic-canary%3A%2F%23@edge.invalid:80/#%E5%8C%97%E6%96%B9\r\nsocks5://[2001:db8::1]:1080#West';
const encode = text => Buffer.from(text).toString('base64');

async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-p2-')));
  const handles = [];
  const track = handle => { handles.push(handle); return handle; };
  t.after(() => { for (const handle of handles) handle.close(); rmSync(base, { recursive: true }); });
  const keys = new Map();
  const provider = { create(ref, key) { keys.set(ref, Buffer.from(key)); }, read(ref) { return Buffer.from(keys.get(ref)); } };
  const store = track(await backend.createManagedProfile(base, 'main', provider));
  const source = store.addSource('Demo', 'https://source.invalid/list?key=source-canary');
  const publish = value => store.publishSubscription(store.beginRefresh(source), value);
  const open = async (id = 'main') => track(await backend.openManagedProfile(base, id, provider));
  const file = join(base, 'main', 'profile.sqlite');
  const raw = () => track(new Database(file));
  const backup = () => backend.backupProfile(base, 'main', provider, base);
  return { base, provider, store, source, publish, open, file, raw, backup };
}

test('YAML, JSON, URI and wrapped URI bytes canonicalize identically, including explicit default ports', () => {
  const expected = parseSubscription(json(nodes, []));
  const encoded = encode(uris);
  for (const input of [yaml, Buffer.from('\ufeff' + yaml), uris, encoded, encoded.replace(/=+$/, ''),
    encoded.slice(0, 60) + '\n' + encoded.slice(60)]) assert.deepEqual(parseSubscription(input), expected);
  assert.deepEqual(JSON.parse(expected.nodes[0].connection), {
    server: 'edge.invalid', port: 80, username: north.username, password: north.password,
  });
  assert.equal(parseSubscription('socks5://192.0.2.1:1080').nodes[0].name, 'Node 1');
});

test('duplicate keys, aliases, tags, merge keys, multiple documents and unsafe node options fail closed', () => {
  for (const input of [yaml.replace('port: 80', 'port: 80\n    port: 81'), json().replace('"port":80', '"port":81,"port":80'),
    yaml.replace('name: 北方', 'name: &anchor 北方'), yaml.replace('name: West', 'name: *alias'),
    yaml.replace('name: 北方', 'name: !!str 北方'), yaml + '---\n' + yaml, yaml + '<<: {}',
    yaml + '__proto__: {}', yaml + 'proxy-groups: null',
    json([{ ...west, tls: true }], []), json([north, { ...west, type: 'direct' }], []),
    json(nodes, [{ ...groups[0], type: 'url-test' }]), json(nodes, [{ ...groups[0], use: [] }])])
    assert.throws(() => parseSubscription(input));
});

test('malformed authorities, invalid UTF-8 and noncanonical Base64 reject the whole list', () => {
  for (const bad of ['http://host', 'http://host:0', 'http://host:65536', 'socks5://user@host:1',
    'http://user:@host:1', 'http://user:bad%XX@host:1', 'http://host:80?query', 'http://host:80/profile',
    'http://host:80#%0Aname', 'http://host:80#https%3A%2F%2Fexample.invalid', 'http://127.1:80',
    'http://[192.0.2.1]:80', 'http://user:p@bad@host:80', 'http://host:80#DIRECT', 'ss://example.invalid:80']) {
    assert.throws(() => parseSubscription(uris + '\n' + bad));
  }
  for (const bad of [null, '', '  ', new Uint8Array([255]), encode(uris) + '=', encode(uris) + '!',
    encode(encode(uris)), encode(yaml), encode(Buffer.from([0xff])), 'http://host:80#\ud800'])
    assert.throws(() => parseSubscription(bad));
});

test('node types and credentials are checked without coercion', () => {
  for (const edit of [{ port: '80' }, { port: 1.5 }, { port: -1 }, { port: 65536 }, { server: 'bad/host' },
    { server: '[::1]' }, { server: 'a..b' }, { server: ' ' }, { username: null }, { password: undefined },
    { password: 123 }, { password: 'a\n' }, { username: 'a:b' }, { password: '中'.repeat(86) }, { name: ' ' }])
    assert.throws(() => parseSubscription(json([{ ...north, ...edit }], [])));
});

test('group graph rejects cycles even in unreachable branches, missing, duplicate and ambiguous references', () => {
  for (const [list, reason] of [
    [[group('A', 'A')], /GROUP_CYCLE/],
    [[group('Main', 'West'), group('A', 'B'), group('B', 'C'), group('C', 'A')], /GROUP_CYCLE/],
    [[group('A', 'Missing')], /UNKNOWN_MEMBER/], [[group('A', 'West', ' West ')], /DUPLICATE_MEMBER/],
    [[group('A')], /INVALID_MEMBERS/], [[group('West', '北方')], /AMBIGUOUS_MEMBER/],
    [[group('A', 'West'), group('A', '北方')], /AMBIGUOUS_MEMBER/],
    [[group('A', ' GLOBAL ')], /RESERVED_MEMBER/], [[group('REJECT', 'West')], /RESERVED_MEMBER/],
  ]) assert.throws(() => parseSubscription(json(nodes, list)), reason);
  const repeated = [north, { ...west, name: north.name }];
  assert.equal(parseSubscription(json(repeated, [])).nodes.length, 2);
  assert.throws(() => parseSubscription(json(repeated, [group('A', north.name)])), /AMBIGUOUS_MEMBER/);
});

test('input bytes, node count, group count and total references are bounded', () => {
  assert.throws(() => parseSubscription('中'.repeat(1400000)), /SUBSCRIPTION_TOO_LARGE/);
  assert.throws(() => parseSubscription('http://host:80\n'.repeat(5001)), /INVALID_NODE_COUNT/);
  assert.throws(() => parseSubscription(json(nodes, Array(257).fill(group('A', 'West')))), /INVALID_GROUP_COUNT/);
  const many = Array.from({ length: 101 }, (_, i) => ({ ...west, port: i+1, name: `N${i}` }));
  const list = Array.from({ length: 200 }, (_, i) => group(`G${i}`, ...many.map(n => n.name)));
  assert.throws(() => parseSubscription(json(many, list)), /INVALID_MEMBERS/);
});

test('nested forward references use revision-local IDs, stay encrypted and survive a managed backup', async t => {
  const { store, publish, open, source, file, backup, base, provider } = await fixture(t);
  publish(json());
  const view = store.view();
  assert.deepEqual(view.groups, [
    { source, revision: 1, index: 0, name: 'Main', type: 'select', members: [{ group: 1 }, { node: view.nodes[1].id }] },
    { source, revision: 1, index: 1, name: 'Nested', type: 'select', members: [{ node: view.nodes[0].id }] },
  ]);
  const id = store.createExit('Frozen', { source, revision: 1, node: view.nodes[0].id }, 20210);
  const material = store.material(id, 1);
  const snapshot = await backup();
  for (const secret of ['edge.invalid', 'source-canary', north.username, north.password, material.auth]) {
    assert.ok(!JSON.stringify(store.view()).includes(secret));
    assert.ok(!readFileSync(file).includes(secret));
    assert.ok(!readFileSync(snapshot).includes(secret));
  }
  assert.ok(!readFileSync(file).includes('Nested'));
  await backend.restoreProfile(base, 'copy', provider, snapshot);
  const copy = await open('copy');
  assert.deepEqual(copy.view(), store.view());
  assert.deepEqual(copy.material(id, 1), material);
});

test('all-invalid records and malformed documents never replace the prior graph or exit', async t => {
  const { store, source, publish, raw } = await fixture(t);
  publish(json());
  const id = store.createExit('A', { source, revision: 1, node: store.view().nodes[0].id }, 20211);
  const before = store.view(), material = store.material(id, 1);
  for (const [text, code] of [
    [json([{ ...north, type: 'trojan' }], []), 'UNSUPPORTED_PROTOCOL'],
    [json([{ ...north, port: 0 }], []), 'INVALID_PORT'],
    [yaml + 'rules: [synthetic-canary', 'INVALID_DOCUMENT'],
    ['https://synthetic-canary.invalid:80', 'UNSUPPORTED_URI_PROTOCOL'],
    [json([], []), 'INVALID_NODE_COUNT'],
  ]) {
    assert.throws(() => publish(text), error => /^[A-Z_]+$/.test(error.message) && !error.stack.includes('synthetic-canary'));
    const after = store.view();
    assert.equal(after.sources[0].last_error, code);
    assert.equal(after.sources[0].revision, 1);
    assert.deepEqual(after.nodes, before.nodes);
    assert.deepEqual(after.groups, before.groups);
    assert.deepEqual(after.exits, before.exits);
    assert.deepEqual(store.material(id, 1), material);
  }
  assert.equal(raw().query('SELECT count(*) AS n FROM revisions').get().n, 1);
  publish(encode(uris.replace('West', 'Rename')));
  assert.equal(store.view().nodes[1].id, before.nodes[1].id);
  assert.deepEqual(store.view().groups, []);
  assert.equal(store.view().sources[0].last_error, null);
});

test('a stale parse cannot overwrite an independent refresh and SQL failures roll back groups and nodes', async t => {
  const { store, source, open, raw } = await fixture(t);
  const other = await open();
  const old = store.beginRefresh(source);
  other.publishSubscription(other.beginRefresh(source), json());
  const before = store.view();
  assert.throws(() => store.publishSubscription(old, 'bad'), /STALE_REFRESH/);
  assert.deepEqual(store.view(), before);
  const db = raw();
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON nodes WHEN NEW.name='West' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  assert.throws(() => store.publishSubscription(store.beginRefresh(source), yaml), /STORAGE_FAILED/);
  assert.deepEqual(store.view().groups, before.groups);
  assert.equal(db.query('SELECT count(*) AS n FROM revisions').get().n, 1);
});

test('v2 migration preserves legacy identities and snapshots, with no fabricated groups', async t => {
  const { store, source, raw, open } = await fixture(t);
  store.publish(store.beginRefresh(source), [{ name: 'Old', protocol: 'http', connection: 'old' }]);
  const id = store.createExit('Old', { source, revision: 1, node: store.view().nodes[0].id }, 20212);
  const before = store.view(), material = store.material(id, 1);
  store.close();
  const db = raw();
  db.exec('DROP INDEX sources_refresh_due; ALTER TABLE sources DROP COLUMN refresh_interval_ms; ALTER TABLE sources DROP COLUMN next_refresh_at; ALTER TABLE sources DROP COLUMN scheduled_attempt; ALTER TABLE revisions DROP COLUMN metadata; ALTER TABLE sources DROP COLUMN auto_name; PRAGMA user_version=2');
  const next = await open();
  assert.equal(db.query('PRAGMA user_version').get().user_version, 10);
  assert.equal(db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='control_identity'").get().name,
    'control_identity');
  assert.deepEqual(next.view(), before);
  next.publishSubscription(next.beginRefresh(source), json());
  assert.deepEqual(next.material(id, 1), material);
  assert.equal(next.pruneHistory(), 0);
  next.retireUnbound(id, 1);
  assert.equal(next.pruneHistory(), 1);
  assert.equal(next.view().groups.length, 2);
});

test('a substituted or stripped graph fails verification, including historical revisions in backups', async t => {
  const { store, publish, raw, backup } = await fixture(t);
  publish(json()); publish(json());
  const db = raw();
  db.exec('UPDATE revisions SET metadata=(SELECT metadata FROM revisions WHERE revision=2) WHERE revision=1');
  await assert.rejects(backup(), /PROTECTED_DATA_UNAVAILABLE/);
  assert.equal(store.pruneHistory(), 1);
  db.exec('UPDATE revisions SET metadata=NULL');
  assert.throws(() => store.view(), /INVALID_SNAPSHOT/);
  await assert.rejects(backup(), /INVALID_SNAPSHOT/);
});

test('complex flow input is bounded before tree construction, quoted punctuation remains data', () => {
  assert.throws(() => parseSubscription('proxies: ' + '['.repeat(10000) + ']'.repeat(10000)), /DOCUMENT_TOO_COMPLEX/);
  assert.throws(() => parseSubscription('proxies: [' + ','.repeat(410000) + ']'), /DOCUMENT_TOO_COMPLEX/);
  const escaped = { ...north, password: '[{'.repeat(50) };
  assert.equal(JSON.parse(parseSubscription(json([escaped], [])).nodes[0].connection).password, escaped.password);
});

test('group indices and names never cross sources, including after an address change or deletion', async t => {
  const { store, publish, source } = await fixture(t);
  publish(json());
  const second = store.addSource('Other', 'https://other.invalid/');
  store.publishSubscription(store.beginRefresh(second), json());
  const view = store.view();
  assert.equal(view.groups.length, 4);
  assert.notEqual(view.nodes[0].id, view.nodes[2].id);
  for (const entry of view.groups.filter(g => g.index === 1)) {
    assert.equal(entry.members[0].node, view.nodes.find(n => n.source === entry.source && n.name === north.name).id);
  }
  store.updateSource(source, 1, 'Moved', 'https://moved.invalid/');
  assert.deepEqual(store.view().groups, view.groups.filter(g => g.source === second));
  store.removeSource(second, 1);
  assert.deepEqual(store.view().groups, []);
  assert.equal(store.pruneHistory(), 1);
});

test('5000 nodes and a 256-level select chain can be imported without expanding nested groups', () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({ ...north, name: `N${i}`, port: i + 1 }));
  const chain = Array.from({ length: 256 }, (_, i) => group(`G${i}`, i < 255 ? `G${i+1}` : 'N4999'));
  const result = parseSubscription(json(many, chain));
  assert.equal(result.nodes.length, 5000);
  assert.deepEqual(result.groups[255].members, [{ node: 4999 }]);
});
