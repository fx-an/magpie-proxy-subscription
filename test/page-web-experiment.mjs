// Explicit stock-release integration experiment. Uses a fresh HOME/config,
// disabled account/keychain discovery and an isolated browser profile.
// Usage: node test/page-web-experiment.mjs <magpie> <playwright-module> <browser>
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync,
  readdirSync, openSync, closeSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { requestPagePairing } from '../plugin/src/page-pairing.mjs';

const [binary, playwrightModule, browserExecutable] = process.argv.slice(2);
assert(binary && playwrightModule && browserExecutable, 'three absolute tool paths required');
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
writeFileSync(join(config, 'plugins.json'), JSON.stringify({
  plugins: [{ spec: join(repo, 'plugin'), options: pluginOptions }],
}), { mode: 0o600 });
writeFileSync(join(config, 'settings.json'), JSON.stringify({
  noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: true, gatewayMode: 'on',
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
};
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
  child = spawn(binary, ['web', '--addr', `127.0.0.1:${webPort}`, '--no-open', '--gateway'], {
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
const proof = { version, checks: [], work };
function record(check) { proof.checks.push(check); console.log(`PASS ${check}`); }
try {
  await start();
  const imported = await import(pathToFileURL(playwrightModule).href);
  const { chromium } = imported.default || imported;
  browser = await chromium.launch({ executablePath: browserExecutable, headless: true });
  const context = await browser.newContext();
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
  const serviceRoot = new URL(plugin.service, new URL(plugin.url, base)).href;
  assert.equal((await context.request.get(`${serviceRoot}api/state`)).status(), 401);
  record('stock service proxy rejects anonymous state request');
  const enterPairing = async (target, owner = page) => {
    await owner.bringToFront();
    const pairing = await requestPagePairing(handoff);
    await target.locator('#code').fill(pairing.code);
    await target.locator('#connect').evaluate(button => {
      window.__pairingTestClicks = [];
      document.addEventListener('click', event => window.__pairingTestClicks.push(event.target.id), true);
      button.dataset.testObserved = '1';
    });
    await target.getByRole('button', { name: '连接', exact: true }).click();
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
  const reuse = await context.request.post(`${serviceRoot}api/pair`, {
    data: { code: used.code }, headers: { Origin: 'null' },
  });
  assert.equal(reuse.status(), 401);
  const secondPage = await context.newPage();
  await secondPage.goto(`${base}/?view=${encodeURIComponent(plugin.key)}`);
  await secondPage.locator(`button[data-plugin-page][data-view="${plugin.key}"]`).click();
  const second = secondPage.frameLocator('iframe.plugin-frame');
  await second.locator('#pair-form').waitFor();
  await enterPairing(second, secondPage);
  await page.bringToFront();
  await frame.getByRole('button', { name: '断开连接' }).click();
  await frame.locator('#status').filter({ hasText: '已断开' }).waitFor();
  await secondPage.bringToFront();
  await second.getByRole('button', { name: '读取状态' }).click();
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
  const saved = JSON.parse(readFileSync(join(config, 'plugins.json'), 'utf8'));
  assert.deepEqual(saved.plugins.find(row => row.spec === join(repo, 'plugin')).options, pluginOptions);
  assert.equal(existsSync(join(config, 'magpie-proxy-subscription', 'default')), false);
  assert(readdirSync(join(config, 'magpie-proxy-subscription')).every(name => name.startsWith('page-service-')));
  record('plugin options unchanged and no managed profile or keychain adapter opened');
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
  await browser?.close();
  await stop();
  closeSync(log);
}
