import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../plugin/page/bootstrap.js', import.meta.url), 'utf8');
async function bootstrap({
  href = 'wails://localhost/plugin/page/index.html',
  service = '', options = { experimentalPageService: true }, rejected = false,
  missingStatus = false,
} = {}) {
  const message = { textContent: '' }, status = { textContent: '正在连接' }, navigations = [];
  let reads = 0;
  await runInNewContext(script, {
    URL, Number, Error,
    document: { getElementById(id) {
      assert(['message', 'status'].includes(id));
      return id === 'message' ? message : missingStatus ? null : status;
    } },
    location: { href, replace(url) { navigations.push(url); } },
    magpie: {
      ready: Promise.resolve(),
      service,
      options: { async get() { reads++; if (rejected) throw new Error('private'); return options; } },
    },
  });
  return { text: message.textContent, title: status.textContent, navigations, reads };
}

test('explicitly disabled or invalid page options stay inert before considering any service address', async () => {
  for (const options of [{ experimentalPageService: false }, { experimentalPageService: null },
    { experimentalPageService: 'true' }]) {
    for (const missingStatus of [false, true]) {
      const result = await bootstrap({ options, service: 'https://evil.invalid/', missingStatus });
      assert.deepEqual(result.navigations, []);
      if (!missingStatus) assert.equal(result.title, '功能尚未启用');
      assert.match(result.text, /experimentalPageService/);
      assert.match(result.text, /打开管理页面即可使用/);
      assert.doesNotMatch(result.text, /暂不提供|连接实验|当前开发版/);
    }
  }
});

test('fresh installs with no saved options open the management page immediately', async () => {
  for (const options of [{}, null, { port: 12345 }]) {
    const result = await bootstrap({ options });
    assert.deepEqual(result.navigations, [`http://127.0.0.1:${options?.port ?? 3477}/`]);
  }
});

test('native macOS and Linux use a validated IPv4 loopback port after SDK options read', async () => {
  const result = await bootstrap({ options: { experimentalPageService: true, port: 12345 } });
  assert.equal(result.reads, 1);
  assert.deepEqual(result.navigations, ['http://127.0.0.1:12345/']);
  assert.deepEqual((await bootstrap()).navigations, ['http://127.0.0.1:3477/']);
});

test('native Windows supports only the exact Wails origin', async () => {
  assert.deepEqual((await bootstrap({ href: 'http://wails.localhost/plugin/page/index.html' })).navigations,
    ['http://127.0.0.1:3477/']);
  for (const href of ['http://wails.localhost:9999/page', 'https://wails.localhost/page',
    'wails://evil.invalid/page', 'wails://localhost.evil.invalid/page', 'wails://user:pass@localhost/page', 'http://localhost/page',
    'http://127.0.0.1:3477/page', 'file:///page.html']) {
    const result = await bootstrap({ href });
    assert.deepEqual(result.navigations, []);
    assert.match(result.text, /无法连接/);
  }
});

test('native port accepts integers within the declared user-service range only', async () => {
  for (const port of [1024, 65535])
    assert.deepEqual((await bootstrap({ options: { experimentalPageService: true, port } })).navigations,
      [`http://127.0.0.1:${port}/`]);
  for (const port of [null, 0, -1, 1023, 65536, 1.5, '3477', '80/evil', {}, NaN, Infinity]) {
    const result = await bootstrap({ options: { experimentalPageService: true, port } });
    assert.deepEqual(result.navigations, []);
    assert.match(result.text, /无法连接/);
  }
});

test('Web navigation preserves the SDK-provided same-origin service path', async () => {
  const result = await bootstrap({
    href: 'https://magpie.example/plugin/index.html',
    service: 'https://magpie.example/plugin/_magpie/service/',
  });
  assert.deepEqual(result.navigations, ['https://magpie.example/plugin/_magpie/service/']);
});

test('Web rejects credentials, redirects to other origins and service URL decorations', async () => {
  for (const service of [
    'http://evil.invalid/plugin/_magpie/service/',
    'https://user:pass@magpie.example/plugin/_magpie/service/',
    'https://magpie.example/plugin/_magpie/service/?token=secret',
    'https://magpie.example/plugin/_magpie/service/#secret',
    'https://magpie.example/arbitrary',
    'not a URL',
  ]) {
    const result = await bootstrap({ href: 'https://magpie.example/plugin/index.html', service });
    assert.deepEqual(result.navigations, []);
    assert.match(result.text, /无法连接/);
  }
});

test('SDK option errors do not trigger navigation or disclose diagnostics', async () => {
  const result = await bootstrap({ rejected: true });
  assert.deepEqual(result.navigations, []);
  assert.match(result.text, /无法连接/);
  assert.equal(result.title, '连接失败');
  assert.equal(result.text.includes('private'), false);
});
