// Fixed local CLI operations for a plugin-owned management key. Browser input
// never selects an executable, configuration directory, key ID or API address.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import http from 'node:http';

const fail = code => { throw new Error(code); };
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export function parseGatewayKeyListing(text) {
  const lines = text.trim().split(/\r?\n/), header = lines.findIndex(line => /^ID\s+NAME\s+STATE\s+GATEWAY KEY\s+/.test(line));
  if (header < 0 || lines.length > 10002) fail('ACCOUNT_CLI_UNAVAILABLE');
  return lines.slice(header + 1).filter(line => line.trim()).map(line => {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5 || !identifier(parts[0])) fail('ACCOUNT_CLI_UNAVAILABLE');
    return { id: parts[0], name: parts[1], line };
  });
}
function ownKey(rows, intent) {
  if (!intent || !/^mps-subscription-[a-f0-9]{32}$/.test(intent.name) ||
      !/^[A-Za-z0-9_-]{43}$/.test(intent.adminKey) || !Array.isArray(intent.before)) fail('ACCOUNT_KEY_OWNERSHIP_UNKNOWN');
  const matches = rows.filter(row => row.name === intent.name);
  if (matches.length > 1) fail('ACCOUNT_KEY_OWNERSHIP_UNKNOWN');
  const row = matches[0];
  if (!row) {
    if (intent.id ? rows.some(value => value.id === intent.id) : rows.some(value => !intent.before.includes(value.id))) fail('ACCOUNT_KEY_OWNERSHIP_UNKNOWN');
    return null;
  }
  if (intent.before.includes(row.id) || intent.id && intent.id !== row.id || !row.line.includes(`…${intent.adminKey.slice(-4)}`)) fail('ACCOUNT_KEY_OWNERSHIP_UNKNOWN');
  return row;
}
export function createLocalAccountConnection({ configDirectory, binary = process.env.MAGPIE_EXE,
  address = process.env.MAGPIE_ADDR, env = process.env, run: injectedRun, probe: injectedProbe } = {}) {
  let baseUrl;
  try {
    const parsed = new URL(`http://${address}`);
    if (!['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname) || !parsed.port || parsed.username || parsed.password ||
        parsed.search || parsed.hash || parsed.pathname !== '/') fail('ACCOUNT_CLI_UNAVAILABLE');
    baseUrl = parsed.origin;
  } catch { baseUrl = undefined; }
  const environment = { ...env };
  async function run(args, input) {
    if (injectedRun) return injectedRun(args, input);
    if (!isAbsolute(binary ?? '') || !isAbsolute(configDirectory ?? '') || !baseUrl) fail('ACCOUNT_CLI_UNAVAILABLE');
    const actual = realpathSync(binary), stat = lstatSync(actual);
    if (!stat.isFile() || process.platform !== 'win32' &&
        (![0, process.getuid()].includes(stat.uid) || stat.mode & 0o022 || !(stat.mode & 0o111))) fail('ACCOUNT_CLI_UNAVAILABLE');
    return new Promise((resolve, reject) => {
      let output = '', error = false, size = 0;
      const child = spawn(actual, args, { cwd: configDirectory, env: environment, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => { error = true; child.kill('SIGKILL'); }, 30000);
      const take = (data, keep) => {
        size += data.length;
        if (size > 1024 * 1024) { error = true; child.kill('SIGKILL'); }
        else if (keep) output += data.toString('utf8');
      };
      child.stdout.on('data', data => take(data, true)); child.stderr.on('data', data => take(data, false));
      child.stdin.on('error', () => {});
      child.on('error', () => { clearTimeout(timer); reject(new Error('ACCOUNT_CLI_UNAVAILABLE')); });
      child.on('close', code => { clearTimeout(timer); code === 0 && !error ? resolve(output) : reject(new Error('ACCOUNT_CLI_UNAVAILABLE')); });
      child.stdin.end(input ?? '');
    });
  }
  async function checkContext() {
    if (!baseUrl) fail('ACCOUNT_CLI_UNAVAILABLE');
    const text = await run(['data', 'where']);
    const paths = text.split(/\r?\n/).filter(line => line.startsWith('files:')).map(line => line.slice(6).trim());
    if (paths.length !== 1 || realpathSync(paths[0]) !== realpathSync(configDirectory)) fail('ACCOUNT_CONFIGURATION_MISMATCH');
  }
  const list = async () => parseGatewayKeyListing(await run(['gateway-key', 'list']));
  async function probe(intent) {
    if (injectedProbe) return injectedProbe(intent);
    return new Promise((resolve, reject) => {
      const url = new URL(intent.baseUrl);
      let size = 0;
      let timer;
      const req = http.request({ hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port,
        path: '/v1/magpie/admin/gateway-keys', method: 'GET', headers: { Authorization: `Bearer ${intent.adminKey}`, Accept: 'application/json' } }, res => {
        const chunks = [];
        res.on('data', data => { size += data.length; if (size > 8 * 1024 * 1024) req.destroy(new Error('ADMIN_UNAVAILABLE')); else chunks.push(data); });
        res.on('error', () => reject(new Error('ADMIN_UNAVAILABLE')));
        res.on('end', () => {
          if (res.statusCode === 401 || res.statusCode === 403) { reject(new Error('ADMIN_UNAUTHORIZED')); return; }
          try {
            if (res.statusCode !== 200) throw new Error();
            const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const own = value.keys?.filter(row => row.id === intent.id && row.name === intent.name);
            if (own?.length !== 1 || own[0].admin !== 'local' || own[0].off || own[0].readOnly ||
                own[0].models?.length !== 1 || own[0].models[0] !== '-' || own[0].mcp?.length !== 1 || own[0].mcp[0] !== '-') throw new Error();
            resolve(true);
          } catch { reject(new Error('ADMIN_UNAUTHORIZED')); }
        });
      });
      timer = setTimeout(() => req.destroy(new Error('ADMIN_UNAVAILABLE')), 15000);
      req.once('close', () => clearTimeout(timer));
      req.on('error', () => reject(new Error('ADMIN_UNAVAILABLE'))); req.end();
    });
  }
  return Object.freeze({
    async readDefaultProxy() {
      await checkContext();
      try {
        const value = JSON.parse(await run(['settings', 'get', 'proxy', '--json']));
        if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error();
        return value;
      } catch { fail('DEFAULT_PROXY_UNAVAILABLE'); }
    },
    async writeDefaultProxy(value) {
      await checkContext();
      if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u001f\u007f]/.test(value))
        fail('DEFAULT_PROXY_UNAVAILABLE');
      // The CLI has no stdin form for settings. Keep its value/output entirely
      // inside this trusted adapter and never include child output in errors.
      try { await run(['settings', 'set', 'proxy', value]); }
      catch { fail('DEFAULT_PROXY_UNAVAILABLE'); }
    },
    async prepare() {
      await checkContext();
      const rows = await list();
      return { name: `mps-subscription-${randomBytes(16).toString('hex')}`, adminKey: randomBytes(32).toString('base64url'),
        baseUrl, before: rows.map(row => row.id), id: null, phase: 'prepared' };
    },
    async connect(intent, save, guard = () => {}) {
      await checkContext(); await guard();
      if ((await list()).some(row => row.name === intent.name)) fail('ACCOUNT_KEY_OWNERSHIP_UNKNOWN');
      await guard();
      // save() was called by the manager before reaching any CLI write.
      await run(['gateway-key', 'add', intent.name, '--key', '-'], `${intent.adminKey}\n`);
      const row = ownKey(await list(), intent); if (!row) fail('ACCOUNT_CONNECTION_UNKNOWN');
      intent = { ...intent, id: row.id, phase: 'created' }; await save(intent);
      for (const args of [['models', row.id, 'none'], ['mcp', row.id, 'none'], ['admin', row.id, 'local']]) {
        await guard(); await checkContext();
        if (!ownKey(await list(), intent)) fail('ACCOUNT_CONNECTION_UNKNOWN');
        await run(['gateway-key', ...args]);
      }
      await probe(intent);
      return { ...intent, phase: 'connected', owned: true };
    },
    async reconcile(intent) {
      await checkContext();
      const row = ownKey(await list(), intent);
      if (!row) fail('ACCOUNT_CONNECTION_NOT_CREATED');
      const result = { ...intent, baseUrl, id: row.id, phase: 'connected', owned: true };
      await probe(result); return result;
    },
    async verify(intent) {
      await probe({ ...intent, baseUrl });
      return { baseUrl };
    },
    async remove(intent, guard = () => {}) {
      await checkContext();
      const row = ownKey(await list(), intent);
      if (!row) return;
      await guard();
      await run(['gateway-key', 'remove', row.id]);
      if (ownKey(await list(), intent)) fail('ACCOUNT_CONNECTION_UNKNOWN');
    },
  });
}
