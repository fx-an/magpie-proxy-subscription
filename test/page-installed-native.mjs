// Explicit installed macOS native integration. Uses an isolated product copy
// only to inject synthetic credential storage and append a DOM test driver.
// No installed binary, stock parent, bridge or API response is replaced.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync,
  openSync, closeSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
assert.equal(process.platform, 'darwin');
const binary = process.argv[2];
assert(binary && binary.startsWith('/'), 'installed native binary path required');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const work = realpathSync(mkdtempSync(join(repo, 'runtime/installed-native-')));
const home = join(work, 'home'), configBase = join(work, 'config'), config = join(configBase, 'magpie');
for (const path of [home, configBase, config, join(work, 'cache')]) mkdirSync(path, { mode: 0o700 });
const port = await new Promise(resolvePort => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1', () => { const port = socket.address().port; socket.close(() => resolvePort(port)); });
});
const spec = join(work, 'plugin');
cpSync(join(repo, 'plugin'), spec, { recursive: true });
const fixture = randomBytes(32).toString('hex');
const driver = readFileSync(join(repo, 'test/native/installed-driver.js'), 'utf8').replace('__MPS_FIXTURE__', fixture);
writeFileSync(join(spec, 'service/app.js'), readFileSync(join(spec, 'service/app.js'), 'utf8') + '\n' + driver);
const original = readFileSync(join(spec, 'index.mjs'), 'utf8').replace('createMagpieProfileManager();', `createMagpieProfileManager({ provider: syntheticProvider });`);
assert(original.includes('provider: syntheticProvider'), 'product initializer seam not found');
writeFileSync(join(spec, 'index.mjs'), `
import http from 'node:http';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { systemKeys } from './src/managed.mjs';
import { requestPagePairing } from './src/page-pairing.mjs';
const keyFile = ${JSON.stringify(join(work, 'synthetic-keys.json'))};
const syntheticProvider = systemKeys({
  get({name}) {return existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8'))[name] ?? null : null;},
  set({name,value}) {const all=existsSync(keyFile)?JSON.parse(readFileSync(keyFile,'utf8')):{};
    if(Object.hasOwn(all,name))throw new Error('TEST_KEY_EXISTS');all[name]=value;
    writeFileSync(keyFile,JSON.stringify(all),{mode:0o600});}
});
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function(event, ...args) {
  if(event==='request') {
    const [req,res]=args;
    res.once('finish',()=>appendFileSync(${JSON.stringify(join(work, 'audit.jsonl'))},JSON.stringify({
      path:req.url.split('?')[0],method:req.method,origin:req.headers.origin??null,
      authenticated:Boolean(req.headers.authorization),status:res.statusCode
    })+'\\n',{mode:0o600}));
    const url=new URL(req.url, 'http://127.0.0.1');
    if(url.pathname.startsWith('/__mps/')) {
      if(url.searchParams.get('fixture')!==${JSON.stringify(fixture)}) {res.writeHead(403);res.end();return true;}
      res.setHeader('Access-Control-Allow-Origin','null');
      res.setHeader('Content-Type','application/json');
      if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Methods':'POST',
        'Access-Control-Allow-Headers':'content-type'});res.end();return true;}
      if(url.pathname==='/__mps/archive' && req.method==='GET') {
        res.setHeader('Content-Type','application/octet-stream');
        res.end(readFileSync(${JSON.stringify(join(repo, 'runtime/platform-cores/darwin-arm64/mihomo-darwin-arm64-v1.19.35.gz'))}));return true;
      }
      if(url.pathname==='/__mps/code' && req.method==='GET') {
        requestPagePairing(${JSON.stringify(join(config, 'magpie-proxy-subscription', `page-service-${port}.json`))},{scope:'operate'})
          .then(code=>res.end(JSON.stringify(code))).catch(()=>{res.writeHead(503);res.end('{}');});return true;
      }
      if(url.pathname==='/__mps/result' && req.method==='POST') {
        let body='';req.on('data',chunk=>{body+=chunk;if(body.length>4096)req.destroy();});
        req.on('end',()=>{writeFileSync(${JSON.stringify(join(work, 'result.json'))},body,{mode:0o600});res.end('{}');});return true;
      }
      res.writeHead(404);res.end('{}');return true;
    }
  }
  return emit.call(this,event,...args);
};
` + original, { mode: 0o600 });
const pluginOptions = { experimentalPageService: true, profileEnabled: true, runtimeEnabled: true, port };
const pluginsPath = join(config, 'plugins.json');
writeFileSync(pluginsPath, JSON.stringify({ plugins: [{ spec, options: pluginOptions }] }), { mode: 0o600 });
const before = readFileSync(pluginsPath);
writeFileSync(join(config, 'settings.json'), JSON.stringify({ noAutoUpdate: true, noAutoDownload: true,
  noAccountDiscovery: true, gatewayMode: 'off', proxy: 'http://127.0.0.1:9', pluginProxy: 'http://127.0.0.1:9' }), { mode: 0o600 });
