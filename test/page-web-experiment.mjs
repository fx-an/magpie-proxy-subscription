// Explicit stock-release integration experiment. Uses a fresh HOME/config,
// disabled account/keychain discovery and an isolated browser profile.
// Usage: node test/page-web-experiment.mjs <magpie> <playwright-module> <browser> [--profile|--system-profile]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync,
  readdirSync, openSync, closeSync, realpathSync, cpSync, unlinkSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { requestPagePairing, readPairingAdminKey } from '../plugin/src/page-pairing.mjs';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';

const [binary, playwrightModule, browserExecutable] = process.argv.slice(2);
assert(binary && playwrightModule && browserExecutable, 'three absolute tool paths required');
const flags = process.argv.slice(5);
assert(flags.every(flag => ['--profile', '--system-profile', '--manage', '--runtime', '--accounts'].includes(flag)) &&
  new Set(flags).size === flags.length && !(flags.includes('--profile') && flags.includes('--system-profile')),
  'unexpected experiment arguments');
const withRuntime = flags.includes('--runtime');
const withAccounts = flags.includes('--accounts');
assert(!withRuntime || flags.includes('--system-profile'), 'runtime experiment requires unchanged system-profile product entry');
assert(!withAccounts || flags.includes('--system-profile'), 'accounts experiment requires unchanged system-profile product entry');
const withManagement = flags.includes('--manage') || withRuntime;
const withSystemProfile = flags.includes('--system-profile');
if (withSystemProfile) assert.equal(process.platform, 'darwin', 'this OS credential host experiment is macOS-only');
const withProfile = flags.includes('--profile') || withSystemProfile || withManagement;
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const work = realpathSync(mkdtempSync(join(tmpdir(), 'mps-page-web-')));
const home = join(work, 'home'), configBase = join(work, 'config');
const config = join(configBase, 'magpie');
for (const path of [home, configBase, config, join(work, 'cache')]) mkdirSync(path, { mode: 0o700 });
const freePort = () => new Promise((resolvePort, reject) => {
  const server = createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(() => resolvePort(port));
  });
});
const [webPort, gatewayPort, servicePort] = await Promise.all([freePort(), freePort(), freePort()]);
const key = randomBytes(24).toString('base64url');
const base = `http://127.0.0.1:${webPort}`;
const pluginOptions = { experimentalPageService: true, port: servicePort };
if (withSystemProfile) pluginOptions.profileEnabled = true;
if (withRuntime) pluginOptions.runtimeEnabled = true;
if (withAccounts) pluginOptions.accountsEnabled = true;
const accountUser = 'isolated-account-page@example.invalid';
const accountAdminKey = randomBytes(32).toString('base64url');
const accountAdminFile = join(work, 'isolated-admin-key');
let accountAdminId;
let pluginSpec = join(repo, 'plugin');
if (withProfile && !withSystemProfile) {
  // Keep the actual product page, SDK bootstrap and service unchanged. Only
  // the isolated plugin initializer supplies a synthetic backend key provider.
  pluginSpec = join(work, 'fixture-plugin');
  mkdirSync(pluginSpec, { mode: 0o700 });
  cpSync(join(repo, 'plugin/page'), join(pluginSpec, 'page'), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(repo, 'plugin/package.json'), 'utf8'));
  manifest.main = 'index.mjs';
  writeFileSync(join(pluginSpec, 'package.json'), JSON.stringify(manifest), { mode: 0o600 });
  writeFileSync(join(pluginSpec, 'index.mjs'), `
    import { startProfileFixture } from ${JSON.stringify(pathToFileURL(join(repo, 'test/fixtures/page-profile.mjs')).href)};
    let host;
    export default { async server(_input, options) {
      if (options?.experimentalPageService !== true) return {};
      host ??= startProfileFixture({ port: options.port });
      await host;
      return {};
    } };
  `, { mode: 0o600 });
}
writeFileSync(join(config, 'plugins.json'), JSON.stringify({
  plugins: [{ spec: pluginSpec, options: pluginOptions }],
}), { mode: 0o600 });
writeFileSync(join(config, 'settings.json'), JSON.stringify({
  noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: !withAccounts, gatewayMode: 'on',
}), { mode: 0o600 });
const env = {
  PATH: `${join(repo, '.tools/bun-1.4.2')}:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: home, XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(work, 'cache'),
  XDG_DATA_HOME: join(work, 'data'), XDG_STATE_HOME: join(work, 'state'),
  TMPDIR: work, DO_NOT_TRACK: '1', MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1',
  MAGPIE_BUN: join(repo, '.tools/bun-1.4.2/bun'),
  MAGPIE_ADDR: `127.0.0.1:${gatewayPort}`, MAGPIE_WEB_KEY: key,
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost,::1',
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
};
if (withAccounts) {
  env.MAGPIE_NO_ACCOUNTS = '0';
  mkdirSync(join(home, '.codex'), { mode: 0o700 });
  const token = value => `e30.${Buffer.from(JSON.stringify(value)).toString('base64url')}.synthetic`;
  const auth = { auth_mode: 'chatgpt', tokens: {
    id_token: token({ email: accountUser, 'https://api.openai.com/auth': {
      chatgpt_plan_type: 'plus', chatgpt_account_id: 'isolated-account-page',
    } }),
    access_token: token({ exp: Math.floor(Date.now() / 1000) + 86400, sub: 'isolated-account-page' }),
    refresh_token: 'synthetic-account-page-refresh', account_id: 'isolated-account-page',
  } };
  writeFileSync(join(home, '.codex/auth.json'), JSON.stringify(auth), { mode: 0o600 });
  writeFileSync(join(config, 'logins.json'), JSON.stringify([{
    agent: 'codex', user: accountUser, plan: 'plus', on: true, seen: new Date().toISOString(), auth,
  }]), { mode: 0o600 });
  writeFileSync(join(config, 'providers.json'), JSON.stringify({
    providers: [{ id: 'codex', name: '', key: '' }], nativeFetchCarried: true,
  }), { mode: 0o600 });
  writeFileSync(accountAdminFile, accountAdminKey, { mode: 0o600 });
}
let sandboxProfile;
if (withSystemProfile) {
  // Bun's macOS secrets API needs the login account's HOME to find its default
  // keychain. Keep the Magpie process away from every other user-home file
  // with an additional OS sandbox. XDG and agent homes remain temporary.
  const realHome = homedir();
  env.HOME = realHome;
  sandboxProfile = join(work, 'credential-host.sb');
  writeFileSync(sandboxProfile, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(realHome)}))
(allow file-read-metadata (subpath ${JSON.stringify(realHome)}))
(allow file-read* (subpath ${JSON.stringify(repo)}))
(allow file-read* file-write* (subpath ${JSON.stringify(join(realHome, 'Library/Keychains'))}))
(allow file-read* (literal ${JSON.stringify(join(realHome, 'Library/Preferences/com.apple.security.plist'))}))
${withAccounts ? '(deny network-outbound)\n(allow network-outbound (remote ip "localhost:*"))' : ''}
`, { mode: 0o600 });
}
function accountCLI(...args) {
  return execFileSync('/usr/bin/sandbox-exec', ['-f', sandboxProfile, binary, 'gateway-key', ...args], {
    env, cwd: work, encoding: 'utf8', timeout: 30000,
    ...(args[0] === 'add' ? { input: `${accountAdminKey}\n` } : {}),
  });
}
if (withAccounts) {
  accountCLI('add', 'isolated-page-accounts', '--key', '-');
  accountAdminId = JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
    .find(row => row.name === 'isolated-page-accounts').id;
  accountCLI('admin', accountAdminId, 'local');
}
const version = execFileSync(binary, ['--version'], { env, encoding: 'utf8' }).trim();
const log = openSync(join(work, 'magpie.log'), 'a', 0o600);
let child, browser;
let consoleErrors = [], requests = [];
const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = new Promise(resolveExit => child.once('exit', resolveExit));
  child.kill('SIGINT');
  const ended = await Promise.race([exit.then(() => true), pause(5000).then(() => false)]);
  if (!ended) { child.kill('SIGKILL'); await exit; }
}
async function start() {
  const arguments_ = ['web', '--addr', `127.0.0.1:${webPort}`, '--no-open', '--gateway'];
  child = sandboxProfile
    ? spawn('/usr/bin/sandbox-exec', ['-f', sandboxProfile, binary, ...arguments_], {
      env, cwd: work, stdio: ['ignore', log, log],
    })
    : spawn(binary, arguments_, {
    env, cwd: work, stdio: ['ignore', log, log],
  });
  child.on('error', () => {});
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error('isolated Magpie exited');
    try {
      const response = await fetch(`${base}/?k=${key}`, {
        redirect: 'manual', signal: AbortSignal.timeout(1000),
      });
      await response.body?.cancel();
      if (response.status < 500) return;
    } catch {}
    await pause(200);
  }
  throw new Error('isolated Magpie did not answer');
}
const proof = { version, mode: withSystemProfile ? 'real-system-credentials-synthetic-profile'
  : withProfile ? 'synthetic-managed-profile' : 'transport-only', management: withManagement,
  runtime: withRuntime, accounts: withAccounts, checks: [], work };
