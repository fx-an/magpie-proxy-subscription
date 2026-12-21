// Explicit installed macOS integration and disposable cross-platform CI mode.
// Defaults to a synthetic identity in fresh configuration.
// --live requires an authorized private key and target,
// uses an owned rejecting listener and preserves uncertain recovery material.
// Appends a DOM driver and audit routes to a temporary plugin copy, preserving
// business handlers and OS credentials.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { cpSync, mkdirSync, readFileSync, writeFileSync, existsSync,
  openSync, closeSync, unlinkSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';
import { readPairingAdminKey } from '../plugin/src/page-pairing.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';

const [binary, mode, liveBaseUrl, liveKeyFile, liveTarget] = process.argv.slice(2);
const live = mode === '--live';
const authorizationMode = ['--authorization', '--ci-authorization'].includes(mode);
const realOpen = authorizationMode && process.platform === 'darwin' && process.env.MPS_NATIVE_OPEN_CLICK === '1';
const ci = ['--ci', '--ci-authorization'].includes(mode) && process.env.CI === 'true';
if (ci) assert.equal(typeof Bun, 'object', 'CI native acceptance requires the pinned Bun runtime');
assert(process.platform === 'darwin' || ci, 'other native platforms require a disposable CI runner');
assert(isAbsolute(binary ?? '') && (live && process.argv.length === 7 &&
  liveBaseUrl && isAbsolute(liveKeyFile ?? '') && liveTarget ||
  process.argv.length === 3 || (ci || authorizationMode && process.platform === 'darwin') && process.argv.length === 4),
  'installed native binary required, with optional --live base URL, authorized private key file and complete target');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
mkdirSync(join(repo, 'runtime'), { recursive: true, mode: 0o700 });
const work = temporaryPrivateDirectory(join(repo, 'runtime'), 'installed-accounts-');
const bunBinary = ci ? process.execPath : join(repo, '.tools/bun-1.4.2/bun');
const home = join(work, 'home'), configBase = join(work, 'config'), config = join(configBase, 'magpie');
for (const path of [home, configBase, config, join(work, 'cache'), join(home, '.codex')])
  mkdirSync(path, { mode: 0o700 });
const freePort = () => new Promise((resolvePort, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(() => resolvePort(port));
  });
});
const [port, gatewayPort] = await Promise.all([freePort(), freePort()]);
const target = live ? liveTarget : 'installed-native-accounts@example.invalid';
const key = live ? readPairingAdminKey(liveKeyFile) : randomBytes(32).toString('base64url');
const keyFile = live ? liveKeyFile : join(work, 'admin.key');
if (!live) writeFileSync(keyFile, key, { mode: 0o600 });
const baseUrl = live ? liveBaseUrl : `http://127.0.0.1:${gatewayPort}`;
const liveAdmin = live ? createMagpieAdmin({ baseUrl, adminKey: key }) : null;
const initialLive = live ? await liveAdmin.observe(target) : null;
// A live run owns a rejecting listener. It never starts a forwarding core.
const sockets = new Set();
let listener, exitPort = 29111;
if (live) {
  listener = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.setTimeout(250, () => socket.destroy());
  });
  await new Promise((resolveListen, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolveListen);
  });
  exitPort = listener.address().port;
}
const token = value => `e30.${Buffer.from(JSON.stringify(value)).toString('base64url')}.synthetic`;
const auth = { auth_mode: 'chatgpt', tokens: {
  id_token: token({ email: target, 'https://api.openai.com/auth': {
    chatgpt_plan_type: 'plus', chatgpt_account_id: 'installed-native-accounts',
  } }),
  access_token: token({ exp: Math.floor(Date.now() / 1000) + 86400, sub: 'installed-native-accounts' }),
  refresh_token: 'synthetic-native-account-refresh', account_id: 'installed-native-accounts',
} };
if (!live) {
  writeFileSync(join(home, '.codex/auth.json'), JSON.stringify(auth), { mode: 0o600 });
  writeFileSync(join(config, 'logins.json'), JSON.stringify([{
    agent: 'codex', user: target, plan: 'plus', on: true, seen: new Date().toISOString(), auth,
  }]), { mode: 0o600 });
  writeFileSync(join(config, 'providers.json'), JSON.stringify({
    providers: [{ id: 'codex', name: '', key: '' }], nativeFetchCarried: true,
  }), { mode: 0o600 });
}
const spec = join(work, 'plugin');
cpSync(join(repo, 'plugin'), spec, { recursive: true });
if (!authorizationMode) {
  const hostPath = join(spec, 'src/page-host.mjs');
  const originalHost = readFileSync(hostPath, 'utf8');
  assert(originalHost.includes('localAccess = true'));
  writeFileSync(hostPath, originalHost.replace('localAccess = true', 'localAccess = false'));
}
const fixture = randomBytes(32).toString('hex');
const driver = readFileSync(join(repo, 'test/native/accounts-driver.js'), 'utf8')
  .replace('__MPS_FIXTURE__', fixture).replace('__MPS_TARGET_JSON__', JSON.stringify(target))
  .replace('__MPS_AUTHORIZATION_MODE__', JSON.stringify(authorizationMode))
  .replace('__MPS_NATIVE_OPEN__', JSON.stringify(realOpen));
