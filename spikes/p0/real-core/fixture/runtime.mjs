// THROWAWAY P0-F. Exactly one fixed official binary, no proxy traffic or install.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fstatSync, readdirSync, lstatSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireKernelDescriptor } from '../../host-lease/kernel-fixture/lease.mjs';

const binary = fileURLToPath(new URL('../.cache/mihomo-v1.19.35', import.meta.url));
const binarySHA = '059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05';
assert.equal(process.platform, 'darwin');
const stat = lstatSync(binary);
assert.ok(stat.isFile() && !stat.isSymbolicLink());
assert.equal(createHash('sha256').update(readFileSync(binary)).digest('hex'), binarySHA);

function ownDescriptors(device, inode) {
  // Enumerate THIS Bun process only. A vanished /dev/fd directory-read fd is
  // expected; every other fstat error means the attribution oracle is unknown.
  const matching = [];
  for (const name of readdirSync('/dev/fd')) {
    if (!/^\d+$/.test(name)) throw new Error('FD_ENUMERATION_UNKNOWN');
    try {
      const info = fstatSync(Number(name));
      if (info.dev === device && info.ino === inode) matching.push(Number(name));
    } catch (error) { if (error.code !== 'EBADF') throw error; }
  }
  return matching;
}

function coreJSON(port, secret, path) {
  assert.ok(['/version', '/configs'].includes(path));
  return new Promise((resolve, reject) => {
    const request = get({ host: '127.0.0.1', port, path,
      headers: { Authorization: `Bearer ${secret}` }, timeout: 500 }, response => {
      let body = '';
      response.on('data', data => { body += data; if (body.length > 8192) request.destroy(new Error('CORE_RESPONSE_TOO_LARGE')); });
      response.once('end', () => {
        try { assert.equal(response.statusCode, 200); resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    request.once('timeout', () => request.destroy(new Error('CORE_RESPONSE_TIMEOUT')));
    request.once('error', reject);
  });
}

export class RealRuntime {
  constructor(root, controllerPort) { this.root = root; this.controllerPort = controllerPort; }
  child = null;
  starts = 0;
  tail = Promise.resolve();
  inode = null;
  device = null;
  controllerVersion = null;
  generalConfigurationObserved = false;
  parentMatchingDescriptors = null;
  descriptorVisibleBeforeClose = false;
  parentDescriptorClosed = false;
  deadlineExpired = false;
  forbiddenInitialization = false;
  childLog = '';
  runDirectory = null;
  deadline = null;
  phase = 'loaded';
  childExitCode = null;
  childSignal = null;
  serial(operation) { const pending = this.tail.then(operation); this.tail = pending.catch(() => {}); return pending; }
  status() {
    return { running: this.child !== null, starts: this.starts, corePid: this.child?.pid ?? null,
      inode: this.inode, device: this.device, controllerVersion: this.controllerVersion,
      generalConfigurationObserved: this.generalConfigurationObserved,
      parentMatchingDescriptors: this.parentMatchingDescriptors, descriptorVisibleBeforeClose: this.descriptorVisibleBeforeClose,
      parentDescriptorClosed: this.parentDescriptorClosed, deadlineExpired: this.deadlineExpired,
      forbiddenInitialization: this.forbiddenInitialization, phase: this.phase,
      childExitCode: this.childExitCode, childSignal: this.childSignal,
      initializationDiagnostic: this.child === null ? this.childLog.slice(-2048).split(this.root).join('<fixture>') : null };
  }
  async terminate(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve, reject) => {
      const final = setTimeout(() => reject(new Error('OWNED_CORE_STOP_TIMEOUT')), 5000);
      const force = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => { clearTimeout(final); clearTimeout(force); resolve(); });
      child.kill('SIGTERM');
    });
  }
  start() { return this.serial(async () => {
    if (this.child) return;
    this.childLog = '';
    this.controllerVersion = null;
    this.generalConfigurationObserved = false;
    this.forbiddenInitialization = false;
    this.deadlineExpired = false;
    this.childExitCode = null;
    this.childSignal = null;
    this.phase = 'acquire';
    const descriptor = acquireKernelDescriptor(this.root);
    this.inode = descriptor.inode; this.device = descriptor.device;
    let child;
    try {
      this.phase = 'fd-oracle-before';
      assert.ok(ownDescriptors(this.device, this.inode).includes(descriptor.fd), 'Descriptor oracle must see our original fd');
      this.descriptorVisibleBeforeClose = true;
      this.phase = 'prepare-synthetic-config';
      this.runDirectory = await mkdtemp(join(this.root, 'run-'));
      await mkdir(join(this.runDirectory, 'home'), { mode: 0o700 });
      const secret = randomBytes(32).toString('base64url');
      const config = {
        port: 0, 'socks-port': 0, 'mixed-port': 0, 'redir-port': 0, 'tproxy-port': 0,
        'allow-lan': false, 'bind-address': '127.0.0.1', ipv6: false, mode: 'rule', 'log-level': 'info',
        'keep-alive-interval': 37, // Inert non-default readback witness, not a probe or destination.
        'external-controller': `127.0.0.1:${this.controllerPort}`, secret,
        'external-controller-tls': '', 'external-controller-unix': '', 'external-controller-pipe': '',
        'external-ui': '', 'external-ui-url': '', 'external-ui-name': '', 'external-doh-server': '',
        'external-controller-cors': { 'allow-origins': [], 'allow-private-network': false },
        'find-process-mode': 'off', 'geo-auto-update': false, 'geodata-mode': false,
        'geox-url': { geoip: '', geosite: '', mmdb: '', asn: '' },
        // Fixed source rejects empty default-nameserver even with DNS disabled.
        // Inert numeric loopback satisfies parsing, never a public resolver.
        dns: { enable: false, fallback: [], nameserver: [], 'default-nameserver': ['127.0.0.1:1'],
          'proxy-server-nameserver': [], 'direct-nameserver': [], 'nameserver-policy': {},
          'proxy-server-nameserver-policy': {}, 'enhanced-mode': 'redir-host',
          'fake-ip-range': '', 'fake-ip-range6': '', 'fake-ip-filter': [], 'use-hosts': false, 'use-system-hosts': false,
          'fallback-filter': { geoip: false, geosite: [], ipcidr: [], domain: [] } },
        tun: { enable: false, 'auto-route': false, 'auto-detect-interface': false, 'dns-hijack': [] },
        ntp: { enable: false, server: '', 'write-to-system': false },
        iptables: { enable: false }, 'tuic-server': { enable: false },
        sniffer: { enable: false }, profile: { 'store-selected': false, 'store-fake-ip': false },
        proxies: [], 'proxy-groups': [], 'proxy-providers': {}, 'rule-providers': {},
        listeners: [], tunnels: [], 'sub-rules': {}, rules: ['MATCH,REJECT'],
      };
      await writeFile(join(this.runDirectory, 'config.yaml'), JSON.stringify(config), { mode: 0o600, flag: 'wx' });
      const home = join(this.runDirectory, 'home');
      this.phase = 'spawn';
      child = spawn(binary, ['-d', this.runDirectory, '-f', join(this.runDirectory, 'config.yaml')], {
        cwd: this.runDirectory, stdio: ['ignore', 'pipe', 'pipe', 'ignore', descriptor.fd], detached: false,
        env: { HOME: home, USERPROFILE: home, TMPDIR: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home },
      });
      this.child = child;
      const log = data => {
        this.childLog += data.toString();
        if (this.childLog.length > 32768 || /download|can't find|invalid.*(?:mmdb|geosite|geoip)/i.test(this.childLog)) {
          this.forbiddenInitialization = true;
          void this.terminate(child);
        }
      };
      child.stdout.on('data', log); child.stderr.on('data', log);
      child.once('exit', (code, signal) => {
        this.childExitCode = code; this.childSignal = signal;
        if (this.child === child) this.child = null;
        clearTimeout(this.deadline);
      });
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', () => {
          try { descriptor.close(); this.parentDescriptorClosed = true; this.starts++; resolve(); }
          catch (error) { reject(error); }
        });
      });
      this.deadline = setTimeout(() => { this.deadlineExpired = true; void this.terminate(child); }, 30000);
      this.phase = 'fd-oracle-after';
      this.parentMatchingDescriptors = ownDescriptors(this.device, this.inode).length;
      assert.equal(this.parentMatchingDescriptors, 0, 'Parent hidden same-inode dup invalidates attribution');
      const until = performance.now() + 5000;
      this.phase = 'controller-version-and-config-ready';
      while (true) {
        if (this.child !== child) throw new Error('REAL_CORE_EXITED_BEFORE_READY');
        if (this.forbiddenInitialization) throw new Error('FORBIDDEN_INITIALIZATION');
        try {
          const response = await coreJSON(this.controllerPort, secret, '/version');
          assert.equal(response.version, 'v1.19.35');
          assert.ok(this.childLog.includes('Initial configuration complete'), 'Configuration parsing not yet complete');
          // That log precedes executor.ApplyConfig; independently observe its
          // general settings, including a non-default value (not only zeros).
          const observed = await coreJSON(this.controllerPort, secret, '/configs');
          for (const key of ['port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port']) assert.equal(observed[key], 0);
          assert.equal(observed.tun?.enable, false);
          assert.equal(observed['tuic-server']?.enable, false);
          assert.equal(observed.mode, 'rule');
          assert.equal(observed['allow-lan'], false);
          assert.equal(observed.ipv6, false);
          assert.equal(observed['geo-auto-update'], false);
          assert.equal(observed['keep-alive-interval'], 37);
          for (const key of ['geo-ip', 'geo-site', 'mmdb', 'asn']) assert.equal(observed['geox-url']?.[key], '');
          this.generalConfigurationObserved = true;
          this.controllerVersion = response.version;
          break;
        } catch (error) { if (performance.now() >= until) throw error; await delay(25); }
      }
      await delay(100); // Readiness is not merely an early controller listener.
      assert.equal(this.forbiddenInitialization, false);
      this.parentMatchingDescriptors = ownDescriptors(this.device, this.inode).length;
      assert.equal(this.parentMatchingDescriptors, 0);
      assert.equal(this.child, child);
      // home is separate from core state; no downloaded Geo databases allowed.
      const entries = await readdir(this.runDirectory);
      assert.ok(entries.every(name => ['config.yaml', 'cache.db', 'home'].includes(name)), 'Unexpected initialization files');
      assert.deepEqual(await readdir(home), [], 'Unexpected private-home initialization');
      await writeFile(join(this.root, `core-log-${this.starts}.txt`), this.childLog, { mode: 0o600 });
      this.phase = 'ready';
    } catch (error) {
      if (child?.pid) await this.terminate(child);
      throw error;
    } finally { descriptor.close(); }
  }); }
  stop() { return this.serial(async () => {
    const child = this.child;
    if (child) await this.terminate(child);
    if (this.runDirectory) {
      const entries = await readdir(this.runDirectory);
      assert.ok(entries.every(name => ['config.yaml', 'cache.db', 'home'].includes(name)));
      assert.deepEqual(await readdir(join(this.runDirectory, 'home')), []);
      if (this.forbiddenInitialization) throw new Error('FORBIDDEN_INITIALIZATION');
    }
  }); }
}