function record(check) { proof.checks.push(check); console.log(`PASS ${check}`); }
try {
  await start();
  const imported = await import(pathToFileURL(playwrightModule).href);
  const { chromium } = imported.default || imported;
  browser = await chromium.launch({ executablePath: browserExecutable, headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: withProfile ? 1100 : 720 },
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1') await route.abort();
    else await route.continue();
  });
  context.on('page', observed => {
    observed.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 600));
    });
    observed.on('pageerror', error => consoleErrors.push(error.message.slice(0, 600)));
    observed.on('response', res => {
      if (res.url().includes('/_magpie/service/'))
        requests.push({ page: context.pages().indexOf(observed),
          path: new URL(res.url()).pathname.split('/_magpie/service/')[1], status: res.status() });
    });
  });
  const page = await context.newPage();
  await page.goto(`${base}/?k=${key}`, { waitUntil: 'domcontentloaded' });
  const response = await context.request.get(`${base}/api/plugin-pages`);
  assert.equal(response.status(), 200);
  const listing = await response.json();
  const plugin = listing.find(item => item.name === 'magpie-proxy-subscription');
  assert(plugin && plugin.service, 'stock host must advertise declared page service');
  record('official host advertises plugin page service');
  await page.goto(`${base}/?view=${encodeURIComponent(plugin.key)}`, { waitUntil: 'domcontentloaded' });
  await page.locator(`button[data-plugin-page][data-view="${plugin.key}"]`).click();
  const frame = page.frameLocator('iframe.plugin-frame');
  try { await frame.locator('#pair-form').waitFor({ timeout: 30000 }); }
  catch (error) {
    writeFileSync(join(work, 'browser-errors.json'), JSON.stringify(consoleErrors, null, 2));
    await page.screenshot({ path: join(work, 'failed.png'), fullPage: true });
    throw error;
  }
  record('real parent and bridge navigate sandboxed iframe to pairing form');
  const handoff = join(config, 'magpie-proxy-subscription', `page-service-${servicePort}.json`);
  assert(existsSync(handoff));
  const firstInstance = JSON.parse(readFileSync(handoff, 'utf8')).instance;
  let serviceRoot = new URL(plugin.service, new URL(plugin.url, base)).href;
  assert.equal((await context.request.get(`${serviceRoot}api/state`)).status(), 401);
  assert.equal((await context.request.get(`${serviceRoot}api/profile`)).status(), 401);
  assert.equal(existsSync(join(config, 'magpie-proxy-subscription', 'default')), false);
  record('stock service proxy rejects anonymous state request');
  const enterPairing = async (target, owner = page, scope = 'read') => {
    await owner.bringToFront();
    const pairing = await requestPagePairing(handoff, { scope,
      ...(scope === 'accounts' ? { admin: { baseUrl: `http://127.0.0.1:${gatewayPort}`,
        adminKey: readPairingAdminKey(accountAdminFile) } } : {}),
    });
    await target.locator('#legacy-pairing').evaluate(details => { details.open = true; });
    await target.locator('#code').fill(pairing.code);
    await target.locator('#connect').evaluate(button => {
      window.__pairingTestClicks = [];
      document.addEventListener('click', event => window.__pairingTestClicks.push(event.target.id), true);
      button.dataset.testObserved = '1';
    });
    // Activate the real focused button with a browser key event. Pointer
    // coordinates can drift into the parent sidebar after host navigation.
    await target.getByRole('button', { name: '连接', exact: true }).press('Enter');
    const clicked = await target.locator('#connect').evaluate(button => ({
      clicks: window.__pairingTestClicks, observed: button.dataset.testObserved,
      disabled: button.disabled, codeLength: document.getElementById('code').value.length,
      status: document.getElementById('status').textContent,
    }));
    writeFileSync(join(work, `interaction-${proof.checks.length}.json`), JSON.stringify(clicked, null, 2));
    assert.equal(clicked.observed, '1', 'pairing document must remain the one that received the code');
    assert(clicked.clicks.includes('connect'), 'browser must deliver the user click to Connect');
    await target.locator('#status').filter({ hasText: '配对成功' }).waitFor();
    return pairing;
  };
  let session;
  page.on('request', req => {
    if (req.url().includes('/_magpie/service/api/state') && req.headers().authorization)
      session = req.headers().authorization;
  });
  const used = await enterPairing(frame);
  record('CLI-issued single-use code pairs and reads state through real iframe');
  let profileBefore;
  const checkProfile = async (target, activeSession) => {
    await target.locator('#profile:not([hidden])').waitFor();
    assert.match(await target.locator('#profile-summary').textContent(), /订阅 1 · 节点 1 · 出口 1/);
    assert.equal(await target.locator('#sources li').textContent(), '<img src=x onerror=alert(1)> · ready');
    assert.equal(await target.locator('#sources img').count(), 0, 'untrusted labels must remain text');
    assert.equal(await target.locator('#nodes li').textContent(), 'Synthetic Node · socks5');
    assert.equal(await target.locator('#exits li').textContent(),
      `Synthetic Exit · Synthetic Node · 127.0.0.1 端口 29111 · 期望停用${withRuntime ? ' · 未观察' : ''}`);
    const reply = await context.request.get(`${serviceRoot}api/profile`, {
      headers: { Authorization: activeSession },
    });
    assert.equal(reply.status(), 200);
    const text = await reply.text();
    const canaries = JSON.parse(readFileSync(join(config, 'page-profile-test-private.json'), 'utf8'));
    for (const secret of Object.values(canaries)) assert.equal(text.includes(secret), false);
    assert.equal((await reply.json()).runtimeObserved, withRuntime);
    const pageText = await target.locator('body').textContent();
    for (const secret of Object.values(canaries)) assert.equal(pageText.includes(secret), false);
    return text;
  };
  if (withProfile) {
    assert(session);
    if (withSystemProfile) {
      await frame.locator('#profile:not([hidden])').waitFor();
      assert.match(await frame.locator('#profile-summary').textContent(), /订阅 0 · 节点 0 · 出口 0/);
      execFileSync(join(repo, '.tools/bun-1.4.2/bun'), ['-e', `
        import { createMagpieProfileManager } from ${JSON.stringify(pathToFileURL(join(repo, 'plugin/src/magpie-profile.mjs')).href)};
        import { populateProfileFixture } from ${JSON.stringify(pathToFileURL(join(repo, 'test/fixtures/page-profile.mjs')).href)};
        const store = await createMagpieProfileManager({configDirectory: ${JSON.stringify(config)}}).open();
        try { populateProfileFixture(store, ${JSON.stringify(config)}); } finally { store.close(); }
      `], { env, timeout: 30000, stdio: 'pipe' });
      await frame.getByRole('button', { name: '读取状态' }).press('Enter');
      await frame.locator('#profile-summary').filter({ hasText: /订阅 1/ }).waitFor();
      record('unchanged product entry creates and reopens its temporary profile using real OS credentials');
    }
    profileBefore = await checkProfile(frame, session);
    record('real iframe shows allowlisted managed profile and renders untrusted labels as text');
  }
  const reuse = await context.request.post(`${serviceRoot}api/pair`, {
    data: { code: used.code }, headers: { Origin: 'null' },
  });
  assert.equal(reuse.status(), 401);
  const secondPage = await context.newPage();
  await secondPage.goto(`${base}/?view=${encodeURIComponent(plugin.key)}`);
  await secondPage.locator(`button[data-plugin-page][data-view="${plugin.key}"]`).click();
  const second = secondPage.frameLocator('iframe.plugin-frame');
  let secondSession;
  secondPage.on('request', req => {
    if (req.url().includes('/_magpie/service/api/state') && req.headers().authorization)
      secondSession = req.headers().authorization;
  });
  await second.locator('#pair-form').waitFor();
  await enterPairing(second, secondPage);
  if (withProfile) {
    assert(secondSession);
    assert.equal(await checkProfile(second, secondSession), profileBefore);
    record('two independently paired real pages observe the same managed profile');
  }
  if (withManagement) {
    assert.equal(await frame.locator('#management').isVisible(), false);
    const forbidden = await context.request.post(`${serviceRoot}api/operations`, {
      headers: { Authorization: session }, data: { operation: 'a'.repeat(32), action: 'source.add',
        data: { name: 'Forbidden', url: 'https://catalog.invalid' } },
    });
    assert.equal(forbidden.status(), 403);
    record('ordinary real page pairing cannot promote itself or perform management writes');
    await page.bringToFront();
    await frame.getByRole('button', { name: '断开连接' }).press('Enter');
    await frame.locator('#pair-form').waitFor();
    await enterPairing(frame, page, 'manage');
    await frame.locator('#management:not([hidden])').waitFor();
    const clickOperation = async (id, expected = '操作已完成。') => {
      await frame.locator(`#${id}`).press('Enter');
      await frame.locator('#status').filter({ hasText: expected }).waitFor();
    };
    await frame.locator('#source-name').fill('New synthetic source');
    await frame.locator('#source-url').fill('https://127.0.0.1/?token=management-url-canary');
    await clickOperation('source-add');
    assert.equal(await frame.locator('#source-url').inputValue(), '');
    await frame.locator('#source-select').selectOption({ label: 'New synthetic source' });
    await frame.locator('#source-name').fill('Renamed synthetic source');
    await clickOperation('source-rename');
    await frame.locator('#source-select').selectOption({ label: 'Renamed synthetic source' });
    await clickOperation('source-refresh', '操作未完成（DESTINATION_BLOCKED）。');
    const input = JSON.stringify({ proxies: [{ name: 'Management Node', type: 'http',
      server: 'proxy.invalid', port: 8080, username: 'synthetic', password: 'management-node-canary' }] });
    await frame.locator('#source-input').fill(input);
    await clickOperation('source-import');
    assert.equal(await frame.locator('#source-input').inputValue(), '');
    await frame.locator('#node-select').selectOption({ label: 'Management Node · http' });
    await frame.locator('#exit-name').fill('Management Exit');
    await frame.locator('#exit-port').fill('29112');
    await clickOperation('exit-create');
    await frame.locator('#exit-select').selectOption({ label: 'Management Exit · 期望停用' });
    await frame.locator('#exit-confirm').press('Space');
    assert.equal(await frame.locator('#exit-confirm').isChecked(), true);
    await clickOperation('exit-replace');
    await frame.locator('#exit-select').selectOption({ label: 'Management Exit · 期望停用' });
    await frame.locator('#exit-confirm').press('Space');
    assert.equal(await frame.locator('#exit-confirm').isChecked(), true);
    await clickOperation('exit-delete');
    await frame.locator('#source-select').selectOption({ label: 'Renamed synthetic source' });
    await frame.locator('#source-name').fill('Updated synthetic source');
    await frame.locator('#source-url').fill('https://127.0.0.1/?token=replaced-management-url-canary');
    await clickOperation('source-update');
    const during = await context.request.get(`${serviceRoot}api/profile`, { headers: { Authorization: session } });
    const dto = await during.text();
    const visible = await frame.locator('body').textContent();
    for (const canary of ['management-url-canary', 'replaced-management-url-canary', 'management-node-canary']) {
      assert.equal(dto.includes(canary), false);
      assert.equal(visible.includes(canary), false);
    }
    await frame.locator('#source-select').selectOption({ label: 'Updated synthetic source' });
    await frame.locator('#source-confirm').press('Space');
    assert.equal(await frame.locator('#source-confirm').isChecked(), true);
    await clickOperation('source-delete');
    assert.equal(await checkProfile(frame, session), profileBefore);
    record('real management UI completes source CRUD, offline import, stopped exit create/replace/delete and blocked fetch');
    record('management secret inputs clear after submission and never enter profile DTO or rendered text');

    // Deliver the write to the real host and lose only its response. All later
    // reconciliation uses the actual service receipt, never a fabricated API.
    let deliveries = 0;
    const lostRoute = '**/_magpie/service/api/operations';
    await page.route(lostRoute, async route => {
      deliveries++;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await response.dispose();
      await route.abort('failed');
    });
    await frame.locator('#source-name').fill('Lost response source');
    await frame.locator('#source-url').fill('https://127.0.0.1/?token=lost-canary');
    await clickOperation('source-add', '操作结果未知');
    assert.equal(await frame.locator('#source-add').isDisabled(), true);
    await page.unroute(lostRoute);
    await frame.locator('#operation-check').press('Enter');
    await frame.locator('#status').filter({ hasText: '操作已完成。' }).waitFor();
    assert.equal(deliveries, 1);
    const after = await context.request.get(`${serviceRoot}api/profile`, { headers: { Authorization: session } });
    assert.equal((await after.json()).sources.filter(row => row.name === 'Lost response source').length, 1);
    await frame.locator('#source-select').selectOption({ label: 'Lost response source' });
    await frame.locator('#source-confirm').press('Space');
    assert.equal(await frame.locator('#source-confirm').isChecked(), true);
    await clickOperation('source-delete');
    profileBefore = await checkProfile(frame, session);
    record('lost real write response blocks duplicate submissions and reconciles the same host receipt once');
  }
  if (withRuntime) {
    await page.bringToFront();
    await frame.getByRole('button', { name: '断开连接' }).press('Enter');
    await enterPairing(frame, page, 'operate');
    await frame.locator('#runtime-management:not([hidden])').waitFor();
    const click = async id => {
      await frame.locator(`#${id}`).press('Enter');
      await frame.locator('#status').filter({ hasText: '操作已完成。' }).waitFor({ timeout: 60000 });
    };
    const confirm = async id => {
      await frame.locator(`#${id}`).press('Space');
      assert.equal(await frame.locator(`#${id}`).isChecked(), true);
    };
    await frame.locator('#core-file').setInputFiles(join(repo,
      'runtime/platform-cores/darwin-arm64/mihomo-darwin-arm64-v1.19.35.gz'));
    await confirm('core-confirm');
    await click('core-import');
    assert.equal(await frame.locator('#core-file').inputValue(), '');
    await confirm('core-confirm');
    await click('core-activate');
    const selectedCore = await context.request.get(`${serviceRoot}api/profile`, { headers: { Authorization: session } });
    const coreView = (await selectedCore.json()).backend.core;
    assert.equal(coreView.artifacts.length, 1);
    assert.equal(coreView.active.artifact, coreView.artifacts[0].id);
    assert.equal(existsSync(join(config, 'magpie-proxy-subscription/execution/runtime.owner')), false);
    record('unchanged official host uploads and verifies pinned native core without executing or auto-enabling it');

    await frame.locator('#runtime-exit-select').selectOption({ label: 'Synthetic Exit · 期望停用' });
    await confirm('runtime-confirm');
    await click('exit-enable');
    assert.match(await frame.locator('#exits li').textContent(), /期望启用 · running/);
    assert.equal(existsSync(join(config, 'magpie-proxy-subscription/execution/runtime.owner')), true);
    const execution = join(config, 'magpie-proxy-subscription/execution');
    assert.equal(readdirSync(execution).filter(name => name.startsWith('core-runtime-')).length, 1);
    record('explicit operating pairing starts one real official core and observes authenticated running state');

    await frame.locator('#source-name').fill('Switch source');
    await frame.locator('#source-url').fill('https://127.0.0.1/?token=runtime-canary');
    await click('source-add');
    await frame.locator('#source-select').selectOption({ label: 'Switch source' });
    await frame.locator('#source-input').fill(JSON.stringify({ proxies: [{ name: 'Switch Node', type: 'http',
      server: 'proxy.invalid', port: 8080 }] }));
    await click('source-import');
    await frame.locator('#runtime-node-select').selectOption({ label: 'Switch Node · http' });
    await confirm('runtime-confirm');
    await click('exit-switch');
    assert.match(await frame.locator('#exits li').textContent(), /Switch Node.*期望启用 · running/);
    assert.equal(readdirSync(execution).filter(name => name.startsWith('core-runtime-')).length, 1);
    await confirm('runtime-confirm');
    await click('exit-disable');
    assert.match(await frame.locator('#exits li').textContent(), /期望停用 · stopped/);
    assert.equal(readdirSync(execution).filter(name => name.startsWith('core-runtime-')).length, 0);
    // Restore only the selected snapshot through the real page before restart comparison.
    await frame.locator('#exit-select').selectOption({ label: 'Synthetic Exit · 期望停用' });
    await frame.locator('#node-select').selectOption({ label: 'Synthetic Node · socks5' });
    await confirm('exit-confirm');
    await click('exit-replace');
    await frame.locator('#source-select').selectOption({ label: 'Switch source' });
    await confirm('source-confirm');
    await click('source-delete');
    record('real page switches a running fixed snapshot, closes the old core and explicitly stops the replacement');

    await frame.locator('#schedule-source-select').selectOption({ label: '<img src=x onerror=alert(1)> · 间隔 0 分钟' });
    await frame.locator('#schedule-interval').fill('1');
    await click('source-schedule');
    assert.match(await frame.locator('#schedule-summary').textContent(), /已停止/);
    await confirm('schedule-confirm');
    await click('schedule-start');
    assert.match(await frame.locator('#schedule-summary').textContent(), /运行中/);
    await confirm('schedule-confirm');
    await click('schedule-stop');
    assert.match(await frame.locator('#schedule-summary').textContent(), /已停止/);
    await frame.locator('#schedule-interval').fill('0');
    await click('source-schedule');
    record('refresh intervals persist independently while scheduler starts and stops only on explicit page actions');

    await confirm('runtime-confirm');
    await click('runtime-reset');
    assert.equal(existsSync(join(execution, 'runtime.owner')), false);
    assert.equal(readdirSync(execution).filter(name => name.startsWith('core-runtime-')).length, 0);
    await frame.locator('#runtime-management').screenshot({ path: join(work, 'runtime-management.png') });
    const beforeRestart = await context.request.get(`${serviceRoot}api/profile`, { headers: { Authorization: session } });
    profileBefore = await beforeRestart.text();
    record('explicit shutdown releases only owned runtime lease and leaves no core work directory before host restart');
  }
  if (withAccounts) {
    const admin = createMagpieAdmin({ baseUrl: `http://127.0.0.1:${gatewayPort}`,
      adminKey: readPairingAdminKey(accountAdminFile) });
    const original = await admin.observe(accountUser);
    assert.deepEqual(original.currentValue, { kind: 'inherit' });
    const comparable = () => {
      const data = JSON.parse(readFileSync(join(config, 'providers.json'), 'utf8'));
      for (const provider of data.providers) delete provider.edited;
      return data;
    };
    const originalStored = comparable();
    let browserAdminLeak = false;
    page.on('request', request => {
      if (JSON.stringify(request.headers()).includes(accountAdminKey) ||
          request.postData()?.includes(accountAdminKey)) browserAdminLeak = true;
    });
    await page.bringToFront();
    await frame.getByRole('button', { name: '断开连接' }).press('Enter');
    await enterPairing(frame, page, 'accounts');
    await frame.locator('#account-management:not([hidden])').waitFor();
    assert.equal(await frame.locator('#management').isVisible(), false);
    assert.equal(await frame.locator('#runtime-management').isVisible(), false);
    const clickAccount = async (id, text = '账号操作已完成。') => {
      await frame.locator(`#${id}`).press('Enter');
      await frame.locator('#status').filter({ hasText: text }).waitFor({ timeout: 60000 });
    };
    await frame.locator('#account-target').fill(accountUser);
    await clickAccount('account-observe');
    await frame.locator('#account-exit-select').selectOption({ label: 'Synthetic Exit · 期望停用' });
    await clickAccount('binding-create');
    await clickAccount('binding-preview-change', '预览已生成');
    assert.deepEqual((await admin.observe(accountUser)).currentValue, original.currentValue);
    record('account-scoped real iframe reviews a synthetic Codex binding without writing during preview');
    let deliveries = 0;
    const lostRoute = '**/_magpie/service/api/operations';
    await page.route(lostRoute, async route => {
      deliveries++;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await response.dispose();
      await route.abort('failed');
    });
    await frame.locator('#account-confirm').press('Space');
    await clickAccount('binding-apply', '操作结果未知');
    await page.unroute(lostRoute);
    await frame.locator('#operation-check').press('Enter');
    await frame.locator('#status').filter({ hasText: '账号配置已读回确认' }).waitFor();
    assert.equal(deliveries, 1);
    const canaries = JSON.parse(readFileSync(join(config, 'page-profile-test-private.json'), 'utf8'));
    assert.deepEqual((await admin.observe(accountUser)).currentValue, {
      kind: 'proxy', value: `http://magpie:${canaries.exit}@127.0.0.1:29111`,
    });
    record('official Management API binding survives a lost browser response and uses the same receipt without replay');
    await frame.locator('#account-management').screenshot({ path: join(work, 'account-management.png') });
    await clickAccount('binding-preview-restore', '预览已生成');
    await frame.locator('#account-confirm').press('Space');
    await clickAccount('binding-apply', '账号配置已读回确认');
    assert.deepEqual((await admin.observe(accountUser)).currentValue, original.currentValue);
    assert.deepEqual(comparable(), originalStored);
    await frame.locator('#account-confirm').press('Space');
    await clickAccount('binding-release');
    await clickAccount('account-observe');
    assert.match(await frame.locator('#account-summary').textContent(), /尚无本地绑定/);
    record('real page restores inherit, preserves every other stored setting and releases the encrypted binding record');
    assert.equal(browserAdminLeak, false);
    const visible = await frame.locator('body').textContent();
    for (const secret of [accountAdminKey, ...Object.values(canaries)])
      assert.equal(visible.includes(secret), false);
    record('management credential remains outside browser requests and rendered page contents');
  }
  await page.bringToFront();
  await frame.getByRole('button', { name: '断开连接' }).press('Enter');
  await frame.locator('#status').filter({ hasText: '已断开' }).waitFor();
  assert.equal(await frame.locator('#profile').isVisible(), false);
  assert.equal(await frame.locator('#sources').textContent(), '');
  await secondPage.bringToFront();
  await second.getByRole('button', { name: '读取状态' }).press('Enter');
  await second.locator('#status').filter({ hasText: '配对成功' }).waitFor();
  record('two real windows pair independently and disconnect is isolated');
  await enterPairing(frame);
  assert(session);
  await stop();
  await start();
  // Ask the stock host to warm its restarted plugin host.
  await page.goto(`${base}/?k=${key}&view=${encodeURIComponent(plugin.key)}`);
  await page.locator(`button[data-plugin-page][data-view="${plugin.key}"]`).click();
  const fresh = page.frameLocator('iframe.plugin-frame');
  await fresh.locator('#pair-form').waitFor({ timeout: 30000 });
  assert.notEqual(JSON.parse(readFileSync(handoff, 'utf8')).instance, firstInstance);
  const stale = await context.request.get(`http://127.0.0.1:${servicePort}/api/state`, {
    headers: { Authorization: session },
  });
  assert.equal(stale.status(), 401);
  await enterPairing(fresh);
  record('official host restart invalidates old session and permits explicit re-pairing');
  if (withProfile) {
    const renewed = await context.request.get(`${base}/api/plugin-pages`);
    assert.equal(renewed.status(), 200);
    const listing = (await renewed.json()).find(item => item.name === 'magpie-proxy-subscription');
    assert(listing?.service);
    serviceRoot = new URL(listing.service, new URL(listing.url, base)).href;
    assert.equal(await checkProfile(fresh, session), profileBefore);
    record('managed profile survives real host restart while the old page session is rejected');
  }
  const saved = JSON.parse(readFileSync(join(config, 'plugins.json'), 'utf8'));
  assert.deepEqual(saved.plugins.find(row => row.spec === pluginSpec).options, pluginOptions);
  if (withSystemProfile) {
    assert.equal(existsSync(join(config, 'page-profile-test-keys.json')), false);
    record('product entry uses OS credentials without a test key-provider file');
  } else if (withProfile) {
    assert.equal(existsSync(join(config, 'page-profile-test-keys.json')), true);
    record('plugin options unchanged and profile uses only the injected synthetic key provider');
  } else {
    assert.equal(existsSync(join(config, 'magpie-proxy-subscription', 'default')), false);
    assert(readdirSync(join(config, 'magpie-proxy-subscription')).every(name => name.startsWith('page-service-')));
    record('plugin options unchanged and no managed profile or keychain adapter opened');
  }
  await page.screenshot({ path: join(work, 'paired.png'), fullPage: true });
  writeFileSync(join(work, 'proof.json'), JSON.stringify(proof, null, 2), { mode: 0o600 });
  console.log(`Evidence ${join(work, 'proof.json')}`);
} catch (error) {
  writeFileSync(join(work, 'browser-errors.json'), JSON.stringify({ consoleErrors, requests }, null, 2));
  if (browser) {
    for (const [i, page] of (browser.contexts()[0]?.pages() || []).entries()) {
      await page.screenshot({ path: join(work, `failed-${i}.png`), fullPage: true }).catch(() => {});
      const frame = page.frames().find(item => item.url().includes('/_magpie/service/'));
      if (frame) writeFileSync(join(work, `frame-status-${i}.txt`),
        await frame.locator('#status').textContent().catch(() => 'status unavailable'));
    }
  }
  console.error(`Experiment evidence ${work}`);
  throw error;
} finally {
  let cleanupFailure;
  if (withAccounts && accountAdminId) {
    try {
      accountCLI('remove', accountAdminId);
      assert.equal(JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
        .some(row => row.id === accountAdminId), false);
      unlinkSync(accountAdminFile);
      assert.equal(existsSync(accountAdminFile), false);
      console.log('PASS only the isolated management key was revoked');
    } catch { cleanupFailure = new Error('isolated management key cleanup failed'); }
  }
  await browser?.close();
  await stop();
  closeSync(log);
  if (withSystemProfile) {
    const refPath = join(config, 'magpie-proxy-subscription/default/key.ref');
    if (existsSync(refPath)) {
      const reference = readFileSync(refPath, 'utf8');
      assert.match(reference, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      execFileSync(join(repo, '.tools/bun-1.4.2/bun'), ['-e', `
        import assert from 'node:assert/strict';
        const item = { service: 'magpie-proxy-subscription.profile.v1', name: ${JSON.stringify(reference)} };
        await Bun.secrets.delete(item);
        assert.equal(await Bun.secrets.get(item), null);
      `], { env, timeout: 30000, stdio: 'pipe' });
      console.log('PASS only the temporary profile OS credential was deleted and absence confirmed');
    }
  }
  if (cleanupFailure) throw cleanupFailure;
}
