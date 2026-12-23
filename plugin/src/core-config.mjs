import { createHash } from 'node:crypto';
import { canonicalConnection } from './connection.mjs';
const generated = new WeakSet();

// Returns backend-only secret material. No labels, subscription options, group
// graphs or raw profile fragments are copied into the generated configuration.
export function buildCoreConfig(protocol, connection, { port, auth } = {}) {
  return buildConfig(protocol, connection, { port, auth });
}

// A controller exists only in an isolated latency process. Normal account
// runtimes retain disabled controllers and their existing configuration bytes.
export function buildNodeTestConfig(protocol, connection, { port, auth, controllerPort, controllerSecret } = {}) {
  if (!Number.isInteger(controllerPort) || controllerPort < 1024 || controllerPort > 65535 ||
    controllerPort === port || typeof controllerSecret !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(controllerSecret) ||
    Buffer.from(controllerSecret, 'base64url').toString('base64url') !== controllerSecret ||
    controllerSecret === auth) throw new Error('INVALID_TEST_CONTROLLER');
  return buildConfig(protocol, connection, { port, auth }, { controllerPort, controllerSecret });
}

export function buildNodeBatchTestConfig(nodes, options) {
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > 5000) throw new Error('INVALID_NODE_MATERIAL');
  const base = buildNodeTestConfig(nodes[0].protocol, nodes[0].connection, options);
  const config = JSON.parse(base.text);
  config.proxies = nodes.map((node, index) => configurationNode(node.protocol, node.connection, `probe-${index}`));
  config.rules = ['MATCH,probe-0'];
  return generatedPlan(config);
}

function configurationNode(protocol, connection, name) {
  try {
    if (typeof connection !== 'string' || connection.length > 65536) throw new Error();
    const value = canonicalConnection(protocol, JSON.parse(connection));
    if (JSON.stringify(value) !== connection) throw new Error();
    return { name, type: protocol, ...value, udp: false };
  } catch { throw new Error('INVALID_NODE_MATERIAL'); }
}

function buildConfig(protocol, connection, { port, auth }, latency) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('INVALID_INTERNAL_PORT');
  if (typeof auth !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(auth) ||
    Buffer.from(auth, 'base64url').toString('base64url') !== auth) throw new Error('INVALID_INTERNAL_AUTH');
  const node = configurationNode(protocol, connection, 'selected');
  const config = {
    port: 0, 'socks-port': 0, 'mixed-port': port, 'redir-port': 0, 'tproxy-port': 0,
    'bind-address': '127.0.0.1', 'allow-lan': false, ipv6: false,
    authentication: [`magpie:${auth}`], 'skip-auth-prefixes': [],
    mode: 'rule', 'log-level': 'silent', 'find-process-mode': 'off',
    'external-controller': '', 'external-controller-tls': '', 'external-controller-unix': '',
    'external-controller-pipe': '', 'external-doh-server': '', secret: '',
    'external-ui': '', 'external-ui-url': '', 'external-ui-name': '',
    'external-controller-cors': { 'allow-origins': [], 'allow-private-network': false },
    'geo-auto-update': false, 'geodata-mode': false,
    'geox-url': { geoip: '', geosite: '', mmdb: '', asn: '' },
    dns: { enable: false, listen: '', ipv6: false, nameserver: [], fallback: [],
      'default-nameserver': ['127.0.0.1:1'], 'proxy-server-nameserver': [], 'direct-nameserver': [],
      'nameserver-policy': {}, 'proxy-server-nameserver-policy': {}, 'enhanced-mode': 'redir-host',
      'fake-ip-range': '', 'fake-ip-range6': '', 'fake-ip-filter': [], 'use-hosts': false,
      'use-system-hosts': false, 'fallback-filter': { geoip: false, geosite: [], ipcidr: [], domain: [] } },
    tun: { enable: false, 'auto-route': false, 'auto-detect-interface': false, 'dns-hijack': [] },
    ntp: { enable: false, server: '', 'write-to-system': false }, iptables: { enable: false },
    'tuic-server': { enable: false }, sniffer: { enable: false },
    profile: { 'store-selected': false, 'store-fake-ip': false },
    proxies: [node], 'proxy-groups': [], 'proxy-providers': {}, 'rule-providers': {},
    listeners: [], tunnels: [], 'sub-rules': {}, rules: ['MATCH,selected'],
  };
  if (latency) {
    config['unified-delay'] = true;
    config['external-controller'] = `127.0.0.1:${latency.controllerPort}`;
    config.secret = latency.controllerSecret;
  }
  return generatedPlan(config);
}

function generatedPlan(config) {
  const text = JSON.stringify(config);
  if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error('INVALID_NODE_MATERIAL');
  const plan = Object.freeze({ text, digest: createHash('sha256').update(text).digest('hex') });
  generated.add(plan);
  return plan;
}

export function requireGeneratedConfig(plan) {
  if (!generated.has(plan)) throw new Error('INVALID_CORE_CONFIG');
}
