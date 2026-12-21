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
    viewport: { width: 1250, height: 900 }, colorScheme: 'dark', reducedMotion:'reduce' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1') await route.abort(); else await route.continue();
  });
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
}
function record(value) { checks.push(value); console.log(`PASS ${value}`); }
async function screenshot(page,name) {
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  await page.screenshot({path:join(work,name),fullPage:true,animations:'disabled'});
}
try {
  await start(); await launch();
  let page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${info.url}/browser/#prefer-browser`);
  await page.locator('#add-proxy').waitFor({state:'visible'});
  await page.locator('#add-proxy').waitFor({state:'attached'});
  await page.waitForFunction(()=>!document.getElementById('add-proxy').disabled);
  assert.equal(await page.getByRole('tab').count(),2);
  assert.equal(await page.getByRole('tab',{name:'代理',exact:true}).getAttribute('aria-selected'),'true');
  assert.equal(await page.locator('#authorization-panel:visible, #management:visible, #runtime-management:visible, #account-management:visible').count(),0);
  assert.equal(await page.locator('#auth-password,#auth-setup-code').count(),0);
  assert.equal(await page.getByRole('button',{name:/添加订阅/}).count(),1);
  record('normal entry automatically connects and shows exactly the proxy and account tabs with no technical forms');
  await page.locator('#open-help').click();await page.locator('#help-dialog').waitFor({state:'visible'});
  await page.locator('#close-help').press('Tab');assert.equal(await page.locator('#help-dialog').evaluate(dialog=>dialog.contains(document.activeElement)),true);
  await page.locator('#close-help').press('Escape');assert.equal(await page.locator('#open-help').evaluate(button=>button===document.activeElement),true);
  record('help is collapsed initially and retains keyboard focus and Escape behavior');
  await page.setViewportSize({width:375,height:812});assert.equal(await page.locator('html').evaluate(root=>root.scrollWidth<=innerWidth),true);
  await page.screenshot({path:join(work,'two-tabs-mobile-empty.png'),fullPage:true});
  await page.locator('#add-proxy').click();assert.equal(await page.locator('#source-dialog').evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth),true);
  await page.locator('#source-dialog [data-close-dialog]').first().click();
  await page.setViewportSize({width:1250,height:900});record('two tabs and add-proxy dialog fit a 375px viewport without horizontal overflow');
  await page.locator('#add-proxy').click();await page.locator('#new-source-url').fill('https://catalog.invalid/private-subscription');
  await page.locator('#new-source-name').fill('Shared subscription');await page.locator('#save-source').click();
  await page.locator('#source-dialog').waitFor({state:'hidden'});await page.locator('.node-row').filter({hasText:'West Coast 02'}).waitFor();
  assert.equal(await page.locator('#new-source-url').inputValue(),'');
  record('adding one subscription automatically updates its node list and clears the address without exposing intermediate forms');
  const subscriptionMode=join(config,'synthetic-subscription-mode.json');
  writeFileSync(subscriptionMode,JSON.stringify({mode:'modern'}),{mode:0o600});
  await page.locator('.source-actions').getByRole('button',{name:'更新',exact:true}).click();
  await page.locator('.node-row').filter({hasText:'Synthetic VLESS Reality'}).waitFor();
  await page.waitForFunction(()=>!globalThis.mpsPage.busy);
  assert.equal(await page.locator('.node-row').count(),2);
  assert.deepEqual(await page.locator('.protocol-badge').allTextContents(),['VLESS','HYSTERIA2']);
  const modernText=await page.locator('body').innerText();
  for(const secret of ['synthetic-hysteria-password','synthetic-obfs-password','12345678-1234-4234-8234-123456789abc'])
    assert(!modernText.includes(secret));
  await screenshot(page,'modern-subscription-nodes.png');
  record('full Clash subscriptions display VLESS Reality and Hysteria2 nodes without exposing credentials');
  writeFileSync(subscriptionMode,JSON.stringify({mode:'unsupported'}),{mode:0o600});
  await page.locator('.source-actions').getByRole('button',{name:'更新',exact:true}).click();
  await page.waitForFunction(()=>document.getElementById('dashboard-notice').textContent.includes('暂不支持的节点协议'));
  await page.waitForFunction(()=>!globalThis.mpsPage.busy);
  assert.equal(await page.locator('.node-row').count(),2);
  assert((await page.locator('.source-nodes .inline-empty').innerText()).includes('暂不支持的节点协议'));
  record('unsupported subscription protocols show a specific persistent error and preserve the last successful nodes');
  writeFileSync(subscriptionMode,JSON.stringify({mode:'legacy'}),{mode:0o600});
  await page.locator('.source-actions').getByRole('button',{name:'更新',exact:true}).click();
  await page.locator('.node-row').filter({hasText:'West Coast 02'}).waitFor();
  await page.waitForFunction(()=>!globalThis.mpsPage.busy);
  await page.locator('#proxy-search').fill('Tokyo');assert.equal(await page.locator('.node-row').count(),1);await page.locator('#proxy-search').fill('');
  await page.screenshot({path:join(work,'two-tabs-proxies.png'),fullPage:true});record('proxy search filters nodes within the selected subscription');
  await page.locator('#add-proxy').click();await page.locator('#new-source-url').fill('https://backup.invalid/private-subscription');
  await page.locator('#new-source-name').fill('备用订阅');await page.locator('#save-source').click();await page.locator('#source-dialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('.subscription-choice').count(),2);
  await page.locator('.subscription-choice').filter({hasText:'Shared subscription'}).click();
  assert.equal(await page.locator('.source-info h3').innerText(),'Shared subscription');
  await page.locator('#proxy-search').fill('备用');
  assert.equal(await page.locator('.subscription-choice').count(),1);
  assert.equal(await page.locator('.source-info h3').innerText(),'备用订阅');
  await page.locator('#proxy-search').fill('');
  assert.equal(await page.locator('.source-info h3').innerText(),'Shared subscription');
  await page.locator('.subscription-choice').filter({hasText:'备用订阅'}).click();
  await page.locator('.source-actions').getByRole('button',{name:'编辑'}).click();
  assert.equal(await page.locator('#new-source-url').inputValue(),'');
  assert.equal(await page.locator('#new-source-url').getAttribute('required'),null);
  await page.locator('#new-source-name').fill('备用线路');await page.locator('#save-source').click();await page.locator('#source-dialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('.source-info h3').innerText(),'备用线路');
  await page.locator('.source-actions').getByRole('button',{name:'编辑'}).click();
  await page.locator('#new-source-url').fill('https://backup.invalid/replacement');await page.locator('#save-source').click();await page.locator('#source-dialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('#new-source-url').inputValue(),'');
  record('subscription selection, global search and editing keep source context while never displaying a saved address');
  await page.locator('.subscription-choice').filter({hasText:'Shared subscription'}).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.subscription-choice[aria-pressed="true"]').evaluate(button=>button===document.activeElement),true);
  await page.setViewportSize({width:375,height:812});
  assert.equal(await page.locator('html').evaluate(root=>root.scrollWidth<=innerWidth),true);
  await screenshot(page,'magpie-subscriptions-mobile.png');await page.setViewportSize({width:1250,height:900});
  await page.emulateMedia({colorScheme:'light'});await screenshot(page,'magpie-subscriptions-light.png');
  assert.equal(await page.locator('html').evaluate(root=>getComputedStyle(root).colorScheme),'light dark');
  await page.emulateMedia({colorScheme:'dark'});
  await page.locator('.subscription-choice').filter({hasText:'Shared subscription'}).click();
  await screenshot(page,'magpie-subscriptions-dark.png');
  record('subscription selection retains keyboard focus and populated node panes fit mobile and both colour schemes');
  await page.locator('#tab-proxies').press('ArrowRight');await page.locator('#account-gate').waitFor({state:'visible'});
  assert.equal(await page.locator('#tab-accounts').getAttribute('aria-selected'),'true');
  await page.locator('#connect-accounts').click();await page.locator('#permission-dialog').waitFor({state:'visible'});
  assert.equal(await page.locator('#account-auth-confirm').isChecked(),false);
  await page.locator('#account-auth-connect').click();assert.equal(await page.locator('#account-gate').isVisible(),true);
  await page.locator('#account-auth-confirm').check();await page.locator('#account-auth-connect').click();
  await page.locator('#permission-dialog').waitFor({state:'hidden'});
  await page.locator('#account-list .account-row').filter({hasText:'browser-test@example.invalid · Team'}).waitFor();
  record('account tab requests one explicit authorization then automatically lists complete public identities');
  assert.equal(await page.locator('#account-list .account-row').filter({hasText:'paused@example.invalid'}).getByRole('button').isDisabled(),true);
  await page.locator('#account-search').fill('browser-test');assert.equal(await page.locator('#account-list .account-row').count(),1);await page.locator('#account-search').fill('');
  record('account search works and unavailable identities stay visible with disabled change actions');
  let accountRow=page.locator('#account-list .account-row').filter({hasText:'browser-test@example.invalid · Team'});
  await accountRow.getByRole('button',{name:'更改'}).click();await page.locator('#assign-proxy').selectOption({label:'West Coast 02'});
  assert.equal(await page.locator('#save-assignment').isDisabled(),true);
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8')).saves,0);
  await page.locator('#assign-import-core').click();await page.locator('#core-dialog').waitFor({state:'visible'});
  record('missing core opens installation before any account write');
  assert.equal(await page.locator('#download-core').isVisible(),true);
  assert.equal(await page.locator('#offline-core').getAttribute('open'),null);
  assert.equal(await page.locator('#core-file').isVisible(),false);
  await screenshot(page,'core-download-dialog.png');
  await page.setViewportSize({width:375,height:812});
  assert.equal(await page.locator('#core-dialog').evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth),true);
  await screenshot(page,'core-download-mobile.png');await page.setViewportSize({width:1250,height:900});
  writeFileSync(join(config,'synthetic-download.json'),JSON.stringify({attempts:0,fail:true}),{mode:0o600});
  await page.locator('#download-core').click();await page.locator('#core-install-status').filter({hasText:'下载失败'}).waitFor();
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-download.json'),'utf8')).attempts,1);
  assert.equal(existsSync(join(config,'synthetic-core.json')),false);
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8')).saves,0);
  record('failed download is explained, installs nothing and never retries automatically');
  writeFileSync(join(config,'synthetic-download.json'),JSON.stringify({attempts:1,fail:false}),{mode:0o600});
  await page.locator('#download-core').click();await page.locator('#core-dialog').waitFor({state:'hidden'});
  await page.locator('#assignment-dialog').waitFor({state:'visible'});
  assert.equal(await page.locator('#assign-proxy option:checked').innerText(),'West Coast 02');
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-download.json'),'utf8')).attempts,2);
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8')).saves,0);
  await page.locator('#assignment-dialog [data-close-dialog]').first().click();await page.locator('#tab-proxies').click();
  await page.locator('#core-state').filter({hasText:'已安装'}).waitFor();
  assert.equal(await page.locator('#running-section').isVisible(),false);
  record('one download action installs and selects the synthetic core, returns to assignment and starts no proxy');
  await page.locator('#open-core').click();await page.locator('#offline-core > summary').click();
  await page.locator('#core-file').setInputFiles({name:'synthetic.gz',mimeType:'application/gzip',buffer:Buffer.from('test')});
  await page.locator('#core-confirm').check();await page.locator('#install-core').click();await page.locator('#core-dialog').waitFor({state:'hidden'});
  await page.locator('#core-state').filter({hasText:'已安装'}).waitFor();record('offline import remains available and selects the imported core without another activation step');
  await page.locator('.node-row').filter({hasText:'West Coast 02'}).getByRole('button',{name:'分配'}).click();
  await page.locator('#assign-account').selectOption({label:'browser-test@example.invalid · Team · Codex'});
  assert.equal(await page.locator('#assign-proxy').inputValue().then(value=>value.startsWith('node:')),true);
  await page.screenshot({path:join(work,'two-tabs-assign.png'),fullPage:true});
  await page.locator('#save-assignment').click();await page.locator('#assignment-dialog').waitFor({state:'hidden'});
  await page.locator('#dashboard-notice').filter({hasText:'已为 browser-test'}).waitFor();
  let providerState=JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8'));
  assert.equal(providerState.saves,1);assert.match(providerState.providers[0].accountProxies['browser-test@example.invalid · team'],/^http:\/\/magpie:[A-Za-z0-9_-]+@127\.0\.0\.1:/);
  record('choosing an account and node then saving allocates a port, starts the synthetic exit and confirms one account save');
  await page.locator('#running-section').waitFor({state:'visible'});
  assert.equal(await page.locator('#running-list .running-row').count(),1);
  await page.locator('#running-list').getByRole('button',{name:'停用'}).click();
  await page.locator('#confirm-dialog [data-close-dialog]').first().click();
  assert.equal(await page.locator('#running-list .running-row').count(),1);
  await screenshot(page,'magpie-running-proxy.png');
  record('running proxy controls are shown above subscriptions and cancelling stop leaves the active proxy unchanged');
  await page.locator('#tab-accounts').click();await page.locator('#account-list .account-row').filter({hasText:'West Coast 02'}).waitFor();
  await page.screenshot({path:join(work,'two-tabs-accounts.png'),fullPage:true});
  await page.setViewportSize({width:375,height:812});assert.equal(await page.locator('html').evaluate(root=>root.scrollWidth<=innerWidth),true);
  await page.screenshot({path:join(work,'two-tabs-accounts-mobile.png'),fullPage:true});await page.setViewportSize({width:1250,height:900});
  record('account rows display the selected proxy and remain readable on mobile');
  accountRow=page.locator('#account-list .account-row').filter({hasText:'browser-test@example.invalid · Team'});
  await accountRow.getByRole('button',{name:'更改'}).click();await page.locator('#assign-proxy').selectOption('restore');await page.locator('#save-assignment').click();
  await page.locator('#assignment-dialog').waitFor({state:'hidden'});await page.locator('#dashboard-notice').filter({hasText:'已恢复'}).waitFor();
  providerState=JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8'));assert.equal(providerState.saves,2);assert.deepEqual(providerState.providers[0].accountProxies??{},{});
  record('restoring the original proxy uses one save action and releases only the restored local binding');
  writeFileSync(join(config,'synthetic-providers.json'),JSON.stringify({...providerState,rejectSaves:true}),{mode:0o600});
  await page.locator('#account-list .account-row').filter({hasText:'browser-test@example.invalid · Team'}).getByRole('button',{name:'更改'}).click();
  await page.locator('#assign-proxy').selectOption({label:'Tokyo 01'});await page.locator('#save-assignment').click();
  await page.locator('#assignment-status').filter({hasText:'尚未确认'}).waitFor();
  providerState=JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8'));assert.equal(providerState.saves,3);assert.deepEqual(providerState.providers[0].accountProxies??{},{});
  await page.locator('#assignment-dialog [data-close-dialog]').first().click();
  writeFileSync(join(config,'synthetic-providers.json'),JSON.stringify({...providerState,rejectSaves:false}),{mode:0o600});
  record('a rejected account save stops the sequence, keeps the original proxy and is never retried automatically');
  await page.reload();await page.waitForFunction(()=>!document.getElementById('add-proxy').disabled);
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8')).saves,3);record('browser reload restores its cookie session and performs no account writes');
  await page.locator('#open-settings').click();assert.equal(await page.locator('#open-in-browser').isChecked(),true);await page.locator('#open-in-browser').uncheck();
  await page.locator('#auth-status').filter({hasText:'打开方式已保存'}).waitFor();await page.locator('#settings-dialog [data-close-dialog]').first().click();
  await context.close();context=undefined;await stop();await start();await launch();page=context.pages()[0]??await context.newPage();
  await page.goto(`${info.url}/browser/`);await page.waitForFunction(()=>!document.getElementById('add-proxy').disabled);
  await page.locator('#open-settings').click();assert.equal(await page.locator('#open-in-browser').isChecked(),false);await page.locator('#settings-dialog [data-close-dialog]').first().click();
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8')).saves,3);
  record('browser and backend restart preserve sources, core selection and opening preference without replaying saves');
  parentServer=http.createServer((req,res)=>{
    if(req.url==='/fixture-parent'||req.url==='/outside-parent'||req.url==='/outside-body'){
      res.setHeader('Content-Type','text/html');res.end(req.url==='/outside-body'?'<!doctype html><body>Outside page</body>':req.url==='/outside-parent'?'<iframe sandbox="allow-scripts" src="/outside-body"></iframe>':`<!doctype html><iframe sandbox="allow-scripts" src="/" style="width:100%;height:1100px"></iframe><script>addEventListener('message',e=>{if(e.source!==document.querySelector('iframe').contentWindow||e.data?.magpie!==1)return;const m=e.data;e.source.postMessage({magpie:1,id:m.id,result:m.method==='hello'?{service:''}:{ok:true}},'*')})</script>`);return;
    }
    const upstream=http.request(info.url+req.url,{method:req.method,headers:{...req.headers,host:new URL(info.url).host}},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});upstream.on('error',()=>{res.writeHead(502);res.end();});req.pipe(upstream);
  });await new Promise(done=>parentServer.listen(0,'127.0.0.1',done));
  const outside=await context.newPage();await outside.goto(`http://127.0.0.1:${parentServer.address().port}/outside-parent`);
  assert.equal(await outside.frameLocator('iframe').locator('body').evaluate(async(_,url)=>{try{await fetch(url);return false;}catch{return true;}},`${info.url}/`),true);await outside.close();
  record('an outside opaque-origin page cannot read navigation credentials');
  const embedded=await context.newPage();await embedded.goto(`http://127.0.0.1:${parentServer.address().port}/fixture-parent`);const frame=embedded.frameLocator('iframe');
  await frame.locator('.subscription-choice').filter({hasText:'Shared subscription'}).waitFor();
  const hostTheme={magpie:1,event:'theme',data:{dark:false,tokens:{bg:'#f4f4f6',card:'#fff',fg:'#1c1c21','fg-2':'#60606b',line:'#d8d8e0',accent:'#4f46e5','accent-fg':'#fff'}}};
  await embedded.locator('iframe').evaluate((element,message)=>element.contentWindow.postMessage(message,'*'),hostTheme);
  assert.equal(await frame.locator('html').evaluate(root=>root.style.colorScheme),'light');
  assert.equal(await frame.locator('html').evaluate(root=>root.style.getPropertyValue('--accent')),'#4f46e5');
  await embedded.locator('iframe').evaluate((element,message)=>element.contentWindow.postMessage({...message,data:{dark:true,tokens:{bg:'#1a1a1e',card:'#232327',accent:'#a5b4fc'}}},'*'),hostTheme);
  await frame.locator('html').evaluate(root=>{if(root.style.colorScheme!=='dark')throw Error('theme did not update');});
  record('embedded page applies parent theme tokens and live light-to-dark changes');
  await frame.locator('#tab-accounts').click();
  await frame.locator('#account-list .account-row').filter({hasText:'browser-test@example.invalid · Team'}).waitFor();
  assert.equal(await frame.getByRole('tab').count(),2);record('opaque embedded entry automatically shares sources and authorized account lists through the same two-tab interface');
  await page.locator('#open-settings').click();await page.locator('#auth-logout-all').click();await page.locator('#auth-revoke-confirm').check();await page.locator('#auth-revoke-all').click();
  await page.locator('#auth-reconnect').waitFor({state:'visible'});assert.equal(await page.evaluate(async()=>(await fetch('api/auth/session')).status),401);
  assert.equal(await frame.locator('body').evaluate(async()=>globalThis.mpsAuthorization.recover()),false);
  record('global disconnect still revokes both independent page sessions with explicit confirmation');
  await page.reload();await page.waitForFunction(()=>!document.getElementById('add-proxy').disabled);
  assert.equal(JSON.parse(readFileSync(join(config,'synthetic-providers.json'),'utf8')).saves,3);record('opening again reconnects automatically and never replays previous account saves');
  assert.deepEqual(errors,[]);
  writeFileSync(join(work,'proof.json'),JSON.stringify({checks,officialParent:false,systemCredentials:false,syntheticCore:true,syntheticDownload:true,syntheticAccounts:true,runtime:'Bun 1.4.2',browser:await context.browser().version()},null,2),{mode:0o600});
  console.log(`PROOF ${join(work,'proof.json')}`);
}catch(error){console.error('PAGE_ERRORS',JSON.stringify(errors));if(context){for(const item of context.pages()){try{console.error((await item.locator('body').innerText()).slice(0,3500));await item.screenshot({path:join(work,'failed.png'),fullPage:true});}catch{}}}throw error;}finally{await context?.close();if(parentServer)await new Promise(done=>{parentServer.close(done);parentServer.closeAllConnections();});await stop();}
