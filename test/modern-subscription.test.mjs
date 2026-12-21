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
import { createManagedProfile, openManagedProfile, backupProfile, restoreProfile } from '../plugin/src/managed.mjs';
import { vlessNode, hysteria2Node, modernSubscription } from './fixtures/modern-subscription.mjs';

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
