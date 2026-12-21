// Real Chromium acceptance of product pages with a synthetic local backend.
// The iframe parent is a protocol fixture, not an official Magpie window.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
const [playwrightModule, browserExecutable] = process.argv.slice(2);
assert(playwrightModule && browserExecutable);
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const work = temporaryPrivateDirectory(join(repo, 'runtime'), 'dual-entry-browser-');
const config = join(work, 'config'); mkdirSync(config, { mode: 0o700 });
const { chromium } = await import(pathToFileURL(playwrightModule).href);
const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
const checks = [], errors = [];
let child, context, parentServer, info, port = 0;
async function start() {
  child = spawn(join(repo, '.tools/bun-1.4.2/bun'), [join(repo, 'test/fixtures/page-auth-server.mjs'), config, String(port)],
    { cwd: repo, env: { ...process.env, BUN_INSTALL_AUTO: 'disable', MPS_AUTH_TEST_ACCOUNTS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {}); child.stderr.on('data', bytes => errors.push(bytes.toString().slice(0, 500)));
  for (let n = 0; n < 100; n++) {
    if (existsSync(join(config, 'server.json'))) {
      const next = JSON.parse(readFileSync(join(config, 'server.json'), 'utf8'));
      try { if ((await fetch(`${next.url}/api/auth/status`)).ok) { info = next; port = Number(new URL(info.url).port); return; } } catch {}
    }
    if (child.exitCode !== null) throw new Error('fixture exited'); await pause(100);
  }
  throw new Error('fixture did not start');
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const ending = new Promise(resolveEnd => child.once('exit', resolveEnd)); child.kill('SIGTERM'); await ending;
}
async function launch() {
  context = await chromium.launchPersistentContext(join(work, 'browser-profile'), { executablePath: browserExecutable, headless: true,
    viewport: { width: 1250, height: 1050 } });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1') await route.abort(); else await route.continue();
  });
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
}
function record(value) { checks.push(value); console.log(`PASS ${value}`); }
try {
  await start(); await launch();
  let page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${info.url}/browser/#prefer-browser`);
  await page.locator('#profile').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#auth-password, #setup-panel, #account-auth-password').count(), 0);
  assert.equal(await page.locator('#help-dialog').isVisible(), false);
  await page.screenshot({ path: join(work, 'automatic-desktop.png'), fullPage: true });
  await page.locator('#open-help').click();
  await page.locator('#help-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#help-dialog').evaluate(dialog => dialog.contains(document.activeElement)), true);
  await page.screenshot({ path: join(work, 'help-desktop.png'), fullPage: true });
  await page.locator('#close-help').press('Tab');
  assert.equal(await page.locator('#help-dialog').evaluate(dialog => dialog.contains(document.activeElement)), true);
  await page.locator('#close-help').press('Escape');
  assert.equal(await page.locator('#help-dialog').isVisible(), false);
  assert.equal(await page.locator('#open-help').evaluate(button => button === document.activeElement), true);
  record('help stays collapsed initially and modal keyboard, Escape and opener focus restoration work');
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.locator('html').evaluate(root => root.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: join(work, 'automatic-mobile.png'), fullPage: true });
  await page.locator('#open-help').click();
  assert.equal(await page.locator('#help-dialog').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), true);
  await page.screenshot({ path: join(work, 'help-mobile.png'), fullPage: true });
  await page.locator('#close-help').click();
  await page.setViewportSize({ width: 1250, height: 1050 });
  record('management and help fit a 375px viewport without horizontal overflow');
  assert.equal(await page.locator('#open-in-browser').isChecked(), true);
  record('browser automatically connects without a password, initialization code or native component');
  await page.locator('#source-name').fill('Shared subscription');
  await page.locator('#source-url').fill('https://catalog.invalid/synthetic');
  await page.locator('#source-add').click();
  await page.locator('#sources').filter({ hasText: 'Shared subscription' }).waitFor();
  record('authenticated browser uses the unchanged business operation dispatcher');
  await page.reload(); await page.locator('#profile').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#auth-reconnect').isVisible(), false);
  record('browser reload restores the HttpOnly cookie session');
  const cookies = await context.cookies(`${info.url}/browser/`);
  assert(cookies.some(cookie => cookie.name.startsWith('mps_browser_') && cookie.httpOnly && cookie.expires === -1));
  await context.close(); context = undefined; await stop(); await start(); await launch();
  page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${info.url}/browser/`); await page.locator('#profile').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#open-in-browser').isChecked(), true);
  record('browser process and service restart automatically reconnect and preserve opening preference');
  parentServer = http.createServer((req, res) => {
    if (req.url === '/outside-parent' || req.url === '/outside-body') {
      res.setHeader('Content-Type', 'text/html');
      res.end(req.url === '/outside-parent' ? '<!doctype html><iframe sandbox="allow-scripts" src="/outside-body"></iframe>' : '<!doctype html><body>Outside page</body>');
      return;
    }
    if (req.url === '/fixture-parent') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!doctype html><title>Protocol fixture</title><iframe sandbox="allow-scripts" src="/" style="width:100%;height:1100px"></iframe><script>
        window.fixtureOpens=[];addEventListener('message',e=>{if(e.source!==document.querySelector('iframe').contentWindow||e.data?.magpie!==1)return;
        const m=e.data;if(m.method==='url.open')fixtureOpens.push(m.params.url);
        e.source.postMessage({magpie:1,id:m.id,result:m.method==='hello'?{service:''}:{ok:true}},'*')})</script>`);
      return;
    }
    const upstream = http.request(info.url + req.url, { method: req.method, headers: { ...req.headers, host: new URL(info.url).host } }, reply => {
      res.writeHead(reply.statusCode, reply.headers); reply.pipe(res);
    }); upstream.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(upstream);
  });
  await new Promise(resolveListen => parentServer.listen(0, '127.0.0.1', resolveListen));
  const outside = await context.newPage();
  await outside.goto(`http://127.0.0.1:${parentServer.address().port}/outside-parent`);
  assert.equal(await outside.frameLocator('iframe').locator('body').evaluate(async (_, url) => {
    try { await fetch(url); return false; } catch { return true; }
  }, `${info.url}/`), true);
  assert.equal(await outside.frameLocator('iframe').locator('body').evaluate(async (_, url) => {
    try { await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ticket:'x'.repeat(43)})}); return false; } catch { return true; }
  }, `${info.url}/browser/api/auth/open`), true);
  await outside.close();
  record('outside opaque-origin pages cannot read navigation credentials or use the browser session endpoint');
  const embedded = await context.newPage();
  await embedded.goto(`http://127.0.0.1:${parentServer.address().port}/fixture-parent`);
  const frame = embedded.frameLocator('iframe');
  await frame.locator('#open-help').click();
  await frame.locator('#help-dialog').waitFor({ state: 'visible' });
  await frame.locator('#close-help').press('Escape');
  assert.equal(await frame.locator('#help-dialog').isVisible(), false);
  record('help dialog also opens and closes inside the opaque embedded page');
  await frame.locator('#profile').waitFor({ state: 'visible' });
  await frame.locator('#sources').filter({ hasText: 'Shared subscription' }).waitFor();
  assert.equal(await frame.locator('#account-management').isVisible(), false);
  record('opaque iframe automatically connects and sees shared data without account permission');
  await frame.locator('#account-auth-confirm').check();
  await frame.locator('#account-auth-connect').click();
  await frame.locator('#account-management').waitFor({ state: 'visible' });
  await frame.locator('#account-target').fill('browser-test@example.invalid');
  await frame.locator('#account-observe').click();
  await frame.locator('#status').filter({ hasText: '账号操作已完成' }).waitFor();
  assert.equal(await frame.locator('#management').isVisible(), true);
  await embedded.screenshot({ path: join(work, 'connected-account-wizard.png'), fullPage: true });
  record('iframe account consent upgrades the same login and permits account observation while configuration remains available');
  await page.locator('#account-auth-refresh').click();
  await page.locator('#account-management').waitFor({ state: 'visible' });
  record('browser refresh acquires the shared account capability while retaining its independent login');
  await page.locator('#account-auth-confirm').check();
  await page.locator('#account-auth-disconnect').click();
  await page.locator('#auth-status').filter({ hasText: '连接已清理' }).waitFor();
  assert.equal(await page.locator('#management').isVisible(), true);
  await frame.locator('#account-auth-refresh').click();
  await frame.locator('#account-management').waitFor({ state: 'hidden' });
  assert.equal(await frame.locator('#management').isVisible(), true);
  record('disconnect removes account capability from both entries and preserves configuration login and shared data');
  await frame.locator('#open-in-browser').uncheck();
  await frame.locator('#auth-status').filter({ hasText: '打开方式已保存' }).waitFor();
  await page.reload(); await page.locator('#profile').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#open-in-browser').isChecked(), false);
  record('opening preference is shared while session credentials remain separate');
  await embedded.reload();
  await frame.locator('#profile').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#profile').isVisible(), true);
  assert.equal(await frame.locator('#auth-password').count(), 0);
  record('iframe document recreation automatically obtains its own session without borrowing browser cookies');
  await frame.locator('#disconnect').click();
  await frame.locator('#auth-reconnect').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#profile').isVisible(), true);
  record('embedded disconnect leaves the independent browser session active');
  await frame.locator('#auth-reconnect').click();
  await frame.locator('#profile').waitFor({ state: 'visible' });
  await page.locator('#auth-logout-all').click();
  await page.locator('#auth-revoke-confirm').check(); await page.locator('#auth-revoke-all').click();
  await page.locator('#auth-reconnect').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(async () => (await fetch('api/auth/session')).status), 401);
  assert.equal(await frame.locator('body').evaluate(async () => globalThis.mpsAuthorization.recover()), false);
  await frame.locator('#auth-reconnect').waitFor({ state: 'visible' });
  record('disconnecting all pages revokes both independent sessions with explicit confirmation');
  await page.reload(); await page.locator('#profile').waitFor({ state: 'visible' });
  await page.locator('#sources').filter({ hasText: 'Shared subscription' }).waitFor();
  record('opening again obtains a fresh session while subscriptions remain unchanged');
  await page.screenshot({ path: join(work, 'connected.png'), fullPage: true });
  assert.deepEqual(errors, []);
  writeFileSync(join(work, 'proof.json'), JSON.stringify({ checks, officialParent: false, systemCredentials: false,
    runtime: 'Bun 1.4.2', browser: await context.browser().version() }, null, 2), { mode: 0o600 });
  console.log(`PROOF ${join(work, 'proof.json')}`);
} finally {
  await context?.close();
  if (parentServer) await new Promise(resolveClose => { parentServer.close(resolveClose); parentServer.closeAllConnections(); });
  await stop();
}
