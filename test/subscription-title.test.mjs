import test from 'node:test';
import assert from 'node:assert/strict';
import { subscriptionTitle } from '../plugin/src/subscription-title.mjs';

test('subscription titles support plain, base64, RFC 5987 and quoted filenames with precedence', () => {
  assert.equal(subscriptionTitle({ 'profile-title': '机场 A' }), '机场 A');
  assert.equal(subscriptionTitle({ 'profile-title': 'base64:' + Buffer.from('机场 B').toString('base64') }), '机场 B');
  assert.equal(subscriptionTitle({ 'content-disposition': "attachment; filename=backup.yaml; filename*=UTF-8''%E6%9C%BA%E5%9C%BA.yml" }), '机场');
  assert.equal(subscriptionTitle({ 'content-disposition': 'attachment; filename="Airport One.json"' }), 'Airport One');
  assert.equal(subscriptionTitle({ 'profile-title': 'Primary', 'content-disposition': 'attachment; filename=Other.yaml' }), 'Primary');
});

test('invalid or unsafe metadata never becomes a display name', () => {
  for (const value of ['base64:/w==', 'base64:!!!!', 'a\nb', 'x'.repeat(121), 'https://secret.invalid/token', '\u202eevil', '<script>'])
    assert.equal(subscriptionTitle({ 'profile-title': value }), null);
  for (const value of ["attachment; filename*=UTF-8''%FF", 'attachment; filename="../file.yaml"', 'attachment; filename="a\\b.yaml"'])
    assert.equal(subscriptionTitle({ 'content-disposition': value }), null);
  assert.equal(subscriptionTitle({ 'profile-title': ['bad', 'duplicate'] }), null);
});

test('automatic naming survives encrypted backup and restore while manual names remain manual', async t => {
  const { temporaryPrivateDirectory } = await import('../plugin/src/filesystem.mjs');
  const { tmpdir } = await import('node:os');
  const { rmSync } = await import('node:fs');
  const { createManagedProfile, openManagedProfile, backupProfile, restoreProfile } = await import('../plugin/src/managed.mjs');
  const base = temporaryPrivateDirectory(tmpdir(), 'mps-title-backup-'), keys = new Map(), handles = [];
  const provider = { create(id, key) { keys.set(id, Buffer.from(key)); }, read(id) { return Buffer.from(keys.get(id)); } };
  t.after(() => { for (const h of handles) h.close(); rmSync(base, { recursive: true, force: true }); });
  const store = await createManagedProfile(base, 'main', provider); handles.push(store);
  const automatic = store.addSource('', 'https://source.invalid/list');
  store.addSource('手动名称', 'https://manual.invalid/list');
  await store.refreshSource(automatic, { generation: 1 }, async () => ({ bytes: 'http://edge.invalid:80#A', title: '服务标题' }));
  const file = await backupProfile(base, 'main', provider, base);
  await restoreProfile(base, 'copy', provider, file);
  const copy = await openManagedProfile(base, 'copy', provider); handles.push(copy);
  assert.deepEqual(copy.view().sources, store.view().sources);
  assert.deepEqual(copy.view().sources.map(row => row.auto_name), [1, 0]);
});
