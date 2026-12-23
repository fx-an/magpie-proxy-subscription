// Capture the product UI with disposable synthetic data, never an installed profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [playwrightModule, browserExecutable] = process.argv.slice(2);
assert(playwrightModule && browserExecutable,
  'Usage: node scripts/capture-screenshots.mjs /path/to/playwright/index.mjs /path/to/chromium');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { chromium } = await import(pathToFileURL(resolve(playwrightModule)).href);
const work = mkdtempSync(join(tmpdir(), 'mps-documentation-'));
const config = join(work, 'config');
mkdirSync(config, { mode: 0o700 });
const output = join(repo, 'docs/images');
const account = 'demo@example.invalid · Team';
const paused = 'paused@example.invalid';
const subscriptionURL = 'https://catalog.invalid/documentation-only';
const pause = ms => new Promise(done => setTimeout(done, ms));
let child, browser, context;
const errors = [];
writeFileSync(join(config, 'synthetic-providers.json'), JSON.stringify({
  providers: [{ id: 'codex', name: 'Codex', chosen: [], streamOnly: true, accountProxies: {},
    account: { agent: 'codex', logins: [
      { user: account, agent: 'codex', on: true, active: true },
      { user: paused, agent: 'codex', on: true, paused: true },
    ] } }], saves: 0,
}), { mode: 0o600 });

try {
  child = spawn(join(repo, '.tools/bun-1.4.2/bun'),
    [join(repo, 'test/fixtures/page-auth-server.mjs'), config, '0'],
    { cwd: repo, env: { ...process.env, BUN_INSTALL_AUTO: 'disable', MPS_AUTH_TEST_ACCOUNTS: '1' },
      stdio: ['ignore', 'ignore', 'pipe'] });
  child.on('error', () => errors.push('Fixture failed to start'));
  child.stderr.on('data', () => errors.push('Fixture reported an error'));
  let info;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (existsSync(join(config, 'server.json'))) {
      info = JSON.parse(readFileSync(join(config, 'server.json'), 'utf8'));
      if ((await fetch(`${info.url}/api/auth/status`)).ok) break;
    }
    assert(child.exitCode === null && errors.length === 0, 'Fixture unavailable');
    await pause(100);
  }
  assert(info, 'Fixture startup timed out');
  browser = await chromium.launch({ executablePath: resolve(browserExecutable), headless: true });
  context = await browser.newContext({ viewport: { width: 1280, height: 860 },
    colorScheme: 'dark', reducedMotion: 'reduce' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== new URL(info.url).origin)
      await route.abort();
    else await route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', () => errors.push('Page reported an error'));
  await page.goto(`${info.url}/browser/#prefer-browser`);
  await page.waitForFunction(() => !document.getElementById('add-proxy').disabled);
  await page.locator('#add-proxy').click();
  await page.locator('#new-source-url').fill(subscriptionURL);
  await page.locator('#new-source-name').fill('演示订阅');
  await page.locator('#save-source').click();
  await page.locator('#source-dialog').waitFor({ state: 'hidden' });
  await page.locator('.node-row').filter({ hasText: 'West Coast 02' }).waitFor();

  await page.locator('#tab-accounts').click();
  await page.locator('#connect-accounts').click();
  await page.locator('#account-auth-confirm').check();
  await page.locator('#account-auth-connect').click();
  await page.locator('#permission-dialog').waitFor({ state: 'hidden' });
  await page.locator('.account-row').filter({ hasText: account }).getByRole('button', { name: '更改' }).click();
  await page.locator('#assign-proxy').selectOption({ label: 'West Coast 02' });
  await page.locator('#assign-import-core').click();
  await page.locator('#download-core').click();
  await page.locator('#core-dialog').waitFor({ state: 'hidden' });
  await page.locator('#save-assignment').click();
  await page.locator('#assignment-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !globalThis.mpsPage.busy);
  assert.equal(JSON.parse(readFileSync(join(config, 'synthetic-providers.json'), 'utf8')).saves, 1);

  // Mark the context visibly without replacing any business data or measured results.
  await page.evaluate(() => {
    const badge = document.createElement('div');
    badge.id = 'documentation-demo-label';
    badge.textContent = '演示数据 · 非真实网络测速';
    badge.style.cssText = 'position:fixed;bottom:12px;right:16px;z-index:2147483647;' +
      'padding:7px 12px;background:#172033;color:#fff;border:1px solid #64748b;' +
      'border-radius:8px;font:12px system-ui;pointer-events:none';
    document.body.append(badge);
  });
  mkdirSync(output, { recursive: true });
  async function capture(name) {
    await page.waitForFunction(() => !globalThis.mpsPage.busy);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const visible = await page.locator('body').innerText();
    const values = await page.locator('input,textarea').evaluateAll(inputs => inputs.map(input => input.value));
    const exposed = `${visible}\n${values.join('\n')}`;
    for (const secret of [subscriptionURL, 'node-private-canary', 'synthetic-obfs-password',
      'synthetic-hysteria-password', 'synthetic-anytls-canary'])
      assert(!exposed.includes(secret), 'Private test data must not be visible');
    assert(!/https?:\/\/[^/\s]+:[^@\s]+@/.test(exposed), 'Authenticated proxy URL must not be visible');
    const privateAccount = JSON.parse(readFileSync(join(config, 'synthetic-account-key.json'), 'utf8'));
    assert(!exposed.includes(privateAccount.adminKey), 'Management credential must not be visible');
    assert.equal(errors.length, 0, 'Capture must have no fixture or page errors');
    await page.screenshot({ path: join(output, name), fullPage: true, animations: 'disabled' });
    console.log(`Captured docs/images/${name}`);
  }

  await page.emulateMedia({ colorScheme: 'light' });
  await capture('accounts-light.png');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.locator('#tab-proxies').click();
  await page.getByRole('button', { name: '测速当前筛选节点', exact: true }).click();
  await page.locator('#dashboard-notice').filter({ hasText: '已测 2 项' }).waitFor();
  await capture('proxies-dark.png');
  await page.locator('.node-row').filter({ hasText: 'Tokyo 01' }).getByRole('button', { name: '分配' }).click();
  await page.locator('#assign-account').selectOption({ label: `${account} · Codex` });
  await capture('assignment-dark.png');
  console.log('Three synthetic screenshots passed visible-data checks.');
} finally {
  await context?.close();
  await browser?.close();
  if (child?.pid && child.exitCode === null) {
    const ended = new Promise(done => child.once('exit', done));
    child.kill('SIGTERM');
    await ended;
  }
  rmSync(work, { recursive: true, force: true });
}