writeFileSync(join(spec, 'service/app.js'), readFileSync(join(spec, 'service/app.js'), 'utf8') + '\n' + driver);
writeFileSync(join(spec, 'index.mjs'), `
import http from 'node:http';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { requestPagePairing, readPairingAdminKey } from './src/page-pairing.mjs';
import { createMagpieAdmin } from './src/magpie-admin.mjs';
const admin = createMagpieAdmin({baseUrl:${JSON.stringify(baseUrl)},
  adminKey:readPairingAdminKey(${JSON.stringify(keyFile)})});
const comparable=()=>{
  if(${JSON.stringify(live)})return null;
  const data=JSON.parse(readFileSync(${JSON.stringify(join(config, 'providers.json'))},'utf8'));
  for(const row of data.providers)delete row.edited;
  return data;
};
let original,originalStored;
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function(event,...args) {
  if(event==='request') {
    const [req,res]=args;
    let operationAction=null,operationBody='';
    if(req.url==='/api/operations'&&req.method==='POST'){req.on('data',chunk=>{if(operationBody.length<4096)operationBody+=chunk;});req.on('end',()=>{try{operationAction=JSON.parse(operationBody).action;}catch{}});}
    res.once('finish',()=>appendFileSync(${JSON.stringify(join(work, 'audit.jsonl'))},JSON.stringify({
      path:req.url.split('?')[0],method:req.method,origin:req.headers.origin??null,
      authenticated:Boolean(req.headers.authorization),status:res.statusCode,action:operationAction
    })+'\\n',{mode:0o600}));
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname.startsWith('/__mps/')) {
      if(url.searchParams.get('fixture')!==${JSON.stringify(fixture)}) {
        res.writeHead(403);res.end();return true;
      }
      res.setHeader('Access-Control-Allow-Origin','null');
      res.setHeader('Content-Type','application/json');
      if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Methods':'POST',
        'Access-Control-Allow-Headers':'content-type'});res.end();return true;}
      if(url.pathname==='/__mps/code' && req.method==='GET') {
        (async()=>{
          original=await admin.observe(${JSON.stringify(target)});
          originalStored=comparable();
          const pairing=${authorizationMode ? "{code:'local-page'}" : `await requestPagePairing(${JSON.stringify(join(config, 'magpie-proxy-subscription', `page-service-${port}.json`))}, {scope:'accounts',admin:{baseUrl:${JSON.stringify(baseUrl)},adminKey:readPairingAdminKey(${JSON.stringify(keyFile)})}})`};
          res.end(JSON.stringify(pairing));
        })().catch(async error=>{
          writeFileSync(${JSON.stringify(join(work, 'initialization-error.json'))},
            JSON.stringify({code:error.code??error.message}),{mode:0o600});
          try {
            const response=await fetch(${JSON.stringify(baseUrl + '/v1/magpie/admin/providers')},{
              headers:{Authorization:'Bearer '+readPairingAdminKey(${JSON.stringify(keyFile)})}});
            const raw=await response.json();
            const provider=(Array.isArray(raw)?raw:raw.providers).find(row=>row.id==='codex');
            writeFileSync(${JSON.stringify(join(work, 'provider-shape.json'))},JSON.stringify({
              keys:Object.keys(provider),chosen:provider.chosen,preset:provider.preset,move:provider.move,
              accountKeys:Object.keys(provider.account??{}),wsl:provider.account?.wsl,builtin:provider.account?.builtin,
              logins:provider.account?.logins?.map(row=>({keys:Object.keys(row),agent:row.agent,on:row.on,
                paused:row.paused,lapsed:row.lapsed,token:Boolean(row.token),accessOnly:row.accessOnly}))
            }),{mode:0o600});
          } catch {}
          res.writeHead(503);res.end('{}');
        });return true;
      }
      if(url.pathname==='/__mps/verify' && req.method==='GET') {
        (async()=>{
          const observed=await admin.observe(${JSON.stringify(target)});
          const phase=url.searchParams.get('phase');
          if(phase==='applied') {
            const canaries=JSON.parse(readFileSync(${JSON.stringify(join(config, 'page-profile-test-private.json'))},'utf8'));
            const value={kind:'proxy',value:'http://magpie:'+canaries.exit+'@127.0.0.1:${exitPort}'};
            assert.deepEqual(observed.currentValue,value);
            const expected=admin.previewProxy(original,value);
            assert.equal(expected.expectedScope,observed.currentScope);
          } else {
            assert(['preview','restored'].includes(phase));
            assert.deepEqual(observed.currentValue,original.currentValue);
            assert.equal(observed.currentScope,original.currentScope);
            assert.deepEqual(comparable(),originalStored);
          }
          res.end('{}');
        })().catch(()=>{res.writeHead(409);res.end('{}');});return true;
      }
      if(url.pathname==='/__mps/result' && req.method==='POST') {
        let body='';req.on('data',chunk=>{body+=chunk;if(body.length>4096)req.destroy();});
        req.on('end',()=>{writeFileSync(${JSON.stringify(join(work, 'result.json'))},body,{mode:0o600});res.end('{}');});
        return true;
      }
      if(url.pathname==='/__mps/ready-open' && req.method==='POST') {
        writeFileSync(${JSON.stringify(join(work, 'ready-open.json'))},JSON.stringify({
          url:'http://127.0.0.1:${port}/browser/',ready:true
        }),{mode:0o600});res.end('{}');return true;
      }
      res.writeHead(404);res.end('{}');return true;
    }
  }
  return emit.call(this,event,...args);
};
` + readFileSync(join(repo, 'plugin/index.mjs'), 'utf8'), { mode: 0o600 });
const options = { experimentalPageService: true, profileEnabled: true, accountsEnabled: true, port };
const pluginsPath = join(config, 'plugins.json');
writeFileSync(pluginsPath, JSON.stringify({ plugins: [{ spec, options }] }), { mode: 0o600 });
const beforeOptions = readFileSync(pluginsPath);
writeFileSync(join(config, 'settings.json'), JSON.stringify({
  noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: live, gatewayMode: 'on',
}), { mode: 0o600 });
const env = { ...(ci ? process.env : {}),
  PATH: ci ? `${dirname(bunBinary)}${delimiter}${process.env.PATH}` :
    `${join(repo, '.tools/bun-1.4.2')}:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: homedir(), CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(work, 'cache'),
  XDG_DATA_HOME: join(work, 'data'), XDG_STATE_HOME: join(work, 'state'), TMPDIR: work,
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  MAGPIE_NO_ACCOUNTS: live ? '1' : '0', MAGPIE_NO_KEYCHAIN: '1', MAGPIE_BUN: bunBinary,
  MAGPIE_ADDR: `127.0.0.1:${gatewayPort}`, HTTP_PROXY: 'http://127.0.0.1:9',
  HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost,::1', DO_NOT_TRACK: '1' };
if (ci && process.platform === 'win32') {
  env.USERPROFILE = home;
  env.APPDATA = join(work, 'appdata');
  env.LOCALAPPDATA = join(work, 'localappdata');
  env.TEMP = work;
  env.TMP = work;
}
const sandbox = join(work, 'isolation.sb');
writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))
(allow file-read-metadata (subpath ${JSON.stringify(homedir())}))
(allow file-read* (subpath ${JSON.stringify(repo)}))
(allow file-read* (literal ${JSON.stringify(bunBinary)}))
${ci ? `(allow file-read* (subpath ${JSON.stringify(process.env.MPS_MAGPIE_ASSET_ROOT ?? dirname(binary))}))` : ''}
${live ? `(allow file-read* (literal ${JSON.stringify(keyFile)}))` : ''}
(allow file-read* file-write* (subpath ${JSON.stringify(work)}))
(allow file-read* file-write* (subpath ${JSON.stringify(join(homedir(), 'Library/Keychains'))}))
(allow file-read* (literal ${JSON.stringify(join(homedir(), 'Library/Preferences/com.apple.security.plist'))}))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
`, { mode: 0o600 });
const invocation = (program, args) => process.platform === 'darwin'
  ? ['/usr/bin/sandbox-exec', ['-f', sandbox, program, ...args]] : [program, args];