const env = { PATH: `${join(repo, '.tools/bun-1.4.2')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home,
  CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(work, 'cache'),
  XDG_DATA_HOME: join(work, 'data'), XDG_STATE_HOME: join(work, 'state'), TMPDIR: work,
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1', MAGPIE_BUN: join(repo, '.tools/bun-1.4.2/bun'),
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost,::1', DO_NOT_TRACK: '1' };
const sandbox = join(work, 'isolation.sb');
writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))
(allow file-read-metadata (subpath ${JSON.stringify(homedir())}))
(allow file-read* (subpath ${JSON.stringify(repo)}))
(allow file-read* file-write* (subpath ${JSON.stringify(work)}))
`, { mode: 0o600 });
const version = execFileSync(binary, ['--version'], { env, encoding: 'utf8' }).trim();
const log = openSync(join(work, 'magpie.log'), 'a', 0o600);
const child = spawn('/usr/bin/sandbox-exec', ['-f', sandbox, binary, 'gui', 'plugin-magpie-proxy-subscription'], {
  env, cwd: work, stdio: ['ignore', log, log],
});
const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
console.log(`Installed native experiment ${work}`);
try {
  for (let i = 0; i < 1200; i++) {
    if (child.exitCode !== null) throw new Error('installed native app exited before result');
    if (existsSync(join(work, 'result.json'))) break;
    await pause(100);
  }
  assert(existsSync(join(work, 'result.json')), 'installed native UI did not produce result');
  const result = JSON.parse(readFileSync(join(work, 'result.json'), 'utf8'));
  assert.equal(result.ok, true);
  assert.equal(result.checks.length, 5);
  assert.deepEqual(readFileSync(pluginsPath), before);
  const audit = readFileSync(join(work, 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const writes = audit.filter(row => row.path === '/api/operations' && row.method === 'POST');
  assert.equal(writes.length, 10);
  assert(writes.every(row => row.authenticated && row.status === 200 && row.origin === 'null'));
  const proof = { version, mode: 'installed-native-synthetic-provider', checks: result.checks,
    optionsUnchanged: true, realAuthenticatedWrites: writes.length, work };
  writeFileSync(join(work, 'proof.json'), JSON.stringify(proof, null, 2), { mode: 0o600 });
  for (const check of result.checks) console.log(`PASS ${check}`);
  console.log('PASS independent HTTP audit witnessed ten authenticated native writes with Origin null');
  console.log(`Evidence ${join(work, 'proof.json')}`);
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const ended = new Promise(resolveExit => child.once('exit', resolveExit));
    child.kill('SIGINT');
    if (!await Promise.race([ended.then(() => true), pause(5000).then(() => false)])) {
      child.kill('SIGKILL'); await ended;
    }
  }
  closeSync(log);
}