const run = (program, args, extra = {}) => execFileSync(...invocation(program, args),
  { env, cwd: work, encoding: 'utf8', timeout: ci ? 120000 : 30000, ...extra });
const bun = code => run(bunBinary, ['-e', code]);
const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
let keyId, child, log;
const proof = { mode: authorizationMode ? 'installed-native-passwordless-account-wizard' : live ? 'installed-native-explicit-live-account'
  : 'installed-native-synthetic-account-real-profile-credential', work, passed: false, realOpeningRequested: realOpen };
console.log(`Installed native accounts experiment ${work}`);
try {
  if (!live) {
    run(binary, ['gateway-key', 'add', 'isolated-native-accounts', '--key', '-'], { input: `${key}\n` });
    keyId = JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
      .find(row => row.name === 'isolated-native-accounts').id;
    run(binary, ['gateway-key', 'admin', keyId, 'local']);
  }
  bun(`
    import {createMagpieProfileManager} from ${JSON.stringify(pathToFileURL(join(repo, 'plugin/src/magpie-profile.mjs')).href)};
    import {populateProfileFixture} from ${JSON.stringify(pathToFileURL(join(repo, 'test/fixtures/page-profile.mjs')).href)};
    const store=await createMagpieProfileManager({configDirectory:${JSON.stringify(config)}}).open();
    try{populateProfileFixture(store,${JSON.stringify(config)},{exitPort:${exitPort}});}finally{store.close();}
  `);
  proof.version = run(binary, ['--version']).trim();
  log = openSync(join(work, 'magpie.log'), 'a', 0o600);
  child = spawn(...invocation(binary, ['gui', 'plugin-magpie-proxy-subscription']),
    { env, cwd: work, stdio: ['ignore', log, log] });
  for (let i = 0; i < 1200; i++) {
    if (child.exitCode !== null) throw new Error('installed native app exited before result');
    if (existsSync(join(work, 'result.json'))) break;
    await pause(100);
  }
  assert(existsSync(join(work, 'result.json')), 'installed native account UI did not produce result');
  const result = JSON.parse(readFileSync(join(work, 'result.json'), 'utf8'));
  proof.checks = result.checks;
  if (!result.ok) proof.failedStage = result.stage;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.checks.length, authorizationMode ? realOpen ? 8 : 7 : 5);
  if (authorizationMode) {
    const remaining = JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'));
    assert.deepEqual(remaining.map(row => row.id), [keyId]);
    proof.dedicatedKeyRevoked = true;
  }
  const admin = liveAdmin ?? createMagpieAdmin({ baseUrl, adminKey: key });
  const final = await admin.observe(target);
  assert.deepEqual(final.currentValue, live ? initialLive.currentValue : { kind: 'inherit' });
  if (live) assert.equal(final.currentScope, initialLive.currentScope);
  const audit = readFileSync(join(work, 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const writes = audit.filter(row => row.path === '/api/operations' && row.method === 'POST' && row.action !== 'account.list');
  assert.equal(writes.length, 8);
  assert(writes.every(row => row.authenticated && row.status === 200 && row.origin === 'null'));
  const verifications = audit.filter(row => row.path === '/__mps/verify' && row.method === 'GET');
  assert.equal(verifications.length, 3);
  assert(verifications.every(row => row.status === 200));
  assert.deepEqual(readFileSync(pluginsPath), beforeOptions);
  assert.equal(existsSync(join(work, 'synthetic-keys.json')), false);
  proof.checks = result.checks;
  proof.optionsUnchanged = true;
  proof.authenticatedAccountCommands = writes.length;
  const listings = audit.filter(row=>row.action==='account.list');
  assert(listings.every(row=>row.authenticated&&row.status===200&&row.origin==='null'));
  proof.authenticatedAccountLists = listings.length;
  proof.independentProviderVerifications = verifications.length;
  proof.restored = true;
  proof.completePublicScopeRestored = true;
  if (!live) proof.nonTargetStoredSettingsPreserved = true;
  for (const check of result.checks) console.log(`PASS ${check}`);
  console.log('PASS independent audit confirms eight authenticated native account commands');
  proof.passed = true;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = new Promise(resolveExit => child.once('exit', resolveExit));
    child.kill('SIGINT');
    if (!await Promise.race([ended.then(() => true), pause(5000).then(() => false)])) {
      child.kill('SIGKILL');
      await ended;
    }
  }
  if (log !== undefined) closeSync(log);
  if (keyId) {
    run(binary, ['gateway-key', 'remove', keyId]);
    assert.equal(JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
      .some(row => row.id === keyId), false);
    proof.managementKeyRevoked = true;
  }
  if (!live) {
    if (existsSync(keyFile)) unlinkSync(keyFile);
    assert.equal(existsSync(keyFile), false);
    proof.managementKeyFileDeleted = true;
  }
  const ref = join(config, 'magpie-proxy-subscription/default/key.ref');
  let safeToDelete = !live || proof.restored;
  if (live && !safeToDelete) {
    try {
      const final = await liveAdmin.observe(target);
      safeToDelete = final.currentScope === initialLive.currentScope &&
        JSON.stringify(final.currentValue) === JSON.stringify(initialLive.currentValue);
    } catch { /* Preserve encrypted recovery material when the result is unknown. */ }
    if (!safeToDelete) proof.recoveryRequired = true;
  }
  if (existsSync(ref) && safeToDelete) {
    const name = readFileSync(ref, 'utf8');
    assert.match(name, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    bun(`import assert from 'node:assert/strict';
      const item={service:'magpie-proxy-subscription.profile.v1',name:${JSON.stringify(name)}};
      await Bun.secrets.delete(item);assert.equal(await Bun.secrets.get(item),null);`);
    proof.testCredentialDeleted = true;
  }
  const authorizationRef = join(config, 'magpie-proxy-subscription/authorization/key.ref');
  if (authorizationMode && existsSync(authorizationRef) && proof.dedicatedKeyRevoked) {
    const name = readFileSync(authorizationRef, 'utf8');
    assert.match(name, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    bun(`import assert from 'node:assert/strict';
      const item={service:'magpie-proxy-subscription.authorization.v1',name:${JSON.stringify(name)}};
      await Bun.secrets.delete(item);assert.equal(await Bun.secrets.get(item),null);`);
    proof.authorizationCredentialDeleted = true;
  }
  for (const socket of sockets) socket.destroy();
  if (listener) await new Promise(resolveClose => listener.close(resolveClose));
  writeFileSync(join(work, 'proof.json'), JSON.stringify(proof, null, 2), { mode: 0o600 });
  console.log(`Evidence ${join(work, 'proof.json')}`);
}
